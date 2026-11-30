import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasOwnAmount, heatFirst, linesInStep, stepWords } from './stepLines'

// Devon's taco bowls, as stored.
const taco = [
  ['lean ground beef', 'ground beef'],
  ['taco seasoning', 'taco seasoning'],
  ['black beans', 'black beans'],
  ['red kidney beans', 'kidney beans'],
  ['shredded iceberg or romaine lettuce', 'lettuce'],
  ['shredded sharp cheddar cheese', 'cheddar cheese'],
  ['salsa', 'salsa'],
  ['sour cream', 'sour cream'],
  ['guacamole', 'guacamole'],
  ['avocado', 'avocado'],
  ['refried beans', 'refried beans'],
  ['cherry tomatoes', 'cherry tomatoes'],
  ['bell pepper', 'bell pepper'],
  ['red onion', 'red onion'],
  ['sliced black olives', 'black olives'],
  ['canned sweet corn', 'corn canned'],
  ['green onions', 'green onion'],
  ['jalapeño', 'jalapeno'],
  ['fresh cilantro', 'cilantro'],
  ['lime', 'lime'],
  ['hot sauce', 'hot sauce'],
].map(([displayName, canonicalKey]) => ({ displayName, canonicalKey }))

const names = (step: string, lines = taco) => linesInStep(step, lines).map((i) => lines[i].displayName)

test('folds accents and plain plurals', () => {
  assert.deepEqual(stepWords('Jalapeños, tomatoes and Onions'), ['jalapeno', 'tomato', 'and', 'onion'])
  assert.deepEqual(stepWords('the glass of grass'), ['the', 'glass', 'of', 'grass'])
})

test("finds each taco step's lines, in the step's order", () => {
  assert.deepEqual(
    names('Cook the taco meat: brown the ground beef in a large skillet over medium-high heat for 6 to 8 minutes, until cooked through. Drain the fat.'),
    ['lean ground beef'],
  )
  assert.deepEqual(
    names('Add the beans: rinse and drain the black beans and kidney beans. Stir them into the beef with the taco seasoning and ⅓ cup water. Reduce heat to low and simmer 4 to 5 minutes, until the sauce thickens and the beans are hot. Remove from the heat.'),
    ['black beans', 'red kidney beans', 'lean ground beef', 'taco seasoning'],
  )
  assert.deepEqual(
    names('Prep your toppings while it simmers: halve the tomatoes, dice the bell pepper and red onion, slice the green onions and jalapeño, drain the corn and olives, dice the avocado, cut the lime into wedges.'),
    ['cherry tomatoes', 'bell pepper', 'red onion', 'green onions', 'jalapeño', 'canned sweet corn', 'sliced black olives', 'avocado', 'lime'],
  )
  assert.deepEqual(names('If using refried beans, warm them in a small saucepan or the microwave, stirring once, until smooth.'), ['refried beans'])
  assert.deepEqual(
    names('Top to taste: veggies, salsa, guacamole or avocado, sour cream, cilantro, and a squeeze of lime or a dash of hot sauce.'),
    ['salsa', 'guacamole', 'avocado', 'sour cream', 'fresh cilantro', 'lime', 'hot sauce'],
  )
})

test('a shared, describing or generic word never points at a line alone', () => {
  // "beans" is three lines, "hot" describes, "sauce" is generic, "taco" isn't seasoning's head.
  assert.deepEqual(names('Warm the beans until hot.'), [])
  assert.deepEqual(names('Cook the taco meat.'), [])
  const lines = [
    { displayName: 'soy sauce', canonicalKey: 'soy sauce' },
    { displayName: 'olive oil', canonicalKey: 'olive oil' },
    { displayName: 'orange', canonicalKey: 'orange' },
    { displayName: 'orange extract', canonicalKey: 'orange extract' },
  ]
  assert.deepEqual(names('Stir the sauce and oil together.', lines), [])
  assert.deepEqual(names('Zest the orange, then add the orange extract.', lines), ['orange', 'orange extract'])
})

test('a one-line recipe still finds its only line', () => {
  const bacon = [{ displayName: 'thick-cut bacon', canonicalKey: 'thick-cut bacon' }]
  assert.deepEqual(names('Lay the bacon on the air fry tray. Air Fry at 400°F.', bacon), ['thick-cut bacon'])
  assert.deepEqual(names('Flip at 6 minutes.', bacon), [])
})

