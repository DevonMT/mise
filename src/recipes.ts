import { db, canonicalize, newUid, type Recipe, type Item, type RecipeIngredient, type RecipeMethod } from './db'
import { addItem, fallsOn, startOfDay, type NewItem } from './list'
import { buyLine, type BuyPlan } from './buy'
import { getInStockKeys } from './lists'
import { getStapleKeys, isStaple, standardizeLines, type ParseResult } from './parse'
import { changedCount, fillFromTable, filledCount, listAmount, mergeEstimate, openGaps } from './packSizes'
import { learnSizes, refreshLearnedSizes } from './learnedSizes'
import { allLines, methodsOf, recipeView, rememberedMethod, settleMethods, withAllLines } from './methods'
import { sharedText, sharedTips, type SharePayload } from './share'
import { keepingStamps } from './sync'
import { parsedChoice } from './choice'
import { aisleFiler } from './catalog'
import { titleCase } from './titleCase'

const KNOWN_UNITS = new Set([
  'cup', 'cups', 'tbsp', 'tsp', 'oz', 'lb', 'lbs', 'g', 'kg', 'ml', 'l',
  'clove', 'cloves', 'can', 'cans', 'bunch', 'pkg', 'stick', 'sticks',
  'whole', 'dozen', 'pinch', 'slice', 'slices', 'quart', 'pint', 'gal',
])

/** Best-effort local parse of manually-typed ingredient lines (no AI). */
export function parseManualIngredients(text: string): Recipe['ingredients'] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      let quantity: number | undefined
      let unit: string | undefined
      let name = line
      const m = line.match(/^(\d+(?:\.\d+)?|\d+\/\d+)\s+(.*)$/)
      if (m) {
        quantity = m[1].includes('/')
          ? Number(m[1].split('/')[0]) / Number(m[1].split('/')[1])
          : Number(m[1])
        let rest = m[2]
        const words = rest.split(/\s+/)
        if (words.length > 1 && KNOWN_UNITS.has(words[0].toLowerCase())) {
          unit = words[0]
          rest = words.slice(1).join(' ')
        }
        name = rest
      }
      return {
        displayName: name,
        canonicalKey: canonicalize(name),
        quantity: quantity != null && Number.isFinite(quantity) ? quantity : undefined,
        unit,
        section: 'other' as const,
      }
    })
}

/** Text as a reader sees it: spacing and case don't make two recipes differ. */
const words = (t: unknown) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim().toLowerCase() : '')

/** A line as the cook reads it: name, amount, unit, optional, and the swap.
 *  Pack sizes, aisles, keys and estimate flags are left out: Mise fills those
 *  in by itself (Standardize on open), so they never make a copy "changed". */
function lineWords(l: Partial<RecipeIngredient> | undefined): unknown {
  if (!l || typeof l !== 'object') return null
  return [
    words(l.displayName),
    l.quantity ?? null,
    l.quantityMax ?? null,
    words(l.unit),
    Boolean(l.optional),
    l.or ? lineWords(l.or) : null,
  ]
}

const listWords = (ls: unknown) => (Array.isArray(ls) ? ls.map(lineWords) : [])
const tipWords = (ts: unknown) => (Array.isArray(ts) ? ts.map(words).filter(Boolean) : [])

/** What a cook would call the same recipe. With methods, `instructions` is
 *  only a text copy of them (#1029), so the methods are compared instead. */
function recipeWords(r: Omit<Recipe, 'id'>): string {
  const methods = methodsOf(r)
  return JSON.stringify({
    servings: Number(r.servings) || 0,
    lines: listWords(r.ingredients),
    tips: tipWords(r.tips),
    steps: methods.length >= 2 ? '' : words(r.instructions),
    methods:
      methods.length >= 2
        ? methods.map((m) => [words(m.name), words(m.pros), words(m.cons), listWords(m.ingredients), words(m.instructions), tipWords(m.tips)])
        : [],
  })
}

