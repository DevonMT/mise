import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, canonicalize, liveLists, listTree, subListParent, type Item, type List, type Section, type Schedule } from './db'
import { aisleFor, aisleIndex } from './aisleGuess'
import { SECTIONS, SECTION_META } from './sections'
import {
  addItem,
  amountEdit,
  amountField,
  itemAmounts,
  buyMultiplier,
  describeSchedule,
  formatBuy,
  formatDue,
  formatQty,
  fromDateInput,
  groupByDue,
  groupBySchedule,
  groupBySection,
  hasBuySpec,
  startOfDay,
  toDateInput,
  type Group,
} from './list'
import { KINDS, listIcon } from './kinds'
import { rankFrom, useAisleOrder } from './aisles'
import { Icon } from './Icon'
import {
  addOutToGroceries,
  defaultGroceryListId,
  dedupeDefaultLists,
  ensureDefaultLists,
  resolveActiveId,
  restockFromPurchase,
  restoreList,
  setAlwaysHave,
  undoRestock,
  writeActiveId,
} from './lists'
import { AddMenu, AddRecipeMenu, CaptureSheet, type CaptureMode } from './Capture'
import { SettingsView } from './Settings'
import { RecipesView } from './RecipesView'
import { QuickAddSheet } from './QuickAdd'
import { RefineSheet } from './RefineView'
import { setAisle, setPrice as savePrice, setFavoriteByKey, syncCatalogName } from './catalog'
import { Sheet } from './Sheet'
import { AccountSheet } from './AccountSheet'
import { SwipeRow } from './SwipeRow'
import { BottomNav, type Tab } from './BottomNav'
import { RecipeForm } from './RecipeForm'
import { ListSwitcher, ManageLists } from './ListSwitcher'
import { EditListSheet } from './EditListSheet'
import { AisleOrderSheet } from './AisleOrderSheet'
import { ImportSheet, ImportLinkSheet } from './ImportSheet'
import { decodeShare, encodeShare, shareLink, shareListPayload, type SharePayload } from './share'
import { SharePeople, Handoffs } from './SharePeople'
import { followMainMove } from './shareMain'
import { useAiEnabled, editionKnown } from './edition'
import { isShareQuery, sharedLink } from './shareTarget'
import { startAutoSync, syncEnabled } from './sync'
import { openLayers, useBackLayer } from './back'
import { pageBusy } from './update'
import { listAlt, say } from './measures'
import { usePointer } from './ds/usePointer'
import { RecipePickSheet } from './RecipePick'
import { MoveSheet, type MovePick } from './MoveSheet'
import { Field } from './Field'
import { AddRecipeSheet } from './AddRecipeSheet'
import { createSubList, dropIfEmpty, moveItems } from './move'
import { retireBacklog } from './retire'
import { planTheWeek, type WeekPlan } from './recipes'
import { itemName, titleCase } from './titleCase'

type SheetState = null | 'new' | Item

