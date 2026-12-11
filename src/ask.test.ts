/**
 * Ask on a Cook Mode step (#1003): what the model is told. It must be what the
 * cook sees (the chosen method, the scaled amounts, the optional picks, the
 * step on screen) and nothing else about them.
 */
import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Recipe, RecipeIngredient } from './db'

const { askContext, askAboutStep } = await import('./ask')
const { listenError, pickVoice, voiceNoticeSeen, markVoiceNoticeSeen, VOICE_NOTICE } = await import('./useSpeech')

const line = (displayName: string, extra: Partial<RecipeIngredient> = {}): RecipeIngredient => ({
  displayName,
  canonicalKey: displayName.toLowerCase(),
  section: 'pantry',
  quantity: null,
  unit: null,
  ...extra,
})

const bacon: Recipe = {
  uid: 'r1',
  title: 'Bacon, Three Ways',
  servings: 4,
  createdAt: 0,
  ingredients: [line('bacon', { quantity: 1, unit: 'lb' }), line('black pepper', { optional: true })],
  tips: ['Save the fat.'],
  methods: [
    {
      id: 'oven',
      name: 'Oven',
      pros: 'Hands off',
      ingredients: [line('foil', { quantity: 1, unit: 'sheet' }), line('brown sugar', { quantity: 2, unit: 'tbsp', optional: true })],
      instructions: '1. Heat the oven to 400°F.\n2. Bake 18 minutes.',
      tips: ['Line the pan.'],
    },
    {
      id: 'pan',
      name: 'Pan',
      ingredients: [],
      instructions: '1. Lay strips in a cold pan.\n2. Cook over medium.',
    },
  ],
}

test('the context is the chosen method, scaled, with the optional picks and the step', () => {
  // Doubled to 8 servings; pepper (shared optional, index 1) left out, brown
  // sugar (the method's optional, index 3) included.
  const ctx = askContext(bacon, 'oven', 2, new Set([3]), ['Heat the oven to 400°F.', 'Bake 18 minutes.'], 2)
  assert.equal(ctx.title, 'Bacon, Three Ways')
  assert.equal(ctx.method, 'Oven')
  assert.equal(ctx.servings, 8)
  assert.equal(ctx.scale, 2)
  assert.deepEqual(ctx.ingredients, [
    { text: '2 lb bacon' },
    { text: 'black pepper', optional: 'left out' },
    { text: '2 sheet foil' },
    { text: '4 tbsp brown sugar', optional: 'included' },
  ])
  assert.deepEqual(ctx.steps, ['Heat the oven to 400°F.', 'Bake 18 minutes.'])
  assert.equal(ctx.step, 2)
  // Shared tips, then the method's.
  assert.deepEqual(ctx.tips, ['Save the fat.', 'Line the pan.'])
})

test('another method sends its own lines and none of the first one', () => {
  const ctx = askContext(bacon, 'pan', 1, new Set(), ['Lay strips in a cold pan.', 'Cook over medium.'], 1)
  assert.equal(ctx.method, 'Pan')
  assert.deepEqual(ctx.ingredients.map((i) => i.text), ['1 lb bacon', 'black pepper'])
  assert.ok(!JSON.stringify(ctx).includes('foil'))
})

test('a plain recipe has no method, a yield-less one no servings, and the step stays in range', () => {
  const chili: Recipe = {
    title: 'Chili',
    servings: 0,
    createdAt: 0,
    ingredients: [line('beans', { quantity: 2, unit: 'can' }), line('cumin', { quantity: 1, unit: 'tsp', amountEstimated: true })],
    instructions: 'Brown it. Simmer it.',
  }
  const ctx = askContext(chili, undefined, 1.5, new Set(), ['Brown it. Simmer it.'], 9)
  assert.equal(ctx.method, undefined)
  assert.equal(ctx.servings, undefined)
  assert.equal(ctx.scale, 1.5)
  assert.equal(ctx.step, 1)
  // Worded exactly as Cook Mode shows it (recipeAmount).
  assert.deepEqual(ctx.ingredients.map((i) => i.text), ['3 cans beans', '≈ 1½ tsp cumin'])
})

test('the context carries only the recipe: nothing about the person', () => {
  const ctx = askContext({ ...bacon, source: 'https://example.com/me', uid: 'secret-uid' }, 'oven', 1, new Set(), [], 0)
  assert.deepEqual(Object.keys(ctx).sort(), ['ingredients', 'method', 'scale', 'servings', 'step', 'steps', 'tips', 'title'])
  const json = JSON.stringify(ctx)
  assert.ok(!json.includes('secret-uid'))
  assert.ok(!json.includes('example.com'))
})

test('askAboutStep posts the question and recipe to /api/ask and returns the answer', async () => {
  const real = globalThis.fetch
  let sent: { url: string; body: unknown } | null = null
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent = { url, body: JSON.parse(String(init.body)) }
    return new Response(JSON.stringify({ answer: '  Until crisp, about 18 minutes.  ' }), { status: 200 })
  }) as typeof fetch
  try {
    const ctx = askContext(bacon, 'oven', 1, new Set(), ['Bake.'], 1)
    assert.equal(await askAboutStep(ctx, 'How crisp?'), 'Until crisp, about 18 minutes.')
    assert.ok(sent!.url.endsWith('/api/ask'))
    assert.deepEqual(sent!.body, { question: 'How crisp?', recipe: ctx })
  } finally {
    globalThis.fetch = real
  }
})

