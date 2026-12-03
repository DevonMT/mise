import type { RecipeChoice, RecipeIngredient } from './db'
import { choiceText, otherChoice } from './choice'
import { Icon } from './Icon'
import { titleCase } from './titleCase'

/**
 * The other choice of an "or" line (#1086), set right after the line's name:
 * "ground beef or [⇄ 2 lb ground turkey]". The pill is the switch: one tap
 * makes it the pick. Always with its amount, so "½ cup onion or 1½ tsp onion
 * powder" reads as the recipe wrote it.
 *
 * `onSwitch` absent (a row that is itself a button) shows the same words as
 * plain text, since a button can't sit inside a button.
 */
export function SwapPill({
  line,
  factor,
  onSwitch,
}: {
  line: RecipeIngredient
  factor: number
  onSwitch?: () => void
}) {
  const alt: RecipeChoice | undefined = otherChoice(line)
  if (!alt) return null
  const words = choiceText({ ...alt, displayName: titleCase(alt.displayName) }, factor)
  return (
    <>
      {/* A space, not a margin: it collapses when the pill wraps to its own line. */}{' '}
      <span className="or-line">
        <span className="or-word">or</span>
        {onSwitch ? (
          <button
            type="button"
            className="swap-pill"
            aria-label={`Use ${words} instead of ${choiceText({ ...line, displayName: titleCase(line.displayName) }, factor)}`}
            onClick={(e) => {
              // Rows under it have their own tap (tick, include, open).
              e.stopPropagation()
              onSwitch()
            }}
          >
            <Icon name="swap" size={14} strokeWidth={2.2} />
            <span className="swap-words">{words}</span>
          </button>
        ) : (
          <span className="swap-words plain">{words}</span>
        )}
      </span>
    </>
  )
}
