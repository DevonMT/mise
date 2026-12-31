import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type Recipe } from './db'
import { standardizeRecipe } from './recipes'
import { formatBuy } from './list'
import { AmountTap } from './AmountTap'
import { AddRecipeSheet } from './AddRecipeSheet'
import { defaultGroceryListId } from './lists'
import { recipePageUrl, shareRecipePayload } from './share'
import { recipeText, smsHref } from './recipeText'
import { Sheet } from './Sheet'
import { useBackLayer } from './back'
import { Icon } from './Icon'
import { useAiEnabled } from './edition'
import { RecipeEditor } from './RecipeEditor'
import { CookMode } from './CookMode'
import { splitSteps } from './stepSplit'
import { IngredientSheet } from './IngredientSheet'
import { MatchNames } from './MatchNamesSheet'
import { whenInStep } from './sync'
import { allLines, methodsOf, recipeView, rememberMethod, rememberedMethod } from './methods'
import { otherChoice } from './choice'
import { SourceLine } from './SourceLine'
import { SwapPill } from './SwapPill'
import { switchChoiceIn } from './swapSave'
import { titleCase } from './titleCase'

/** Title or any ingredient, case- and accent-insensitive: "jack" finds the
 *  enchiladas by their cheese. Exported for the tests. */
export function matchesRecipe(r: Pick<Recipe, 'title' | 'ingredients' | 'methods'>, q: string): boolean {
  const norm = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const words = norm(q).split(/\s+/).filter(Boolean)
  if (!words.length) return true
  // A method's name and its own lines count too (#1029): "air fry" finds the bacon.
  const ms = methodsOf(r)
  const lines = [...r.ingredients, ...ms.flatMap((m) => m.ingredients)]
  // The other choice of an "or" line counts as well (#1084).
  const names = lines.flatMap((i) => [i.displayName, otherChoice(i)?.displayName ?? ''])
  const hay = norm([r.title, ...ms.map((m) => m.name), ...names].join(' '))
  return words.every((w) => hay.includes(w))
}

export function RecipesView({
  activeListId,
  home,
  headSlot,
  onAddRecipe,
  onAdded,
  onToast,
}: {
  activeListId: number
  /** Goes up by one each time the Recipes tab is tapped while already on it. */
  home: number
  /** The top bar's slot: an open recipe's head goes there so it stays pinned
   *  in place of Recipes and New (#1121). Null renders it in the page. */
  headSlot?: HTMLElement | null
  onAddRecipe: () => void
  /** The grocery list the ingredients actually landed on — may not be the one
   *  you were standing on, so the caller switches you to it. */
  onAdded: (listId: number) => void
  /** With `undo`, the toast offers Undo (App's showToast). */
  onToast: (msg: string, undo?: () => void) => void
}) {
  const aiOn = useAiEnabled()
  const recipes =
    useLiveQuery(async () => {
      const all = await db.recipes.toArray()
      return all.sort((a, b) => b.createdAt - a.createdAt)
    }, []) ?? []
  // By id, read through the live query, so an edit shows the moment it saves.
  // Holding the Recipe object itself kept showing the version from before.
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const selected = selectedId != null ? (recipes.find((r) => r.id === selectedId) ?? null) : null
  const setSelected = (r: Recipe | null) => setSelectedId(r?.id ?? null)
  const [q, setQ] = useState('')
  // Back from a recipe goes to Recipes, not all the way to the list.
  useBackLayer(selected !== null, () => setSelected(null))
  // Re-tapping the Recipes tab is the other way out of a recipe. Adjusted
  // during render (not in an effect) so the detail never paints once more.
  const [seenHome, setSeenHome] = useState(home)
  if (home !== seenHome) {
    setSeenHome(home)
    setSelectedId(null)
  }

  if (selected) {
    return (
      <div className="view recipe-view">
        <RecipeDetail
          recipe={selected}
          activeListId={activeListId}
          headSlot={headSlot ?? null}
          onBack={() => setSelected(null)}
          onToast={onToast}
          onDone={(listId) => {
            setSelected(null)
            onAdded(listId)
          }}
        />
      </div>
    )
  }

  return (
    <div className="view view-wide">
      {recipes.length === 0 ? (
        <div className="view-empty">
          <p>
            No recipes yet.{' '}
            {aiOn
              ? 'Tap New Recipe to add one from a photo, a link, or text you paste or type.'
              : 'Tap New Recipe to type one in.'}
          </p>
          <button className="add-btn" onClick={onAddRecipe}>
            <Icon name="plus" size={18} /> New Recipe
          </button>
        </div>
      ) : (
        <>
        {recipes.length > 4 && (
          <input
            className="field recipe-search"
            type="search"
            placeholder="Search recipes or ingredients"
            aria-label="Search recipes"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        )}
        {q && !recipes.some((r) => matchesRecipe(r, q)) && (
          <p className="view-empty">Nothing matches “{q}”.</p>
        )}
        <div className="recipe-list">
          {recipes.filter((r) => matchesRecipe(r, q)).map((r) => (
            <button key={r.id} className="recipe-card" onClick={() => setSelected(r)}>
              <span className="recipe-title">{titleCase(r.title)}</span>
              <span className="recipe-sub">
                {r.servings ? `Serves ${r.servings} · ` : ''}
                {allLines(r).length} {allLines(r).length === 1 ? 'ingredient' : 'ingredients'}
                {methodsOf(r).length >= 2 ? ` · ${methodsOf(r).length} methods` : ''}
              </span>
            </button>
          ))}
        </div>
        </>
      )}
    </div>
  )
}

