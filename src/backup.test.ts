/**
 * Restore from a backup file (#713, #1031): it adds back what is missing and
 * never changes or removes a row that is here.
 *
 *   node --test --import tsx src/backup.test.ts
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
const nav = { onLine: true }
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: nav })
;(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class {}

// ---- A small platform: one account, last-write-wins, shares settable -------
type Rec = { kind: string; uid: string; updatedAt: number; body: Record<string, unknown> }
type Tomb = { kind: string; uid: string; deletedAt: number }
const server = { records: new Map<string, Rec>(), tombs: new Map<string, Tomb>() }
const key = (x: { kind: string; uid: string }) => `${x.kind}|${x.uid}`
/** /shares: list uids shared with this account by someone else; null = unreachable, 401 = signed out. */
let theirLists: string[] | null | 401 = []
/** What /state says stopped being shared with this account (#1561). */
let left: string[] = []
/** Who /health says is signed in. */
let signedIn = 'acct-1'
;(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  const u = String(url)
  if (u.endsWith('/state')) {
    const body = JSON.parse(String(init!.body)) as { records: Rec[]; tombstones: Tomb[] }
    for (const r of body.records) {
      const cur = server.records.get(key(r))
      if (!cur || r.updatedAt > cur.updatedAt) server.records.set(key(r), structuredClone(r))
    }
    for (const t of body.tombstones) server.tombs.set(key(t), t)
    for (const [k, t] of server.tombs) {
      const r = server.records.get(k)
      if (r && t.deletedAt >= r.updatedAt) server.records.delete(k)
    }
    return new Response(JSON.stringify({
      records: [...server.records.values()], tombstones: [...server.tombs.values()], variant: null, account: 'acct-1', left,
    }))
  }
  if (u.endsWith('/shares')) {
    if (theirLists === null) throw new Error('offline')
    if (theirLists === 401) return new Response('{}', { status: 401 })
    return new Response(JSON.stringify({ shares: theirLists.map((list_uid) => ({ list_uid, mine: false })) }))
  }
  if (u.endsWith('/health')) return new Response(JSON.stringify({ variant: null, account: signedIn }))
  return new Response('{}', { status: 404 })
}

const { db } = await import('./db')
const { importAll, restoredText } = await import('./backup')
const { keepingStamps, sync } = await import('./sync')

async function reset() {
  server.records.clear()
  server.tombs.clear()
  theirLists = []
  signedIn = 'acct-1'
  store.delete('mise.sync.account')
  store.delete('mise.sync.enabled')
  await keepingStamps([db.lists, db.items, db.recipes, db.catalog, db.tombstones], async () => {
    for (const t of [db.lists, db.items, db.recipes, db.catalog, db.tombstones]) await t.clear()
  })
}

const file = (b: Record<string, unknown>) =>
  JSON.stringify({ mise: 1, exportedAt: 1, items: [], recipes: [], staples: [], catalog: [], lists: [], ...b })

test('a backup from before methods leaves a recipe’s methods alone (#1031)', async () => {
  await reset()
  const methods = [{ id: 'm1', name: 'Oven', ingredients: [], steps: ['Bake'] }, { id: 'm2', name: 'Grill', ingredients: [], steps: ['Grill'] }]
  const id = await keepingStamps([db.recipes], () =>
    db.recipes.add({ uid: 'rec-1', title: 'Chicken', servings: 4, ingredients: [], methods, createdAt: 1, updatedAt: 5_000 } as never))
  await importAll(file({
    recipes: [{ id, uid: 'rec-1', title: 'Chicken', servings: 4, ingredients: [], instructions: 'Bake', createdAt: 1, updatedAt: 1_000 }],
  }))
  const after = await db.recipes.get(id)
  assert.deepEqual((after as unknown as { methods: unknown }).methods, methods)
  assert.equal(after?.updatedAt, 5_000, 'not restamped, so it cannot win anywhere')
})

