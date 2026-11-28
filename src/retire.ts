import { db, isLive, type List } from './db'
import { DEFAULT_LIST_NAME, DEFAULT_LIST_UID } from './lists'
import { createSubList, moveItems, subListRoot } from './move'

/**
 * Retiring Next time / Someday and the "My list" name (#821).
 *
 * Sub-lists do what the parked tab did, so the tab is gone. Rows an older build
 * parked (`backlog: true`) move to a sub-list named for the old tab, under the
 * list they were parked on, and the main list keeps its rows. The untouched
 * default name becomes "Grocery Trip", which reads right with sub-lists under
 * it; a name the person chose is never changed.
 *
 * Runs at launch when sync is off, and after each good sync when it is on, so
 * it always acts on the agreed state: a stale copy renamed at launch would
 * outvote a rename made on another device. Both writes are real edits with
 * fresh stamps. Safe to run any number of times.
 */

/** What the parked rows' new sub-list is called, by the kind they were parked on. */
const PARKED_NAME: Partial<Record<List['kind'], string>> = { grocery: 'Next Time', tasks: 'Someday' }

export async function retireBacklog(): Promise<{ renamed: boolean; moved: number }> {
  let renamed = false
  const main = await db.lists.where('uid').equals(DEFAULT_LIST_UID).first()
  if (main?.id != null && main.name.trim().toLowerCase() === 'my list') {
    await db.lists.update(main.id, { name: DEFAULT_LIST_NAME })
    renamed = true
  }

  const parked = (await db.items.toArray()).filter((i) => i.backlog && i.id != null)
  if (!parked.length) return { renamed, moved: 0 }
  const lists = await db.lists.toArray()
  const byList = new Map<number, number[]>()
  for (const i of parked) byList.set(i.listId, [...(byList.get(i.listId) ?? []), i.id!])

  let moved = 0
  for (const [listId, ids] of byList) {
    const list = lists.find((l) => l.id === listId)
    if (!list || !isLive(list)) continue
    const root = subListRoot(list, lists)
    const name = PARKED_NAME[list.kind] ?? 'Saved for Later'
    const existing = lists.find(
      (l) =>
        isLive(l) &&
        l.kind === root.kind &&
        l.parentUid === root.uid &&
        l.name.trim().toLowerCase() === name.toLowerCase(),
    )
    const to = existing?.id ?? (await createSubList(root, name))
    if (!existing) lists.push((await db.lists.get(to))!)
    const r = await moveItems(ids, { listId: to, backlog: false })
    moved += r.moved + r.merged
  }
  return { renamed, moved }
}