/** In the slot when there is one, else in place. */
function portalTo(slot: HTMLElement | null, node: React.ReactNode) {
  return slot ? createPortal(node, slot) : node
}

function RecipeDetail({
  recipe,
  activeListId,
  headSlot,
  onBack,
  onDone,
  onToast,
}: {
  recipe: Recipe
  activeListId: number
  headSlot: HTMLElement | null
  onBack: () => void
  onDone: (listId: number) => void
  /** With `undo`, the toast offers Undo (App's showToast). */
  onToast: (msg: string, undo?: () => void) => void
}) {
  const base = recipe.servings || 0
  const [n, setN] = useState(base || 1)
  const factor = base ? n / base : n
  const step = base ? 1 : 0.5
  const min = base ? 1 : 0.5
  // Which optional ingredients (by index into view.ingredients) to include.
  const [optSel, setOptSel] = useState<Set<number>>(new Set())

  // The method being looked at (#1029). A plain recipe's view is itself.
  // Opens on the one last picked on this device.
  const methods = methodsOf(recipe)
  const [methodId, setMethodId] = useState<string | null>(() => rememberedMethod(recipe))
  // Memoized: the view goes to AddRecipeSheet, whose rows are rebuilt when it
  // changes. A fresh object each render reset the review on any App re-render
  // (a toast, a sync), losing ticks, size chips and Refine answers.
  const view = useMemo(() => recipeView(recipe, methodId), [recipe, methodId])
  const pickMethod = (id: string) => {
    if (id === view.method?.id) return
    setMethodId(id)
    rememberMethod(recipe, id)
    // Shared lines come first in every view, so their picks still mean the
    // same line; a method's own optional lines are that method's business.
    setOptSel((s) => new Set([...s].filter((i) => i < view.sharedCount)))
  }

  const indexed = view.ingredients.map((ing, i) => ({ ing, i }))
  const required = indexed.filter((x) => !x.ing.optional)
  const optional = indexed.filter((x) => x.ing.optional)
  const tips = view.tips ?? []
  const steps = useMemo(() => splitSteps(view.instructions), [view.instructions])

  const toggleOpt = (i: number) =>
    setOptSel((s) => {
      const next = new Set(s)
      next.has(i) ? next.delete(i) : next.add(i)
      return next
    })

  // Ingredients only ever land on a grocery list — a pantry is what you *have*
  // and a task list has no use for flour, so neither can receive a recipe.
  // If you're standing on one of those, we find a grocery list and say so.
  // Add opens the buy review (#811): what the recipe says, what to buy for it.
  // Pantry stock shows there, unchecked, so nothing is reported as skipped.
  const [adding, setAdding] = useState<number | null>(null)
  useBackLayer(adding !== null, () => setAdding(null))
  // Memoized like `view`: a new array rebuilds the sheet's rows.
  const addSources = useMemo(() => [{ recipe: view, factor, includeOptional: optSel }], [view, factor, optSel])
  const add = async () => {
    const target = await defaultGroceryListId(activeListId)
    if (target == null) {
      onToast('No grocery list yet. Make one in Your Lists.')
      return
    }
    setAdding(target)
  }


  const [sharing, setSharing] = useState(false)
  const [editing, setEditing] = useState(false)
  const [cooking, setCooking] = useState(false)
  // Which ingredient's sheet is open (index into view.ingredients).
  const [picked, setPicked] = useState<number | null>(null)
  useBackLayer(sharing, () => setSharing(false))
  useBackLayer(picked !== null, () => setPicked(null))
  const link = () => recipePageUrl(shareRecipePayload(recipe))

  // Texting goes straight to Messages with the body filled in and nobody
  // picked yet — faster than the OS share sheet, which is still here for
  // everything else.
  const textRecipe = () => {
    setSharing(false)
    location.href = smsHref(recipeText(view, factor))
  }
  const textLink = async () => {
    const url = await link()
    setSharing(false)
    location.href = smsHref(`${recipe.title}
${url}`)
  }
  const shareElsewhere = async () => {
    const url = await link()
    setSharing(false)
    try {
      await navigator.share({ title: recipe.title, text: recipe.title, url })
    } catch {
      /* Dismissed the sheet. Not an error. */
    }
  }
  const copy = async (what: 'text' | 'link') => {
    const value = what === 'text' ? recipeText(view, factor) : await link()
    setSharing(false)
    try {
      await navigator.clipboard.writeText(value)
      onToast(what === 'text' ? 'Copied the recipe.' : 'Copied the link.')
    } catch {
      onToast('Couldn’t copy that. Try again.')
    }
  }

  // Delete with Undo, like everything else in Mise (#1034), not the browser's
  // confirm(). Undo puts the same row back (same uid), stamped now, so it wins
  // over its own delete on every device, as an item's Undo does.
  const remove = async () => {
    const row = recipe.id != null ? await db.recipes.get(recipe.id) : undefined
    if (!row) return
    await db.recipes.delete(row.id!)
    onBack()
    onToast(`Deleted “${titleCase(row.title)}”.`, async () => {
      if (!(await db.recipes.get(row.id!))) await db.recipes.add(row)
      onToast(`Put “${titleCase(row.title)}” back.`)
    })
  }

  // The recipe's own words, range and all: "2 to 3 soup cans" (#811); tap one
  // that converts for other units (#1061).
  // Then the pack to grab: "2 can · 15 oz can". "≈" marks what Mise filled in
  // rather than the recipe (#774), with a note under the list.
  const amountOf = (ing: Recipe['ingredients'][number]) => {
    const pack = formatBuy({ sizeAmount: ing.sizeAmount, sizeUnit: ing.sizeUnit, packaging: ing.packaging })
    return (
      <span className="ing-qty">
        <AmountTap line={ing} factor={factor} estimated={ing.amountEstimated} />
        {pack && (
          <span className="ing-pack" title={ing.sizeEstimated ? 'Standard size, estimated by Mise' : undefined}>
            {ing.sizeEstimated ? `≈ ${pack}` : pack}
          </span>
        )}
      </span>
    )
  }
  const anyEstimate = view.ingredients.some((i) => i.sizeEstimated || i.amountEstimated)

  // An "or" line (#1084): the other choice sits after the name as a pill, and
  // a tap on it makes it the pick, saved to the recipe (#1086, swapSave.ts).
  // Cook Mode switches through the same call.
  const switchChoice = (i: number) => {
    const was = view.ingredients[i]
    if (recipe.id == null || !was) return
    void switchChoiceIn(recipe.id, view.method?.id, i, was)
  }

  // Standard sizes fill in by themselves from the pack table (#821, was the
  // Standardize button): no model call, and a write only when a line changes.
  // A line the table can't size is Refine's, in the Add sheet.
  // With sync on it waits for the first good sync, so a stale copy is never
  // the one written (whenInStep).
  useEffect(() => {
    let live = true
    void whenInStep().then(() => {
      // Nothing to report: a failure leaves the lines as they were.
      if (live) void standardizeRecipe(recipe, false).catch(() => null)
    })
    return () => {
      live = false
    }
  }, [recipe])

  return (
    <>
      {portalTo(
        headSlot,
        <div className="detail-head">
          <button className="icon-back" onClick={onBack} aria-label="Back to recipes">
            <Icon name="back" size={22} />
          </button>
          <h1 className="detail-title">{titleCase(recipe.title)}</h1>
          <button className="icon-share" onClick={() => setEditing(true)} aria-label="Edit recipe">
            <Icon name="edit" size={20} />
          </button>
          <button className="icon-share" onClick={() => setSharing(true)} aria-label="Share recipe">
            <Icon name="share" size={20} />
          </button>
        </div>,
      )}

      <SourceLine source={recipe.source} />

      {methods.length >= 2 && view.method && (
        <div className="method-pick">
          <div className="method-pills" role="group" aria-label="Method">
            {methods.map((m) => {
              const on = m.id === view.method!.id
              return (
                <button key={m.id} className={on ? 'chip on' : 'chip'} aria-pressed={on} onClick={() => pickMethod(m.id)}>
                  {m.name}
                </button>
              )
            })}
          </div>
          {(view.method.pros || view.method.cons) && (
            <dl className="method-why">
              {view.method.pros && (
                <div>
                  <dt>Pros</dt>
                  <dd>{view.method.pros}</dd>
                </div>
              )}
              {view.method.cons && (
                <div>
                  <dt>Cons</dt>
                  <dd>{view.method.cons}</dd>
                </div>
              )}
            </dl>
          )}
        </div>
      )}

      <div className="scaler">
        <span className="scaler-label">{base ? 'Servings' : 'Batch ×'}</span>
        <div className="stepper">
          {/* One control for one number: the ½× 1× 2× 3× chips were a second one (#1034). */}
          <button
            aria-label={base ? 'Fewer servings' : 'Smaller batch'}
            onClick={() => setN((v) => Math.max(min, +(v - step).toFixed(2)))}
          >
            −
          </button>
          <span className="stepper-val" aria-live="polite">
            {base ? n : `×${n}`}
          </span>
          <button aria-label={base ? 'More servings' : 'Bigger batch'} onClick={() => setN((v) => +(v + step).toFixed(2))}>
            ＋
          </button>
        </div>
      </div>

      {/* Up here, before a list that can run past two screens: Start Cooking sat
          under every tip, below the bottom nav on a long recipe (#1034). */}
      <div className="detail-actions">
        <button className="primary" onClick={add}>
          Add to List{optSel.size > 0 ? ` · +${optSel.size} optional` : ''}
        </button>
        {(methods.length >= 2 ? methods.some((m) => m.instructions?.trim()) : recipe.instructions?.trim()) && (
          <button className="ghost cook-start" onClick={() => setCooking(true)}>
            Start Cooking
          </button>
        )}
      </div>

      <div className="ing-list">
        {required.map(({ ing, i }) => (
          <div key={i} className="ing-row ing-tap">
            {/* The row's tap is an overlay so the amount can be its own button. */}
            <button
              className="row-hit"
              aria-label={`${ing.displayName}: add to a grocery list or the pantry`}
              onClick={() => setPicked(i)}
            />
            <span className="ing-name">
              {titleCase(ing.displayName)}
              <SwapPill line={ing} factor={factor} onSwitch={() => switchChoice(i)} />
            </span>
            {amountOf(ing)}
          </div>
        ))}
      </div>

      {optional.length > 0 && (
        <div className="opt-block">
          <h4 className="steps-head">Optional Extras</h4>
          <div className="ing-list">
            {optional.map(({ ing, i }) => {
              const on = optSel.has(i)
              return (
                <div key={i} className="opt-wrap">
                  <div className={on ? 'opt-row on' : 'opt-row'}>
                    <button
                      className="row-hit"
                      aria-label={`Include ${ing.displayName}`}
                      aria-pressed={on}
                      onClick={() => toggleOpt(i)}
                    />
                    <span className="opt-check" aria-hidden="true">
                      {on ? '✓' : ''}
                    </span>
                    <span className="ing-name">
                      {titleCase(ing.displayName)}
                      <SwapPill line={ing} factor={factor} onSwitch={() => switchChoice(i)} />
                    </span>
                    {amountOf(ing)}
                  </div>
                  <button
                    className="opt-more"
                    aria-label={`${ing.displayName}: add to a grocery list or the pantry`}
                    onClick={() => setPicked(i)}
                  >
                    <Icon name="cart" size={18} />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {anyEstimate && (
        <p className="std-note">
          {/* copy-ok: unicode-deco the ≈ estimate mark (#774) is a symbol on amounts */}
          ≈ marks a standard size or amount Mise filled in because the recipe left it out.
        </p>
      )}

      <MatchNames recipe={recipe} onToast={onToast} />

      {view.instructions && (
        <div className="steps">
          <h4 className="steps-head">Instructions</h4>
          {/* Numbered as Cook Mode numbers them, so "step 4" is one step on both (#1034). */}
          {steps.length > 1 ? (
            <ol className="steps-body steps-list">
              {steps.map((st, i) => (
                <li key={i}>{st}</li>
              ))}
            </ol>
          ) : (
            <p className="steps-body">{view.instructions}</p>
          )}
        </div>
      )}

      {tips.length > 0 && (
        <div className="tips">
          <h4 className="steps-head steps-head-icon">
            <Icon name="bulb" size={16} /> Tips &amp; Ideas
          </h4>
          <ul className="tips-list">
            {tips.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </div>
      )}

      <button className="ghost danger" onClick={remove} style={{ marginTop: 10 }}>
        Delete Recipe
      </button>

      {picked !== null && view.ingredients[picked] && (
        <IngredientSheet
          ing={view.ingredients[picked]}
          factor={factor}
          activeListId={activeListId}
          onClose={() => setPicked(null)}
          onToast={onToast}
        />
      )}
      {adding && (
        <AddRecipeSheet
          sources={addSources}
          listId={adding}
          onClose={() => setAdding(null)}
          onDone={(msg, to, undo) => {
            setAdding(null)
            onToast(msg, () => void undo().then(() => onToast(`Took them back off ${to.name}`)))
            onDone(to.id)
          }}
        />
      )}
      {editing && (
        <RecipeEditor
          recipe={recipe}
          onClose={() => {
            setEditing(false)
            // Lines may have moved, so the picks may point at other lines.
            setOptSel(new Set())
          }}
        />
      )}
      {cooking && (
        <CookMode
          recipe={recipe}
          methodId={view.method?.id}
          onPickMethod={pickMethod}
          factor={factor}
          includeOptional={optSel}
          onToggleOptional={toggleOpt}
          onSwitchChoice={switchChoice}
          onClose={() => setCooking(false)}
        />
      )}

      {sharing && (
        <Sheet className="menu" label="Share recipe" onClose={() => setSharing(false)}>
          <button className="menu-item" onClick={textRecipe}>
            <Icon name="message" size={20} />
            <span className="menu-item-body">
              Text the Recipe
              <span className="menu-item-sub">
                Ingredients and steps{base ? `, for ${n} servings` : factor !== 1 ? `, ×${n}` : ''}
              </span>
            </span>
          </button>
          <button className="menu-item" onClick={() => void textLink()}>
            <Icon name="link" size={20} />
            <span className="menu-item-body">
              Text a Link
              <span className="menu-item-sub">Anyone can open it without Mise</span>
            </span>
          </button>
          {typeof navigator.share === 'function' && (
            <button className="menu-item" onClick={() => void shareElsewhere()}>
              <Icon name="share" size={20} />
              Share the Link Another Way
            </button>
          )}
          <button className="menu-item" onClick={() => void copy('text')}>
            <Icon name="copy" size={20} />
            Copy the Recipe
          </button>
          <button className="menu-item" onClick={() => void copy('link')}>
            <Icon name="clipboard" size={20} />
            Copy the Link
          </button>
        </Sheet>
      )}
    </>
  )
}
