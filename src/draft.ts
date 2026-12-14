/**
 * Unsaved recipe text (#1117): is there anything a Back, Escape or stray
 * swipe would throw away?
 *
 * The editor compares what it holds now with what it opened with. Its rows
 * carry a `key` that is only React's (a fresh number each time a row is made),
 * so `draftKey` leaves every `key` out, nested ones included.
 */
export function draftKey(value: unknown): string {
  return JSON.stringify(value, (k, v) => (k === 'key' ? undefined : v))
}

/** New Recipe: anything typed at all, spaces aside. */
export function hasText(...fields: string[]): boolean {
  return fields.some((f) => f.trim() !== '')
}
