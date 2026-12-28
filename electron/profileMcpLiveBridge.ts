import {
  createProfileGatewayFailureResponse,
  createProfileGatewaySession,
  type ProfileGatewayRequest,
  type ProfileGatewayResponse,
  type ProfileGatewaySessionOptions,
} from '../src/persistence/profileAgentGateway'
import { profileServiceFailure } from '../src/persistence/profileServiceContract'
import {
  routeStandaloneRequest,
  runStandaloneEidoCli,
  type StandaloneEidoCliOptions,
} from './eidoCliStandalone'
import type { ProfileLiveGatewayClient, ProfileLiveGatewayIdentity } from './profileLiveGatewayTransport'

export type ProfileMcpGateway = Readonly<{
  invoke(request: ProfileGatewayRequest): Promise<ProfileGatewayResponse>
  close(): Promise<void>
}>

type HeadlessHandler = NonNullable<StandaloneEidoCliOptions['invokeHeadless']>

type ProfileMcpLiveBridgeOptions = Readonly<{
  liveClient: ProfileLiveGatewayClient
  identity: ProfileLiveGatewayIdentity
}> & (ProfileGatewaySessionOptions | Readonly<{ invokeHeadless: HeadlessHandler }>)

export function createProfileMcpLiveBridge(options: ProfileMcpLiveBridgeOptions): ProfileMcpGateway {
  const headless: HeadlessHandler = 'invokeHeadless' in options
    ? options.invokeHeadless
    : (request) => invokeLocalGateway(options, request)
  return serialGateway(async (request) => {
    const { response } = await routeStandaloneRequest(
      options.liveClient, request, options.identity, headless,
    )
    return response
  })
}

export function createLocalProfileMcpGateway(options: ProfileGatewaySessionOptions): ProfileMcpGateway {
  return serialGateway((request) => invokeLocalGateway(options, request))
}

async function invokeLocalGateway(
  options: ProfileGatewaySessionOptions,
  request: ProfileGatewayRequest,
): Promise<ProfileGatewayResponse> {
  const session = createProfileGatewaySession(options)
  try {
    return await session.invoke(request)
  } finally {
    await session.close().catch(() => undefined)
  }
}

type StandaloneMcpOptions = Pick<StandaloneEidoCliOptions,
  'platform' | 'homeDirectory' | 'environment' | 'executablePath' | 'liveClient' | 'runHeadlessRaw'
> & Readonly<{
  identity: ProfileLiveGatewayIdentity
  proofRoot?: string
}>

export function createStandaloneProfileMcpBridge({
  identity, proofRoot, ...options
}: StandaloneMcpOptions): ProfileMcpGateway {
  const argv = ['batch']
  if (proofRoot !== undefined) argv.push(`--eido-profile-proof-root=${proofRoot}`)
  const environment = {
    ...options.environment,
    EIDO_AGENT_CLIENT: identity.client,
    EIDO_AGENT_SESSION_ID: identity.sessionId,
  }
  return serialGateway(async (request) => {
    let output = ''
    await runStandaloneEidoCli({
      ...options,
      argv,
      environment,
      stdin: (async function* () { yield JSON.stringify(request) })(),
      stdout: { write(value) { output += value } },
      stderr: { write() {} },
    })
    const response: unknown = JSON.parse(output)
    return isCorrelatedResponse(response, request) ? response : failure(request, 'internal')
  })
}

function isCorrelatedResponse(
  value: unknown,
  request: ProfileGatewayRequest,
): value is ProfileGatewayResponse {
  if (!isRecord(value) || Object.keys(value).length !== 4
    || value.version !== request.version || value.requestId !== request.requestId) return false
  if (value.ok === true) return isRecord(value.result)
  return value.ok === false && isRecord(value.error)
    && typeof value.error.code === 'string'
    && typeof value.error.retryable === 'boolean'
    && typeof value.error.message === 'string'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function serialGateway(route: ProfileMcpGateway['invoke']): ProfileMcpGateway {
  let closed = false
  let tail = Promise.resolve()
  return Object.freeze({
    invoke(request) {
      if (closed) return Promise.resolve(failure(request, 'busy'))
      const work = tail.then(() => route(request)).catch(() => failure(request, 'internal'))
      tail = work.then(() => undefined)
      return work
    },
    close() {
      closed = true
      return tail
    },
  })
}

function failure(request: ProfileGatewayRequest, code: 'internal' | 'busy'): ProfileGatewayResponse {
  return createProfileGatewayFailureResponse(request.requestId, profileServiceFailure(code))
}
