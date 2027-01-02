import type { ChildProcess } from 'node:child_process'
import crossSpawn from 'cross-spawn'
import { Context, Data, Deferred, Effect, Exit, Option } from 'effect'
import { constants } from 'node:fs'
import { access, chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_LOCAL_HARNESS_SETTINGS, type LocalHarnessId } from '../src/brain/aiProviderTypes'
import { callsFailingAs } from '../src/shared/promiseBoundary'
import { harnessEnvironment } from './harnessEnvironment'
import { hasNotExited, processExists, sendSignal, stopWindowsToolOnly, stopWindowsTree, waitUntilGone } from './processTree'

import { cliModelList, type CliModel, type CliSetupAction, type CliSetupResult } from './cliSetupBridgeContract'
export type { CliSetupAction, CliSetupResult } from './cliSetupBridgeContract'

export const CLI_SETUP_INSTALL_SOURCES: Readonly<Record<LocalHarnessId, Readonly<{ darwin: string; win32: string }>>> = Object.freeze({
  'claude-code': Object.freeze({ darwin: 'https://claude.ai/install.sh', win32: 'Anthropic.ClaudeCode' }),
  codex: Object.freeze({ darwin: 'https://chatgpt.com/codex/install.sh', win32: 'OpenAI.Codex' }),
  antigravity: Object.freeze({ darwin: 'https://antigravity.google/cli/install.sh', win32: 'Google.AntigravityCLI' }),
})

const MAC_INSTALL_REDIRECTS: Readonly<Record<LocalHarnessId, string>> = {
  'claude-code': 'https://downloads.claude.ai/claude-code-releases/bootstrap.sh',
  codex: 'https://releases.openai.com/codex/install.sh',
  antigravity: CLI_SETUP_INSTALL_SOURCES.antigravity.darwin,
}

const ACTION_TIMEOUT_MS: Readonly<Record<CliSetupAction, number>> = { status: 15_000, login: 300_000, install: 300_000, update: 600_000 }
const VERSION_TIMEOUT_MS = 15_000
const MAX_STATUS_BYTES = 32 * 1024
const MAX_MODELS_BYTES = 1024 * 1024
const MODELS_TIMEOUT_MS = 20_000
const MAX_INSTALLER_BYTES = 2 * 1024 * 1024
const TERMINATE_GRACE_MS = 500
const TERMINATE_JOIN_MS = 1_500

const ReportStillRunning = Context.Reference<() => void>('eido/cliSetup/ReportStillRunning', {
  defaultValue: () => () => undefined,
})

type ProcessResult = Readonly<{
  kind: 'exited'
  code: number | null
  stdout: string
  stderr: string
}> | Readonly<{ kind: 'missing' | 'failed' }>

export class SetupInterrupted extends Data.TaggedError('SetupInterrupted')<{ message: string }> {}

class SetupFilesUnavailable extends Data.TaggedError('SetupFilesUnavailable')<{ cause: unknown }> {}

class WinGetUnavailable extends Data.TaggedError('WinGetUnavailable') {}

class InstallerUnreachable extends Data.TaggedError('InstallerUnreachable')<{ cause: unknown }> {}

class InstallerRefused extends Data.TaggedError('InstallerRefused')<{
  reason: 'location' | 'redirect' | 'too-many-redirects' | 'response' | 'too-large' | 'content'
}> {}

class CommandNotStarted extends Data.TaggedError('CommandNotStarted')<{ missing: boolean }> {}

const files = callsFailingAs(SetupFilesUnavailable)

const aborted = (signal: AbortSignal) => Effect.callback<void>((resume) => {
  if (signal.aborted) return resume(Effect.void)
  const onAbort = () => resume(Effect.void)
  signal.addEventListener('abort', onAbort, { once: true })
  return Effect.sync(() => signal.removeEventListener('abort', onAbort))
})

const stopWhenAborted = <B, E2>(signal: AbortSignal, answer: Effect.Effect<B, E2>) =>
  <A, E>(self: Effect.Effect<A, E>): Effect.Effect<A | B, E | E2> => (
    Effect.raceFirst(Effect.andThen(aborted(signal), answer), self)
  )

