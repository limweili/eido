// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../brain/openRouter', async (importOriginal) => ({
  ...await importOriginal<typeof import('../brain/openRouter')>(),
  streamCompletionWithAccess: vi.fn(),
}))

import type { InstalledProfileBridge } from '../../electron/profileBridgeContract'
import { readAskV3State, type RoomMessage } from '../brain/askMode'
import { cancelAskV3Run, runInlineAnswer } from '../brain/askV3Runner'
import { AiError, streamCompletionWithAccess } from '../brain/openRouter'
import { createCompleteProfileFixture } from '../persistence/fixtures/profileLogicalProjectionFixture'
import type { ProfileSnapshot } from '../persistence/profileServiceContract'
import { createProfileRendererPersistence } from './profileRendererPersistence'
import {
  configureGraphPersistence,
  PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS,
  resetGraphPersistenceForTests,
  useGraph,
} from './store'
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
  return new Promise((resolve, reject) => {
    options.signal?.addEventListener('abort', () => reject(new AiError('canceled')), { once: true })
    streams.push({
      send: options.onChunk,
      restart: () => options.onAnswerRestart?.(),
      finish: resolve,
      fail: reject,
    })
  })
}

async function openProfile(cards: Card[]) {
  const snapshot: ProfileSnapshot = {
    ...createCompleteProfileFixture().snapshot,
    activeIdeaId: HOME.id,
    ideas: [HOME, AWAY],
    boards: { [HOME.id]: board(cards), [AWAY.id]: board([card('away-note', 'note')]) },
    modTemplates: [],
    modInstances: [],
  }
  let generation = 0
  let revision = snapshot.revision
  const saves: Array<Parameters<InstalledProfileBridge['commitGuiProjection']>[0]> = []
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
      generation += 1
      revision += 1
      return { ok: true as const, value: { generation, revision, durable: true as const, dirty: false as const } }
    }),
    flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision } })),
  } as unknown as InstalledProfileBridge
  const persistence = createProfileRendererPersistence(bridge)
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await useGraph.getState().hydrate()
  useGraph.setState((state) => ({
    undoStack: [],
    redoStack: [],
    settings: { ...state.settings, provider: 'openrouter', apiKey: 'synthetic-key', model: 'synthetic/model' },
  }))
  return {
    saves,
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

beforeEach(() => {
  vi.useFakeTimers()
  resetGraphPersistenceForTests()
  localStorage.clear()
  streams.length = 0
  streamMock.mockReset().mockImplementation(holdStream)
})

afterEach(async () => {
  for (const id of ['ask', 'ask-b']) cancelAskV3Run(id)
  await vi.advanceTimersByTimeAsync(100)
  resetGraphPersistenceForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('saves while an Ask AI answer streams', () => {
  it('does not save per chunk, yet saves within the maximum wait during a stream that never pauses', async () => {
    const { saves, savedReply } = await openProfile([card('ask', 'askAi')])
    const { stream, done } = await startAnswer()
    const before = saves.length

    const first = await streamFor(stream, PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS - 200, 16)
    expect(saves).toHaveLength(before)

    const second = await streamFor(stream, 400, 16)
    expect(saves).toHaveLength(before + 1)
    expect(savedReply()?.text.startsWith(first)).toBe(true)

    const rest = await streamFor(stream, 60_000 - PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS - 200, 16)
    const during = saves.length - before
    expect(during).toBeGreaterThanOrEqual(14)
    expect(during).toBeLessThanOrEqual(16)

    stream.finish(first + second + rest)
    await vi.advanceTimersByTimeAsync(0)
    await expect(done).resolves.toBe('done')
    expect(savedReply()).toMatchObject({ text: first + second + rest, streaming: false })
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

    stream.send('Final')
    await vi.advanceTimersByTimeAsync(100)
    expect(saves).toHaveLength(beforeRestart + 1)
    stream.finish('Final')
    await vi.advanceTimersByTimeAsync(0)
    await done
    expect(savedReply()).toMatchObject({ text: 'Final', streaming: false })
  })

  it('adds no undo entry and no intent event, whatever the chunk count', async () => {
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
    expect(await history(1)).toEqual([0, 0])
    expect(await history(80)).toEqual([0, 0])
  })
})
