import { db, isLive, newUid, type List } from './db'
import { DEFAULT_LIST_NAME, DEFAULT_LIST_UID, readActiveId, writeActiveId } from './lists'
import { subListRoot } from './move'
import { knownShared, movedName, rememberFolded, sharedNow } from './fold'
import { boundAccount } from './account'
import { isApplyingRemote, keepingStamps, syncEnabled } from './sync'

/**
 * Retiring Next time / Someday and the "My list" name (#821).
 *
 * Sub-lists do what the parked tab did, so the tab is gone. Rows an older build
 * parked (`backlog: true`) move to a sub-list named for the old tab, under the
 * list they were parked on, and the main list keeps its rows. The untouched
 * default name becomes "Grocery Trip", which reads right with sub-lists under
 * it; a name the person chose is never changed.
 *
 * Runs inside sync(), right after the legacy fold, so it acts on the agreed
 * state and inside sync's single flight; and at launch on a device with sync
 * off. It is a repair, so it follows fold.ts's rules:
 *
 * 1. IT LOSES TO EVERY REAL EDIT. Each row and the rename are stamped one past
 *    the version they changed (keepingStamps), never with this device's clock.
 *    An edit made on a phone that was offline, or on an older build, still
 *    wins; if it parks the row again, the next run moves it again, edit and all.
 * 2. NOTHING IS DROPPED OR MERGED. A parked row moves as itself (same uid), even
 *    when the sub-list has the same line: a merge deletes a row, and two devices
 *    retiring at once could each delete the copy the other kept.
 * 3. EVERY DEVICE PICKS THE SAME SUB-LIST. The choice is a function of the
 *    agreed state: the derived uid (`retiredUid`: account, parent, name) when
 *    that list is live, under that parent and still so named; else the smallest
 *    uid among the live, unshared sub-lists of that name; else a new list whose
 *    uid is the first derived one (`name`, then `name` + "\n1", "\n2"...) no
 *    list here has. Two devices retiring before either pushes make one list.
 *    The new list is stamped now: rows are about to land in it, so an older
 *    delete of it elsewhere must not strand them.
 * 4. SHARED LISTS ARE LEFT ALONE. Any device with an account asks `/shares`
 *    (fold.ts's `sharedNow`, sync on or off) and moves nothing when it can't.
 *    A row parked on a shared list, or under one, stays where it is (it shows
 *    on the list, since nothing hides parked rows now), and a shared sub-list
 *    never takes rows. Moving them would file one item uid under two accounts.
 *    Only a device that has never had an account treats nothing as shared, and
 *    only it uses a random uid (no other device can make the same list).
 * 5. THE RENAME HAPPENS ONCE PER DEVICE (`mise.retire.named`), so someone who
 *    names the list "My list" again keeps it.
 *
 * Safe to run any number of times.
 */

/** What the parked rows' new sub-list is called, by the kind they were parked on. */
const PARKED_NAME: Partial<Record<List['kind'], string>> = { grocery: 'Next Time', tasks: 'Someday' }
const FALLBACK_NAME = 'Saved for Later'

/** Device-local: this device has checked the default name once. */
export const RETIRE_NAMED_KEY = 'mise.retire.named'

