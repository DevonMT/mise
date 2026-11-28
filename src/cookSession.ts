import type { CookClock, StepTimer } from './useStepTimers'

/**
 * Where a cook left off (#1034): step, ticks, optional picks, timers and the
 * cook clock, per recipe, on this device only (localStorage, never synced).
 * A back swipe with wet hands used to throw all of it away; now reopening
 * Cook Mode picks up there.
 *
 * Kept only while it still fits the recipe: the step text and the ingredient
 * names it was saved against (`sig`), the same method, and for half a day.
 * Timers are end times, so they are exact after any gap; one that ended while
 * Cook Mode was closed comes back finished, without ringing.
 */

export interface CookSession {
  v: 1
  sig: string
  method: string | null
  at: number
  got: number[]
  include: number[]
  timers: StepTimer[]
  clock: CookClock | null
  savedAt: number
}

/** How long a cook is worth picking up. */
export const KEEP_MS = 12 * 3_600_000

const key = (uid: string) => `mise.cook.${uid}`

/** A short hash of what the saved indices point at. */
export function cookSig(instructions: string | undefined, names: string[]): string {
  const s = JSON.stringify([instructions ?? '', names])
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36) + ':' + s.length
}

const ints = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && n >= 0) : []

/** The saved cook, if it still fits `sig` and `method` and isn't stale. */
export function loadCook(uid: string, sig: string, method: string | null, now: number): CookSession | null {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(key(uid))
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const s = JSON.parse(raw) as Partial<CookSession>
    if (s.v !== 1 || s.sig !== sig || (s.method ?? null) !== method) return null
    if (typeof s.savedAt !== 'number' || now - s.savedAt > KEEP_MS || now < s.savedAt - 60_000) return null
    const timers = (Array.isArray(s.timers) ? s.timers : [])
      .filter(
        (t): t is StepTimer =>
          !!t && typeof t.key === 'string' && Number.isInteger(t.step) && typeof t.label === 'string' &&
          typeof t.ms === 'number' && typeof t.endsAt === 'number',
      )
      // Ended while closed: back as finished, so it shows but doesn't ring.
      .map((t) => ({ ...t, done: t.done === true || t.endsAt <= now }))
    const c = s.clock
    const clock = c && typeof c.at === 'number' && Number.isInteger(c.step) ? { at: c.at, step: c.step } : null
    return {
      v: 1,
      sig,
      method,
      at: Number.isInteger(s.at) && s.at! >= 0 ? s.at! : 0,
      got: ints(s.got),
      include: ints(s.include),
      timers,
      clock,
      savedAt: s.savedAt,
    }
  } catch {
    return null
  }
}

export function saveCook(uid: string, s: CookSession): void {
  try {
    localStorage.setItem(key(uid), JSON.stringify(s))
  } catch {
    /* Storage full or blocked: the cook just won't be picked up later. */
  }
}

export function clearCook(uid: string): void {
  try {
    localStorage.removeItem(key(uid))
  } catch {
    /* Nothing to clear. */
  }
}
