import type Dexie from 'dexie'
import { db, isLive, newUid, type List, type SyncKind } from './db'
import { keepingStamps, leftListUids, serverDeletedAt, signedInAsBound, sync, syncEnabled, withoutSync } from './sync'
import { boundAccount } from './account'
import { listsSharedWithMe } from './people'

/**
 * Local backup. Mise stores everything in on-device IndexedDB, so with sync
 * off a browser eviction or clear wipes it with no recourse, unless you have
 * an export. This is that safety net: dump every table to JSON, and restore
 * what is missing from it (importAll).
 */

export interface Backup {
  mise: 1
  exportedAt: number
  items: unknown[]
  recipes: unknown[]
  staples: unknown[]
  catalog: unknown[]
  lists: unknown[]
}

export async function exportAll(): Promise<Backup> {
  const [items, recipes, staples, catalog, lists] = await Promise.all([
    db.items.toArray(),
    db.recipes.toArray(),
    db.staples.toArray(),
    db.catalog.toArray(),
    db.lists.toArray(),
  ])
  return { mise: 1, exportedAt: Date.now(), items, recipes, staples, catalog, lists }
}

export interface RestoreCounts {
  /** Rows added back from the file. Rows already here are never counted. */
  items: number
  recipes: number
  catalog: number
  lists: number
  /** Items in the file left out because their list is someone else's,
   *  shared with you now or before. */
  skipped: number
}

/**
 * Restore from a backup file (#713, #1031).
 *
 * What a restore means, synced or not: every row in the file that this device
 * doesn't have now comes back (deleted since the backup, or never here), and
 * every row it does have is left exactly as it is, even where the file's copy
 * differs. Nothing is removed or changed. Running it twice adds nothing the
 * second time. Lists somebody else shares with you are left out, with their
 * items: they are that account's, and a row put back there would land in it.
 *
 * Rows are matched by uid, never by the local id the file carries: that id is
 * a counter on the device that made the backup, and on any other device it
 * names an unrelated row (the old bulkPut overwrote those). A row that is here
 * keeps its own stamp, so an older copy in the file never overwrites a newer
 * edit: a backup from before recipe methods used to replace each recipe with
 * a fresh stamp and wipe its methods everywhere (#1031).
 *
 * How a row brought back is stamped depends on what this device knows:
 *
 * - Sync on: the restore runs after a good sync and refuses without one, so
 *   "missing" means missing from the account. The row is stamped now, and
 *   past any delete this device or the server's last answer knows of, so it
 *   stays back on every device.
 * - Sync off: the account may hold newer edits this device has never seen, so
 *   the row keeps the file's stamp (past this device's own delete of it, if
 *   any). When sync goes on, last-write-wins decides: an edit made since the
 *   backup still wins (Fable, #1062).
 *
 * Lists shared with you are known from /shares: with sync on it must answer
 * (the restore refuses otherwise); with sync off it is asked only when the
 * bound account is the one signed in, and a failure leaves nothing out.
 */
export async function importAll(json: string): Promise<RestoreCounts> {
  let data: Partial<Backup>
  try {
    data = JSON.parse(json)
  } catch {
    throw new Error(NOT_A_BACKUP)
  }
  if (!data || data.mise !== 1) throw new Error(NOT_A_BACKUP)

  const live = syncEnabled()
  if (live) {
    const r = await sync()
    if (!r.ok) throw new Error(`Restore needs a sync first. ${r.message}`)
  }
  // A device that has never had an account holds no one else's lists.
  let theirs = new Set<string>()
  if (live) {
    // Just synced as the bound account, so /shares answers for it.
    const got = await listsSharedWithMe()
    if (!got) throw new Error('Restore needs to check which lists are shared with you. Check your connection and try again.')
    // One you left, or that stopped being shared with you, is still theirs
    // (#1561): put back, the next sync would only drop it again.
    theirs = new Set([...got, ...leftListUids()])
  } else if (boundAccount() && (await signedInAsBound())) {
    // Sync off: /shares answers for whoever is signed in, so only when that
    // is the bound account; and never a refusal (an expired session, ended
    // access, offline). Rows restored with sync off keep the file's stamps,
    // so nothing is left out then (Fable round 2).
    theirs = (await listsSharedWithMe()) ?? new Set()
  }
  // No merge may land between reading what is here and adding what is not.
  return withoutSync(() => restoreRows(data, { live, theirs }))
}

const NOT_A_BACKUP = 'That doesn’t look like a Mise backup file.'

type Row = Record<string, unknown> & { id?: number; uid?: string; updatedAt?: number }
const rows = (x: unknown): Row[] =>
  Array.isArray(x) ? x.filter((r): r is Row => !!r && typeof r === 'object' && !Array.isArray(r)) : []
const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : undefined)