/** A saved recipe with the title a new one is about to take (#1115). */
export interface SameTitle {
  id: number
  title: string
  /** The saved one reads the same as the new one: saving again adds nothing. */
  unchanged: boolean
}

/** A title without a trailing copy number: "Banana Bread (2)" is "Banana Bread". */
const baseTitle = (title: string) => title.trim().replace(/\s+\(\d+\)$/, '') || title.trim()

/** Saved recipes whose title starts with the same first word, the narrowest
 *  index query that still finds "Banana  bread" for "banana bread". */
const sameFirstWord = (title: string) =>
  db.recipes.where('title').startsWithIgnoreCase(title.trim().split(/\s+/)[0] ?? '')

/**
 * The saved recipe a new one would collide with by title (case and spacing
 * ignored), or null. When it collides, an unchanged copy under that title or
 * one of its numbered copies ("Banana Bread (2)", from an earlier Keep Both)
 * answers first, so a link opened twice never asks or adds again; otherwise
 * the oldest recipe of that title.
 */
export async function sameTitleRecipe(recipe: Omit<Recipe, 'id'>): Promise<SameTitle | null> {
  const title = words(recipe.title)
  if (!title) return null
  const base = words(baseTitle(recipe.title))
  const family = (await sameFirstWord(recipe.title).toArray()).filter((r) => {
    const t = words(r.title)
    return r.id != null && (t === base || (t.startsWith(base) && /^ \(\d+\)$/.test(t.slice(base.length))))
  })
  const same = family.filter((r) => words(r.title) === title)
  if (!same.length) return null
  const mine = recipeWords(recipe)
  const twin = same.find((r) => recipeWords(r) === mine) ?? family.find((r) => recipeWords(r) === mine)
  const hit = twin ?? same[0]
  return { id: hit.id!, title: hit.title, unchanged: Boolean(twin) }
}

/** "Banana Bread (2)", or the next number no saved recipe has yet. A title
 *  that already ends in a number counts on from its base ("(2)" makes "(3)"). */
export async function freeTitle(title: string): Promise<string> {
  const base = baseTitle(title)
  const taken = new Set(
    (await sameFirstWord(base).keys()).map((k) => words(k)),
  )
  for (let n = 2; ; n++) {
    const next = `${base} (${n})`
    if (!taken.has(words(next))) return next
  }
}

/** The answer to "You already have it": replace that recipe (by id), or keep
 *  both. With no answer, a save never replaces anything. */
export type SameTitleChoice = { replace: number } | 'keep-both'

export interface SavedRecipe {
  id: number
  title: string
  /** added: a new row; replaced: the chosen row, rewritten whole; same: an
   *  unchanged copy was already saved, so nothing was written. */
  how: 'added' | 'replaced' | 'same'
}

/**
 * Save a recipe from a link or a parse (#1115). Replace only when the cook
 * chose it, and only the recipe they were asked about; it keeps that row's
 * uid, so sync sends it as an edit stamped past the server's copy. Otherwise a
 * same-title recipe is never touched: an unchanged copy writes nothing, and a
 * changed one is added beside it under a free "(n)" title, as a new row with
 * its own uid. Checked again inside the write, so a sync landing between the
 * question and the tap can't turn Keep Both into an overwrite.
 */
export async function saveRecipe(recipe: Omit<Recipe, 'id'>, choice?: SameTitleChoice): Promise<SavedRecipe> {
  // A fresh row: never another recipe's sync identity or stamp.
  const { uid: _uid, updatedAt: _stamp, ...body } = recipe as Recipe
  return db.transaction('rw', db.recipes, async () => {
    if (choice && choice !== 'keep-both' && (await db.recipes.get(choice.replace))) {
      // Whole: an old field the new recipe lacks goes too, methods included.
      await db.recipes.update(choice.replace, {
        instructions: undefined,
        tips: undefined,
        source: undefined,
        methods: undefined,
        ...body,
      })
      return { id: choice.replace, title: body.title, how: 'replaced' as const }
    }
    const same = await sameTitleRecipe(body)
    if (same?.unchanged) return { id: same.id, title: same.title, how: 'same' as const }
    const title = same ? await freeTitle(body.title) : body.title
    const id = await db.recipes.add({ ...body, title } as Recipe)
    return { id, title, how: 'added' as const }
  })
}

