import { Data, Deferred, Effect } from 'effect'
import {
  AGENT_RUN_INTERNAL_MESSAGE,
  AGENT_RUN_INVALID_REQUEST_MESSAGE,
  AGENT_RUN_LIVE_REQUIRED_MESSAGE,
  AGENT_RUN_SUBMIT_OUTCOME_UNKNOWN_MESSAGE,
  type AgentRunActor,
  type AgentRunServiceFailure,
} from '../src/brain/agentRunContract'
import {
  assertProfileAgentRunWireResponse,
  createProfileAgentRunWireRequest,
  PROFILE_AGENT_RUN_BRIDGE_CHANNEL,
  type ProfileAgentRunOperation,
  type ProfileAgentRunWireRequest,
  type ProfileAgentRunWireRequestFor,
  type ProfileAgentRunWireResponse,
  type ProfileAgentRunWireResponseFor,
} from './profileAgentRunBridgeContract'
import {
  isTrustedAppUrl,
  type ProfileBridgeEvent,
  type ProfileBridgeWebContents,
} from './security'

export const DEFAULT_PROFILE_AGENT_RUN_RENDERER_TIMEOUT_MS = 10_000
export const DEFAULT_PROFILE_AGENT_RUN_MAX_PENDING_REQUESTS = 256

export type ProfileAgentRunRendererBrokerIpc = Readonly<{
  on(
    channel: typeof PROFILE_AGENT_RUN_BRIDGE_CHANNEL,
    listener: (event: ProfileBridgeEvent, ...args: unknown[]) => void,
  ): unknown
  removeListener(
    channel: typeof PROFILE_AGENT_RUN_BRIDGE_CHANNEL,
    listener: (event: ProfileBridgeEvent, ...args: unknown[]) => void,
  ): unknown
}>

export type ProfileAgentRunRendererBrokerTarget = ProfileBridgeWebContents & Readonly<{
  send(channel: typeof PROFILE_AGENT_RUN_BRIDGE_CHANNEL, message: unknown): void
  isDestroyed?(): boolean
}>

export type ProfileAgentRunRendererBroker = Readonly<{
  dispatch<Operation extends ProfileAgentRunOperation>(
    actor: AgentRunActor,
    operation: Operation,
    payload: ProfileAgentRunWireRequestFor<Operation>['payload'],
  ): Promise<ProfileAgentRunWireResponseFor<Operation>['result']>
  close(): void
}>

type RunResult = ProfileAgentRunWireResponse['result']

type PendingRequest = Readonly<{
  operation: ProfileAgentRunOperation
  request: ProfileAgentRunWireRequest
  reply: Deferred.Deferred<RunResult>
}>

class RunRequestInvalid extends Data.TaggedError('RunRequestInvalid')<{ cause: unknown }> {}

class RendererUnreachable extends Data.TaggedError('RendererUnreachable')<{ cause: unknown }> {}

export function createProfileAgentRunRendererBroker(options: Readonly<{
  ipc: ProfileAgentRunRendererBrokerIpc
  target: ProfileAgentRunRendererBrokerTarget
  createToken(): string
  timeoutMs?: number
  maxPendingRequests?: number
}>): ProfileAgentRunRendererBroker {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROFILE_AGENT_RUN_RENDERER_TIMEOUT_MS
  const maxPendingRequests = options.maxPendingRequests
    ?? DEFAULT_PROFILE_AGENT_RUN_MAX_PENDING_REQUESTS
  requirePositiveBoundedInteger(timeoutMs, 60_000, 'timeout')
  requirePositiveBoundedInteger(maxPendingRequests, 1_024, 'pending-request limit')

  let admitting = true
  const pending = new Map<string, PendingRequest>()

  const settle = ({ reply }: PendingRequest, result: RunResult) => {
    Deferred.doneUnsafe(reply, Effect.succeed(result))
  }

  const onResponse = (event: ProfileBridgeEvent, ...args: unknown[]): void => {
    const response = readTrustedResponse(event, options.target, args)
    const retained = response && pending.get(response.token)
    if (!retained || retained.operation !== response.operation) return
    settle(retained, responseCorrelates(retained.request, response)
      ? response.result
      : lostAnswer(retained.operation, internalFailure()))
  }
  options.ipc.on(PROFILE_AGENT_RUN_BRIDGE_CHANNEL, onResponse)

  const ask = Effect.fnUntraced(function* <Operation extends ProfileAgentRunOperation>(
    actor: AgentRunActor,
    operation: Operation,
    payload: ProfileAgentRunWireRequestFor<Operation>['payload'],
  ) {
    if (!admitting || targetUnavailable(options.target)) return liveRequired()
    if (pending.size >= maxPendingRequests) return internalFailure()
    const request = yield* Effect.try({
      try: () => createProfileAgentRunWireRequest(options.createToken(), actor, operation, payload),
      catch: (cause) => new RunRequestInvalid({ cause }),
    })
    if (pending.has(request.token)) return internalFailure()

    const reply = Deferred.makeUnsafe<RunResult>()
    pending.set(request.token, Object.freeze({
      operation,
      request: request as ProfileAgentRunWireRequest,
      reply,
    }))
    return yield* Effect.try({
      try: () => options.target.send(PROFILE_AGENT_RUN_BRIDGE_CHANNEL, request),
      catch: (cause) => new RendererUnreachable({ cause }),
    }).pipe(
      Effect.andThen(Deferred.await(reply)),
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () => Effect.succeed(lostAnswer(operation, internalFailure())),
      }),
      Effect.catchTag('RendererUnreachable', () => Effect.sync(() => lostAnswer(
        operation,
        targetUnavailable(options.target) ? liveRequired() : internalFailure(),
      ))),
      Effect.ensuring(Effect.sync(() => pending.delete(request.token))),
    )
  }, Effect.catchTag('RunRequestInvalid', () => Effect.succeed(invalidFailure())))

  return Object.freeze({
    dispatch: <Operation extends ProfileAgentRunOperation>(
      actor: AgentRunActor,
      operation: Operation,
      payload: ProfileAgentRunWireRequestFor<Operation>['payload'],
    ) => Effect.runPromise(ask(actor, operation, payload)) as Promise<
      ProfileAgentRunWireResponseFor<Operation>['result']
    >,
    close(): void {
      if (!admitting) return
      admitting = false
      options.ipc.removeListener(PROFILE_AGENT_RUN_BRIDGE_CHANNEL, onResponse)
      for (const retained of pending.values()) {
        settle(retained, lostAnswer(retained.operation, liveRequired()))
      }
    },
  })
}

