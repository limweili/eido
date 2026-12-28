import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Data, Effect, Option } from 'effect'
import { PROFILE_LIVE_GATEWAY_UNIX_PATH_MAX_BYTES } from './profileLiveGatewayLocator'
import {
  createProfileGatewayFailureResponse,
  createProfileGatewaySession,
  type ProfileGatewayRequest,
  type ProfileGatewayResponse,
} from '../src/persistence/profileAgentGateway'
import {
  isProfileAgentRunGatewayOperation,
  profileAgentRunLiveRequiredGatewayFailure,
  profileAgentRunSubmitOutcomeUnknownGatewayFailure,
} from '../src/persistence/profileAgentRunGateway'
import {
  PROFILE_CONTRACT_VERSIONS,
  PROFILE_SERVICE_ERROR_CODES,
  PROFILE_SERVICE_FAILURE_CONTRACTS,
  profileServiceFailure,
  type ProfileServiceErrorCode,
} from '../src/persistence/profileServiceContract'
import {
  planEidoCliIdentity,
  runEidoCliEffect,
  writeEidoCliOutput,
  writeEidoCliOutputIfPossible,
  writeEidoCliUsageFailure,
  type EidoCliIdentity,
  type EidoCliInvoked,
  type EidoCliOutputFailed,
  type EidoCliRawIo,
} from './eidoCli'
import { createProfileLiveGatewayClient } from './profileLiveGatewayClient'
import type { ProfileLiveGatewayClient } from './profileLiveGatewayTransport'
import {
  PROFILE_JSON_CLI_EXIT_CODES,
  PROFILE_JSON_CLI_LIMITS,
  profileJsonCliExitCodeFor,
  type ProfileJsonCliWriter,
} from './profileJsonCli'
import {
  readEidoCliInput,
  type EidoCliInputTooLarge,
  type EidoCliInputUnreadable,
} from './eidoCliValueSources'
import {
  resolveProfileInstallation,
  type ProfileInstallation,
} from './profileInstallation'

const PROFILE_PROOF_ROOT_ARGUMENT = '--eido-profile-proof-root='
const DEFAULT_HEADLESS_PROCESS_TIMEOUT_MS = 120_000
const DEFAULT_HEADLESS_TERMINATION_GRACE_MS = 1_000
const ELECTRON_IPC_NAME_MAX_BYTES = 48

export type StandaloneEidoCliOptions = Readonly<{
  argv: readonly string[]
  environment: Readonly<Record<string, string | undefined>>
  platform: 'darwin' | 'win32'
  executablePath: string
  homeDirectory: string
  stdin: AsyncIterable<string | Uint8Array>
  stdout: ProfileJsonCliWriter
  stderr: ProfileJsonCliWriter
  createRequestId?: () => string
  createSessionId?: () => string
  liveClient?: ProfileLiveGatewayClient
  invokeHeadless?: (
    request: ProfileGatewayRequest,
    identity: EidoCliIdentity,
  ) => Promise<ProfileGatewayResponse>
  runHeadlessRaw?: (
    io: EidoCliRawIo,
    identity: EidoCliIdentity,
  ) => Promise<number>
  appVersion?: string
  headlessProcessTimeoutMs?: number
  headlessTerminationGraceMs?: number
}>

class HeadlessEidoFailed extends Data.TaggedError('HeadlessEidoFailed')<{
  message: string
}> {}

class HeadlessCauseWithheld extends Data.TaggedError('HeadlessCauseWithheld')<{
  cause: unknown
}> {}

type HeadlessFailure = HeadlessEidoFailed | HeadlessCauseWithheld

const withholdCause = (cause: unknown) => new HeadlessCauseWithheld({ cause })

type InvokeHeadless = (
  request: ProfileGatewayRequest,
  identity: EidoCliIdentity,
) => Effect.Effect<ProfileGatewayResponse, HeadlessFailure>

type RawBatch = Readonly<{ bytes: Uint8Array; request: ProfileGatewayRequest }>

type RunHeadlessRaw = (
  batch: RawBatch,
  io: EidoCliRawIo,
  identity: EidoCliIdentity,
) => Effect.Effect<number, HeadlessFailure | EidoCliOutputFailed>

