import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Data, Deferred, Effect, Fiber, Option } from 'effect'
import {
  createProfileGatewaySession,
  type ProfileGatewaySession,
  type ProfileGatewaySessionService,
} from '../src/persistence/profileAgentGateway'
import type { ProfileServiceResult } from '../src/persistence/profileServiceContract'
import { callsFailingAs, runRejectingUntagged } from '../src/shared/promiseBoundary'
import type { ProfileInstallation } from './profileInstallation'
import {
  spawnProfileLiveGatewayHelper,
  watchProfileLiveGatewayHelper,
  type ProfileLiveGatewayHelperProcess,
  type SpawnProfileLiveGatewayHelper,
} from './profileLiveGatewayHelperProcess'
import {
  createProfileLiveGatewayLocator,
  type ProfileLiveGatewayLocator,
  type ProfileLiveGatewayPlatform,
} from './profileLiveGatewayLocator'
import {
  prepareProfileLiveGatewayDirectory,
  publishProfileLiveGatewayLocator,
  removeProfileLiveGatewayLocator,
} from './profileLiveGatewayLocatorStore'
import {
  PROFILE_LIVE_GATEWAY_LIMITS,
  createProfileLiveGatewayDenied,
  createProfileLiveGatewayReady,
  decodeProfileLiveGatewayFrame,
  encodeProfileLiveGatewayFrame,
  parseProfileLiveGatewayHello,
} from './profileLiveGatewayProtocol'
import {
  ProfileLiveGatewayStreamReader,
  encodeProfileLiveGatewayConnectionClose,
  encodeProfileLiveGatewayTerminalFrame,
  writeProfileLiveGatewayBytes,
  type ProfileLiveGatewayStreamMessage,
} from './profileLiveGatewayStream'
import type { ProfileLiveGatewayServer } from './profileLiveGatewayTransport'

const DEFAULT_HELPER_READY_TIMEOUT_MS = 5_000
const DEFAULT_HELPER_EXIT_TIMEOUT_MS = 5_000
const HELPER_READY_MAX_BYTES = 4 * 1024

export type { ProfileLiveGatewayHelperProcess }

class LiveGatewayHelperNotReady extends Data.TaggedError('LiveGatewayHelperNotReady')<{
  cause: Error
}> {}

class LiveGatewayFrameNotEncoded extends Data.TaggedError('LiveGatewayFrameNotEncoded')<{
  cause: Error
}> {}

class LiveGatewaySessionFailed extends Data.TaggedError('LiveGatewaySessionFailed')<{
  cause: unknown
}> {}

class LiveGatewayFailureReportFailed
  extends Data.TaggedError('LiveGatewayFailureReportFailed')<{ cause: unknown }> {}

export type StartedProfileLiveGatewayServer = ProfileLiveGatewayServer & Readonly<{
  locator: ProfileLiveGatewayLocator
}>

export type ProfileLiveGatewayServerOptions = Readonly<{
  installation: ProfileInstallation
  platform: ProfileLiveGatewayPlatform
  helperPath: string
  openService(
    identity: Readonly<{ client: string; sessionId: string }>,
  ):
    | ProfileServiceResult<ProfileGatewaySessionService>
    | Promise<ProfileServiceResult<ProfileGatewaySessionService>>
  createGeneration?: () => string
  createToken?: () => string
  spawnHelper?: SpawnProfileLiveGatewayHelper
  helperReadyTimeoutMs?: number
  helperExitTimeoutMs?: number
  onFailure?: (error: Error) => void
}>

export const startProfileLiveGatewayServer = (
  options: ProfileLiveGatewayServerOptions,
): Promise<StartedProfileLiveGatewayServer> => runRejectingUntagged(startServer(options))

