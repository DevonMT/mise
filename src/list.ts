import {db, canonicalize, type Item, type Section, type Schedule } from './db'
import { amountText, singularUnit } from './amount'
import { NUM, parseAmount, readNumber } from './plainPaste'
import { recordCatalog } from './catalog'
import { KINDS } from './kinds'
import { itemKeys, sameIngredient } from './match'
import { closeness } from './matchNames'
import { unitInfo } from './fit'
import { rescaleCount } from './buy'

/** Units that just mean "a count of whole things" — treated as interchangeable
 *  (and with no unit) so "2 onions" and "1 whole onion" merge. */
const COUNT_UNITS = new Set(['whole', 'each', 'ct', 'count', 'pc', 'pcs', 'piece', 'pieces'])

/** Normalized unit used only for merge comparison. Count-ish units collapse to ''. */
export function unitKey(unit?: string | null): string {
  const s = (unit ?? '').trim().toLowerCase()
  return COUNT_UNITS.has(s) ? '' : s
}

/** Recipe *measure* units — you don't buy salsa by the cup, you buy a jar. For
 *  these the remembered price is a whole-package price, and the recipe amount
 *  must NOT scale the cost (0.5 cup and 2 cups of salsa are both one jar). */
const MEASURE_UNITS = new Set([
  'cup', 'cups', 'tbsp', 'tbsps', 'tablespoon', 'tablespoons',
  'tsp', 'tsps', 'teaspoon', 'teaspoons', 'clove', 'cloves',
  'pinch', 'pinches', 'dash', 'dashes', 'slice', 'slices', 'stick', 'sticks',
  'ml', 'l', 'liter', 'liters', 'litre', 'litres', 'quart', 'quarts',
  'pint', 'pints', 'g', 'gram', 'grams', 'kg', 'kilogram', 'kilograms',
  'oz', 'ounce', 'ounces', 'fl oz', 'handful', 'handfuls', 'sprig', 'sprigs',
])

/**
 * How many purchase-units of an item go into the cost estimate.
 * A refined item carries an explicit `buyCount` (packages in the cart) and a
 * per-package `price`, so the line total is simply price × buyCount. Otherwise
 * fall back to the legacy heuristic on the recipe measure: measures (cup, tbsp,
 * g, oz…) → 1 (one package whatever the recipe amount); real purchase units
 * (whole, lb, can, dozen…) → the quantity, so "3 cans" or "2 lb" scale.
 */
export function buyMultiplier(item: Pick<Item, 'quantity' | 'unit' | 'buyCount'>): number {
  if (item.buyCount != null) return item.buyCount > 0 ? item.buyCount : 1
  const u = (item.unit ?? '').trim().toLowerCase()
  if (MEASURE_UNITS.has(u)) return 1
  const q = item.quantity
  return q != null && q > 0 ? q : 1
}

/** Whole packages to actually buy for a scaled/fractional container count —
 *  you can't buy 1.5 cans, and never fewer than one. */
export function packCount(n: number): number {
  return Number.isFinite(n) ? Math.max(1, Math.ceil(n)) : 1
}

/** Format a number for display: integers plain, decimals trimmed ("0.50" → "0.5"). */
function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '')
}

/** True once an item has a chosen purchase (Refine or manual pack edit). */
export function hasBuySpec(
  item: Pick<Item, 'buyCount' | 'sizeAmount' | 'packaging'>,
): boolean {
  return item.buyCount != null || item.sizeAmount != null || !!item.packaging
}

/**
 * Human string for the *bought* pack spec, e.g. "16 oz jar", "3 × 15 oz can",
 * "2 lb", "dozen". Empty when no pack spec is set. `buyCount` is shown only when
 * it's more than one; a self-describing size (dozen, lb) may have no sizeAmount.
 */
export function formatBuy(
  item: Pick<Item, 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'>,
): string {
  const size =
    item.sizeAmount != null && item.sizeUnit ? `${fmtNum(item.sizeAmount)} ${item.sizeUnit}` : ''
  const unitLabel = [size, item.packaging?.trim()].filter(Boolean).join(' ').trim()
  if (!unitLabel) return ''
  const n = item.buyCount
  return n != null && n > 1 ? `${fmtNum(n)} × ${unitLabel}` : unitLabel
}

