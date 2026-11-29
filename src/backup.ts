import type Dexie from 'dexie'
import { db, isLive, type List, type SyncKind } from './db'
import { serverDeletedAt, sync, syncEnabled, withoutSync } from './sync'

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
}

/**
 * Restore from a backup file (#713, #1031).
 *
 * What a restore means, synced or not: every row in the file that this device
 * doesn't have now comes back (deleted since the backup, or never here), and
 * every row it does have is left exactly as it is, even where the file's copy
 * differs. Nothing is removed or changed. Running it twice adds nothing the
 * second time.
 *
 * Rows are matched by uid, never by the local id the file carries: that id is
 * a counter on the device that made the backup, and on any other device it
 * names an unrelated row (the old bulkPut overwrote those). A row brought back
 * is stamped now, and past any delete this device or the server's last answer
 * knows of, so it stays back
 * on every device. A row that is here keeps its own stamp, so an older copy in
 * the file never overwrites a newer edit: a backup from before recipe methods
 * used to replace each recipe with a fresh stamp and wipe its methods
 * everywhere (#1031).
 *
 * With sync on, "here" has to mean the account's copy, not a stale phone's, so
 * the restore runs after a good sync and refuses when there isn't one.
 * Otherwise a row edited on another device would look missing and come back
 * from the file with today's stamp, over the edit.
 */
export async function importAll(json: string): Promise<RestoreCounts> {
  let data: Partial<Backup>
  try {
    data = JSON.parse(json)
  } catch {
    throw new Error(NOT_A_BACKUP)
  }
  if (!data || data.mise !== 1) throw new Error(NOT_A_BACKUP)

  if (syncEnabled()) {
    const r = await sync()
    if (!r.ok) throw new Error(`Restore needs a sync first. ${r.message}`)
  }
  // No merge may land between reading what is here and adding what is not.
  return withoutSync(() => restoreRows(data))
}

const NOT_A_BACKUP = 'That doesn’t look like a Mise backup file.'

type Row = Record<string, unknown> & { id?: number; uid?: string; updatedAt?: number }
const rows = (x: unknown): Row[] =>
  Array.isArray(x) ? x.filter((r): r is Row => !!r && typeof r === 'object' && !Array.isArray(r)) : []
const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : undefined)

async function restoreRows(data: Partial<Backup>): Promise<RestoreCounts> {
  const out: RestoreCounts = { items: 0, recipes: 0, catalog: 0, lists: 0 }
  const tables = [db.lists, db.items, db.recipes, db.catalog, db.tombstones]
  await db.transaction('rw', tables, async () => {
    const tombs = new Map<string, { id?: number; deletedAt: number }>()
    for (const t of await db.tombstones.toArray()) tombs.set(`${t.kind}|${t.uid}`, t)

    /** Add a row back: no local id, and a stamp the creating hook moves past
     *  both the file's version and any delete of it this device knows. */
    const addBack = async (kind: SyncKind, table: Dexie.Table, row: Row, extra: Row = {}) => {
      const { id: _id, ...body } = row
      const uid = str(row.uid)
      const tomb = uid ? tombs.get(`${kind}|${uid}`) : undefined
      const theirs = uid ? serverDeletedAt(kind, uid) : undefined
      const floor = Math.max(Number(row.updatedAt) || 0, tomb?.deletedAt ?? 0, theirs ?? 0)
      const id = await table.add({ ...body, ...extra, updatedAt: floor || undefined })
      // Back now, so the delete is no longer this device's to send.
      if (tomb?.id != null) await db.tombstones.delete(tomb.id)
      return id as number
    }

    // Lists first: items name their list by the file's local id.
    const listIdFor = new Map<number, number>()
    const here = await db.lists.toArray()
    for (const l of rows(data.lists)) {
      const uid = str(l.uid)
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
    // them as staples, which migrateStaples would only clear again.
    const pantry =
      (await db.lists.where('uid').equals('default:pantry').first()) ??
      (await db.lists.toArray()).find((l) => isLive(l) && l.kind === 'pantry')
    if (pantry?.id != null) {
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
  if (!parts.length) return 'Everything in that file is already here.'
  const said = parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`
  return `Added back ${said}. Anything already here was left as it is.`
}
