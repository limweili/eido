import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Data, Deferred, Effect, Semaphore } from 'effect'
import { callsFailingAs } from '../src/shared/promiseBoundary'
import type { AiHarnessRunRequest } from './aiHarnessBridgeContract'

const REFERENCE_LIMIT = 128
const REFERENCE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const MANIFEST_LIMIT_BYTES = 512 * 1024
const MANIFEST_NAME = 'references.json'
const WORKSPACE_NAME = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DIGEST = /^[0-9a-f]{64}$/

export class HistoryRequiredError extends Error {}

class ConversationsClosed extends Data.TaggedError('ConversationsClosed')<{ message: string }> {}

export class ConversationBusy extends Data.TaggedError('ConversationBusy')<{ message: string }> {}

class ConversationTurnSettled extends Data.TaggedError('ConversationTurnSettled')<{ message: string }> {}

class ConversationReferenceInvalid extends Data.TaggedError('ConversationReferenceInvalid')<{ message: string }> {}

class ConversationDirectoryUnavailable extends Data.TaggedError('ConversationDirectoryUnavailable')<{ message: string }> {}

class ConversationStorageFailed extends Data.TaggedError('ConversationStorageFailed')<{ cause: unknown }> {}

class ManifestCorrupt extends Data.TaggedError('ManifestCorrupt') {}

type Reference = Readonly<{
  key: string
  envelope: string
  checkpoint: string
  threadId: string
  workspace: string
  usedAt: number
}>

type ConversationOptions = Readonly<{ root?: string; now?: () => number }>

const disk = callsFailingAs(ConversationStorageFailed)

const removeIfPossible = (target: string) => Effect.ignore(
  disk(() => rm(target, { recursive: true, force: true })),
)

