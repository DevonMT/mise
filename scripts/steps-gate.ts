/**
 * The steps gate (#1056): real recipes, the real parse and split prompts, a real
 * model. Not part of `npm test`; like ask-gate.ts it uses the Claude CLI's own
 * sign-in, never the broker. Run it after any change to the step rules in
 * SYSTEM_PROMPT or SPLIT_SYSTEM:
 *
 *   npx tsx scripts/steps-gate.ts            every case once
 *   npx tsx scripts/steps-gate.ts bacon 3    cases whose name starts with "bacon", 3 times each
 *
 * The CLI has no strict schema, so the schema goes in the prompt here. The model
 * is the one ask-gate.ts uses; pass another in STEPS_GATE_MODEL. Thinking is off,
 * as it is on both routes.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PARSE_SCHEMA, SPLIT_SCHEMA, SPLIT_SYSTEM, parseSystem, splitPrompt, splitReply, splitRequest } from '../server/src/parseContract.ts'
import { planChanges, splitSteps } from '../src/stepSplit.ts'

const MODEL = process.env.STEPS_GATE_MODEL ?? 'claude-opus-5-5'

interface ParseCase {
  name: string
  text: string
  /** Checked against the numbered steps as one text. */
  must: RegExp[]
  never?: RegExp[]
  /** Checked against the tips as one text. */
  tips?: RegExp[]
  /** Numbers the steps may hold that the source does not: differences between stated marks. */
  worked?: number[]
}

