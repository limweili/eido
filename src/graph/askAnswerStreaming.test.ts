// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../brain/openRouter', async (importOriginal) => ({
  ...await importOriginal<typeof import('../brain/openRouter')>(),
  streamCompletionWithAccess: vi.fn(),
}))

import {
  PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT,
  PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT,
  PROFILE_RENDERER_CHECKPOINT_ACK_EVENT,
  PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT,
  type InstalledProfileBridge,
  type ProfileRendererAgentBarrierAck,
} from '../../electron/profileBridgeContract'
import { ASK_V3_META_KEY, readAskV3State, type RoomMessage } from '../brain/askMode'
import { cancelAskV3Run, isAskV3Running, runInlineAnswer, runRound } from '../brain/askV3Runner'
import { CHUNK_BATCH_MS } from '../brain/chunkBatch'
import { AiError, streamCompletionWithAccess } from '../brain/openRouter'
import { useSteadySaveState } from '../canvas/useSteadySaveState'
import { registerProfileAgentMutationBarrierHandler } from '../desktop/profileAgentMutationBarrier'
import { createCompleteProfileFixture } from '../persistence/fixtures/profileLogicalProjectionFixture'
import type { ProfileSnapshot } from '../persistence/profileServiceContract'
import {
  createProfileRendererPersistence,
  ProfileRendererPersistenceError,
  registerProfileRendererCheckpointHandler,
  type ProfileRendererPersistence,
} from './profileRendererPersistence'
import {
  captureCurrentProfileRendererCommitState,
  configureGraphPersistence,
  freezeProfileRendererMutationAdmissionForUpdate,
  isActiveBoardReplacing,
  PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS,
  profileRendererCheckpointPersistence,
  resetGraphPersistenceForTests,
  useGraph,
} from './store'
import { applyProfileRendererSaveStatus } from './store/profileCapture'
import { liveTextFlushers, shared } from './store/sharedState'
import type { Card, IdeaSummary, SavedBoard } from './types'

type StreamOptions = Parameters<typeof streamCompletionWithAccess>[1]
type LiveStream = Readonly<{
  send: (text: string) => void
  restart: () => void
  finish: (text: string) => void
  fail: (error: Error) => void
}>

const AT = '2026-07-20T00:00:00.000Z'
const HOME = idea('idea-home')
const AWAY = idea('idea-away')
const streamMock = vi.mocked(streamCompletionWithAccess)
const streams: LiveStream[] = []
const disposers: Array<() => void> = []

function idea(id: string): IdeaSummary {
  return { id, name: id, createdAt: AT, updatedAt: AT, lastOpenedAt: AT }
}

function board(cards: Card[]): SavedBoard {
  return { version: 1, cards, connections: [], outputs: [], runs: [], updatedAt: AT }
}

function card(id: string, kind: Card['kind'], extra: Partial<Card> = {}): Card {
  return { id, kind, blocks: [{ id: `${id}-block`, text: '' }], position: { x: 0, y: 0 }, ...extra }
}

function holdStream(_instruction: string, options: StreamOptions): Promise<string> {
  const answer = holdStreamPastStop(_instruction, options)
  const own = streams[streams.length - 1]!
  options.signal?.addEventListener('abort', () => own.fail(new AiError('canceled')), { once: true })
  return answer
}

function holdStreamPastStop(_instruction: string, options: StreamOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    streams.push({
      send: options.onChunk,
      restart: () => options.onAnswerRestart?.(),
      finish: resolve,
      fail: reject,
    })
  })
}