export const runStandaloneEidoCli = (options: StandaloneEidoCliOptions): Promise<number> => (
  Effect.runPromise(runStandaloneEidoCliEffect(options).pipe(
    Effect.mapError(failure => failure.cause),
  ))
)

export const runStandaloneEidoCliEffect = Effect.fnUntraced(function* (
  options: StandaloneEidoCliOptions,
) {
  const installationPlan = planStandaloneInstallation(
    options.argv,
    options.platform,
    options.environment,
    options.homeDirectory,
  )
  if (!installationPlan.ok) {
    return yield* writeEidoCliUsageFailure(options, {
      code: 'cli.usage',
      message: 'The Eido Profile installation could not be resolved from this environment.',
      hint: 'Run `eido --help`. This command never accepts a Profile path or storage credentials.',
    })
  }
  const identityPlan = planEidoCliIdentity(
    installationPlan.argv,
    options.environment,
    options.createSessionId ?? randomUUID,
  )
  if (!identityPlan.ok) {
    return yield* writeEidoCliUsageFailure(options, {
      code: 'cli.usage',
      message: 'The --agent-client and --agent-session identity options are not valid.',
      hint: 'Each accepts one bounded single-line value. Run `eido --help`.',
    })
  }
  const helperName = options.platform === 'win32'
    ? 'eido-profile-live-gateway-helper.exe'
    : 'eido-profile-live-gateway-helper'
  const helperPath = path.join(path.dirname(options.executablePath), helperName)
  const liveClient = options.liveClient ?? createProfileLiveGatewayClient({
    installation: installationPlan.installation,
    platform: options.platform,
    helperPath,
  })
  const { invokeHeadless: injectedInvoke, runHeadlessRaw: injectedRaw } = options
  const headless = {
    platform: options.platform,
    executablePath: options.executablePath,
    environment: options.environment,
    proofRoot: installationPlan.proofRoot,
    processTimeoutMs: options.headlessProcessTimeoutMs,
    terminationGraceMs: options.headlessTerminationGraceMs,
  }
  const invokeHeadless: InvokeHeadless = injectedInvoke
    ? promisedHeadless(injectedInvoke)
    : (request, identity) => invokeHeadlessElectron({ ...headless, identity }, request)
  const runHeadlessRaw: RunHeadlessRaw = injectedRaw
    ? ({ bytes }, { stdout, stderr }, identity) => Effect.tryPromise({
        try: async () => injectedRaw({ stdin: exactInput(bytes), stdout, stderr }, identity),
        catch: withholdCause,
      })
    : (batch, io, identity) => runHeadlessElectronRaw({ ...headless, identity }, batch, io)
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => createProfileGatewaySession({
      openService: async () => profileServiceFailure('internal'),
    })),
    discovery => runEidoCliEffect({
      argv: identityPlan.argv,
      createRequestId: options.createRequestId ?? randomUUID,
      describeGateway: () => discovery.describeAgentCli(),
      stdin: options.stdin,
      stdout: options.stdout,
      stderr: options.stderr,
      ...(options.appVersion === undefined ? {} : { appVersion: options.appVersion }),
      invoke: request => routeRequest(liveClient, request, identityPlan.identity, invokeHeadless),
      runRaw: io => runStandaloneRaw(io, liveClient, identityPlan.identity, runHeadlessRaw),
    }),
    discovery => Effect.promise(() => discovery.close()),
  )
})

const promisedHeadless = (
  invoke: NonNullable<StandaloneEidoCliOptions['invokeHeadless']>,
): InvokeHeadless => (request, identity) => Effect.tryPromise({
  try: async () => invoke(request, identity),
  catch: withholdCause,
})

export const routeStandaloneRequest = (
  liveClient: ProfileLiveGatewayClient,
  request: ProfileGatewayRequest,
  identity: EidoCliIdentity,
  invokeHeadless: NonNullable<StandaloneEidoCliOptions['invokeHeadless']>,
): Promise<EidoCliInvoked> => Effect.runPromise(
  routeRequest(liveClient, request, identity, promisedHeadless(invokeHeadless)),
)

