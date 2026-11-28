import type { Recipe, RecipeIngredient, RecipeMethod } from './db'
import { kitchenNumber } from './recipeText'

/**
 * Recipe methods (#1029): one dish, several ways to cook it.
 *
 * The stored shape is in db.ts (`Recipe.methods`). The rule everything here
 * keeps: the recipe's own `ingredients` are SHARED, every method cooks with
 * them plus its own, so a recipe with no methods is simply a recipe whose
 * shared list is all of it. Screens never read `methods` directly; they take a
 * `recipeView` for one method, which looks like a plain recipe (shared lines
 * first, then the method's), and write lines back through `withViewLines` or,
 * for a pass over every line (Standardize, Match My Names), `withAllLines`.
 */

/** One stored entry as a method, or null when it can't be one (no id or no
 *  line list). Text fields of the wrong type are dropped, a missing name gets
 *  a number, so no screen ever meets a non-string where it expects text. */
function asMethod(m: unknown, n: number, id?: string): RecipeMethod | null {
  if (!m || typeof m !== 'object') return null
  const x = m as Partial<Record<keyof RecipeMethod, unknown>>
  if (typeof x.id !== 'string' || !Array.isArray(x.ingredients)) return null
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined)
  const tips = Array.isArray(x.tips) ? x.tips.filter((t): t is string => typeof t === 'string') : undefined
  return {
    id: id ?? x.id,
    name: text(x.name)?.trim() || `Method ${n + 1}`,
    ...(text(x.pros) ? { pros: text(x.pros) } : {}),
    ...(text(x.cons) ? { cons: text(x.cons) } : {}),
    ingredients: x.ingredients as RecipeIngredient[],
    ...(text(x.instructions) ? { instructions: text(x.instructions) } : {}),
    ...(tips?.length ? { tips } : {}),
  }
}

/** The methods a recipe really has. Defensive: a row from sync is whatever
 *  some build wrote, so anything that is not a method is ignored. Matched
 *  back to the stored entries by `id`, never by object identity. */
export function methodsOf(r: Pick<Recipe, 'methods'>): RecipeMethod[] {
  if (!Array.isArray(r.methods)) return []
  const ids = methodIds(r.methods)
  return r.methods.map((m, n) => asMethod(m, n, ids[n] ?? undefined)).filter((m): m is RecipeMethod => m !== null)
}

/**
 * The id each stored entry answers to, by position: its own, or, for a second
 * entry with an id already taken, that id plus its position. Never random, so
 * every read agrees, and the write-backs store it, so a duplicate (two devices
 * that minted the same id, a hand edit) is mended on the next line write
 * instead of one edit landing in both methods. Null for an entry that is not a
 * method.
 */
function methodIds(raw: unknown[]): Array<string | null> {
  const seen = new Set<string>()
  return raw.map((m, n) => {
    if (!asMethod(m, n)) return null
    let id = (m as RecipeMethod).id
    for (let k = n; seen.has(id); k++) id = `${(m as RecipeMethod).id}-${k}`
    seen.add(id)
    return id
  })
}

/** A line write-back's fields, with the text copy for older builds redone
 *  from the methods as they now are (it lists each method's own lines). */
function withText(
  p: Pick<Recipe, 'ingredients'> & Partial<Pick<Recipe, 'methods'>>,
): Pick<Recipe, 'ingredients'> & Partial<Pick<Recipe, 'methods' | 'instructions'>> {
  const ms = methodsOf(p)
  return ms.length >= 2 ? { ...p, instructions: methodsText(ms) } : p
}

/** Two or more: the recipe shows a method picker. One is treated as none. */
export const hasMethods = (r: Pick<Recipe, 'methods'>) => methodsOf(r).length >= 2

/** A recipe as one method sees it. A plain recipe is its own view. */
export type RecipeView = Recipe & {
  /** The method this view cooks, when the recipe has methods. */
  method?: RecipeMethod
  /** How many of `ingredients` are the recipe's shared lines (they come first). */
  sharedCount: number
}

/** The method `id` names, or the first. Undefined for a plain recipe. */
export function pickMethod(r: Pick<Recipe, 'methods'>, id?: string | null): RecipeMethod | undefined {
  const ms = methodsOf(r)
  if (ms.length < 2) return undefined
  return ms.find((m) => m.id === id) ?? ms[0]
}