async function openProfile(cards: Card[], away: Card[] = [card('away-note', 'note')]) {
  let snapshot: ProfileSnapshot = {
    ...createCompleteProfileFixture().snapshot,
    activeIdeaId: HOME.id,
    ideas: [HOME, AWAY],
    boards: { [HOME.id]: board(cards), [AWAY.id]: board(away) },
    modTemplates: [],
    modInstances: [],
  }
  let generation = 0
  let revision = snapshot.revision
  const saves: Array<Parameters<InstalledProfileBridge['commitGuiProjection']>[0]> = []
  const disk = { saveMs: 0, onStart: () => {} }
  const bridge = {
    hydrate: vi.fn(async () => ({
      ok: true as const,
      value: {
        intentActorId: 'actor-trusted-owner',
        snapshot,
        acknowledgement: { epoch: `epoch-${snapshot.revision}`, revision: snapshot.revision },
      },
    })),
    ackHydration: vi.fn(async (epoch: string, acknowledged: number) => ({
      ok: true as const,
      value: { acknowledged: true as const, epoch, revision: acknowledged },
    })),
    commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
      saves.push(projection)
      disk.onStart()
      if (disk.saveMs) await new Promise((resolve) => setTimeout(resolve, disk.saveMs))
      generation += 1
      revision += 1
      return { ok: true as const, value: { generation, revision, durable: true as const, dirty: false as const } }
    }),
    flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision } })),
  } as unknown as InstalledProfileBridge
  const live = createProfileRendererPersistence(bridge)
  const copyBoard = vi.fn(live.schedule)
  const persistence = { ...live, schedule: copyBoard }
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await useGraph.getState().hydrate()
  useGraph.setState((state) => ({
    undoStack: [],
    redoStack: [],
    settings: { ...state.settings, provider: 'openrouter', apiKey: 'synthetic-key', model: 'synthetic/model' },
  }))
  return {
    bridge,
    persistence,
    saves,
    disk,
    copyBoard,
    publish(next: ProfileSnapshot) {
      snapshot = next
      revision = next.revision
    },
    current: () => snapshot,
    savedReply: (cardId = 'ask') => {
      const saved = [...saves].reverse().find((save) => save.boardReplacements[HOME.id])
      return replyIn(saved?.boardReplacements[HOME.id]?.cards ?? [], cardId)
    },
  }
}

function replyIn(cards: readonly Card[], cardId: string): RoomMessage | undefined {
  const meta = cards.find((candidate) => candidate.id === cardId)?.meta
  const messages = readAskV3State(meta).versions.flatMap((version) => version.messages)
  return [...messages].reverse().find((message) => message.role !== 'user')
}

const liveReply = (cardId = 'ask') => replyIn(useGraph.getState().cards, cardId)

async function startAnswer(cardId = 'ask') {
  const before = streams.length
  const done = runInlineAnswer(cardId, 'Explain the plan.', 'synthetic/model')
  for (let i = 0; i < 50 && streams.length === before; i += 1) await vi.advanceTimersByTimeAsync(0)
  expect(streams.length).toBe(before + 1)
  await vi.advanceTimersByTimeAsync(0)
  return { stream: streams[before]!, done }
}

async function streamFor(stream: LiveStream, durationMs: number, everyMs: number): Promise<string> {
  let sent = ''
  for (let elapsed = 0; elapsed < durationMs; elapsed += everyMs) {
    const piece = `${elapsed} `
    sent += piece
    stream.send(piece)
    await vi.advanceTimersByTimeAsync(everyMs)
  }
  return sent
}

function agentBarrier(bridge: InstalledProfileBridge, persistence: ProfileRendererPersistence) {
  const target = new EventTarget()
  const acknowledgements: ProfileRendererAgentBarrierAck[] = []
  target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
    acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
  })
  disposers.push(registerProfileAgentMutationBarrierHandler(
    target, bridge, persistence, captureCurrentProfileRendererCommitState,
    {
      maxApplyAttempts: 1,
      waitForRetry: async () => undefined,
      freezeMutationAdmission: freezeProfileRendererMutationAdmissionForUpdate,
    },
  ))
  return async (detail: Record<string, unknown>) => {
    target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, { detail }))
    await vi.advanceTimersByTimeAsync(0)
    return acknowledgements[acknowledgements.length - 1]!
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  resetGraphPersistenceForTests()
  localStorage.clear()
  streams.length = 0
  streamMock.mockReset().mockImplementation(holdStream)
})