/** A parse result as a recipe to save, or null when it isn't one. */
export function recipeFromParse(result: ParseResult): Omit<Recipe, 'id'> | null {
  if (result.sourceType !== 'recipe' || !result.recipeTitle) return null
  const tips = (result.tips ?? []).map((t) => t.trim()).filter(Boolean)
  return {
    title: result.recipeTitle.trim(),
    servings: result.servings ?? 0,
    ingredients: result.items.map((i) => ({
      displayName: i.displayName,
      canonicalKey: i.canonicalKey,
      quantity: i.quantity ?? undefined,
      unit: i.unit ?? undefined,
      buyCount: i.buyCount ?? undefined,
      sizeAmount: i.sizeAmount ?? undefined,
      sizeUnit: i.sizeUnit ?? undefined,
      packaging: i.packaging ?? undefined,
      sizeEstimated: i.sizeEstimated || undefined,
      amountEstimated: i.amountEstimated || undefined,
      estimateAsked: i.estimateAsked || undefined,
      section: i.section,
      optional: i.optional || undefined,
      // A range keeps its top only when it is one (#811).
      quantityMax:
        i.quantityMax != null && i.quantity != null && i.quantityMax > i.quantity ? i.quantityMax : undefined,
      // The other choice of a swap line (#1085); the first is the pick.
      or: parsedChoice(i),
    })),
    instructions: result.instructions ?? undefined,
    tips: tips.length ? tips : undefined,
    source: undefined,
    createdAt: Date.now(),
    // A parse is one method. Replacing a recipe that had methods drops them:
    // update() deletes this undefined key (#1029), and the cook chose Replace.
    methods: undefined,
  }
}

/** A shared recipe as it would be saved: the lines and methods already read
 *  from the link, so the preview, its count and the save all use the same. */
export function recipeFromLink(
  payload: Extract<SharePayload, { t: 'recipe' }>,
  ingredients: RecipeIngredient[],
  methods: RecipeMethod[] | undefined,
): Omit<Recipe, 'id'> {
  return {
    title: payload.title.trim(),
    servings: payload.servings,
    // Text from somebody's link: a wrong type is dropped, never trusted.
    // Methods ride along when the link has them (#1029); settled, so the text
    // copy in `instructions` is this build's, not the link's.
    ...(methods
      ? settleMethods({ ingredients, tips: sharedTips(payload.tips), methods })
      : {
          ingredients,
          instructions: sharedText(payload.instructions),
          tips: sharedTips(payload.tips),
          methods: undefined,
        }),
    createdAt: Date.now(),
  }
}

/**
 * Save a recipe from a parse result, if it looks like a recipe. A same-title
 * recipe is replaced only when `choice` says so (#1115): see `saveRecipe`.
 * Returns the recipe id, or null if it wasn't a recipe.
 */
export async function saveRecipeFromParse(result: ParseResult, choice?: SameTitleChoice): Promise<number | null> {
  const recipe = recipeFromParse(result)
  if (!recipe) return null
  const { id } = await saveRecipe(recipe, choice)
  // The sizes the model estimated for products Mise didn't know (#814).
  await learnSizes(recipe.ingredients)
  return id
}

/** Lines one Standardize call may send; matches STANDARDIZE_MAX_LINES in server/src/parseContract.ts. */
export const STANDARDIZE_MAX_LINES = 60

export interface Standardized {
  /** Lines the table or the model filled. */
  filled: number
  /** Set when the model's pass failed; the table's fills are saved anyway. */
  error?: string
}

/**
 * Standardize a saved recipe (#774): fill in the pack sizes and amounts it left
 * out, gaps only, so a size or amount already there (stated, edited, or an
 * earlier estimate) never changes. The table and the learned sizes (#814)
 * first, saved at once; then, only with AI, the model for what neither knew,
 * and its sizes are learned. Without AI it is the table and learned sizes
 * alone, and nothing errors.
 */
