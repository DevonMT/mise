/**
 * Tests for the parts of sync whose failure mode is silent data loss.
 *
 * Two things are being protected here. The first is the v4 migration, which
 * runs once against a database that holds real groceries and real recipes and
 * has no undo. The second is the merge, where the bug that matters is not an
 * exception but a row that quietly disappears or quietly comes back.
 *
 *   node --test --import tsx src/sync.test.ts
 */
import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Dexie from 'dexie'
import { indexedDB, IDBKeyRange } from 'fake-indexeddb'

Dexie.dependencies.indexedDB = indexedDB
Dexie.dependencies.IDBKeyRange = IDBKeyRange

/** A v3 database, exactly as it existed before sync — no uid, no updatedAt. */
async function makeV3(name: string) {
  const old = new Dexie(name)
  old.version(1).stores({
    items: '++id, canonicalKey, section, checked, backlog',
    recipes: '++id, title',
    staples: '++id, &canonicalKey',
  })
  old.version(2).stores({ catalog: '++id, &canonicalKey, favorite, count' })
  old.version(3).stores({
    lists: '++id, kind',
    items: '++id, listId, canonicalKey, section, checked, backlog',
  })
  await old.open()

  const listId = await old.table('lists').add({
    name: 'Groceries', kind: 'grocery', createdAt: 1_000,
  })
  await old.table('items').bulkAdd([
    { listId, displayName: 'Milk', canonicalKey: 'milk', section: 'dairy',
      checked: false, backlog: false, createdAt: 1_100 },
    { listId, displayName: 'Bread', canonicalKey: 'bread', section: 'bakery',
      checked: true, backlog: false, createdAt: 1_200 },
  ])
  await old.table('recipes').add({
    title: 'Soup', servings: 4, ingredients: [], createdAt: 1_300,
  })
  await old.table('staples').add({ canonicalKey: 'salt', displayName: 'Salt' })
  await old.table('catalog').add({
    canonicalKey: 'milk', displayName: 'Milk', section: 'dairy',
    count: 3, favorite: true, lastAdded: 1_400,
  })
  old.close()
  return listId as number
}

/** The v4 schema, kept byte-identical in shape to db.ts so the test exercises
 *  the real migration rather than a paraphrase of it. */
function openV4(name: string) {
  const db = new Dexie(name)
  db.version(1).stores({
    items: '++id, canonicalKey, section, checked, backlog',
    recipes: '++id, title',
    staples: '++id, &canonicalKey',
  })
  db.version(2).stores({ catalog: '++id, &canonicalKey, favorite, count' })
  db.version(3).stores({
    lists: '++id, kind',
    items: '++id, listId, canonicalKey, section, checked, backlog',
  })
  db.version(4)
    .stores({
      lists: '++id, &uid, kind',
      items: '++id, &uid, listId, canonicalKey, section, checked, backlog',
      recipes: '++id, &uid, title',
      staples: '++id, &uid, &canonicalKey',
      catalog: '++id, &uid, &canonicalKey, favorite, count',
      tombstones: '++id, &[kind+uid]',
    })
    .upgrade(async (tx) => {
      const now = Date.now()
      for (const n of ['lists', 'items', 'recipes', 'staples', 'catalog']) {
        await tx.table(n).toCollection()
          .modify((row: { uid?: string; updatedAt?: number; createdAt?: number }) => {
            if (!row.uid) row.uid = `uid-${Math.random().toString(16).slice(2)}`
            if (row.updatedAt == null) row.updatedAt = row.createdAt ?? now
          })
      }
    })
  return db
}

test('v4 migration keeps every row and every field', async () => {
  const name = `mise-mig-${Date.now()}`
  await makeV3(name)
  const db = openV4(name)
  await db.open()

  const items = await db.table('items').toArray()
  assert.equal(items.length, 2, 'both items survived')
  const milk = items.find((i) => i.canonicalKey === 'milk')
  assert.equal(milk.displayName, 'Milk')
  assert.equal(milk.section, 'dairy')
  assert.equal(milk.checked, false, 'checked state is untouched')
  const bread = items.find((i) => i.canonicalKey === 'bread')
  assert.equal(bread.checked, true, 'a ticked item stays ticked')

  assert.equal((await db.table('lists').toArray()).length, 1)
  assert.equal((await db.table('recipes').toArray()).length, 1)
  assert.equal((await db.table('staples').toArray()).length, 1)
  assert.equal((await db.table('catalog').toArray()).length, 1)
  db.close()
})

test('every migrated row gets a distinct uid', async () => {
  const name = `mise-uid-${Date.now()}`
  await makeV3(name)
  const db = openV4(name)
  await db.open()

  const uids: string[] = []
  for (const n of ['lists', 'items', 'recipes', 'staples', 'catalog']) {
    for (const row of await db.table(n).toArray()) {
      assert.ok(row.uid, `${n} row has a uid`)
      uids.push(row.uid)
    }
  }
  assert.equal(new Set(uids).size, uids.length, 'no two rows share a uid')
  db.close()
})

test('updatedAt falls back to createdAt, not to now', async () => {
  // This is the difference between a first sync that respects what the other
  // device did and one where this device claims to have just edited every row
  // it owns and therefore wins every conflict.
  const name = `mise-clock-${Date.now()}`
  await makeV3(name)
  const db = openV4(name)
  await db.open()

  const items = await db.table('items').toArray()
  const milk = items.find((i) => i.canonicalKey === 'milk')
  assert.equal(milk.updatedAt, 1_100, 'kept the row’s own creation time')
  const list = (await db.table('lists').toArray())[0]
  assert.equal(list.updatedAt, 1_000)

  // A staple has no createdAt at all, so it may fall back to now — but must
  // not be left undefined, which would exclude it from every push.
  const staple = (await db.table('staples').toArray())[0]
  assert.equal(typeof staple.updatedAt, 'number')
  db.close()
})

