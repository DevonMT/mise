import { useCallback, useEffect, useRef, useState } from 'react'
import type { StepDuration } from './cookTimer'

/**
 * Step timers for Cook Mode (#1001).
 *
 * A timer is an END TIME, not a count. A counting interval stops when the
 * screen sleeps and is throttled in a background tab, so a count would drift
 * behind the clock; the time left is always `endsAt - Date.now()`, and the
 * interval only makes the screen re-read it. When the page comes back from
 * sleep the next read is right and the timer is marked done if it passed.
 *
 * Cook Mode already holds the screen awake while it is open, which is what
 * keeps these running on the counter. State lives in the component, not
 * storage: closing Cook Mode ends its timers.
 */

export interface StepTimer {
  /** `${step}:${ms}`: one per time named in a step. Starting again replaces it. */
  key: string
  /** 1-based step number, as the screen shows it. */
  step: number
  label: string
  ms: number
  endsAt: number
  done: boolean
  /** Counted on the cook clock ("flip at 6 minutes"), not from its own tap. */
  mark?: true
}

/** The cook's clock (#1034): set by the first mark timer started, so every
 *  later "at N minutes" ends at clock + N, whatever step it is started on. */
export interface CookClock {
  at: number
  step: number
}

export const timerKey = (step: number, d: StepDuration) => `${step}:${d.ms}`

/** Three beeps and a buzz, where the browser lets a page make them. */
function alertDone(ctx: AudioContext | null) {
  try {
    navigator.vibrate?.([300, 150, 300, 150, 300])
  } catch {
    /* Not every browser vibrates. The banner is the alert that always shows. */
  }
  if (!ctx) return
  try {
    void ctx.resume()
    for (let i = 0; i < 3; i++) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      const t = ctx.currentTime + i * 0.45
      osc.frequency.value = 880
      gain.gain.setValueAtTime(0.0001, t)
      gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t)
      osc.stop(t + 0.32)
    }
  } catch {
    /* Autoplay rules can refuse. Same answer: the banner. */
  }
}

/** `initial`: a cook picked up where it was left (cookSession.ts). */
export function useStepTimers(initial?: { timers: StepTimer[]; clock: CookClock | null } | null) {
  const [timers, setTimers] = useState<StepTimer[]>(() => initial?.timers ?? [])
  const [clock, setClock] = useState<CookClock | null>(() => initial?.clock ?? null)
  const clockRef = useRef<CookClock | null>(initial?.clock ?? null)
  const [now, setNow] = useState(() => Date.now())
  // Made inside the Start Timer tap: a browser only lets audio begin from one.
  const audio = useRef<AudioContext | null>(null)

  const running = timers.some((t) => !t.done)
  useEffect(() => {
    if (!running) return
    const tick = () => setNow(Date.now())
    tick()
    const id = setInterval(tick, 500)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [running])

  useEffect(() => {
    if (!timers.some((t) => !t.done && t.endsAt <= now)) return
    setTimers((ts) => ts.map((t) => (!t.done && t.endsAt <= now ? { ...t, done: true } : t)))
    alertDone(audio.current)
  }, [now, timers])

  useEffect(
    () => () => {
      void audio.current?.close().catch(() => {})
    },
    [],
  )

  const start = useCallback((step: number, d: StepDuration) => {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (Ctx) audio.current ??= new Ctx()
      void audio.current?.resume()
    } catch {
      /* No audio here. The banner still shows. */
    }
    const key = timerKey(step, d)
    const t = Date.now()
    setNow(t)
    // A mark counts from the cook clock, which the first mark starts.
    let from = t
    if (d.mark) {
      if (clockRef.current) from = clockRef.current.at
      else setClock((clockRef.current = { at: t, step }))
      // Already past on the clock: nothing to count, and it mustn't ring on
      // the tap. Cook Mode shows "already past" instead of the button.
      if (from + d.ms <= t) return
    }
    setTimers((ts) => [
      ...ts.filter((x) => x.key !== key),
      { key, step, label: d.label, ms: d.ms, endsAt: from + d.ms, done: false, ...(d.mark ? { mark: true as const } : {}) },
    ])
  }, [])

  const remove = useCallback(
    (key: string) =>
      setTimers((ts) => {
        const gone = ts.find((t) => t.key === key)
        const rest = ts.filter((t) => t.key !== key)
        // Cancelling the only running mark means the cook started it at the
        // wrong moment: the next mark starts the clock again. Dismissing a
        // finished one keeps the clock (the bacon is still in).
        if (gone?.mark && !gone.done && !rest.some((t) => t.mark)) clockRef.current = null
        return rest
      }),
    [],
  )
  useEffect(() => {
    if (clock && !clockRef.current) setClock(null)
  }, [timers, clock])
  /** Every timer and the clock: another method is another cook. */
  const reset = useCallback(() => {
    setTimers([])
    setClock((clockRef.current = null))
  }, [])

  return { timers, clock, now, start, remove, reset }
}
