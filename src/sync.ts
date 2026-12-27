/**
 * Cross-device sync.
 *
 * Mise has always been local-first: everything lives in this browser's
 * IndexedDB and nothing leaves it. That is still true when you are signed out —
 * this file does nothing at all until you sign in. What it adds is a shared
 * copy on the platform, so the phone in the shop and the laptop that planned
 * the meals are the same list.
 *
 * THE THREE THINGS THAT MAKE IT SAFE
 *
 * 1. Identity is a `uid`, not the local id. Dexie's `++id` is a per-device
 *    counter, so item 5 here is a different grocery from item 5 on the phone.
 *    Every row carries a uid minted where it was created, and that is what a
 *    merge keys on.
 * 2. A delete leaves a tombstone. Otherwise the next pull from a device that
 *    still has the row puts it straight back — the classic local-first bug
 *    where ticked-off groceries rise from the dead.
 * 3. Absence never deletes. A push says what this device knows, not what
 *    exists. A phone that has been offline for a week is missing everything the
 *    laptop did; if absence meant deletion its first sync would wipe the
 *    account. Deletion is only ever explicit.
 *
 * HOW THE STAMPING WORKS. Nothing in the rest of the app calls into this file.
 * `uid` and `updatedAt` are applied by Dexie table hooks, so every existing
 * write — `db.items.add`, `.update`, `.put`, `bulkPut`, a Refine pass, an
 * import — is stamped without its call site knowing sync exists. That is
 * deliberate: a scheme where each mutation has to remember to set a timestamp
 * is a scheme where one of them eventually does not, and the symptom is a row
 * that silently stops syncing.
 *
 * WHAT IS SENT. The whole local store, every time. For a grocery list that is
 * a few hundred small rows, and the server's merge is idempotent, so a re-push
 * of unchanged rows changes nothing. The alternative — tracking which rows
 * changed since the last successful sync — is where sync bugs live, and it
 * would buy nothing at this size.
 */
import Dexie from 'dexie'
import { db, newUid, type SyncKind, type Item, type List } from './db'
import { EDITION, grantedEdition, setGrantedVariant, tierActuallyChanged } from './edition'
import { hydrateSettings } from './prefs'
import { filePending } from './list'
import { asForwarding, foldLegacyLists, rememberFolded } from './fold'
import { foldTwinSubLists, retireBacklog } from './retire'
import { bindAccount, boundAccount, forgetListKeys } from './account'
import { mergeDuplicates, mergeSameRow, sameRow } from './catalogMerge'

/**
 * Sync is a devondoes.dev feature: it needs the platform session cookie, which
 * a page can only receive on that domain. The copy served from
 * devontroedel.com is a different registrable domain and can never sync — it
 * stays a purely local app, which is what Mise Lite is anyway.
 */
export const ENDPOINT = 'https://id.devondoes.dev/api/mise'

const ENABLED_KEY = 'mise.sync.enabled'
/** Whether this page has had a good sync since it loaded or sync went on (whenInStep). */
let inStep = false
let inStepWaiters: Array<() => void> = []
const LAST_KEY = 'mise.sync.last'
const DEVICE_KEY = 'mise.sync.device'

/**
 * This browser's identity, so the server can avoid waking the device that just
 * pushed with news of its own change. Not a security boundary — forging it
 * costs one redundant sync — and not tied to the account, so signing out and
 * back in on the same device does not create a second one.
 */
function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY)
  if (!id) {
    id = newUid()
    localStorage.setItem(DEVICE_KEY, id)
  }
  return id
}

/** How long a local tombstone is kept before it is assumed to have reached
 *  every device. Matches the server's window; keeping it longer would only
 *  grow the payload. */
const TOMBSTONE_DAYS = 90

type Kind = SyncKind
type AnyRow = Record<string, unknown> & { id?: number; uid?: string; updatedAt?: number }

/** The tables that sync, in the order a merge must apply them: a list has to
 *  exist before an item can point at it. */
const TABLES: Array<{ kind: Kind; table: Dexie.Table<AnyRow, number> }> = [
  { kind: 'list', table: db.lists as unknown as Dexie.Table<AnyRow, number> },
  { kind: 'item', table: db.items as unknown as Dexie.Table<AnyRow, number> },
  { kind: 'recipe', table: db.recipes as unknown as Dexie.Table<AnyRow, number> },
  { kind: 'staple', table: db.staples as unknown as Dexie.Table<AnyRow, number> },
  { kind: 'catalog', table: db.catalog as unknown as Dexie.Table<AnyRow, number> },
  // Preferences ride the same engine as everything else: same stamping, same
  // last-write-wins, same merge. Their uid is the setting KEY, so two devices
  // recognise each other's "mise.store" instead of each keeping its own.
  { kind: 'setting', table: db.settings as unknown as Dexie.Table<AnyRow, number> },
]

/**
 * True while a merge runs. Only for fold.ts and retire.ts, which must never run
 * inside one; the hooks go by `remoteWrites` below.
 */
let applyingRemote = false

/**
 * Transactions that write rows that came FROM the server.
 *
 * The hooks below skip them: stamped with this device's clock, every pull would
 * look like a local edit, every device would think it had the newest copy of
 * everything, and the two would push their versions back and forth forever.
 *
 * Scoped to the merge's own transactions, never a flag for the length of the
 * merge (#1059). A merge takes a moment on a phone, and a tick made during it
 * used to be skipped too: unstamped and never pushed, so it stayed on that
 * device until the item was cleared.
 */
const remoteWrites = new WeakSet<object>()
const fromRemote = (tx: unknown) => inTx(remoteWrites, tx)

/** Whether `tx`, or a transaction it is nested in, is in `set`. Dexie hands a
 *  hook the innermost transaction, so a write in a sub-transaction of a merge
 *  or a repair still counts as theirs. */
function inTx(set: WeakSet<object>, tx: unknown): boolean {
  for (let t = tx; typeof t === 'object' && t != null; t = (t as { parent?: unknown }).parent) {
    if (set.has(t)) return true
  }
  return false
}

/** Run a merge write in a transaction the hooks leave alone. */
function remoteWrite<T>(tables: Dexie.Table[], fn: () => Promise<T>): Promise<T> {
  return db.transaction('rw', tables, async (tx) => {
    remoteWrites.add(tx)
    return fn()
  })
}

/** For the legacy-list fold (fold.ts) and retire.ts, which must never run
 *  inside a merge: they plan from the agreed state, which a merge is still
 *  writing. */
export function isApplyingRemote(): boolean {
  return applyingRemote
}

/**
 * Transactions whose writes carry their OWN `updatedAt` (and write their own
 * tombstones), instead of being stamped with this device's clock.
 *
 * For a repair that must lose to every real edit (fold.ts): it stamps a moved
 * row one millisecond after the version it moved, so an edit made anywhere
 * after that version still wins, on the server and on every device. Scoped to
 * one transaction rather than a flag, so a tap that lands while it runs is
 * stamped as usual.
 */
const ownStamps = new WeakSet<object>()

export function keepingStamps<T>(
  tables: Array<Dexie.Table<never, number> | Dexie.Table>,
  fn: () => Promise<T>,
): Promise<T> {
  return db.transaction('rw', tables as Dexie.Table[], async (tx) => {
    ownStamps.add(tx)
    return fn()
  })
}

const stampsOwn = (tx: unknown) => inTx(ownStamps, tx)

