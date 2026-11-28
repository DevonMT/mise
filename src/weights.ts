/**
 * What a cup of a common ingredient weighs (#1061), for showing a recipe's
 * cups in grams and back. A fixed table: every row is copied from a published
 * chart and names it, and nothing here is estimated by Mise or a model.
 *
 * Rows match the ingredient's name, first match wins, so a specific name
 * ("peanut butter", "bread flour") sits above the general one ("butter",
 * "flour"). Add a row only with its source, plus a matching test in
 * weights.test.ts.
 *
 * `chart` is the source's own measure and grams, word for word ("Cornstarch:
 * 1/4 cup, 28 g"), so the test can hold each row to its chart. `soldBy` is how
 * a US store sells it, which decides whether a grocery list row shows the
 * weight beside a cup amount.
 */

export type WeightSource = 'kingArthur' | 'usdaMilk'

export const SOURCES: Record<WeightSource, { label: string; url: string }> = {
  kingArthur: {
    label: 'King Arthur Baking’s ingredient weight chart',
    url: 'https://www.kingarthurbaking.com/learn/ingredient-weight-chart',
  },
  usdaMilk: {
    label: 'USDA FoodData Central (whole milk, FDC 171265)',
    url: 'https://fdc.nal.usda.gov/food-details/171265/measures',
  },
}

export interface WeightRow {
  /** The ingredient as the chart names it, shown under the equivalents. */
  name: string
  match: RegExp
  not?: RegExp
  /** The chart's measure and its weight: [amount, 'cup' | 'tbsp' | 'tsp', grams]. */
  chart: [number, 'cup' | 'tbsp' | 'tsp', number]
  source: WeightSource
  soldBy: 'weight' | 'volume'
}