class LiveClientThrew extends Data.TaggedError('LiveClientThrew')<{ cause: unknown }> {}

type LiveRoute =
  | Readonly<{ kind: 'answered'; response: ProfileGatewayResponse; live: EidoCliInvoked['live'] }>
  | Readonly<{ kind: 'headless'; live: EidoCliInvoked['live'] }>

const failWith = (request: ProfileGatewayRequest, failure = profileServiceFailure('internal')) => (
  createProfileGatewayFailureResponse(request.requestId, failure)
)

const unconfirmedResponse = (request: ProfileGatewayRequest) => failWith(
  request,
  request.operation === 'run.submit' ? profileAgentRunSubmitOutcomeUnknownGatewayFailure() : undefined,
)

const askLiveEido = (
  liveClient: ProfileLiveGatewayClient,
  request: ProfileGatewayRequest,
  identity: EidoCliIdentity,
): Effect.Effect<LiveRoute> => Effect.tryPromise({
  try: async () => liveClient.invoke(request, identity),
  catch: cause => new LiveClientThrew({ cause }),
}).pipe(Effect.match({
  onFailure: (): LiveRoute => ({
    kind: 'answered',
    response: unconfirmedResponse(request),
    live: { state: 'unavailable', reason: 'client-error', admission: 'unknown', fallback: 'forbidden' },
  }),
  onSuccess: (live): LiveRoute => {
    if (live.state === 'served') {
      return { kind: 'answered', response: live.response, live: { state: 'served' } }
    }
    if (isProfileAgentRunGatewayOperation(request.operation)) {
      return {
        kind: 'answered',
        response: live.state === 'absent'
          ? failWith(request, profileAgentRunLiveRequiredGatewayFailure(request.operation))
          : unconfirmedResponse(request),
        live: { ...live, fallback: 'forbidden' },
      }
    }
    if (live.state === 'absent' && live.fallback === 'headless') {
      return { kind: 'headless', live: { ...live } }
    }
    return { kind: 'answered', response: failWith(request), live: { ...live } }
  },
}))

const routeRequest = Effect.fnUntraced(function* (
  liveClient: ProfileLiveGatewayClient,
  request: ProfileGatewayRequest,
  identity: EidoCliIdentity,
  invokeHeadless: InvokeHeadless,
): Effect.fn.Return<EidoCliInvoked> {
  const route = yield* askLiveEido(liveClient, request, identity)
  const live = Object.freeze(route.live)
  if (route.kind === 'answered') {
    return Object.freeze({ response: route.response, servedBy: 'live' as const, live })
  }
  const answer = yield* invokeHeadless(request, identity).pipe(
    Effect.flatMap(response => !response.ok && response.error.code === 'internal'
      ? Effect.fail(new HeadlessEidoFailed({ message: 'Headless Eido reported an internal failure.' }))
      : Effect.succeed({ response })),
    Effect.catch(failure => Effect.succeed({
      response: failWith(request),
      hint: headlessHint(failure),
    })),
  )
  return Object.freeze({ ...answer, servedBy: 'headless' as const, live })
})

class RawBatchInvalid extends Data.TaggedError('RawBatchInvalid') {}

const readRawBatch = Effect.fnUntraced(function* (
  stdin: AsyncIterable<string | Uint8Array>,
): Effect.fn.Return<RawBatch, RawBatchInvalid | EidoCliInputUnreadable | EidoCliInputTooLarge> {
  const bytes = yield* readEidoCliInput(stdin, PROFILE_JSON_CLI_LIMITS.maxInputBytes)
  const request = yield* Effect.try({
    try: () => minimallyValidGatewayRequest(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    ),
    catch: () => new RawBatchInvalid(),
  })
  return request ? { bytes, request } : yield* new RawBatchInvalid()
})