/**
 * The stamp for a change to a row last stamped `prev`: now, or one past `prev`
 * when that is later (#1060). Stamps are device clocks, and a row pulled from
 * a device whose clock runs ahead carries a time in this device's future.
 * Stamped with this clock, an edit or delete made here would be older than the
 * row it changes, and every merge would put the old row back. Same rule as
 * `later` in learnedSizes.ts.
 */
export function stampAfter(prev: unknown): number {
  const now = Date.now()
  return typeof prev === 'number' && Number.isFinite(prev) && prev >= now ? prev + 1 : now
}

/**
 * Set by startAutoSync while the app is running. The hooks call it on every
 * local write so a change is pushed within a couple of seconds rather than
 * waiting for the next time you open the app.
 *
 * Indirect on purpose: sync must not become a thing the database layer depends
 * on. When nothing is listening — sync off, Lite build, a unit test — this is
 * null and every write behaves exactly as it did before any of this existed.
 */
function touched(): void {
  scheduleLocalSync?.()
}

// ---------------------------------------------------------------------------
// Stamping
// ---------------------------------------------------------------------------

/**
 * Each row this page deleted, `kind|uid` -> the delete's stamp. An Undo puts
 * the row back with the stamp it had, and the delete was stamped one past
 * that (stampAfter), so on a row stamped ahead of this clock the put-back row
 * came out equal to its own delete, which wins a tie on the server and in
 * applyRemote: the item vanished again (Fable, #1062). The creating hook
 * stamps past this too. In memory: an Undo happens on the page that deleted.
 */
const deletedHere = new Map<string, number>()

/**
 * Each row the app itself wrote since the last push was read (a repair in
 * keepingStamps, a seeded list), `kind|uid` -> its stamp (#1066). A merge uses
 * it to tell such a write, which must lose a tie, from an edit made while the
 * push was out, which must survive one. The app's writes are the ones noted,
 * so an edit made in another tab, which this page never hears of, still counts
 * as an edit. Emptied as each push is read.
 */
const repairedHere = new Map<string, number>()

for (const { kind, table } of TABLES) {
  table.hook('creating', (_pk, obj, tx) => {
    if (fromRemote(tx)) return
    if (stampsOwn(tx)) {
      repairedHere.set(`${kind}|${obj.uid}`, Number(obj.updatedAt))
      touched()
      return
    }
    // A seeded singleton (default:list, default:pantry) is created at time 0 on
    // purpose. Every device mints the same uid, so a new device's empty
    // "My list" must lose to the account's copy — stamped now, it would win the
    // merge and undo a rename made on the phone.
    if (obj.updatedAt === 0 && typeof obj.uid === 'string' && obj.uid.startsWith('default:')) {
      repairedHere.set(`${kind}|${obj.uid}`, 0)
      touched()
      return
    }
    if (!obj.uid) obj.uid = newUid()
    // A row put back with its old stamp (an Undo, a restore) still counts as
    // newer than the version it carries, and than its own delete.
    const gone = deletedHere.get(`${kind}|${obj.uid}`) ?? 0
    obj.updatedAt = stampAfter(Math.max(Number(obj.updatedAt) || 0, gone))
    touched()
  })

  table.hook('updating', (mods, _pk, obj, tx) => {
    if (fromRemote(tx)) return
    touched()
    if (stampsOwn(tx)) {
      const at = (mods as { updatedAt?: unknown }).updatedAt ?? obj.updatedAt
      repairedHere.set(`${kind}|${obj.uid}`, Number(at))
      return
    }
    // Returning a patch merges it into the update Dexie is already doing, so
    // this costs no extra write.
    const updatedAt = stampAfter(obj.updatedAt)
    return obj.uid ? { updatedAt } : { uid: newUid(), updatedAt }
  })

  table.hook('deleting', function (_pk, obj, tx) {
    if (fromRemote(tx)) return
    if (stampsOwn(tx)) {
      touched()
      return
    }
    const uid = (obj as AnyRow | undefined)?.uid
    if (typeof uid !== 'string' || !uid) return
    // Taken now, from the row as it was: a delete must beat the row it deletes.
    const deletedAt = stampAfter((obj as AnyRow).updatedAt)
    deletedHere.set(`${kind}|${uid}`, Math.max(deletedHere.get(`${kind}|${uid}`) ?? 0, deletedAt))
    // Only once the delete has actually committed. Writing the tombstone here
    // rather than immediately means an aborted transaction cannot leave behind
    // a record of a deletion that did not happen — which would delete the row
    // on every other device.
    this.onsuccess = () => {
      touched()
      // A new transaction, because the one being committed is scoped to this
      // table alone and cannot touch `tombstones`. Raised, not put: the uid
      // is unique there, so a second delete of a row put back (an Undo) used
      // to fail here and leave the older delete, which the row then beat.
      void Dexie.ignoreTransaction(() =>
        db.transaction('rw', db.tombstones, () => retire(kind, uid, deletedAt)),
      ).catch(() => {
        /* The row is gone locally either way; worst case it returns on the
           next pull and is deleted again. Never break a delete over this. */
      })
    }
  })
}

// ---------------------------------------------------------------------------
// The wire format
// ---------------------------------------------------------------------------

export type WireRecord = { kind: Kind; uid: string; updatedAt: number; body: Record<string, unknown> }
export type WireTombstone = { kind: Kind; uid: string; deletedAt: number }
export type State = {
  records: WireRecord[]
  tombstones: WireTombstone[]
  /** The tier this account holds, per the platform. Absent means none. */
  variant?: string | null
  /** Who the platform answered for (#278). Absent from a platform older than
   *  that, which leaves this device unbound. */
  account?: string
  /** Lists that stopped being shared with this account: it left, or the owner
   *  ended it (#1561). Absent from a platform older than that. */
  left?: string[]
}

/**
 * Strip the row down to what is portable.
 *
 * `id` is dropped — it is this device's counter and means nothing anywhere
 * else. `listId` is the one cross-row reference in the schema, and it is a
 * local id too, so it travels as the list's uid and is resolved back on
 * arrival. An item whose list has no uid yet is held back rather than sent
 * orphaned; the next sync, after the list has one, takes it.
 */
function toWire(kind: Kind, row: AnyRow, listUidById: Map<number, string>): WireRecord | null {
  if (!row.uid || row.updatedAt == null) return null
  const { id: _id, ...body } = row
  if (kind === 'item') {
    const listId = (row as unknown as Item).listId
    const listUid = listUidById.get(listId)
    if (!listUid) return null
    delete (body as Record<string, unknown>).listId
    ;(body as Record<string, unknown>).listUid = listUid
  }
  return { kind, uid: row.uid, updatedAt: row.updatedAt, body: body as Record<string, unknown> }
}

/** The reverse. Returns null when an item names a list this device has not
 *  seen — which resolves itself once the list arrives, so it is skipped rather
 *  than dropped into a list it does not belong to. */
function fromWire(rec: WireRecord, listIdByUid: Map<string, number>): AnyRow | null {
  const body = { ...(rec.body ?? {}) } as AnyRow
  if (rec.kind === 'item') {
    const listUid = body.listUid as string | undefined
    delete body.listUid
    const listId = listUid ? listIdByUid.get(listUid) : undefined
    if (listId == null) return null
    ;(body as unknown as Item).listId = listId
  }
  body.uid = rec.uid
  body.updatedAt = rec.updatedAt
  return body
}

