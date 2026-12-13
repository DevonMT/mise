/**
 * Editing the main list together (#719), tested against the ways it could
 * lose or double a grocery:
 *
 *   1. the move itself (uids, ticks, sub-lists, no tombstones);
 *   2. a second device that syncs after it, up to date or with offline edits;
 *   3. a sync or a share that fails part-way;
 *   4. two devices sharing at once.
 *
 * The in-memory platform follows devondoes platform/src/mise.ts: POST /state's
 * merge, and POST /lists/:uid/share, which refuses a `default:` uid and a list
 * the account doesn't hold. Devices swap the one IndexedDB, as in fold.test.ts.
 */
import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
})
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {},
           matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } })
;(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class {}

// ---- The platform ------------------------------------------------------------

type Rec = { kind: string; uid: string; updatedAt: number; body: Record<string, unknown> }
type Tomb = { kind: string; uid: string; deletedAt: number }
const server = {
  records: new Map<string, Rec>(),
  tombs: new Map<string, Tomb>(),
  /** list uid -> who it is shared with. */
  shares: new Map<string, string>(),
  shareAsked: [] as string[],
  /** Lists somebody else owns and shares with this account. */
  theirs: new Set<string>(),
}
const key = (x: { kind: string; uid: string }) => `${x.kind}|${x.uid}`

function postState(body: { records: Rec[]; tombstones: Tomb[] }) {
  for (const r of body.records) {
    const cur = server.records.get(key(r))
    if (!cur || r.updatedAt > cur.updatedAt) server.records.set(key(r), structuredClone(r))
  }
  for (const t of body.tombstones) {
    if (t.uid.startsWith('default:')) continue
    const cur = server.tombs.get(key(t))
    server.tombs.set(key(t), { ...t, deletedAt: Math.max(cur?.deletedAt ?? 0, t.deletedAt) })
  }
  for (const [k, t] of server.tombs) {
    const r = server.records.get(k)
    if (r && t.deletedAt >= r.updatedAt) server.records.delete(k)
  }
  return structuredClone({
    records: [...server.records.values()], tombstones: [...server.tombs.values()], variant: null,
  })
}

/** Syncs that fail, counted down: the Nth POST /state from now is refused. */
let failStateAt = 0
let shareDown = false
let sharesDown = false
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
;(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  const u = String(url)
  if (u.endsWith('/state')) {
    if (failStateAt && --failStateAt === 0) throw new Error('offline')
    return json(postState(JSON.parse(String(init!.body))))
  }
  if (u.endsWith('/shares')) {
    if (sharesDown) throw new Error('offline')
    return json({ shares: [
      ...[...server.shares].map(([list_uid, id]) => ({ list_uid, mine: true, id })),
      ...[...server.theirs].map((list_uid) => ({ list_uid, mine: false, id: 'owner' })),
    ] })
  }
  if (u.endsWith('/health')) return json({ variant: null })
  const m = /\/lists\/([^/]+)\/share$/.exec(u)
  if (m) {
    const uid = decodeURIComponent(m[1])
    server.shareAsked.push(uid)
    if (shareDown) throw new Error('offline')
    if (uid.startsWith('default:')) return json({ error: 'Every account has its own copy of this list.' }, 409)
    if (!server.records.has(`list|${uid}`)) return json({ error: 'That is not one of your lists.' }, 404)
    server.shares.set(uid, (JSON.parse(String(init!.body)) as { to: string }).to)
    return json({ ok: true })
  }
  return json({}, 404)
}

const { db, liveLists, subListParent } = await import('./db')
const sync = await import('./sync')
const lists = await import('./lists')
const fold = await import('./fold')
const { shareMainList, moveMainToNewList, isMainList, followMainMove } = await import('./shareMain')

const tick = () => new Promise((r) => setTimeout(r, 5))

// ---- Devices -----------------------------------------------------------------

type Device = { lists: unknown[]; items: unknown[]; tombstones: unknown[]; active?: string }
async function snapshot(): Promise<Device> {
  return structuredClone({
    lists: await db.lists.toArray(), items: await db.items.toArray(),
    tombstones: await db.tombstones.toArray(), active: store.get('mise.activeList'),
  })
}
async function become(d: Device) {
  // Device-local: which move this device has followed.
  store.delete('mise.mainFollowed')
  await sync.keepingStamps([db.lists, db.items, db.tombstones], async () => {
    await db.lists.clear()
    await db.items.clear()
    await db.tombstones.clear()
    await db.lists.bulkAdd(structuredClone(d.lists) as never[])
    await db.items.bulkAdd(structuredClone(d.items) as never[])
    await db.tombstones.bulkAdd(structuredClone(d.tombstones) as never[])
  })
  if (d.active) store.set('mise.activeList', d.active)
  else store.delete('mise.activeList')
}

const KEYS = ['eggs', 'milk', 'oats', 'rice', 'salt', 'tea']

/** One account, synced: the main list with six groceries (milk ticked), a
 *  "Next Time" sub-list holding wine, and a pantry. Returns the main list's id. */
async function account(): Promise<number> {
  server.records.clear()
  server.tombs.clear()
  server.shares.clear()
  server.shareAsked.length = 0
  server.theirs.clear()
  failStateAt = 0
  shareDown = false
  sharesDown = false
  fold.forgetShares()
  await become({ lists: [], items: [], tombstones: [] })
  store.set('mise.sync.enabled', '1')
  const main = await lists.ensureSeed()
  await lists.ensurePantryList()
  for (const k of KEYS) {
    await db.items.add({
      listId: main, displayName: k, canonicalKey: k, section: 'other',
      checked: k === 'milk', backlog: false, createdAt: 1,
    })
  }
  const sub = (await db.lists.add({ name: 'Next Time', kind: 'grocery', createdAt: 2, parentUid: 'default:list' })) as number
  await db.items.add({
    listId: sub, displayName: 'wine', canonicalKey: 'wine', section: 'other',
    checked: false, backlog: false, createdAt: 2,
  })
  lists.writeActiveId(main)
  assert.equal((await sync.sync()).ok, true)
  await tick()
  return main
}

const byUid = async (uid: string) => (await db.lists.where('uid').equals(uid).first())!
const onList = async (id: number) =>
  (await db.items.where('listId').equals(id).toArray()).map((i) => i.canonicalKey).sort()
const serverItems = () => [...server.records.values()].filter((r) => r.kind === 'item')
/** Every grocery on this device, by name: the test for "lost or doubled". */
const everything = async () => (await db.items.toArray()).map((i) => i.canonicalKey).sort()
const ALL = [...KEYS, 'wine'].sort()

// ---- 1. The move -------------------------------------------------------------

test('only the main list goes through the move', () => {
  assert.equal(isMainList('default:list'), true)
  assert.equal(isMainList('default:pantry'), false)
  assert.equal(isMainList('3fc04e98'), false)
  assert.equal(isMainList(null), false)
})

test('Edit Together on the main list: a new list holds the same rows, and it is the one shared', async () => {
  const main = await account()
  const before = await db.items.toArray()

  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.ok(r.uid && !r.uid.startsWith('default:'), 'a uid of its own')

  const made = (await db.lists.get(r.listId))!
  const old = (await db.lists.get(main))!
  assert.equal(made.name, old.name)
  assert.equal(old.movedTo, r.uid, 'the main list says where its rows went')
  assert.equal(made.kind, 'grocery')
  assert.equal(made.parentUid, undefined, 'a top-level list')
  assert.deepEqual(await onList(r.listId), KEYS)
  assert.deepEqual(await onList(main), [], 'the main list stays, empty')
  assert.ok((await liveLists()).some((l) => l.id === main), 'and visible')
  assert.equal(lists.readActiveId(), r.listId, 'the app stands on the new list')

  // The same rows: uid, tick and every other field, only the list and stamp changed.
  for (const b of before.filter((i) => i.listId === main)) {
    const a = (await db.items.get(b.id!))!
    assert.equal(a.uid, b.uid)
    assert.equal(a.checked, b.checked, `${b.canonicalKey} keeps its tick`)
    assert.ok((a.updatedAt ?? 0) > (b.updatedAt ?? 0), 'a real edit, stamped past the old row')
    assert.deepEqual({ ...a, listId: 0, updatedAt: 0 }, { ...b, listId: 0, updatedAt: 0 })
  }
  assert.equal((await db.items.where('canonicalKey').equals('milk').first())!.checked, true)

  // The sub-list goes with the groceries.
  const all = await db.lists.toArray()
  const sub = all.find((l) => l.name === 'Next Time')!
  assert.equal(sub.parentUid, r.uid)
  assert.equal(subListParent(sub, all)?.id, r.listId)
  assert.deepEqual(await onList(sub.id!), ['wine'])

  // The platform: asked once, for the new list, after it held it.
  assert.deepEqual(server.shareAsked, [r.uid], 'never asked to share default:list')
  assert.equal(server.shares.get(r.uid), 'sam')
  assert.equal(server.tombs.size, 0, 'nothing deleted')
  assert.equal((await db.tombstones.count()), 0)
  assert.equal(serverItems().length, ALL.length)
  assert.ok(serverItems().filter((x) => x.body.canonicalKey !== 'wine').every((x) => x.body.listUid === r.uid))
  assert.deepEqual(await everything(), ALL)
})

test('the pantry and a second tap are refused: nothing is made', async () => {
  const main = await account()
  const pantry = (await byUid('default:pantry')).id!
  assert.equal(await moveMainToNewList(pantry), null)
  assert.equal(await moveMainToNewList(9999), null)
  const moved = (await moveMainToNewList(main))!
  assert.equal(await moveMainToNewList(moved.listId), null, 'the new list is an ordinary one')
  assert.equal((await db.lists.count()), 4, 'main, pantry, sub-list, and the one new list')
})

// ---- 2. A second device ------------------------------------------------------

test('a second device that syncs afterwards has every grocery once, on the new list', async () => {
  const main = await account()
  const other = await snapshot()

  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, true)
  if (!r.ok) return
  const uids = new Map((await db.items.toArray()).map((i) => [i.uid, i.canonicalKey]))

  await become(other)
  assert.equal((await sync.sync()).ok, true)
  const made = await byUid(r.uid)
  assert.deepEqual(await onList(made.id!), KEYS)
  assert.deepEqual(await onList((await byUid('default:list')).id!), [])
  assert.deepEqual(await everything(), ALL, 'nothing lost, nothing doubled')
  assert.deepEqual(new Map((await db.items.toArray()).map((i) => [i.uid, i.canonicalKey])), uids, 'the same rows')
  assert.equal((await db.items.where('canonicalKey').equals('milk').first())!.checked, true)
  assert.equal((await db.lists.toArray()).find((l) => l.name === 'Next Time')!.parentUid, r.uid)
  assert.ok((await liveLists()).some((l) => l.uid === 'default:list'), 'its main list is still there')

  // It was standing on the main list, now empty: it follows the groceries, once.
  assert.equal(lists.readActiveId(), main)
  assert.equal(await followMainMove(), made.id)
  assert.equal(lists.readActiveId(), made.id)
  lists.writeActiveId(main) // back to the empty main list on purpose
  assert.equal(await followMainMove(), null, 'not bounced a second time')
  // A device standing somewhere else is left alone, and follows when it next stands on main.
  store.delete('mise.mainFollowed')
  lists.writeActiveId((await byUid('default:pantry')).id!)
  assert.equal(await followMainMove(), null)
  assert.equal(store.get('mise.mainFollowed'), undefined)
  lists.writeActiveId(main)
  assert.equal(await followMainMove(), made.id)
  lists.writeActiveId(main)
  // Recipe adds from a list of another kind go where the groceries are.
  const pantry = (await byUid('default:pantry')).id!
  assert.equal(await lists.defaultGroceryListId(pantry), made.id)
  assert.equal(await lists.defaultGroceryListId(main), main, 'standing on the main list still means the main list')

  // And a further round trip changes nothing anywhere.
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(await everything(), ALL)
  assert.equal(serverItems().length, ALL.length)
  assert.equal(server.tombs.size, 0)
})

