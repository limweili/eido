import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import crossSpawn from 'cross-spawn'
import { Data, Deferred, Effect, Exit, Fiber, Option } from 'effect'
import { DEFAULT_LOCAL_HARNESS_SETTINGS } from '../src/brain/aiProviderTypes'
import { EIDO_BOARD_RUN_VARIABLE } from '../src/shared/eidoCliMcpContract'
import { callsFailingAs } from '../src/shared/promiseBoundary'
import { antigravityVersion, resolveDefaultCliCommand } from './cliSetupProcess'
import { harnessEnvironment } from './harnessEnvironment'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { HistoryRequiredError, openAiHarnessConversations } from './aiHarnessConversations'
import { createAntigravityProtocol, supportsInteractiveAgy } from './aiHarnessAntigravityProtocol'
import { createCodexHarnessProtocol } from './aiHarnessCodexProtocol'
import { createClaudeInput, createClaudePermissions } from './aiHarnessClaudeInput'
import { createHarnessPermissions } from './aiHarnessPermissions'
import { BOARD_TOOLS_SERVER_NAME, BOARD_TOOLS_SERVER_TYPE, type BoardTools, type OpenBoardTools } from './boardToolsServer'
import { createTurnSteering } from './aiHarnessSteering'
import { hasNotExited, processExists, sendSignal, stopWindowsTree, waitUntilGone } from './processTree'
import { createRepeatGuard } from './repeatedOutput'
import { activityForTool, progressActivity } from './aiHarnessActivity'
import type {
  AiHarnessActivity,
  AiHarnessAsset,
  AiHarnessEvent,
  AiHarnessRunRequest,
  AiHarnessRunResult,
  AiHarnessSteerRequest,
  AiHarnessSteerResult,
} from './aiHarnessBridgeContract'
import type { WorkspaceRoots } from './workspaceBridgeContract'
import {
  AI_HARNESS_EVENT_CHANNEL,
} from './aiHarnessBridgeContract'
import {
  assertTrustedAiHarnessRequest,
  type RendererBridgeEvent,
  type RendererBridgeWebContents,
} from './security'

type RendererTarget = RendererBridgeWebContents & {
  send(channel: typeof AI_HARNESS_EVENT_CHANNEL, payload: AiHarnessEvent): void
}

type ActiveRun = Readonly<{
  ideaId?: string
  steer(request: AiHarnessSteerRequest): Promise<AiHarnessSteerResult>
  answer(permissionId: string, allow: boolean): void
  cancel(): void
  settled: Deferred.Deferred<void>
}>

type PreparedAssets = Readonly<{
  directory?: string
  imagePaths: readonly string[]
  allPaths: readonly string[]
}>

type SpawnHarnessProcess = (
  command: string,
  args: string[],
  options: Readonly<{
    cwd: string
    env: NodeJS.ProcessEnv
    stdio: ['pipe', 'pipe', 'pipe']
    shell: false
    detached: boolean
  }>,
) => ChildProcessWithoutNullStreams

type PrepareHarnessAssets = (assets: readonly AiHarnessAsset[], directory?: string) => Promise<PreparedAssets>

const MAX_OUTPUT_LINE_CHARS = 4 * 1024 * 1024
const MAX_ANSWER_CHARS = 16 * 1024 * 1024
const OUTPUT_CLOSE_LIMIT_MS = 2_000
const SHUTDOWN_LIMIT_MS = 14_000

type Conversations = ReturnType<typeof openAiHarnessConversations>
type ConversationTurn = Effect.Success<ReturnType<Conversations['prepare']>>
type HarnessExit = Readonly<{ code: number | null; unavailable: boolean }>

class RunCanceled extends Data.TaggedError('RunCanceled') {}

class ToolLookupFailed extends Data.TaggedError('ToolLookupFailed')<{ cause: unknown }> {}

class WorkspaceUnavailable extends Data.TaggedError('WorkspaceUnavailable') {}

class AttachmentInvalid extends Data.TaggedError('AttachmentInvalid')<{ message: string }> {}

class AttachmentNotStaged extends Data.TaggedError('AttachmentNotStaged')<{ cause: unknown }> {}

class HarnessNotStarted extends Data.TaggedError('HarnessNotStarted')<{ cause: unknown }> {}

class HarnessStillRunning extends Data.TaggedError('HarnessStillRunning')<{ message: string }> {}

export type InstalledAiHarnessMainSession = Readonly<{
  beforeFolderChange(ideaId: string, deleting: boolean): Promise<unknown>
  route(event: RendererBridgeEvent, args: readonly unknown[]): Promise<AiHarnessRunResult | { canceled: true } | { answered: true } | { steer: AiHarnessSteerResult }>
  cancelRuns(): void
  close(): Promise<void>
}>

