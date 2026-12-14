import { test } from 'node:test'
import assert from 'node:assert/strict'
import { draftKey, hasText } from './draft'
import { toRow } from './RecipeEditor'

const line = { displayName: 'flour', canonicalKey: 'flour', section: 'baking' as const, quantity: 2, unit: 'cup' }

test('rows made twice from one recipe are the same draft', () => {
  // Each toRow call hands out a new key, which must not count as an edit.
  const a = draftKey({ title: 'Bread', rows: [toRow({ ...line, or: { ...line, displayName: 'bread flour' } })] })
  const b = draftKey({ title: 'Bread', rows: [toRow({ ...line, or: { ...line, displayName: 'bread flour' } })] })
  assert.equal(a, b)
})

test('an edited amount, a renamed swap or a new row is a change', () => {
  const base = { title: 'Bread', rows: [toRow(line)] }
  const was = draftKey(base)
  assert.notEqual(draftKey({ ...base, rows: [{ ...base.rows[0], qtyText: '3' }] }), was)
  assert.notEqual(draftKey({ ...base, rows: [...base.rows, toRow({ ...line, displayName: '' })] }), was)
  assert.notEqual(draftKey({ ...base, title: 'Bread ' }), was)
  const swap = { title: 'Bread', rows: [toRow({ ...line, or: { ...line, displayName: 'rye' } })] }
  const renamed = { ...swap, rows: [{ ...swap.rows[0], orRow: { ...swap.rows[0].orRow!, displayName: 'spelt' } }] }
  assert.notEqual(draftKey(renamed), draftKey(swap))
})

test('New Recipe counts only typed text', () => {
  assert.equal(hasText('', '  ', '\n'), false)
  assert.equal(hasText('', 'Pancakes'), true)
})
