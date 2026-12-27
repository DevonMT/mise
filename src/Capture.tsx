import { useRef, useState } from 'react'
import type { ListKind, Section } from './db'
import { KINDS } from './kinds'
import { SECTIONS } from './sections'
import { addItem, formatBuy, packCount } from './list'
import {
  parseCapture,
  getStapleKeys,
  isStaple as isStapleLine,
  fileToDataUrl,
  type ParsedItem,
  type ParseResult,
} from './parse'
import { freeTitle, recipeFromParse, sameTitleRecipe, saveRecipeFromParse, type SameTitleChoice } from './recipes'
import { SameTitleAsk, type SameTitleQuestion } from './SameTitleAsk'
import { planPlainPaste } from './plainPaste'
import { defaultGroceryListId, getInStockKeys } from './lists'
import { Icon } from './Icon'
import { Sheet } from './Sheet'
import { Field } from './Field'
import { useAiEnabled } from './edition'
import { shareHashIn } from './share'
import { titleCase } from './titleCase'
import { buyName } from './buyName'

/**
 * A pasted Mise share link goes to the import screen, not the parser. App's
 * hashchange listener decodes it and opens ImportSheet. replaceState, not
 * `location.hash =`: a pushed entry would throw off back.ts, which keeps
 * exactly one history entry per open layer. Returns true when it took the text.
 */
function openShareLink(text: string): boolean {
  const hash = shareHashIn(text)
  if (!hash) return false
  history.replaceState(history.state, '', hash)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  return true
}

type Stage = 'input' | 'loading' | 'review' | 'error'
export type CaptureMode = 'text' | 'url' | 'image'

interface Row {
  displayName: string
  canonicalKey: string
  quantityStr: string
  unit: string | null
  /** Pack the source named ("2 (10½ oz) cans"), or a recipe's standard size
   *  filled by packSizes.ts / the model (sizeEstimated). Undefined when neither. */
  buyCount?: number
  sizeAmount?: number
  sizeUnit?: string
  packaging?: string
  /** Plain paste: buyCount is the catalogue's pack as filed, not a container count from the source. */
  plain?: boolean
  /** Mise filled the size / the amount in (#774); shown as "≈". */
  sizeEstimated?: boolean
  amountEstimated?: boolean
  section: Section
  include: boolean
  isStaple: boolean
  inPantry: boolean
  optional: boolean
}