test('the file’s local ids never overwrite an unrelated row here (#713)', async () => {
  await reset()
  const listId = await keepingStamps([db.lists], () =>
    db.lists.add({ uid: 'default:list', name: 'Grocery Trip', kind: 'grocery', createdAt: 1, updatedAt: 0 }))
  const milk = await db.items.add({ listId, displayName: 'Milk', canonicalKey: 'milk', section: 'dairy', checked: false, backlog: false, createdAt: 1 })
  const n = await importAll(file({
    // Another device: its default list is id 7, and its eggs happen to be id `milk`.
    lists: [{ id: 7, uid: 'default:list', name: 'My list', kind: 'grocery', createdAt: 1, updatedAt: 0 }],
    items: [{ id: milk, uid: 'eggs-1', listId: 7, displayName: 'Eggs', canonicalKey: 'egg', section: 'dairy', checked: false, backlog: false, createdAt: 1, updatedAt: 10 }],
  }))
  assert.deepEqual(n, { items: 1, recipes: 0, catalog: 0, lists: 0, skipped: 0 })
  assert.equal((await db.items.get(milk))?.displayName, 'Milk')
  const eggs = await db.items.where('uid').equals('eggs-1').first()
  assert.equal(eggs?.listId, listId, 'filed on this device’s copy of the list')
  assert.equal((await db.lists.get(listId))?.name, 'Grocery Trip', 'the list here keeps its name')
})

test('a row deleted since the backup comes back, stamped past its delete', async () => {
  await reset()
  const ahead = Date.now() + 3_600_000
  const listId = await db.lists.add({ uid: 'l-1', name: 'Costco', kind: 'grocery', createdAt: 1 })
  await db.tombstones.add({ kind: 'item', uid: 'gone-1', deletedAt: ahead })
  await importAll(file({
    lists: [{ id: 3, uid: 'l-1', name: 'Costco', kind: 'grocery', createdAt: 1, updatedAt: 1 }],
    items: [{ id: 9, uid: 'gone-1', listId: 3, displayName: 'Rice', canonicalKey: 'rice', section: 'pantry', checked: false, backlog: false, createdAt: 1, updatedAt: 20 }],
  }))
  const rice = await db.items.where('uid').equals('gone-1').first()
  assert.equal(rice?.listId, listId)
  assert.ok((rice?.updatedAt ?? 0) > ahead, 'beats the delete on every device')
  assert.equal(await db.tombstones.where('[kind+uid]').equals(['item', 'gone-1']).count(), 0)
})

test('a row the server deleted with a clock ahead comes back past that delete', async () => {
  await reset()
  const ahead = Date.now() + 3_600_000
  const listId = await db.lists.add({ uid: 'l-9', name: 'Costco', kind: 'grocery', createdAt: 1 })
  // This device never held the row, so only the server's answer knows the delete.
  server.tombs.set('item|srv-1', { kind: 'item', uid: 'srv-1', deletedAt: ahead })
  store.set('mise.sync.enabled', '1')
  await importAll(file({
    lists: [{ id: 3, uid: 'l-9', name: 'Costco', kind: 'grocery', createdAt: 1, updatedAt: 1 }],
    items: [{ id: 9, uid: 'srv-1', listId: 3, displayName: 'Oats', canonicalKey: 'oat', section: 'pantry', checked: false, backlog: false, createdAt: 1, updatedAt: 20 }],
  }))
  const oats = await db.items.where('uid').equals('srv-1').first()
  assert.equal(oats?.listId, listId)
  assert.ok((oats?.updatedAt ?? 0) > ahead)
})

test('a list missing here comes back with its items', async () => {
  await reset()
  const n = await importAll(file({
    lists: [{ id: 4, uid: 'l-gone', name: 'Party', kind: 'grocery', createdAt: 1, updatedAt: 1 }],
    items: [{ id: 1, uid: 'i-chips', listId: 4, displayName: 'Chips', canonicalKey: 'chip', section: 'snacks', checked: false, backlog: false, createdAt: 1, updatedAt: 2 }],
  }))
  assert.deepEqual(n, { items: 1, recipes: 0, catalog: 0, lists: 1, skipped: 0 })
  const list = await db.lists.where('uid').equals('l-gone').first()
  assert.equal((await db.items.where('uid').equals('i-chips').first())?.listId, list?.id)
})

