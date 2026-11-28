/**
 * The simplification pass (#821): Grocery Trip, Next time / Someday retired
 * into sub-lists, one row per ingredient across units and describing words,
 * the pack count following the merged amount, and one way amounts read.
 */
import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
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
;(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class {}

const { db, subListParent } = await import('./db')
await import('./sync')
const { addItem, formatQty, mergedAmount } = await import('./list')
const { retireBacklog } = await import('./retire')
const { amountText, unitWord } = await import('./amount')
const { rescaleCount, recipeAmount } = await import('./buy')
const { ensureSeed } = await import('./lists')

let main = 0
beforeEach(async () => {
  await db.items.clear()
  await db.lists.clear()
  await db.tombstones.clear()
  main = await db.lists.add({ name: 'My list', kind: 'grocery', createdAt: 1, uid: 'default:list', updatedAt: 0 })
})

const rows = async (listId: number) => db.items.where('listId').equals(listId).toArray()

// ---- Grocery Trip and the retired tab --------------------------------------

test('a new install seeds "Grocery Trip"', async () => {
  await db.lists.clear()
  const id = await ensureSeed()
  assert.equal((await db.lists.get(id))?.name, 'Grocery Trip')
})

test('the untouched "My list" becomes Grocery Trip; a chosen name stays', async () => {
  assert.equal((await retireBacklog()).renamed, true)
  assert.equal((await db.lists.get(main))?.name, 'Grocery Trip')
  assert.equal((await retireBacklog()).renamed, false, 'once')
  await db.lists.update(main, { name: 'Aldi Run' })
  await retireBacklog()
  assert.equal((await db.lists.get(main))?.name, 'Aldi Run')
})

test('parked rows move to a Next Time sub-list, with their uids; nothing is hidden', async () => {
  const bread = await addItem({ listId: main, displayName: 'bread', section: 'bakery', backlog: true })
  const eggs = await addItem({ listId: main, displayName: 'eggs', section: 'dairy', backlog: true })
  await addItem({ listId: main, displayName: 'milk', section: 'dairy' })
  const uid = (await db.items.get(bread))!.uid
  const r = await retireBacklog()
  assert.equal(r.moved, 2)
  const lists = await db.lists.toArray()
  const next = lists.find((l) => l.name === 'Next Time')!
  assert.equal(subListParent(next, lists)?.id, main, 'under the list they were parked on')
  const moved = await rows(next.id!)
  assert.deepEqual(moved.map((i) => i.displayName).sort(), ['bread', 'eggs'])
  assert.ok(moved.every((i) => !i.backlog))
  assert.equal((await db.items.get(bread))!.uid, uid, 'a move, not a delete and an add')
  assert.deepEqual((await rows(main)).map((i) => i.displayName), ['milk'])
  void eggs
  // A second run, and a later straggler from an older build, reuse the sub-list.
  await addItem({ listId: main, displayName: 'jam', section: 'pantry', backlog: true })
  await retireBacklog()
  assert.equal((await db.lists.toArray()).filter((l) => l.name === 'Next Time').length, 1)
  assert.equal((await rows(next.id!)).length, 3)
})

test('a tasks list parks into Someday', async () => {
  const tasks = await db.lists.add({ name: 'To Do', kind: 'tasks', createdAt: 2 })
  await addItem({ listId: tasks, displayName: 'paint the shed', section: 'other', backlog: true })
  await retireBacklog()
  const lists = await db.lists.toArray()
  const someday = lists.find((l) => l.name === 'Someday')!
  assert.equal(someday.kind, 'tasks')
  assert.equal(subListParent(someday, lists)?.id, tasks)
})

// ---- One row per ingredient ------------------------------------------------

test('a row with no amount takes the new amount', async () => {
  await addItem({ listId: main, displayName: 'Milk', section: 'dairy' })
  await addItem({ listId: main, displayName: 'milk', quantity: 2 / 3, unit: 'cup', section: 'dairy' })
  const r = await rows(main)
  assert.equal(r.length, 1)
  assert.equal(formatQty(r[0]), '⅔ cup')
})

test('cups and tablespoons add up in the bigger unit', () => {
  assert.deepEqual(mergedAmount({ quantity: 1, unit: 'cup' }, { quantity: 4, unit: 'tbsp' }), { quantity: 1.25, unit: 'cup' })
  assert.deepEqual(mergedAmount({ quantity: 4, unit: 'tbsp' }, { quantity: 1, unit: 'cup' }), { quantity: 1.25, unit: 'cup' })
  assert.deepEqual(mergedAmount({ quantity: 1, unit: 'lb' }, { quantity: 8, unit: 'oz' }), { quantity: 1.5, unit: 'lb' })
})

test('cans and pounds stay two rows', async () => {
  await addItem({ listId: main, displayName: 'black beans', quantity: 2, unit: 'can', section: 'pantry' })
  await addItem({ listId: main, displayName: 'black beans', quantity: 1, unit: 'lb', section: 'pantry' })
  assert.equal((await rows(main)).length, 2)
})

test('low-sodium broth and broth are one row, under the more specific name', async () => {
  await addItem({ listId: main, displayName: 'chicken broth', quantity: 4, unit: 'cup', section: 'pantry' })
  await addItem({ listId: main, displayName: 'low-sodium chicken broth', quantity: 2, unit: 'cup', section: 'pantry' })
  const r = await rows(main)
  assert.equal(r.length, 1)
  assert.equal(r[0].displayName, 'low-sodium chicken broth')
  assert.equal(r[0].quantity, 6)
})

test('look-alikes the describing words do not cover stay apart', async () => {
  for (const name of ['chicken broth', 'chicken broth mix', 'rice', 'rice mix', 'tofu', 'extra firm tofu']) {
    await addItem({ listId: main, displayName: name, section: 'pantry' })
  }
  assert.equal((await rows(main)).length, 6)
})

test('a tasks list still keeps units apart', async () => {
  const tasks = await db.lists.add({ name: 'To Do', kind: 'tasks', createdAt: 2 })
  await addItem({ listId: tasks, displayName: 'paint', quantity: 1, unit: 'gallon', section: 'other' })
  await addItem({ listId: tasks, displayName: 'paint', quantity: 2, unit: 'quart', section: 'other' })
  assert.equal((await rows(tasks)).length, 2)
})

test('milk: the carton survives a merge and the count follows the amount (#816)', async () => {
  await addItem({ listId: main, displayName: 'milk', quantity: 1, unit: 'cup', section: 'dairy' })
  await addItem({ listId: main, displayName: 'milk', quantity: 2 / 3, unit: 'cup', section: 'dairy',
    buyCount: 1, sizeAmount: 32, sizeUnit: 'fl oz', packaging: 'carton' })
  let [row] = await rows(main)
  assert.equal(row.packaging, 'carton', 'used to be dropped')
  assert.equal(row.buyCount, 1)
  await addItem({ listId: main, displayName: 'milk', quantity: 4, unit: 'cup', section: 'dairy',
    buyCount: 1, sizeAmount: 32, sizeUnit: 'fl oz', packaging: 'carton' })
  ;[row] = await rows(main)
  assert.equal(row.buyCount, 2, '5⅔ cups is two 32 oz cartons, not three')
})

test('rescaleCount: cups against cartons, cans against cans, and a bare count says nothing', () => {
  const carton = { sizeAmount: 32, sizeUnit: 'fl oz', packaging: 'carton' }
  assert.equal(rescaleCount({ displayName: 'milk', quantity: 5, unit: 'cup', ...carton }), 2)
  assert.equal(rescaleCount({ displayName: 'black beans', quantity: 3, unit: 'can', sizeAmount: 15, sizeUnit: 'oz', packaging: 'can' }), 3)
  assert.equal(rescaleCount({ displayName: 'eggs', quantity: 2, sizeAmount: 12, sizeUnit: 'ct', packaging: 'carton' }), null)
  assert.equal(rescaleCount({ displayName: 'milk', unit: 'cup', ...carton }), null, 'no amount')
})

// ---- One way amounts read --------------------------------------------------

test('amounts read as fractions with plural units', () => {
  assert.equal(amountText(0.5, 'tsp'), '½ tsp')
  assert.equal(amountText(4, 'cup'), '4 cups')
  assert.equal(amountText(1, 'cup'), '1 cup')
  assert.equal(amountText(2.34, 'cup'), '2⅓ cups')
  assert.equal(amountText(2.45, 'cup'), '2.45 cups')
  assert.equal(amountText(2, 'bunch'), '2 bunches')
  assert.equal(amountText(3, 'whole'), '3')
  assert.equal(unitWord('oz', 8), 'oz')
  assert.equal(unitWord('cups', 2), 'cups', 'already plural')
  assert.equal(formatQty({ quantity: 0.5, unit: 'tsp' }), '½ tsp')
  assert.equal(recipeAmount({ quantity: 4, unit: 'cup' }), '4 cups')
  assert.equal(recipeAmount({ quantity: 2, quantityMax: 3, unit: 'soup can' }), '2 to 3 soup cans')
})

// ---- What a recipe line puts on the list (Devon 2026-11-28) -----------------

test('recipe adds: a spoon amount goes on as the name alone, garlic cloves as heads', async () => {
  const { recipeListLine } = await import('./recipes')
  const oregano = recipeListLine({ displayName: 'dried oregano', canonicalKey: 'oregano', section: 'pantry', quantity: 1, unit: 'tsp' }, 1, main, null)
  assert.equal(oregano.quantity, undefined)
  assert.equal(oregano.unit, undefined)
  const garlic = recipeListLine({ displayName: 'garlic', canonicalKey: 'garlic', section: 'produce', quantity: 3, unit: 'cloves' }, 1, main, null)
  assert.equal(garlic.quantity, 1)
  assert.equal(garlic.unit, 'head')
  // A pack the review picked wins over both.
  const picked = recipeListLine({ displayName: 'dried oregano', canonicalKey: 'oregano', section: 'pantry', quantity: 1, unit: 'tsp' }, 1, main, { buyCount: 1, sizeAmount: 0.75, sizeUnit: 'oz', packaging: 'jar' })
  assert.equal(picked.packaging, 'jar')
  assert.equal(picked.unit, 'tsp')
  // Two recipes' garlic land as one row of heads.
  await addItem(garlic)
  await addItem(recipeListLine({ displayName: 'garlic', canonicalKey: 'garlic', section: 'produce', quantity: 2, unit: 'cloves' }, 1, main, null))
  const g = (await rows(main)).filter((r) => r.canonicalKey === 'garlic')
  assert.equal(g.length, 1)
  assert.equal(g[0].unit, 'head')
})

test('milk and condensed milk stay two rows (Fable round 1)', async () => {
  await addItem({ listId: main, displayName: 'Milk', section: 'dairy' })
  await addItem({ listId: main, displayName: 'condensed milk', section: 'pantry', quantity: 1, unit: 'can' })
  await addItem({ listId: main, displayName: 'sweetened condensed milk', section: 'pantry', quantity: 1, unit: 'can' })
  const names = (await rows(main)).map((r) => r.displayName).sort()
  assert.deepEqual(names, ['Milk', 'condensed milk', 'sweetened condensed milk'])
})