test('a second device with offline edits: its add and its later tick both survive, nothing doubles', async () => {
  const main = await account()
  const other = await snapshot()

  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, true)
  if (!r.ok) return
  const first = await snapshot()

  // The other device, offline through all of it: adds bread to the main list
  // and ticks rice, both after the move.
  await become(other)
  await tick()
  await db.items.add({
    listId: main, displayName: 'bread', canonicalKey: 'bread', section: 'other',
    checked: false, backlog: false, createdAt: 3,
  })
  const rice = (await db.items.where('canonicalKey').equals('rice').first())!
  await db.items.update(rice.id!, { checked: true })
  assert.equal((await sync.sync()).ok, true)

  const expected = [...ALL, 'bread'].sort()
  assert.deepEqual(await everything(), expected)
  const mainNow = (await byUid('default:list')).id!
  // bread was added to the main list, and rice's tick is newer than its move,
  // so both show on the main list. Neither is lost, and neither is on two lists.
  assert.deepEqual(await onList(mainNow), ['bread', 'rice'])
  assert.equal((await db.items.where('canonicalKey').equals('rice').first())!.checked, true)
  assert.deepEqual(await onList((await byUid(r.uid)).id!), KEYS.filter((k) => k !== 'rice'))

  // The first device agrees after its next sync.
  await become(first)
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(await everything(), expected)
  assert.deepEqual(await onList(main), ['bread', 'rice'])
  assert.deepEqual(await onList(r.listId), KEYS.filter((k) => k !== 'rice'))
  assert.equal(serverItems().length, expected.length)
  assert.equal(server.tombs.size, 0)
})

