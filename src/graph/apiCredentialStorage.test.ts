import { describe, expect, it, vi } from 'vitest'
import type { InstalledKeychainBridge } from '../../electron/keychainBridgeContract'
import { loadApiCredential } from './apiCredential'

const refuse = () => { throw new Error('storage is blocked') }

function bridge(): InstalledKeychainBridge {
  return {
    get: vi.fn(async () => ({ ok: true, value: { apiKey: 'synthetic-saved' } })),
    set: vi.fn(),
    clear: vi.fn(),
    migrateLegacy: vi.fn(async () => ({ ok: true, value: { migrated: true } })),
  } as unknown as InstalledKeychainBridge
}

describe('blocked browser settings', () => {
  it('still reads the saved key when old settings cannot be read', async () => {
    const installed = bridge()
    await expect(loadApiCredential({
      bridge: installed,
      storage: { getItem: refuse, setItem: refuse, removeItem: refuse },
    })).resolves.toEqual({ apiKey: 'synthetic-saved', locked: false })
    expect(installed.migrateLegacy).not.toHaveBeenCalled()
  })

  it('still reads the saved key when the old key cannot be removed', async () => {
    const installed = bridge()
    await expect(loadApiCredential({
      bridge: installed,
      storage: {
        getItem: () => JSON.stringify({ apiKey: 'synthetic-old' }),
        setItem: refuse,
        removeItem: refuse,
      },
    })).resolves.toEqual({ apiKey: 'synthetic-saved', locked: false })
    expect(installed.migrateLegacy).toHaveBeenCalledWith('synthetic-old')
  })
})
