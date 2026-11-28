/**
 * Alternate measurements (#1061): the same amount in other units, for the tap
 * popover on a recipe amount, the Units setting and grocery list rows.
 *
 * Read-time only: nothing here changes a stored recipe or list row.
 *
 * - Units and their sizes come from fit.ts (volume in fl oz, weight in oz), so
 *   there is one unit table. Volume to volume and weight to weight are exact;
 *   cups to grams and back go through the sourced table in weights.ts.
 * - A bare "oz" is weight (fit.ts), except on a liquid (`liquidProduct`), where
 *   it reads as fluid ounces.
 * - Counts (can, clove, package, a bare number) never convert.
 * - US amounts round to the fractions a measuring set has; metric rounds to
 *   whole grams and milliliters. "about" shows only when the rounded number is
 *   more than 2% off the exact one, so 1 cup is "237 ml", not "about 237 ml".
 */

import { FL_OZ_ML, OZ_G, liquidProduct, measureUnit } from './fit'
import { kitchenNumber } from './amount'
import { gramsPerCup, SOURCES, weightRow, type WeightRow } from './weights'
import { recipeAmount } from './buy'

export type UnitSystem = 'written' | 'us' | 'metric'

export const UNIT_SYSTEMS: Array<{ id: UnitSystem; label: string; hint: string }> = [
  { id: 'written', label: 'As Written', hint: 'Shows each recipe in the units it came with.' },
  { id: 'us', label: 'US', hint: 'Shows cups, spoons, ounces, and pounds.' },
  { id: 'metric', label: 'Metric', hint: 'Shows grams and milliliters. Spoons stay as written.' },
]

/** Off by more than this, a rounded amount says "about". */
const ABOUT = 0.02
/** A sibling unit shows in the popover only when it lands this close. */
const CLEAN = 0.01

type Family = 'volume' | 'weight'

interface Rung {
  name: string
  plural: string
  /** Size in the family's base: fl oz for volume, oz for weight. */
  factor: number
  /** Fractions a measuring set has, besides whole numbers. */
  steps: number[]
  /** Shown in the popover only between these amounts of this unit. */
  min: number
  max: number
}

const QUARTERS = [1 / 4, 1 / 2, 3 / 4]
const US: Record<Family, Rung[]> = {
  volume: [
    { name: 'tsp', plural: 'tsp', factor: 1 / 6, steps: [1 / 8, 1 / 4, 1 / 2, 3 / 4], min: 1 / 8, max: 6 },
    { name: 'tbsp', plural: 'tbsp', factor: 1 / 2, steps: [1 / 2], min: 1 / 2, max: 16 },
    { name: 'cup', plural: 'cups', factor: 8, steps: [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4], min: 1 / 4, max: 16 },
    { name: 'fl oz', plural: 'fl oz', factor: 1, steps: [1 / 2], min: 1, max: 64 },
    { name: 'pint', plural: 'pints', factor: 16, steps: [1 / 2], min: 1 / 2, max: 8 },
    { name: 'quart', plural: 'quarts', factor: 32, steps: QUARTERS, min: 1 / 2, max: 8 },
    { name: 'gallon', plural: 'gallons', factor: 128, steps: QUARTERS, min: 1 / 2, max: Infinity },
  ],
  weight: [
    { name: 'oz', plural: 'oz', factor: 1, steps: QUARTERS, min: 1 / 4, max: 64 },
    { name: 'lb', plural: 'lb', factor: 16, steps: QUARTERS, min: 1 / 4, max: Infinity },
  ],
}
/** The units a US cook reaches for, smallest first, and how far each goes. fl oz
 *  and pints are left out: a recipe says cups. */
const US_PICK: Record<Family, Array<{ name: string; below: number }>> = {
  volume: [
    { name: 'tsp', below: 1 / 2 },
    { name: 'tbsp', below: 2 },
    { name: 'cup', below: 32 },
    { name: 'quart', below: 128 },
    { name: 'gallon', below: Infinity },
  ],
  weight: [
    { name: 'oz', below: 16 },
    { name: 'lb', below: Infinity },
  ],
}
const rung = (f: Family, name: string) => US[f].find((r) => r.name === name)!

/** Nearest number made of a whole part and one of the steps. */
function roundTo(n: number, steps: number[]): number {
  const whole = Math.floor(n)
  const cands = [0, ...steps, 1].map((s) => whole + s)
  return cands.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a))
}

const off = (shown: number, exact: number) => (exact === 0 ? 0 : Math.abs(shown - exact) / exact)

/** One end (or both ends) of an amount, in base units. */
interface Span {
  family: Family
  lo: number
  hi?: number
}

export interface Shown {
  /** "2 cups", "120 g", "1½ to 2 cups". */
  text: string
  /** Rounding moved the number more than 2%, so it reads "about". */
  about: boolean
}

function joinRange(lo: string, hi: string | undefined, unit: string): string {
  return `${lo}${hi != null && hi !== lo ? ` to ${hi}` : ''}${unit ? ` ${unit}` : ''}`
}

