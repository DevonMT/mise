import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { liveLists, type ListKind, type RecipeIngredient } from './db'
import { countOf } from './count'
import { KINDS, listIcon } from './kinds'
import { addItem, formatBuy, type NewItem } from './list'
import { createList } from './lists'
import { decodeShare, shareHashIn, sharedLines, sharedMethods, sharedPack, sharedToItem, type SharedItem, type SharePayload } from './share'
import { newMethodId } from './methods'
import { Icon } from './Icon'
import { Sheet } from './Sheet'
import { Field } from './Field'
import { recipeAmount } from './buy'
import { freeTitle, recipeFromLink, sameTitleRecipe, saveRecipe, type SameTitleChoice } from './recipes'
import { SameTitleAsk, type SameTitleQuestion } from './SameTitleAsk'
import { sourceLink } from './sourceLink'
import { itemName, titleCase } from './titleCase'

/** A shared line as addItem takes it, pack and brand included. */
function toNewItem(s: SharedItem, listId: number): NewItem {
  const { displayName, canonicalKey, quantity, unit, section, dueAt, notes, detail } = sharedToItem(s)
  return { listId, displayName, canonicalKey, quantity, unit, section, dueAt, notes, detail, ...sharedPack(s) }
}

/** Preview row: the amount, or the pack you'd buy when the sender set one. */
/** A recipe line already read from a link (a method's, #1029). */
function LineRow({ ing }: { ing: RecipeIngredient }) {
  const pack = formatBuy(ing)
  const amount = ing.quantity != null ? recipeAmount(ing) : ''
  return (
    <div className="ing-row">
      <span className="ing-name">{titleCase(ing.displayName)}</span>
      <span className="ing-qty">{pack ? (amount ? `${amount} · ${pack}` : pack) : amount}</span>
    </div>
  )
}

function SharedRow({ item: i, kind }: { item: SharedItem; kind?: ListKind }) {
  const pack = formatBuy(sharedPack(i))
  const amount = i.q != null ? recipeAmount({ quantity: i.q, quantityMax: i.m, unit: i.u }) : ''
  return (
    <div className="ing-row">
      <span className="ing-name">{itemName(i.n, kind)}</span>
      <span className="ing-qty">{pack ? (amount ? `${amount} · ${pack}` : pack) : amount}</span>
    </div>
  )
}

/** Manually paste a shared link (for when tapping the link didn't route in). */
export function ImportLinkSheet({
  onClose,
  onDecoded,
}: {
  onClose: () => void
  onDecoded: (payload: SharePayload) => void
}) {
  const [text, setText] = useState('')
  const [err, setErr] = useState('')

  const go = async () => {
    const raw = text.trim()
    // Either link shape (the app's #i= or the reader's /r#), or a bare body.
    const hash = shareHashIn(raw) ?? `#i=${raw.replace(/^#?i?=?/, '')}`
    const payload = await decodeShare(hash)
    if (payload) onDecoded(payload)
    else setErr('That isn’t a Mise share link. Check that you copied all of it.')
  }

  return (
    <Sheet className="import" label="Import" onClose={onClose}>
      <h3 className="sheet-title">Paste a Shared Link</h3>
      <p className="review-hint">
        Paste a Mise list or recipe link. You’ll see what’s in it before anything is added.
      </p>
      <Field id="import-link" label="Share link">
        {(p) => (
          <textarea
            {...p}
            className="field textarea"
            value={text}
            autoFocus
            onChange={(e) => {
              setText(e.target.value)
              setErr('')
            }}
          />
        )}
      </Field>
      {err && <p className="err-text">{err}</p>}
      <button className="primary" onClick={go} disabled={!text.trim()}>
        Open
      </button>
    </Sheet>
  )
}

/**
 * What you see when you open a link someone shared with you. Nothing is written
 * until you say so — an inbound link never silently mutates your data.
 */
