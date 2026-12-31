import { canonicalize, db, type Item, type ListKind, type Recipe, type RecipeChoice, type RecipeIngredient, type RecipeMethod, type Section } from './db'
import { methodsOf, methodsText } from './methods'
import { sourceLink } from './sourceLink'

/**
 * Sharing without a server.
 *
 * The payload rides in the URL *fragment*, which browsers never send to the
 * host — so a shared list never touches GitHub Pages (or anyone else). The only
 * party who sees it is whatever app carries the message. It's a snapshot, not a
 * subscription: the recipient gets the list as it was when you hit Share.
 */

const PREFIX = '#i='

export interface SharedItem {
  n: string // displayName
  k: string // canonicalKey
  q?: number
  u?: string
  s: Section
  d?: number // dueAt
  o?: string // notes
  x?: boolean // optional (recipe ingredient)
  // The Buy layer: what you actually grab off the shelf. Added after v1 links
  // were in the wild, so every key is optional and an old reader skips them.
  b?: number // buyCount
  a?: number // sizeAmount
  z?: string // sizeUnit
  p?: string // packaging
  t?: string // detail — the refined product/brand, list items only
  m?: number // quantityMax — the top of a range, recipe lines only (#811)
  // The other choice of an "or" line (#1084), recipe lines only. The line
  // itself is the pick, so a reader from before it shows the pick alone.
  or?: SharedItem
}

export type SharePayload =
  | { t: 'list'; v: 1; name: string; kind: ListKind; items: SharedItem[] }
  | {
      t: 'recipe'
      v: 1
      title: string
      servings: number
      ingredients: SharedItem[]
      instructions?: string
      tips?: string[]
      /**
       * Methods (#1029), two or more. Added under v 1 on purpose: a reader
       * from before them rejects any other v, and skips a key it doesn't know.
       * That reader then shows `ingredients` (the shared lines) and
       * `instructions`, which here is every method as text (methodsText).
       */
      methods?: SharedMethod[]
      /** The page it came from (#1122): http(s) only, checked again by every reader. */
      source?: string
    }

export interface SharedMethod {
  name: string
  pros?: string
  cons?: string
  ingredients: SharedItem[]
  instructions?: string
  tips?: string[]
}

/* ---- base64url (no padding, URL-safe) ---- */

function bytesToB64url(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/* ---- gzip via CompressionStream, with a raw fallback ---- */

async function gzip(text: string): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return null
  }
}

async function gunzip(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).text()
}

/**
 * Encode a payload into a shareable link. Gzipped when the browser supports it
 * (roughly a third the size — messaging apps mangle very long links), raw
 * base64 otherwise. The marker byte tells the reader which it got.
 */
async function encodeBody(payload: SharePayload): Promise<string> {
  const json = JSON.stringify(payload)
  const gz = await gzip(json)
  return gz
    ? 'g.' + bytesToB64url(gz)
    : 'r.' + bytesToB64url(new TextEncoder().encode(json))
}

export async function encodeShare(payload: SharePayload): Promise<string> {
  const base = location.origin + import.meta.env.BASE_URL
  return base + PREFIX + (await encodeBody(payload))
}

/**
 * A link ANYONE can open, for texting a recipe to somebody without Mise.
 *
 * The app's own import link lands on the sign-in wall for everyone but the
 * account holder. /r is the one page the gateway serves without a login: a
 * static reader that decodes the same fragment in the browser — so the recipe
 * still never reaches a server — and offers the import link to anyone who
 * does have Mise.
 */
export async function recipePageUrl(payload: SharePayload): Promise<string> {
  return location.origin + import.meta.env.BASE_URL + 'r#' + (await encodeBody(payload))
}

/**
 * The `#i=` hash inside pasted text, when the text is a Mise share link: the
 * app's own import link (`…/#i=g.…`) or the public reader's (`…/r#g.…`).
 * Null for anything else. Capture checks this first, because a share link's
 * payload is in the fragment, which the parse server never receives: it would
 * fetch the bare page and find nothing.
 */
