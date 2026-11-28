/**
 * The live half of sync (#1059): an open device must keep showing what the
 * other device does, and a tick must leave the phone, without anyone reopening
 * the app. The stream, the page and the network are fakes; the database and
 * sync() are the real ones.
 *
 *   npx tsx --test src/autoSync.test.ts
 */
import 'fake-indexeddb/auto'
import { test, mock, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map<string, string>([['mise.sync.enabled', '1']])
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
})
Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true })

type Handler = () => void
class Listeners {
  map = new Map<string, Set<Handler>>()
  addEventListener(t: string, h: Handler) {
    if (!this.map.has(t)) this.map.set(t, new Set())
    this.map.get(t)!.add(h)
  }
  removeEventListener(t: string, h: Handler) {
    this.map.get(t)?.delete(h)
  }
  emit(t: string) {
    for (const h of [...(this.map.get(t) ?? [])]) h()
  }
}

const page = Object.assign(new Listeners(), { visibilityState: 'visible' as 'visible' | 'hidden' })
const win = new Listeners()
Object.defineProperty(globalThis, 'document', { configurable: true, value: page })
Object.defineProperty(globalThis, 'window', { configurable: true, value: win })

class FakeStream extends Listeners {
  static all: FakeStream[] = []
  closed = false
  onerror: Handler | null = null
  constructor(public url: string) {
    super()
    FakeStream.all.push(this)
  }
  close() {
    this.closed = true
  }
  say(event: 'ready' | 'ping' | 'changed') {
    if (!this.closed) this.emit(event)
  }
}
Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: FakeStream })

/** What the server hands back; a test may put a record in it. */
let answer: { records: unknown[]; tombstones: unknown[] } = { records: [], tombstones: [] }
let pushes = 0
/** The next push hangs like a request cut off by a lock: it never settles
 *  until it is aborted. */
let hangNext = false
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  value: async (url: string, init?: { method?: string; signal?: AbortSignal }) => {
    if (init?.method === 'POST' && url.endsWith('/state')) {
      pushes++
      if (hangNext) {
        hangNext = false
        return new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      }
    }
    return { status: 200, ok: true, json: async () => answer }
  },
})

const { db } = await import('./db')
const { startAutoSync } = await import('./sync')

/** Let promises and the fake database (setImmediate, not mocked) catch up. */
async function settle() {
  for (let i = 0; i < 300; i++) await new Promise((r) => setImmediate(r))
}
async function advance(ms: number) {
  // A second at a time, so intervals and the work they start interleave.
  for (let t = 0; t < ms; t += 1_000) {
    mock.timers.tick(Math.min(1_000, ms - t))
    await settle()
  }
}
const latest = () => FakeStream.all[FakeStream.all.length - 1]

let stop: () => void = () => {}
beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 })
  FakeStream.all = []
  page.visibilityState = 'visible'
  answer = { records: [], tombstones: [] }
  hangNext = false
  stop = startAutoSync()
  await settle()
  latest().say('ready')
  await settle()
  pushes = 0
})
afterEach(() => {
  stop()
  mock.timers.reset()
})

test('a stream that keeps pinging stays the one stream, and the poll stays off', async () => {
  for (let i = 0; i < 8; i++) {
    await advance(25_000)
    latest().say('ping')
  }
  assert.equal(FakeStream.all.length, 1)
  assert.equal(pushes, 0, 'no poll while the stream is live')
})

test('a stream that goes quiet with no error is replaced, and the poll covers meanwhile', async () => {
  const first = latest()
  await advance(80_000)
  assert.ok(first.closed, 'the quiet stream was closed')
  assert.equal(FakeStream.all.length, 2, 'and a new one opened')
  // The new one has not said ready yet: not live, so the poll runs.
  await advance(40_000)
  assert.ok(pushes >= 1, 'the poll ran while no stream was confirmed')
})

test('the replacement stream syncs once it is open, for what the quiet one missed', async () => {
  await advance(80_000)
  const before = pushes
  latest().say('ready')
  await settle()
  assert.equal(pushes, before + 1)
})

