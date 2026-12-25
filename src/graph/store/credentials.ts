import type { InstalledKeychainBridge } from '../../../electron/keychainBridgeContract'
import { isProfileReviewExecution } from '../../shared/profileReviewPolicy'
import type { ProfileRendererPersistenceSelection } from '../profileRendererPersistence'
import {
  isInstalledKeychainBridge,
  loadApiCredential,
  loadLinkupCredential,
} from '../apiCredential'
import type { SetGraph, GetGraph } from './types'
import { shared } from './sharedState'
import { hasLinkupKey } from './aiSettings'
import { currentPersistenceKind } from './profileSession'

export function configureGraphApiCredential(
  persistenceKind: ProfileRendererPersistenceSelection['kind'],
  candidateBridge: unknown,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): Promise<void> {
  if (shared.apiCredentialLoad) throw new Error('Graph API credential has already been configured')
  const bridge = persistenceKind === 'packaged-profile'
    ? requireInstalledKeychainBridge(candidateBridge)
    : undefined
  shared.configuredApiCredentialBridge = bridge
  if (bridge) shared.useGraph.setState({ apiKeyLocked: true, linkupKeyLocked: true })
  shared.apiCredentialLoad = (async () => {
    const openrouter = await loadApiCredential({ bridge, storage })
    const linkup = await loadLinkupCredential({ bridge })
    const apiKey = openrouter.apiKey
    const linkupKey = linkup.apiKey
    shared.useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey, linkupKey },
      linkupKeyPresent: hasLinkupKey({ linkupKey }),
      apiKeyLocked: openrouter.locked && !apiKey,
      linkupKeyLocked: linkup.locked && !linkupKey,
    }))
  })()
  return shared.apiCredentialLoad
}

function requireInstalledKeychainBridge(candidate: unknown): InstalledKeychainBridge {
  if (!isInstalledKeychainBridge(candidate)) {
    throw new Error('Installed Keychain bridge is unavailable')
  }
  return candidate
}

export type CredentialActions = {
  setApiKey: (key: string) => Promise<void>
  setLinkupKey: (key: string) => Promise<void>
}

export function createCredentialActions(
  set: SetGraph,
  get: GetGraph,
): CredentialActions {
  return {
    setApiKey: async (apiKey) => {
      if (isProfileReviewExecution()) {
        throw new Error('Development Profile review credential is read-only')
      }
      if (currentPersistenceKind() === 'packaged-profile') {
        const bridge = shared.configuredApiCredentialBridge
        if (!bridge) throw new Error('Installed Keychain bridge is unavailable')
        await shared.apiCredentialLoad
        const result = apiKey ? await bridge.set(apiKey) : await bridge.clear()
        if (!result.ok) throw new Error('Local credential storage is unavailable')
      }
      set({ settings: { ...get().settings, apiKey }, apiKeyLocked: false })
    },
    setLinkupKey: async (linkupKey) => {
      if (isProfileReviewExecution()) {
        throw new Error('Development Profile review credential is read-only')
      }
      if (currentPersistenceKind() === 'packaged-profile') {
        const bridge = shared.configuredApiCredentialBridge
        if (!bridge) throw new Error('Installed Keychain bridge is unavailable')
        await shared.apiCredentialLoad
        const result = linkupKey
          ? await bridge.set(linkupKey, 'linkup')
          : await bridge.clear('linkup')
        if (!result.ok) throw new Error('Local credential storage is unavailable')
      }
      set({
        settings: { ...get().settings, linkupKey },
        linkupKeyPresent: hasLinkupKey({ linkupKey }),
        linkupKeyLocked: false,
      })
    },
  }
}
