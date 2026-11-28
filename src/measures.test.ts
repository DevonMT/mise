/**
 * Alternate measurements (#1061): the tap popover's equivalents, the Units
 * setting and the grocery list row's other unit.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { equivalents, listAlt, say, shownAmount, type AmountLine, type UnitSystem } from './measures'

const L = (quantity: number, unit: string, displayName = 'chicken broth', quantityMax?: number): AmountLine => ({
  quantity,
  unit,
  displayName,
  quantityMax,
})
const eq = (l: AmountLine, factor = 1) => equivalents(l, factor)?.items.map(say) ?? null
const shown = (l: AmountLine, system: UnitSystem, factor = 1) => say(shownAmount(l, factor, system))
const alt = (l: AmountLine, system: UnitSystem) => {
  const a = listAlt(l, system)
  return a ? say(a) : null
}

test('volume to volume, every US unit and metric', () => {
  assert.deepEqual(eq(L(1, 'tsp')), ['5 ml'])
  assert.deepEqual(eq(L(1, 'tbsp')), ['3 tsp', '15 ml'])
  assert.deepEqual(eq(L(1, 'cup')), ['16 tbsp', '8 fl oz', '½ pint', '237 ml'])
  assert.deepEqual(eq(L(16, 'fl oz')), ['2 cups', '1 pint', '½ quart', '473 ml'])
  assert.deepEqual(eq(L(1, 'pint')), ['2 cups', '16 fl oz', '½ quart', '473 ml'])
  assert.deepEqual(eq(L(1, 'quart')), ['4 cups', '32 fl oz', '2 pints', '946 ml'])
  assert.deepEqual(eq(L(1, 'gallon')), ['16 cups', '8 pints', '4 quarts', '3.79 L'])
  assert.deepEqual(eq(L(100, 'ml')), ['about 7 tbsp'])
  assert.deepEqual(eq(L(1, 'l')), ['4¼ cups'])
})

test('weight to weight, every unit', () => {
  assert.deepEqual(eq(L(1, 'oz', 'bacon')), ['28 g'])
  assert.deepEqual(eq(L(1, 'lb', 'bacon')), ['16 oz', '454 g'])
  assert.deepEqual(eq(L(8, 'oz', 'bacon')), ['½ lb', '227 g'])
  assert.deepEqual(eq(L(500, 'g', 'ground beef')), ['17¾ oz'])
  assert.deepEqual(eq(L(1500, 'g', 'potatoes')), ['3¼ lb', '1.5 kg'])
  assert.deepEqual(eq(L(1, 'kg', 'potatoes')), ['about 2¼ lb'])
})

test('cups to grams and back through the table, with its source', () => {
  const flour = equivalents(L(1, 'cup', 'all-purpose flour'))!
  assert.deepEqual(flour.items.map(say), ['16 tbsp', '120 g', '4¼ oz'])
  assert.equal(flour.source?.name, 'all-purpose flour')
  assert.match(flour.source!.url, /kingarthurbaking\.com/)
  // Flour skips fl oz, pints and milliliters; its grams come from the table.
  assert.deepEqual(eq(L(250, 'g', 'flour')), ['8¾ oz', 'about 2 cups'])
  assert.deepEqual(eq(L(8, 'oz', 'cream cheese')), ['½ lb', '227 g', '1 cup'])
  assert.deepEqual(eq(L(2, 'tbsp', 'unsalted butter')), ['6 tsp', '28 g'])
  // Under an ounce, no US weight beside the grams.
  assert.deepEqual(eq(L(1, 'tsp', 'baking soda')), ['6 g'])
  // A liquid keeps its milliliters and gets grams, not a weight in ounces.
  assert.deepEqual(eq(L(1, 'cup', 'milk')), ['16 tbsp', '8 fl oz', '½ pint', '237 ml', '244 g'])
  assert.equal(equivalents(L(1, 'cup', 'chicken broth'))!.source, undefined)
})

test('a bare oz is weight, except on a liquid', () => {
  assert.deepEqual(eq(L(8, 'oz', 'shredded cheddar')), ['½ lb', '227 g', '2 cups'])
  const cream = equivalents(L(16, 'oz', 'heavy cream'))!
  assert.deepEqual(cream.items.map(say).slice(0, 4), ['2 cups', '1 pint', '½ quart', '473 ml'])
  assert.equal(cream.note, 'Read as fluid ounces, since heavy cream is a liquid.')
  // Sour cream and cream cheese are not liquids, whatever their names say.
  assert.equal(equivalents(L(8, 'oz', 'sour cream'))!.note, undefined)
  assert.equal(equivalents(L(8, 'oz', 'cream cheese'))!.note, undefined)
  // "fl oz" is always fluid.
  assert.deepEqual(eq(L(8, 'fl oz', 'water')), ['16 tbsp', '1 cup', '½ pint', '237 ml'])
})

test('fl oz, pints, quarts and gallons only for what pours', () => {
  assert.deepEqual(eq(L(3, 'cups', 'broccoli florets')), ['710 ml'])
  assert.deepEqual(eq(L(2, 'cups', 'baking mix')), ['473 ml'])
  assert.deepEqual(eq(L(1.5, 'cups', 'espresso')), ['12 fl oz', '355 ml'])
  assert.deepEqual(eq(L(2, 'tbsp', 'sweet Marsala')), ['6 tsp', '1 fl oz', '30 ml'])
  assert.deepEqual(eq(L(2, 'cups', 'water')), ['16 fl oz', '1 pint', '½ quart', '473 ml'])
  // A table row decides: molasses pours, peanut butter doesn't.
  assert.deepEqual(eq(L(0.5, 'cup', 'molasses')), ['8 tbsp', '4 fl oz', '118 ml', '170 g'])
  assert.deepEqual(eq(L(0.5, 'cup', 'peanut butter')), ['8 tbsp', '135 g', '4¾ oz'])
})

test('counts and missing amounts never convert', () => {
  for (const unit of ['can', 'package', 'clove', 'cloves', 'whole', '', 'pinch', 'bunch', 'dozen', 'stick', 'soup can']) {
    assert.equal(equivalents(L(2, unit, 'garlic')), null, unit)
    assert.equal(shown(L(2, unit, 'garlic'), 'metric'), shown(L(2, unit, 'garlic'), 'written'), unit)
    assert.equal(listAlt(L(2, unit, 'flour'), 'metric'), null, unit)
  }
  assert.equal(equivalents({ quantity: null, unit: 'cup', displayName: 'flour' }), null)
  assert.equal(equivalents({ quantity: 0, unit: 'cup', displayName: 'flour' }), null)
})

test('US amounts round to a measuring set, metric to whole numbers', () => {
  // ⅓ cup is 5⅓ tbsp: no clean tbsp, so only the metric amounts show.
  assert.deepEqual(eq(L(1 / 3, 'cup')), ['79 ml'])
  assert.deepEqual(eq(L(1 / 8, 'tsp')), ['about 1 ml'])
  // ¾ tsp and ½ tbsp are on the set.
  assert.deepEqual(eq(L(1.5, 'tsp')), ['½ tbsp', 'about 7 ml'])
  assert.equal(shown(L(59, 'ml'), 'us'), '¼ cup')
  assert.equal(shown(L(5, 'ml'), 'us'), '1 tsp')
  assert.equal(shown(L(15, 'ml'), 'us'), '1 tbsp')
  assert.equal(shown(L(2, 'l'), 'us'), '8½ cups')
  assert.equal(shown(L(4, 'l'), 'us'), '4¼ quarts')
  assert.equal(shown(L(150, 'g', 'ground beef'), 'us'), '5¼ oz')
})

test('"about" only when rounding moved the number more than 2%', () => {
  // 236.6 ml shows as 237 with no "about"; 1 kg is 2.2 lb, shown as about 2¼.
  assert.equal(shown(L(1, 'cup'), 'metric'), '237 ml')
  assert.equal(shown(L(1, 'tsp', 'vanilla'), 'metric'), '1 tsp')
  assert.equal(shown(L(1, 'oz', 'pecorino'), 'metric'), '28 g')
  assert.equal(shown(L(1000, 'g', 'chicken thighs'), 'us'), 'about 2¼ lb')
  assert.equal(shown(L(100, 'ml'), 'us'), 'about 7 tbsp')
})

test('the Units setting', () => {
  // As Written is the recipe's own words, range and all.
  assert.equal(shown(L(2, 'cup', 'flour', 3), 'written'), '2 to 3 cups')
  // US leaves US units alone and turns metric into cups or pounds.
  assert.equal(shown(L(2, 'cup', 'flour'), 'us'), '2 cups')
  assert.equal(shown(L(250, 'g', 'flour'), 'us'), 'about 2 cups')
  assert.equal(shown(L(500, 'g', 'ground beef'), 'us'), '17¾ oz')
  // Metric weighs what the table knows, measures the rest, keeps spoons.
  assert.equal(shown(L(2, 'cup', 'all-purpose flour'), 'metric'), '240 g')
  assert.equal(shown(L(0.5, 'cup', 'butter'), 'metric'), '113 g')
  assert.equal(shown(L(1, 'cup', 'milk'), 'metric'), '237 ml')
  assert.equal(shown(L(1, 'cup', 'chicken broth'), 'metric'), '237 ml')
  assert.equal(shown(L(2, 'tbsp', 'butter'), 'metric'), '2 tbsp')
  assert.equal(shown(L(1, 'lb', 'bacon'), 'metric'), '454 g')
  assert.equal(shown(L(16, 'oz', 'heavy cream'), 'metric'), '473 ml')
  assert.equal(shown(L(250, 'g', 'flour'), 'metric'), '250 g')
  // Ranges and the servings factor carry through.
  assert.equal(shown(L(1, 'cup', 'all-purpose flour', 2), 'metric'), '120 to 240 g')
  assert.equal(shown(L(1, 'cup', 'all-purpose flour'), 'metric', 2), '240 g')
  assert.equal(shown(L(1, 'cup', 'chicken broth'), 'written', 1.5), '1½ cups')
})

test('a ranged amount converts both ends', () => {
  assert.deepEqual(eq(L(2, 'cups', 'milk', 3)), [
    '16 to 24 fl oz',
    '1 to 1½ pints',
    '½ to ¾ quart',
    '473 to 710 ml',
    '488 to 732 g',
  ])
})

test('the list row shows the other unit only when it helps', () => {
  // Cups of something sold by weight: the weight, in the setting's system.
  assert.equal(alt(L(2, 'cups', 'all-purpose flour'), 'written'), '8½ oz')
  assert.equal(alt(L(2, 'cups', 'all-purpose flour'), 'us'), '8½ oz')
  assert.equal(alt(L(2, 'cups', 'all-purpose flour'), 'metric'), '240 g')
  // Spoons and liquids sold by volume get nothing.
  assert.equal(alt(L(2, 'tbsp', 'butter'), 'written'), null)
  assert.equal(alt(L(2, 'cups', 'milk'), 'written'), null)
  assert.equal(alt(L(2, 'cups', 'chicken broth'), 'us'), null)
  // A metric row on a US list, and a US row on a metric one.
  assert.equal(alt(L(500, 'g', 'ground beef'), 'us'), '17¾ oz')
  assert.equal(alt(L(500, 'g', 'ground beef'), 'written'), null)
  assert.equal(alt(L(1, 'lb', 'bacon'), 'metric'), '454 g')
  assert.equal(alt(L(1, 'lb', 'bacon'), 'us'), null)
})
