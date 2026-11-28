import type { Recipe } from './db'
import { recipeAmount } from './buy'
import { recipeView } from './methods'
import { postJson } from './parse'

/**
 * Ask about a Cook Mode step (#1003). What the model sees is exactly what is
 * on the cook's screen: the recipe as the chosen method sees it, the amounts
 * at the servings being made, which optional lines are in or out, the steps
 * and the one they are on. Nothing about the person (no store, area, lists or
 * name) goes with it.
 */
export interface AskContext {
  title: string
  method?: string
  /** The servings being made, when the recipe states a yield. */
  servings?: number
  /** The scale the amounts are at, 1 for the recipe as written. */
  scale: number
  ingredients: Array<{ text: string; optional?: 'included' | 'left out' }>
  steps: string[]
  /** The step on screen, 1-based; 0 while gathering. */
  step: number
  tips?: string[]
}

/**
 * `steps` are the ones Cook Mode shows (its own split), so the step number the
 * model reads is the step on screen.
 */
export function askContext(
  recipe: Recipe,
  methodId: string | undefined,
  factor: number,
  includeOptional: Set<number>,
  steps: string[],
  step: number,
): AskContext {
  const view = recipeView(recipe, methodId)
  const ingredients = view.ingredients.map((ing, i) => {
    const amt = ing.quantity != null ? recipeAmount(ing, factor) : ''
    const text = `${ing.amountEstimated && amt ? '≈ ' : ''}${amt} ${ing.displayName}`.trim()
    return ing.optional ? { text, optional: includeOptional.has(i) ? ('included' as const) : ('left out' as const) } : { text }
  })
  return {
    title: recipe.title,
    ...(view.method ? { method: view.method.name } : {}),
    ...(recipe.servings ? { servings: Math.round(recipe.servings * factor * 100) / 100 } : {}),
    scale: Math.round(factor * 1000) / 1000,
    ingredients,
    steps,
    step: Math.max(0, Math.min(step, steps.length)),
    ...(view.tips?.length ? { tips: view.tips } : {}),
  }
}

/** Sends the question with its recipe; the answer, or an Error with a sentence for the phone. */
export async function askAboutStep(context: AskContext, question: string, signal?: AbortSignal): Promise<string> {
  const data = await postJson<{ answer?: unknown }>('/api/ask', { question, recipe: context }, 'Getting an answer', {
    signal,
    unreachable: "Can't reach Mise to ask. Check your connection and try again.",
  })
  const answer = typeof data.answer === 'string' ? data.answer.trim() : ''
  if (!answer) throw new Error("Mise didn't get an answer. Try asking again.")
  return answer
}
