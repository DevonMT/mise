/**
 * Tombstones on the wire (#899): a delete the server already holds is not
 * sent again on every sync, and one it lost is.
 *
 *   node --test --import tsx src/tombstones.test.ts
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

type Rec = { kind: string; uid: string; updatedAt: number; body: Record<string, unknown> }
type Tomb = { kind: string; uid: string; deletedAt: number }
const server = { records: new Map<string, Rec>(), tombs: new Map<string, Tomb>() }
const key = (x: { kind: string; uid: string }) => `${x.kind}|${x.uid}`
/** The tombstones each push carried. */
const sent: Tomb[][] = []

;(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  const u = String(url)
  if (u.endsWith('/state')) {
    const body = JSON.parse(String(init!.body)) as { records: Rec[]; tombstones: Tomb[] }
    sent.push(body.tombstones)
    for (const r of body.records) {
      const cur = server.records.get(key(r))
      if (!cur || r.updatedAt > cur.updatedAt) server.records.set(key(r), r)
    }
    for (const t of body.tombstones) {
      const cur = server.tombs.get(key(t))
      server.tombs.set(key(t), { ...t, deletedAt: Math.max(cur?.deletedAt ?? 0, t.deletedAt) })
    }
    for (const [k, t] of server.tombs) {
      const r = server.records.get(k)
      if (r && t.deletedAt >= r.updatedAt) server.records.delete(k)
    }
    return new Response(JSON.stringify({
      records: [...server.records.values()], tombstones: [...server.tombs.values()], variant: null, account: 'acct-1',
    }))
  }
  if (u.endsWith('/shares')) return new Response(JSON.stringify({ shares: [] }))
  if (u.endsWith('/health')) return new Response(JSON.stringify({ variant: null, account: 'acct-1' }))
  return new Response('{}', { status: 404 })
}

const { db } = await import('./db')
const sync = await import('./sync')
const lists = await import('./lists')
store.set('mise.sync.enabled', '1')

const settle = () => new Promise((r) => setTimeout(r, 30))
const lastSent = () => sent.at(-1)!.map((t) => t.uid)

test('a delete the server holds is sent once, not on every sync', async () => {
  const listId = await lists.ensureSeed()
  const id = await db.items.add({ listId, displayName: 'milk', canonicalKey: 'milk', section: 'dairy', checked: false, backlog: false, createdAt: 1 })
  const uid = (await db.items.get(id))!.uid!
  assert.equal((await sync.sync()).ok, true)
  await db.items.delete(id)
  await settle()
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(lastSent(), [uid], 'the new delete goes')
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(lastSent(), [], 'and is not sent again')
})

test('a delete the server lost is sent again on the next sync', async () => {
  const [t] = await db.tombstones.toArray()
  server.tombs.clear() // the server restored from an older backup, say
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(lastSent(), [], 'held as of the last answer')
  assert.equal((await sync.sync()).ok, true)
  assert.deepEqual(lastSent(), [t.uid], 'the answer lacked it, so it goes')
  assert.ok(server.tombs.has(`item|${t.uid}`))
})

test('deleting a row again after an Undo raises its tombstone, and sends it', async () => {
  const listId = await lists.ensureSeed()
  const id = await db.items.add({ listId, displayName: 'eggs', canonicalKey: 'egg', section: 'dairy', checked: false, backlog: false, createdAt: 1 })
  const row = (await db.items.get(id))!
  await db.items.delete(id)
  await settle()
  assert.equal((await sync.sync()).ok, true)
  // Undo puts the row back as it was; then it is deleted again.
  await new Promise((r) => setTimeout(r, 5))
  const back = await db.items.add({ ...row, id: undefined } as never)
  const backAt = (await db.items.get(back))!.updatedAt!
  await db.items.delete(back)
  await settle()
  const tomb = await db.tombstones.where('[kind+uid]').equals(['item', row.uid!]).first()
  assert.ok((tomb?.deletedAt ?? 0) > backAt, 'newer than the row it deletes')
  assert.equal((await sync.sync()).ok, true)
  assert.ok(lastSent().includes(row.uid!), 'and it goes, though the older one was held')
  assert.ok(!server.records.has(`item|${row.uid}`), 'gone on the server too')
})

test('an Undo of a delete on a row stamped ahead beats its own delete, here and on the server (Fable 1)', async () => {
  const listId = await lists.ensureSeed()
  const ahead = Date.now() + 30_000 // another device's clock runs 30s fast
  const id = await sync.keepingStamps([db.items], () => db.items.add({
    uid: 'ahead-milk', listId, displayName: 'milk', canonicalKey: 'milk', section: 'dairy',
    checked: false, backlog: false, createdAt: 1, updatedAt: ahead,
  }))
  assert.equal((await sync.sync()).ok, true)
  const snapshot = (await db.items.get(id))!
  await db.items.delete(id)
  await settle()
  await db.items.bulkAdd([snapshot]) // Undo: the row as it was, same id and stamp
  const tomb = (await db.tombstones.where('[kind+uid]').equals(['item', 'ahead-milk']).first())!
  const back = (await db.items.get(id))!
  assert.ok(back.updatedAt! > tomb.deletedAt, 'newer than its own delete')
  assert.equal((await sync.sync()).ok, true)
  assert.ok(await db.items.get(id), 'still here after the sync')
  assert.ok(server.records.has('item|ahead-milk'), 'and on the server')
})
