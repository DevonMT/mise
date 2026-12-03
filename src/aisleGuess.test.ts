/**
 * The local aisle guess (#1047): common groceries land in their aisle with no
 * model, your own filing wins over the table, and anything unknown is Other.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aisleFor, aisleIndex, guessSection } from './aisleGuess'
import { canonicalize, type Section } from './db'

/** As a person types or pastes them, with the aisle the parse prompt would give. */
const GROCERIES: Array<[string, Section]> = [
  ['bananas', 'produce'],
  ['Apples', 'produce'],
  ['2 lemons', 'produce'],
  ['yellow onion', 'produce'],
  ['garlic', 'produce'],
  ['green onions', 'produce'],
  ['roma tomatoes', 'produce'],
  ['russet potatoes', 'produce'],
  ['baby carrots', 'produce'],
  ['bagged salad', 'produce'],
  ['bell peppers', 'produce'],
  ['fresh cilantro', 'produce'],
  ['avocados', 'produce'],
  ['green beans', 'produce'],
  ['bread', 'bakery'],
  ['hamburger buns', 'bakery'],
  ['flour tortillas', 'bakery'],
  ['bagels', 'bakery'],
  ['rotisserie chicken', 'deli'],
  ['hummus', 'deli'],
  ['ground beef', 'meat'],
  ['chicken breasts', 'meat'],
  ['bacon', 'meat'],
  ['pork chops', 'meat'],
  ['salmon fillets', 'meat'],
  ['shrimp', 'meat'],
  ['milk', 'dairy'],
  ['2% milk', 'dairy'],
  ['eggs', 'dairy'],
  ['butter', 'dairy'],
  ['shredded cheddar cheese', 'dairy'],
  ['sour cream', 'dairy'],
  ['cream cheese', 'dairy'],
  ['Greek yogurt', 'dairy'],
  ['half-and-half', 'dairy'],
  ['frozen peas', 'frozen'],
  ['ice cream', 'frozen'],
  ['frozen pizza', 'frozen'],
  ['tater tots', 'frozen'],
  ['spaghetti', 'pantry'],
  ['rice', 'pantry'],
  ['3 cans black beans', 'pantry'],
  ['chicken broth', 'pantry'],
  ['cream of mushroom soup', 'pantry'],
  ['diced tomatoes', 'pantry'],
  ['cereal', 'pantry'],
  ['coffee', 'pantry'],
  ['olive oil', 'pantry'],
  ['mac and cheese', 'pantry'],
  ['flour', 'baking'],
  ['sugar', 'baking'],
  ['baking soda', 'baking'],
  ['chocolate chips', 'baking'],
  ['salt and pepper', 'baking'],
  ['pepper', 'baking'],
  ['ground cumin', 'baking'],
  ['garlic powder', 'baking'],
  ['dried basil', 'baking'],
  ['taco seasoning', 'baking'],
  ['ketchup', 'condiments'],
  ['peanut butter', 'condiments'],
  ['ranch dressing', 'condiments'],
  ['salsa', 'condiments'],
  ['pasta sauce', 'condiments'],
  ['maple syrup', 'condiments'],
  ['tortilla chips', 'snacks'],
  ['crackers', 'snacks'],
  ['chocolate chip cookies', 'snacks'],
  ['granola bars', 'snacks'],
  ['bottled water', 'beverages'],
  ['orange juice', 'beverages'],
  ['Dr Pepper', 'beverages'],
  ['ginger ale', 'beverages'],
  ['paper towels', 'household'],
  ['toilet paper', 'household'],
  ['dish soap', 'household'],
  ['trash bags', 'household'],
  ['laundry detergent', 'household'],
  ['shampoo', 'personal'],
  ['toothpaste', 'personal'],
  ['deodorant', 'personal'],
  ['vitamins', 'personal'],
]

/** What a plain add hands the guess: the paste's name with its amount and unit taken off. */
function plain(entry: string): { displayName: string; canonicalKey: string; unit?: string } {
  const m = entry.match(/^\d+\s+(cans?)\s+(.*)$/i)
  const name = m ? m[2] : entry.replace(/^\d+\s+/, '')
  return { displayName: name, canonicalKey: canonicalize(name), unit: m?.[1] }
}

test('about 90 common groceries land in the aisle the model would pick', () => {
  const wrong: string[] = []
  for (const [entry, want] of GROCERIES) {
    const got = guessSection(plain(entry))
    if (got !== want) wrong.push(`${entry}: ${got ?? 'nothing'}, want ${want}`)
  }
  assert.deepEqual(wrong, [])
})

