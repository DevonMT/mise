/**
 * Saving a recipe whose title you already have (#1115): a link or a paste
 * used to overwrite yours whole, edits and swap picks included, and say
 * "Saved". Now it asks; nothing is replaced without Replace Mine.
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
const { sameTitleRecipe, freeTitle, saveRecipe, saveRecipeFromParse } = await import('./recipes')
const { applyRemote } = await import('./sync')
const { swapChoice } = await import('./choice')
import type { Recipe, RecipeIngredient } from './db'

const line = (name: string, quantity?: number, unit?: string): RecipeIngredient => ({
  displayName: name, canonicalKey: name.toLowerCase(), quantity, unit, section: 'pantry',
})

/** A recipe as a link or a parse would hand it to saveRecipe. */
const fresh = (title: string, over: Partial<Recipe> = {}): Omit<Recipe, 'id'> => ({
  title,
  servings: 8,
  ingredients: [
    line('Flour', 2, 'cup'),
    { ...line('Butter', 0.5, 'cup'), or: line('Coconut oil', 0.5, 'cup') },
    line('Bananas', 3),
  ],
  instructions: 'Mash.\nBake 60 minutes.',
  createdAt: 1,
  ...over,
})

const byTitle = (t: string) => db.recipes.where('title').equals(t).toArray()
const row = async (id: number) => (await db.recipes.get(id))!

test('a title you do not have is added as is, with no question', async () => {
  assert.equal(await sameTitleRecipe(fresh('Zucchini Bread')), null)
  const saved = await saveRecipe(fresh('Zucchini Bread'))
  assert.equal(saved.how, 'added')
  assert.equal((await row(saved.id)).title, 'Zucchini Bread')
})

test('a changed recipe of that title asks; case and spacing in the title do not matter', async () => {
  const id = await db.recipes.add(fresh('Banana Bread', { servings: 12 }) as Recipe)
  const same = await sameTitleRecipe(fresh('  banana  BREAD '))
  assert.deepEqual(same, { id, title: 'Banana Bread', unchanged: false })
})

test('asking writes nothing (Cancel leaves everything as it was)', async () => {
  const [mine] = await byTitle('Banana Bread')
  const count = await db.recipes.count()
  await sameTitleRecipe(fresh('Banana Bread'))
  await freeTitle('Banana Bread')
  assert.equal(await db.recipes.count(), count)
  assert.deepEqual(await row(mine.id!), mine)
})

test('an unchanged copy does not ask and saves nothing, whatever Mise filled in since', async () => {
  const id = await db.recipes.add(fresh('Pumpkin Bread') as Recipe)
  // What Standardize and Refine write by themselves: sizes, aisles, keys, flags.
  const mine = await row(id)
  await db.recipes.update(id, {
    ingredients: mine.ingredients.map((l) => ({ ...l, sizeAmount: 5, sizeUnit: 'lb', packaging: 'bag', sizeEstimated: true, section: 'baking' as const, canonicalKey: `${l.canonicalKey} x` })),
  })
  const before = await row(id)
  const same = await sameTitleRecipe(fresh('Pumpkin Bread'))
  assert.deepEqual(same, { id, title: 'Pumpkin Bread', unchanged: true })
  const count = await db.recipes.count()
  const saved = await saveRecipe(fresh('Pumpkin Bread'))
  assert.equal(saved.how, 'same')
  assert.equal(saved.id, id)
  assert.equal(await db.recipes.count(), count)
  assert.deepEqual(await row(id), before, 'not even a new stamp')
})

test('a switched swap pick, an edited amount, step, or servings all count as changes', async () => {
  const id = await db.recipes.add(fresh('Corn Bread') as Recipe)
  const mine = await row(id)
  await db.recipes.update(id, { ingredients: mine.ingredients.map((l, i) => (i === 1 ? swapChoice(l) : l)) })
  assert.equal((await sameTitleRecipe(fresh('Corn Bread')))!.unchanged, false, 'swap pick')
  await db.recipes.update(id, { ingredients: mine.ingredients })
  assert.equal((await sameTitleRecipe(fresh('Corn Bread')))!.unchanged, true)
  for (const edit of [{ servings: 4 }, { instructions: 'Mash.\nBake 50 minutes.' }, { ingredients: [line('Flour', 3, 'cup'), ...mine.ingredients.slice(1)] }]) {
    await db.recipes.update(id, edit)
    assert.equal((await sameTitleRecipe(fresh('Corn Bread')))!.unchanged, false, JSON.stringify(edit))
    await db.recipes.update(id, { servings: 8, instructions: mine.instructions, ingredients: mine.ingredients })
  }
})