export function createInstalledAiHarnessMainSession({
  target,
  spawnProcess,
  prepareHarnessAssets,
  conversationRoot,
  resolveWorkspaceRoots,
  boardFilesDirectory,
  openBoardTools,
}: Readonly<{
  target: RendererTarget
  spawnProcess?: SpawnHarnessProcess
  prepareHarnessAssets?: PrepareHarnessAssets
  conversationRoot?: string
  resolveWorkspaceRoots?: (id: string | undefined, ideaId: string) => Promise<WorkspaceRoots>
  boardFilesDirectory?: (ideaId: string) => Promise<string | undefined>
  openBoardTools?: OpenBoardTools
}>): InstalledAiHarnessMainSession {
  const active = new Map<string, ActiveRun>()
  const conversations = openAiHarnessConversations({ root: conversationRoot })
  let closed = false
  let closing: Promise<void> | undefined

  return Object.freeze({
    beforeFolderChange(ideaId, deleting) {
      const stopping: Deferred.Deferred<void>[] = []
      for (const run of active.values()) {
        if (run.ideaId !== ideaId) continue
        if (!deleting) throw new Error('Finish current work before changing Board folders')
        run.cancel()
        stopping.push(run.settled)
      }
      return Effect.runPromise(allSettled(stopping))
    },
    async route(event, args) {
      const request = assertTrustedAiHarnessRequest(event, target, args)
      if (request.operation === 'steer') {
        return { steer: await active.get(request.requestId)?.steer(request) ?? 'next-turn' }
      }
      if (request.operation === 'answer') {
        active.get(request.requestId)?.answer(request.permissionId, request.allow)
        return { answered: true }
      }
      if (request.operation === 'cancel') {
        active.get(request.requestId)?.cancel()
        return { canceled: true }
      }
      if (closed) return { ok: false, error: 'canceled' }
      if (active.has(request.requestId)) {
        return { ok: false, error: 'busy' }
      }
      return Effect.runPromise(runHarness(request, target, active, spawnProcess, prepareHarnessAssets, conversations, resolveWorkspaceRoots, boardFilesDirectory, openBoardTools))
    },
    cancelRuns() {
      for (const run of active.values()) run.cancel()
    },
    close() {
      closed = true
      closing ??= Effect.runPromise(Effect.suspend(() => {
        const runs = [...active.values()]
        for (const run of runs) run.cancel()
        return allSettled(runs.map((run) => run.settled))
      }).pipe(
        Effect.timeoutOrElse({ duration: SHUTDOWN_LIMIT_MS, orElse: () => Effect.fail(new Error('AI harness shutdown timed out')) }),
        Effect.andThen(Effect.mapError(conversations.close, ({ cause }) => cause)),
      ))
      return closing
    },
  })
}

const allSettled = (runs: readonly Deferred.Deferred<void>[]) => (
  Effect.forEach(runs, (settled) => Deferred.await(settled), { concurrency: 'unbounded', discard: true })
)

const failure = (error: Extract<AiHarnessRunResult, { ok: false }>['error']): AiHarnessRunResult => ({ ok: false, error })

const lookUpTool = callsFailingAs(ToolLookupFailed)