function readFlag(): boolean {
  try {
    return localStorage.getItem(RETIRE_NAMED_KEY) === '1'
  } catch {
    return false
  }
}
function setFlag(): void {
  try {
    localStorage.setItem(RETIRE_NAMED_KEY, '1')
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

const lower = (s: string) => s.trim().toLowerCase()

export async function retireBacklog(): Promise<{ renamed: boolean; moved: number }> {
  // Never inside a merge: it plans from the agreed state, which a merge is still writing.
  if (isApplyingRemote()) return { renamed: false, moved: 0 }

  let renamed = false
  if (!readFlag()) {
    renamed = await keepingStamps([db.lists], async () => {
      const main = await db.lists.where('uid').equals(DEFAULT_LIST_UID).first()
      if (main?.id == null || lower(main.name) !== 'my list') return false
      await db.lists.update(main.id, { name: DEFAULT_LIST_NAME, updatedAt: (main.updatedAt ?? 0) + 1 })
      return true
    })
    setFlag()
  }

  // A cheap look first: most runs have nothing parked.
  const parked = await db.items.filter((i) => !!i.backlog).toArray()
  if (!parked.length) return { renamed, moved: 0 }
  const lists = await db.lists.toArray()
  const sourceOf = (listId: number) => {
    const list = lists.find((l) => l.id === listId)
    if (!list?.uid || !isLive(list)) return null
    const root = subListRoot(list, lists)
    return root.uid ? { list, root } : null
  }

  // Rule 4: by account, not by whether sync is on right now.
  const account = boundAccount()
  // A device with an account retires only inside sync (Fable round 2): with
  // sync off, /shares answers for whoever is signed in, which need not be the
  // bound account, and the rows here are a stale copy. A device with no
  // account retires only with sync off (at launch); its first sync binds it.
  if (account ? !syncEnabled() : syncEnabled()) return { renamed, moved: 0 }
  let shared = new Set<string>()
  if (account) {
    // Rows that sit only on lists known to be shared spare /shares a request.
    const open = parked.some((i) => {
      const s = sourceOf(i.listId)
      return s && !knownShared(s.list.uid!) && !knownShared(s.root.uid!)
    })
    if (!open) return { renamed, moved: 0 }
    const now = await sharedNow()
    if (!now) return { renamed, moved: 0 }
    shared = now
  }
  // The shares took a round trip; a merge may have started meanwhile.
  if (isApplyingRemote()) return { renamed, moved: 0 }

  // Rule 3, worked out before the write (hashing awaits outside Dexie's
  // transaction): list id -> the sub-list its parked rows go to.
  type Plan = { root: List; name: string; uid: string }
  const plans = new Map<number, Plan>()
  // One choice per parent and name: rows parked on a list and on its sub-list
  // share one root, and must not make two "Next Time" lists (no-account path).
  const chosen = new Map<string, string>()
  for (const listId of new Set(parked.map((i) => i.listId))) {
    const s = sourceOf(listId)
    if (!s || shared.has(s.list.uid!) || shared.has(s.root.uid!)) continue
    const { root } = s
    const name = PARKED_NAME[root.kind] ?? FALLBACK_NAME
    const fits = (l: List) =>
      isLive(l) && l.kind === root.kind && l.parentUid === root.uid && lower(l.name) === lower(name) && !!l.uid && !shared.has(l.uid)
    let uid: string | undefined
    if (account) {
      const derived = await retiredUid(account, root.uid!, name)
      if (lists.some((l) => l.uid === derived && fits(l))) uid = derived
    }
    uid ??= lists.filter(fits).map((l) => l.uid!).sort()[0]
    if (!uid && account) {
      // The first derived uid no list here holds: the plain one, then "\n1"...
      for (let n = 0; !uid; n++) {
        const u = await retiredUid(account, root.uid!, n ? `${name}\n${n}` : name)
        if (!lists.some((l) => l.uid === u)) uid = u
      }
    }
    const at = `${root.uid}\n${lower(name)}`
    uid = chosen.get(at) ?? uid ?? newUid()
    chosen.set(at, uid)
    plans.set(listId, { root, name, uid })
  }
  if (!plans.size) return { renamed, moved: 0 }

  const moved = await keepingStamps([db.lists, db.items], async () => {
    let n = 0
    for (const [listId, p] of plans) {
      // Read again inside the transaction, and before any list is made: a sync
      // may have moved or deleted these rows since, and an empty sub-list made
      // for nothing would stay behind.
      const rows = await db.items.where('listId').equals(listId).filter((i) => !!i.backlog).toArray()
      if (!rows.length) continue
      let to = (await db.lists.where('uid').equals(p.uid).first())?.id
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
      for (const row of rows) {
        if (row.id == null) continue
        // Rules 1 and 2: the same row, one past its own version. Its tick and
        // every other field stay as they were.
        await db.items.update(row.id, { listId: to, backlog: false, updatedAt: (row.updatedAt ?? 0) + 1 })
        n++
      }
    }
    return n
  })
  return { renamed, moved }
}

/** The names retiring gives a sub-list, lower-cased. Only these fold as twins. */
const RETIRED_NAMES = new Set([...Object.values(PARKED_NAME), FALLBACK_NAME].map((n) => lower(n!)))

/**
 * Two sub-lists of one retired name under one list (#1043): what rule 3 still
 * allows when two devices race (a hand-made "Next Time" here not yet pushed
 * while another device retires, or each picks a different free derived uid).
 * Both show, and rows split between them.
 *
 * After a sync, on the agreed state, each such set folds into one: the list
 * at the derived uid when it is one of them, else the smallest uid, the same
 * choice rule 3 makes, so every device picks the same one. The others become
 * forwarding addresses like a folded legacy list (fold.ts): marked
 * `foldedInto`, renamed "... (moved)", hidden, never deleted, and their rows
 * move across. A row an older build or an offline phone adds to one later is
 * moved on by fold.ts's forwarding pass at the next sync. Every write is one
 * past its own version (rule 1), so two devices folding the same set write
 * the same rows, and a real edit made since still wins.
 *
 * Only on a device with an account and sync on (rule 4's reasons), and never
 * when the parent or any of the set is shared.
 */
export async function foldTwinSubLists(): Promise<number> {
  if (isApplyingRemote()) return 0
  const account = boundAccount()
  if (!account || !syncEnabled()) return 0

  const twins = (all: List[]) => {
    const groups = new Map<string, List[]>()
    for (const l of all) {
      if (!l.uid || !l.parentUid || l.id == null || !isLive(l) || !RETIRED_NAMES.has(lower(l.name))) continue
      const parent = all.find((p) => p.uid === l.parentUid)
      if (!parent || !isLive(parent) || parent.parentUid || parent.kind !== l.kind) continue
      const k = `${l.parentUid}\n${lower(l.name)}`
      groups.set(k, [...(groups.get(k) ?? []), l])
    }
    return [...groups.values()].filter((g) => g.length > 1)
  }
  const blocked = (g: List[], isShared: (uid: string) => boolean) =>
    isShared(g[0].parentUid!) || g.some((l) => isShared(l.uid!))

  // A cheap look first: almost every sync has none.
  const found = twins(await db.lists.toArray())
  if (!found.some((g) => !blocked(g, knownShared))) return 0
  const shared = await sharedNow()
  if (!shared) return 0
  if (isApplyingRemote()) return 0

  // The keeper of each set, worked out before the write (hashing awaits).
  const keeperOf = new Map<string, string>()
  for (const g of found) {
    if (blocked(g, (u) => shared.has(u))) continue
    const derived = await retiredUid(account, g[0].parentUid!, g[0].name)
    const keeper = g.some((l) => l.uid === derived) ? derived : g.map((l) => l.uid!).sort()[0]
    keeperOf.set(`${g[0].parentUid}\n${lower(g[0].name)}`, keeper)
  }
  if (!keeperOf.size) return 0

  const moveActive: Array<[number, number]> = []
  const folded = await keepingStamps([db.lists, db.items], async () => {
    let n = 0
    // Read again inside: a merge or a tap may have changed them since.
    for (const g of twins(await db.lists.toArray())) {
      const uid = keeperOf.get(`${g[0].parentUid}\n${lower(g[0].name)}`)
      const keeper = g.find((l) => l.uid === uid)
      if (!keeper || keeper.id == null) continue
      for (const l of g) {
        if (l === keeper || l.id == null) continue
        await db.lists.put({ ...l, name: movedName(l.name), foldedInto: keeper.uid, updatedAt: (l.updatedAt ?? 0) + 1 })
        rememberFolded([{ ...l, foldedInto: keeper.uid }])
        for (const it of await db.items.where('listId').equals(l.id).toArray()) {
          await db.items.put({ ...it, listId: keeper.id, updatedAt: (it.updatedAt ?? 0) + 1 })
        }
        moveActive.push([l.id, keeper.id])
        n++
      }
    }
    return n
  })
  // After the commit: the app must not open on a hidden list.
  const active = readActiveId()
  for (const [from, to] of moveActive) if (active === from) writeActiveId(to)
  return folded
}
