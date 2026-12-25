import { Data, Effect, Fiber } from 'effect'
import { callsFailingAs, runRejectingUntagged } from '../src/shared/promiseBoundary'

export type InstalledProfileLiveGateway = Readonly<{
  close(): Promise<void>
  terminate(): Promise<void>
}>

export type InstalledProfileLiveGatewayLifecycle = Readonly<{
  start(createStartup: () => Promise<InstalledProfileLiveGateway>): void
  stop(force: boolean): Promise<void>
}>

class LiveGatewayFailed extends Data.TaggedError('LiveGatewayFailed')<{ cause: unknown }> {}

const gatewayWork = callsFailingAs(LiveGatewayFailed)

export function createInstalledProfileLiveGatewayLifecycle(
  onFailure: (error: unknown) => void,
): InstalledProfileLiveGatewayLifecycle {
  let server: InstalledProfileLiveGateway | undefined
  let startup: Fiber.Fiber<void> | undefined
  let stopping = false
  let stopped = false
  let stopAttempt: Promise<void> | undefined

  const stopServer = Effect.fnUntraced(function* (force: boolean) {
    if (startup) yield* Fiber.await(startup)
    const started = server
    if (started) yield* gatewayWork(() => force ? started.terminate() : started.close())
    server = undefined
    stopped = true
  })

  return Object.freeze({
    start(createStartup) {
      if (server || startup || stopping || stopped) return
      const candidate = createStartup()
      startup = Effect.runFork(gatewayWork(() => candidate).pipe(
        Effect.ensuring(Effect.sync(() => { startup = undefined })),
        Effect.match({
          onSuccess: (started) => { server = started },
          onFailure: ({ cause }) => { if (!stopping) onFailure(cause) },
        }),
      ))
    },
    stop(force) {
      if (stopped) return Promise.resolve()
      if (stopAttempt) return stopAttempt
      stopping = true
      const attempt = runRejectingUntagged(stopServer(force))
      const settled = () => { stopAttempt = undefined }
      stopAttempt = attempt
      attempt.then(settled, settled)
      return attempt
    },
  })
}
