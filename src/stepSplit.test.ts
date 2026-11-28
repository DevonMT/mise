/**
 * Splitting compound steps (#1002). The rule that matters most: a split never
 * drops or rewords an amount, temperature or time.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyChanges, hasWait, isNumbered, keepsEverything, plainParts, plainPlan, planChanges, rewritable, splitSteps, stepsText, withFallback,
} from './stepSplit'
import { findDurations } from './cookTimer'

/** Every number as written, read by a rule of its own (not stepSplit's
 *  tokenizer), so the survival test does not grade its own homework. */
const numbers = (s: string) => (s.match(/\d+(?:[.,/]\d+)*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚⅐⅑⅒]?|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚⅐⅑⅒]/g) ?? []).sort()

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
  assert.deepEqual(splitSteps('1.5 cups milk go in last.\n1. Stir.'), ['1.5 cups milk go in last.', 'Stir.'])
  // Any line label comes off, as Cook Mode always did, even with no step 1 before it.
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

/* ---------- Architect round 1 ---------- */

test('a number ending a sentence is never read as a step label, so the 12 survives (architect 3)', () => {
  const para = 'Brown beef. Divide dough into 12. Roll each and bake 10 minutes. Meanwhile, make icing.'
  // No "1." at the start: one step, its 12 kept.
  assert.deepEqual(splitSteps(para), [para])
  assert.ok(rewritable(para))
  const out = applyChanges(para, plainPlan(splitSteps(para)).changes)
  assert.deepEqual(numbers(splitSteps(out).join(' ')), numbers(para))
  assert.match(out, /into 12\./)

  // Labelled, the 12 between labels 2 and 3 is text, not a label.
  const labelled = '1. Brown beef. 2. Divide dough into 12. Roll each and bake 10 minutes. 3. Meanwhile, make icing.'
  assert.deepEqual(splitSteps(labelled), [
    'Brown beef.',
    'Divide dough into 12. Roll each and bake 10 minutes.',
    'Meanwhile, make icing.',
  ])
  const split = applyChanges(labelled, plainPlan(splitSteps(labelled)).changes)
  assert.equal(split, '1. Brown beef.\n2. Divide dough into 12.\n3. Roll each and bake 10 minutes.\n4. Meanwhile, make icing.')

  // On its own line a leading number is read as a label, as always; such text
  // is never rewritten, since its labels don't run 1, 2, 3.
  assert.deepEqual(splitSteps('1. Brown.\n2. Divide dough into\n12. Roll each.'), ['Brown.', 'Divide dough into', 'Roll each.'])
  assert.equal(rewritable('1. Brown.\n2. Divide dough into\n12. Roll each.'), false)
  // Sections that start again at 1 display fine but are not rewritten.
  assert.deepEqual(splitSteps('1. Sauce.\n2. Simmer.\n1. Pasta.\n2. Boil.'), ['Sauce.', 'Simmer.', 'Pasta.', 'Boil.'])
  assert.equal(rewritable('1. Sauce.\n2. Simmer.\n1. Pasta.\n2. Boil.'), false)
})

test('applyChanges never saves text that lost a number', () => {
  const text = '1. Simmer 20 minutes; meanwhile chop.'
  // A change that somehow lost its 20 (it never passes the gate; this is the last line).
  assert.equal(applyChanges(text, [{ index: 0, before: 'Simmer 20 minutes; meanwhile chop.', after: ['Simmer.', 'Chop.'] }]), text)
})

test('the gate keeps T apart from t, reads every fraction and any digit, and drops empty parts (architect 2)', () => {
  assert.equal(keepsEverything('Add 1 T butter; simmer 5 minutes.', ['Add 1 t butter.', 'Simmer 5 minutes.']), false)
  assert.ok(keepsEverything('Add 1 T butter; simmer 5 minutes.', ['Add 1 T butter.', 'Simmer 5 minutes.']))
  assert.equal(keepsEverything('Add ⅙ cup oil; bake 5 minutes.', ['Add ⅕ cup oil.', 'Bake 5 minutes.']), false)
  assert.equal(keepsEverything('Add ⅙ cup oil; bake 5 minutes.', ['Add cup oil.', 'Bake 5 minutes.']), false)
  assert.equal(keepsEverything('Bake ٢٠ minutes; cool.', ['Bake ٣٠ minutes.', 'Cool.']), false)
  // A "." part is no step: with it gone, one part is left, so no change.
  assert.deepEqual(planChanges(['Simmer 20 minutes.'], [{ index: 0, parts: ['Simmer 20 minutes.', '.', '  - '] }]), { changes: [], kept: [] })
})

