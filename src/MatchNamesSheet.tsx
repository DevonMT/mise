import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import type { Recipe } from './db'
import { SECTIONS } from './sections'
import { Sheet } from './Sheet'
import { Icon } from './Icon'
import { useBackLayer } from './back'
import { acceptCards, loadNameSources, nameCards, type NameCard, type NameSource } from './matchNames'
import { allLines } from './methods'
import { titleCase } from './titleCase'

/**
 * Match My Names (#812), recipe detail: a row under the ingredients that shows
 * only when some line could take one of Devon's own names, and the sheet of
 * approval cards it opens. The logic is in matchNames.ts; this is the screen.
 *
 * Cards come from the live recipe, so a renamed line drops out by itself.
 * Skip is for this sheet only: nothing is stored, and the card is back the
 * next time it opens.
 */
const EMPTY: NameSource[] = []
const cardId = (c: NameCard) => `${c.index}:${c.was}`
const aisle = (key: string) => SECTIONS.find((s) => s.key === key)?.label ?? key
const lines = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`

export function MatchNames({ recipe, onToast }: { recipe: Recipe; onToast: (msg: string) => void }) {
  const sources = useLiveQuery(loadNameSources, [], EMPTY)
  // Every method's lines too (#1029), so one sheet covers the whole recipe.
  const cards = useMemo(() => nameCards(allLines(recipe), sources), [recipe, sources])
  const [open, setOpen] = useState(false)
  useBackLayer(open, () => setOpen(false))

  if (!open && cards.length === 0) return null
  const brands = cards.filter((c) => c.how === 'plain').length
  const yours = cards.length - brands
  // Say which kind is waiting: "2 lines can use your names. 1 names a brand."
  const note = [
    yours ? `${lines(yours)} can use a name from your pantry or favorites.` : '',
    brands ? `${lines(brands)} ${brands === 1 ? 'names a brand' : 'name brands'}.` : '',
  ].join(' ').trim()
  return (
    <>
      {cards.length > 0 && (
        <div className="std-row">
          <p className="std-note">{note}</p>
          <button className="ghost std-btn" onClick={() => setOpen(true)}>
            Match My Names
          </button>
        </div>
      )}
      {open && recipe.id != null && (
        <MatchNamesSheet
          recipe={recipe}
          cards={cards}
          onClose={() => setOpen(false)}
          onToast={onToast}
        />
      )}
    </>
  )
}

function MatchNamesSheet({
  recipe,
  cards,
  onClose,
  onToast,
}: {
  recipe: Recipe
  cards: NameCard[]
  onClose: () => void
  onToast: (msg: string) => void
}) {
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const renamedCount = useRef(0)
  const staleCount = useRef(0)
  const shown = cards.filter((c) => !skipped.has(cardId(c)))

  // The parent passes fresh closures each render; the close effect reads them
  // through refs so it runs once, when the last card goes.
  const closeRef = useRef(onClose)
  const toastRef = useRef(onToast)
  useEffect(() => {
    closeRef.current = onClose
    toastRef.current = onToast
  })

  const accept = async (picked: NameCard[]) => {
    setBusy(true)
    try {
      const n = await acceptCards(recipe.id!, picked)
      renamedCount.current += n
      // A line edited since the sheet opened is not renamed: its card goes too.
      if (n < picked.length) {
        setSkipped((s) => {
          const next = new Set(s)
          for (const c of picked) next.add(cardId(c))
          return next
        })
        staleCount.current += picked.length - n
      }
    } finally {
      setBusy(false)
    }
  }

  // Every card renamed or skipped: close and say what changed. Not while a
  // save is running, so the count includes it.
  const done = shown.length === 0 && !busy
  useEffect(() => {
    if (!done) return
    const n = renamedCount.current
    const stale = staleCount.current
    const said = [
      n ? `Renamed ${lines(n)}.` : '',
      stale ? `${lines(stale)} changed since this opened and kept ${stale === 1 ? 'its name' : 'their names'}.` : '',
    ].join(' ').trim()
    if (said) toastRef.current(said)
    closeRef.current()
  }, [done])

  return (
    <Sheet className="match-names" label="Match My Names" onClose={onClose}>
      <h3 className="sheet-title">
        <Icon name="pantry" size={20} /> Match My Names
      </h3>
      <p className="mn-sub">
        Rename recipe lines to what you already keep, and brands to plain names. Amounts stay the same.
        Refine still shows brands when you shop.
      </p>
      <ul className="mn-cards">
        {shown.map((c) => {
          const moves = allLines(recipe)[c.index]?.section !== c.to.section
          return (
            <li key={cardId(c)} className="mn-card">
              <p className="mn-was">
                <span className="mn-label">In the recipe</span> {titleCase(c.was)}
              </p>
              <p className="mn-to">
                <Icon name="chevronRight" size={16} /> {titleCase(c.to.displayName)}
              </p>
              <div className="rev-meta">
                {c.how === 'plain' && <span className="rev-tag">Plain Name</span>}
                {c.to.from !== 'plain' && (
                  <span className="rev-tag">{c.to.from === 'pantry' ? 'In Pantry' : 'Favorite'}</span>
                )}
                {c.how === 'close' && <span className="rev-tag">Close Match</span>}
                {moves && <span className="rev-tag">Moves to {aisle(c.to.section)}</span>}
              </div>
              <div className="mn-actions">
                <button className="ghost" disabled={busy} onClick={() => setSkipped((s) => new Set(s).add(cardId(c)))}>
                  Skip
                </button>
                <button className="ghost mn-yes" disabled={busy} onClick={() => void accept([c])}>
                  <Icon name="check" size={18} /> Rename
                </button>
              </div>
            </li>
          )
        })}
      </ul>
      {shown.length > 1 && (
        <button className="primary" disabled={busy} onClick={() => void accept(shown)}>
          Rename All {shown.length}
        </button>
      )}
    </Sheet>
  )
}
