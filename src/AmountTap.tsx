import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { equivalents, say, type AmountLine } from './measures'
import { recipeAmount } from './buy'
import { useBackLayer } from './back'
import { titleCase } from './titleCase'

/**
 * A recipe amount in the recipe's own words, and when it converts, a tap
 * target that opens the same amount in other units (#1061).
 *
 * Rows that are themselves tappable put their own action on a `.row-hit`
 * overlay, so this button can sit inside the row as a sibling (a button inside
 * a button is invalid).
 */
export function AmountTap({
  line,
  factor,
  estimated,
  className,
  plain,
}: {
  line: AmountLine
  factor: number
  /** Mise filled the amount in (#774): "≈" leads, and it stands in for "about". */
  estimated?: boolean
  className?: string
  /** Inside another button (an optional left out): text only, no tap. */
  plain?: boolean
}) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const popId = useId()
  if (line.quantity == null) return null
  const said = recipeAmount(
    { quantity: line.quantity, quantityMax: line.quantityMax ?? undefined, unit: line.unit ?? undefined },
    factor,
  )
  const text = estimated ? `≈ ${said}` : said // copy-ok: unicode-deco the ≈ estimate mark (#774)
  const eq = plain ? null : equivalents(line, factor)
  if (!eq) return <span className={className}>{text}</span>
  const name = line.displayName ?? ''
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`amt-tap ${className ?? ''}`}
        aria-label={`${text} ${name}: other units`}
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        title={estimated ? 'Estimated by Mise' : undefined}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((o) => !o)
        }}
      >
        {text}
      </button>
      {open && (
        <AmountPop
          id={popId}
          anchor={btn}
          head={`${text} ${titleCase(name)}`.trim()}
          eq={eq}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function AmountPop({
  id,
  anchor,
  head,
  eq,
  onClose,
}: {
  id: string
  anchor: React.RefObject<HTMLButtonElement | null>
  head: string
  eq: NonNullable<ReturnType<typeof equivalents>>
  onClose: () => void
}) {
  const pop = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  useBackLayer(true, onClose)

  // Under the amount, or above it when the screen runs out; never past the
  // 16px side gutter.
  useLayoutEffect(() => {
    const a = anchor.current?.getBoundingClientRect()
    const p = pop.current?.getBoundingClientRect()
    if (!a || !p) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const left = Math.min(Math.max(16, a.right - p.width), vw - 16 - p.width)
    const below = a.bottom + 6
    const top = below + p.height <= vh - 8 ? below : Math.max(8, a.top - 6 - p.height)
    setAt({ top, left })
  }, [anchor])

  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Node
      if (pop.current?.contains(t) || anchor.current?.contains(t)) return
      onClose()
    }
    // On the window in the capture phase, ahead of Cook Mode's own Escape on
    // the document, so Escape closes this and not Cook Mode under it.
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
        anchor.current?.focus()
      }
    }
    // A scroll would leave it floating over the wrong line.
    const moved = (e: Event) => {
      if (pop.current?.contains(e.target as Node)) return
      onClose()
    }
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('scroll', moved, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('scroll', moved, true)
      window.removeEventListener('resize', onClose)
    }
  }, [anchor, onClose])

  return createPortal(
    <div
      ref={pop}
      id={id}
      role="dialog"
      aria-label={`${head} in other units`}
      className="amt-pop"
      style={at ? { top: at.top, left: at.left } : { visibility: 'hidden', top: 0, left: 0 }}
    >
      <p className="amt-pop-head">{head}</p>
      <ul className="amt-pop-list">
        {eq.items.map((s) => (
          <li key={s.text}>{say(s)}</li>
        ))}
      </ul>
      {eq.note && <p className="amt-pop-note">{eq.note}</p>}
      {eq.source && (
        <p className="amt-pop-note">
          Weights for {eq.source.name} are from{' '}
          <a href={eq.source.url} target="_blank" rel="noopener noreferrer">
            {eq.source.label}
          </a>
          .
        </p>
      )}
    </div>,
    // Inside Cook Mode's own layer, so its focus trap still reaches the link.
    anchor.current?.closest('.fullview') ?? document.body,
  )
}
