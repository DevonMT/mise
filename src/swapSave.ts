import { db, type RecipeIngredient } from './db'
import { recipeView, withViewLines } from './methods'
import { otherChoice, swapChoice } from './choice'

/**
 * Picks the other choice of an "or" line (#1084) and saves the recipe, so the
 * pick stays until switched back, on every device, and the list and Cook Mode
 * use it. One place for the recipe screen, Cook Mode and anything else that
 * shows the swap (#1086).
 *
 * Written into the recipe as it is now, and only if line `i` of that method's
 * view is still the line that was tapped (`was`): a sync that moved or renamed
 * lines in between makes the tap a no-op, never a swap of some other line.
 * Returns whether it saved.
 */
export async function switchChoiceIn(
  recipeId: number,
  methodId: string | undefined,
  i: number,
  was: RecipeIngredient,
): Promise<boolean> {
  let saved = false
  await db.transaction('rw', db.recipes, async () => {
    const now = await db.recipes.get(recipeId)
    if (!now) return
    const lines = recipeView(now, methodId).ingredients
    const at = lines[i]
    const alt = at && otherChoice(at)
    // No swap on the line: nothing to switch, and no write (a write restamps the row).
    if (!at || !alt || at.displayName !== was.displayName || alt.displayName !== otherChoice(was)?.displayName) return
    const patch = withViewLines(now, methodId, lines.map((l, j) => (j === i ? swapChoice(l) : l)))
    if (!patch) return
    await db.recipes.update(recipeId, patch)
    saved = true
  })
  return saved
}