test('Keep Both adds the new one beside yours as "(2)", then "(3)", with its own uid', async () => {
  const [mine] = await byTitle('Banana Bread')
  const first = await saveRecipe(fresh('Banana Bread'), 'keep-both')
  assert.equal(first.how, 'added')
  assert.equal(first.title, 'Banana Bread (2)')
  assert.deepEqual(await row(mine.id!), mine, 'yours is untouched')
  const copy = await row(first.id)
  assert.ok(copy.uid && copy.uid !== mine.uid, 'a new uid, never yours')

  // A different version again: the next free number.
  const second = await saveRecipe(fresh('Banana Bread', { servings: 2 }), 'keep-both')
  assert.equal(second.title, 'Banana Bread (3)')
  const uids = (await db.recipes.toArray()).map((r) => r.uid)
  assert.equal(new Set(uids).size, uids.length, 'no two rows share a uid')
  // A link titled "(2)" counts on from its base.
  assert.equal(await freeTitle('Banana Bread (2)'), 'Banana Bread (4)')
})

test('the same link again finds its "(2)" copy unchanged and adds nothing', async () => {
  const count = await db.recipes.count()
  const same = await sameTitleRecipe(fresh('Banana Bread'))
  assert.equal(same!.unchanged, true)
  assert.equal(same!.title, 'Banana Bread (2)')
  assert.equal((await saveRecipe(fresh('Banana Bread'))).how, 'same')
  assert.equal(await db.recipes.count(), count)
})

test('with no answer, a save never replaces: it keeps both', async () => {
  const id = await db.recipes.add(fresh('Date Bread', { servings: 3 }) as Recipe)
  const saved = await saveRecipe(fresh('Date Bread'))
  assert.notEqual(saved.id, id)
  assert.equal(saved.title, 'Date Bread (2)')
  assert.equal((await row(id)).servings, 3)
})

test('Replace Mine rewrites that recipe whole, keeping its row and uid', async () => {
  const id = await db.recipes.add(fresh('Nut Bread', { servings: 3, tips: ['Toast the nuts.'] }) as Recipe)
  const before = await row(id)
  const saved = await saveRecipe(fresh('Nut Bread'), { replace: id })
  assert.equal(saved.how, 'replaced')
  assert.equal(saved.id, id)
  const after = await row(id)
  assert.equal(after.uid, before.uid)
  assert.equal(after.servings, 8)
  assert.equal(after.tips, undefined, 'whole: a tip the new one lacks is gone')
  assert.ok(after.updatedAt! > before.updatedAt!)
  assert.equal((await byTitle('Nut Bread')).length, 1)
})

test('Replace Mine over a recipe with methods drops them, as the cook chose', async () => {
  const methods = [
    { id: 'a', name: 'Oven', ingredients: [], instructions: 'Bake.' },
    { id: 'b', name: 'Pan', ingredients: [], instructions: 'Fry.' },
  ]
  const id = await db.recipes.add(fresh('Rye Bread', { methods }) as Recipe)
  assert.equal((await sameTitleRecipe(fresh('Rye Bread', { methods: undefined })))!.unchanged, false)
  await saveRecipe(fresh('Rye Bread', { methods: undefined }), { replace: id })
  assert.equal((await row(id)).methods, undefined)
})

test('Replace Mine for a recipe deleted meanwhile adds instead of failing', async () => {
  const id = await db.recipes.add(fresh('Soda Bread', { servings: 1 }) as Recipe)
  await db.recipes.delete(id)
  const saved = await saveRecipe(fresh('Soda Bread'), { replace: id })
  assert.equal(saved.how, 'added')
  assert.equal(saved.title, 'Soda Bread')
})

test('a parse asks the same way: replace on Replace Mine, a copy otherwise', async () => {
  const id = await db.recipes.add(fresh('Monkey Bread', { servings: 3 }) as Recipe)
  const parse = {
    sourceType: 'recipe', recipeTitle: 'Monkey Bread', servings: 6, instructions: 'Bake.', tips: [],
    items: [{ displayName: 'Biscuit dough', canonicalKey: 'biscuit dough', quantity: 2, unit: 'cans', section: 'dairy' }],
  } as never
  const copy = await saveRecipeFromParse(parse)
  assert.notEqual(copy, id)
  assert.equal((await row(copy!)).title, 'Monkey Bread (2)')
  assert.equal((await row(id)).servings, 3)
  assert.equal(await saveRecipeFromParse(parse, { replace: id }), id)
  assert.equal((await row(id)).servings, 6)
})

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

