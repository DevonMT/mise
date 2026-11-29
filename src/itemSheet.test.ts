/**
 * The item sheet's two amount fields (#1073): Amount ("1½ cups") and What You
 * Buy ("2 × 15 oz can") are read by the paste's own number reader, and an
 * item whose fields were left as shown saves back exactly as stored.
 */
import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAmount, parseEntry } from './plainPaste'
import { amountEdit, amountField, formatBuy, itemAmounts, packEdit, parsePack } from './list'
import { singularUnit, unitWord } from './amount'
import type { Item } from './db'

test('Amount reads a number and takes the rest as the unit', () => {
  assert.deepEqual(parseAmount('2 lb'), { quantity: 2, unit: 'lb' })
  assert.deepEqual(parseAmount('2lbs'), { quantity: 2, unit: 'lb' })
  assert.deepEqual(parseAmount('1½ cups'), { quantity: 1.5, unit: 'cup' })
  assert.deepEqual(parseAmount('1 1/2 cups'), { quantity: 1.5, unit: 'cup' })
  assert.deepEqual(parseAmount('¾ tsp'), { quantity: 0.75, unit: 'tsp' })
  assert.deepEqual(parseAmount('⅛ tsp'), { quantity: 0.125, unit: 'tsp' })
  assert.deepEqual(parseAmount('3'), { quantity: 3, unit: undefined })
  assert.deepEqual(parseAmount('2 heads'), { quantity: 2, unit: 'head' })
  assert.deepEqual(parseAmount('2 packages'), { quantity: 2, unit: 'package' })
  assert.deepEqual(parseAmount('1 package'), { quantity: 1, unit: 'package' })
  assert.deepEqual(parseAmount('2 soup cans'), { quantity: 2, unit: 'soup can' })
  assert.deepEqual(parseAmount('8 fl oz'), { quantity: 8, unit: 'fl oz' })
  assert.deepEqual(parseAmount('to taste'), { quantity: undefined, unit: 'to taste' })
  assert.deepEqual(parseAmount('  '), {})
})

test('a range buys for its top, and text Amount cannot read keeps what was there', () => {
  assert.deepEqual(parseAmount('2-3 lb'), { quantity: 3, unit: 'lb' })
  assert.deepEqual(parseAmount('2 to 3 cups'), { quantity: 3, unit: 'cup' })
  assert.equal(parseAmount('2,5 lb'), null)
  assert.equal(parseAmount('-3'), null)
  assert.equal(parseAmount('1 (15 oz) can'), null)
  const item = { quantity: 2, unit: 'lb' }
  assert.deepEqual(amountEdit(item, '2,5 lb'), { quantity: 2, unit: 'lb' })
  assert.deepEqual(amountEdit(null, '-3'), { quantity: undefined, unit: undefined })
})

test('every amount the app shows reads back to itself', () => {
  for (const [q, u] of [
    [0.5, 'tsp'], [1.5, 'cup'], [4, 'cup'], [2, 'lb'], [1 / 3, 'cup'], [0.125, 'tsp'],
    [2, 'clove'], [3, 'leaf'], [2, 'bunch'], [12, 'oz'], [3, undefined],
  ] as Array<[number, string | undefined]>) {
    const back = parseAmount(amountField({ quantity: q, unit: u }))
    assert.ok(Math.abs((back.quantity ?? NaN) - q) < 0.01, `${q} ${u}`)
    assert.equal(back.unit, u, `${q} ${u}`)
  }
})

test('the add box reads the kitchen fractions amount.ts writes', () => {
  assert.deepEqual(parseEntry('1½ cups flour'), {
    displayName: 'flour', canonicalKey: 'flour', quantity: 1.5, unit: 'cup',
  })
  assert.equal(parseEntry('2 ½ cups milk')?.quantity, 2.5)
  assert.equal(parseEntry('7up')?.displayName, '7up')
})

test('singularUnit undoes only the plurals unitWord makes', () => {
  for (const u of ['cup', 'can', 'bunch', 'leaf', 'loaf', 'clove', 'soup can']) {
    assert.equal(singularUnit(unitWord(u, 2)), u)
  }
  assert.equal(singularUnit('oz'), 'oz')
  assert.equal(singularUnit('lbs'), 'lbs')
  assert.equal(singularUnit('Cups'), 'Cup')
})

