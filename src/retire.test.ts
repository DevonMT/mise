/**
 * Retiring Next time / Someday (#821) is a repair on synced data, so it must
 * behave like fold.ts: lose to every real edit, drop nothing, make one sub-list
 * when two devices run it at once, and leave shared lists alone.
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

// The shares the platform reports: null = it could not be asked.
let sharesAnswer: Array<{ list_uid: string }> | null = []
let sharesAsked = 0
/** Runs while /shares is in flight: what a sync can do during that round trip. */
let duringShares: (() => Promise<void>) | null = null
globalThis.fetch = (async (url: string) => {
  if (String(url).endsWith('/shares')) {
    sharesAsked++
    if (duringShares) await duringShares()
    if (sharesAnswer == null) throw new Error('offline')
    return new Response(JSON.stringify({ shares: sharesAnswer }), { status: 200 })
  }
  throw new Error(`unexpected fetch ${url}`)
}) as typeof fetch

const { db } = await import('./db')
const { keepingStamps } = await import('./sync')
const { addItem } = await import('./list')
const { retireBacklog, retiredUid } = await import('./retire')
const { forgetShares } = await import('./fold')

let main = 0
const syncOn = (account = 'acct-1') => {
  store.set('mise.sync.enabled', '1')
  store.set('mise.sync.account', account)
}
beforeEach(async () => {
  store.clear()
  forgetShares()
  sharesAnswer = []
  duringShares = null
  sharesAsked = 0
  await db.items.clear()
  await db.lists.clear()
  await db.tombstones.clear()
  main = await db.lists.add({ name: 'My list', kind: 'grocery', createdAt: 1, uid: 'default:list', updatedAt: 0 })
})

const park = async (name: string, listId = main) => {
  const id = await addItem({ listId, displayName: name, section: 'pantry', backlog: true })
  return (await db.items.get(id))!
}
const subLists = async () => (await db.lists.toArray()).filter((l) => l.parentUid)

test('every write is one past the version it changed, so any real edit wins', async () => {
  const bread = await park('bread')
  const r = await retireBacklog()
  assert.equal(r.renamed, true)
  const list = (await db.lists.get(main))!
  assert.equal(list.name, 'Grocery Trip')
  assert.equal(list.updatedAt, 1, 'rename stamped version + 1, not now')
  const moved = (await db.items.get(bread.id!))!
  assert.equal(moved.updatedAt, bread.updatedAt! + 1)
  assert.equal(moved.uid, bread.uid)
  assert.equal(moved.backlog, false)
})

test('an offline phone that edits and parks the row again wins, and the next run moves it on with the edit', async () => {
  const bread = await park('bread')
  await retireBacklog()
  const next = (await subLists())[0]
  // An older build, offline, changed the amount on the parked row before it
  // heard about the move. Its stamp is its own clock: later than ours.
  // Arrives through sync with that stamp (applyRemote keeps a record's own).
  const theirs = bread.updatedAt! + 500
  await keepingStamps([db.items], () => db.items.put({ ...bread, quantity: 2, updatedAt: theirs }))
  await retireBacklog()
  const row = (await db.items.get(bread.id!))!
  assert.equal(row.listId, next.id)
  assert.equal(row.quantity, 2, 'the edit is kept')
  assert.equal(row.updatedAt, theirs + 1)
})

test('nothing is merged or dropped, even when the sub-list already has that line', async () => {
  await retireBacklog()
  await park('milk')
  await retireBacklog()
  const next = (await subLists())[0]
  await addItem({ listId: next.id!, displayName: 'eggs', section: 'dairy' })
  await park('eggs')
  const before = await db.items.count()
  await retireBacklog()
  assert.equal(await db.items.count(), before)
  assert.equal(await db.tombstones.count(), 0)
  assert.equal((await db.items.where('listId').equals(next.id!).toArray()).filter((i) => i.displayName === 'eggs').length, 2)
})