test('migrating twice is a no-op', async () => {
  const name = `mise-twice-${Date.now()}`
  await makeV3(name)
  const first = openV4(name)
  await first.open()
  const before = (await first.table('items').toArray()).map((i) => i.uid).sort()
  first.close()

  const second = openV4(name)
  await second.open()
  const after = (await second.table('items').toArray()).map((i) => i.uid).sort()
  assert.deepEqual(after, before, 'uids are minted once and then kept')
  second.close()
})

// ---------------------------------------------------------------------------
// The hooks. If these are wrong nothing throws — edits and deletes just never
// travel, which is the failure this whole file exists to catch early.
// ---------------------------------------------------------------------------

const store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
})

const { db } = await import('./db')
await import('./sync') // importing is what registers the hooks

test('creating a row stamps a uid and a timestamp', async () => {
  const before = Date.now()
  const id = await db.lists.add({ name: 'Test', kind: 'grocery', createdAt: before })
  const row = await db.lists.get(id)
  assert.ok(row?.uid, 'uid was minted without the caller asking')
  assert.ok((row?.updatedAt ?? 0) >= before)
})

test('updating a row bumps updatedAt but keeps the uid', async () => {
  const id = await db.lists.add({ name: 'Before', kind: 'grocery', createdAt: 1 })
  const first = await db.lists.get(id)
  await new Promise((r) => setTimeout(r, 5))
  await db.lists.update(id, { name: 'After' })
  const second = await db.lists.get(id)

  assert.equal(second?.name, 'After')
  assert.equal(second?.uid, first?.uid, 'identity survives an edit')
  assert.ok((second?.updatedAt ?? 0) > (first?.updatedAt ?? 0), 'the edit is newer')
})

test('deleting a row leaves a tombstone carrying its uid', async () => {
  const id = await db.lists.add({ name: 'Doomed', kind: 'grocery', createdAt: 1 })
  const uid = (await db.lists.get(id))!.uid!
  await db.lists.delete(id)
  // The tombstone is written from the delete's onsuccess, in its own
  // transaction, so it lands a tick later.
  await new Promise((r) => setTimeout(r, 30))

  const tomb = await db.tombstones.filter((t) => t.uid === uid).first()
  assert.ok(tomb, 'the delete was recorded')
  assert.equal(tomb?.kind, 'list')
  assert.ok((tomb?.deletedAt ?? 0) > 0)
})

// #1060: another device's clock runs ahead, so the row this device holds is
// stamped in this device's future. A local edit or delete stamped with this
// clock would be older than the row it changes, and the merge (here and on the
// server) would put the old row back.
test('an edit to a row stamped ahead of this clock is still newer than it', async () => {
  const ahead = Date.now() + 3_600_000
  const id = await db.lists.add({ name: 'Ahead', kind: 'grocery', createdAt: 1 })
  // Put it in the state a pull from the fast device leaves it in.
  const { keepingStamps } = await import('./sync')
  await keepingStamps([db.lists], () => db.lists.update(id, { updatedAt: ahead }))
  await db.lists.update(id, { name: 'Edited here' })
  const row = await db.lists.get(id)
  assert.ok((row?.updatedAt ?? 0) > ahead, 'the edit beats the version it edits')
})

test('a row re-added with an old stamp from ahead is stamped past it', async () => {
  const ahead = Date.now() + 3_600_000
  const id = await db.lists.add({ name: 'Re-add', kind: 'grocery', createdAt: 1, updatedAt: ahead, uid: `re-${Math.random()}` })
  const row = await db.lists.get(id)
  assert.ok((row?.updatedAt ?? 0) > ahead)
})

test('a delete of a row stamped ahead of this clock leaves a tombstone past it', async () => {
  const ahead = Date.now() + 3_600_000
  const id = await db.lists.add({ name: 'Doomed ahead', kind: 'grocery', createdAt: 1 })
  const { keepingStamps } = await import('./sync')
  await keepingStamps([db.lists], () => db.lists.update(id, { updatedAt: ahead }))
  const uid = (await db.lists.get(id))!.uid!
  await db.lists.delete(id)
  await new Promise((r) => setTimeout(r, 30))
  const tomb = await db.tombstones.filter((t) => t.uid === uid).first()
  assert.ok((tomb?.deletedAt ?? 0) > ahead, 'the delete beats the row it deletes')
})

test('a bulk write stamps every row', async () => {
  // bulkAdd is the path an import and a recipe-to-list both take, and it is
  // the one most likely to slip past a per-call-site scheme.
  const ids = await db.staples.bulkAdd(
    [
      { canonicalKey: `k1-${Date.now()}`, displayName: 'One' },
      { canonicalKey: `k2-${Date.now()}`, displayName: 'Two' },
    ],
    { allKeys: true },
  )
  for (const id of ids) {
    const row = await db.staples.get(id)
    assert.ok(row?.uid, 'every bulk-written row has a uid')
    assert.ok(row?.updatedAt, 'every bulk-written row has a timestamp')
  }
})

// ---------------------------------------------------------------------------
// The client-side merge. This is the code that writes to a database of real
// groceries, so each case below is a way it could quietly lose or duplicate
// something rather than a way it could throw.
// ---------------------------------------------------------------------------

const { applyRemote } = await import('./sync')

