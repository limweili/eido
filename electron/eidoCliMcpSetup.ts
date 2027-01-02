import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, readFile, readlink, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Data, Effect } from 'effect'
import type {
  ConnectableExternalClientId,
  DetectedExternalClient,
  EidoCliMcpActionResult,
  EidoCliMcpBridge,
  EidoCliMcpSetupSnapshot,
  EidoCliMcpTestResult,
} from '../src/shared/eidoCliMcpContract'
import { callsFailingAs } from '../src/shared/promiseBoundary'
import { isConnectableExternalClientId } from './eidoCliMcpBridgeContract'
import { installMacosEidoCommand, resolveBundledEidoCommand } from './eidoCommandInstaller'
import {
  isMacEidoBundleCommand,
  MAC_EIDO_COMMAND,
  parseMacEidoCommandLauncher,
} from './eidoCommandLauncher'

const execFileAsync = promisify(execFile)
const standardDirectories = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
const clientNames = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
const clientCommands = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' } as const
const invalidSettingsMessage = 'Eido can\'t read the MCP settings file of Antigravity. It has comments or invalid settings.'
const conflictMessage = 'Another command uses /usr/local/bin/eido. Rename it or use the bundled eido command.'

type CommandEntry = Readonly<{ executable: boolean; source: string | null }>
type CliStatus = Pick<EidoCliMcpSetupSnapshot,
  'canInstallCommand' | 'cliState' | 'cliCommandPath' | 'cliInvokeCommand'
>

type RunClient = (
  executable: string,
  args: string[],
  options: {
    cwd: string
    env: NodeJS.ProcessEnv
    shell: false
    windowsHide: true
    timeout: number
    killSignal: 'SIGKILL'
    maxBuffer: number
    encoding: 'utf8'
  },
) => Promise<{ stdout: string }>

export type EidoCliMcpSetupDependencies = Readonly<{
  isPackaged: boolean
  resourcesPath: string
  liveGatewayReady(): boolean
  proofRoot?: string
  platform?: string
  homeDirectory?: string
  env?: NodeJS.ProcessEnv
  inspectExecutable?: (file: string) => Promise<CommandEntry | null>
  installMacosEidoCommand?: typeof installMacosEidoCommand
  runClient?: RunClient
  probeTimeoutMs?: number
}>

class ClientCommandFailed extends Data.TaggedError('ClientCommandFailed')<{ cause: unknown }> {}

class RegistrationUnreadable extends Data.TaggedError('RegistrationUnreadable')<{ cause: unknown }> {}

class SettingsInvalid extends Data.TaggedError('SettingsInvalid')<{ cause: unknown }> {}

class ExecutableUnreadable extends Data.TaggedError('ExecutableUnreadable')<{ cause: unknown }> {}

class CommandInstallFailed extends Data.TaggedError('CommandInstallFailed')<{ cause: unknown }> {}

class LiveGatewayUnreadable extends Data.TaggedError('LiveGatewayUnreadable')<{ cause: unknown }> {}

class ProbeCallFailed extends Data.TaggedError('ProbeCallFailed')<{ cause: unknown }> {}

class ProfileToolMissing extends Data.TaggedError('ProfileToolMissing') {}

class ProfileStatusUnavailable extends Data.TaggedError('ProfileStatusUnavailable') {}

class SetupRefused extends Data.TaggedError('SetupRefused')<{ message: string }> {}

const refuseWith = (message: string) => Effect.mapError(() => new SetupRefused({ message }))