test('askAboutStep passes the server sentence on, and says so when the server is unreachable', async () => {
  const real = globalThis.fetch
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'AI features are part of Plus. You can still type items in by hand.' }), { status: 403 })) as typeof fetch
    await assert.rejects(askAboutStep(askContext(bacon, 'oven', 1, new Set(), [], 0), 'q'), /part of Plus/)
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch')
    }) as typeof fetch
    await assert.rejects(askAboutStep(askContext(bacon, 'oven', 1, new Set(), [], 0), 'q'), /Can't reach Mise to ask/)
    globalThis.fetch = (async () => new Response(JSON.stringify({ answer: '' }), { status: 200 })) as typeof fetch
    await assert.rejects(askAboutStep(askContext(bacon, 'oven', 1, new Set(), [], 0), 'q'), /didn't get an answer/)
  } finally {
    globalThis.fetch = real
  }
})

test('a cancelled question rejects quietly, without a timeout sentence', async () => {
  const real = globalThis.fetch
  globalThis.fetch = ((_u: string, init: RequestInit) =>
    new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new DOMException('x', 'AbortError'))))) as typeof fetch
  try {
    const ctrl = new AbortController()
    const p = askAboutStep(askContext(bacon, 'oven', 1, new Set(), [], 0), 'q', ctrl.signal)
    ctrl.abort()
    await assert.rejects(p, (e: Error) => e.name === 'AbortError')
  } finally {
    globalThis.fetch = real
  }
})

test('an already-cancelled question sends nothing, and a cancel during the body read still rejects', async () => {
  const real = globalThis.fetch
  let calls = 0
  try {
    globalThis.fetch = (async () => {
      calls++
      return new Response('{}', { status: 200 })
    }) as typeof fetch
    const done = new AbortController()
    done.abort()
    await assert.rejects(askAboutStep(askContext(bacon, 'oven', 1, new Set(), [], 0), 'q', done.signal), (e: Error) => e.name === 'AbortError')
    assert.equal(calls, 0)

    const ctrl = new AbortController()
    globalThis.fetch = (async () => {
      const res = new Response(JSON.stringify({ answer: 'late' }), { status: 200 })
      const json = res.json.bind(res)
      res.json = async () => {
        ctrl.abort()
        return json()
      }
      return res
    }) as typeof fetch
    await assert.rejects(askAboutStep(askContext(bacon, 'oven', 1, new Set(), [], 0), 'q', ctrl.signal), (e: Error) => e.name === 'AbortError')
  } finally {
    globalThis.fetch = real
  }
})

test('voice errors say what happened and what to do; a deliberate stop says nothing', () => {
  assert.equal(listenError('aborted'), null)
  assert.match(listenError('not-allowed')!, /microphone/)
  assert.match(listenError('no-speech')!, /Tap Speak/)
  for (const code of ['no-speech', 'not-allowed', 'audio-capture', 'network', 'weird']) {
    const msg = listenError(code)!
    assert.ok(!msg.includes('!'), msg)
    assert.ok(!/[—–]/.test(msg), msg)
  }
})

test('read-aloud prefers a voice on the device, so the answer text stays on the phone', () => {
  const v = (name: string, lang: string, localService: boolean) => ({ name, lang, localService }) as SpeechSynthesisVoice
  const voices = [v('Google US English', 'en-US', false), v('Samantha', 'en-US', true), v('Daniel', 'en-GB', true)]
  assert.equal(pickVoice(voices, 'en-US')?.name, 'Samantha')
  // Same language family when the exact one is only on the network.
  assert.equal(pickVoice([v('Google US English', 'en-US', false), v('Daniel', 'en-GB', true)], 'en-US')?.name, 'Daniel')
  // Nothing on the device: the browser's default.
  assert.equal(pickVoice([v('Google US English', 'en-US', false)], 'en-US'), undefined)
  assert.equal(pickVoice([], 'en-US'), undefined)
})

test('the voice notice shows once per device, and says where the audio goes', () => {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, val: string) => void store.set(k, val) },
  })
  assert.equal(voiceNoticeSeen(), false)
  markVoiceNoticeSeen()
  assert.equal(voiceNoticeSeen(), true)
  assert.equal(store.get('mise.voiceNotice'), '1')
  // Not a synced setting and not list data: it is about this browser.
  assert.match(VOICE_NOTICE, /Google/)
  assert.match(VOICE_NOTICE, /Apple/)
  assert.match(VOICE_NOTICE, /when you pause/)
  assert.ok(!/[—–!]/.test(VOICE_NOTICE))
  // Storage that throws (private mode) reads as not seen, and never throws.
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => { throw new Error('no') }, setItem: () => { throw new Error('no') } },
  })
  assert.equal(voiceNoticeSeen(), false)
  markVoiceNoticeSeen()
})