export async function standardizeRecipe(recipe: Recipe, ai: boolean): Promise<Standardized> {
  if (recipe.id == null) return { filled: 0 }
  // Learned sizes (#814) fill before the model is asked, so a product Mise
  // already knows is never sent again.
  await refreshLearnedSizes().catch(() => {})
  // Every line, every method's too (#1029): one tap fills the whole recipe.
  const before = allLines(recipe)
  let lines = before.map(fillFromTable)
  const save = async () => {
    if (changedCount(before, lines) === 0) return
    // Filled again from the recipe as saved now, inside the write: this runs
    // unasked on every recipe open (#821), so an edit or a sync that landed
    // since the snapshot keeps every field, and only the gaps the table fills
    // change. Skipped if a line was added or removed meanwhile. Stamped one
    // past the recipe's own version (keepingStamps), never with this device's
    // clock: an unasked write must lose to any real edit, and two devices that
    // fill the same recipe write the same row given the same learned sizes
    // (#821, Fable rounds 1 and 2).
    await keepingStamps([db.recipes], async () => {
      const now = await db.recipes.get(recipe.id!)
      if (!now) return
      const was = allLines(now)
      if (was.length !== before.length || was.some((l, i) => l.displayName !== before[i]?.displayName)) return
      const filled = was.map(fillFromTable)
      if (changedCount(was, filled) === 0) return
      const patch = withAllLines(now, filled)
      // keepingStamps skips the hook that mints a uid, so a recipe made before
      // sync existed gets one here, as any other write would give it.
      if (patch) await db.recipes.update(recipe.id!, { ...patch, uid: now.uid ?? newUid(), updatedAt: (now.updatedAt ?? 0) + 1 })
    })
  }
  await save()
  // One call asks about at most 60 lines (the server's STANDARDIZE_MAX_LINES);
  // the rest wait for the next tap, unmarked.
  const gaps = ai ? openGaps(lines).slice(0, STANDARDIZE_MAX_LINES) : []
  if (!gaps.length) return { filled: filledCount(before, lines) }
  try {
    const { answers, asked: seen } = await standardizeLines(
      { title: recipe.title, servings: recipe.servings },
      gaps.map((i) => ({
        index: i,
        displayName: lines[i].displayName,
        quantity: lines[i].quantity ?? null,
        unit: lines[i].unit ?? null,
      })),
    )
    // Marked tried: a line this call sent AND the server says the model saw,
    // answered or not. The model was told to leave "oil for frying" alone, and
    // asking again would spend another call and keep the button up forever.
    const asked = new Set(gaps.filter((i) => seen.has(i)))
    const byIndex = new Map(answers.filter((a) => asked.has(a.index)).map((a) => [a.index, a]))
    const tried = <T extends Recipe['ingredients'][number]>(l: T, i: number): T => {
      const m = mergeEstimate(l, byIndex.get(i))
      return asked.has(i) ? { ...m, estimateAsked: true } : m
    }
    lines = lines.map(tried)
    // Re-read, so an edit made while the model was thinking is not lost: the
    // answers go into the saved row's lines, gaps only, and only into a line
    // still at the index (and with the name) it was asked about.
    const now = await db.recipes.get(recipe.id)
    if (!now) return { filled: 0 }
    const nowLines = allLines(now)
    const merged = nowLines.map((l, i) => (l.displayName === lines[i]?.displayName ? tried(l, i) : l))
    const patch = withAllLines(now, merged)
    if (patch && changedCount(nowLines, merged) > 0) await db.recipes.update(recipe.id, patch)
    // Only what the model answered just now teaches a size (#814). A size
    // already on the recipe may have come from a learned size the person has
    // since deleted or edited, and must not bring it back.
    await learnSizes([...asked].filter((i) => merged[i]?.displayName === lines[i]?.displayName).map((i) => merged[i]))
    return { filled: filledCount(before, lines) }
  } catch (e) {
    return { filled: filledCount(before, lines), error: e instanceof Error ? e.message : String(e) }
  }
}

