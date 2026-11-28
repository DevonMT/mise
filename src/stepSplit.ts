import { findDurations } from './cookTimer'

/**
 * Splitting compound steps (#1002): "Simmer 20 minutes; meanwhile chop the
 * onions and toast the bread" hides the slow part inside a busy step, so the
 * cook misses it. Here a step is cut into one action each, with a wait on its
 * own line, where Cook Mode gives it its own timer.
 *
 * Two ways to cut, one gate:
 * - With AI on, the model proposes the cuts (`/api/split-steps`), which can
 *   split "add the beans and simmer 20 minutes" at the verb.
 * - Without it, `plainParts` cuts only at sentence breaks, semicolons,
 *   "meanwhile" and ", then" after a wait, and only in a step that has a wait.
 *   A step of quick actions has nothing slow to miss, so it is left alone.
 * Either way, every proposal passes `keepsEverything` (each amount stays
 * with its unit, no word of the recipe goes missing, nothing much is added)
 * or that step is kept as written, and the cook sees the result and accepts
 * it before anything is saved.
 */

/** Steps as Cook Mode shows them. Captured instructions are one string,
 *  usually "1. … \n2. …", sometimes one paragraph with the numbers inline.
 *  A step number needs a space after it, so "1.5 cups milk" keeps its 1. */
export function splitSteps(text: string | undefined): string[] {
  if (!text?.trim()) return []
  let parts = text.split(/\n+/)
  if (parts.length === 1) parts = text.split(/\s(?=\d{1,2}[.)]\s)/)
  return parts.map((p) => p.replace(/^\s*\d{1,2}[.)](?!\d)\s*/, '').trim()).filter(Boolean)
}

/** Whether the text numbers its steps ("1. …"), so a rewrite keeps that look. */
export function isNumbered(text: string | undefined): boolean {
  const lines = (text ?? '').split(/\n+/).filter((l) => l.trim())
  if (!lines.length) return false
  // One paragraph with the numbers inline ("1. Brown. 2. Simmer.") counts too.
  return /^\s*\d{1,2}[.)](?!\d)\s/.test(lines[0]) || (lines.length === 1 && splitSteps(text).length > 1)
}

/** Steps back into one text: numbered lines, or plain lines. */
export function stepsText(steps: string[], numbered: boolean): string {
  return steps.map((s, n) => (numbered ? `${n + 1}. ${s}` : s)).join('\n')
}

/* ---------- The gate ---------- */

const FRACTION = '¼½¾⅓⅔⅛⅜⅝⅞'
// Words, numbers ("1.5", "1/2", "1½", "½"), a degree mark ("°F"), and the
// punctuation that ends a clause (so a number's unit is never read across it).
const TOKEN = new RegExp(
  String.raw`(\d+(?:[.,]\d+)?(?:\/\d+)?[${FRACTION}]?|[${FRACTION}])|(°\s?\p{L}?)|(\p{L}+(?:['’]\p{L}+)*)|([.;:!?,])`,
  'giu',
)
const NUMBER_WORDS = new Set([
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'fifteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'ninety', 'half', 'quarter', 'third', 'dozen',
])
/** Joining words a cut may drop ("…, then add" becomes "Add"). */
const DROPPABLE = new Set(['and', 'then', 'meanwhile', 'also', 'next', 'while'])
/** Words a part may add, at most, on average: "While it simmers," is three. */
const ADDED_PER_PART = 4
/** Words that turn an instruction around: never added, only kept. */
const NEGATING = new Set(['not', 'no', 'never', "don't", 'don’t', 'dont', 'without', 'avoid'])

interface Tokens {
  words: string[]
  /** Each number with the token right after it in the same clause: "20 minutes", "350 °f". */
  amounts: string[]
}

function tokens(text: string): Tokens {
  const words: string[] = []
  const amounts: string[] = []
  const all = [...text.toLowerCase().matchAll(TOKEN)]
  all.forEach((m, n) => {
    if (m[4]) return
    const t = (m[1] ?? m[2] ?? m[3]).replace(/\s/g, '')
    words.push(t)
    if (m[1] || NUMBER_WORDS.has(t)) {
      const next = all[n + 1]
      const after = next && !next[4] ? (next[1] ?? next[2] ?? next[3]).replace(/\s/g, '') : ''
      amounts.push(`${t} ${after}`)
    }
  })
  return { words, amounts }
}

/** A crude stem, so "simmers" and "simmering" count as "simmer". Numbers
 *  are compared exactly, in `amounts`, never through this. */