export function ImportSheet({
  payload,
  activeListId,
  onClose,
  onDone,
}: {
  payload: SharePayload
  activeListId: number
  onClose: () => void
  onDone: (msg: string, listId?: number) => void
}) {
  const lists = useLiveQuery(() => liveLists(), []) ?? []
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState<SameTitleQuestion | null>(null)

  if (payload.t === 'recipe') {
    const linkMethods = sharedMethods(payload.methods, newMethodId)
    // Read once: the preview, its count and the save all use these lines.
    const shared = sharedLines(payload.ingredients)
    // Named, not linked (#1122): a link here would be the sheet's first control,
    // so it would take focus and Enter would leave Mise.
    const from = sourceLink(payload.source)
    // Built fresh for each write, from the lines read once above.
    const build = () => recipeFromLink(payload, shared, linkMethods)
    const write = async (choice?: SameTitleChoice) => {
      setBusy(true)
      let saved
      try {
        saved = await saveRecipe(build(), choice)
      } finally {
        setBusy(false)
      }
      onDone(
        saved.how === 'same'
          ? `“${titleCase(saved.title)}” is already in Recipes`
          : saved.how === 'replaced'
            ? `Replaced “${titleCase(saved.title)}” in Recipes`
            : `Saved “${titleCase(saved.title)}” to Recipes`,
      )
    }
    // A recipe you already have by title asks first (#1115); an unchanged
    // copy doesn't, and saves nothing.
    const save = async () => {
      setBusy(true)
      const recipe = build()
      let same
      try {
        same = await sameTitleRecipe(recipe)
        if (same && !same.unchanged) setAsk({ id: same.id, title: same.title, copyTitle: await freeTitle(recipe.title) })
      } finally {
        setBusy(false)
      }
      if (!same || same.unchanged) await write()
    }

    if (ask)
      return (
        <Sheet className="import" label="Import" onClose={onClose}>
          <SameTitleAsk
            ask={ask}
            busy={busy}
            onReplace={() => write({ replace: ask.id })}
            onKeepBoth={() => write('keep-both')}
            onCancel={() => setAsk(null)}
          />
        </Sheet>
      )

    return (
      <Sheet className="import" label="Import" onClose={onClose}>
        <div className="import-badge">
          <Icon name="book" size={15} /> Shared Recipe
        </div>
        <h3 className="sheet-title">{titleCase(payload.title)}</h3>
        <p className="review-hint">
          {payload.servings ? `Serves ${payload.servings} · ` : ''}
          {countOf(shared.length + (linkMethods?.reduce((n, m) => n + m.ingredients.length, 0) ?? 0), 'ingredient')}
          {linkMethods ? ` · ${countOf(linkMethods.length, 'method')}` : payload.instructions ? ' · includes steps' : ''}
          {from ? ` · from ${from.site}` : ''}
        </p>
        {linkMethods && shared.length > 0 && <h4 className="steps-head">Every Method</h4>}
        {shared.length > 0 && (
          <div className="ing-list">
            {shared.map((ing, idx) => (
              <LineRow key={idx} ing={ing} />
            ))}
          </div>
        )}
        {/* Each method's own lines, so the list matches the count above (#1029). */}
        {linkMethods?.map((m) => (
          <div key={m.id} className="import-method">
            <h4 className="steps-head">{m.name}</h4>
            {m.ingredients.length > 0 ? (
              <div className="ing-list">
                {m.ingredients.map((ing, idx) => (
                  <LineRow key={idx} ing={ing} />
                ))}
              </div>
            ) : (
              <p className="review-hint">Nothing beyond the shared ingredients.</p>
            )}
          </div>
        ))}
        <button className="primary" onClick={save} disabled={busy}>
          Save to My Recipes
        </button>
        <button className="ghost" style={{ marginTop: 10 }} onClick={onClose}>
          No Thanks
        </button>
      </Sheet>
    )
  }

  // --- a shared list ---
  const meta = KINDS[payload.kind]
  const compatible = lists.filter((l) => l.kind === payload.kind)

  const importAsNew = async () => {
    setBusy(true)
    const id = await createList(payload.name, payload.kind)
    for (const s of payload.items) await addItem(toNewItem(s, id))
    onDone(`Added “${payload.name}” with ${countOf(payload.items.length, 'item')}`, id)
  }

  const mergeIntoExisting = async (listId: number, listName: string) => {
    setBusy(true)
    for (const s of payload.items) await addItem(toNewItem(s, listId))
    onDone(`Merged ${countOf(payload.items.length, 'item')} into “${listName}”`, listId)
  }

  return (
    <Sheet className="import" label="Import" onClose={onClose}>
      <div className="import-badge">
        <Icon name={meta.icon} size={15} /> Shared {meta.label} List
      </div>
      <h3 className="sheet-title">{payload.name}</h3>
      <p className="review-hint">{countOf(payload.items.length, 'item')}</p>

      <div className="ing-list">
        {payload.items.map((i, idx) => (
          <SharedRow key={idx} item={i} kind={payload.kind} />
        ))}
      </div>

      <button className="primary" onClick={importAsNew} disabled={busy}>
        Keep as a New List
      </button>

      {compatible.length > 0 && (
        <>
          <p className="qa-head">Or Merge Into</p>
          <div className="list-rows">
            {compatible.map((l) => (
              <button
                key={l.id}
                className={l.id === activeListId ? 'list-row on' : 'list-row'}
                disabled={busy}
                onClick={() => mergeIntoExisting(l.id!, l.name)}
              >
                <span className="list-icon">
                  <Icon name={listIcon(l)} size={22} />
                </span>
                <span className="list-body">
                  <span className="list-name">{l.name}</span>
                  <span className="list-sub">Merge Here</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      <button className="ghost" style={{ marginTop: 12, width: '100%' }} onClick={onClose}>
        No Thanks
      </button>
    </Sheet>
  )
}
