/**
 * Leaving a list somebody shares with you (#1560). The items are the owner's:
 * leaving must end the share and forget this device's copy, never write the
 * tombstones that would delete them from the owner's list.
 */
import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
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
;(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class {}

// What the platform answers to the unshare POST: a share row deleted, none
// (the owner already stopped sharing), or no answer at all.
let answer: 'left' | 'none' | 'offline' = 'left'
// What GET /shares answers: leaveList checks the list is somebody else's first.
let shares: Array<{ list_uid: string; mine: boolean; id: string }> = []
const posts: Array<{ url: string; body: unknown }> = []
;(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  if (answer === 'offline') throw new Error('offline')
  if (String(url).endsWith('/shares')) return { ok: true, json: async () => ({ shares }) }
  posts.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null })
  return { ok: true, json: async () => ({ ok: answer === 'left' }) }
}

const { db } = await import('./db')
const { leaveList, shareStanding } = await import('./lists')

async function seedShared() {
  const listId = (await db.lists.add({ uid: 'theirs-1', name: 'Sam’s Groceries', kind: 'grocery', createdAt: 1 })) as number
  const mine = (await db.lists.add({ uid: 'mine-1', name: 'Grocery Trip', kind: 'grocery', createdAt: 1 })) as number
  for (const [lid, name, uid] of [[listId, 'milk', 'i-milk'], [listId, 'eggs', 'i-eggs'], [mine, 'rice', 'i-rice']] as const) {
    await db.items.add({
      uid, listId: lid, displayName: name, canonicalKey: name, quantity: null, unit: null,
      section: 'Dairy', checked: false, backlog: false, createdAt: 1,
    } as never)
  }
  return { listId, mine }
}

beforeEach(async () => {
  answer = 'left'
  shares = [{ list_uid: 'theirs-1', mine: false, id: 'sam' }, { list_uid: 'mine-1', mine: true, id: 'sam' }]
  posts.length = 0
  await db.lists.clear()
  await db.items.clear()
  await db.tombstones.clear()
})

test('leaving ends the share and forgets the copy, with no tombstones', async () => {
  const { listId, mine } = await seedShared()
  const r = await leaveList(listId)
  assert.ok('list' in r && r.list.uid === 'theirs-1')
  assert.equal(posts.length, 1)
  assert.match(posts[0].url, /\/lists\/theirs-1\/unshare$/)
  assert.equal(await db.lists.get(listId), undefined)
  assert.deepEqual((await db.items.toArray()).map((i) => i.uid), ['i-rice'])
  assert.ok(await db.lists.get(mine), 'your own list is untouched')
  // A tombstone would delete milk and eggs from the owner's list on the next push.
  assert.deepEqual(await db.tombstones.toArray(), [])
})

test('the owner already stopped sharing: the copy still goes', async () => {
  const { listId } = await seedShared()
  answer = 'none'
  const r = await leaveList(listId)
  assert.ok('list' in r)
  assert.equal(await db.lists.get(listId), undefined)
  assert.deepEqual(await db.tombstones.toArray(), [])
})

test('offline: nothing is removed, and it says why', async () => {
  const { listId } = await seedShared()
  answer = 'offline'
  const r = await leaveList(listId)
  assert.ok('error' in r && /connect/.test(r.error))
  assert.ok(await db.lists.get(listId))
  assert.equal(await db.items.where('listId').equals(listId).count(), 2)
})

test('a list that is really yours is never left, whatever the sheet thought', async () => {
  const { listId, mine } = await seedShared()
  for (const id of [mine, listId]) {
    // mine-1 is shared OUT by you; theirs-1 is gone from /shares (stale sheet).
    shares = [{ list_uid: 'mine-1', mine: true, id: 'sam' }]
    const r = await leaveList(id)
    assert.ok('error' in r)
  }
  assert.equal(posts.length, 0, 'no unshare sent')
  assert.ok(await db.lists.get(mine))
  assert.ok(await db.lists.get(listId))
  assert.equal(await db.items.count(), 3)
})

test('a seeded list is never left', async () => {
  const id = (await db.lists.add({ uid: 'default:list', name: 'Grocery Trip', kind: 'grocery', createdAt: 1 })) as number
  const r = await leaveList(id)
  assert.ok('error' in r)
  assert.equal(posts.length, 0)
  assert.ok(await db.lists.get(id))
})

test('shareStanding: Leave for theirs, hold Delete while unknown', () => {
  const rows = [
    { list_uid: 'theirs-1', mine: false, name: 'Sam' },
    { list_uid: 'out-1', mine: true, name: 'Sam' },
  ]
  assert.deepEqual(shareStanding({ uid: 'theirs-1' }, rows, true), { kind: 'theirs', owner: 'Sam' })
  assert.deepEqual(shareStanding({ uid: 'out-1' }, rows, true), { kind: 'mine' })
  assert.deepEqual(shareStanding({ uid: 'mine-1' }, rows, true), { kind: 'mine' })
  assert.deepEqual(shareStanding({ uid: 'theirs-1' }, [{ list_uid: 'theirs-1', mine: false }], true),
    { kind: 'theirs', owner: 'the owner' })
  // /shares didn't answer: with sync on it could be theirs.
  assert.deepEqual(shareStanding({ uid: 'mine-1' }, null, true), { kind: 'unknown' })
  assert.deepEqual(shareStanding({ uid: 'mine-1' }, undefined, true), { kind: 'unknown' })
  assert.deepEqual(shareStanding({ uid: 'mine-1' }, null, false), { kind: 'mine' })
  assert.deepEqual(shareStanding({ uid: 'default:list' }, null, true), { kind: 'mine' })
})