const runHarness = (
  request: AiHarnessRunRequest,
  target: RendererTarget,
  active: Map<string, ActiveRun>,
  spawnProcess: SpawnHarnessProcess | undefined,
  prepareHarnessAssets: PrepareHarnessAssets | undefined,
  conversations: Conversations,
  resolveWorkspaceRoots?: (id: string | undefined, ideaId: string) => Promise<WorkspaceRoots>,
  boardFilesDirectory?: (ideaId: string) => Promise<string | undefined>,
  openBoardTools?: OpenBoardTools,
): Effect.Effect<AiHarnessRunResult> => Effect.suspend(() => {
  let temporaryDirectory: string | undefined
  let conversation: ConversationTurn | undefined
  let canceled = false
  let failed = false
  let stillRunning = false
  let child: ChildProcessWithoutNullStreams | undefined
  const closed = Deferred.makeUnsafe<HarnessExit>()
  let escalation: Fiber.Fiber<void> | undefined
  let windowsTermination: Fiber.Fiber<void> | undefined
  let outputEnd: Fiber.Fiber<void> | undefined
  let streamedText = ''
  let codexWrote = false
  let bufferedAnswer = ''
  let selectedWorkspace: string | undefined
  const steps = new Map<string, { step: number; sent: string }>()
  let stepCount = 0
  let writing: { text: string; identity: string; timer: ReturnType<typeof setTimeout> } | undefined
  const showWriting = () => {
    if (!writing) return
    clearTimeout(writing.timer)
    const { text, identity } = writing
    writing = undefined
    const activity = progressActivity(text)
    if (activity) sendActivity(activity, identity)
  }
  const sendActivity = (activity: AiHarnessActivity, identity?: string) => {
    if (canceled || failed) return
    const { path, rootIndex, ...rest } = activity
    const presented = !selectedWorkspace && path ? rest : activity
    const key = identity && identity.length <= 256 ? identity : `event-${stepCount}`
    const known = steps.get(key)
    const sent = JSON.stringify([presented.detail, path, rootIndex])
    if (known && (known.sent === sent || (!presented.detail && !path))) return
    const step = known?.step ?? ++stepCount
    steps.set(key, { step, sent })
    if (steps.size > 256) steps.delete(steps.keys().next().value!)
    sendIfRendererOpen(target, { version: 1, requestId: request.requestId, kind: 'activity', activity: { ...presented, step } })
  }
  const reportActivity = (activity: AiHarnessActivity, identity?: string) => {
    showWriting()
    sendActivity(activity, identity)
  }
  const reportProgress = (text: string, identity: string) => {
    if (writing?.identity === identity) { writing.text = text; return }
    showWriting()
    writing = { text, identity, timer: setTimeout(showWriting, 120) }
    writing.timer.unref()
    if (!steps.has(identity)) showWriting()
  }
  let pendingText = ''
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(flushTimer)
    flushTimer = undefined
    if (!pendingText) return
    sendIfRendererOpen(target, { version: 1, requestId: request.requestId, kind: 'chunk', text: pendingText })
    pendingText = ''
  }
  let fallbackText: string | undefined
  let priorAntigravityResponses = ''
  let responseId: number | undefined
  let writingPart = 0
  const resetAnswer = () => {
    writingPart++
    if (request.harness === 'antigravity') priorAntigravityResponses += bufferedAnswer
    bufferedAnswer = ''
    fallbackText = undefined
  }

  let threadId: string | undefined
  let protocolCompleted = false
  const settled = Deferred.makeUnsafe<void>()
  const endOutput = Effect.fnUntraced(function* (running: ChildProcessWithoutNullStreams) {
    if (Option.isSome(yield* Deferred.await(closed).pipe(Effect.timeoutOption(OUTPUT_CLOSE_LIMIT_MS)))) return
    stillRunning = true
    for (const stream of [running.stdin, running.stdout, running.stderr]) stream.destroy()
    Deferred.doneUnsafe(closed, Effect.succeed({ code: running.exitCode, unavailable: false }))
  })
  const stopOnWindows = Effect.fnUntraced(function* (running: ChildProcessWithoutNullStreams) {
    if (!(yield* stopWindowsTree(running, 'taskkill'))) stillRunning = true
    yield* endOutput(running)
  })
  const terminate = () => {
    if (!child || Deferred.isDoneUnsafe(closed)) return
    const running = child
    const stopping = canceled || failed || protocolCompleted
    if (process.platform === 'win32' && running.pid) {
      if (stopping) windowsTermination ??= Effect.runFork(stopOnWindows(running))
      return
    }
    signalHarnessTree(running, 'SIGTERM')
    escalation ??= Effect.runFork(Deferred.await(closed).pipe(
      Effect.timeoutOrElse({ duration: 1500, orElse: () => Effect.sync(() => signalHarnessTree(running, 'SIGKILL')) }),
      Effect.asVoid,
    ))
    if (stopping) outputEnd ??= Effect.runFork(Fiber.join(escalation).pipe(Effect.andThen(endOutput(running))))
  }
  const discovery = new AbortController()
  const steering = createTurnSteering()
  let claude: ReturnType<typeof createClaudeInput> | undefined
  let cancelProtocol: (() => void) | undefined
  let boardTools: BoardTools | undefined
  const permissions = createHarnessPermissions((waiting) => (
    sendIfRendererOpen(target, { version: 1, requestId: request.requestId, kind: 'permissions', permissions: waiting })
  ))
  const endAccess = () => {
    permissions.close()
    void boardTools?.close().catch(() => undefined)
  }
  const cancel = () => {
    canceled = true
    steering.close()
    endAccess()
    discovery.abort()
    try { cancelProtocol?.() } catch { }
    terminate()
  }
  const fail = () => { failed = true; steering.close(); endAccess(); terminate() }
  let repeating = false
  const repeats = createRepeatGuard()
  const watchWriting = (delta: string) => {
    if (canceled || failed || !repeats(delta)) return
    repeating = true
    fail()
  }
  const append = (delta: string) => {
    if (!delta || canceled || failed) return
    if (priorAntigravityResponses.length + streamedText.length + delta.length > MAX_ANSWER_CHARS) { fail(); return }
    streamedText += delta
    pendingText += delta
    flushTimer ??= setTimeout(flush, 50)
    flushTimer.unref()
  }
  active.set(request.requestId, { ideaId: request.ideaId, cancel, settled, steer: steering.steer, answer: permissions.answer })

  let protocol: ReturnType<typeof createAntigravityProtocol> | ReturnType<typeof createCodexHarnessProtocol> | undefined
  let stdoutBuffer = ''
  let consumeLine: (line: string) => void = () => undefined

  const watchChild = (started: ChildProcessWithoutNullStreams) => {
    let unavailable = false
    started.once('error', (error: NodeJS.ErrnoException) => {
      unavailable = error.code === 'ENOENT'
      if (!started.pid) Deferred.doneUnsafe(closed, Effect.succeed({ code: null, unavailable }))
      else if (!unavailable) fail()
    })
    started.once('exit', () => { endAccess(); terminate() })
    started.once('close', (code) => { Deferred.doneUnsafe(closed, Effect.succeed({ code, unavailable })) })
  }

  const joinTree = (started: ChildProcessWithoutNullStreams) => (
    Effect.suspend(() => windowsTermination ? Fiber.join(windowsTermination) : Effect.void).pipe(
      Effect.andThen(joinHarnessTree(started)),
      Effect.catch(() => Effect.sync(() => { stillRunning = true })),
    )
  )

  const stopIfCanceled = Effect.suspend(() => canceled ? Effect.fail(new RunCanceled()) : Effect.void)

  const findFolders = Effect.gen(function* () {
    if (!request.ideaId) return { granted: { editable: [], readOnly: [] }, workspaceRoots: [] }
    const ideaId = request.ideaId
    if (!resolveWorkspaceRoots) return yield* new WorkspaceUnavailable()
    const granted = yield* Effect.tryPromise({
      try: () => resolveWorkspaceRoots(request.workspaceId, ideaId),
      catch: () => new WorkspaceUnavailable(),
    })
    const paths = process.platform === 'win32' ? path.win32 : path.posix
    const roots = [...granted.editable, ...granted.readOnly]
    if (Boolean(request.workspaceId) !== Boolean(roots.length) || roots.some((root) => !paths.isAbsolute(root))) {
      return yield* new WorkspaceUnavailable()
    }
    if (granted.editable.length || !boardFilesDirectory) return { granted, workspaceRoots: granted.editable }
    const files = yield* Effect.tryPromise({
      try: () => boardFilesDirectory(ideaId),
      catch: () => new WorkspaceUnavailable(),
    }).pipe(Effect.orElseSucceed(() => undefined))
    return { granted, workspaceRoots: files ? [files] : [] }
  })

  const perform = Effect.gen(function* () {
    const env = harnessEnvironment()
    const command = !spawnProcess && request.command === DEFAULT_LOCAL_HARNESS_SETTINGS[request.harness].command
      ? yield* lookUpTool(() => resolveDefaultCliCommand(request.harness, env, discovery.signal)) : request.command
    yield* stopIfCanceled
    if (!command) return failure('unavailable')
    const wantsAcp = request.harness === 'antigravity' && !request.skill && Boolean(request.interactive || request.ideaId)
      && !(yield* findFolders).granted.readOnly.length
    const agyVersion = wantsAcp ? yield* lookUpTool(() => antigravityVersion(command, env, discovery.signal, () => { stillRunning = true })) : undefined
    const useAcp = wantsAcp && (agyVersion === undefined ? path.isAbsolute(command) : supportsInteractiveAgy(agyVersion))
    yield* stopIfCanceled
    if (request.conversation) conversation = yield* conversations.prepare(request, useAcp ? 'agy-acp' : undefined)
    yield* stopIfCanceled
    const prepared = yield* prepareHarnessAssets
      ? staging(() => prepareHarnessAssets(request.assets, conversation?.directory))
      : prepareAssets(request.assets, conversation?.directory)
    if (!conversation) temporaryDirectory = prepared.directory
    yield* stopIfCanceled
    const input = conversation?.threadId && !request.skill ? request.conversation!.message : request.prompt
    const { granted, workspaceRoots } = yield* findFolders
    const readableRoots = [...workspaceRoots, ...granted.readOnly]
    const prompt = promptWithReadOnlyFolders(
      promptWithAssets(!request.skill && input.trimStart().startsWith('/') ? `## Question\n\n${input}` : input, prepared),
      granted.readOnly,
    )
    selectedWorkspace = workspaceRoots[0]
    yield* stopIfCanceled
    const ideaId = request.ideaId
    const asks = Boolean(ideaId) && (request.harness !== 'antigravity' || useAcp)
    const askForAccess = asks && granted.readOnly.length === 0 ? permissions.ask : undefined
    if (ideaId && asks && openBoardTools) {
      boardTools = yield* Effect.tryPromise(() => openBoardTools({ ideaId, client: request.harness, ask: permissions.ask })).pipe(
        Effect.orElseSucceed(() => undefined),
      )
      yield* stopIfCanceled
    }
    const task = boardTools ? `${prompt}\n\n${boardGuidance(ideaId!, request.cardId, askForAccess !== undefined)}` : prompt
    const cwd = selectedWorkspace ?? conversation?.directory ?? prepared.directory ?? os.tmpdir()
    const launch = () => {
      const started = (spawnProcess ?? crossSpawn as SpawnHarnessProcess)(command, argsFor(request, {
        threadId: conversation?.threadId,
        attachmentDirectory: selectedWorkspace && prepared.allPaths.length > 0 ? prepared.directory : undefined,
        roots: workspaceRoots,
        readOnlyRoots: granted.readOnly,
        commands: granted.editable.length > 0,
        useAcp, asks, boardTools,
      }), {
        cwd,
        env: {
          ...(asks ? runEnvironment(env, boardTools) : env),
          [EIDO_BOARD_RUN_VARIABLE]: '1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
      })
      child = started
      watchChild(started)
      return started
    }
    const converse = (started: ChildProcessWithoutNullStreams) => {
      started.stdin.on('error', () => { if (!protocolCompleted && !canceled) fail() })
      const shared = {
        cwd,
        prompt: task,
        workspaceRoots,
        readableRoots,
        threadId: conversation?.threadId,
        ask: askForAccess,
        boardTools,
        onActivity: reportActivity,
        onProgress: reportProgress,
        write: (message: unknown) => { started.stdin.write(`${JSON.stringify(message)}\n`) },
        onComplete: (result: { threadId: string; text: string }) => {
          steering.close()
          permissions.close()
          threadId = result.threadId
          fallbackText = result.text
          protocolCompleted = true
          endAccess()
          started.stdin.end()
          terminate()
        },
        onError: fail,
      }
      const acp = useAcp ? createAntigravityProtocol({
        ...shared,
        model: antigravityModelFor(request.model.trim()),
        maxAnswerChars: MAX_ANSWER_CHARS,
        onWriting: watchWriting,
      }) : undefined
      cancelProtocol = acp?.cancel
      const codex = request.harness === 'codex' ? createCodexHarnessProtocol({
        interactive: request.interactive,
        model: request.model,
        reasoningEffort: request.reasoningEffort,
        ...shared,
        imagePaths: prepared.imagePaths,
        persistSession: Boolean(conversation),
        ignoreProjectInstructions: !granted.editable.length,
        skill: request.skill,
        needsStrictSandbox: usesReadOnlySandbox(request.harness, granted.readOnly),
        onWriting: (text) => {
          codexWrote = true
          watchWriting(text)
        },
        onDelta: append,
      }) : undefined
      const sameWorkspace = async () => {
        if (!resolveWorkspaceRoots || !request.ideaId) return false
        const roots = await resolveWorkspaceRoots(request.workspaceId, request.ideaId)
        return sameRoots(roots.editable, granted.editable) && sameRoots(roots.readOnly, granted.readOnly)
      }
      const receiver = acp ?? codex
      protocol = receiver
      const claudeAsks = asks && request.harness === 'claude-code'
      const answerClaude = claudeAsks ? createClaudePermissions(shared.write, askForAccess ?? (async () => false)) : undefined
      if (request.harness === 'claude-code' && (request.interactive || claudeAsks)) claude = createClaudeInput(shared.write, fail, conversation?.threadId)
      const live = receiver ?? claude
      if (request.interactive && live) steering.bind(live.steer, sameWorkspace)
      consumeLine = (line: string) => {
        if (failed || canceled || (protocolCompleted && request.interactive) || !line.trim()) return
        if (line.length > MAX_OUTPUT_LINE_CHARS) { fail(); return }
        if (receiver) {
          try { receiver.receive(JSON.parse(line)) } catch { fail() }
          return
        }
        if (answerClaude?.(line)) return
        const parsed = parseOutputLine(request.harness, line, readableRoots, claude)
        if (!parsed) return
        if (parsed.error) { fail(); return }
        if (parsed.activity) reportActivity(parsed.activity, parsed.activityId)
        if (parsed.completed) {
          protocolCompleted = true
          threadId = parsed.threadId
          steering.close()
          endAccess()
          if (claude) started.stdin.end()
          if (process.platform === 'win32' || !hasNotExited(started)) terminate()
        }
        if (parsed.reset || (parsed.responseId !== undefined && responseId !== undefined && responseId !== parsed.responseId)) resetAnswer()
        if (parsed.responseId !== undefined) responseId = parsed.responseId
        if (parsed.fallback !== undefined) fallbackText = parsed.fallback
        if (parsed.delta) {
          if (priorAntigravityResponses.length + bufferedAnswer.length + parsed.delta.length > MAX_ANSWER_CHARS) { fail(); return }
          watchWriting(parsed.delta)
          if (failed) return
          bufferedAnswer += parsed.delta
          reportProgress(bufferedAnswer, `writing-${writingPart}`)
        }
      }
      started.stdout.setEncoding('utf8')
      started.stdout.on('data', (chunk: string) => {
        stdoutBuffer += chunk
        let newline: number
        while ((newline = stdoutBuffer.indexOf('\n')) >= 0) {
          const line = stdoutBuffer.slice(0, newline)
          stdoutBuffer = stdoutBuffer.slice(newline + 1)
          consumeLine(line)
        }
        if (stdoutBuffer.length > MAX_OUTPUT_LINE_CHARS) { stdoutBuffer = ''; fail() }
      })
      started.stderr.resume()
      if (receiver) receiver.start()
      else if (claude) claude.start(withSkill(task, request.skill))
      else started.stdin.end(promptForHarness(request.harness, task, request.skill))
    }
    const exit = yield* Effect.acquireUseRelease(
      Effect.try({ try: launch, catch: (cause) => new HarnessNotStarted({ cause }) }),
      (started) => Effect.gen(function* () {
        yield* Effect.try({ try: () => converse(started), catch: (cause) => new HarnessNotStarted({ cause }) })
        const ended = yield* Deferred.await(closed)
        steering.close()
        yield* joinTree(started)
        return ended
      }),
      (started, ended) => Exit.isSuccess(ended) ? Effect.void : Effect.gen(function* () {
        fail()
        yield* Deferred.await(closed)
        yield* joinTree(started)
      }),
    )
    if (stdoutBuffer.trim()) consumeLine(stdoutBuffer)
    yield* stopIfCanceled
    if (exit.unavailable) return failure('unavailable')
    if (repeating) return failure('repeating')
    if (failed || (exit.code !== 0 && !(protocolCompleted && (protocol || windowsTermination)))) {
      return failure(!codexWrote && usesReadOnlySandbox(request.harness, granted.readOnly) ? 'read-only-unsupported' : 'failed')
    }
    if (!protocolCompleted || (conversation?.threadId && threadId !== conversation.threadId)) return failure('incompatible-output')
    if (fallbackText !== undefined) {
      if (priorAntigravityResponses) {
        if (!fallbackText.startsWith(priorAntigravityResponses)) return failure('incompatible-output')
        fallbackText = fallbackText.slice(priorAntigravityResponses.length)
      }
      const expectedPrefix = request.harness === 'codex' ? streamedText : bufferedAnswer
      if (!fallbackText.startsWith(expectedPrefix)) return failure('incompatible-output')
      append(fallbackText.slice(streamedText.length))
    }
    if (failed || !streamedText.trim()) return failure('incompatible-output')
    if (conversation && threadId && steering.confirmedInputs) yield* conversation.complete(threadId, streamedText, steering.confirmedInputs)
    return { ok: true, text: streamedText } as const
  })

  const cleanUp = Effect.gen(function* () {
    clearTimeout(writing?.timer)
    steering.close()
    claude?.close()
    permissions.close()
    const tools = boardTools
    if (tools) yield* Effect.ignore(Effect.tryPromise(() => tools.close()))
    flush()
    if (temporaryDirectory) yield* removeStagedFiles(temporaryDirectory)
    if (!child?.pid && conversation) yield* Effect.ignore(conversation.restoreBeforeLaunch)
    conversation?.release()
    active.delete(request.requestId)
    Deferred.doneUnsafe(settled, Effect.void)
  })

  const canceledOr = (error: 'failed' | 'workspace-unavailable') => Effect.sync(() => failure(canceled ? 'canceled' : error))
  return perform.pipe(
    Effect.catch((error) => error instanceof HistoryRequiredError
      ? Effect.succeed(failure('needs-history'))
      : canceledOr(error._tag === 'WorkspaceUnavailable' ? 'workspace-unavailable' : 'failed')),
    Effect.catchDefect(() => canceledOr('failed')),
    Effect.map((result): AiHarnessRunResult => {
      if (!stillRunning) return result
      return result.ok ? { ...result, stillRunning } : failure('still-running')
    }),
    Effect.ensuring(cleanUp),
  )
})

