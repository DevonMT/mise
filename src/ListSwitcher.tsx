import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, liveLists, listTree, type Item, type List, type ListKind } from './db'
import { KINDS, NEW_KINDS, listIcon } from './kinds'
import * as people from './people'
import { createList, deleteList, leaveList, mergeInto, renameList, shareStanding } from './lists'
import { syncEnabled } from './sync'
import { boundAccount } from './account'
import { Icon } from './Icon'
import { IconGrid } from './EditListSheet'
import { Sheet } from './Sheet'
import { Field } from './Field'

/** Switch lists, or make a new one. The kind is chosen once, up front —
 *  it decides which of Mise's smarts the list gets. */
interface Share {
  list_uid: string
  mine: boolean
  name: string | null
  email: string
}

export function ListSwitcher({
  activeId,
  onPick,
  onManage,
  onImport,
  onClose,
}: {
  activeId: number
  onPick: (id: number) => void
  onManage: () => void
  onImport: () => void
  onClose: () => void
}) {
  const lists = useLiveQuery(() => liveLists(), []) ?? []
  const counts = useLiveQuery(async () => {
    const items = await db.items.toArray()
    const m = new Map<number, number>()
    for (const i of items) {
      // Every row shows since Next time / Someday went (#821), so every row counts.
      if (i.checked) continue
      m.set(i.listId, (m.get(i.listId) ?? 0) + 1)
    }
    return m
  }, []) ?? new Map<number, number>()

  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<ListKind>('grocery')
  const [icon, setIcon] = useState('list')

  const [shares, setShares] = useState<Share[]>([])
  useEffect(() => {
    // Offline it stays empty and the switcher simply says nothing extra,
    // which is the right degradation: the lists still work.
    void people.shares().then((r) => setShares(r as unknown as Share[]))
  }, [])

  const create = async () => {
    const id = await createList(name, kind, icon)
    setCreating(false)
    setName('')
    setKind('grocery')
    setIcon('list')
    onPick(id)
  }

  const shareOf = (uid?: string | null) =>
    uid ? shares.find((x) => x.list_uid === uid) : undefined

  if (creating) {
    return (
      <Sheet className="lists" label="Your lists" onClose={() => setCreating(false)}>
        <h3 className="sheet-title">New List</h3>
        <Field id="list-name" label="List name">
          {(p) => (
            <input
              {...p}
              className="field name-field"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && create()}
            />
          )}
        </Field>
        <p className="form-label">What kind?</p>
        <p className="group-hint">You can’t change it later.</p>
        <div className="kind-picker">
          {NEW_KINDS.map((k) => (
            <button
              key={k.kind}
              className={kind === k.kind ? 'kind-opt on' : 'kind-opt'}
              onClick={() => {
                setKind(k.kind)
                setIcon(k.icon)
              }}
            >
              <span className="kind-icon">
                <Icon name={k.icon} size={22} />
              </span>
              <span className="kind-body">
                <span className="kind-label">{k.label}</span>
                <span className="kind-desc">{KIND_DESC[k.kind]}</span>
              </span>
            </button>
          ))}
        </div>
        <p className="form-label">Icon</p>
        <IconGrid value={icon} onChange={setIcon} />
        <button className="primary" onClick={create} disabled={!name.trim()} style={{ marginTop: 16 }}>
          Create List
        </button>
      </Sheet>
    )
  }

  return (
    <Sheet className="lists" label="Your lists" onClose={onClose}>
      <div className="qa-header">
        <h3 className="sheet-title">Your Lists</h3>
        <button className="add-btn" onClick={() => setCreating(true)}>
          <Icon name="plus" size={18} /> New
        </button>
      </div>

      <div className="list-rows">
        {listTree(lists).map(({ list: l, sub }) => (
          <button
            key={l.id}
            className={(l.id === activeId ? 'list-row on' : 'list-row') + (sub ? ' list-row-sub' : '')}
            onClick={() => onPick(l.id!)}
          >
            <span className="list-icon">
              <Icon name={listIcon(l)} size={22} />
            </span>
            <span className="list-body">
              <span className="list-name">{l.name}</span>
              <span className="list-sub">
                {sub ? 'Sub-list' : KINDS[l.kind].label}
                {/* Whose list this is, when it is not only yours. A subscribed
                    list syncs into the switcher looking exactly like your own,
                    and finding somebody else's groceries in your app without
                    being told is the failure this prevents. */}
                {shareOf(l.uid) && (
                  <span className="list-shared">
                    {' · '}{shareOf(l.uid)!.mine ? 'shared with' : 'shared by'}{' '}
                    {shareOf(l.uid)!.name || shareOf(l.uid)!.email}
                  </span>
                )}
              </span>
            </span>
            {(counts.get(l.id!) ?? 0) > 0 && <span className="badge">{counts.get(l.id!)}</span>}
          </button>
        ))}
      </div>

      <div className="switcher-foot">
        <button className="ghost" onClick={onImport}>
          <Icon name="link" size={18} /> Paste a Shared Link
        </button>
        <button className="ghost" onClick={onManage}>
          Manage Lists
        </button>
      </div>
    </Sheet>
  )
}

