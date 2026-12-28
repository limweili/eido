import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import { versionChosenBeforeRun } from '../graph/store/runSettlement'
import type { Card, Connection, RunRecord } from '../graph/types'
import { words } from '../shared/words'
import type { EidoExecutedTool } from './agenticRun'
import { resolveAiAccess } from './aiAccess'
import { ASK_V3_META_KEY, readAskV3State } from './askMode'
import { cancelAskV3Run, runInlineAnswer, runInlineChain, runInlineDebate } from './askV3Runner'
import { chatPrompt, compileChatContext, compileDebateSharedContext, debateSpeakerPrompt } from './askV3Prompt'
import { contextEntryForCard, contextText, gatherConnectedThought } from './compiler'
import { ensureCompactionSummaries } from './contextCompaction'
import { COMPACTION_SYSTEM_PROMPT } from './conversationCompaction'
import { buildTurnPrompt, resolveConversation } from './conversationCompiler'
import { runConversation } from './conversationRunner'
import { materializeFollowUpInput } from './followUpInputs'
import { runFollowUp } from './followUpRunner'
import { groupMemberCompressionText, isGroupDigestCurrent } from './groupDigestFreshness'
import { recordModelWindow, resetModelWindowsForTests } from './modelWindows'
import {
  AiError, bindCompletionAccess, ContextOverflowError, InterruptedAnswerError, SILENCE_LIMIT_MS,
  streamCompletionWithAccess, type StreamOptions,
} from './openRouter'
import { runCard, runGroupCompression, type CompletionStream } from './runEngine'
import { roomDeliveryContext } from './roomDeliveryContext'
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

const inFlightBudget = { error: {
  code: 402,
  message: 'This request would exceed your available credits given your current in-flight requests. Retry after in-flight requests settle, or add credits.',
  metadata: { reason: 'in_flight_budget_exhausted', limit_source: 'openrouter_in_flight_budget' },
} }

const providerEnd = (content: string) =>
  event({ choices: [{ delta: { content }, finish_reason: null, native_finish_reason: 'STOP' }] })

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
    ['only the usage report', [say('Whole answer'), event({ choices: [], usage: { prompt_tokens: 3 } })]],
    ['a usage report before the text and [DONE]', [event({ choices: [], usage: { prompt_tokens: 3 } }), say('Whole answer'), DONE]],
    ['a usage report on every part', ['Whole ', 'answer'].map((content) =>
      event({ choices: [{ delta: { content } }], usage: { prompt_tokens: 3 } }))],
    ['the last text after stop and a usage report', [
      say('Whole ', 'stop'), event({ choices: [], usage: { prompt_tokens: 3 } }), say('answer'),
    ]],
    ['the finish reason of the provider on every part', [providerEnd('Whole '), providerEnd('answer')]],
    ['the last text after the finish reason of the provider', [providerEnd('Whole '), say('answer')]],
    ['an error after the finish reason of the provider', [say('Whole answer'), providerEnd(''), brokenProvider]],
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
    ['more text after a usage report', () => reply([event({ choices: [], usage: { prompt_tokens: 3 } }), say('Half '), say('an ')]), 'errAnswerCutOff'],
    ['more text after two usage reports', () => reply([
      event({ choices: [], usage: { prompt_tokens: 3 } }), event({ choices: [], usage: { prompt_tokens: 3 } }), say('Half an '),
    ]), 'errAnswerCutOff'],
    ['more text after a request for a tool and a usage report', () => reply([
      say('Looking.', 'tool_calls'), event({ choices: [], usage: { prompt_tokens: 3 } }), say('Half an '),
    ]), 'errAnswerCutOff'],
    ['an error after new text that follows stop', () => reply([say('Half ', 'stop'), say('an '), brokenProvider]), 'errAnswerCutOff'],
    ['an error when every part has the finish reason of the provider', () => reply([providerEnd('Half '), providerEnd('an '), brokenProvider]), 'errAnswerCutOff'],
    ['a lost connection when every part has a usage report', () => reply([
      event({ choices: [{ delta: { content: 'Half an ' } }], usage: { prompt_tokens: 3 } }),
    ], 'reset'), 'errConnectionLost'],
    ['a close when the usage field is empty', () => reply([event({ choices: [{ delta: { content: 'Half an ' } }], usage: null })]), 'errAnswerCutOff'],
    ['a connection lost after new text that follows stop', () => reply([say('Half ', 'stop'), say('an ')], 'reset'), 'errConnectionLost'],
    ['a lost connection', () => cutOff['a lost connection'](), 'errConnectionLost'],
    ['only keep-alive comments', () => reply([': OPENROUTER PROCESSING\n\n']), 'errAnswerCutOff'],
    ['a rate limit before any text', () => reply([event({ error: { code: 429, message: 'Slow down' } })]), 'errRateLimited'],
    ['a rate limit code written as text', () => reply([event({ error: { code: '429', message: 'Slow down' } })]), 'errRateLimited'],
    ['a full in-flight budget before any text', () => reply([event(inFlightBudget)]), 'errRateLimited'],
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

  it.each(cutOffs.flatMap(([name]) => [[name, ''], [name, event({ choices: [], usage: { prompt_tokens: 3 } })]]))(
    'never runs a tool call that was cut off by %s (sent first: %j)', async (name, first) => {
    const execute = vi.fn(async () => ({ resultText: 'Found', failed: false }))
    const tool: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'lookup', description: '', parameters: {} } },
      matches: (name) => name === 'lookup',
      execute,
    }
    const call = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'lookup', arguments: '{}' } }] } }] })
    const fetchMock = serve(() => name === 'an error event' ? reply([first, call, brokenProvider, DONE])
      : reply([first, call], name === 'a lost connection' ? 'reset' : 'close'))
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

