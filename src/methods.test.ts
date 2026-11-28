/**
 * Recipe methods (#1029): one dish, several ways to cook it.
 *
 * The risky part is not the screens but the row: a recipe syncs whole, last
 * write wins, and Devon's phone may run a build from before methods for a
 * while. So most of this file is about what survives a write that does not
 * know `methods` exists, and what a link carries both ways.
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

const { db } = await import('./db')
await import('./sync') // registers the stamping hooks, as in the app
const { applyRemote } = await import('./sync')
const m = await import('./methods')
const { decodeShare, shareRecipePayload, sharedMethods } = await import('./share')
const { recipeText } = await import('./recipeText')
const { acceptCards } = await import('./matchNames')
const { standardizeRecipe } = await import('./recipes')
import type { Recipe, RecipeIngredient } from './db'

const line = (displayName: string, extra: Partial<RecipeIngredient> = {}): RecipeIngredient => ({
  displayName,
  canonicalKey: displayName.toLowerCase(),
  section: 'other',
  ...extra,
})

/** Oven Bacon, Three Ways: bacon is shared, liners belong to one method. */
const bacon = (): Recipe => ({
  title: 'Oven Bacon, Three Ways',
  servings: 4,
  createdAt: 1,
  ingredients: [line('Bacon', { quantity: 1, unit: 'lb', section: 'meat' })],
  tips: ['Save the grease.'],
  ...m.settleMethods({
    ingredients: [line('Bacon', { quantity: 1, unit: 'lb', section: 'meat' })],
    tips: ['Save the grease.'],
    methods: [
      { id: 'fast', name: 'Fast: Air Fry', pros: 'Ten minutes', cons: 'Small batches', ingredients: [],
        instructions: '1. Air fry at 400°F.\n2. Flip at 5 minutes.' },
      { id: 'best', name: 'Best: Wire Rack', pros: 'Crispiest', ingredients: [line('Foil')],
        instructions: '1. Line a sheet with foil.\n2. Bake on a rack at 400°F for 18 minutes.', tips: ['Rack goes in the dishwasher.'] },
      { id: 'easy', name: 'Easiest: Liners', cons: 'Chewier', ingredients: [line('Parchment paper', { optional: true })],
        instructions: 'Bake on parchment at 400°F for 20 minutes.' },
    ],
  }),
})

// ---------------------------------------------------------------------------
// The shape
// ---------------------------------------------------------------------------

test('a plain recipe is its own view, unchanged', () => {
  const r: Recipe = { title: 'Toast', servings: 1, createdAt: 1, ingredients: [line('Bread')], instructions: 'Toast it.' }
  const v = m.recipeView(r, 'anything')
  assert.equal(v.method, undefined)
  assert.deepEqual(v.ingredients, r.ingredients)
  assert.equal(v.instructions, 'Toast it.')
  assert.equal(v.sharedCount, 1)
  assert.equal(m.hasMethods(r), false)
})

test('a method view is the shared lines, then its own; its steps; shared tips then its own', () => {
  const v = m.recipeView(bacon(), 'best')
  assert.equal(v.method?.id, 'best')
  assert.deepEqual(v.ingredients.map((i) => i.displayName), ['Bacon', 'Foil'])
  assert.equal(v.sharedCount, 1)
  assert.match(v.instructions ?? '', /rack at 400°F/)
  assert.deepEqual(v.tips, ['Save the grease.', 'Rack goes in the dishwasher.'])
})

test('an unknown or missing method id opens the first', () => {
  assert.equal(m.recipeView(bacon(), 'gone').method?.id, 'fast')
  assert.equal(m.recipeView(bacon(), null).method?.id, 'fast')
})

