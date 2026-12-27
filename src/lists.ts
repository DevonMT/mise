import { db, isLive, type Item, type List, type ListKind } from './db'
import { asForwarding } from './fold'
import { keepingStamps, lastSyncedAt, resolveSyncDefault, syncEnabled, withoutSync } from './sync'
import { addItem } from './list'
import { shareRows, sharedListUids, unsubscribe } from './people'
import { itemKeys } from './match'

const ACTIVE_KEY = 'mise.activeList'

/**
 * Make sure at least one list exists and return the id we should open.
 * Dexie only runs .upgrade() when migrating an existing DB, so a fresh
 * install lands on v3 with an empty `lists` table — this covers both.
 */
/**
 * Identities for the lists the app makes on your behalf.
 *
 * DETERMINISTIC, not random, and that is the whole point. A default list is a
 * singleton per account, so every device has to arrive at the SAME identity for
 * it — otherwise the phone mints one Pantry, the laptop mints another, sync
 * does what it is told and unions them, and you have two Pantries that nobody
 * created. Three separate places seed a Pantry (here, the settings path, and
 * the v5 staples migration), each of which was minting its own.
 *
 * A list the user creates still gets a random uid. This is only for the ones
 * the app decides to make, which are exactly the ones that must converge.
 *
 * A fixed list uid must start with `default:`: the platform refuses to share
 * those (every account has one), and this client never sends their tombstones (#682).
 */
export const DEFAULT_LIST_UID = 'default:list'
export const DEFAULT_PANTRY_UID = 'default:pantry'
/** The main list's name until the person renames it (#821; was "My list"). */
export const DEFAULT_LIST_NAME = 'Grocery Trip'

export async function ensureSeed(): Promise<number> {
  // One atomic transaction so concurrent callers (React StrictMode double-mount,
  // or two effects) can't each create a duplicate "Groceries" list.
  return db.transaction('rw', db.lists, async () => {
    // A folded leftover (fold.ts) is often the oldest row, and is hidden.
    const existing = await db.lists.orderBy('id').filter(isLive).first()
    if (existing?.id != null) return existing.id
    // Neutral default — Mise isn't only for groceries. Grocery *kind* (the
    // richest), but the name/icon are the user's to change.
    return db.lists.add({
      name: DEFAULT_LIST_NAME,
      kind: 'grocery',
      icon: 'list',
      createdAt: Date.now(),
      uid: DEFAULT_LIST_UID,
      // The oldest possible version of itself — see the creating hook in sync.ts.
      updatedAt: 0,
    })
  })
}

/**
 * Make sure a Pantry exists, on every install rather than only new ones.
 *
 * It is no longer an optional extra: "things I always have" lives there now,
 * so Settings has nowhere to put them without it. Seeded EMPTY — guessing
 * somebody's staples is worse than an empty list that says what it is for.
 */
export async function ensureDefaultLists(): Promise<void> {
  // A signed-in device that never chose turns sync on here, so the rule below
  // sees it as a device that is about to sync.
  await resolveSyncDefault()
  // A device that is going to sync but never has must NOT seed yet.
  //
  // Seeding now makes a "My list" that then sits beside the "Groceries" the
  // account already had — two grocery lists, one of which nobody asked for, and
  // the second-most common way this app grew duplicates. Wait for the first
  // sync; if it brings lists there is nothing to seed, and if it brings none
  // this runs again and seeds then.
  if (syncEnabled() && lastSyncedAt() == null) return
  await ensureSeed()
  await ensurePantryList()
}

export function readActiveId(): number | null {
  const raw = localStorage.getItem(ACTIVE_KEY)
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) ? n : null
}

export function writeActiveId(id: number): void {
  localStorage.setItem(ACTIVE_KEY, String(id))
}

/** The stored active list, falling back to the first list if it's gone. */
export async function resolveActiveId(): Promise<number> {
  const stored = readActiveId()
  const list = stored != null ? await db.lists.get(stored) : undefined
  if (list && isLive(list)) return stored!
  // Standing on a list that was folded away: follow it to where its items went.
  const forward = list?.foldedInto
    ? await db.lists.where('uid').equals(list.foldedInto).first()
    : undefined
  if (forward?.id != null && isLive(forward)) {
    writeActiveId(forward.id)
    return forward.id
  }
  const id = await ensureSeed()
  writeActiveId(id)
  return id
}

export async function createList(name: string, kind: ListKind, icon?: string): Promise<number> {
  const id = await db.lists.add({
    name: name.trim() || 'Untitled',
    kind,
    icon,
    createdAt: Date.now(),
  })
  return id
}

