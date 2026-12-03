import { useEffect, useMemo, useState } from 'react'
import { db, liveLists, subListParent, type List, type RecipeIngredient, type Section } from './db'
import { recipeView, withViewLines, type RecipeView } from './methods'
import { addItem, formatBuy, type NewItem } from './list'
import { getInStockKeys } from './lists'
import { getStapleKeys, isStaple, refineItems, type RefineOption } from './parse'
import { buyLine, buyQuantity, recipeAmount, soupCanToggle } from './buy'
import { recipeListLine } from './recipes'
import { aisleFiler } from './catalog'
import { createSubList } from './move'
import type { PackSize } from './packSizes'
import { readSetting } from './prefs'
import { useAiEnabled } from './edition'
import { Icon } from './Icon'
import { Sheet } from './Sheet'
import { SwapPill } from './SwapPill'
import { swapChoice } from './choice'
import { titleCase } from './titleCase'

/**
 * The step between a recipe and a list (#811, quieter since #821). Each line
 * shows what the recipe says and what to buy for it (buy.ts: least left over,
 * the top of a range). Tapping the Buy line opens its other sizes; nothing else
 * is on a line until asked for. The list is picked every time, at the top: the
 * main list, one of its sub-lists, or a new sub-list named for the recipe.
 * Refine is one button for every line the table can't size. Nothing is written
 * until Add.
 */

type Pack = Pick<NewItem, 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'>

interface Row {
  /** Index into the view's ingredients (shared lines, then the method's). */
  i: number
  /** The line as the review sees it: the recipe's, or rewritten by the Soup Can chip. */
  ing: RecipeIngredient
  include: boolean
  inPantry: boolean
  /** A size chip the person tapped. */
  chosen?: PackSize
  /** The Soup Can chip or a swap (#1086) changed the line, so the recipe is
   *  saved with it on Add. */
  answered?: boolean
}

/** Where the lines go: a list already there, or a sub-list made on Add. */
type Target = { id: number; name: string } | { newSub: string }

const fromOption = (o: RefineOption): Pack => ({
  buyCount: o.count > 0 ? o.count : 1,
  sizeAmount: o.sizeAmount ?? undefined,
  sizeUnit: o.sizeUnit ?? undefined,
  packaging: o.packaging ?? undefined,
})

const sameSize = (a: PackSize | undefined, p: Pack | null) =>
  !!a && !!p && a.size === p.sizeAmount && a.unit === p.sizeUnit && a.packaging === p.packaging

const norm = (s: string) => s.trim().toLowerCase()