function usesReadOnlySandbox(harness: AiHarnessRunRequest['harness'], readOnlyRoots: readonly string[]): boolean {
  return harness === 'codex' && process.platform === 'win32' && readOnlyRoots.length > 0
}

type RunAccess = Readonly<{
  threadId?: string
  attachmentDirectory?: string
  roots: readonly string[]
  readOnlyRoots: readonly string[]
  commands: boolean
  useAcp: boolean
  asks: boolean
  boardTools?: BoardTools
}>

const BOARD_KEY_VARIABLE = 'EIDO_BOARD_KEY'
const NO_TOOL_LIMIT_MS = String(24 * 60 * 60 * 1000)

function runEnvironment(env: NodeJS.ProcessEnv, boardTools?: BoardTools): NodeJS.ProcessEnv {
  const direct = [env.NO_PROXY ?? env.no_proxy, '127.0.0.1'].filter(Boolean).join(',')
  return {
    ...env,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    ...(boardTools ? {
      [BOARD_KEY_VARIABLE]: boardTools.key,
      MCP_TOOL_TIMEOUT: NO_TOOL_LIMIT_MS,
      CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: NO_TOOL_LIMIT_MS,
      NO_PROXY: direct,
      no_proxy: direct,
    } : {}),
  }
}

function boardGuidance(ideaId: string, cardId: string | undefined, moreAccess: boolean): string {
  const command = (id: string, name: string, payload: Readonly<Record<string, unknown>>) => ({ version: 1, id, name, payload: { ideaId, ...payload } })
  const example = {
    version: 1, schemaVersion: 1, expectedRevision: 12, idempotencyKey: 'a new value for each change', dryRun: false,
    commands: [
      command('new', 'card.create', { kind: 'note', body: 'Text', ...(cardId ? { near: [cardId] } : { position: { x: 0, y: 0 } }) }),
      ...(cardId ? [command('link', 'connection.create', { from: { createdByCommandId: 'new' }, to: { cardId } })] : []),
    ],
  }
  return [
    '## THIS BOARD',
    `You are answering in ${cardId ? `Card ${JSON.stringify(cardId)}` : 'a Card'} on an open Eido Board. Its ideaId is ${JSON.stringify(ideaId)}. `
      + `The ${BOARD_TOOLS_SERVER_NAME} tools read and change this Board, and only this Board. Use them when the person asks about its Cards or asks you to add, edit, move or connect Cards. Do not use the eido command or another Eido server for this.`,
    'To change the Board, read what you will change first. Each read returns the revision of the text in it. Then send command_batch exactly in this form, with the revision from that read as expectedRevision. If you only add Cards or Connections, use the revision from profile_status:',
    JSON.stringify(example),
    `To find Cards, send graph_query with ${JSON.stringify({ recordKinds: ['block', 'card', 'connection'], projection: ['from', 'kind', 'position', 'text', 'title', 'to'], limit: 100, byteLimit: 131_072 })}. A block holds the text of the Card whose id is its parentId.`,
    'Other payloads, each also with ideaId: card.update-content {cardId, body}; cards.arrange {frames: [{card: {cardId}, position: {x, y}}]}; card.delete {cardId}; connection.delete {connectionId}. '
      + 'After you change text, use the revision that command_batch returned for the next change. '
      + 'After a conflict, the person may have changed the same text: read the Card again, put your change into the text that is there now, and send it with the revision from that read and a new idempotencyKey. Do not send your old text again with only a newer revision. '
      + 'Eido asks the person before a delete.',
    ...(moreAccess ? ['If the person asks for something that needs a file, command or network access you do not have, request approval for it with your own tool instead of refusing. Eido shows the request to the person and gives you their answer.'] : []),
  ].join('\n\n')
}

