import type { CatalogEntry, Section } from './db'
import { itemKeys, matchKey } from './match'

/**
 * The aisle for a line when no model filed it (#1047): Lite, offline, Add It
 * Without the Parser, the new-item sheet, a hand-typed recipe line.
 *
 * Order, first answer wins:
 *   1. Where you filed it before: the catalog row for the same ingredient
 *      (`itemKeys` on its canonicalKey), newest add first. A catalog row filed
 *      under Other counts as never filed, because every plain add before this
 *      change wrote Other there.
 *   2. The table below, read off `matchKey` (singular, prep words gone,
 *      aliases applied), so "2 cans black beans" and "Black Beans" agree.
 *   3. Other.
 *
 * Plain code, no request, nothing stored. The sections follow the parse
 * prompt's own list (server/src/parseContract.ts), so a line lands where the
 * model would have put it: spices, salt and pepper in Baking, broth and
 * canned beans in Pantry, peanut butter in Condiments.
 *
 * READING A NAME. The last word names the thing ("chicken broth" is broth,
 * "chocolate chip cookie" is a cookie), so the table is read from the end:
 * for each end position, right to left, the longest phrase ending there wins.
 * Phrases cover the names whose last word misleads ("baking soda", "ice
 * cream", "peanut butter", "salt and pepper", "mac and cheese").
 *
 * Then three words change the aisle whatever follows them: "frozen" is
 * Frozen, "canned" is Pantry, and "dried" or "ground" moves a herb or root
 * to Baking (dried basil, ground ginger; sun-dried tomatoes and ground beef
 * stay). A line counted or packed in cans that reads as produce or meat is
 * Pantry too (2 cans corn).
 *
 * When unsure, leave it out: an item in Other is one tap to move, and a
 * confident wrong aisle sends someone across the store.
 */

const TABLE: Record<string, Section> = {}
function file(section: Section, names: string): void {
  for (const n of names.split(',')) {
    const k = n.trim()
    if (!k) continue
    // One aisle per name; aisleGuess.test.ts loads this, so a clash fails the gate.
    if (TABLE[k]) throw new Error(`aisleGuess: "${k}" is filed twice`)
    TABLE[k] = section
  }
}

