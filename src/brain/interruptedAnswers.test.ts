import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import type { Card, Connection, RunRecord } from '../graph/types'
import { words } from '../shared/words'
import type { EidoExecutedTool } from './agenticRun'
import { resolveAiAccess } from './aiAccess'
import { ASK_V3_META_KEY, readAskV3State } from './askMode'
import { runInlineAnswer, runInlineChain, runInlineDebate } from './askV3Runner'
import { contextEntryForCard, contextText } from './compiler'
import { ensureCompactionSummaries } from './contextCompaction'
import { COMPACTION_SYSTEM_PROMPT } from './conversationCompaction'
import { runConversation } from './conversationRunner'
import { runFollowUp } from './followUpRunner'
import { groupMemberCompressionText, isGroupDigestCurrent } from './groupDigestFreshness'
import { recordModelWindow, resetModelWindowsForTests } from './modelWindows'
import {
  AiError, bindCompletionAccess, ContextOverflowError, SILENCE_LIMIT_MS, streamCompletionWithAccess, type StreamOptions,
} from './openRouter'
import { runCard, runGroupCompression } from './runEngine'
import { plainError } from './runLifecycle'
import { createSourceContextSnapshot } from './sourceContext'

vi.mock('./modelWindows', async (original) => ({
  ...await original<typeof import('./modelWindows')>(),
  ensureModelWindowsFresh: vi.fn(),
}))

const model = 'vendor/model'
const DONE = 'data: [DONE]\n\n'
type Ending = 'close' | 'reset'

