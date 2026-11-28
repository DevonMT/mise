import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { readAllWithTimeout } from './db'
import { estimateStorePrices, priceableKeys } from './catalog'
import { downloadBackup, importAll } from './backup'
import { Icon } from './Icon'
import { EDITION, useAiEnabled } from './edition'
import { readSetting } from './prefs'
import { setUnits, useUnits } from './units'
import { UNIT_SYSTEMS } from './measures'
import { LearnedSizes } from './LearnedSizesSection'
import {
  lastSyncedAt, setSyncEnabled, sync, syncAvailable, syncEnabled,
  type Availability,
} from './sync'
import { describeSync } from './syncText'

export function SettingsView() {
  const aiOn = useAiEnabled()
  // What a re-price would actually send: distinct items on your grocery lists,
  // not the whole history. Live so the count is honest before you tap.
  const priceCount =
    useLiveQuery(async () => (await priceableKeys()).size, []) ?? 0
  // Read-only here: the store and area are picked in Refine, where their effect
  // shows. Settings only says what pricing will use.
  const units = useUnits()
  const store = (readSetting('mise.store') ?? '').trim()
  const area = (readSetting('mise.area') ?? '').trim()

  // Sync. Undefined until the health check answers, so the section can say
  // "checking" instead of flickering through "not available".
  const [canSync, setCanSync] = useState<Availability | undefined>(undefined)
  const [syncOn, setSyncOn] = useState(syncEnabled)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncMsg, setSyncMsg] = useState('')
  const [syncedAt, setSyncedAt] = useState<number | null>(lastSyncedAt)
  const [busy, setBusy] = useState(false)
  const [priceMsg, setPriceMsg] = useState('')

  // "What's actually stored" readout — the no-console way to see whether data
  // is present. Loaded explicitly (not useLiveQuery) so a read error is shown
  // instead of a silent blank.
  type Counts = {
    items: number
    recipes: number
    catalog: number
    lists: { name: string; n: number }[]
  }
  const [dataCounts, setDataCounts] = useState<Counts | null>(null)
  const [dataErr, setDataErr] = useState('')
  const loadCounts = async () => {
    try {
      const { items, recipes, lists, catalog } = await readAllWithTimeout()
      setDataCounts({
        items: items.length,
        recipes,
        catalog,
        lists: lists.map((l) => ({
          name: l.name,
          n: items.filter((i) => i.listId === l.id).length,
        })),
      })
      setDataErr('')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setDataErr(
        msg === 'STORAGE_BLOCKED'
          ? // copy-ok: hedge a blocked database open gives no reason, so Mise is inferring
            'Mise is probably open in another tab or in the installed app. Close every other copy, then reload this page. Nothing was deleted.'
          : `Mise couldn’t read your lists on this device. ${msg}`,
      )
    }
  }
  useEffect(() => {
    loadCounts()
  }, [])
  const [dataMsg, setDataMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let alive = true
    void syncAvailable().then((ok) => alive && setCanSync(ok))
    return () => {
      alive = false
    }
  }, [])

  const runSync = async () => {
    setSyncBusy(true)
    setSyncMsg('')
    try {
      const r = await sync()
      setSyncMsg(describeSync(r))
      setSyncedAt(lastSyncedAt())
    } finally {
      setSyncBusy(false)
    }
  }

  const onToggleSync = async (on: boolean) => {
    setSyncEnabled(on)
    setSyncOn(on)
    setSyncMsg('')
    // Sync immediately on turning it on: the first thing anyone wants to know
    // is whether their list actually made it, and waiting for the next app
    // open to find out is the worst possible time to learn it did not.
    if (on) await runSync()
  }

  const onExport = async () => {
    try {
      await downloadBackup()
      setDataMsg('Backup saved to your downloads.')
    } catch (e) {
      setDataMsg(e instanceof Error ? e.message : String(e))
    }
  }
  const onPickBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const n = await importAll(await file.text())
      setDataMsg(`Restored ${n.items} items, ${n.recipes} recipes, and ${n.lists} lists.`)
      await loadCounts()
    } catch (err) {
      setDataMsg(err instanceof Error ? err.message : String(err))
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const estimate = async (mode: 'missing' | 'all') => {
    setBusy(true)
    setPriceMsg('Estimating…')
    try {
      const n = await estimateStorePrices(store, mode, area)
      setPriceMsg(
        n
          ? `Priced ${n} item${n === 1 ? '' : 's'} for ${store || 'a typical store'}.`
          : 'Nothing to price.',
      )
    } catch (e) {
      setPriceMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="view">

      <section className="settings-group">
        <h3 className="group-title">Units</h3>
        <div className="seg-group" role="group" aria-label="Units">
          {UNIT_SYSTEMS.map((u) => (
            <button
              key={u.id}
              type="button"
              className={units === u.id ? 'seg-btn on' : 'seg-btn'}
              aria-pressed={units === u.id}
              onClick={() => void setUnits(u.id)}
            >
              {u.label}
            </button>
          ))}
        </div>
        <p className="group-hint">
          {UNIT_SYSTEMS.find((u) => u.id === units)?.hint} Saved recipes don’t change. Tap an underlined
          amount in a recipe to see it in other units.
        </p>
      </section>

      <section className="settings-group">
        <h3 className="group-title">Your Data &amp; Backup</h3>
        {dataErr ? (
          <p className="err-text">{dataErr}</p>
        ) : dataCounts ? (
          <>
            <div className="data-readout">
              <span className="data-stat">
                <b>{dataCounts.items}</b> items
              </span>
              <span className="data-stat">
                <b>{dataCounts.recipes}</b> recipes
              </span>
              <span className="data-stat">
                <b>{dataCounts.lists.length}</b> lists
              </span>
            </div>
            {dataCounts.lists.length > 0 && (
              <p className="group-hint" style={{ marginTop: 8 }}>
                {dataCounts.lists.map((l) => `${l.name}: ${l.n}`).join(' · ')}
              </p>
            )}
          </>
        ) : (
          <p className="group-hint">Counting your lists…</p>
        )}
        <p className="group-hint">
          {syncOn
            ? 'Your account keeps a copy, and so does this device. A backup file is a copy only you hold.'
            : 'Everything is on this device only, so keep a backup file in case the browser clears it.'}
        </p>
        <div className="two-btn">
          <button className="ghost" onClick={onExport}>
            <Icon name="save" size={18} /> Back Up to a File
          </button>
          <button className="ghost" onClick={() => fileRef.current?.click()}>
            <Icon name="folder" size={18} /> Restore From a File
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={onPickBackup}
        />
        {dataMsg && <p className="group-hint">{dataMsg}</p>}
      </section>

      {/*
        Gated on the BUILD, not on the AI tier. Lite syncs too — it is the same
        lists, and holding someone's only copy hostage to a capability tier
        would be indefensible.

        It was briefly gated on `aiOn`, which used to be a build constant and is
        now the runtime tier. That tier starts at lite and is learned FROM the
        server, so the control for turning sync on was hidden until sync had
        already run: a switch you could not reach without having already flipped
        it.
      */}
      {EDITION === 'personal' && (
        <section className="settings-group">
          <h3 className="group-title">Sync Across Devices</h3>
          {canSync === undefined ? (
            <p className="group-hint">Checking…</p>
          ) : canSync === 'ok' ? (
            <>
              <label className="row-toggle">
                <input
                  type="checkbox"
                  checked={syncOn}
                  disabled={syncBusy}
                  onChange={(e) => void onToggleSync(e.target.checked)}
                />
                <span>Sync this device with your account</span>
              </label>
              <p className="group-hint">
                Your lists and recipes show up on every device signed in to this account.
                The latest change to an item wins, and a delete on one device deletes it
                everywhere. Mise works offline and syncs when you’re back online.
              </p>
              {syncOn && (
                <>
                  <div className="two-btn">
                    <button className="ghost" disabled={syncBusy} onClick={() => void runSync()}>
                      <Icon name="save" size={18} /> {syncBusy ? 'Syncing…' : 'Sync Now'}
                    </button>
                  </div>
                  <p className="group-hint">
                    {syncedAt
                      ? `Last synced ${new Date(syncedAt).toLocaleString()}.`
                      : 'Not synced yet.'}
                  </p>
                </>
              )}
              {syncMsg && <p className="group-hint">{syncMsg}</p>}
            </>
          ) : canSync === 'signin' ? (
            <p className="group-hint">
              You’re signed out.{' '}
              <a href={`https://id.devondoes.dev/?next=${encodeURIComponent(location.origin + '/')}`}>
                Sign In
              </a>{' '}
              to sync. Your lists are still on this device.
            </p>
          ) : (
            <p className="group-hint">
              Sync works only at <a href="https://mise.devondoes.dev">mise.devondoes.dev</a>.
              This copy keeps everything on this device. To move your lists there, use Back
              Up to a File above.
            </p>
          )}
        </section>
      )}

      {aiOn && (
        <section className="settings-group">
          <h3 className="group-title">Store Prices</h3>
          <p className="group-hint">
            Estimated prices for the {priceCount} item{priceCount === 1 ? '' : 's'} on your grocery
            lists. Mise never changes a price you set.
          </p>
          <p className="group-hint">
            <b>Your store:</b> {store || 'a typical store'}
            {area ? ` · ${area}` : ''}. Change it with Refine Prices &amp; Sizes in a grocery
            list’s menu.
          </p>
          <div className="two-btn">
            <button className="ghost" onClick={() => estimate('missing')} disabled={busy || !priceCount}>
              Price New Items
            </button>
            <button className="ghost" onClick={() => estimate('all')} disabled={busy || !priceCount}>
              Re-Price {priceCount || 'All'}
            </button>
          </div>
          {priceMsg && (
            <p className="group-hint">
              {busy ? '… ' : ''}
              {priceMsg}
            </p>
          )}
        </section>
      )}

      <LearnedSizes />

      <p className="endpoint-note">Build {__BUILD__}</p>
    </div>
  )
}
