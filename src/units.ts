import { useEffect, useState } from 'react'
import { readSetting, setSetting, SETTINGS_EVENT } from './prefs'
import type { UnitSystem } from './measures'

/**
 * The Units setting (#1061): how every recipe's amounts read, As Written, US
 * or Metric. Display only: a stored recipe never changes. Synced, like the
 * store: you pick it once.
 */

const UNITS_EVENT = 'mise:units'

export function readUnits(): UnitSystem {
  const v = readSetting('mise.units')
  return v === 'us' || v === 'metric' ? v : 'written'
}

export async function setUnits(u: UnitSystem): Promise<void> {
  await setSetting('mise.units', u)
  window.dispatchEvent(new Event(UNITS_EVENT))
}

/** The current setting, re-read when it changes here, in another tab, or by sync. */
export function useUnits(): UnitSystem {
  const [units, setState] = useState<UnitSystem>(readUnits)
  useEffect(() => {
    const refresh = () => setState(readUnits())
    window.addEventListener(UNITS_EVENT, refresh)
    window.addEventListener(SETTINGS_EVENT, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(UNITS_EVENT, refresh)
      window.removeEventListener(SETTINGS_EVENT, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [])
  return units
}