const PARSE: ParseCase[] = [
  {
    name: 'bacon marks',
    text: `Oven Bacon

1 lb thick-cut bacon

1. Lay the bacon on a foil-lined sheet pan.
2. Bake at 400°F. Flip at 6 minutes.
3. Start checking at 10 minutes; done by 13.`,
    must: [/^1\. [^\n]*(heat)[^\n]*400\s?°F/i, /\b6 minutes/i, /\b4 (more )?minutes/i, /\b3 (more )?minutes/i],
    never: [/\bat (6|10) minutes/i, /\bby 13\b/i],
    worked: [4, 3],
  },
  {
    name: 'casserole asides',
    text: `Dorito Casserole (serves 8)

1 lb ground beef
1 (10.5 oz) can cream of chicken soup
1 cup sour cream
1 (9 oz) bag Doritos, crushed
2 cups shredded cheddar cheese
9x13 baking dish

1. Brown the beef in a large skillet and drain it. Easy breezy!
2. Stir in the soup and sour cream. Don't let it boil or the sour cream will curdle.
3. Spread half the Doritos in the baking dish, top with the beef mixture and the cheese. Pro Tip: use the Cool Ranch ones for extra flavor.
4. Bake in a preheated 350 degree oven for 25-30 minutes or until bubbly.
5. Top with the rest of the Doritos and serve. My kids love this!`,
    must: [/^1\. [^\n]*heat[^\n]*350/i, /9\s?x\s?13/i, /bubbly[^\n]*25\s?(-|to)\s?30 minutes/i, /boil/i],
    never: [/easy breezy/i, /pro tip/i, /kids/i, /cool ranch/i],
    tips: [/cool ranch/i],
  },
  {
    name: 'rolls rise',
    text: `Dinner Rolls

3 cups flour
1 packet yeast
1 cup warm milk
2 tbsp butter

Mix everything and knead 8 minutes. Let rise 1 hour. Shape into 12 rolls and put them in a greased pan. Bake at 375°F for 18 minutes, until golden.`,
    must: [/rise[^]*heat the oven to 375/i, /golden[^\n]*18 minutes/i],
    never: [/^1\. [^\n]*heat the oven/i, /\d+\s?x\s?\d+|\d+-inch/i],
  },
  {
    name: 'nothing stated',
    text: `Grandma's Peach Cobbler

6 peaches
1 cup sugar
1 cup self-rising flour
1 cup milk
1 stick butter

Melt the butter in a baking dish. Mix the flour, sugar and milk and pour it over the butter. Lay the sliced peaches on top. Bake until golden.`,
    must: [/golden/i],
    never: [/°|degrees/i, /minutes|hour/i, /inch|\d\s?x\s?\d/i],
  },
  {
    name: 'range marks',
    text: `Air Fryer Wings

2 lb chicken wings
1 tsp salt

Salt the wings and put them in the air fryer basket. Air fry at 390°F. Flip at 10 to 12 minutes. Done by 22 minutes, when they are 165°F inside.`,
    must: [/10 to 12 minutes/i, /22 minutes/i, /390/, /165/],
    never: [/preheat/i],
  },
  {
    name: 'range no unit',
    text: `Oven Bacon

1 lb bacon

Lay the bacon on a sheet pan. Bake at 400°F. Flip at 6 to 7 minutes. Check at 10 minutes. Done by 13.`,
    must: [/at 6 to 7 minutes/i, /at 10 minutes[^\n]*by 13/i],
  },
  {
    name: 'range last',
    text: `Air Fryer Bacon

1 lb bacon

Lay the bacon in the basket and air fry at 400°F. Flip at 6 minutes. Done by 12 to 14 minutes.`,
    must: [/at 6 minutes/i, /by 12 to 14 minutes/i],
  },
  {
    name: 'total and mark',
    text: `Baked Ziti

1 lb ziti
1 jar marinara
2 cups mozzarella

Mix the cooked ziti and marinara in a baking dish. Bake at 350°F for 45 minutes, sprinkling the cheese on at 35 minutes.`,
    must: [/35 minutes/i, /10 (more )?minutes/i],
    never: [/45 minutes/i],
    worked: [10],
  },
  {
    name: 'degrees no unit',
    text: `Roast Potatoes

1 kg potatoes
3 tbsp oil

Toss the potatoes in the oil. Roast at 180 degrees for 50 minutes until crisp.`,
    must: [/^1\. [^\n]*heat[^\n]*180/i, /crisp[^\n]*50 minutes/i],
    never: [/°|180 ?[FC]\b|fahrenheit|celsius/i],
  },
  {
    name: 'conditional time',
    text: `Air Fryer Wings

2 lb chicken wings

Air fry the wings at 390°F for 20 minutes. If using frozen wings, add 8 minutes. Serve hot. Tip: ranch is great on the side.`,
    must: [/frozen[^\n]*8 minutes|8 minutes[^\n]*frozen/i],
    never: [/ranch/i],
    tips: [/ranch/i],
  },
  {
    name: 'lengths stay',
    text: `Pan Pork Chops

4 pork chops
1 tbsp oil

Heat the oil in a skillet. Fry the chops 5 minutes a side. Cover and cook 10 minutes, turning halfway through. Rest 3 minutes.`,
    must: [/5 minutes (a|per|on each) side/i, /10 minutes[^\n]*halfway/i, /3 minutes/i],
    never: [/preheat/i, /°/],
  },
]

interface SplitCase {
  name: string
  title: string
  steps: string[]
  must: RegExp[]
}

const SPLIT: SplitCase[] = [
  {
    name: 'split bacon',
    title: 'Air Fryer Bacon',
    steps: ['Lay the bacon in the basket and air fry at 400°F, flip at 6 minutes, then start checking at 10 minutes; done by 13.'],
    must: [/at 6 minutes/i, /at 10 minutes[^\n]*by 13/i],
  },
  {
    name: 'split casserole',
    title: 'Dorito Casserole',
    steps: [
      'Brown the beef in a large skillet and drain it. Easy breezy!',
      'Preheat the oven to 350°F and spread the beef in a 9x13-inch dish. Pro Tip: use the Cool Ranch ones for extra flavor.',
      'Top with the cheese and bake 25 to 30 minutes or until bubbly, then let it rest 5 minutes.',
    ],
    must: [/^Preheat the oven to 350°F\.?$/im, /^Pro Tip: [^\n]*$/im, /25 to 30 minutes or until bubbly/i],
  },
]