// ---------------------------------------------------------------------------
// Reading and merging
// ---------------------------------------------------------------------------

/**
 * A seeded singleton (`default:list`, `default:pantry`) never travels as a
 * delete. Its uid is the same on every device, so one device's tombstone
 * deletes that list on all of them — and a device that loses the list keeps
 * its items, pointing at nothing, invisible. The price is that deleting your
 * default list on one device does not delete it on the others; rename it
 * instead. The platform refuses these tombstones too.
 */
const isSingleton = (uid: string) => uid.startsWith('default:')

async function localState(): Promise<State> {
  // Before the first read: a repair from here on may miss this push.
  repairedHere.clear()
  const lists = (await db.lists.toArray()) as unknown as Array<List & AnyRow>
  const listUidById = new Map<number, string>()
  for (const l of lists) if (l.id != null && l.uid) listUidById.set(l.id, l.uid)

  const records: WireRecord[] = []
  for (const { kind, table } of TABLES) {
    for (const row of await table.toArray()) {
      const w = toWire(kind, row, listUidById)
      if (w) records.push(w)
    }
  }

  const cutoff = Date.now() - TOMBSTONE_DAYS * 86_400_000
  const tombstones = (await db.tombstones.toArray())
    // Not one the server already holds (#899): every sync used to re-send
    // every delete of the last 90 days.
    .filter((t) => t.deletedAt >= cutoff && !isSingleton(t.uid) && !t.held)
    .map((t) => ({ kind: t.kind, uid: t.uid, deletedAt: t.deletedAt }))

  return { records, tombstones }
}

/** The stamp each record was pushed with, `kind|uid` -> updatedAt. */
export type Pushed = Map<string, number>

/**
 * Who wins when a row here and the server's word on it carry the same stamp
 * (#1066). Two devices that edit a row stamped ahead of both clocks each stamp
 * it one past that (stampAfter), so the same stamp can name two versions. The
 * server keeps the first one pushed, and "ours is not older" left the second
 * device on its own copy for good.
 *
 * - `theirs`: this stamp was in the push being answered, so the server has seen
 *   this version and kept the other. Its copy stands on every device.
 * - `ours`: edited since the push was read. The server has not seen it, and it
 *   would lose the same tie on the next push, so it is stamped one past.
 * - `wait`: a repair made since the push, or no push at all. The next push
 *   settles it.
 */
function tie(kind: Kind, row: AnyRow, pushed: Pushed | undefined): 'theirs' | 'ours' | 'wait' {
  if (!pushed) return 'wait'
  const k = `${kind}|${row.uid}`
  if (pushed.get(k) === row.updatedAt) return 'theirs'
  return repairedHere.get(k) === row.updatedAt ? 'wait' : 'ours'
}

/**
 * Fold the server's answer into the local database.
 *
 * Exported for the tests. This is the function that writes to a database of
 * real groceries, and the bug that matters here is not an exception but a row
 * that quietly vanishes or quietly comes back, so it is exercised directly
 * rather than only through a live sync.
 *
 * The server has already merged this device's push into its own copy, so what
 * comes back is the agreed state; the job here is only to make local match it
 * without disturbing rows the server has not heard about yet. `pushed` is what
 * that push carried, which settles equal stamps (tie); without it a row here
 * keeps its place on one.
 */
