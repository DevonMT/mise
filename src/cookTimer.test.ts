import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeDuration, findDurations, formatLeft } from './cookTimer'

const one = (s: string) => findDurations(s)[0]

test('reads a plain time', () => {
  assert.partialDeepStrictEqual(one('Simmer for 10 minutes.'), { ms: 600_000, label: '10 minutes' })
  assert.equal(one('Rest 45 min.')?.ms, 45 * 60_000)
  assert.equal(one('Boil for 1 hour.')?.ms, 3_600_000)
  assert.equal(one('Wait 30 seconds.')?.ms, 30_000)
})

test('starts a range at the low end and keeps what the step said', () => {
  for (const text of ['Chill 3 to 4 hours.', 'Chill 3–4 hours.', 'Chill 3-4 hours.', 'Chill 3 or 4 hours.']) {
    const d = one(text)
    assert.equal(d.ms, 3 * 3_600_000)
    assert.equal(d.label, '3 hours')
    assert.match(d.range ?? '', /^3.*4 hours$/)
  }
  assert.equal(one('Bake 20 to 25 minutes')?.ms, 20 * 60_000)
})

test('reads fractions and compound times', () => {
  assert.equal(one('Roast 1½ hours.')?.ms, 90 * 60_000)
  assert.equal(one('Roast 1 1/2 hours.')?.ms, 90 * 60_000)
  assert.equal(one('Roast ½ hour.')?.ms, 30 * 60_000)
  assert.partialDeepStrictEqual(one('Roast 1 hour 30 minutes.'), { ms: 90 * 60_000, label: '1 hour 30 minutes' })
  assert.equal(one('Roast 1 hour and 15 min.')?.ms, 75 * 60_000)
  assert.equal(one('Let it rest half an hour.')?.ms, 30 * 60_000)
  assert.equal(one('Back in an hour.')?.ms, 60 * 60_000)
  assert.equal(one('Mix a 10-minute batch.')?.ms, 600_000)
})

test('a compound time is one timer, not two', () => {
  assert.equal(findDurations('Chill 1 hour 30 minutes.').length, 1)
  assert.equal(findDurations('Roast 1 hour and 15 min, then rest 10 minutes.').length, 2)
})

test('finds nothing where no length is named', () => {
  assert.deepEqual(findDurations('Chill overnight.'), [])
  assert.deepEqual(findDurations('Cook until golden, a few minutes.'), [])
  assert.deepEqual(findDurations('Bake at 350°F. Use 2 to 3 cups of flour, minimum 3 eggs.'), [])
})

test('ignores a technique measured in seconds', () => {
  assert.deepEqual(findDurations('Dip each ladyfinger in the coffee for 2 seconds.'), [])
})

test('keeps every different time in a step, in reading order', () => {
  const d = findDurations('Simmer 10 minutes, add the rice, then cook 20 minutes more. Rest 10 minutes.')
  assert.deepEqual(d.map((x) => x.ms), [600_000, 1_200_000])
  assert.equal(findDurations('Chill 3 to 4 hours, or overnight.').length, 1)
})

test('formats time left', () => {
  assert.equal(formatLeft(9 * 60_000 + 5_000), '9:05')
  assert.equal(formatLeft(2 * 3_600_000 + 41 * 60_000 + 10_000), '2:41:10')
  assert.equal(formatLeft(-5), '0:00')
  assert.equal(formatLeft(1), '0:01')
})

test('describes a length', () => {
  assert.equal(describeDuration(3_600_000), '1 hour')
  assert.equal(describeDuration(5_400_000), '1 hour 30 minutes')
})

test('a time after "at" or "by" is a mark on the cook clock (#1034)', () => {
  assert.partialDeepStrictEqual(one('Flip at 6 minutes.'), { ms: 6 * 60_000, mark: true })
  const d = findDurations('Start checking at 10 minutes; done by 13.')
  assert.deepEqual(d.map((x) => [x.ms / 60_000, x.mark]), [[10, true], [13, true]])
  assert.equal(findDurations('No flip. Start checking at 18 minutes; done by 22.')[1]?.ms, 22 * 60_000)
  // A wait is not a mark.
  assert.equal(one('Bake for 10 minutes.')?.mark, undefined)
  assert.equal(one('Simmer 4 to 5 minutes.')?.mark, undefined)
  assert.equal(one('Leave it about 10 minutes.')?.mark, undefined)
})

test('a bare number borrows the mark unit only when it reads as later', () => {
  // A temperature, an amount or an earlier number is never a time.
  assert.deepEqual(findDurations('Check at 10 minutes, then bake at 350.').map((x) => x.ms / 60_000), [10])
  assert.deepEqual(findDurations('Check at 10 minutes; at 400°F it browns fast.').map((x) => x.ms / 60_000), [10])
  assert.deepEqual(findDurations('Flip at 10 minutes, then at 5.').map((x) => x.ms / 60_000), [10])
  assert.deepEqual(findDurations('Flip at 10 minutes, done by 12 eggs.').map((x) => x.ms / 60_000), [10])
  // No mark before it: nothing to borrow.
  assert.deepEqual(findDurations('Bake 10 minutes, done by 13.').map((x) => x.ms / 60_000), [10])
  assert.deepEqual(findDurations('Done by 13.'), [])
  // Hours carry over too.
  assert.deepEqual(findDurations('Check at 2 hours; done by 3.').map((x) => x.ms / 3_600_000), [2, 3])
})