function argsFor(
  request: AiHarnessRunRequest,
  { threadId, attachmentDirectory, roots, readOnlyRoots, commands, useAcp, asks, boardTools }: RunAccess,
): string[] {
  const model = request.model.trim()
  const additionalDirectories = roots.slice(1)
  const access = {
    files: roots.length > 0, commands, asks, board: Boolean(boardTools), skill: Boolean(request.skill),
    moreAccess: asks && readOnlyRoots.length === 0,
  }
  const readOnlyPaths = [...(attachmentDirectory ? [attachmentDirectory] : []), ...readOnlyRoots]
  switch (request.harness) {
    case 'claude-code':
      return [
        '-p',
        '--verbose',
        ...(request.skill ? [] : asks ? ['--setting-sources', '', '--strict-mcp-config'] : ['--safe-mode']),
        ...(request.skill && !access.commands ? ['--setting-sources', 'user'] : []),
        ...(boardTools ? ['--mcp-config', JSON.stringify({ mcpServers: { [BOARD_TOOLS_SERVER_NAME]: {
          type: BOARD_TOOLS_SERVER_TYPE, url: boardTools.url, headers: { Authorization: `Bearer \${${BOARD_KEY_VARIABLE}}` }, alwaysLoad: true,
        } } })] : []),
        ...(request.skill || request.interactive || asks ? ['--input-format', 'stream-json'] : []),
        ...(request.interactive ? ['--replay-user-messages'] : []),
        '--output-format', 'stream-json',
        '--include-partial-messages',
        ...(request.conversation ? [] : ['--no-session-persistence']),
        ...(threadId ? ['--resume', threadId] : []),
        '--permission-mode', access.files ? 'acceptEdits' : access.moreAccess ? 'default' : 'dontAsk',
        ...(access.moreAccess ? ['--permission-prompt-tool', 'stdio'] : ['--permission-prompts', 'none']),
        '--settings', JSON.stringify(claudePermissions(access, readOnlyPaths)),
        ...(additionalDirectories.length ? ['--add-dir', ...additionalDirectories] : []),
        ...(model && model !== 'default' ? ['--model', model] : []),
        ...claudeEffortArgs(request.reasoningEffort),
      ]
    case 'codex':
      return [
        ...(usesReadOnlySandbox(request.harness, readOnlyRoots) ? ['-c', 'windows.sandbox=mxc'] : []),
        'app-server', '--listen', 'stdio://',
      ]
    case 'antigravity':
      {
        const antigravityModel = antigravityModelFor(model)
        const restricted = [...(access.files ? [] : ['write_file(*)']), ...(access.commands ? [] : ['command(*)'])]
        const settings = JSON.stringify({
          toolPermission: 'proceed-in-sandbox',
          allowNonWorkspaceAccess: false,
          permissions: {
            allow: ['read_url(*)', ...readOnlyPaths.map((directory) => `read_file(${directory})`)],
            ask: asks ? restricted : [],
            deny: [...readOnlyRoots.map((directory) => `write_file(${directory})`), ...(asks ? [] : restricted)],
          },
        })
        const directories = additionalDirectories.flatMap((directory) => ['--add-dir', directory])
        if (useAcp) return ['--settings', settings, 'acp', '--sandbox', '--disable-telemetry', ...directories]
        return [
          '--print=',
          '--input-format', 'stream-json',
          '--output-format', 'stream-json',
          '--sandbox',
          '--no-server',
          ...directories,
          '--mode', 'accept-edits',
          '--settings', settings,
          ...(threadId ? ['--conversation', threadId] : []),
          ...(antigravityModel && antigravityModel !== 'default' ? ['--model', antigravityModel] : []),
        ]
      }
  }
}

