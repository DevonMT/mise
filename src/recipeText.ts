import type { Recipe, RecipeIngredient, RecipeMethod } from './db'
import { formatBuy, packCount } from './list'
import { kitchenNumber, unitWord } from './amount'
import { choiceText, otherChoice } from './choice'

export { kitchenNumber }

/**
 * A recipe as a text message.
 *
 * Plain text because the person on the other end may not have Mise, an
 * account, or anything but the Messages app. Scaled to whatever servings you
 * were looking at, since "I'm making this for 8" is usually why you are
 * sending it.
 */


function line(ing: RecipeIngredient, factor: number): string {
  // The other choice of an "or" line (#1084) rides at the end, scaled too.
  const alt = otherChoice(ing)
  return lineOnly(ing, factor) + (alt ? `, or ${choiceText(alt, factor)}` : '')
}

function lineOnly(ing: RecipeIngredient, factor: number): string {
  // "15 oz can" tells the person at the shelf which one; the count scales like
  // addRecipeToList's does, rounding up to whole packs.
  const pack = formatBuy({
    ...ing,
    buyCount: ing.buyCount != null ? packCount(ing.buyCount * factor) : undefined,
  })
  // "≈" when Mise filled the size in (#774), as on the recipe screen.
  const name = pack ? `${ing.displayName} (${ing.sizeEstimated ? '≈ ' : ''}${pack})` : ing.displayName
  if (ing.quantity == null) return `• ${name}`
  // A range reads as the recipe wrote it: "2 to 3 soup can" (#811).
  const lo = kitchenNumber(ing.quantity * factor)
  const q = ing.quantityMax != null ? `${lo} to ${kitchenNumber(ing.quantityMax * factor)}` : lo
  // "whole" is how the parser marks a countable thing; "3 whole eggs" reads
  // worse than "3 eggs".
  const unit = ing.unit && ing.unit !== 'whole' ? ` ${unitWord(ing.unit, (ing.quantityMax ?? ing.quantity) * factor)}` : ''
  // The same "≈" for an amount Mise estimated.
  return `• ${ing.amountEstimated ? '≈ ' : ''}${q}${unit} ${name}`
}

/** A recipe, or one method's view of it (methods.ts `recipeView`, #1029):
 *  the text then names the method and carries only its lines and steps. */
export function recipeText(recipe: Recipe & { method?: RecipeMethod }, factor = 1): string {
  const out: string[] = [recipe.title]
  if (recipe.method) out.push(`Method: ${recipe.method.name}`)
  if (recipe.servings) out.push(`Serves ${kitchenNumber(recipe.servings * factor)}`)

  const required = recipe.ingredients.filter((i) => !i.optional)
  const optional = recipe.ingredients.filter((i) => i.optional)
  out.push('', 'INGREDIENTS', ...required.map((i) => line(i, factor)))
  if (optional.length) out.push('', 'OPTIONAL', ...optional.map((i) => line(i, factor)))

  if (recipe.instructions?.trim()) out.push('', 'STEPS', recipe.instructions.trim())
  if (recipe.tips?.length) out.push('', 'TIPS', ...recipe.tips.map((t) => `• ${t}`))
  return out.join('\n')
}

/**
 * Open the phone's Messages app with `body` filled in and no recipient, so you
 * pick who. `sms:?&body=` is the spelling both Android and iOS accept.
 */
export function smsHref(body: string): string {
  return `sms:?&body=${encodeURIComponent(body)}`
}