export async function applyRemote(
  state: State,
  pushed?: Pushed,
): Promise<{ added: number; updated: number; removed: number; failed: number }> {
  let added = 0
  let updated = 0
  let removed = 0
  let failed = 0
  let restored = false

  applyingRemote = true
  try {
    // Before this merge can un-fold anything: a device updating from the build
    // that folded holds the marker but no record of it yet (#684).
    rememberFolded((await db.lists.toArray()) as List[])
    const gone = await dropLeftLists(state)
    removed += gone.removed
    failed += gone.failed
    // Tombstones first, so a row that was deleted elsewhere does not briefly
    // reappear and then vanish.
    const tombByKind = new Map<Kind, Map<string, number>>()
    lastDeletes = new Map(state.tombstones.map((t) => [`${t.kind}|${t.uid}`, t.deletedAt]))
    for (const t of state.tombstones) {
      if (isSingleton(t.uid)) continue
      if (!tombByKind.has(t.kind)) tombByKind.set(t.kind, new Map())
      tombByKind.get(t.kind)!.set(t.uid, t.deletedAt)
    }
    // The newest version of each row the state carries. The server keeps a
    // tombstone beside a record that came after it (the record won), and that
    // record is the agreed row: the tombstone must not touch this device's
    // older copy, or a folded list would be put back with today's stamp below
    // and beat it, undoing a rename or a re-fold made elsewhere (#685).
    const newest = new Map<string, number>()
    for (const r of state.records) {
      const k = `${r.kind}|${r.uid}`
      newest.set(k, Math.max(newest.get(k) ?? 0, r.updatedAt))
    }
    for (const { kind, table } of TABLES) {
      const tombs = tombByKind.get(kind)
      if (!tombs) continue
      for (const row of await table.toArray()) {
        if (!row.uid || row.id == null) continue
        const deletedAt = tombs.get(row.uid)
        if (deletedAt != null && (newest.get(`${kind}|${row.uid}`) ?? -1) > deletedAt) continue
        // Same rule the server applies: a delete beats an edit it is at least
        // as new as, and loses to one that came after it.
        if (deletedAt != null && deletedAt >= (row.updatedAt ?? 0)) {
          const id = row.id
          // Read again inside the write: the row above is from before the
          // merge started, and a tap since (#1059) is newer than this delete.
          const unchanged = async () => {
            const cur = await table.get(id)
            return cur != null && (cur.updatedAt ?? 0) <= deletedAt
          }
          const forwarding = kind === 'list' ? asForwarding(row as unknown as List) : null
          if (forwarding) {
            // A folded list is a forwarding address and must outlive any delete
            // (fold.ts rule 3): an older build can still send one. Keep it, one
            // past the delete, so the next push puts it back on the server, and
            // no further: an edit made after the delete still wins (rule 2).
            // Also when a rename has un-folded it since (#684): it is folded again.
            try {
              await remoteWrite([table], async () => {
                if (!(await unchanged())) return
                await table.put({ ...forwarding, updatedAt: deletedAt + 1 } as AnyRow)
                restored = true
              })
            } catch (err) {
              failed++
              console.warn(`sync: list ${row.uid} not kept as a forwarding address`, err)
            }
            continue
          }
          try {
            await remoteWrite([table], async () => {
              const cur = await table.get(id)
              if (!cur || (cur.updatedAt ?? 0) > deletedAt) return
              // A delete wins a tie, except with an edit it was never up against.
              if (cur.updatedAt === deletedAt && tie(kind, cur, pushed) === 'ours') {
                await table.update(id, { updatedAt: deletedAt + 1 })
                restored = true
                return
              }
              await table.delete(id)
              removed++
            })
          } catch (err) {
            failed++
            console.warn(`sync: ${kind} ${row.uid} not deleted`, err)
          }
        }
      }
    }

    // Lists before items, so an item's list exists by the time it lands.
    for (const { kind, table } of TABLES) {
      const incoming = state.records.filter((r) => r.kind === kind)
      if (!incoming.length) continue

      if (kind === 'catalog') {
        const c = await applyCatalog(table, incoming, pushed)
        added += c.added
        updated += c.updated
        removed += c.removed
        failed += c.failed
        if (c.push) restored = true
        continue
      }

      // Rebuilt per kind: applying the lists above may have created new ones.
      const listIdByUid = new Map<string, number>()
      if (kind === 'item') {
        for (const l of await db.lists.toArray()) {
          if (l.id != null && l.uid) listIdByUid.set(l.uid, l.id)
        }
      }

      const localByUid = new Map<string, AnyRow>()
      for (const row of await table.toArray()) if (row.uid) localByUid.set(row.uid, row)

      // One uid can come twice: an item moved off a list shared with you leaves
      // the owner's copy beside yours. When one of them is the row as it is
      // here, or has just landed, an equal stamp on the other is no news.
      // Taking it would flip the row between the two on every sync.
      const settled = new Set<string>()
      for (const rec of incoming) {
        const local = localByUid.get(rec.uid)
        const row = local?.updatedAt === rec.updatedAt ? fromWire(rec, listIdByUid) : null
        if (local && row && sameRow(local, row)) settled.add(rec.uid)
      }

      for (const rec of incoming) {
        const local = localByUid.get(rec.uid)
        if (local && (local.updatedAt ?? 0) > rec.updatedAt) continue // ours is newer
        const row = fromWire(rec, listIdByUid)
        if (!row) continue
        // The usual case, every row on every sync: nothing to write.
        if (local?.updatedAt === rec.updatedAt && (!pushed || settled.has(rec.uid))) continue
        try {
          await remoteWrite([table], async () => {
            if (local?.id != null) {
              // Read again inside the write: `local` is from before the merge
              // started, and an edit made here since is newer than the
              // server's copy, or a delete here since is (#1059).
              const cur = await table.get(local.id)
              if (!cur || (cur.updatedAt ?? 0) > rec.updatedAt) return
              if (cur.updatedAt === rec.updatedAt) {
                if (settled.has(rec.uid)) return
                const wins = tie(kind, cur, pushed)
                if (wins === 'ours') {
                  await table.update(local.id, { updatedAt: rec.updatedAt + 1 })
                  restored = true
                }
                if (wins !== 'theirs') return
              }
              // put, not update: the server's copy is the whole row, and a partial
              // update would leave fields the other device cleared still set here.
              await table.put({ ...row, id: local.id })
              settled.add(rec.uid)
              updated++
            } else {
              await table.add(row)
              added++
            }
          })
        } catch (err) {
          // One record that will not write (a unique index it breaks) must
          // never stop the rest of the pull (#876): it used to throw here, and
          // every record after it went unapplied on every sync.
          failed++
          console.warn(`sync: ${kind} ${rec.uid} not applied`, err)
        }
      }
    }

    // Before anything can un-fold one of them, a later merge included.
    rememberFolded(await db.lists.toArray())

    // Local tombstones the server has now taken responsibility for. Pruned on
    // the same window the server uses, so both sides forget together.
    // Housekeeping: a failure here only keeps an old tombstone a while longer.
    try {
      const cutoff = Date.now() - TOMBSTONE_DAYS * 86_400_000
      const stale = await db.tombstones.filter((t) => t.deletedAt < cutoff).toArray()
      for (const t of stale) if (t.id != null) await db.tombstones.delete(t.id)
    } catch (err) {
      console.warn('sync: old tombstones not pruned', err)
    }
    // Which deletes this answer holds (#899). Each one is checked inside the
    // write: a delete raised here since the answer was made still goes.
    try {
      const theirs = new Map<string, number>()
      for (const t of state.tombstones) theirs.set(`${t.kind}|${t.uid}`, t.deletedAt)
      await db.transaction('rw', db.tombstones, async () => {
        for (const t of await db.tombstones.toArray()) {
          const held = (theirs.get(`${t.kind}|${t.uid}`) ?? -1) >= t.deletedAt
          if (t.id != null && !!t.held !== held) await db.tombstones.update(t.id, { held })
        }
      })
    } catch (err) {
      console.warn('sync: held deletes not noted', err)
    }
  } finally {
    applyingRemote = false
  }
  // The merge's own writes skip the hooks, so nothing scheduled a push for a
  // list put back above (until one goes, the server and the hub have no
  // forwarding list), for an edit stamped past a tie, or for a merged catalog
  // row and the tombstone of the copy it retired.
  if (restored) touched()

  return { added, updated, removed, failed }
}

/** The lists the server's last answer said are no longer shared with you. */
let lastLeft = new Set<string>()

/** For a restore (backup.ts): a list you left is somebody else's, and /shares
 *  has already forgotten it. As of this page's last good sync. */
export function leftListUids(): ReadonlySet<string> {
  return lastLeft
}

/**
 * Forget the lists that stopped being shared with this account (#1561): left on
 * another device, or ended by the owner. The platform has already refused this
 * push's copy of them, so what is here goes nowhere, edits included.
 *
 * With no tombstones, like leaveList: the items are the owner's, and a delete
 * would reach them if the list is ever shared here again. Only what the
 * platform names, and never a list whose record it also sent (shared again, or
 * one of your own): absence alone still deletes nothing. The items are read
 * inside the write, so one moved onto another list while the push was out
 * stays. Before the records are applied, so an item of yours that was moved
 * onto the list offline comes back where the account has it.
 */
async function dropLeftLists(state: State): Promise<{ removed: number; failed: number }> {
  const out = { removed: 0, failed: 0 }
  const sent = new Set(state.records.filter((r) => r.kind === 'list').map((r) => r.uid))
  lastLeft = new Set(
    (Array.isArray(state.left) ? state.left : [])
      .filter((uid) => typeof uid === 'string' && uid && !isSingleton(uid) && !sent.has(uid)),
  )
  for (const uid of lastLeft) {
    try {
      await remoteWrite([db.lists, db.items], async () => {
        const list = await db.lists.where('uid').equals(uid).first()
        if (list?.id == null) return
        const ids = (await db.items.where('listId').equals(list.id).primaryKeys()) as number[]
        await db.items.bulkDelete(ids)
        await db.lists.delete(list.id)
        out.removed += ids.length + 1
      })
    } catch (err) {
      out.failed++
      console.warn(`sync: list ${uid} is no longer shared with you but was not removed`, err)
    }
  }
  return out
}

/** The deletes the server's last answer carried, `kind|uid` -> deletedAt. */
let lastDeletes = new Map<string, number>()

/**
 * When the server last said `uid` was deleted, as of this page's last good
 * sync. A device that never held a row keeps no tombstone for it, so a
 * restore asks here too (backup.ts): a delete stamped by a device whose clock
 * runs ahead would otherwise beat the row it brings back.
 */
export function serverDeletedAt(kind: Kind, uid: string): number | undefined {
  return lastDeletes.get(`${kind}|${uid}`)
}

/**
 * Catalog records, merged by product as well as by uid (#876).
 *
 * The catalog is unique on canonicalKey, so a record with a new uid and a key
 * this device already holds cannot simply be added: two devices that each
 * priced, starred or learned a size for the same new product before syncing
 * hold one product under two uids. Each such set becomes one row
 * (catalogMerge.ts): the smallest uid keeps it on every device, the others'
 * fields are folded in, and the others are tombstoned at the version folded,
 * so the server drops them too, and an edit made to one later (an offline
 * device) is newer than its tombstone, comes back, and is folded in again.
 *
 * Each product is written in its own transaction, so a failure leaves that
 * product as it was and the rest of the pull still lands.
 */
