/**
 * How a Refine size option compares to the amount a list line asks for (#704).
 *
 * Only like compares with like: volume↔volume, weight↔weight, count↔count.
 * A cup of salsa against a 16 oz jar is a guess (is that "oz" fluid or weight?),
 * so anything that can't be compared soundly yields null and the UI shows nothing.
 */

type Family = 'volume' | 'weight' | 'count'

interface UnitInfo {
  family: Family
  /** Size of one of this unit in the family's base (fl oz, oz, one). */
  factor: number
  /** Display name, singular and plural. */
  one: string
  many: string
}

/** Exact, by definition: 1 US fl oz in ml, 1 avoirdupois oz in g. */
export const FL_OZ_ML = 29.5735295625
export const OZ_G = 28.349523125

const unit = (family: Family, factor: number, one: string, many = one): UnitInfo => ({
  family, factor, one, many,
})

const TSP = unit('volume', 1 / 6, 'tsp')
const TBSP = unit('volume', 0.5, 'tbsp')
const FL_OZ = unit('volume', 1, 'fl oz')
const CUP = unit('volume', 8, 'cup', 'cups')
const PINT = unit('volume', 16, 'pint', 'pints')
const QUART = unit('volume', 32, 'quart', 'quarts')
const GALLON = unit('volume', 128, 'gallon', 'gallons')
const ML = unit('volume', 1 / FL_OZ_ML, 'ml')
const LITER = unit('volume', 1000 / FL_OZ_ML, 'L')
const OZ = unit('weight', 1, 'oz')
const LB = unit('weight', 16, 'lb')
const G = unit('weight', 1 / OZ_G, 'g')
const KG = unit('weight', 1000 / OZ_G, 'kg')
const COUNT = unit('count', 1, '')
const DOZEN = unit('count', 12, '')

const UNITS: Record<string, UnitInfo> = {
  tsp: TSP, tsps: TSP, teaspoon: TSP, teaspoons: TSP,
  tbsp: TBSP, tbsps: TBSP, tablespoon: TBSP, tablespoons: TBSP,
  'fl oz': FL_OZ, 'fl. oz': FL_OZ, 'fl. oz.': FL_OZ, floz: FL_OZ, 'fluid ounce': FL_OZ, 'fluid ounces': FL_OZ,
  cup: CUP, cups: CUP, c: CUP,
  pint: PINT, pints: PINT, pt: PINT,
  quart: QUART, quarts: QUART, qt: QUART,
  gallon: GALLON, gallons: GALLON, gal: GALLON,
  ml: ML, milliliter: ML, milliliters: ML, millilitre: ML, millilitres: ML,
  l: LITER, liter: LITER, liters: LITER, litre: LITER, litres: LITER,
  // A bare "oz" is weight: a recipe or package that means fluid ounces says "fl oz".
  oz: OZ, ounce: OZ, ounces: OZ,
  lb: LB, lbs: LB, pound: LB, pounds: LB,
  g: G, gram: G, grams: G,
  kg: KG, kilogram: KG, kilograms: KG,
  '': COUNT, whole: COUNT, each: COUNT, ea: COUNT, ct: COUNT, count: COUNT,
  pc: COUNT, pcs: COUNT, piece: COUNT, pieces: COUNT,
  dozen: DOZEN, doz: DOZEN,
}

/** A unit's family and size in that family's base (fl oz, oz, one), or null. Used by buy.ts. */
export function unitInfo(raw: string | null | undefined): { family: Family; factor: number } | null {
  return lookup(raw)
}

/**
 * A volume or weight unit for showing equivalents (#1061, measures.ts): its
 * family, size in the family's base and short name ("cup", "tbsp", "g"). Counts
 * (can, clove, package, a bare number) are null: those never convert.
 */
export function measureUnit(
  raw: string | null | undefined,
): { family: 'volume' | 'weight'; factor: number; name: string } | null {
  const u = lookup(raw)
  if (!u || u.family === 'count') return null
  return { family: u.family, factor: u.factor, name: u.one }
}