export default function App() {
  const aiOn = useAiEnabled()
  // With a mouse, clicking a row ticks it off; details move to a button that
  // appears on hover. With a finger the row opens details, because a tap is
  // imprecise and ticking something off by accident in an aisle is worse than
  // an extra tap. See usePointer for why this is not a width test.
  const pointer = usePointer()
  const [activeId, setActiveId] = useState<number | null>(null)
  const [storageBlocked, setStorageBlocked] = useState(false)
  const [pending, setPending] = useState<SharePayload | null>(null)
  // The share sheet, when it is open: the list it is for and its snapshot.
  const [sharing, setSharing] = useState<{ id: number; uid: string | null; name: string; payload: SharePayload | null } | null>(null)

  // Left undefined while loading, so we can tell "not loaded yet" from "none".
  // Live lists only: a folded leftover (fold.ts) is hidden, so standing on one
  // trips the safety net below and lands on the list its items went to.
  const listsRaw = useLiveQuery(() => liveLists(), [])
  const lists = listsRaw ?? []
  const allItems = useLiveQuery(() => db.items.toArray(), []) ?? []
  const catalog = useLiveQuery(() => db.catalog.toArray(), []) ?? []

  const [tab, setTab] = useState<Tab>('list')
  // Tapping the tab you are already on takes you to its top, like most phone
  // apps: on Recipes it closes the open recipe.
  const [recipesHome, setRecipesHome] = useState(0)
  // The top bar's slot an open recipe portals its head into (#1121).
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null)
  const pickTab = (t: Tab) => {
    if (t === tab && t === 'recipes') setRecipesHome((n) => n + 1)
    setTab(t)
  }
  const [sheet, setSheet] = useState<SheetState>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [capture, setCapture] = useState<null | CaptureMode>(null)
  const [captureForRecipe, setCaptureForRecipe] = useState(false)
  // A link handed over by Android's share sheet, waiting for the account's tier.
  const [sharedUrl, setSharedUrl] = useState<string | null>(null)
  const [captureSeed, setCaptureSeed] = useState<string | undefined>()
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const [recipePickOpen, setRecipePickOpen] = useState(false)
  const [refineOpen, setRefineOpen] = useState(false)
  const [recipeFormOpen, setRecipeFormOpen] = useState(false)
  const [recipeMenuOpen, setRecipeMenuOpen] = useState(false)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)
  const [editListOpen, setEditListOpen] = useState(false)
  const [aislesOpen, setAislesOpen] = useState(false)
  const [importLinkOpen, setImportLinkOpen] = useState(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [moveOpen, setMoveOpen] = useState(false)
  // Shop the Week's review (#1114): the week's recipes and the list it starts on.
  const [weekShop, setWeekShop] = useState<{ plan: WeekPlan; listId: number } | null>(null)
  const [toast, setToast] = useState<{ msg: string; undo?: () => void } | null>(null)
  const [signedOut, setSignedOut] = useState(false)
  // Signed in as someone other than the account these lists synced with
  // (#278): who is signed in, and whether the choice is on screen.
  const [otherAccount, setOtherAccount] = useState<string | null>(null)
  const [accountOpen, setAccountOpen] = useState(false)
  // Whether a sync has confirmed these lists are the signed-in account's. Until
  // then a syncing device does not know, so its inbox waits too.
  const [accountOk, setAccountOk] = useState(false)
  const [showHint, setShowHint] = useState(() => !localStorage.getItem('mise.swipeHint'))

  // A Pantry on every install, not only new ones: "things I always have" lives
  // there now, so Settings has nowhere to put them without it.
  useEffect(() => {
    // Also removes duplicates the old random-uid seeders left behind. Only ever
    // empty ones the app itself made — see dedupeDefaultLists. Not on a device
    // that syncs: at launch it holds a possibly stale copy, and a list empty
    // here may have items elsewhere. Those dedupe after each sync instead.
    void ensureDefaultLists().then(async () => {
      if (syncEnabled()) return
      await dedupeDefaultLists()
      await retireBacklog().catch(() => null)
    })
  }, [])

  // Sync, if it is switched on. A merge needs no handling here — the tables are
  // behind useLiveQuery and re-render themselves, and a failure is something
  // Settings reports rather than something to interrupt a shopping trip with.
  //
  // The one result worth surfacing is a tier change. Three buttons appearing or
  // vanishing with no explanation is its own kind of confusion, so it is said
  // once, in the toast the app already uses for things that just happened.
  //
  // Except being signed out. Offline or a server hiccup fixes itself; a lapsed
  // session never does, and reported only in Settings it meant an installed app
  // that quietly stopped syncing for a week while the list on the web moved on.
  // So it gets a standing banner that clears on the next good sync. Offline
  // results leave it as it was: no connection says nothing about the session.
  useEffect(
    () =>
      startAutoSync((r) => {
        if (r.ok) setSignedOut(false)
        else if (r.reason === 'signin') setSignedOut(true)
        if (r.ok) setAccountOk(true)
        else if (r.reason === 'account') setAccountOk(false)
        // Asked once per account per session; after "Decide later" a banner
        // keeps saying it is not syncing. Signed out or back to the right
        // account (an ok sync) clears it.
        if (!r.ok && r.reason === 'account') {
          setOtherAccount((was) => {
            if (was !== r.account) setAccountOpen(true)
            return r.account
          })
        } else if (r.ok || r.reason === 'signin') {
          setOtherAccount(null)
          setAccountOpen(false)
        }
        // The first sync is what tells a fresh device whether the account
        // already has lists, so seeding is decided here rather than at mount.
        // Next time / Someday retire inside sync() itself (#821).
        if (r.ok) void ensureDefaultLists().then(() => dedupeDefaultLists())
        // Another device shared the main list (#719): go where the groceries went.
        // Not under an open sheet or a focused field: they save to the list
        // they opened on. The next sync asks again.
        if (r.ok && !pageBusy(openLayers)) void followMainMove().then((id) => id != null && setActiveId(id))
        if (!r.ok || !r.editionChanged) return
        showToast(
          r.edition === 'personal'
            ? 'Photo capture, store prices, and Refine are on for this account now.'
            : 'Photo capture, store prices, and Refine are off for this account now.',
        )
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )
  const undoTimer = useRef<number | undefined>(undefined)

  // Seed the DB and settle on a list before rendering anything list-shaped.
  // If the DB open is blocked by another open copy of Mise, resolveActiveId
  // never resolves — time out and show a recovery message instead of a blank app.
  useEffect(() => {
    const t = window.setTimeout(() => setStorageBlocked(true), 8000)
    resolveActiveId()
      .then((id) => {
        window.clearTimeout(t)
        setActiveId(id)
      })
      .catch(() => {
        window.clearTimeout(t)
        setStorageBlocked(true)
      })
  }, [])

  // An inbound share link. The payload lives in the hash, so it never left the
  // sender's device for a server — we just decode it and ask what to do.
  // Opening a link while the app is *already* open only changes the hash (no
  // reload), so we have to listen for that too or the link silently does nothing.
  useEffect(() => {
    const consume = () => {
      if (!location.hash.startsWith('#i=')) return
      const hash = location.hash
      history.replaceState(null, '', location.pathname + location.search)
      decodeShare(hash).then((p) => {
        if (p) setPending(p)
        else showToast('That share link didn’t work. Check that you copied all of it.')
      })
    }
    consume()
    window.addEventListener('hashchange', consume)
    return () => window.removeEventListener('hashchange', consume)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Android share sheet -> Mise. The manifest's share_target is a GET, so the
  // link arrives as ?url=/?text=. Nothing is added: it only opens the capture
  // sheet with the link filled in, and parsing waits for a tap.
  useEffect(() => {
    if (!isShareQuery(location.search)) return
    const link = sharedLink(location.search)
    history.replaceState(null, '', location.pathname + location.hash)
    if (link) setSharedUrl(link)
    else showToast('No link in what you shared.')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The tier arrives with the first sync, so a cold launch from the share sheet
  // has to wait for it. If it never arrives (offline), open anyway: the server
  // refuses the parse for an account without it, which says so in the sheet.
  useEffect(() => {
    if (!sharedUrl) return
    const open = () => {
      setCaptureSeed(sharedUrl)
      setCaptureForRecipe(true)
      setCapture('url')
      setTab('recipes')
      setSharedUrl(null)
    }
    if (aiOn) {
      open()
      return
    }
    const t = window.setTimeout(() => {
      if (editionKnown()) {
        showToast('Adding a recipe from a link isn’t available on this account.')
        setSharedUrl(null)
      } else open()
    }, 5000)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedUrl, aiOn])

  const activeList: List | undefined = useMemo(
    () => lists.find((l) => l.id === activeId),
    [lists, activeId],
  )
  const kind = activeList ? KINDS[activeList.kind] : KINDS.grocery

  // Safety net: if the active list ever disappears (merged away, deleted from
  // another tab), land somewhere real rather than rendering an empty app.
  useEffect(() => {
    if (!listsRaw || activeId == null) return
    if (listsRaw.some((l) => l.id === activeId)) return
    resolveActiveId().then(setActiveId)
  }, [listsRaw, activeId])

  const items = useMemo(
    () => (activeId == null ? [] : allItems.filter((i) => i.listId === activeId)),
    [allItems, activeId],
  )

  const priceMap = useMemo(
    () =>
      new Map(
        catalog.filter((c) => c.price != null).map((c) => [c.canonicalKey, c.price as number]),
      ),
    [catalog],
  )
  const favSet = useMemo(
    () => new Set(catalog.filter((c) => c.favorite).map((c) => c.canonicalKey)),
    [catalog],
  )

  // Every row shows. Next time / Someday are gone (#821): a row an older build
  // parked still shows here until retireBacklog moves it to its own sub-list.
  const active = items

  // Pantry reads "checked" as out-of-stock; grocery/tasks read it as done.
  const outCount = kind.kind === 'pantry' ? active.filter((i) => i.checked).length : 0

  // Group items in the active store's aisle order (custom or store-walk default).
  const aisleOrder = useAisleOrder()
  const rank = useMemo(() => rankFrom(aisleOrder), [aisleOrder])

  const groups: Group[] = useMemo(() => {
    const rows = active
    if (kind.schedule) return groupBySchedule(rows, Date.now())
    if (kind.due) return groupByDue(rows, Date.now())
    if (kind.sections) return groupBySection(rows, SECTION_META, rank)
    return rows.length ? [{ key: 'all', label: '', emoji: '', items: rows }] : []
  }, [active, kind, rank])

  const total = useMemo(
    () =>
      active.reduce((sum, i) => {
        const p = priceMap.get(i.canonicalKey)
        return p != null ? sum + p * buyMultiplier(i) : sum
      }, 0),
    [active, priceMap],
  )
  const pricedCount = active.filter((i) => priceMap.has(i.canonicalKey)).length

  const toggle = (item: Item) => db.items.update(item.id!, { checked: !item.checked })

  /**
   * The meal plan's reason to exist: turn this week's meals into a shop.
   *
   * Goes to the first grocery list rather than asking which — with one list the
   * question is noise, and with several the toast names where it went and the
   * switcher is one tap away. Asking up front would put a dialog in front of
   * the single most common action.
   */
  const doPlanToList = async () => {
    setMenuOpen(false)
    const target = lists.find((l) => l.kind === 'grocery')
    if (!target?.id) {
      showToast('No grocery list yet. Make one in Your Lists.')
      return
    }
    const planned = active.filter((i) => i.recipeUid)
    if (!planned.length) {
      showToast('Nothing planned that came from a recipe.')
      return
    }
    const r = await planTheWeek(planned)
    if (!r.recipes) {
      showToast(
        r.notThisWeek
          ? 'Nothing planned for the next 7 days.'
          : 'Nothing planned that came from a recipe.',
      )
      return
    }
    // The same review as a recipe's Add (#1114): what is already on the list
    // shows there, and the Add has Undo.
    setWeekShop({ plan: r, listId: target.id })
  }
  /** The toast after Shop the Week's Add: meals, then which weren't counted. */
  const weekAdded = (r: WeekPlan, msg: string, to: { id: number; name: string }, undo: () => Promise<void>) => {
    setWeekShop(null)
    const extra = [
      r.notThisWeek ? `${r.notThisWeek} not this week` : '',
      r.missing ? `${r.missing} had no recipe` : '',
    ].filter(Boolean)
    showToast(
      `${msg} for ${r.meals} ${r.meals === 1 ? 'meal' : 'meals'}` + (extra.length ? ` · ${extra.join(' · ')}` : ''),
      () => void undo().then(() => showToast(`Took them back off ${to.name}`)),
    )
  }

  const showToast = (msg: string, undo?: () => void) => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setToast({ msg, undo })
    undoTimer.current = window.setTimeout(() => setToast(null), 5000)
  }
  /** Delete rows but keep them so an Undo can restore them (same ids). */
  const removeWithUndo = async (rows: Item[], msg: string) => {
    if (!rows.length) return
    await db.items.bulkDelete(rows.map((r) => r.id!))
    showToast(msg, async () => {
      await db.items.bulkAdd(rows)
      setToast(null)
    })
  }
  const doUndo = () => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
    toast?.undo?.()
  }

  /**
   * Clearing checked-off groceries means "I bought these" — so anything they
   * match in a pantry goes back to in-stock. That's the loop closing.
   */
  const clearChecked = async () => {
    const rows = active.filter((i) => i.checked)
    if (!rows.length) return
    setMenuOpen(false)
    const restocked = kind.kind === 'grocery' ? await restockFromPurchase(rows) : []
    await db.items.bulkDelete(rows.map((r) => r.id!))
    const msg = restocked.length
      ? `Cleared ${rows.length} checked items, restocked ${restocked.length} in your pantry`
      : `Cleared ${rows.length} checked ${rows.length === 1 ? 'item' : 'items'}`
    showToast(msg, async () => {
      await db.items.bulkAdd(rows)
      await undoRestock(restocked)
      setToast(null)
    })
  }

  const clearAll = () => {
    removeWithUndo([...active], `Cleared ${active.length} from ${activeList?.name ?? 'the list'}`)
    setMenuOpen(false)
  }

  const restock = async () => {
    if (activeId == null) return
    const target = await defaultGroceryListId(activeId)
    if (target == null) {
      showToast('No grocery list yet. Make one in Your Lists.')
      return
    }
    const n = await addOutToGroceries(activeId, target)
    const name = lists.find((l) => l.id === target)?.name ?? 'Groceries'
    showToast(n ? `Added ${n} to “${name}”` : 'Nothing marked out.')
  }

  /** To somebody on the estate: by name, and either as a copy or in step. */
  const doShareWithPerson = async () => {
    if (!activeList?.id) return
    setMenuOpen(false)
    const payload = await shareListPayload(activeList.id, activeList.name, activeList.kind)
    setSharing({ id: activeList.id, uid: activeList.uid ?? null, name: activeList.name, payload })
  }

  /** A copy as a link. It opens the app, which sits behind the sign-in wall
   *  (share.ts, recipePageUrl), so it only works for somebody who already has
   *  Mise; only a recipe has a page for everyone. Labelled that way in the menu. */
  const doShareList = async () => {
    if (!activeList?.id) return
    setMenuOpen(false)
    const payload = await shareListPayload(activeList.id, activeList.name, activeList.kind)
    if (!payload || (payload.t === 'list' && payload.items.length === 0)) {
      showToast('This list is empty. Add something first.')
      return
    }
    const url = await encodeShare(payload)
    const how = await shareLink(url, activeList.name)
    if (how === 'copied') showToast('Copied the link.')
    else if (how === 'failed') showToast('Couldn’t share the link. Try again.')
  }

  const enterSelect = () => {
    setSelected(new Set())
    setSelectMode(true)
    setMenuOpen(false)
  }
  const exitSelect = () => {
    setSelectMode(false)
    setSelected(new Set())
  }
  const toggleSelect = (id: number) =>
    setSelected((s) => {
      const next = new Set(s)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  const deleteSelected = async () => {
    const rows = active.filter((i) => selected.has(i.id!))
    await removeWithUndo(rows, `Removed ${rows.length}`)
    exitSelect()
  }
  const shown = active
  const pickedCount = shown.filter((i) => selected.has(i.id!)).length
  const allShown = shown.length > 0 && shown.every((i) => selected.has(i.id!))
  const selectAll = () => setSelected(allShown ? new Set() : new Set(shown.map((i) => i.id!)))

  /**
   * Move rows to another list of this kind, or to a new
   * sub-list (#808). Rows keep their identity; one whose ingredient is
   * already there merges. Undo puts every row back, and takes away a sub-list
   * this made if it is empty again.
   */
  const moveRows = async (ids: number[], pick: MovePick): Promise<boolean> => {
    if (!ids.length) return false
    let made: number | null = null
    let to: { listId: number; backlog: boolean }
    let label: string
    try {
      if ('newSubList' in pick) {
        made = await createSubList(pick.parent, pick.newSubList)
        to = { listId: made, backlog: false }
        label = `“${pick.newSubList}”`
      } else {
        to = pick.to
        label = pick.label
      }
      const r = await moveItems(ids, to)
      const n = r.moved + r.merged
      const msg =
        `Moved ${n} to ${label}` +
        (r.merged ? `. ${r.merged === 1 ? '1 was' : `${r.merged} were`} already there and merged.` : '')
      showToast(msg, async () => {
        await r.undo()
        if (made != null) await dropIfEmpty(made)
        setToast(null)
      })
      return n > 0
    } catch (e) {
      if (made != null) await dropIfEmpty(made)
      showToast(e instanceof Error ? e.message : 'Couldn’t move those items. Try again.')
      return false
    }
  }
  const moveSelected = async (pick: MovePick) => {
    const ids = shown.filter((i) => selected.has(i.id!)).map((i) => i.id!)
    setMoveOpen(false)
    exitSelect()
    await moveRows(ids, pick)
  }

  const dismissHint = () => {
    localStorage.setItem('mise.swipeHint', '1')
    setShowHint(false)
  }

  const switchTo = (id: number) => {
    writeActiveId(id)
    setActiveId(id)
    setSwitcherOpen(false)
    setTab('list')
  }

  // Android back peels one layer at a time (see back.ts). Registered in the
  // order they tend to open, but what counts is the order they DID open.
  useBackLayer(tab !== 'list', () => setTab('list'))
  useBackLayer(selectMode, () => {
    setSelectMode(false)
    setSelected(new Set())
  })
  useBackLayer(moveOpen, () => setMoveOpen(false))
  useBackLayer(menuOpen, () => setMenuOpen(false))
  useBackLayer(weekShop !== null, () => setWeekShop(null))
  useBackLayer(addMenuOpen, () => setAddMenuOpen(false))
  useBackLayer(switcherOpen, () => setSwitcherOpen(false))
  useBackLayer(manageOpen, () => setManageOpen(false))
  useBackLayer(editListOpen, () => setEditListOpen(false))
  useBackLayer(aislesOpen, () => setAislesOpen(false))
  useBackLayer(importLinkOpen, () => setImportLinkOpen(false))
  useBackLayer(recipeMenuOpen, () => setRecipeMenuOpen(false))
  // New Recipe holds its own layer, so Back can ask before a typed recipe goes (#1117).
  useBackLayer(quickAddOpen, () => setQuickAddOpen(false))
  useBackLayer(refineOpen, () => setRefineOpen(false))
  useBackLayer(capture !== null, () => {
    setCapture(null)
    setCaptureForRecipe(false)
    setCaptureSeed(undefined)
  })
  useBackLayer(sheet !== null, () => setSheet(null))
  useBackLayer(pending !== null, () => setPending(null))
  useBackLayer(accountOpen, () => setAccountOpen(false))

  // One-time reconcile of catalog names against the current items.
  useEffect(() => {
    ;(async () => {
      for (const it of await db.items.toArray()) {
        await syncCatalogName(it.canonicalKey, it.displayName, it.unit)
      }
    })()
  }, [])

  if (storageBlocked) {
    return (
      <div className="app">
        <div className="blocked">
          <div className="blocked-emoji">
            <Icon name="lock" size={40} />
          </div>
          <h2>Storage Is Locked</h2>
          <p>
            {/* copy-ok: hedge a blocked database open gives no reason, so Mise is inferring */}
            Mise is probably open in another tab or in the installed app. Only one copy can use
            your lists at a time.
          </p>
          <p className="blocked-hint">
            Close every other copy of Mise, then tap Reload.
          </p>
          <p className="blocked-hint">Nothing was deleted.</p>
          <button className="primary" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    )
  }

  if (activeId == null || !activeList) {
    return <div className="app" />
  }
  const parentList = subListParent(activeList, lists)

  const isEmpty = groups.every((g) => g.items.length === 0)

  return (
    // The estate bar is outside App altogether (main.tsx): see EstateBar.tsx.
    <>
      {/* Another account's inbox, over the last account's lists: not until
          someone chooses, nor before a sync has said whose they are (#278). */}
      {!otherAccount && (accountOk || !syncEnabled()) && (
        <Handoffs onTake={(p) => setPending(p)} onToast={showToast} />
      )}
      <div className="app">
      <header className="topbar">
        {tab === 'list' ? (
          <button className="list-pick" onClick={() => setSwitcherOpen(true)}>
            <span className="list-pick-tile">
              <Icon name={listIcon(activeList)} size={22} />
            </span>
            <span className="list-pick-text">
              <span className="list-pick-name">{activeList.name}</span>
              <span className="list-pick-kind">{kind.label}</span>
            </span>
            <Icon name="chevronDown" size={16} className="list-pick-caret" />
          </button>
        ) : (
          <h1 className="brand">{tab === 'recipes' ? 'Recipes' : 'Settings'}</h1>
        )}
        {/* An open recipe puts its own head (Back, title, Edit, Share) here, so
            it stays pinned while the recipe scrolls; CSS then hides the brand
            and New beside it (#1121). */}
        {tab === 'recipes' && <div className="topbar-slot" ref={setHeadSlot} />}
        {tab === 'list' && (
          <button className="icon-btn" aria-label="List actions" onClick={() => setMenuOpen(true)}>
            <Icon name="dots" size={22} />
          </button>
        )}
        {tab === 'recipes' && (
          <button
            className="add-btn"
            aria-label="New recipe"
            onClick={() => (aiOn ? setRecipeMenuOpen(true) : setRecipeFormOpen(true))}
          >
            <Icon name="plus" size={18} /> New
          </button>
        )}
      </header>

      <main className="scroll">
        {tab === 'list' && (
          <>
            {!selectMode && kind.prices && active.length > 0 && pricedCount > 0 && (
              <button className="subtotal" onClick={() => setTab('settings')}>
                <span className="subtotal-amt">~${total.toFixed(2)}</span>
                <span className="subtotal-sub">
                  {pricedCount} of {active.length} priced
                </span>
              </button>
            )}

            {kind.kind === 'pantry' && outCount > 0 && !selectMode && (
              <button className="restock-bar" onClick={restock}>
                <span className="restock-n">{outCount} Out of Stock</span>
                <span className="restock-cta">
                  Add to Groceries
                  <Icon name="chevronRight" size={16} />
                </span>
              </button>
            )}

            {signedOut && (
              <div className="hint-banner signin-banner" role="status">
                <span>Signed out. This list isn’t syncing.</span>
                <a
                  className="signin-link"
                  href={`https://id.devondoes.dev/?next=${encodeURIComponent(location.origin + '/')}`}
                >
                  Sign In
                </a>
              </div>
            )}

            {otherAccount && !accountOpen && (
              <div className="hint-banner account-banner" role="status">
                <span>Another account is signed in. This device isn’t syncing.</span>
                <button className="signin-link" onClick={() => setAccountOpen(true)}>
                  Choose Account
                </button>
              </div>
            )}

            {showHint && !selectMode && active.length > 0 && (
              <div className="hint-banner">
                <span>Swipe right to {kind.checkVerb.toLowerCase()}, left to delete.</span>
                <button className="hint-x" aria-label="Dismiss" onClick={dismissHint}>
                  <Icon name="x" size={16} />
                </button>
              </div>
            )}

            {selectMode && shown.length > 0 && (
              <div className="select-head">
                <span>{pickedCount} selected</span>
                <button className="ghost" onClick={selectAll}>
                  {allShown ? 'Select None' : 'Select All'}
                </button>
              </div>
            )}

            {isEmpty ? (
              <div className="empty">
                <span className="empty-icon">
                  <Icon name={kind.emptyIcon} size={34} />
                </span>
                <p>{kind.emptyText}</p>
                <p className="hint">{kind.emptyHint}</p>
              </div>
            ) : (
              <div className="groups">
                {groups.map((g) => (
                <section key={g.key} className="group">
                  {g.label && <h2 className="group-head">{g.label}</h2>}
                  <ul className="rows">
                    {g.items.map((item) => {
                      const sel = selected.has(item.id!)
                      const isFav = favSet.has(item.canonicalKey)
                      const out = kind.kind === 'pantry' && item.checked
                      const cls = selectMode
                        ? sel
                          ? 'row selected'
                          : 'row'
                        : item.checked
                          ? out
                            ? 'row out'
                            : 'row done'
                          : 'row'
                      const p = kind.prices ? priceMap.get(item.canonicalKey) : undefined
                      const due =
                        kind.due && item.dueAt != null
                          ? formatDue(item.dueAt, Date.now())
                          : null
                      // The pantry has no checkbox: a tick there read as "I have
                      // this" and marked it out (#1118).
                      const stock = kind.kind === 'pantry' && !selectMode
                      const content = (
                        <>
                          <button
                            className={stock ? 'check stock' : 'check'}
                            aria-pressed={stock ? item.checked : undefined}
                            title={stock ? (out ? 'Mark as In Stock' : 'Mark as Out') : undefined}
                            // Names the item: fourteen buttons all called
                            // "Check off" tell a screen reader nothing (#1036).
                            // A pantry toggle keeps one name, so the pressed
                            // state is what says whether it is out.
                            aria-label={`${
                              selectMode
                                ? 'Select'
                                : stock
                                  ? 'Out of stock'
                                  : item.checked
                                    ? 'Uncheck'
                                    : kind.checkVerb
                            }: ${item.displayName}`}
                            onClick={() => (selectMode ? toggleSelect(item.id!) : toggle(item))}
                          >
                            {stock ? (
                              out ? (
                                <span className="out-pill">Out</span>
                              ) : (
                                <Icon name="pantry" size={22} />
                              )
                            ) : (
                              (selectMode ? sel : item.checked) && (
                                <Icon name="check" size={16} strokeWidth={3} className="check-mark" />
                              )
                            )}
                          </button>
                          <button
                            className="row-main"
                            onClick={() =>
                              selectMode
                                ? toggleSelect(item.id!)
                                : pointer
                                  ? toggle(item)
                                  : setSheet(item)
                            }
                          >
                            <span className="row-name-wrap">
                              {isFav && kind.kind !== 'tasks' && (
                                <Icon name="star" size={13} className="row-fav" />
                              )}
                              {kind.kind === 'pantry' && item.alwaysHave && (
                                <span
                                  className="row-always"
                                  role="img"
                                  aria-label="Always on hand"
                                  title="Always on hand"
                                >
                                  <Icon name="home" size={13} />
                                </span>
                              )}
                              <span className="row-text">
                                <span className="name">{itemName(item.displayName, kind.kind)}</span>
                                {kind.due && item.notes && (
                                  <span className="row-notes">{item.notes}</span>
                                )}
                              </span>
                            </span>
                            <span className="row-meta">
                              {kind.schedule && item.schedule?.every === 'days' && (
                                <span className="qty">{describeSchedule(item.schedule)}</span>
                              )}
                              {due && <span className={`due due-${due.tone}`}>{due.text}</span>}
                              {p != null && (
                                <span className="price">
                                  ${(p * buyMultiplier(item)).toFixed(2)}
                                </span>
                              )}
                              {kind.quantities &&
                                (() => {
                                  // Prefer the bought pack ("3 × 15 oz can"); fall
                                  // back to the recipe amount when nothing's been
                                  // refined/chosen yet.
                                  const qtyText = hasBuySpec(item)
                                    ? formatBuy(item)
                                    : formatQty(item) || item.unit
                                  // The other unit when it helps at the store:
                                  // cups of flour in ounces (#1061).
                                  const alt = hasBuySpec(item) ? null : listAlt(item)
                                  return qtyText ? (
                                    <span className="qty">
                                      {qtyText}
                                      {alt && <span className="qty-alt"> · {say(alt)}</span>}
                                    </span>
                                  ) : null
                                })()}
                            </span>
                          </button>
                          {/* A sibling, not a child: .row-main is a <button> and
                              nesting one inside it is invalid. Only rendered with
                              a pointer, where the row itself now ticks off and
                              details would otherwise have nowhere to live. */}
                          {pointer && !selectMode && (
                            <button
                              className="row-info"
                              aria-label={`Details for ${item.displayName}`}
                              onClick={() => setSheet(item)}
                            >
                              <Icon name="dots" size={18} />
                            </button>
                          )}
                        </>
                      )
                      if (selectMode) {
                        return (
                          <li key={item.id} className={cls}>
                            {content}
                          </li>
                        )
                      }
                      return (
                        <SwipeRow
                          key={item.id}
                          rowClassName={cls}
                          onCheck={() => toggle(item)}
                          checkIcon={kind.kind === 'pantry' ? 'pantry' : undefined}
                          onDelete={() =>
                            removeWithUndo([item], `Removed “${itemName(item.displayName, kind.kind)}”`)
                          }
                        >
                          {content}
                        </SwipeRow>
                      )
                    })}
                  </ul>
                </section>
                ))}
              </div>
            )}
          </>
        )}

        {tab === 'recipes' && (
          <RecipesView
            activeListId={activeId}
            home={recipesHome}
            headSlot={headSlot}
            // With AI on, offer all the capture methods; in Lite, straight to
            // the manual form (it'd be the menu's only option).
            onAddRecipe={() =>
              aiOn ? setRecipeMenuOpen(true) : setRecipeFormOpen(true)
            }
            onAdded={(listId) => {
              // A recipe can't go on a pantry or task list, so it may have
              // landed somewhere other than where you were standing — take you
              // there, or it just looks like nothing happened.
              const moved = listId !== activeId
              // The Add sheet's own toast already says "Added 8 to <list>".
              if (moved) switchTo(listId)
              else setTab('list')
            }}
            onToast={showToast}
          />
        )}

        {tab === 'settings' && <SettingsView />}

        <div className="bottom-space" />
      </main>

      {tab === 'list' && selectMode && (
        <div className="select-bar">
          <button className="ghost" onClick={exitSelect}>
            Cancel
          </button>
          <button
            className="move-btn"
            onClick={() => setMoveOpen(true)}
            disabled={pickedCount === 0}
          >
            Move {pickedCount || ''}
          </button>
          <button className="danger-btn" onClick={deleteSelected} disabled={pickedCount === 0}>
            Remove {pickedCount || ''}
          </button>
        </div>
      )}

      {tab === 'list' && !selectMode && kind.kind !== 'pantry' && !toast && (
        (() => {
          const checkedCount = active.filter((i) => i.checked).length
          if (!checkedCount) return null
          return (
            <button className="clear-pill" onClick={clearChecked}>
              <Icon name="trash" size={16} />
              Clear {checkedCount} {kind.kind === 'tasks' ? 'Done' : 'Checked'}
            </button>
          )
        })()
      )}

      {tab === 'list' && !selectMode && (
        <button className="fab" aria-label="Add item" onClick={() => setAddMenuOpen(true)}>
          <Icon name="plus" size={26} strokeWidth={2.6} />
        </button>
      )}

      {toast && (
        <div className="toast" role="status">
          <span className="toast-msg">{toast.msg}</span>
          {toast.undo && (
            <button className="toast-action" onClick={doUndo}>
              Undo
            </button>
          )}
        </div>
      )}

      <BottomNav
        tab={tab}
        onChange={pickTab}
        listIconName={listIcon(activeList)}
        listName={activeList.name}
        lists={listTree(lists).map(({ list, sub }) => ({ ...list, sub }))}
        activeListId={activeId}
        onPickList={(id) => {
          switchTo(id)
          setTab('list')
        }}
        onManageLists={() => setSwitcherOpen(true)}
      />

      {otherAccount && accountOpen && (
        <AccountSheet
          account={otherAccount}
          onClose={() => setAccountOpen(false)}
          onKept={() => {
            setOtherAccount(null)
            setAccountOk(true)
            setAccountOpen(false)
          }}
        />
      )}

      {menuOpen && (
        <Sheet className="menu" label="List actions" onClose={() => setMenuOpen(false)}>
          <button
            className="menu-item"
            onClick={() => {
              setEditListOpen(true)
              setMenuOpen(false)
            }}
          >
            <Icon name="edit" size={20} />
            Rename &amp; Icon
          </button>
          {kind.sections && (
            <button
              className="menu-item"
              onClick={() => {
                setAislesOpen(true)
                setMenuOpen(false)
              }}
            >
              <Icon name="list" size={20} />
              Aisle Order
            </button>
          )}
          <button className="menu-item" onClick={doShareWithPerson}>
            <Icon name="heart" size={18} />
            Share With Someone
          </button>
          <button className="menu-item" onClick={doShareList}>
            <Icon name="share" size={20} />
            <span className="menu-item-body">
              Send a Link
              <span className="menu-item-sub">Opens only in Mise</span>
            </span>
          </button>
          {kind.fromRecipes && (
            <button className="menu-item" onClick={doPlanToList}>
              <Icon name="cart" size={20} />
              <span className="menu-item-body">
                Shop the Week
                <span className="menu-item-sub">Ingredients for the next 7 days' meals</span>
              </span>
            </button>
          )}
          {aiOn && kind.recipes && (
            <button
              className="menu-item"
              onClick={() => {
                setRefineOpen(true)
                setMenuOpen(false)
              }}
            >
              <Icon name="refine" size={20} />
              Refine Prices &amp; Sizes
            </button>
          )}
          {parentList && active.length > 0 && (
            <button
              className="menu-item"
              onClick={async () => {
                setMenuOpen(false)
                const ok = await moveRows(
                  active.map((i) => i.id!),
                  { to: { listId: parentList.id!, backlog: false }, label: `“${parentList.name}”` },
                )
                if (ok) switchTo(parentList.id!)
              }}
            >
              <Icon name="back" size={20} />
              <span className="menu-item-body">
                Move All Back to {parentList.name}
                <span className="menu-item-sub">The list this one came from</span>
              </span>
            </button>
          )}
          <button className="menu-item" onClick={enterSelect}>
            <Icon name="select" size={20} />
            <span className="menu-item-body">
              Select Items
              <span className="menu-item-sub">Move or remove several at once</span>
            </span>
          </button>
          <button className="menu-item danger" onClick={clearAll}>
            <Icon name="trash" size={20} />
            Clear the List
          </button>
        </Sheet>
      )}

      {moveOpen && (
        <MoveSheet
          count={pickedCount}
          list={activeList}
          lists={lists}
          onPick={(p) => void moveSelected(p)}
          onClose={() => setMoveOpen(false)}
        />
      )}

      {editListOpen && <EditListSheet list={activeList} onClose={() => setEditListOpen(false)} />}
      {aislesOpen && <AisleOrderSheet onClose={() => setAislesOpen(false)} />}

      {switcherOpen && (
        <ListSwitcher
          activeId={activeId}
          onPick={switchTo}
          onManage={() => {
            setSwitcherOpen(false)
            setManageOpen(true)
          }}
          onImport={() => {
            setSwitcherOpen(false)
            setImportLinkOpen(true)
          }}
          onClose={() => setSwitcherOpen(false)}
        />
      )}

      {importLinkOpen && (
        <ImportLinkSheet
          onClose={() => setImportLinkOpen(false)}
          onDecoded={(p) => {
            setImportLinkOpen(false)
            setPending(p)
          }}
        />
      )}

      {manageOpen && (
        <ManageLists
          activeId={activeId}
          onClose={() => setManageOpen(false)}
          onMerged={(from, to, n) => {
            // The list you were standing on may have just been merged away.
            if (from.id === activeId) switchTo(to.id!)
            showToast(`Merged ${n} from “${from.name}” into “${to.name}”`)
          }}
          onDeleted={async (snap) => {
            if (snap.list.id === activeId) setActiveId(await resolveActiveId())
            showToast(`Deleted “${snap.list.name}”`, async () => {
              await restoreList(snap)
              setToast(null)
            })
          }}
          onLeft={async (list) => {
            // No Undo: only the owner can share it again.
            if (list.id === activeId) setActiveId(await resolveActiveId())
            showToast(`Left “${list.name}”`)
          }}
        />
      )}

      {pending && (
        <ImportSheet
          payload={pending}
          activeListId={activeId}
          onClose={() => setPending(null)}
          onDone={(msg, listId) => {
            setPending(null)
            if (listId != null) switchTo(listId)
            showToast(msg)
          }}
        />
      )}

      {recipePickOpen && (
        <RecipePickSheet
          onClose={() => setRecipePickOpen(false)}
          onPick={async (r) => {
            setRecipePickOpen(false)
            // Unscheduled to begin with: you pick what you are eating and place
            // it afterwards, and forcing a day at the moment of choosing turns
            // one decision into two.
            await addItem({
              listId: activeId!,
              displayName: r.title,
              section: 'other',
              recipeUid: r.uid,
            })
            showToast(
              r.uid
                ? `Added ${titleCase(r.title)}. Tap it to pick a day.`
                : `Added ${titleCase(r.title)}. Shop the Week can’t add its ingredients.`,
            )
          }}
        />
      )}

      {addMenuOpen && (
        <AddMenu
          kind={activeList.kind}
          onClose={() => setAddMenuOpen(false)}
          onPick={(m) => {
            setAddMenuOpen(false)
            if (m === 'one') setSheet('new')
            else if (m === 'recipe') setRecipePickOpen(true)
            else if (m === 'quick') setQuickAddOpen(true)
            else {
              setCaptureForRecipe(false)
              setCapture(m)
            }
          }}
        />
      )}

      {recipeMenuOpen && (
        <AddRecipeMenu
          onClose={() => setRecipeMenuOpen(false)}
          onPick={(m) => {
            setRecipeMenuOpen(false)
            if (m === 'manual') setRecipeFormOpen(true)
            else {
              setCaptureForRecipe(true)
              setCapture(m)
            }
          }}
        />
      )}

      {quickAddOpen && (
        <QuickAddSheet
          listId={activeId}
          onClose={() => setQuickAddOpen(false)}
          onAddNew={() => {
            setQuickAddOpen(false)
            setSheet('new')
          }}
        />
      )}

      {refineOpen && <RefineSheet listId={activeId} onClose={() => setRefineOpen(false)} />}

      {recipeFormOpen && <RecipeForm onClose={() => setRecipeFormOpen(false)} />}
      {weekShop && (
        <AddRecipeSheet
          sources={weekShop.plan.sources}
          listId={weekShop.listId}
          title="Shop the Week"
          onClose={() => setWeekShop(null)}
          onDone={(msg, to, undo) => weekAdded(weekShop.plan, msg, to, undo)}
        />
      )}

      {capture !== null && (
        <CaptureSheet
          listId={activeId}
          mode={capture}
          forRecipe={captureForRecipe}
          seed={captureSeed}
          onClose={() => {
            setCapture(null)
            setCaptureForRecipe(false)
            setCaptureSeed(undefined)
          }}
        />
      )}

      {sheet !== null && (
        <ItemSheet
          listId={activeId}
          kindKey={activeList.kind}
          initial={sheet === 'new' ? null : sheet}
          catalogPrice={sheet !== 'new' ? priceMap.get(sheet.canonicalKey) : undefined}
          catalogFavorite={sheet !== 'new' ? favSet.has(sheet.canonicalKey) : false}
          onClose={() => setSheet(null)}
        />
      )}
        {sharing && (
          <SharePeople
            listId={sharing.id}
            listUid={sharing.uid}
            onMoved={(id, uid) => {
              setActiveId(id)
              setSharing((s) => s && { ...s, id, uid })
            }}
            listName={sharing.name}
            payload={sharing.payload}
            onClose={() => setSharing(null)}
            onToast={showToast}
          />
        )}
      </div>
    </>
  )
}

function ItemSheet({
  listId,
  kindKey,
  initial,
  catalogPrice,
  catalogFavorite,
  onClose,
}: {
  listId: number
  kindKey: List['kind']
  initial: Item | null
  catalogPrice?: number
  catalogFavorite?: boolean
  onClose: () => void
}) {
  const kind = KINDS[kindKey]
  const [name, setName] = useState(initial?.displayName ?? '')
  // Two text fields (#1073): the amount you need ("1½ cups") and the pack you
  // buy ("2 × 15 oz can"), kept apart so editing one never clobbers the other.
  // Text left as shown saves the stored fields unchanged (amountEdit, packEdit).
  const [amountStr, setAmountStr] = useState(initial ? amountField(initial) : '')
  const [buyStr, setBuyStr] = useState(initial ? formatBuy(initial) : '')
  const [section, setSection] = useState<Section>(initial?.section ?? 'other')
  // A new item's aisle follows its name (#1047: where you filed it before,
  // else the local table) until you pick one yourself.
  const [aislePicked, setAislePicked] = useState(false)
  const catalog = useLiveQuery(() => (initial || !kind.sections ? [] : db.catalog.toArray()), [])
  const aisles = useMemo(() => aisleIndex(catalog ?? []), [catalog])
  const [priceStr, setPriceStr] = useState(catalogPrice != null ? String(catalogPrice) : '')
  const [fav, setFav] = useState(Boolean(catalogFavorite))
  // Pantry only: never put this on a list from a recipe, and don't say so.
  const [alwaysHave, setAlways] = useState(initial?.alwaysHave === true)
  const [dueStr, setDueStr] = useState(initial?.dueAt != null ? toDateInput(initial.dueAt) : '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  // Two shapes, one control. `days` is a weekly pattern; `interval` is a
  // cadence with an anchor. Mutually exclusive, because something happening
  // "Tuesdays AND every third day" is not a schedule anyone means.
  const [schedMode, setSchedMode] = useState<'none' | 'week' | 'days'>(
    initial?.schedule ? (initial.schedule.every === 'week' ? 'week' : 'days') : 'none',
  )
  const [schedDays, setSchedDays] = useState<number[]>(
    initial?.schedule?.every === 'week' ? initial.schedule.days : [],
  )
  const [schedInterval, setSchedInterval] = useState(
    initial?.schedule?.every === 'days' ? String(initial.schedule.interval) : '2',
  )

  const editing = initial != null

  const need = kind.quantities ? amountEdit(initial, amountStr) : { quantity: undefined, unit: undefined }
  const typed = name.trim()
  const aisle: Section =
    initial || aislePicked || !kind.sections || !typed
      ? section
      : aisleFor(aisles, { displayName: typed, canonicalKey: canonicalize(typed), unit: need.unit })

  const toggleFav = async () => {
    if (!editing) return
    const next = !fav
    setFav(next)
    await setFavoriteByKey(
      initial!.canonicalKey,
      name.trim() || initial!.displayName,
      section,
      next,
      need.unit,
    )
  }

  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed) return
    // Amount and pack (grocery, pantry, packing, wishlist). Empty text clears them.
    const amounts = kind.quantities
      ? itemAmounts(initial, trimmed, amountStr, buyStr)
      : { quantity: undefined, unit: undefined, buyCount: undefined, sizeAmount: undefined, sizeUnit: undefined, packaging: undefined }
    const { quantity, unit: newUnit, ...buy } = amounts
    const dueAt = kind.due ? fromDateInput(dueStr) : undefined

    // A cadence is anchored to today when it is first chosen, so "every other
    // day" starts now rather than from an epoch nobody picked. Re-anchored only
    // when the SHAPE changes — editing the interval otherwise silently shifts
    // which days it lands on.
    let schedule: Schedule | undefined
    if (kind.schedule && schedMode === 'week' && schedDays.length) {
      schedule = { every: 'week', days: [...schedDays].sort((a, b) => a - b) }
    } else if (kind.schedule && schedMode === 'days') {
      const n = Math.max(1, Math.round(Number(schedInterval) || 1))
      const from =
        initial?.schedule?.every === 'days' ? initial.schedule.from : startOfDay(Date.now())
      schedule = { every: 'days', interval: n, from }
    }

    if (editing) {
      await db.items.update(initial!.id!, {
        displayName: trimmed,
        quantity,
        unit: newUnit,
        section,
        dueAt,
        notes: kind.due || kind.schedule ? notes.trim() || undefined : undefined,
        schedule: kind.schedule ? schedule : undefined,
        ...buy,
      })
      if (kind.prices) {
        const pp = priceStr.trim() ? Number(priceStr) : undefined
        await savePrice(
          initial!.canonicalKey,
          trimmed,
          section,
          Number.isFinite(pp as number) ? pp : undefined,
        )
      }
      await syncCatalogName(initial!.canonicalKey, trimmed, newUnit)
      // A new aisle is remembered for the next add of it, as Refine's is (#1047).
      if (kind.sections && section !== initial!.section) await setAisle(initial!.id!, initial!.canonicalKey, section)
      if (kindKey === 'pantry' && alwaysHave !== (initial!.alwaysHave === true)) {
        await setAlwaysHave(initial!.id!, alwaysHave)
      }
    } else {
      const id = await addItem({
        listId,
        displayName: trimmed,
        quantity,
        unit: newUnit,
        section: aisle,
        dueAt,
        notes: kind.due || kind.schedule ? notes.trim() || undefined : undefined,
        schedule: kind.schedule ? schedule : undefined,
        ...buy,
      })
      if (kindKey === 'pantry' && alwaysHave) await setAlwaysHave(id, true)
    }
    onClose()
  }

  const remove = async () => {
    if (editing) await db.items.delete(initial!.id!)
    onClose()
  }

  const addLabel = kind.due
    ? 'Add Task'
    : 'Add to ' + kind.primaryLabel.charAt(0).toUpperCase() + kind.primaryLabel.slice(1)

  return (
    <Sheet label="Item details" onClose={onClose}>
      <Field id="item-name" label={kind.due ? 'Task' : 'Item'}>
        {(p) => (
          <input
            {...p}
            className="field name-field"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && save()}
          />
        )}
      </Field>

      {editing && initial?.detail && (
        <p className="detail-note">
          <Icon name="tag" size={15} /> {initial.detail}
        </p>
      )}

      {kind.quantities && (
        <div className="qty-row even">
          <Field id="item-amount" label="Amount" hint="Example: 2 lb">
            {(p) => (
              <input {...p} className="field" value={amountStr} onChange={(e) => setAmountStr(e.target.value)} />
            )}
          </Field>
          {/* The pack to buy, usually set by Refine. The list row shows this
              when there is one, the amount when there isn't. */}
          <Field id="item-buy" label="What you buy" hint="Example: 2 × 15 oz can">
            {(p) => (
              <input {...p} className="field" value={buyStr} onChange={(e) => setBuyStr(e.target.value)} />
            )}
          </Field>
        </div>
      )}

      {kind.schedule && (
        <>
          <p className="form-label">How often?</p>
          <div className="seg-group" role="group" aria-label="How often">
            {(
              [
                ['none', 'Not Scheduled'],
                ['week', 'Certain Days'],
                ['days', 'Every So Often'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                className={schedMode === m ? 'seg-btn on' : 'seg-btn'}
                aria-pressed={schedMode === m}
                onClick={() => setSchedMode(m)}
              >
                {label}
              </button>
            ))}
          </div>

          {schedMode === 'week' && (
            <div className="day-picker" role="group" aria-label="Days of the week">
              {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => {
                const on = schedDays.includes(i)
                return (
                  <button
                    key={i}
                    type="button"
                    className={on ? 'day-opt on' : 'day-opt'}
                    aria-pressed={on}
                    // The visible letter is ambiguous (two Ts, two Ss), so the
                    // accessible name has to be the whole word.
                    aria-label={
                      ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i]
                    }
                    onClick={() =>
                      setSchedDays((prev) =>
                        prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i],
                      )
                    }
                  >
                    {d}
                  </button>
                )
              })}
            </div>
          )}

          {schedMode === 'days' && (
            <div className="every-row">
              <span>Every</span>
              <input
                className="field every-input"
                type="number"
                min="1"
                inputMode="numeric"
                value={schedInterval}
                onChange={(e) => setSchedInterval(e.target.value)}
                aria-label="Number of days between"
              />
              <span>{Number(schedInterval) === 1 ? 'day' : 'days'}</span>
            </div>
          )}

          <Field id="item-notes" label="Notes" className="notes-wrap">
            {(p) => (
              <textarea
                {...p}
                className="field textarea notes-field"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
              />
            )}
          </Field>
        </>
      )}

      {kind.due && (
        <>
          <div className="due-row">
            <Field id="item-due" label="Due date">
              {(p) => (
                <input
                  {...p}
                  className="field"
                  type="date"
                  value={dueStr}
                  onChange={(e) => setDueStr(e.target.value)}
                />
              )}
            </Field>
            {dueStr && (
              <button className="ghost" onClick={() => setDueStr('')}>
                Clear
              </button>
            )}
          </div>
          <Field id="item-notes" label="Notes" className="notes-wrap">
            {(p) => (
              <textarea
                {...p}
                className="field textarea notes-field"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            )}
          </Field>
        </>
      )}

      {/* One aisle control in place of 14 chips (#1073), the same select the
          recipe editor uses. */}
      {(kind.sections || (editing && kind.prices)) && (
        <div className="qty-row even">
          {kind.sections && (
            <Field id="item-aisle" label="Aisle">
              {(p) => (
                <select
                  {...p}
                  className="field"
                  value={aisle}
                  onChange={(e) => {
                    setSection(e.target.value as Section)
                    setAislePicked(true)
                  }}
                >
                  {SECTIONS.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          {editing && kind.prices && (
            <Field id="item-price" label="Price" hint="Example: 3.49, for one package">
              {(p) => (
                <input
                  {...p}
                  className="field"
                  inputMode="decimal"
                  value={priceStr}
                  onChange={(e) => setPriceStr(e.target.value)}
                />
              )}
            </Field>
          )}
        </div>
      )}

      {kindKey === 'pantry' && (
        <>
          <label className="row-toggle">
            <input
              type="checkbox"
              checked={alwaysHave}
              onChange={(e) => setAlways(e.target.checked)}
            />
            <span>Always on hand</span>
          </label>
          <p className="group-hint">
            Recipes never add this to a grocery list or mention skipping it. Use it for
            salt, oil, and pepper.
          </p>
        </>
      )}

      <button className="primary" onClick={save}>
        {editing ? 'Save' : addLabel}
      </button>

      {editing && (
        <>
          {/* Favorites feed Quick Add, which tasks and a meal plan don't have. */}
          {kind.kind !== 'tasks' && !kind.fromRecipes && (
            <button
              className={fav ? 'ghost fav-btn on' : 'ghost fav-btn'}
              onClick={toggleFav}
              style={{ marginTop: 10 }}
            >
              <Icon name="star" size={17} />
              {fav ? 'Remove From Favorites' : 'Add to Favorites'}
            </button>
          )}
          <div className="edit-actions">
            <button className="ghost danger" onClick={remove}>
              Delete
            </button>
          </div>
        </>
      )}
    </Sheet>
  )
}
