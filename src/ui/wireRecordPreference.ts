import { useSyncExternalStore } from 'react'
import { setWireRecording } from '../shared/wireRecord'
import { DEVICE_SETTINGS_STORAGE_KEY } from './theme'

export const WIRE_RECORD_SETTINGS_FIELD = 'wireRecord'

type DeviceSettingsStorage = Pick<Storage, 'getItem' | 'setItem'>

const listeners = new Set<() => void>()

function browserStorage(): DeviceSettingsStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function loadWireRecordPreference(
  storage: DeviceSettingsStorage | null = browserStorage(),
): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(DEVICE_SETTINGS_STORAGE_KEY)
    if (!raw) return false
    const saved = JSON.parse(raw) as Record<string, unknown>
    return saved[WIRE_RECORD_SETTINGS_FIELD] === true
  } catch {
    return false
  }
}

export function saveWireRecordPreference(
  enabled: boolean,
  storage: DeviceSettingsStorage | null = browserStorage(),
): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(DEVICE_SETTINGS_STORAGE_KEY)
    let saved: Record<string, unknown> = {}
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          saved = parsed as Record<string, unknown>
        }
      } catch {
      }
    }
    storage.setItem(
      DEVICE_SETTINGS_STORAGE_KEY,
      JSON.stringify({ ...saved, [WIRE_RECORD_SETTINGS_FIELD]: enabled }),
    )
    return true
  } catch {
    return false
  }
}

function subscribeWireRecordPreference(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setWireRecordEnabled(enabled: boolean): boolean {
  if (!saveWireRecordPreference(enabled)) return false
  setWireRecording(enabled)
  for (const listener of listeners) listener()
  return true
}

const getDisabledPreference = () => false

export function useWireRecordEnabled(): boolean {
  return useSyncExternalStore(
    subscribeWireRecordPreference,
    loadWireRecordPreference,
    getDisabledPreference,
  )
}
