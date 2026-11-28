/**
 * Splitting compound steps (#1002). The rule that matters most: a split never
 * drops or rewords an amount, temperature or time.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyChanges, hasWait, isNumbered, keepsEverything, plainParts, plainPlan, planChanges, splitSteps, stepsText, withFallback,
} from './stepSplit'
import { findDurations } from './cookTimer'

/** Every number as written, read by a rule of its own (not stepSplit's
 *  tokenizer), so the survival test does not grade its own homework. */
const numbers = (s: string) => (s.match(/\d+(?:[.,/]\d+)*[¼½¾⅓⅔⅛⅜⅝⅞]?|[¼½¾⅓⅔⅛⅜⅝⅞]/g) ?? []).sort()

/** Real compound steps, the kind #1002 is about. */
const COMPOUND = [
  'Simmer 20 minutes; meanwhile chop the onions and toast the bread.',
  'Bring the sauce to a boil, then reduce heat and simmer 10 to 15 minutes. Stir in 2 tbsp butter.',
  'Bake at 375°F for 25-30 minutes. Let rest 5 minutes before slicing into 1½ inch squares.',
  'Cover and refrigerate overnight. The next day, bring to room temperature for 1 hour.',
  'Cook the bacon 8 minutes, then drain on paper towels; meanwhile whisk 4 eggs with 1/2 cup milk.',
  'Let the dough rise 1 hour 30 minutes, until doubled. Punch it down and shape into 12 rolls.',
  'Boil the pasta 9 minutes. Meanwhile, melt 1.5 tbsp butter in a 10-inch skillet over medium heat.',
  'Roast the squash at 400 degrees for 45 minutes. Scoop out the flesh.',
  'Chill the dough 30 minutes. Roll it out to 1/4 inch thick and cut 2 dozen cookies.',
  'Marinate the chicken in ⅓ cup soy sauce for 2 to 3 hours. Pat dry.',
]

test('the plain split cuts every compound step and every number survives', () => {
  for (const step of COMPOUND) {
    const parts = plainParts(step)
    assert.ok(parts.length >= 2, `not split: ${step}`)
    assert.deepEqual(numbers(parts.join(' ')), numbers(step), step)
    assert.ok(keepsEverything(step, parts), `gate refused its own split: ${step}`)
  }
})

test('the numbers survive the whole round trip, text in and text out', () => {
  const text = stepsText(COMPOUND, true)
  const plan = plainPlan(splitSteps(text))
  assert.equal(plan.changes.length, COMPOUND.length)
  const out = applyChanges(text, plan.changes)
  // Step numbers change ("3." becomes "7."), so compare the steps, not the text.
  assert.deepEqual(numbers(splitSteps(out).join(' ')), numbers(COMPOUND.join(' ')))
})

test('the simmer from the item gets its own step', () => {
  assert.deepEqual(plainParts('Simmer 20 minutes; meanwhile chop the onions and toast the bread.'), [
    'Simmer 20 minutes.',
    'Meanwhile, chop the onions and toast the bread.',
  ])
  assert.deepEqual(plainParts('Cook the onions 5 minutes, then add the garlic.'), [
    'Cook the onions 5 minutes.',
    'Add the garlic.',
  ])
})

test('a wait step gets its own timer, and no time is lost or made up', () => {
  for (const step of COMPOUND) {
    const before = new Set(findDurations(step).map((d) => d.ms))
    const parts = plainParts(step)
    const after = new Set(parts.flatMap((p) => findDurations(p).map((d) => d.ms)))
    assert.deepEqual([...after].sort(), [...before].sort(), step)
  }
  const [simmer, meanwhile] = plainParts('Simmer 20 minutes; meanwhile chop the onions and toast the bread.')
  assert.equal(findDurations(simmer)[0]?.label, '20 minutes')
  assert.equal(findDurations(meanwhile).length, 0)
})

test('a step of quick actions is left alone', () => {
  for (const step of [
    'Season with salt, then pepper.',
    'Dice the onion. Mince the garlic.',
    'Add the onion, celery and carrot; stir.',
    'Serve.',
  ]) assert.deepEqual(plainParts(step), [step], step)
  assert.equal(hasWait('Dice the onion. Mince the garlic.'), false)
})