export async function renameList(id: number, name: string): Promise<void> {
  await db.lists.update(id, { name: name.trim() || 'Untitled' })
}

/** Delete a list and its items, returning both so an Undo can restore them. */
export async function deleteList(id: number): Promise<{ list: List; items: Item[] } | null> {
  const list = await db.lists.get(id)
  if (!list) return null
  const items = await db.items.filter((i) => i.listId === id).toArray()
  await db.items.bulkDelete(items.map((i) => i.id!))
  await db.lists.delete(id)
  return { list, items }
}

/**
 * How a list stands with sharing, for the Manage Lists buttons (#1560).
 * `theirs`: somebody else owns it and shares it with you, so Delete and Merge
 * would delete the owner's items for everyone; it gets Leave List instead.
 * `unknown`: /shares hasn't answered (offline, or still asking) on a device
 * that has had an account, so it could be theirs and nothing that deletes its items is offered.
 */
export type ShareStanding = { kind: 'theirs'; owner: string } | { kind: 'unknown' } | { kind: 'mine' }

export function shareStanding(
  list: Pick<List, 'uid'>,
  rows: Array<{ list_uid: string; mine: boolean; name?: string | null }> | null | undefined,
  mayBeShared: boolean,
): ShareStanding {
  // A seeded list can never be shared (#682), and a row with no uid has never synced.
  if (!list.uid || list.uid.startsWith('default:')) return { kind: 'mine' }
  if (rows == null) return mayBeShared ? { kind: 'unknown' } : { kind: 'mine' }
  const theirs = rows.find((r) => r.list_uid === list.uid && !r.mine)
  return theirs ? { kind: 'theirs', owner: theirs.name || 'the owner' } : { kind: 'mine' }
}

/**
 * Leave a list somebody else shares with you (#1560). Its items are the
 * owner's, so this never deletes them: it asks the platform to end the share,
 * then forgets the list and its items on this device without tombstones
 * (keepingStamps), since a tombstone would delete them from the owner's list.
 * All of it runs with no sync in flight (withoutSync): a push after the share
 * ends but before the rows are gone would file a copy of them under this
 * account. It checks /shares first, so it only ever leaves a list somebody
 * else owns; an `ok: false` from /unshare after that (the owner stopped
 * sharing in between) still forgets the copy. An unreachable platform keeps it.
 * Your other devices drop it on their next sync: the platform names the lists
 * that stopped being shared with you (dropLeftLists in sync.ts, #1561).
 * A sub-list of yours under it stays, as a list of its own (subListParent).
 */
const OFFLINE = 'Mise couldn’t connect. Check your connection and try again.'

export async function leaveList(id: number): Promise<{ list: List } | { error: string }> {
  return withoutSync(async () => {
    const list = await db.lists.get(id)
    if (!list) return { error: 'That list is already gone.' }
    if (!list.uid || list.uid.startsWith('default:')) {
      return { error: 'Your own lists can’t be left. Delete it instead.' }
    }
    // Asked again here, not taken from the sheet: a stale "theirs" on a list
    // that is really yours would drop your own list without a tombstone, and
    // the next pull would bring it straight back.
    const rows = await shareRows()
    if (!rows) return { error: OFFLINE }
    if (!rows.some((x) => x.list_uid === list.uid && !x.mine)) {
      return { error: 'This list isn’t shared with you anymore. Close Manage Lists and open it again.' }
    }
    const r = await unsubscribe(list.uid, '')
    if (!r) return { error: OFFLINE }
    await keepingStamps([db.lists, db.items], async () => {
      const ids = (await db.items.where('listId').equals(id).primaryKeys()) as number[]
      await db.items.bulkDelete(ids)
      await db.lists.delete(id)
    })
    return { list }
  })
}

export async function restoreList(snapshot: { list: List; items: Item[] }): Promise<void> {
  await db.lists.add(snapshot.list)
  if (snapshot.items.length) await db.items.bulkAdd(snapshot.items)
}

/**
 * Move every item from `sourceId` into `targetId`, reusing addItem() so
 * duplicates merge by canonical key + unit exactly as they do anywhere else.
 * The source list is deleted. Returns how many items moved.
 */
export async function mergeInto(sourceId: number, targetId: number): Promise<number> {
  if (sourceId === targetId) return 0
  const rows = await db.items.filter((i) => i.listId === sourceId).toArray()
  for (const r of rows) {
    await addItem({
      listId: targetId,
      displayName: r.displayName,
      canonicalKey: r.canonicalKey,
      quantity: r.quantity,
      unit: r.unit,
      section: r.section,
      backlog: r.backlog,
      dueAt: r.dueAt,
      notes: r.notes,
    })
  }
  await db.items.bulkDelete(rows.map((i) => i.id!))
  await db.lists.delete(sourceId)
  return rows.length
}