test('the last word names the thing; a phrase wins where it misleads', () => {
  const s = (n: string) => guessSection({ displayName: n })
  assert.equal(s('chicken broth'), 'pantry')
  assert.equal(s('chicken nuggets'), 'frozen')
  assert.equal(s('chicken salad'), 'deli')
  assert.equal(s('salad dressing'), 'condiments')
  assert.equal(s('hot dog buns'), 'bakery')
  assert.equal(s('hot dogs'), 'meat')
  assert.equal(s('ice cream sandwiches'), 'frozen')
  assert.equal(s('coconut milk'), 'pantry')
  assert.equal(s('almond milk'), 'dairy')
  assert.equal(s('egg noodles'), 'pantry')
  assert.equal(s('cream of tartar'), 'baking')
  assert.equal(s('pop tarts'), 'pantry')
  assert.equal(s('trail mix'), 'snacks')
  assert.equal(s('spring mix'), 'produce')
  assert.equal(s('cake mix'), 'baking')
  assert.equal(s('bar soap'), 'personal')
  assert.equal(s('lemon juice'), 'produce')
})

test('frozen, canned, dried and ground change the aisle', () => {
  const s = (n: string, unit?: string) => guessSection({ displayName: n, unit })
  assert.equal(s('frozen broccoli'), 'frozen')
  assert.equal(s('frozen chicken breasts'), 'frozen')
  assert.equal(s('canned corn'), 'pantry')
  assert.equal(s('corn', 'can'), 'pantry', 'counted in cans')
  assert.equal(s('chicken', 'cans'), 'pantry')
  assert.equal(s('corn'), 'produce')
  assert.equal(s('ground ginger'), 'baking')
  assert.equal(s('ginger'), 'produce')
  assert.equal(s('dried oregano'), 'baking')
  assert.equal(s('ground beef'), 'meat', 'ground moves only produce')
  assert.equal(s('ground turkey'), 'meat')
  assert.equal(s('sun dried tomatoes'), 'produce', 'dried moves only herbs and roots')
  assert.equal(s('dried mango'), 'produce')
})

test('names whose last word belongs to another aisle (review, #1047)', () => {
  const s = (n: string) => guessSection({ displayName: n })
  for (const n of ['almond butter', 'cashew butter', 'sunflower butter', 'apple butter']) assert.equal(s(n), 'condiments', n)
  assert.equal(s('veggie burgers'), 'frozen')
  assert.equal(s('breath mints'), 'snacks')
  assert.equal(s('pumpkin seeds'), 'snacks')
  assert.equal(s('split peas'), 'pantry')
  assert.equal(s('creamed corn'), 'pantry')
  assert.equal(s('coffee filters'), 'household')
  assert.equal(s('coconut cream'), 'pantry')
  assert.equal(s('french onion dip'), 'dairy')
})

test('anything the table does not know is left for Other', () => {
  for (const n of ['diapers', 'dog food', 'cat litter', 'baby wipes', 'flowers', 'birthday card', 'zzz', '']) {
    assert.equal(guessSection({ displayName: n }), undefined, n)
    assert.equal(aisleFor(new Map(), { displayName: n }), 'other', n)
  }
})

test('your own filing beats the table, newest filing first', () => {
  const index = aisleIndex([
    { canonicalKey: 'tortilla', section: 'deli', lastAdded: 5 },
    { canonicalKey: 'peanut butter', section: 'pantry', lastAdded: 1 },
    { canonicalKey: 'peanut butter', section: 'snacks', lastAdded: 9 },
    { canonicalKey: 'dog food', section: 'household', lastAdded: 2 },
  ])
  assert.equal(aisleFor(index, { displayName: 'flour tortillas', canonicalKey: 'flour tortilla' }), 'bakery',
    'a different ingredient still goes by the table')
  assert.equal(aisleFor(index, { displayName: 'Tortillas', canonicalKey: canonicalize('Tortillas') }), 'deli')
  assert.equal(aisleFor(index, { displayName: 'peanut butter' }), 'snacks', 'the newest filing')
  assert.equal(aisleFor(index, { displayName: 'Dog Food', canonicalKey: 'dog food' }), 'household')
})

test('a filing in Other counts as never filed, so the table answers', () => {
  // Every plain add before #1047 wrote Other into the catalog.
  const index = aisleIndex([
    { canonicalKey: 'milk', section: 'other', lastAdded: 9 },
    { canonicalKey: 'milk', section: 'dairy', lastAdded: 1 },
    { canonicalKey: 'banana', section: 'other', lastAdded: 3 },
  ])
  assert.equal(aisleFor(index, { displayName: 'milk' }), 'dairy')
  assert.equal(aisleFor(index, { displayName: 'bananas', canonicalKey: 'banana' }), 'produce')
})

test('the same ingredient written another way finds your filing', () => {
  const index = aisleIndex([{ canonicalKey: 'green onion', section: 'deli', lastAdded: 1 }])
  assert.equal(aisleFor(index, { displayName: 'scallions', canonicalKey: 'scallion' }), 'deli')
})
