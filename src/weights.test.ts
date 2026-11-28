/**
 * The cup-weight table (#1061): each row holds to its published chart, every
 * row has a source, and each one matches the names a recipe uses for it and
 * stays apart from the look-alikes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WEIGHTS, SOURCES, gramsPerCup, weightRow } from './weights'

// Grams in one cup, worked out by hand from each chart line (King Arthur's
// chart, fetched 2026-11-28; USDA FDC 171265 for milk). "8 tablespoons, 113 g"
// is 226 g a cup; "1 tablespoon, 21 g" is 336.
const PER_CUP: Record<string, number> = {
  'peanut butter': 270,
  'cream cheese': 227,
  'sour cream': 227,
  buttermilk: 227,
  butter: 226,
  'heavy cream, light cream, or half-and-half': 227,
  milk: 244,
  yogurt: 227,
  'bread flour': 120,
  'whole wheat flour': 113,
  'cake flour': 120,
  'self-rising flour': 113,
  'almond flour': 96,
  'all-purpose flour': 120,
  'cornmeal (yellow)': 156,
  cornstarch: 112,
  'brown sugar, packed': 213,
  'confectioners’ sugar': 113,
  'granulated sugar': 198,
  honey: 336,
  'maple syrup': 312,
  molasses: 340,
  'vegetable oil': 198,
  'olive oil': 200,
  'vegetable shortening': 184,
  'rice (long grain, dry)': 198,
  'oats (old-fashioned or quick-cooking)': 89,
  'cocoa (unsweetened)': 84,
  'chocolate chips': 170,
  raisins: 149,
  'walnuts (chopped)': 113,
  'pecans (diced)': 114,
  'coconut (sweetened, shredded)': 85,
  'grated Parmesan': 100,
  'grated cheddar, jack, mozzarella, or Swiss': 113,
  'table salt': 288,
  'baking powder': 192,
  'baking soda': 288,
}

test('every row holds to its chart and names a source', () => {
  assert.equal(WEIGHTS.length, Object.keys(PER_CUP).length)
  for (const row of WEIGHTS) {
    assert.ok(row.name in PER_CUP, `${row.name} has no hand-checked figure`)
    assert.ok(Math.abs(gramsPerCup(row) - PER_CUP[row.name]) < 0.01, `${row.name}: ${gramsPerCup(row)}`)
    assert.ok(SOURCES[row.source].url.startsWith('https://'), row.name)
  }
})

test('row names are unique', () => {
  assert.equal(new Set(WEIGHTS.map((r) => r.name)).size, WEIGHTS.length)
})

// Names a recipe uses, and the row each must find.
const MATCHES: Array<[string, string]> = [
  ['creamy peanut butter', 'peanut butter'],
  ['cream cheese, softened', 'cream cheese'],
  ['sour cream', 'sour cream'],
  ['buttermilk', 'buttermilk'],
  ['unsalted butter, melted', 'butter'],
  ['salted butter', 'butter'],
  ['heavy cream', 'heavy cream, light cream, or half-and-half'],
  ['heavy whipping cream', 'heavy cream, light cream, or half-and-half'],
  ['half-and-half', 'heavy cream, light cream, or half-and-half'],
  ['whole milk', 'milk'],
  ['milk', 'milk'],
  ['plain Greek yogurt', 'yogurt'],
  ['bread flour', 'bread flour'],
  ['whole wheat flour', 'whole wheat flour'],
  ['cake flour', 'cake flour'],
  ['self-rising flour', 'self-rising flour'],
  ['almond flour', 'almond flour'],
  ['all-purpose flour', 'all-purpose flour'],
  ['unbleached all-purpose flour', 'all-purpose flour'],
  ['flour', 'all-purpose flour'],
  ['yellow cornmeal', 'cornmeal (yellow)'],
  ['cornstarch', 'cornstarch'],
  ['corn starch', 'cornstarch'],
  ['packed light brown sugar', 'brown sugar, packed'],
  ['powdered sugar', 'confectioners’ sugar'],
  ["confectioners' sugar", 'confectioners’ sugar'],
  ['sugar', 'granulated sugar'],
  ['granulated sugar', 'granulated sugar'],
  ['honey', 'honey'],
  ['pure maple syrup', 'maple syrup'],
  ['molasses', 'molasses'],
  ['vegetable oil', 'vegetable oil'],
  ['canola oil', 'vegetable oil'],
  ['extra virgin olive oil', 'olive oil'],
  ['vegetable shortening', 'vegetable shortening'],
  ['long grain white rice', 'rice (long grain, dry)'],
  ['jasmine rice', 'rice (long grain, dry)'],
  ['old-fashioned rolled oats', 'oats (old-fashioned or quick-cooking)'],
  ['unsweetened cocoa powder', 'cocoa (unsweetened)'],
  ['semisweet chocolate chips', 'chocolate chips'],
  ['milk chocolate chips', 'chocolate chips'],
  ['raisins', 'raisins'],
  ['chopped walnuts', 'walnuts (chopped)'],
  ['chopped pecans', 'pecans (diced)'],
  ['sweetened shredded coconut', 'coconut (sweetened, shredded)'],
  ['grated Parmesan cheese', 'grated Parmesan'],
  ['shredded cheddar cheese', 'grated cheddar, jack, mozzarella, or Swiss'],
  ['shredded mozzarella', 'grated cheddar, jack, mozzarella, or Swiss'],
  ['salt', 'table salt'],
  ['table salt', 'table salt'],
  ['baking powder', 'baking powder'],
  ['baking soda', 'baking soda'],
  ['salt, to taste', 'table salt'],
  ['salt (optional)', 'table salt'],
  ['shredded Monterey Jack', 'grated cheddar, jack, mozzarella, or Swiss'],
  ['pepper jack cheese', 'grated cheddar, jack, mozzarella, or Swiss'],
]

test('each row matches the names recipes use for it', () => {
  for (const [name, row] of MATCHES) assert.equal(weightRow(name)?.name, row, name)
  // Every row is reached by at least one name.
  const reached = new Set(MATCHES.map(([, r]) => r))
  for (const r of WEIGHTS) assert.ok(reached.has(r.name), `no test reaches ${r.name}`)
})

test('look-alikes stay apart', () => {
  for (const name of [
    'kosher salt',
    'sea salt',
    'garlic salt',
    'salt and pepper',
    'coconut milk',
    'almond milk',
    'evaporated milk',
    'sweetened condensed milk',
    'apple butter',
    'butter beans',
    'rice vinegar',
    'cooked rice',
    'brown rice',
    'rice flour',
    'coconut flour',
    'whole wheat pastry flour',
    'flour tortillas',
    'steel-cut oats',
    'hot cocoa mix',
    'coconut sugar',
    'honeydew melon',
    'fresh mozzarella',
    'swiss chard',
    'unsweetened shredded coconut',
    'pecan halves',
    'chicken broth',
    'sesame oil',
    'cream cheese frosting',
    'sour cream and onion chips',
    'salt pork',
    'salt cod',
    'cinnamon sugar',
    'vanilla sugar',
    'jack daniels',
    'cheddar bay biscuits',
    'cheddar cheese soup',
  ]) {
    assert.equal(weightRow(name), null, name)
  }
})

test('the more specific row wins', () => {
  assert.equal(weightRow('peanut butter')?.name, 'peanut butter')
  assert.equal(weightRow('buttermilk')?.name, 'buttermilk')
  assert.equal(weightRow('brown sugar')?.name, 'brown sugar, packed')
  assert.equal(weightRow('bread flour')?.name, 'bread flour')
})