/** The span in one US unit, rounded to its fractions. */
function inRung(s: Span, r: Rung): Shown & { err: number } {
  const ends = [s.lo, s.hi].filter((v): v is number => v != null).map((b) => b / r.factor)
  const rounded = ends.map((v) => Math.max(roundTo(v, r.steps), r.steps[0] ?? 1))
  const err = Math.max(...ends.map((v, i) => off(rounded[i], v)))
  const top = rounded[rounded.length - 1]
  const text = joinRange(kitchenNumber(rounded[0]), rounded[1] != null ? kitchenNumber(rounded[1]) : undefined, top > 1 ? r.plural : r.name)
  return { text, about: err > ABOUT, err }
}

/** The US unit a cook would use for this amount: the natural one for its size,
 *  or the unit below when that says a small amount more closely. */
function usPick(s: Span): Shown {
  const top = s.hi ?? s.lo
  const ladder = US_PICK[s.family]
  // Within 2% of the next unit counts as it: 59 ml is ¼ cup, not 4 tbsp.
  const at = ladder.findIndex((l) => top < l.below * (1 - ABOUT))
  const natural = rung(s.family, ladder[at].name)
  const first = inRung(s, natural)
  // Off by more than 3%, the unit below may say it better when it stays in the
  // range a cook would measure in: 100 ml is "about 7 tbsp", not "about ½ cup",
  // and 500 g is "17¾ oz", not "about 1 lb". 2 cups never becomes 32 tbsp.
  const below = ladder[at - 1] && rung(s.family, ladder[at - 1].name)
  if (first.err <= 0.03 || !below || top / below.factor > below.max) return { text: first.text, about: first.about }
  const second = inRung(s, below)
  const best = second.err < first.err ? second : first
  return { text: best.text, about: best.about }
}

/** Whole grams or milliliters; kilograms and liters from 1000 up. */
function metric(s: Span): Shown {
  const per = s.family === 'volume' ? FL_OZ_ML : OZ_G
  const ends = [s.lo, s.hi].filter((v): v is number => v != null).map((b) => b * per)
  const big = (ends[ends.length - 1] ?? 0) >= 1000
  const scaled = ends.map((v) => (big ? v / 1000 : v))
  const rounded = scaled.map((v) => (big ? Math.round(v * 100) / 100 : Math.max(1, Math.round(v))))
  const err = Math.max(...scaled.map((v, i) => off(rounded[i], v)))
  const unit = s.family === 'volume' ? (big ? 'L' : 'ml') : big ? 'kg' : 'g'
  return { text: joinRange(String(rounded[0]), rounded[1] != null ? String(rounded[1]) : undefined, unit), about: err > ABOUT }
}

export interface AmountLine {
  quantity?: number | null
  quantityMax?: number | null
  unit?: string | null
  displayName?: string | null
}

interface Read {
  span: Span
  /** The unit as fit.ts names it ("cup", "fl oz", "g"). */
  unit: string
  /** A bare oz on a liquid, read as fluid ounces. */
  fluid: boolean
  row: WeightRow | null
}

/** The line as a span in base units, or null when it can't convert. */
function read(line: AmountLine, factor = 1): Read | null {
  if (line.quantity == null || !(line.quantity > 0)) return null
  const u = measureUnit(line.unit)
  if (!u) return null
  let { family, factor: size } = u
  let unit = u.name
  let fluid = false
  if (unit === 'oz' && liquidProduct(line.displayName ?? '')) {
    family = 'volume'
    size = 1
    unit = 'fl oz'
    fluid = true
  }
  const lo = line.quantity * factor * size
  const hi = line.quantityMax != null && line.quantityMax > line.quantity ? line.quantityMax * factor * size : undefined
  return { span: { family, lo, hi }, unit, fluid, row: weightRow(line.displayName) }
}

/** A dry or solid good, measured by weight where recipes are metric. Liquids
 *  (milk, oil, syrup) stay in milliliters. */
const weighed = (row: WeightRow | null) => row?.soldBy === 'weight'
/** Units only something you pour comes in: 3 cups of broccoli is not 1½ pints. */
const LIQUID_ONLY = new Set(['fl oz', 'pint', 'quart', 'gallon'])
/** Names that pour, beyond fit.ts's liquid rule (milk, cream, juice, broth,
 *  stock). Display only: this never decides what a bare oz means. */
const POURS =
  /\b(water|wine|vinegar|oil|syrup|sauce|coffee|espresso|tea|beer|liqueur|marsala|kahl[uú]a|rum|vodka|bourbon|brandy|sherry|soda|lemonade|extract|molasses)\b/
const pours = (name: string, row: WeightRow | null) =>
  row ? row.soldBy === 'volume' : liquidProduct(name) || POURS.test(name.toLowerCase())

const isMetric = (unit: string) => unit === 'ml' || unit === 'L' || unit === 'g' || unit === 'kg'
const SPOONS = new Set(['tsp', 'tbsp'])