type Pack = Pick<Item, 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'>

/** A weight, a volume, or a count word a label prints ("12 ct", "1 dozen").
 *  Another count word is a size only with a package after it ("1 whole head"):
 *  "2 pieces" alone is two of a piece. */
function sizeUnit(word: string, more: boolean): boolean {
  const info = unitInfo(word)
  return !!info && (info.family !== 'count' || more || /^(ct|count|dozen|doz)$/i.test(word))
}

const TIMES = new RegExp(String.raw`^(${NUM})\s*[x×](?:\s+|(?=\d))(.+)$`, 'i')
const SIZE = new RegExp(String.raw`^(${NUM})\s*(.*)$`)

/**
 * `formatBuy` read back (#1073): "3 × 15 oz can", "16 oz jar", "2 lb",
 * "dozen", and "2 cans" (two of a can). A number followed by a size unit
 * (oz, fl oz, lb, ct, dozen...) is the size; anything after it is the
 * package. Empty text clears the pack.
 */
export function parsePack(text: string): Pack {
  let t = text.replace(/\s+/g, ' ').trim()
  if (!t) return {}
  const out: Pack = {}
  const times = t.match(TIMES)
  if (times) {
    out.buyCount = readNumber(times[1])
    t = times[2].trim()
  }
  const m = t.match(SIZE)
  const n = m ? readNumber(m[1]) : undefined
  if (!m || n == null) {
    out.packaging = t
    return out
  }
  const words = m[2].split(' ').filter(Boolean)
  // "fl oz" before "fl"; a bare number has no size unit.
  const take = [2, 1].find((k) => words.length >= k && sizeUnit(words.slice(0, k).join(' '), words.length > k))
  if (take) {
    out.sizeAmount = n
    out.sizeUnit = words.slice(0, take).join(' ')
    const rest = words.slice(take).join(' ')
    if (rest) out.packaging = rest
  } else if (out.buyCount == null) {
    // "2 cans", or a bare "2": a count of packages.
    out.buyCount = n
    if (words.length) out.packaging = singularUnit(words.join(' '))
  } else {
    out.packaging = t
  }
  return out
}

/**
 * The Amount field on save (#1073). Text left as it was shown keeps the stored
 * quantity and unit exactly (no rounding through "⅓", no unit respelled);
 * changed text is read by `parseAmount`, the paste's own reader.
 */
export function amountEdit(
  initial: Pick<Item, 'quantity' | 'unit'> | null,
  text: string,
): Pick<Item, 'quantity' | 'unit'> {
  const keep = { quantity: initial?.quantity, unit: initial?.unit }
  if (initial && text === amountField(initial)) return keep
  return parseAmount(text) ?? keep
}

/** What the Amount field shows for an item: "2 lb", "1½ cups", or a bare unit. */
export function amountField(item: Pick<Item, 'quantity' | 'unit'>): string {
  return formatQty(item) || (item.unit ?? '')
}

/**
 * The What You Buy field on save (#1073). Unchanged text keeps all four stored
 * pack fields, including any the text can't show (a count with no size). A
 * changed pack with no "N ×" keeps a count of one or less as it was, and a
 * count the field showed and the person took out becomes one.
 */
export function packEdit(initial: Pack | null, text: string): Pack {
  if (initial && text === formatBuy(initial)) {
    return {
      buyCount: initial.buyCount,
      sizeAmount: initial.sizeAmount,
      sizeUnit: initial.sizeUnit,
      packaging: initial.packaging,
    }
  }
  const pack = parsePack(text)
  if (!text.trim() || pack.buyCount != null) return pack
  const was = initial?.buyCount
  return { ...pack, buyCount: was != null && was > 1 ? 1 : was }
}

/**
 * Everything the item sheet saves from its two amount fields (#1073). An item
 * whose fields were left as shown comes back exactly as stored. When the
 * amount changed and the count was left alone, the count follows the need
 * (#821, #816), so 1 cup → 5 cups of milk is two cartons, not one.
 */
