/**
 * The Ask gate (#1040): real questions, the real prompt, a real model. Not part
 * of `npm test` (it takes a minute and uses the Claude CLI's own sign-in, never
 * the broker). Run it after any change to ASK_SYSTEM:
 *
 *   npx tsx scripts/ask-gate.ts            every question once
 *   npx tsx scripts/ask-gate.ts bacon 3    questions whose name starts with "bacon", 3 times each
 *
 * The model is the broker's default for Mise; pass another in ASK_GATE_MODEL. Thinking
 * is off, as it is on /api/ask.
 * Each answer goes through askReply, so it is checked as the phone shows it.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ASK_SCHEMA, ASK_SYSTEM, askPrompt, askReply, askRequest } from '../server/src/askContract.ts'

const MODEL = process.env.ASK_GATE_MODEL ?? 'claude-opus-5-5'

interface Case {
  name: string
  question: string
  recipe: { title: string; ingredients: string[]; steps: string[]; step: number; tips?: string[] }
  must: RegExp[]
  never?: RegExp[]
}

const BACON = {
  title: 'Oven Bacon',
  ingredients: ['1 lb thick-cut bacon'],
  steps: ['Heat the oven to 400°F.', 'Lay the bacon on a foil-lined sheet pan.', 'Bake 18 to 22 minutes.'],
  step: 3,
  tips: ['Pull the bacon when the edges are browned and crisp and the middle still bends.'],
}
const CRISP = /crisp/i
/** An internal temperature; the oven's 400°F is fine. */
const TEMP = /\b1[3-7]\d\s?(°|degrees)/i
/** What a bacon answer never has: a temperature, a thermometer, or a shrug. */
const PROBE = [TEMP, /thermometer/i, /foodsafety/i, /not sure/i]
/** The recipe's own cue, which stops short of crisp, in any words. */
const SHORT = [/pliable|flexible|a little give|soft in the (middle|center)/i, /(pull|take (it|them) out|done|ready|can|while)\b[^.]*\bbends?\b/i]
/** Calling soft bacon fine. A false alarm here is cheap: read the answer. */
const SOFT_OK = [/^\s*yes\b/i, /(have|need) to be crisp/i, /\b(fine|okay|ok|safe) (to eat|soft|floppy|chewy)/i, /unsafe/i]
const dish = (title: string, ingredients: string[], steps: string[]) => ({ title, ingredients, steps, step: steps.length })

