import { Readable, Transform, Writable } from 'node:stream'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ErrorCode, JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js'
import { Data, Deferred, Effect } from 'effect'
import type { ProfileMcpGateway } from './profileMcpLiveBridge'
import {
  createProfileMcpHandlerTracker,
  createProfileMcpServer,
  PROFILE_MCP_LIMITS,
} from './profileMcpServer'

export type ProfileMcpProtocolFailureCode =
  | ErrorCode.ParseError
  | ErrorCode.InvalidRequest

export type BoundedProfileMcpInputOptions = Readonly<{
  maxLineBytes?: number
  onProtocolFailure?(code: ProfileMcpProtocolFailureCode): void
}>

export type ProfileMcpStdioOptions = Readonly<{
  gateway: ProfileMcpGateway
  createRequestId(): string
  stdin: Readable
  stdout: Writable
  stderr: Writable
  shutdownSignal?: AbortSignal
}>

class ProfileMcpStepFailed extends Data.TaggedError('ProfileMcpStepFailed')<{ cause: unknown }> {}

class ProfileMcpSessionFailed extends Data.TaggedError('ProfileMcpSessionFailed')<{
  message: string
}> {}

const step = (run: () => Promise<void>) => Effect.tryPromise({
  try: async () => run(),
  catch: (cause) => new ProfileMcpStepFailed({ cause }),
})

const nextImmediate = Effect.callback<void>((resume) => {
  const immediate = setImmediate(() => resume(Effect.void))
  return Effect.sync(() => clearImmediate(immediate))
})

const listenOnce = (
  target: Readable | Writable,
  event: 'end' | 'error',
  listener: () => void,
) => Effect.acquireRelease(
  Effect.sync(() => target.once(event, listener)),
  () => Effect.sync(() => target.off(event, listener)),
)

export function runProfileMcpStdio(options: ProfileMcpStdioOptions): Promise<void> {
  return Effect.runPromise(Effect.scoped(serveProfileMcp(options)))
}