export function openAiHarnessConversations({ root, now = Date.now }: ConversationOptions = {}) {
  const references = new Map<string, Reference>()
  const active = new Map<string, { workspace?: string; done: Deferred.Deferred<void> }>()
  const inOrder = Semaphore.makeUnsafe(1).withPermit
  let directory: string | undefined
  let initialized = false
  let closed = false

  const savedReferences = Effect.fnUntraced(function* (manifestPath: string) {
    const stat = yield* disk(() => lstat(manifestPath))
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MANIFEST_LIMIT_BYTES) return []
    const text = yield* disk(() => readFile(manifestPath, 'utf8'))
    return yield* Effect.try({
      try: () => readReferences(JSON.parse(text)),
      catch: () => new ManifestCorrupt(),
    })
  }, Effect.catchIf(
    (error) => error._tag === 'ManifestCorrupt' || hasCode(error.cause, 'ENOENT'),
    () => Effect.succeed([]),
  ))

  const initialize = Effect.fnUntraced(function* () {
    if (initialized) return
    directory = root ?? (yield* disk(() => mkdtemp(path.join(os.tmpdir(), 'eido-ai-sessions-'))))
    const home = directory
    yield* disk(() => mkdir(home, { recursive: true, mode: 0o700 }))
    const rootStat = yield* disk(() => lstat(home))
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return yield* new ConversationDirectoryUnavailable({ message: 'AI conversation directory is unavailable' })
    }
    for (const reference of yield* savedReferences(path.join(home, MANIFEST_NAME))) {
      references.set(reference.key, reference)
    }
    const cutoff = now() - REFERENCE_TTL_MS
    for (const workspace of yield* disk(() => readdir(home))) {
      if (!WORKSPACE_NAME.test(workspace)) continue
      const stat = yield* statIfPresent(path.join(home, workspace))
      if (stat && stat.mtimeMs <= cutoff) yield* removeUnusedWorkspace(workspace)
    }
    initialized = true
  })

  const statIfPresent = (target: string) => disk(() => lstat(target)).pipe(Effect.orElseSucceed(() => undefined))

  const persist = Effect.suspend(() => {
    const home = directory!
    const temporary = path.join(home, `.references-${randomUUID()}.tmp`)
    const syncDirectory = Effect.acquireUseRelease(
      disk(() => open(home, 'r')),
      (parent) => disk(() => parent.sync()),
      (parent) => disk(() => parent.close()),
    )
    return Effect.acquireUseRelease(
      disk(() => open(temporary, 'wx', 0o600)),
      (file) => disk(() => file.writeFile(JSON.stringify({ version: 1, references: [...references.values()] }))).pipe(
        Effect.andThen(disk(() => file.sync())),
      ),
      (file) => disk(() => file.close()),
    ).pipe(
      Effect.andThen(disk(() => rename(temporary, path.join(home, MANIFEST_NAME)))),
      Effect.andThen(process.platform === 'win32' ? Effect.void : syncDirectory),
      Effect.ensuring(removeIfPossible(temporary)),
    )
  })

  const removeUnusedWorkspace = (workspace: string) => Effect.suspend(() => {
    if (!WORKSPACE_NAME.test(workspace)
      || [...active.values()].some((lease) => lease.workspace === workspace)
      || [...references.values()].some((reference) => reference.workspace === workspace)) return Effect.void
    return removeIfPossible(path.join(directory!, workspace))
  })

  const removeUnusedWorkspaces = (workspaces: readonly string[]) => (
    Effect.forEach(workspaces, removeUnusedWorkspace, { concurrency: 'unbounded', discard: true })
  )

  const save = (reference: Reference) => Effect.suspend(() => {
    references.set(reference.key, reference)
    const discarded = prune()
    return persist.pipe(
      Effect.onError(() => Effect.sync(() => references.delete(reference.key))),
      Effect.andThen(removeUnusedWorkspaces(discarded)),
    )
  })

  function prune(): string[] {
    const removed: string[] = []
    const cutoff = now() - REFERENCE_TTL_MS
    for (const reference of references.values()) {
      if (reference.usedAt <= cutoff) {
        references.delete(reference.key)
        removed.push(reference.workspace)
      }
    }
    const oldest = [...references.values()].sort((a, b) => a.usedAt - b.usedAt)
    for (const reference of oldest.slice(0, Math.max(0, oldest.length - REFERENCE_LIMIT))) {
      references.delete(reference.key)
      removed.push(reference.workspace)
    }
    return removed
  }

  const prepare = Effect.fnUntraced(function* (request: AiHarnessRunRequest, transport?: 'agy-acp') {
    const conversation = request.conversation
    if (!conversation) throw new Error('AI conversation is required')
    if (closed) return yield* new ConversationsClosed({ message: 'AI conversations are closed' })
    const key = digest(conversation.key)
    if (active.has(key)) return yield* new ConversationBusy({ message: 'AI conversation already has an active turn' })
    const envelope = digest([
      request.harness, request.command, request.model, conversation.context,
      request.workspaceId ?? null, request.ideaId ?? null,
      ...(transport ? [transport] : []),
      ...(request.ideaId && !request.workspaceId ? ['board-files'] : []),
    ])
    const checkpoint = conversation.checkpoint ?? conversation.history.reduce(
      (before, item) => digest([before, item.role, item.text]), '',
    )
    const lease = { workspace: undefined as string | undefined, done: Deferred.makeUnsafe<void>() }
    active.set(key, lease)
    let released = false
    let completed = false
    let completing = false
    const release = () => {
      if (released) return
      released = true
      active.delete(key)
      if (lease.workspace) Effect.runFork(inOrder(removeUnusedWorkspace(lease.workspace)))
      Deferred.doneUnsafe(lease.done, Effect.void)
    }

    const claim = Effect.gen(function* () {
      yield* initialize()
      const home = directory!
      const discarded = prune()
      const previous = references.get(key)
      let resumable = previous?.envelope === envelope && previous.checkpoint === checkpoint
      if (resumable) {
        const stat = yield* statIfPresent(path.join(home, previous!.workspace))
        resumable = Boolean(stat?.isDirectory() && !stat.isSymbolicLink())
      }
      if (!resumable && conversation.checkpoint) {
        if (discarded.length) {
          yield* persist
          yield* removeUnusedWorkspaces(discarded)
        }
        return yield* Effect.fail(new HistoryRequiredError())
      }
      const workspace = resumable ? previous!.workspace : `session-${randomUUID()}`
      lease.workspace = workspace
      yield* disk(() => mkdir(path.join(home, workspace), { mode: 0o700, recursive: true }))
      references.delete(key)
      yield* persist
      if (previous && previous.workspace !== workspace) discarded.push(previous.workspace)
      yield* removeUnusedWorkspaces(discarded)

      const restoreBeforeLaunch = !resumable || !previous ? Effect.void : inOrder(Effect.suspend(() => {
        if (released || completing || completed) return Effect.void
        completed = true
        return save(previous)
      }))
      const complete = Effect.fnUntraced(function* (threadId: string, text: string, extraInputs: readonly string[] = []) {
        if (released || completing || completed) {
          return yield* new ConversationTurnSettled({ message: 'AI conversation turn is already settled' })
        }
        if (!validThreadId(threadId)) {
          return yield* new ConversationReferenceInvalid({ message: 'AI conversation reference is invalid' })
        }
        completing = true
        yield* inOrder(Effect.gen(function* () {
          if (released) return yield* new ConversationTurnSettled({ message: 'AI conversation turn is already released' })
          const afterInputs = extraInputs.reduce(
            (previous, input) => digest([previous, 'user', input]),
            digest([checkpoint, 'user', conversation.message]),
          )
          yield* save({
            key,
            envelope,
            checkpoint: digest([afterInputs, 'assistant', text]),
            threadId,
            workspace,
            usedAt: now(),
          })
          completed = true
        })).pipe(Effect.ensuring(Effect.sync(() => { completing = false })))
      })
      return Object.freeze({
        ...(resumable ? { threadId: previous!.threadId } : {}),
        directory: path.join(home, workspace),
        restoreBeforeLaunch,
        complete,
        release,
      })
    })
    return yield* inOrder(claim).pipe(Effect.onError(() => Effect.sync(release)))
  })

  const close = Effect.suspend(() => {
    closed = true
    return Effect.forEach([...active.values()], (lease) => Deferred.await(lease.done), { concurrency: 'unbounded', discard: true })
  }).pipe(
    Effect.andThen(inOrder(Effect.void)),
    Effect.andThen(Effect.suspend(() => !root && directory
      ? disk(() => rm(directory!, { recursive: true, force: true }))
      : Effect.void)),
  )

  return { prepare, close }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function validThreadId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
    && Buffer.byteLength(value) <= 1024 && !/[\u0000-\u001f\u007f]/.test(value)
}

function readReferences(value: unknown): Reference[] {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.references)
    || value.references.length > REFERENCE_LIMIT) return []
  return value.references.filter((candidate): candidate is Reference => {
    if (!isRecord(candidate)) return false
    return Object.keys(candidate).sort().join(',') === 'checkpoint,envelope,key,threadId,usedAt,workspace'
      && typeof candidate.key === 'string' && DIGEST.test(candidate.key)
      && typeof candidate.envelope === 'string' && DIGEST.test(candidate.envelope)
      && typeof candidate.checkpoint === 'string' && DIGEST.test(candidate.checkpoint)
      && validThreadId(candidate.threadId)
      && typeof candidate.workspace === 'string' && WORKSPACE_NAME.test(candidate.workspace)
      && typeof candidate.usedAt === 'number' && Number.isFinite(candidate.usedAt)
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}