const isRunnable = Effect.fnUntraced(function* (candidate: string, mode: number) {
  if (!(yield* files(() => stat(candidate))).isFile()) return false
  yield* files(() => access(candidate, mode))
  return true
})

const findDefaultCliCommand = Effect.fnUntraced(function* (provider: LocalHarnessId, environment: NodeJS.ProcessEnv) {
  const windows = process.platform === 'win32'
  const paths = windows ? path.win32 : path.posix
  const command = DEFAULT_LOCAL_HARNESS_SETTINGS[provider].command
  const extensions = windows ? ['.com', '.exe', '.bat', '.cmd'] : ['']
  for (const entry of (environment.PATH ?? '').split(paths.delimiter)) {
    const directory = entry.trim().replace(/^"(.*)"$/, '$1')
    if (!paths.isAbsolute(directory) || (windows && !fullyQualifiedWindowsPath(directory))) continue
    for (const extension of extensions) {
      const candidate = paths.join(directory, `${command}${extension}`)
      const runnable = yield* isRunnable(candidate, windows ? constants.F_OK : constants.X_OK).pipe(
        Effect.catchTag('SetupFilesUnavailable', () => Effect.succeed(false)),
      )
      if (runnable) return candidate
    }
  }
  return undefined
})

export function resolveDefaultCliCommand(provider: LocalHarnessId, environment?: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string | undefined> {
  const search = Effect.suspend(() => findDefaultCliCommand(provider, environment ?? harnessEnvironment()))
  return Effect.runPromise(signal
    ? search.pipe(stopWhenAborted(signal, Effect.fail(new SetupInterrupted({ message: 'Setup interrupted' }))))
    : search)
}

const logIn = Effect.fnUntraced(function* (provider: LocalHarnessId, directory: string, environment: NodeJS.ProcessEnv) {
  const command = yield* findDefaultCliCommand(provider, environment)
  if (!command) return 'missing'
  const login = yield* runProcess(command, provider === 'claude-code' ? ['auth', 'login'] : ['login'], directory, environment, 'login')
  if (login.kind === 'missing') return 'missing'
  return login.kind === 'exited' && login.code === 0 ? 'ready' : 'failed'
})

const install = Effect.fnUntraced(function* (provider: LocalHarnessId, directory: string, environment: NodeJS.ProcessEnv) {
  let command: string
  let args: string[]
  if (process.platform === 'darwin') {
    const script = yield* downloadInstaller(provider)
    const installer = path.join(directory, 'installer.sh')
    yield* files(() => writeFile(installer, script, { flag: 'wx', mode: 0o600 }))
    command = '/bin/bash'
    args = [installer]
  } else if (process.platform === 'win32') {
    const winget = wingetProgram(environment)
    if (!winget) return yield* new WinGetUnavailable()
    command = winget
    args = ['install', '--id', CLI_SETUP_INSTALL_SOURCES[provider].win32, '--exact', '--source', 'winget', '--scope', 'user', '--no-upgrade', '--silent', '--disable-interactivity']
  } else return 'failed'
  const installed = yield* runProcess(command, args, directory, { ...environment, CODEX_NON_INTERACTIVE: '1' }, 'install')
  return installed.kind === 'exited' && installed.code === 0 ? 'installed' : 'failed'
})

const installedVersion = (command: string, directory: string, environment: NodeJS.ProcessEnv) => (
  runProcess(command, ['--version'], directory, environment, 'status').pipe(
    Effect.timeoutOption(VERSION_TIMEOUT_MS),
    Effect.map(Option.match({
      onNone: () => undefined,
      onSome: (result) => result.kind === 'exited' && result.code === 0 ? result.stdout.trim() : undefined,
    })),
  )
)

function wingetProgram(environment: NodeJS.ProcessEnv): string | undefined {
  const localAppData = environment.LOCALAPPDATA
  return localAppData && fullyQualifiedWindowsPath(localAppData)
    ? path.win32.join(localAppData, 'Microsoft', 'WindowsApps', 'winget.exe') : undefined
}

const succeeded = (result: ProcessResult) => result.kind === 'exited' && result.code === 0

const update = Effect.fnUntraced(function* (provider: LocalHarnessId, directory: string, environment: NodeJS.ProcessEnv) {
  const command = yield* findDefaultCliCommand(provider, environment)
  if (!command) return 'missing'
  const before = yield* installedVersion(command, directory, environment)
  const updater = yield* runProcess(command, ['update'], directory, { ...environment, CODEX_NON_INTERACTIVE: '1' }, 'update')
  const changed = (last: ProcessResult) => Effect.gen(function* () {
    const current = yield* findDefaultCliCommand(provider, environment)
    const after = current && (yield* installedVersion(current, directory, environment))
    return Boolean(after && (before ? after !== before : succeeded(last)))
  })
  const winget = process.platform === 'win32' && provider !== 'antigravity' && /\\Microsoft\\WinGet\\/i.test(command)
    ? wingetProgram(environment) : undefined
  if ((before || !winget) && (yield* changed(updater))) return 'ready'
  if (winget) {
    const upgrade = yield* runProcess(winget, ['upgrade', '--id', CLI_SETUP_INSTALL_SOURCES[provider].win32, '--exact', '--source', 'winget', '--silent', '--disable-interactivity'], directory, environment, 'update')
    if (yield* changed(upgrade)) return 'ready'
  }
  return succeeded(updater) ? 'unchanged' : 'failed'
})

const performSetup = Effect.fnUntraced(function* (provider: LocalHarnessId, action: CliSetupAction, directory: string) {
  yield* files(() => chmod(directory, 0o700))
  const environment = harnessEnvironment()
  if (action === 'status') return yield* checkStatus(provider, directory, environment)
  if (action === 'login') return yield* logIn(provider, directory, environment)
  if (action === 'update') return yield* update(provider, directory, environment)
  return yield* install(provider, directory, environment)
})

export function runCliSetup(
  provider: LocalHarnessId, action: CliSetupAction, signal: AbortSignal, onStopping: () => void = () => undefined,
): Promise<CliSetupResult> {
  const failed = () => Effect.succeed<CliSetupResult>('failed')
  let stillRunning = false
  const setup = Effect.acquireUseRelease(
    Effect.interruptible(createPrivateDirectory('eido-cli-setup-')),
    (directory) => performSetup(provider, action, directory),
    removePrivateDirectoryIfPossible,
  )
  return Effect.runPromise(Effect.raceAllFirst([
    Effect.as(aborted(signal), 'cancelled' as const),
    Effect.sleep(ACTION_TIMEOUT_MS[action]).pipe(Effect.andThen(Effect.sync(onStopping)), Effect.as('timeout' as const)),
    setup.pipe(Effect.catch(failed), Effect.catchDefect(failed)),
  ]).pipe(
    Effect.provideService(ReportStillRunning, () => { stillRunning = true }),
    Effect.map((result): CliSetupResult => stillRunning ? 'still-running' : result),
  ))
}

const antigravityVersions = new Map<string, string>()

export async function antigravityVersion(command: string, environment: NodeJS.ProcessEnv, signal: AbortSignal, onStillRunning: () => void = () => undefined): Promise<string | undefined> {
  if (!path.isAbsolute(command)) return undefined
  const installed = await stat(command).then(({ mtimeMs, size }) => `${command}|${mtimeMs}|${size}`, () => undefined)
  const known = installed && antigravityVersions.get(installed)
  if (known) return known
  const limit = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  const version = await Effect.runPromise(runProcess(command, ['--version'], os.tmpdir(), environment, 'status').pipe(
    Effect.map((result) => result.kind === 'exited' && result.code === 0 ? result.stdout.trim() : undefined),
    stopWhenAborted(limit, Effect.undefined),
    Effect.provideService(ReportStillRunning, onStillRunning),
  ))
  if (installed && version) antigravityVersions.set(installed, version)
  return version
}

type Conversation = Readonly<{ input: string; answered: (stdout: string) => boolean }>

const jsonLines = (stdout: string): Record<string, any>[] => stdout.split('\n').flatMap(line => {
  try {
    const value: unknown = JSON.parse(line)
    return value && typeof value === 'object' && !Array.isArray(value) ? [value] : []
  } catch { return [] }
})

const MODEL_SOURCES: Readonly<Record<LocalHarnessId, Readonly<{
  args: string[]
  input?: readonly unknown[]
  read: (stdout: string) => unknown
}>>> = {
  'claude-code': {
    args: ['-p', '--safe-mode', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    input: [{ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }],
    read: stdout => jsonLines(stdout).find(line => line.type === 'control_response')
      ?.response?.response?.models?.map?.((model: any) => ({ id: model?.value, name: model?.displayName })),
  },
  codex: {
    args: ['app-server', '--listen', 'stdio://'],
    input: [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'eido', version: '1' } } },
      { method: 'initialized' },
      { id: 2, method: 'model/list', params: {} },
    ],
    read: stdout => jsonLines(stdout).find(line => line.id === 2)?.result?.data
      ?.filter?.((model: any) => !model?.hidden).map((model: any) => ({ id: model?.id, name: model?.displayName })),
  },
  antigravity: {
    args: ['models'],
    read: stdout => stdout.split('\n').map(line => line.split('\t')).filter(line => line.length === 2)
      .map(([id, name]) => ({ id: id.trim(), name })),
  },
}

