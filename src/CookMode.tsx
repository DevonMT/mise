import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { db, type Recipe } from './db'
import { kitchenNumber } from './recipeText'
import { AmountTap } from './AmountTap'
import { Icon } from './Icon'
import { useDialog } from './ds/useDialog'
import { useBackLayer } from './back'
import { findDurations, formatLeft } from './cookTimer'
import { timerKey, useStepTimers } from './useStepTimers'
import { methodsOf, recipeView, stepsOf, withSteps } from './methods'
import { plainPlan, rewritable, splitSteps } from './stepSplit'
import { hasOwnAmount, heatFirst, linesInStep } from './stepLines'
import { clearCook, cookSig, loadCook, saveCook } from './cookSession'
import { Sheet } from './Sheet'

/** Cook Mode's back-button layer, remounted to take a fresh history entry. */
function BackLayer({ onBack }: { onBack: () => void }) {
  useBackLayer(true, onBack)
  return null
}
import { SplitStepsSheet } from './SplitStepsSheet'
import { useAiEnabled } from './edition'
import { askContext } from './ask'
import { AskPanel } from './AskPanel'
import { SwapPill } from './SwapPill'
import { titleCase } from './titleCase'

/**
 * Cook mode: one step at a time, big, with the screen kept awake.
 *
 * Reading a recipe off a phone propped on the counter fails in three ways: the
 * screen sleeps with floury hands, the whole method is one block of text so
 * the place is lost between glances, and the amounts are the recipe's, not the
 * servings chosen. This fixes all three. The first step is gathering — every
 * ingredient at the chosen scale, ticked off as it comes out of the cupboard —
 * because "do I have everything" is a question for before the pan is hot.
 */

/** A step's first words, for a peek ahead: "Flip at 6 minutes." whole, longer ones cut. */
const lead = (s: string, n = 9) => {
  const w = s.split(/\s+/)
  return w.length > n ? `${w.slice(0, n).join(' ')}…` : s
}

/** "2", "2 and 4", "2, 4 and 5". */
const listOf = (ns: number[]) => (ns.length < 2 ? ns.join('') : `${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`)

type Wake = { release: () => Promise<void>; addEventListener?: (t: 'release', f: () => void) => void }

/** An hour with no tap and no timer running: the cook has walked away (#1034). */
const IDLE_MS = 60 * 60_000

function useWakeLock(running: boolean) {
  const runningRef = useRef(running)
  runningRef.current = running
  useEffect(() => {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<Wake> } }
    if (!nav.wakeLock) return
    let lock: Wake | null = null
    let alive = true
    let lastTouch = Date.now()
    const take = () => {
      if (lock) return
      nav.wakeLock!.request('screen').then(
        (l) => {
          if (!alive || lock) return void l.release()
          lock = l
          // The browser releases it when the page hides; forget it then.
          l.addEventListener?.('release', () => lock === l && (lock = null))
        },
        () => {},
      )
    }
    const drop = () => {
      const l = lock
      lock = null
      void l?.release().catch(() => {})
    }
    // The browser drops the lock whenever the page is hidden, so take it again
    // on the way back — otherwise a glance at a text ends cook mode's point.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      lastTouch = Date.now()
      take()
    }
    // A phone left on the counter shouldn't stay lit until the battery dies:
    // after an idle hour with nothing timing, let it sleep; any tap wakes the
    // lock again.
    const onTouch = () => {
      lastTouch = Date.now()
      take()
    }
    const idle = setInterval(() => {
      if (lock && !runningRef.current && Date.now() - lastTouch > IDLE_MS) drop()
    }, 60_000)
    take()
    document.addEventListener('visibilitychange', onVisible)
    document.addEventListener('pointerdown', onTouch)
    return () => {
      alive = false
      clearInterval(idle)
      document.removeEventListener('visibilitychange', onVisible)
      document.removeEventListener('pointerdown', onTouch)
      drop()
    }
  }, [])
}