test('an edit the other device already sent is in the move: the sync comes first', async () => {
  const main = await account()
  const stale = await snapshot()

  // The phone ticks tea and deletes salt, and syncs.
  const tea = (await db.items.where('canonicalKey').equals('tea').first())!
  await db.items.update(tea.id!, { checked: true })
  const salt = (await db.items.where('canonicalKey').equals('salt').first())!
  await db.items.delete(salt.id!)
  await tick()
  assert.equal((await sync.sync()).ok, true)

  // The laptop, days behind, shares without having synced since.
  await become(stale)
  await tick()
  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual(await onList(r.listId), KEYS.filter((k) => k !== 'salt'), 'the deleted row is not brought back')
  assert.equal((await db.items.where('canonicalKey').equals('tea').first())!.checked, true, 'the tick is kept')
  assert.ok(!serverItems().some((x) => x.body.canonicalKey === 'salt'))
})

// ---- 3. Failing part-way -----------------------------------------------------

test('sync off, or a first sync that fails: nothing moves', async () => {
  const main = await account()
  store.set('mise.sync.enabled', '0')
  let r = await shareMainList(main, 'sam')
  assert.equal(r.ok, false)
  assert.ok(!r.ok && !r.moved && /Sync/.test(r.message))

  store.set('mise.sync.enabled', '1')
  failStateAt = 1
  r = await shareMainList(main, 'sam')
  assert.equal(r.ok, false)
  assert.ok(!r.ok && !r.moved)
  assert.deepEqual(await onList(main), KEYS)
  assert.equal(await db.lists.count(), 3)
  assert.equal(lists.readActiveId(), main)
  assert.deepEqual(server.shareAsked, [])
})