const event = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`
const say = (content: string, finish_reason: string | null = null) =>
  event({ choices: [{ delta: { content }, finish_reason }] })
const brokenProvider = event({
  error: { code: 502, message: 'Provider disconnected' },
  choices: [{ delta: { content: '' }, finish_reason: 'error' }],
})

function reply(parts: readonly string[], ending: Ending = 'close'): Response {
  const encoder = new TextEncoder()
  let next = 0
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < parts.length) controller.enqueue(encoder.encode(parts[next++]))
      else if (ending === 'reset') controller.error(new TypeError('network error'))
      else controller.close()
    },
  }))
}

function serve(...replies: Array<() => Response>) {
  const fetchMock = vi.fn(async () => {
    const next = replies.shift()
    if (!next) throw new Error('unexpected request')
    return next()
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const cutOff = {
  'an error event': () => reply([say('Half an '), brokenProvider, DONE]),
  'a close without an ending': () => reply([say('Half an ')]),
  'a lost connection': () => reply([say('Half an ')], 'reset'),
} as const
const cutOffs = Object.entries(cutOff)

function grant() {
  const access = resolveAiAccess({
    source: 'in-app',
    byokCredential: 'fake-key',
    requestedModel: model,
    providerModelIds: [model],
    executionPlan: {
      version: 1,
      visibleTurns: 1,
      providerCalls: 1,
      providerCallManifest: [{ callClass: 'visible-reply', providerModelId: model }],
    },
  })
  if (!access.ok) throw new Error('expected access')
  return access.grant
}

function ask(overrides: Partial<StreamOptions> = {}) {
  return streamCompletionWithAccess('Question', {
    provider: 'openrouter',
    model,
    reasoningEffort: 'medium',
    systemPrompt: '',
    onChunk: () => {},
    accessGrant: grant(),
    ...overrides,
  })
}

const failureOf = (pending: Promise<unknown>) =>
  pending.then(() => { throw new Error('expected a failure') }, (error: unknown) => error)

const card = (id: string, kind: Card['kind'] = 'askAi', extra: Partial<Card> = {}): Card =>
  ({ id, kind, blocks: [{ id: `${id}-text`, text: `Text of ${id}` }], position: { x: 0, y: 0 }, ...extra })
const feed = (from: string, to: string, meta?: Connection['meta']): Connection => ({
  id: `${from}-${to}`, from: { cardId: from }, to: { cardId: to },
  strength: 'strong', polarity: 'helps', role: 'feeds', ...(meta ? { meta } : {}),
})
const answerCard = (id: string) => card(id, 'askAi', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } })
const roomMessages = (id: string) =>
  readAskV3State(useGraph.getState().cards.find((c) => c.id === id)?.meta).versions.slice(-1)[0]?.messages ?? []

beforeEach(() => {
  useGraph.setState((state) => ({
    cards: [], connections: [], outputs: [], runs: [], compactionSummaries: [],
    selection: null, selectedCardIds: [], undoStack: [], redoStack: [],
    saveState: 'saved', hydrated: false, currentIdeaId: null, linkupKeyPresent: false,
    settings: {
      ...state.settings, apiKey: 'fake-key', provider: 'openrouter', model, models: [model],
      reasoningEffort: 'medium', systemPrompt: '',
    },
  }))
})
afterEach(() => {
  resetModelWindowsForTests()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('answers that end properly', () => {
  it.each([
    ['[DONE] without a finish reason', [say('Whole answer'), DONE]],
    ['stop, then usage, then [DONE]', [
      say('Whole answer'), say('', 'stop'),
      event({ choices: [{ delta: { content: '' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3 } }), DONE,
    ]],
    ['usage without choices', [say('Whole answer', 'stop'), event({ choices: [], usage: { prompt_tokens: 3 } }), DONE]],
    ['stop without [DONE]', [say('Whole answer', 'stop')]],
    ['the length limit', [say('Whole answer', 'length')]],
    ['a content filter', [say('Whole answer', 'content_filter')]],
    ['an unlisted finish reason', [say('Whole answer', 'end_turn')]],
    ['only the finish reason of the provider', [
      event({ choices: [{ delta: { content: 'Whole answer' }, finish_reason: null, native_finish_reason: 'STOP' }] }),
    ]],
    ['the last text after stop', [say('Whole ', 'stop'), say('answer')]],
    ['an empty error field', [event({ error: null, choices: [{ delta: { content: 'Whole answer' }, finish_reason: 'stop' }] })]],
    ['[DONE] without a final line break', [say('Whole answer'), 'data: [DONE]']],
    ['keep-alive comments around the text', [
      ': OPENROUTER PROCESSING\n\n', say('Whole '), ': OPENROUTER PROCESSING\n\n', say('answer', 'stop'), DONE,
    ]],
    ['an error after the finish reason', [say('Whole answer', 'stop'), brokenProvider]],
    ['one JSON body without a finish reason', [JSON.stringify({ choices: [{ message: { content: 'Whole answer' }, finish_reason: null }] })]],
    ['one JSON body', [JSON.stringify({ choices: [{ message: { content: 'Whole answer' }, finish_reason: 'stop' }] }, null, 2)]],
  ])('accepts %s', async (_name, parts) => {
    serve(() => reply(parts))
    const chunks: string[] = []
    await expect(ask({ onChunk: (text) => chunks.push(text) })).resolves.toBe('Whole answer')
    expect(chunks.join('')).toBe('Whole answer')
  })

  it('accepts a line break after the finish reason', async () => {
    serve(() => reply([say('Whole answer', 'stop'), say('\n')]))
    await expect(ask()).resolves.toBe('Whole answer\n')
  })

  it.each([
    ['a finish reason', [say('Whole answer', 'stop')]],
    ['[DONE]', [say('Whole answer'), DONE]],
  ])('accepts a connection lost after %s', async (_name, parts) => {
    serve(() => reply(parts, 'reset'))
    await expect(ask()).resolves.toBe('Whole answer')
  })
})

describe('answers that are cut off', () => {
  it.each([
    ['an error event', () => cutOff['an error event'](), 'errAnswerCutOff'],
    ['an error inside a choice', () => reply([
      say('Half an '), event({ choices: [{ error: { code: 502, message: 'x' }, delta: {} }] }), DONE,
    ]), 'errAnswerCutOff'],
    ['a close without an ending', () => cutOff['a close without an ending'](), 'errAnswerCutOff'],
    ['more text after a finish reason', () => reply([say('Looking.', 'tool_calls'), say('Half an ')]), 'errAnswerCutOff'],
    ['a lost connection', () => cutOff['a lost connection'](), 'errConnectionLost'],
    ['only keep-alive comments', () => reply([': OPENROUTER PROCESSING\n\n']), 'errAnswerCutOff'],
    ['a rate limit before any text', () => reply([event({ error: { code: 429, message: 'Slow down' } })]), 'errRateLimited'],
    ['a rate limit code written as text', () => reply([event({ error: { code: '429', message: 'Slow down' } })]), 'errRateLimited'],
    ['a JSON error body with status 200', () => reply([JSON.stringify({ error: { code: 402, message: 'No credit' } })]), 'errOutOfCredit'],
  ] as const)('fails after %s and asks only once', async (_name, response, word) => {
    const fetchMock = serve(response)
    const error = await failureOf(ask())
    expect(error).toBeInstanceOf(AiError)
    expect(plainError(error)).toBe(word)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it.each([
    ['an error event', event({ error: { code: 400, message: 'maximum context length is 8192 tokens' } })],
    ['a JSON body with status 200', JSON.stringify({ error: { code: 400, message: 'maximum context length is 8192 tokens' } })],
  ])('says that the context is too long after %s', async (_name, body) => {
    serve(() => reply([body]))
    const error = await failureOf(ask())
    expect(error).toBeInstanceOf(ContextOverflowError)
    expect(error).toMatchObject({ limitTokens: 8192 })
    expect(plainError(error)).toBe('errTooLong')
  })

  it.each(cutOffs)('asks only once for a conversation summary after %s', async (_name, response) => {
    recordModelWindow(model, 20_000)
    const tool: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'lookup', description: '', parameters: {} } },
      matches: (name) => name === 'lookup',
      execute: async () => ({ resultText: 'Long finding. '.repeat(6_000), failed: false }),
    }
    const call = () => reply([event({ choices: [{
      delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'lookup', arguments: '{}' } }] }, finish_reason: 'tool_calls',
    }] }), DONE])
    const fetchMock = serve(call, response, call, () => reply([say('Whole answer', 'stop'), DONE]))
    await expect(ask({
      agentic: true, eidoTools: { tools: [tool], promptReserveTokens: 0, brief: '' },
    })).resolves.toBe('Whole answer')
    const bodies = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).map(([, init]) => String(init.body))
    expect(bodies.filter((body) => body.includes(JSON.stringify(COMPACTION_SYSTEM_PROMPT)))).toHaveLength(1)
  })

  it.each(cutOffs)('never runs a tool call that was cut off by %s', async (name) => {
    const execute = vi.fn(async () => ({ resultText: 'Found', failed: false }))
    const tool: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'lookup', description: '', parameters: {} } },
      matches: (name) => name === 'lookup',
      execute,
    }
    const call = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'lookup', arguments: '{}' } }] } }] })
    const fetchMock = serve(() => name === 'an error event' ? reply([call, brokenProvider, DONE])
      : reply([call], name === 'a lost connection' ? 'reset' : 'close'))
    const error = await failureOf(ask({
      agentic: true, eidoTools: { tools: [tool], promptReserveTokens: 0, brief: '' },
    }))
    expect(error).toBeInstanceOf(AiError)
    expect(execute).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledOnce()
  })
})

describe('a connection that goes silent', () => {
  function openReply(signal?: AbortSignal) {
    let source!: ReadableStreamDefaultController<Uint8Array>
    const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { source = controller } }))
    const breakOn = (stop: AbortSignal) => stop.addEventListener('abort', () => source.error(stop.reason))
    if (signal) breakOn(signal)
    return { response, source, breakOn, send: (text: string) => source.enqueue(new TextEncoder().encode(text)) }
  }

  function openLine() {
    const signals: AbortSignal[] = []
    const { response, breakOn, source, send } = openReply()
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      signals.push(init.signal!)
      breakOn(init.signal!)
      return response
    })
    vi.stubGlobal('fetch', fetchMock)
    return { fetchMock, signals, source, send }
  }

  beforeEach(() => { vi.useFakeTimers() })

  it('ends before the first reply at the limit, not earlier, and closes the request', async () => {
    let signal!: AbortSignal
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      signal = init.signal!
      signal.addEventListener('abort', () => reject(signal.reason))
    }))
    vi.stubGlobal('fetch', fetchMock)
    const settled = vi.fn()
    const pending = failureOf(ask()).then((error) => { settled(); return error })
    await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(plainError(await pending)).toBe('errAnswerSilent')
    expect(signal.aborted).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends a card that stops partway, keeps the text and closes the request', async () => {
    useGraph.setState({ cards: [answerCard('ask')] })
    const { fetchMock, send, signals } = openLine()
    const pending = runInlineAnswer('ask', 'Q', model)
    send(say('Half an '))
    await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS)
    expect(await pending).toBe('failed')
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({
      text: 'Half an ', streaming: false, error: `${words.incompleteText} ${words.errAnswerSilent}`,
    })
    expect(signals[0].aborted).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it.each([
    ['a keep-alive comment', ': OPENROUTER PROCESSING\n\n'],
    ['part of a line', 'd'],
  ])('counts %s as life for as long as it arrives', async (_name, sign) => {
    const { send, signals, source } = openLine()
    const pending = ask().catch((error: unknown) => error)
    for (let round = 0; round < 6; round += 1) {
      await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1)
      expect(signals[0].aborted).toBe(false)
      send(sign)
    }
    await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1)
    expect(signals[0].aborted).toBe(false)
    send('\n' + say('Whole answer', 'stop') + DONE)
    source.close()
    expect(await pending).toBe('Whole answer')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts the wait again when the reply headers arrive', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const { response, send, source } = openReply(init.signal!)
      await new Promise((resolve) => setTimeout(resolve, SILENCE_LIMIT_MS - 1))
      setTimeout(() => { send(say('Whole answer', 'stop')); source.close() }, SILENCE_LIMIT_MS - 1)
      return response
    }))
    const pending = ask().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(2 * SILENCE_LIMIT_MS)
    expect(await pending).toBe('Whole answer')
  })

  it('accepts an answer that had ended before the silence', async () => {
    const { send } = openLine()
    const pending = ask()
    send(say('Whole answer', 'stop'))
    await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS)
    await expect(pending).resolves.toBe('Whole answer')
  })

  it('stops at once when the user cancels, with no timer or listener left', async () => {
    const { send, signals } = openLine()
    const controller = new AbortController()
    const removed = vi.spyOn(controller.signal, 'removeEventListener')
    const pending = failureOf(ask({ signal: controller.signal }))
    send(say('Half an '))
    await vi.advanceTimersByTimeAsync(5)
    controller.abort()
    expect(signals[0].aborted).toBe(true)
    expect(await pending).toBe(controller.signal.reason)
    expect(vi.getTimerCount()).toBe(0)
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('waits at least ten minutes and names the same time', () => {
    expect(SILENCE_LIMIT_MS).toBeGreaterThanOrEqual(10 * 60_000)
    expect(words.errAnswerSilent).toContain(`${SILENCE_LIMIT_MS / 60_000} minutes`)
  })
})

describe('answers that are cut off before any text', () => {
  const empty = () => reply([say('\n')])

  it('does not talk about text on an Ask AI card', async () => {
    useGraph.setState({ cards: [answerCard('ask')] })
    serve(empty)
    expect(await runInlineAnswer('ask', 'Q', model)).toBe('failed')
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({ streaming: false, error: words.errAnswerCutOff })
  })

  it('leaves no empty Result version', async () => {
    useGraph.setState({ cards: [card('ask')] })
    serve(empty)
    expect(await runCard('ask')).toMatchObject({ ok: false, message: 'errAnswerCutOff' })
    expect(useGraph.getState().outputs[0].versions).toEqual([])
  })
})

it('keeps only the text after the last lookup', async () => {
  useGraph.setState((state) => ({
    cards: [{ ...answerCard('ask'), agentic: true, meta: { [ASK_V3_META_KEY]: { mode: 'answer' }, reachMode: 'web' } }],
    linkupKeyPresent: true, settings: { ...state.settings, linkupKey: 'fake-linkup-key' },
  }))
  const fetchMock = serve(() => reply([say('Let me look. '), event({ choices: [{
    delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'search_web', arguments: '{}' } }] }, finish_reason: 'tool_calls',
  }] }), DONE]), cutOff['a close without an ending'])
  expect(await runInlineAnswer('ask', 'Q', model)).toBe('failed')
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(roomMessages('ask').slice(-1)[0]).toMatchObject({ text: 'Half an ' })
})

it('keeps no Result version when a run fails for another reason', async () => {
  useGraph.setState({ cards: [card('ask')] })
  expect(await runCard('ask', { stream: async (_instruction, options) => {
    options.onChunk('Half an ')
    throw new AiError('http-500')
  } })).toMatchObject({ ok: false, message: 'errProviderTrouble' })
  expect(useGraph.getState().outputs[0].versions).toEqual([])
})

describe('requests that are refused', () => {
  it.each([
    [401, 'errKeyRefused', 1],
    [403, 'errRequestBlocked', 0],
    [402, 'errOutOfCredit', 0],
    [429, 'errRateLimited', 0],
    [503, 'errProviderTrouble', 0],
  ] as const)('says why after HTTP %i and opens key setup only for a refused key', async (status, word, setups) => {
    useGraph.setState({ cards: [answerCard('ask')] })
    const fetchMock = serve(() => new Response('{"error":{"message":"fake-key"}}', { status }))
    const onSetup = vi.fn()
    expect(await runInlineAnswer('ask', 'Q', model, { onSetup })).toBe('failed')
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({ text: '', error: words[word] })
    expect(words[word]).not.toContain('fake-key')
    expect(onSetup).toHaveBeenCalledTimes(setups)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('blames the connection, not the key, when nothing answers', async () => {
    useGraph.setState({ cards: [answerCard('ask')] })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const onSetup = vi.fn()
    expect(await runInlineAnswer('ask', 'Q', model, { onSetup })).toBe('failed')
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({ error: words.errNoConnection })
    expect(onSetup).not.toHaveBeenCalled()
  })
})

describe.each(cutOffs)('every kind of answer after %s', (_name, response) => {
  const word = response === cutOff['a lost connection'] ? 'errConnectionLost' : 'errAnswerCutOff'
  const partial = { text: 'Half an ', streaming: false, error: `${words.incompleteText} ${words[word]}` }

  it('keeps the partial text of an Ask AI answer and marks it', async () => {
    useGraph.setState({ cards: [answerCard('ask')] })
    const fetchMock = serve(response)
    expect(await runInlineAnswer('ask', 'Q', model)).toBe('failed')
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject(partial)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('stops a Chain before the next step', async () => {
    useGraph.setState({ cards: [answerCard('first'), answerCard('second')], connections: [feed('first', 'second')] })
    const fetchMock = serve(response)
    expect(await runInlineChain('second', { targetPrompt: 'Q' })).toBe('failed')
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(roomMessages('first').slice(-1)[0]).toMatchObject(partial)
    expect(roomMessages('second')).toEqual([])
  })

  it('marks the speaker in a debate and lets the others answer', async () => {
    useGraph.setState({
      cards: [answerCard('ask'), card('left', 'note'), card('right', 'note')],
      connections: [
        feed('left', 'ask', { aiParticipant: { model, provider: 'openrouter' } }),
        feed('right', 'ask', { aiParticipant: { model, provider: 'openrouter' } }),
      ],
    })
    serve(response, () => reply([say('Second view', 'stop'), DONE]))
    await runInlineDebate('ask', { userMessage: '@all Q' })
    expect(roomMessages('ask').filter((message) => message.role === 'speaker')).toEqual(expect.arrayContaining([
      expect.objectContaining(partial),
      expect.objectContaining({ streaming: false, text: 'Second view' }),
    ]))

    serve(response)
    await runInlineDebate('ask', { participantId: 'wire:left-ask' })
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject(partial)
  })

  it('stops a Conversation and keeps what was said', async () => {
    useGraph.setState({
      cards: [card('talk', 'conversation', { conversationTurns: 1 }), card('one', 'askAi', { title: 'One' }), card('two', 'askAi', { title: 'Two' })],
      connections: [feed('one', 'talk'), feed('two', 'talk')],
    })
    const fetchMock = serve(response)
    expect(await runConversation('talk')).toMatchObject({ ok: false, reason: 'failed', message: word })
    expect(fetchMock).toHaveBeenCalledOnce()
    const version = useGraph.getState().outputs[0].versions[0]
    expect(version).toMatchObject({ provisional: true, provisionalReason: 'failed', provisionalMessage: word })
    expect(version.transcript).toMatchObject([{ text: 'Half an ', streaming: false }])
  })

  it('marks a follow-up as failed and keeps its text', async () => {
    const run: RunRecord = {
      id: 'run', startedAt: '2026-01-01T00:00:00.000Z', askAiCardId: 'ask', model, provider: 'openrouter',
      usedCardIds: [], usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'Context',
      producedVersionId: 'v1', status: 'done',
    }
    useGraph.setState({
      cards: [card('ask')], runs: [run],
      outputs: [{ id: 'out', resultCardId: 'result', chosenVersionId: 'v1', versions: [
        { id: 'v1', number: 1, text: 'Answer', createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run' },
      ] }],
    })
    serve(response)
    expect(await runFollowUp('v1', 'More?')).toMatchObject({ ok: false, reason: 'failed', message: word })
    expect(useGraph.getState().outputs[0].versions[0].followUpThread?.messages.slice(-1)[0])
      .toMatchObject({ role: 'assistant', text: 'Half an ', status: 'failed' })
  })

  it('keeps a partial Result beside the whole one, which stays in use', async () => {
    useGraph.setState({ cards: [card('ask')] })
    serve(() => reply([say('First answer', 'stop'), DONE]), response, response)
    const whole = await runCard('ask')
    expect(whole).toMatchObject({ ok: true, status: 'done' })
    for (let round = 0; round < 2; round += 1) {
      expect(await runCard('ask')).toMatchObject({ ok: false, reason: 'failed', message: word })
    }
    const output = useGraph.getState().outputs[0]
    expect(output.versions).toMatchObject([
      { text: 'First answer' },
      { text: 'Half an ', provisional: true, provisionalReason: 'failed' },
      { text: 'Half an ', provisional: true, provisionalReason: 'failed' },
    ])
    expect(output.versions[0]).not.toHaveProperty('provisional')
    expect(output.chosenVersionId).toBe(output.versions[0].id)
    expect(useGraph.getState().runs.slice(-1)[0]).toMatchObject({ status: 'failed', errorMessage: word })
    const board = useGraph.getState().snapshot()
    const result = board.cards.find((entry) => entry.id === output.resultCardId)!
    expect(contextText(board, result)).toBe('First answer')
    expect(groupMemberCompressionText(board, result)).not.toContain('Half an')
  })

  it('says that a partial Result is left out, and sends it once the user keeps it', async () => {
    useGraph.setState({ cards: [card('ask')] })
    serve(response)
    await runCard('ask')
    const output = useGraph.getState().outputs[0]
    useGraph.setState((state) => ({
      cards: [...state.cards, answerCard('next')], connections: [...state.connections, feed(output.resultCardId, 'next')],
    }))
    const askNext = async () => {
      const fetchMock = serve(() => reply([say('Fine', 'stop'), DONE]))
      expect(await runInlineAnswer('next', 'Summarise it', model)).toBe('done')
      return String((fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0][1].body)
    }
    const without = await askNext()
    expect(without).toContain('(Left out: the AI stopped before it finished the text of this card')
    expect(without).not.toContain('Half an')

    useGraph.getState().setVersionAccepted(output.id, output.versions[0].id)
    const kept = await askNext()
    expect(kept).toContain('Half an')
    expect(kept).toContain('(The text of this card is incomplete: the AI stopped before it finished.)')
    expect(kept).not.toContain('(Left out')
  })

  it('sends a partial Result that the user picked beside a whole one', async () => {
    useGraph.setState({ cards: [card('ask')] })
    serve(() => reply([say('First answer', 'stop'), DONE]), response)
    await runCard('ask')
    await runCard('ask')
    const output = useGraph.getState().outputs[0]
    const read = () => {
      const board = useGraph.getState().snapshot()
      const result = board.cards.find((entry) => entry.id === output.resultCardId)!
      return {
        context: contextText(board, result), member: groupMemberCompressionText(board, result),
        hash: createSourceContextSnapshot(board, [{ cardId: result.id }])?.sources[0].hash,
        bare: createSourceContextSnapshot({ ...board, outputs: [] }, [{ cardId: result.id }])?.sources[0].hash,
      }
    }
    const before = read()
    expect(before.context).toBe('First answer')
    expect(before.member).not.toContain('Half an')
    useGraph.getState().chooseVersion(output.id, output.versions[1].id)
    const after = read()
    expect(after.context).toBe('Half an\n(The text of this card is incomplete: the AI stopped before it finished.)')
    expect(after.member).toContain('v2 (chosen, incomplete):\nHalf an')
    expect(after.hash).not.toBe(before.hash)
    expect(after.hash).not.toBe(after.bare)
  })

  it('shows a first partial Result, but no other card builds on it', async () => {
    useGraph.setState({ cards: [card('ask')] })
    serve(response, () => reply([say('Whole answer', 'stop'), DONE]))
    expect(await runCard('ask')).toMatchObject({ ok: false, reason: 'failed', message: word })
    const output = useGraph.getState().outputs[0]
    expect(output.versions).toMatchObject([{ text: 'Half an ', provisional: true, provisionalReason: 'failed' }])
    expect(output.chosenVersionId).toBe(output.versions[0].id)
    const board = useGraph.getState().snapshot()
    const result = board.cards.find((entry) => entry.id === output.resultCardId)!
    expect(contextText(board, result)).toMatch(/^\(Left out: .*\)$/)
    const seen = (outputs: typeof board.outputs) =>
      createSourceContextSnapshot({ ...board, outputs }, [{ cardId: result.id }])?.sources[0].hash
    expect(seen(board.outputs)).toBe(seen([]))
    expect(groupMemberCompressionText(board, result)).not.toContain('Half an')

    expect(await runCard('ask')).toMatchObject({ ok: true, status: 'done' })
    const later = useGraph.getState().snapshot()
    expect(contextText(later, later.cards.find((entry) => entry.id === output.resultCardId)!)).toBe('Whole answer')
  })

  it('keeps a partial compacted Group as a draft that never counts as current', async () => {
    useGraph.setState({ cards: [card('group', 'group'), card('note', 'note', { groupId: 'group' })] })
    serve(response)
    expect(await runGroupCompression('group')).toMatchObject({ ok: false, reason: 'failed', message: word })
    const board = useGraph.getState().snapshot()
    expect(board.outputs[0].versions).toMatchObject([{ text: 'Half an ', provisional: true, provisionalReason: 'failed' }])
    expect(isGroupDigestCurrent(board, board.cards[0])).toBe(false)
    useGraph.getState().setVersionAccepted(board.outputs[0].id, board.outputs[0].versions[0].id)
    const kept = useGraph.getState().snapshot()
    expect(isGroupDigestCurrent(kept, kept.cards[0])).toBe(false)
    expect(contextEntryForCard(kept, { card: kept.cards[0], groupMode: 'compress' }).text).toBe('')
  })

  it('does not save a partial summary', async () => {
    serve(response)
    const summaries = await ensureCompactionSummaries({ note: 'Long text' }, { stream: bindCompletionAccess(grant()) })
    expect(summaries.size).toBe(0)
    expect(useGraph.getState().compactionSummaries).toEqual([])
  })
})