test('coming back on screen replaces a stream that missed a ping, and syncs', async () => {
  page.visibilityState = 'hidden'
  page.emit('visibilitychange')
  // A phone page is frozen while locked: nothing arrives, no timer runs.
  mock.timers.setTime(Date.now() + 40_000)
  page.visibilityState = 'visible'
  page.emit('visibilitychange')
  await settle()
  assert.equal(FakeStream.all.length, 2, 'a new stream, not the one from before the lock')
  assert.ok(FakeStream.all[0].closed)
  assert.equal(pushes, 1, 'and a sync on show')
})

test('coming back on screen keeps a stream that is still talking', async () => {
  await advance(20_000)
  latest().say('ping')
  page.visibilityState = 'hidden'
  page.emit('visibilitychange')
  page.visibilityState = 'visible'
  page.emit('visibilitychange')
  await settle()
  assert.equal(FakeStream.all.length, 1)
})

test('a tick is pushed the moment the page hides, not after the debounce', async () => {
  const listId = await db.lists.add({ name: 'Trip', kind: 'grocery', createdAt: 1 })
  await settle()
  await advance(2_000)
  pushes = 0
  const id = await db.items.add({
    listId, displayName: 'Limes', canonicalKey: 'limes', section: 'produce',
    checked: false, backlog: false, createdAt: 1,
  } as never)
  await db.items.update(id, { checked: true })
  await settle()
  assert.equal(pushes, 0, 'still inside the debounce')
  page.visibilityState = 'hidden'
  page.emit('visibilitychange')
  await settle()
  assert.equal(pushes, 1, 'sent as the page hid')
  await advance(3_000)
  assert.equal(pushes, 1, 'and not sent twice')
})

test('pagehide sends a waiting push too', async () => {
  await db.lists.add({ name: 'Trip 2', kind: 'grocery', createdAt: 1 })
  await settle()
  win.emit('pagehide')
  await settle()
  assert.equal(pushes, 1)
})

test('a change from the other device syncs once and does not push back', async () => {
  const listId = await db.lists.add({ name: 'Shared', kind: 'grocery', createdAt: 1 })
  await advance(2_000)
  const listUid = (await db.lists.get(listId))!.uid!
  pushes = 0
  answer = {
    records: [{
      kind: 'item', uid: `other-${Math.random()}`, updatedAt: Date.now(),
      body: { listUid, displayName: 'Guacamole', canonicalKey: 'guacamole', section: 'other',
        checked: true, backlog: false, createdAt: 1 },
    }],
    tombstones: [],
  }
  latest().say('changed')
  await settle()
  await advance(5_000)
  assert.equal(pushes, 1, 'one sync for the change, and the merge scheduled no push of its own')
  const got = await db.items.where('canonicalKey').equals('guacamole').first()
  assert.equal(got?.checked, true)
})

test('a first stream that fails before ready still leaves its replacement to catch up', async () => {
  stop()
  FakeStream.all = []
  stop = startAutoSync()
  await settle()
  const first = latest()
  first.onerror?.()
  await advance(3_000) // the backoff
  assert.equal(FakeStream.all.length, 2)
  pushes = 0
  latest().say('ready')
  await settle()
  assert.equal(pushes, 1)
})

test('a push cut off as the page hid is given up, and the sync asked for on show goes out', async () => {
  await db.lists.add({ name: 'Trip 3', kind: 'grocery', createdAt: 1 })
  await settle()
  hangNext = true
  page.visibilityState = 'hidden'
  page.emit('visibilitychange')
  await settle()
  assert.equal(pushes, 1, 'the flush started a push, which hangs')
  page.visibilityState = 'visible'
  page.emit('visibilitychange')
  await settle()
  assert.equal(pushes, 1, 'the sync on show waits behind it')
  await advance(46_000)
  assert.ok(pushes >= 2, 'after the timeout the waiting sync went out')
})