test('a part may add only a short lead, never a new instruction or a negation (architect 4)', () => {
  assert.equal(keepsEverything('Simmer 20 minutes and serve.', ['Simmer 20 minutes.', 'Let it rest an hour.', 'Serve.']), false)
  for (const neg of ["Don't stir.", "Can't stir.", 'Skip the stir.', 'Stop and stir.', 'Stir instead.', "Won't stir."]) {
    assert.equal(keepsEverything('Simmer 20 minutes; stir.', ['Simmer 20 minutes.', neg]), false, neg)
  }
  assert.ok(keepsEverything('Simmer 20 minutes; meanwhile chop the onions.', ['Simmer 20 minutes.', 'While it simmers, chop the onions.']))
  assert.ok(keepsEverything('Simmer 20 minutes; meanwhile chop the onions.', ['Simmer 20 minutes.', 'During this, chop the onions.']))
})

test('steps the model left alone or never saw still get the plain cut (architect 5)', () => {
  const steps = ['Simmer 20 minutes; meanwhile chop the onions.', 'Bake 10 minutes. Cool on a rack.', 'Serve.']
  // The model answered only step 2 (step 1 was past the cap, say).
  const model = planChanges(steps, [{ index: 1, parts: ['Bake 10 minutes.', 'Cool on a rack.'] }])
  const merged = withFallback(model, plainPlan(steps))
  assert.deepEqual(merged.changes.map((c) => c.index), [0, 1])
  // Nothing was refused, so no "the AI's split" note.
  assert.deepEqual(merged.plainFor, [])
  assert.deepEqual(merged.kept, [])
})

/* ---------- Architect round 2 ---------- */

test('existing recipes read as before: a gap or a late start loses its labels, and is not rewritten (architect r2.1)', () => {
  const gap = '1. Brown the beef.\n2. Drain.\n4. Simmer 20 minutes; meanwhile chop.\n5. Serve.'
  assert.deepEqual(splitSteps(gap), ['Brown the beef.', 'Drain.', 'Simmer 20 minutes; meanwhile chop.', 'Serve.'])
  assert.equal(rewritable(gap), false)
  assert.equal(applyChanges(gap, plainPlan(splitSteps(gap)).changes), gap)

  const late = '2. Mix.\n3. Simmer 20 minutes; meanwhile chop the onions.'
  assert.deepEqual(splitSteps(late), ['Mix.', 'Simmer 20 minutes; meanwhile chop the onions.'])
  assert.equal(rewritable(late), false)
  assert.equal(applyChanges(late, plainPlan(splitSteps(late)).changes), late)

  // A heading among numbered lines: shown as its own line, never numbered by a rewrite.
  const heading = 'For the sauce:\n1. Simmer 20 minutes; meanwhile chop.\n2. Serve.'
  assert.deepEqual(splitSteps(heading), ['For the sauce:', 'Simmer 20 minutes; meanwhile chop.', 'Serve.'])
  assert.equal(isNumbered(heading), false)
  assert.equal(rewritable(heading), false)
  assert.equal(applyChanges(heading, plainPlan(splitSteps(heading)).changes), heading)

  // A lone "3." line is no step, and the text is not rewritten.
  assert.deepEqual(splitSteps('1. Mix.\n2.\n3. Bake 20 minutes.'), ['Mix.', 'Bake 20 minutes.'])
  assert.equal(rewritable('1. Mix.\n2.\n3. Bake 20 minutes.'), false)

  // Plain lines and a clean 1, 2, 3 run are still rewritten.
  assert.ok(rewritable('Brown the beef.\nSimmer 20 minutes; meanwhile chop.'))
  assert.ok(rewritable('1. Brown the beef.\n2. Simmer 20 minutes; meanwhile chop.'))
})

test('a part needs a letter, so "3." is never a step (architect r2.1)', () => {
  assert.deepEqual(planChanges(['Simmer 20 minutes; meanwhile chop.'], [{ index: 0, parts: ['3.', 'Simmer 20 minutes; meanwhile chop.'] }]), { changes: [], kept: [] })
  assert.ok(plainParts('Bake 20 minutes. 3. Cool.').every((p) => /\p{L}/u.test(p)))
})

