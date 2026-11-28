import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KINDS, KIND_LIST, NEW_KINDS } from './kinds'

test('New List offers neither Routine nor Wishlist (#1036)', () => {
  const offered = NEW_KINDS.map((k) => k.kind)
  assert.deepEqual(offered, ['grocery', 'tasks', 'pantry', 'mealplan', 'packing'])
})

test('Routine and Wishlist lists still have their kind, so old and shared lists work', () => {
  assert.ok(KIND_LIST.some((k) => k.kind === 'routine'))
  assert.ok(KIND_LIST.some((k) => k.kind === 'wishlist'))
  assert.equal(KINDS.routine.schedule, true)
  assert.equal(KINDS.wishlist.prices, true)
})