const uidRow = (uid: string) => db.recipes.filter((r) => r.uid === uid).first()

test('a replaced recipe does not come back from the server', async () => {
  const uid = `oat-${Math.random()}`
  const server = { ...fresh('Oat Bread', { servings: 3 }) } as Record<string, unknown>
  await applyRemote({ records: [{ kind: 'recipe', uid, updatedAt: 1000, body: server }], tombstones: [] })
  const mine = (await uidRow(uid))!
  await saveRecipe(fresh('Oat Bread'), { replace: mine.id! })
  const replaced = (await uidRow(uid))!
  assert.ok(replaced.updatedAt! > 1000, 'stamped past the server copy, so the push wins')

  // The server still answers with the old copy (it hasn't merged the push yet).
  await applyRemote({ records: [{ kind: 'recipe', uid, updatedAt: 1000, body: server }], tombstones: [] })
  const after = (await uidRow(uid))!
  assert.equal(after.servings, 8, 'the replacement stays')
  assert.equal((await byTitle('Oat Bread')).length, 1, 'one row, not the old one back beside it')

  // And once it has: the agreed row is the replacement.
  const { id: _id, ...body } = after
  await applyRemote({ records: [{ kind: 'recipe', uid, updatedAt: after.updatedAt!, body }], tombstones: [] })
  assert.equal((await uidRow(uid))!.servings, 8)
  assert.equal((await byTitle('Oat Bread')).length, 1)
})

test('Keep Both survives a sync that has not heard of it, and never collides with yours', async () => {
  const uid = `rye-${Math.random()}`
  const server = { ...fresh('Seed Bread', { servings: 3 }) } as Record<string, unknown>
  await applyRemote({ records: [{ kind: 'recipe', uid, updatedAt: 1000, body: server }], tombstones: [] })
  const kept = await saveRecipe(fresh('Seed Bread'), 'keep-both')
  const copy = await row(kept.id)
  assert.notEqual(copy.uid, uid)

  // A pull that only knows yours leaves the new copy alone...
  await applyRemote({ records: [{ kind: 'recipe', uid, updatedAt: 1000, body: server }], tombstones: [] })
  assert.ok(await db.recipes.get(kept.id), 'the copy is still here')
  // ...and one that knows both makes no third row.
  const { id: _id, ...body } = copy
  await applyRemote({
    records: [
      { kind: 'recipe', uid, updatedAt: 1000, body: server },
      { kind: 'recipe', uid: copy.uid!, updatedAt: copy.updatedAt!, body },
    ],
    tombstones: [],
  })
  const rows = await db.recipes.where('title').startsWith('Seed Bread').toArray()
  assert.deepEqual(rows.map((r) => r.title).sort(), ['Seed Bread', 'Seed Bread (2)'])
  assert.equal((await uidRow(uid))!.servings, 3, 'yours as it was')
})

// ---------------------------------------------------------------------------
// A real share link
// ---------------------------------------------------------------------------

test('your own recipe back through a #i= link is unchanged; an edit since makes it ask', async () => {
  const { decodeShare, shareRecipePayload, sharedLines, sharedMethods } = await import('./share')
  const { recipeFromLink } = await import('./recipes')
  const { newMethodId } = await import('./methods')
  const id = await db.recipes.add(fresh('Garlic Bread', { tips: ['Use day-old bread.'] }) as Recipe)
  // What a phone does with the link: JSON over the wire, then the app's decoder.
  const body = 'r.' + Buffer.from(JSON.stringify(shareRecipePayload(await row(id)))).toString('base64url')
  const payload = (await decodeShare('#i=' + body))!
  assert.equal(payload.t, 'recipe')
  if (payload.t !== 'recipe') return
  const incoming = () => recipeFromLink(payload, sharedLines(payload.ingredients), sharedMethods(payload.methods, newMethodId))
  assert.deepEqual(await sameTitleRecipe(incoming()), { id, title: 'Garlic Bread', unchanged: true })

  // You switch the swap after sharing: the link would undo it, so it asks.
  const mine = await row(id)
  await db.recipes.update(id, { ingredients: mine.ingredients.map((l, i) => (i === 1 ? swapChoice(l) : l)) })
  assert.equal((await sameTitleRecipe(incoming()))!.unchanged, false)
  const kept = await saveRecipe(incoming(), 'keep-both')
  assert.equal(kept.title, 'Garlic Bread (2)')
  assert.equal((await row(id)).ingredients[1].displayName, 'Coconut oil', 'your pick stays')
})