export function itemAmounts(
  initial: (Pick<Item, 'quantity' | 'unit'> & Pack) | null,
  displayName: string,
  needText: string,
  packText: string,
): Pick<Item, 'quantity' | 'unit'> & Pack {
  const { quantity, unit } = amountEdit(initial, needText)
  const buy = packEdit(initial, packText)
  if (
    initial &&
    buy.buyCount != null &&
    buy.buyCount === initial.buyCount &&
    (quantity !== initial.quantity || unit !== initial.unit)
  ) {
    buy.buyCount = rescaleCount({ displayName, quantity, unit, ...buy }) ?? buy.buyCount
  }
  return { quantity, unit, ...buy }
}

export interface NewItem {
  listId: number
  displayName: string
  /** Optional pre-normalized merge key (e.g. from the AI parse); falls back to canonicalize(). */
  canonicalKey?: string
  quantity?: number
  unit?: string
  section: Section
  backlog?: boolean
  dueAt?: number
  notes?: string
  /** Buy layer — carried through so re-adding a refined favorite keeps its pack. */
  buyCount?: number
  sizeAmount?: number
  sizeUnit?: string
  packaging?: string
  /** The full refined product string, shown on tap (🏷️). */
  detail?: string
  /** Scheduled kinds: when this recurs. */
  schedule?: Schedule
  /** Meal plan: the saved recipe this entry stands for. */
  recipeUid?: string
}

/**
 * Whether two rows' amounts can live on one row (#821). The same unit always;
 * on a list with aisles also a row with no amount at all ("Milk" takes "⅔
 * cup"), or two units of one family (cups and tablespoons, pounds and ounces).
 * "2 cans" and "1 lb" stay apart: nothing adds them up.
 */
function unitsMeet(
  a: Pick<Item, 'quantity' | 'unit'>,
  b: Pick<NewItem, 'quantity' | 'unit'>,
  fuzzy: boolean,
): boolean {
  if (unitKey(a.unit) === unitKey(b.unit)) return true
  if (!fuzzy) return false
  if (a.quantity == null || b.quantity == null) return true
  const x = unitInfo(a.unit)
  const y = unitInfo(b.unit)
  return !!x && !!y && x.family === y.family && x.family !== 'count'
}

/**
 * The line an add would merge into, if there is one: same list, units that
 * add up (unitsMeet), and the same thing by name. Parked or not: the list shows
 * every row since Next time / Someday went (#821), so a row an older build
 * parked is the same line, and merging into it unparks it (mergeInto).
 *
 * "The same thing" is the stored canonical key first (exactly as it always
 * was), then, on a list that has aisles (grocery, pantry), the ingredient
 * matcher in match.ts, so "ground cumin" meets "cumin powder". A tasks list or
 * a packing list keeps exact keys: "Fresh paint" is not "paint" there.
 * Last, on those lists, a name that only adds describing words ("low-sodium
 * chicken broth" and "chicken broth", `closeness` in matchNames.ts) is the same
 * row too, so a recipe never leaves two broth rows (#821).
 * Nothing is written; the stored keys are never touched.
 */
export async function findMergeTarget(
  input: MergeProbe,
): Promise<Item | undefined> {
  const list = await db.lists.get(input.listId)
  const fuzzy = !!list && !!KINDS[list.kind]?.sections
  const rows = await db.items.where('listId').equals(input.listId).toArray()
  return sameLineIn(rows, input, fuzzy)
}

type MergeProbe = Pick<NewItem, 'listId' | 'displayName' | 'unit' | 'backlog' | 'quantity'> & { canonicalKey?: string }

/**
 * findMergeTarget's rule over rows already read (`rows`: the list's, in id
 * order), so a screen can ask it about many lines at once (#1114, the Add
 * sheet's "On Grocery Trip" note). `fuzzy` is "the list has aisles". With
 * `anyUnit` it finds the same ingredient whatever its unit: the row a line
 * would sit beside rather than merge into ("2 cans" next to "1 lb").
 */