async function applyCatalog(
  table: Dexie.Table<AnyRow, number>,
  incoming: WireRecord[],
  pushed?: Pushed,
): Promise<{ added: number; updated: number; removed: number; failed: number; push: boolean }> {
  const out = { added: 0, updated: 0, removed: 0, failed: 0, push: false }
  const local = await table.toArray()
  const localByUid = new Map<string, AnyRow>()
  for (const r of local) if (r.uid) localByUid.set(r.uid, r)

  const stamps = new Map(incoming.map((r) => [r.uid, r.updatedAt]))

  // What each uid holds after this pull: the newer of ours and the server's,
  // with the learned sizes of both merged entry by entry (#870).
  const next = new Map<string, AnyRow>(localByUid)
  const changed = new Set<string>()
  let pushBack = false
  for (const rec of incoming) {
    try {
      const theirs = fromWire(rec, new Map())
      if (!theirs) continue
      let cur = next.get(rec.uid)
      let row: AnyRow | null
      if (cur && cur.updatedAt === rec.updatedAt && !sameRow(cur, theirs) && tie('catalog', cur, pushed) === 'ours') {
        cur = { ...cur, updatedAt: rec.updatedAt + 1 }
        row = mergeSameRow(cur, theirs) ?? cur
      } else {
        row = cur ? mergeSameRow(cur, theirs) : theirs
      }
      if (!row) continue
      // Stamped past the server's copy: this device holds something it lacks.
      if (row !== theirs) pushBack = true
      next.set(rec.uid, row)
      changed.add(rec.uid)
    } catch (err) {
      // A record this merge cannot read is left for the next pull; the rest go on.
      out.failed++
      console.warn(`sync: catalog ${rec.uid} not merged`, err)
    }
  }

  // By product. A row with no key is outside the unique index: on its own.
  const byKey = new Map<string, AnyRow[]>()
  for (const r of next.values()) {
    const k = typeof r.canonicalKey === 'string' ? r.canonicalKey : `\0${r.uid}`
    byKey.set(k, [...(byKey.get(k) ?? []), r])
  }

  for (const rows of byKey.values()) {
    if (rows.length === 1 && !changed.has(rows[0].uid!)) continue
    try {
      await remoteWrite([db.catalog as unknown as Dexie.Table, db.tombstones], async () => {
        // `local` is from before the merge started. A row edited or removed
        // here since (an add bumps its count) is newer than what this merge
        // planned: leave the product to the next sync, which that edit has
        // already asked for (#1059).
        for (const r of rows) {
          const was = localByUid.get(r.uid!)
          if (was?.id == null) continue
          const cur = await table.get(was.id)
          if (cur && cur.updatedAt === was.updatedAt) continue
          // That edit can tie with the server's copy too, and would lose on the next push.
          if (cur && cur.updatedAt === stamps.get(r.uid!) && tie('catalog', cur, pushed) === 'ours') {
            await table.update(was.id, { updatedAt: cur.updatedAt! + 1 })
            out.push = true
          }
          return
        }
        const { winner, losers } = rows.length > 1 ? mergeDuplicates(rows) : { winner: rows[0], losers: [] }
        // Losers out first: the key is unique, so the winner cannot land while one holds it.
        for (const l of losers) {
          const id = localByUid.get(l.uid!)?.id
          if (id != null) {
            await table.delete(id)
            out.removed++
          }
          await retire('catalog', l.uid!, retiredAt(l.updatedAt ?? 0))
          out.push = true
        }
        const mine = localByUid.get(winner.uid!)
        if (mine?.id != null) {
          if (mine.updatedAt === winner.updatedAt && sameRow(mine, winner)) return
          await table.put({ ...winner, id: mine.id })
          out.updated++
        } else {
          const { id: _id, ...row } = winner
          await table.add(row)
          out.added++
        }
      })
    } catch (err) {
      out.failed += rows.filter((r) => changed.has(r.uid!)).length || 1
      console.warn(`sync: catalog ${String(rows[0].canonicalKey)} not applied`, err)
    }
  }
  if (pushBack) out.push = true
  return out
}

/**
 * The tombstone stamp for a retired catalog copy: the version that was folded
 * in, so an edit made to it after that still wins and is folded in when it
 * arrives. Never older than a month, because a tombstone past the 90-day window
 * is never sent (localState) and the copy would then live on the server for
 * good; a month of offline edits to a copy is the price, and there are none
 * in practice (both copies are new when they meet).
 */
const retiredAt = (updatedAt: number) => Math.max(updatedAt, Date.now() - 30 * 86_400_000)

/** Write or raise a tombstone directly: the merge's own deletes skip the deleting hook. */
async function retire(kind: Kind, uid: string, deletedAt: number): Promise<void> {
  const have = await db.tombstones.where('[kind+uid]').equals([kind, uid]).first()
  if (have?.id != null) {
    // A newer delete is news the server hasn't had yet (#899).
    if (have.deletedAt < deletedAt) await db.tombstones.update(have.id, { deletedAt, held: false })
  } else {
    await db.tombstones.add({ kind, uid, deletedAt })
  }
}

// ---------------------------------------------------------------------------
// The public surface
// ---------------------------------------------------------------------------

export type SyncResult =
  | {
      ok: true; added: number; updated: number; removed: number; sent: number
      /** Records this pull could not write (logged); the rest landed. */
      failed?: number
      /** True on the one sync where the account's tier changed, so the app can
       *  say so once rather than silently growing or losing three buttons.
       *  False on the first sync of a session, which merely learns the tier. */
      editionChanged?: boolean
      /** The tier as of this sync. */
      edition?: 'personal' | 'lite'
    }
  | { ok: false; reason: 'off' | 'signin' | 'forbidden' | 'offline' | 'error'; message: string }
  /** Signed in as a different account from the one this device's lists belong
   *  to (account.ts). Nothing was sent or merged; `account` is who is signed in
   *  now, for keepForAccount / clearThisDevice. */
  | { ok: false; reason: 'account'; message: string; account: string }

export function syncEnabled(): boolean {
  return EDITION === 'personal' && localStorage.getItem(ENABLED_KEY) === '1'
}

/**
 * '1' on, '0' switched off ON PURPOSE, absent = never chosen.
 *
 * Off used to be stored as absence, which made "never asked" and "said no" the
 * same thing — so sync had to default to off, and every new browser opened on
 * an empty Mise while the account held everything. Now a never-chosen device
 * that is signed in turns itself on (resolveSyncDefault), and only an explicit
 * off is remembered as off.
 */
export function setSyncEnabled(on: boolean): void {
  localStorage.setItem(ENABLED_KEY, on ? '1' : '0')
  // Switched on, this copy is not the agreed one until a sync says so.
  if (on) inStep = false
}

let deciding: Promise<void> | null = null

/**
 * Settle a never-chosen device: signed in on the platform → sync on.
 *
 * Signed out, offline, or served from somewhere that cannot sync → left
 * undecided, so the next launch asks again rather than recording a "no"
 * nobody said. Memoised: the seeder and the auto-sync both wait on this, and
 * they must agree.
 */
export function resolveSyncDefault(): Promise<void> {
  if (EDITION !== 'personal' || localStorage.getItem(ENABLED_KEY) != null) return Promise.resolve()
  deciding ??= syncAvailable()
    .then((a) => {
      if (a === 'ok' && localStorage.getItem(ENABLED_KEY) == null) setSyncEnabled(true)
    })
    .catch(() => {})
    .finally(() => {
      deciding = null
    })
  return deciding
}