test('with sync on, two devices make the same sub-list uid; another account gets another', async () => {
  syncOn('acct-1')
  await park('bread')
  await retireBacklog()
  const [next] = await subLists()
  assert.equal(next.uid, await retiredUid('acct-1', 'default:list', 'Next Time'))
  assert.notEqual(next.uid, await retiredUid('acct-2', 'default:list', 'Next Time'))
  assert.ok(next.uid!.length <= 64, 'the platform takes uids up to 64 characters')
  assert.ok(!next.uid!.startsWith('default:'), 'not a singleton: it can be deleted')
})

test('a derived sub-list renamed since gets left alone; the rows go to a new one', async () => {
  syncOn()
  await park('bread')
  await retireBacklog()
  const [first] = await subLists()
  await db.lists.update(first.id!, { name: 'Costco' })
  await park('jam')
  await retireBacklog()
  const subs = await subLists()
  assert.equal(subs.length, 2)
  const fresh = subs.find((l) => l.name === 'Next Time')!
  assert.notEqual(fresh.uid, first.uid)
  // Not random: the next derived uid, so every device of the account agrees.
  assert.equal(fresh.uid, await retiredUid('acct-1', 'default:list', 'Next Time' + String.fromCharCode(10) + '1'))
  assert.deepEqual((await db.items.where('listId').equals(fresh.id!).toArray()).map((i) => i.displayName), ['jam'])
})

test('rows parked on a shared list stay put; nothing moves while the shares cannot be asked', async () => {
  syncOn()
  const shared = await db.lists.add({ name: 'House', kind: 'grocery', createdAt: 2, uid: 'shared-1' })
  await park('soap', shared)
  sharesAnswer = [{ list_uid: 'shared-1' }]
  assert.equal((await retireBacklog()).moved, 0)
  assert.equal((await subLists()).length, 0)
  await park('bread')
  sharesAnswer = null
  assert.equal((await retireBacklog()).moved, 0, 'offline: wait for a later sync')
  sharesAnswer = [{ list_uid: 'shared-1' }]
  assert.equal((await retireBacklog()).moved, 1, 'the private list moves, the shared one does not')
})

test('the shares are only asked when something is parked', async () => {
  syncOn()
  await retireBacklog()
  await retireBacklog()
  assert.equal(sharesAsked, 0)
})

test('the rename happens once per device: "My list" chosen again stays', async () => {
  await retireBacklog()
  await db.lists.update(main, { name: 'My list' })
  await retireBacklog()
  assert.equal((await db.lists.get(main))!.name, 'My list')
})

test('a parked row on a sub-list goes to the Next Time under its parent', async () => {
  const costco = await db.lists.add({ name: 'Costco', kind: 'grocery', createdAt: 3, uid: 'costco', parentUid: 'default:list' })
  await park('paper towels', costco)
  await retireBacklog()
  const next = (await subLists()).find((l) => l.name === 'Next Time')!
  assert.equal(next.parentUid, 'default:list')
  assert.equal((await db.items.where('listId').equals(next.id!).count()), 1)
})

// ---- Review fixes (2026-11-28) ---------------------------------------------

test('a second list named "Grocery Trip" is never deleted as a duplicate; nor is an empty sub-list', async () => {
  const { dedupeDefaultLists } = await import('./lists')
  const mine = await db.lists.add({ name: 'Grocery Trip', kind: 'grocery', createdAt: 5, uid: 'mine-1' })
  const sub = await db.lists.add({ name: 'Groceries', kind: 'grocery', createdAt: 6, uid: 'sub-1', parentUid: 'default:list' })
  await dedupeDefaultLists()
  assert.ok(await db.lists.get(mine))
  assert.ok(await db.lists.get(sub))
})

test('an add merges into a row an older build parked, and brings it back', async () => {
  const sharedish = await db.lists.add({ name: 'House', kind: 'grocery', createdAt: 2, uid: 'h-1' })
  const parked = await park('milk', sharedish)
  const id = await addItem({ listId: sharedish, displayName: 'milk', section: 'dairy' })
  assert.equal(id, parked.id)
  assert.equal((await db.items.get(id))!.backlog, false)
  assert.equal(await db.items.where('listId').equals(sharedish).count(), 1)
})

