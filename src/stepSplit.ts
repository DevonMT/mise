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

/** A step label at the start of a line: "1. ", "2) ". Never "1.5 cups". */
const LINE_LABEL = /^\s*(\d{1,2})[.)](?!\d)\s*/
/** A label-shaped "N. " inside a paragraph, before a capital letter. */
const INLINE_LABEL = /(^|\s)(\d{1,2})[.)]\s+(?=["'“(]?\p{Lu})/gu

/**
 * Steps and the labels taken off them. A label is only taken when it carries
 * on the count (the next number, or 1 to start a new section): "12. Roll
 * each" after step 2 is the recipe's 12, not a step number, and stays text.
 * In one paragraph, labels count only from a "1." at its very start, so
 * "Divide the dough into 12. Roll each" is one step with its 12.
 */
function parseSteps(text: string | undefined): { steps: string[]; labels: string[] } {
  if (!text?.trim()) return { steps: [], labels: [] }
  const lines = text.split(/\n+/).filter((l) => l.trim())
  if (lines.length === 1) {
    const line = lines[0].trim()
    const cuts: Array<{ at: number; end: number; n: string }> = []
    let want = 1
    for (const m of line.matchAll(INLINE_LABEL)) {
      if (+m[2] !== want || (want === 1 && m.index !== 0)) continue
      cuts.push({ at: m.index + m[1].length, end: m.index + m[0].length, n: m[2] })
      want++
    }
    if (cuts.length >= 2) {
      const steps = cuts.map((c, i) => line.slice(c.end, cuts[i + 1]?.at ?? line.length).trim()).filter(Boolean)
      return { steps, labels: cuts.map((c) => c.n) }
    }
  }
  const labels: string[] = []
  let last = 0
  const steps = lines.map((l) => {
    const m = LINE_LABEL.exec(l)
    if (m && (+m[1] === last + 1 || +m[1] === 1)) {
      last = +m[1]
      labels.push(m[1])
      return l.slice(m[0].length).trim()
    }
    return l.trim()
  })
  return { steps: steps.filter(Boolean), labels }
}

/** Steps as Cook Mode shows them. Captured instructions are one string,
 *  usually "1. … \n2. …", sometimes one paragraph with the numbers inline. */
export function splitSteps(text: string | undefined): string[] {
  return parseSteps(text).steps
}

/** Whether the text numbers its steps ("1. …"), so a rewrite keeps that look. */
export function isNumbered(text: string | undefined): boolean {
  return parseSteps(text).labels.length > 0
}

/** Steps back into one text: numbered lines, or plain lines. */
export function stepsText(steps: string[], numbered: boolean): string {
  return steps.map((s, n) => (numbered ? `${n + 1}. ${s}` : s)).join('\n')
}

/* ---------- The gate ---------- */

const FRACTION = '¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚⅐⅑⅒'
/** Every number as written, by a plain rule: ASCII digits with their
 *  decimals and fractions, vulgar fractions, and any other digit (\p{N}). */
const NUMBERS = new RegExp(String.raw`\d+(?:[.,/]\d+)*[${FRACTION}]?|[${FRACTION}]|\p{N}+`, 'gu')
const numbersIn = (s: string) => (s.match(NUMBERS) ?? []).sort()
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * Whether the steps can be written back without losing a number: every
 * number in the text is either in a step or one of the step labels taken
 * off. A rewrite of text that fails this is never offered or saved.
 */
export function rewritable(text: string): boolean {
  const { steps, labels } = parseSteps(text)
  return sameList(numbersIn(text), [...numbersIn(steps.join('\n')), ...labels].sort())
}

// Words, numbers ("1.5", "1/2", "1½", "½", "⅙", any other digit), a degree
// mark ("°F"), and the punctuation that ends a clause (so a number's unit is
// never read across it).
const TOKEN = new RegExp(
  String.raw`(\d+(?:[.,]\d+)?(?:\/\d+)?[${FRACTION}]?|[${FRACTION}]|\p{N}+)|(°\s?\p{L}?)|(\p{L}+(?:['’]\p{L}+)*)|([.;:!?,])`,
  'giu',
)
const NUMBER_WORDS = new Set([
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'fifteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'ninety', 'half', 'quarter', 'third', 'dozen',
])
/** Joining words a cut may drop ("…, then add" becomes "Add"). */
const DROPPABLE = new Set(['and', 'then', 'meanwhile', 'also', 'next', 'while'])
/** Words one part may add, at most: "While it simmers," is three. */
const ADDED_PER_PART = 4
/** What a part may add besides words already in its step: a short lead such
 *  as "While it simmers," or "During that,". Nothing that is an instruction. */
const LEAD = ['while', 'as', 'meanwhile', 'it', 'its', 'the', 'they', 'them', 'this', 'that', 'these', 'those', 'is', 'are', 'during', 'until', 'when', 'still']
/** Words that turn an instruction around: never more of them than the step had. */
const NEGATING = new Set([
  'not', 'no', 'never', 'without', 'avoid', 'skip', 'stop', 'unless', 'instead', 'cannot',
  "don't", "can't", "won't", "shouldn't", "doesn't", "mustn't", 'dont', 'cant', 'wont', 'shouldnt',
])

interface Tokens {
  words: string[]
  /** Each number with the token right after it in the same clause: "20 minutes", "350 °f", "1 T". */
  amounts: string[]
}

function tokens(text: string): Tokens {
  const words: string[] = []
  const amounts: string[] = []
  const all = [...text.matchAll(TOKEN)]
  const raw = (m: RegExpMatchArray) => (m[1] ?? m[2] ?? m[3]).replace(/\s/g, '')
  all.forEach((m, n) => {
    if (m[4]) return
    const t = raw(m).toLowerCase().replace(/’/g, "'")
    words.push(t)
    if (m[1] || NUMBER_WORDS.has(t)) {
      const next = all[n + 1]
      const after = next && !next[4] ? raw(next) : ''
      // A unit of one or two letters keeps its case: "1 T" is a tablespoon,
      // "1 t" a teaspoon. Longer words don't ("20 Minutes" is "20 minutes").
      amounts.push(`${t} ${/^\p{L}{1,2}$/u.test(after) ? after : after.toLowerCase()}`)
    }
  })
  return { words, amounts }
}

/** A crude stem, so "simmers" and "simmering" count as "simmer". Numbers
 *  are compared exactly, in `amounts`, never through this. */
const stem = (w: string) => (/^\p{N}/u.test(w) || w.length <= 3 ? w : w.replace(/(?:ing|ed|es|e|s)$/, ''))
const LEAD_STEMS = new Set(LEAD.map(stem))

function counts(ws: string[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const w of ws) m.set(w, (m.get(w) ?? 0) + 1)
  return m
}

/**
 * Does `parts` say everything `original` says?
 * - Every amount, temperature, time, size and count is still there, each with
 *   the same word after it ("20 minutes" stays "20 minutes", never "20
 *   seconds" or "2 minutes"; "1 T" never becomes "1 t"), and no new one appears.
 * - Every word of the original is still there (a joining word such as "and"
 *   or "then" may go at a cut), so no instruction is dropped.
 * - Those words are still in the same order, so no action is moved ahead of
 *   another and no two things trade places ("the salt and the sugar").
 * - Each part adds at most a few words, and only a lead ("While it simmers,"):
 *   words from LEAD or already in the step. Never more "not", "never",
 *   "skip"... than the step had.
 */
export function keepsEverything(original: string, parts: string[]): boolean {
  const before = tokens(original)
  const after = parts.map(tokens)
  if (!sameList([...before.amounts].sort(), after.flatMap((t) => t.amounts).sort())) return false

  const had = counts(before.words.map(stem))
  const have = counts(after.flatMap((t) => t.words).map(stem))
  const kept = before.words.filter((w) => !DROPPABLE.has(w)).map(stem)
  for (const [w, n] of counts(kept)) if ((have.get(w) ?? 0) < n) return false

  // In order: the original's kept words, read through the parts end to end,
  // with added words allowed in between.
  const flat = after.flatMap((t) => t.words).map(stem)
  let at = 0
  for (const w of kept) {
    while (at < flat.length && flat[at] !== w) at++
    if (at++ >= flat.length) return false
  }

  const rawHad = counts(before.words)
  const rawHave = counts(after.flatMap((t) => t.words))
  for (const w of NEGATING) if ((rawHave.get(w) ?? 0) > (rawHad.get(w) ?? 0)) return false

  // What each part adds beyond the step's own words, part by part.
  const left = new Map(had)
  for (const t of after) {
    let added = 0
    for (const w of t.words.map(stem)) {
      const n = left.get(w) ?? 0
      if (n > 0) {
        left.set(w, n - 1)
        continue
      }
      if (!LEAD_STEMS.has(w) && !had.has(w)) return false
      if (++added > ADDED_PER_PART) return false
    }
  }
  return true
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
    // One line each, and a part with no letter or number in it ("." or "-")
    // is not a step: dropped before anything is counted.
    const after = parts
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.replace(/\s+/g, ' ').trim())
      .filter((x) => /[\p{L}\p{N}]/u.test(x))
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
  // Last guard: the new steps carry every number the old ones did, and the
  // text could be read back cleanly. Otherwise the text stays as it was.
  if (!rewritable(text) || !sameList(numbersIn(out.join('\n')), numbersIn(steps.join('\n')))) return text
  return stepsText(out, isNumbered(text))
}

/**
 * The model's plan, with the plain split standing in for every step that has
 * no model cut: one the model left alone or never saw (a capped request), and
 * one whose model cut the gate refused. `kept` is then only refused steps with
 * no plain cut either; `plainFor` names the refused ones cut the plain way.
 */
export function withFallback(model: SplitPlan, plain: SplitPlan): SplitPlan & { plainFor: number[] } {
  const cut = new Set(model.changes.map((c) => c.index))
  const stand = plain.changes.filter((c) => !cut.has(c.index))
  const plainFor = stand.map((c) => c.index).filter((i) => model.kept.includes(i))
  return {
    changes: [...model.changes, ...stand].sort((a, b) => a.index - b.index),
    kept: model.kept.filter((i) => !plainFor.includes(i)),
    plainFor,
  }
}
