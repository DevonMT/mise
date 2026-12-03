import { db, canonicalize, type Section } from './db'
import { singularUnit } from './amount'
import { aisleFor, aisleIndex } from './aisleGuess'

/**
 * Paste a list with no model: split it, read an amount and unit off the front
 * of each line, and let the catalogue say what the rest of the app already
 * knows (the aisle, the name you use, the pack you refined, the usual unit).
 *
 * This is what Paste does when the AI is off for the account (Lite, a family
 * grant) or cannot be reached. It is plain code end to end, so it never makes a
 * request to /api/parse and costs nothing; the merge afterwards is addItem's.
 */

/** Units a line may open with. Plurals and abbreviations fold to one form so
 *  "3 cans" and "1 can" merge into one line. */
const UNIT_FORMS: Record<string, string> = {
  cup: 'cup', cups: 'cup', tbsp: 'tbsp', tbsps: 'tbsp', tsp: 'tsp', tsps: 'tsp',
  oz: 'oz', ounce: 'oz', ounces: 'oz', lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
  g: 'g', kg: 'kg', ml: 'ml', l: 'l', clove: 'clove', cloves: 'clove',
  can: 'can', cans: 'can', jar: 'jar', jars: 'jar', bottle: 'bottle', bottles: 'bottle',
  bag: 'bag', bags: 'bag', box: 'box', boxes: 'box', bunch: 'bunch', bunches: 'bunch',
  pkg: 'pkg', pkgs: 'pkg', package: 'pkg', packages: 'pkg', stick: 'stick', sticks: 'stick',
  dozen: 'dozen', slice: 'slice', slices: 'slice', quart: 'quart', quarts: 'quart',
  pint: 'pint', pints: 'pint', gal: 'gal', gallon: 'gal', gallons: 'gal', loaf: 'loaf', loaves: 'loaf',
}

const VULGAR: Record<string, number> = {
  '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3,
  '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8,
}
const VULGAR_CLASS = '[½¼¾⅓⅔⅛⅜⅝⅞]'

export interface PlainLine {
  displayName: string
  canonicalKey: string
  quantity?: number
  unit?: string
}

/** "1 1/2", "3/4", "2.5", "½", "1½", "2" to a number, or undefined. */
export function readNumber(s: string): number | undefined {
  const t = s.trim()
  if (VULGAR[t] != null) return VULGAR[t]
  // "1½" is how amount.ts writes a mixed number, so it has to read back.
  const glyph = t.match(new RegExp(String.raw`^(\d+)\s*(` + VULGAR_CLASS + ')$'))
  if (glyph) return Number(glyph[1]) + VULGAR[glyph[2]]
  const mixed = t.match(/^(\d+)\s+(\d+)\/(\d+)$/)
  if (mixed) return Number(mixed[3]) ? Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]) : undefined
  const frac = t.match(/^(\d+)\/(\d+)$/)
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : undefined
  const n = Number(t)
  return t && Number.isFinite(n) ? n : undefined
}

/** A number as people type it ("1 1/2", "3/4", "1½", "2.5", "½"). list.ts reads packs with it. */
export const NUM =
  String.raw`\d+\s+\d+\/\d+|\d+\/\d+|\d+\s*` + VULGAR_CLASS + String.raw`|\d+(?:\.\d+)?|` + VULGAR_CLASS
const LEAD = new RegExp(`^(${NUM})(\\s*)(.*)$`)
const RANGE = new RegExp(String.raw`^(${NUM})\s*(?:-|–|to\b)\s*(${NUM})\s*(.*)$`, 'i')

/**
 * The item sheet's Amount field (#1073): "2 lb", "1½ cups", "3", "to taste".
 * Same number reading as a pasted line, but everything after the number is
 * the unit, since nothing else goes in that field. A range ("2-3 lb") buys
 * for its top, like the Add to List review. Plurals fold back to the word
 * amount.ts pluralizes ("cups" → "cup"), then the paste's own short forms
 * ("lbs" → "lb"); a word neither knows is kept as typed. Text it can't read
 * ("2,5 lb", "-3") is null, so the sheet keeps what was there instead of
 * saving the leftovers as a unit.
 */
export function parseAmount(text: string): { quantity?: number; unit?: string } | null {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return {}
  const range = t.match(RANGE)
  const m = range ? null : t.match(LEAD)
  const quantity = range ? readNumber(range[2]) : m ? readNumber(m[1]) : undefined
  const rest = (range ? range[3] : quantity != null && m ? m[3] : t).trim()
  if (rest && !/^\p{L}/u.test(rest)) return null
  return { quantity, unit: rest ? foldUnit(rest) : undefined }
}

function foldUnit(word: string): string {
  const one = singularUnit(word)
  if (one !== word) return one
  // Only a plural short form folds ("lbs", "tbsps"): "package" stays "package", not "pkg".
  const low = word.toLowerCase().replace(/\.$/, '')
  return low.endsWith('s') && UNIT_FORMS[low] ? UNIT_FORMS[low] : word
}

/** Split pasted text into entries: one per line, and also at " / ", ";" and ",". A thousands comma (1,000) is dropped, not split. */
export function splitEntries(text: string): string[] {
  return text
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .split(/[\r\n;,]+|\s\/\s/)
    .map((s) => s.replace(/^\s*(?:[-*•–]|\d+[.)]|\[[ xX]?\])\s+/, '').trim())
    .filter(Boolean)
}

/** One entry to name, amount, unit. No amount is fine ("milk"). */
export function parseEntry(entry: string): PlainLine | null {
  let name = entry.trim()
  let quantity: number | undefined
  let unit: string | undefined
  const m = name.match(LEAD)
  if (m) {
    const rest = m[3]
    const first = rest.split(/\s+/)[0]?.toLowerCase().replace(/\.$/, '') ?? ''
    // "2lb beef" has no space, so only a real unit may follow a bare number;
    // otherwise "7up" would become 7 of "up".
    if (m[2] || UNIT_FORMS[first]) {
      quantity = readNumber(m[1])
      name = rest
      if (UNIT_FORMS[first] && rest.split(/\s+/).length > 1) {
        unit = UNIT_FORMS[first]
        name = rest.replace(/^\S+\s+/, '')
      }
      name = name.replace(/^of\s+/i, '')
    }
  }
  name = name.replace(/\s+/g, ' ').trim()
  if (!name) return null
  return { displayName: name, canonicalKey: canonicalize(name), quantity, unit }
}

export interface PlainRow extends PlainLine {
  section: Section
  buyCount?: number
  sizeAmount?: number
  sizeUnit?: string
  packaging?: string
}

/**
 * Parse pasted text and fill each line from the catalogue: the aisle and name
 * you used last time, the unit when you typed none, and the pack Refine chose.
 * With no aisle of yours for it, the local guess files it (#1047, aisleGuess.ts).
 * Reads only; nothing is written until the rows are added.
 */
export async function planPlainPaste(text: string): Promise<PlainRow[]> {
  const rows: PlainRow[] = []
  const index = aisleIndex(await db.catalog.toArray())
  for (const entry of splitEntries(text)) {
    const line = parseEntry(entry)
    if (!line) continue
    const cat = await db.catalog.where('canonicalKey').equals(line.canonicalKey).first()
    rows.push({
      ...line,
      displayName: cat?.displayName ?? line.displayName,
      unit: line.unit ?? cat?.unit,
      section: aisleFor(index, line),
      buyCount: cat?.buyCount,
      sizeAmount: cat?.sizeAmount,
      sizeUnit: cat?.sizeUnit,
      packaging: cat?.packaging,
    })
  }
  return rows
}