/** A fresh list to scope each merge test to, so they cannot interfere. */
async function freshList() {
  const id = await db.lists.add({ name: `L${Math.random()}`, kind: 'grocery', createdAt: 1 })
  const uid = (await db.lists.get(id))!.uid!
  return { id, uid }
}

const itemRec = (uid: string, listUid: string, name: string, updatedAt: number) => ({
  kind: 'item' as const,
  uid,
  updatedAt,
  body: {
    listUid, displayName: name, canonicalKey: name.toLowerCase(),
    section: 'other', checked: false, backlog: false, createdAt: 1,
  },
})

test('an item from another device arrives on the right list', async () => {
  const list = await freshList()
  const uid = `remote-${Math.random()}`
  const r = await applyRemote({
    records: [itemRec(uid, list.uid, 'Remote Apples', 500)],
    tombstones: [],
  })

  assert.equal(r.added, 1)
  const row = await db.items.filter((i) => i.uid === uid).first()
  assert.ok(row, 'the item landed')
  assert.equal(row?.displayName, 'Remote Apples')
  // The local listId is this device's counter; the wire carried the list uid.
  assert.equal(row?.listId, list.id, 'resolved back to the local list id')
  assert.equal((row as Record<string, unknown>).listUid, undefined, 'wire field is not stored')
})

test('applying the same record twice does not duplicate it', async () => {
  const list = await freshList()
  const uid = `dupe-${Math.random()}`
  const state = { records: [itemRec(uid, list.uid, 'Once', 500)], tombstones: [] }
  await applyRemote(state)
  await applyRemote(state)

  const rows = await db.items.filter((i) => i.uid === uid).toArray()
  assert.equal(rows.length, 1, 'uid is the identity, not the local id')
})

test('a newer remote edit overwrites, an older one does not', async () => {
  const list = await freshList()
  const uid = `lww-${Math.random()}`
  await applyRemote({ records: [itemRec(uid, list.uid, 'First', 500)], tombstones: [] })

  await applyRemote({ records: [itemRec(uid, list.uid, 'Second', 900)], tombstones: [] })
  assert.equal((await db.items.filter((i) => i.uid === uid).first())?.displayName, 'Second')

  await applyRemote({ records: [itemRec(uid, list.uid, 'Stale', 100)], tombstones: [] })
  assert.equal(
    (await db.items.filter((i) => i.uid === uid).first())?.displayName,
    'Second',
    'a stale copy from a lagging device does not win',
  )
})

test('a local edit newer than the server copy survives the merge', async () => {
  // The case that matters most: you change something on this device, then a
  // sync brings back the server's older version. Yours must stand.
  const list = await freshList()
  const uid = `local-${Math.random()}`
  await applyRemote({ records: [itemRec(uid, list.uid, 'Server', 500)], tombstones: [] })

  const row = await db.items.filter((i) => i.uid === uid).first()
  await db.items.update(row!.id!, { displayName: 'Mine' }) // hooks stamp it now

  await applyRemote({ records: [itemRec(uid, list.uid, 'Server', 500)], tombstones: [] })
  assert.equal(
    (await db.items.filter((i) => i.uid === uid).first())?.displayName,
    'Mine',
    'the local edit was not clobbered by the older server copy',
  )
})

test('a tombstone removes the row, and absence does not', async () => {
  const list = await freshList()
  const keep = `keep-${Math.random()}`
  const kill = `kill-${Math.random()}`
  await applyRemote({
    records: [itemRec(keep, list.uid, 'Keep', 500), itemRec(kill, list.uid, 'Kill', 500)],
    tombstones: [],
  })

  // A state that mentions neither record, and tombstones only one.
  const r = await applyRemote({
    records: [],
    tombstones: [{ kind: 'item', uid: kill, deletedAt: 900 }],
  })

  assert.equal(r.removed, 1)
  assert.equal(await db.items.filter((i) => i.uid === kill).count(), 0, 'tombstoned row is gone')
  assert.equal(
    await db.items.filter((i) => i.uid === keep).count(),
    1,
    'a row simply absent from the payload is untouched',
  )
})

test('a local edit after a delete elsewhere keeps the row', async () => {
  const list = await freshList()
  const uid = `resurrect-${Math.random()}`
  await applyRemote({ records: [itemRec(uid, list.uid, 'Contested', 500)], tombstones: [] })

  const row = await db.items.filter((i) => i.uid === uid).first()
  await db.items.update(row!.id!, { displayName: 'Edited after the delete' })
  const editedAt = (await db.items.filter((i) => i.uid === uid).first())!.updatedAt!

  await applyRemote({ records: [], tombstones: [{ kind: 'item', uid, deletedAt: editedAt - 1 }] })
  assert.equal(
    await db.items.filter((i) => i.uid === uid).count(),
    1,
    'the newer edit beats the older delete, matching the server rule',
  )
})

test('merging does not restamp rows and start a ping-pong', async () => {
  // If applying a remote row bumped its updatedAt to now, this device would
  // think it held the newest copy of everything it just received and push it
  // straight back — forever.
  const list = await freshList()
  const uid = `stamp-${Math.random()}`
  await applyRemote({ records: [itemRec(uid, list.uid, 'Incoming', 500)], tombstones: [] })

  const row = await db.items.filter((i) => i.uid === uid).first()
  assert.equal(row?.updatedAt, 500, "kept the server's timestamp, not this device's clock")
})

test('an item whose list has not arrived yet is skipped, not misfiled', async () => {
  const uid = `orphan-${Math.random()}`
  const r = await applyRemote({
    records: [itemRec(uid, 'a-list-this-device-has-never-seen', 'Orphan', 500)],
    tombstones: [],
  })
  assert.equal(r.added, 0)
  assert.equal(await db.items.filter((i) => i.uid === uid).count(), 0, 'not dropped into some other list')
})