export function createEidoCliMcpSetupService(deps: EidoCliMcpSetupDependencies): EidoCliMcpBridge {
  const { isPackaged, resourcesPath, env = process.env, homeDirectory = os.homedir() } = deps
  const platform = desktopPlatform(deps.platform ?? process.platform)
  const windows = platform === 'win32'
  const inherited = (env.PATH ?? env.Path ?? '').split(path.delimiter)
    .filter(directory => path.isAbsolute(directory) && !/[\0\r\n]/.test(directory))
    .map(directory => path.resolve(directory))
  const standard = new Set([...inherited, ...(windows ? [] : standardDirectories)])
  const localAppData = env.LOCALAPPDATA ?? path.join(homeDirectory, 'AppData', 'Local')
  const directories = [...new Set([
    ...standard,
    path.join(homeDirectory, '.local', 'bin'),
    path.join(homeDirectory, '.claude', 'local'),
    path.join(homeDirectory, '.volta', 'bin'),
    ...(windows ? [
      path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'),
      path.join(localAppData, 'agy', 'bin'),
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
    ] : []),
  ])]
  const searchPath = directories.join(path.delimiter)
  const { inspectExecutable: inspectGiven } = deps
  const lookup = inspectGiven
    ? (file: string) => fromFile(async () => inspectGiven(file))
    : readExecutable
  const runClient: RunClient = deps.runClient ?? execFileAsync

  function bundledCommand(): string | null {
    if (!isPackaged) return null
    try {
      return resolveBundledEidoCommand(resourcesPath, platform)
    } catch {
      return null
    }
  }

  const candidates = (name: 'eido' | typeof clientCommands[ConnectableExternalClientId]) => Effect.forEach(directories, directory => {
    const file = path.join(directory, windows ? `${name}.exe` : name)
    return lookup(file).pipe(
      Effect.map(entry => entry && { ...entry, file, standard: standard.has(directory) }),
      Effect.orElseSucceed(() => null),
    )
  }, { concurrency: 'unbounded' }).pipe(Effect.map(entries => entries.filter(entry => entry !== null)))

  type Candidate = Effect.Success<ReturnType<typeof candidates>>[number]

  function isCurrentCommand(entry: Candidate, bundle: string | null) {
    return entry.executable && (!isPackaged || (bundle !== null && (entry.source === bundle || entry.file === bundle)))
  }

  function cliStatus(bundle: string | null, entries: Candidate[]): CliStatus {
    const first = entries.find(entry => entry.executable)
    const canInstallCommand = platform === 'darwin' && bundle !== null
    const unavailable: CliStatus = {
      canInstallCommand,
      cliState: isPackaged ? 'not-installed' : 'dev-unavailable',
      cliCommandPath: null,
      cliInvokeCommand: bundle ?? 'eido',
    }
    const fixed = entries.find(entry => entry.file === MAC_EIDO_COMMAND)
    if (isPackaged && fixed && !fixed.source) {
      return { ...unavailable, canInstallCommand: false, cliState: 'conflict', cliCommandPath: fixed.file }
    }
    const current = entries.find(entry => isCurrentCommand(entry, bundle))
    if (current) {
      return {
        canInstallCommand,
        cliState: 'installed',
        cliCommandPath: current.file,
        cliInvokeCommand: current.standard && first === current ? 'eido' : current.file,
      }
    }
    const previous = entries.find(entry => entry.source && isMacEidoBundleCommand(entry.source))
    if (isPackaged && previous) {
      return { ...unavailable, cliState: 'needs-update', cliCommandPath: previous.file }
    }
    return unavailable
  }

  const execute = (command: string, args: string[], timeout: number) => Effect.tryPromise({
    try: async () => runClient(command, args, {
      cwd: homeDirectory,
      env: { ...env, PATH: searchPath },
      shell: false,
      windowsHide: true,
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
      encoding: 'utf8',
    }),
    catch: cause => new ClientCommandFailed({ cause }),
  })

  const findClient = (id: ConnectableExternalClientId) => (
    candidates(clientCommands[id]).pipe(
      Effect.map(entries => entries.find(entry => entry.executable)?.file ?? null),
    )
  )

  const readAntigravityRegistration = fromConfig(
    () => readFile(path.join(homeDirectory, '.gemini', 'config', 'mcp_config.json'), 'utf8'),
  ).pipe(
    Effect.catchIf(({ cause }) => isRecord(cause) && cause.code === 'ENOENT', () => Effect.succeed('')),
    Effect.flatMap(text => Effect.try({
      try: () => parseAntigravityConfig(text),
      catch: cause => new SettingsInvalid({ cause }),
    })),
  )

  const getRegistration = Effect.fnUntraced(function* (
    id: ConnectableExternalClientId, executable: string, json = false,
  ) {
    if (id === 'antigravity') return yield* readAntigravityRegistration
    const args = ['mcp', 'get', 'eido']
    if (json) args.push('--json')
    const printed = yield* execute(executable, args, 2_500).pipe(
      Effect.map(({ stdout }) => missingRegistration(stdout) ? null : stdout),
      Effect.catchIf(({ cause }) => missingRegistration(diagnostic(cause)), () => Effect.succeed(null)),
    )
    if (printed === null) return null
    return yield* Effect.try({
      try: () => parseRegistration(registrationFields(printed.trim())),
      catch: cause => new RegistrationUnreadable({ cause }),
    })
  })

  const checkRegistration = (id: ConnectableExternalClientId, commandPath: string, commands: string[]) => (
    getRegistration(id, commandPath).pipe(
      Effect.map(registration => {
        const problem = registration && registrationProblem(clientNames[id], registration, commands, windows)
        const detail = problem && id === 'antigravity' && !registration.disabled && !registration.canRestore
          ? 'The Eido entry in Antigravity has custom settings, so Eido can\'t safely replace it. Change it in the MCP settings in Antigravity.'
          : problem
        return { connected: registration !== null && detail === null, detail }
      }),
      Effect.catch(({ _tag, cause }) => {
        if (_tag === 'SettingsInvalid') {
          return Effect.succeed({ connected: false, detail: `${invalidSettingsMessage} Correct the file, then click Refresh.` })
        }
        const timedOut = isRecord(cause) && (cause.killed || cause.code === 'ETIMEDOUT')
        return Effect.succeed({
          connected: false,
          detail: timedOut ? `The Eido check in ${clientNames[id]} timed out. Click Refresh to try again.`
            : `Could not check the Eido registration in ${clientNames[id]}. Click Refresh to try again.`,
        })
      }),
    )
  )

  const inspectClient = Effect.fnUntraced(function* (
    id: ConnectableExternalClientId, commands: string[],
  ): Effect.fn.Return<DetectedExternalClient> {
    const commandPath = yield* findClient(id)
    const registration = commandPath
      ? yield* checkRegistration(id, commandPath, commands)
      : { connected: false, detail: null }
    return Object.freeze({ id, installed: !!commandPath, commandPath, ...registration })
  })

  const inspect: Effect.Effect<EidoCliMcpSetupSnapshot> = Effect.gen(function* () {
    const bundle = bundledCommand()
    const entries = yield* candidates('eido')
    const cli = cliStatus(bundle, entries)
    const commands = entries.filter(entry => isCurrentCommand(entry, bundle)).map(entry => entry.file)
    if (bundle) commands.push(bundle)
    const first = entries.find(entry => entry.standard && entry.executable)
    const bare = first ? commands.includes(first.file) : cli.cliState !== 'conflict' && cli.cliState !== 'needs-update'
    if (bare) {
      commands.push('eido')
      if (windows) commands.push('eido.exe', 'eido.cmd')
    }
    const [claude, codex, antigravity] = yield* Effect.all([
      inspectClient('claude-code', commands), inspectClient('codex', commands),
      inspectClient('antigravity', commands),
    ], { concurrency: 'unbounded' })
    const liveGatewayReady = yield* Effect.try({
      try: () => deps.liveGatewayReady(),
      catch: cause => new LiveGatewayUnreadable({ cause }),
    }).pipe(Effect.orElseSucceed(() => false))
    return Object.freeze({
      environment: isPackaged ? 'packaged-desktop' : 'dev-desktop',
      platform,
      ...cli,
      liveGatewayReady,
      clients: Object.freeze({ 'claude-code': claude, codex, antigravity }),
    })
  })

  const answerRefusal = Effect.catch(({ message }: SetupRefused) => (
    Effect.map(inspect, (snapshot): EidoCliMcpActionResult => Object.freeze({ ok: false, message, snapshot }))
  ))

  const installCommand = Effect.gen(function* (): Effect.fn.Return<EidoCliMcpActionResult, SetupRefused> {
    if (platform !== 'darwin' || !bundledCommand()) {
      return yield* new SetupRefused({
        message: 'Open the packaged Eido app on macOS to install the eido command.',
      })
    }
    yield* Effect.tryPromise({
      try: async () => (deps.installMacosEidoCommand ?? installMacosEidoCommand)(resourcesPath),
      catch: cause => new CommandInstallFailed({ cause }),
    }).pipe(Effect.mapError(({ cause }) => new SetupRefused({ message: installProblem(cause) })))
    const snapshot = yield* inspect
    const ok = snapshot.cliState === 'installed'
    const message = ok ? 'The eido command is installed and ready.'
      : snapshot.cliState === 'conflict' ? conflictMessage : 'Could not verify the eido command. Try installing it again.'
    return Object.freeze({ ok, message, snapshot })
  }).pipe(answerRefusal)

  const connectClient = Effect.fnUntraced(function* (
    client: ConnectableExternalClientId,
  ): Effect.fn.Return<EidoCliMcpActionResult, SetupRefused> {
    if (!isConnectableExternalClientId(client)) {
      return yield* new SetupRefused({ message: 'Choose Claude Code, Codex, or Antigravity.' })
    }
    const name = clientNames[client]
    const executable = yield* findClient(client)
    if (!executable) {
      return yield* new SetupRefused({ message: `Install the ${name} CLI first, then try again.` })
    }
    const bundle = bundledCommand()
    const cli = cliStatus(bundle, yield* candidates('eido'))
    const invoke = registrationCommand(cli, bundle)
    const command = client === 'antigravity' && invoke === 'eido' ? cli.cliCommandPath : invoke
    if (!command) {
      return yield* new SetupRefused({ message: 'Install the eido command first, then try again.' })
    }
    const previous = yield* getRegistration(client, executable, client === 'codex').pipe(
      Effect.mapError(({ _tag }) => new SetupRefused({
        message: _tag === 'SettingsInvalid'
          ? `${invalidSettingsMessage} Nothing was changed. Correct the file, then try again.`
          : `Could not check the Eido registration in ${name}. Nothing was changed. Try again.`,
      })),
    )
    if (previous && !previous.canRestore) {
      return yield* new SetupRefused({
        message: `Eido can't safely replace this registration. Nothing was changed. Check the MCP settings in ${name}.`,
      })
    }
    const scope = client === 'claude-code' ? ['--scope', previous?.scope ?? 'user'] : []
    const add = (file: string, args: string[]) =>
      execute(executable, ['mcp', 'add', ...scope, 'eido', '--', file, ...args], 10_000)
    const addNew = add(command, ['mcp'])
    const restore = (registration: Registration) => add(registration.command, registration.args).pipe(
      refuseWith(`Could not reconnect Eido to ${name}. Eido could not restore the previous setup. Check your ${name} MCP settings.`),
      Effect.andThen(new SetupRefused({
        message: `Could not reconnect Eido to ${name}. Your previous Eido setup was restored.`,
      })),
    )
    const register = previous && client !== 'antigravity'
      ? execute(executable, ['mcp', 'remove', ...scope, 'eido'], 10_000).pipe(
        refuseWith(`Could not remove the previous Eido registration. Check your ${name} settings and try again.`),
        Effect.andThen(addNew.pipe(Effect.catch(() => restore(previous)))),
        Effect.uninterruptible,
      )
      : addNew.pipe(refuseWith(`Could not add Eido to ${name}. Check your ${name} settings and try again.`))
    yield* register
    const snapshot = yield* inspect
    const ok = snapshot.clients[client].connected
    const message = ok ? `Eido is connected to ${name}.`
      : `Could not verify the connection. Check the MCP settings in ${name}.`
    return Object.freeze({ ok, message, snapshot })
  }, answerRefusal)

  const testConnection = Effect.gen(function* (): Effect.fn.Return<EidoCliMcpTestResult> {
    const start = performance.now()
    const latency = () => Math.round(performance.now() - start)
    const failed = (message: string): EidoCliMcpTestResult =>
      Object.freeze({ ok: false, toolCount: 0, route: 'unknown', latencyMs: latency(), message })
    const command = bundledCommand() ?? (yield* candidates('eido')).find(entry =>
      entry.executable && (!isPackaged || (entry.source && isMacEidoBundleCommand(entry.source))))?.file
    if (!command) return failed('Install the eido command or open the packaged Eido app, then try again.')

    const args = ['mcp']
    if (deps.proofRoot !== undefined) args.push(`--eido-profile-proof-root=${deps.proofRoot}`)
    const signal = AbortSignal.timeout(deps.probeTimeoutMs ?? 8_000)
    return yield* probe(command, args, {
      PATH: searchPath, HOME: homeDirectory, TMPDIR: env.TMPDIR ?? os.tmpdir(),
    }, signal).pipe(Effect.match({
      onSuccess: (result): EidoCliMcpTestResult => {
        const message = result.route === 'active-owner' ? 'Connected to the open Eido app.'
          : 'The Eido MCP server can read your Profile.'
        return Object.freeze({ ok: true, ...result, latencyMs: latency(), message })
      },
      onFailure: () => failed(signal.aborted
        ? 'The connection timed out. Wait for Eido to finish opening, then try again.'
        : 'Could not read your Profile through MCP. Open Eido and check that the eido command is up to date.'),
    }))
  })

  return Object.freeze({
    inspect: () => Effect.runPromise(inspect),
    installCommand: () => Effect.runPromise(installCommand),
    connectClient: (client: ConnectableExternalClientId) => Effect.runPromise(connectClient(client)),
    testConnection: () => Effect.runPromise(testConnection),
  })
}