export function sameLineIn(rows: Item[], input: MergeProbe, fuzzy: boolean, anyUnit = false): Item | undefined {
  const canonicalKey = input.canonicalKey?.trim() || canonicalize(input.displayName)
  const sameSlot = (i: Item) => i.listId === input.listId && (anyUnit || unitsMeet(i, input, fuzzy))

  const exact = rows.find((i) => i.canonicalKey === canonicalKey && sameSlot(i))
  const probe = { displayName: input.displayName, canonicalKey, quantity: input.quantity, unit: input.unit }
  // On a list with aisles an equal key still has to pass the matcher's guards (a counted
  // "pepper" is not the jar, ground coriander is not the fresh herb); elsewhere it is exact.
  if (exact && (!fuzzy || sameIngredient(exact, probe))) return exact
  if (!fuzzy) return undefined
  const mine = itemKeys(probe)
  const here = rows.filter(sameSlot)
  const same = here.find((i) => {
    for (const k of itemKeys(i)) if (mine.has(k)) return true
    return false
  })
  return same ?? here.find((i) => closeness(i, probe) > 0)
}

/**
 * Add an item to a list, merging into an existing line there when the
 * canonical key + unit match. Returns the id of the affected row.
 * This is the single merge engine — capture, quick-add, recipes, list merges,
 * and the pantry restock all go through it.
 */
export async function addItem(input: NewItem): Promise<number> {
  const canonicalKey = input.canonicalKey?.trim() || canonicalize(input.displayName)

  await recordCatalog({
    canonicalKey,
    displayName: input.displayName.trim(),
    unit: input.unit,
    section: input.section,
  })

  const backlog = input.backlog ?? false
  const existing = await findMergeTarget({ ...input, canonicalKey })

  if (existing?.id != null) {
    await mergeInto(existing, input)
    return existing.id
  }

  return db.items.add({
    listId: input.listId,
    displayName: input.displayName.trim(),
    canonicalKey,
    quantity: input.quantity,
    unit: input.unit,
    section: input.section,
    checked: false,
    backlog,
    createdAt: Date.now(),
    dueAt: input.dueAt,
    notes: input.notes,
    buyCount: input.buyCount,
    sizeAmount: input.sizeAmount,
    sizeUnit: input.sizeUnit,
    packaging: input.packaging,
    detail: input.detail,
    schedule: input.schedule,
    recipeUid: input.recipeUid,
  })
}

type MergeInput = Pick<NewItem, 'quantity' | 'unit' | 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'> &
  Partial<Pick<NewItem, 'displayName' | 'canonicalKey'>>

/**
 * The amount two merged rows come to (#821). Same unit: added. One side with
 * no amount: the other side's. Units of one family: added in the bigger unit,
 * so 1 cup and 4 tbsp is 1¼ cups, not 20 tbsp.
 */
export function mergedAmount(
  existing: Pick<Item, 'quantity' | 'unit'>,
  input: Pick<NewItem, 'quantity' | 'unit'>,
): Pick<Item, 'quantity' | 'unit'> {
  if (input.quantity == null) return { quantity: existing.quantity, unit: existing.unit }
  if (existing.quantity == null) return { quantity: input.quantity || undefined, unit: input.unit ?? existing.unit }
  if (unitKey(existing.unit) === unitKey(input.unit))
    return { quantity: existing.quantity + input.quantity || undefined, unit: existing.unit }
  const a = unitInfo(existing.unit)
  const b = unitInfo(input.unit)
  if (!a || !b || a.family !== b.family) return { quantity: existing.quantity, unit: existing.unit }
  const [into, f] = b.factor > a.factor ? [input.unit, b.factor] : [existing.unit, a.factor]
  const total = (existing.quantity * a.factor + input.quantity * b.factor) / f
  return { quantity: Math.round(total * 1000) / 1000, unit: into }
}

/** The name a merged row keeps: the more specific one, when the two only differ
 *  by describing words ("low-sodium chicken broth" over "chicken broth"). */