export function listCliModels(provider: LocalHarnessId, signal: AbortSignal): Promise<readonly CliModel[]> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(MODELS_TIMEOUT_MS)])
  return Effect.runPromise(Effect.gen(function* () {
    const environment = harnessEnvironment()
    const command = yield* findDefaultCliCommand(provider, environment).pipe(
      stopWhenAborted(limit, Effect.fail(new SetupInterrupted({ message: 'Setup interrupted' }))),
    )
    if (!command) return []
    const { args, input, read } = MODEL_SOURCES[provider]
    return yield* Effect.acquireUseRelease(
      createPrivateDirectory('eido-cli-models-'),
      (directory) => runProcess(command, args, directory, environment, 'status', input && {
        input: input.map(message => JSON.stringify(message) + '\n').join(''),
        answered: stdout => read(stdout) !== undefined,
      }, MAX_MODELS_BYTES).pipe(
        Effect.map((result) => result.kind === 'exited' && (input || result.code === 0) ? cliModelList(read(result.stdout)) : []),
        stopWhenAborted(limit, Effect.succeed([])),
      ),
      removePrivateDirectoryIfPossible,
    )
  }))
}

const checkStatus = Effect.fnUntraced(function* (provider: LocalHarnessId, directory: string, environment: NodeJS.ProcessEnv) {
  const command = yield* findDefaultCliCommand(provider, environment)
  if (!command) return 'missing'
  const args = provider === 'claude-code' ? ['auth', 'status', '--json'] : provider === 'codex' ? ['login', 'status'] : ['login', '--status']
  return statusFrom(provider, yield* runProcess(command, args, directory, environment, 'status'))
})

