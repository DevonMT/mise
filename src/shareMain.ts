import { db, isLive } from './db'
import {
  APP_MADE_NAMES,
  DEFAULT_LIST_NAME,
  DEFAULT_LIST_UID,
  movedMainList,
  readActiveId,
  writeActiveId,
} from './lists'
import { shareRows, subscribe } from './people'
import { sync, syncEnabled } from './sync'

/**
 * Editing the main list together (#719).
 *
 * The main list is `default:list` in every account, and the wire names a list
 * by uid alone, so the platform can never keep it in step with anybody (#682).
 * What can be shared is a list with a uid of its own. So Edit Together on the
 * main list makes one and moves the groceries onto it:
 *
 * 1. SYNC FIRST, and stop if it fails. The move re-stamps every row with this
 *    device's clock, so it has to start from the agreed rows: moved from a
 *    stale copy, it would beat a tick or an edit another device already sent.
 * 2. ONE TRANSACTION makes the list (a random uid from the creating hook) and
 *    moves the rows. A move is an UPDATE of `listId`, as in move.ts: the row
 *    keeps its uid, its tick and every other field, and takes an ordinary
 *    fresh stamp, because it is a real choice made now. Nothing is merged or
 *    deleted, so there is no tombstone and nothing another device could drop.
 *    The cost of the fresh stamp: a tick, edit or delete made on a device that
 *    was offline BEFORE the move, and sent after it, loses to the move (a row
 *    cleared there comes back, on the new list). Stamping one past the old
 *    version instead would let those win but split the rows across two lists.
 * 3. THE MAIN LIST STAYS, empty, and says where its rows went (`movedTo`). It
 *    can't be deleted (its tombstone never travels) and an offline device or
 *    an older build may still add to it. Those rows show there, on that list,
 *    and are never lost. The account's other devices follow `movedTo` once
 *    (`followMainMove`), recipe adds prefer it (`defaultGroceryListId`), and a
 *    second Edit Together on the main list moves its rows onto that same list
 *    instead of making another, but only while that list still has the name
 *    the move gave it and is shared with nobody except the person picked now.
 *    Renamed, or shared with somebody else, it is a list with its own purpose
 *    and its own people: the rows get a new list, and `movedTo` points there.
 * 4. SUB-LISTS GO TOO, except one somebody else shares with you: its record
 *    is theirs, and a new `parentUid` would be filed in their account. So
 *    /shares must answer first, as in fold.ts and retire.ts.
 * 5. SYNC AGAIN, THEN SUBSCRIBE. The platform only shares a list it holds
 *    under this account. If either step fails the groceries are already on the
 *    new list, which shares the ordinary way, so trying again is safe.
 *
 * Only `default:list`. The pantry stays one per account: adds from recipes and
 * the ingredient sheet go to `default:pantry` by uid.
 */

export interface Moved {
  listId: number
  uid: string
  /** The name of the list the rows are on. */
  name: string
  /** True when the rows joined the list an earlier move made. */
  reused: boolean
}

export interface MoveRules {
  /** Uids of lists somebody else shares with this account. */
  notMine?: Set<string>
  /** Whether the list an earlier move made may take these rows too. */
  mayReuse?: (uid: string) => boolean
}

/** The name the move gives its list. An app-made name ("My list",
 *  "Groceries") on a random-uid list is what dedupeDefaultLists, here and in
 *  older builds, deletes when empty. */
const movedName = (main: string) => (APP_MADE_NAMES.has(main.trim().toLowerCase()) ? DEFAULT_LIST_NAME : main)

export type ShareMainResult =
  | ({ ok: true } & Moved)
  /** `moved` is set when the groceries are on the new list but it isn't shared yet. */
  | { ok: false; message: string; moved?: Moved }

/** Whether Edit Together on this list goes through the move. */
export const isMainList = (uid: string | null | undefined): boolean => uid === DEFAULT_LIST_UID

/** Device-local: the `movedTo` this device has already followed, or made. */
const FOLLOWED_KEY = 'mise.mainFollowed'

function setFollowed(uid: string): void {
  try {
    localStorage.setItem(FOLLOWED_KEY, uid)
  } catch {
    /* Private mode: the device may follow the same move once more. */
  }
}

