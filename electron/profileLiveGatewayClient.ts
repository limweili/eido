import { Data, Deferred, Effect, Option } from 'effect'
import {
  type ProfileGatewayRequest,
  type ProfileGatewayResponse,
} from '../src/persistence/profileAgentGateway'
import { PROFILE_GATEWAY_PROTOCOL_VERSION } from '../src/persistence/profileServiceContract'
import type { ProfileInstallation } from './profileInstallation'
import {
  spawnProfileLiveGatewayHelper,
  watchProfileLiveGatewayHelper,
  type SpawnProfileLiveGatewayHelper,
} from './profileLiveGatewayHelperProcess'
import type {
  ProfileLiveGatewayLocator,
  ProfileLiveGatewayPlatform,
} from './profileLiveGatewayLocator'
import { readProfileLiveGatewayLocator } from './profileLiveGatewayLocatorStore'
import {
  PROFILE_LIVE_GATEWAY_HELPER_EXIT,
  classifyProfileLiveGatewayHelperTermination,
  type ProfileLiveGatewayHelperTermination,
} from './profileLiveGatewayNativeHelper'
import {
  PROFILE_LIVE_GATEWAY_LIMITS,
  createProfileLiveGatewayHello,
  decodeProfileLiveGatewayFrame,
  encodeProfileLiveGatewayFrame,
  parseProfileLiveGatewayDenied,
  parseProfileLiveGatewayReady,
} from './profileLiveGatewayProtocol'
import {
  ProfileLiveGatewayStreamReader,
  writeProfileLiveGatewayBytes,
} from './profileLiveGatewayStream'
import {
  classifyProfileLiveGatewayAbsent,
  classifyProfileLiveGatewayServed,
  classifyProfileLiveGatewayUnavailable,
  type ProfileLiveGatewayClient,
  type ProfileLiveGatewayIdentity,
  type ProfileLiveGatewayInvocationResult,
} from './profileLiveGatewayTransport'

const DEFAULT_CLIENT_EXIT_TIMEOUT_MS = 5_000
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000
const DEFAULT_INVOCATION_TIMEOUT_MS = 30_000
const FAILED_HELPER_SETTLE_MS = 25

class LiveGatewayNotServed extends Data.TaggedError('LiveGatewayNotServed')<{
  result: ProfileLiveGatewayInvocationResult
  retryable: boolean
}> {}

class LiveGatewayIdentityInvalid extends Data.TaggedError('LiveGatewayIdentityInvalid')<{
  cause: unknown
}> {}

export type ProfileLiveGatewayClientOptions = Readonly<{
  installation: ProfileInstallation
  platform: ProfileLiveGatewayPlatform
  helperPath: string
  spawnHelper?: SpawnProfileLiveGatewayHelper
  helperExitTimeoutMs?: number
  handshakeTimeoutMs?: number
  invocationTimeoutMs?: number
}>

