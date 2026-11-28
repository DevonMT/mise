import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { KEEP_MS, clearCook, cookSig, loadCook, saveCook, type CookSession } from './cookSession'

const store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  },
})
beforeEach(() => store.clear())

const T = 1_800_000_000_000
const sig = cookSig('Flip at 6 minutes.\nStart checking at 10 minutes; done by 13.', ['thick-cut bacon'])
const session = (over: Partial<CookSession> = {}): CookSession => ({
  v: 1,
  sig,
  method: 'uca96qfl',
  at: 2,
  got: [0],
  include: [],
  timers: [
    { key: '1:360000', step: 1, label: '6 minutes', ms: 360_000, endsAt: T + 60_000, done: false, mark: true },
    { key: '2:600000', step: 2, label: '10 minutes', ms: 600_000, endsAt: T + 300_000, done: false, mark: true },
  ],
  clock: { at: T - 300_000, step: 1 },
  savedAt: T,
  ...over,
})

test('picks a cook up where it was left', () => {
  saveCook('u1', session())
  const s = loadCook('u1', sig, 'uca96qfl', T + 1000)
  assert.equal(s?.at, 2)
  assert.deepEqual(s?.got, [0])
  assert.deepEqual(s?.clock, { at: T - 300_000, step: 1 })
  assert.deepEqual(s?.timers.map((t) => [t.endsAt, t.done]), [[T + 60_000, false], [T + 300_000, false]])
})

test('a timer that ended while closed comes back finished, so it shows without ringing', () => {
  saveCook('u1', session())
  const s = loadCook('u1', sig, 'uca96qfl', T + 120_000)
  assert.deepEqual(s?.timers.map((t) => t.done), [true, false])
})

test("a cook that no longer fits the recipe, the method or the clock isn't picked up", () => {
  saveCook('u1', session())
  assert.equal(loadCook('u1', cookSig('Other steps.', ['thick-cut bacon']), 'uca96qfl', T), null)
  assert.equal(loadCook('u1', cookSig('Flip at 6 minutes.\nStart checking at 10 minutes; done by 13.', ['bacon']), 'uca96qfl', T), null)
  assert.equal(loadCook('u1', sig, 'enwc3tco', T), null)
  assert.equal(loadCook('u1', sig, 'uca96qfl', T + KEEP_MS + 1), null)
  assert.equal(loadCook('u2', sig, 'uca96qfl', T), null)
  clearCook('u1')
  assert.equal(loadCook('u1', sig, 'uca96qfl', T), null)
})

test('a damaged save reads as nothing, or drops only its bad parts', () => {
  store.set('mise.cook.u1', '{not json')
  assert.equal(loadCook('u1', sig, 'uca96qfl', T), null)
  store.set('mise.cook.u1', JSON.stringify({ ...session(), got: [0, -1, 'x', 2.5, 3], timers: [{ key: 1 }, ...session().timers], clock: 'no' }))
  const s = loadCook('u1', sig, 'uca96qfl', T)
  assert.deepEqual(s?.got, [0, 3])
  assert.equal(s?.timers.length, 2)
  assert.equal(s?.clock, null)
})