file('produce', `
  apple, banana, orange, lemon, lime, grape, grapefruit, clementine, mandarin, tangerine,
  strawberry, blueberry, raspberry, blackberry, berry, cherry, peach, pear, plum, nectarine,
  apricot, mango, pineapple, watermelon, melon, cantaloupe, honeydew, kiwi, papaya, pomegranate,
  avocado, tomato, cherry tomato, grape tomato, potato, sweet potato, yam, onion, red onion,
  yellow onion, white onion, green onion, shallot, leek, garlic, ginger, carrot, celery,
  lettuce, romaine, iceberg, spinach, kale, arugula, cabbage, broccoli, cauliflower,
  cucumber, zucchini, squash, butternut squash, spaghetti squash, pumpkin, mushroom, peppers,
  pepper, bell pepper, green pepper, red pepper, jalapeno, poblano, serrano, habanero,
  corn, corn on the cob, asparagus, brussels sprout, radish, beet, turnip, parsnip, eggplant,
  green bean, snap pea, snow pea, pea, okra, artichoke, fennel, bok choy, sprout, bean sprout,
  salad, salad mix, spring mix, coleslaw mix, cilantro, parsley, basil, mint, dill, rosemary,
  thyme, sage, chive, herb, fruit, vegetable, veggie, produce, lemon juice, lime juice,
  pico de gallo, garlic clove
`)
file('bakery', `
  bread, loaf, bun, roll, dinner roll, hamburger bun, hot dog bun, bagel, english muffin, muffin,
  croissant, tortilla, flour tortilla, corn tortilla, pita, naan, baguette, sourdough, biscuit,
  donut, doughnut, cake, cupcake, pie, pastry, danish, cinnamon roll, brioche, ciabatta,
  flatbread, garlic bread, cheesecake, pizza dough
`)
file('deli', `
  hummus, rotisserie chicken, deli meat, lunch meat, lunchmeat, salami, prosciutto, pepperoni,
  chicken salad, potato salad, egg salad, macaroni salad, pasta salad, tuna salad, guacamole,
  deli
`)
file('meat', `
  chicken, chicken breast, chicken thigh, chicken wing, chicken leg, drumstick, beef, ground beef,
  steak, roast, pot roast, brisket, rib, short rib, pork, pork chop, pork loin, pork tenderloin,
  tenderloin, ham, bacon, sausage, hot dog, bratwurst, kielbasa, chorizo, turkey, ground turkey,
  lamb, veal, venison, meatball, salmon, shrimp, fish, tilapia, cod, catfish, trout, halibut,
  mahi mahi, crab, lobster, scallop, clam, mussel, tuna steak, meat, seafood, wing
`)
file('dairy', `
  milk, whole milk, skim milk, chocolate milk, almond milk, oat milk, soy milk, buttermilk, cream,
  heavy cream, whipping cream, heavy whipping cream, whipped cream, sour cream, half and half,
  creamer, coffee creamer, butter, margarine, egg, yogurt, greek yogurt, cheese, cream cheese,
  cottage cheese, string cheese, cheddar, mozzarella, parmesan, swiss, provolone, ricotta, feta,
  colby, monterey jack, pepper jack, colby jack, gouda, brie, blue cheese, american cheese,
  velveeta, queso, french onion dip, dairy
`)
file('frozen', `
  ice cream, popsicle, frozen yogurt, sherbet, gelato, frozen pizza, pizza, tater tot,
  waffle, chicken nugget, nugget, fish stick, pot pie, cool whip, ice, frozen dinner, frozen meal,
  hash brown, french fry, fries, egg roll, corn dog, veggie burger,
  vegetable burger
`)
file('pantry', `
  pasta, spaghetti, penne, macaroni, elbow macaroni, rotini, fettuccine, linguine, lasagna,
  lasagna noodle, egg noodle, noodle, ramen, rice, brown rice, white rice, jasmine rice,
  quinoa, couscous, oat, oatmeal, grits, cereal, granola, pancake mix, bisquick, bean,
  black bean, pinto bean, kidney bean, refried bean, baked bean, chickpea, lentil, soup,
  cream mushroom soup, cream chicken soup, broth, stock, chicken broth, beef broth,
  bouillon, diced tomato, crushed tomato, tomato paste, stewed tomato, whole tomato,
  rotel, tuna, canned tuna, spam, coffee, tea, oil, olive oil, vegetable oil, canola oil,
  cooking spray, coconut milk, evaporated milk, condensed milk, sweetened condensed milk,
  applesauce, apple sauce, mac and cheese, macaroni and cheese, kraft dinner, bread crumb,
  breadcrumb, panko, stuffing, corn flake, instant potato, pumpkin puree, pop tart,
  water chestnut, split pea, creamed corn, coconut cream, canned
`)
file('baking', `
  flour, all purpose flour, bread flour, sugar, brown sugar, powdered sugar, white sugar,
  baking soda, baking powder, yeast, vanilla, vanilla extract, extract, cocoa, cocoa powder,
  chocolate chip, baking chocolate, sprinkle, cornstarch, corn starch, cornmeal, shortening,
  crisco, frosting, cake mix, brownie mix, muffin mix, mix, pie crust, salt, black pepper,
  white pepper, cayenne, cayenne pepper, red pepper flake, crushed red pepper, lemon pepper,
  salt and pepper, garlic salt, garlic powder, onion powder, chili powder, curry powder,
  powder, paprika, smoked paprika, cumin, cinnamon, nutmeg, oregano, bay leaf, turmeric,
  clove, allspice, coriander, italian seasoning, taco seasoning, seasoning, spice,
  dried onion, molasses, gelatin, jello, marshmallow, cream tartar, cream of tartar, vanilla bean,
  coconut, shredded coconut
`)
file('condiments', `
  ketchup, mustard, mayo, mayonnaise, miracle whip, dressing, salad dressing, ranch, salsa,
  sauce, barbecue sauce, bbq sauce, soy sauce, hot sauce, worcestershire, worcestershire sauce,
  sriracha, pasta sauce, marinara, spaghetti sauce, alfredo, enchilada sauce, tomato sauce,
  pickle, relish, jam, jelly, preserve, honey, syrup, maple syrup, corn syrup, peanut butter,
  nutella, vinegar, olive, caper, gravy, almond butter, cashew butter, nut butter,
  sunflower butter, apple butter
`)
file('snacks', `
  chip, potato chip, tortilla chip, cracker, cookie, candy, chocolate, candy bar, pretzel,
  popcorn, nut, peanut, almond, cashew, pistachio, pecan, walnut, raisin, candy corn,
  rice cake, trail mix, granola bar, protein bar, bar, breath mint, pumpkin seed, sunflower seed,
  fruit snack, goldfish, dorito, cheeto, oreo, pringle, jelly bean, gummy, snack, jerky
`)
file('beverages', `
  water, sparkling water, bottled water, seltzer, soda, pop, coke, pepsi, sprite, dr pepper,
  root beer, ginger ale, juice, orange juice, apple juice, grape juice, cranberry juice,
  lemonade, iced tea, sweet tea, gatorade, powerade, energy drink, sports drink, drink mix,
  kool aid, kombucha, coconut water, hot chocolate, beer, wine, drink
`)
file('household', `
  paper towel, toilet paper, tissue, kleenex, napkin, paper plate, plastic cup, foil,
  aluminum foil, plastic wrap, wax paper, parchment paper, trash bag, garbage bag, ziploc,
  ziploc bag, sandwich bag, freezer bag, dish soap, dishwasher detergent, dishwasher pod,
  detergent, laundry detergent, fabric softener, dryer sheet, bleach, cleaner, lysol,
  windex, sponge, disinfecting wipe, battery, light bulb, lightbulb, air freshener, coffee filter
`)
file('personal', `
  shampoo, conditioner, soap, hand soap, bar soap, body wash, toothpaste, toothbrush, floss,
  mouthwash, deodorant, lotion, sunscreen, razor, shaving cream, vitamin, multivitamin,
  ibuprofen, tylenol, advil, aspirin, medicine, allergy medicine, band aid, bandaid,
  tampon, chapstick, lip balm, cotton ball, cotton swab, q tip, contact solution
`)

