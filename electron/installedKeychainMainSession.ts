import {
  failedKeychainBridgeResponse,
  successKeychainBridgeResponse,
  type KeychainBridgeResponse,
  type KeychainCredentialName,
} from './keychainBridgeContract'
import type { LocalCredentialStore } from './localCredentialStore'
import {
  assertTrustedKeychainBridgeRequest,
  type RendererBridgeEvent,
  type RendererBridgeWebContents,
} from './security'

export type InstalledKeychainMainSession = Readonly<{
  route(
    event: RendererBridgeEvent,
    args: readonly unknown[],
  ): Promise<KeychainBridgeResponse>
}>

export type KeychainCredentialStores = Readonly<
  Record<KeychainCredentialName, LocalCredentialStore>
>

export function createInstalledKeychainMainSession({
  store,
  stores,
  target,
}: Readonly<{
  store: LocalCredentialStore
  stores: Omit<KeychainCredentialStores, 'openrouter'>
  target: RendererBridgeWebContents
}>): InstalledKeychainMainSession {
  const storeFor = (credential: KeychainCredentialName): LocalCredentialStore => {
    return credential === 'openrouter' ? store : stores[credential]
  }

  return Object.freeze({
    async route(event, args) {
      const request = assertTrustedKeychainBridgeRequest(event, target, args)
      try {
        switch (request.operation) {
          case 'get': {
            const reading = await storeFor(request.payload.credential).read()
            if (reading.state === 'locked') return failedKeychainBridgeResponse(request, 'locked')
            return successKeychainBridgeResponse(
              request,
              Object.freeze({ apiKey: reading.state === 'present' ? reading.apiKey : '' }),
            )
          }
          case 'set':
            await storeFor(request.payload.credential).set(request.payload.apiKey)
            return successKeychainBridgeResponse(request, Object.freeze({ stored: true }))
          case 'clear':
            await storeFor(request.payload.credential).clear()
            return successKeychainBridgeResponse(request, Object.freeze({ cleared: true }))
          case 'migrate-legacy':
            return successKeychainBridgeResponse(
              request,
              await store.migrateLegacy(request.payload.apiKey),
            )
          default:
            return assertNever(request)
        }
      } catch {
        return failedKeychainBridgeResponse(request)
      }
    },
  })
}

function assertNever(value: never): never {
  throw new Error(`Unhandled Keychain request: ${String(value)}`)
}
