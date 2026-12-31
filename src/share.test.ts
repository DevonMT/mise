/**
 * Share links carry the Buy layer: a recipe that says "1 (15 oz) can" should
 * still say it after a trip through a text message.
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
  value: { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} },
})
;(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class {}

const { decodeShare, sharedPack, sharedToItem, shareRecipePayload, shareHashIn } = await import('./share')
const { recipeText } = await import('./recipeText')
import type { Recipe } from './db'

const queso: Recipe = {
  title: 'Queso',
  servings: 8,
  createdAt: 0,
  ingredients: [
    { displayName: 'Wolf Brand Chili', canonicalKey: 'wolf brand chili', quantity: 1, unit: 'can',
      buyCount: 1, sizeAmount: 15, sizeUnit: 'oz', packaging: 'can', section: 'pantry' },
    { displayName: 'Ground cumin', canonicalKey: 'ground cumin', quantity: 1, unit: 'tsp', section: 'baking' },
  ],
}

/** What a phone does with the link: JSON over the wire, then the app's own decoder. */
async function overTheWire(payload: unknown) {
  const body = 'r.' + Buffer.from(JSON.stringify(payload)).toString('base64url')
  return decodeShare('#i=' + body)
}

test('a recipe keeps its pack through a share link', async () => {
  const back = await overTheWire(shareRecipePayload(queso))
  assert.equal(back?.t, 'recipe')
  if (back?.t !== 'recipe') return
  assert.deepEqual(sharedPack(back.ingredients[0]),
    { buyCount: 1, sizeAmount: 15, sizeUnit: 'oz', packaging: 'can' })
  // No pack set → nothing invented.
  assert.deepEqual(sharedPack(back.ingredients[1]),
    { buyCount: undefined, sizeAmount: undefined, sizeUnit: undefined, packaging: undefined })
})

test('a list item keeps its pack and refined brand', () => {
  const it = sharedToItem({ n: 'Salsa', k: 'salsa', s: 'condiments', b: 2, a: 16, z: 'oz', p: 'jar',
    t: 'Pace Chunky Medium, 16 oz jar' })
  assert.equal(it.detail, 'Pace Chunky Medium, 16 oz jar')
  assert.equal(it.buyCount, 2)
  assert.equal(it.packaging, 'jar')
})

test('an old link without pack keys still imports', async () => {
  const back = await overTheWire({ t: 'recipe', v: 1, title: 'Old', servings: 2,
    ingredients: [{ n: 'Rice', k: 'rice', q: 1, u: 'cup', s: 'pantry' }] })
  assert.equal(back?.t, 'recipe')
  if (back?.t !== 'recipe') return
  assert.equal(sharedToItem(back.ingredients[0]).buyCount, undefined)
})

test('a pasted share link is spotted, in either shape', async () => {
  const body = 'r.' + Buffer.from(JSON.stringify(shareRecipePayload(queso))).toString('base64url')
  for (const pasted of [
    `https://mise.devondoes.dev/#i=${body}`,
    `  https://mise.devondoes.dev/r#${body}\n`,
    `Here you go: https://devontroedel.com/mise/#i=${body}`,
  ]) {
    const hash = shareHashIn(pasted)
    assert.equal(hash, '#i=' + body, pasted)
    assert.equal((await decodeShare(hash!))?.t, 'recipe')
  }
  // A recipe site or a typed list goes to the parser as before.
  assert.equal(shareHashIn('https://cookieandkate.com/best-lentil-soup-recipe/#recipe'), null)
  assert.equal(shareHashIn('2 cans chicken broth\nmilk'), null)
})

test('the texted recipe names the pack and scales its count', () => {
  const text = recipeText(queso, 2)
  assert.match(text, /• 2 cans Wolf Brand Chili \(2 × 15 oz can\)/)
  assert.match(text, /• 2 tsp Ground cumin$/m)
})

/** Run `f` with this navigator, and put the real one back. */
async function withNavigator(nav: object, f: () => Promise<void>) {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: nav })
  try {
    await f()
  } finally {
    if (was) Object.defineProperty(globalThis, 'navigator', was)
    else delete (globalThis as { navigator?: unknown }).navigator
  }
}

test('Send a Link: the share sheet when there is one, else the clipboard (#1046)', async () => {
  const { shareLink } = await import('./share')
  const got: unknown[] = []
  const clipboard = { writeText: async (t: string) => void got.push(t) }
  await withNavigator({ clipboard, share: async (d: unknown) => void got.push(d) }, async () => {
    assert.equal(await shareLink('u', 'Chili', 'Chili'), 'shared')
    assert.equal(await shareLink('u', 'Groceries'), 'shared')
  })
  assert.deepEqual(got, [{ title: 'Chili', url: 'u', text: 'Chili' }, { title: 'Groceries', url: 'u' }])

  got.length = 0
  await withNavigator({ clipboard }, async () => assert.equal(await shareLink('u', 'Chili'), 'copied'))
  assert.deepEqual(got, ['u'])

  // Backed out of the share sheet: nothing is copied behind their back.
  got.length = 0
  await withNavigator(
    { clipboard, share: async () => { throw new DOMException('no', 'AbortError') } },
    async () => assert.equal(await shareLink('u', 'Chili'), 'shared'),
  )
  assert.deepEqual(got, [])

  await withNavigator({}, async () => assert.equal(await shareLink('u', 'Chili'), 'failed'))
})
