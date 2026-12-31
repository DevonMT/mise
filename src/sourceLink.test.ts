/**
 * The page a recipe came from (#1122): kept from a link, carried by a share
 * link, never lost to Replace Mine or Standardize, and never anything but
 * http(s), since a share link is somebody else's text.
 */
import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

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

const { sourceLink } = await import('./sourceLink')
const { db } = await import('./db')
const { recipeFromLink, saveRecipe, saveRecipeFromParse, standardizeRecipe } = await import('./recipes')
const { parseCapture } = await import('./parse')
const { decodeShare, shareRecipePayload, sharedLines } = await import('./share')
import type { Recipe } from './db'
import type { ParseResult } from './parse'
import type { SharePayload } from './share'

const PAGE = 'https://www.seriouseats.com/best-chili?print=1'

const CASES: Array<[unknown, { url: string; site: string } | null]> = [
  [PAGE, { url: PAGE, site: 'seriouseats.com' }],
  ['  http://example.com/a ', { url: 'http://example.com/a', site: 'example.com' }],
  ['http://example.com:8080/a', { url: 'http://example.com:8080/a', site: 'example.com:8080' }],
  // The site shown is the one that opens, and a sign-in never travels.
  ['https://seriouseats.com@evil.example/x', { url: 'https://evil.example/x', site: 'evil.example' }],
  ['https://me:secret@example.com/x', { url: 'https://example.com/x', site: 'example.com' }],
  ['javascript:alert(1)', null],
  [' JaVaScRiPt:alert(1)', null],
  ['java\nscript:alert(1)', null],
  ['data:text/html,<script>alert(1)</script>', null],
  ['blob:https://mise.devondoes.dev/1', null],
  ['file:///etc/passwd', null],
  ['//evil.example', null],
  ['seriouseats.com', null],
  ['https://', null],
  ['https://example.com/' + 'a'.repeat(2048), null],
  ['https://example.com/' + '菜'.repeat(300), null],
  ['https://example.com/菜', { url: 'https://example.com/%E8%8F%9C', site: 'example.com' }],
  ['', null],
  [undefined, null],
  [null, null],
  [7, null],
  [{ href: PAGE }, null],
  [[PAGE], null],
]

test('only an http or https address is a source, shown by the host it opens', () => {
  for (const [raw, want] of CASES) assert.deepEqual(sourceLink(raw), want, String(raw).slice(0, 60))
})

test('the public reader applies the same rules', () => {
  const js = readFileSync(new URL('../public/r/page.js', import.meta.url), 'utf8')
  const body = /const sourceOf = (\(raw\) => \{[\s\S]*?\n {2}\})/.exec(js)
  assert.ok(body, 'page.js has sourceOf')
  const sourceOf = new Function(`return ${body[1]}`)() as typeof sourceLink
  for (const [raw, want] of CASES) assert.deepEqual(sourceOf(raw), want, String(raw).slice(0, 60))
})

const answer = (title: string) => ({
  sourceType: 'recipe', recipeTitle: title, servings: 4, instructions: 'Simmer.', tips: [],
  items: [{ displayName: 'Onion', canonicalKey: 'onion', quantity: 1, unit: null, section: 'produce' }],
})
/** parseCapture against a stubbed server. */
async function read(type: 'text' | 'url' | 'image', content: string, body: unknown): Promise<ParseResult> {
  const real = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch
  try {
    return await parseCapture({ type, content })
  } finally {
    globalThis.fetch = real
  }
}
const row = async (id: number | null) => (await db.recipes.get(id!))!

test('a recipe read from a link keeps it; a photo or pasted text has none', async () => {
  assert.equal((await row(await saveRecipeFromParse(await read('url', ` ${PAGE} `, answer('Link Chili'))))).source, PAGE)
  // The answer can't supply one.
  const pasted = await read('text', 'chili', { ...answer('Pasted Chili'), source: 'https://evil.example' })
  assert.equal((await row(await saveRecipeFromParse(pasted))).source, undefined)
  const photo = await read('image', 'data:image/png;base64,AA', answer('Photo Chili'))
  assert.equal((await row(await saveRecipeFromParse(photo))).source, undefined)
})

test('Replace Mine keeps the link when the new one has none, and takes a new link', async () => {
  const id = await saveRecipeFromParse(await read('url', PAGE, answer('Kept Chili')))
  const edited = { ...answer('Kept Chili'), servings: 9 }
  await saveRecipeFromParse(await read('text', 'x', edited), { replace: id! })
  assert.equal((await row(id)).servings, 9)
  assert.equal((await row(id)).source, PAGE)
  await saveRecipeFromParse(await read('url', 'https://example.com/other', edited), { replace: id! })
  assert.equal((await row(id)).source, 'https://example.com/other')
})

test('reading an unchanged recipe again adds a link it lacked, and never swaps one it has', async () => {
  const id = await saveRecipeFromParse(await read('text', 'x', answer('Twin Chili')))
  assert.equal(await saveRecipeFromParse(await read('url', PAGE, answer('Twin Chili'))), id)
  assert.equal((await row(id)).source, PAGE)
  assert.equal(await saveRecipeFromParse(await read('url', 'https://example.com/b', answer('Twin Chili'))), id)
  assert.equal((await row(id)).source, PAGE)
})

test('Standardize leaves the link alone', async () => {
  const id = (await db.recipes.add({
    title: 'Bean Chili', servings: 4, createdAt: 1, source: PAGE,
    ingredients: [{ displayName: 'Black beans', canonicalKey: 'black beans', quantity: 1, unit: 'can', section: 'pantry' }],
  } as Recipe)) as number
  assert.ok((await standardizeRecipe(await row(id), false)).filled > 0, 'it wrote')
  assert.equal((await row(id)).source, PAGE)
})

/** The payload as it arrives: JSON in the link, through the app's decoder. */
async function overTheWire(p: unknown) {
  const got = await decodeShare('#i=r.' + Buffer.from(JSON.stringify(p)).toString('base64url'))
  return got as Extract<SharePayload, { t: 'recipe' }>
}

test('a share link carries it to the other person', async () => {
  const mine = { title: 'Shared Chili', servings: 4, ingredients: [], instructions: 'Simmer.', source: PAGE, createdAt: 1 } as Recipe
  const got = await overTheWire(shareRecipePayload(mine))
  const { id } = await saveRecipe(recipeFromLink(got, sharedLines(got.ingredients), undefined))
  assert.equal((await row(id)).source, PAGE)
  assert.ok(!('source' in shareRecipePayload({ ...mine, source: undefined })))
  assert.ok(!('source' in shareRecipePayload({ ...mine, source: 'javascript:alert(1)' })))
})

test('a share link someone made by hand can’t save a script or a wrong type', async () => {
  for (const [i, source] of ['javascript:alert(1)', 'data:text/html,x', 7, { a: 1 }].entries()) {
    const got = await overTheWire({ t: 'recipe', v: 1, title: `Bad ${i}`, servings: 1, ingredients: [], source })
    const { id } = await saveRecipe(recipeFromLink(got, [], undefined))
    assert.equal((await row(id)).source, undefined)
  }
  // Straight into saveRecipe, too.
  const { id } = await saveRecipe({ title: 'Bad direct', servings: 1, ingredients: [], source: 'javascript:alert(1)', createdAt: 1 })
  assert.equal((await row(id)).source, undefined)
})