test('the plain split does not cut at an abbreviation, a decimal or a parenthesis', () => {
  assert.deepEqual(plainParts('Add 1 tbsp. Butter and cook 5 minutes.'), ['Add 1 tbsp. Butter and cook 5 minutes.'])
  assert.deepEqual(plainParts('Simmer 1.5 hours (about 90 minutes).'), ['Simmer 1.5 hours (about 90 minutes).'])
  assert.deepEqual(plainParts('Cut into 2 in. Pieces and bake 20 minutes.'), ['Cut into 2 in. Pieces and bake 20 minutes.'])
})

test('the gate refuses a split that changes, drops or adds an amount', () => {
  const step = 'Simmer 20 minutes; meanwhile chop 2 onions.'
  const ok = ['Simmer 20 minutes.', 'Meanwhile, chop 2 onions.']
  assert.ok(keepsEverything(step, ok))
  // A changed time.
  assert.equal(keepsEverything(step, ['Simmer 25 minutes.', 'Meanwhile, chop 2 onions.']), false)
  // A changed unit on the same number.
  assert.equal(keepsEverything(step, ['Simmer 20 seconds.', 'Meanwhile, chop 2 onions.']), false)
  // A converted unit.
  assert.equal(keepsEverything('Bake at 350°F for 1 hour.', ['Bake at 175°C.', 'Bake for 1 hour.']), false)
  // An amount dropped.
  assert.equal(keepsEverything(step, ['Simmer 20 minutes.', 'Meanwhile, chop onions.']), false)
  // An amount added.
  assert.equal(keepsEverything(step, ['Simmer 20 minutes.', 'Meanwhile, chop 2 onions and 1 carrot.']), false)
  // Two amounts swapped between their units.
  assert.equal(
    keepsEverything('Add 2 cups broth and 1 cup rice.', ['Add 1 cups broth.', 'Add 2 cup rice.']),
    false,
  )
  // A number written in words, changed.
  assert.equal(keepsEverything('Chill for one hour, then slice.', ['Chill for two hours.', 'Slice.']), false)
})

test('the gate refuses a split that drops an instruction, and allows a short lead', () => {
  const step = 'Simmer 20 minutes; meanwhile chop the onions and toast the bread.'
  assert.equal(keepsEverything(step, ['Simmer 20 minutes.', 'Meanwhile, chop the onions.']), false)
  assert.ok(
    keepsEverything(step, ['Simmer 20 minutes.', 'While it simmers, chop the onions.', 'Toast the bread.']),
  )
  // Rewritten advice is more than a lead.
  assert.equal(
    keepsEverything('Bake 25 minutes.', ['Bake 25 minutes.', 'Check it often and turn the pan around halfway so it browns evenly.']),
    false,
  )
})

test('planChanges takes only well-formed proposals for real steps, first one wins', () => {
  const steps = ['Simmer 20 minutes; meanwhile chop the onions.', 'Serve.']
  const plan = planChanges(steps, [
    null,
    'junk',
    { index: 9, parts: ['a', 'b'] },
    { index: 1.5, parts: ['a', 'b'] },
    { index: 1, parts: ['Serve.'] },
    { index: 0, parts: ['Simmer 20 minutes.', 'Meanwhile, chop the onions.', 7] },
    { index: 0, parts: ['Simmer 99 minutes.', 'Chop.'] },
  ])
  assert.deepEqual(plan.changes, [
    { index: 0, before: steps[0], after: ['Simmer 20 minutes.', 'Meanwhile, chop the onions.'] },
  ])
  assert.deepEqual(plan.kept, [])
  assert.deepEqual(planChanges(steps, 'nope'), { changes: [], kept: [] })
})

test('a refused split is counted, and that step stays as written', () => {
  const text = '1. Simmer 20 minutes; meanwhile chop the onions.\n2. Bake 10 minutes, then cool.'
  const plan = planChanges(splitSteps(text), [
    { index: 0, parts: ['Simmer 15 minutes.', 'Meanwhile, chop the onions.'] },
    { index: 1, parts: ['Bake 10 minutes.', 'Cool.'] },
  ])
  assert.deepEqual(plan.kept, [0])
  assert.equal(
    applyChanges(text, plan.changes),
    '1. Simmer 20 minutes; meanwhile chop the onions.\n2. Bake 10 minutes.\n3. Cool.',
  )
})