export function createProfileLiveGatewayClient(
  options: ProfileLiveGatewayClientOptions,
): ProfileLiveGatewayClient {
  const helperExitTimeoutMs = requireTimeout(
    options.helperExitTimeoutMs ?? DEFAULT_CLIENT_EXIT_TIMEOUT_MS,
  )
  const handshakeTimeoutMs = requireTimeout(
    options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
  )
  const invocationTimeoutMs = requireTimeout(
    options.invocationTimeoutMs ?? DEFAULT_INVOCATION_TIMEOUT_MS,
  )
  const spawnHelper = options.spawnHelper ?? spawnProfileLiveGatewayHelper

  const startHelper = (locator: ProfileLiveGatewayLocator) => Effect.map(
    Effect.try({
      try: () => spawnHelper(options.helperPath, ['--client', locator.endpoint]),
      catch: () => unavailable('transport-failure', 'none'),
    }),
    (child) => ({
      child,
      ended: watchProfileLiveGatewayHelper(child),
      reader: new ProfileLiveGatewayStreamReader(child.stdout, {
        maxPayloadBytes: PROFILE_LIVE_GATEWAY_LIMITS.maxGatewayPayloadBytes,
      }),
    }),
  )
  type Helper = Effect.Success<ReturnType<typeof startHelper>>

  const stopHelper = ({ child }: Helper) => Effect.sync(() => {
    if (!child.stdin.destroyed) child.stdin.destroy()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  })

  const helperEnd = ({ ended }: Helper, timeoutMs: number) => Effect.timeoutOption(
    Deferred.await(ended),
    timeoutMs,
  )

  const admit = Effect.fnUntraced(function* (
    helper: Helper,
    locator: ProfileLiveGatewayLocator,
    identity: ProfileLiveGatewayIdentity,
  ) {
    const hello = encodeProfileLiveGatewayFrame(yield* Effect.try({
      try: () => createProfileLiveGatewayHello({
        generation: locator.generation,
        token: locator.token,
        client: identity.client,
        sessionId: identity.sessionId,
      }),
      catch: (cause) => new LiveGatewayIdentityInvalid({ cause }),
    }), PROFILE_LIVE_GATEWAY_LIMITS.maxHandshakePayloadBytes)
    if (!hello.ok) return yield* unavailable('protocol-failure', 'none')
    yield* writeProfileLiveGatewayBytes(helper.child.stdin, hello.value)
    const message = yield* helper.reader.readEffect().pipe(Effect.timeoutOrElse({
      duration: handshakeTimeoutMs,
      orElse: () => unavailable('transport-failure', 'none'),
    }))
    if (!message) {
      const termination = yield* helperEnd(helper, helperExitTimeoutMs)
      return yield* Option.match(termination, {
        onNone: () => unavailable('disconnected', 'none'),
        onSome: endedBeforeAdmission,
      })
    }
    const handshake = message.kind === 'frame'
      ? decodeProfileLiveGatewayFrame(
        message.frame,
        PROFILE_LIVE_GATEWAY_LIMITS.maxHandshakePayloadBytes,
      )
      : undefined
    if (!handshake?.ok) return yield* unavailable('protocol-failure', 'none')
    if (parseProfileLiveGatewayDenied(handshake.value, locator.generation)) {
      return yield* unavailable('token-rejected', 'none')
    }
    if (!parseProfileLiveGatewayReady(handshake.value, locator.generation)) {
      return yield* unavailable('protocol-failure', 'none')
    }
  }, (admission, helper) => admission.pipe(
    Effect.catchTag(
      ['LiveGatewayIdentityInvalid', 'LiveGatewayPipeFailed', 'LiveGatewayFrameInvalid'],
      () => Effect.flatMap(helperEnd(helper, FAILED_HELPER_SETTLE_MS), Option.match({
        onNone: () => unavailable('transport-failure', 'none'),
        onSome: endedBeforeAdmission,
      })),
    ),
  ))

  const exchange = Effect.fnUntraced(function* (
    helper: Helper,
    request: ProfileGatewayRequest,
    encodedRequest: Uint8Array,
  ) {
    yield* writeProfileLiveGatewayBytes(helper.child.stdin, encodedRequest)
    const message = yield* helper.reader.readEffect().pipe(Effect.timeoutOrElse({
      duration: invocationTimeoutMs,
      orElse: () => unavailable('disconnected', 'unknown'),
    }))
    if (!message) return yield* unavailable('disconnected', 'unknown')
    const decoded = message.kind === 'frame'
      ? decodeProfileLiveGatewayFrame(
        message.frame,
        PROFILE_LIVE_GATEWAY_LIMITS.maxGatewayPayloadBytes,
      )
      : undefined
    const response = decoded?.ok
      ? parseCorrelatedGatewayResponse(decoded.value, request)
      : undefined
    if (!response) return yield* unavailable('protocol-failure', 'admitted')
    helper.child.stdin.end()
    yield* helperEnd(helper, helperExitTimeoutMs)
    return classifyProfileLiveGatewayServed(response)
  }, (exchanged, helper) => exchanged.pipe(
    Effect.catchTag(
      ['LiveGatewayPipeFailed', 'LiveGatewayFrameInvalid'],
      () => Effect.flatMap(helperEnd(helper, FAILED_HELPER_SETTLE_MS), Option.match({
        onNone: () => unavailable('transport-failure', 'unknown'),
        onSome: endedAfterAdmission,
      })),
    ),
  ))

  const attempt = Effect.fnUntraced(function* (
    request: ProfileGatewayRequest,
    identity: ProfileLiveGatewayIdentity,
  ) {
    const located = yield* readProfileLiveGatewayLocator(options.installation, options.platform)
    if (located.state === 'absent') {
      return yield* notServed(classifyProfileLiveGatewayAbsent(located.reason))
    }
    if (located.state === 'rejected') return yield* unavailable('locator-rejected', 'none')
    const { locator } = located
    return yield* Effect.acquireUseRelease(
      startHelper(locator),
      Effect.fnUntraced(function* (helper) {
        yield* admit(helper, locator, identity)
        const encodedRequest = encodeProfileLiveGatewayFrame(
          request,
          PROFILE_LIVE_GATEWAY_LIMITS.maxGatewayPayloadBytes,
        )
        if (!encodedRequest.ok) return yield* unavailable('protocol-failure', 'none')
        return yield* exchange(helper, request, encodedRequest.value)
      }),
      stopHelper,
    )
  })

  return Object.freeze({
    invoke: (request, identity) => Effect.runPromise(attempt(request, identity).pipe(
      Effect.catchIf(({ retryable }) => retryable, () => attempt(request, identity)),
      Effect.catchTag('LiveGatewayNotServed', ({ result }) => Effect.succeed(result)),
    )),
  })
}