/** A recipe line left off the list because the pantry has it: the line as it
 *  would have been added (already scaled), so "Add anyway" is one call. */
export type Skipped = NewItem

/**
 * Add a recipe's ingredients to a grocery list, scaled by `factor` (default 1).
 *
 * Skipped, in this order: always-on-hand pantry items (silently, always); optional
 * ingredients, unless their index is in `includeOptional` (that's how the detail
 * view opts specific ones in); and anything an in-stock pantry item matches
 * (getInStockKeys). Only the last is reported, in `skipped`, because it is the
 * one a person can disagree with ("I used the last of it") and `addSkipped`
 * puts those lines back. A pantry item marked out never skips anything.
 */
/**
 * One recipe line as a list line. The amount is the recipe's (an estimated
 * amount stays on the recipe, see listAmount); the pack is `plan`, from the buy
 * math or the review sheet (#811). With no plan the pack is left off, so the
 * row shows the amount alone.
 */
export function recipeListLine(
  ing: RecipeIngredient,
  factor: number,
  listId: number,
  plan: BuyPlan | Pick<NewItem, 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'> | null,
  extra?: Pick<NewItem, 'detail' | 'section'>,
): NewItem {
  // With no pack, the buy math may still say how it is bought (#821): a spoon
  // amount goes on as the name alone (any jar), garlic cloves as whole heads.
  const loose = plan == null ? buyLine(ing, factor) : null
  return {
    listId,
    displayName: ing.displayName,
    canonicalKey: ing.canonicalKey,
    // A range goes on the list at its top: that is what you buy for (#811).
    ...(loose?.loose
      ? { quantity: loose.loose.quantity, unit: loose.loose.unit }
      : loose?.anySize
        ? {}
        : listAmount({ ...ing, quantity: ing.quantityMax ?? ing.quantity }, factor)),
    buyCount: plan?.buyCount,
    sizeAmount: plan?.sizeAmount,
    sizeUnit: plan?.sizeUnit,
    packaging: plan?.packaging,
    section: extra?.section ?? ing.section,
    ...(extra?.detail ? { detail: extra.detail } : {}),
  }
}

export async function addRecipeToList(
  recipe: Recipe,
  factor = 1,
  listId: number,
  includeOptional?: Set<number>,
): Promise<{ added: number; skipped: Skipped[] }> {
  const [staples, stocked, fileAisle] = await Promise.all([getStapleKeys(), getInStockKeys(), aisleFiler()])
  let added = 0
  const skipped: Skipped[] = []
  for (let i = 0; i < recipe.ingredients.length; i++) {
    const ing = recipe.ingredients[i]
    if (isStaple(staples, ing)) continue
    if (ing.optional && !includeOptional?.has(i)) continue
    const line = fileAisle(recipeListLine(ing, factor, listId, buyLine(ing, factor).plan))
    if (isStaple(stocked, ing)) {
      skipped.push(line)
      continue
    }
    await addItem(line)
    added++
  }
  return { added, skipped }
}

/** Put lines that were skipped for being in the pantry on the list after all.
 *  Returns how many were added. */
export async function addSkipped(skipped: Skipped[]): Promise<number> {
  for (const line of skipped) await addItem(line)
  return skipped.length
}

/** "Skipped 2 you have: sugar, vanilla", naming at most three. */
export function skippedMessage(skipped: Skipped[]): string {
  const names: string[] = []
  const seen = new Set<string>()
  for (const s of skipped) {
    const k = s.displayName.trim().toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    names.push(titleCase(s.displayName.trim()))
  }
  const shown = names.slice(0, 3).join(', ')
  const more = names.length > 3 ? ` +${names.length - 3} more` : ''
  return `Skipped ${skipped.length} you have: ${shown}${more}`
}