test('settling: two or more keep methods and write their text into instructions', () => {
  const r = bacon()
  assert.equal(r.methods?.length, 3)
  // The text copy an older build shows: every method, with its own lines.
  assert.match(r.instructions ?? '', /^Fast: Air Fry\nPros: Ten minutes\nCons: Small batches\n1\. Air fry/)
  assert.match(r.instructions ?? '', /Best: Wire Rack[\s\S]*Also uses: Foil/)
  assert.match(r.instructions ?? '', /Tip: Rack goes in the dishwasher\./)
  assert.deepEqual(r.ingredients.map((i) => i.displayName), ['Bacon'])
})

test('settling: one method folds back into a plain recipe', () => {
  const s = m.settleMethods({
    ingredients: [line('Bacon')],
    instructions: 'ignored',
    tips: ['Shared tip'],
    methods: [{ id: 'a', name: 'Only', pros: 'x', ingredients: [line('Foil')], instructions: 'Bake.', tips: ['Own tip'] }],
  })
  assert.equal(s.methods, undefined)
  assert.deepEqual(s.ingredients.map((i) => i.displayName), ['Bacon', 'Foil'])
  assert.equal(s.instructions, 'Bake.')
  assert.deepEqual(s.tips, ['Shared tip', 'Own tip'])
  // `methods` is present and undefined, so an update() clears an old list.
  assert.ok('methods' in s)
})

test('settling: none is the recipe as typed; a blank name gets a number', () => {
  const s = m.settleMethods({ ingredients: [line('Bread')], instructions: ' Toast. ', methods: [] })
  assert.equal(s.instructions, 'Toast.')
  assert.equal(s.methods, undefined)
  const named = m.settleMethods({
    ingredients: [],
    methods: [{ id: 'a', name: '  ', ingredients: [] }, { id: 'b', name: 'B', ingredients: [] }],
  })
  assert.deepEqual(named.methods?.map((x) => x.name), ['Method 1', 'B'])
})

test('every line, edited one for one, goes back under the right method', () => {
  const r = bacon()
  const all = m.allLines(r)
  assert.deepEqual(all.map((i) => i.displayName), ['Bacon', 'Foil', 'Parchment paper'])
  const edited = all.map((i) => ({ ...i, displayName: i.displayName.toUpperCase() }))
  const back = m.withAllLines(r, edited)!
  assert.deepEqual(back.ingredients.map((i) => i.displayName), ['BACON'])
  assert.deepEqual(back.methods?.map((x) => x.ingredients.map((i) => i.displayName)), [[], ['FOIL'], ['PARCHMENT PAPER']])
  // Names, steps and order untouched.
  assert.deepEqual(back.methods?.map((x) => x.id), ['fast', 'best', 'easy'])
  assert.equal(m.withAllLines(r, edited.slice(1)), null, 'a count that no longer matches writes nothing')
})

test("a view's lines go back to the shared list and that method only", () => {
  const r = bacon()
  const v = m.recipeView(r, 'best')
  const lines = v.ingredients.map((i) => ({ ...i, unit: 'x' }))
  const back = m.withViewLines(r, 'best', lines)!
  assert.equal(back.ingredients[0].unit, 'x')
  assert.equal(back.methods?.find((x) => x.id === 'best')?.ingredients[0].unit, 'x')
  assert.equal(back.methods?.find((x) => x.id === 'easy')?.ingredients[0].unit, undefined)
  assert.equal(m.withViewLines(r, 'gone', lines), null)
  assert.equal(m.withViewLines(r, 'best', lines.slice(1)), null)
})

test('a malformed methods field from sync is ignored, never thrown on', () => {
  const junk = { ...bacon(), methods: [null, { id: 3 }, { id: 'ok', name: 'Only', ingredients: 'no' }] } as unknown as Recipe
  assert.deepEqual(m.methodsOf(junk), [])
  assert.equal(m.recipeView(junk).method, undefined)
})

test('text of one method names it and carries only its lines and steps', () => {
  const t = recipeText(m.recipeView(bacon(), 'easy'))
  assert.match(t, /^Oven Bacon, Three Ways\nMethod: Easiest: Liners\n/)
  assert.match(t, /Parchment paper/)
  assert.doesNotMatch(t, /Foil|Air fry/)
})