afterEach(async () => {
  for (const id of ['ask', 'ask-b', 'ask-c', 'ask-d']) cancelAskV3Run(id)
  for (const stream of streams) stream.fail(new AiError('canceled'))
  await vi.advanceTimersByTimeAsync(100)
  while (disposers.length) disposers.pop()!()
  resetGraphPersistenceForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('saves while an Ask AI answer streams', () => {
  it('starts each save when the last one ends, with all the text received, and copies the Board once per save', async () => {
    const { saves, savedReply, disk, copyBoard } = await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    disk.saveMs = 120
    const started: Array<{ at: number; saved: string | undefined; shown: string | undefined }> = []
    disk.onStart = () => started.push({ at: Date.now(), saved: savedReply()?.text, shown: liveReply()?.text })
    copyBoard.mockClear()

    const sent = await streamFor(stream, 6_000, 15)
    expect(started).toHaveLength(51)
    expect(started.every(({ saved, shown }) => saved === shown)).toBe(true)
    expect(new Set(started.slice(1).map(({ at }, index) => at - started[index]!.at))).toEqual(new Set([120]))
    expect(copyBoard.mock.calls.length).toBeLessThanOrEqual(started.length + 1)

    disk.saveMs = 0
    stream.finish(sent)
    await vi.advanceTimersByTimeAsync(200)
    await expect(done).resolves.toBe('done')
    expect(savedReply()).toMatchObject({ text: sent, streaming: false })
    expect(saves[saves.length - 1]!.boardReplacements[HOME.id]).toBeDefined()
  })

  it('saves at once when no save is running', async () => {
    const { saves, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    const before = saves.length
    stream.send('first')
    await vi.advanceTimersByTimeAsync(0)
    expect(saves).toHaveLength(before + 1)
    expect(savedReply()?.text).toBe('first')
  })

  it('copies the Board within the maximum wait when a save does not end', async () => {
    const { disk, copyBoard } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    disk.saveMs = 20_000
    stream.send('first ')
    await vi.advanceTimersByTimeAsync(0)
    copyBoard.mockClear()
    await streamFor(stream, PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS - 200, 20)
    expect(copyBoard).not.toHaveBeenCalled()
    await streamFor(stream, 400, 20)
    expect(copyBoard).toHaveBeenCalledTimes(1)
    disk.saveMs = 0
    await vi.advanceTimersByTimeAsync(20_000)
  })

  it('keeps waiting text for later when a save ends while another change is being committed', async () => {
    const { disk, copyBoard, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    disk.saveMs = 120
    stream.send('first ')
    await vi.advanceTimersByTimeAsync(60)
    stream.send('second')
    await vi.advanceTimersByTimeAsync(10)
    copyBoard.mockClear()
    shared.activeCandidateCommitCount += 1
    await vi.advanceTimersByTimeAsync(60)
    expect(copyBoard).not.toHaveBeenCalled()
    shared.activeCandidateCommitCount -= 1
    await vi.advanceTimersByTimeAsync(1_000)
    expect(savedReply()?.text).toBe('first second')
    disk.saveMs = 0
  })

  it('keeps the quiet save for typing after an answer has streamed', async () => {
    const { disk, copyBoard } = await openProfile([card('ask', 'askAi'), card('note', 'note')])
    const { stream, done } = await startAnswer()
    disk.saveMs = 120
    stream.send('first ')
    await vi.advanceTimersByTimeAsync(60)
    stream.send('second')
    await vi.advanceTimersByTimeAsync(300)
    stream.finish('first second')
    await vi.advanceTimersByTimeAsync(0)
    await done
    useGraph.getState().recordCardContentEdited('note')
    copyBoard.mockClear()
    await vi.advanceTimersByTimeAsync(300)
    expect(useGraph.getState().saveState).toBe('saved')
    expect(copyBoard).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(600)
    expect(copyBoard).toHaveBeenCalledTimes(1)
    disk.saveMs = 0
  })

  it('leaves the save state on saving while text still waits', async () => {
    const { disk } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    disk.saveMs = 120
    stream.send('first ')
    await vi.advanceTimersByTimeAsync(60)
    stream.send('second')
    await vi.advanceTimersByTimeAsync(60)
    expect(useGraph.getState().saveState).toBe('saving')
    await vi.advanceTimersByTimeAsync(120)
    expect(useGraph.getState().saveState).toBe('saved')
    disk.saveMs = 0
  })

  it('shows a failed save when waiting text cannot be captured, and saves it on the next try', async () => {
    const { disk, copyBoard, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    disk.saveMs = 120
    stream.send('first ')
    await vi.advanceTimersByTimeAsync(60)
    stream.send('second')
    copyBoard.mockImplementationOnce(() => { throw new Error('synthetic refusal') })
    await vi.advanceTimersByTimeAsync(60)
    expect(useGraph.getState().saveState).toBe('failed')
    disk.saveMs = 0
    await vi.advanceTimersByTimeAsync(1_000)
    expect(useGraph.getState().saveState).toBe('saved')
    expect(savedReply()?.text).toBe('first second')
  })

  it.each([
    ['a Board', 'exportIdeaClosure', () => useGraph.getState().exportIdea(HOME.id)],
    ['a full backup', 'exportPortable', () => useGraph.getState().exportFullBackup()],
  ] as const)('exports %s with all text received and never shows a failed save', async (_name, route, begin) => {
    const { bridge, disk, savedReply } = await openProfile([card('ask', 'askAi')])
    let atExport: string | undefined
    let closeDialog!: () => void
    Object.assign(bridge, {
      [route]: vi.fn(() => new Promise((resolve) => {
        atExport = savedReply()?.text
        closeDialog = () => resolve({ ok: true, value: { cancelled: true } })
      })),
    })
    const { stream } = await startAnswer()
    disk.saveMs = 20
    stream.send('one ')
    stream.send('two ')
    const states: string[] = []
    disposers.push(useGraph.subscribe(({ saveState }, before) => {
      if (saveState !== before.saveState) states.push(saveState)
    }))
    const exporting = begin()
    await vi.advanceTimersByTimeAsync(100)
    expect(atExport).toBe('one two ')
    const sent = await streamFor(stream, 1_000, 20)
    closeDialog()
    await vi.advanceTimersByTimeAsync(2_000)
    await exporting
    expect(states).not.toContain('failed')
    expect(useGraph.getState().saveState).toBe('saved')
    expect(savedReply()?.text).toBe(`one two ${sent}`)
  })

  it('never shows Saved while text waits when the Board is renamed mid-answer', async () => {
    const early: unknown[] = []
    for (const saveMs of [30, 120, 300]) {
      for (const chunks of [2, 6, 12]) {
        for (const phase of [0, 60]) {
          const { disk, savedReply } = await openProfile([card('ask', 'askAi')])
          const view = renderHook(() => useSteadySaveState())
          const step = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
          const { stream, done } = await startAnswer()
          await step(600)
          disk.saveMs = saveMs
          stream.send('a ')
          await step(phase)
          const renaming = useGraph.getState().renameIdea(HOME.id, 'New name')
          for (let i = 0; i < 300; i += 1) {
            if (i % 4 === 0 && i / 4 < chunks) stream.send(`${i} `)
            await step(5)
            const saved = savedReply()?.text === liveReply()?.text
            if (!saved && [view.result.current, useGraph.getState().saveState].includes('saved')) {
              early.push({ saveMs, chunks, phase, at: i * 5 })
            }
          }
          await renaming
          expect(useGraph.getState().ideas.find(({ id }) => id === HOME.id)?.name).toBe('New name')
          expect(view.result.current).toBe('saved')
          view.unmount()
          disk.saveMs = 0
          cancelAskV3Run('ask')
          await done
          await vi.advanceTimersByTimeAsync(1_000)
          resetGraphPersistenceForTests()
        }
      }
    }
    expect(early).toEqual([])
  })

  it('finishes a rename and any other wait for a save while the answer still streams, then saves the held text', async () => {
    const { persistence, disk, copyBoard, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    disk.saveMs = 120
    await streamFor(stream, 500, 8)
    const finished: string[] = []
    void useGraph.getState().renameIdea(HOME.id, 'New name').then(() => finished.push('rename'))
    void persistence.flush().then(() => finished.push('wait'), () => finished.push('wait failed'))
    copyBoard.mockClear()
    await streamFor(stream, 1_000, 8)
    expect(finished).toContain('rename')
    expect(finished).not.toContain('wait failed')
    expect(copyBoard.mock.calls.length).toBeLessThanOrEqual(1_000 / disk.saveMs + 1)
    stream.send('last')
    await vi.advanceTimersByTimeAsync(400)
    expect(finished).toContain('wait')
    expect(savedReply()?.text).toBe(liveReply()?.text)
    disk.saveMs = 0
  })

  it('never fails another wait for a save that ends together with an export while text waits', async () => {
    const { bridge, persistence, disk, savedReply } = await openProfile([card('ask', 'askAi')])
    let closeDialog!: () => void
    Object.assign(bridge, {
      exportIdeaClosure: vi.fn(() => new Promise((resolve) => {
        closeDialog = () => resolve({ ok: true, value: { cancelled: true } })
      })),
    })
    const { stream } = await startAnswer()
    disk.saveMs = 20
    const exporting = useGraph.getState().exportIdea(HOME.id)
    await vi.advanceTimersByTimeAsync(100)
    const waiting = persistence.flush().then(() => 'saved', (error: Error) => error.message)
    await streamFor(stream, 200, 20)
    closeDialog()
    await vi.advanceTimersByTimeAsync(500)
    await exporting
    expect(await waiting).toBe('saved')
    expect(savedReply()?.text).toBe(liveReply()?.text)
  })

  it('changes the label during a Board list operation only for a save that ends with text waiting', async () => {
    const { disk } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    const shown = (status: 'saved' | 'failed') => {
      applyProfileRendererSaveStatus(status)
      return useGraph.getState().saveState
    }
    shared.storeCatalogOpDepth += 1
    expect(shown('failed')).toBe('failed')
    expect(shown('saved')).toBe('saved')
    disk.saveMs = 120
    stream.send('first ')
    await vi.advanceTimersByTimeAsync(60)
    stream.send('second')
    expect(shown('saved')).toBe('saving')
    expect(shown('failed')).toBe('failed')
    shared.storeCatalogOpDepth -= 1
    disk.saveMs = 0
  })

  it('saves the start, a restart and the finish at once', async () => {
    const { saves, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    expect(savedReply()).toMatchObject({ text: '', streaming: true })

    stream.send('Draft')
    await vi.advanceTimersByTimeAsync(100)
    const beforeRestart = saves.length
    stream.restart()
    await vi.advanceTimersByTimeAsync(0)
    expect(saves).toHaveLength(beforeRestart + 1)
    expect(savedReply()?.text).toBe('')

    stream.send('Final')
    await vi.advanceTimersByTimeAsync(100)
    stream.finish('Final')
    await vi.advanceTimersByTimeAsync(0)
    await done
    expect(savedReply()).toMatchObject({ text: 'Final', streaming: false })
  })

  it('adds one undo entry for the Send and no intent event, whatever the chunk count', async () => {
    await openProfile([card('ask', 'askAi')])
    const history = async (chunks: number) => {
      const undo = useGraph.getState().undoStack.length
      const intents = useGraph.getState().intentLog.length
      const { stream, done } = await startAnswer()
      for (let i = 0; i < chunks; i += 1) {
        stream.send('x')
        await vi.advanceTimersByTimeAsync(20)
      }
      stream.finish('x'.repeat(chunks))
      await vi.advanceTimersByTimeAsync(0)
      await done
      return [useGraph.getState().undoStack.length - undo, useGraph.getState().intentLog.length - intents]
    }
    expect(await history(1)).toEqual([1, 0])
    expect(await history(80)).toEqual([1, 0])
  })
})

describe('batched answer text', () => {
  const textWrites = () => {
    const seen: string[] = []
    disposers.push(useGraph.subscribe((state, before) => {
      const text = replyIn(state.cards, 'ask')?.text
      if (text !== undefined && text !== replyIn(before.cards, 'ask')?.text) seen.push(text)
    }))
    return seen
  }

  it('shows the first chunk at once and gathers the rest in order', async () => {
    await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    const writes = textWrites()
    stream.send('a')
    expect(liveReply()?.text).toBe('a')
    for (const piece of ['b', 'c', 'd']) stream.send(piece)
    expect(writes).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    expect(writes).toEqual(['a', 'abcd'])
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS * 3)
    stream.send('e')
    expect(writes).toEqual(['a', 'abcd', 'abcde'])
    stream.send('f')
    stream.finish('abcdef')
    await vi.advanceTimersByTimeAsync(0)
    await done
    expect(liveReply()).toMatchObject({ text: 'abcdef', streaming: false })
  })

  it('writes at most once per batch window at 120 chunks a second', async () => {
    await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    const writes = textWrites()
    const sent = await streamFor(stream, 2_000, 8)
    expect(writes.length).toBeGreaterThan(20)
    expect(writes.length).toBeLessThanOrEqual(2_000 / CHUNK_BATCH_MS + 1)
    stream.finish(sent)
    await vi.advanceTimersByTimeAsync(0)
    await done
    expect(liveReply()?.text).toBe(sent)
  })

  it('keeps every chunk received before Stop and writes nothing afterwards', async () => {
    const { savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('one ')
    stream.send('two ')
    stream.send('three')
    cancelAskV3Run('ask')
    stream.send(' late')
    await expect(done).resolves.toBe('canceled')
    const settled = useGraph.getState().cards
    expect(liveReply()).toMatchObject({ text: 'one two three', streaming: false, provisional: true })
    stream.send(' later')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS * 4)
    expect(useGraph.getState().cards).toBe(settled)
    await vi.advanceTimersByTimeAsync(0)
    expect(savedReply()?.text).toBe('one two three')
  })

  it('keeps every chunk received before Stop when the provider still returns an answer', async () => {
    streamMock.mockImplementation(holdStreamPastStop)
    await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('one ')
    stream.send('two')
    cancelAskV3Run('ask')
    stream.finish('one two three')
    await expect(done).resolves.toBe('canceled')
    expect(liveReply()).toMatchObject({ text: 'one two', streaming: false, provisional: true })
  })

  it('keeps every chunk received before a provider error or a dropped connection', async () => {
    await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('partial ')
    stream.send('answer')
    stream.fail(new TypeError('network error'))
    await expect(done).resolves.toBe('failed')
    const settled = useGraph.getState().cards
    expect(liveReply()).toMatchObject({ text: 'partial answer', streaming: false })
    expect(liveReply()?.error).toBeTruthy()
    stream.send(' late')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS * 4)
    expect(useGraph.getState().cards).toBe(settled)
  })

  it('keeps every chunk received before Stop when the provider restarts its answer afterwards', async () => {
    streamMock.mockImplementation(holdStreamPastStop)
    await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('one ')
    stream.send('two')
    cancelAskV3Run('ask')
    stream.restart()
    stream.finish('three')
    await expect(done).resolves.toBe('canceled')
    expect(liveReply()).toMatchObject({ text: 'one two', streaming: false, provisional: true })
  })

  it('drops the pending batch on a restart and shows the next chunk at once', async () => {
    await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('draft ')
    stream.send('discarded')
    stream.restart()
    expect(liveReply()?.text).toBe('')
    stream.send('real')
    expect(liveReply()?.text).toBe('real')
    stream.send(' answer')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    expect(liveReply()?.text).toBe('real answer')
    cancelAskV3Run('ask')
    await done
    expect(liveReply()?.text).toBe('real answer')
  })

  it('saves the pending batch with the old Board on a Board switch and never touches the new one', async () => {
    const { savedReply } = await openProfile([card('ask', 'askAi')], [card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('kept ')
    stream.send('too')
    const leaving = useGraph.getState().loadIdea(AWAY.id)
    await vi.advanceTimersByTimeAsync(0)
    await leaving
    expect(useGraph.getState().currentIdeaId).toBe(AWAY.id)
    const away = useGraph.getState().cards
    stream.send(' late')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS * 4)
    await expect(done).resolves.toBe('plan-changed')
    expect(useGraph.getState().cards).toBe(away)
    expect(away.map((candidate) => candidate.meta)).toEqual([undefined])
    expect(savedReply()?.text).toBe('kept too')

    const returning = useGraph.getState().loadIdea(HOME.id)
    await vi.advanceTimersByTimeAsync(0)
    await returning
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS * 4)
    expect(liveReply()).toMatchObject({ text: 'kept too', streaming: false })
  })

  it('discards a chunk that arrives after the Board switch began, even if the Board comes back', async () => {
    streamMock.mockImplementation(holdStreamPastStop)
    await openProfile([card('ask', 'askAi')], [card('ask', 'askAi')])
    let late: (() => void) | undefined
    disposers.push(useGraph.subscribe(() => {
      if (!isActiveBoardReplacing()) return
      late?.()
      late = undefined
    }))
    const { stream, done } = await startAnswer()
    stream.send('kept ')
    stream.send('too')
    late = () => stream.send(' late')
    const leaving = useGraph.getState().loadIdea(AWAY.id)
    await vi.advanceTimersByTimeAsync(0)
    await leaving
    expect(late).toBeUndefined()
    const away = useGraph.getState().cards
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS * 4)
    expect(useGraph.getState().cards).toBe(away)

    const returning = useGraph.getState().loadIdea(HOME.id)
    await vi.advanceTimersByTimeAsync(0)
    await returning
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS * 4)
    expect(liveReply()?.text).toBe('kept too')
    stream.finish('kept too late')
    await vi.advanceTimersByTimeAsync(0)
    await expect(done).resolves.toBe('plan-changed')
    expect(liveReply()?.text).toBe('kept too')
  })

  it('keeps every chunk received when the open Board cannot be deleted', async () => {
    const { persistence, savedReply } = await openProfile([card('ask', 'askAi')])
    const refuse = vi.spyOn(persistence, 'deleteIdea').mockRejectedValue(
      new ProfileRendererPersistenceError('refused', undefined, { beforeCatalogSubmission: true }),
    )
    const { stream } = await startAnswer()
    stream.send('one ')
    stream.send('two')
    const deleting = useGraph.getState().deleteIdea(HOME.id)
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    await deleting
    await vi.advanceTimersByTimeAsync(PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS)
    expect(refuse).toHaveBeenCalledTimes(1)
    expect(useGraph.getState().currentIdeaId).toBe(HOME.id)
    expect(liveReply()?.text).toBe('one two')
    expect(savedReply()?.text).toBe('one two')
  })

  it('includes the pending batch in the save made on quit', async () => {
    const { saves, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    const before = saves.length
    stream.send('kept ')
    stream.send('on quit')
    const target = new EventTarget()
    disposers.push(registerProfileRendererCheckpointHandler(
      target, profileRendererCheckpointPersistence(), captureCurrentProfileRendererCommitState,
    ))
    const acknowledged = vi.fn()
    target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, (event) => acknowledged((event as CustomEvent).detail))
    target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, { detail: { token: 'quit' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(acknowledged).toHaveBeenCalledWith(expect.objectContaining({ token: 'quit', ok: true }))
    expect(saves.length).toBeGreaterThan(before)
    expect(savedReply()?.text).toBe('kept on quit')
  })

  it('includes the pending batch in the save made before an update is installed', async () => {
    const { bridge, persistence, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream } = await startAnswer()
    const request = agentBarrier(bridge, persistence)
    expect(await request({ token: 'update', phase: 'begin' })).toMatchObject({ ok: true })
    stream.send('kept ')
    stream.send('on ')
    stream.send('update')
    expect(await request({ token: 'update', phase: 'seal' })).toMatchObject({ ok: true })
    expect(savedReply()?.text).toBe('kept on update')
  })

  it('brings back every chunk received when a deleted Card is restored', async () => {
    const { savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('one ')
    stream.send('two')
    useGraph.getState().deleteCard('ask')
    await done
    useGraph.getState().undo()
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    expect(liveReply()?.text).toBe('one two')
    expect(savedReply()?.text).toBe('one two')
  })

  it('leaves nothing registered once an answer has ended', async () => {
    await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    expect(liveTextFlushers.size).toBe(1)
    stream.finish('answer')
    await done
    expect(liveTextFlushers.size).toBe(0)
  })

  it('keeps text that arrives while the Board refuses changes and writes it when it can', async () => {
    await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('before ')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    const hydrated = useGraph.getState().hydrated
    useGraph.setState({ hydrated: false })
    stream.send('during ')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS * 2)
    expect(liveReply()?.text).toBe('before ')
    useGraph.setState({ hydrated })
    stream.send('after')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    expect(liveReply()?.text).toBe('before during after')
    cancelAskV3Run('ask')
    await done
    expect(liveReply()?.text).toBe('before during after')
  })

  it('saves streamed text before an Agent change and keeps both', async () => {
    const { bridge, persistence, saves, publish, current, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    const sent = await streamFor(stream, 500, 20)
    const request = agentBarrier(bridge, persistence)
    const began = await request({ token: 'edit', phase: 'begin' })
    if (!began.ok || began.phase !== 'begin') throw new Error('Synthetic Agent change did not begin')
    expect(savedReply()?.text.length).toBeGreaterThanOrEqual(sent.length - 12)

    stream.send('mid ')
    stream.send('change ')
    const saved = [...saves].reverse().find((save) => save.boardReplacements[HOME.id])!.boardReplacements[HOME.id]!
    const agentNote = card('agent-note', 'note', {
      createdBy: { kind: 'agent', client: 'codex', sessionId: 'synthetic' },
      lastModifiedBy: { kind: 'agent', client: 'codex', sessionId: 'synthetic' },
    })
    const next = {
      ...current(),
      revision: began.revision + 1,
      boards: { ...current().boards, [HOME.id]: { ...saved, cards: [...saved.cards, agentNote] } },
    }
    publish(next)
    expect(await request({ token: 'edit', phase: 'complete', revision: next.revision })).toMatchObject({ ok: true })

    stream.send('end')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    expect(useGraph.getState().cards.some((candidate) => candidate.id === 'agent-note')).toBe(true)
    expect(liveReply()?.text).toBe(`${sent}mid change end`)
    cancelAskV3Run('ask')
    await done
    await vi.advanceTimersByTimeAsync(0)
    expect(savedReply()?.text).toBe(`${sent}mid change end`)
  })

  it('keeps two Ask AI Cards that stream at once apart', async () => {
    await openProfile([card('ask', 'askAi'), card('ask-b', 'askAi')])
    const first = await startAnswer('ask')
    const second = await startAnswer('ask-b')
    for (const [left, right] of [['1', 'x'], ['2', 'y'], ['3', 'z']]) {
      first.stream.send(left!)
      second.stream.send(right!)
      await vi.advanceTimersByTimeAsync(16)
    }
    cancelAskV3Run('ask')
    await first.done
    expect(liveReply('ask')?.text).toBe('123')
    expect(isAskV3Running('ask-b')).toBe(true)
    second.stream.send('!')
    second.stream.finish('xyz!')
    await vi.advanceTimersByTimeAsync(0)
    await second.done
    expect(liveReply('ask-b')).toMatchObject({ text: 'xyz!', streaming: false })
    expect(liveReply('ask')?.text).toBe('123')
  })

  it('puts the text of four streams in the same save and copies the Board once per save', async () => {
    const ids = ['ask', 'ask-b', 'ask-c', 'ask-d']
    const { disk, copyBoard, savedReply } = await openProfile(ids.map((id) => card(id, 'askAi')))
    const runs: Awaited<ReturnType<typeof startAnswer>>[] = []
    for (const id of ids) runs.push(await startAnswer(id))
    disk.saveMs = 120
    let started = 0
    let complete = 0
    disk.onStart = () => {
      started += 1
      if (ids.every((id) => savedReply(id)?.text === liveReply(id)?.text)) complete += 1
    }
    copyBoard.mockClear()
    const sent = ids.map(() => '')
    for (let round = 0; round < 150; round += 1) {
      runs.forEach(({ stream }, index) => {
        const piece = `${ids[index]}-${round} `
        sent[index] += piece
        stream.send(piece)
      })
      await vi.advanceTimersByTimeAsync(16)
    }
    expect(started).toBeGreaterThanOrEqual(19)
    expect(complete).toBe(started)
    expect(copyBoard.mock.calls.length).toBeLessThanOrEqual(started + 1)
    disk.saveMs = 0
    runs.forEach(({ stream }, index) => stream.finish(sent[index]!))
    await vi.advanceTimersByTimeAsync(300)
    expect(await Promise.all(runs.map(({ done }) => done))).toEqual(ids.map(() => 'done'))
    expect(ids.map((id) => savedReply(id)?.text)).toEqual(sent)
  })

  it('keeps all text in order when another change is undone and redone mid-answer', async () => {
    const { savedReply } = await openProfile([card('ask', 'askAi'), card('note', 'note')])
    const title = () => useGraph.getState().cards.find((candidate) => candidate.id === 'note')!.title
    const { stream, done } = await startAnswer()
    stream.send('one ')
    useGraph.getState().commit('Rename note', (draft) => {
      draft.cards.find((candidate) => candidate.id === 'note')!.title = 'Renamed'
    }, [])
    stream.send('two ')
    useGraph.getState().undo()
    expect(title()).toBeUndefined()
    stream.send('three ')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    stream.send('four ')
    useGraph.getState().redo()
    expect(title()).toBe('Renamed')
    stream.send('five')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    expect(liveReply()?.text).toBe('one two three four five')
    stream.finish('one two three four five')
    await vi.advanceTimersByTimeAsync(0)
    await done
    expect(savedReply()?.text).toBe('one two three four five')
  })

  it('drops late text after Undo of the Send mid-answer, and Redo brings back the text received before it', async () => {
    streamMock.mockImplementation(holdStreamPastStop)
    const { savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    stream.send('one ')
    stream.send('two')
    useGraph.getState().undo()
    expect(liveReply()).toBeUndefined()
    stream.send(' late')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    expect(liveReply()).toBeUndefined()
    useGraph.getState().redo()
    stream.send(' later')
    await vi.advanceTimersByTimeAsync(CHUNK_BATCH_MS)
    expect(liveReply()).toMatchObject({ text: 'one two', streaming: false, provisional: true })
    stream.finish('one two late later')
    await vi.advanceTimersByTimeAsync(PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS)
    await expect(done).resolves.toBe('canceled')
    expect(liveReply()).toMatchObject({ text: 'one two', streaming: false, provisional: true })
    expect(savedReply()).toMatchObject({ text: 'one two', streaming: false, provisional: true })
    expect(streams).toHaveLength(1)
  })

  it('gives each speaker in a debate only its own text', async () => {
    await openProfile([card('ask', 'askAi', {
      meta: {
        [ASK_V3_META_KEY]: {
          versions: [],
          standaloneParticipants: [
            { id: 'seat-a', model: 'openai/gpt-5' },
            { id: 'seat-b', model: 'google/gemini-2.5-pro' },
          ],
          ownAiRemoved: true,
        },
      },
    })])
    const done = runRound('ask', { userMessage: 'Which day?' })
    for (const [index, words] of [['Mon', 'day'], ['Fri', 'day']].entries()) {
      for (let i = 0; i < 50 && streams.length <= index; i += 1) await vi.advanceTimersByTimeAsync(0)
      for (const word of words) streams[index]!.send(word)
      streams[index]!.finish(words.join(''))
      await vi.advanceTimersByTimeAsync(0)
    }
    await expect(done).resolves.toBe('done')
    const replies = readAskV3State(useGraph.getState().cards[0]!.meta).versions
      .flatMap((version) => version.messages).filter((message) => message.role === 'speaker')
    expect(replies.map((message) => [message.participantId, message.text, message.streaming]))
      .toEqual([['seat-a', 'Monday', false], ['seat-b', 'Friday', false]])
  })
})
