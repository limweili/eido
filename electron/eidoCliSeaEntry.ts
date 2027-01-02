import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isSea } from 'node:sea'
import type { Readable, Writable } from 'node:stream'
import { Data, Effect } from 'effect'
import { EIDO_BOARD_RUN_VARIABLE } from '../src/shared/eidoCliMcpContract'
import { runRejectingUntagged } from '../src/shared/promiseBoundary'
import {
  planEidoCliIdentity,
  writeEidoCliOutput,
  type EidoCliGatewayCallFailed,
  type EidoCliOutputFailed,
} from './eidoCli'
import { unknownOptionDetail } from './eidoCliCommands'
import { runStandaloneEidoCliEffect, type StandaloneEidoCliOptions } from './eidoCliStandalone'
import { PROFILE_JSON_CLI_EXIT_CODES, type ProfileJsonCliWriter } from './profileJsonCli'
import { createStandaloneProfileMcpBridge } from './profileMcpLiveBridge'
import { runProfileMcpStdio } from './profileMcpStdio'

const PROOF_ROOT = '--eido-profile-proof-root='
const ONE_BOARD_ONLY = 'An agent in a Card cannot use the eido command. To work on the Board of the Card, use the eido_board tools if you have them.\n'
const MCP_HELP = `Usage: eido mcp [options]
Serve 12 Eido tools over stdio. Use the live app or open the existing Profile headlessly.

  --agent-client <name>            Client (default EIDO_AGENT_CLIENT or eido-mcp)
  --agent-session <id>             Session (default EIDO_AGENT_SESSION_ID or a new ID)
  --eido-profile-proof-root=<dir>  Absolute path to a temporary eido-profile-proof-* directory
  -h, --help                       Show this help and exit

Claude Code (.mcp.json), Cursor (.cursor/mcp.json), Codex plugin (.mcp.json)
{"mcpServers":{"eido":{"command":"eido","args":["mcp"]}}}

Codex CLI
codex mcp add eido -- eido mcp

Antigravity CLI
agy mcp add eido -- eido mcp
`

type SeaEntryOptions = Omit<StandaloneEidoCliOptions, 'stdin' | 'stdout' | 'stderr'> & Readonly<{
  stdin: Readable
  stdout: Writable
  stderr: Writable
}>

class McpArgumentsRefused extends Data.TaggedError('McpArgumentsRefused')<{
  message: string
}> {}

class McpSessionFailed extends Data.TaggedError('McpSessionFailed')<{ cause: unknown }> {}

export const runEidoCliSeaEntry = (options: SeaEntryOptions): Promise<number> => {
  if (options.environment[EIDO_BOARD_RUN_VARIABLE]) {
    return runRejectingUntagged(Effect.as(
      writeEidoCliOutput(streamWriter(options.stderr), ONE_BOARD_ONLY),
      PROFILE_JSON_CLI_EXIT_CODES.capabilityDenied,
    ))
  }
  const command: Effect.Effect<
    number,
    EidoCliOutputFailed | EidoCliGatewayCallFailed | McpSessionFailed
  > = options.argv[0] === 'mcp'
    ? runMcp(options)
    : runStandaloneEidoCliEffect({
        ...options,
        stdout: streamWriter(options.stdout),
        stderr: streamWriter(options.stderr),
      })
  return runRejectingUntagged(command)
}