test('applyChanges keeps the text style and every untouched step word for word', () => {
  const plain = 'Brown the beef.\nSimmer 20 minutes; meanwhile chop the onions.\nServe hot.'
  const plan = plainPlan(splitSteps(plain))
  assert.equal(applyChanges(plain, plan.changes), 'Brown the beef.\nSimmer 20 minutes.\nMeanwhile, chop the onions.\nServe hot.')
  const inline = '1. Brown the beef. 2. Simmer 20 minutes; meanwhile chop the onions. 3. Serve.'
  assert.ok(isNumbered(inline))
  assert.equal(
    applyChanges(inline, plainPlan(splitSteps(inline)).changes),
    '1. Brown the beef.\n2. Simmer 20 minutes.\n3. Meanwhile, chop the onions.\n4. Serve.',
  )
  // A change made from other text is never applied.
  assert.equal(applyChanges('1. Bake.', [{ index: 0, before: 'Fry.', after: ['A.', 'B.'] }]), '1. Bake.')
})

test('splitting twice changes nothing the second time', () => {
  const text = stepsText(COMPOUND, true)
  const once = applyChanges(text, plainPlan(splitSteps(text)).changes)
  assert.deepEqual(plainPlan(splitSteps(once)).changes, [])
})

test('a step number needs a space, so 1.5 cups keeps its 1', () => {
  assert.deepEqual(splitSteps('1.5 cups milk go in last.\n2. Stir.'), ['1.5 cups milk go in last.', 'Stir.'])
  assert.equal(isNumbered('1.5 cups milk'), false)
})

test('a refused model split falls back to the plain cut for that step only', () => {
  const steps = [
    'Bake at 400°F for 18 minutes; meanwhile scramble the eggs.',
    'Air fry 5 minutes, then flip and cook 4 to 5 minutes more.',
    'Stir and serve.',
  ]
  const model = planChanges(steps, [
    { index: 0, parts: ['Bake at 400°F for 15 minutes.', 'Meanwhile, scramble the eggs.'] },
    { index: 1, parts: ['Air fry 5 minutes.', 'Flip and cook 4 to 5 minutes more.'] },
    { index: 2, parts: ['Stir.', 'Serve 2 people.'] },
  ])
  assert.deepEqual(model.kept, [0, 2])
  const merged = withFallback(model, plainPlan(steps))
  assert.deepEqual(merged.changes.map((c) => [c.index, c.after]), [
    [0, ['Bake at 400°F for 18 minutes.', 'Meanwhile, scramble the eggs.']],
    [1, ['Air fry 5 minutes.', 'Flip and cook 4 to 5 minutes more.']],
  ])
  assert.deepEqual(merged.plainFor, [0])
  // Step 3 has no wait, so the plain split leaves it alone: kept as written.
  assert.deepEqual(merged.kept, [2])
})

test('the gate refuses reordered parts, traded words and an added "not" (review)', () => {
  assert.equal(
    keepsEverything('Preheat the oven to 350°F. Bake 20 minutes.', ['Bake 20 minutes.', 'Preheat the oven to 350°F.']),
    false,
  )
  assert.equal(
    keepsEverything('Add the salt and the sugar, simmer 20 minutes.', ['Add the sugar and the salt.', 'Simmer 20 minutes.']),
    false,
  )
  assert.equal(keepsEverything('Simmer 20 minutes; stir the sauce.', ['Simmer 20 minutes.', 'Do not stir the sauce.']), false)
  assert.equal(keepsEverything('Simmer 20 minutes; stir the sauce.', ['Simmer 20 minutes.', 'Never stir the sauce.']), false)
  // A "not" the recipe wrote is kept, and allowed.
  assert.ok(keepsEverything('Bake 20 minutes; do not open the door.', ['Bake 20 minutes.', 'Do not open the door.']))
})

test('a time written "20 min." still ends its sentence, and a meanwhile keeps its work together (review)', () => {
  assert.deepEqual(
    plainParts('Bring to a boil, then reduce heat and simmer 20 min. Meanwhile, chop the onion; toast bread.'),
    ['Bring to a boil, then reduce heat and simmer 20 min.', 'Meanwhile, chop the onion; toast bread.'],
  )
  assert.deepEqual(plainParts('Bake 25 min. Cool on a rack.'), ['Bake 25 min.', 'Cool on a rack.'])
  // "Meanwhile, … , then …" stays one step too.
  assert.deepEqual(
    plainParts('Roast 30 minutes. Meanwhile, cook the rice 15 minutes, then fluff it.'),
    ['Roast 30 minutes.', 'Meanwhile, cook the rice 15 minutes, then fluff it.'],
  )
})