test('the second sync fails: the items are on the new list, and sharing it again works', async () => {
  const main = await account()
  failStateAt = 2
  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, false)
  if (r.ok || !r.moved) return assert.fail('moved, not shared')
  assert.deepEqual(await onList(r.moved.listId), KEYS)
  assert.deepEqual(await everything(), ALL)
  assert.deepEqual(server.shareAsked, [], 'not asked for a list the platform does not hold')
  assert.equal(lists.readActiveId(), r.moved.listId)

  // Edit Together again, now on an ordinary list (SharePeople.keep): sync, then subscribe.
  const people = await import('./people')
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(await people.subscribe(r.moved.uid, 'sam'), { ok: true })
  assert.equal(server.shares.get(r.moved.uid), 'sam')
  assert.equal(await db.lists.count(), 4, 'no second new list')
  assert.equal(serverItems().length, ALL.length)
})

test('the share itself fails: moved and synced, with the reason passed on', async () => {
  const main = await account()
  shareDown = true
  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, false)
  if (r.ok || !r.moved) return assert.fail('moved, not shared')
  assert.equal(r.message, 'Couldn’t share that list. Try again.')
  assert.ok(server.records.has(`list|${r.moved.uid}`), 'the new list reached the account')
  assert.deepEqual(await everything(), ALL)
})

