import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type CatalogEntry } from './db'
import { addItem } from './list'
import { toggleFavorite } from './catalog'
import { Icon } from './Icon'
import { Sheet } from './Sheet'
import { titleCase } from './titleCase'

export function QuickAddSheet({
  listId,
  onClose,
  onAddNew,
}: {
  listId: number
  onClose: () => void
  onAddNew: () => void
}) {
  const catalog = useLiveQuery(() => db.catalog.toArray(), []) ?? []
  const [added, setAdded] = useState<Set<string>>(new Set())

  const favorites = catalog
    .filter((c) => c.favorite)
    .sort((a, b) => a.displayName.localeCompare(b.displayName))

  const add = async (c: CatalogEntry) => {
    await addItem({
      listId,
      displayName: c.displayName,
      canonicalKey: c.canonicalKey,
      unit: c.unit,
      section: c.section,
      // Bring back the remembered purchase (size/count/packaging) if this
      // favorite was refined, so the pill and price are right on re-add.
      buyCount: c.buyCount,
      sizeAmount: c.sizeAmount,
      sizeUnit: c.sizeUnit,
      packaging: c.packaging,
      detail: c.detail,
    })
    setAdded((s) => new Set(s).add(c.canonicalKey))
    setTimeout(
      () =>
        setAdded((s) => {
          const n = new Set(s)
          n.delete(c.canonicalKey)
          return n
        }),
      1100,
    )
  }

  return (
    <Sheet className="quickadd" label="Quick Add" onClose={onClose}>
      <div className="qa-header">
        <h3 className="sheet-title">
          <Icon name="star" size={20} /> Quick Add
        </h3>
        <button className="add-btn" onClick={onAddNew}>
          <Icon name="plus" size={18} /> New
        </button>
      </div>

      {favorites.length === 0 ? (
        <p className="review-hint">
          No favorites yet. Open an item on your list and tap Add to Favorites to see it here.
        </p>
      ) : (
        <div className="qa-grid">
          {favorites.map((c) => (
            <div key={c.id} className={added.has(c.canonicalKey) ? 'qa-chip added' : 'qa-chip'}>
              <button className="qa-add" onClick={() => add(c)}>
                <span className="qa-name">{titleCase(c.displayName)}</span>
                <span className="qa-hint">
                  {added.has(c.canonicalKey) ? (
                    <>
                      <Icon name="check" size={15} strokeWidth={3} /> Added
                    </>
                  ) : (
                    <Icon name="plus" size={18} />
                  )}
                </span>
              </button>
              <button
                className="qa-star on"
                aria-label={`Remove ${c.displayName} from favorites`}
                onClick={() => toggleFavorite(c)}
              >
                <Icon name="star" size={19} />
              </button>
            </div>
          ))}
        </div>
      )}
    </Sheet>
  )
}