test('a list and its items arrive together in one merge', async () => {
  const listUid = `newlist-${Math.random()}`
  const itemUid = `newitem-${Math.random()}`
  const r = await applyRemote({
    records: [
      itemRec(itemUid, listUid, 'Arrived', 500),
      { kind: 'list', uid: listUid, updatedAt: 500,
        body: { name: 'From the phone', kind: 'grocery', createdAt: 1 } },
    ],
    tombstones: [],
  })

  assert.equal(r.added, 2, 'both landed despite the item being listed first')
  const list = await db.lists.filter((l) => l.uid === listUid).first()
  const item = await db.items.filter((i) => i.uid === itemUid).first()
  assert.equal(item?.listId, list?.id, 'the item found the list that arrived with it')
})

// A merge takes a moment on a phone. A tick made during one used to go
// unstamped and unpushed, so it stayed on that device until cleared (#1059).
// Each tap below fires from a one-shot hook on one of the merge's own writes,
// so it lands after the merge has read the table and before it reaches the row.

type Ev = 'creating' | 'updating' | 'deleting'
type AnyHook = (...args: unknown[]) => unknown

/**
 * Run `merge`, and run `tap` as a separate write once the merge's first write
 * to `table` that `match` picks has happened. Fails unless the tap ran and
 * finished while the merge was still writing.
 */
async function tapDuringMerge(
  table: { hook: (ev: Ev, fn?: AnyHook) => { unsubscribe: (fn: AnyHook) => void } },
  ev: Ev,
  match: (row: Record<string, unknown>) => boolean,
  merge: () => Promise<unknown>,
  tap: () => Promise<unknown>,
) {
  let tapped: Promise<void> | undefined
  let mergeDone = false
  let landedMidMerge = false
  const hook: AnyHook = (...args) => {
    // creating(pk, obj), updating(mods, pk, obj), deleting(pk, obj)
    const row = (ev === 'updating' ? args[2] : args[1]) as Record<string, unknown> | undefined
    if (tapped || !row || !match(row)) return undefined
    // A tap of its own, as from a click handler: a hook runs inside the merge's
    // transaction zone, and a promise chained here would run in it too.
    tapped = new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        Dexie.ignoreTransaction(tap).then(() => {
          landedMidMerge = !mergeDone
          resolve()
        }, reject)
      }, 0)
    })
    return undefined
  }
  table.hook(ev, hook)
  try {
    await merge()
    mergeDone = true
    await tapped
  } finally {
    table.hook(ev).unsubscribe(hook)
  }
  assert.ok(tapped, 'the tap ran')
  assert.ok(landedMidMerge, 'the tap landed while the merge was still writing')
}

const isFill = (row: Record<string, unknown>) => String(row.uid ?? '').startsWith('fill-')

/** Incoming rows the merge writes before it reaches the row under test. */
const filler = (listUid: string, n: number) =>
  Array.from({ length: n }, (_, i) => itemRec(`fill-${Math.random()}-${i}`, listUid, `Filler ${i}`, 5))

async function localItem(listId: number, name: string) {
  const id = await db.items.add({
    listId, displayName: name, canonicalKey: name.toLowerCase(), section: 'other',
    checked: false, backlog: false, createdAt: 1,
  })
  // The tap below must stamp a later millisecond than this row and its server copy.
  await new Promise((r) => setTimeout(r, 5))
  return { id, row: (await db.items.get(id))! }
}

test('a tick made while a merge runs is stamped, so it is pushed', async () => {
  const list = await freshList()
  const { id, row } = await localItem(list.id, 'Guacamole')
  await tapDuringMerge(db.items as never, 'creating', isFill,
    () => applyRemote({ records: filler(list.uid, 50), tombstones: [] }),
    () => db.items.update(id, { checked: true }))
  const after = (await db.items.get(id))!
  assert.equal(after.checked, true)
  assert.ok((after.updatedAt ?? 0) > row.updatedAt!, 'stamped with the tap, so the next push carries it')
})

test('a merge does not overwrite a tick made after it read the row', async () => {
  const list = await freshList()
  const { id, row } = await localItem(list.id, 'Limes')
  // The server holds a slightly newer copy (another device renamed it), applied after the tap.
  const server = itemRec(row.uid!, list.uid, 'Key Limes', row.updatedAt! + 1)
  await tapDuringMerge(db.items as never, 'creating', isFill,
    () => applyRemote({ records: [...filler(list.uid, 50), server], tombstones: [] }),
    () => db.items.update(id, { checked: true }))
  const after = (await db.items.get(id))!
  assert.equal(after.checked, true, 'the tap is newer than the server copy and stays')
  assert.equal(after.displayName, 'Limes')
})

test('a merge does not put back a row deleted after it read it', async () => {
  const list = await freshList()
  const { id, row } = await localItem(list.id, 'Cilantro')
  const server = itemRec(row.uid!, list.uid, 'Cilantro', row.updatedAt! + 1)
  await tapDuringMerge(db.items as never, 'creating', isFill,
    () => applyRemote({ records: [...filler(list.uid, 50), server], tombstones: [] }),
    () => db.items.delete(id))
  assert.equal(await db.items.get(id), undefined, 'still deleted')
  assert.equal(await db.items.filter((i) => i.uid === row.uid).count(), 0, 'and not re-added')
  await new Promise((r) => setTimeout(r, 30)) // the tombstone is written from the delete's onsuccess
  const tomb = await db.tombstones.filter((t) => t.uid === row.uid).first()
  assert.ok(tomb, 'the delete left a tombstone, so the next push sends it')
})