function mergedName(existing: Item, input: MergeInput): string | undefined {
  if (!input.displayName) return undefined
  const probe = { displayName: input.displayName, canonicalKey: input.canonicalKey ?? canonicalize(input.displayName), quantity: input.quantity, unit: input.unit }
  if (sameIngredient(existing, probe) || closeness(existing, probe) <= 0) return undefined
  const words = (s: string) => s.trim().split(/\s+/).length
  return words(input.displayName) > words(existing.displayName) ? input.displayName.trim() : undefined
}

/** The merge half of addItem: a second line folded into one already there.
 *  Exported for moves between lists (move.ts), which merge the same way. */
export async function mergeInto(existing: Item, input: MergeInput) {
  const { quantity, unit } = mergedAmount(existing, input)
  const displayName = mergedName(existing, input)
  await db.items.update(existing.id!, {
    quantity,
    unit,
    ...(displayName ? { displayName } : {}),
    ...mergedPacks(existing, input, quantity, unit, displayName ?? existing.displayName),
    checked: false,
    // Wanted now: a row an older build parked comes back to the list (#821).
    backlog: false,
  })
}

/**
 * File the rows the hub added (`pending`), exactly as addItem would have.
 *
 * The hub can only write a name and a count; the catalogue (aisle, the name
 * you usually use, the pack you refined), the merge with a line already on the
 * list, and the list's kind all live here. So the hub leaves the row pending
 * and the first device that syncs finishes the job with the same engine as
 * every other add, rather than the server keeping a second copy of it to
 * drift. Plain code — no model call, whatever tier the account holds.
 *
 * Idempotent across devices: a row is filed IN PLACE (its uid kept) or merged
 * and deleted, so two devices doing it at once write the same result and the
 * sync's last-write-wins settles it.
 */
export async function filePending(): Promise<number> {
  const pending = await db.items.filter((i) => i.pending === true).toArray()
  let filed = 0
  for (const p of pending) {
    if (p.id == null) continue
    const list = await db.lists.get(p.listId)
    if (!list) continue
    const canonicalKey = canonicalize(p.displayName)
    const cat = await db.catalog.where('canonicalKey').equals(canonicalKey).first()
    const pack = cat ? { buyCount: cat.buyCount, sizeAmount: cat.sizeAmount, sizeUnit: cat.sizeUnit, packaging: cat.packaging } : {}
    const unit = p.unit ?? cat?.unit
    const existing = await db.items
      .where('canonicalKey').equals(canonicalKey)
      .filter((i) => i.id !== p.id && !i.pending && i.listId === p.listId &&
        i.backlog === p.backlog && unitKey(i.unit) === unitKey(unit))
      .first()
    if (existing?.id != null) {
      await mergeInto(existing, { quantity: p.quantity, ...pack })
      await db.items.delete(p.id)
    } else {
      const { pending: _pending, ...rest } = p
      await db.items.put({
        ...rest,
        canonicalKey,
        displayName: cat?.displayName ?? p.displayName,
        unit,
        // Aisles only mean something on a list that has them.
        section: KINDS[list.kind]?.sections && cat ? cat.section : p.section,
        ...(KINDS[list.kind]?.quantities ? pack : {}),
        detail: p.detail ?? cat?.detail,
      })
    }
    await recordCatalog({ canonicalKey, displayName: cat?.displayName ?? p.displayName, unit, section: cat?.section ?? p.section })
    filed++
  }
  return filed
}

/**
 * What the Buy layer becomes when a second line merges into an existing one.
 *
 * The merge used to add up `quantity` and leave `buyCount` alone, so two
 * recipes each calling for 2 cans made a row that needed 4 cans and said
 * "2 × 15 oz can" — and priced two. Two cases:
 *
 *  - Same pack on both sides: the counts simply add.
 *  - Otherwise (the new line names no pack, or a different size): keep the
 *    pack already chosen — it was Refined or set on purpose — and scale its
 *    count with the need, rounded up. 8 oz of cream cheese bought as one 8 oz
 *    pack, plus 8 oz more, is two packs.
 *
 * #821/#816: when the merged amount and unit are known (`unit`, `name`), the
 * count is worked out again from the pack's size (rescaleCount, buy.ts):
 * ⅔ cup and 1 cup of milk are still one 32 oz carton, not two. And a row with
 * no pack takes the new line's, so the carton is no longer dropped.
 *
 * Returns only the fields that change; an empty object when there is nothing
 * to say (no pack on either line, or no amounts to scale by).
 */