const stem = (w: string) => (/^\d/.test(w) || w.length <= 3 ? w : w.replace(/(?:ing|ed|es|e|s)$/, ''))

function counts(ws: string[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const w of ws) m.set(w, (m.get(w) ?? 0) + 1)
  return m
}

/**
 * Does `parts` say everything `original` says?
 * - Every amount, temperature, time, size and count is still there, each with
 *   the same word after it ("20 minutes" stays "20 minutes", never "20
 *   seconds" or "2 minutes"), and no new one appears.
 * - Every word of the original is still there (a joining word such as "and"
 *   or "then" may go at a cut), so no instruction is dropped.
 * - Those words are still in the same order, so no action is moved ahead of
 *   another and no two things trade places ("the salt and the sugar").
 * - Only a few words are added (a lead like "While it simmers,"), and never
 *   one that turns an instruction around ("not", "never").
 */
export function keepsEverything(original: string, parts: string[]): boolean {
  const before = tokens(original)
  const after = parts.map(tokens)
  const amountsAfter = after.flatMap((t) => t.amounts)
  const a = counts(before.amounts)
  const b = counts(amountsAfter)
  if (a.size !== b.size) return false
  for (const [k, n] of a) if (b.get(k) !== n) return false

  const need = counts(before.words.filter((w) => !DROPPABLE.has(w)).map(stem))
  const had = counts(before.words.map(stem))
  const have = counts(after.flatMap((t) => t.words).map(stem))
  for (const [w, n] of need) if ((have.get(w) ?? 0) < n) return false

  // In order: the original's kept words, read through the parts end to end,
  // with added words allowed in between.
  const flat = after.flatMap((t) => t.words).map(stem)
  let at = 0
  for (const w of before.words.filter((x) => !DROPPABLE.has(x)).map(stem)) {
    while (at < flat.length && flat[at] !== w) at++
    if (at++ >= flat.length) return false
  }

  for (const w of NEGATING) if ((have.get(w) ?? 0) > (had.get(w) ?? 0)) return false

  const extra = [...have].reduce((sum, [w, n]) => sum + Math.max(0, n - (had.get(w) ?? 0)), 0)
  return extra <= ADDED_PER_PART * parts.length
}

/* ---------- The plain split (no AI) ---------- */

/** Words before a period that do not end a sentence ("1 tbsp. butter"). */
const ABBREVIATION = /\b(?:tsp|tbsp|tbs|oz|lb|lbs|min|mins|hr|hrs|sec|secs|approx|pkg|qt|pt|fl|no|vs|dr|st|in|ft|doz|deg|temp|etc|e\.g|i\.e)\.$/i
/** ...except a time right after its number ("simmer 20 min. Stir"): before a
 *  capital, that period ends the sentence, and it is the wait that matters. */
const TIME_END = /\d\s*(?:min|mins|hr|hrs|sec|secs)\.$/i

/** A step with something slow in it: a stated time, overnight, or a
 *  "meanwhile" that says other work happens during a wait. */
export function hasWait(step: string): boolean {
  return findDurations(step).length > 0 || /\b(?:overnight|meanwhile|until doubled)\b/i.test(step)
}

function tidy(piece: string): string {
  let s = piece.trim().replace(/^(?:and\s+)?then\s+/i, '')
  s = s.replace(/^meanwhile\b\s*,?\s*/i, 'Meanwhile, ')
  s = s.charAt(0).toUpperCase() + s.slice(1)
  s = s.replace(/[,;:]\s*$/, '')
  if (/[\p{L}\p{N}°)]$/u.test(s)) s += '.'
  return s
}

/**
 * One step cut at its plain breaks, or `[step]` when there is nothing to cut.
 * Only a step with a wait is cut: the point is that the slow part is not
 * missed, and a step of quick actions has none.
 */
