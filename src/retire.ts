import { db, isLive, newUid, type List } from './db'
import { DEFAULT_LIST_NAME, DEFAULT_LIST_UID } from './lists'
import { subListRoot } from './move'
import { sharedListUids } from './people'
import { boundAccount } from './account'
import { keepingStamps, syncEnabled } from './sync'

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
 * it acts on the agreed state. It is a repair, so it follows fold.ts's rules:
 *
 * 1. IT LOSES TO EVERY REAL EDIT. Each write is stamped one past the version it
 *    changed (keepingStamps), never with this device's clock. An edit made on a
 *    phone that was offline, or on an older build, still wins when it arrives;
 *    if that edit parks the row again, the next run moves it again, edit and all.
 * 2. NOTHING IS DROPPED OR MERGED. A parked row moves as itself (same uid), even
 *    when the sub-list has the same line: a merge deletes a row, and two devices
 *    retiring at once could each delete the copy the other kept.
 * 3. TWO DEVICES MAKE ONE SUB-LIST. With sync on, the sub-list's uid is derived
 *    from the account, the parent list and the name, so two devices retiring
 *    the same rows before either has pushed create the same row, not two
 *    "Next Time" lists. It is a real creation (stamped now): rows are about to
 *    move into it, so a delete of an earlier one elsewhere must not strand
 *    them. If that uid is here but renamed, hidden or moved, a fresh uid is used.
 * 4. SHARED LISTS ARE LEFT ALONE. A row parked on a list other people use stays
 *    where it is (it shows on the list, since nothing hides parked rows now);
 *    moving it to this account's own sub-list would take it from them. When the
 *    shares can't be fetched, nothing moves until a later sync.
 * 5. THE RENAME HAPPENS ONCE PER DEVICE (`mise.retire.named`), so someone who
 *    names the list "My list" again keeps it.
 *
 * Safe to run any number of times.
 */

/** What the parked rows' new sub-list is called, by the kind they were parked on. */
const PARKED_NAME: Partial<Record<List['kind'], string>> = { grocery: 'Next Time', tasks: 'Someday' }
const FALLBACK_NAME = 'Saved for Later'

/** Device-local: this device has checked the default name once. */
const NAMED_KEY = 'mise.retire.named'

function readFlag(): boolean {
  try {
    return localStorage.getItem(NAMED_KEY) === '1'
  } catch {
    return false
  }
}
function setFlag(): void {
  try {
    localStorage.setItem(NAMED_KEY, '1')
  } catch {
    /* Private mode: the check runs again next time, and is a no-op by then. */
  }
}

/** The same uid on every device of one account for one parent and name (rule 3). */
export async function retiredUid(account: string, parentUid: string, name: string): Promise<string> {
  const text = `mise.retired\n${account}\n${parentUid}\n${name.trim().toLowerCase()}`
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return 'r-' + Array.from(new Uint8Array(hash).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function retireBacklog(): Promise<{ renamed: boolean; moved: number }> {
  let renamed = false
  if (!readFlag()) {
    renamed = await keepingStamps([db.lists], async () => {
      const main = await db.lists.where('uid').equals(DEFAULT_LIST_UID).first()
      if (main?.id == null || main.name.trim().toLowerCase() !== 'my list') return false
      await db.lists.update(main.id, { name: DEFAULT_LIST_NAME, updatedAt: (main.updatedAt ?? 0) + 1 })
      return true
    })
    setFlag()
  }

  const parked = await db.items.filter((i) => !!i.backlog).toArray()
  if (!parked.length) return { renamed, moved: 0 }

  // Rule 4. Sync off means nothing is shared (sharing needs the account).
  const sync = syncEnabled()
  const shared = sync ? await sharedListUids() : new Set<string>()
  if (!shared) return { renamed, moved: 0 }
  const account = sync ? boundAccount() : null
  if (sync && !account) return { renamed, moved: 0 }

  // Worked out before the write, since the uid takes an await outside Dexie's
  // transaction: list id -> where its parked rows go.
  const lists = await db.lists.toArray()
  type Plan = { root: List; name: string; uid: string }
  const plans = new Map<number, Plan>()
  for (const listId of new Set(parked.map((i) => i.listId))) {
    const list = lists.find((l) => l.id === listId)
    if (!list?.uid || !isLive(list)) continue
    const root = subListRoot(list, lists)
    if (!root.uid || shared.has(list.uid) || shared.has(root.uid)) continue
    const name = PARKED_NAME[root.kind] ?? FALLBACK_NAME
    // A sub-list of that name already there (made by hand, or by an earlier
    // run) takes them, whatever its uid.
    const existing = lists.find(
      (l) => isLive(l) && l.kind === root.kind && l.parentUid === root.uid && l.name.trim().toLowerCase() === name.toLowerCase(),
    )
    let uid = existing?.uid
    if (!uid && account) {
      uid = await retiredUid(account, root.uid, name)
      // Renamed or reused since an earlier run: that list is the person's now.
      const was = lists.find((l) => l.uid === uid)
      if (was && !(isLive(was) && was.parentUid === root.uid && was.name.trim().toLowerCase() === name.toLowerCase())) uid = undefined
    }
    uid ??= newUid()
    plans.set(listId, { root, name, uid })
  }
  if (!plans.size) return { renamed, moved: 0 }

  const moved = await keepingStamps([db.lists, db.items], async () => {
    let n = 0
    const idOf = new Map<string, number>()
    for (const [listId, p] of plans) {
      let to = idOf.get(p.uid) ?? (await db.lists.where('uid').equals(p.uid).first())?.id
      if (to == null) {
        const now = Date.now()
        to = await db.lists.add({
          uid: p.uid,
          name: p.name,
          kind: p.root.kind,
          icon: p.root.icon,
          createdAt: now,
          updatedAt: now,
          parentUid: p.root.uid,
        })
      }
      idOf.set(p.uid, to)
      // Read again inside the transaction: a sync may have landed since.
      const rows = await db.items.where('listId').equals(listId).filter((i) => !!i.backlog).toArray()
      for (const row of rows) {
        if (row.id == null) continue
        // Rule 1 and 2: the same row, one past its own version. Its tick and
        // every other field stay as they were.
        await db.items.update(row.id, { listId: to, backlog: false, updatedAt: (row.updatedAt ?? 0) + 1 })
        n++
      }
    }
    return n
  })
  return { renamed, moved }
}
