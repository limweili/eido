import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./aiAccess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./aiAccess')>()
  return {
    ...actual,
    resolveEngineAiAccess: vi.fn(async (request: Parameters<typeof actual.resolveEngineAiAccess>[0]) =>
      actual.resolveAiAccess(request)),
  }
})

vi.mock('./openRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./openRouter')>()
  const streamCompletionWithAccess = vi.fn()
  return {
    ...actual,
    streamCompletionWithAccess,
    bindCompletionAccess: (
      accessGrant: Parameters<typeof actual.bindCompletionAccess>[0],
      injected?: Parameters<typeof actual.bindCompletionAccess>[1],
    ) => injected ?? ((instruction: string, options: Parameters<typeof actual.streamCompletionWithAccess>[1]) =>
      streamCompletionWithAccess(instruction, { ...options, accessGrant })),
  }
})

import { useGraph } from '../graph/store'
import type { Card, Connection } from '../graph/types'
import { ASK_V3_META_KEY, readAskV3State } from './askMode'
import {
  IDLE_SLOT,
  MAX_QUEUED_ROUNDS,
  runSlotTransition,
  slotQueuedRounds,
  type InlineRunOutcome,
  type RunSlot,
  type RunSlotEvent,
} from './askRunSlot'
import {
  cancelAskV3Run,
  isAskV3Running,
  isAskV3Stopping,
  runInlineChain,
  runInlineChat,
  runInlineDebate,
} from './askV3Runner'
import { streamCompletionWithAccess } from './openRouter'

const pending = () => new Promise<InlineRunOutcome>(() => {})
const controller = new AbortController()
const doneA = pending()
const doneB = pending()

const SLOTS: Record<RunSlot['kind'], RunSlot> = {
  idle: IDLE_SLOT,
  running: { kind: 'running', run: 'roomQueue', controller, done: doneA, queued: 2 },
  chain: { kind: 'chain', controller, activeStepCardId: null, done: doneA },
  cancelling: { kind: 'cancelling', done: doneA },
}

const EVENTS: Record<RunSlotEvent['type'], RunSlotEvent> = {
  start: { type: 'start', run: 'chat', controller, done: doneB },
  startChain: { type: 'startChain', controller, done: doneB },
  chainStep: { type: 'chainStep', cardId: 'upstream' },
  queueRound: { type: 'queueRound' },
  roundFinished: { type: 'roundFinished' },
  cancel: { type: 'cancel' },
  settled: { type: 'settled', done: doneA },
}

const TABLE: Record<RunSlot['kind'], Record<RunSlotEvent['type'], RunSlot['kind'] | 'same'>> = {
  idle: { start: 'running', startChain: 'chain', chainStep: 'same', queueRound: 'same', roundFinished: 'same', cancel: 'same', settled: 'same' },
  running: { start: 'same', startChain: 'same', chainStep: 'same', queueRound: 'running', roundFinished: 'running', cancel: 'cancelling', settled: 'idle' },
  chain: { start: 'same', startChain: 'same', chainStep: 'chain', queueRound: 'same', roundFinished: 'same', cancel: 'cancelling', settled: 'idle' },
  cancelling: { start: 'same', startChain: 'same', chainStep: 'same', queueRound: 'same', roundFinished: 'same', cancel: 'same', settled: 'idle' },
}

describe('runSlotTransition', () => {
  for (const [slotKind, row] of Object.entries(TABLE) as [RunSlot['kind'], Record<RunSlotEvent['type'], RunSlot['kind'] | 'same'>][]) {
    for (const [eventType, expected] of Object.entries(row) as [RunSlotEvent['type'], RunSlot['kind'] | 'same'][]) {
      it(`${slotKind} + ${eventType} -> ${expected}`, () => {
        const before = SLOTS[slotKind]
        const after = runSlotTransition(before, EVENTS[eventType])
        if (expected === 'same') expect(after).toBe(before)
        else expect(after.kind).toBe(expected)
      })
    }
  }

  it('starts a queue run with one round and caps queued rounds', () => {
    let slot = runSlotTransition(IDLE_SLOT, { type: 'start', run: 'roomQueue', controller, done: doneA })
    expect(slotQueuedRounds(slot)).toBe(1)
    for (let i = 0; i < 10; i += 1) slot = runSlotTransition(slot, { type: 'queueRound' })
    expect(slotQueuedRounds(slot)).toBe(MAX_QUEUED_ROUNDS)
    for (let i = 0; i < 10; i += 1) slot = runSlotTransition(slot, { type: 'roundFinished' })
    expect(slotQueuedRounds(slot)).toBe(0)
  })

  it('never queues rounds on a run that is not a queue', () => {
    const chat = runSlotTransition(IDLE_SLOT, { type: 'start', run: 'chat', controller, done: doneA })
    expect(runSlotTransition(chat, { type: 'queueRound' })).toBe(chat)
  })

  it('keeps the stopped run promise while cancelling and ignores a stale settle', () => {
    const cancelling = runSlotTransition(SLOTS.running, { type: 'cancel' })
    expect(cancelling).toEqual({ kind: 'cancelling', done: doneA })
    expect(runSlotTransition(cancelling, { type: 'settled', done: doneB })).toBe(cancelling)
    expect(runSlotTransition(cancelling, { type: 'settled', done: doneA })).toBe(IDLE_SLOT)
  })

  it('records the active chain step', () => {
    const next = runSlotTransition(SLOTS.chain, { type: 'chainStep', cardId: 'a' })
    expect(next).toMatchObject({ kind: 'chain', activeStepCardId: 'a' })
  })
})

