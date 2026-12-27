/**
 * What a recipe line is called on a list (#1565): "small yellow onion, finely
 * chopped" is bought as "small yellow onion". The recipe keeps its own words;
 * only the name written to a list or the pantry goes through here, on its way
 * from a recipe. A name somebody typed onto a list is never touched.
 *
 * It only ever removes words, and only ones it knows are prep:
 *   - after a comma, a part that is all prep ("softened and cubed") or a note
 *     about the dish ("for serving", "at room temperature", "cut into rings");
 *   - at the front, prep nobody sells ("softened butter"), and a knife word on
 *     fresh produce you buy whole ("finely chopped onion");
 *   - brackets at the end that only repeat the pack ("(two 4 oz cans)").
 * Anything else stays, because a wrong cut buys the wrong thing: a form sold
 * that way is kept (SOLD: a bag of shredded cheese, pitted olives, a can of
 * diced tomatoes).
 */

const PREP = new Set([
  'chopped', 'diced', 'minced', 'sliced', 'slivered', 'grated', 'shredded', 'crushed', 'smashed', 'crumbled', 'mashed',
  'peeled', 'cubed', 'halved', 'quartered', 'trimmed', 'cored', 'pitted', 'seeded', 'deseeded', 'stemmed', 'hulled',
  'deveined', 'shucked', 'husked', 'juiced', 'zested', 'melted', 'softened', 'divided', 'packed', 'rinsed', 'drained',
  'washed', 'scrubbed', 'cleaned', 'beaten', 'whisked', 'separated', 'thawed', 'defrosted', 'sifted', 'torn', 'squeezed',
  'warmed', 'chilled', 'cooled', 'broiled', 'cooked', 'toasted', 'optional', 'removed', 'reserved', 'discarded',
])
/** Words that only go along with prep: "thinly sliced", "squeezed dry". */
const WITH_PREP = new Set([
  'and', 'or', 'then', 'very', 'well', 'finely', 'coarsely', 'roughly', 'thinly', 'thickly', 'freshly', 'lightly', 'fine', 'thin',
  'dry', 'lengthwise', 'crosswise', 'into', 'pieces', 'skin', 'skins', 'stem', 'stems', 'leaves', 'seeds', 'ribs', 'ends', 'juice', 'liquid',
])
/** A part that starts like this is about the dish. Only that part goes: what
 *  comes after it can still say which one to buy ("about 6, bone-in"). */
const NOTE = /^(?:for|as|to|if|plus|at|about|more|cut|into|divided|room temperature)\b/
/** The end of a cut that was split at its own comma ("cut into 1-inch, even
 *  pieces"), so it only counts right after one: "pineapple, chunks" is the can. */
const CUT_INTO = /\b(?:cut|into)\b/
const PIECES = /\b(?:pieces|chunks|strips|cubes|slices|rings|wedges|rounds)$/
/** Where prep turns into how or why: "peeled and cut into wedges", "sliced against the grain". */
const HOW = /\s+(?:(?:and|then) )?(?:cut|into|against|for|until|to|about|if|plus|at)\b.*$/
/** "(about 1 cup)", "(1 brick)" after a prep word measures the prep. */
const MEASURE_NOTE = /\s*\((?:about |from |roughly )?[\d½¼¾⅓⅔⅛][^()]*\)$/
/** Cooked at home from the raw thing you buy. Any other "cooked" is bought or
 *  made that way (cooked chicken), and cutting it would buy it raw. */
const COOK_IT = /\b(?:rice|pasta|noodles?|spaghetti|macaroni|penne|quinoa|couscous|lentils|bacon|potato(?:es)?|eggs?)\b/

/** Forms on the shelf that way, so the word stays. */
const CHEESE = /\b(?:cheese|cheddar|mozzarella|parmesan|provolone|feta|gouda|gruyere|colby|asiago|romano|swiss|jack|gorgonzola)\b/
const SOLD: Array<[prep: RegExp, name: RegExp]> = [
  [/\b(?:shredded|grated|crumbled|sliced)\b/, CHEESE],
  [/\b(?:shredded|toasted)\b/, /\bcoconut\b/],
  [/\b(?:sliced|slivered)\b/, /\b(?:almonds?|bread|olives?|pickles?|pepperoni|ham|turkey|salami|bologna)\b/],
  [/\bpitted\b/, /\b(?:olives?|dates?|cherries|prunes?)\b/],
  [/\b(?:peeled|deveined|cooked)\b/, /\b(?:shrimp|prawns?|crab|lobster|crawfish)\b/],
  [/\bcrushed\b/, /\b(?:tomato(?:es)?|pineapple|peppers?|flakes?)\b/],
]
/** Cut words a can, jar or frozen bag comes in. */
const CUT = /\b(?:chopped|diced|minced|sliced|crushed|shredded|halved|quartered|peeled|pitted|cubed|mashed)\b/
const PACKAGED = /\b(?:canned|jarred|frozen|dried|pickled|cans?|jars?|tins?)\b/
const CAN = /^(?:cans?|jars?|tins?)\b/i
/** Bought by the ounce when it is a can: "14.5 oz tomatoes, diced". */
const CANNED_FOOD = /\b(?:tomato(?:es)?|pineapple|peaches|pears|beets|mushrooms|chestnuts|artichokes?|roasted|chiles?|chilies|jalape[nñ]os?|olives)\b/
const OZ = /^(?:oz|ounces?)\b/i