const startServer = Effect.fnUntraced(function* (options: ProfileLiveGatewayServerOptions) {
  const helperReadyTimeoutMs = requireTimeout(
    options.helperReadyTimeoutMs ?? DEFAULT_HELPER_READY_TIMEOUT_MS,
  )
  const helperExitTimeoutMs = requireTimeout(
    options.helperExitTimeoutMs ?? DEFAULT_HELPER_EXIT_TIMEOUT_MS,
  )
  const generation = (options.createGeneration ?? (() => randomBytes(16).toString('hex')))()
  const token = (options.createToken ?? (() => randomBytes(32).toString('hex')))()
  const locator = createProfileLiveGatewayLocator(
    options.installation,
    options.platform,
    generation,
    token,
  )
  yield* prepareProfileLiveGatewayDirectory(options.installation, options.platform)
  const spawnHelper = options.spawnHelper ?? spawnProfileLiveGatewayHelper
  const child = spawnHelper(options.helperPath, ['--server', locator.endpoint])
  const exited = watchProfileLiveGatewayHelper(child)
  const removeLocator = removeProfileLiveGatewayLocator(
    options.installation,
    options.platform,
    generation,
  )
  yield* Effect.gen(function* () {
    yield* helperReady(child, helperReadyTimeoutMs)
    if (child.exitCode !== null || child.signalCode !== null) {
      return yield* helperNotReady('Profile Live Gateway helper exited before locator publication')
    }
    yield* publishProfileLiveGatewayLocator(options.installation, options.platform, locator)
  }).pipe(
    Effect.onError(() => {
      child.kill('SIGTERM')
      return Effect.ignore(removeLocator)
    }),
  )

  let published = true
  let stopping = false
  let stopPromise: Promise<void> | undefined
  let activeGateway: ProfileGatewaySession | undefined
  let connectionState: 'none' | 'handshake' | 'admitted' | 'closing' = 'none'

  const removeOwnedLocator = Effect.suspend(() => {
    if (!published) return Effect.void
    published = false
    return removeLocator
  })

  const closeActiveGateway = Effect.suspend(() => {
    const gateway = activeGateway
    activeGateway = undefined
    return gateway ? sessionWork(() => gateway.close()) : Effect.void
  })

  const send = (bytes: Uint8Array) => writeProfileLiveGatewayBytes(child.stdin, bytes)

  const rejectCurrentConnection = Effect.gen(function* () {
    yield* closeActiveGateway
    connectionState = 'closing'
    yield* send(encodeProfileLiveGatewayConnectionClose())
  })

  const denyCurrentConnection = Effect.fnUntraced(function* (clientGeneration: string) {
    yield* closeActiveGateway
    connectionState = 'closing'
    const denied = encodeProfileLiveGatewayFrame(
      createProfileLiveGatewayDenied(clientGeneration),
      PROFILE_LIVE_GATEWAY_LIMITS.maxHandshakePayloadBytes,
    )
    if (!denied.ok) {
      return yield* frameNotEncoded('Profile Live Gateway denial frame could not be encoded')
    }
    yield* send(encodeProfileLiveGatewayTerminalFrame(denied.value))
  })

  const handleMessage = Effect.fnUntraced(function* (message: ProfileLiveGatewayStreamMessage) {
    if (message.kind === 'connection-open') {
      yield* closeActiveGateway
      connectionState = stopping ? 'closing' : 'handshake'
      if (stopping) yield* rejectCurrentConnection
      return
    }
    if (message.kind === 'connection-close') {
      yield* closeActiveGateway
      connectionState = 'none'
      return
    }
    if (connectionState === 'handshake') {
      const decoded = decodeProfileLiveGatewayFrame(
        message.frame,
        PROFILE_LIVE_GATEWAY_LIMITS.maxHandshakePayloadBytes,
      )
      const hello = decoded.ok ? parseProfileLiveGatewayHello(decoded.value) : undefined
      if (!hello) return yield* rejectCurrentConnection
      if (hello.generation !== generation || !sameToken(hello.token, token)) {
        return yield* denyCurrentConnection(hello.generation)
      }
      activeGateway = createProfileGatewaySession({
        openService: async () => options.openService(Object.freeze({
          client: hello.client,
          sessionId: hello.sessionId,
        })),
      })
      connectionState = 'admitted'
      const ready = encodeProfileLiveGatewayFrame(
        createProfileLiveGatewayReady(generation),
        PROFILE_LIVE_GATEWAY_LIMITS.maxHandshakePayloadBytes,
      )
      if (!ready.ok) {
        return yield* frameNotEncoded('Profile Live Gateway ready frame could not be encoded')
      }
      return yield* send(ready.value)
    }
    const gateway = activeGateway
    if (connectionState !== 'admitted' || !gateway) return yield* rejectCurrentConnection
    const decoded = decodeProfileLiveGatewayFrame(
      message.frame,
      PROFILE_LIVE_GATEWAY_LIMITS.maxGatewayPayloadBytes,
    )
    if (!decoded.ok) return yield* rejectCurrentConnection
    const response = yield* sessionWork(() => gateway.invoke(decoded.value))
    const encoded = encodeProfileLiveGatewayFrame(
      response,
      PROFILE_LIVE_GATEWAY_LIMITS.maxGatewayPayloadBytes,
    )
    if (!encoded.ok) return yield* rejectCurrentConnection
    yield* send(encoded.value)
  })

  const keepsServing = (message: ProfileLiveGatewayStreamMessage) => handleMessage(message).pipe(
    Effect.catch((failure) => message.kind === 'frame' && !stopping
      ? rejectCurrentConnection
      : Effect.fail(failure)),
    Effect.match({ onSuccess: () => true, onFailure: () => false }),
  )

  const reportHelperStopped = Effect.try({
    try: () => options.onFailure?.(new Error('Profile Live Gateway helper stopped unexpectedly')),
    catch: (cause) => new LiveGatewayFailureReportFailed({ cause }),
  })

  const serving = yield* Effect.gen(function* () {
    const reader = new ProfileLiveGatewayStreamReader(child.stdout, {
      maxPayloadBytes: PROFILE_LIVE_GATEWAY_LIMITS.maxGatewayPayloadBytes,
      allowConnectionControls: true,
    })
    while (true) {
      const message = yield* reader.readEffect()
      if (!message || !(yield* keepsServing(message))) return
    }
  }).pipe(
    Effect.ensuring(Effect.gen(function* () {
      yield* Effect.ignore(closeActiveGateway)
      yield* Effect.ignore(removeOwnedLocator)
      if (stopping) return
      child.kill('SIGTERM')
      yield* Effect.ignore(reportHelperStopped)
    })),
    Effect.forkDetach({ startImmediately: true }),
  )
  yield* Deferred.await(exited).pipe(
    Effect.andThen(Effect.ignore(removeOwnedLocator)),
    Effect.forkDetach({ startImmediately: true }),
  )

  const stopHelper = Effect.fnUntraced(function* (force: boolean) {
    yield* removeOwnedLocator
    if (!force) {
      yield* closeActiveGateway
      if (connectionState !== 'none') {
        yield* Effect.ignore(send(encodeProfileLiveGatewayConnectionClose()))
      }
    }
    child.kill(force ? 'SIGKILL' : 'SIGTERM')
    const stopped = yield* Effect.timeoutOption(Deferred.await(exited), helperExitTimeoutMs)
    if (Option.isNone(stopped)) {
      child.kill('SIGKILL')
      yield* Deferred.await(exited)
    }
    yield* Fiber.join(serving)
  })

  const stop = (force: boolean): Promise<void> => {
    stopping = true
    stopPromise ??= runRejectingUntagged(stopHelper(force))
    return stopPromise
  }

  return Object.freeze({
    locator,
    close: () => stop(false),
    terminate: () => stop(true),
  })
})

