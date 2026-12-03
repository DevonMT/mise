/**
 * Already on the list (#1114): the Add sheet's "On Grocery Trip: 2 lb" note,
 * which lines start unticked, and the Undo on its toast.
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

const { db } = await import('./db')
const { addItem, findMergeTarget } = await import('./list')
const { addWithUndo, covers, onList, onListAll, onListNote } = await import('./alreadyOn')
const { recipeListLine } = await import('./recipes')
const { buyLine } = await import('./buy')

let trip = 0

beforeEach(async () => {
  await db.items.clear()
  await db.lists.clear()
  await db.catalog.clear()
  trip = await db.lists.add({ name: 'Grocery Trip', kind: 'grocery', createdAt: 1 })
})

const rowsOn = (listId: number) => db.items.where('listId').equals(listId).toArray()
const line = (displayName: string, quantity: number | undefined, unit: string, section = 'meat' as const) =>
  ({ listId: trip, displayName, canonicalKey: displayName.toLowerCase(), quantity, unit, section })

// ── covers ─────────────────────────────────────────────────────────────────

test('same unit: covered at or above the amount, not below', () => {
  assert.equal(covers({ quantity: 2, unit: 'lb' }, { quantity: 2, unit: 'lb' }), true)
  assert.equal(covers({ quantity: 3, unit: 'lb' }, { quantity: 2, unit: 'lb' }), true)
  assert.equal(covers({ quantity: 1, unit: 'lb' }, { quantity: 2, unit: 'lb' }), false, 'partly covered')
})

test('units of one family compare; other units never cover', () => {
  assert.equal(covers({ quantity: 1, unit: 'lb' }, { quantity: 12, unit: 'oz' }), true)
  assert.equal(covers({ quantity: 1, unit: 'cup' }, { quantity: 20, unit: 'tbsp' }), false, '16 tbsp in a cup')
  assert.equal(covers({ quantity: 12, unit: '' }, { quantity: 1, unit: 'dozen' }), true)
  assert.equal(covers({ quantity: 2, unit: 'can' }, { quantity: 1, unit: 'lb' }), false, 'cans and pounds')
  assert.equal(covers({ quantity: 16, unit: 'oz' }, { quantity: 1, unit: 'cup' }), false, 'weight is not volume')
})

test('a line with no amount is covered by any row; a row with none covers nothing measured', () => {
  assert.equal(covers({ quantity: undefined, unit: undefined }, { quantity: undefined, unit: undefined }), true)
  assert.equal(covers({ quantity: 1, unit: 'tsp' }, { quantity: undefined }), true)
  assert.equal(covers({ quantity: undefined }, { quantity: 2, unit: 'lb' }), false)
})

// ── on the list ────────────────────────────────────────────────────────────

test('covered: adding the chili again finds the 2 lb and starts unticked', async () => {
  await addItem(line('Ground beef', 2, 'lb'))
  const hit = onList(await rowsOn(trip), line('ground beef', 2, 'lb'), true)
  assert.ok(hit)
  assert.equal(hit.covers, true)
  assert.equal(onListNote(hit, 'Grocery Trip', 'ground beef'), 'On Grocery Trip: 2 lb')
})

test('partly covered: the note shows, the line stays ticked', async () => {
  await addItem(line('Ground beef', 1, 'lb'))
  const hit = onList(await rowsOn(trip), line('ground beef', 2, 'lb'), true)
  assert.equal(hit?.covers, false)
  assert.equal(onListNote(hit!, 'Grocery Trip', 'ground beef'), 'On Grocery Trip: 1 lb')
})

test('different units: the row is found even though it would not merge', async () => {
  await addItem(line('Kidney beans', 2, 'can', 'pantry' as never))
  const want = line('kidney beans', 1, 'lb', 'pantry' as never)
  assert.equal(await findMergeTarget(want), undefined, 'cans and pounds stay two rows')
  const hit = onList(await rowsOn(trip), want, true)
  assert.equal(hit?.covers, false, "can't tell, so it stays ticked")
  assert.equal(onListNote(hit!, 'Grocery Trip', 'kidney beans'), 'On Grocery Trip: 2 cans')
})

test('the note names the row when it is filed under another name', async () => {
  await addItem({ listId: trip, displayName: 'low-sodium chicken broth', canonicalKey: 'low-sodium chicken broth',
                  quantity: 4, unit: 'cup', section: 'pantry' })
  const hit = onList(await rowsOn(trip), { listId: trip, displayName: 'chicken broth', canonicalKey: 'chicken broth',
                                           quantity: 2, unit: 'cup', section: 'pantry' }, true)
  assert.equal(hit?.covers, true)
  assert.equal(onListNote(hit!, 'Grocery Trip', 'chicken broth'), 'On Grocery Trip: Low-Sodium Chicken Broth, 4 cups')
})

test('a checked-off row is shown but never covers', async () => {
  const id = await addItem(line('Ground beef', 2, 'lb'))
  await db.items.update(id, { checked: true })
  const hit = onList(await rowsOn(trip), line('ground beef', 2, 'lb'), true)
  assert.equal(hit?.covers, false)
  assert.equal(onListNote(hit!, 'Grocery Trip', 'ground beef'), 'Checked off on Grocery Trip: 2 lb')
})

test('nothing on the list: no note', async () => {
  await addItem(line('Onion', 1, ''))
  assert.equal(onList(await rowsOn(trip), line('ground beef', 2, 'lb'), true), null)
})

test('the note reads the line as the add would write it: scaled, top of a range', async () => {
  await addItem(line('Ground beef', 2, 'lb'))
  const ing = { displayName: 'ground beef', canonicalKey: 'ground beef', quantity: 1, quantityMax: 1.5, unit: 'lb', section: 'meat' as const }
  const once = recipeListLine(ing, 1, trip, buyLine(ing, 1).plan)
  const twice = recipeListLine(ing, 2, trip, buyLine(ing, 2).plan)
  assert.equal(onList(await rowsOn(trip), once, true)?.covers, true, '1.5 lb fits in 2')
  assert.equal(onList(await rowsOn(trip), twice, true)?.covers, false, '3 lb does not')
})

// ── undo ───────────────────────────────────────────────────────────────────

const strip = ({ updatedAt: _u, ...r }: Record<string, unknown>) => r

test('Undo puts the list back exactly: merged rows restored, new rows gone', async () => {
  await addItem({ ...line('Ground beef', 2, 'lb'), buyCount: 2, sizeAmount: 1, sizeUnit: 'lb', packaging: 'pack' })
  await addItem(line('Kidney beans', 2, 'can', 'pantry' as never))
  const other = await db.lists.add({ name: 'Costco', kind: 'grocery', createdAt: 2 })
  await addItem({ ...line('Ground beef', 5, 'lb'), listId: other })
  const before = (await rowsOn(trip)).map(strip)
  const elsewhere = (await rowsOn(other)).map(strip)

  const { added, undo } = await addWithUndo(trip, [
    line('ground beef', 2, 'lb'),             // merges: 2 lb → 4 lb, 4 packs
    line('Crushed tomatoes', 1, 'can', 'pantry' as never), // new row
    line('crushed tomatoes', 1, 'can', 'pantry' as never), // merges into the row just made
    line('kidney beans', 1, 'lb', 'pantry' as never),      // other unit: a second row
  ])
  assert.equal(added, 4)
  const mid = await rowsOn(trip)
  assert.equal(mid.length, 4)
  assert.equal(mid.find((r) => r.canonicalKey === 'ground beef')?.quantity, 4)

  await undo()
  assert.deepEqual((await rowsOn(trip)).map(strip), before)
  assert.deepEqual((await rowsOn(other)).map(strip), elsewhere, 'another list is untouched')
})

test('Undo leaves alone a row the add never touched, even if it changed meanwhile', async () => {
  const milk = await addItem(line('Milk', 1, 'gal', 'dairy' as never))
  const { undo } = await addWithUndo(trip, [line('ground beef', 2, 'lb')])
  await db.items.update(milk, { checked: true })
  await undo()
  const rows = await rowsOn(trip)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].checked, true, 'the tick made after the add stays')
})

test('two recipes share what is on the list: the first covered line uses it up', async () => {
  await addItem(line('Ground beef', 2, 'lb'))
  const rows = await rowsOn(trip)
  const [chili, tacos, more] = onListAll(rows, [line('ground beef', 2, 'lb'), line('ground beef', 1, 'lb'), line('ground beef', 8, 'oz')], true)
  assert.equal(chili?.covers, true)
  assert.equal(tacos?.covers, false, '2 lb was the chili\'s')
  assert.equal(more?.covers, false)
  // Ounces use up pounds too, and an uncovered line uses nothing.
  const [a, b, c] = onListAll(rows, [line('ground beef', 3, 'lb'), line('ground beef', 16, 'oz'), line('ground beef', 1, 'lb')], true)
  assert.deepEqual([a?.covers, b?.covers, c?.covers], [false, true, true])
})

test('a plural on the list is the same name', async () => {
  await addItem({ listId: trip, displayName: 'Lemons', canonicalKey: 'lemon', quantity: 3, unit: '', section: 'produce' })
  const hit = onList(await rowsOn(trip), { listId: trip, displayName: 'Lemon', canonicalKey: 'lemon', quantity: 1, unit: '', section: 'produce' }, true)
  assert.equal(onListNote(hit!, 'Grocery Trip', 'Lemon'), 'On Grocery Trip: 3')
})

test('a line left out for another reason does not use up the row', async () => {
  await addItem(line('Ground beef', 2, 'lb'))
  const rows = await rowsOn(trip)
  const lines = [line('ground beef', 2, 'lb'), line('ground beef', 2, 'lb')]
  // The first is in the pantry (or ticked by hand), so the second still has the 2 lb.
  const [a, b] = onListAll(rows, lines, true, (k) => k !== 0)
  assert.deepEqual([a?.covers, b?.covers], [true, true])
})

test('a line that will not write takes the earlier ones back off', async () => {
  await addItem(line('Ground beef', 2, 'lb'))
  const before = (await rowsOn(trip)).map(strip)
  const bad = { ...line('Onion', 1, ''), get displayName(): string { throw new Error('no') } }
  await assert.rejects(addWithUndo(trip, [line('ground beef', 1, 'lb'), line('Garlic', 1, 'head', 'produce' as never), bad]))
  assert.deepEqual((await rowsOn(trip)).map(strip), before)
})