export function plainParts(step: string): string[] {
  const s = step.replace(/\s+/g, ' ').trim()
  if (!hasWait(s)) return [step]
  const cuts: Array<{ at: number; skip: number }> = []
  // Sentence ends, not after an abbreviation.
  for (const m of s.matchAll(/[.!?]["'’”)]?(\s+)(?=[A-Z])/g)) {
    const upTo = s.slice(0, m.index + 1)
    if (ABBREVIATION.test(upTo) && !TIME_END.test(upTo)) continue
    cuts.push({ at: m.index + m[0].length - m[1].length, skip: m[1].length })
  }
  // Inside a "Meanwhile" sentence, a semicolon or ", then" is more work during
  // the wait: cutting it off would lose that it happens during the wait.
  const inMeanwhile = (i: number) => /\bmeanwhile\b[^.!?]*$/i.test(s.slice(0, i))
  // Semicolons.
  for (const m of s.matchAll(/;\s+/g)) if (!inMeanwhile(m.index)) cuts.push({ at: m.index, skip: m[0].length })
  // "…, meanwhile …" inside a sentence.
  for (const m of s.matchAll(/,\s+(?=meanwhile\b)/gi)) cuts.push({ at: m.index, skip: m[0].length })
  // ", then …" / " and then …" right after a stated time: "Cook 5 minutes, then add".
  for (const m of s.matchAll(/(?:,\s*(?:and\s+)?|\s+and\s+)(?=then\s)/gi)) {
    const clauseStart = Math.max(s.lastIndexOf('. ', m.index), s.lastIndexOf('; ', m.index), 0)
    if (!inMeanwhile(m.index) && findDurations(s.slice(clauseStart, m.index)).length) cuts.push({ at: m.index, skip: m[0].length })
  }
  if (!cuts.length) return [step]
  cuts.sort((a, b) => a.at - b.at)
  const pieces: string[] = []
  let from = 0
  for (const c of cuts) {
    if (c.at < from) continue
    pieces.push(s.slice(from, c.at))
    from = c.at + c.skip
  }
  pieces.push(s.slice(from))
  const out = pieces.map(tidy).filter((p) => /[\p{L}\p{N}]/u.test(p))
  return out.length >= 2 ? out : [step]
}

/* ---------- Proposals into changes ---------- */

export interface StepChange {
  /** Which step (0-based, in `splitSteps` order). */
  index: number
  before: string
  after: string[]
}

export interface SplitPlan {
  changes: StepChange[]
  /** Steps whose proposed split was refused by `keepsEverything` (0-based). */
  kept: number[]
}

/**
 * Proposals (from the model, or `plainParts`) checked against the steps.
 * Defensive: the model's answer is whatever came back, so anything that is
 * not an index in range with two or more text parts is ignored, the first
 * answer for an index wins, and a split that loses or changes anything is
 * refused (that step stays as written and is counted in `kept`).
 */
export function planChanges(steps: string[], proposals: unknown): SplitPlan {
  const changes: StepChange[] = []
  const kept: number[] = []
  const seen = new Set<number>()
  for (const p of Array.isArray(proposals) ? proposals : []) {
    if (!p || typeof p !== 'object') continue
    const { index, parts } = p as { index?: unknown; parts?: unknown }
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= steps.length) continue
    if (seen.has(index)) continue
    seen.add(index)
    if (!Array.isArray(parts)) continue
    const after = parts.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean)
    if (after.length < 2) continue
    // Two or more parts is a change even when the words are the same: the
    // cut is the point.
    const before = steps[index]
    if (after.length > 12 || !keepsEverything(before, after)) {
      kept.push(index)
      continue
    }
    changes.push({ index, before, after })
  }
  changes.sort((a, b) => a.index - b.index)
  kept.sort((a, b) => a - b)
  return { changes, kept }
}

/** The plain split of every step, through the same gate. */
export function plainPlan(steps: string[]): SplitPlan {
  return planChanges(steps, steps.map((s, index) => ({ index, parts: plainParts(s) })))
}

/** The text with the accepted changes in, every other step as it was. */
export function applyChanges(text: string, changes: StepChange[]): string {
  const steps = splitSteps(text)
  const by = new Map(changes.map((c) => [c.index, c]))
  const out = steps.flatMap((s, i) => {
    const c = by.get(i)
    // Only a change made from this very step: a stale one is never applied.
    return c && c.before === s ? c.after : [s]
  })
  return stepsText(out, isNumbered(text))
}

/**
 * The model's plan, with the plain split standing in for any step whose model
 * split the gate refused: that step still gets its sentence-break cut, if it
 * has one, instead of none. `kept` is then only the steps with no cut at all;
 * `plainFor` names the ones cut the plain way.
 */
export function withFallback(model: SplitPlan, plain: SplitPlan): SplitPlan & { plainFor: number[] } {
  const stand = plain.changes.filter((c) => model.kept.includes(c.index))
  const plainFor = stand.map((c) => c.index)
  return {
    changes: [...model.changes, ...stand].sort((a, b) => a.index - b.index),
    kept: model.kept.filter((i) => !plainFor.includes(i)),
    plainFor,
  }
}
