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

export type FitKind = 'exact' | 'over' | 'short'

export interface Fit {
  kind: FitKind
  /** One package reaches the amount asked for. */
  covers: boolean
  /** The closest size that covers it (or the closest of all, if none does). */
  best: boolean
  /** "+0.5 cup over", "0.5 cup short" or "exact"; "≈ " first when the size is an estimate. */
  text: string
  /** The size was a bare oz read as fluid ounces, so the gap is approximate. */
  estimate?: boolean
  /** Set on the best size when no size covers the need alone: how many of it would. */
  packs?: number
  /** "2 × covers it", for the same case. */
  packsText?: string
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
  /** Package size less the need, in the need's own unit. */
  diff: number
  /** Packages of this size to reach the need. */
  packs: number
  kind: FitKind
  estimate: boolean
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
  const diff = (sizeBase - needBase) / needUnit.factor
  // Exact within the tolerance, or when the gap would print as zero.
  const exact =
    Math.abs(sizeBase - needBase) <= needBase * EXACT_TOLERANCE || Math.round(Math.abs(diff) * 100) === 0
  const kind: FitKind = exact ? 'exact' : diff > 0 ? 'over' : 'short'
  const packs = Math.max(1, Math.ceil(needBase / sizeBase - EXACT_TOLERANCE))
  return { m: { diff, packs, kind, estimate }, needUnit }
}

/**
 * One entry per option, in order: its Fit, or null when it can't be compared.
 * Comparison is per package (the size you read on the label), not count × size.
 * The best fit is the smallest size that covers the need; if none does, the
 * largest, along with how many of it you'd need.
 */
export function fitOptions(need: NeedLine, opts: SizeOption[]): Array<Fit | null> {
  const measured = opts.map((o) => measure(need, o))
  let bestIdx = -1
  measured.forEach((r, i) => {
    if (!r) return
    const cur = bestIdx < 0 ? null : measured[bestIdx]!.m
    const covers = r.m.kind !== 'short'
    if (!cur) bestIdx = i
    else if (cur.kind !== 'short') {
      // The best so far covers: only a covering, tighter size beats it.
      if (covers && r.m.diff < cur.diff) bestIdx = i
    } else if (covers || r.m.diff > cur.diff) {
      // The best so far falls short: any covering size, or a bigger short one, beats it.
      bestIdx = i
    }
  })
  return measured.map((r, i) => {
    if (!r) return null
    const { m, needUnit } = r
    const covers = m.kind !== 'short'
    const text =
      m.kind === 'exact'
        ? 'exact'
        : m.kind === 'over'
          ? `+${amountText(m.diff, needUnit)} over`
          : `${amountText(-m.diff, needUnit)} short`
    const fit: Fit = { kind: m.kind, covers, best: i === bestIdx, text: m.estimate ? `≈ ${text}` : text }
    if (m.estimate) fit.estimate = true
    if (fit.best && !covers) {
      fit.packs = m.packs
      fit.packsText = `${m.packs} × covers it`
    }
    return fit
  })
}
