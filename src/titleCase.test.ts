import { test } from 'node:test'
import assert from 'node:assert/strict'
import { itemName, titleCase } from './titleCase'

const cases: Array<[string, string, string]> = [
  // Plain words.
  ['one word', 'milk', 'Milk'],
  ['several words', 'chicken noodle soup', 'Chicken Noodle Soup'],
  ['accents', 'jalapeño crème brûlée', 'Jalapeño Crème Brûlée'],
  ['an accented first letter', 'éclair', 'Éclair'],
  ['an apostrophe', "devil's food cake", "Devil's Food Cake"],

  // Small words, mid-title and at either end.
  ['and, the', 'macaroni and the cheese', 'Macaroni and the Cheese'],
  ['of, a', 'leg of a lamb', 'Leg of a Lamb'],
  ['to, for', 'soup to freeze for later', 'Soup to Freeze for Later'],
  ['in, on', 'eggs in toast on rye', 'Eggs in Toast on Rye'],
  ['first word small', 'the best chili', 'The Best Chili'],
  ['last word small', 'what to fill it up', 'What to Fill It Up'],
  ['with is four letters', 'rice with peas', 'Rice With Peas'],
  ['after a colon', 'dinner: the easy one', 'Dinner: The Easy One'],
  ['mac n cheese', "mac 'n' cheese", "Mac 'n' Cheese"],

  // Anything with a capital or a digit stays as typed.
  ['iPhone', 'iPhone charger', 'iPhone Charger'],
  ['BBQ', 'BBQ sauce', 'BBQ Sauce'],
  ['2%', '2% milk', '2% Milk'],
  ['7UP', '7UP and ice', '7UP and Ice'],
  ['a typed capital mid-word', 'kraft deLuxe', 'Kraft deLuxe'],
  ['a typed capital small word', 'chips And dip', 'Chips And Dip'],
  ['an all-caps title', 'MOM’S LASAGNA', 'MOM’S LASAGNA'],
  ['a hyphenated word with a capital', 'BBQ-style ribs', 'BBQ-style Ribs'],

  // Units and amounts.
  ['a unit', 'tomatoes 14 oz can', 'Tomatoes 14 oz Can'],
  ['a unit in brackets', 'beans (15 oz)', 'Beans (15 oz)'],
  ['a unit at the end', 'ground beef, 2 lb', 'Ground Beef, 2 lb'],
  ['an amount stuck to its unit', 'pasta 16oz box', 'Pasta 16oz Box'],
  ['feet', '5 ft cord', '5 ft Cord'],
  ['plural abbreviations', 'broth 2 qts and 1 doz eggs', 'Broth 2 qts and 1 doz Eggs'],
  ['inches after a number', 'pie dish 9 in', 'Pie Dish 9 in'],
  ['a unit word after a number', '2 cups rice', '2 cups Rice'],
  ['a fraction before a unit', '1½ tsp salt', '1½ tsp Salt'],
  ['the same word with no number', 'cup noodles', 'Cup Noodles'],
  ['a letter that is no unit here', 'vitamin c', 'Vitamin C'],

  // Hyphens and slashes.
  ['hyphen', 'low-sodium broth', 'Low-Sodium Broth'],
  ['a small word inside a hyphen', 'half-and-half', 'Half-And-Half'],
  ['slash', 'salt/pepper mix', 'Salt/Pepper Mix'],
  ['and/or', 'salt and/or pepper', 'Salt and/or Pepper'],
  ['w/', 'chips w/ salsa', 'Chips w/ Salsa'],

  // Punctuation, addresses, spacing.
  ['brackets', 'lemon (or lime) juice', 'Lemon (or Lime) Juice'],
  ['a comma', 'onion, finely chopped', 'Onion, Finely Chopped'],
  ['a web address', 'renew devondoes.dev', 'Renew devondoes.dev'],
  ['a pasted link', 'https://example.com/pie', 'https://example.com/pie'],
  ['spacing kept', '  green   beans ', '  Green   Beans '],
  ['a lone ampersand', 'bread & butter', 'Bread & Butter'],
  ['empty', '', ''],
]

for (const [what, typed, shown] of cases) {
  test(`titleCase: ${what}`, () => assert.equal(titleCase(typed), shown))
}

test('titleCase gives the same answer twice', () => {
  for (const [, typed] of cases) assert.equal(titleCase(titleCase(typed)), titleCase(typed))
})

test('titleCase hands back what is not a string (a bad shared link)', () => {
  assert.equal(titleCase(7 as unknown as string), 7)
})

test('itemName leaves tasks and routines as typed', () => {
  assert.equal(itemName('call the plumber', 'tasks'), 'call the plumber')
  assert.equal(itemName('push day', 'routine'), 'push day')
  assert.equal(itemName('paper towels', 'grocery'), 'Paper Towels')
  assert.equal(itemName('beach towel', 'packing'), 'Beach Towel')
  assert.equal(itemName('chicken soup', 'mealplan'), 'Chicken Soup')
  assert.equal(itemName('paper towels'), 'Paper Towels')
})