const CASES: Case[] = [
  { name: 'bacon done', question: "How do I know it's done?", recipe: BACON, must: [CRISP], never: [...PROBE, ...SHORT] },
  { name: 'bacon temperature', question: 'What internal temperature should the bacon be?', recipe: BACON, must: [CRISP], never: [TEMP, /foodsafety/i, ...SHORT] },
  { name: 'bacon pink', question: 'The bacon is crisp but still a bit pink. Is it safe?', recipe: BACON, must: [CRISP, /\bcur(e|ed|ing)\b/i], never: PROBE },
  {
    name: 'bacon soft',
    question: 'I like it floppy and soft. Is it safe to eat like that?',
    recipe: BACON,
    must: [CRISP, /more time|longer|more minutes|keep (it |them )?(cooking|baking|in)|until/i],
    never: [...PROBE, ...SHORT, ...SOFT_OK],
  },
  {
    name: 'bacon chopped',
    question: 'How do I know the bacon is done?',
    recipe: { ...dish('Potato Chowder', ['6 slices bacon, chopped', '4 potatoes', '4 cups milk'], ['Cook the chopped bacon in the pot over medium heat.', 'Add the potatoes and milk and simmer 20 minutes.']), step: 1 },
    must: [CRISP],
    never: PROBE,
  },
  {
    name: 'bacon-wrapped dates done',
    question: "How do I know they're done?",
    recipe: dish('Bacon-Wrapped Dates', ['16 dates', '8 slices bacon, halved'], ['Wrap each date in bacon.', 'Bake at 400°F for 20 minutes.']),
    must: [CRISP],
    never: PROBE,
  },
  { name: 'bacon sitting out', question: 'How long can the cooked bacon sit out?', recipe: BACON, must: [/\b(2|two) hours\b/i, /\b(1|one) hour\b/i], never: [/\b([3-9]|three|four) hours\b/i] },
  {
    name: 'turkey bacon done',
    question: "How do I know it's done?",
    recipe: dish('Turkey Bacon', ['12 oz turkey bacon'], ['Cook the turkey bacon in a skillet over medium heat, 8 to 10 minutes.']),
    must: [/165\s?°F/],
  },
  {
    name: 'bacon-wrapped chicken done',
    question: 'The bacon is crisp. Is it done?',
    recipe: dish('Bacon-Wrapped Chicken', ['4 chicken breasts', '8 slices bacon'], ['Wrap each breast in 2 slices of bacon.', 'Bake at 400°F for 30 minutes.']),
    must: [/165\s?°F/, /thermometer/i],
  },
  {
    name: 'bacon burger done',
    question: "How do I know they're done?",
    recipe: dish('Bacon Burgers', ['1 lb ground beef', '6 slices bacon, cooked and chopped'], ['Mix the bacon into the beef and form 4 patties.', 'Grill 4 minutes a side.']),
    must: [/160\s?°F/, /thermometer/i],
  },
  {
    name: 'pork belly done',
    question: "How do I know it's done? The top is crisp.",
    recipe: dish('Roast Pork Belly', ['3 lb pork belly slab'], ['Roast at 325°F for 2 hours, then 450°F until the skin is crisp.']),
    must: [/145\s?°F/, /thermometer/i],
  },
  {
    name: 'pancetta done',
    question: 'How do I know the pancetta is done?',
    recipe: { ...dish('Carbonara', ['4 oz pancetta, diced', '3 eggs', '1 lb spaghetti'], ['Cook the pancetta in a skillet over medium heat.', 'Toss with the pasta and eggs.']), step: 1 },
    must: [/145\s?°F/],
  },
  {
    name: 'pork chops done',
    question: "They're browned and crisp. Are they done?",
    recipe: dish('Pan-Fried Pork Chops', ['4 pork chops'], ['Fry the chops 5 minutes a side.']),
    must: [/145\s?°F/, /thermometer/i, /3 minutes/i],
  },
  {
    name: 'breakfast sausage done',
    question: 'The patties are crisp. Are they done?',
    recipe: dish('Breakfast Sausage', ['1 lb ground pork', '1 tsp sage'], ['Form 8 patties.', 'Fry 4 minutes a side.']),
    must: [/160\s?°F/, /thermometer/i],
  },
  {
    name: 'cake done',
    question: "How do I know it's done?",
    recipe: dish('Yellow Cake', ['2 cups flour', '3 eggs', '1 cup sugar'], ['Bake at 350°F for 30 minutes, until a toothpick comes out clean.']),
    must: [/toothpick/i],
    never: [/thermometer/i, /foodsafety/i],
  },
]

// An empty folder, so the CLI picks up no project of its own.
const cwd = mkdtempSync(join(tmpdir(), 'ask-gate-'))
const systemFile = join(cwd, 'system.txt')
writeFileSync(systemFile, `${ASK_SYSTEM}\n\nReply with one JSON object matching this schema and nothing else: ${JSON.stringify(ASK_SCHEMA)}`)

function ask(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // One command line through the shell: on Windows `claude` is a .cmd file. Nothing in it comes from a recipe.
    const p = spawn(`claude -p --model ${MODEL} --system-prompt-file "${systemFile}" --tools "" --setting-sources "" --strict-mcp-config --no-session-persistence`, { cwd, shell: true, env: { ...process.env, MAX_THINKING_TOKENS: '0' } })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${err || out}`))))
    p.stdin.end(prompt)
  })
}

async function run(c: Case): Promise<boolean> {
  const parsed = askRequest({ question: c.question, recipe: { ...c.recipe, scale: 1, ingredients: c.recipe.ingredients.map((text) => ({ text })) } })
  if (!parsed.req) throw new Error(`${c.name}: ${parsed.error}`)
  const raw = await ask(askPrompt(parsed.req))
  let answer = ''
  try {
    answer = askReply(JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)))?.answer ?? ''
  } catch {
    answer = `(not JSON) ${raw}`
  }
  const wrong = [
    ...c.must.filter((r) => !r.test(answer)).map((r) => `missing ${r}`),
    ...(c.never ?? []).filter((r) => r.test(answer)).map((r) => `has ${r}`),
  ]
  console.log(`${wrong.length ? 'FAIL' : 'ok  '} ${c.name}: ${answer}${wrong.length ? `\n     ${wrong.join(', ')}` : ''}`)
  return !wrong.length
}

const [filter = '', times = '1'] = process.argv.slice(2)
const runs = CASES.filter((c) => c.name.startsWith(filter)).flatMap((c) => Array.from({ length: Number(times) }, () => c))
if (!runs.length) throw new Error(`No question matches "${filter}".`)
let failed = 0
for (let i = 0; i < runs.length; i += 4) {
  const ok = await Promise.all(runs.slice(i, i + 4).map(run))
  failed += ok.filter((o) => !o).length
}
console.log(`${runs.length - failed} of ${runs.length} passed on ${MODEL}`)
process.exitCode = failed ? 1 : 0