// ---- 4. Two devices at once --------------------------------------------------

test('two devices share at the same time: every grocery ends up once, on one list', async () => {
  const main = await account()
  const other = await snapshot()

  const a = await shareMainList(main, 'sam')
  assert.equal(a.ok, true)
  const first = await snapshot()

  // The other device moved from the same starting rows before it heard of the
  // first move (its own first sync is what tells it, so move by hand here).
  await become(other)
  await tick()
  const b = (await moveMainToNewList(main))!
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(await everything(), ALL)
  assert.deepEqual(await onList(b.listId), KEYS, 'the later move wins every row')

  await become(first)
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(await everything(), ALL)
  assert.deepEqual(await onList((await byUid(b.uid)).id!), KEYS)
  assert.deepEqual(await onList(main), [])
  assert.equal(serverItems().length, ALL.length)
  assert.equal(server.tombs.size, 0)
})

test('both devices run Edit Together: the second uses the list the first made', async () => {
  const main = await account()
  const other = await snapshot()
  const a = await shareMainList(main, 'sam')
  assert.equal(a.ok, true)
  if (!a.ok) return

  await become(other)
  await tick()
  await db.items.add({
    listId: main, displayName: 'bread', canonicalKey: 'bread', section: 'other',
    checked: false, backlog: false, createdAt: 3,
  })
  const b = await shareMainList(main, 'sam')
  assert.equal(b.ok, true)
  if (!b.ok) return
  assert.equal(b.uid, a.uid, 'one shared list, not two')
  assert.equal((await db.lists.toArray()).filter((l) => l.kind === 'grocery' && !l.parentUid).length, 2)
  assert.deepEqual(await onList(b.listId), [...KEYS, 'bread'].sort())
  assert.deepEqual(await onList(main), [])
  assert.deepEqual(await everything(), [...ALL, 'bread'].sort())
  assert.equal(server.shares.size, 1)
  assert.equal(server.tombs.size, 0)
})

// ---- 5. What the review asked for (Fable, 2026-12-13) --------------------------

test('a sub-list somebody else shares with you is not re-parented, and /shares must answer', async () => {
  const main = await account()
  // Their sub-list hangs under `default:list`, so it shows under this account's main list.
  const theirs = (await db.lists.add({ name: 'Party', kind: 'grocery', createdAt: 3, parentUid: 'default:list', uid: 'theirs-1' })) as number
  server.theirs.add('theirs-1')
  const stamp = (await db.lists.get(theirs))!.updatedAt

  sharesDown = true
  const down = await shareMainList(main, 'sam')
  assert.ok(!down.ok && !down.moved, 'refused without the shares')
  assert.deepEqual(await onList(main), KEYS)
  sharesDown = false

  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, true)
  if (!r.ok) return
  const after = (await db.lists.get(theirs))!
  assert.equal(after.parentUid, 'default:list')
  assert.equal(after.updatedAt, stamp, 'their record is not written at all')
  assert.equal((await db.lists.toArray()).find((l) => l.name === 'Next Time')!.parentUid, r.uid, 'my own sub-list still goes')
})

test('the cost of a fresh stamp: an offline tick or delete from before the move loses to it', async () => {
  const main = await account()
  const other = await snapshot()

  // The other device, offline: ticks oats and deletes salt BEFORE the move.
  await become(other)
  const oats = (await db.items.where('canonicalKey').equals('oats').first())!
  await db.items.update(oats.id!, { checked: true })
  const salt = (await db.items.where('canonicalKey').equals('salt').first())!
  await db.items.delete(salt.id!)
  const offline = await snapshot()

  await become(other)
  await tick()
  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, true)
  if (!r.ok) return

  await become(offline)
  assert.equal((await sync.sync()).ok, true)
  const made = (await byUid(r.uid)).id!
  // Nothing is doubled or stranded; the older edits are the ones that lose.
  assert.deepEqual(await everything(), ALL)
  assert.deepEqual(await onList(made), KEYS)
  assert.equal((await db.items.where('canonicalKey').equals('oats').first())!.checked, false)
  assert.equal(serverItems().length, ALL.length)
})

