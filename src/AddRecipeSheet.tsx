import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, liveLists, subListParent, type List, type RecipeIngredient, type Section } from './db'
import { recipeView, withViewLines, type RecipeView } from './methods'
import { formatBuy, type NewItem } from './list'
import { getInStockKeys } from './lists'
import { getStapleKeys, isStaple, refineItems, type RefineOption } from './parse'
import { buyLine, buyQuantity, recipeAmount, soupCanToggle } from './buy'
import { recipeListLine } from './recipes'
import { aisleFiler } from './catalog'
import { createSubList, dropIfEmpty } from './move'
import { addWithUndo, onListAll, onListNote } from './alreadyOn'
import { KINDS } from './kinds'
import type { PackSize } from './packSizes'
import { readSetting } from './prefs'
import { useAiEnabled } from './edition'
import { Icon } from './Icon'
import { Sheet } from './Sheet'
import { SwapPill } from './SwapPill'
import { swapChoice } from './choice'
import { titleCase } from './titleCase'
import { buyName } from './buyName'

/**
 * The step between a recipe and a list (#811, quieter since #821). Each line
 * shows what the recipe says and what to buy for it (buy.ts: least left over,
 * the top of a range). Tapping the Buy line opens its other sizes; nothing else
 * is on a line until asked for. The list is picked every time, at the top: the
 * main list, one of its sub-lists, or a new sub-list named for the recipe.
 * Refine is one button for every line the table can't size. Nothing is written
 * until Add.
 *
 * #1114: a line whose ingredient is already on the picked list says so ("On
 * Grocery Trip: 2 lb", alreadyOn.ts) and starts unticked when that row already
 * holds the recipe's amount, so adding a recipe twice no longer doubles it
 * silently. Shop the Week opens this sheet too, with one source per recipe.
 * Add hands back an Undo that puts the list back as it was.
 */

/** One recipe to add, at its scale. */
export interface AddSource {
  /** One method's view (#1029): only its lines are offered. */
  recipe: RecipeView
  factor: number
  /** Optional lines (by index into the view) to offer; the rest are left out. */
  includeOptional?: Set<number>
}

type Pack = Pick<NewItem, 'buyCount' | 'sizeAmount' | 'sizeUnit' | 'packaging'>