// copy-off: chart names are data, not on-screen sentences
export const WEIGHTS: WeightRow[] = [
  { name: 'peanut butter', match: /\bpeanut butter\b/, chart: [0.5, 'cup', 135], source: 'kingArthur', soldBy: 'weight' },
  {
    name: 'cream cheese',
    match: /\bcream cheese\b/,
    not: /\b(frosting|icing|dip|spread)\b/,
    chart: [1, 'cup', 227],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'sour cream',
    match: /\bsour cream\b/,
    not: /\b(chips|dip|onion|mix)\b/,
    chart: [1, 'cup', 227],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  { name: 'buttermilk', match: /\bbuttermilk\b/, chart: [1, 'cup', 227], source: 'kingArthur', soldBy: 'volume' },
  {
    name: 'butter',
    match: /\bbutter\b/,
    not: /\b(apple|almond|cashew|nut|cookie|cocoa|shea|sunflower|seed) butter\b|\bbutter (beans?|lettuce|chicken)\b/,
    chart: [8, 'tbsp', 113],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'heavy cream, light cream, or half-and-half',
    match: /\b(heavy|whipping|light) cream\b|\bhalf[- ](and|&)[- ]half\b/,
    chart: [1, 'cup', 227],
    source: 'kingArthur',
    soldBy: 'volume',
  },
  {
    name: 'milk',
    match: /\bmilk\b/,
    not: /\b(evaporated|condensed|coconut|almond|oat|soy|rice|cashew|powdered|dry|chocolate)\b/,
    chart: [1, 'cup', 244],
    source: 'usdaMilk',
    soldBy: 'volume',
  },
  { name: 'yogurt', match: /\byog(h)?urt\b/, chart: [1, 'cup', 227], source: 'kingArthur', soldBy: 'weight' },
  { name: 'bread flour', match: /\bbread flour\b/, chart: [1, 'cup', 120], source: 'kingArthur', soldBy: 'weight' },
  {
    name: 'whole wheat flour',
    match: /\bwhole[- ]wheat flour\b/,
    not: /\bpastry\b/,
    chart: [1, 'cup', 113],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  { name: 'cake flour', match: /\bcake flour\b/, chart: [1, 'cup', 120], source: 'kingArthur', soldBy: 'weight' },
  { name: 'self-rising flour', match: /\bself[- ]rising flour\b/, chart: [1, 'cup', 113], source: 'kingArthur', soldBy: 'weight' },
  { name: 'almond flour', match: /\balmond flour\b/, chart: [1, 'cup', 96], source: 'kingArthur', soldBy: 'weight' },
  {
    name: 'all-purpose flour',
    match: /\bflour\b/,
    not: /\b(rice|coconut|oat|corn|chickpea|tapioca|potato|buckwheat|rye|spelt|semolina|cassava|gluten[- ]free|tortillas?|pastry|graham|00)\b/,
    chart: [1, 'cup', 120],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  { name: 'cornmeal (yellow)', match: /\bcorn ?meal\b/, chart: [1, 'cup', 156], source: 'kingArthur', soldBy: 'weight' },
  { name: 'cornstarch', match: /\bcorn ?starch\b/, chart: [0.25, 'cup', 28], source: 'kingArthur', soldBy: 'weight' },
  { name: 'brown sugar, packed', match: /\bbrown sugar\b/, chart: [1, 'cup', 213], source: 'kingArthur', soldBy: 'weight' },
  {
    name: 'confectioners’ sugar',
    match: /\b(powdered|confectioners['’]?|icing) sugar\b/,
    chart: [1, 'cup', 113],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'granulated sugar',
    match: /\bsugar\b/,
    not: /\b(coconut|maple|raw|turbinado|demerara|muscovado|sanding|pearl|snap|snaps|substitute|free|cubes?|cookies?|syrup|cinnamon|vanilla|colored)\b/,
    chart: [1, 'cup', 198],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'honey',
    match: /\bhoney\b/,
    not: /\bhoneydew\b|\bhoney (nut|mustard|roasted|ham|crisp)\b/,
    chart: [1, 'tbsp', 21],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  { name: 'maple syrup', match: /\bmaple syrup\b/, chart: [0.5, 'cup', 156], source: 'kingArthur', soldBy: 'volume' },
  { name: 'molasses', match: /\bmolasses\b/, chart: [0.25, 'cup', 85], source: 'kingArthur', soldBy: 'volume' },
  { name: 'vegetable oil', match: /\b(vegetable|canola) oil\b/, chart: [1, 'cup', 198], source: 'kingArthur', soldBy: 'volume' },
  { name: 'olive oil', match: /\bolive oil\b/, chart: [0.25, 'cup', 50], source: 'kingArthur', soldBy: 'volume' },
  { name: 'vegetable shortening', match: /\bshortening\b/, chart: [0.25, 'cup', 46], source: 'kingArthur', soldBy: 'weight' },
  {
    name: 'rice (long grain, dry)',
    match: /\brice\b/,
    not: /\b(vinegar|noodles?|paper|wine|krispies|cakes?|milk|flour|cooked|leftover|instant|minute|cauliflower|brown|wild|arborio|sushi|cereal|pudding)\b/,
    chart: [0.5, 'cup', 99],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'oats (old-fashioned or quick-cooking)',
    match: /\boats\b/,
    not: /\bsteel[- ]cut\b|\bmilk\b/,
    chart: [1, 'cup', 89],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'cocoa (unsweetened)',
    match: /\bcocoa\b/,
    not: /\bhot cocoa\b|\bcocoa (butter|nibs|mix)\b/,
    chart: [0.5, 'cup', 42],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  { name: 'chocolate chips', match: /\bchocolate (chips?|morsels)\b/, chart: [1, 'cup', 170], source: 'kingArthur', soldBy: 'weight' },
  { name: 'raisins', match: /\braisins?\b/, chart: [1, 'cup', 149], source: 'kingArthur', soldBy: 'weight' },
  { name: 'walnuts (chopped)', match: /\bwalnuts?\b/, chart: [1, 'cup', 113], source: 'kingArthur', soldBy: 'weight' },
  { name: 'pecans (diced)', match: /\bpecans?\b/, not: /\b(halves|whole)\b/, chart: [0.5, 'cup', 57], source: 'kingArthur', soldBy: 'weight' },
  {
    name: 'coconut (sweetened, shredded)',
    match: /\b(shredded|flaked) coconut\b|\bcoconut flakes\b/,
    not: /\bunsweetened\b/,
    chart: [1, 'cup', 85],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'grated Parmesan',
    match: /\bparmesan\b|\bparmigiano\b/,
    not: /\b(shaved|shredded|rind)\b/,
    chart: [0.5, 'cup', 50],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'grated cheddar, jack, mozzarella, or Swiss',
    match: /\b(cheddar|mozzarella|swiss|colby|mexican blend|italian blend)\b|\b(monterey|pepper|colby) jack\b|\bjack cheese\b|\bshredded cheese\b/,
    not: /\b(fresh|sliced|slices|string|cubed|block|balls?|pearls|chard|bay|biscuits?|crackers?|goldfish|soup|sauce)\b/,
    chart: [1, 'cup', 113],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  {
    name: 'table salt',
    // "salt", "salt, to taste" or "salt (optional)"; never salt pork or salt cod.
    match: /^(table |fine )?salt( *[,(].*)?$|\btable salt\b/,
    not: /\b(kosher|sea|flaky|flake|seasoned|garlic|celery|onion|smoked|rock|pink|himalayan|pepper)\b/,
    chart: [1, 'tbsp', 18],
    source: 'kingArthur',
    soldBy: 'weight',
  },
  { name: 'baking powder', match: /\bbaking powder\b/, chart: [1, 'tsp', 4], source: 'kingArthur', soldBy: 'weight' },
  { name: 'baking soda', match: /\bbaking soda\b|\bbicarbonate of soda\b/, chart: [0.5, 'tsp', 3], source: 'kingArthur', soldBy: 'weight' },
]
// copy-on

const CUPS_IN: Record<WeightRow['chart'][1], number> = { cup: 1, tbsp: 1 / 16, tsp: 1 / 48 }

/** Grams in one US cup, from the row's chart measure. */
export function gramsPerCup(row: WeightRow): number {
  const [amount, unit, grams] = row.chart
  return grams / (amount * CUPS_IN[unit])
}

/** The row for an ingredient name, or null when the table doesn't know it. */
export function weightRow(name: string | null | undefined): WeightRow | null {
  const n = (name ?? '').toLowerCase().trim()
  if (!n) return null
  return WEIGHTS.find((r) => r.match.test(n) && !r.not?.test(n)) ?? null
}