test('whenInStep resolves at once with sync off, and waits for a good sync once sync is switched on', async () => {
  const sync = await import('./sync')
  const within = (p: Promise<void>) => Promise.race([p.then(() => 'now'), new Promise((res) => setTimeout(() => res('waits'), 20))])
  assert.equal(await within(sync.whenInStep()), 'now', 'sync off')
  sync.setSyncEnabled(true)
  assert.equal(await within(sync.whenInStep()), 'waits', 'sync on, no good sync yet')
})

test('the table fill on recipe open keeps an edit that landed after the snapshot', async () => {
  const { standardizeRecipe } = await import('./recipes')
  const id = await db.recipes.add({ title: 'Beans', servings: 4, createdAt: 1, ingredients: [
    { displayName: 'kidney beans', canonicalKey: 'kidney beans', section: 'pantry', quantity: 1, unit: 'can' },
    { displayName: 'onion', canonicalKey: 'onion', section: 'produce', quantity: 1 },
  ] })
  const snapshot = (await db.recipes.get(id))!
  // Edited (here, or by a sync) after the screen read it.
  await db.recipes.update(id, { ingredients: snapshot.ingredients.map((l, i) => (i === 1 ? { ...l, quantity: 2 } : l)) })
  await standardizeRecipe(snapshot, false)
  const now = (await db.recipes.get(id))!
  assert.equal(now.ingredients[1].quantity, 2, 'the edit stands')
  assert.equal(now.ingredients[0].sizeAmount, 15, 'the gap is filled')
})

// ---- Fable round 1 (2026-11-28) ---------------------------------------------

test('sync switched off on a device with an account moves nothing and asks nobody (Fable round 2)', async () => {
  // Synced before; sync is off now. /shares would answer for whoever is signed
  // in, not necessarily this account, and the rows here are a stale copy.
  store.set('mise.sync.account', 'acct-1')
  const shared = await db.lists.add({ name: 'House', kind: 'grocery', createdAt: 2, uid: 'shared-1' })
  await park('soap', shared)
  await park('bread')
  assert.equal((await retireBacklog()).moved, 0)
  assert.equal(sharesAsked, 0)
  assert.equal((await subLists()).length, 0)
  assert.equal((await db.items.filter((i) => !!i.backlog).count()), 2)
})

test('a device with no account and sync on waits for its first sync to bind it', async () => {
  store.set('mise.sync.enabled', '1')
  await park('bread')
  assert.equal((await retireBacklog()).moved, 0)
  assert.equal(sharesAsked, 0)
})

test('no account: rows parked on a list and on its sub-list make one Next Time', async () => {
  const costco = await db.lists.add({ name: 'Costco', kind: 'grocery', createdAt: 3, uid: 'costco', parentUid: 'default:list' })
  await park('bread')
  await park('paper towels', costco)
  assert.equal((await retireBacklog()).moved, 2)
  const next = (await subLists()).filter((l) => l.name === 'Next Time')
  assert.equal(next.length, 1)
  assert.equal(await db.items.where('listId').equals(next[0].id!).count(), 2)
})

test('a device that never had an account asks nobody and uses a random uid', async () => {
  await park('bread')
  assert.equal((await retireBacklog()).moved, 1)
  assert.equal(sharesAsked, 0)
  const [next] = await subLists()
  assert.ok(!next.uid!.startsWith('r-'))
})

test("a shared sub-list named Next Time never takes a member's private rows", async () => {
  syncOn()
  // The owner's "Next Time", shared to this member; its parent uid reads as
  // the member's own default list.
  await db.lists.add({ name: 'Next Time', kind: 'grocery', createdAt: 2, uid: 'owners-next', parentUid: 'default:list' })
  sharesAnswer = [{ list_uid: 'owners-next' }]
  await park('bread')
  await retireBacklog()
  const bread = (await db.items.filter((i) => i.displayName === 'bread').first())!
  const to = (await db.lists.get(bread.listId))!
  assert.notEqual(to.uid, 'owners-next')
  assert.equal(to.uid, await retiredUid('acct-1', 'default:list', 'Next Time'))
})

