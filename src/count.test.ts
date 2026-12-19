import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countOf } from './count'

test('countOf uses the singular only for one', () => {
  assert.equal(countOf(1, 'item'), '1 item')
  assert.equal(countOf(0, 'item'), '0 items')
  assert.equal(countOf(2, 'ingredient'), '2 ingredients')
  assert.equal(countOf(1, 'method'), '1 method')
})