export function shareHashIn(text: string): string | null {
  const m = /(?:#i=|\/r#)([gr]\.[A-Za-z0-9_-]+)/.exec(text.trim())
  return m ? PREFIX + m[1] : null
}

/** Pull a payload out of a URL hash, or null if there isn't a valid one. */
export async function decodeShare(hash: string): Promise<SharePayload | null> {
  if (!hash.startsWith(PREFIX)) return null
  const body = hash.slice(PREFIX.length)
  const dot = body.indexOf('.')
  if (dot < 0) return null
  const mode = body.slice(0, dot)
  const data = body.slice(dot + 1)
  try {
    const bytes = b64urlToBytes(data)
    const json =
      mode === 'g' ? await gunzip(bytes) : new TextDecoder().decode(bytes)
    const parsed = JSON.parse(json)
    if (parsed?.v !== 1 || (parsed.t !== 'list' && parsed.t !== 'recipe')) return null
    return parsed as SharePayload
  } catch {
    return null
  }
}

/* ---- Building payloads ---- */

const toShared = (i: {
  displayName: string
  canonicalKey: string
  quantity?: number
  unit?: string
  section: Section
  dueAt?: number
  notes?: string
  optional?: boolean
  buyCount?: number
  sizeAmount?: number
  sizeUnit?: string
  packaging?: string
  detail?: string
  quantityMax?: number
  or?: RecipeChoice
}): SharedItem => ({
  n: i.displayName,
  k: i.canonicalKey,
  ...(i.quantity != null ? { q: i.quantity } : {}),
  ...(i.unit ? { u: i.unit } : {}),
  s: i.section,
  ...(i.dueAt != null ? { d: i.dueAt } : {}),
  ...(i.notes ? { o: i.notes } : {}),
  ...(i.optional ? { x: true } : {}),
  ...(i.buyCount != null ? { b: i.buyCount } : {}),
  ...(i.sizeAmount != null ? { a: i.sizeAmount } : {}),
  ...(i.sizeUnit ? { z: i.sizeUnit } : {}),
  ...(i.packaging ? { p: i.packaging } : {}),
  ...(i.detail ? { t: i.detail } : {}),
  ...(i.quantityMax != null ? { m: i.quantityMax } : {}),
  ...(i.or ? { or: toShared(i.or) } : {}),
})

/** The Buy layer of a shared line, in Item field names. */
export const sharedPack = (s: SharedItem) => ({
  buyCount: s.b,
  sizeAmount: s.a,
  sizeUnit: s.z,
  packaging: s.p,
})

export async function shareListPayload(
  listId: number,
  name: string,
  kind: ListKind,
): Promise<SharePayload> {
  // The list as it shows: every row, parked ones included since #821.
  const items = await db.items.where('listId').equals(listId).toArray()
  return { t: 'list', v: 1, name, kind, items: items.map(toShared) }
}

export function shareRecipePayload(recipe: Recipe): SharePayload {
  const methods = methodsOf(recipe)
  // With methods, the text an old reader shows is built now, from the methods
  // as they are: the stored copy can lag a line edit (#1029).
  const instructions = methods.length >= 2 ? methodsText(methods) : recipe.instructions
  const from = sourceLink(recipe.source)
  return {
    t: 'recipe',
    v: 1,
    title: recipe.title,
    servings: recipe.servings,
    ingredients: recipe.ingredients.map(toShared),
    ...(instructions ? { instructions } : {}),
    ...(recipe.tips && recipe.tips.length ? { tips: recipe.tips } : {}),
    ...(methods.length >= 2 ? { methods: methods.map(toSharedMethod) } : {}),
    ...(from ? { source: from.url } : {}),
  }
}

/** One method for a link. Takes a method alone, not a recipe, so anything
 *  else that holds methods (a later Guide) can share them the same way. */
export function toSharedMethod(m: RecipeMethod): SharedMethod {
  return {
    name: m.name,
    ...(m.pros ? { pros: m.pros } : {}),
    ...(m.cons ? { cons: m.cons } : {}),
    ingredients: m.ingredients.map(toShared),
    ...(m.instructions ? { instructions: m.instructions } : {}),
    ...(m.tips && m.tips.length ? { tips: m.tips } : {}),
  }
}

/** A shared recipe line back into a recipe line. */
export function sharedToLine(i: SharedItem): RecipeIngredient {
  // A link is somebody else's text: anything of the wrong type is dropped.
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const q = num(i.q)
  const m = num(i.m)
  const choice = sharedChoice(i.or)
  return {
    displayName: i.n,
    canonicalKey: i.k,
    quantity: q,
    unit: str(i.u),
    buyCount: num(i.b),
    sizeAmount: num(i.a),
    sizeUnit: str(i.z),
    packaging: str(i.p),
    section: str(i.s) ? i.s : 'other',
    optional: i.x === true || undefined,
    quantityMax: m != null && q != null && m > q ? m : undefined,
    ...(choice ? { or: choice } : {}),
  }
}

/** A link's other choice (#1084): a line's fields without its own `or` or
 *  `optional`, or nothing when it has no name. One level only. */
function sharedChoice(raw: unknown): RecipeChoice | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const s = raw as SharedItem
  if (typeof s.n !== 'string' || !s.n.trim()) return undefined
  const { optional: _o, or: _r, ...c } = sharedToLine({ ...s, or: undefined, k: typeof s.k === 'string' && s.k ? s.k : canonicalize(s.n) })
  return c
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined)