test('two same-name sub-lists: every device picks the smallest uid, whatever its local ids', async () => {
  syncOn()
  // Made in the opposite order of their uids, so local id order disagrees.
  await db.lists.add({ name: 'Next Time', kind: 'grocery', createdAt: 2, uid: 'zz-later', parentUid: 'default:list' })
  await db.lists.add({ name: 'next time', kind: 'grocery', createdAt: 3, uid: 'aa-first', parentUid: 'default:list' })
  await park('bread')
  await retireBacklog()
  const bread = (await db.items.filter((i) => i.displayName === 'bread').first())!
  assert.equal((await db.lists.get(bread.listId))!.uid, 'aa-first')
})

test('the derived list wins over a smaller uid when it is live and still named so', async () => {
  syncOn()
  const derived = await retiredUid('acct-1', 'default:list', 'Next Time')
  await db.lists.add({ name: 'Next Time', kind: 'grocery', createdAt: 2, uid: derived, parentUid: 'default:list' })
  await db.lists.add({ name: 'Next Time', kind: 'grocery', createdAt: 3, uid: '0-smaller', parentUid: 'default:list' })
  await park('bread')
  await retireBacklog()
  const bread = (await db.items.filter((i) => i.displayName === 'bread').first())!
  assert.equal((await db.lists.get(bread.listId))!.uid, derived)
})

test('no sub-list is made when the parked rows are gone by the time it would be', async () => {
  syncOn()
  await park('bread')
  // A sync lands while /shares is answering and the row is gone (deleted, or
  // moved elsewhere): the plan is made, the re-read inside the write finds nothing.
  duringShares = async () => {
    await db.items.filter((i) => !!i.backlog).delete()
  }
  assert.equal((await retireBacklog()).moved, 0)
  assert.equal(sharesAsked, 1, 'it did get past the shares')
  assert.equal((await subLists()).length, 0)
})

test('rows only on lists known to be shared spare /shares a request', async () => {
  syncOn()
  const shared = await db.lists.add({ name: 'House', kind: 'grocery', createdAt: 2, uid: 'shared-1' })
  await park('soap', shared)
  sharesAnswer = [{ list_uid: 'shared-1' }]
  await retireBacklog()
  await retireBacklog()
  assert.equal(sharesAsked, 1)
})

test('the table fill on recipe open is stamped one past the recipe, not now', async () => {
  const { standardizeRecipe } = await import('./recipes')
  const id = await keepingStamps([db.recipes], () => db.recipes.add({ title: 'Beans 2', servings: 4, createdAt: 1, updatedAt: 1000, uid: 'rec-b2', ingredients: [
    { displayName: 'kidney beans', canonicalKey: 'kidney beans', section: 'pantry', quantity: 1, unit: 'can' },
  ] }))
  await standardizeRecipe((await db.recipes.get(id))!, false)
  const now = (await db.recipes.get(id))!
  assert.equal(now.ingredients[0].sizeAmount, 15)
  assert.equal(now.updatedAt, 1001)
})

test('the table fill gives a recipe with no uid one, as any write would', async () => {
  const { standardizeRecipe } = await import('./recipes')
  const id = await keepingStamps([db.recipes], () => db.recipes.add({ title: 'Old Beans', servings: 4, createdAt: 1, ingredients: [
    { displayName: 'kidney beans', canonicalKey: 'kidney beans', section: 'pantry', quantity: 1, unit: 'can' },
  ] }))
  assert.equal((await db.recipes.get(id))!.uid, undefined)
  await standardizeRecipe((await db.recipes.get(id))!, false)
  assert.ok((await db.recipes.get(id))!.uid)
})