test('What You Buy reads count, size and package', () => {
  assert.deepEqual(parsePack('3 × 15 oz can'), { buyCount: 3, sizeAmount: 15, sizeUnit: 'oz', packaging: 'can' })
  assert.deepEqual(parsePack('3 x 15 oz can'), { buyCount: 3, sizeAmount: 15, sizeUnit: 'oz', packaging: 'can' })
  assert.deepEqual(parsePack('2x14.5 oz can'), { buyCount: 2, sizeAmount: 14.5, sizeUnit: 'oz', packaging: 'can' })
  assert.deepEqual(parsePack('16 oz jar'), { sizeAmount: 16, sizeUnit: 'oz', packaging: 'jar' })
  assert.deepEqual(parsePack('64 fl oz carton'), { sizeAmount: 64, sizeUnit: 'fl oz', packaging: 'carton' })
  assert.deepEqual(parsePack('2 lb'), { sizeAmount: 2, sizeUnit: 'lb' })
  assert.deepEqual(parsePack('12 ct box'), { sizeAmount: 12, sizeUnit: 'ct', packaging: 'box' })
  assert.deepEqual(parsePack('dozen'), { packaging: 'dozen' })
  assert.deepEqual(parsePack('2 × dozen'), { buyCount: 2, packaging: 'dozen' })
  assert.deepEqual(parsePack('2 cans'), { buyCount: 2, packaging: 'can' })
  assert.deepEqual(parsePack('3'), { buyCount: 3 })
  assert.deepEqual(parsePack('2 xl bags'), { buyCount: 2, packaging: 'xl bags' })
  assert.deepEqual(parsePack('1 whole head'), { sizeAmount: 1, sizeUnit: 'whole', packaging: 'head' })
  assert.deepEqual(parsePack('2 pieces'), { buyCount: 2, packaging: 'piece' })
  assert.deepEqual(parsePack(''), {})
})

test('every pack the list shows reads back to itself', () => {
  for (const p of [
    { buyCount: 3, sizeAmount: 15, sizeUnit: 'oz', packaging: 'can' },
    { buyCount: 2, sizeAmount: 10.5, sizeUnit: 'oz', packaging: 'can' },
    { sizeAmount: 16, sizeUnit: 'oz', packaging: 'jar' },
    { sizeAmount: 1, sizeUnit: 'gal', packaging: 'jug' },
    { sizeAmount: 2, sizeUnit: 'lb' },
    { packaging: 'dozen' },
    { buyCount: 2, packaging: 'bunch' },
    { sizeAmount: 1, sizeUnit: 'whole', packaging: 'head' },
  ]) {
    assert.deepEqual(parsePack(formatBuy(p)), p)
  }
})

const canItem: Item = {
  id: 1, uid: 'u1', listId: 1, displayName: 'Black beans', canonicalKey: 'black beans',
  section: 'canned', checked: false, addedAt: 1, updatedAt: 1,
  quantity: 2, unit: 'can', buyCount: 2, sizeAmount: 15, sizeUnit: 'oz', packaging: 'can',
} as Item

test('an item edited only by name saves its amount and pack unchanged', () => {
  const odd = [
    canItem,
    // Values the fields can't show exactly: a third, a count with no pack, a size unit with no size.
    { ...canItem, quantity: 0.3333, unit: 'cups', buyCount: 1, sizeAmount: 16, sizeUnit: 'oz', packaging: 'jar' },
    { ...canItem, quantity: undefined, unit: 'bunch', buyCount: 2, sizeAmount: undefined, sizeUnit: undefined, packaging: undefined },
    { ...canItem, quantity: 1, unit: 'whole', buyCount: undefined, sizeAmount: undefined, sizeUnit: 'ct', packaging: undefined },
    { ...canItem, quantity: 2.5, unit: 'lb', buyCount: undefined, sizeAmount: undefined, sizeUnit: undefined, packaging: undefined },
  ]
  for (const item of odd) {
    const saved = itemAmounts(item, 'Renamed', amountField(item), formatBuy(item))
    assert.deepEqual(saved, {
      quantity: item.quantity, unit: item.unit,
      buyCount: item.buyCount, sizeAmount: item.sizeAmount, sizeUnit: item.sizeUnit, packaging: item.packaging,
    })
  }
})

test('changing the amount alone still rescales the pack count', () => {
  const milk = {
    ...canItem, displayName: 'Milk', quantity: 1, unit: 'cup',
    buyCount: 1, sizeAmount: 32, sizeUnit: 'fl oz', packaging: 'carton',
  }
  const saved = itemAmounts(milk, 'Milk', '5 cups', formatBuy(milk))
  assert.equal(saved.quantity, 5)
  assert.equal(saved.unit, 'cup')
  assert.equal(saved.buyCount, 2)
  assert.equal(saved.sizeAmount, 32)
})

test('a changed pack with no count keeps one, and a count taken out becomes one', () => {
  assert.equal(packEdit(canItem, '15 oz can').buyCount, 1)
  assert.equal(packEdit({ ...canItem, buyCount: 1 }, '16 oz can').buyCount, 1)
  assert.equal(packEdit({ ...canItem, buyCount: undefined }, '16 oz can').buyCount, undefined)
  assert.deepEqual(packEdit(canItem, ''), {})
  assert.deepEqual(packEdit(null, '2 × 15 oz can'), { buyCount: 2, sizeAmount: 15, sizeUnit: 'oz', packaging: 'can' })
})