/**
 * Whether a product is a liquid, so a bare "oz" on its label is fluid ounces
 * (buy.ts). Looser than readsAsFluid, which guards Refine's size hints: here
 * the NAME decides even in a can, because broth in a 14.5 oz can is still
 * poured by the cup.
 */
export function liquidProduct(name: string, packaging?: string | null): boolean {
  if (LIQUID_PACKAGING.has((packaging ?? '').trim().toLowerCase())) return true
  return LIQUID_NAME.test(name.toLowerCase().replace(NOT_LIQUID_NAME, ''))
}

function lookup(raw: string | null | undefined): UnitInfo | null {
  const key = (raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  return UNITS[key] ?? null
}

/** An option's per-package size, from sizeAmount + sizeUnit, or from a
 *  self-describing packaging noun (a dozen, a single lb, an each). */
function packageSize(o: SizeOption): { amount: number; info: UnitInfo } | null {
  if (o.sizeAmount != null && o.sizeAmount > 0) {
    const info = lookup(o.sizeUnit)
    return info ? { amount: o.sizeAmount, info } : null
  }
  if (o.sizeAmount != null || o.sizeUnit) return null
  const pk = (o.packaging ?? '').trim().toLowerCase()
  if (pk === 'dozen' || pk === 'doz') return { amount: 1, info: DOZEN }
  if (pk === 'lb' || pk === 'each' || pk === 'ea') return { amount: 1, info: lookup(pk)! }
  return null
}

export interface SizeOption {
  sizeAmount?: number | null
  sizeUnit?: string | null
  packaging?: string | null
  /** The product label ("Heavy cream, 16 oz carton"), for the liquid check. */
  label?: string | null
  /** The aisle this product lives in. */
  section?: string | null
  /** Price of one package. Settles which of two equal fits is best. */
  price?: number | null
}

export interface NeedLine {
  quantity?: number | null
  unit?: string | null
  /** The line's name ("heavy cream"), for the liquid check. */
  displayName?: string | null
}

/** Packaging that only holds liquid, so a bare "oz" on it is fluid ounces. */
const LIQUID_PACKAGING = new Set([
  'carton', 'bottle', 'jug', 'pitcher', 'gallon', 'half gallon', 'quart', 'pint',
])
/** Packaging that holds solids or tins: a bare "oz" on these stays weight. */
const SOLID_PACKAGING = new Set(['can', 'jar', 'tub', 'bag', 'box', 'block', 'stick', 'pouch', 'pack', 'package'])
const LIQUID_NAME = /\b(milk|cream|half[- ]and[- ]half|juice|broth|stock)\b/
const NOT_LIQUID_NAME = /\b(sour cream|cream cheese)\b/g

/**
 * Whether a bare "oz" on this option is really fluid ounces. Only asked when the
 * line wants a volume and the size is a bare oz: liquid packaging says so, and a
 * dairy or beverage product whose name says milk, cream, juice or stock does too.
 */
function readsAsFluid(need: NeedLine, o: SizeOption): boolean {
  const pk = (o.packaging ?? '').trim().toLowerCase()
  if (LIQUID_PACKAGING.has(pk)) return true
  if (SOLID_PACKAGING.has(pk)) return false
  if (o.section !== 'dairy' && o.section !== 'beverages') return false
  const name = `${need.displayName ?? ''} ${o.label ?? ''}`.toLowerCase().replace(NOT_LIQUID_NAME, '')
  return LIQUID_NAME.test(name)
}

export type FitKind = 'exact' | 'over'

export interface Fit {
  /** How `packs` of this size compare to the need. Enough packs always cover it. */
  kind: FitKind
  /** How many of this size it takes to cover the need (1 or more). */
  packs: number
  /** The size with the least left over, the cheapest of those (see tighter). */
  best: boolean
  /** "exact" or "+0.5 cup over", after "Buy 2 · " when one isn't enough; "≈ " marks an estimated size. */
  text: string
  /** The size was a bare oz read as fluid ounces, so the gap is approximate. */
  estimate?: boolean
}

/** Within half a percent counts as exact (4 fl oz vs 0.5 cup lands on it despite float noise). */
const EXACT_TOLERANCE = 0.005

function fmtNum(n: number): string {
  const r = Math.round(n * 100) / 100
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/\.?0+$/, '')
}