function statusFrom(provider: LocalHarnessId, result: ProcessResult): CliSetupResult {
  if (result.kind === 'missing') return 'missing'
  if (result.kind !== 'exited') return 'unknown'
  if (provider === 'claude-code') {
    try {
      const status: unknown = JSON.parse(result.stdout.trim())
      if (status && typeof status === 'object' && 'loggedIn' in status) {
        if (status.loggedIn === true && result.code === 0) return 'ready'
        if (status.loggedIn === false && result.code === 1) return 'signed-out'
      }
    } catch { }
    return 'unknown'
  }
  if (result.code === 0) return 'ready'
  if (provider === 'antigravity' && result.code === 1) {
    const diagnostic = `${result.stdout}\n${result.stderr}`
    if (/(?:unknown|unrecognized|unsupported|invalid)\s+(?:flag|option|argument|command)|flag provided but not defined/i.test(diagnostic)) return 'unknown'
    return 'signed-out'
  }
  if (provider === 'codex' && result.code === 1 && /^not logged in\s*$/im.test(`${result.stdout}\n${result.stderr}`)) return 'signed-out'
  return 'unknown'
}

const network = callsFailingAs(InstallerUnreachable)

const discardUnreadDownload = (stream: { cancel(): Promise<void> } | null) => {
  void stream?.cancel().catch(() => undefined)
}

const readInstaller = (body: ReadableStream<Uint8Array>) => Effect.acquireUseRelease(
  Effect.sync(() => body.getReader()),
  Effect.fnUntraced(function* (reader) {
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = yield* network(() => reader.read())
      if (done) return Buffer.concat(chunks)
      size += value.byteLength
      if (size > MAX_INSTALLER_BYTES) return yield* new InstallerRefused({ reason: 'too-large' })
      chunks.push(value)
    }
  }),
  (reader, exit) => Effect.sync(() => {
    if (Exit.isFailure(exit)) discardUnreadDownload(reader)
    reader.releaseLock()
  }),
)