test('a part that opens with a label is refused, and the output must read back as itself (architect r2.2)', () => {
  const step = 'Make 2 loaves and freeze 1. Bake the other 30 minutes, then cool.'
  const plan = planChanges([step], [{ index: 0, parts: ['Make 2 loaves and freeze', '1. Bake the other 30 minutes.', 'Cool.'] }])
  assert.deepEqual(plan.changes, [])
  assert.deepEqual(plan.kept, [0])
  // Even handed straight to applyChanges: in plain lines "1. Bake" would read
  // back as a label and lose its 1, so the text stays as it was.
  assert.equal(applyChanges(step, [{ index: 0, before: step, after: ['Make 2 loaves and freeze', '1. Bake the other 30 minutes.', 'Cool.'] }]), step)
})

test('one letter keeps its case wherever it sits: "1 heaping T" is not "1 heaping t" (architect r2.3)', () => {
  assert.equal(keepsEverything('Add 1 heaping T sugar; simmer 5 minutes.', ['Add 1 heaping t sugar.', 'Simmer 5 minutes.']), false)
  assert.equal(keepsEverything('Add 2 level t salt; simmer 5 minutes.', ['Add 2 level T salt.', 'Simmer 5 minutes.']), false)
  assert.equal(keepsEverything('Add 1 scant C milk; bake 5 minutes.', ['Add 1 scant c milk.', 'Bake 5 minutes.']), false)
  assert.ok(keepsEverything('Add 1 heaping T sugar; simmer 5 minutes.', ['Add 1 heaping T sugar.', 'Simmer 5 minutes.']))
  // "A" and "I" start sentences, so a cut may capitalize them.
  assert.ok(keepsEverything('Bake 20 minutes; a skewer comes out clean.', ['Bake 20 minutes.', 'A skewer comes out clean.']))
  // The same letters in another Unicode form are the same words.
  assert.ok(keepsEverything('Sauté 5 minutes; meanwhile chop.', ['Sauté 5 minutes.', 'Meanwhile, chop.']))
})

/* ---------- Architect round 3 ---------- */

test('a paragraph whose "label" may be its own number is shown as before but never rewritten (architect r3.1)', () => {
  const text = '1. Mix the dough and divide it in 2. Let it rest 30 minutes, then shape the loaves.'
  // Displayed as Cook Mode always read it.
  assert.deepEqual(splitSteps(text), ['Mix the dough and divide it in', 'Let it rest 30 minutes, then shape the loaves.'])
  assert.equal(rewritable(text), false)
  // An accepted split never saves the loss of "in 2".
  assert.equal(applyChanges(text, plainPlan(splitSteps(text)).changes), text)
  // A clean inline paragraph is still rewritable.
  assert.ok(rewritable('1. Brown the beef. 2. Simmer 20 minutes; meanwhile chop the onions. 3. Serve.'))
})

test('inline labels need no capital after them (architect r3.2)', () => {
  assert.deepEqual(splitSteps('1. brown the beef. 2. add beans and simmer 5 minutes. 3. serve.'), [
    'brown the beef.',
    'add beans and simmer 5 minutes.',
    'serve.',
  ])
  assert.deepEqual(splitSteps('1. Heat oven to 350. 2. 2 eggs go in with the sugar. 3. Bake.'), [
    'Heat oven to 350.',
    '2 eggs go in with the sugar.',
    'Bake.',
  ])
  assert.ok(rewritable('1. Heat oven to 350. 2. 2 eggs go in with the sugar. 3. Bake.'))
})

test('doubtful inline labels never lose a number, whatever the paragraph (round 3 review)', () => {
  // Refused outright: the text stays as written.
  for (const text of [
    '1. Boil for 2. 2. Drain.',
    '1. Divide into 2. then 3. portions.',
    '1. Add 2. 3. Stir.',
    '1. Use 1. 2. Use 2. 3. Use 3.',
    '1. Mix. 2. Bake for 3. serve warm',
  ]) {
    assert.equal(rewritable(text), false, text)
    assert.equal(applyChanges(text, plainPlan(splitSteps(text)).changes), text, text)
  }
  // Rewritable: after a split, every number but the step labels is still there.
  const labels = (s: string) => (isNumbered(s) ? splitSteps(s).length : 0)
  for (const text of [
    '1. Cut into 4. then bake 20 minutes. 2. Serve.',
    '1. Boil 5. 30 min. 2. Serve.',
    '1. Slice 1-2. 2. Fry.',
    '1. Mix. 2. 3. serve.',
    'Step 1. Mix. Step 2. Bake 20 minutes; meanwhile chop.',
  ]) {
    const out = applyChanges(text, plainPlan(splitSteps(text)).changes)
    assert.equal(numbers(out).length - labels(out), numbers(text).length - labels(text), text)
    assert.deepEqual(numbers(splitSteps(out).join(' ')), numbers(splitSteps(text).join(' ')), text)
  }
})
