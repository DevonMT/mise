import { useBackLayer } from './back'

/**
 * A back-button layer for a screen that can answer Back without closing:
 * "Discard Changes?" (#1117). Back has already used up the layer's history
 * entry by then, so the screen remounts this with a new `key` to push another.
 */
export function BackLayer({ onBack }: { onBack: () => void }) {
  useBackLayer(true, onBack)
  return null
}