export function mergedPacks(
  existing: Pick<Item, 'quantity' | 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'>,
  input: Pick<NewItem, 'quantity' | 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'>,
  mergedQuantity: number | undefined,
  unit?: string,
  name?: string,
): Pick<Item, 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'> {
  const recount = (p: Pick<Item, 'sizeAmount' | 'sizeUnit' | 'packaging'>) =>
    name != null
      ? rescaleCount({
          displayName: name, quantity: mergedQuantity, unit,
          sizeAmount: p.sizeAmount, sizeUnit: p.sizeUnit, packaging: p.packaging,
        })
      : null
  if (existing.buyCount == null) {
    if (input.buyCount == null) return {}
    const pack = { sizeAmount: input.sizeAmount, sizeUnit: input.sizeUnit, packaging: input.packaging }
    return { buyCount: recount(pack) ?? input.buyCount, ...pack }
  }
  const again = recount(existing)
  if (again != null) return { buyCount: again }
  const samePack =
    input.buyCount != null &&
    input.sizeAmount === existing.sizeAmount &&
    unitKey(input.sizeUnit) === unitKey(existing.sizeUnit) &&
    (input.packaging ?? '').trim().toLowerCase() === (existing.packaging ?? '').trim().toLowerCase()
  if (samePack) return { buyCount: existing.buyCount + input.buyCount! }
  if (existing.quantity && mergedQuantity && mergedQuantity > existing.quantity) {
    return { buyCount: packCount((existing.buyCount * mergedQuantity) / existing.quantity) }
  }
  return {}
}

export interface Group {
  /** Section key for section-grouped kinds, or a bucket key for tasks. */
  key: string
  label: string
  emoji: string
  items: Item[]
}

/** Group items by store section, ordered by `rank` (the active store's aisle
 *  order — see aisles.ts — or the built-in store-walk default). */
export function groupBySection(
  items: Item[],
  meta: Record<Section, { label: string; emoji: string }>,
  rank: Record<Section, number>,
): Group[] {
  const map = new Map<Section, Item[]>()
  for (const item of items) {
    const arr = map.get(item.section) ?? []
    arr.push(item)
    map.set(item.section, arr)
  }
  return [...map.entries()]
    .sort((a, b) => rank[a[0]] - rank[b[0]])
    .map(([section, list]) => ({
      key: section,
      label: meta[section].label,
      emoji: meta[section].emoji,
      items: list.sort(
        (a, b) => Number(a.checked) - Number(b.checked) || a.createdAt - b.createdAt,
      ),
    }))
}