test('a hub row waiting on the main list is filed by the sync and moves with the rest', async () => {
  const main = await account()
  await db.items.add({
    listId: main, displayName: 'jam', canonicalKey: 'jam', section: 'other',
    checked: false, backlog: false, pending: true, createdAt: 3,
  })
  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, true)
  if (!r.ok) return
  const jam = (await db.items.where('canonicalKey').equals('jam').first())!
  assert.equal(jam.listId, r.listId)
  assert.equal(await db.items.where('canonicalKey').equals('jam').count(), 1)
})

test('an app-made name is not copied: the emptied new list survives the duplicate repair', async () => {
  const main = await account()
  await db.lists.update(main, { name: 'Groceries' })
  const moved = (await moveMainToNewList(main))!
  assert.equal((await db.lists.get(moved.listId))!.name, 'Grocery Trip')
  // Emptied and not shared yet: exactly what the repair deletes under an app-made name.
  await db.items.where('listId').equals(moved.listId).delete()
  const out = await lists.dedupeDefaultLists()
  assert.deepEqual(out.removed, [])
  assert.ok(await db.lists.get(moved.listId))
})

test('a second Edit Together on the main list moves the late rows onto the same list', async () => {
  const main = await account()
  const r = await shareMainList(main, 'sam')
  assert.equal(r.ok, true)
  if (!r.ok) return
  await db.items.add({
    listId: main, displayName: 'bread', canonicalKey: 'bread', section: 'other',
    checked: false, backlog: false, createdAt: 3,
  })
  const again = await shareMainList(main, 'sam')
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.equal(again.uid, r.uid)
  assert.equal(again.reused, true)
  assert.equal(r.reused, false)
  assert.deepEqual(await onList(r.listId), [...KEYS, 'bread'].sort())
  assert.equal(await db.lists.count(), 4)
})

const lateBread = (main: number) => db.items.add({
  listId: main, displayName: 'bread', canonicalKey: 'bread', section: 'other',
  checked: false, backlog: false, createdAt: 3,
})

test('Edit Together with a second person never puts rows on the first person’s list', async () => {
  const main = await account()
  const sam = await shareMainList(main, 'sam')
  assert.equal(sam.ok, true)
  if (!sam.ok) return
  await lateBread(main)

  const pat = await shareMainList(main, 'pat')
  assert.equal(pat.ok, true)
  if (!pat.ok) return
  assert.notEqual(pat.uid, sam.uid, 'a list of its own')
  assert.equal(pat.reused, false)
  assert.deepEqual(await onList(pat.listId), ['bread'])
  assert.deepEqual(await onList(sam.listId), KEYS, 'Sam sees nothing new')
  assert.equal(server.shares.get(sam.uid), 'sam')
  assert.equal(server.shares.get(pat.uid), 'pat', 'Pat is on the new list only')
  assert.equal((await db.lists.get(main))!.movedTo, pat.uid, 'the main list points at the newest move')
  assert.deepEqual(await everything(), [...ALL, 'bread'].sort())
})

test('a moved list that was renamed is a list of its own: later rows get a new one', async () => {
  const main = await account()
  const first = await shareMainList(main, 'sam')
  assert.equal(first.ok, true)
  if (!first.ok) return
  await db.lists.update(first.listId, { name: 'House Supplies' })
  await lateBread(main)

  const again = await shareMainList(main, 'sam')
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.notEqual(again.uid, first.uid)
  assert.equal(again.name, 'Grocery Trip')
  assert.deepEqual(await onList(again.listId), ['bread'])
  assert.deepEqual(await onList(first.listId), KEYS)
})