/** The list a recipe or an AI capture should land on. */
export async function defaultGroceryListId(preferred: number): Promise<number | null> {
  const p = await db.lists.get(preferred)
  if (p?.kind === 'grocery' && isLive(p)) return preferred
  // The list the main list's groceries moved to when it was shared (#719):
  // the main list is still first by id, and empty.
  const moved = await movedMainList()
  if (moved?.id != null) return moved.id
  const first = await db.lists.filter((l) => l.kind === 'grocery' && isLive(l)).first()
  return first?.id ?? null
}

/** The live grocery list the main list's rows moved to (#719), if any. */
export async function movedMainList(): Promise<List | undefined> {
  const main = await db.lists.where('uid').equals(DEFAULT_LIST_UID).first()
  if (!main?.movedTo || main.movedTo.startsWith('default:')) return undefined
  const to = await db.lists.where('uid').equals(main.movedTo).first()
  return to && isLive(to) && to.kind === main.kind && !to.parentUid ? to : undefined
}

/* ---- The pantry loop ------------------------------------------------ */

/**
 * Push everything marked "out" in a pantry list onto a grocery list.
 * They stay marked out — you haven't actually bought them yet. Buying is what
 * restocks them (see restockFromPurchase).
 */
export async function addOutToGroceries(
  pantryId: number,
  groceryId: number,
): Promise<number> {
  const out = await db.items.filter((i) => i.listId === pantryId && !!i.checked).toArray()
  for (const p of out) {
    await addItem({
      listId: groceryId,
      displayName: p.displayName,
      canonicalKey: p.canonicalKey,
      quantity: p.quantity,
      unit: p.unit,
      section: p.section,
    })
  }
  return out.length
}

/**
 * Closing the loop: clearing checked-off groceries means "I bought these", so
 * anything they match in a pantry goes back to in-stock. Returns the pantry
 * rows we flipped so an Undo can put them back.
 */
export async function restockFromPurchase(bought: Item[]): Promise<Item[]> {
  if (!bought.length) return []
  const keys = new Set(bought.flatMap((b) => [...itemKeys(b)]))
  const pantryIds = new Set(
    (await db.lists.filter((l) => l.kind === 'pantry' && isLive(l)).toArray()).map((l) => l.id!),
  )
  if (!pantryIds.size) return []

  const flipped = await db.items
    .filter((i) => {
      if (!pantryIds.has(i.listId) || !i.checked) return false
      for (const k of itemKeys(i)) if (keys.has(k)) return true
      return false
    })
    .toArray()
  for (const f of flipped) await db.items.update(f.id!, { checked: false })
  return flipped
}

/**
 * Every key an in-stock pantry item answers to, for a recipe to be checked
 * against (use isStaple() from parse.ts to test a line, as with getStapleKeys).
 *
 * In stock means on a live pantry list and not marked out: a marked-out item is
 * what you want bought, so it must not suppress the recipe's line.
 */
export async function getInStockKeys(): Promise<Set<string>> {
  const pantryIds = new Set(
    (await db.lists.filter((l) => l.kind === 'pantry' && isLive(l)).toArray()).map((l) => l.id!),
  )
  if (!pantryIds.size) return new Set()
  const rows = await db.items.filter((i) => pantryIds.has(i.listId) && !i.checked && !i.pending).toArray()
  return new Set(rows.flatMap((i) => [...itemKeys(i)]))
}

/**
 * Flag a pantry item as "always on hand", or clear it.
 *
 * The flag, not the item: clearing it keeps the pantry row and its stock
 * tracking, it only stops the recipe skip from being silent (see
 * `getStapleKeys`, and `Item.alwaysHave` for why it is independent of
 * `checked`).
 */
export async function setAlwaysHave(id: number, on: boolean): Promise<void> {
  await db.items.update(id, { alwaysHave: on })
}

export async function undoRestock(flipped: Item[]): Promise<void> {
  for (const f of flipped) await db.items.update(f.id!, { checked: true })
}

/**
 * The Pantry list, made if it isn't there yet.
 *
 * Every install gets one now — the pantry is where "things I always have"
 * lives, and Settings needs somewhere to put them. Reuses an existing pantry
 * list rather than making a second, and is a transaction so two callers racing
 * (StrictMode's double mount, or a sync arriving at the same moment) cannot
 * each create one.
 */