test('restoring the same file twice adds nothing the second time', async () => {
  await reset()
  const f = file({
    lists: [{ id: 4, uid: 'l-2', name: 'Party', kind: 'grocery', createdAt: 1, updatedAt: 1 }],
    items: [{ id: 1, uid: 'i-2', listId: 4, displayName: 'Chips', canonicalKey: 'chip', section: 'snacks', checked: false, backlog: false, createdAt: 1, updatedAt: 2 }],
    recipes: [{ id: 1, uid: 'r-2', title: 'Dip', servings: 2, ingredients: [], createdAt: 1, updatedAt: 1 }],
    catalog: [{ id: 1, uid: 'c-2', canonicalKey: 'chip', displayName: 'Chips', count: 1, favorite: false, lastAdded: 1, updatedAt: 1 }],
  })
  await importAll(f)
  assert.deepEqual(await importAll(f), { items: 0, recipes: 0, catalog: 0, lists: 0, skipped: 0 })
  assert.equal(await db.items.count(), 1)
})

test('a catalog row for a product here under another uid is left alone', async () => {
  await reset()
  await db.catalog.add({ uid: 'c-here', canonicalKey: 'milk', displayName: 'Milk', count: 3, favorite: true, lastAdded: 1 } as never)
  const n = await importAll(file({
    catalog: [{ id: 1, uid: 'c-file', canonicalKey: 'milk', displayName: 'Milk', count: 1, favorite: false, lastAdded: 1, updatedAt: 1 }],
  }))
  assert.equal(n.catalog, 0)
  assert.equal((await db.catalog.where('canonicalKey').equals('milk').first())?.uid, 'c-here')
})

test('with sync on, a restore that can’t sync first changes nothing', async () => {
  await reset()
  store.set('mise.sync.enabled', '1')
  nav.onLine = false
  try {
    await assert.rejects(
      importAll(file({ lists: [{ id: 4, uid: 'l-3', name: 'Party', kind: 'grocery', createdAt: 1, updatedAt: 1 }] })),
      /Restore needs a sync first/,
    )
    assert.equal(await db.lists.count(), 0)
  } finally {
    store.delete('mise.sync.enabled')
    nav.onLine = true
  }
})

test('with sync off, a restored row keeps the file’s stamp, so a newer account copy still wins (Fable 2)', async () => {
  await reset()
  const later = Date.now() - 60_000
  // The account holds the recipe, edited since the backup (it has methods now).
  server.records.set('recipe|rec-9', { kind: 'recipe', uid: 'rec-9', updatedAt: later,
    body: { title: 'Chili', servings: 4, ingredients: [], methods: [{ id: 'a' }, { id: 'b' }], createdAt: 1 } })
  // A new phone, signed out, sync off: restores the old backup.
  await importAll(file({ recipes: [{ id: 1, uid: 'rec-9', title: 'Chili', servings: 4, ingredients: [], createdAt: 1, updatedAt: 1_000 }] }))
  const here = await db.recipes.where('uid').equals('rec-9').first()
  assert.equal(here?.updatedAt, 1_000, 'the file’s own stamp')
  // Then signs in and turns sync on.
  store.set('mise.sync.enabled', '1')
  assert.equal((await sync()).ok, true)
  const methods = (server.records.get('recipe|rec-9')!.body as { methods?: unknown[] }).methods
  assert.equal(methods?.length, 2, 'the account’s newer copy stands')
  const after = (await db.recipes.where('uid').equals('rec-9').first()) as unknown as { methods?: unknown[] }
  assert.equal(after.methods?.length, 2)
})

test('with sync off, a row deleted here comes back one past that delete, with its own uid', async () => {
  await reset()
  const listId = await db.lists.add({ uid: 'l-off', name: 'Costco', kind: 'grocery', createdAt: 1 })
  await db.tombstones.add({ kind: 'item', uid: 'off-1', deletedAt: 5_000 })
  await importAll(file({
    lists: [{ id: 3, uid: 'l-off', name: 'Costco', kind: 'grocery', createdAt: 1, updatedAt: 1 }],
    items: [{ id: 9, uid: 'off-1', listId: 3, displayName: 'Rice', canonicalKey: 'rice', section: 'pantry', checked: false, backlog: false, createdAt: 1, updatedAt: 20 }],
  }))
  const rice = await db.items.where('uid').equals('off-1').first()
  assert.equal(rice?.listId, listId)
  assert.equal(rice?.updatedAt, 5_001)
})