/** Produce bought whole, so a knife word in front of it is prep. */
const WHOLE = /\b(?:onions?|scallions?|shallots?|leeks?|chives?|cilantro|parsley|basil|mint|dill|thyme|rosemary|sage|tarragon|celery|carrots?|cucumbers?|zucchini|bell peppers?|jalape[nñ]os?|serranos?|poblanos?|ginger|garlic cloves?|cloves? garlic|avocados?|apples?|lemons?|limes?|potato(?:es)?|radish(?:es)?)$/
const KNIFE_FIRST = /^((?:(?:small|medium|large) )?)(?:(?:very |finely |coarsely |roughly |thinly |freshly )*(?:chopped|diced|minced|sliced|grated|shredded|peeled)(?:,? and |, | )(?=\S))+/i
const NEVER_SOLD_FIRST = /^(?:softened|melted|beaten|thawed|room[- ]temperature) (?=\S)/i

/** "(two 4 oz cans)", "(15 oz)": the pack again, which the list shows itself. */
const PACK_NOTE = /\s*\((?:(?:one|two|three|four|five|six|about|\d[\d./]*|[½¼¾])[\s-]+)*\d[\d./]*[\s-]*(?:fl\.? )?(?:oz|ounces?|lbs?|pounds?|g|grams?|kg|ml|l|cups?|tbsp|tablespoons?|tsp|teaspoons?|sticks?|bricks?|blocks?|cloves)\.?(?:[\s-]+(?:cans?|jars?|bags?|box(?:es)?|packages?|pkgs?|bottles?|cartons?|blocks?|bricks?|tubs?|each))?\)$/i

function isPrep(part: string, name: string, packaged: boolean): boolean {
  const p = part.toLowerCase().trim().replace(MEASURE_NOTE, '')
  // "divided (2% or whole)": a percentage says which one to buy.
  if (part.includes('%')) return false
  if (NOTE.test(p)) return true
  const words = p.replace(HOW, '').split(/[\s,]+/).filter(Boolean)
  // "or margarine", "2% milkfat": more than prep, so it stays.
  if (!words.some((w) => PREP.has(w)) || !words.every((w) => PREP.has(w) || WITH_PREP.has(w))) return false
  if (words.includes('cooked') && !COOK_IT.test(name)) return false
  if (packaged && CUT.test(p)) return false
  // "Freshly grated" means you do it, even to a cheese that is also sold grated.
  if (/\bfreshly\b/.test(p)) return true
  return !SOLD.some(([prep, food]) => prep.test(p) && food.test(name))
}

/** The name to buy a recipe line under. Its unit and package tell a can of
 *  something from the fresh one. */
export function buyName(displayName: string, line: { unit?: string | null; packaging?: string | null } = {}): string {
  const full = displayName.trim().replace(/\s+/g, ' ')
  // Never at a comma inside brackets, or in "1,5 kg".
  const parts = full.split(/, (?![^(]*\))/)
  const lower = parts[0].toLowerCase()
  const unit = line.unit?.trim() ?? ''
  const packaged =
    // Anywhere in the line: "tomatoes, canned", "tomatoes, diced (from 1 can)".
    PACKAGED.test(full.toLowerCase()) ||
    CAN.test(unit) ||
    CAN.test(line.packaging?.trim() ?? '') ||
    (CANNED_FOOD.test(lower) && (OZ.test(unit) || /\d\s*-?\s*(?:oz|ounces?)\b/i.test(full)))

  // "onion (chopped)": prep in brackets, the same as after a comma.
  const aside = /^(.+?) \(([^()]+)\)$/.exec(parts[0])
  let name = aside && isPrep(aside[2], aside[1].toLowerCase(), packaged) ? aside[1] : parts[0]
  name = name.replace(PACK_NOTE, '').replace(NEVER_SOLD_FIRST, '')
  if (!packaged && WHOLE.test(name.toLowerCase())) name = name.replace(KNIFE_FIRST, '$1')

  const kept = parts
    .slice(1)
    .filter((p, i) => !isPrep(p, lower, packaged) && !(PIECES.test(p.toLowerCase()) && CUT_INTO.test(parts[i].toLowerCase())))
    .map((p) => ` ${p}`.replace(PACK_NOTE, '').trim())
    .filter(Boolean)
  return [name, ...kept].join(', ').trim() || full
}