/**
 * How many times a plan entry happens in the 7 days starting today.
 *
 * `null` for an entry with no schedule — a meal picked but not placed, which
 * is not the same as a meal happening zero times.
 */
export function timesThisWeek(schedule: Item['schedule'], now: number): number | null {
  if (!schedule || (schedule.every === 'week' && !schedule.days.length)) return null
  const today = new Date(startOfDay(now))
  let n = 0
  for (let i = 0; i < 7; i++) {
    // Noon, so a DST change cannot push a day into its neighbour.
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i, 12).getTime()
    if (fallsOn(schedule, d)) n++
  }
  return n
}

export type PlanShop = {
  /** Distinct recipes that went on the list. */
  recipes: number
  /** Meals those stand for — chili on Monday and Thursday is two. */
  meals: number
  /** Scheduled, but not in the next 7 days. */
  notThisWeek: number
  /** Plan entries whose recipe is gone. */
  missing: number
  /** Lines left off because the pantry has them (see addRecipeToList). */
  skipped: Skipped[]
  /** Puts the grocery list back exactly as it was. */
  undo: () => Promise<void>
}

/**
 * Shop the week: send the meals planned for the next 7 days to a shopping list.
 *
 * Deciding what to eat and deciding what to buy are the same decision; doing
 * the second by hand from the first is the part that was happening in
 * someone's head.
 *
 * WHAT COUNTS. Each entry once per time it falls in the next 7 days, so a meal
 * planned twice is bought twice. An unscheduled entry — picked, not yet placed
 * — counts once: it was chosen to be eaten. A meal scheduled only outside the
 * week is skipped. The same recipe planned as two entries is summed before
 * scaling, so packs round up once ("1.5 cans" is two, not one plus one).
 *
 * It used to send every entry exactly once — including ones not happening this
 * week — and a second tap doubled the list with no way back. Hence `undo`.
 *
 * "Leftovers" and "Out" are plan entries with nothing to buy; they carry no
 * recipe and are not counted. Everything goes through addRecipeToList, so the
 * merge, staple- and pantry-skipping and scaling all apply.
 */
export async function shopTheWeek(
  planItems: Item[],
  listId: number,
  now = Date.now(),
): Promise<PlanShop> {
  const recipes = await db.recipes.toArray()
  const byUid = new Map(recipes.filter((r) => r.uid).map((r) => [r.uid!, r]))

  const factorByUid = new Map<string, number>()
  let meals = 0
  let notThisWeek = 0
  let missing = 0
  for (const entry of planItems) {
    if (!entry.recipeUid) continue
    if (!byUid.has(entry.recipeUid)) {
      missing++
      continue
    }
    const times = timesThisWeek(entry.schedule, now) ?? 1
    if (times === 0) {
      notThisWeek++
      continue
    }
    meals += times
    factorByUid.set(entry.recipeUid, (factorByUid.get(entry.recipeUid) ?? 0) + times)
  }

  // The list as it was, for undo: every row that was there, whole.
  const before = await db.items.filter((i) => i.listId === listId).toArray()
  const skipped: Skipped[] = []
  for (const [uid, factor] of factorByUid) {
    // A plan entry names a recipe, not a method (#1029): it buys the one last
    // picked on this device, else the first.
    const r = byUid.get(uid)!
    skipped.push(...(await addRecipeToList(recipeView(r, rememberedMethod(r)), factor, listId)).skipped)
  }

  const undo = async () => {
    const was = new Map(before.map((r) => [r.id!, r]))
    const now = await db.items.filter((i) => i.listId === listId).toArray()
    await db.transaction('rw', db.items, async () => {
      for (const row of now) {
        const old = was.get(row.id!)
        if (!old) await db.items.delete(row.id!)
        else if (JSON.stringify({ ...row, updatedAt: 0 }) !== JSON.stringify({ ...old, updatedAt: 0 }))
          await db.items.put(old)
      }
    })
  }

  return { recipes: factorByUid.size, meals, notThisWeek, missing, skipped, undo }
}
