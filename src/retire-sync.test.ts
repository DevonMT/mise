/**
 * Retiring Next time / Someday through sync() itself (#821, Fable round 2):
 * two devices holding the same parked row, each syncing, end with one
 * "Next Time" at the derived uid and the row once on it.
 *
 * The in-memory platform is fold.test.ts's (the merge rules of devondoes
 * platform/src/mise.ts POST /state), answering for account 'acct-1'.
 */
import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
})
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {},
           matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } })
;(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class {}

// ---- The platform, one account, no shares joined in ------------------------

type Rec = { kind: string; uid: string; updatedAt: number; body: Record<string, unknown> }
type Tomb = { kind: string; uid: string; deletedAt: number }
const server = { records: new Map<string, Rec>(), tombs: new Map<string, Tomb>() }
const key = (x: { kind: string; uid: string }) => `${x.kind}|${x.uid}`
const DAY = 86_400_000

function postState(body: { records: Rec[]; tombstones: Tomb[] }) {
  for (const r of body.records) {
    const cur = server.records.get(key(r))
    if (!cur || r.updatedAt > cur.updatedAt) server.records.set(key(r), structuredClone(r))
  }
  for (const t of body.tombstones) {
    if (t.uid.startsWith('default:')) continue
    const cur = server.tombs.get(key(t))
    server.tombs.set(key(t), { ...t, deletedAt: Math.max(cur?.deletedAt ?? 0, t.deletedAt) })
  }
  for (const [k, t] of server.tombs) {
    const r = server.records.get(k)
    if (r && t.deletedAt >= r.updatedAt) server.records.delete(k)
  }
  for (const [k, t] of server.tombs) if (t.deletedAt < Date.now() - 90 * DAY) server.tombs.delete(k)
  return structuredClone({
    records: [...server.records.values()], tombstones: [...server.tombs.values()], variant: null,
    account: 'acct-1',
  })
}

/** What the platform's /shares answers: null = unreachable. */
let shared: string[] | null = []
let sharesAsked = 0
;(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  const u = String(url)
  if (u.endsWith('/state')) return new Response(JSON.stringify(postState(JSON.parse(String(init!.body)))))
  if (u.endsWith('/shares')) {
    sharesAsked++
    if (shared === null) throw new Error('offline')
    return new Response(JSON.stringify({ shares: shared.map((list_uid) => ({ list_uid, mine: true })) }))
  }
  if (u.endsWith('/health')) return new Response(JSON.stringify({ variant: null }))
  return new Response('{}', { status: 404 })
}

const { db } = await import('./db')
const sync = await import('./sync')
const lists = await import('./lists')
const fold = await import('./fold')
const { retiredUid } = await import('./retire')

type Device = { lists: unknown[]; items: unknown[]; tombstones: unknown[]; local: Record<string, string> }
const LOCAL = ['mise.sync.account', 'mise.retire.named']
async function snapshot(): Promise<Device> {
  const local: Record<string, string> = {}
  for (const k of LOCAL) if (store.has(k)) local[k] = store.get(k)!
  return structuredClone({
    lists: await db.lists.toArray(), items: await db.items.toArray(),
    tombstones: await db.tombstones.toArray(), local,
  })
}
async function become(d: Device) {
  await sync.keepingStamps([db.lists, db.items, db.tombstones], async () => {
    await db.lists.clear()
    await db.items.clear()
    await db.tombstones.clear()
    await db.lists.bulkAdd(structuredClone(d.lists) as never[])
    await db.items.bulkAdd(structuredClone(d.items) as never[])
    await db.tombstones.bulkAdd(structuredClone(d.tombstones) as never[])
  })
  for (const k of LOCAL) {
    if (d.local[k] != null) store.set(k, d.local[k])
    else store.delete(k)
  }
  fold.forgetShares()
}

test('two devices with the same parked row sync to one Next Time at the derived uid, the row once', async () => {
  store.set('mise.sync.enabled', '1')
  // whenInStep waits for this page's first good sync.
  let inStep = false
  void sync.whenInStep().then(() => {
    inStep = true
  })
  // An older build parked bread on the main list; both devices hold that state.
  const main = await lists.ensureSeed()
  await db.items.add({ listId: main, displayName: 'bread', canonicalKey: 'bread', section: 'bakery', checked: false, backlog: true, createdAt: 1 })
  const start = await snapshot()

  // Device 1 syncs: it pushes the parked row, then retires it locally.
  assert.equal((await sync.sync()).ok, true)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(inStep, true, 'whenInStep resolved after the ok sync')
  const d1 = await snapshot()
  // Device 2, from the same start, syncs before device 1 has pushed its move.
  await become(start)
  assert.equal((await sync.sync()).ok, true)
  const d2 = await snapshot()
  // Each pushes its move; then both pull.
  await become(d1)
  assert.equal((await sync.sync()).ok, true)
  await become(d2)
  assert.equal((await sync.sync()).ok, true)
  await become(d1)
  assert.equal((await sync.sync()).ok, true)

  const derived = await retiredUid('acct-1', 'default:list', 'Next Time')
  const nextOnServer = [...server.records.values()].filter((r) => r.kind === 'list' && r.body.name === 'Next Time')
  assert.deepEqual(nextOnServer.map((r) => r.uid), [derived], 'one Next Time, at the derived uid')
  const bread = [...server.records.values()].filter((r) => r.kind === 'item' && r.body.displayName === 'bread')
  assert.equal(bread.length, 1, 'the item once')
  assert.equal(bread[0].body.listUid, derived)
  assert.equal(bread[0].body.backlog, false)
  // Nothing left for either device to move.
  for (const d of [d1, d2]) {
    await become(d)
    await sync.sync()
    assert.equal(await db.items.filter((i) => !!i.backlog).count(), 0)
    assert.equal((await db.lists.toArray()).filter((l) => l.name === 'Next Time').length, 1)
  }
})
