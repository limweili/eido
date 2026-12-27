import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import type { Card, Connection, RunRecord } from '../graph/types'
import { words } from '../shared/words'
import type { EidoExecutedTool } from './agenticRun'
import { resolveAiAccess } from './aiAccess'
import { ASK_V3_META_KEY, readAskV3State } from './askMode'
import { runInlineAnswer, runInlineChain, runInlineDebate } from './askV3Runner'
import { ensureCompactionSummaries } from './contextCompaction'
import { runConversation } from './conversationRunner'
import { runFollowUp } from './followUpRunner'
import {
  AiError, bindCompletionAccess, SILENCE_LIMIT_MS, streamCompletionWithAccess, type StreamOptions,
} from './openRouter'
import { runCard, runGroupCompression } from './runEngine'
import { plainError } from './runLifecycle'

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
    ['an empty error field', [event({ error: null, choices: [{ delta: { content: 'Whole answer' }, finish_reason: 'stop' }] })]],
    ['[DONE] without a final line break', [say('Whole answer'), 'data: [DONE]']],
    ['keep-alive comments around the text', [
      ': OPENROUTER PROCESSING\n\n', say('Whole '), ': OPENROUTER PROCESSING\n\n', say('answer', 'stop'), DONE,
    ]],
    ['one JSON body', [JSON.stringify({ choices: [{ message: { content: 'Whole answer' }, finish_reason: 'stop' }] }, null, 2)]],
  ])('accepts %s', async (_name, parts) => {
    serve(() => reply(parts))
    const chunks: string[] = []
    await expect(ask({ onChunk: (text) => chunks.push(text) })).resolves.toBe('Whole answer')
    expect(chunks.join('')).toBe('Whole answer')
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
    ['a JSON error body with status 200', () => reply([JSON.stringify({ error: { code: 402, message: 'No credit' } })]), 'errOutOfCredit'],
  ] as const)('fails after %s and asks only once', async (_name, response, word) => {
    const fetchMock = serve(response)
    const error = await failureOf(ask())
    expect(error).toBeInstanceOf(AiError)
    expect(plainError(error)).toBe(word)
    expect(fetchMock).toHaveBeenCalledOnce()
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
      text: 'Half an ', streaming: false, error: words.errAnswerSilent,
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
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({ error: words.errCouldNotReach })
    expect(onSetup).not.toHaveBeenCalled()
  })
})

describe.each(cutOffs)('every kind of answer after %s', (_name, response) => {
  const word = response === cutOff['a lost connection'] ? 'errConnectionLost' : 'errAnswerCutOff'

  it('keeps the partial text of an Ask AI answer and marks it', async () => {
    useGraph.setState({ cards: [answerCard('ask')] })
    const fetchMock = serve(response)
    expect(await runInlineAnswer('ask', 'Q', model)).toBe('failed')
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({ text: 'Half an ', streaming: false, error: words[word] })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('stops a Chain before the next step', async () => {
    useGraph.setState({ cards: [answerCard('first'), answerCard('second')], connections: [feed('first', 'second')] })
    const fetchMock = serve(response)
    expect(await runInlineChain('second', { targetPrompt: 'Q' })).toBe('failed')
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(roomMessages('first').slice(-1)[0]).toMatchObject({ text: 'Half an ', error: words[word] })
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
      expect.objectContaining({ streaming: false, error: words[word] }),
      expect.objectContaining({ streaming: false, text: 'Second view' }),
    ]))

    serve(response)
    await runInlineDebate('ask', { participantId: 'wire:left-ask' })
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({ text: 'Half an ', streaming: false, error: words[word] })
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

  it('does not save a partial Result', async () => {
    useGraph.setState({ cards: [card('ask')] })
    serve(() => reply([say('First answer', 'stop'), DONE]), response)
    expect(await runCard('ask')).toMatchObject({ ok: true, status: 'done' })
    expect(await runCard('ask')).toMatchObject({ ok: false, reason: 'failed', message: word })
    expect(useGraph.getState().outputs[0].versions.map((version) => version.text)).toEqual(['First answer'])
    expect(useGraph.getState().runs.slice(-1)[0]).toMatchObject({ status: 'failed', errorMessage: word })
  })

  it('does not save a partial compacted Group', async () => {
    useGraph.setState({ cards: [card('group', 'group'), card('note', 'note', { groupId: 'group' })] })
    serve(response)
    expect(await runGroupCompression('group')).toMatchObject({ ok: false, reason: 'failed', message: word })
    expect(useGraph.getState().outputs.flatMap((output) => output.versions)).toEqual([])
  })

  it('does not save a partial summary', async () => {
    serve(response)
    const summaries = await ensureCompactionSummaries({ note: 'Long text' }, { stream: bindCompletionAccess(grant()) })
    expect(summaries.size).toBe(0)
    expect(useGraph.getState().compactionSummaries).toEqual([])
  })
})