const SECTIONS_BY_MARKER: Array<[string, Section]> = [
  ['frozen', 'frozen'],
  ['canned', 'pantry'],
]
/** Words that make a herb or a root a jar in Baking: dried basil, ground ginger. */
const DRY = new Set(['dried', 'dry', 'ground'])
/** The produce that is also sold dried in the spice aisle. Sun-dried tomatoes and dried mango stay put. */
const SPICE_PRODUCE = new Set([
  'cilantro', 'parsley', 'basil', 'mint', 'dill', 'rosemary', 'thyme', 'sage', 'chive', 'herb',
  'ginger', 'garlic', 'onion', 'pepper', 'jalapeno',
])

/** Longest phrase ending at the rightmost word that has one, so the head noun wins. */
function readKey(key: string): { section: Section; name: string } | undefined {
  const words = key.split(' ').filter(Boolean)
  for (let end = words.length; end > 0; end--) {
    for (let start = 0; start < end; start++) {
      const name = words.slice(start, end).join(' ')
      if (TABLE[name]) return { section: TABLE[name], name }
    }
  }
  return undefined
}

interface Line {
  displayName: string
  canonicalKey?: string
  unit?: string
  packaging?: string
}

const CAN = /^cans?$/i


/** The built-in table's aisle for a line, or undefined when it doesn't know. */
export function guessSection(line: Line): Section | undefined {
  const keys = [matchKey(line.displayName), line.canonicalKey ? matchKey(line.canonicalKey) : '']
    .map((k) => k.replace(/[^a-z0-9% ]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  for (const key of keys) {
    const words = key.split(' ')
    for (const [w, s] of SECTIONS_BY_MARKER) if (words.includes(w)) return s
    const found = readKey(key)
    if (!found) continue
    const hit = found.section
    if (SPICE_PRODUCE.has(found.name) && words.some((w) => DRY.has(w))) return 'baking'
    const canned = CAN.test(line.unit?.trim() ?? '') || CAN.test(line.packaging?.trim() ?? '')
    if ((hit === 'produce' || hit === 'meat') && canned) return 'pantry'
    return hit
  }
  return undefined
}

/** Where you filed each ingredient before, keyed every way `itemKeys` reads it. */
export type AisleIndex = Map<string, Section>

export function aisleIndex(
  catalog: Array<Pick<CatalogEntry, 'canonicalKey' | 'section' | 'lastAdded'>>,
): AisleIndex {
  const index: AisleIndex = new Map()
  // Oldest first, so the newest filing of a key is the one left standing.
  const rows = catalog
    .filter((c) => c.section && c.section !== 'other' && c.canonicalKey)
    .sort((a, b) => (a.lastAdded ?? 0) - (b.lastAdded ?? 0))
  for (const c of rows) {
    // The key only: Refine renames the display name to a product, which says
    // nothing about where the plain ingredient sits.
    for (const k of itemKeys({ displayName: c.canonicalKey, canonicalKey: c.canonicalKey })) index.set(k, c.section)
  }
  return index
}

/** The aisle for a line: your own filing, then the table, then Other. */
export function aisleFor(index: AisleIndex, line: Line): Section {
  for (const k of itemKeys(line)) {
    const mine = index.get(k)
    if (mine) return mine
  }
  return guessSection(line) ?? 'other'
}