function amountText(n: number, u: UnitInfo): string {
  const num = fmtNum(n)
  const name = n > 1 ? u.many : u.one
  return name ? `${num} ${name}` : num
}

interface Measured {
  /** What `packs` of this size leave over, in the need's own unit. */
  over: number
  /** Packages of this size to reach the need. */
  packs: number
  /** One package, in the family's base (fl oz, oz, one). */
  sizeBase: number
  exact: boolean
  estimate: boolean
  /** What `packs` of it cost, in cents; Infinity with no price, so a priced size wins the tie. */
  cost: number
}

/**
 * Compare one size to the need; null when the units can't be compared soundly
 * (volume vs weight, an unknown unit) or there is no amount asked for.
 */
function measure(need: NeedLine, opt: SizeOption): { m: Measured; needUnit: UnitInfo } | null {
  if (need.quantity == null || !(need.quantity > 0)) return null
  const needUnit = lookup(need.unit)
  let size = packageSize(opt)
  let estimate = false
  if (needUnit?.family === 'volume' && size?.info === OZ && readsAsFluid(need, opt)) {
    size = { amount: size.amount, info: FL_OZ }
    estimate = true
  }
  if (!needUnit || !size || needUnit.family !== size.info.family) return null
  const needBase = need.quantity * needUnit.factor
  const sizeBase = size.amount * size.info.factor
  // One package a hair under the need, where the gap would print as zero, is one package.
  const oneIsEnough = Math.round(((needBase - sizeBase) / needUnit.factor) * 100) <= 0
  const packs = oneIsEnough ? 1 : Math.max(1, Math.ceil(needBase / sizeBase - EXACT_TOLERANCE))
  const gap = packs * sizeBase - needBase
  const over = gap / needUnit.factor
  // Exact within the tolerance, or when the gap would print as zero.
  const exact = Math.abs(gap) <= needBase * EXACT_TOLERANCE || Math.round(Math.abs(over) * 100) === 0
  const cost = opt.price != null && opt.price > 0 ? Math.round(opt.price * packs * 100) : Infinity
  return { m: { over: exact ? 0 : over, packs, sizeBase, exact, estimate, cost }, needUnit }
}

/** Less left over wins. A tie goes to the lowest total (#1564), then to fewer
 *  packages, then the smaller one (buy.ts's rule, which has no prices). */
function tighter(a: Measured, b: Measured): boolean {
  // As the row prints it: two that both read "+3 cups over" are a tie.
  const [x, y] = [Math.round(a.over * 100), Math.round(b.over * 100)]
  if (x !== y) return x < y
  if (a.cost !== b.cost) return a.cost < b.cost
  return a.packs !== b.packs ? a.packs < b.packs : a.sizeBase < b.sizeBase
}

/**
 * One entry per option, in order: its Fit, or null when it can't be compared.
 * Every size is compared at the count that covers the need, so 20 oz is
 * 2 × 10 oz exactly, and that beats 2 × 15 oz (#1562).
 */
export function fitOptions(need: NeedLine, opts: SizeOption[]): Array<Fit | null> {
  const measured = opts.map((o) => measure(need, o))
  let bestIdx = -1
  measured.forEach((r, i) => {
    if (r && (bestIdx < 0 || tighter(r.m, measured[bestIdx]!.m))) bestIdx = i
  })
  return measured.map((r, i) => {
    if (!r) return null
    const { m, needUnit } = r
    const gap = `${m.estimate ? '≈ ' : ''}${m.exact ? 'exact' : `+${amountText(m.over, needUnit)} over`}`
    const fit: Fit = {
      kind: m.exact ? 'exact' : 'over',
      packs: m.packs,
      best: i === bestIdx,
      text: m.packs > 1 ? `Buy ${m.packs} · ${gap}` : gap,
    }
    if (m.estimate) fit.estimate = true
    return fit
  })
}
