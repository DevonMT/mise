/**
 * Which ingredient lines a Cook Mode step names (#1034), so the step can show
 * their amounts at the chosen servings. Cooks read a step, not the list: "stir
 * in the taco seasoning" needs "2 packets" beside it, and a doubled recipe's
 * amounts never reach the step's own words otherwise.
 *
 * Pure and deliberately cautious. A line counts when its name or key, or its
 * head word alone when no other line shares it (and it isn't a describing
 * word like "red" or a generic one like "sauce"), appears as whole words. Missing a
 * line costs little (the Gather list has it); naming the wrong one would put a
 * wrong amount beside the step, so shared and generic words never count alone.
 */

export interface NamedLine {
  displayName: string
  canonicalKey?: string
  /** An "or" line's other choice (#1084). The step may name either one: a
   *  recipe that says "onion and garlic" still means the garlic powder line
   *  when that is the pick (#1086). Read loosely, since it comes off the wire. */
  or?: { displayName?: unknown; canonicalKey?: unknown }
}

/** Every name a line answers to: its own name and key, then its other choice's. */
function namesOf(line: NamedLine): string[] {
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const or = line.or && typeof line.or === 'object' ? line.or : undefined
  return [line.displayName, line.canonicalKey ?? '', str(or?.displayName), str(or?.canonicalKey)]
}

/** Lowercase words with accents off and a plain plural folded: "Jalapeños" -> "jalapeno". */
export function stepWords(text: string): string[] {
  return (text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z]+/g) ?? []).map(stem)
}

function stem(w: string): string {
  if (w.length > 4 && /(?:oes|ches|shes|xes)$/.test(w)) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1)
  return w
}

/** Words that only describe, or name something too general to point at one line. */
const NEVER_ALONE = new Set(
  (
    'a an the and or of with to for in on fresh dried ground lean large small medium big whole red green ' +
    'yellow white black brown dark light sweet hot mild sharp extra plain low reduced fat free sodium ' +
    'chopped diced sliced minced shredded grated crushed halved peeled cooked canned frozen raw boneless ' +
    'skinless baby cherry bell iceberg romaine sauce oil powder seasoning juice cream water mix flake ' +
    'extract leave seed broth stock paste sugar flour salt spray can jar bag box packet stick piece ' +
    'cup tbsp tsp oz lb pound ounce teaspoon tablespoon clove pinch dash optional taste about'
  ).split(' '),
)

/** The phrases a line answers to: its name and key, then its own unshared words. */
function phrases(line: NamedLine, shared: Map<string, number>): string[][] {
  const out: string[][] = []
  for (const name of namesOf(line)) {
    const w = stepWords(name)
    if (w.length) out.push(w)
  }
  // Alone, only the head word ("beef" of "lean ground beef"): "taco" in "cook
  // the taco meat" is not the taco seasoning.
  const heads = new Set(out.map((w) => w[w.length - 1]))
  for (const w of heads) if (w.length > 2 && !NEVER_ALONE.has(w) && shared.get(w) === 1) out.push([w])
  return out
}

/** Every place `needle` sits in `hay`, as word positions. */
function occurrences(hay: string[], needle: string[]): number[] {
  const out: number[] = []
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer
    out.push(i)
  }
  return out
}

/** Indices into `lines` that the step names, in the order the step names them. */
export function linesInStep(step: string, lines: NamedLine[]): number[] {
  const words = stepWords(step)
  // How many lines each word belongs to: a word two lines share points at neither.
  const shared = new Map<string, number>()
  for (const l of lines) {
    for (const w of new Set(namesOf(l).flatMap(stepWords))) {
      shared.set(w, (shared.get(w) ?? 0) + 1)
    }
  }
  // Every span of the step each line's phrases cover.
  const spans: Array<{ i: number; from: number; to: number }> = []
  lines.forEach((l, i) => {
    for (const p of phrases(l, shared)) for (const at of occurrences(words, p)) spans.push({ i, from: at, to: at + p.length })
  })
  // A span inside another line's longer one is that line's word, not this
  // one's: "green onions" names the green onions, not the onion line too, and
  // "brown sugar" isn't the sugar.
  const inside = (s: (typeof spans)[number]) =>
    spans.some((o) => o.i !== s.i && o.from <= s.from && o.to >= s.to && o.to - o.from > s.to - s.from)
  const first = new Map<number, number>()
  for (const s of spans) {
    if (inside(s)) continue
    const was = first.get(s.i)
    if (was === undefined || s.from < was) first.set(s.i, s.from)
  }
  return [...first].sort((a, b) => a[1] - b[1] || a[0] - b[0]).map(([i]) => i)
}

// Numbers that don't scale with servings: times, temperatures, pan sizes, step numbers.
const FIXED = [
  /(?:\d+(?:[.,/]\d+)?|[¼½¾⅓⅔⅛])\s*(?:(?:to|or|-|–|—)\s*\d+(?:[.,/]\d+)?\s*)?(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/gi,
  /\d+\s*(?:°|º|degrees?\b)\s*[fc]?/gi,
  /\d+\s*[x×]\s*\d+(?:\s*[x×]\s*\d+)?(?:-?\s*inch(?:es)?)?/gi,
  /\d+(?:\.\d+)?\s*-?\s*(?:inch(?:es)?|in\.|cm)\b/gi,
  /\b(?:step|steps|at|by)\s+\d+/gi,
  /\d+\s*%/g,
]

/**
 * Does the step's own text carry an amount that a scaled recipe changes?
 * "⅓ cup water", "4 large bowls", "about 12 spoonfuls". Times, temperatures,
 * pan sizes and "at 13" don't count.
 */
export function hasOwnAmount(step: string): boolean {
  let s = step
  for (const re of FIXED) s = s.replace(re, ' ')
  return /\d|[¼½¾⅓⅔⅛]/.test(s)
}

const TEMP = /(\d{3})\s*(?:°|º|degrees?\b)\s*([fc])?\b/i
const AIR = /\bair[ -]?fr(?:y|yer|ied|ies)\b/i
const OVEN = /\b(?:oven|bake[sd]?|baking|roast(?:s|ed|ing)?|broil(?:s|ed|ing)?)\b/i

/**
 * "Step 3 uses the oven at 400°F": the first step that cooks in an oven or an
 * air fryer at a stated heat, named on the Gather screen so the heat is on
 * before the pan is ready (#1034). Nothing when that is step 1 (it's the
 * first thing the cook reads anyway) or when no oven or air fryer is named.
 */
export function heatFirst(steps: string[]): { step: number; appliance: 'oven' | 'air fryer'; temp: string } | null {
  for (let i = 0; i < steps.length; i++) {
    const m = TEMP.exec(steps[i])
    if (!m) continue
    const n = +m[1]
    if (n < 150 || n > 550) continue
    const appliance = AIR.test(steps[i]) ? 'air fryer' : OVEN.test(steps[i]) ? 'oven' : null
    if (!appliance) continue
    if (i === 0) return null
    return { step: i + 1, appliance, temp: `${m[1]}°${(m[2] ?? 'F').toUpperCase()}` }
  }
  return null
}