test("an amount in the step's own words, never a time, temperature or pan", () => {
  assert.equal(hasOwnAmount('Stir them into the beef with the taco seasoning and ⅓ cup water.'), true)
  assert.equal(hasOwnAmount('Divide the lettuce among 4 large bowls (about 1½ cups each).'), true)
  assert.equal(hasOwnAmount('Drop the dough in about 12 spoonfuls.'), true)
  assert.equal(hasOwnAmount('Simmer 4 to 5 minutes, then 10 min more.'), false)
  assert.equal(hasOwnAmount('Bake at 400°F, or 425 degrees F.'), false)
  assert.equal(hasOwnAmount('Grease a 9x13 dish and a 10-inch skillet.'), false)
  assert.equal(hasOwnAmount('Start checking at 10 minutes; done by 13.'), false)
  assert.equal(hasOwnAmount('Repeat step 2.'), false)
})

test('names the first oven or air fryer heat, unless step 1 already says it', () => {
  const air = ['Line the drip pan with foil.', 'Lay the bacon on the air fry tray. Air Fry at 400°F.', 'Flip at 6 minutes.']
  assert.deepEqual(heatFirst(air), { step: 2, appliance: 'air fryer', temp: '400°F' })
  const dorito = ['In a large skillet, heat 2 tsp olive oil over medium heat.', 'Add taco seasoning.', 'Preheat oven to 400°F. Layer the Doritos.']
  assert.deepEqual(heatFirst(dorito), { step: 3, appliance: 'oven', temp: '400°F' })
  assert.deepEqual(heatFirst(['Mix.', 'Bake at 425 degrees for 7 minutes.']), { step: 2, appliance: 'oven', temp: '425°F' })
  assert.deepEqual(heatFirst(['Mix.', 'Roast at 200°C.']), { step: 2, appliance: 'oven', temp: '200°C' })
  assert.equal(heatFirst(['Preheat the oven to 375°F.', 'Bake 20 minutes.']), null)
  // Frying oil and a thermometer reading are not an oven.
  assert.equal(heatFirst(['Mix.', 'Heat the oil to 350°F.', 'Cook until it reads 165°F.']), null)
  assert.equal(heatFirst([]), null)
})

test('a name inside a longer named line is that line, not a second one (review #1034)', () => {
  const lines = ['onion', 'green onions', 'sugar', 'brown sugar', 'butter', 'peanut butter', 'cheese', 'cream cheese'].map((d) => ({
    displayName: d,
    canonicalKey: d,
  }))
  assert.deepEqual(names('Top with green onions.', lines), ['green onions'])
  assert.deepEqual(names('Cream the butter with brown sugar.', lines), ['butter', 'brown sugar'])
  assert.deepEqual(names('Stir in the peanut butter and cream cheese.', lines), ['peanut butter', 'cream cheese'])
  // Named on its own elsewhere in the step, the short one still counts.
  assert.deepEqual(names('Fry the onion, then add the green onions and sugar.', lines), ['onion', 'green onions', 'sugar'])
})

test('an "or" line answers to either choice (#1086)', () => {
  const chili = [
    { displayName: 'ground turkey', canonicalKey: 'ground turkey', or: { displayName: 'ground beef', canonicalKey: 'ground beef' } },
    { displayName: 'onion, finely chopped', canonicalKey: 'onion', or: { displayName: 'onion powder', canonicalKey: 'onion powder' } },
    { displayName: 'garlic powder', canonicalKey: 'garlic powder', or: { displayName: 'garlic, minced', canonicalKey: 'garlic' } },
    { displayName: 'chili powder', canonicalKey: 'chili powder' },
  ]
  // The recipe was written for the fresh garlic; garlic powder is the pick.
  assert.deepEqual(names('Add the onion and garlic and cook 3 minutes.', chili), ['onion, finely chopped', 'garlic powder'])
  assert.deepEqual(names('Brown the beef, about 8 minutes.', chili), ['ground turkey'])
  // "powder" stays a generic word: the chili powder step is only chili powder.
  assert.deepEqual(names('Stir in the chili powder.', chili), ['chili powder'])
  // A malformed choice from another build is ignored, not thrown on.
  const odd = [{ displayName: 'salt', canonicalKey: 'salt', or: { displayName: 7 } }]
  assert.deepEqual(names('Season with salt.', odd), ['salt'])
})

test('a word a swap shares with another line points at neither alone (#1086)', () => {
  const lines = [
    { displayName: 'ground beef', canonicalKey: 'ground beef', or: { displayName: 'ground turkey', canonicalKey: 'ground turkey' } },
    { displayName: 'turkey bacon', canonicalKey: 'turkey bacon' },
  ]
  assert.deepEqual(names('Brown the turkey.', lines), [])
  assert.deepEqual(names('Crisp the turkey bacon.', lines), ['turkey bacon'])
  assert.deepEqual(names('Brown the ground turkey.', lines), ['ground beef'])
})