interface Row {
  /** `${source}:${line}`: rows from two recipes never share a key. */
  key: string
  /** Index into `sources`. */
  s: number
  /** Index into that source's view ingredients (shared lines, then the method's). */
  i: number
  /** The line as the review sees it: the recipe's, or rewritten by the Soup Can chip. */
  ing: RecipeIngredient
  /** The tick as the person last set it. Unset, the row follows its default:
   *  ticked unless the pantry has it or the list already covers it. */
  pick?: boolean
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
  sources,
  listId,
  title = 'Add to a List',
  onClose,
  onDone,
}: {
  /** Memoize it: the rows are rebuilt (ticks and sizes lost) when it changes. */
  sources: AddSource[]
  /** The grocery list Add started from; its main list and sub-lists are offered. */
  listId: number
  title?: string
  onClose: () => void
  /** `to` is where the lines went; `undo` puts that list back as it was. */
  onDone: (msg: string, to: { id: number; name: string }, undo: () => Promise<void>) => void
}) {
  const ai = useAiEnabled()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState<string | null>(null)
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
      sources.forEach(({ recipe, includeOptional }, s) => {
        recipe.ingredients.forEach((ing, i) => {
          if (isStaple(staples, ing)) return
          if (ing.optional && !includeOptional?.has(i)) return
          out.push({ key: `${s}:${i}`, s, i, ing, inPantry: isStaple(stocked, ing) })
        })
      })
      setRows(out)
    })
    return () => {
      live = false
    }
  }, [sources])

  // The picked list's rows, live, for the "On Grocery Trip" notes. A new
  // sub-list has nothing on it yet.
  const targetId = target && 'id' in target ? target.id : null
  // Tagged with its list: useLiveQuery keeps the last answer while a new one
  // loads, so after switching lists the old list's rows must not count.
  const loaded = useLiveQuery(
    async () => (targetId == null ? undefined : { listId: targetId, rows: await db.items.where('listId').equals(targetId).toArray() }),
    [targetId],
  )
  const onTarget = loaded && loaded.listId === targetId ? loaded.rows : undefined

  const patch = (key: string, p: Partial<Row>) =>
    setRows((rs) => rs && rs.map((r) => (r.key === key ? { ...r, ...p } : r)))

  // An "or" line's other choice (#1086), switched here and saved to the recipe
  // with the Add, like the Soup Can chip. Saving on tap would rebuild every
  // row from the recipe and lose the ticks and sizes picked so far. The new
  // pick gets its own pantry check, list check and sizes.
  const switchRow = (r: Row) => {
    const ing = swapChoice(r.ing)
    const inPantry = !!keys && (isStaple(keys.stocked, ing) || isStaple(keys.staples, ing))
    if (open === r.key) setOpen(null)
    // The tick stays as the person left it, unless the pantry decides: a pick
    // already on hand starts unticked, and one replacing it starts ticked.
    const pick = inPantry || r.inPantry ? undefined : r.pick
    patch(r.key, { ing, answered: true, chosen: undefined, inPantry, pick })
  }

  const factorOf = (r: Row) => sources[r.s].factor

  /** What each row will put on the list right now. */
  const plans = useMemo(
    () => (rows ?? []).map((r) => buyLine(r.ing, sources[r.s].factor, r.chosen)),
    [rows, sources],
  )

  /** What the picked list already has for each row (#1114). */
  const fuzzy = !!main && !!KINDS[main.kind]?.sections
  const hits = useMemo(
    () =>
      targetId == null || !onTarget
        ? (rows ?? []).map(() => null)
        : onListAll(
            onTarget,
            (rows ?? []).map((r, k) => recipeListLine(r.ing, sources[r.s].factor, targetId, plans[k].plan)),
            fuzzy,
            // Only a line left to its default leans on the list's row.
            (k) => rows![k].pick === undefined && !rows![k].inPantry,
          ),
    [rows, plans, onTarget, targetId, fuzzy, sources],
  )

  const includes = (r: Row, k: number) => r.pick ?? (!r.inPantry && !hits[k]?.covers)
  const included = (rows ?? []).filter(includes)
  const unsized = (rows ?? []).filter((r, k) => includes(r, k) && plans[k].open === 'refine')

  // A new sub-list is named for the recipe, so it is offered for one recipe only.
  // A sub-list already named for it is offered as itself, not made twice.
  const single = sources.length === 1 ? sources[0].recipe : null
  const recipeSub = single && subs.find((l) => norm(l.name) === norm(single.title))
  const choices: Array<{ key: string; label: string; to: Target }> = main
    ? [
        { key: String(main.id), label: main.name, to: { id: main.id!, name: main.name } },
        ...subs.map((l) => ({ key: String(l.id), label: l.name, to: { id: l.id!, name: l.name } as Target })),
        ...(single && !recipeSub
          ? [{ key: 'new', label: `New: ${titleCase(single.title)}`, to: { newSub: single.title } as Target }]
          : []),
      ]
    : []
  const isOn = (t: Target) =>
    !!target && ('newSub' in t ? 'newSub' in target : 'id' in target && target.id === t.id)
  const targetName = target && 'id' in target ? target.name : ''

  const store = (readSetting('mise.store') ?? '').trim()
  const area = (readSetting('mise.area') ?? '').trim()

  /** Ask the model about the lines the table can't size; options by row key. */
  const refine = async (targets: Row[]): Promise<Map<string, RefineOption>> => {
    const items = targets.map((r) => ({
      canonicalKey: r.ing.canonicalKey,
      displayName: buyName(r.ing.displayName, r.ing),
      unit: r.ing.unit,
      quantity: buyQuantity(r.ing, factorOf(r)) ?? undefined,
    }))
    const res = await refineItems(store, items, area)
    const byKey = new Map(res.map((x) => [x.canonicalKey, x.options]))
    const out = new Map<string, RefineOption>()
    for (const r of targets) {
      const first = byKey.get(r.ing.canonicalKey)?.[0]
      if (first) out.set(r.key, first)
    }
    return out
  }

  /** A Soup Can answer or a swap is the recipe's too: save it so it is set next time. */
  const saveAnswers = async () => {
    for (const [s, { recipe }] of sources.entries()) {
      const answers = (rows ?? []).filter((r) => r.s === s && r.answered)
      if (!answers.length || recipe.id == null) continue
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
  }

  const commit = async (refined?: Map<string, RefineOption>) => {
    if (!rows || !target || !main) return
    const made = 'newSub' in target
    const to = made
      ? { id: await createSubList(main, target.newSub), name: target.newSub.trim() || 'Saved for Later' }
      : target
    const fileAisle = await aisleFiler()
    const lines: NewItem[] = []
    rows.forEach((r, k) => {
      if (!includes(r, k)) return
      const picked = refined?.get(r.key)
      const pack = picked ? fromOption(picked) : plans[k].plan
      const extra = picked ? { detail: picked.label, section: picked.section as Section } : undefined
      lines.push(fileAisle(recipeListLine(r.ing, factorOf(r), to.id, pack, extra)))
    })
    let result: Awaited<ReturnType<typeof addWithUndo>>
    try {
      result = await addWithUndo(to.id, lines)
    } catch (e) {
      if (made) await dropIfEmpty(to.id)
      throw e
    }
    const { added, undo } = result
    await saveAnswers()
    // A sub-list this Add made goes with its lines.
    const undoAll = made ? () => undo().then(() => dropIfEmpty(to.id)) : undo
    onDone(`Added ${added} to ${to.name}`, to, undoAll)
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

  // Wait for the picked list's rows, so a covered line can't slip in unticked-to-be.
  const ready = !busy && !!rows && included.length > 0 && !!target && (targetId == null || !!onTarget)

  return (
    <Sheet className="add-recipe" label={title} onClose={onClose}>
      <h3 className="sheet-title">{title}</h3>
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
          const factor = factorOf(r)
          const recipeSays = recipeAmount(r.ing, factor)
          const soup = soupCanToggle(r.ing)
          const sizes = pack && b.sizes.length > 1 ? b.sizes : []
          const canOpen = sizes.length > 0 || !!soup
          const expanded = open === r.key && canOpen
          const on = includes(r, k)
          const hit = hits[k]
          const buys = pack && formatBuy(pack)
            ? formatBuy(pack)
            : b.loose
              ? recipeAmount(b.loose, 1)
              : b.anySize
                ? 'Any size'
                : // No pack: buy the amount itself, at the top of a range.
                  recipeAmount({ quantity: r.ing.quantityMax ?? r.ing.quantity, unit: r.ing.unit }, factor) || 'As listed'
          // With two or more recipes, each one's lines sit under its title.
          const heading = sources.length > 1 && (k === 0 || rows![k - 1].s !== r.s)
          return (
            <div key={r.key} className="rev-wrap">
              {heading && <h4 className="rev-group">{titleCase(sources[r.s].recipe.title)}</h4>}
              <div className={on ? 'rev-row on' : 'rev-row'}>
                <button
                  className="rev-check"
                  aria-label={`${on ? 'Leave out' : 'Include'} ${buyName(r.ing.displayName, r.ing)}`}
                  onClick={() => patch(r.key, { pick: !on })}
                >
                  {on && <Icon name="check" size={15} strokeWidth={3} />}
                </button>
                <div className="rev-body">
                  <div className="rev-top">
                    <span className="rev-name">
                      {titleCase(buyName(r.ing.displayName, r.ing))}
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
                        onClick={() => setOpen(expanded ? null : r.key)}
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
                  {hit && <p className="rev-on-list">{onListNote(hit, targetName, buyName(r.ing.displayName, r.ing))}</p>}

                  {expanded && (
                    <div className="buy-chips">
                      {soup && (
                        <button
                          className={soup.on ? 'chip on' : 'chip'}
                          aria-pressed={soup.on}
                          title="The recipe measures with the condensed soup's can"
                          onClick={() => patch(r.key, { ing: soup.line, answered: true, chosen: undefined })}
                        >
                          Soup Can
                        </button>
                      )}
                      {sizes.map((s) => {
                        const picked = sameSize(s, pack)
                        return (
                          <button
                            key={`${s.size}${s.unit}${s.packaging}`}
                            className={picked ? 'chip on' : 'chip'}
                            aria-pressed={picked}
                            onClick={() => patch(r.key, { chosen: s })}
                          >
                            {formatBuy({ sizeAmount: s.size, sizeUnit: s.unit, packaging: s.packaging })}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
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
