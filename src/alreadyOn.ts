import { db, type Item } from './db'
import { addItem, formatBuy, formatQty, sameLineIn, unitKey, type NewItem } from './list'
import { unitInfo } from './fit'
import { titleCase } from './titleCase'
import { matchKey } from './match'

/**
 * What a list already holds for a recipe line (#1114).
 *
 * Adding one chili three times took the beef from 2 to 4 to 6 lb: every add
 * merges into the row already there (findMergeTarget), and nothing said so.
 * The Add sheet now shows the row under the line and leaves the line unticked
 * when that row already covers it. Read-only; the add itself is unchanged.
 */

export interface OnList {
  /** The row the line would merge into, or else the same ingredient in a unit
   *  that doesn't add up with it ("2 cans" beside "1 lb"). */
  row: Item
  /** The row holds at least what the line would add, so the line starts unticked. */
  covers: boolean
}

const EPS = 1e-9

/**
 * Whether `have` holds at least `want`'s amount. A line with no amount ("any
 * size", "Salt") is covered by any row; a row with no amount covers nothing
 * with one. Same unit, or two units of one family (lb and oz, cups and tbsp,
 * a dozen and each), compare; anything else can't be told and isn't covered.
 */
export function covers(have: Pick<Item, 'quantity' | 'unit'>, want: Pick<NewItem, 'quantity' | 'unit'>): boolean {
  if (want.quantity == null) return true
  if (have.quantity == null) return false
  if (unitKey(have.unit) === unitKey(want.unit)) return have.quantity >= want.quantity - EPS
  const a = unitInfo(have.unit)
  const b = unitInfo(want.unit)
  if (!a || !b || a.family !== b.family) return false
  return have.quantity * a.factor >= want.quantity * b.factor - EPS
}

/**
 * The row on the list for each of `lines`, if any. `rows` are the list's rows
 * in id order and `fuzzy` is whether the list has aisles, as findMergeTarget
 * reads them. Lines are checked in order and a covered line uses up its share
 * of the row, so chili's 2 lb and tacos' 1 lb (Shop the Week) are not both
 * covered by 2 lb of beef: the tacos' line stays ticked. A line that isn't
 * covered uses nothing, because it is added on top. A checked-off row is shown
 * but never covers: it is in the cart for this trip, and the add would put it
 * back on the list.
 */
export function onListAll(
  rows: Item[],
  lines: NewItem[],
  fuzzy: boolean,
  /** Per line, whether a covered line leans on the row. A line that is left
   *  out for another reason (in the pantry) or ticked by hand doesn't. */
  leans: (k: number) => boolean = () => true,
): Array<OnList | null> {
  const left = new Map<number, number | undefined>()
  return lines.map((line, k) => {
    const row = sameLineIn(rows, line, fuzzy) ?? sameLineIn(rows, line, fuzzy, true)
    if (!row) return null
    const id = row.id!
    const have = { quantity: left.has(id) ? left.get(id) : row.quantity, unit: row.unit }
    const ok = !row.checked && covers(have, line)
    if (ok && leans(k) && have.quantity != null && line.quantity != null) left.set(id, have.quantity - inUnit(line, row.unit))
    return { row, covers: ok }
  })
}

/** One line on its own: onListAll for a single line. */
export function onList(rows: Item[], line: NewItem, fuzzy: boolean): OnList | null {
  return onListAll(rows, [line], fuzzy)[0]
}

/** `want`'s amount in `unit` (only called once covers() said they compare). */
function inUnit(want: Pick<NewItem, 'quantity' | 'unit'>, unit: string | undefined): number {
  const q = want.quantity ?? 0
  if (unitKey(want.unit) === unitKey(unit)) return q
  const a = unitInfo(unit)
  const b = unitInfo(want.unit)
  return a && b ? (q * b.factor) / a.factor : q
}

/** "On Grocery Trip: 2 lb", with the row's name when it differs from the line's. */
export function onListNote(hit: OnList, listName: string, lineName: string): string {
  const { row } = hit
  const amount = formatQty(row) || formatBuy(row)
  // matchKey, so "Lemons" for a line called "lemon" isn't named again.
  const sameName = matchKey(row.displayName) === matchKey(lineName)
  const what = [sameName ? '' : titleCase(row.displayName.trim()), amount].filter(Boolean).join(', ')
  const where = row.checked ? `Checked off on ${listName}` : `On ${listName}`
  return what ? `${where}: ${what}` : where
}

/**
 * Add lines to one list and hand back a way to put it back exactly: rows the
 * add made are deleted, and rows it merged into get their old copy (same uid;
 * the hooks stamp the put as a fresh edit, so it syncs). Only the rows the add
 * touched are undone, so a sync landing in between is left alone.
 */
export async function addWithUndo(
  listId: number,
  lines: NewItem[],
): Promise<{ added: number; undo: () => Promise<void> }> {
  const before = new Map((await db.items.where('listId').equals(listId).toArray()).map((r) => [r.id!, r]))
  const touched = new Set<number>()
  const undo = () =>
    db.transaction('rw', db.items, async () => {
      for (const id of touched) {
        const old = before.get(id)
        if (old) await db.items.put(old)
        else await db.items.delete(id)
      }
    })
  try {
    for (const line of lines) touched.add(await addItem({ ...line, listId }))
  } catch (e) {
    // A line that won't write takes the earlier ones back off, so "Nothing
    // was added" stays true.
    await undo()
    throw e
  }
  return { added: lines.length, undo }
}