function installProblem(error: unknown): string {
  const text = diagnostic(error)
  const code = isRecord(error) ? error.code : undefined
  if (code === -128 || /\(-128\)|user cancel+ed|cancel+ed by (the )?user/i.test(text)) return 'Installation cancelled.'
  if (code === 73 || /\(73\)|^exit(?: code)? 73\b/im.test(text)) return conflictMessage
  return 'Could not install the eido command. Check your administrator permissions and try again.'
}

function registrationCommand(cli: CliStatus, bundle: string | null): string | null {
  if (cli.cliState !== 'installed') return bundle
  if (cli.cliInvokeCommand === 'eido' || cli.cliCommandPath === MAC_EIDO_COMMAND) return cli.cliInvokeCommand
  return bundle ?? cli.cliCommandPath
}

const probeCall = callsFailingAs(ProbeCallFailed)

const readProfileStatus = Effect.fnUntraced(function* (transport: StdioClientTransport, signal: AbortSignal) {
  const client = new Client({ name: 'eido-desktop', version: '1' })
  yield* probeCall(() => client.connect(transport, { signal }))
  const { tools } = yield* probeCall(() => client.listTools({}, { signal }))
  if (!tools.some(tool => tool.name === 'profile.status')) return yield* new ProfileToolMissing()
  const response = yield* probeCall(() => (
    client.callTool({ name: 'profile.status', arguments: {} }, undefined, { signal })
  ))
  const gateway = response.structuredContent
  if (response.isError || !isRecord(gateway) || gateway.ok !== true || !isRecord(gateway.result)
    || gateway.result.state !== 'ready' || !isRecord(gateway.result.owner)) {
    return yield* new ProfileStatusUnavailable()
  }
  const owner = gateway.result.owner.route
  const route: EidoCliMcpTestResult['route'] =
    owner === 'active-owner' || owner === 'exclusive-headless-owner' ? owner : 'unknown'
  return { toolCount: tools.length, route }
})

