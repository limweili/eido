import { useSyncExternalStore } from 'react'
import { DEVICE_SETTINGS_STORAGE_KEY } from './theme'

export const OPENROUTER_WEB_SEARCH_REMINDER_FIELD =
  'openRouterWebSearchReminderDismissed'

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

export function loadOpenRouterWebSearchReminderDismissed(
  storage: DeviceSettingsStorage | null = browserStorage(),
): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(DEVICE_SETTINGS_STORAGE_KEY)
    if (!raw) return false
    const saved = JSON.parse(raw) as Record<string, unknown>
    return saved[OPENROUTER_WEB_SEARCH_REMINDER_FIELD] === true
  } catch {
    return false
  }
}

export function saveOpenRouterWebSearchReminderDismissed(
  dismissed: boolean,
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
      JSON.stringify({ ...saved, [OPENROUTER_WEB_SEARCH_REMINDER_FIELD]: dismissed }),
    )
    return true
  } catch {
    return false
  }
}

function subscribeOpenRouterWebSearchReminder(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setOpenRouterWebSearchReminderDismissed(dismissed: boolean): boolean {
  if (!saveOpenRouterWebSearchReminderDismissed(dismissed)) return false
  for (const listener of listeners) listener()
  return true
}

const getDefaultDismissed = () => false

export function useOpenRouterWebSearchReminderDismissed(): boolean {
  return useSyncExternalStore(
    subscribeOpenRouterWebSearchReminder,
    loadOpenRouterWebSearchReminderDismissed,
    getDefaultDismissed,
  )
}