const runStandaloneRaw = (
  io: EidoCliRawIo,
  liveClient: ProfileLiveGatewayClient,
  identity: EidoCliIdentity,
  runHeadlessRaw: RunHeadlessRaw,
): Effect.Effect<number> => readRawBatch(io.stdin).pipe(Effect.matchEffect({
  onFailure: () => (
    writeRawOutcome(io, createProfileGatewayFailureResponse(null, profileServiceFailure('invalid')))
  ),
  onSuccess: Effect.fnUntraced(function* (batch) {
    const route = yield* askLiveEido(liveClient, batch.request, identity)
    if (route.kind === 'answered') return yield* writeRawOutcome(io, route.response)
    return yield* runHeadlessRaw(batch, io, identity).pipe(
      Effect.catch(failure => writeRawOutcome(io, failWith(batch.request), headlessHint(failure))),
    )
  }),
}))

const writeRawOutcome = Effect.fnUntraced(function* (
  io: Pick<EidoCliRawIo, 'stdout' | 'stderr'>,
  response: ProfileGatewayResponse,
  hint?: string,
) {
  yield* writeEidoCliOutput(io.stdout, `${JSON.stringify(response)}\n`)
  if (response.ok) return PROFILE_JSON_CLI_EXIT_CODES.success
  yield* writeEidoCliOutputIfPossible(
    io.stderr,
    `Eido Profile inspection failed (${response.error.code}).${hint ? ` ${hint}` : ''}\n`,
  )
  return profileJsonCliExitCodeFor(response.error.code)
}, Effect.orElseSucceed(() => PROFILE_JSON_CLI_EXIT_CODES.internal))

function headlessHint(failure: HeadlessFailure | EidoCliOutputFailed): string {
  const detail = failure._tag === 'HeadlessEidoFailed'
    ? failure.message
    : 'Headless Eido could not complete the request.'
  return `Eido desktop was unavailable. ${detail} Open Eido and check eido status.`
}

type HeadlessOptions = Readonly<{
  identity: EidoCliIdentity
  platform: 'darwin' | 'win32'
  executablePath: string
  environment: Readonly<Record<string, string | undefined>>
  proofRoot?: string
  processTimeoutMs?: number
  terminationGraceMs?: number
}>

const invokeHeadlessElectron = Effect.fnUntraced(function* (
  input: HeadlessOptions,
  request: ProfileGatewayRequest,
) {
  const { response, code } = yield* runHeadlessChild(input, JSON.stringify(request))
  const failed = !response.ok && response.error.code === 'internal'
  if (failed && response.requestId === null) {
    return yield* new HeadlessEidoFailed({
      message: `Headless Eido failed during startup (exit ${code}). Check the CLI installation.`,
    })
  }
  if (response.requestId !== request.requestId) return yield* uncorrelatedReply(code)
  if (failed) {
    return yield* new HeadlessEidoFailed({
      message: `Headless Eido reported an internal failure (exit ${code}).`,
    })
  }
  return response
})

const uncorrelatedReply = (code: number) => new HeadlessEidoFailed({
  message: `Headless Eido returned an uncorrelated response (exit ${code}).`,
})

const runHeadlessElectronRaw = Effect.fnUntraced(function* (
  input: HeadlessOptions,
  { bytes, request }: RawBatch,
  io: EidoCliRawIo,
) {
  const { stdout, response, code } = yield* runHeadlessChild(input, bytes)
  if (response.requestId !== null && response.requestId !== request.requestId) {
    return yield* uncorrelatedReply(code)
  }
  yield* writeEidoCliOutput(io.stdout, stdout)
  if (!response.ok) {
    const hint = response.error.code === 'internal'
      ? ` ${headlessHint(new HeadlessEidoFailed({ message: `Headless Eido exited with code ${code}.` }))}`
      : ''
    yield* writeEidoCliOutputIfPossible(
      io.stderr,
      `Eido Profile inspection failed (${response.error.code}).${hint}\n`,
    )
  }
  return code
})

