import { Effect } from 'effect'
import type { LocalHarnessId } from '../src/brain/aiProviderTypes'
import type { listCliModels, runCliSetup } from './cliSetupProcess'
import { assertCliSetupRequest, CLI_SETUP_STOPPING_CHANNEL, type CliModel, type CliSetupAction, type CliSetupResult } from './cliSetupBridgeContract'
import { isTrustedAppUrl, type RendererBridgeEvent, type RendererBridgeWebContents } from './security'
import { hasProfileReviewPolicyMarker } from '../src/shared/profileReviewPolicy'

const SHUTDOWN_LIMIT_MS = 3_000

type Pending = {
  action: CliSetupAction
  controller: AbortController
  result: Promise<CliSetupResult>
}

const answerAfterStop = (result: CliSetupResult, signal: AbortSignal): CliSetupResult => (
  signal.aborted && result !== 'still-running' ? 'cancelled' : result
)

export type InstalledCliSetupMainSession = Readonly<{
  route(event: RendererBridgeEvent, args: readonly unknown[]): Promise<CliSetupResult | readonly CliModel[]>
  close(): Promise<void>
}>

export function createInstalledCliSetupMainSession({ target, run, models, confirm }: {
  target: RendererBridgeWebContents & { send(channel: string, provider: LocalHarnessId): void }
  run: typeof runCliSetup
  models: typeof listCliModels
  confirm: (provider: LocalHarnessId, action: 'install' | 'update') => Promise<boolean>
}): InstalledCliSetupMainSession {
  const pending = new Map<LocalHarnessId, Pending>()
  const listing = new Map<LocalHarnessId, Promise<readonly CliModel[]>>()
  const tools = new Set<Promise<unknown>>()
  const shutdown = new AbortController()
  let closed = false
  let closing: Promise<void> | undefined

  function reportStopping(provider: LocalHarnessId) {
    try { target.send(CLI_SETUP_STOPPING_CHANNEL, provider) } catch { }
  }

  function track<T>(tool: Promise<T>): Promise<T> {
    tools.add(tool)
    return tool
  }

  function readModels(provider: LocalHarnessId): Promise<readonly CliModel[]> {
    const current = listing.get(provider)
    if (current) return current
    const result: Promise<readonly CliModel[]> = track(models(provider, shutdown.signal)).catch(() => []).finally(() => {
      if (listing.get(provider) === result) listing.delete(provider)
    })
    listing.set(provider, result)
    return result
  }

  async function perform(
    provider: LocalHarnessId, action: CliSetupAction, signal: AbortSignal,
  ): Promise<CliSetupResult> {
    if (action === 'update') {
      if (!await confirm(provider, action) || signal.aborted) return 'cancelled'
      const updated = await track(run(provider, action, signal, () => reportStopping(provider)))
      listing.delete(provider)
      return answerAfterStop(updated, signal)
    }
    const before = await track(run(provider, 'status', signal))
    if (signal.aborted || action === 'status' || before === 'ready') return answerAfterStop(before, signal)
    if (action === 'install') {
      if (before !== 'missing') return before
      if (!await confirm(provider, action) || signal.aborted) return 'cancelled'
    } else if (before !== 'signed-out') return before

    const result = await track(run(provider, action, signal, () => reportStopping(provider)))
    if (signal.aborted || (result !== 'installed' && result !== 'ready')) return answerAfterStop(result, signal)
    const after = await track(run(provider, 'status', signal))
    return result === 'installed' && after === 'missing' ? 'installed' : after
  }

  return Object.freeze({
    async route(event, args) {
      if (closed || event.sender !== target || !event.senderFrame || event.senderFrame !== target.mainFrame
        || !isTrustedAppUrl(event.senderFrame.url) || hasProfileReviewPolicyMarker(event.senderFrame.url)
        || args.length !== 1) throw new Error('AI setup request denied')
      const { provider, operation } = assertCliSetupRequest(args[0])
      const active = pending.get(provider)
      if (operation === 'models') {
        return active?.action === 'update'
          ? active.result.then(() => closed ? [] : readModels(provider))
          : readModels(provider)
      }
      if (operation === 'cancel') {
        active?.controller.abort()
        return 'cancelled'
      }
      if (active?.action === 'update' && operation === 'status') {
        return track(run(provider, 'status', shutdown.signal)).catch(() => 'failed' as const)
      }
      if (active) return active.action === operation || operation === 'status' ? active.result : 'failed'
      const controller = new AbortController()
      const result = perform(provider, operation, controller.signal)
        .then((result) => answerAfterStop(result, controller.signal))
        .catch(() => controller.signal.aborted ? 'cancelled' as const : 'failed' as const)
        .finally(() => pending.delete(provider))
      pending.set(provider, { controller, action: operation, result })
      return result
    },
    close() {
      closed = true
      shutdown.abort()
      for (const entry of pending.values()) entry.controller.abort()
      closing ??= Effect.runPromise(Effect.promise(() => Promise.allSettled(tools)).pipe(
        Effect.timeoutOption(SHUTDOWN_LIMIT_MS), Effect.asVoid,
      ))
      return closing
    },
  })
}
