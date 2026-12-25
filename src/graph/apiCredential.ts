import type { InstalledKeychainBridge } from '../../electron/keychainBridgeContract'
import { DEVICE_SETTINGS_STORAGE_KEY } from '../ui/theme'

type CredentialMigrationStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type CredentialReading = Readonly<{ apiKey: string; locked: boolean }>

export async function loadApiCredential({
  bridge,
  storage,
}: Readonly<{
  bridge?: InstalledKeychainBridge
  storage: CredentialMigrationStorage
}>): Promise<CredentialReading> {
  const legacy = readLegacyApiKeyBestEffort(storage)
  if (legacy.available) {
    if (bridge && legacy.apiKey) {
      const migration = await bridge.migrateLegacy(legacy.apiKey)
      if (migration.ok) scrubLegacyApiKeyBestEffort(storage)
    } else {
      scrubLegacyApiKeyBestEffort(storage)
    }
  }

  if (!bridge) return Object.freeze({ apiKey: legacy.apiKey, locked: false })
  const localCredential = await bridge.get()
  if (localCredential.ok) {
    return Object.freeze({ apiKey: localCredential.value.apiKey, locked: false })
  }
  return Object.freeze({ apiKey: '', locked: localCredential.code === 'locked' })
}

export async function loadLinkupCredential({
  bridge,
}: Readonly<{
  bridge?: InstalledKeychainBridge
}>): Promise<CredentialReading> {
  if (!bridge) return Object.freeze({ apiKey: '', locked: false })
  try {
    const stored = await bridge.get('linkup')
    if (stored.ok) return Object.freeze({ apiKey: stored.value.apiKey, locked: false })
    return Object.freeze({ apiKey: '', locked: stored.code === 'locked' })
  } catch {
    return Object.freeze({ apiKey: '', locked: true })
  }
}

export function isInstalledKeychainBridge(candidate: unknown): candidate is InstalledKeychainBridge {
  if (!candidate || typeof candidate !== 'object') return false
  return ['get', 'set', 'clear', 'migrateLegacy'].every(
    (operation) => typeof Reflect.get(candidate, operation) === 'function',
  )
}

function readLegacyApiKey(storage: CredentialMigrationStorage): string {
  const saved = readSettings(storage)
  const apiKey = saved?.apiKey
  return typeof apiKey === 'string' ? apiKey.trim() : ''
}

function readLegacyApiKeyBestEffort(storage: CredentialMigrationStorage): Readonly<{
  available: boolean
  apiKey: string
}> {
  try {
    return Object.freeze({ available: true, apiKey: readLegacyApiKey(storage) })
  } catch {
    return Object.freeze({ available: false, apiKey: '' })
  }
}

function scrubLegacyApiKey(storage: CredentialMigrationStorage): void {
  const saved = readSettings(storage)
  if (!saved || !Object.prototype.hasOwnProperty.call(saved, 'apiKey')) return
  const { apiKey: _discarded, ...remaining } = saved
  if (Object.keys(remaining).length === 0) {
    storage.removeItem(DEVICE_SETTINGS_STORAGE_KEY)
    return
  }
  storage.setItem(DEVICE_SETTINGS_STORAGE_KEY, JSON.stringify(remaining))
}

function scrubLegacyApiKeyBestEffort(storage: CredentialMigrationStorage): void {
  try {
    scrubLegacyApiKey(storage)
  } catch {
    return
  }
}

function readSettings(storage: CredentialMigrationStorage): Record<string, unknown> | undefined {
  const raw = storage.getItem(DEVICE_SETTINGS_STORAGE_KEY)
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    return isPlainRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
