/**
 * A list that stopped being shared with you, on a device that still holds it
 * (#1561): the platform names it in `left`, and the device forgets it without
 * deletes. A list of yours is never dropped.
 */
import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import Dexie from 'dexie'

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
/** What the platform answers, and a tap to make while the push is out. */
let answer: { records: Rec[]; left?: unknown }
let during: (() => Promise<unknown>) | null = null
;(globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => {
  if (!String(url).endsWith('/state')) return new Response(JSON.stringify({ account: 'me', shares: [] }))
  await during?.()
  return new Response(JSON.stringify({ tombstones: [], variant: null, account: 'me', ...answer }))
}

const { db } = await import('./db')
const { sync } = await import('./sync')

const row = (listId: number, uid: string) => ({
  uid, listId, displayName: uid, canonicalKey: uid, quantity: null, unit: null,
  section: 'Dairy', checked: false, backlog: false, createdAt: 1,
}) as never
const listRec = (uid: string, name: string): Rec => ({ kind: 'list', uid, updatedAt: 1, body: { name, kind: 'grocery', createdAt: 1 } })

let theirs = 0
let mine = 0
beforeEach(async () => {
  store.clear()
  store.set('mise.sync.enabled', '1')
  store.set('mise.sync.account', 'me')
  during = null
  for (const t of [db.lists, db.items, db.tombstones, db.recipes, db.catalog, db.settings] as unknown as Dexie.Table[]) await t.clear()
  theirs = (await db.lists.add({ uid: 'sam-party', name: 'Party', kind: 'grocery', createdAt: 1 })) as number
  mine = (await db.lists.add({ uid: 'my-camp', name: 'Camp', kind: 'grocery', createdAt: 1 })) as number
  await db.items.bulkAdd([row(theirs, 'chips'), row(theirs, 'unsynced dip'), row(mine, 'tent')])
  answer = { records: [], left: ['sam-party'] }
})
const uids = async () => ({
  lists: (await db.lists.toArray()).map((l) => l.uid).sort(),
  items: (await db.items.toArray()).map((i) => i.uid).sort(),
})

test('the list and its items go, unsynced ones too, and leave no deletes to send', async () => {
  const r = await sync()
  assert.ok(r.ok)
  assert.deepEqual(await uids(), { lists: ['my-camp'], items: ['tent'] })
  assert.deepEqual(await db.tombstones.toArray(), [])
})

test('a platform that doesn’t send `left`, or sends nonsense, drops nothing', async () => {
  for (const left of [undefined, null, 'sam-party', [null, 7, '']]) {
    answer = { records: [], left }
    assert.ok((await sync()).ok)
    assert.deepEqual(await uids(), { lists: ['my-camp', 'sam-party'], items: ['chips', 'tent', 'unsynced dip'] })
  }
})

test('a list the same answer carries a record for stays: yours, or shared again', async () => {
  answer = { records: [listRec('my-camp', 'Camp'), listRec('sam-party', 'Party')], left: ['my-camp', 'sam-party'] }
  assert.ok((await sync()).ok)
  assert.deepEqual((await uids()).lists, ['my-camp', 'sam-party'])
  assert.equal((await uids()).items.length, 3)
})

test('a seeded list is never dropped', async () => {
  await db.lists.add({ uid: 'default:list', name: 'Grocery Trip', kind: 'grocery', createdAt: 1 })
  answer = { records: [], left: ['default:list'] }
  assert.ok((await sync()).ok)
  assert.ok((await uids()).lists.includes('default:list'))
})

test('an item moved to your own list while the push is out stays', async () => {
  during = async () => {
    during = null
    const chips = await db.items.where('uid').equals('chips').first()
    await db.items.update(chips!.id!, { listId: mine })
  }
  assert.ok((await sync()).ok)
  assert.deepEqual((await uids()).items, ['chips', 'tent'])
})

test('an item of yours moved onto it offline comes back where the account has it', async () => {
  const tent = await db.items.where('uid').equals('tent').first()
  await db.items.update(tent!.id!, { listId: theirs })
  answer = {
    records: [listRec('my-camp', 'Camp'), { kind: 'item', uid: 'tent', updatedAt: 5, body: { ...(row(0, 'tent') as object), listId: undefined, listUid: 'my-camp' } }],
    left: ['sam-party'],
  }
  assert.ok((await sync()).ok)
  const back = await db.items.where('uid').equals('tent').first()
  assert.equal(back?.listId, mine)
  assert.deepEqual(await uids(), { lists: ['my-camp'], items: ['tent'] })
})
