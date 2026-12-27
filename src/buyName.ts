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
  'and', 'then', 'very', 'well', 'finely', 'coarsely', 'roughly', 'thinly', 'thickly', 'freshly', 'lightly', 'fine', 'thin',
  'dry', 'lengthwise', 'crosswise', 'into', 'pieces', 'skin', 'skins', 'stem', 'stems', 'leaves', 'seeds', 'ribs', 'ends', 'juice', 'liquid',
])
/** A part that starts like this is about the dish, and so is all that follows. */
const NOTE = /^(?:for|as|to|if|plus|at|about|more|cut|into|divided|room temperature)\b/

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
const PACKAGED = /\b(?:canned|jarred|frozen|dried|pickled|can|jar|tin)\b/

/** Produce bought whole, so a knife word in front of it is prep. */
const WHOLE = /\b(?:onions?|scallions?|shallots?|leeks?|chives?|cilantro|parsley|basil|mint|dill|thyme|rosemary|sage|tarragon|celery|carrots?|cucumbers?|zucchini|bell peppers?|jalape[nñ]os?|serranos?|poblanos?|ginger|garlic cloves?|cloves? garlic|avocados?|apples?|lemons?|limes?|potato(?:es)?|radish(?:es)?)$/
const KNIFE_FIRST = /^((?:(?:small|medium|large) )?)(?:(?:very |finely |coarsely |roughly |thinly |freshly )*(?:chopped|diced|minced|sliced|grated|shredded|peeled)(?:,? and |, | )(?=\S))+/i
const NEVER_SOLD_FIRST = /^(?:softened|melted|beaten|thawed|room[- ]temperature) (?=\S)/i

/** "(two 4 oz cans)", "(15 oz)": the pack again, which the list shows itself. */
const PACK_NOTE = /\s*\((?:(?:one|two|three|four|five|six|about|\d[\d./]*|[½¼¾])[\s-]+)*\d[\d./]*[\s-]*(?:fl\.? )?(?:oz|ounces?|lbs?|pounds?|g|grams?|kg|ml|l)\.?(?:[\s-]+(?:cans?|jars?|bags?|box(?:es)?|packages?|pkgs?|bottles?|cartons?|blocks?|bricks?|tubs?|each))?\)$/i

function isPrep(part: string, name: string, packaged: boolean): boolean {
  const p = part.toLowerCase().trim()
  if (NOTE.test(p)) return true
  // "or margarine", "2% milkfat", "1-inch": more than prep, so it stays.
  const words = p.split(/[\s,]+/).filter(Boolean)
  if (!words.some((w) => PREP.has(w)) || !words.every((w) => PREP.has(w) || WITH_PREP.has(w))) return false
  if (packaged && CUT.test(p)) return false
  // "Freshly grated" means you do it, even to a cheese that is also sold grated.
  if (/\bfreshly\b/.test(p)) return true
  return !SOLD.some(([prep, food]) => prep.test(p) && food.test(name))
}

/** The name to buy a recipe line under. `unit` tells a can of something from the fresh one. */
export function buyName(displayName: string, unit?: string | null): string {
  const full = displayName.trim()
  // Never at a comma inside brackets, or in "1,5 kg".
  const parts = full.split(/,\s+(?![^(]*\))/)
  const head = parts[0]
  const lower = head.toLowerCase()
  const packaged = PACKAGED.test(lower) || /^(?:cans?|jars?|tins?)\b/i.test(unit?.trim() ?? '')

  const kept: string[] = []
  // "peeled, seeded, and chopped" is three parts, each of them prep; "and"
  // belongs to the part it starts.
  for (const part of parts.slice(1)) {
    const prep = isPrep(part, lower, packaged)
    if (!prep) kept.push(part)
    else if (NOTE.test(part.toLowerCase().trim())) break
  }

  let name = head.replace(NEVER_SOLD_FIRST, '')
  if (!packaged && WHOLE.test(lower.replace(/\s*\([^)]*\)$/, ''))) name = name.replace(KNIFE_FIRST, '$1')
  name = [name, ...kept].join(', ').replace(PACK_NOTE, '').trim()
  return name || full
}