export function lastSyncedAt(): number | null {
  const raw = localStorage.getItem(LAST_KEY)
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) ? n : null
}

/**
 * Whether this browser could sync, and if not, why.
 *
 * The distinction matters for what Settings says. A page served from the wrong
 * origin can never sync and should be told so plainly; a signed-out or expired
 * session on the right origin is one sign-in away, and telling that person to
 * "use the copy at mise.devondoes.dev" when they are already looking at it is
 * the kind of wrong advice that sends someone hunting for a second install.
 */
export type Availability = 'ok' | 'signin' | 'unavailable'

export async function syncAvailable(): Promise<Availability> {
  if (EDITION !== 'personal') return 'unavailable'
  try {
    // Bounded: the seeder waits on this, and a hung request must not mean a
    // first launch with no list at all.
    const res = await fetch(`${ENDPOINT}/health`, {
      credentials: 'include',
      signal: AbortSignal.timeout(5_000),
    })
    if (res.ok) {
      // The health check knows the tier, so learn it here as well as from a
      // sync. Otherwise the tier is only discoverable by syncing, and anything
      // that depends on it stays wrong for a device that has not turned sync on
      // — which is every device on its first visit.
      const body = (await res.json().catch(() => null)) as { variant?: string | null } | null
      setGrantedVariant(body?.variant)
      return 'ok'
    }
    // The request reached the platform and was answered, so the origin is
    // allowed and CORS is fine — this is only about who is signed in.
    if (res.status === 401 || res.status === 403) return 'signin'
    return 'unavailable'
  } catch {
    // A network failure, or a CORS rejection because this origin is not on the
    // allow-list. Indistinguishable from here, and both mean "not from here".
    return 'unavailable'
  }
}

/**
 * One round trip: push everything, receive the merged state, apply it.
 *
 * Deliberately not two calls. A pull-then-push leaves a window where the
 * device has applied someone else's changes but not yet sent its own, and a
 * crash in that window loses the local edits.
 */
let inflight: Promise<SyncResult> | null = null
let queued: Promise<SyncResult> | null = null
/** A withoutSync job; every sync asked for meanwhile waits for it. */
let holding: Promise<unknown> | null = null

export function sync(): Promise<SyncResult> {
  if (holding) return holding.then(() => undefined, () => undefined).then(() => sync())
  // One at a time. Settings' "Sync now" calls this beside the auto-sync, and two
  // merges at once would each plan from a copy the other is still changing, and
  // share the one applyingRemote flag that fold.ts and retire.ts wait on. A
  // call made during a run gets one more run after it (shared by every such
  // call), so what changed meanwhile is sent too.
  if (inflight) {
    // After the run however it ended: a run that threw must not leave every
    // later caller holding its rejection.
    queued ??= inflight.then(
      () => undefined,
      () => undefined,
    ).then(() => {
      queued = null
      return sync()
    })
    return queued
  }
  inflight = acrossTabs(syncOnce).finally(() => {
    inflight = null
  })
  return inflight
}

/**
 * One sync or clear at a time across every tab of this browser (#724). The
 * single flight above is per page, but tabs share one IndexedDB and one
 * binding: a sync in one tab that read the rows before another tab cleared
 * them, and the binding after, would push the last account's lists into the
 * new one. A Web Lock spans the tabs; where there is none (an old browser, the
 * tests) each tab is on its own, as before.
 */
const SYNC_LOCK = 'mise.sync'
/**
 * How long a tab waits for the lock. A tab that holds it gives up its request
 * after SYNC_TIMEOUT_MS, but a page the browser suspends mid-sync (a phone
 * backgrounding a second tab) keeps holding it, and this tab would then never
 * sync again. Past this wait it runs on its own, as every tab did before.
 */