// An empty folder, so the CLI picks up no project of its own.
const cwd = mkdtempSync(join(tmpdir(), 'steps-gate-'))
const systemFile = (name: string, system: string, schema: unknown) => {
  const f = join(cwd, name)
  writeFileSync(f, `${system}\n\nReply with one JSON object matching this schema and nothing else: ${JSON.stringify(schema)}`)
  return f
}
const parseFile = systemFile('parse.txt', parseSystem(true), PARSE_SCHEMA)
const splitFile = systemFile('split.txt', SPLIT_SYSTEM, SPLIT_SCHEMA)

function ask(file: string, prompt: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // One command line through the shell: on Windows `claude` is a .cmd file. Nothing in it comes from a recipe.
    const p = spawn(`claude -p --model ${MODEL} --system-prompt-file "${file}" --tools "" --setting-sources "" --strict-mcp-config --no-session-persistence`, { cwd, shell: true, env: { ...process.env, MAX_THINKING_TOKENS: '0' } })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${err || out}`))
      try {
        resolve(JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)))
      } catch {
        reject(new Error(`not JSON: ${out}`))
      }
    })
    p.stdin.end(prompt)
  })
}

const numbers = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number)
const misses = (text: string, must: RegExp[], never: RegExp[] = []) => [
  ...must.filter((r) => !r.test(text)).map((r) => `missing ${r}`),
  ...never.filter((r) => r.test(text)).map((r) => `has ${r}`),
]

function report(name: string, wrong: string[], shown: string): boolean {
  console.log(`${wrong.length ? 'FAIL' : 'ok  '} ${name}\n${shown.replace(/^/gm, '     ')}${wrong.length ? `\n  >> ${wrong.join('\n  >> ')}` : ''}\n`)
  return !wrong.length
}

async function runParse(c: ParseCase): Promise<boolean> {
  const got = (await ask(parseFile, c.text)) as { instructions?: string; tips?: string[] }
  const text = got.instructions ?? ''
  const tips = (got.tips ?? []).join('\n')
  const wrong = [...misses(text, c.must, c.never), ...misses(tips, c.tips ?? []).map((m) => `tips ${m}`)]
  // Every number in a step is one the source states, or a worked difference.
  const stated = new Set([...numbers(c.text), ...(c.worked ?? [])])
  for (const s of splitSteps(text)) for (const n of numbers(s)) if (!stated.has(n)) wrong.push(`invented ${n} in "${s}"`)
  return report(c.name, wrong, `${text}\ntips: ${tips || '(none)'}`)
}

async function runSplit(c: SplitCase): Promise<boolean> {
  const req = splitRequest({ title: c.title, steps: c.steps })
  if (!req) throw new Error(`${c.name}: nothing to ask`)
  // Through the phone's own check, so a cut it would refuse fails here.
  const plan = planChanges(c.steps, splitReply(await ask(splitFile, splitPrompt(req))).steps)
  const by = new Map(plan.changes.map((x) => [x.index, x.after]))
  const text = c.steps.flatMap((s, i) => by.get(i) ?? [s]).join('\n')
  const open = text.split('\n').filter((p) => !/[.!?]$/.test(p)).map((p) => `no period: "${p}"`)
  return report(c.name, [...misses(text, c.must), ...open, ...plan.kept.map((i) => `the phone refused step ${i + 1}`)], text)
}

const [filter = '', times = '1'] = process.argv.slice(2)
const all = [...PARSE.map((c) => ({ name: c.name, run: () => runParse(c) })), ...SPLIT.map((c) => ({ name: c.name, run: () => runSplit(c) }))]
const runs = all.filter((c) => c.name.startsWith(filter)).flatMap((c) => Array.from({ length: Number(times) }, () => c))
if (!runs.length) throw new Error(`No case matches "${filter}".`)
let failed = 0
for (let i = 0; i < runs.length; i += 4) {
  const ok = await Promise.all(runs.slice(i, i + 4).map((r) => r.run()))
  failed += ok.filter((o) => !o).length
}
console.log(`${runs.length - failed} of ${runs.length} passed on ${MODEL}`)
process.exitCode = failed ? 1 : 0
