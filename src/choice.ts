import { canonicalize, type RecipeChoice, type RecipeIngredient, type Section } from './db'
import { SECTION_META } from './sections'
import { kitchenNumber, unitWord } from './amount'

/**
 * "Or" lines (#1084): one ingredient line with two choices, "½ cup chopped
 * onion or 1½ tsp onion powder".
 *
 * The line's own fields are always the choice you picked, and `or` holds the
 * other one. Picking the other swaps them, and the recipe is saved, so the pick
 * stays (on every device) until you switch back. Nothing downstream needs to
 * know: the list, the pantry skip, Cook Mode, Ask and an older build all read
 * the line as it is, which is the pick.
 */

/** The other choice, or undefined when the line has none (or a malformed one
 *  from some other build: anything without a name is not a choice). */
export function otherChoice(line: RecipeIngredient): RecipeChoice | undefined {
  const o = line.or
  if (!o || typeof o !== 'object' || typeof o.displayName !== 'string' || !o.displayName.trim()) return undefined
  // The words are built from these on every render: a wrong type would throw.
  if (o.unit != null && typeof o.unit !== 'string') return undefined
  if (o.quantity != null && !Number.isFinite(o.quantity)) return undefined
  if (o.quantityMax != null && !Number.isFinite(o.quantityMax)) return undefined
  return o
}

/**
 * The line with its two choices swapped: the other one becomes the line, the
 * one it was becomes `or`. Line-level fields (`optional`) stay with the line,
 * because they describe its place in the recipe, not either ingredient.
 * A line with no other choice comes back unchanged.
 */
export function swapChoice(line: RecipeIngredient): RecipeIngredient {
  const alt = otherChoice(line)
  if (!alt) return line
  // Each side is whole on its own: spreading one over the other would carry
  // a field only the old pick had (a 3 lb bag of onions) onto the new one.
  const { or: _or, optional, ...picked } = line
  const { or: _x, optional: _y, ...next } = alt as RecipeIngredient
  return { ...next, ...(optional ? { optional } : {}), or: picked }
}

/** A choice as words, scaled: "½ cup onion, finely chopped", "2 large eggs". */
export function choiceText(c: RecipeChoice, factor = 1): string {
  if (c.quantity == null) return c.displayName
  const lo = kitchenNumber(c.quantity * factor)
  const q = c.quantityMax != null ? `${lo} to ${kitchenNumber(c.quantityMax * factor)}` : lo
  const unit = c.unit && c.unit !== 'whole' ? ` ${unitWord(c.unit, (c.quantityMax ?? c.quantity) * factor)}` : ''
  return `${q}${unit} ${c.displayName}`
}

/** The parser's flat swap fields (#1085), as /api/parse sends them. */
export interface ParsedSwap {
  displayName: string
  section: Section
  orName?: string | null
  orCanonicalKey?: string | null
  orQuantity?: number | null
  orUnit?: string | null
  orSection?: string | null
}

/**
 * A parsed line's second choice as a recipe line's `or`, or undefined when
 * there is none. The reply is the model's, so it is read defensively: no name,
 * or the same name as the line, is no swap; a bad amount is dropped; an aisle
 * outside the list takes the line's own.
 */
export function parsedChoice(i: ParsedSwap): RecipeChoice | undefined {
  const name = typeof i.orName === 'string' ? i.orName.trim() : ''
  if (!name || name.toLowerCase() === i.displayName.trim().toLowerCase()) return undefined
  const q = typeof i.orQuantity === 'number' && Number.isFinite(i.orQuantity) && i.orQuantity > 0 ? i.orQuantity : undefined
  const unit = typeof i.orUnit === 'string' && i.orUnit.trim() ? i.orUnit.trim() : undefined
  const key = typeof i.orCanonicalKey === 'string' && i.orCanonicalKey.trim() ? i.orCanonicalKey.trim() : canonicalize(name)
  const section = typeof i.orSection === 'string' && Object.hasOwn(SECTION_META, i.orSection) ? (i.orSection as Section) : i.section
  return { displayName: name, canonicalKey: key, ...(q != null ? { quantity: q } : {}), ...(unit ? { unit } : {}), section }
}