export function recipeView(r: Recipe, id?: string | null): RecipeView {
  const m = pickMethod(r, id)
  if (!m) return { ...r, sharedCount: r.ingredients.length }
  const tips = [...(r.tips ?? []), ...(m.tips ?? [])]
  return {
    ...r,
    method: m,
    sharedCount: r.ingredients.length,
    ingredients: [...r.ingredients, ...m.ingredients],
    instructions: m.instructions,
    tips: tips.length ? tips : undefined,
  }
}

/** Every line the recipe holds: shared, then each method's in order. */
export function allLines(r: Recipe): RecipeIngredient[] {
  return [...r.ingredients, ...methodsOf(r).flatMap((m) => m.ingredients)]
}

/**
 * `allLines` edited one for one, back into the recipe's shape. Null when the
 * count no longer matches (the recipe changed underneath), so a caller never
 * files a line under the wrong method.
 */
export function withAllLines(
  r: Recipe,
  lines: RecipeIngredient[],
): Pick<Recipe, 'ingredients'> & Partial<Pick<Recipe, 'methods' | 'instructions'>> | null {
  if (lines.length !== allLines(r).length) return null
  let at = r.ingredients.length
  const out: Pick<Recipe, 'ingredients'> & Partial<Pick<Recipe, 'methods'>> = {
    ingredients: lines.slice(0, at),
  }
  if (!Array.isArray(r.methods)) return out
  // Untouched entries (anything methodsOf skipped) are kept as they were.
  const ids = methodIds(r.methods)
  out.methods = r.methods.map((m, n) => {
    if (ids[n] == null) return m
    const own = lines.slice(at, at + m.ingredients.length)
    at += m.ingredients.length
    return { ...m, id: ids[n]!, ingredients: own }
  })
  return withText(out)
}

/** A view's lines (shared, then that method's), edited one for one, back into
 *  the recipe. Null when the recipe no longer lines up with the view. */
export function withViewLines(
  r: Recipe,
  methodId: string | undefined,
  lines: RecipeIngredient[],
): Pick<Recipe, 'ingredients'> & Partial<Pick<Recipe, 'methods' | 'instructions'>> | null {
  const m = methodId ? methodsOf(r).find((x) => x.id === methodId) : undefined
  if (methodId && !m) return null
  const shared = r.ingredients.length
  if (lines.length !== shared + (m?.ingredients.length ?? 0)) return null
  if (!m) return { ingredients: lines }
  const ids = methodIds(r.methods!)
  return withText({
    ingredients: lines.slice(0, shared),
    methods: r.methods!.map((x, n) =>
      ids[n] === m.id ? { ...x, id: m.id, ingredients: lines.slice(shared) } : ids[n] != null ? { ...x, id: ids[n]! } : x,
    ),
  })
}

function lineText(i: RecipeIngredient): string {
  if (i.quantity == null) return i.displayName
  const lo = kitchenNumber(i.quantity)
  const q = i.quantityMax != null ? `${lo} to ${kitchenNumber(i.quantityMax)}` : lo
  const unit = i.unit && i.unit !== 'whole' ? ` ${i.unit}` : ''
  return `${q}${unit} ${i.displayName}`
}

/**
 * Every method as one block of text, for `Recipe.instructions` while methods
 * exist. Only a build or a share-link reader from before methods reads it, so
 * it carries what that build cannot otherwise see: each method's name, pros,
 * cons and own ingredients, then its steps.
 */
export function methodsText(methods: RecipeMethod[]): string {
  return methods
    .map((m) => {
      const out = [m.name]
      if (m.pros?.trim()) out.push(`Pros: ${m.pros.trim()}`)
      if (m.cons?.trim()) out.push(`Cons: ${m.cons.trim()}`)
      if (m.ingredients.length) out.push(`Also uses: ${m.ingredients.map(lineText).join(', ')}`)
      if (m.instructions?.trim()) out.push(m.instructions.trim())
      for (const t of m.tips ?? []) out.push(`Tip: ${t}`)
      return out.join('\n')
    })
    .join('\n\n')
}

/** What an editor hands over to save: the shared parts and the methods. */
export interface MethodsDraft {
  ingredients: RecipeIngredient[]
  /** Steps for a recipe without methods. Ignored while there are two or more. */
  instructions?: string
  tips?: string[]
  methods: RecipeMethod[]
}

/**
 * The fields to write, so every save lands in one of two shapes: no methods,
 * or two or more with `instructions` as their text. A single method folds back
 * into a plain recipe (its lines after the shared ones, its steps, its tips
 * after the shared ones); its name, pros and cons go, since a recipe with one
 * way to cook it has nothing to choose between.
 *
 * `methods` is always in the result, `undefined` when there are none, so a
 * Dexie `update` clears a list that was there before.
 */