export async function ensurePantryList(): Promise<number> {
  return db.transaction('rw', db.lists, async () => {
    // The shared singleton first: a leftover random-uid Pantry can have a lower
    // id, and `.first()` alone would pick it over the one every device shares.
    const pantries = await db.lists.filter((l) => l.kind === 'pantry' && isLive(l)).toArray()
    const existing = pantries.find((l) => l.uid === DEFAULT_PANTRY_UID) ?? pantries[0]
    if (existing?.id != null) return existing.id
    return db.lists.add({
      name: 'Pantry',
      kind: 'pantry',
      icon: 'pantry',
      createdAt: Date.now(),
      uid: DEFAULT_PANTRY_UID,
      updatedAt: 0,
    })
  })
}

/**
 * Remove duplicate lists that the app created, and only those.
 *
 * The seeders used to mint a random uid each, so two devices each produced
 * their own "Pantry" and sync — correctly doing what it is told — kept both.
 * Deterministic ids stop that happening again, but the duplicates already made
 * carry random ids and will not merge on their own.
 *
 * DELIBERATELY TIMID. It removes a list only when ALL of these hold:
 *
 *   - it is EMPTY. Nothing is ever merged, moved or overwritten, so the worst
 *     case is that an empty list survives that could have gone.
 *   - it is not the only list of its kind, and not the oldest of them.
 *   - its name is one the app itself uses. A second Pantry called "Freezer" is
 *     something you made on purpose.
 *
 * Anything with items in it is left alone and reported, because merging two
 * lists somebody filled is a decision for them, not a repair to run at startup.
 * The one exception, the legacy "My list" / "Pantry" with items beside the
 * shared `default:` list, is folded after a sync instead (fold.ts), and a list
 * it has folded (`foldedInto`) is never touched here: it is a forwarding
 * address and has to stay.
 */
// Not "grocery trip" (#821): the app never made one with a random uid, and it
// is exactly what someone names a second list, which dedupe would then delete.
export const APP_MADE_NAMES = new Set(['my list', 'pantry', 'groceries'])

export async function dedupeDefaultLists(): Promise<{
  removed: string[]
  leftAlone: string[]
}> {
  const removed: string[] = []
  const leftAlone: string[] = []

  const lists = (await db.lists.orderBy('id').toArray()).filter(isLive)
  const byKind = new Map<string, typeof lists>()
  for (const l of lists) {
    const arr = byKind.get(l.kind) ?? []
    arr.push(l)
    byKind.set(l.kind, arr)
  }

  for (const [, group] of byKind) {
    if (group.length < 2) continue
    // The shared singleton wins, then the oldest. A `default:` uid is the SAME
    // record on every device, so deleting it here tombstones it everywhere —
    // and the phone, told its main list was deleted, drops the list and
    // strands every item on it. That happened on 2026-09-28: a browser whose
    // own random-uid "My list" was older kept that one and tombstoned
    // default:list. Deleting a random-uid duplicate touches only itself.
    const isDefault = (l: (typeof group)[number]) => !!l.uid?.startsWith('default:')
    const [, ...rest] = group.sort(
      (a, b) => Number(isDefault(b)) - Number(isDefault(a)) || (a.id ?? 0) - (b.id ?? 0),
    )
    // Lists shared to this user, or shared out by them, look just like a
    // leftover: same name and kind, a random uid. They are not ours to delete
    // (the list would come straight back and be deleted again every sync).
    // Fetched once, lazily; if it cannot be fetched nothing is touched.
    let sharedUids: Set<string> | null | undefined
    for (const dup of rest) {
      if (dup.id == null || isDefault(dup)) continue
      // A sub-list (#808) is always one the person, or a move, made on purpose.
      if (dup.parentUid) continue
      if (!APP_MADE_NAMES.has(dup.name.trim().toLowerCase())) continue
      if (sharedUids === undefined) sharedUids = await sharedListUids()
      if (sharedUids === null || (dup.uid && sharedUids.has(dup.uid))) continue
      const count = await db.items.where('listId').equals(dup.id).count()
      if (count > 0) {
        leftAlone.push(dup.name)
        continue
      }
      // A list this device has held folded, un-folded since by a rename on a
      // stale copy (#684): a delete would strand a late add that still names
      // it. Hidden again as the forwarding address instead, which looks the same.
      const forwarding = asForwarding(dup)
      if (forwarding) {
        // update, not put: a no-op if the row went meanwhile (a clear, #278).
        await db.lists.update(dup.id, { foldedInto: forwarding.foldedInto, name: forwarding.name })
        removed.push(dup.name)
        continue
      }
      // The delete hook writes a tombstone, so the removal reaches the other
      // devices instead of the duplicate coming straight back on the next pull.
      await db.lists.delete(dup.id)
      removed.push(dup.name)
    }
  }
  return { removed, leftAlone }
}