const notServed = (
  result: ProfileLiveGatewayInvocationResult,
  retryable = false,
) => new LiveGatewayNotServed({ result, retryable })

const unavailable = (
  ...reason: Parameters<typeof classifyProfileLiveGatewayUnavailable>
) => notServed(classifyProfileLiveGatewayUnavailable(...reason))

const endedBeforeAdmission = (termination: ProfileLiveGatewayHelperTermination) => notServed(
  classifyPreAdmissionTermination(termination),
  isRetryablePreAdmissionTermination(termination),
)

const endedAfterAdmission = (termination: ProfileLiveGatewayHelperTermination) => {
  const classified = classifyProfileLiveGatewayHelperTermination(termination)
  return classified.state === 'absent'
    ? unavailable('transport-failure', 'unknown')
    : notServed(classified)
}

function classifyPreAdmissionTermination(
  termination: ProfileLiveGatewayHelperTermination,
): ProfileLiveGatewayInvocationResult {
  if (termination.kind !== 'exit') {
    return classifyProfileLiveGatewayUnavailable('transport-failure', 'none')
  }
  switch (termination.code) {
    case PROFILE_LIVE_GATEWAY_HELPER_EXIT.endpointAbsent:
      return classifyProfileLiveGatewayAbsent('endpoint-not-found')
    case PROFILE_LIVE_GATEWAY_HELPER_EXIT.peerRejected:
      return classifyProfileLiveGatewayUnavailable('peer-rejected', 'none')
    case PROFILE_LIVE_GATEWAY_HELPER_EXIT.invalidFrame:
      return classifyProfileLiveGatewayUnavailable('protocol-failure', 'none')
    case PROFILE_LIVE_GATEWAY_HELPER_EXIT.transportFailed:
      return classifyProfileLiveGatewayUnavailable('transport-failure', 'unknown')
    case 0:
      return classifyProfileLiveGatewayUnavailable('disconnected', 'none')
    default:
      return classifyProfileLiveGatewayUnavailable('transport-failure', 'none')
  }
}

function isRetryablePreAdmissionTermination(
  termination: ProfileLiveGatewayHelperTermination,
): boolean {
  return termination.kind === 'exit'
    && (termination.code === 0
      || termination.code === PROFILE_LIVE_GATEWAY_HELPER_EXIT.transportFailed)
}

function parseCorrelatedGatewayResponse(
  candidate: unknown,
  request: ProfileGatewayRequest,
): ProfileGatewayResponse | undefined {
  if (!isRecord(candidate)
    || candidate.version !== PROFILE_GATEWAY_PROTOCOL_VERSION
    || candidate.requestId !== request.requestId
    || typeof candidate.ok !== 'boolean') {
    return undefined
  }
  const expectedKeys = candidate.ok
    ? ['version', 'requestId', 'ok', 'result']
    : ['version', 'requestId', 'ok', 'error']
  if (!hasExactKeys(candidate, expectedKeys)) return undefined
  if (candidate.ok) {
    return isRecord(candidate.result) ? candidate as ProfileGatewayResponse : undefined
  }
  return isRecord(candidate.error) ? candidate as ProfileGatewayResponse : undefined
}

function requireTimeout(candidate: number): number {
  if (!Number.isSafeInteger(candidate) || candidate <= 0 || candidate > 60_000) {
    throw new Error('Profile Live Gateway client timeout is invalid')
  }
  return candidate
}

function isRecord(candidate: unknown): candidate is Record<string, unknown> {
  return typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate)
}

function hasExactKeys(candidate: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(candidate)
  return keys.length === expected.length && expected.every((key) => (
    Object.prototype.hasOwnProperty.call(candidate, key)
  ))
}