const LOCK_WAIT_MS = 60_000
async function acrossTabs<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks
  if (typeof locks?.request !== 'function') return fn()
  const wait = new AbortController()
  // A plain timer, like SYNC_TIMEOUT_MS, so the tests' mock clock drives it.
  const timer = setTimeout(() => wait.abort(), LOCK_WAIT_MS)
  let ran = false
  try {
    return (await locks.request(SYNC_LOCK, { signal: wait.signal }, () => {
      clearTimeout(timer)
      ran = true
      return fn()
    })) as T
  } catch (err) {
    if (ran) throw err
    return fn()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Run `fn` with no sync in flight and none starting until it is done: for
 * clearing this device (account.ts), where a merge landing half-way through
 * would leave the last account's rows behind for the next push.
 */
export function withoutSync<T>(fn: () => Promise<T>): Promise<T> {
  const run = (async () => {
    // Not `queued`: it waits for this, and would wait forever.
    await inflight?.catch(() => undefined)
    return acrossTabs(fn)
  })()
  holding = run
  return run.finally(() => {
    if (holding === run) holding = null
  })
}

/**
 * How long one sync may wait on the network. A request left half-open (the
 * phone locked mid-push, a dead connection) never settles on its own, and
 * while it hangs every later sync waits behind it (`inflight`, `running`).
 * A plain timer, not AbortSignal.timeout, so the tests' mock clock drives it.
 */
const SYNC_TIMEOUT_MS = 45_000

async function syncOnce(): Promise<SyncResult> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), SYNC_TIMEOUT_MS)
  try {
    return await exchange(abort.signal)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The last refusal (#724): who was signed in, and what this device was bound
 * to then. While both still hold, the lists would only be refused again, so
 * sync asks /health who is signed in instead of sending the whole store (the
 * other account's lists) to be refused every 20 seconds. Cleared by any good
 * sync; a new binding (Keep, Clear) no longer matches it.
 */
let refused: { by: string; bound: string | null } | null = null

/** Who /health says is signed in: an account id, null when it doesn't say
 *  (a platform from before #278), or a failed SyncResult. */
async function signedInAs(signal?: AbortSignal): Promise<string | null | SyncResult> {
  let res: Response
  try {
    res = await fetch(`${ENDPOINT}/health`, { credentials: 'include', signal })
  } catch {
    return { ok: false, reason: 'offline', message: 'Mise couldn’t connect. Check your connection and try again.' }
  }
  if (res.status === 401) {
    return { ok: false, reason: 'signin', message: 'Signed out. Sign in from the bar at the top, then sync again.' }
  }
  if (res.status === 403) {
    return { ok: false, reason: 'forbidden', message: 'This account doesn’t have access to Mise. Request it on devondoes.dev.' }
  }
  if (!res.ok) return { ok: false, reason: 'error', message: `Sync didn’t go through (error ${res.status}). Try again.` }
  const body = (await res.json().catch(() => null)) as { account?: unknown } | null
  return typeof body?.account === 'string' && body.account ? body.account : null
}

/** Whether /health says the account signed in now is the one this device is
 *  bound to. False when unbound, signed out, offline, or someone else. */
export async function signedInAsBound(): Promise<boolean> {
  if (EDITION !== 'personal') return false
  const bound = boundAccount()
  if (!bound) return false
  return (await signedInAs(AbortSignal.timeout(5_000))) === bound
}

/**
 * Whether the inbox (Handoffs) is this device's to show (#725): only when the
 * signed-in account is the one these lists are bound to, or the device is
 * bound to nobody yet. Otherwise a list sent to the person signed in now
 * would be opened into somebody else's lists.
 */
export async function inboxIsMine(): Promise<boolean> {
  if (EDITION !== 'personal') return false
  const who = await signedInAs(AbortSignal.timeout(5_000))
  if (typeof who !== 'string') return false
  const bound = boundAccount()
  return bound == null || bound === who
}

/**
 * True when this device holds nothing anyone could lose (#724): no rows but
 * the seeded default lists, untouched, and no deletes to send. A refusal for
 * such a device has nothing to ask about, so it binds to whoever is signed in.
 * The seeded lists are stamped 0, and 1 after the "Grocery Trip" rename.
 */
async function nothingToLose(): Promise<boolean> {
  for (const t of [db.items, db.recipes, db.staples, db.catalog, db.settings, db.tombstones] as unknown as Dexie.Table[]) {
    if (await t.count()) return false
  }
  return (await db.lists.toArray()).every((l) => !!l.uid?.startsWith('default:') && (l.updatedAt ?? 0) <= 1)
}

async function exchange(signal: AbortSignal, retried = false): Promise<SyncResult> {
  if (!syncEnabled()) return { ok: false, reason: 'off', message: 'Sync is off.' }
  if (!navigator.onLine) {
    return { ok: false, reason: 'offline', message: 'No connection. Your lists are saved on this device.' }
  }

  const bound = boundAccount()
  if (refused && refused.bound === bound) {
    const who = await signedInAs(signal)
    if (who !== null && typeof who !== 'string') return who
    if (who === refused.by) return mismatch(who, bound)
  }
  let payload: State
  try {
    payload = await localState()
  } catch {
    return { ok: false, reason: 'error', message: 'Mise couldn’t read your lists on this device. Reload and try again.' }
  }

  let res: Response
  try {
    res = await fetch(`${ENDPOINT}/state`, {
      method: 'POST',
      credentials: 'include',
      signal,
      headers: { 'Content-Type': 'application/json' },
      // Whose lists these are. The platform refuses the push (409) when that
      // is not who is signed in, before it merges anything (account.ts).
      body: JSON.stringify({ ...payload, deviceId: deviceId(), account: bound ?? undefined }),
    })
  } catch {
    return { ok: false, reason: 'offline', message: 'Mise couldn’t connect. Check your connection and try again.' }
  }

  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as { account?: unknown } | null
    if (typeof body?.account === 'string' && body.account) {
      // Nothing here to ask about: take the signed-in account's lists.
      if (!retried && (await nothingToLose())) {
        // The last account's aisle order, folded lists, store and area go
        // with it (Fable, #1062).
        forgetListKeys()
        bindAccount(body.account)
        refused = null
        return exchange(signal, true)
      }
      return mismatch(body.account, bound)
    }
    return { ok: false, reason: 'error', message: 'Sync didn’t go through. Try again.' }
  }

  if (res.status === 401) {
    return { ok: false, reason: 'signin', message: 'Signed out. Sign in from the bar at the top, then sync again.' }
  }
  if (res.status === 403) {
    return { ok: false, reason: 'forbidden', message: 'This account doesn’t have access to Mise. Request it on devondoes.dev.' }
  }
  if (!res.ok) {
    return { ok: false, reason: 'error', message: `Sync didn’t go through (error ${res.status}). Try again.` }
  }

  let state: State
  try {
    state = (await res.json()) as State
  } catch {
    return { ok: false, reason: 'error', message: 'Sync didn’t go through. Try again.' }
  }
  if (!Array.isArray(state?.records) || !Array.isArray(state?.tombstones)) {
    return { ok: false, reason: 'error', message: 'Sync didn’t go through. Try again.' }
  }
  if (typeof state.account === 'string' && state.account) {
    // Belt and braces: a platform that names the account but did not refuse.
    // The push has landed by now; at least this device takes nothing back.
    if (bound && state.account !== bound) return mismatch(state.account, bound)
    // The first sync that learns the account binds to it: a device that only
    // ever ran signed out, or one that synced before this shipped. Read again:
    // another tab may have bound it while this request was out.
    if (!bound && !boundAccount()) bindAccount(state.account)
  }
  // Another tab cleared or kept since this request went out (a tab can wait
  // out the lock, acrossTabs): this answer is for a binding that is gone, and
  // merging it would put the last account's rows back (Fable, #1062).
  const expected = bound ?? (typeof state.account === 'string' && state.account ? state.account : null)
  if (boundAccount() !== expected) {
    return { ok: false, reason: 'error', message: 'Sync didn’t go through. Try again.' }
  }

  // The tier rides home on every sync, so a change made in admin applies here
  // within seconds — no sign-out, no reinstall, no second app to move to. That
  // is the whole reason the edition stopped being a build flag.
  //
  // `tierActuallyChanged` is not the same as "the value differs from the one we
  // started with". The app opens assuming lite, so the first sync of every
  // session moves it to the truth — and reporting THAT as a change announced a
  // tier change on every single launch.
  setGrantedVariant(state.variant)
  const editionChanged = tierActuallyChanged()

  const counts = await applyRemote(
    state,
    new Map(payload.records.map((r) => [`${r.kind}|${r.uid}`, r.updatedAt])),
  )
  // Legacy duplicate lists fold here and only here: after this device holds the
  // agreed state, never on a stale one at launch (fold.ts). Before filePending,
  // so a hub add that landed on a folded list is filed on the list it moved to.
  await foldLegacyLists().catch(() => null)
  // Next time / Someday rows move to sub-lists (#821): here, on the agreed
  // state and inside the single flight, so two syncs never run it at once.
  await retireBacklog().catch(() => null)
  // Two "Next Time" sub-lists under one list after a race fold into one (#1043).
  await foldTwinSubLists().catch(() => 0)
  // Rows the hub added arrive half-made; finish them with the ordinary add
  // engine (list.ts). A failure leaves them pending for the next sync.
  await filePending().catch(() => 0)
  // Settings that arrived from another device are rows; the synchronous read
  // path in front of them has to be told.
  await hydrateSettings().catch(() => [])
  localStorage.setItem(LAST_KEY, String(Date.now()))
  refused = null
  markInStep()
  return {
    ok: true, ...counts, sent: payload.records.length, editionChanged,
    // The resulting tier, so a caller announcing the change describes what it
    // became rather than what some captured variable said it used to be.
    edition: grantedEdition(),
  }
}

/**
 * Resolves once this device holds the agreed state: at once with sync off,
 * else after the first good sync of this page's life, or since sync was last
 * switched on (#821). Never, while no sync succeeds (signed out, offline): an
 * unasked write would then go out later with a stamp that beats newer edits. For writes the
 * app makes by itself, unasked (filling standard sizes on a recipe as it
 * opens): made on the stale copy a phone wakes up with, they would carry
 * today's stamp and beat a newer edit made on another device.
 */
export function whenInStep(): Promise<void> {
  if (!syncEnabled() || inStep) return Promise.resolve()
  return new Promise((resolve) => inStepWaiters.push(resolve))
}
function markInStep(): void {
  inStep = true
  const ws = inStepWaiters
  inStepWaiters = []
  for (const w of ws) w()
}

function mismatch(account: string, bound: string | null): SyncResult {
  refused = { by: account, bound }
  return {
    ok: false, reason: 'account', account,
    message: 'These lists belong to a different account from the one signed in, so this device isn’t syncing.',
  }
}

/**
 * "Keep them as this account's": the one way lists cross accounts, and only
 * because somebody chose it (account.ts). Binds, then syncs, which merges them.
 */
export async function keepForAccount(account: string): Promise<SyncResult> {
  const prev = boundAccount()
  bindAccount(account)
  let r: SyncResult | undefined
  try {
    r = await sync()
    return r
  } finally {
    // Bound only once the lists have gone: otherwise a failed push (offline,
    // signed out meanwhile) leaves the device claiming an account whose copy
    // never got them, and the sheet is gone, so nobody is asked again. Put
    // back only while the binding is still this one (#725): a clear or another
    // Keep in another tab meanwhile has decided since.
    if (!r?.ok && boundAccount() === account) bindAccount(prev)
  }
}

/**
 * Keep this device in step, in both directions, without anyone pressing
 * anything.
 *
 * OUTBOUND: local writes are already visible to this file through the Dexie
 * hooks above, so a change schedules a push. Debounced, because ticking four
 * things off in an aisle is four writes in as many seconds and they belong in
 * one request — but short enough that the other device sees it while you are
 * still standing there.
 *
 * INBOUND: an SSE stream that says only "something changed"; this device then
 * does an ordinary sync. Keeping the data out of the stream means the merge
 * stays the single path that writes to the database, and a dropped event costs
 * one stale minute rather than a divergence.
 *
 * The fallbacks matter more than the stream. EventSource is not available
 * everywhere, connections die quietly, and phones suspend them on lock — so the
 * old triggers stay exactly as they were, and a poll runs whenever the stream is
 * NOT confirmed open. Live updates are an improvement on the floor, not the
 * floor itself.
 */
const PUSH_DEBOUNCE_MS = 1_200
const POLL_MS = 20_000
/**
 * The platform pings the stream every 25s (devondoes platform/src/mise.ts).
 * A stream that has said nothing for two pings is taken as dead: a slept
 * phone, a network switch or a half-open connection ends it with no error,
 * and it used to stay "live" with the poll off, so an open device showed an
 * old list until it was reopened (#1059).
 */
const STALE_MS = 60_000
/** Back on screen there is no reason to wait for the watchdog: a stream that
 *  missed one ping is replaced before the next change comes. */
const STALE_ON_SHOW_MS = 35_000
const WATCH_MS = 15_000

let scheduleLocalSync: (() => void) | null = null

export function startAutoSync(onResult?: (r: SyncResult) => void): () => void {
  // Lite has no account to sync to, and App mounts this unconditionally. Bail
  // before starting a timer that can only ever decide to do nothing.
  if (EDITION !== 'personal') return () => {}

  let running = false
  let again = false
  let stopped = false
  let live = false
  let debounce: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let reconnect: ReturnType<typeof setTimeout> | undefined
  let es: EventSource | null = null
  /** When the stream last said anything: ready, ping or changed. */
  let heard = 0
  let retry = 0

  const run = async () => {
    if (stopped || !syncEnabled()) return
    // A push asked for mid-run (a tick in the aisle) runs once more after it,
    // rather than waiting for the next poll, which never comes while live.
    if (running) {
      again = true
      return
    }
    running = true
    try {
      // Not `onResult?.(await sync())`: with no callback that skips the sync.
      const r = await sync()
      onResult?.(r)
    } finally {
      running = false
    }
    if (again) {
      again = false
      void run()
    }
  }

  // Called by the Dexie hooks on any local write.
  scheduleLocalSync = () => {
    if (stopped || !syncEnabled()) return
    clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = undefined
      void run()
    }, PUSH_DEBOUNCE_MS)
  }

  // A tick right before the phone locks: send it now, not on the next open.
  // An ordinary sync, not a keepalive fetch, because the body is the whole
  // store and keepalive caps it at 64 KB. A phone that suspends the page
  // mid-request leaves that request hanging; it is given up after
  // SYNC_TIMEOUT_MS, and the sync asked for on show (queued behind it as
  // `again`) then sends the tick.
  const flush = () => {
    if (debounce === undefined) return
    clearTimeout(debounce)
    debounce = undefined
    void run()
  }

  // Poll only while the stream is not carrying the load, and only while the tab
  // is visible — a backgrounded tab polling a grocery list helps nobody.
  const startPoll = () => {
    if (poll) return
    poll = setInterval(() => {
      if (!live && document.visibilityState === 'visible') void run()
    }, POLL_MS)
  }
  const stopPoll = () => {
    clearInterval(poll)
    poll = undefined
  }

  const drop = () => {
    live = false
    es?.close()
    es = null
  }

  const connect = () => {
    if (stopped || es || !syncEnabled() || typeof EventSource === 'undefined') return
    clearTimeout(reconnect)
    reconnect = undefined
    let source: EventSource
    try {
      source = new EventSource(`${ENDPOINT}/events?device=${encodeURIComponent(deviceId())}`, {
        withCredentials: true,
      })
    } catch {
      startPoll()
      return
    }
    es = source
    // Counted from the attempt, so a stream that never says ready is dropped
    // by the watchdog too.
    heard = Date.now()
    const hear = () => {
      if (es === source) heard = Date.now()
    }
    source.addEventListener('ready', () => {
      if (es !== source) return
      hear()
      live = true
      retry = 0
      // Anything the other device sent while this one had no stream was never
      // announced. The first stream too: a change can land between the
      // startup sync and this ready.
      void run()
    })
    source.addEventListener('ping', hear)
    source.addEventListener('changed', () => {
      hear()
      void run()
    })
    source.onerror = () => {
      // A stream already replaced; its replacement has its own handlers.
      if (es !== source) return
      // EventSource retries on its own, but not after the server closes the
      // stream cleanly, and never with a backoff. Take it over: back off to a
      // minute so a signed-out or restarting server is not hammered, and lean
      // on the poll in the meantime.
      drop()
      if (stopped) return
      retry = Math.min(retry + 1, 6)
      clearTimeout(reconnect)
      reconnect = setTimeout(connect, Math.min(1_000 * 2 ** retry, 60_000))
    }
  }

  /** Replace a stream quiet for longer than `quietFor`; its ready syncs what
   *  it missed. Opens one at once if there is none, ahead of any backoff. */
  const renew = (quietFor: number) => {
    if (es && Date.now() - heard > quietFor) drop()
    connect()
  }

  // The watchdog. Only for a stream that is open and quiet: one that failed is
  // on the backoff above. The poll covers while the new stream opens, and its
  // ready runs the sync. Throttled or frozen with the page in the background,
  // which is fine: onVisibility checks again the moment it is back.
  const watch = setInterval(() => {
    if (es && Date.now() - heard > STALE_MS) renew(STALE_MS)
  }, WATCH_MS)

  const onVisibility = () => {
    if (document.visibilityState !== 'visible') {
      flush()
      return
    }
    renew(STALE_ON_SHOW_MS)
    void run()
  }
  const onOnline = () => {
    renew(STALE_ON_SHOW_MS)
    void run()
  }

  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', flush)
  window.addEventListener('online', onOnline)
  startPoll()
  // A never-chosen device learns whether it is signed in first, and only then
  // opens the stream — connect() bails while sync is off.
  void resolveSyncDefault().then(() => {
    if (stopped) return
    connect()
    void run()
  })

  return () => {
    stopped = true
    scheduleLocalSync = null
    clearTimeout(debounce)
    clearTimeout(reconnect)
    clearInterval(watch)
    stopPoll()
    drop()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', flush)
    window.removeEventListener('online', onOnline)
  }
}
