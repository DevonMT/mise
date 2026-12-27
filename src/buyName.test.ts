import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buyName } from './buyName'
import { matchKey } from './match'

const cuts: Array<[string, string, string?]> = [
  // The enchiladas (#1565), as saved.
  ['small yellow onion, finely chopped', 'small yellow onion'],
  ['cream cheese, brick, softened and cubed', 'cream cheese, brick', 'oz'],
  ['chopped green chiles (two 4 oz cans), drained', 'chopped green chiles', 'oz'],
  ['large poblanos, broiled, peeled, and chopped', 'large poblanos'],
  ['garlic cloves, minced', 'garlic cloves', 'clove'],
  ['fresh cilantro, chopped', 'fresh cilantro', 'cup'],
  ['green onions, sliced', 'green onions'],
  ['rotisserie chicken, shredded', 'rotisserie chicken', 'cup'],
  // Notes about the dish.
  ['butter, at room temperature', 'butter'],
  ['butter, softened, plus more for the pan', 'butter'],
  ['olive oil, for frying', 'olive oil'],
  ['salt, to taste', 'salt'],
  ['carrots, cut into 1-inch, even pieces', 'carrots'],
  ['black beans, drained and rinsed', 'black beans', 'can'],
  ['frozen spinach, thawed and squeezed dry', 'frozen spinach'],
  ['tomatoes, diced', 'tomatoes'],
  ['parmesan, freshly grated', 'parmesan'],
  // What follows a note can still say which one to buy.
  ['chicken thighs, about 6, bone-in, skin-on', 'chicken thighs, bone-in, skin-on'],
  ['pork shoulder, cut into chunks, boneless', 'pork shoulder, boneless'],
  ['butter, divided, unsalted', 'butter, unsalted'],
  ['milk, at room temperature, whole', 'milk, whole'],
  // Prep with a measure, a cut or a choice in it.
  ['onion, chopped (about 1 cup)', 'onion'],
  ['small yellow onion, finely chopped (about 1 cup)', 'small yellow onion'],
  ['diced red onion (about 1 cup)', 'red onion'],
  ['cream cheese, softened (1 brick)', 'cream cheese'],
  ['cream cheese, softened (8 oz)', 'cream cheese'],
  ['onion, peeled and cut into wedges', 'onion'],
  ['onion, chopped into 1/2-inch pieces', 'onion'],
  ['onion (chopped)', 'onion'],
  ['garlic cloves, finely minced or grated', 'garlic cloves'],
  ['flank steak, thinly sliced against the grain', 'flank steak'],
  ['bacon, cooked and crumbled', 'bacon'],
  ['white rice, cooked', 'white rice'],
  // In front of the name.
  ['finely chopped onion', 'onion'],
  ['large chopped yellow onion', 'large yellow onion'],
  ['peeled and diced carrots', 'carrots'],
  ['melted butter', 'butter'],
  ['cilantro, leaves and stems chopped', 'cilantro'],
]
for (const [from, to, unit] of cuts) {
  test(`"${from}" is bought as "${to}"`, () => assert.equal(buyName(from, { unit }), to))
}

const stays: Array<[string, string?]> = [
  // Sold that way.
  ['Monterey Jack cheese, shredded', 'cup'], ['feta, crumbled'], ['almonds, sliced'], ['kalamata olives, pitted'],
  ['shrimp, peeled and deveined'], ['diced tomatoes'], ['tomatoes, diced', 'can'], ['canned tomatoes, crushed'],
  ['shredded coconut'], ['sliced bread'], ['minced garlic'], ['chopped green chiles'], ['dried minced onion'],
  ['frozen chopped onion'], ['shredded lettuce'], ['ground cumin'], ['mashed potatoes'], ['diced potatoes', 'can'],
  ['tomatoes, diced', 'oz'], ['pineapple, sliced', 'oz'], ['tomatoes, canned, diced'], ['green chiles, canned, diced'],
  ['chicken, breast strips'], ['beef, stew cubes'], ['mushrooms, stems and pieces', 'can'], ['pineapple, chunks', 'oz'],
  ['pineapple, canned chunks'], ['cheese, American slices'], ['water chestnuts, sliced', 'oz'],
  // The size to buy, in brackets.
  ['shrimp (21-25 large)'], ['flour tortillas (8 small)'], ['milk, divided (2% or whole)'],
  // Cooked already, so not the raw one.
  ['chicken, cooked and shredded', 'cup'], ['sausage, cooked'], ['chicken breast, cooked and diced'],
  // Which one to buy.
  ['rice, brown'], ['cream cheese, brick'], ['chicken thighs, bone-in, skin-on'], ['ground beef (80/20)'],
  ['sugar (brown)'], ['butter, or margarine'], ['tuna, packed in oil'], ['flour tortillas for soft tacos and fajitas'],
  ['chopped'], ['1,5 kg flour'],
]
for (const [name, unit] of stays) {
  test(`"${name}"${unit ? ` (${unit})` : ''} keeps its words`, () => assert.equal(buyName(name, { unit }), name))
}

test('the bought name is still the same ingredient', () => {
  for (const [from, to] of cuts) {
    // The matcher reads "broiled" and "cooked" as kinds. The row keeps the recipe's key, so it still meets.
    // It also reads a kept part ("bone-in") only once a note before it is gone.
    if (!to.includes(',') && !/broiled|cooked/.test(from)) assert.equal(matchKey(to), matchKey(from), from)
  }
})

test('a canned line says so in its package too', () => {
  assert.equal(buyName('tomatoes, diced', { unit: undefined, packaging: 'can' }), 'tomatoes, diced')
  assert.equal(buyName('tomatoes (14.5 oz), diced'), 'tomatoes, diced')
  assert.equal(buyName('tomatoes, diced (14.5 oz can)'), 'tomatoes, diced')
  assert.equal(buyName('tomatoes, diced (14.5 oz)'), 'tomatoes, diced')
  assert.equal(buyName('tomatoes, diced, (14 oz)'), 'tomatoes, diced')
  assert.equal(buyName('tomatoes, diced (from 1 can)'), 'tomatoes, diced (from 1 can)')
  assert.equal(buyName('chicken breast, cooked, diced'), 'chicken breast, cooked')
})

test('running it twice changes nothing more', () => {
  for (const [, to, unit] of cuts) assert.equal(buyName(to, { unit }), to)
})