export function AddRecipeSheet({
  recipe,
  factor,
  includeOptional,
  listId,
  onClose,
  onDone,
}: {
  /** One method's view (#1029): only its lines are offered. */
  recipe: RecipeView
  factor: number
  includeOptional: Set<number>
  /** The grocery list Add started from; its main list and sub-lists are offered. */
  listId: number
  onClose: () => void
  onDone: (msg: string, listId: number) => void
}) {
  const ai = useAiEnabled()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const [main, setMain] = useState<List | null>(null)
  const [subs, setSubs] = useState<List[]>([])
  const [target, setTarget] = useState<Target | null>(null)
  // The pantry's keys, kept so a swapped line is checked against them again.
  const [keys, setKeys] = useState<{ staples: Set<string>; stocked: Set<string> } | null>(null)

  // The main list and its sub-lists. Started from a sub-list, its parent is main.
  useEffect(() => {
    let live = true
    void liveLists().then((all) => {
      if (!live) return
      const here = all.find((l) => l.id === listId)
      if (!here) return
      const root = subListParent(here, all) ?? here
      setMain(root)
      setSubs(all.filter((l) => l.kind === root.kind && subListParent(l, all)?.id === root.id))
    })
    return () => {
      live = false
    }
  }, [listId])

  // Always-on-hand pantry items are left off silently, as before; an ordinary
  // in-stock pantry item shows, unchecked, so it can be added anyway.
  useEffect(() => {
    let live = true
    void Promise.all([getStapleKeys(), getInStockKeys()]).then(([staples, stocked]) => {
      if (!live) return
      setKeys({ staples, stocked })
      const out: Row[] = []
      recipe.ingredients.forEach((ing, i) => {
        if (isStaple(staples, ing)) return
        if (ing.optional && !includeOptional.has(i)) return
        const inPantry = isStaple(stocked, ing)
        out.push({ i, ing, include: !inPantry, inPantry })
      })
      setRows(out)
    })
    return () => {
      live = false
    }
  }, [recipe, includeOptional])

  const patch = (i: number, p: Partial<Row>) =>
    setRows((rs) => rs && rs.map((r) => (r.i === i ? { ...r, ...p } : r)))

  // An "or" line's other choice (#1086), switched here and saved to the recipe
  // with the Add, like the Soup Can chip. Saving on tap would rebuild every
  // row from the recipe and lose the ticks and sizes picked so far. The new
  // pick gets its own pantry check and its own sizes.
  const switchRow = (r: Row) => {
    const ing = swapChoice(r.ing)
    const inPantry = !!keys && (isStaple(keys.stocked, ing) || isStaple(keys.staples, ing))
    if (open === r.i) setOpen(null)
    // The tick stays as the person left it, unless the pantry decides: a pick
    // already on hand starts unticked, and one replacing it starts ticked.
    const include = inPantry ? false : r.inPantry ? true : r.include
    patch(r.i, { ing, answered: true, chosen: undefined, inPantry, include })
  }

  /** What each row will put on the list right now. */
  const plans = useMemo(() => (rows ?? []).map((r) => buyLine(r.ing, factor, r.chosen)), [rows, factor])

  const included = (rows ?? []).filter((r) => r.include)
  const unsized = (rows ?? []).filter((r, k) => r.include && plans[k].open === 'refine')

  // A sub-list already named for this recipe is offered as itself, not made twice.
  const recipeSub = subs.find((l) => norm(l.name) === norm(recipe.title))
  const choices: Array<{ key: string; label: string; to: Target }> = main
    ? [
        { key: String(main.id), label: main.name, to: { id: main.id!, name: main.name } },
        ...subs.map((l) => ({ key: String(l.id), label: l.name, to: { id: l.id!, name: l.name } as Target })),
        ...(recipeSub ? [] : [{ key: 'new', label: `New: ${titleCase(recipe.title)}`, to: { newSub: recipe.title } as Target }]),
      ]
    : []
  const isOn = (t: Target) =>
    !!target && ('newSub' in t ? 'newSub' in target : 'id' in target && target.id === t.id)

  const store = (readSetting('mise.store') ?? '').trim()
  const area = (readSetting('mise.area') ?? '').trim()

  /** Ask the model about the lines the table can't size; options by recipe index. */
  const refine = async (targets: Row[]): Promise<Map<number, RefineOption>> => {
    const items = targets.map((r) => ({
      canonicalKey: r.ing.canonicalKey,
      displayName: r.ing.displayName,
      unit: r.ing.unit,
      quantity: buyQuantity(r.ing, factor) ?? undefined,
    }))
    const res = await refineItems(store, items, area)
    const byKey = new Map(res.map((x) => [x.canonicalKey, x.options]))
    const out = new Map<number, RefineOption>()
    for (const r of targets) {
      const first = byKey.get(r.ing.canonicalKey)?.[0]
      if (first) out.set(r.i, first)
    }
    return out
  }

  const commit = async (refined?: Map<number, RefineOption>) => {
    if (!rows || !target || !main) return
    const to =
      'newSub' in target
        ? { id: await createSubList(main, target.newSub), name: target.newSub.trim() || 'Saved for Later' }
        : target
    let n = 0
    const fileAisle = await aisleFiler()
    for (let k = 0; k < rows.length; k++) {
      const r = rows[k]
      if (!r.include) continue
      const picked = refined?.get(r.i)
      const pack = picked ? fromOption(picked) : plans[k].plan
      const extra = picked ? { detail: picked.label, section: picked.section as Section } : undefined
      await addItem(fileAisle(recipeListLine(r.ing, factor, to.id, pack, extra)))
      n++
    }
    // A Soup Can answer is the recipe's too: save it so it is set next time.
    const answers = rows.filter((r) => r.answered)
    if (answers.length && recipe.id != null) {
      const id = recipe.id
      const lines = recipe.ingredients.map((ing, i) => answers.find((a) => a.i === i)?.ing ?? ing)
      // Filed back under the shared list or the method (#1029), into the
      // recipe as saved now; skipped if it no longer lines up with this view.
      await db.transaction('rw', db.recipes, async () => {
        const now = await db.recipes.get(id)
        if (!now) return
        const was = recipeView(now, recipe.method?.id).ingredients
        const same = was.length === lines.length && was.every((l, i) => l.displayName === recipe.ingredients[i].displayName)
        const patch = same ? withViewLines(now, recipe.method?.id, lines) : null
        if (patch) await db.recipes.update(id, patch)
      })
    }
    onDone(`Added ${n} to ${to.name}`, to.id)
  }

  const run = async (withRefine: boolean) => {
    setBusy(true)
    setErr('')
    try {
      await commit(withRefine ? await refine(unsized) : undefined)
    } catch (e) {
      setErr(`${e instanceof Error ? e.message : String(e)} Nothing was added.`)
      setBusy(false)
    }
  }

  const ready = !busy && !!rows && included.length > 0 && !!target

  return (
    <Sheet className="add-recipe" label="Add to list" onClose={onClose}>
      <h3 className="sheet-title">Add to a List</h3>
      <div className="add-to" role="group" aria-label="Which list">
        {choices.map((c) => (
          <button
            key={c.key}
            className={isOn(c.to) ? 'chip on' : 'chip'}
            aria-pressed={isOn(c.to)}
            onClick={() => setTarget(c.to)}
          >
            {c.label}
          </button>
        ))}
      </div>
      <p className="review-hint">
        {included.length} of {rows?.length ?? 0} will be added. Tap a Buy line for other sizes.
      </p>
      <div className="review-list">
        {(rows ?? []).map((r, k) => {
          const b = plans[k]
          const pack = b.plan
          const recipeSays = recipeAmount(r.ing, factor)
          const soup = soupCanToggle(r.ing)
          const sizes = pack && b.sizes.length > 1 ? b.sizes : []
          const canOpen = sizes.length > 0 || !!soup
          const expanded = open === r.i && canOpen
          const buys = pack && formatBuy(pack)
            ? formatBuy(pack)
            : b.loose
              ? recipeAmount(b.loose, 1)
              : b.anySize
                ? 'Any size'
                : // No pack: buy the amount itself, at the top of a range.
                  recipeAmount({ quantity: r.ing.quantityMax ?? r.ing.quantity, unit: r.ing.unit }, factor) || 'As listed'
          return (
            <div key={r.i} className={r.include ? 'rev-row on' : 'rev-row'}>
              <button
                className="rev-check"
                aria-label={r.include ? `Leave out ${r.ing.displayName}` : `Include ${r.ing.displayName}`}
                onClick={() => patch(r.i, { include: !r.include })}
              >
                {r.include && <Icon name="check" size={15} strokeWidth={3} />}
              </button>
              <div className="rev-body">
                <div className="rev-top">
                  <span className="rev-name">
                    {titleCase(r.ing.displayName)}
                    <SwapPill line={r.ing} factor={factor} onSwitch={() => switchRow(r)} />
                  </span>
                  {r.inPantry && <span className="rev-tag">In Pantry</span>}
                </div>
                <div className="buy-lines">
                  {recipeSays && (
                    <span className="buy-line">
                      <span className="buy-label">Recipe</span> {recipeSays}
                    </span>
                  )}
                  {canOpen ? (
                    <button
                      className="buy-line buy-toggle"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : r.i)}
                    >
                      <span className="buy-label">Buy</span> {buys}
                      <Icon name="chevronDown" size={14} />
                    </button>
                  ) : (
                    <span className="buy-line">
                      <span className="buy-label">Buy</span> {buys}
                    </span>
                  )}
                </div>

                {expanded && (
                  <div className="buy-chips">
                    {soup && (
                      <button
                        className={soup.on ? 'chip on' : 'chip'}
                        aria-pressed={soup.on}
                        title="The recipe measures with the condensed soup's can"
                        onClick={() => patch(r.i, { ing: soup.line, answered: true, chosen: undefined })}
                      >
                        Soup Can
                      </button>
                    )}
                    {sizes.map((s) => {
                      const on = sameSize(s, pack)
                      return (
                        <button
                          key={`${s.size}${s.unit}${s.packaging}`}
                          className={on ? 'chip on' : 'chip'}
                          aria-pressed={on}
                          onClick={() => patch(r.i, { chosen: s })}
                        >
                          {formatBuy({ sizeAmount: s.size, sizeUnit: s.unit, packaging: s.packaging })}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {err && <p className="err-text">{err}</p>}
      {!target && <p className="review-hint">Pick a list above to add these.</p>}
      <button className="primary" onClick={() => void run(false)} disabled={!ready}>
        {busy ? 'Adding…' : `Add ${included.length} to List`}
      </button>
      {ai && unsized.length > 0 && (
        <button className="ghost" style={{ marginTop: 10 }} onClick={() => void run(true)} disabled={!ready}>
          Refine {unsized.length} and Add
        </button>
      )}
    </Sheet>
  )
}