describe('the chosen version after a run fails', () => {
  const answers = (text: string): CompletionStream => async (_instruction, options) => {
    options.onChunk(text)
    return text
  }
  const breaks = (reason: string, text = ''): CompletionStream => async (_instruction, options) => {
    if (text) options.onChunk(text)
    throw reason === 'answer-cut-off' || reason === 'connection-lost'
      ? new InterruptedAnswerError(reason, text) : new AiError(reason)
  }
  const output = () => useGraph.getState().outputs[0]
  const chosenText = () => output().versions.find((version) => version.id === output().chosenVersionId)?.text
  const choose = (index: number) => useGraph.getState().chooseVersion(output().id, output().versions[index].id)
  const failures: Array<[string, string]> = [
    ['http-429', ''], ['bad-key', ''], ['unreachable', ''], ['http-500', 'Lost'], ['answer-cut-off', 'Newest half'],
  ]
  beforeEach(() => useGraph.setState({ cards: [card('ask')] }))

  it.each(failures)('stays on a partial version that the user kept after %s', async (reason, text) => {
    await runCard('ask', { stream: answers('Old whole') })
    await runCard('ask', { stream: breaks('connection-lost', 'Kept half') })
    choose(1)
    useGraph.getState().setVersionAccepted(output().id, output().versions[1].id)
    await runCard('ask', { stream: breaks(reason, text) })
    expect(chosenText()).toBe('Kept half')
    const board = useGraph.getState().snapshot()
    const result = board.cards.find((entry) => entry.id === output().resultCardId)!
    expect(contextText(board, result)).toBe('Kept half\n(The text of this card is incomplete: the AI stopped before it finished.)')
  })

  it.each(failures)('stays on a partial version that the user picked after %s', async (reason, text) => {
    await runCard('ask', { stream: answers('Old whole') })
    await runCard('ask', { stream: breaks('connection-lost', 'Picked half') })
    choose(1)
    await runCard('ask', { stream: breaks(reason, text) })
    await runCard('ask', { stream: breaks(reason, text) })
    expect(chosenText()).toBe('Picked half')
  })

  it.each(failures)('stays on an older whole version after %s', async (reason, text) => {
    await runCard('ask', { stream: answers('Old whole') })
    await runCard('ask', { stream: answers('New whole') })
    choose(0)
    await runCard('ask', { stream: breaks(reason, text) })
    expect(chosenText()).toBe('Old whole')
  })

  it('stays on an older compacted Group version', async () => {
    useGraph.setState({ cards: [card('group', 'group'), card('note', 'note', { groupId: 'group' })] })
    await runGroupCompression('group', { stream: answers('Old whole') })
    await runGroupCompression('group', { stream: answers('New whole') })
    expect(output().versions).toHaveLength(2)
    choose(0)
    expect(await runGroupCompression('group', { stream: breaks('http-429') })).toMatchObject({ ok: false })
    expect(chosenText()).toBe('Old whole')
  })

  it('keeps the version that the user picks during the run', async () => {
    await runCard('ask', { stream: answers('Old whole') })
    await runCard('ask', { stream: answers('New whole') })
    await runCard('ask', { stream: async () => {
      choose(0)
      throw new AiError('http-429')
    } })
    expect(chosenText()).toBe('Old whole')
  })

  it('shows the newest text when no version was ever whole', async () => {
    await runCard('ask', { stream: breaks('answer-cut-off', 'First half') })
    await runCard('ask', { stream: breaks('answer-cut-off', 'Second half') })
    expect(chosenText()).toBe('Second half')
  })

  it.each(failures)('stays on the partial version that the user kept when no version was ever whole, after %s', async (reason, text) => {
    await runCard('ask', { stream: breaks('answer-cut-off', 'Kept half') })
    await runCard('ask', { stream: breaks('answer-cut-off', 'Second half') })
    choose(0)
    useGraph.getState().setVersionAccepted(output().id, output().versions[0].id)
    await runCard('ask', { stream: breaks(reason, text) })
    expect(chosenText()).toBe('Kept half')
  })

  it('goes to the newest whole version when the earlier choice is gone', async () => {
    await runCard('ask', { stream: answers('First') })
    await runCard('ask', { stream: answers('Second') })
    await runCard('ask', { stream: answers('Third') })
    choose(0)
    await runCard('ask', { stream: async (_instruction, options) => {
      options.onChunk('Half')
      useGraph.setState((state) => ({
        outputs: state.outputs.map((entry) => ({ ...entry, versions: entry.versions.slice(1) })),
      }))
      throw new InterruptedAnswerError('answer-cut-off', 'Half')
    } })
    expect(chosenText()).toBe('Third')
  })

  it.each(['first', 'last'])('never lands on the text of another failed run when two runs overlap (the %s fails first)', async (order) => {
    await runCard('ask', { stream: answers('Old whole') })
    await runCard('ask', { stream: answers('New whole') })
    choose(0)
    const failing = () => {
      let fail!: () => void
      let begin!: () => void
      const started = new Promise<void>((resolve) => { begin = resolve })
      const run = runCard('ask', { stream: async (_instruction, options) => {
        options.onChunk('Half')
        await new Promise<void>((resolve) => { fail = resolve; begin() })
        throw new InterruptedAnswerError('answer-cut-off', 'Half')
      } })
      return { started, end: async () => { fail(); await run } }
    }
    const first = failing()
    await first.started
    const second = failing()
    await second.started
    for (const run of order === 'first' ? [first, second] : [second, first]) await run.end()
    expect(output().versions).toHaveLength(4)
    expect(chosenText()).toBe('Old whole')
    expect(versionChosenBeforeRun.size).toBe(0)
  })
})