/** The span through the weight table: volume to weight or weight to volume. */
function crossed(s: Span, row: WeightRow): Span {
  const g = gramsPerCup(row)
  // A cup is 8 fl oz; an oz is OZ_G grams.
  const map = (b: number) => (s.family === 'volume' ? ((b / 8) * g) / OZ_G : (b * OZ_G * 8) / g)
  return { family: s.family === 'volume' ? 'weight' : 'volume', lo: map(s.lo), hi: s.hi != null ? map(s.hi) : undefined }
}

/**
 * How a recipe line reads under the Units setting. As Written (and anything
 * that can't convert) is the recipe's own words, the same as before.
 *
 * - US: metric amounts become cups, spoons, ounces or pounds. A metric weight
 *   of something in the table becomes cups, since a US recipe measures flour
 *   by the cup.
 * - Metric: US amounts become grams or milliliters (grams when the table knows
 *   the ingredient). Teaspoons and tablespoons stay: metric recipes use them too.
 */
export function shownAmount(line: AmountLine, factor: number, system: UnitSystem): Shown {
  const written = (): Shown => ({ text: recipeAmount({ quantity: line.quantity ?? undefined, quantityMax: line.quantityMax ?? undefined, unit: line.unit ?? undefined }, factor), about: false })
  if (system === 'written') return written()
  const r = read(line, factor)
  if (!r) return written()
  if (system === 'us') {
    if (!isMetric(r.unit)) return written()
    if (r.span.family === 'weight' && r.row) return usPick(crossed(r.span, r.row))
    return usPick(r.span)
  }
  if (isMetric(r.unit) || SPOONS.has(r.unit)) return written()
  if (r.span.family === 'volume' && weighed(r.row)) return metric(crossed(r.span, r.row!))
  return metric(r.span)
}

export interface Equivalents {
  /** Each other way to say the amount, US first, then metric, then by weight or volume. */
  items: Shown[]
  /** "Read as fluid ounces, since milk is a liquid." when a bare oz was. */
  note?: string
  /** Where a cups-to-grams figure came from, when one shows. */
  source?: { label: string; url: string; name: string }
}

/** Every other way to say a line's amount, for the tap popover. Null when
 *  there is nothing to show (a count, no amount, an unknown unit). */
export function equivalents(line: AmountLine, factor = 1): Equivalents | null {
  const r = read(line, factor)
  if (!r) return null
  const { span } = r
  const items: Shown[] = []
  const push = (s: Shown) => {
    if (!items.some((i) => i.text === s.text)) items.push(s)
  }
  if (isMetric(r.unit)) {
    push(usPick(span))
  } else {
    // Sibling US units that land on a measuring-set amount: 1 cup is 16 tbsp,
    // 8 fl oz and ½ pint.
    for (const u of US[span.family]) {
      if (u.name === r.unit) continue
      if (LIQUID_ONLY.has(u.name) && !pours(line.displayName ?? '', r.row)) continue
      const top = (span.hi ?? span.lo) / u.factor
      if (span.lo / u.factor < u.min || top > u.max) continue
      const t = inRung(span, u)
      if (t.err <= CLEAN) push(t)
    }
    // Flour in milliliters helps nobody: its grams come from the table below.
    if (!(span.family === 'volume' && weighed(r.row))) push(metric(span))
  }
  if (isMetric(r.unit)) {
    // The other metric spelling only when it says something new (1500 g is 1.5 kg).
    const m = metric(span)
    if (!m.text.endsWith(` ${r.unit}`)) push(m)
  }
  let source: Equivalents['source']
  if (r.row) {
    const other = crossed(span, r.row)
    if (other.family === 'weight') {
      push(metric(other))
      // Under an ounce, a US weight is noise next to the grams, and on a liquid
      // it reads like the fluid ounces it isn't.
      if (weighed(r.row) && (other.hi ?? other.lo) >= 1) push(usPick(other))
    } else {
      push(usPick(other))
    }
    source = { ...SOURCES[r.row.source], name: r.row.name }
  }
  if (!items.length) return null
  const out: Equivalents = { items }
  if (r.fluid) out.note = `Read as fluid ounces, since ${(line.displayName ?? '').toLowerCase()} is a liquid.`
  if (source) out.source = source
  return out
}

/**
 * The other unit for a grocery list row, when it helps at the store: a cup
 * amount of something sold by weight ("2 cups" of flour is "about 8½ oz"), or
 * a metric amount on a US list and the reverse. Spoon amounts get nothing.
 */
export function listAlt(line: AmountLine, system: UnitSystem): Shown | null {
  const r = read(line)
  if (!r) return null
  const { span } = r
  const wantMetric = system === 'metric'
  if (span.family === 'volume' && weighed(r.row) && !SPOONS.has(r.unit)) {
    const w = crossed(span, r.row!)
    return wantMetric ? metric(w) : usPick(w)
  }
  if (system === 'us' && isMetric(r.unit)) return usPick(span)
  if (system === 'metric' && !isMetric(r.unit) && !SPOONS.has(r.unit)) return metric(span)
  return null
}

/** "about 120 g" or "120 g". */
export const say = (s: Shown) => (s.about ? `about ${s.text}` : s.text)