function lostAnswer(
  operation: ProfileAgentRunOperation,
  readFailure: AgentRunServiceFailure,
): AgentRunServiceFailure {
  return operation === 'run.submit' ? submitOutcomeUnknown() : readFailure
}

function responseCorrelates(
  request: ProfileAgentRunWireRequest,
  response: ProfileAgentRunWireResponse,
): boolean {
  if (!response.result.ok) return true
  if (request.operation === 'run.submit' && response.operation === 'run.submit') {
    return response.result.value.ideaId === request.payload.ideaId
      && response.result.value.targetCardId === request.payload.targetCardId
      && sameActor(response.result.value.actor, request.actor)
  }
  if (request.operation === 'run.status' && response.operation === 'run.status') {
    return response.result.value.runId === request.payload.runId
  }
  return request.operation === 'run.read'
    && response.operation === 'run.read'
    && response.result.value.runId === request.payload.runId
}

function sameActor(left: AgentRunActor, right: AgentRunActor): boolean {
  return left.kind === right.kind
    && left.client === right.client
    && left.sessionId === right.sessionId
}

function readTrustedResponse(
  event: ProfileBridgeEvent,
  target: ProfileAgentRunRendererBrokerTarget,
  args: readonly unknown[],
): ProfileAgentRunWireResponse | undefined {
  try {
    if (event.sender !== target
      || event.senderFrame === null
      || event.senderFrame !== target.mainFrame
      || !isTrustedAppUrl(event.senderFrame.url)
      || args.length !== 1) return undefined
    return assertProfileAgentRunWireResponse(args[0])
  } catch {
    return undefined
  }
}

function targetUnavailable(target: ProfileAgentRunRendererBrokerTarget): boolean {
  try {
    return target.isDestroyed?.() === true
  } catch {
    return true
  }
}

function liveRequired(): AgentRunServiceFailure {
  return Object.freeze({
    ok: false,
    code: 'live-app-required',
    retryable: true,
    message: AGENT_RUN_LIVE_REQUIRED_MESSAGE,
  })
}

function invalidFailure(): AgentRunServiceFailure {
  return Object.freeze({
    ok: false,
    code: 'invalid',
    retryable: false,
    message: AGENT_RUN_INVALID_REQUEST_MESSAGE,
  })
}

function internalFailure(): AgentRunServiceFailure {
  return Object.freeze({
    ok: false,
    code: 'internal',
    retryable: true,
    message: AGENT_RUN_INTERNAL_MESSAGE,
  })
}

function submitOutcomeUnknown(): AgentRunServiceFailure {
  return Object.freeze({
    ok: false,
    code: 'internal',
    retryable: false,
    message: AGENT_RUN_SUBMIT_OUTCOME_UNKNOWN_MESSAGE,
  })
}

function requirePositiveBoundedInteger(candidate: number, maximum: number, label: string): void {
  if (!Number.isSafeInteger(candidate) || candidate <= 0 || candidate > maximum) {
    throw new Error(`Profile Agent run renderer ${label} is invalid`)
  }
}