// ---------------------------------------------------------------------------
// A build from before methods (283d4cf) writing to a multi-method recipe.
//
// Every recipe write in that build is a partial `update` (RecipeEditor save,
// AddRecipeSheet's Soup Can answer, Standardize, Match My Names, re-saving a
// parse or a link over the same title), and its sync puts the server's row
// whole and pushes its own row whole (toWire is `{ id, ...body }`). Each write
// below is that build's call, copied; none may lose `methods`.
// ---------------------------------------------------------------------------

async function saved(): Promise<number> {
  return db.recipes.add(bacon())
}

test('old build: the editor save keeps the methods', async () => {
  const id = await saved()
  // RecipeEditor.save at 283d4cf, with the shared lines an older build shows.
  await db.recipes.update(id, {
    title: 'Oven Bacon',
    servings: 6,
    ingredients: [line('Thick-cut bacon', { quantity: 1, unit: 'lb', section: 'meat' })],
    instructions: 'edited by hand',
    tips: ['Save the grease.'],
  })
  const row = (await db.recipes.get(id))!
  assert.deepEqual(row.methods, bacon().methods, 'methods untouched')
  // And the shared edit is a real edit this build keeps.
  assert.equal(m.recipeView(row, 'best').ingredients[0].displayName, 'Thick-cut bacon')
})

test('old build: ingredient-only writes keep the methods', async () => {
  const id = await saved()
  // AddRecipeSheet (Soup Can), standardizeRecipe and acceptCards at 283d4cf all
  // write `{ ingredients }` alone, built from recipe.ingredients.
  const row = (await db.recipes.get(id))!
  await db.recipes.update(id, { ingredients: row.ingredients.map((i) => ({ ...i, sizeEstimated: true })) })
  assert.deepEqual((await db.recipes.get(id))!.methods, bacon().methods)
})

test('old build: re-saving a parse or a link over the same title keeps them (mixed, not lost)', async () => {
  const id = await saved()
  // saveRecipeFromParse / ImportSheet at 283d4cf: update(existing.id, recipe), no methods key.
  await db.recipes.update(id, {
    title: 'Oven Bacon, Three Ways', servings: 4, ingredients: [line('Bacon')],
    instructions: 'one long block', tips: undefined, source: undefined, createdAt: 2,
  })
  assert.equal((await db.recipes.get(id))!.methods?.length, 3)
})

test('this build never replaces a recipe with methods by title: a parse lands beside it', async () => {
  // Its own title: the earlier tests left other bacon rows behind.
  const id = await db.recipes.add({ ...bacon(), title: 'Reparsed Bacon' })
  const { saveRecipeFromParse } = await import('./recipes')
  const parse = {
    sourceType: 'recipe', recipeTitle: 'Reparsed Bacon', servings: 4, instructions: 'Bake.', tips: [],
    items: [{ displayName: 'Bacon', canonicalKey: 'bacon', quantity: 1, unit: 'lb', section: 'meat' }],
  } as never
  const added = await saveRecipeFromParse(parse)
  assert.notEqual(added, id)
  assert.equal((await db.recipes.get(id))!.methods?.length, 3, 'the methods recipe is untouched')
  // A plain recipe of that title is the one a re-parse replaces, as before.
  assert.equal(await saveRecipeFromParse(parse), added)
  assert.equal((await db.recipes.get(added!))!.instructions, 'Bake.')
})

