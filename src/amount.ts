/**
 * How an amount reads, everywhere it shows (#821): the recipe, the Add sheet,
 * the list row and a texted recipe all say "½ tsp" and "4 cups", never "0.5
 * tsp" or "4 cup". Pure, no imports, so list.ts and recipeText.ts can both use it.
 */

const FRACTIONS: Array<[number, string]> = [
  [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'],
  [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'],
]

/** 0.75 → "¾", 1.5 → "1½", 2.4 → "2.4". Cooks read fractions, not decimals. */
export function kitchenNumber(n: number): string {
  const whole = Math.floor(n)
  const rest = n - whole
  if (rest < 0.02) return String(whole)
  if (rest > 0.98) return String(whole + 1)
  const hit = FRACTIONS.find(([v]) => Math.abs(v - rest) < 0.02)
  if (!hit) return String(Math.round(n * 100) / 100)
  return whole ? `${whole}${hit[1]}` : hit[1]
}

/** Units that take an s past one. Abbreviations (oz, lb, tsp, tbsp, g) never do. */
const PLURAL_ES = new Set(['bunch', 'pinch', 'dash', 'box', 'pouch'])
const PLURAL_S = new Set([
  'cup', 'can', 'soup can', 'jar', 'bottle', 'bag', 'package', 'packet', 'carton', 'tub', 'clove',
  'slice', 'stick', 'head', 'sprig', 'stalk', 'piece', 'container', 'envelope', 'block', 'loaf',
  'quart', 'pint', 'gallon', 'pound', 'ounce', 'teaspoon', 'tablespoon', 'handful', 'leaf',
])

/** "cup" with 4 → "cups"; anything not listed, or already plural, is left as written. */
export function unitWord(unit: string, n: number): string {
  const u = unit.trim()
  if (n <= 1 || !u) return u
  const low = u.toLowerCase()
  if (low === 'leaf') return u.slice(0, -1) + 'ves'
  if (low === 'loaf') return u.slice(0, -1) + 'ves'
  if (PLURAL_ES.has(low)) return u + 'es'
  if (PLURAL_S.has(low)) return u + 's'
  return u
}

/** "½ tsp", "4 cups", "3" (no unit). */
export function amountText(quantity: number, unit?: string | null): string {
  const q = kitchenNumber(quantity)
  const u = unit && unit !== 'whole' ? unitWord(unit, quantity) : ''
  return u ? `${q} ${u}` : q
}

/** The other way: "cups" → "cup", "leaves" → "leaf", "heads" → "head". Only
 *  the plurals `unitWord` makes are undone; anything else is left as typed. */
export function singularUnit(unit: string): string {
  const u = unit.trim()
  const low = u.toLowerCase()
  if (low === 'leaves' || low === 'loaves') return u.slice(0, -3) + 'f'
  if (low.endsWith('es') && PLURAL_ES.has(low.slice(0, -2))) return u.slice(0, -2)
  if (low.endsWith('s') && PLURAL_S.has(low.slice(0, -1))) return u.slice(0, -1)
  return u
}
