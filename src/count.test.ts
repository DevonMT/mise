import { expect, test } from 'vitest'
import { countOf } from './count'

test('countOf uses the singular only for one', () => {
  expect(countOf(1, 'item')).toBe('1 item')
  expect(countOf(0, 'item')).toBe('0 items')
  expect(countOf(2, 'ingredient')).toBe('2 ingredients')
  expect(countOf(1, 'method')).toBe('1 method')
})