const helperNotReady = (message: string) => new LiveGatewayHelperNotReady({
  cause: new Error(message),
})

const frameNotEncoded = (message: string) => new LiveGatewayFrameNotEncoded({
  cause: new Error(message),
})

const sessionWork = callsFailingAs(LiveGatewaySessionFailed)

const helperReady = (
  child: ProfileLiveGatewayHelperProcess,
  timeoutMs: number,
) => Effect.callback<void, LiveGatewayHelperNotReady>((resume) => {
  let captured = Buffer.alloc(0)
  const stopListening = (): void => {
    child.stderr.off('data', onData)
    child.off('error', onError)
    child.off('exit', onExit)
  }
  const finish = (outcome: Effect.Effect<void, LiveGatewayHelperNotReady>): void => {
    stopListening()
    resume(outcome)
  }
  const onData = (chunk: Uint8Array): void => {
    captured = Buffer.concat([captured, Buffer.from(chunk)])
    if (captured.byteLength > HELPER_READY_MAX_BYTES) {
      finish(helperNotReady('Profile Live Gateway helper readiness output exceeded its limit'))
      return
    }
    if (/(?:^|\r?\n)ready\r?\n/.test(captured.toString('utf8'))) finish(Effect.void)
  }
  const onError = (cause: Error): void => finish(new LiveGatewayHelperNotReady({ cause }))
  const onExit = (): void => finish(
    helperNotReady('Profile Live Gateway helper exited before readiness'),
  )
  child.stderr.on('data', onData)
  child.once('error', onError)
  child.once('exit', onExit)
  return Effect.sync(stopListening)
}).pipe(Effect.timeoutOrElse({
  duration: timeoutMs,
  orElse: () => helperNotReady('Profile Live Gateway helper readiness timed out'),
}))

function sameToken(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'hex')
  const rightBytes = Buffer.from(right, 'hex')
  return leftBytes.byteLength === rightBytes.byteLength
    && timingSafeEqual(leftBytes, rightBytes)
}

function requireTimeout(candidate: number): number {
  if (!Number.isSafeInteger(candidate) || candidate <= 0 || candidate > 60_000) {
    throw new Error('Profile Live Gateway helper timeout is invalid')
  }
  return candidate
}