const runMcp = Effect.fnUntraced(function* (options: SeaEntryOptions) {
  const { argv, stdin, stdout, stderr } = options
  if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) {
    yield* writeEidoCliOutput(streamWriter(stdout), MCP_HELP)
    return PROFILE_JSON_CLI_EXIT_CODES.success
  }
  const { identity, proofRoot } = yield* planMcp(options)
  const gateway = createStandaloneProfileMcpBridge({
    environment: options.environment,
    homeDirectory: options.homeDirectory,
    platform: options.platform,
    executablePath: options.executablePath,
    liveClient: options.liveClient,
    runHeadlessRaw: options.runHeadlessRaw,
    identity,
    proofRoot,
  })
  yield* Effect.acquireUseRelease(
    listenForStopSignals,
    ({ shutdown }) => Effect.tryPromise({
      try: cancelled => runProfileMcpStdio({
        gateway,
        createRequestId: options.createRequestId ?? randomUUID,
        stdin,
        stdout,
        stderr,
        shutdownSignal: AbortSignal.any([shutdown.signal, cancelled]),
      }),
      catch: cause => new McpSessionFailed({ cause }),
    }),
    ({ stop }) => Effect.sync(() => {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }),
  )
  return PROFILE_JSON_CLI_EXIT_CODES.success
}, (mcp, { stderr }) => Effect.catchTag(mcp, 'McpArgumentsRefused', ({ message }) => (
  writeEidoCliOutput(streamWriter(stderr), `eido mcp: ${message} See eido mcp --help.\n`).pipe(
    Effect.as(PROFILE_JSON_CLI_EXIT_CODES.invalid),
  )
)))

const listenForStopSignals = Effect.sync(() => {
  const shutdown = new AbortController()
  const stop = () => shutdown.abort()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  return { shutdown, stop }
})

const planMcp = Effect.fnUntraced(function* ({ argv, environment, createSessionId }: SeaEntryOptions) {
  const refused = (message: string) => new McpArgumentsRefused({ message })
  let proofRoot: string | undefined
  const identityArgs: string[] = []
  for (let index = 1; index < argv.length; index++) {
    const flag = argv[index]!
    if (flag.startsWith(PROOF_ROOT)) {
      if (proofRoot !== undefined) return yield* refused('Duplicate proof root.')
      const candidate = flag.slice(PROOF_ROOT.length)
      const disposable = yield* Effect.tryPromise({
        try: () => isDisposableProofRoot(candidate),
        catch: () => refused('Invalid disposable proof root.'),
      })
      if (!disposable) return yield* refused('Invalid disposable proof root.')
      proofRoot = path.normalize(candidate)
    } else if (flag === '--agent-client' || flag === '--agent-session') {
      const value = argv[++index]
      if (!value || value.startsWith('-')) return yield* refused(`Missing value for ${flag}.`)
      identityArgs.push(flag, value)
    } else {
      return yield* refused(flag.startsWith('-') ? unknownOptionDetail(flag).message : 'Unknown argument.')
    }
  }
  const planned = planEidoCliIdentity(identityArgs, {
    EIDO_AGENT_CLIENT: environment.EIDO_AGENT_CLIENT ?? 'eido-mcp',
    EIDO_AGENT_SESSION_ID: environment.EIDO_AGENT_SESSION_ID,
  }, createSessionId ?? randomUUID)
  if (!planned.ok) return yield* refused('Invalid or duplicate Agent identity option.')
  return { identity: planned.identity, proofRoot }
})

async function isDisposableProofRoot(candidate: string): Promise<boolean> {
  if (!path.isAbsolute(candidate)) return false
  const root = path.normalize(candidate)
  const physical = await realpath(root)
  return path.dirname(physical) === await realpath(os.tmpdir())
    && path.basename(physical).startsWith('eido-profile-proof-')
    && (await lstat(root)).isDirectory()
}

function streamWriter(stream: Writable): ProfileJsonCliWriter {
  return {
    write: value => new Promise((resolve, reject) => {
      stream.write(value, 'utf8', (error) => error ? reject(error) : resolve())
    }),
  }
}

if (isSea() || (typeof require !== 'undefined' && require.main === module)) {
  void runEidoCliSeaEntry({
    argv: process.argv.slice(2),
    environment: process.env,
    platform: process.platform as 'darwin' | 'win32',
    executablePath: process.execPath,
    homeDirectory: os.homedir(),
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    appVersion: import.meta.env?.VITE_EIDO_RELEASE_VERSION,
  }).then((exitCode) => {
    process.exitCode = exitCode
  }).catch(() => {
    process.stderr.write('Eido command failed.\n')
    process.exitCode = 1
  })
}