test('a restore leaves out lists someone else shares with you, and their items (Fable 3)', async () => {
  await reset()
  store.set('mise.sync.account', 'acct-1')
  theirLists = ['bo-party']
  const n = await importAll(file({
    lists: [{ id: 4, uid: 'bo-party', name: 'Party', kind: 'grocery', createdAt: 1, updatedAt: 1 },
            { id: 5, uid: 'mine-1', name: 'Mine', kind: 'grocery', createdAt: 1, updatedAt: 1 }],
    items: [{ id: 1, uid: 'bo-chips', listId: 4, displayName: 'Chips', canonicalKey: 'chip', section: 'snacks', checked: false, backlog: false, createdAt: 1, updatedAt: 2 },
            { id: 2, uid: 'my-dip', listId: 5, displayName: 'Dip', canonicalKey: 'dip', section: 'snacks', checked: false, backlog: false, createdAt: 1, updatedAt: 2 }],
  }))
  assert.deepEqual(n, { items: 1, recipes: 0, catalog: 0, lists: 1, skipped: 1 })
  assert.equal(await db.lists.where('uid').equals('bo-party').count(), 0)
  assert.equal(await db.items.where('uid').equals('bo-chips').count(), 0)
})

test('with sync on, a restore leaves out a list you left, and its items (#1561)', async () => {
  await reset()
  store.set('mise.sync.account', 'acct-1')
  store.set('mise.sync.enabled', '1')
  theirLists = []
  left = ['bo-party']
  try {
    const n = await importAll(file({
      lists: [{ id: 4, uid: 'bo-party', name: 'Party', kind: 'grocery', createdAt: 1, updatedAt: 1 }],
      items: [{ id: 1, uid: 'bo-chips', listId: 4, displayName: 'Chips', canonicalKey: 'chip', section: 'snacks', checked: false, backlog: false, createdAt: 1, updatedAt: 2 }],
    }))
    assert.equal(n.lists, 0)
    assert.equal(n.skipped, 1)
    assert.equal(await db.lists.where('uid').equals('bo-party').count(), 0)
  } finally {
    left = []
  }
})

test('with sync on, a restore refuses when it can’t ask which lists are shared', async () => {
  await reset()
  store.set('mise.sync.account', 'acct-1')
  store.set('mise.sync.enabled', '1')
  theirLists = null
  await assert.rejects(
    importAll(file({ lists: [{ id: 4, uid: 'x-1', name: 'Party', kind: 'grocery', createdAt: 1, updatedAt: 1 }] })),
    /check which lists are shared/,
  )
  assert.equal(await db.lists.count(), 0)
})

test('with sync off and the session expired, a bound device still restores (Fable round 2)', async () => {
  await reset()
  store.set('mise.sync.account', 'acct-1')
  theirLists = 401
  const n = await importAll(file({ lists: [{ id: 4, uid: 'x-2', name: 'Party', kind: 'grocery', createdAt: 1, updatedAt: 1 }] }))
  assert.equal(n.lists, 1)
})

test('with sync off and someone else signed in, their shares leave nothing out', async () => {
  await reset()
  store.set('mise.sync.account', 'acct-1')
  signedIn = 'acct-2' // /shares would answer for acct-2, naming acct-1's own list as theirs
  theirLists = ['x-3']
  const n = await importAll(file({ lists: [{ id: 4, uid: 'x-3', name: 'Party', kind: 'grocery', createdAt: 1, updatedAt: 1 }] }))
  assert.equal(n.lists, 1)
  assert.equal(n.skipped, 0)
})

test('the Settings line names what came back', () => {
  assert.equal(restoredText({ items: 0, recipes: 0, catalog: 2, lists: 0, skipped: 0 }), 'Everything in that file is already here.')
  assert.equal(restoredText({ items: 1, recipes: 0, catalog: 0, lists: 0, skipped: 0 }), 'Added back 1 item. Anything already here was left as it is.')
  assert.equal(restoredText({ items: 0, recipes: 0, catalog: 0, lists: 0, skipped: 2 }),
    'Everything else in that file is already here. Left out 2 items on lists that belong to someone else.')
  assert.equal(restoredText({ items: 3, recipes: 2, catalog: 0, lists: 1, skipped: 0 }),
    'Added back 3 items, 2 recipes, and 1 list. Anything already here was left as it is.')
})
