/**
 * Editing, searching and cooking a recipe: the three pure rules underneath.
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
;(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class {}

const { splitSteps } = await import('./stepSplit')
const { matchesRecipe } = await import('./RecipesView')
const { fromRow, toRow } = await import('./RecipeEditor')
const { fillFromTable } = await import('./packSizes')

test('numbered lines become steps without their numbers', () => {
  assert.deepEqual(splitSteps('1. Heat oven to 400°F.\n2. Cook chicken.\n\n3. Bake.'),
    ['Heat oven to 400°F.', 'Cook chicken.', 'Bake.'])
})

test('one paragraph with inline numbers still splits', () => {
  assert.deepEqual(splitSteps('1. Brown the beef. 2. Add beans and simmer 5 minutes. 3. Serve.'),
    ['Brown the beef.', 'Add beans and simmer 5 minutes.', 'Serve.'])
})

test('a temperature or a quantity is not mistaken for a step number', () => {
  assert.deepEqual(splitSteps('Bake at 350 for 20 minutes, then rest 5 minutes.'),
    ['Bake at 350 for 20 minutes, then rest 5 minutes.'])
})

test('no instructions, no steps', () => {
  assert.deepEqual(splitSteps(undefined), [])
  assert.deepEqual(splitSteps('   '), [])
})

const enchiladas = {
  title: 'Creamy Green Chile Chicken Enchiladas',
  ingredients: [{ displayName: 'shredded Monterey Jack cheese' }, { displayName: 'flour tortillas' }],
} as never

test('search finds a recipe by an ingredient, any case, every word', () => {
  assert.equal(matchesRecipe(enchiladas, 'jack'), true)
  assert.equal(matchesRecipe(enchiladas, 'CHICKEN tortillas'), true)
  assert.equal(matchesRecipe(enchiladas, 'chicken beef'), false, 'every word must match')
  assert.equal(matchesRecipe(enchiladas, ''), true, 'empty search shows everything')
})

test('search ignores accents both ways', () => {
  const r = { title: 'Jalapeño poppers', ingredients: [] } as never
  assert.equal(matchesRecipe(r, 'jalapeno'), true)
  assert.equal(matchesRecipe({ title: 'Jalapeno dip', ingredients: [] } as never, 'jalapeño'), true)
})

const chicken = { displayName: 'boneless skinless chicken breasts', canonicalKey: 'chicken breast',
                  quantity: 1, unit: 'lb', section: 'meat' as const }

test('an untouched ingredient keeps its broader merge key', () => {
  const out = fromRow(toRow(chicken))
  assert.equal(out?.canonicalKey, 'chicken breast', 'so it still merges with other recipes\' chicken')
})

test('a renamed ingredient gets a new merge key', () => {
  const row = { ...toRow({ ...chicken, displayName: 'shredded 3 pepper blend cheese', canonicalKey: 'shredded cheese' }),
                displayName: 'Monterey Jack cheese' }
  assert.notEqual(fromRow(row)?.canonicalKey, 'shredded cheese')
})

test('amount text is parsed, blank or junk means none, and an empty row is dropped', () => {
  assert.equal(fromRow({ ...toRow(chicken), qtyText: '1,5' })?.quantity, 1.5)
  assert.equal(fromRow({ ...toRow(chicken), qtyText: '' })?.quantity, undefined)
  assert.equal(fromRow({ ...toRow(chicken), qtyText: 'some' })?.quantity, undefined)
  assert.equal(fromRow({ ...toRow(chicken), displayName: '   ' }), null)
})

test('the pack to buy survives an edit', () => {
  const beans = { displayName: 'black beans', canonicalKey: 'black beans', quantity: 1, unit: 'can',
                  section: 'pantry' as const, buyCount: 1, sizeAmount: 15, sizeUnit: 'oz', packaging: 'can' }
  const out = fromRow({ ...toRow(beans), qtyText: '2' })
  // The pack stays, and its count follows the new amount (#894).
  assert.deepEqual([out?.buyCount, out?.sizeAmount, out?.packaging], [2, 15, 'can'])
})

test('editing an estimated amount makes it the cook\'s: the ≈ mark goes (#774)', () => {
  const cumin = { displayName: 'cumin', canonicalKey: 'cumin', quantity: 1, unit: 'tsp',
                  section: 'baking' as const, amountEstimated: true }
  assert.equal(fromRow(toRow(cumin))?.amountEstimated, true, 'untouched keeps the mark')
  assert.equal(fromRow({ ...toRow(cumin), qtyText: '2' })?.amountEstimated, undefined)
  assert.equal(fromRow({ ...toRow(cumin), unit: 'tbsp' })?.amountEstimated, undefined)
})

test('an estimated pack goes when the amount changes, so Standardize refills it (#877)', () => {
  const velveeta = { displayName: 'Velveeta', canonicalKey: 'velveeta', quantity: 1, unit: 'block', section: 'dairy' as const,
                     buyCount: 1, sizeAmount: 32, sizeUnit: 'oz', packaging: 'block', sizeEstimated: true, estimateAsked: true }
  const kept = fromRow(toRow(velveeta))
  assert.deepEqual([kept?.buyCount, kept?.sizeAmount, kept?.sizeEstimated, kept?.estimateAsked], [1, 32, true, true], 'untouched keeps it')
  for (const edit of [{ qtyText: '2' }, { unit: 'blocks' }]) {
    const out = fromRow({ ...toRow(velveeta), ...edit })
    assert.deepEqual([out?.buyCount, out?.sizeAmount, out?.sizeUnit, out?.packaging, out?.sizeEstimated], [undefined, undefined, undefined, undefined, undefined], JSON.stringify(edit))
    assert.equal(out?.estimateAsked, undefined, 'a new question for Standardize')
  }
  // Standardize then sizes it for the new amount: two blocks.
  const refilled = fillFromTable(fromRow({ ...toRow(velveeta), qtyText: '2' })!)
  assert.deepEqual([refilled.buyCount, refilled.sizeAmount, refilled.packaging], [2, 32, 'block'])
})

test('renaming a line makes it a new question for Standardize; editing its amount does not', () => {
  const oil = { displayName: 'oil for frying', canonicalKey: 'oil', section: 'pantry' as const, estimateAsked: true }
  assert.equal(fromRow(toRow(oil))?.estimateAsked, true)
  assert.equal(fromRow({ ...toRow(oil), qtyText: '2' })?.estimateAsked, true)
  assert.equal(fromRow({ ...toRow(oil), displayName: 'peanut oil' })?.estimateAsked, undefined)
})

test('editing 2 jars of harissa to 3 saves 3 to buy (#894)', () => {
  const harissa = { displayName: 'harissa', canonicalKey: 'harissa', section: 'condiments' as const, quantity: 2, unit: 'jar', buyCount: 2, sizeAmount: 10, sizeUnit: 'oz', packaging: 'jar' }
  const out = fromRow({ ...toRow(harissa), qtyText: '3' })
  assert.equal(out?.buyCount, 3)
  assert.equal(fromRow(toRow(harissa))?.buyCount, 2)
})

test('editing a range amount drops the old top, so it no longer buys for it (#1591)', async () => {
  const { buyQuantity } = await import('./buy')
  const cans = { displayName: 'black beans', canonicalKey: 'black beans', section: 'pantry' as const, quantity: 2, quantityMax: 4, unit: 'can' }
  assert.equal(fromRow(toRow(cans))?.quantityMax, 4, 'untouched keeps the range')
  const out = fromRow({ ...toRow(cans), qtyText: '1' })!
  assert.equal(out.quantityMax, undefined)
  assert.equal(buyQuantity(out, 1), 1)
  assert.equal(fromRow({ ...toRow(cans), unit: 'jar' })?.quantityMax, undefined)
})
