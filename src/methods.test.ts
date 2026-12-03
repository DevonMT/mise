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
    methods: [{ id: 'a', name: '  ', ingredients: [], instructions: 'Steps.' }, { id: 'b', name: 'B', ingredients: [] }],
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

test('a parse never replaces a recipe with methods unasked: it lands beside it', async () => {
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
  // With no Replace Mine, nothing is replaced (#1115): it is a numbered copy.
  assert.equal((await db.recipes.get(added!))!.title, 'Reparsed Bacon (2)')
  // The same parse again finds that copy unchanged, and adds nothing.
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

// ---------------------------------------------------------------------------
// Architect review 1 hardening
// ---------------------------------------------------------------------------

test('a stored method with no name, or text fields of the wrong type, is read safely', () => {
  const r = { methods: [
    { id: 'a', ingredients: [], tips: 'not a list', pros: 5 },
    { id: 'b', name: '  ', ingredients: [], instructions: ['x'], tips: ['ok', 3] },
  ] } as unknown as Recipe
  const ms = m.methodsOf(r)
  assert.deepEqual(ms.map((x) => x.name), ['Method 1', 'Method 2'])
  assert.equal(ms[0].tips, undefined)
  assert.equal(ms[0].pros, undefined)
  assert.equal(ms[1].instructions, undefined)
  assert.deepEqual(ms[1].tips, ['ok'])
  // And the editor's save path survives it.
  assert.doesNotThrow(() => m.settleMethods({ ingredients: [], methods: ms }))
})

test('Split Into Methods then save with method 2 left blank stores no empty method', () => {
  const s = m.settleMethods({
    ingredients: [line('Eggs')],
    methods: [
      { id: 'a', name: 'Boiled', ingredients: [], instructions: 'Boil.' },
      { id: 'b', name: '', pros: ' ', ingredients: [], instructions: '  ', tips: [' '] },
      { id: 'c', name: 'Steamed', ingredients: [], instructions: 'Steam.' },
    ],
  })
  assert.deepEqual(s.methods?.map((x) => x.name), ['Boiled', 'Steamed'])
  // Two methods, one blank, the other with only steps: nothing to lose, so it
  // folds to a plain recipe with those steps.
  const one = m.settleMethods({
    ingredients: [line('Eggs')],
    methods: [{ id: 'a', name: '', ingredients: [], instructions: 'Boil.' }, { id: 'b', name: '', ingredients: [] }],
  })
  assert.equal(one.methods, undefined)
  assert.equal(one.instructions, 'Boil.')
})

test('round 2 repro: a named method beside a blank one is kept, not folded away', () => {
  // Split Into Methods, fill in method 1's name, pros and cons, leave method 2
  // blank, Save. The editor's one-method note counted 2, so a fold here would
  // have dropped the name, pros and cons with no warning.
  const s = m.settleMethods({
    ingredients: [line('Eggs')],
    methods: [
      { id: 'a', name: 'Boiled', pros: 'No gear', cons: 'Harder to peel', ingredients: [], instructions: 'Boil.' },
      { id: 'b', name: '', ingredients: [] },
    ],
  })
  assert.deepEqual(s.methods?.map((x) => [x.name, x.pros, x.cons]), [
    ['Boiled', 'No gear', 'Harder to peel'],
    ['Method 2', undefined, undefined],
  ])
  // Pros alone count as something to keep too.
  const pros = m.settleMethods({
    ingredients: [],
    methods: [{ id: 'a', name: '', pros: 'Quick', ingredients: [] }, { id: 'b', name: '', ingredients: [] }],
  })
  assert.equal(pros.methods?.length, 2)
})

test('two stored methods sharing an id read as two ids, and a write lands in one', () => {
  const r = bacon()
  r.methods![2] = { ...r.methods![2], id: 'best' } // a duplicate of method 2's id
  const ms = m.methodsOf(r)
  assert.deepEqual(ms.map((x) => x.id), ['fast', 'best', 'best-2'])
  assert.deepEqual(m.methodsOf(r).map((x) => x.id), ms.map((x) => x.id), 'every read agrees')
  const v = m.recipeView(r, 'best-2')
  assert.equal(v.method?.name, 'Easiest: Liners')
  const back = m.withViewLines(r, 'best-2', v.ingredients.map((i) => ({ ...i, unit: 'x' })))!
  assert.equal(back.methods![1].ingredients[0].unit, undefined, 'the first "best" is untouched')
  assert.equal(back.methods![2].ingredients[0].unit, 'x')
  assert.deepEqual(back.methods!.map((x) => x.id), ['fast', 'best', 'best-2'], 'the mended id is stored')
  const all = m.withAllLines(r, m.allLines(r))!
  assert.deepEqual(all.methods!.map((x) => x.id), ['fast', 'best', 'best-2'])
})

test('a link line with no key keeps its line, keyed by its name', async () => {
  const { sharedLines } = await import('./share')
  const got = sharedLines([{ n: 'Green onions', s: 'produce' }, { n: '  ' }])
  assert.equal(got.length, 1)
  assert.equal(got[0].displayName, 'Green onions')
  assert.ok(got[0].canonicalKey.length > 0)
})

test('a line write-back redoes the text copy; a link builds it from the methods as they are', async () => {
  const r = bacon()
  const lines = m.allLines(r).map((i) => (i.displayName === 'Foil' ? { ...i, displayName: 'Heavy foil' } : i))
  assert.match(m.withAllLines(r, lines)!.instructions ?? '', /Also uses: Heavy foil/)
  const v = m.recipeView(r, 'best')
  assert.match(m.withViewLines(r, 'best', v.ingredients.map((i) => ({ ...i, displayName: i.displayName + '!' })))!.instructions ?? '', /Foil!/)
  // A stale stored copy never reaches a link.
  const stale = { ...r, instructions: 'stale copy', methods: r.methods!.map((x) => x.id === 'best' ? { ...x, ingredients: [line('Heavy foil')] } : x) }
  const p = shareRecipePayload(stale)
  if (p.t !== 'recipe') return assert.fail('not a recipe')
  assert.doesNotMatch(p.instructions ?? '', /stale/)
  assert.match(p.instructions ?? '', /Also uses: Heavy foil/)
})

test('a crafted link: wrong types in tips, text and lines are dropped', async () => {
  const { sharedLines, sharedTips, sharedText } = await import('./share')
  assert.equal(sharedTips('a string'), undefined)
  assert.deepEqual(sharedTips(['ok', 4, null, '']), ['ok'])
  assert.equal(sharedText(['x']), undefined)
  const got = sharedLines([{ n: 'Salt', k: 'salt', s: 'spices', q: '2', u: 7, x: 'yes' }, null, { n: 3 }, 'x'])
  assert.equal(got.length, 1)
  assert.equal(got[0].quantity, undefined)
  assert.equal(got[0].unit, undefined)
  assert.equal(got[0].optional, undefined)
  let k = 0
  const ms = sharedMethods([
    { name: 'A', ingredients: [{ n: 'Foil', k: 'foil', s: 'other' }], tips: 'nope', pros: 9 },
    { name: 'B', ingredients: [] },
  ], () => `i${k++}`)!
  assert.equal(ms[0].tips, undefined)
  assert.equal(ms[0].pros, undefined)
  assert.doesNotThrow(() => m.settleMethods({ ingredients: [], tips: sharedTips('x'), methods: ms }))
})

test('a split of one method writes that method\'s steps and no other (#1002)', async () => {
  const r = bacon()
  const out = m.withSteps(r, 'best', '1. Line a sheet with foil.\n2. Bake on a rack at 400°F.\n3. Bake 18 minutes.')
  assert.ok(out)
  const after = { ...r, ...out }
  const by = (id: string) => m.methodsOf(after).find((x) => x.id === id)!
  assert.equal(by('best').instructions, '1. Line a sheet with foil.\n2. Bake on a rack at 400°F.\n3. Bake 18 minutes.')
  for (const before of m.methodsOf(r).filter((x) => x.id !== 'best')) {
    assert.deepEqual(by(before.id), before, `${before.id} untouched`)
  }
  // Lines and tips stay put; the text copy for older builds is redone.
  assert.deepEqual(m.allLines(after), m.allLines(r))
  assert.match(after.instructions!, /3\. Bake 18 minutes\./)
  assert.equal(m.stepsOf(after, 'best'), by('best').instructions)

  // Saved as a partial update, it keeps everything else on the row.
  const id = await db.recipes.add(r)
  await db.recipes.update(id, out)
  const saved = await db.recipes.get(id)
  assert.equal(saved!.title, r.title)
  assert.deepEqual(m.methodsOf(saved!).map((x) => x.id), m.methodsOf(r).map((x) => x.id))
  assert.equal(m.stepsOf(saved!, 'best'), by('best').instructions)
})

test('a split never lands on the wrong shape of recipe (#1002)', () => {
  const r = bacon()
  // A method that is gone, a recipe with methods but no method named, and a
  // plain recipe asked about a method: all refused.
  assert.equal(m.withSteps(r, 'gone', '1. A.'), null)
  assert.equal(m.withSteps(r, undefined, '1. A.'), null)
  const plain: Recipe = { title: 'Chili', servings: 4, createdAt: 1, ingredients: [line('Beans')], instructions: '1. Simmer.' }
  assert.equal(m.withSteps(plain, 'fast', '1. A.'), null)
  assert.deepEqual(m.withSteps(plain, undefined, '1. Simmer 20 minutes.\n2. Meanwhile, chop.'), {
    instructions: '1. Simmer 20 minutes.\n2. Meanwhile, chop.',
  })
  assert.equal(m.stepsOf(plain, undefined), '1. Simmer.')
  assert.equal(m.stepsOf(r, undefined), undefined)
})
