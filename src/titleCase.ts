import type { ListKind } from './db'

/**
 * Title Case (AP) for recipe titles and item names as they are SHOWN (#815).
 *
 * Display only. Stored names, edit fields, exports, share links and anything
 * synced keep what was typed, so never pass the result back into a write.
 *
 * It only ever capitalizes a word typed all in lowercase. A word with a capital
 * or a digit anywhere (iPhone, BBQ, 7UP, 14-oz) is left exactly as typed, and
 * so are units, "w/", and web addresses.
 */

// Articles, and conjunctions and prepositions of three letters or fewer.
const SMALL = new Set('a an the and but or nor so yet for at by in of off on out to up via as per vs n'.split(' '))
const UNITS = new Set('oz ozs fl lb lbs g kg kgs mg ml mls l cl dl tsp tsps tbsp tbsps tbs qt qts pt pts gal gals ct pk pks pkg pkgs doz cm mm ft yd yds sq'.split(' '))
// Units only straight after a number: "2 cups rice", but "cup noodles".
const COUNTED_UNITS = new Set(
  'c t x in cup cups teaspoon teaspoons tablespoon tablespoons ounce ounces pound pounds gram grams liter liters quart quarts pint pints gallon gallons inch inches'.split(' '),
)

const AMOUNT = /[\d½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]$/
const TYPED = /[\p{Lu}\p{Lt}\p{N}]/u
const ADDRESS = /@|:\/\/|\p{L}\.\p{L}/u

const capital = (s: string) => s.replace(/\p{L}/u, (c) => c.toUpperCase())
const letters = (s: string) => s.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')

/** One word with no spaces. `edge`: first or last, so a small word is capitalized too. */
function word(token: string, edge: boolean, counted: boolean): string {
  if (TYPED.test(token) || ADDRESS.test(token) || /^\(?w\//.test(token)) return token
  const core = letters(token)
  if (UNITS.has(core) || (counted && COUNTED_UNITS.has(core))) return token
  // "salt/pepper" is two words; "and/or" stays small.
  return token
    .split('/')
    .map((side) => {
      // Every part of a hyphenated word, small ones included.
      if (/[-‐‑]/.test(side)) return side.split(/([-‐‑])/).map(capital).join('')
      return !edge && SMALL.has(letters(side)) ? side : capital(side)
    })
    .join('/')
}

export function titleCase(text: string): string {
  // A shared link's names are someone else's data: hand back anything odd.
  if (typeof text !== 'string') return text
  const parts = text.split(/(\s+)/)
  const at = parts.flatMap((p, i) => (/[\p{L}\p{N}]/u.test(p) ? [i] : []))
  let before = ''
  for (const i of at) {
    const token = parts[i]
    const edge = i === at[0] || i === at[at.length - 1] || /:["'”’)]*$/.test(before)
    parts[i] = word(token, edge, AMOUNT.test(before))
    before = token
  }
  return parts.join('')
}

/** A list row's name as shown. A task or a routine entry is a sentence about
 *  something to do rather than an item's name, so it stays as typed. */
export function itemName(name: string, kind?: ListKind): string {
  return kind === 'tasks' || kind === 'routine' ? name : titleCase(name)
}