const runHeadlessChild = Effect.fnUntraced(function* (input: HeadlessOptions, bytes: string | Uint8Array) {
  const { timeout, grace } = yield* Effect.try({
    try: () => ({
      timeout: requireHeadlessTimeout(input.processTimeoutMs ?? DEFAULT_HEADLESS_PROCESS_TIMEOUT_MS),
      grace: requireHeadlessTimeout(input.terminationGraceMs ?? DEFAULT_HEADLESS_TERMINATION_GRACE_MS),
    }),
    catch: withholdCause,
  })
  const electronPath = yield* Effect.tryPromise({
    try: () => resolvePackagedElectronPath(input.platform, input.executablePath),
    catch: () => new HeadlessEidoFailed({
      message: 'Could not locate the packaged Eido executable. Check the CLI installation.',
    }),
  })
  const env = createStandaloneHeadlessEnvironment(input.environment, input.identity)
  const exchange = Effect.acquireUseRelease(
    startHeadlessChild(electronPath, input.proofRoot, env, bytes),
    ({ ended, received }) => Effect.promise(() => ended).pipe(
      Effect.timeoutOption(timeout),
      Effect.map(inTime => ({ inTime, received })),
    ),
    started => stopHeadlessChild(started, grace),
  ).pipe(Effect.flatMap(({ inTime, received }) => Option.match(inTime, {
    onSome: Effect.flatMap(ending => readHeadlessReply(input.platform, ending)),
    onNone: () => readHeadlessReply(input.platform, {
      stdout: received(), diagnostics: false, code: null, signal: null,
    }).pipe(Effect.mapError(() => new HeadlessEidoFailed({ message: 'Headless Eido timed out.' }))),
  })))
  if (input.platform !== 'darwin') return yield* exchange

  const temp = environmentValue(input.environment, 'TMPDIR')
  const root = temp && path.isAbsolute(temp) && !temp.includes('\0') ? temp : tmpdir()
  env.TMPDIR = root
  const socketPathBytes = Buffer.byteLength(root, 'utf8') + 1 + ELECTRON_IPC_NAME_MAX_BYTES
  if (input.proofRoot || socketPathBytes <= PROFILE_LIVE_GATEWAY_UNIX_PATH_MAX_BYTES) return yield* exchange
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => mkdtemp('/tmp/eido-'), catch: withholdCause }),
    (scratch) => {
      env.TMPDIR = scratch
      return exchange
    },
    removeScratchIfPossible,
  )
})

const removeScratchIfPossible = (scratch: string) => Effect.ignore(
  Effect.tryPromise(() => rm(scratch, { recursive: true, force: true })),
)

type HeadlessEnding = Readonly<{
  stdout: Uint8Array
  diagnostics: boolean
  code: number | null
  signal: NodeJS.Signals | null
}>

type StartedHeadlessChild = Readonly<{
  child: ChildProcessWithoutNullStreams
  settled: Promise<void>
  ended: Promise<Effect.Effect<HeadlessEnding, HeadlessFailure>>
  received: () => Uint8Array
}>

