import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { canonicalize, db, type Recipe, type RecipeChoice, type RecipeIngredient, type Section } from './db'
import { methodsOf, newMethodId, settleMethods } from './methods'
import { SECTIONS } from './sections'
import { Icon } from './Icon'
import { useDialog } from './ds/useDialog'
import { BackLayer } from './BackLayer'
import { Sheet } from './Sheet'
import { SplitStepsSheet } from './SplitStepsSheet'
import { draftKey } from './draft'
import { editedCount } from './buy'

/**
 * Edit a saved recipe in place.
 *
 * Structured, one row per ingredient, not a textarea. An ingredient is more
 * than its line of text — it carries an aisle, a merge key, whether it is
 * optional, and sometimes the pack to buy — and round-tripping it through
 * "2 cup flour" would throw all of that away. Before this there was no edit at
 * all: a bad parse meant capturing the whole recipe again.
 *
 * A full-screen view rather than a sheet, for the same reason Refine is one: a
 * tall bottom sheet in the installed app left its lower controls untappable.
 */
type Row = RecipeIngredient & {
  key: number
  qtyText: string
  origName: string
  origAmount: string
  /** The other choice of an "or" line (#1084), edited like a line of its own. */
  orRow?: Row
}

let nextKey = 1
const amountText = (qtyText: string, unit?: string) => `${qtyText.trim()}|${(unit ?? '').trim()}`
const toRow = (i: RecipeIngredient): Row => {
  const qtyText = i.quantity != null ? String(i.quantity) : ''
  const { or, ...line } = i
  return {
    ...line,
    key: nextKey++,
    qtyText,
    origName: i.displayName,
    origAmount: amountText(qtyText, i.unit),
    ...(or ? { orRow: toRow(or) } : {}),
  }
}

/** A row back into an ingredient. Exported for the tests.
 *
 * The merge key follows the name only when the name changed: renaming
 * "3 pepper blend cheese" to "Monterey Jack" makes it a different grocery, but
 * an untouched row keeps the key it had, which is often broader than its name
 * ("chicken breast" for "boneless skinless chicken breasts") and is what lets
 * two recipes' chicken merge on one line. */
export function fromRow(r: Row): RecipeIngredient | null {
  const { key: _k, qtyText, origName, origAmount, orRow, ...rest } = r
  const name = rest.displayName.trim()
  if (!name) return null
  const q = qtyText.trim() === '' ? undefined : Number(qtyText.trim().replace(',', '.'))
  // A pack Mise estimated was sized for the old amount ("1 Velveeta" is one
  // block; edited to 2 it still planned one), so it goes, and the line is a
  // new question: Standardize refills it from the table, a learned size or
  // the model (#877). A pack the recipe stated stays: it says what to buy,
  // and its count follows the new amount (#894).
  const amountChanged = amountText(qtyText, rest.unit) !== origAmount
  const repack = amountChanged && rest.sizeEstimated
    ? { buyCount: undefined, sizeAmount: undefined, sizeUnit: undefined, packaging: undefined, sizeEstimated: undefined, estimateAsked: undefined }
    : {}
  const quantity = q != null && Number.isFinite(q) && q > 0 ? q : undefined
  const unit = rest.unit?.trim() || undefined
  const [wasQty, wasUnit] = origAmount.split('|')
  const recount = amountChanged && !rest.sizeEstimated
    ? { buyCount: editedCount({ quantity: Number(wasQty.replace(',', '.')) || undefined, unit: wasUnit }, { ...rest, displayName: name, quantity, unit }) }
    : {}
  return {
    ...rest,
    ...repack,
    ...recount,
    displayName: name,
    canonicalKey: name === origName.trim() && rest.canonicalKey ? rest.canonicalKey : canonicalize(name),
    quantity,
    unit,
    // The editor has one amount box, so a typed amount replaces the range: the
    // old top would still be what buyQuantity buys for (#1591).
    quantityMax: amountChanged ? undefined : rest.quantityMax,
    optional: rest.optional || undefined,
    // An amount typed by hand is the cook's, not Mise's estimate (#774).
    amountEstimated: rest.amountEstimated && !amountChanged ? true : undefined,
    // A renamed line is a new question for Standardize, as is a dropped pack.
    estimateAsked: rest.estimateAsked && name === origName.trim() && !('estimateAsked' in repack) ? true : undefined,
    // The other choice saves by the same rules; one left blank is no choice.
    or: orRow ? choiceFromRow(orRow) : undefined,
  }
}