test('a tick made during a merge survives a server tombstone older than the tick', async () => {
  const list = await freshList()
  // Rows the server deletes first (lower ids), then the row under test.
  for (let i = 0; i < 50; i++) {
    await db.items.add({
      uid: `fill-${Math.random()}-${i}`, listId: list.id, displayName: `Gone ${i}`,
      canonicalKey: `gone-${i}`, section: 'other', checked: false, backlog: false, createdAt: 1,
    })
  }
  const { id, row } = await localItem(list.id, 'Tortillas')
  const doomed = (await db.items.where('listId').equals(list.id).toArray())
    .filter((r) => r.uid !== row.uid)
    .map((r) => ({ kind: 'item' as const, uid: r.uid!, deletedAt: r.updatedAt! }))
  // Deleted elsewhere just after this device's copy, then ticked here mid-merge.
  const tomb = { kind: 'item' as const, uid: row.uid!, deletedAt: row.updatedAt! + 1 }
  await tapDuringMerge(db.items as never, 'deleting', isFill,
    () => applyRemote({ records: [], tombstones: [...doomed, tomb] }),
    () => db.items.update(id, { checked: true }))
  const after = await db.items.get(id)
  assert.ok(after, 'the tick is newer than the delete, so the row stays')
  assert.equal(after?.checked, true)
})

test('a merge does not overwrite a catalog count bumped after it read the row', async () => {
  const tag = Math.random().toString(36).slice(2)
  const cat = (uid: string, key: string, count: number, updatedAt: number) => ({
    kind: 'catalog' as const, uid, updatedAt,
    body: { canonicalKey: key, displayName: key, section: 'other', count, favorite: false, lastAdded: 1 },
  })
  // Local rows the merge updates first (lower ids), then the row under test.
  for (let i = 0; i < 50; i++) {
    await db.catalog.add({
      uid: `fill-${tag}-${i}`, canonicalKey: `fill ${tag} ${i}`, displayName: `Fill ${i}`,
      section: 'other', count: 1, favorite: false, lastAdded: 1,
    })
  }
  const xid = await db.catalog.add({
    canonicalKey: `salsa ${tag}`, displayName: 'Salsa', section: 'other', count: 1, favorite: false, lastAdded: 1,
  })
  await new Promise((r) => setTimeout(r, 5))
  const x = (await db.catalog.get(xid))!
  const fills = await db.catalog.filter((c) => String(c.uid).startsWith(`fill-${tag}-`)).toArray()
  const records = [
    ...fills.map((f) => cat(f.uid!, f.canonicalKey, 2, f.updatedAt! + 1)),
    cat(x.uid!, x.canonicalKey, 1, x.updatedAt! + 1),
  ]
  await tapDuringMerge(db.catalog as never, 'updating', isFill,
    () => applyRemote({ records, tombstones: [] }),
    () => db.catalog.update(xid, { count: 7 }))
  assert.equal((await db.catalog.get(xid))?.count, 7, 'the add made here mid-merge is kept')
})

const { keepingStamps } = await import('./sync')

test('a write in a sub-transaction of keepingStamps keeps its own stamp', async () => {
  const list = await freshList()
  await keepingStamps([db.lists], async () => {
    await db.transaction('rw', db.lists, async () => {
      await db.lists.update(list.id, { name: 'Kept', updatedAt: 42 })
    })
  })
  assert.equal((await db.lists.get(list.id))?.updatedAt, 42)
})

// ---------------------------------------------------------------------------
// Tier changes. Both bugs here shipped and both were visible to Devon as one
// wrong sentence: a tier-change message on a launch where nothing changed,
// saying features had been REMOVED at the moment they were being granted.
// ---------------------------------------------------------------------------

const ed = await import('./edition')

test('learning the tier for the first time is not a change', () => {
  // The app opens assuming lite, so the first answer always "differs" from the
  // starting value. Announcing that fired a tier-change message on every launch.
  ed.setGrantedVariant('full')
  assert.equal(ed.tierActuallyChanged(), false, 'the first answer is news, not a change')
  assert.equal(ed.grantedEdition(), 'personal', 'but the tier is still adopted')
})

test('a later change to a known tier IS a change', () => {
  ed.setGrantedVariant('full')
  ed.tierActuallyChanged() // consume
  ed.setGrantedVariant('lite')
  assert.equal(ed.tierActuallyChanged(), true)
  assert.equal(ed.grantedEdition(), 'lite')
})

test('re-confirming the same tier is not a change', () => {
  ed.setGrantedVariant('lite')
  ed.tierActuallyChanged()
  ed.setGrantedVariant('lite')
  assert.equal(ed.tierActuallyChanged(), false, 'every poll must not announce something')
})

test('the flag is consumed, so one change is announced once', () => {
  ed.setGrantedVariant('full')
  assert.equal(ed.tierActuallyChanged(), true)
  assert.equal(ed.tierActuallyChanged(), false, 'reading it again reports nothing')
})

test('anything that is not exactly "full" means lite', () => {
  // Fail closed: an unknown tier, a null, a typo, a server that starts
  // answering nonsense — none of them may unlock the billable features.
  for (const v of ['lite', null, undefined, '', 'FULL', 'full ', 'admin', 'personal']) {
    ed.setGrantedVariant(v as string | null | undefined)
    const expected = v === 'full' ? 'personal' : 'lite'
    assert.equal(ed.grantedEdition(), expected, `${JSON.stringify(v)} -> ${expected}`)
  }
})

