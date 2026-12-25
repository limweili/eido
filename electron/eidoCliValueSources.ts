import { readFile, stat } from 'node:fs/promises'
import { Data, Effect, Stream } from 'effect'
import { PROFILE_AGENT_COMMAND_LIMITS } from '../src/persistence/profileAgentCommandManifest'
import { eidoCliOptionConsumesValue } from './eidoCliMutationKey'
import { eidoCliUsageError, type EidoCliUsageError } from './eidoCliCommands'

export const EIDO_CLI_VALUE_SOURCE_FLAGS: Readonly<Record<string, number>> = Object.freeze({
  '--spec': PROFILE_AGENT_COMMAND_LIMITS.maxRequestBytes,
  '--frames': PROFILE_AGENT_COMMAND_LIMITS.maxRequestBytes,
  '--body': PROFILE_AGENT_COMMAND_LIMITS.maxTextBytes,
  '--text': PROFILE_AGENT_COMMAND_LIMITS.maxTextBytes,
  '--group-title': PROFILE_AGENT_COMMAND_LIMITS.maxTextBytes,
  '--compression-prompt': PROFILE_AGENT_COMMAND_LIMITS.maxTextBytes,
  '--topic': PROFILE_AGENT_COMMAND_LIMITS.maxTextBytes,
  '--reason': PROFILE_AGENT_COMMAND_LIMITS.maxReasonBytes,
})

export class EidoCliValueRefused extends Data.TaggedError('EidoCliValueRefused')<{
  usage: EidoCliUsageError
}> {}

export class EidoCliInputUnreadable extends Data.TaggedError('EidoCliInputUnreadable')<{
  cause: unknown
}> {}

export class EidoCliInputTooLarge extends Data.TaggedError('EidoCliInputTooLarge')<{
  maxBytes: number
}> {}

function isResolvableFlag(token: string): boolean {
  return Object.prototype.hasOwnProperty.call(EIDO_CLI_VALUE_SOURCE_FLAGS, token)
}

function skipsResolution(argv: readonly string[]): boolean {
  return argv[0] === 'batch'
    || argv[0] === 'help'
    || argv.includes('--help')
    || argv.includes('-h')
    || !argv.some(token => isResolvableFlag(token))
}

export const resolveEidoCliValueSources = Effect.fnUntraced(function* (
  argv: readonly string[],
  stdin: AsyncIterable<string | Uint8Array>,
) {
  if (skipsResolution(argv)) return argv
  const resolved: string[] = []
  let stdinFlag: string | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    resolved.push(token)
    if (!eidoCliOptionConsumesValue(token)) continue
    const value = argv[index + 1]
    if (value === undefined) continue
    index += 1
    if (!isResolvableFlag(token)) {
      resolved.push(value)
      continue
    }
    const maxBytes = EIDO_CLI_VALUE_SOURCE_FLAGS[token]!
    if (value === '-') {
      if (stdinFlag !== undefined) {
        return yield* refused(
          `Only one option may read stdin. Both ${stdinFlag} and ${token} asked for it with -.`,
          'Read the second value from a file with @PATH.',
        )
      }
      stdinFlag = token
      resolved.push(yield* readEidoCliStdin(stdin, token, maxBytes))
      continue
    }
    if (value.startsWith('@') && !value.startsWith('@@')) {
      resolved.push(yield* readEidoCliFile(value.slice(1), token, maxBytes))
      continue
    }
    resolved.push(value === '--' ? '-' : value.startsWith('@@') ? value.slice(1) : value)
  }
  return Object.freeze(resolved)
}, (resolution, argv) => Effect.mapError(resolution, ({ usage }) => (
  new EidoCliValueRefused({ usage: eidoCliUsageError(argv, usage) })
)))

function refused(message: string, hint?: string): EidoCliValueRefused {
  return new EidoCliValueRefused({
    usage: { code: 'cli.usage', message, ...(hint === undefined ? {} : { hint }) },
  })
}

type ReadSoFar = { chunks: Uint8Array[]; byteLength: number }

export const readEidoCliInput = (
  input: AsyncIterable<string | Uint8Array>,
  maxBytes: number,
): Effect.Effect<Uint8Array, EidoCliInputUnreadable | EidoCliInputTooLarge> => (
  Stream.fromAsyncIterable(input, cause => new EidoCliInputUnreadable({ cause })).pipe(
    Stream.runFoldEffect(
      (): ReadSoFar => ({ chunks: [], byteLength: 0 }),
      (read, chunk): Effect.Effect<ReadSoFar, EidoCliInputUnreadable | EidoCliInputTooLarge> => {
        const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk
        if (!(bytes instanceof Uint8Array)) {
          return Effect.fail(new EidoCliInputUnreadable({ cause: 'Input chunk was not bytes' }))
        }
        read.byteLength += bytes.byteLength
        if (read.byteLength > maxBytes) return Effect.fail(new EidoCliInputTooLarge({ maxBytes }))
        read.chunks.push(bytes)
        return Effect.succeed(read)
      },
    ),
    Effect.map(({ chunks, byteLength }) => joinChunks(chunks, byteLength)),
  )
)

export const readEidoCliStdin = (
  stdin: AsyncIterable<string | Uint8Array>,
  flag: string,
  maxBytes: number,
): Effect.Effect<string, EidoCliValueRefused> => readEidoCliInput(stdin, maxBytes).pipe(
  Effect.map(bytes => withoutTrailingNewline(new TextDecoder().decode(bytes))),
  Effect.mapError(error => error._tag === 'EidoCliInputTooLarge'
    ? refused(
        `Value read from stdin for ${flag} is over the ${maxBytes} byte limit.`,
        'Send a smaller value, or split the work into more than one command.',
      )
    : refused(`Value for ${flag} could not be read from stdin.`)),
)

const readEidoCliFile = Effect.fnUntraced(function* (
  filePath: string,
  flag: string,
  maxBytes: number,
) {
  if (filePath.length === 0) {
    return yield* refused(
      `Option ${flag} was given @ with no file path.`,
      'Write @PATH, or @@ to start a literal value with @.',
    )
  }
  const unreadable = () => refused(
    `File ${JSON.stringify(filePath)} for ${flag} could not be read.`,
    'Check the path exists and is readable by this user.',
  )
  const stats = yield* Effect.tryPromise({ try: () => stat(filePath), catch: unreadable })
  if (!stats.isFile()) {
    return yield* refused(`Path ${JSON.stringify(filePath)} for ${flag} is not a file.`)
  }
  if (stats.size > maxBytes) {
    return yield* refused(
      `File ${JSON.stringify(filePath)} for ${flag} is ${stats.size} bytes, over the ${maxBytes} byte limit.`,
      'Send a smaller value, or split the work into more than one command.',
    )
  }
  const value = yield* Effect.tryPromise({
    try: signal => readFile(filePath, { encoding: 'utf8', signal }),
    catch: unreadable,
  })
  return withoutTrailingNewline(value)
})

function joinChunks(chunks: readonly Uint8Array[], byteLength: number): Uint8Array {
  const joined = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return joined
}

function withoutTrailingNewline(value: string): string {
  if (value.endsWith('\r\n')) return value.slice(0, -2)
  return value.endsWith('\n') ? value.slice(0, -1) : value
}