function choiceFromRow(r: Row): RecipeChoice | undefined {
  const line = fromRow({ ...r, orRow: undefined })
  if (!line) return undefined
  const { optional: _o, or: _r, ...choice } = line
  return choice
}

export type { Row as EditorRow }
export { toRow }

/** A method as the editor holds it (#1029): text fields as typed. */
type MethodDraft = {
  id: string
  name: string
  pros: string
  cons: string
  rows: Row[]
  instructions: string
  tips: string
}

const blankMethod = (instructions = ''): MethodDraft => ({
  id: newMethodId(),
  name: '',
  pros: '',
  cons: '',
  rows: [],
  instructions,
  tips: '',
})

const splitTips = (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean)
const fromRows = (rows: Row[]) => rows.map(fromRow).filter((i): i is RecipeIngredient => i !== null)

type RowsUpdate = (fn: (rs: Row[]) => Row[]) => void

export function RecipeEditor({ recipe, onClose }: { recipe: Recipe; onClose: () => void }) {
  // Escape goes to Split Steps while it is open (#1002), never past it to the
  // editor, which would close with the draft unsaved. A stable handler, since
  // useDialog moves focus whenever its handler changes.
  const escRef = useRef(onClose)
  const onEscape = useCallback(() => escRef.current(), [])
  const dialogRef = useDialog(onEscape)
  const had = methodsOf(recipe)
  const [title, setTitle] = useState(recipe.title)
  const [servings, setServings] = useState(recipe.servings ? String(recipe.servings) : '')
  const [rows, setRows] = useState<Row[]>(() => recipe.ingredients.map(toRow))
  // The swap row just added by Add Swap (#1086), whose name takes the cursor.
  const [focusSwap, setFocusSwap] = useState<number | null>(null)
  // With methods, `instructions` is only their text copy (methods.ts), not steps of its own.
  const [instructions, setInstructions] = useState(had.length ? '' : (recipe.instructions ?? ''))
  const [tips, setTips] = useState((recipe.tips ?? []).join('\n'))
  const [methods, setMethods] = useState<MethodDraft[]>(() =>
    had.map((m) => ({
      id: m.id,
      name: m.name,
      pros: m.pros ?? '',
      cons: m.cons ?? '',
      rows: m.ingredients.map(toRow),
      instructions: m.instructions ?? '',
      tips: (m.tips ?? []).join('\n'),
    })),
  )
  const [saving, setSaving] = useState(false)
  // Which steps Split Steps is open on (#1002): the plain recipe's, or a method's id.
  const [splitting, setSplitting] = useState<{ method?: string } | null>(null)
  // Leaving with changes asks first (#1117): the back arrow, Escape and the
  // phone's Back all used to drop the draft without a word. Unchanged means
  // the same as when the editor opened, so typing a letter and deleting it
  // leaves without a question.
  const draft = draftKey({ title, servings, rows, instructions, tips, methods })
  const [opened] = useState(draft)
  const dirty = draft !== opened
  const [asking, setAsking] = useState(false)
  const leave = () => (dirty ? setAsking(true) : onClose())
  const behind = splitting !== null || asking
  useEffect(() => {
    escRef.current = splitting ? () => setSplitting(null) : asking ? () => setAsking(false) : leave
  })
  // Back takes the editor's history entry even when it only asks, so the
  // layer is mounted again (`backGen`) to get a new one, as in Cook Mode.
  // Split Steps has its own layer on top, so Back closes it first.
  const [backGen, setBackGen] = useState(0)
  const onBack = () => {
    if (asking) setAsking(false)
    else if (dirty) setAsking(true)
    else return onClose()
    setBackGen((g) => g + 1)
  }

  const patchMethod = (id: string, p: Partial<MethodDraft>) =>
    setMethods((ms) => ms.map((m) => (m.id === id ? { ...m, ...p } : m)))
  const methodRows = (id: string): RowsUpdate => (fn) =>
    setMethods((ms) => ms.map((m) => (m.id === id ? { ...m, rows: fn(m.rows) } : m)))
  const move = (id: string, by: -1 | 1) =>
    setMethods((ms) => {
      const i = ms.findIndex((m) => m.id === id)
      const j = i + by
      if (i < 0 || j < 0 || j >= ms.length) return ms
      const next = [...ms]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  // The last method removed goes back into the plain recipe, as a save would
  // fold it (settleMethods), so its steps and lines are not lost.
  const removeMethod = (id: string) => {
    const last = methods.length === 1 ? methods[0] : null
    if (last?.id === id) {
      setRows((rs) => [...rs, ...last.rows])
      setInstructions(last.instructions)
      setTips((t) => [t, last.tips].filter((x) => x.trim()).join('\n'))
      setMethods([])
    } else setMethods((ms) => ms.filter((x) => x.id !== id))
  }
  // Splitting a plain recipe: its steps become the first method's, and a
  // second, blank one is there to fill in.
  const split = () => {
    setMethods([blankMethod(instructions), blankMethod()])
    setInstructions('')
  }

  const canSave =
    title.trim().length > 0 &&
    (rows.some((r) => r.displayName.trim()) || methods.some((m) => m.rows.some((r) => r.displayName.trim())))

  const save = async () => {
    if (!canSave || recipe.id == null) return
    setSaving(true)
    await db.recipes.update(recipe.id, {
      title: title.trim(),
      servings: servings.trim() ? Number(servings) || 0 : 0,
      ...settleMethods({
        ingredients: fromRows(rows),
        instructions,
        tips: splitTips(tips),
        methods: methods.map((m) => ({
          id: m.id,
          name: m.name,
          pros: m.pros,
          cons: m.cons,
          ingredients: fromRows(m.rows),
          instructions: m.instructions,
          tips: splitTips(m.tips),
        })),
      }),
    })
    onClose()
  }

  /** Amount, unit, name and aisle: a line's cells, and its other choice's.
   *  `focus` puts the cursor in the name: a swap just added is typed into next. */
  const cells = (r: Row, patch: (p: Partial<Row>) => void, nameCap: string, focus = false) => (
    <>
      <label className="cell ed-qty">
        <span className="cell-cap">Amount</span>
        <input
          className="field"
          inputMode="decimal"
          value={r.qtyText}
          onChange={(e) => patch({ qtyText: e.target.value })}
        />
      </label>
      <label className="cell ed-unit">
        <span className="cell-cap">Unit</span>
        <input
          className="field"
          value={r.unit ?? ''}
          onChange={(e) => patch({ unit: e.target.value })}
        />
      </label>
      <label className="cell ed-name">
        <span className="cell-cap">{nameCap}</span>
        <input
          className="field"
          value={r.displayName}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- only right after Add Swap, which the cook just tapped
          autoFocus={focus}
          onChange={(e) => patch({ displayName: e.target.value })}
        />
      </label>
      <select
        className="field ed-section"
        aria-label={nameCap === 'Ingredient' ? 'Aisle' : 'Aisle for the swap'}
        value={r.section}
        onChange={(e) => patch({ section: e.target.value as Section })}
      >
        {SECTIONS.map((s) => (
          <option key={s.key} value={s.key}>
            {s.label}
          </option>
        ))}
      </select>
    </>
  )

  const rowEditor = (r: Row, update: RowsUpdate) => {
    const patch = (p: Partial<Row>) => update((rs) => rs.map((x) => (x.key === r.key ? { ...x, ...p } : x)))
    // The other choice (#1084) edits in place under its line.
    const patchOr = (p: Partial<Row>) =>
      update((rs) => rs.map((x) => (x.key === r.key && x.orRow ? { ...x, orRow: { ...x.orRow, ...p } } : x)))
    // Add Swap and Remove Swap (#1086) sit in the line itself, with no row of
    // their own. Focus follows: into the new swap's name, or back to Add Swap.
    const addSwap = () => {
      const orRow = toRow({ displayName: '', canonicalKey: '', section: r.section })
      setFocusSwap(orRow.key)
      patch({ orRow })
    }
    const removeSwap = () => {
      patch({ orRow: undefined })
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-add-swap="${r.key}"]`)?.focus())
    }
    return (
      <div key={r.key} className="ed-line">
        <div className="ed-row">
          {cells(r, patch, 'Ingredient')}
          <button
            className="ed-del"
            onClick={() => update((rs) => rs.filter((x) => x.key !== r.key))}
            aria-label={`Remove ${r.displayName || 'ingredient'}`}
          >
            <Icon name="x" size={16} />
          </button>
          <div className="ed-tools">
            {/* A checkbox that says what it is: the old toggle's label was its state
                in lowercase ("main" / "optional") and read as a tag (#1034). */}
            <label className="ed-opt">
              <input
                type="checkbox"
                checked={!!r.optional}
                onChange={(e) => patch({ optional: e.target.checked || undefined })}
              />
              Optional
            </label>
            {!r.orRow && (
              <button
                className="ed-swap"
                data-add-swap={r.key}
                aria-label={`Add Swap for ${r.displayName || 'this ingredient'}`}
                onClick={addSwap}
              >
                <Icon name="swap" size={15} strokeWidth={2.2} /> Add Swap
              </button>
            )}
          </div>
        </div>
        {r.orRow && (
          <div className="ed-row ed-or">
            {cells(r.orRow, patchOr, 'Swap', r.orRow.key === focusSwap)}
            <button
              className="ed-swap ed-or-del"
              onClick={removeSwap}
              aria-label={`Remove Swap for ${r.displayName || 'this ingredient'}`}
            >
              Remove Swap
            </button>
          </div>
        )}
      </div>
    )
  }

  /** One ingredient list: the main lines, then the optional ones. */
  const rowsBlock = (list: Row[], update: RowsUpdate, label: string) => {
    const addRow = (optional: boolean) =>
      update((rs) => [
        ...rs,
        toRow({ displayName: '', canonicalKey: '', section: 'other' as Section, optional: optional || undefined }),
      ])
    return (
      <>
        <label className="form-label">{label}</label>
        {list.filter((r) => !r.optional).map((r) => rowEditor(r, update))}
        <button className="ghost ed-add" onClick={() => addRow(false)}>
          <Icon name="plus" size={16} /> Add Ingredient
        </button>

        <label className="form-label">Optional, by taste</label>
        {list.filter((r) => r.optional).map((r) => rowEditor(r, update))}
        <button className="ghost ed-add" onClick={() => addRow(true)}>
          <Icon name="plus" size={16} /> Add Optional
        </button>
      </>
    )
  }

  // Offered under any steps with more than nothing in them. The sheet only
  // changes the field; Save Changes is still what writes the recipe.
  const splitButton = (text: string, target: { method?: string }) =>
    text.trim() ? (
      <button className="ghost ed-add ed-split-steps" onClick={() => setSplitting(target)}>
        <Icon name="list" size={16} /> Split Steps
      </button>
    ) : null
  const splitText = splitting
    ? splitting.method
      ? (methods.find((m) => m.id === splitting.method)?.instructions ?? '')
      : instructions
    : ''

  // On the body, not inside the app: the estate bar is a sticky sibling above
  // everything in `.app` (z-index 50 over an isolated `.app`), so inside it
  // this view's head, close button and all, sat under the bar on a phone
  // (#1035, #1004; Cook Mode did the same in #999).
  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="editor-title"
      tabIndex={-1}
      className="fullview recipe-editor"
    >
      {/* While Split Steps is open, everything behind it is inert, so Tab can't
          leave the sheet for a control under the scrim (#1002). */}
      <BackLayer key={backGen} onBack={onBack} />
      <div className="fullview-head" inert={behind}>
        <button className="icon-back" onClick={leave} aria-label="Cancel editing">
          <Icon name="back" size={22} />
        </button>
        <h2 className="detail-title" id="editor-title">
          Edit Recipe
        </h2>
      </div>

      <div className="fullview-body" inert={behind}>
        <label className="form-label" htmlFor="ed-title">Name</label>
        <input id="ed-title" className="field name-field" value={title} onChange={(e) => setTitle(e.target.value)} />
        <label className="form-label" htmlFor="ed-servings">Servings</label>
        <input
          id="ed-servings"
          className="field"
          inputMode="numeric"
          value={servings}
          onChange={(e) => setServings(e.target.value)}
        />

        {rowsBlock(rows, setRows, methods.length ? 'Ingredients every method uses' : 'Ingredients')}

        {methods.length === 0 && (
          <>
            <label className="form-label" htmlFor="ed-steps">Steps, one per line</label>
            <textarea
              id="ed-steps"
              className="field textarea ed-steps"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
            {splitButton(instructions, {})}
          </>
        )}
        <label className="form-label" htmlFor="ed-tips">
          {methods.length ? 'Tips for every method, one per line' : 'Tips, one per line'}
        </label>
        <textarea id="ed-tips" className="field textarea" value={tips} onChange={(e) => setTips(e.target.value)} />

        {methods.length === 0 ? (
          <div className="ed-split">
            <button className="ghost ed-add" onClick={split}>
              <Icon name="plus" size={16} /> Split Into Methods
            </button>
            <p className="ed-note">For one dish cooked more than one way. Each method gets its own steps and extra ingredients.</p>
          </div>
        ) : (
          <>
            <h3 className="ed-methods-head">Methods</h3>
            {methods.map((m, n) => (
              <section key={m.id} className="ed-method" aria-label={m.name.trim() || `Method ${n + 1}`}>
                <div className="ed-method-bar">
                  <span className="ed-method-num">Method {n + 1}</span>
                  <button className="ed-method-btn" onClick={() => move(m.id, -1)} disabled={n === 0}>
                    Move Up
                  </button>
                  <button className="ed-method-btn" onClick={() => move(m.id, 1)} disabled={n === methods.length - 1}>
                    Move Down
                  </button>
                  <button
                    className="ed-method-btn danger"
                    onClick={() => removeMethod(m.id)}
                  >
                    Remove
                  </button>
                </div>
                <label className="form-label" htmlFor={`ed-m-name-${m.id}`}>Method name</label>
                <input
                  id={`ed-m-name-${m.id}`}
                  className="field"
                  value={m.name}
                  onChange={(e) => patchMethod(m.id, { name: e.target.value })}
                />
                <label className="form-label" htmlFor={`ed-m-pros-${m.id}`}>Pros</label>
                <input
                  id={`ed-m-pros-${m.id}`}
                  className="field"
                  value={m.pros}
                  onChange={(e) => patchMethod(m.id, { pros: e.target.value })}
                />
                <label className="form-label" htmlFor={`ed-m-cons-${m.id}`}>Cons</label>
                <input
                  id={`ed-m-cons-${m.id}`}
                  className="field"
                  value={m.cons}
                  onChange={(e) => patchMethod(m.id, { cons: e.target.value })}
                />
                {rowsBlock(m.rows, methodRows(m.id), 'Ingredients only this method uses')}
                <label className="form-label" htmlFor={`ed-m-steps-${m.id}`}>Steps, one per line</label>
                <textarea
                  id={`ed-m-steps-${m.id}`}
                  className="field textarea ed-steps"
                  value={m.instructions}
                  onChange={(e) => patchMethod(m.id, { instructions: e.target.value })}
                />
                {splitButton(m.instructions, { method: m.id })}
                <label className="form-label" htmlFor={`ed-m-tips-${m.id}`}>Tips for this method, one per line</label>
                <textarea
                  id={`ed-m-tips-${m.id}`}
                  className="field textarea"
                  value={m.tips}
                  onChange={(e) => patchMethod(m.id, { tips: e.target.value })}
                />
              </section>
            ))}
            {methods.length === 1 && (
              <p className="ed-note">With one method, Mise saves a plain recipe and adds the method’s steps and ingredients to the rest.</p>
            )}
            <button className="ghost ed-add" onClick={() => setMethods((ms) => [...ms, blankMethod()])}>
              <Icon name="plus" size={16} /> Add a Method
            </button>
          </>
        )}
      </div>

      <div className="fullview-foot" inert={behind}>
        <button className="primary" onClick={save} disabled={!canSave || saving}>
          Save Changes
        </button>
      </div>
      {splitting && splitText.trim() && (
        <SplitStepsSheet
          title={title.trim() || recipe.title}
          text={splitText}
          onUse={(next) =>
            splitting.method ? patchMethod(splitting.method, { instructions: next }) : setInstructions(next)
          }
          onClose={() => setSplitting(null)}
        />
      )}
      {asking && (
        <Sheet className="leave-sheet" label="Discard your changes" onClose={() => setAsking(false)}>
          <h3 className="sheet-title">Discard Your Changes?</h3>
          <p className="review-hint">Your changes to this recipe aren't saved yet.</p>
          <button className="primary" onClick={() => setAsking(false)}>
            Keep Editing
          </button>
          <button className="ghost" onClick={onClose}>
            Discard Changes
          </button>
        </Sheet>
      )}
    </div>,
    document.body,
  )
}