/** A link's lines: entries with a name; a missing key comes from the name. */
export function sharedLines(raw: unknown): RecipeIngredient[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((i): i is SharedItem => !!i && typeof i === 'object' && typeof i.n === 'string' && !!i.n.trim())
    // A line with no key is still a line (/r shows it): key it by its name.
    .map((i) => sharedToLine(typeof i.k === 'string' && i.k ? i : { ...i, k: canonicalize(i.n) }))
}

/** A link's tips: strings only, or nothing. */
export function sharedTips(raw: unknown): string[] | undefined {
  const tips = Array.isArray(raw) ? raw.filter((t): t is string => !!str(t)) : []
  return tips.length ? tips : undefined
}

/** A link's text field: a string, or nothing. */
export const sharedText = (raw: unknown): string | undefined => str(raw)

/**
 * A link's methods, read defensively: it is text from somebody else's link.
 * Anything malformed is dropped; fewer than two left means a plain recipe.
 * `id`s are minted here, since a link carries none.
 */
export function sharedMethods(raw: unknown, mint: () => string): RecipeMethod[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: RecipeMethod[] = []
  for (const m of raw as Array<Partial<SharedMethod>>) {
    if (!m || typeof m !== 'object' || !str(m.name) || !Array.isArray(m.ingredients)) continue
    const tips = sharedTips(m.tips)
    out.push({
      id: mint(),
      name: m.name!.trim(),
      ...(str(m.pros) ? { pros: m.pros } : {}),
      ...(str(m.cons) ? { cons: m.cons } : {}),
      ingredients: sharedLines(m.ingredients),
      ...(str(m.instructions) ? { instructions: m.instructions } : {}),
      ...(tips ? { tips } : {}),
    })
  }
  return out.length >= 2 ? out : undefined
}

export function sharedToItem(s: SharedItem): Omit<Item, 'id' | 'listId'> {
  return {
    displayName: s.n,
    canonicalKey: s.k,
    quantity: s.q,
    unit: s.u,
    section: s.s,
    checked: false,
    backlog: false,
    createdAt: Date.now(),
    dueAt: s.d,
    notes: s.o,
    ...sharedPack(s),
    detail: s.t,
  }
}

/**
 * Hand the link to the OS share sheet, falling back to the clipboard on
 * browsers without Web Share. Returns how it went so the UI can say so.
 */
export async function shareLink(url: string, title: string, text?: string): Promise<'shared' | 'copied' | 'failed'> {
  if (navigator.share) {
    try {
      await navigator.share({ title, url, ...(text ? { text } : {}) })
      return 'shared'
    } catch (e) {
      // User dismissed the sheet — not an error worth surfacing.
      if (e instanceof DOMException && e.name === 'AbortError') return 'shared'
    }
  }
  return (await copyText(url)) ? 'copied' : 'failed'
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
