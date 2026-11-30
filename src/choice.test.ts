/**
 * "Or" lines (#1084): a recipe line with two choices. The line is the pick,
 * `or` is the other one, and switching swaps them.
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

const { swapChoice, otherChoice, choiceText } = await import('./choice')
const { decodeShare, shareRecipePayload, sharedLines } = await import('./share')
const { recipeText } = await import('./recipeText')
const { recipeListLine } = await import('./recipes')
const { matchesRecipe } = await import('./RecipesView')
const { fromRow, toRow } = await import('./RecipeEditor')
import type { Recipe, RecipeIngredient } from './db'

const onion: RecipeIngredient = {
  displayName: 'onion, finely chopped',
  canonicalKey: 'onion',
  quantity: 0.5,
  unit: 'cup',
  section: 'produce',
  or: { displayName: 'onion powder', canonicalKey: 'onion powder', quantity: 1.5, unit: 'tsp', section: 'pantry' },
}

const meatloaf: Recipe = {
  title: 'BBQ Meatloaf',
  servings: 8,
  createdAt: 0,
  ingredients: [
    { displayName: 'ground beef', canonicalKey: 'ground beef', quantity: 2, unit: 'lb', section: 'meat' },
    onion,
  ],
}

test('switching makes the other choice the line, and the old one the other', () => {
  const s = swapChoice(onion)
  assert.equal(s.displayName, 'onion powder')
  assert.equal(s.canonicalKey, 'onion powder')
  assert.equal(s.quantity, 1.5)
  assert.equal(s.unit, 'tsp')
  assert.equal(s.section, 'pantry')
  assert.equal(s.or?.displayName, 'onion, finely chopped')
  assert.equal(s.or?.quantity, 0.5)
  assert.equal(s.or?.section, 'produce')
  // Neither side carries a nested choice.
  assert.equal(s.or?.or, undefined)
})

test('switching twice is where it started', () => {
  assert.deepEqual(swapChoice(swapChoice(onion)), onion)
})

test('optional stays with the line, whichever choice is picked', () => {
  const s = swapChoice({ ...onion, optional: true })
  assert.equal(s.optional, true)
  assert.equal(s.or?.optional, undefined)
})

test('a field only one side has does not leak to the other', () => {
  // The onion has a pack; the powder has none. After a switch the powder line
  // must not say "buy a 3 lb bag".
  const bagged = { ...onion, buyCount: 1, sizeAmount: 3, sizeUnit: 'lb', packaging: 'bag', sizeEstimated: true }
  const s = swapChoice(bagged)
  assert.equal(s.buyCount, undefined)
  assert.equal(s.sizeAmount, undefined)
  assert.equal(s.packaging, undefined)
  assert.equal(s.sizeEstimated, undefined)
  assert.equal(s.or?.packaging, 'bag')
  assert.deepEqual(swapChoice(s), bagged)
})

test('a line with no other choice is unchanged', () => {
  const plain = meatloaf.ingredients[0]
  assert.deepEqual(swapChoice(plain), plain)
})

test('a malformed choice from another build is not a choice', () => {
  assert.equal(otherChoice({ ...onion, or: { ...onion.or!, displayName: '  ' } }), undefined)
  assert.equal(otherChoice({ ...onion, or: 'onion powder' as unknown as RecipeIngredient }), undefined)
  assert.equal(otherChoice({ ...onion, or: { ...onion.or!, unit: {} as unknown as string } }), undefined)
  assert.equal(otherChoice({ ...onion, or: { ...onion.or!, quantity: '2' as unknown as number } }), undefined)
})

test('the other choice reads scaled', () => {
  assert.equal(choiceText(onion.or!, 2), '3 tsp onion powder')
  assert.equal(choiceText(onion, 1), '½ cup onion, finely chopped')
})

test('the list gets the pick and never the other choice', () => {
  const line = recipeListLine(swapChoice(onion), 1, 1, null)
  assert.equal(line.displayName, 'onion powder')
  assert.equal('or' in line, false)
  const back = recipeListLine(onion, 1, 1, null)
  assert.equal(back.displayName, 'onion, finely chopped')
})

test('a share link carries both choices, and the pick stays the line', async () => {
  const payload = shareRecipePayload(meatloaf)
  const body = 'r.' + Buffer.from(JSON.stringify(payload)).toString('base64url')
  const back = await decodeShare('#i=' + body)
  assert.equal(back?.t, 'recipe')
  if (back?.t !== 'recipe') return
  const lines = sharedLines(back.ingredients)
  assert.equal(lines[1].displayName, 'onion, finely chopped')
  assert.equal(lines[1].or?.displayName, 'onion powder')
  assert.equal(lines[1].or?.quantity, 1.5)
  assert.equal(lines[1].or?.unit, 'tsp')
  assert.equal(lines[0].or, undefined)
})

test('a shared choice without a name is dropped, and never nests', () => {
  const lines = sharedLines([
    { n: 'onion', k: 'onion', s: 'produce', or: { n: '', k: '', s: 'pantry' } },
    { n: 'garlic', k: 'garlic', s: 'produce', or: { n: 'garlic powder', s: 'pantry', or: { n: 'x', k: 'x', s: 'other' } } },
  ])
  assert.equal(lines[0].or, undefined)
  assert.equal(lines[1].or?.displayName, 'garlic powder')
  assert.equal(lines[1].or?.canonicalKey, 'garlic powder')
  assert.equal((lines[1].or as RecipeIngredient | undefined)?.or, undefined)
})

test('the texted recipe names both choices', () => {
  const text = recipeText(meatloaf, 1)
  assert.match(text, /• ½ cup onion, finely chopped, or 1½ tsp onion powder/)
})

test('search finds a recipe by its other choice', () => {
  assert.equal(matchesRecipe(meatloaf, 'onion powder'), true)
})

test('the editor keeps the other choice, and drops one left blank', () => {
  const row = toRow(onion)
  assert.equal(row.orRow?.displayName, 'onion powder')
  const saved = fromRow(row)
  assert.equal(saved?.or?.displayName, 'onion powder')
  assert.equal(saved?.or?.quantity, 1.5)
  assert.equal(saved?.or?.unit, 'tsp')
  const blank = fromRow({ ...row, orRow: { ...row.orRow!, displayName: '' } })
  assert.equal(blank?.or, undefined)
  const removed = fromRow({ ...row, orRow: undefined })
  assert.equal(removed?.or, undefined)
})

const { parsedChoice } = await import('./choice')
const { saveRecipeFromParse } = await import('./recipes')
const { db } = await import('./db')

test('a parsed swap becomes the line\'s other choice', () => {
  const c = parsedChoice({ displayName: 'onion', section: 'produce', orName: 'onion powder', orCanonicalKey: 'onion powder', orQuantity: 1.5, orUnit: 'tsp', orSection: 'baking' })
  assert.deepEqual(c, { displayName: 'onion powder', canonicalKey: 'onion powder', quantity: 1.5, unit: 'tsp', section: 'baking' })
})

test('a parsed line with no swap, or a model slip, has no other choice', () => {
  assert.equal(parsedChoice({ displayName: 'onion', section: 'produce' }), undefined)
  assert.equal(parsedChoice({ displayName: 'onion', section: 'produce', orName: null, orQuantity: null }), undefined)
  assert.equal(parsedChoice({ displayName: 'onion', section: 'produce', orName: '  ' }), undefined)
  // The same product named twice is not a swap.
  assert.equal(parsedChoice({ displayName: 'Onion', section: 'produce', orName: 'onion' }), undefined)
})

test('a parsed swap with a bad amount or aisle keeps what it can', () => {
  const c = parsedChoice({ displayName: 'ground beef', section: 'meat', orName: 'ground turkey', orQuantity: -2, orUnit: ' ', orSection: 'aisle 9' })
  assert.deepEqual(c, { displayName: 'ground turkey', canonicalKey: 'ground turkey', section: 'meat' })
  // A name every object has is still not an aisle.
  assert.equal(parsedChoice({ displayName: 'beef', section: 'meat', orName: 'turkey', orSection: 'constructor' })?.section, 'meat')
})

test('a pasted recipe saves its swap lines with the first choice picked', async () => {
  const id = await saveRecipeFromParse({
    sourceType: 'recipe',
    recipeTitle: 'Swap Test Meatloaf',
    servings: 8,
    instructions: null,
    items: [
      { displayName: 'onion', canonicalKey: 'onion', quantity: 0.5, unit: 'cup', section: 'produce',
        orName: 'onion powder', orCanonicalKey: 'onion powder', orQuantity: 1.5, orUnit: 'tsp', orSection: 'baking' },
      { displayName: 'eggs', canonicalKey: 'egg', quantity: 2, unit: 'whole', section: 'dairy',
        orName: null, orCanonicalKey: null, orQuantity: null, orUnit: null, orSection: null },
    ],
  })
  const r = await db.recipes.get(id!)
  assert.equal(r?.ingredients[0].displayName, 'onion')
  assert.equal(r?.ingredients[0].or?.displayName, 'onion powder')
  assert.equal(r?.ingredients[0].or?.unit, 'tsp')
  assert.equal(r?.ingredients[1].or, undefined)
})

const { switchChoiceIn } = await import('./swapSave')

test('a tap on the swap saves it as the pick, and a stale tap does nothing (#1086)', async () => {
  const onion: RecipeIngredient = {
    displayName: 'onion, finely chopped', canonicalKey: 'onion', quantity: 0.5, unit: 'cup', section: 'produce',
    or: { displayName: 'onion powder', canonicalKey: 'onion powder', quantity: 1.5, unit: 'tsp', section: 'pantry' },
  }
  const salt: RecipeIngredient = { displayName: 'salt', canonicalKey: 'salt', section: 'pantry' }
  const id = (await db.recipes.add({ title: 'Swap Tap Chili', servings: 6, ingredients: [salt, onion], createdAt: 1 })) as number

  assert.equal(await switchChoiceIn(id, undefined, 1, onion), true)
  let r = await db.recipes.get(id)
  assert.equal(r?.ingredients[1].displayName, 'onion powder')
  assert.equal(r?.ingredients[1].or?.displayName, 'onion, finely chopped')
  assert.equal(r?.ingredients[0].displayName, 'salt')

  // The screen still showed the onion as the pick: that line has moved on, so
  // the tap is not applied a second time (it would switch it back).
  assert.equal(await switchChoiceIn(id, undefined, 1, onion), false)
  // A line with no swap, or an index past the end, is left alone.
  assert.equal(await switchChoiceIn(id, undefined, 0, salt), false)
  assert.equal(await switchChoiceIn(id, undefined, 5, onion), false)
  r = await db.recipes.get(id)
  assert.equal(r?.ingredients[1].displayName, 'onion powder')
})