export function CaptureSheet({
  listId,
  mode,
  forRecipe = false,
  seed,
  onClose,
}: {
  listId: number
  mode: CaptureMode
  /** Opened from the Recipes tab: the library is the goal, so lead with
   *  "Save recipe" and send any list items to a grocery list, not `listId`. */
  forRecipe?: boolean
  /** A link already in hand (Android's share sheet) — fills the field, runs nothing. */
  seed?: string
  onClose: () => void
}) {
  const [stage, setStage] = useState<Stage>('input')
  const [content, setContent] = useState(seed ?? '') // text, url, or image data-URL
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [parsed, setParsed] = useState<ParseResult | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  // The rows came from plain code (no model), so the review hint says so.
  const [plain, setPlain] = useState(false)
  const aiOn = useAiEnabled()
  const fileRef = useRef<HTMLInputElement>(null)

  const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const dataUrl = await fileToDataUrl(file)
    setContent(dataUrl)
    setPreview(dataUrl)
  }

  const isRecipe = parsed?.sourceType === 'recipe'
  /** A row's name on the list: a recipe's prep stays in the recipe (#1565), a typed list keeps its words. */
  const listName = (r: { displayName: string; unit: string | null; packaging?: string | null }) =>
    isRecipe ? buyName(r.displayName, r) : r.displayName

  /** Paste with no model: the same review step, filled by plainPaste.ts. */
  const runPlain = async () => {
    if (!content.trim()) return
    if (openShareLink(content)) return onClose()
    setError('')
    try {
      const planned = await planPlainPaste(content)
      setPlain(true)
      setParsed(null)
      setRows(
        planned.map((p) => ({
          displayName: p.displayName,
          canonicalKey: p.canonicalKey,
          quantityStr: p.quantity != null ? String(p.quantity) : '',
          unit: p.unit ?? null,
          buyCount: p.buyCount,
          sizeAmount: p.sizeAmount,
          sizeUnit: p.sizeUnit,
          packaging: p.packaging,
          plain: true,
          section: p.section,
          include: true,
          isStaple: false,
          inPantry: false,
          optional: false,
        })),
      )
      if (planned.length) setStage('review')
      else {
        setError('Mise found no items in that. Put each item on its own line.')
        setStage('error')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setStage('error')
    }
  }

  const run = async () => {
    if (!content.trim()) return
    if (mode !== 'image' && openShareLink(content)) return onClose()
    setPlain(false)
    setStage('loading')
    setError('')
    try {
      const [result, staples, stocked] = await Promise.all([
        parseCapture({ type: mode, content }),
        getStapleKeys(),
        getInStockKeys(),
      ])
      // A pasted list is what you typed, so only a recipe's lines are held
      // back for being in the pantry (the same rule as addRecipeToList).
      const recipe = result.sourceType === 'recipe'
      const built: Row[] = result.items.map((it: ParsedItem) => {
        const isStaple = isStapleLine(staples, it)
        const inPantry = recipe && !isStaple && isStapleLine(stocked, it)
        const optional = Boolean(it.optional)
        return {
          displayName: it.displayName,
          canonicalKey: it.canonicalKey,
          quantityStr: it.quantity != null ? String(it.quantity) : '',
          unit: it.unit,
          buyCount: it.buyCount ?? undefined,
          sizeAmount: it.sizeAmount ?? undefined,
          sizeUnit: it.sizeUnit ?? undefined,
          packaging: it.packaging ?? undefined,
          sizeEstimated: it.sizeEstimated || undefined,
          amountEstimated: it.amountEstimated || undefined,
          section: it.section,
          // Staples, pantry stock and recipe-optional items are pre-skipped but
          // toggleable.
          include: !isStaple && !inPantry && !optional,
          isStaple,
          inPantry,
          optional,
        }
      })
      setParsed(result)
      setRows(built)
      setStage(built.length ? 'review' : 'error')
      if (!built.length) setError('Mise found no grocery items in that. Check the photo or text and try again.')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setStage('error')
    }
  }

  // A recipe you already have by title (#1115): the question, and the save
  // waiting on its answer. Asked before anything is written, list rows
  // included, so Cancel leaves everything as it was.
  const [ask, setAsk] = useState<(SameTitleQuestion & { go: (c: SameTitleChoice) => Promise<void> }) | null>(null)
  const [asking, setAsking] = useState(false)
  const askFirst = async (go: (choice?: SameTitleChoice) => Promise<void>) => {
    if (asking) return
    setAsking(true)
    try {
      const recipe = parsed ? recipeFromParse(parsed) : null
      const same = recipe ? await sameTitleRecipe(recipe) : null
      if (recipe && same && !same.unchanged)
        setAsk({ id: same.id, title: same.title, copyTitle: await freeTitle(recipe.title), go })
      else await go()
    } finally {
      setAsking(false)
    }
  }
  const answer = async (choice: SameTitleChoice) => {
    if (!ask || asking) return
    setAsking(true)
    try {
      await ask.go(choice)
    } finally {
      setAsking(false)
    }
  }

  const commit = async (choice?: SameTitleChoice) => {
    // Recipe ingredients belong on a grocery list — when captured from the
    // Recipes tab the active list could be a pantry or task list.
    const target = forRecipe ? ((await defaultGroceryListId(listId)) ?? listId) : listId
    for (const r of rows) {
      if (!r.include) continue
      const qty = r.quantityStr.trim() ? Number(r.quantityStr) : undefined
      // An amount Mise estimated stays on the recipe, so the list line merges
      // with what is already there (see listAmount). Editing it makes it the cook's.
      const quantity = r.amountEstimated ? undefined : Number.isFinite(qty as number) ? qty : undefined
      await addItem({
        listId: target,
        displayName: listName(r),
        canonicalKey: r.canonicalKey,
        quantity,
        unit: r.amountEstimated ? undefined : (r.unit ?? undefined),
        section: r.section,
        // When the line has a pack (named or estimated), buyCount *is* the container count — so
        // editing the qty here ("2 cans" → "3") has to carry into what you buy.
        buyCount: r.plain ? r.buyCount : r.buyCount != null ? packCount(quantity ?? r.buyCount) : undefined,
        sizeAmount: r.sizeAmount,
        sizeUnit: r.sizeUnit,
        packaging: r.packaging,
      })
    }
    if (parsed) await saveRecipeFromParse(parsed, choice)
    onClose()
  }

  const saveRecipeOnly = async (choice?: SameTitleChoice) => {
    if (parsed) await saveRecipeFromParse(parsed, choice)
    onClose()
  }

  const includedCount = rows.filter((r) => r.include).length
  const patch = (i: number, next: Partial<Row>) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...next } : r)))

  const headingIcon = mode === 'url' ? 'link' : mode === 'image' ? 'camera' : 'clipboard'
  // No model for this account: Paste is plain code, with no parser round trip.
  const textOnly = mode === 'text' && !forRecipe && !aiOn
  const heading =
    mode === 'url'
      ? 'Paste a Recipe Link'
      : mode === 'image'
        ? 'Snap a Photo'
        : forRecipe
          ? 'Paste a Recipe'
          : 'Paste or Type a List'

  return (
    <Sheet className="capture" label="Add items" onClose={onClose}>
        {(stage === 'input' || stage === 'error') && (
          <>
            <h3 className="sheet-title">
              <Icon name={headingIcon} size={20} /> {heading}
            </h3>

            {mode === 'url' && (
              <Field id="capture-url" label="Recipe link">
                {(p) => (
                  <input
                    {...p}
                    className="field"
                    inputMode="url"
                    autoFocus
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && run()}
                  />
                )}
              </Field>
            )}

            {mode === 'text' && (
              <Field
                id="capture-text"
                label={forRecipe ? 'Recipe' : 'Items'}
                hint={
                  forRecipe
                    ? undefined
                    : textOnly
                      ? 'One item per line. Example: 2 lb ground beef'
                      : 'One item per line, or a whole recipe. Example: 2 lb ground beef'
                }
              >
                {(p) => (
                  <textarea
                    {...p}
                    className="field textarea"
                    autoFocus
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                  />
                )}
              </Field>
            )}

            {mode === 'image' && (
              <div className="photo-pick">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  hidden
                  onChange={onPickFile}
                />
                {preview ? (
                  <img className="photo-preview" src={preview} alt="preview" />
                ) : (
                  <div className="photo-empty">No photo yet</div>
                )}
                <button className="ghost" onClick={() => fileRef.current?.click()}>
                  <Icon name={preview ? 'refresh' : 'camera'} size={18} />
                  {preview ? 'Choose Another Photo' : 'Take or Choose a Photo'}
                </button>
              </div>
            )}

            {stage === 'error' && <p className="err-text">{error}</p>}
            {textOnly ? (
              <button className="primary" onClick={runPlain} disabled={!content.trim()}>
                <Icon name="check" size={18} /> Add These
              </button>
            ) : (
              <button className="primary" onClick={run} disabled={!content.trim()}>
                <Icon name="sparkle" size={18} /> Read It
              </button>
            )}
            {/* The model call failed (off the tailnet, server down): a typed
                list does not need it. */}
            {stage === 'error' && mode === 'text' && !forRecipe && !textOnly && (
              <button className="ghost" onClick={runPlain} disabled={!content.trim()} style={{ marginTop: 10 }}>
                Add It as Typed
              </button>
            )}
          </>
        )}

        {stage === 'loading' && (
          <div className="loading">
            <div className="spinner" />
            <p>{mode === 'image' ? 'Reading your photo…' : 'Reading your list…'}</p>
          </div>
        )}

        {stage === 'review' && ask && (
          <SameTitleAsk
            ask={ask}
            busy={asking}
            onReplace={() => answer({ replace: ask.id })}
            onKeepBoth={() => answer('keep-both')}
            onCancel={() => setAsk(null)}
          />
        )}

        {stage === 'review' && !ask && (
          <>
            <h3 className="sheet-title">
              {isRecipe && parsed?.recipeTitle ? `“${titleCase(parsed.recipeTitle)}”` : 'Review Items'}
            </h3>
            <p className="review-hint">
              {includedCount} of {rows.length} will be added. Tap the box to include or skip one.{' '}
              {plain
                ? 'Each aisle is where you put that item before, or Mise’s guess when it’s new.'
                : 'Always-on-hand items, pantry items, and optional extras start unchecked.'}
              {isRecipe && ' The recipe is saved to Recipes.'}
              {isRecipe && parsed?.tips && parsed.tips.length > 0 && (
                <>
                  {' '}
                  Saved {parsed.tips.length} tip{parsed.tips.length === 1 ? '' : 's'} with it.
                </>
              )}
            </p>
            <div className="review-list">
              {rows.map((r, i) => (
                <div key={i} className={r.include ? 'rev-row on' : 'rev-row'}>
                  <button
                    className="rev-check"
                    aria-label={`Include ${listName(r)}`}
                    aria-pressed={r.include}
                    onClick={() => patch(i, { include: !r.include })}
                  >
                    {r.include && <Icon name="check" size={15} strokeWidth={3} />}
                  </button>
                  <div className="rev-body">
                    <div className="rev-top">
                      <span className="rev-name">{titleCase(listName(r))}</span>
                      {r.isStaple && <span className="rev-tag">Always on Hand</span>}
                      {r.inPantry && <span className="rev-tag">In Pantry</span>}
                      {r.optional && <span className="rev-tag optional">Optional</span>}
                      {!r.plain && formatBuy(r) && (
                        <span className="rev-tag pack" title={r.sizeEstimated ? 'Standard size, estimated by Mise' : undefined}>
                          {/* copy-ok: unicode-deco the ≈ estimate mark (#774) is a symbol on amounts */}
                          {r.sizeEstimated ? '≈ ' : ''}
                          {formatBuy({ ...r, buyCount: undefined })}
                        </span>
                      )}
                      {r.amountEstimated && (
                        <span className="rev-tag" title="Amount estimated by Mise">
                          {/* copy-ok: unicode-deco the ≈ estimate mark (#774) is a symbol on amounts */}
                          ≈ Amount
                        </span>
                      )}
                    </div>
                    <div className="rev-meta">
                      <label className="cell">
                        <span className="cell-cap">Amount</span>
                        <input
                          className="rev-qty"
                          inputMode="decimal"
                          value={r.quantityStr}
                          onChange={(e) => patch(i, { quantityStr: e.target.value, amountEstimated: false })}
                        />
                      </label>
                      <label className="cell">
                        <span className="cell-cap">Unit</span>
                        <input
                          className="rev-unit"
                          value={r.unit ?? ''}
                          onChange={(e) => patch(i, { unit: e.target.value || null, amountEstimated: false })}
                        />
                      </label>
                      <select
                        className="rev-sec"
                        aria-label={`Aisle for ${listName(r)}`}
                        value={r.section}
                        onChange={(e) => patch(i, { section: e.target.value as Section })}
                      >
                        {SECTIONS.map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {forRecipe && isRecipe ? (
              <>
                <button className="primary" onClick={() => askFirst(saveRecipeOnly)}>
                  <Icon name="book" size={18} /> Save Recipe
                </button>
                {includedCount > 0 && (
                  <button className="ghost" onClick={() => askFirst(commit)} style={{ marginTop: 10 }}>
                    Save &amp; Add {includedCount}
                  </button>
                )}
              </>
            ) : (
              <>
                <button className="primary" onClick={() => askFirst(commit)} disabled={!includedCount && !isRecipe}>
                  {includedCount ? `Add ${includedCount} to List` : 'Save Recipe'}
                </button>
                {isRecipe && includedCount > 0 && (
                  <button className="ghost" onClick={() => askFirst(saveRecipeOnly)} style={{ marginTop: 10 }}>
                    <Icon name="book" size={18} /> Save Recipe Only
                  </button>
                )}
              </>
            )}
          </>
        )}
    </Sheet>
  )
}

/** Small chooser shown when tapping the + FAB. What it offers depends on the
 *  kind of list you're on — a task list has no use for recipe parsing. */
export function AddMenu({
  kind,
  onPick,
  onClose,
}: {
  kind: ListKind
  onPick: (mode: 'one' | 'quick' | 'recipe' | CaptureMode) => void
  onClose: () => void
}) {
  const aiOn = useAiEnabled()
  const meta = KINDS[kind]
  return (
    <Sheet className="menu" label="Add to list" onClose={onClose}>
      {/* First, because on a meal plan it is the thing you came to do — and
          it is what makes "send the ingredients to a shopping list" able to
          find anything at all. */}
      {meta.fromRecipes && (
        <button className="menu-item" onClick={() => onPick('recipe')}>
          <Icon name="book" size={20} /> Choose a Recipe
        </button>
      )}
      {meta.kind !== 'tasks' && !meta.fromRecipes && (
        <button className="menu-item" onClick={() => onPick('quick')}>
          <Icon name="star" size={20} /> Quick Add
        </button>
      )}
      <button className="menu-item" onClick={() => onPick('one')}>
        <Icon name="edit" size={20} /> {meta.due ? 'Type a Task' : 'Type an Item'}
      </button>
      {aiOn && meta.recipes && (
        <button className="menu-item" onClick={() => onPick('image')}>
          <Icon name="camera" size={20} /> Snap a Photo
        </button>
      )}
      {/* Pasting a list needs no model, so it stays when the AI is off. */}
      {meta.recipes && (
        <button className="menu-item" onClick={() => onPick('text')}>
          <Icon name="clipboard" size={20} /> {aiOn ? 'Paste a List or Recipe' : 'Paste a List'}
        </button>
      )}
      {aiOn && meta.recipes && (
        <button className="menu-item" onClick={() => onPick('url')}>
          <Icon name="link" size={20} /> From a Recipe Link
        </button>
      )}
    </Sheet>
  )
}

/** Ways to add a recipe from the Recipes tab. Only shown when AI capture is on;
 *  in Lite there's just the manual form, opened directly. */
export function AddRecipeMenu({
  onPick,
  onClose,
}: {
  onPick: (mode: 'manual' | CaptureMode) => void
  onClose: () => void
}) {
  return (
    <Sheet className="menu" label="Menu" onClose={onClose}>
      <button className="menu-item" onClick={() => onPick('image')}>
        <Icon name="camera" size={20} /> Snap a Photo
      </button>
      <button className="menu-item" onClick={() => onPick('text')}>
        <Icon name="clipboard" size={20} /> Paste a Recipe
      </button>
      <button className="menu-item" onClick={() => onPick('url')}>
        <Icon name="link" size={20} /> From a Recipe Link
      </button>
      <button className="menu-item" onClick={() => onPick('manual')}>
        <Icon name="edit" size={20} /> Type It In
      </button>
    </Sheet>
  )
}