// ---------------------------------------------------------------------------
// The v5 migration: staples become pantry items carrying a flag. This one runs
// once against a database of somebody's real staples and cannot be undone, so
// the questions are "does anything get lost" and "can it run twice".
// ---------------------------------------------------------------------------

/** A v4 database with staples and no pantry list — the shape being migrated. */
async function makeV4WithStaples(name: string) {
  const old = new Dexie(name)
  old.version(1).stores({
    items: '++id, canonicalKey, section, checked, backlog',
    recipes: '++id, title', staples: '++id, &canonicalKey',
  })
  old.version(2).stores({ catalog: '++id, &canonicalKey, favorite, count' })
  old.version(3).stores({
    lists: '++id, kind',
    items: '++id, listId, canonicalKey, section, checked, backlog',
  })
  old.version(4).stores({
    lists: '++id, &uid, kind',
    items: '++id, &uid, listId, canonicalKey, section, checked, backlog',
    recipes: '++id, &uid, title', staples: '++id, &uid, &canonicalKey',
    catalog: '++id, &uid, &canonicalKey, favorite, count',
    tombstones: '++id, &[kind+uid]',
  })
  await old.open()
  const listId = await old.table('lists').add({
    name: 'Groceries', kind: 'grocery', createdAt: 1, uid: 'list-1', updatedAt: 1,
  })
  await old.table('items').add({
    listId, displayName: 'Milk', canonicalKey: 'milk', section: 'dairy',
    checked: false, backlog: false, createdAt: 1, uid: 'item-1', updatedAt: 1,
  })
  await old.table('staples').bulkAdd([
    { canonicalKey: 'salt', displayName: 'Salt', uid: 'st-1', updatedAt: 1 },
    { canonicalKey: 'olive oil', displayName: 'Olive oil', uid: 'st-2', updatedAt: 1 },
  ])
  old.close()
}

function openV5(name: string) {
  const db = openV4(name) as Dexie
  db.version(5)
    .stores({ items: '++id, &uid, listId, canonicalKey, section, checked, backlog' })
    .upgrade(async (tx) => {
      const staples = await tx.table('staples').toArray()
      if (!staples.length) return
      const lists = await tx.table('lists').toArray()
      let pantry = lists.find((l: { kind?: string }) => l.kind === 'pantry')
      if (!pantry) {
        const id = await tx.table('lists').add({
          name: 'Pantry', kind: 'pantry', icon: 'pantry', createdAt: Date.now(),
        })
        pantry = { id }
      }
      const now = Date.now()
      for (const st of staples) {
        await tx.table('items').add({
          listId: pantry.id, displayName: st.displayName, canonicalKey: st.canonicalKey,
          section: 'pantry', checked: false, backlog: false, alwaysHave: true,
          createdAt: now, updatedAt: now, uid: `mig-${st.canonicalKey}`,
        })
      }
    })
  return db
}

test('v5 turns every staple into a flagged pantry item', async () => {
  const name = `mise-v5-${Date.now()}`
  await makeV4WithStaples(name)
  const db = openV5(name)
  await db.open()

  const pantry = (await db.table('lists').toArray()).find((l) => l.kind === 'pantry')
  assert.ok(pantry, 'a pantry list was created for them to live in')

  const flagged = (await db.table('items').toArray()).filter((i) => i.alwaysHave)
  assert.equal(flagged.length, 2, 'both staples survived')
  assert.deepEqual(
    flagged.map((i) => i.canonicalKey).sort(), ['olive oil', 'salt'],
    'by canonical key, which is what the never-add lookup uses',
  )
  assert.ok(flagged.every((i) => i.listId === pantry.id), 'filed under the pantry')
  assert.ok(flagged.every((i) => i.checked === false), 'in stock, not marked out')
  db.close()
})

test('the grocery list is untouched by the migration', async () => {
  const name = `mise-v5-keep-${Date.now()}`
  await makeV4WithStaples(name)
  const db = openV5(name)
  await db.open()
  const milk = (await db.table('items').toArray()).find((i) => i.canonicalKey === 'milk')
  assert.ok(milk, 'the existing item is still there')
  assert.equal(milk.uid, 'item-1', 'with its identity intact, so sync sees no change')
  assert.notEqual(milk.alwaysHave, true, 'and was not swept up in the flagging')
  db.close()
})

test('migrating twice does not duplicate anything', async () => {
  const name = `mise-v5-twice-${Date.now()}`
  await makeV4WithStaples(name)
  const first = openV5(name)
  await first.open()
  const before = (await first.table('items').toArray()).length
  first.close()

  const second = openV5(name)
  await second.open()
  const after = (await second.table('items').toArray()).length
  assert.equal(after, before, 'the upgrade runs once, not once per open')
  second.close()
})

test('an existing pantry list is reused, not duplicated', async () => {
  const name = `mise-v5-reuse-${Date.now()}`
  await makeV4WithStaples(name)
  // Give them a pantry before the upgrade runs.
  const pre = openV4(name) as Dexie
  await pre.open()
  await pre.table('lists').add({
    name: 'Larder', kind: 'pantry', createdAt: 2, uid: 'list-2', updatedAt: 2,
  })
  pre.close()

  const db = openV5(name)
  await db.open()
  const pantries = (await db.table('lists').toArray()).filter((l) => l.kind === 'pantry')
  assert.equal(pantries.length, 1, 'no second pantry was invented')
  assert.equal(pantries[0].name, 'Larder', 'theirs was used')
  db.close()
})