function claudePermissions(
  access: Readonly<{ files: boolean; commands: boolean; asks: boolean; board: boolean; skill: boolean; moreAccess: boolean }>,
  readOnlyPaths: readonly string[],
) {
  const sandboxedCommands = access.commands && process.platform !== 'win32'
  const restricted = [
    ...(!access.files ? ['Edit', 'Write', 'NotebookEdit'] : []),
    ...(!sandboxedCommands ? ['Bash', 'PowerShell', 'Monitor'] : []),
  ]
  const refused = [
    ...(access.asks ? ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', ...(access.skill ? ['mcp__eido'] : [])] : []),
    ...(access.moreAccess ? [] : restricted),
  ]
  return {
    permissions: {
      allow: ['WebSearch', 'WebFetch', ...(access.board ? [`mcp__${BOARD_TOOLS_SERVER_NAME}`] : []), ...readOnlyPaths.map((directory) => `Read(${claudeDirectoryPattern(directory)})`)],
      deny: [
        ...readOnlyPaths.map((directory) => `Edit(${claudeDirectoryPattern(directory)})`),
        ...refused,
      ],
      ...(access.moreAccess && access.skill ? { ask: restricted } : {}),
      ...(access.moreAccess && !access.skill ? {} : { blockWritesOutsideWorkingDirectories: true }),
    },
    ...(sandboxedCommands ? {
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: access.moreAccess && !access.skill,
        ...(readOnlyPaths.length ? { filesystem: { denyWrite: readOnlyPaths } } : {}),
      },
    } : {}),
  }
}