const probe = (command: string, args: string[], env: Record<string, string>, signal: AbortSignal) => (
  Effect.acquireUseRelease(
    Effect.sync(() => new StdioClientTransport({ command, args, env, stderr: 'ignore' })),
    transport => readProfileStatus(transport, signal),
    transport => probeCall(() => transport.close()),
  )
)

function desktopPlatform(platform: string): EidoCliMcpSetupSnapshot['platform'] {
  return platform === 'darwin' || platform === 'win32' || platform === 'linux' ? platform : 'unknown'
}

const fromFile = callsFailingAs(ExecutableUnreadable)

const fromConfig = callsFailingAs(RegistrationUnreadable)

const isExecutableFile = (file: string) => fromFile(async () => {
  await access(file, constants.X_OK)
  return (await stat(file)).isFile()
}).pipe(Effect.orElseSucceed(() => false))

export function inspectExecutable(file: string): Promise<CommandEntry | null> {
  return Effect.runPromise(readExecutable(file).pipe(
    Effect.catchTag('ExecutableUnreadable', ({ cause }) => Effect.die(cause)),
  ))
}

const readExecutable = Effect.fnUntraced(function* (
  file: string,
): Effect.fn.Return<CommandEntry | null, ExecutableUnreadable> {
  const info = yield* fromFile(() => lstat(file)).pipe(Effect.orElseSucceed(() => null))
  if (!info) return null
  const executable = yield* isExecutableFile(file)
  const realFile = fromFile(() => realpath(file))
  if (path.basename(file) !== 'eido') {
    return { executable, source: executable ? yield* realFile : null }
  }
  if (info.isSymbolicLink()) {
    const link = yield* fromFile(() => readlink(file))
    if (!isMacEidoBundleCommand(link)) return { executable, source: null }
    return { executable, source: yield* realFile.pipe(Effect.orElseSucceed(() => link)) }
  }
  if (isMacEidoBundleCommand(file)) return { executable, source: yield* realFile }
  const source = info.isFile() && info.size <= 8192
    ? parseMacEidoCommandLauncher(yield* fromFile(() => readFile(file, 'utf8'))) : null
  if (!source) return { executable, source }
  return {
    executable: executable && (yield* isExecutableFile(source)),
    source: yield* fromFile(() => realpath(source)).pipe(Effect.orElseSucceed(() => source)),
  }
})

