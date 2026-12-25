import type { LocalHarnessId } from '../src/brain/aiProviderTypes'
import type { listCliModels, runCliSetup } from './cliSetupProcess'
import { assertCliSetupRequest, type CliModel, type CliSetupAction, type CliSetupResult } from './cliSetupBridgeContract'
import { isTrustedAppUrl, type RendererBridgeEvent, type RendererBridgeWebContents } from './security'
import { hasProfileReviewPolicyMarker } from '../src/shared/profileReviewPolicy'

type Pending = {
  action: CliSetupAction
  controller: AbortController
  result: Promise<CliSetupResult>
}
export type InstalledCliSetupMainSession = Readonly<{
  route(event: RendererBridgeEvent, args: readonly unknown[]): Promise<CliSetupResult | readonly CliModel[]>
  close(): void
}>

export function createInstalledCliSetupMainSession({ target, run, models, confirmInstall }: {
  target: RendererBridgeWebContents
  run: typeof runCliSetup
  models: typeof listCliModels
  confirmInstall: (provider: LocalHarnessId) => Promise<boolean>
}): InstalledCliSetupMainSession {
  const pending = new Map<LocalHarnessId, Pending>()
  const listing = new Map<LocalHarnessId, Promise<readonly CliModel[]>>()
  const shutdown = new AbortController()
  let closed = false

  async function perform(
    provider: LocalHarnessId, action: CliSetupAction, signal: AbortSignal,
  ): Promise<CliSetupResult> {
    const before = await run(provider, 'status', signal)
    if (signal.aborted) return 'cancelled'
    if (action === 'status' || before === 'ready') return before
    if (action === 'install') {
      if (before !== 'missing') return before
      if (!await confirmInstall(provider) || signal.aborted) return 'cancelled'
    } else if (before !== 'signed-out') return before

    const result = await run(provider, action, signal)
    if (signal.aborted) return 'cancelled'
    if (result !== 'installed' && result !== 'ready') return result
    const after = await run(provider, 'status', signal)
    return result === 'installed' && after === 'missing' ? 'installed' : after
  }

  return Object.freeze({
    async route(event, args) {
      if (closed || event.sender !== target || !event.senderFrame || event.senderFrame !== target.mainFrame
        || !isTrustedAppUrl(event.senderFrame.url) || hasProfileReviewPolicyMarker(event.senderFrame.url)
        || args.length !== 1) throw new Error('AI setup request denied')
      const { provider, operation } = assertCliSetupRequest(args[0])
      if (operation === 'models') {
        const current = listing.get(provider)
        if (current) return current
        const result = models(provider, shutdown.signal).catch(() => []).finally(() => listing.delete(provider))
        listing.set(provider, result)
        return result
      }
      const active = pending.get(provider)
      if (operation === 'cancel') {
        active?.controller.abort()
        return 'cancelled'
      }
      if (active) return active.action === operation || operation === 'status' ? active.result : 'failed'
      const controller = new AbortController()
      const result = perform(provider, operation, controller.signal)
        .then((result) => controller.signal.aborted ? 'cancelled' as const : result)
        .catch(() => controller.signal.aborted ? 'cancelled' as const : 'failed' as const)
        .finally(() => pending.delete(provider))
      pending.set(provider, { controller, action: operation, result })
      return result
    },
    close() {
      closed = true
      shutdown.abort()
      for (const entry of pending.values()) entry.controller.abort()
    },
  })
}
