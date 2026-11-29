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

const { db } = await import('./db')
const { importAll, restoredText } = await import('./backup')
const { keepingStamps, applyRemote } = await import('./sync')

async function reset() {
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
  assert.deepEqual(n, { items: 1, recipes: 0, catalog: 0, lists: 0 })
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
  await applyRemote({ records: [], tombstones: [{ kind: 'item', uid: 'srv-1', deletedAt: ahead }] })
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
  assert.deepEqual(n, { items: 1, recipes: 0, catalog: 0, lists: 1 })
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
  assert.deepEqual(await importAll(f), { items: 0, recipes: 0, catalog: 0, lists: 0 })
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

test('the Settings line names what came back', () => {
  assert.equal(restoredText({ items: 0, recipes: 0, catalog: 2, lists: 0 }), 'Everything in that file is already here.')
  assert.equal(restoredText({ items: 1, recipes: 0, catalog: 0, lists: 0 }), 'Added back 1 item. Anything already here was left as it is.')
  assert.equal(restoredText({ items: 3, recipes: 2, catalog: 0, lists: 1 }),
    'Added back 3 items, 2 recipes, and 1 list. Anything already here was left as it is.')
})