// ---------------------------------------------------------------------------
// Two devices and one stamp (#1066). A row stamped ahead of both clocks gets
// the same next stamp, A+1, from an edit on either device. The platform keeps
// the first and used to be alone in that: the second device saw "not newer"
// and kept its own copy for good. These run the real sync() against the merge
// rules of devondoes platform/src/mise.ts POST /state, swapping the one
// IndexedDB between devices as catalogDupes.test.ts does.
// ---------------------------------------------------------------------------

const S = await import('./sync')
type Rec = import('./sync').WireRecord
type Tomb = import('./sync').WireTombstone

const platform = { records: new Map<string, Rec>(), tombs: new Map<string, Tomb>() }
/** Runs once while the next push is out: after it was read, before its answer. */
let midPush: (() => Promise<unknown>) | null = null
/** Records the answer carries beside the account's own: another owner's copies. */
let shared: Rec[] = []

/** Postgres jsonb hands keys back in its own order. */
const jsonb = (r: Rec): Rec => ({ ...r, body: Object.fromEntries(Object.entries(r.body).sort(([a], [b]) => (a < b ? -1 : 1))) })

function merge(body: { records: Rec[]; tombstones: Tomb[] }) {
  for (const r of body.records) {
    const k = `${r.kind}|${r.uid}`
    if (r.updatedAt > (platform.records.get(k)?.updatedAt ?? -1)) platform.records.set(k, jsonb(r))
  }
  for (const t of body.tombstones) {
    const k = `${t.kind}|${t.uid}`
    if (t.deletedAt > (platform.tombs.get(k)?.deletedAt ?? -1)) platform.tombs.set(k, t)
  }
  for (const [k, t] of platform.tombs) if (t.deletedAt >= (platform.records.get(k)?.updatedAt ?? Infinity)) platform.records.delete(k)
}

function fakePlatform() {
  platform.records.clear()
  platform.tombs.clear()
  midPush = null
  shared = []
  store.clear()
  store.set('mise.sync.enabled', '1')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} } })
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/shares')) return new Response(JSON.stringify({ shares: [] }))
      if (!String(url).endsWith('/state')) return new Response(JSON.stringify({ variant: null }))
      merge(JSON.parse(String(init!.body)))
      const answer = JSON.stringify({ records: [...platform.records.values(), ...shared], tombstones: [...platform.tombs.values()], variant: null })
      const during = midPush
      midPush = null
      await during?.()
      return new Response(answer)
    },
  })
}

const DEVICE_TABLES = () => [db.lists, db.items, db.recipes, db.staples, db.catalog, db.settings, db.tombstones]
type Device = Record<string, unknown[]>
async function snapshot(): Promise<Device> {
  // A tombstone is written a tick after the delete commits.
  await new Promise((r) => setTimeout(r, 10))
  const out: Device = {}
  for (const t of DEVICE_TABLES()) out[t.name] = await t.toArray()
  return structuredClone(out)
}
async function become(d: Device) {
  await S.keepingStamps(DEVICE_TABLES() as never, async () => {
    for (const t of DEVICE_TABLES()) {
      await t.clear()
      await t.bulkAdd(structuredClone(d[t.name] ?? []) as never[])
    }
  })
}
async function synced() {
  const r = await S.sync()
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(r.failed, 0)
  return r
}
const milk = () => db.items.filter((i) => i.uid === 'milk').first()
const say = (quantity: number) => async () => db.items.update((await milk())!.id!, { quantity })
const remove = async () => {
  await db.items.delete((await milk())!.id!)
  await new Promise((r) => setTimeout(r, 10))
}

/** Two devices in step, holding a row stamped an hour ahead of both. */
async function aheadOnBoth() {
  fakePlatform()
  await become({})
  const ahead = Date.now() + 3_600_000
  const listId = await db.lists.add({ uid: 'trip', name: 'Trip', kind: 'grocery', createdAt: 1 })
  await S.keepingStamps([db.items], () => db.items.add({
    uid: 'milk', updatedAt: ahead, listId, displayName: 'Milk', canonicalKey: 'milk', section: 'dairy',
    quantity: 1, unit: null, checked: false, backlog: false, createdAt: 1,
  } as never))
  await synced()
  const both = await snapshot()
  return { ahead, phone: both, laptop: structuredClone(both) }
}
/** What a device holds, without its local ids. */
const holds = (d: Device) => (d.items as Array<Record<string, unknown>>).map(({ id: _i, listId: _l, ...r }) => r)
async function settleBoth(phone: Device, laptop: Device) {
  for (let i = 0; i < 2; i++) {
    await become(phone)
    await synced()
    phone = await snapshot()
    await become(laptop)
    await synced()
    laptop = await snapshot()
  }
  assert.deepEqual(holds(phone), holds(laptop), 'both devices hold the same')
  return holds(phone)
}

test('an edit on each device with the same stamp: both end on the server copy', async () => {
  const d = await aheadOnBoth()
  await say(2)()
  const phone = await snapshot()
  await become(d.laptop)
  await say(3)()
  assert.equal((await milk())!.updatedAt, (phone.items[0] as { updatedAt: number }).updatedAt, 'the tie is real')
  const laptop = await snapshot()

  await become(phone)
  await synced()
  const phoneAfter = await snapshot()
  await become(laptop)
  const r = await synced()
  assert.equal(r.updated, 1)
  assert.equal((await milk())!.quantity, 2, 'the first push stands, on the second device too')
  const again = await synced()
  assert.equal(again.updated, 0, 'and once settled nothing is rewritten')
  assert.deepEqual((await settleBoth(phoneAfter, await snapshot())).map((i) => i.quantity), [2])
})