/**
 * Steps 2 to 4 alone: the list the rows are on now, and every row of the main
 * list on it. Null when `listId` is not the live main list (a second tap on
 * the new list, or a merge changed it).
 */
export async function moveMainToNewList(listId: number, rules: MoveRules = {}): Promise<Moved | null> {
  const notMine = rules.notMine ?? new Set<string>()
  return db.transaction('rw', db.lists, db.items, async () => {
    const main = await db.lists.get(listId)
    if (!main || !isMainList(main.uid) || !isLive(main)) return null
    const name = movedName(main.name)
    // Moved before (here or on another device): the same list takes the rest
    // while it is still that list (step 3). Never one somebody else owns,
    // which can't happen through this app but would file these rows with them.
    const before = await movedMainList()
    const reused =
      !!before?.uid && !notMine.has(before.uid) && before.name === name && (rules.mayReuse?.(before.uid) ?? true)
    let id = reused ? before!.id : undefined
    if (id == null) {
      id = await db.lists.add({ name, kind: main.kind, icon: main.icon, createdAt: Date.now() })
    }
    const uid = (await db.lists.get(id))?.uid
    if (!uid) throw new Error('Mise couldn’t make the new list. Try again.')
    if (main.movedTo !== uid) await db.lists.update(listId, { movedTo: uid })
    for (const row of await db.items.where('listId').equals(listId).toArray()) {
      if (row.id != null) await db.items.update(row.id, { listId: id })
    }
    const subs = await db.lists
      .filter((l) => l.parentUid === main.uid && isLive(l) && !!l.uid && !notMine.has(l.uid))
      .toArray()
    for (const sub of subs) if (sub.id != null) await db.lists.update(sub.id, { parentUid: uid })
    return { listId: id, uid, name, reused }
  })
}

export async function shareMainList(listId: number, to: string): Promise<ShareMainResult> {
  if (!syncEnabled()) {
    return { ok: false, message: 'Turn on Sync in Settings to edit a list together.' }
  }
  const first = await sync()
  if (!first.ok) return { ok: false, message: first.message }
  const shares = await shareRows()
  if (!shares) {
    return { ok: false, message: 'Mise couldn’t check your shared lists. Check your connection and try again.' }
  }

  const moved = await moveMainToNewList(listId, {
    notMine: new Set(shares.filter((s) => !s.mine).map((s) => s.list_uid)),
    // Nobody on it but the person picked now.
    mayReuse: (uid) => shares.every((s) => s.list_uid !== uid || (s.mine && s.id === to)),
  })
  if (!moved) return { ok: false, message: 'That list changed. Close this and try again.' }
  writeActiveId(moved.listId)
  setFollowed(moved.uid)

  const second = await sync()
  if (!second.ok) {
    return {
      ok: false,
      moved,
      message: 'Your items are on a new list, but it isn’t shared yet. Tap Edit Together again.',
    }
  }
  const r = await subscribe(moved.uid, to)
  if ('ok' in r) return { ok: true, ...moved }
  return { ok: false, moved, message: r.error ?? 'Couldn’t share that list. Try again.' }
}

/**
 * After a sync: another device shared the main list, so this one goes where
 * the groceries went. Once per device per move, and only while it stands on
 * the main list with nothing on it, so someone who opens the empty main list
 * again afterwards stays there. Returns the list to open, or null. The caller
 * skips it while a sheet is open (App): a sheet saves to the list under it.
 */
export async function followMainMove(): Promise<number | null> {
  const to = await movedMainList()
  if (to?.id == null || !to.uid) return null
  let followed: string | null = null
  try {
    followed = localStorage.getItem(FOLLOWED_KEY)
  } catch {
    return null
  }
  if (followed === to.uid) return null
  const main = await db.lists.where('uid').equals(DEFAULT_LIST_UID).first()
  if (main?.id == null || readActiveId() !== main.id) return null
  if (await db.items.where('listId').equals(main.id).count()) return null
  // Only now: a device standing somewhere else follows when it next stands here.
  setFollowed(to.uid)
  writeActiveId(to.id)
  return to.id
}