export function settleMethods(d: MethodsDraft): Pick<Recipe, 'ingredients' | 'instructions' | 'tips' | 'methods'> {
  const clean = (t?: string[]) => {
    const out = (t ?? []).map((x) => x.trim()).filter(Boolean)
    return out.length ? out : undefined
  }
  // A method with nothing in it (a blank second one left after Split Into
  // Methods) is not kept as an empty "Method 2".
  const blank = (m: RecipeMethod) =>
    !(m.name.trim() || m.pros?.trim() || m.cons?.trim() || m.ingredients.length ||
      m.instructions?.trim() || (m.tips ?? []).some((t) => t.trim()))
  // ...but never so that dropping it folds a method that has a name, pros or
  // cons: the editor's one-method note counts the draft, so that fold would
  // lose them with no warning. Kept as typed then (a blank one is "Method N").
  const dropped = d.methods.filter((m) => !blank(m))
  const lone = dropped.length === 1 ? dropped[0] : null
  const wouldFold = dropped.length < 2 && d.methods.length >= 2 &&
    !!lone && !!(lone.name.trim() || lone.pros?.trim() || lone.cons?.trim())
  const kept = wouldFold ? d.methods : dropped
  const methods = kept.map((m, n) => ({
    id: m.id,
    name: m.name.trim() || `Method ${n + 1}`,
    ...(m.pros?.trim() ? { pros: m.pros.trim() } : {}),
    ...(m.cons?.trim() ? { cons: m.cons.trim() } : {}),
    ingredients: m.ingredients,
    ...(m.instructions?.trim() ? { instructions: m.instructions.trim() } : {}),
    ...(clean(m.tips) ? { tips: clean(m.tips) } : {}),
  }))
  if (methods.length >= 2) {
    return {
      ingredients: d.ingredients,
      instructions: methodsText(methods),
      tips: clean(d.tips),
      methods,
    }
  }
  const only = methods[0]
  return {
    ingredients: [...d.ingredients, ...(only?.ingredients ?? [])],
    instructions: (only ? only.instructions : d.instructions?.trim()) || undefined,
    tips: clean([...(d.tips ?? []), ...(only?.tips ?? [])]),
    methods: undefined,
  }
}

/** A fresh method id: short, random, unique within a recipe. */
export function newMethodId(): string {
  return Math.random().toString(36).slice(2, 10)
}

/* The method last picked for a recipe, per device: a convenience, so the
   bacon opens on the way it is usually made. Not synced on purpose. */
const pickKey = (r: Pick<Recipe, 'uid' | 'id'>) => `mise.method.${r.uid ?? r.id ?? ''}`

export function rememberedMethod(r: Pick<Recipe, 'uid' | 'id'>): string | null {
  try {
    return localStorage.getItem(pickKey(r))
  } catch {
    return null
  }
}

export function rememberMethod(r: Pick<Recipe, 'uid' | 'id'>, id: string): void {
  try {
    localStorage.setItem(pickKey(r), id)
  } catch {
    /* Private mode or storage blocked: the pick just isn't remembered. */
  }
}

/**
 * New steps for one method (or a plain recipe, `methodId` undefined), back
 * into the recipe as a partial update (#1002): only that method's steps
 * change, and the text copy for older builds is redone. Null when the method
 * is gone, so a split is never filed under another method.
 */
export function withSteps(
  r: Recipe,
  methodId: string | undefined,
  instructions: string,
): Partial<Pick<Recipe, 'methods' | 'instructions'>> | null {
  const text = instructions.trim() || undefined
  if (!methodId) return hasMethods(r) ? null : { instructions: text }
  if (!methodsOf(r).some((m) => m.id === methodId) || !Array.isArray(r.methods)) return null
  const ids = methodIds(r.methods)
  const methods = r.methods.map((x, n) => {
    if (ids[n] == null) return x
    const own = ids[n] === methodId ? { instructions: text } : {}
    return { ...x, id: ids[n]!, ...own }
  })
  return { methods, instructions: methodsText(methodsOf({ methods })) }
}

/** The steps a recipe view cooks: the method's, or the plain recipe's. */
export function stepsOf(r: Recipe, methodId: string | undefined): string | undefined {
  return methodId ? methodsOf(r).find((m) => m.id === methodId)?.instructions : hasMethods(r) ? undefined : r.instructions
}