test('an edit and a delete with the same stamp: the delete wins on both, whichever was pushed first', async () => {
  for (const deleteFirst of [true, false]) {
    const d = await aheadOnBoth()
    await remove()
    const deleter = await snapshot()
    await become(d.laptop)
    await say(3)()
    const editor = await snapshot()
    assert.equal((deleter.tombstones[0] as { deletedAt: number }).deletedAt, (await milk())!.updatedAt, 'the tie is real')
    const left = deleteFirst ? await settleBoth(deleter, editor) : await settleBoth(editor, deleter)
    assert.deepEqual(left, [], `delete pushed ${deleteFirst ? 'first' : 'second'}`)
  }
})

test('an edit made while the push is out survives a tie with the other device', async () => {
  const d = await aheadOnBoth()
  await say(2)()
  await synced() // the phone's edit is on the server, at A+1
  const phone = await snapshot()
  await become(d.laptop) // still at A
  midPush = say(3) // pushed at A, edited to A+1 before the answer
  await synced()
  assert.equal((await milk())!.quantity, 3, 'kept')
  assert.equal((await milk())!.updatedAt, d.ahead + 2, 'and stamped past the copy it tied with')
  assert.deepEqual((await settleBoth(phone, await snapshot())).map((i) => i.quantity), [3])
})

test('an edit made while the push is out survives a tie with the other device deleting it', async () => {
  const d = await aheadOnBoth()
  await remove()
  await synced()
  const phone = await snapshot()
  await become(d.laptop)
  // The laptop's own push of A is refused by the delete at A+1.
  midPush = say(3)
  await synced()
  assert.equal((await milk())?.quantity, 3)
  assert.deepEqual((await settleBoth(phone, await snapshot())).map((i) => i.quantity), [3])
})

test('a delete made while the push is out is not undone by a tie', async () => {
  const d = await aheadOnBoth()
  await say(2)()
  await synced()
  const phone = await snapshot()
  await become(d.laptop)
  midPush = remove
  await synced()
  assert.deepEqual(await settleBoth(phone, await snapshot()), [])
})

test('a row with a newer stamp here still wins', async () => {
  const d = await aheadOnBoth()
  await say(2)()
  await synced()
  const phone = await snapshot()
  await become(d.laptop)
  await say(3)()
  await say(4)() // A+2
  await synced()
  assert.equal((await milk())!.quantity, 4)
  assert.deepEqual((await settleBoth(phone, await snapshot())).map((i) => i.quantity), [4])
})

test('a repair the app makes while the push is out never beats a real edit it ties with', async () => {
  const d = await aheadOnBoth()
  await say(2)()
  await synced()
  const phone = await snapshot()
  await become(d.laptop)
  midPush = () => S.keepingStamps([db.items], async () => {
    const m = (await milk())!
    await db.items.update(m.id!, { quantity: 9, updatedAt: m.updatedAt! + 1 })
  })
  await synced()
  assert.deepEqual((await settleBoth(phone, await snapshot())).map((i) => i.quantity), [2])
})

test('an edit made in another tab while the push is out survives a tie', async () => {
  const d = await aheadOnBoth()
  await say(2)()
  await synced()
  const phone = await snapshot()
  await become(d.laptop)
  // Another tab: the same database, but none of its writes run this page's hooks.
  const tab = await new Dexie(db.name).open()
  midPush = async () => tab.table('items').update((await milk())!.id!, { quantity: 3, updatedAt: d.ahead + 1 })
  await synced()
  tab.close()
  assert.equal((await milk())!.quantity, 3)
  assert.deepEqual((await settleBoth(phone, await snapshot())).map((i) => i.quantity), [3])
})

test('two copies of one row with the same stamp never flip it from sync to sync', async () => {
  const d = await aheadOnBoth()
  const theirs = structuredClone(platform.records.get('item|milk')!)
  shared = [{ ...theirs, updatedAt: d.ahead + 1, body: { ...theirs.body, updatedAt: d.ahead + 1, quantity: 7 } }]
  await say(2)() // the same stamp, on this account's own copy
  for (let i = 0; i < 3; i++) {
    const r = await synced()
    assert.equal(r.updated, 0)
    assert.equal((await milk())!.quantity, 2)
  }
  // A device that holds neither copy yet takes one and stays on it.
  await become(d.laptop)
  await synced()
  const took = await milk()
  assert.equal(took!.updatedAt, d.ahead + 1)
  for (let i = 0; i < 3; i++) {
    await synced()
    assert.deepEqual(await milk(), took)
  }
})

test('a catalog edit made while the push is out survives a tie too', async () => {
  fakePlatform()
  await become({})
  const ahead = Date.now() + 3_600_000
  await S.keepingStamps([db.catalog], () => db.catalog.add({
    uid: 'cat', updatedAt: ahead, canonicalKey: 'harissa', displayName: 'Harissa', section: 'condiments',
    count: 0, favorite: false, lastAdded: 1,
  } as never))
  await synced()
  const laptop = await snapshot()
  const row = () => db.catalog.toCollection().first()
  await db.catalog.update((await row())!.id!, { price: 2 })
  await synced()
  const phone = await snapshot()

  await become(laptop)
  midPush = async () => db.catalog.update((await row())!.id!, { price: 3 })
  await synced()
  assert.equal((await row())!.price, 3)
  await synced()
  await become(phone)
  await synced()
  assert.equal((await row())!.price, 3, 'and reaches the other device')
})

test('a tie with nothing pushed since is not a rewrite: the same row in another key order is left alone', async () => {
  await aheadOnBoth()
  const r = await synced()
  assert.deepEqual([r.added, r.updated, r.removed], [0, 0, 0])
})
