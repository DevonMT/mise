import { useEffect, useMemo, useState } from 'react'
import { Sheet } from './Sheet'
import { Icon } from './Icon'
import { useBackLayer } from './back'
import { useAiEnabled } from './edition'
import { splitStepsAi } from './parse'
import { applyChanges, plainPlan, planChanges, rewritable, splitSteps, withFallback, type SplitPlan } from './stepSplit'

/**
 * Split Steps (#1002): the proposed cuts, step by step, for the cook to take
 * or leave. Nothing is written here; `onUse` gets the new text only when the
 * cook taps Use These Steps, and only with the cuts left ticked.
 *
 * With AI on the model proposes the cuts; without it (or when it can't be
 * reached) the plain split does. Both went through `planChanges`, so a cut
 * that would lose or change an amount, time or word never shows up here.
 */
/** An AI failure in words for the sheet. The server's own sentence when it
 *  sent one; never a bare status code ("Split failed (404)"). */
function aiError(e: unknown): string {
  const m = e instanceof Error ? e.message : ''
  return !m || /\(\d{3}\)\s*$/.test(m) ? "The AI isn't available right now." : m
}

export function SplitStepsSheet({
  title,
  text,
  onUse,
  onClose,
}: {
  /** The recipe's name, sent with the steps so the model knows the dish. */
  title: string
  /** The steps as stored (one method's, or the plain recipe's). */
  text: string
  /** The new steps text. May be async (Cook Mode saves); the sheet waits. */
  onUse: (next: string) => void | Promise<void>
  onClose: () => void
}) {
  useBackLayer(true, onClose)
  const ai = useAiEnabled()
  // The steps as they were when the sheet opened. Accepting in the editor
  // changes the draft (and so `text`) before the sheet closes; reading the
  // live prop would re-plan, and with AI on, pay for a second call.
  const [frozen] = useState(text)
  const [asTitle] = useState(title)
  // A paragraph whose step numbers can't be told from its amounts is left
  // alone: rewriting it could lose a number (#1002 review).
  const safe = useMemo(() => rewritable(frozen), [frozen])
  const steps = useMemo(() => (safe ? splitSteps(frozen) : []), [frozen, safe])
  const plain = useMemo(() => plainPlan(steps), [steps])
  // The model's plan, or why there isn't one. Null while it is being asked.
  const [asked, setAsked] = useState<{ plan?: SplitPlan & { plainFor: number[] }; error?: string } | null>(null)
  const [off, setOff] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')

  useEffect(() => {
    if (!ai || !steps.length) return
    let alive = true
    const stop = new AbortController()
    splitStepsAi(asTitle, steps, stop.signal).then(
      // Any step the model didn't cut, or whose cut was refused, gets the plain cut.
      (proposals) => alive && setAsked({ plan: withFallback(planChanges(steps, proposals), plainPlan(steps)) }),
      (e: unknown) => alive && setAsked({ error: aiError(e) }),
    )
    return () => {
      alive = false
      stop.abort()
    }
  }, [ai, steps, asTitle])

  const loading = ai && steps.length > 0 && asked === null
  // The model's cuts are on screen (not the plain split, with AI off or down).
  const usedAi = ai && !!asked?.plan
  const plan: SplitPlan & { plainFor?: number[] } = ai && asked?.plan ? asked.plan : plain
  const nums = (is: number[]) => is.map((i) => i + 1).join(', ')
  const steps1 = (is: number[]) => `${is.length === 1 ? 'step' : 'steps'} ${nums(is)}`
  const picked = plan.changes.filter((c) => !off.has(c.index))

  // Where each change's first new step lands, counting the ticked cuts above it.
  const startOf = (index: number) =>
    index + 1 + picked.filter((c) => c.index < index).reduce((n, c) => n + c.after.length - 1, 0)

  const use = async () => {
    if (!picked.length) return
    setBusy(true)
    setFailed('')
    try {
      const next = applyChanges(frozen, picked)
      // applyChanges hands the text back untouched when a number would go.
      if (next === frozen) throw new Error("Mise couldn't make these cuts without losing a number, so the steps stay as written.")
      await onUse(next)
      onClose()
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  const toggle = (index: number) =>
    setOff((s) => {
      const n = new Set(s)
      if (n.has(index)) n.delete(index)
      else n.add(index)
      return n
    })

  const stepWord = (n: number) => `${n} step${n === 1 ? '' : 's'}`

  return (
    <Sheet className="split-steps" label="Split Steps" onClose={onClose}>
      <h3 className="sheet-title">
        <Icon name="list" size={20} /> Split Steps
      </h3>
      {loading ? (
        <p className="ss-sub" role="status">Splitting steps…</p>
      ) : (
        <>
          <p className="ss-sub">
            {usedAi
              ? 'One action per step, with each wait on its own so it gets a timer.'
              : 'Each wait goes on its own step so it gets a timer.'}{' '}
            Amounts, times, and temperatures stay as written.
          </p>
          {asked?.error && (
            <p className="ss-note" role="status">
              {asked.error}
              {plan.changes.length > 0 && ' These cuts are at sentence breaks only.'}
            </p>
          )}
          {!!plan.plainFor?.length && (
            <p className="ss-note">
              The AI's split of {steps1(plan.plainFor)} didn't keep the step's words, so Mise cut{' '}
              {plan.plainFor.length === 1 ? 'it' : 'them'} at sentence breaks only.
            </p>
          )}
          {plan.kept.length > 0 && (
            <p className="ss-note">
              Kept {steps1(plan.kept)} as written, because the split didn't keep the step's words.
            </p>
          )}
          {!safe && (
            <p className="ss-note">
              Mise can't tell these step numbers from the amounts, so it left the steps as written.
              Number the steps 1, 2, 3, one per line, to split them.
            </p>
          )}
          {plan.changes.length === 0 ? (
            safe &&
            plan.kept.length === 0 && (
              <p className="ss-empty">
                {usedAi
                  ? 'Nothing to split. Each step is already one action.'
                  : 'Nothing to split. No step has a wait mixed in with other work.'}
              </p>
            )
          ) : (
            <ul className="ss-cards">
              {plan.changes.map((c) => {
                const on = !off.has(c.index)
                return (
                  <li key={c.index} className={on ? 'ss-card' : 'ss-card off'}>
                    <label className="row-toggle ss-pick">
                      <input type="checkbox" checked={on} disabled={busy} onChange={() => toggle(c.index)} />
                      <span>
                        Step {c.index + 1} becomes {stepWord(c.after.length)}
                      </span>
                    </label>
                    <p className="ss-was">{c.before}</p>
                    {on && (
                      <ol className="ss-to" start={startOf(c.index)}>
                        {c.after.map((p, n) => (
                          <li key={n}>{p}</li>
                        ))}
                      </ol>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
      {failed && (
        <p className="ss-note" role="alert">
          {failed}
        </p>
      )}
      <div className="ss-actions">
        <button className="ghost" onClick={onClose} disabled={busy}>
          {plan.changes.length && !loading ? 'Keep as Written' : 'Close'}
        </button>
        {!loading && plan.changes.length > 0 && (
          <button className="primary" onClick={() => void use()} disabled={busy || !picked.length}>
            Use These Steps
          </button>
        )}
      </div>
    </Sheet>
  )
}