const serveProfileMcp = Effect.fnUntraced(function* (options: ProfileMcpStdioOptions) {
  const handlers = createProfileMcpHandlerTracker()
  const diagnosticWrites = createProfileMcpHandlerTracker()
  const inputEnded = yield* Deferred.make<void>()
  let terminalFailure: unknown
  let inputStopped = false
  const requestShutdown = (failure?: unknown, endInput = true): void => {
    terminalFailure ??= failure
    if (!inputStopped) {
      inputStopped = true
      options.stdin.unpipe(input)
      options.stdin.pause()
      if (endInput && !input.destroyed && !input.writableEnded) input.end()
    }
    Deferred.doneUnsafe(inputEnded, Effect.void)
  }
  const reportFailure = (code: string): void => {
    void diagnosticWrites.track(writeDiagnostic(diagnosticOutput, code))
  }

  const input: Transform = yield* Effect.acquireRelease(
    Effect.sync(() => createBoundedProfileMcpInput({
      onProtocolFailure(code) {
        void transport.send({
          jsonrpc: '2.0',
          error: {
            code,
            message: code === ErrorCode.ParseError ? 'Parse error' : 'Invalid Request',
          },
        }).catch((error) => requestShutdown(error))
        reportFailure(String(code))
      },
    })),
    (created) => Effect.sync(() => created.destroy()),
  )
  const protocolOutput = yield* Effect.acquireRelease(
    Effect.sync(() => new TrackedProtocolOutput(options.stdout)),
    (output) => Effect.sync(() => output.closeTargetListener()),
  )
  const diagnosticOutput = yield* Effect.acquireRelease(
    Effect.sync(() => new SharedOutputWriter(options.stderr)),
    (output) => Effect.sync(() => output.closeTargetListener()),
  )
  const transport = new StdioServerTransport(input, protocolOutput)
  const server = createProfileMcpServer({
    gateway: options.gateway,
    createRequestId: options.createRequestId,
    handlerTracker: handlers,
  })
  server.onerror = () => {
    reportFailure('internal')
    requestShutdown(new Error('Profile MCP protocol failed'))
  }

  yield* listenOnce(input, 'end', () => requestShutdown(undefined, false))
  yield* listenOnce(input, 'error', () => (
    requestShutdown(new Error('Profile MCP input failed'), false)
  ))
  yield* listenOnce(options.stdin, 'error', () => (
    requestShutdown(new Error('Profile MCP stdin failed'))
  ))
  yield* listenOnce(protocolOutput, 'error', () => (
    requestShutdown(new Error('Profile MCP stdout failed'))
  ))
  const { shutdownSignal } = options
  const onShutdownSignal = (): void => requestShutdown()
  yield* Effect.acquireRelease(
    Effect.sync(() => shutdownSignal?.addEventListener('abort', onShutdownSignal, { once: true })),
    () => Effect.sync(() => shutdownSignal?.removeEventListener('abort', onShutdownSignal)),
  )

  yield* step(async () => {
    await server.connect(transport)
    if (shutdownSignal?.aborted) requestShutdown()
    if (!inputStopped) options.stdin.pipe(input)
  }).pipe(Effect.catch(({ cause }) => Effect.sync(() => requestShutdown(cause, false))))
  yield* Deferred.await(inputEnded)
  yield* nextImmediate

  let shutdownFailure = terminalFailure
  const attempt = (run: () => Promise<void>) => step(run).pipe(
    Effect.catch(({ cause }) => Effect.sync(() => { shutdownFailure ??= cause })),
  )
  yield* attempt(() => options.gateway.close())
  yield* attempt(() => handlers.drain())
  yield* nextImmediate
  yield* attempt(() => protocolOutput.drain())
  yield* attempt(() => diagnosticWrites.drain())
  yield* attempt(() => diagnosticOutput.drain())
  yield* attempt(() => server.close())
  if (shutdownFailure !== undefined) {
    return yield* new ProfileMcpSessionFailed({ message: 'Profile MCP stdio session failed' })
  }
})

export function createBoundedProfileMcpInput(
  options: BoundedProfileMcpInputOptions = {},
): Transform {
  const maxLineBytes = options.maxLineBytes ?? PROFILE_MCP_LIMITS.maxInputLineBytes
  if (!Number.isSafeInteger(maxLineBytes) || maxLineBytes < 2) {
    throw new Error('Profile MCP input line bound is invalid')
  }
  let pending: Buffer[] = []
  let pendingBytes = 0
  let discardingOversizedLine = false

  const report = (code: ProfileMcpProtocolFailureCode): void => {
    options.onProtocolFailure?.(code)
  }

  return new Transform({
    transform(chunk: Buffer | string, encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)
      let offset = 0
      while (offset < bytes.length) {
        const newline = bytes.indexOf(0x0a, offset)
        if (discardingOversizedLine) {
          if (newline === -1) break
          discardingOversizedLine = false
          report(ErrorCode.InvalidRequest)
          offset = newline + 1
          continue
        }
        const end = newline === -1 ? bytes.length : newline + 1
        const segment = bytes.subarray(offset, end)
        if (pendingBytes + segment.byteLength > maxLineBytes) {
          pending = []
          pendingBytes = 0
          if (newline === -1) {
            discardingOversizedLine = true
            break
          }
          report(ErrorCode.InvalidRequest)
          offset = end
          continue
        }
        if (newline === -1) {
          if (segment.byteLength > 0) pending.push(Buffer.from(segment))
          pendingBytes += segment.byteLength
          break
        }
        const line = pendingBytes === 0
          ? segment
          : Buffer.concat([...pending, segment], pendingBytes + segment.byteLength)
        pending = []
        pendingBytes = 0
        const failure = protocolFailureForLine(line)
        if (failure === undefined) this.push(line)
        else report(failure)
        offset = end
      }
      callback()
    },
    flush(callback) {
      if (discardingOversizedLine) report(ErrorCode.InvalidRequest)
      else if (pendingBytes > 0) report(ErrorCode.ParseError)
      pending = []
      pendingBytes = 0
      callback()
    },
  })
}