const streamMock = vi.mocked(streamCompletionWithAccess)
type Hold = { release: () => void; signal?: AbortSignal }

function card(id: string, kind: Card['kind'], text: string, extra: Partial<Card> = {}): Card {
  return { id, kind, blocks: [{ id: `${id}-block`, text }], position: { x: 0, y: 0 }, ...extra }
}

function feed(id: string, from: string, to: string, extra: Partial<Connection> = {}): Connection {
  return { id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...extra }
}

const answerMeta = { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }

function holdNext(match: (instruction: string) => boolean): { hold: Hold; entered: Promise<void> } {
  const hold: Hold = { release: () => {} }
  let entered!: () => void
  const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
  const fallback = streamMock.getMockImplementation()!
  streamMock.mockImplementation(async (instruction, options) => {
    if (!match(instruction)) return fallback(instruction, options)
    streamMock.mockImplementation(fallback)
    hold.signal = options.signal
    entered()
    await new Promise<void>((resolve, reject) => {
      hold.release = resolve
      options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
    options.onChunk('HELD-REPLY')
    return 'HELD-REPLY'
  })
  return { hold, entered: enteredPromise }
}

beforeEach(() => {
  let reply = 0
  streamMock.mockReset()
  streamMock.mockImplementation(async (_instruction, options) => {
    reply += 1
    const text = `Synthetic reply ${reply}.`
    options.onChunk(text)
    return text
  })
  useGraph.setState((state) => ({
    currentIdeaId: null,
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    compactionSummaries: [],
    undoStack: [],
    redoStack: [],
    linkupKeyPresent: false,
    settings: {
      ...state.settings,
      provider: 'openrouter',
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      reasoningEffort: 'medium',
      systemPrompt: '',
      compactionMode: 'when-needed',
      linkupKey: '',
    },
  }))
})

describe('room runs report their outcome', () => {
  it('returns the refusal instead of swallowing it', async () => {
    useGraph.setState({ cards: [card('ask', 'askAi', 'Pick a day.', answerMeta)], connections: [] })
    expect(await runInlineDebate('ask', { userMessage: 'Debate it.' })).toBe('failed')
    expect(await runInlineChat('ask', 'Why Friday?', 'openai/gpt-5')).toBe('done')
  })

  it('answers busy while another run holds the card', async () => {
    useGraph.setState({ cards: [card('ask', 'askAi', 'Pick a day.', answerMeta)], connections: [] })
    const { hold, entered } = holdNext(() => true)
    const first = runInlineChat('ask', 'First?', 'openai/gpt-5')
    await entered
    expect(await runInlineChat('ask', 'Second?', 'openai/gpt-5')).toBe('busy')
    hold.release()
    expect(await first).toBe('done')
  })
})

describe('Stop keeps the slot until the stopped work settles', () => {
  it('aborts a Group digest the run started and stays Stopping until it unwinds', async () => {
    useGraph.setState({
      cards: [
        card('ask', 'askAi', 'Pick a day.', answerMeta),
        card('crew', 'group', '', { title: 'Launch crew' }),
        card('crew-a', 'note', 'Desktop is ready.', { title: 'Desktop', groupId: 'crew' }),
      ],
      connections: [feed('w-crew', 'crew', 'ask', { meta: { groupMode: 'compress' } })],
    })
    const { hold, entered } = holdNext((instruction) => instruction.includes('\n\nCards in this group:\n'))
    const running = runInlineChat('ask', 'Which day?', 'openai/gpt-5')
    await entered
    expect(isAskV3Running('ask')).toBe(true)

    cancelAskV3Run('ask')
    expect(hold.signal?.aborted).toBe(true)
    expect(isAskV3Stopping('ask')).toBe(true)
    expect(isAskV3Running('ask')).toBe(true)
    expect(await runInlineChat('ask', 'Again?', 'openai/gpt-5')).toBe('busy')

    expect(await running).toBe('canceled')
    expect(isAskV3Running('ask')).toBe(false)
    expect(isAskV3Stopping('ask')).toBe(false)
  })
})

describe('a chain waits for an upstream card busy with a chat turn', () => {
  it('runs the chain after the chat settles instead of stopping silently', async () => {
    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'Upstream A', answerMeta),
        card('ask-b', 'askAi', 'Target B', answerMeta),
      ],
      connections: [feed('w-ab', 'ask-a', 'ask-b')],
    })
    const { hold, entered } = holdNext(() => true)
    const chat = runInlineChat('ask-a', 'Upstream A', 'openai/gpt-5')
    await entered
    const chain = runInlineChain('ask-b')
    hold.release()
    expect(await chat).toBe('done')
    expect(await chain).toBe('done')
    const target = readAskV3State(useGraph.getState().cards.find((c) => c.id === 'ask-b')?.meta)
    expect(target.answerVersions[target.answerVersions.length - 1]?.text.trim().length).toBeGreaterThan(0)
  })
})