type Registration = {
  command: string
  args: string[]
  scope: string
  disabled: boolean
  stdio: boolean
  failed: boolean
  canRestore: boolean
}

function unquote(value: string): string {
  return value.replace(/^(["'])(.*)\1$/, '$2')
}

function registrationFields(text: string): Record<string, unknown> {
  if (text.startsWith('{')) {
    const data: unknown = JSON.parse(text)
    if (!isRecord(data)) throw new Error('Invalid MCP registration')
    return isRecord(data.transport) ? { ...data, ...data.transport, transport: data.transport.type } : data
  }

  const fields: Record<string, unknown> = Object.create(null)
  const separator = /[,;]?\s+(?=(?:command|args|enabled|disabled|status|type|transport|scope|env|cwd)\s*[:=])/i
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^(?:eido:?|\[mcp_servers\.eido\])$/i.test(line)) continue
    if (/^(?:To remove |remove:|Issue:)/i.test(line)) continue
    if ('environment' in fields) {
      fields.environment = true
      continue
    }
    if (/^(?:eido:?\s+)?(?:disabled|\(disabled\)|\[disabled\])$/i.test(line)) {
      fields.disabled = true
      continue
    }
    for (const part of line.replace(/^eido:\s*/i, '').split(separator)) {
      const match = /^([\w-]+)\s*[:=]\s*(.*)$/.exec(part)
      if (!match) {
        if (!fields.command && /\s+mcp(?:\s|$)/.test(part)) fields.command = part
        else fields.unknown = true
        continue
      }
      const key = match[1].toLowerCase()
      if (key in fields) throw new Error('Ambiguous MCP registration')
      fields[key] = match[2]
    }
  }
  return fields
}

function hasCustomSettings(fields: Record<string, unknown>): boolean {
  const known = ['command', 'args', 'scope', 'type', 'transport', 'status', 'enabled', 'disabled', 'name']
  return Object.entries(fields).some(([key, value]) => {
    if (value == null || known.includes(key)) return false
    if (key === 'env_vars') return !Array.isArray(value) || value.length !== 0
    if (key === 'env' || key === 'environment' || key === 'cwd') return value !== '' && value !== '-'
    return true
  })
}

function parseAntigravityConfig(text: string): Registration | null {
  const json = text.trim()
  if (!json) return null
  const config: unknown = JSON.parse(json)
  if (!isRecord(config)) throw new Error('Invalid MCP settings')
  const servers = config.mcpServers ?? {}
  if (!isRecord(servers)) throw new Error('Invalid MCP settings')
  if (!Object.hasOwn(servers, 'eido')) return null
  if (!isRecord(servers.eido)) throw new Error('Invalid MCP registration')
  const given = Object.entries(servers.eido).filter(([, value]) => value !== null)
    .map(([key, value]) => [key.toLowerCase(), value])
  const {
    command = '', args = [], disabled = false, type = 'stdio', env = {}, disabledtools = [], ...custom
  }: Record<string, unknown> = Object.fromEntries(given)
  if (typeof command !== 'string' || typeof disabled !== 'boolean' || !isRecord(env)
    || !Array.isArray(args) || !args.every(arg => typeof arg === 'string') || !Array.isArray(disabledtools)) {
    throw new Error('Invalid MCP registration')
  }
  const stdio = typeof type === 'string' && /^(?:stdio)?$/i.test(type) && !('serverurl' in custom) && !('url' in custom)
  const customized = [custom, env, disabledtools].some(value => Object.keys(value).length !== 0)
  const canRestore = !!command && stdio && !disabled && !customized
  return { command, args, scope: 'user', disabled, stdio, failed: false, canRestore }
}

function parseRegistration(fields: Record<string, unknown>): Registration {
  const field = (key: string) => unquote(String(fields[key] ?? ''))
  const status = field('status')
  const disabled = /^false$/i.test(field('enabled')) || /^true$/i.test(field('disabled')) || /\bdisabled\b/i.test(status)
  const stdio = [field('type'), field('transport')].every(value => !value || /^stdio$/i.test(value))
  const scope = (field('scope') || 'user').split(/\s+/)[0].toLowerCase()
  let command = typeof fields.command === 'string' ? fields.command : ''
  let args = fields.args
  if (args === undefined) {
    const inline = /^(.+?)\s+(mcp(?:\s+.*)?)$/.exec(command)
    if (inline) [, command, args] = inline
  }
  command = unquote(command)
  if (typeof args === 'string' && args.startsWith('[')) args = JSON.parse(args)
  const argv = typeof args === 'string' ? (args.match(/\S+/g) ?? []).map(unquote) : args ?? []
  if (!Array.isArray(argv) || !argv.every(arg => typeof arg === 'string' && !arg.includes('\0'))) {
    throw new Error('Missing or invalid MCP arguments')
  }

  const exactArgs = Array.isArray(args) || (typeof args === 'string'
    && argv.join(' ') === args && argv.slice(1).every(arg => arg.startsWith('-')))
  const blocked = /pending approval|rejected|blocked/i.test(status)
  const failed = blocked || /failed|disconnected|not connected/i.test(status)
  const exactCommand = fields.args != null || !/\s/.test(command) || path.isAbsolute(command)
  const canRestore = !!command && !command.includes('\0') && exactCommand && exactArgs && stdio && !disabled && !blocked
    && ['user', 'local', 'project'].includes(scope) && !hasCustomSettings(fields)
  return { command, args: argv, scope, disabled, stdio, failed, canRestore }
}

function registrationProblem(
  name: string, registration: Registration, commands: string[], windows: boolean,
): string | null {
  const { command, args, disabled, stdio, failed } = registration
  if (disabled) return `The Eido server is disabled in ${name}. Turn it on in ${name} and refresh.`
  if (!stdio) return `${name} uses a different server for Eido. Reconnect to use the local Eido command.`
  if (!command) return `Could not confirm the Eido command in ${name}. Check your MCP settings and reconnect.`
  const normalize = (file: string) => windows ? file.replaceAll('\\', '/').toLowerCase() : file
  const file = normalize(command)
  if (!/(?:^|\/)eido(?:\.exe|\.cmd)?$/.test(file)) {
    return `${name} uses a different command for Eido. Reconnect to use the eido command.`
  }
  if (!commands.some(current => normalize(current) === file)) {
    return `${name} points to an old or unknown Eido path. Reconnect to use this copy of Eido.`
  }
  if (args[0] !== 'mcp') return `${name} isn't running eido mcp. Reconnect to update the arguments.`
  if (failed) return `${name} could not connect to Eido. Check your MCP settings and try again.`
  return null
}

function missingRegistration(text: string): boolean {
  const message = text.trim().replace(/^error:\s*/i, '')
  return /^no (?:[\w-]+ )*mcp server (?:found|named|configured)\b/i.test(message)
    || /^(?:(?:mcp )?server )?['"]?eido['"]? (?:not found|does not exist|not configured)\b/i.test(message)
}

function diagnostic(error: unknown): string {
  if (!isRecord(error)) return ''
  const output = [error.stderr, error.stdout].filter(value => typeof value === 'string').join('\n')
  return output || (typeof error.message === 'string' ? error.message : '')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