it.each([['', ''], ['Half', 'Half\n(This turn is incomplete: the AI stopped before it finished.)']])(
  'marks a failed Conversation turn only when it has text (%j)', async (text, kept) => {
    useGraph.setState({
      cards: [card('talk', 'conversation', { conversationTurns: 1 }), card('one', 'askAi', { title: 'One' }), card('two', 'askAi', { title: 'Two' })],
      connections: [feed('one', 'talk'), feed('two', 'talk')],
    })
    await runConversation('talk', { stream: async (_instruction, options) => {
      options.onChunk(text)
      throw new AiError('http-500')
    } })
    expect(useGraph.getState().outputs[0].versions[0].transcript).toMatchObject([{ text: kept }])
  },
)

describe('the mark of an incomplete Result', () => {
  const half = { id: 'half', number: 1, text: 'Half', createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run', provisional: true, provisionalReason: 'failed' } as const
  const incomplete = '(The text of this card is incomplete: the AI stopped before it finished.)'

  it('does not go on a whole answer that the Ask AI card gives instead', () => {
    const answered = card('ask', 'askAi', { meta: { [ASK_V3_META_KEY]: { mode: 'answer', answerVersions: [
      { id: 'a', number: 1, text: 'Whole answer', createdAt: '2026-01-02T00:00:00.000Z' },
    ] } } })
    useGraph.setState({
      cards: [answered, card('result', 'result')], connections: [feed('ask', 'result')],
      outputs: [{ id: 'out', resultCardId: 'result', chosenVersionId: 'half', versions: [half] }],
    })
    const board = useGraph.getState().snapshot()
    expect(contextText(board, board.cards[1])).toBe('Whole answer')
  })

  it('goes with the compacted text of its Group', () => {
    useGraph.setState({
      cards: [card('group', 'group'), card('result', 'result', { groupId: 'group', title: 'Draft' })],
      outputs: [
        { id: 'out', resultCardId: 'result', chosenVersionId: 'half', versions: [half] },
        { id: 'digest', resultCardId: 'group', versions: [{ ...half, id: 'whole', text: 'Short', provisional: false, provisionalReason: undefined }] },
      ],
    })
    const board = useGraph.getState().snapshot()
    expect(contextEntryForCard(board, { card: board.cards[0], groupMode: 'compress' }).text).toBe(`Short\nDraft: ${incomplete}`)
  })

  it('goes with a kept version that is not the chosen one', () => {
    useGraph.setState({ cards: [card('result', 'result')], outputs: [{ id: 'out', resultCardId: 'result', chosenVersionId: 'whole', versions: [
      { ...half, accepted: true }, { ...half, id: 'whole', number: 2, text: 'Whole', provisional: false, provisionalReason: undefined },
    ] }] })
    const board = useGraph.getState().snapshot()
    expect(groupMemberCompressionText(board, board.cards[0])).toContain('v1 (kept, incomplete):\nHalf')
  })
})

describe('the mark of an incomplete Result in what each kind of AI message sends', () => {
  const half = { id: 'half', number: 1, text: 'Half', createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run', provisional: true, provisionalReason: 'failed' } as const
  const marked = 'Half\n(The text of this card is incomplete: the AI stopped before it finished.)'
  const sources = {
    'a Result': { from: 'result', cards: [card('result', 'result')] },
    'a Group with the Result in it': { from: 'group', cards: [card('group', 'group'), card('result', 'result', { groupId: 'group', title: 'Draft' })] },
  } as const
  const boardWith = (cards: readonly Card[], connections: readonly Connection[]) => {
    useGraph.setState({
      cards: [...cards], connections: [...connections],
      outputs: [{ id: 'out', resultCardId: 'result', chosenVersionId: 'half', versions: [half] }],
    })
    return useGraph.getState().snapshot()
  }
  const budget = { budgetTokens: 1_000_000, mode: 'when-needed' as const }
  const seat = (id: string, noteId?: string) => ({ id, provider: 'openrouter' as const, model, ...(noteId ? { noteId } : {}) })
  const marksIn = (sent: string) => /\(The text of this card is incomplete|\(chosen, incomplete\)/.test(sent)

  it.each(Object.entries(sources))('reaches a chat and each speaker of a group chat from %s', (_name, { from, cards }) => {
    const board = boardWith([...cards, card('next')], [feed(from, 'next')])
    const chat = compileChatContext(board, 'next', budget)
    expect(marksIn(chatPrompt(chat, [], 'Go on').instruction)).toBe(true)
    const participants = [seat('default'), seat('second')]
    const shared = compileDebateSharedContext(board, 'next', participants, budget)
    for (const participant of participants) {
      expect(marksIn(debateSpeakerPrompt({ participant, participants, board, shared, messages: [], pending: 'Go on' }).instruction)).toBe(true)
      expect(marksIn(roomDeliveryContext({ board, cardId: 'next', participants, speaker: participant, history: [], compiled: shared }).current.cards!)).toBe(true)
    }
  })

  it('reaches only the speaker whose private seat holds the Result', () => {
    const wire = feed('result', 'next')
    const board = boardWith([card('result', 'result'), card('next')], [wire])
    const owner = seat(`wire:${wire.id}`, 'result')
    const participants = [owner, seat('second')]
    const shared = compileDebateSharedContext(board, 'next', participants, budget)
    const sentTo = (participant: typeof owner) =>
      debateSpeakerPrompt({ participant, participants, board, shared, messages: [], pending: 'Go on' }).instruction
    expect(sentTo(owner)).toContain(marked)
    expect(sentTo(participants[1])).not.toContain('Half')
  })

  it.each(Object.entries(sources))('reaches each turn of a Conversation from %s', (_name, { from, cards }) => {
    const board = boardWith(
      [...cards, card('speaker'), card('talk', 'conversation')],
      [feed(from, 'talk'), feed('speaker', 'talk'), feed(from, 'speaker')],
    )
    const resolved = resolveConversation(board, 'talk')
    const prompt = buildTurnPrompt({
      settings: resolved.settings, participant: resolved.participants[0], speakerName: 'Speaker',
      sharedContext: resolved.sharedContext, alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts, transcript: [],
      turn: { currentTurn: 1, totalTurns: 1, isFinalTurn: true },
    })
    const [shared, own] = prompt.split('## YOUR PRIVATE CARDS')
    expect(marksIn(shared)).toBe(true)
    expect(marksIn(own)).toBe(true)
  })

  it.each(Object.entries(sources))('reaches a follow-up that %s is added to', (_name, { from, cards }) => {
    const board = boardWith([...cards, card('ask'), card('other', 'result')], [feed(from, 'ask')])
    const run: RunRecord = {
      id: 'later', startedAt: half.createdAt, askAiCardId: 'ask', model, provider: 'openrouter', usedCardIds: [],
      usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'Context', producedVersionId: 'v1', status: 'done',
    }
    const outputs = [...board.outputs, { id: 'other-out', resultCardId: 'other', versions: [
      { id: 'v1', number: 1, text: 'Answer', createdAt: half.createdAt, fromRunId: 'later' },
    ] }]
    const added = materializeFollowUpInput({ ...board, outputs, runs: [run] }, 'v1', from)
    if (!added.ok) throw new Error(added.reason)
    expect(marksIn(added.input.text)).toBe(true)
  })

  it.each([[half, marked], [{ ...half, provisional: undefined, provisionalReason: undefined }, 'Half']])(
    'goes with the text that a follow-up asks about only when it is incomplete', async (version, expected) => {
      const run: RunRecord = {
        id: 'run', startedAt: half.createdAt, askAiCardId: 'ask', model, provider: 'openrouter', usedCardIds: [],
        usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'Context', producedVersionId: 'half', status: 'done',
      }
      useGraph.setState({
        cards: [card('ask'), card('result', 'result')], runs: [run],
        outputs: [{ id: 'out', resultCardId: 'result', chosenVersionId: 'half', versions: [version] }],
      })
      const fetchMock = serve(() => reply([say('Fine', 'stop'), DONE]))
      expect(await runFollowUp('half', 'More?')).toMatchObject({ ok: true })
      const sent = String((fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0][1].body)
      expect(sent).toContain(JSON.stringify(`## SELECTED RESULT VERSION\n\n${expected}\n\n## FOLLOW-UP`).slice(1, -1))
    })
})

describe('connected cards that cannot be compacted', () => {
  const long = (id: string) => card(id, 'note', { blocks: [{ id: `${id}-text`, text: 'word '.repeat(400_000) }] })

  it.each([
    [401, 'errKeyRefused', 1],
    [402, 'errOutOfCredit', 0],
    [429, 'errRateLimited', 0],
  ] as const)('says why after HTTP %i and asks only once', async (status, word, setups) => {
    useGraph.setState({ cards: [long('one'), long('two'), answerCard('ask')], connections: [feed('one', 'ask'), feed('two', 'ask')] })
    const fetchMock = vi.fn(async () => new Response('{}', { status }))
    vi.stubGlobal('fetch', fetchMock)
    const onSetup = vi.fn()
    expect(await runInlineAnswer('ask', 'Q', model, { onSetup })).toBe('failed')
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({
      text: '', error: `Could not compact the connected cards, so nothing was sent. ${words[word]}`,
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(onSetup).toHaveBeenCalledTimes(setups)
  })

  it('stops without an error when the user cancels', async () => {
    useGraph.setState({ cards: [long('one'), answerCard('ask')], connections: [feed('one', 'ask')] })
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      cancelAskV3Run('ask')
      init.signal?.throwIfAborted()
      return new Response('{}', { status: 429 })
    }))
    expect(await runInlineAnswer('ask', 'Q', model)).toBe('canceled')
    expect(roomMessages('ask').slice(-1)[0]).not.toHaveProperty('error')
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

  it('asks to wait, not to add credit, when running requests fill the budget', async () => {
    const body = JSON.stringify(inFlightBudget)
    expect(body.slice(0, 200)).not.toContain('in_flight_budget')
    serve(() => new Response(body, { status: 402 }))
    expect(await failureOf(ask())).toMatchObject({ message: expect.stringMatching(/^http-402\b/) })
    useGraph.setState({ cards: [answerCard('ask')] })
    const fetchMock = serve(() => new Response(body, { status: 402 }))
    expect(await runInlineAnswer('ask', 'Q', model)).toBe('failed')
    expect(roomMessages('ask').slice(-1)[0]).toMatchObject({ text: '', error: words.errRateLimited })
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
    const said = 'Half an \n(This turn is incomplete: the AI stopped before it finished.)'
    expect(version.transcript).toMatchObject([{ text: said, streaming: false }])

    const next = serve(() => reply([say('Fine', 'stop'), DONE]), () => reply([say('Fine', 'stop'), DONE]))
    expect(await runConversation('talk', { continueInVersionId: version.id, rounds: 1 })).toMatchObject({ ok: true, status: 'done' })
    const [, request] = (next.mock.calls as unknown as Array<[string, RequestInit]>)[0]
    expect(String(request.body)).toContain(JSON.stringify(said.trim()).slice(1, -1))
    expect(useGraph.getState().outputs[0].versions[0].text).toContain(`One: ${said}`)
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

  it('sends a first partial Result with a mark, also inside a Group and after compaction', async () => {
    useGraph.setState({ cards: [card('ask')] })
    serve(response)
    await runCard('ask')
    const output = useGraph.getState().outputs[0]
    useGraph.setState((state) => ({
      cards: [...state.cards, answerCard('next')], connections: [...state.connections, feed(output.resultCardId, 'next')],
    }))
    const fetchMock = serve(() => reply([say('Fine', 'stop'), DONE]))
    expect(await runInlineAnswer('next', 'Summarise it', model)).toBe('done')
    const sent = String((fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0][1].body)
    expect(sent).toContain('Half an\\n(The text of this card is incomplete: the AI stopped before it finished.)')

    const board = useGraph.getState().snapshot()
    const incomplete = '(The text of this card is incomplete: the AI stopped before it finished.)'
    const result = board.cards.find((entry) => entry.id === output.resultCardId)!
    const single = contextEntryForCard(board, { card: result })
    expect(single).toMatchObject({ text: `Half an\n${incomplete}`, note: incomplete })
    expect(single).not.toHaveProperty('leftOut')
    const grouped = { ...board, cards: [...board.cards.map((entry) => entry.id === result.id ? { ...entry, groupId: 'group' } : entry), card('group', 'group')] }
    const members = contextEntryForCard(grouped, { card: grouped.cards.slice(-1)[0], groupMode: 'full' })
    expect(members.note).toContain(incomplete)
    expect(members).not.toHaveProperty('leftOut')
    const long = { ...board, outputs: board.outputs.map((entry) => ({
      ...entry, versions: entry.versions.map((version) => ({ ...version, text: 'word '.repeat(20_000) })),
    })) }
    const budget = { budgetTokens: 4_000, mode: 'when-needed' as const, summaries: new Map([[result.id, 'Short']]) }
    const short = gatherConnectedThought(long, 'next', budget)
    expect(short.text).toContain(`Short\n${incomplete}`)
    expect(short.preview.context[0].text).toBe(`Short\n${incomplete}`)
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

  it('shows a first partial Result until a run finishes', async () => {
    useGraph.setState({ cards: [card('ask')] })
    serve(response, () => reply([say('Whole answer', 'stop'), DONE]))
    expect(await runCard('ask')).toMatchObject({ ok: false, reason: 'failed', message: word })
    const output = useGraph.getState().outputs[0]
    expect(output.versions).toMatchObject([{ text: 'Half an ', provisional: true, provisionalReason: 'failed' }])
    expect(output.chosenVersionId).toBe(output.versions[0].id)
    const board = useGraph.getState().snapshot()
    const result = board.cards.find((entry) => entry.id === output.resultCardId)!
    expect(contextText(board, result)).toBe('Half an\n(The text of this card is incomplete: the AI stopped before it finished.)')
    expect(groupMemberCompressionText(board, result)).toContain('v1 (chosen, incomplete):\nHalf an')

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