function isShellScript(script: Buffer): boolean {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(script).trimStart()
  return script.length > 0 && text !== '' && !script.includes(0) && !/^\s*(?:<|\{|\[\s*[\{"\d])/u.test(text)
    && /^#!\s*\/(?:bin\/(?:ba)?sh|usr\/bin\/env\s+(?:ba)?sh)(?:\s|$)/.test(text)
}

const downloadInstaller = Effect.fnUntraced(function* (provider: LocalHarnessId) {
  const allowed = new Set([CLI_SETUP_INSTALL_SOURCES[provider].darwin, MAC_INSTALL_REDIRECTS[provider]])
  let url = CLI_SETUP_INSTALL_SOURCES[provider].darwin
  for (let redirect = 0; redirect <= 3; redirect++) {
    if (!allowed.has(url) || new URL(url).protocol !== 'https:') return yield* new InstallerRefused({ reason: 'location' })
    const response = yield* network((signal) => fetch(url, { signal, redirect: 'manual', credentials: 'omit', cache: 'no-store' }))
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      discardUnreadDownload(response.body)
      const next = location && URL.canParse(location, url) ? new URL(location, url).href : undefined
      if (!next) return yield* new InstallerRefused({ reason: 'redirect' })
      url = next
      continue
    }
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    const length = response.headers.get('content-length')
    if (response.status !== 200 || !response.body
      || !contentType || !['text/plain', 'text/x-sh', 'application/x-sh', 'application/octet-stream', 'text/x-shellscript'].includes(contentType)
      || (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_INSTALLER_BYTES))) {
      discardUnreadDownload(response.body)
      return yield* new InstallerRefused({ reason: 'response' })
    }
    const script = yield* readInstaller(response.body)
    const accepted = yield* Effect.try({
      try: () => isShellScript(script),
      catch: () => new InstallerRefused({ reason: 'content' }),
    })
    if (!accepted) return yield* new InstallerRefused({ reason: 'content' })
    return script
  }
  return yield* new InstallerRefused({ reason: 'too-many-redirects' })
})

const startProcess = Effect.fnUntraced(function* (
  command: string,
  args: string[],
  directory: string,
  environment: NodeJS.ProcessEnv,
  action: CliSetupAction,
  conversation: Conversation | undefined,
  maxBytes: number,
) {
  const child: ChildProcess = yield* Effect.try({
    try: () => crossSpawn(command, args, { cwd: directory, env: environment, shell: false, stdio: action === 'status' ? [conversation ? 'pipe' : 'ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', 'ignore'], detached: process.platform !== 'win32', windowsHide: true }),
    catch: (cause) => new CommandNotStarted({ missing: (cause as NodeJS.ErrnoException).code === 'ENOENT' }),
  })
  const stop = yield* Effect.cached(terminate(child, environment, action === 'login' ? 'process' : 'tree'))
  const closed = Deferred.makeUnsafe<void>()
  const outcome = Deferred.makeUnsafe<ProcessResult>()
  const settle = (result: ProcessResult) => { Deferred.doneUnsafe(outcome, Effect.succeed(result)) }
  const close = (result: ProcessResult) => {
    Deferred.doneUnsafe(closed, Effect.void)
    settle(result)
  }
  child.once('exit', () => {
    if (action !== 'login' && process.platform !== 'win32') Effect.runFork(stop)
  })
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  let size = 0
  const capture = (destination: Buffer[]) => (chunk: Buffer | string) => {
    if (action !== 'status') return
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.byteLength
    if (size > maxBytes) { settle({ kind: 'failed' }); return }
    destination.push(bytes)
    if (conversation && destination === stdout && bytes.includes(10)) {
      const text = Buffer.concat(stdout).toString('utf8')
      const complete = text.slice(0, text.lastIndexOf('\n'))
      if (conversation.answered(complete)) settle({ kind: 'exited', code: 0, stdout: complete, stderr: '' })
    }
  }
  child.stdout?.on('data', capture(stdout))
  child.stderr?.on('data', capture(stderr))
  child.once('error', (error: NodeJS.ErrnoException) => {
    if (!child.pid) close({ kind: error.code === 'ENOENT' ? 'missing' : 'failed' })
    else settle({ kind: 'failed' })
  })
  if (action === 'login') child.once('exit', (code) => close({ kind: 'exited', code, stdout: '', stderr: '' }))
  child.once('close', (code) => close({ kind: 'exited', code, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') }))
  if (conversation) {
    child.stdin?.on('error', () => undefined)
    child.stdin?.write(conversation.input)
  }
  return { child, stop, closed, outcome }
})

const runProcess = (
  command: string,
  args: string[],
  directory: string,
  environment: NodeJS.ProcessEnv,
  action: CliSetupAction,
  conversation?: Conversation,
  maxBytes = MAX_STATUS_BYTES,
): Effect.Effect<ProcessResult> => Effect.acquireUseRelease(
  startProcess(command, args, directory, environment, action, conversation, maxBytes),
  ({ outcome }) => Deferred.await(outcome),
  ({ child, stop, closed }, exit) => Effect.gen(function* () {
    const endedByItself = Exit.isSuccess(exit) && exit.value.kind === 'exited' && !conversation
    if (!endedByItself) {
      const stopped = yield* stop
      const joined = yield* Deferred.await(closed).pipe(Effect.timeoutOption(TERMINATE_JOIN_MS))
      if (!stopped || Option.isNone(joined)) (yield* ReportStillRunning)()
    } else if (action !== 'login' && process.platform !== 'win32') yield* stop
  }).pipe(Effect.ensuring(Effect.sync(() => {
    child.stdin?.destroy()
    child.stdout?.destroy()
    child.stderr?.destroy()
  }))),
).pipe(Effect.catchTag('CommandNotStarted', ({ missing }) => Effect.succeed<ProcessResult>({ kind: missing ? 'missing' : 'failed' })))

const terminate = Effect.fnUntraced(function* (child: ChildProcess, environment: NodeJS.ProcessEnv, scope: 'tree' | 'process') {
  if (!child.pid) return true
  const active = () => hasNotExited(child)
  if (process.platform === 'win32') {
    if (!active()) return true
    if (scope === 'process') {
      return yield* stopWindowsToolOnly(child, windowsSystemProgram(environment, 'WindowsPowerShell', 'v1.0', 'powershell.exe'))
    }
    const program = windowsSystemProgram(environment, 'taskkill.exe')
    if (program) return yield* stopWindowsTree(child, program)
    child.kill('SIGKILL')
    return false
  }
  const target = scope === 'tree' ? -child.pid : child.pid
  const alive = () => (scope === 'tree' || active()) && processExists(target)
  if (!alive()) return true
  sendSignal(target, 'SIGTERM')
  if (yield* waitUntilGone(alive, TERMINATE_GRACE_MS)) return true
  sendSignal(target, 'SIGKILL')
  return yield* waitUntilGone(alive, TERMINATE_JOIN_MS)
})

function windowsSystemProgram(environment: NodeJS.ProcessEnv, ...parts: string[]): string | undefined {
  const root = environment.SystemRoot ?? environment.SYSTEMROOT
  return root && fullyQualifiedWindowsPath(root) ? path.win32.join(root, 'System32', ...parts) : undefined
}

function fullyQualifiedWindowsPath(value: string): boolean {
  return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/i.test(value)
}

const createPrivateDirectory = (prefix: string) => Effect.callback<string, SetupFilesUnavailable>((resume) => {
  let abandoned = false
  mkdtemp(path.join(os.tmpdir(), prefix)).then(
    (directory) => {
      if (abandoned) Effect.runFork(removePrivateDirectoryIfPossible(directory))
      else resume(Effect.succeed(directory))
    },
    (cause) => resume(Effect.fail(new SetupFilesUnavailable({ cause }))),
  )
  return Effect.sync(() => { abandoned = true })
})

const removePrivateDirectoryIfPossible = (directory: string) => files(() => rm(directory, { recursive: true, force: true })).pipe(
  Effect.timeoutOption(TERMINATE_JOIN_MS), Effect.ignore,
)