test('a row from the server carrying methods lands whole, and an old row does not strip it', async () => {
  const uid = `bacon-${Math.random()}`
  const body = { ...bacon() } as Record<string, unknown>
  await applyRemote({ records: [{ kind: 'recipe', uid, updatedAt: 1000, body }], tombstones: [] })
  const row = (await db.recipes.filter((r) => r.uid === uid).first())!
  assert.deepEqual(row.methods, bacon().methods)
  // Last write wins on the whole row, so an OLDER copy without methods is
  // ignored. Only a newer whole-row write without them could drop them, and
  // no build makes one for an existing recipe (restoring an old backup aside).
  await applyRemote({ records: [{ kind: 'recipe', uid, updatedAt: 500, body: { ...body, methods: undefined } }], tombstones: [] })
  assert.equal((await db.recipes.filter((r) => r.uid === uid).first())!.methods?.length, 3)
})

// ---------------------------------------------------------------------------
// This build's own passes over every line
// ---------------------------------------------------------------------------

test('Match My Names renames a line inside a method and leaves the rest', async () => {
  const id = await saved()
  const n = await acceptCards(id, [
    { index: 1, was: 'Foil', to: { displayName: 'Aluminum foil', canonicalKey: 'aluminum foil', section: 'household', from: 'pantry' }, how: 'same' } as never,
  ])
  assert.equal(n, 1)
  const row = (await db.recipes.get(id))!
  assert.equal(row.methods?.find((x) => x.id === 'best')?.ingredients[0].displayName, 'Aluminum foil')
  assert.equal(row.ingredients[0].displayName, 'Bacon')
  assert.equal(row.methods?.length, 3)
})

test('Standardize without AI fills table sizes in every method, keeping methods', async () => {
  const r = bacon()
  r.methods![0].ingredients = [line('Cream of mushroom soup', { quantity: 1, unit: 'can' })]
  const id = await db.recipes.add(r)
  await standardizeRecipe((await db.recipes.get(id))!, false)
  const row = (await db.recipes.get(id))!
  assert.equal(row.methods?.length, 3)
  const soup = row.methods![0].ingredients[0]
  assert.ok(soup.sizeAmount != null && soup.sizeEstimated, 'the table filled the can inside the method')
})

// ---------------------------------------------------------------------------
// Share links, both ways
// ---------------------------------------------------------------------------

async function overTheWire(payload: unknown) {
  const body = 'r.' + Buffer.from(JSON.stringify(payload)).toString('base64url')
  return decodeShare('#i=' + body)
}

test('new to new: a link carries every method', async () => {
  const back = await overTheWire(shareRecipePayload(bacon()))
  assert.equal(back?.t, 'recipe')
  if (back?.t !== 'recipe') return
  let k = 0
  const ms = sharedMethods(back.methods, () => `id${k++}`)!
  assert.deepEqual(ms.map((x) => x.name), ['Fast: Air Fry', 'Best: Wire Rack', 'Easiest: Liners'])
  assert.deepEqual(ms[2].ingredients.map((i) => [i.displayName, i.optional]), [['Parchment paper', true]])
  assert.equal(ms[0].pros, 'Ten minutes')
})

test('new to old: v stays 1, and the shared lines plus the text copy are what an old reader shows', async () => {
  const p = shareRecipePayload(bacon())
  assert.equal(p.v, 1)
  if (p.t !== 'recipe') return
  assert.deepEqual(p.ingredients.map((i) => i.n), ['Bacon'])
  assert.match(p.instructions ?? '', /Also uses: Parchment paper/)
})

test('old to new: a link without methods is a plain recipe', async () => {
  const plain: Recipe = { title: 'Toast', servings: 1, createdAt: 1, ingredients: [line('Bread')], instructions: 'Toast.' }
  const back = await overTheWire(shareRecipePayload(plain))
  if (back?.t !== 'recipe') return assert.fail('not a recipe')
  assert.equal(back.methods, undefined)
  assert.equal(sharedMethods(back.methods, () => 'x'), undefined)
})

test('a link with one good method, or junk, reads as plain', () => {
  assert.equal(sharedMethods([{ name: 'Only', ingredients: [] }, { name: '', ingredients: [] }, 'x'], () => 'i'), undefined)
  assert.equal(sharedMethods({ not: 'an array' }, () => 'i'), undefined)
})