const KIND_DESC: Record<ListKind, string> = {
  grocery: 'Sorted by aisle. Recipes add to it.',
  tasks: 'Due dates and notes. No quantities.',
  pantry: 'What you keep on hand, so recipes skip what you have.',
  packing: 'A checklist you reset instead of deleting.',
  wishlist: 'Things to buy one day, with their prices.',
  mealplan: 'Meals by day. Shop the Week adds their ingredients to a grocery list.',
  routine: 'Things you do weekly or every few days.',
}

/** Rename / merge / delete / leave. Kept out of the switcher so the common path stays one tap. */
export function ManageLists({
  activeId,
  onClose,
  onMerged,
  onDeleted,
  onLeft,
}: {
  activeId: number
  onClose: () => void
  onMerged: (source: List, target: List, n: number) => void
  onDeleted: (snapshot: { list: List; items: Item[] }) => void
  onLeft: (list: List) => void
}) {
  const lists = useLiveQuery(() => liveLists(), []) ?? []
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [mergeFrom, setMergeFrom] = useState<List | null>(null)
  const [leaving, setLeaving] = useState<{ list: List; owner: string } | null>(null)
  const [leaveErr, setLeaveErr] = useState('')
  const [busy, setBusy] = useState(false)

  // undefined while asking, null when the platform couldn't be asked.
  type Row = { list_uid: string; mine: boolean; name?: string | null }
  const [shareRows, setShareRows] = useState<Row[] | null | undefined>(undefined)
  // A device that has ever had an account can hold a list shared with it, even
  // with sync switched off now; only one that never had one can't.
  const mayBeShared = syncEnabled() || boundAccount() != null
  useEffect(() => {
    let live = true
    void people.shareRows().then((r) => live && setShareRows(r as Row[] | null))
    return () => {
      live = false
    }
  }, [])
  const standing = (l: List) => shareStanding(l, shareRows, mayBeShared)
  const anyUnknown = lists.some((l) => standing(l).kind === 'unknown')

  const startRename = (l: List) => {
    setEditing(l.id!)
    setDraft(l.name)
  }

  const commitRename = async () => {
    if (editing != null) await renameList(editing, draft)
    setEditing(null)
  }

  if (mergeFrom) {
    const targets = lists.filter((l) => l.id !== mergeFrom.id)
    return (
      <Sheet className="lists" label="Your lists" onClose={() => setMergeFrom(null)}>
        <h3 className="sheet-title">Merge “{mergeFrom.name}” Into…</h3>
        <p className="group-hint">
          Its items move to the list you pick, and an item on both becomes one. Then
          “{mergeFrom.name}” is deleted.
        </p>
        {targets.length === 0 ? (
          <p className="review-hint">You only have one list.</p>
        ) : (
          <div className="list-rows">
            {targets.map((t) => (
              <button
                key={t.id}
                className="list-row"
                onClick={async () => {
                  const n = await mergeInto(mergeFrom.id!, t.id!)
                  onMerged(mergeFrom, t, n)
                  setMergeFrom(null)
                }}
              >
                <span className="list-icon">
                  <Icon name={listIcon(t)} size={22} />
                </span>
                <span className="list-body">
                  <span className="list-name">{t.name}</span>
                  <span className="list-sub">{KINDS[t.kind].label}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </Sheet>
    )
  }

  if (leaving) {
    const leave = async () => {
      setBusy(true)
      setLeaveErr('')
      const r = await leaveList(leaving.list.id!)
      setBusy(false)
      if ('error' in r) {
        setLeaveErr(r.error)
        return
      }
      setLeaving(null)
      onLeft(r.list)
    }
    return (
      <Sheet className="lists" label="Leave list" onClose={() => setLeaving(null)}>
        <h3 className="sheet-title">Leave “{leaving.list.name}”?</h3>
        <p className="group-hint">
          It comes off your lists, and its items stay on {leaving.owner}’s list. To get it
          back, {leaving.owner} has to share it with you again.
        </p>
        <div className="manage-acts">
          <button className="ghost danger" onClick={leave} disabled={busy}>
            Leave List
          </button>
          {/* Never disabled: a stalled request must not trap anyone in the sheet. */}
          <button className="ghost" onClick={() => setLeaving(null)}>
            Keep the List
          </button>
        </div>
        {leaveErr && <p className="account-note account-err" role="alert">{leaveErr}</p>}
      </Sheet>
    )
  }

  return (
    <Sheet className="lists" label="Your lists" onClose={onClose}>
      <h3 className="sheet-title">Manage Lists</h3>
      <div className="manage-rows">
        {lists.map((l) => (
          <div key={l.id} className="manage-row">
            {editing === l.id ? (
              <input
                className="field"
                aria-label="List name"
                value={draft}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => e.key === 'Enter' && commitRename()}
              />
            ) : (
              <div className="manage-head">
                <span className="list-icon">
                  <Icon name={listIcon(l)} size={20} />
                </span>
                <span className="list-name">{l.name}</span>
                {l.id === activeId && <span className="rev-tag">Open Now</span>}
              </div>
            )}
            <div className="manage-acts">
              <button className="ghost" onClick={() => startRename(l)}>
                Rename
              </button>
              {(() => {
                const st = standing(l)
                if (st.kind === 'theirs') {
                  return (
                    <button
                      className="ghost danger"
                      onClick={() => {
                        setLeaveErr('')
                        setLeaving({ list: l, owner: st.owner })
                      }}
                    >
                      Leave List
                    </button>
                  )
                }
                const hold = st.kind === 'unknown'
                return (
                  <>
                    <button
                      className="ghost"
                      disabled={lists.length < 2 || hold}
                      onClick={() => setMergeFrom(l)}
                    >
                      Merge
                    </button>
                    <button
                      className="ghost danger"
                      disabled={lists.length < 2 || hold}
                      onClick={async () => {
                        const snap = await deleteList(l.id!)
                        if (snap) onDeleted(snap)
                      }}
                    >
                      Delete
                    </button>
                  </>
                )
              })()}
            </div>
          </div>
        ))}
      </div>
      {lists.length < 2 && (
        <p className="group-hint" style={{ marginTop: 12 }}>
          Merging and deleting need at least two lists.
        </p>
      )}
      {shareRows === null && anyUnknown && (
        <p className="group-hint" style={{ marginTop: 12 }}>
          Mise can’t check which lists are shared with you right now, so Merge and Delete
          wait until it reconnects.
        </p>
      )}
    </Sheet>
  )
}
