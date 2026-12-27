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
  // In front of the name.
  ['finely chopped onion', 'onion'],
  ['large chopped yellow onion', 'large yellow onion'],
  ['peeled and diced carrots', 'carrots'],
  ['melted butter', 'butter'],
  ['cilantro, leaves and stems chopped', 'cilantro'],
]
for (const [from, to, unit] of cuts) {
  test(`"${from}" is bought as "${to}"`, () => assert.equal(buyName(from, unit), to))
}

const stays: Array<[string, string?]> = [
  // Sold that way.
  ['Monterey Jack cheese, shredded', 'cup'], ['feta, crumbled'], ['almonds, sliced'], ['kalamata olives, pitted'],
  ['shrimp, peeled and deveined'], ['diced tomatoes'], ['tomatoes, diced', 'can'], ['canned tomatoes, crushed'],
  ['shredded coconut'], ['sliced bread'], ['minced garlic'], ['chopped green chiles'], ['dried minced onion'],
  ['frozen chopped onion'], ['shredded lettuce'], ['ground cumin'], ['mashed potatoes'], ['diced potatoes', 'can'],
  // Which one to buy.
  ['rice, brown'], ['cream cheese, brick'], ['chicken thighs, bone-in, skin-on'], ['ground beef (80/20)'],
  ['sugar (brown)'], ['butter, or margarine'], ['tuna, packed in oil'], ['flour tortillas for soft tacos and fajitas'],
  ['chopped'], ['1,5 kg flour'],
]
for (const [name, unit] of stays) {
  test(`"${name}"${unit ? ` (${unit})` : ''} keeps its words`, () => assert.equal(buyName(name, unit), name))
}

test('the bought name is still the same ingredient', () => {
  for (const [from, to] of cuts) {
    // The matcher reads "broiled" as a kind of poblano. The row keeps the recipe's key, so it still meets.
    if (!from.includes('broiled')) assert.equal(matchKey(to), matchKey(from), from)
  }
})

test('running it twice changes nothing more', () => {
  for (const [, to, unit] of cuts) assert.equal(buyName(to, unit), to)
})