export function CookMode({
  recipe,
  methodId,
  onPickMethod,
  factor,
  includeOptional,
  onToggleOptional,
  onSwitchChoice,
  onClose,
}: {
  /** The whole recipe; Cook Mode cooks one method's view of it (#1029). */
  recipe: Recipe
  /** The method picked on the detail page, if the recipe has methods. */
  methodId?: string
  /** Picks a method. The pick lives on the detail page, like the optional set. */
  onPickMethod: (id: string) => void
  factor: number
  /** Indices into the method's view.ingredients of the optional ones chosen on the detail page. */
  includeOptional: Set<number>
  /** Flips one optional ingredient's include state. The set lives on the detail
   *  page, so a choice made here is still there when cooking ends (#1000). */
  onToggleOptional: (i: number) => void
  /** Makes an "or" line's other choice the pick and saves the recipe (#1086),
   *  the same call as the detail page's pill. */
  onSwitchChoice: (i: number) => void
  onClose: () => void
}) {
  // Ask (#1003): open across steps, its question and answer per step.
  const aiOn = useAiEnabled()
  const [asking, setAsking] = useState(false)
  const closeAsk = useCallback(() => setAsking(false), [])
  // Escape closes Ask before Cook Mode. A stable handler too: useDialog moves
  // focus to the first control whenever its handler changes, which would pull
  // it out of the question box whenever the detail page re-rendered.
  const escRef = useRef<() => void>(onClose)
  const onEscape = useCallback(() => escRef.current(), [])
  const dialogRef = useDialog(onEscape)

  // With methods, the first question is which one (#1029); then only that
  // method's lines and steps.
  const methods = methodsOf(recipe)
  const choosing = methods.length >= 2
  const view = recipeView(recipe, methodId)
  const method = view.method
  const steps = splitSteps(view.instructions)
  const total = steps.length + 1 // step 0 is gathering
  // The oven or air fryer heat a later step needs, named before the pan is hot.
  const heat = useMemo(() => heatFirst(splitSteps(view.instructions)), [view.instructions])

  // Where this cook was left on this device, if it still fits (#1034).
  const uid = recipe.uid ?? (recipe.id != null ? `id${recipe.id}` : null)
  const sig = cookSig(view.instructions, view.ingredients.map((i) => i.displayName))
  const [saved] = useState(() => (uid ? loadCook(uid, sig, method?.id ?? null, Date.now()) : null))
  const [resumed, setResumed] = useState(() => !!saved && (saved.at > 0 || saved.got.length > 0 || saved.timers.length > 0))
  const { timers, clock, now, start, remove, reset } = useStepTimers(saved)
  const [picking, setPicking] = useState(choosing && !saved)
  // One answer to "is Ask showing?" for the render, Escape and the back
  // button, so a hidden Ask (no AI, or the method picker) never swallows a
  // press meant for Cook Mode.
  const askOpen = aiOn && asking && !picking
  const [at, setAt] = useState(() => Math.min(saved?.at ?? 0, steps.length))
  const [got, setGot] = useState<Set<number>>(() => new Set(saved?.got ?? []))
  // The steps as they were when Split Steps opened: the sheet works from this
  // copy, so a sync landing mid-review never swaps the cuts under the cook.
  const [splitting, setSplitting] = useState<string | null>(null)
  // "Leave Cook Mode?": asked only while a timer runs, since a closed Cook
  // Mode can't ring. Everything else is kept for next time.
  const [leaving, setLeaving] = useState(false)
  // The step list, to jump anywhere (#1034).
  const [jumping, setJumping] = useState(false)
  const running = timers.filter((t) => !t.done).length
  useWakeLock(running > 0)
  const leave = () => (running ? setLeaving(true) : onClose())
  const behind = splitting !== null || leaving || jumping
  useEffect(() => {
    // Split Steps (#1002) and the leave question sit on top, so they close first.
    escRef.current =
      splitting !== null
        ? () => setSplitting(null)
        : leaving
          ? () => setLeaving(false)
          : jumping
            ? () => setJumping(false)
            : askOpen
            ? closeAsk
            : leave
  })
  // Back takes Cook Mode's history entry even when it only closes a sheet or
  // asks first, so the layer is mounted again (`backGen`) to get a new one.
  const [backGen, setBackGen] = useState(0)
  const onBack = () => {
    if (splitting !== null) setSplitting(null)
    else if (leaving) setLeaving(false)
    else if (jumping) setJumping(false)
    else if (running) setLeaving(true)
    else return onClose()
    setBackGen((g) => g + 1)
  }
  useBackLayer(askOpen, closeAsk)

  // Ticks and timers outlive a back swipe: saved per recipe, this device only.
  const restored = useRef(false)
  useEffect(() => {
    // The optional picks live on the detail page: put the saved ones back once.
    if (!saved || restored.current) return
    restored.current = true
    for (const i of saved.include) if (view.ingredients[i]?.optional && !includeOptional.has(i)) onToggleOptional(i)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, on open
  }, [])
  const includeKey = [...includeOptional].sort((a, b) => a - b).join(',')
  useEffect(() => {
    if (!uid) return
    if (picking || (at === 0 && got.size === 0 && timers.length === 0 && !includeKey)) return clearCook(uid)
    saveCook(uid, {
      v: 1,
      sig,
      method: method?.id ?? null,
      at,
      got: [...got],
      include: includeKey ? includeKey.split(',').map(Number) : [],
      timers,
      clock,
      savedAt: Date.now(),
    })
  }, [uid, sig, method?.id, picking, at, got, timers, clock, includeKey])
  useEffect(() => {
    if (saved && at !== Math.min(saved.at, steps.length)) setResumed(false)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only a move off the saved step
  }, [at])
  const startOver = () => {
    reset()
    setGot(new Set())
    setAt(0)
    setPicking(choosing)
    setResumed(false)
    if (uid) clearCook(uid)
  }
  /** The last step's button: this cook is over, so nothing is kept for next time. */
  const finish = () => {
    if (running) return setLeaving(true)
    if (uid) clearCook(uid)
    onClose()
  }
  // Splitting renumbers the steps, so it is offered only with no timer at all:
  // a running one is keyed to the step it started on, and a finished one's
  // banner still names its step until it is dismissed.
  const canSplit = steps.length > 0 && recipe.id != null && timers.length === 0
  // Steps the plain split would cut: a wait inside a longer step, named on
  // the Gather screen so it is seen before the pan is hot.
  // Only for steps Split Steps could actually rewrite (no hint it can't keep).
  const mixed = useMemo(
    () =>
      rewritable(view.instructions ?? '')
        ? plainPlan(splitSteps(view.instructions)).changes.map((c) => c.index)
        : [],
    [view.instructions],
  )

  // Saves the accepted split (#1002) into this method's steps alone, and only
  // if they are still what was split: a sync or another device may have
  // changed the recipe while the sheet was open.
  // Read, check and write in one transaction, so a sync can't land between.
  const saveSplit = (from: string, next: string) =>
    db.transaction('rw', db.recipes, async () => {
      const fresh = recipe.id != null ? await db.recipes.get(recipe.id) : undefined
      const patch = fresh && (stepsOf(fresh, method?.id) ?? '') === from ? withSteps(fresh, method?.id, next) : null
      if (!fresh || !patch) throw new Error('These steps changed while the split was open. Open Split Steps again.')
      await db.recipes.update(fresh.id!, patch)
    })

  const choose = (id: string) => {
    if (id !== method?.id) {
      // Another method's lines and steps: what was ticked and timed was for
      // the old one.
      setGot(new Set())
      reset()
      onPickMethod(id)
    }
    setAt(0)
    setPicking(false)
  }

  const indexed = view.ingredients.map((ing, i) => ({ ing, i }))
  const required = indexed.filter(({ ing }) => !ing.optional)
  const optional = indexed.filter(({ ing }) => ing.optional)

  // The recipe's own words, range and all, tappable for other units (#1061)
  // except inside a row that is itself a button (`plain`).
  const amountCell = (ing: Recipe['ingredients'][number], plain = false) =>
    ing.quantity == null ? (
      <span className="cook-amt" />
    ) : (
      <AmountTap line={ing} factor={factor} estimated={ing.amountEstimated} className="cook-amt" plain={plain} />
    )

  // An "or" line's other choice (#1086), so the cook can switch at the stove.
  // It takes a line of its own under the row: the name column is too narrow on
  // a phone for "or 2 lb ground turkey" beside the amount. A row that is itself
  // a button shows it as words only.
  const nameCell = (ing: Recipe['ingredients'][number], i: number, tappable = true) => (
    <>
      <span className="cook-name">{titleCase(ing.displayName)}</span>
      <SwapPill line={ing} factor={factor} onSwitch={tappable ? () => onSwitchChoice(i) : undefined} />
    </>
  )

  const ingredientCells = (ing: Recipe['ingredients'][number], i: number, ticked: boolean, box = true) => (
    <>
      {box && (
        <span className="opt-check" aria-hidden="true">
          {ticked ? '✓' : ''}
        </span>
      )}
      {amountCell(ing, !box)}
      {nameCell(ing, i, box)}
    </>
  )

  /** A gather row: ticking is an overlay button so the amount can be its own (#1061). */
  const gatherRow = (ing: Recipe['ingredients'][number], i: number) => (
    <div key={i} className={got.has(i) ? 'cook-ing on' : 'cook-ing'}>
      <button className="row-hit" aria-label={ing.displayName} aria-pressed={got.has(i)} onClick={() => toggle(i)} />
      {ingredientCells(ing, i, got.has(i))}
    </div>
  )

  // What a timer is for, from its step's first words: "Step 3, Flip at 6 minutes"
  // means something three steps later; "Step 3" alone doesn't (#1034).
  const about = (step: number) => {
    const w = (steps[step - 1] ?? '').split(/\s+/).filter(Boolean)
    const head = w.slice(0, 4).join(' ').replace(/[.,;:!?]+$/, '')
    return head + (w.length > 4 ? '…' : '')
  }

  // The recipe's tips, shared then the method's: doneness cues and swaps the
  // cook needs at the stove, not only on the detail page (#1034).
  const tips = view.tips ?? []
  const tipsBlock = (open: boolean) =>
    tips.length > 0 && (
      <details key={`tips-${at}`} className="cook-tips" open={open}>
        <summary>
          Tips
          <Icon name="chevronDown" size={18} />
        </summary>
        <ul>
          {tips.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      </details>
    )

  const toggle = (i: number) =>
    setGot((s) => {
      const n = new Set(s)
      n.has(i) ? n.delete(i) : n.add(i)
      return n
    })

  // On the body, not inside the app: the estate bar is a sticky sibling above
  // everything in `.app`, and it sat over this view's close button (#999).
  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="cook-title"
      tabIndex={-1}
      className="fullview cook-mode"
    >
      <BackLayer key={backGen} onBack={onBack} />
      {/* While Split Steps is open, everything behind it is inert, so Tab can't
          leave the sheet for a control under the scrim (#1002). */}
      <div className="fullview-head" inert={behind}>
        <button className="icon-back" onClick={leave} aria-label="Leave cook mode">
          <Icon name="x" size={22} />
        </button>
        <h2 className="detail-title" id="cook-title">
          {titleCase(recipe.title)}
        </h2>
        {aiOn && !picking && (
          <button
            className={askOpen ? 'cook-ask-open on' : 'cook-ask-open'}
            aria-pressed={askOpen}
            onClick={() => setAsking((a) => !a)}
          >
            <Icon name="message" size={20} />
            Ask
          </button>
        )}
      </div>

      {(() => {
        // Finished timers always show, wherever you are. A running one shows here
        // while you are on another step, so a step further on never hides it.
        const shown = timers.filter((t) => t.done || t.step !== at)
        if (!shown.length) return null
        return (
          <div className="cook-timers" inert={behind}>
            {shown.map((t) =>
              t.done ? (
                <div key={t.key} className="cook-alarm" role="alert">
                  <span>
                    Timer done: step {t.step}, {about(t.step)}
                  </span>
                  <button className="cook-timer-btn" onClick={() => remove(t.key)}>
                    Dismiss
                  </button>
                </div>
              ) : (
                <div key={t.key} className="cook-alarm running">
                  <button className="cook-timer-jump" onClick={() => setAt(t.step)}>
                    Step {t.step}, {about(t.step)}: <b>{formatLeft(t.endsAt - now)}</b> left
                  </button>
                  <button className="cook-timer-btn" onClick={() => remove(t.key)}>
                    Cancel Timer
                  </button>
                </div>
              ),
            )}
          </div>
        )
      })()}

      <div className={askOpen ? 'fullview-body cook-body asking' : 'fullview-body cook-body'} inert={behind}>
        {/* A box of its own only in landscape Ask (index.css); otherwise display: contents. */}
        <div className="cook-main">
        {!picking && steps.length > 0 && (
          <button className="cook-where" onClick={() => setJumping(true)} aria-haspopup="dialog">
            {at === 0 ? 'Gather' : `Step ${at} of ${steps.length}`}
            <Icon name="chevronDown" size={18} />
          </button>
        )}
        {resumed && !picking && (
          <div className="cook-resume">
            <span>Picked up where you left off.</span>
            <button className="ghost" onClick={startOver}>
              Start Over
            </button>
          </div>
        )}
        {picking ? (
          <>
            <p className="cook-lead">Which method?</p>
            <div className="cook-methods">
              {methods.map((m) => (
                <button
                  key={m.id}
                  className={m.id === method?.id ? 'cook-method on' : 'cook-method'}
                  aria-pressed={m.id === method?.id}
                  onClick={() => choose(m.id)}
                >
                  <span className="cook-method-name">{m.name}</span>
                  {m.pros && <span className="cook-method-why">Pros: {m.pros}</span>}
                  {m.cons && <span className="cook-method-why">Cons: {m.cons}</span>}
                </button>
              ))}
            </div>
          </>
        ) : at === 0 ? (
          <>
            {method && <p className="cook-method-on">{method.name}</p>}
            {heat && (
              <p className="cook-heat">
                Step {heat.step} uses the {heat.appliance} at {heat.temp}. Heat it now.
              </p>
            )}
            <p className="cook-lead">
              Get these out.{factor !== 1 ? ` Amounts are for ${recipe.servings ? kitchenNumber(recipe.servings * factor) + ' servings' : `×${kitchenNumber(factor)}`}.` : ''}
            </p>
            <div className="cook-gather">
              {required.map(({ ing, i }) => gatherRow(ing, i))}
            </div>
            {optional.length > 0 && (
              <section className="cook-optional" aria-labelledby="cook-opt-head">
                <div className="cook-opt-top">
                  <h3 className="cook-group" id="cook-opt-head">
                    Optional
                  </h3>
                  {/* Fifteen toppings were fifteen taps (#1034). */}
                  {optional.length > 1 &&
                    (optional.every(({ i }) => includeOptional.has(i)) ? (
                      <button
                        className="ghost cook-opt-all"
                        onClick={() => optional.forEach(({ i }) => includeOptional.has(i) && onToggleOptional(i))}
                      >
                        Leave All Out
                      </button>
                    ) : (
                      <button
                        className="ghost cook-opt-all"
                        onClick={() => optional.forEach(({ i }) => !includeOptional.has(i) && onToggleOptional(i))}
                      >
                        Include All
                      </button>
                    ))}
                </div>
                <p className="cook-lead">Tap to include an ingredient. The steps show which ones you left out.</p>
                <div className="cook-gather">
                  {optional.map(({ ing, i }) => {
                    const on = includeOptional.has(i)
                    return (
                      <div key={i} className="cook-wrap">
                        {on ? (
                          gatherRow(ing, i)
                        ) : (
                          <button
                            className="cook-ing off"
                            aria-label={`Include ${ing.displayName}`}
                            onClick={() => onToggleOptional(i)}
                          >
                            {/* A + where a tick box would be: tapping this adds, it doesn't tick. */}
                            <span className="opt-check opt-add" aria-hidden="true">
                              <Icon name="plus" size={16} />
                            </span>
                            {ingredientCells(ing, i, false, false)}
                            <span className="cook-include">Include</span>
                          </button>
                        )}
                        {on && (
                          <button
                            className="cook-leave"
                            aria-label={`Leave out ${ing.displayName}`}
                            onClick={() => onToggleOptional(i)}
                          >
                            Leave Out
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            )}
            {!steps.length && (
              <p className="cook-lead">{method ? 'This method has no steps saved.' : 'This recipe has no steps saved.'}</p>
            )}
            {canSplit && (
              <div className="cook-split">
                {mixed.length > 0 && (
                  <p className="cook-split-note">
                    {mixed.length === 1 ? 'Step' : 'Steps'} {listOf(mixed.map((i) => i + 1))}{' '}
                    {mixed.length === 1 ? 'has a wait inside it' : 'have waits inside them'}. Split Steps gives each wait
                    its own step and timer.
                  </p>
                )}
                <button className="ghost cook-split-btn" onClick={() => setSplitting(view.instructions ?? '')}>
                  Split Steps
                </button>
              </div>
            )}
            {tipsBlock(true)}
          </>
        ) : (
          <>
            {method && <p className="cook-method-on">{method.name}</p>}
            <p className="cook-step">{steps[at - 1]}</p>
            {findDurations(steps[at - 1]).map((d) => {
              const t = timers.find((x) => x.key === timerKey(at, d) && !x.done)
              return t ? (
                <div key={t.key} className="cook-timer on">
                  <span className="cook-clock" role="timer">
                    {formatLeft(t.endsAt - now)}
                  </span>
                  <span className="cook-timer-note">{t.mark ? `left until ${d.label} in` : `left of ${d.label}`}</span>
                  <button className="cook-timer-btn" onClick={() => remove(t.key)}>
                    Cancel Timer
                  </button>
                </div>
              ) : d.mark && clock && clock.at + d.ms <= Math.max(now, Date.now()) ? (
                <div key={d.ms} className="cook-timer">
                  <span className="cook-timer-note">
                    {d.label} in was {formatLeft(Math.max(now, Date.now()) - clock.at - d.ms)} ago, counted from the step {clock.step} timer.
                  </span>
                </div>
              ) : (
                <div key={d.ms} className="cook-timer">
                  <button className="cook-timer-start" onClick={() => start(at, d)}>
                    Start Timer
                  </button>
                  <span className="cook-timer-note">
                    {d.mark
                      ? clock
                        ? `${d.label} in, counted from the step ${clock.step} timer`
                        : `${d.label} in. Start it when the food goes in.`
                      : d.range
                        ? `${d.label}, the low end of ${d.range}`
                        : d.label}
                  </span>
                </div>
              )
            })}
            {(() => {
              // The lines this step names, at the chosen servings (#1034).
              const named = linesInStep(steps[at - 1], view.ingredients)
              if (!named.length) return null
              return (
                <ul className="cook-step-lines" aria-label="Ingredients in this step">
                  {named.map((i) => {
                    const ing = view.ingredients[i]
                    // An optional the cook left out: the step still names it.
                    const left = ing.optional && !includeOptional.has(i)
                    return (
                      <li key={i} className={left ? 'cook-step-line off' : 'cook-step-line'}>
                        {amountCell(ing)}
                        {nameCell(ing, i)}
                        {left && <span className="cook-left">Left Out</span>}
                      </li>
                    )
                  })}
                </ul>
              )
            })()}
            {factor !== 1 && hasOwnAmount(steps[at - 1]) && (
              <p className="cook-scale-note">
                Amounts written in this step are for{' '}
                {recipe.servings
                  ? `${kitchenNumber(recipe.servings)} servings. You're making ${kitchenNumber(recipe.servings * factor)}.`
                  : `one batch. You're making ×${kitchenNumber(factor)}.`}
              </p>
            )}
            {/* Open on the last step: that's where "how do I know it's done" lives. */}
            {tipsBlock(at === steps.length)}
            {at < steps.length && <p className="cook-next">Next: {lead(steps[at])}</p>}
          </>
        )}
        </div>
        {askOpen && (
          <AskPanel
            key={`${method?.id ?? ''}:${at}`}
            gathering={at === 0}
            context={() => askContext(recipe, method?.id, factor, includeOptional, steps, at)}
            onClose={closeAsk}
          />
        )}
      </div>

      <div className="fullview-foot cook-foot" inert={behind}>
        <button
          className="ghost"
          onClick={() => (at === 0 ? setPicking(true) : setAt((a) => a - 1))}
          disabled={picking || (at === 0 && !choosing)}
        >
          Back
        </button>
        {picking ? (
          <button className="primary" onClick={() => method && choose(method.id)}>
            Gather
          </button>
        ) : at < total - 1 ? (
          <button className="primary" onClick={() => setAt((a) => a + 1)}>
            {at === 0 ? 'Start Cooking' : 'Next Step'}
          </button>
        ) : (
          <button className="primary" onClick={finish}>
            Finish Cooking
          </button>
        )}
      </div>
      {jumping && (
        <Sheet className="cook-jump" label="Steps" onClose={() => setJumping(false)}>
          <h3 className="sheet-title">Steps</h3>
          {['Gather', ...steps].map((s, i) => (
            <button
              key={i}
              className={i === at ? 'cook-jump-row on' : 'cook-jump-row'}
              aria-current={i === at ? 'step' : undefined}
              onClick={() => {
                setAt(i)
                setJumping(false)
              }}
            >
              <span className="cook-jump-n">{i === 0 ? '' : i}</span>
              <span className="cook-jump-text">{i === 0 ? s : lead(s, 14)}</span>
            </button>
          ))}
        </Sheet>
      )}
      {leaving && (
        <Sheet className="cook-leave-sheet" label="Leave cook mode" onClose={() => setLeaving(false)}>
          <h3 className="sheet-title">Leave Cook Mode?</h3>
          <p className="review-hint">
            {running === 1 ? 'Your timer' : `Your ${running} timers`} can't ring while Cook Mode is closed. Open it
            again to see {running === 1 ? 'it' : 'them'}.
          </p>
          <button className="primary" onClick={() => setLeaving(false)}>
            Keep Cooking
          </button>
          <button className="ghost" onClick={onClose}>
            Leave Cook Mode
          </button>
        </Sheet>
      )}
      {splitting !== null && (
        <SplitStepsSheet
          title={recipe.title}
          text={splitting}
          onUse={(next) => saveSplit(splitting, next)}
          onClose={() => setSplitting(null)}
        />
      )}
    </div>,
    document.body,
  )
}