async function restoreRows(
  data: Partial<Backup>,
  { live, theirs }: { live: boolean; theirs: Set<string> },
): Promise<RestoreCounts> {
  const out: RestoreCounts = { items: 0, recipes: 0, catalog: 0, lists: 0, skipped: 0 }
  const tables = [db.lists, db.items, db.recipes, db.catalog, db.tombstones]
  // Sync off: the rows carry their own stamps (and so their own uids: the
  // hook mints none inside keepingStamps).
  const write = live
    ? <T>(fn: () => Promise<T>) => db.transaction('rw', tables, fn)
    : <T>(fn: () => Promise<T>) => keepingStamps(tables, fn)
  await write(async () => {
    const tombs = new Map<string, { id?: number; deletedAt: number }>()
    for (const t of await db.tombstones.toArray()) tombs.set(`${t.kind}|${t.uid}`, t)

    /** Add a row back with no local id, stamped as the header says. */
    const addBack = async (kind: SyncKind, table: Dexie.Table, row: Row, extra: Row = {}) => {
      const { id: _id, ...body } = row
      const uid = str(row.uid)
      const tomb = uid ? tombs.get(`${kind}|${uid}`) : undefined
      const file = Number(row.updatedAt) || 0
      let stamp: Row
      if (live) {
        // The creating hook stamps now, past this floor.
        const server = uid ? serverDeletedAt(kind, uid) : undefined
        const floor = Math.max(file, tomb?.deletedAt ?? 0, server ?? 0)
        stamp = { updatedAt: floor || undefined }
      } else {
        stamp = { uid: uid ?? newUid(), updatedAt: Math.max(file || 1, (tomb?.deletedAt ?? 0) + 1) }
      }
      const id = await table.add({ ...body, ...extra, ...stamp })
      // Back now, so the delete is no longer this device's to send.
      if (tomb?.id != null) await db.tombstones.delete(tomb.id)
      return id as number
    }

    // Lists first: items name their list by the file's local id.
    const listIdFor = new Map<number, number>()
    const sharedToMe = new Set<number>()
    const here = await db.lists.toArray()
    for (const l of rows(data.lists)) {
      const uid = str(l.uid)
      if (uid && theirs.has(uid)) {
        if (typeof l.id === 'number') sharedToMe.add(l.id)
        continue
      }
      // A backup from before sync (v4) has no uids: match a live list by name and kind.
      let local: List | undefined = uid
        ? here.find((h) => h.uid === uid)
        : here.find((h) => isLive(h) && h.name === l.name && h.kind === l.kind)
      if (!local) {
        const id = await addBack('list', db.lists as unknown as Dexie.Table, l)
        local = await db.lists.get(id)
        if (!local) continue
        here.push(local)
        out.lists++
      }
      if (typeof l.id === 'number' && local.id != null) listIdFor.set(l.id, local.id)
    }

    for (const it of rows(data.items)) {
      if (typeof it.listId === 'number' && sharedToMe.has(it.listId)) {
        const uid = str(it.uid)
        if (!uid || !(await db.items.where('uid').equals(uid).count())) out.skipped++
        continue
      }
      const listId = typeof it.listId === 'number' ? listIdFor.get(it.listId) : undefined
      // An item whose list isn't in the file has nowhere it belongs.
      if (listId == null) continue
      const uid = str(it.uid)
      const have = uid
        ? await db.items.where('uid').equals(uid).count()
        : await db.items.where('listId').equals(listId).filter((i) => i.canonicalKey === it.canonicalKey).count()
      if (have) continue
      await addBack('item', db.items as unknown as Dexie.Table, it, { listId })
      out.items++
    }

    for (const r of rows(data.recipes)) {
      const uid = str(r.uid)
      const have = uid
        ? await db.recipes.where('uid').equals(uid).count()
        : await db.recipes.filter((x) => x.title === r.title).count()
      if (have) continue
      await addBack('recipe', db.recipes as unknown as Dexie.Table, r)
      out.recipes++
    }

    for (const c of rows(data.catalog)) {
      const uid = str(c.uid)
      const key = str(c.canonicalKey)
      // One row per product: the key is unique, whatever uid holds it here.
      if (uid && (await db.catalog.where('uid').equals(uid).count())) continue
      if (key && (await db.catalog.where('canonicalKey').equals(key).count())) continue
      await addBack('catalog', db.catalog as unknown as Dexie.Table, c)
      out.catalog++
    }

    // Staples became pantry rows in v5 (db.ts); a file from before that holds
    // them as staples, which migrateStaples would only clear again. Each is a
    // new row (a new uid), so nothing it could overwrite.
    const pantry =
      (await db.lists.where('uid').equals('default:pantry').first()) ??
      (await db.lists.toArray()).find((l) => isLive(l) && l.kind === 'pantry')
    if (pantry?.id != null && !(pantry.uid && theirs.has(pantry.uid))) {
      for (const st of rows(data.staples)) {
        const key = str(st.canonicalKey)
        if (!key) continue
        if (await db.items.where('listId').equals(pantry.id).filter((i) => i.canonicalKey === key).count()) continue
        await db.items.add({
          listId: pantry.id,
          displayName: str(st.displayName) ?? key,
          canonicalKey: key,
          section: 'pantry',
          checked: false,
          backlog: false,
          alwaysHave: true,
          createdAt: Date.now(),
          ...(live ? {} : { uid: newUid(), updatedAt: Math.max(Number(st.updatedAt) || 0, 1) }),
        })
        out.items++
      }
    }
  })
  return out
}

/** Trigger a file download of the backup (saves to the device's Downloads). */
export async function downloadBackup(): Promise<void> {
  const backup = await exportAll()
  const stamp = new Date(backup.exportedAt).toISOString().slice(0, 10)
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `mise-backup-${stamp}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** What Settings says after a restore. */
export function restoredText(n: RestoreCounts): string {
  const one = (k: number, word: string) => `${k} ${word}${k === 1 ? '' : 's'}`
  const parts = [
    n.items && one(n.items, 'item'),
    n.recipes && one(n.recipes, 'recipe'),
    n.lists && one(n.lists, 'list'),
  ].filter((p): p is string => !!p)
  const left = n.skipped ? ` Left out ${one(n.skipped, 'item')} on lists that belong to someone else.` : ''
  if (!parts.length) return `${left ? 'Everything else' : 'Everything'} in that file is already here.${left}`
  const said = parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`
  return `Added back ${said}. Anything already here was left as it is.${left}`
}