const startHeadlessChild = (
  electronPath: string,
  proofRoot: string | undefined,
  env: NodeJS.ProcessEnv,
  bytes: string | Uint8Array,
) => Effect.try({
  try: (): StartedHeadlessChild => {
    const child = spawn(electronPath, [
      '--eido-profile-json',
      ...(proofRoot === undefined ? [] : [`${PROFILE_PROOF_ROOT_ARGUMENT}${proofRoot}`]),
    ], {
      cwd: path.dirname(electronPath), env, shell: false,
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    })
    const exit = new Promise<Pick<HeadlessEnding, 'code' | 'signal'>>((resolve, reject) => {
      child.once('error', () => reject(new HeadlessEidoFailed({ message: 'Headless Eido failed to start.' })))
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    const chunks: Uint8Array[] = []
    const ended = Promise.all([
      collectBoundedStream(child.stdout, PROFILE_JSON_CLI_LIMITS.maxOutputBytes + 2, chunks),
      drainDiagnostics(child.stderr),
      exit,
    ]).then(
      ([stdout, diagnostics, { code, signal }]) => Effect.succeed({ stdout, diagnostics, code, signal }),
      (error: unknown) => Effect.fail(error instanceof HeadlessEidoFailed ? error : withholdCause(error)),
    )
    child.stdin.on('error', () => child.stdin.destroy())
    child.stdin.end(bytes)
    return { child, ended, received: () => Buffer.concat(chunks), settled: exit.then(() => undefined, () => undefined) }
  },
  catch: withholdCause,
})

const stopHeadlessChild = Effect.fnUntraced(function* (
  { child, settled }: StartedHeadlessChild,
  graceMs: number,
) {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (child.exitCode === null && child.signalCode === null) yield* signalIfPossible(child, signal)
    const stopped = yield* Effect.promise(() => settled).pipe(Effect.timeoutOption(graceMs))
    if (Option.isSome(stopped)) return
  }
  yield* Effect.sync(() => {
    child.stdin.destroy()
    child.stdout.destroy()
    child.stderr.destroy()
    child.unref()
  })
})

const signalIfPossible = (child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals) => (
  Effect.ignore(Effect.try(() => child.kill(signal)))
)

const readHeadlessReply = Effect.fnUntraced(function* (
  platform: 'darwin' | 'win32',
  { stdout, diagnostics, code, signal }: HeadlessEnding,
) {
  const invalid = () => new HeadlessEidoFailed({
    message: signal ? `Headless Eido stopped on ${signal}.`
      : code === null ? 'Headless Eido exited without a status code.'
        : `Headless Eido exited with code ${code} without a valid response.`
          + (diagnostics ? ' Child diagnostics were withheld for privacy.' : ''),
  })
  const normalized = platform === 'win32' && stdout[0] === 13 && stdout[1] === 10
    ? stdout.subarray(2) : stdout
  const { line, response } = yield* Effect.try({
    try: () => {
      const line = new TextDecoder('utf-8', { fatal: true }).decode(normalized)
      return { line, response: JSON.parse(line) as unknown }
    },
    catch: invalid,
  })
  if (!isGatewayResponse(response)) return yield* invalid()
  return {
    stdout: line,
    response,
    code: response.ok ? PROFILE_JSON_CLI_EXIT_CODES.success : profileJsonCliExitCodeFor(response.error.code),
  }
})

async function resolvePackagedElectronPath(
  platform: 'darwin' | 'win32',
  cliExecutablePath: string,
): Promise<string> {
  const resolved = await realpath(cliExecutablePath).catch(() => cliExecutablePath)
  const binDirectory = path.dirname(resolved)
  const applicationDirectory = path.resolve(binDirectory, '..', '..')
  if (platform === 'darwin') {
    const macosDirectory = path.join(applicationDirectory, 'MacOS')
    const entries = await readdir(macosDirectory)
    const candidates: string[] = []
    for (const entry of entries) {
      const candidate = path.join(macosDirectory, entry)
      const file = await stat(candidate)
      if (file.isFile() && (file.mode & 0o111) !== 0) candidates.push(candidate)
    }
    const bundleName = path.basename(path.dirname(applicationDirectory), '.app')
    const primary = path.join(macosDirectory, bundleName)
    if (candidates.includes(primary)) return primary
    if (candidates.length !== 1) throw new Error('Packaged Eido executable was ambiguous')
    return candidates[0]!
  }
  const entries = await readdir(applicationDirectory)
  const candidates = entries.filter((entry) => (
    /\.exe$/i.test(entry)
      && !/^eido-profile-mcp\.exe$/i.test(entry)
      && !/^uninstall\s/i.test(entry)
  ))
  if (candidates.length !== 1) throw new Error('Packaged Eido executable was ambiguous')
  return path.join(applicationDirectory, candidates[0]!)
}

function planStandaloneInstallation(
  argv: readonly string[],
  platform: 'darwin' | 'win32',
  environment: Readonly<Record<string, string | undefined>>,
  homeDirectory: string,
): Readonly<{
  ok: true
  argv: readonly string[]
  installation: ProfileInstallation
  proofRoot?: string
}> | Readonly<{ ok: false }> {
  const proofArguments = argv.filter((argument) => argument.startsWith(PROFILE_PROOF_ROOT_ARGUMENT))
  if (proofArguments.length > 1) return { ok: false }
  const proofRoot = proofArguments[0]?.slice(PROFILE_PROOF_ROOT_ARGUMENT.length)
  if (proofRoot === '') return { ok: false }
  const appData = platform === 'darwin'
    ? path.join(homeDirectory, 'Library', 'Application Support')
    : environmentValue(environment, 'APPDATA')
  if (!appData || !path.isAbsolute(appData)) return { ok: false }
  try {
    return Object.freeze({
      ok: true as const,
      argv: Object.freeze(argv.filter((argument) => !argument.startsWith(PROFILE_PROOF_ROOT_ARGUMENT))),
      installation: resolveProfileInstallation({
        appData,
        ...(proofRoot === undefined ? {} : { proofRoot }),
      }),
      ...(proofRoot === undefined ? {} : { proofRoot }),
    })
  } catch {
    return { ok: false }
  }
}

export function createStandaloneHeadlessEnvironment(
  source: Readonly<Record<string, string | undefined>>,
  identity: EidoCliIdentity,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = Object.create(null)
  const allowed = ['APPDATA', 'HOME', 'LOCALAPPDATA', 'USERPROFILE', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
  for (const key of allowed) {
    const value = environmentValue(source, key)
    if (value && !value.includes('\0')) environment[key] = value
  }
  environment.EIDO_AGENT_CLIENT = identity.client
  environment.EIDO_AGENT_SESSION_ID = identity.sessionId
  return environment
}

function environmentValue(
  source: Readonly<Record<string, string | undefined>>,
  expected: string,
): string | undefined {
  const actual = Object.keys(source).find((key) => key.toUpperCase() === expected.toUpperCase())
  return actual === undefined ? undefined : source[actual]
}

async function* exactInput(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes
}

async function collectBoundedStream(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
  chunks: Uint8Array[],
): Promise<Uint8Array> {
  let total = 0
  for await (const chunk of stream) {
    chunks.push(chunk)
    total += chunk.byteLength
    if (total > maxBytes) throw new HeadlessEidoFailed({ message: 'Headless Eido exceeded the response byte limit.' })
  }
  return Buffer.concat(chunks)
}

async function drainDiagnostics(stream: AsyncIterable<Uint8Array>): Promise<boolean> {
  let seen = false
  for await (const bytes of stream) if (bytes.length) seen = true
  return seen
}

function requireHeadlessTimeout(candidate: number): number {
  if (!Number.isSafeInteger(candidate) || candidate <= 0 || candidate > 120_000) {
    throw new Error('Headless Eido process timeout was invalid')
  }
  return candidate
}

function minimallyValidGatewayRequest(candidate: unknown): ProfileGatewayRequest | undefined {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined
  const record = candidate as Record<string, unknown>
  return record.version === 1
    && typeof record.requestId === 'string'
    && typeof record.operation === 'string'
    && record.params !== null
    && typeof record.params === 'object'
    && !Array.isArray(record.params)
    ? candidate as ProfileGatewayRequest
    : undefined
}

function isGatewayResponse(candidate: unknown): candidate is ProfileGatewayResponse {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  if (record.version !== 1 || typeof record.ok !== 'boolean') return false
  if (record.ok) return typeof record.requestId === 'string' && !!record.result
    && typeof record.result === 'object' && !Array.isArray(record.result)
  const error = record.error as Record<string, unknown> | undefined
  const code = error?.code as ProfileServiceErrorCode
  if (!error || !PROFILE_SERVICE_ERROR_CODES.includes(code)) return false
  const expected = PROFILE_SERVICE_FAILURE_CONTRACTS[code]
  return (record.requestId === null || typeof record.requestId === 'string')
    && Object.keys(record).every(key => ['version', 'requestId', 'ok', 'error'].includes(key))
    && Object.keys(error).every(key => [
      'code', 'message', 'retryable', 'currentRevision', 'supportedVersions', 'supportedGatewayProtocolVersion',
    ].includes(key))
    && error.message === expected.message && error.retryable === expected.retryable
    && (error.currentRevision === undefined || Number.isSafeInteger(error.currentRevision))
    && (error.supportedGatewayProtocolVersion === undefined || Number.isSafeInteger(error.supportedGatewayProtocolVersion))
    && (error.supportedVersions === undefined || (error.supportedVersions !== null
      && typeof error.supportedVersions === 'object'
      && Object.entries(error.supportedVersions).every(([key, value]) =>
        Object.hasOwn(PROFILE_CONTRACT_VERSIONS, key) && Number.isSafeInteger(value))))
}