function claudeDirectoryPattern(directory: string): string {
  const normalized = process.platform === 'win32'
    ? directory.replace(/\\/g, '/').replace(/^([a-z]):/i, (_match, drive: string) => `/${drive.toLowerCase()}`)
    : directory
  return `/${normalized.replace(/[*?[\]\\]/g, '\\$&').replace(/\/$/, '')}/**`
}

function claudeEffortArgs(effort: AiHarnessRunRequest['reasoningEffort']): string[] {
  const supported = effort === 'xhigh'
    ? 'max'
    : effort === 'veryHigh' ? 'xhigh'
    : effort === 'minimal' || effort === 'none'
      ? 'low'
      : effort
  return ['--effort', supported]
}

function antigravityModelFor(model: string): string {
  return model === 'auto' || model === 'flash' || model === 'pro' ? 'default' : model
}

const removeStagedFiles = (directory: string) => Effect.ignore(
  staging(() => rm(directory, { recursive: true, force: true })),
)

const staging = callsFailingAs(AttachmentNotStaged)

const prepareAssets = Effect.fnUntraced(function* (assets: readonly AiHarnessAsset[], existingDirectory?: string) {
  const directory = existingDirectory ?? (yield* staging(() => mkdtemp(path.join(os.tmpdir(), 'eido-ai-'))))
  const allPaths: string[] = []
  const imagePaths: string[] = []
  const stageAll = Effect.gen(function* () {
    for (const asset of assets) {
      const bytes = decodeDataUrl(asset.dataUrl)
      if (!bytes) return yield* new AttachmentInvalid({ message: 'Attachment is not a base64 data URL' })
      const fingerprint = createHash('sha256').update(bytes).digest('hex')
      const filePath = path.join(directory, `${fingerprint}-${safeAssetName(asset)}`)
      yield* staging(() => writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 })).pipe(
        Effect.catchIf(({ cause }) => (cause as NodeJS.ErrnoException).code === 'EEXIST', () => Effect.void),
      )
      allPaths.push(filePath)
      if (asset.kind === 'image') imagePaths.push(filePath)
    }
    return { directory, imagePaths, allPaths }
  })
  return yield* stageAll.pipe(
    Effect.onError(() => existingDirectory ? Effect.void : removeStagedFiles(directory)),
  )
})

function promptWithAssets(prompt: string, assets: PreparedAssets): string {
  if (assets.allPaths.length === 0) return prompt
  return [
    prompt,
    '## ATTACHMENTS',
    'The following local files are part of the user context. Use the harness file tools to inspect them when relevant:',
    ...assets.allPaths.map((filePath, index) => `${index + 1}. ${filePath}`),
  ].join('\n\n')
}

function promptWithReadOnlyFolders(prompt: string, folders: readonly string[]): string {
  if (folders.length === 0) return prompt
  return [
    prompt,
    '## READ-ONLY FOLDERS',
    'You can read and search the files in these folders, but you cannot change them. Save any new or edited file in the current folder instead:',
    ...folders.map((folder, index) => `${index + 1}. ${folder}`),
  ].join('\n\n')
}

function sameRoots(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((root, index) => root === right[index])
}

function withSkill(prompt: string, skill?: AiHarnessRunRequest['skill']): string {
  return skill ? `/${skill.name}${skill.args ? ` ${skill.args}` : ''}\n\n${prompt}` : prompt
}

