// @vitest-environment jsdom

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
import { registerProfileAgentMutationBarrierHandler } from '../desktop/profileAgentMutationBarrier'
import { createCompleteProfileFixture } from '../persistence/fixtures/profileLogicalProjectionFixture'
import type { ProfileSnapshot } from '../persistence/profileServiceContract'
import {
  createProfileRendererPersistence,
  registerProfileRendererCheckpointHandler,
} from './profileRendererPersistence'
import {
  captureCurrentProfileRendererCommitState,
  configureGraphPersistence,
  isActiveBoardReplacing,
  PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS,
  profileRendererCheckpointPersistence,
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
    bridge,
    persistence,
    saves,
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

beforeEach(() => {
  vi.useFakeTimers()
  resetGraphPersistenceForTests()
  localStorage.clear()
  streams.length = 0
  streamMock.mockReset().mockImplementation(holdStream)
})

afterEach(async () => {
  for (const id of ['ask', 'ask-b']) cancelAskV3Run(id)
  for (const stream of streams) stream.fail(new AiError('canceled'))
  await vi.advanceTimersByTimeAsync(100)
  while (disposers.length) disposers.pop()!()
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
    expect(saves).toHaveLength(before + 1)
    expect(savedReply()?.text).toBe('kept on quit')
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
    const target = new EventTarget()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    disposers.push(registerProfileAgentMutationBarrierHandler(
      target, bridge, persistence, captureCurrentProfileRendererCommitState,
      { maxApplyAttempts: 1, waitForRetry: async () => undefined },
    ))
    const request = async (detail: Record<string, unknown>) => {
      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, { detail }))
      await vi.advanceTimersByTimeAsync(0)
      return acknowledgements[acknowledgements.length - 1]!
    }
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