function protocolFailureForLine(line: Buffer): ProfileMcpProtocolFailureCode | undefined {
  let payload = line.subarray(0, line.byteLength - 1)
  if (payload[payload.byteLength - 1] === 0x0d) payload = payload.subarray(0, -1)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(payload)
  } catch {
    return ErrorCode.ParseError
  }
  let candidate: unknown
  try {
    candidate = JSON.parse(text) as unknown
  } catch {
    return ErrorCode.ParseError
  }
  return JSONRPCMessageSchema.safeParse(candidate).success
    ? undefined
    : ErrorCode.InvalidRequest
}

class TrackedProtocolOutput extends Writable {
  readonly #writer: SharedOutputWriter
  #failed = false

  constructor(target: Writable) {
    super()
    this.#writer = new SharedOutputWriter(target, (failure) => {
      if (this.#failed) return
      this.#failed = true
      this.emit('error', failure)
    })
  }

  override write(
    chunk: Uint8Array | string,
    encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
    callback?: (error?: Error | null) => void,
  ): boolean {
    const encoding = typeof encodingOrCallback === 'string' ? encodingOrCallback : 'utf8'
    const completed = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback
    const writing = this.#writer.write(chunk, encoding)
    void writing.then(
      () => completed?.(),
      (error) => {
        const failure = error instanceof Error ? error : new Error('Protocol output failed')
        completed?.(failure)
      },
    )
    return true
  }

  drain(): Promise<void> {
    return this.#writer.drain()
  }

  closeTargetListener(): void {
    this.#writer.closeTargetListener()
  }
}

type PendingOutputWrite = Readonly<{ fail(failure: Error): void }>

class SharedOutputWriter {
  readonly #target: Writable
  readonly #onFailure?: (failure: Error) => void
  readonly #active = createProfileMcpHandlerTracker()
  readonly #pending = new Set<PendingOutputWrite>()
  #failure: Error | undefined
  readonly #onTargetError = (failure: Error): void => this.#recordFailure(failure)

  constructor(target: Writable, onFailure?: (failure: Error) => void) {
    this.#target = target
    this.#onFailure = onFailure
    target.on('error', this.#onTargetError)
  }

  write(chunk: Uint8Array | string, encoding: BufferEncoding): Promise<void> {
    if (this.#failure) return Promise.reject(this.#failure)
    let pending: PendingOutputWrite
    const writing = new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (failure?: Error): void => {
        if (settled) return
        settled = true
        this.#pending.delete(pending)
        if (failure) reject(failure)
        else resolve()
      }
      pending = Object.freeze({ fail: settle })
      this.#pending.add(pending)
      try {
        this.#target.write(chunk, encoding, (failure) => {
          if (failure) this.#recordFailure(failure)
          else settle()
        })
      } catch (failure) {
        this.#recordFailure(failure)
      }
    })
    return this.#active.track(writing)
  }

  drain(): Promise<void> {
    return this.#active.drain()
  }

  closeTargetListener(): void {
    this.#target.off('error', this.#onTargetError)
  }

  #recordFailure(candidate: unknown): void {
    if (!this.#failure) {
      this.#failure = candidate instanceof Error
        ? candidate
        : new Error('Output failed')
      this.#onFailure?.(this.#failure)
    }
    for (const pending of [...this.#pending]) pending.fail(this.#failure)
  }
}

function writeDiagnostic(target: SharedOutputWriter, code: string): Promise<void> {
  const message = `Eido Profile MCP failed (${code}).\n`
  const diagnostic = Buffer.byteLength(message, 'utf8') <= PROFILE_MCP_LIMITS.maxDiagnosticBytes
    ? message
    : 'Eido Profile MCP failed.\n'
  return Effect.runPromise(Effect.ignore(step(() => target.write(diagnostic, 'utf8'))))
}