function promptForHarness(harness: AiHarnessRunRequest['harness'], prompt: string, skill?: AiHarnessRunRequest['skill']): string {
  const content = withSkill(prompt, skill)
  if (harness === 'claude-code' && skill) return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`
  if (harness !== 'antigravity') return content
  return `${JSON.stringify({
    event: 'user',
    message: { role: 'user', content },
  })}\n`
}

function parseOutputLine(
  harness: AiHarnessRunRequest['harness'],
  line: string,
  workspaceRoots: readonly string[] = [],
  claude?: ReturnType<typeof createClaudeInput>,
): { activity?: AiHarnessActivity; activityId?: string; delta?: string; fallback?: string; threadId?: string; error?: boolean; completed?: boolean; reset?: boolean; responseId?: number } | undefined {
  const trimmed = line.trim()
  if (!trimmed) return undefined
  try {
    const event = JSON.parse(trimmed) as Record<string, unknown>
    if (harness === 'claude-code') {
      if (event.parent_tool_use_id !== undefined && event.parent_tool_use_id !== null) return undefined
      const response = claude?.observe(event)
      if (response === 'error') return { error: true }
      if (response === 'waiting') return { reset: true }
      const streamEvent = event.event as Record<string, unknown> | undefined
      const delta = streamEvent?.delta as Record<string, unknown> | undefined
      if (streamEvent?.type === 'message_start') return { reset: true }
      if (streamEvent?.type === 'content_block_start') {
        const block = streamEvent.content_block as Record<string, unknown> | undefined
        if (block?.type === 'tool_use' && block.name !== 'ToolSearch') return { activity: activityForTool(block.name, block.input, workspaceRoots), activityId: typeof block.id === 'string' ? block.id : undefined }
      }
      if (event.type === 'assistant') {
        const message = event.message as Record<string, unknown> | undefined
        const block = Array.isArray(message?.content) ? message.content.find((part: Record<string, unknown>) => part?.type === 'tool_use') as Record<string, unknown> | undefined : undefined
        if (block && block.name !== 'ToolSearch') return { activity: activityForTool(block.name, block.input, workspaceRoots), activityId: typeof block.id === 'string' ? block.id : undefined }
      }
      if (event.type === 'system' && event.subtype === 'compact_boundary') return { activity: { kind: 'compaction', label: 'Compacting conversation' } }
      if (event.type === 'tool_progress' && event.tool_name !== 'ToolSearch') return { activity: activityForTool(event.tool_name, undefined, workspaceRoots), activityId: typeof event.tool_use_id === 'string' ? event.tool_use_id : undefined }
      if (streamEvent?.type === 'content_block_delta' && delta?.type === 'text_delta') {
        return { delta: typeof delta.text === 'string' ? delta.text : '' }
      }
      if (event.type !== 'result') return undefined
      if (event.is_error === true || event.subtype !== 'success' || typeof event.result !== 'string') return { error: true }
      return {
        completed: true,
        fallback: event.result,
        threadId: typeof event.session_id === 'string' ? event.session_id : undefined,
      }
    }
    const eventType = typeof event.event === 'string' ? event.event : event.type
    if (harness === 'antigravity' && eventType === 'step_update') {
      const update = event.step_update as Record<string, unknown> | undefined
      if (update?.step_type === 'tool') {
        const info = update.tool_info as Record<string, unknown> | undefined
        return { activity: activityForTool(info?.name, info?.parameters ?? info?.input ?? info?.arguments, workspaceRoots), activityId: `agy-tool:${String(update.step_index)}` }
      }
      if (update?.step_type === 'checkpoint' || update?.step_type === 'conversation_summary') return { activity: { kind: 'compaction', label: 'Compacting conversation' }, activityId: `agy-compact:${String(update.step_index)}` }
      if (update?.step_type !== 'agent_response') return undefined
      const content = firstText(update.text_delta)
      return { delta: content, responseId: typeof update.step_index === 'number' ? update.step_index : undefined }
    }
    if (event.type === 'message') {
      const message = event.message as Record<string, unknown> | undefined
      const role = typeof event.role === 'string'
        ? event.role
        : typeof message?.role === 'string'
          ? message.role
          : undefined
      if (role !== 'assistant' && role !== 'model') return undefined
      const content = firstText(
        event.content,
        event.text,
        message?.content,
        message?.text,
      )
      return content ? { delta: content } : undefined
    }
    if (harness === 'antigravity' && eventType === 'result') {
      const result = event.result as Record<string, unknown> | undefined
      if (result?.status !== 'SUCCESS') return { error: true }
      const response = firstText(result.response)
      if (response === undefined) return { error: true }
      return { completed: true, fallback: response, threadId: typeof result.conversation_id === 'string' ? result.conversation_id : undefined }
    }
    return undefined
  } catch {
    return undefined
  }
}

const joinHarnessTree = Effect.fnUntraced(function* (child: ChildProcessWithoutNullStreams) {
  if (process.platform === 'win32' || !child.pid) return
  const group = -child.pid
  const alive = () => processExists(group)
  if (!alive() || !sendSignal(group, 'SIGTERM')) return
  if (yield* waitUntilGone(alive, 1500)) return
  if (!sendSignal(group, 'SIGKILL')) return
  if (!(yield* waitUntilGone(alive, 1000))) {
    return yield* new HarnessStillRunning({ message: 'AI harness process group did not exit' })
  }
})

function signalHarnessTree(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (child.pid && sendSignal(-child.pid, signal)) return
  child.kill(signal)
}

function firstText(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') return candidate
    if (Array.isArray(candidate)) {
      const parts = candidate.flatMap((part) => {
        if (typeof part === 'string') return [part]
        if (part && typeof part === 'object') {
          const value = part as Record<string, unknown>
          return typeof value.text === 'string' ? [value.text] : []
        }
        return []
      })
      if (parts.length > 0) return parts.join('')
    }
    if (candidate && typeof candidate === 'object') {
      const value = candidate as Record<string, unknown>
      if (typeof value.text === 'string') return value.text
    }
  }
  return undefined
}

function sendIfRendererOpen(target: RendererTarget, event: AiHarnessEvent): boolean {
  try {
    target.send(AI_HARNESS_EVENT_CHANNEL, Object.freeze(event))
    return true
  } catch {
    return false
  }
}

function safeAssetName(asset: AiHarnessAsset): string {
  const cleaned = asset.name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned.slice(0, 160) || `attachment.${extensionForMime(asset.mimeType)}`
}

function extensionForMime(mimeType: string): string {
  const extension = mimeType.split('/')[1]?.split(';')[0]?.trim()
  return extension && /^[a-z0-9]+$/i.test(extension) ? extension : 'bin'
}

function decodeDataUrl(dataUrl: string): Buffer | undefined {
  const match = /^data:[^;,]+;base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl)
  return match ? Buffer.from(match[1]!.replace(/\s/g, ''), 'base64') : undefined
}