/** Local midnight for a timestamp — due dates are day-granular. */
export function startOfDay(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

const DAY = 86_400_000

/** Group tasks by when they're due: the thing you actually want to see. */
export function groupByDue(items: Item[], now: number): Group[] {
  const today = startOfDay(now)
  const buckets: Array<{ key: string; label: string; emoji: string; items: Item[] }> = [
    { key: 'overdue', label: 'Overdue', emoji: '🔴', items: [] },
    { key: 'today', label: 'Today', emoji: '📌', items: [] },
    { key: 'tomorrow', label: 'Tomorrow', emoji: '🌅', items: [] },
    { key: 'week', label: 'This week', emoji: '🗓️', items: [] },
    { key: 'later', label: 'Later', emoji: '🕓', items: [] },
    { key: 'none', label: 'No date', emoji: '•', items: [] },
  ]
  const at = (k: string) => buckets.find((b) => b.key === k)!

  for (const i of items) {
    if (i.dueAt == null) at('none').items.push(i)
    else {
      const d = startOfDay(i.dueAt)
      if (d < today) at('overdue').items.push(i)
      else if (d === today) at('today').items.push(i)
      else if (d === today + DAY) at('tomorrow').items.push(i)
      else if (d <= today + 7 * DAY) at('week').items.push(i)
      else at('later').items.push(i)
    }
  }

  for (const b of buckets) {
    b.items.sort(
      (a, c) =>
        Number(a.checked) - Number(c.checked) ||
        (a.dueAt ?? Infinity) - (c.dueAt ?? Infinity) ||
        a.createdAt - c.createdAt,
    )
  }
  return buckets.filter((b) => b.items.length > 0)
}

export function formatQty(item: Pick<Item, 'quantity' | 'unit'>): string {
  if (item.quantity == null) return ''
  return amountText(item.quantity, item.unit)
}

/** Short, human due label for a task row. */
export function formatDue(dueAt: number, now: number): { text: string; tone: 'over' | 'soon' | 'calm' } {
  const today = startOfDay(now)
  const d = startOfDay(dueAt)
  const days = Math.round((d - today) / DAY)
  if (days < 0) return { text: days === -1 ? 'Yesterday' : `${-days}d late`, tone: 'over' }
  if (days === 0) return { text: 'Today', tone: 'soon' }
  if (days === 1) return { text: 'Tomorrow', tone: 'soon' }
  if (days <= 6)
    return {
      text: new Date(dueAt).toLocaleDateString(undefined, { weekday: 'short' }),
      tone: 'calm',
    }
  return {
    text: new Date(dueAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    tone: 'calm',
  }
}

/** <input type="date"> wants yyyy-mm-dd in *local* time. */
export function toDateInput(t: number): string {
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function fromDateInput(s: string): number | undefined {
  if (!s) return undefined
  const [y, m, d] = s.split('-').map(Number)
  if (!y || !m || !d) return undefined
  return new Date(y, m - 1, d).getTime()
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** How often, in words, for a row that recurs on a cadence. */
export function describeSchedule(s?: Schedule): string {
  if (!s) return 'Not scheduled'
  if (s.every === 'week') {
    if (!s.days.length) return 'Not scheduled'
    if (s.days.length === 7) return 'Every day'
    return s.days
      .slice()
      .sort((a, b) => a - b)
      .map((d) => DAY_NAMES[d].slice(0, 3))
      .join(', ')
  }
  if (s.interval === 1) return 'Every day'
  if (s.interval === 2) return 'Every other day'
  return `Every ${s.interval} days`
}

/** Does this schedule land on the given date? */
export function fallsOn(s: Schedule, date: number): boolean {
  if (s.every === 'week') return s.days.includes(new Date(date).getDay())
  const from = startOfDay(s.from)
  const diff = Math.round((startOfDay(date) - from) / 86_400_000)
  return diff >= 0 && diff % s.interval === 0
}

/**
 * The week ahead, one group per day.
 *
 * Starts at TODAY rather than at Monday. A plan is read to answer "what am I
 * doing", and an answer that opens three days in the past makes you scroll to
 * find the part you needed.
 *
 * Weekly entries land on their weekdays. Cadence entries ("every other day")
 * are resolved against each date, which is the whole reason they carry an
 * anchor — they have no weekday of their own to be filed under. Anything with
 * no schedule collects at the end under "Not scheduled", because a meal you
 * have chosen but not placed is a real state and hiding it loses it.
 */
export function groupBySchedule(items: Item[], now: number): Group[] {
  const today = startOfDay(now)
  const groups: Group[] = []

  for (let offset = 0; offset < 7; offset++) {
    const date = today + offset * 86_400_000
    const weekday = new Date(date).getDay()
    const on = items.filter((i) => i.schedule && fallsOn(i.schedule, date))
    if (!on.length) continue
    groups.push({
      key: `d${date}`,
      label: offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : DAY_NAMES[weekday],
      emoji: '',
      items: on.sort((a, b) => a.createdAt - b.createdAt),
    })
  }

  const unscheduled = items.filter((i) => !i.schedule)
  if (unscheduled.length) {
    groups.push({
      key: 'unscheduled',
      label: 'Not scheduled',
      emoji: '',
      items: unscheduled.sort((a, b) => a.createdAt - b.createdAt),
    })
  }
  return groups
}
