import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EidoExecutedTool } from './agenticRun'
import { resolveAiAccess } from './aiAccess'
import { localProviderCompletions } from './aiProvider'
import { getCliWork } from './cliWork'
import { fetchPage, resumeResearch } from './linkup'
import { AiError, streamCompletionWithAccess, type StreamOptions } from './openRouter'
import {
  ensureOpenRouterCatalogFresh,
  getOpenRouterCatalogSnapshot,
  resetOpenRouterCatalogForTests,
} from './openRouterCatalog'
import { liveRoomInput } from './roomInput'
import { eidoWebToolSetFor, resumeResearchJob } from './webTools'

const model = 'vendor/model'

function ask(overrides: Partial<StreamOptions>) {
  const access = resolveAiAccess({
    source: 'in-app',
    byokCredential: 'sk-test',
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
  return streamCompletionWithAccess('Question', {
    provider: 'openrouter',
    model,
    reasoningEffort: 'medium',
    systemPrompt: '',
    onChunk: () => {},
    accessGrant: access.grant,
    ...overrides,
  })
}

const frame = (delta: unknown) => new TextEncoder().encode(
  `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`,
)

function openAnswer() {
  let source!: ReadableStreamDefaultController<Uint8Array>
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) { source = controller },
  }))
  return { response, source }
}

const unansweredFetch = (signals: AbortSignal[] = []) => vi.fn((_url: string, init: RequestInit) => {
  const signal = init.signal!
  signals.push(signal)
  return new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason))
  })
})

const flush = async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve() }

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('cancelling an OpenRouter answer', () => {
  it('stops the open request and ends with the reason the run was stopped', async () => {
    const { response, source } = openAnswer()
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      init.signal!.addEventListener('abort', () => source.error(init.signal!.reason))
      return response
    })
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const chunks: string[] = []
    const answer = ask({ signal: controller.signal, onChunk: (text) => chunks.push(text) })
    source.enqueue(frame({ content: 'Half' }))
    await vi.waitFor(() => expect(chunks).toEqual(['Half']))
    const ended = answer.catch((error: unknown) => error)
    controller.abort()
    const error = await ended
    expect(error).toBe(controller.signal.reason)
    expect(error).toMatchObject({ name: 'AbortError' })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('says that the connection was lost when it broke the answer', async () => {
    const { response, source } = openAnswer()
    vi.stubGlobal('fetch', vi.fn(async () => response))
    const ended = ask({}).catch((error: unknown) => error)
    await flush()
    source.error(new TypeError('network error'))
    const error = await ended
    expect(error).toBeInstanceOf(AiError)
    expect(error).toMatchObject({ message: 'connection-lost' })
  })

  it('ends as canceled when the request has not been answered yet', async () => {
    vi.stubGlobal('fetch', unansweredFetch())
    const controller = new AbortController()
    const ended = ask({ signal: controller.signal }).catch((error: unknown) => error)
    controller.abort()
    const error = await ended
    expect(error).toBeInstanceOf(AiError)
    expect(error).toMatchObject({ message: 'canceled' })
  })

  it('sends nothing when the run was stopped before the request', async () => {
    const sent = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      init.signal?.throwIfAborted()
      sent()
      return new Response(frame({ content: 'Paid answer' }))
    }))
    const error = await ask({ signal: AbortSignal.abort() }).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(AiError)
    expect(error).toMatchObject({ message: 'canceled' })
    expect(sent).not.toHaveBeenCalled()
  })

  it('leaves no timer behind when stopped during a rate limit pause', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new TextDecoder().decode(frame({
      tool_calls: [{ index: 0, id: 'call-1', function: { name: 'slow', arguments: '{}' } }],
    })) + 'data: [DONE]\n\n')))
    const slow: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'slow', description: '', parameters: {} } },
      matches: (name) => name === 'slow',
      execute: async () => ({ resultText: 'Wait.', failed: true, waitSeconds: 20 }),
    }
    const controller = new AbortController()
    const ended = ask({
      signal: controller.signal,
      agentic: true,
      eidoTools: { tools: [slow], promptReserveTokens: 0, brief: '' },
    }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(vi.getTimerCount()).toBe(1)
    controller.abort()
    expect(vi.getTimerCount()).toBe(0)
    expect(await ended).toMatchObject({ message: 'canceled' })
  })
})

describe('cancelling a web lookup', () => {
  const stalledFetch = () => {
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', unansweredFetch(signals))
    return signals
  }

  it('aborts the page request', async () => {
    const signals = stalledFetch()
    const controller = new AbortController()
    const ended = fetchPage('https://example.com', { apiKey: 'lk', signal: controller.signal })
      .catch((error: unknown) => error)
    controller.abort()
    expect(signals[0].aborted).toBe(true)
    expect(await ended).toMatchObject({ code: 'canceled' })
  })

  it('aborts a stalled research poll and clears its time limit', async () => {
    vi.useFakeTimers()
    const signals = stalledFetch()
    const controller = new AbortController()
    const settled = vi.fn()
    const ended = resumeResearch('job-1', { apiKey: 'lk', signal: controller.signal, onSettled: settled })
      .catch((error: unknown) => error)
    expect(signals).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)
    controller.abort()
    expect(signals[0].aborted).toBe(true)
    expect(await ended).toMatchObject({ code: 'canceled' })
    expect(vi.getTimerCount()).toBe(0)
    expect(settled).not.toHaveBeenCalled()
  })

  it('aborts a research poll that reaches the time limit', async () => {
    vi.useFakeTimers()
    const signals = stalledFetch()
    const ended = resumeResearch('job-1', { apiKey: 'lk', pollDeadlineMs: 2_500 })
      .catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(signals[0].aborted).toBe(true)
    expect(await ended).toMatchObject({ code: 'failed', message: 'poll-timeout' })
  })

  it('ends a stopped research job in the same turns as v0.3.0', async () => {
    stalledFetch()
    const controller = new AbortController()
    const ended = vi.fn()
    void resumeResearchJob({ linkupKey: 'lk' }, 'job-1', { signal: controller.signal }).then(ended)
    await flush()
    controller.abort()
    let turns = 0
    for (; !ended.mock.calls.length && turns < 50; turns += 1) await Promise.resolve()
    expect(ended).toHaveBeenCalledWith({ status: 'canceled' })
    expect(turns).toBe(6)
  })

  it('finishes saving a paid job before a stop takes effect', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'job-1' })))
    let saved!: () => void
    const onSubmitted = vi.fn(() => new Promise<void>((resolve) => { saved = resolve }))
    const research = eidoWebToolSetFor({ linkupKey: 'lk' }, 'research', {
      hooks: { onSubmitted, onSettled: vi.fn() },
    })!.tools.find((tool) => tool.matches('research'))!
    const controller = new AbortController()
    const announced = vi.fn()
    const ended = vi.fn()
    const pending = research.execute({ query: 'q', mode: 'answer' }, controller.signal, announced)
      .catch(ended)
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalledWith('job-1'))
    controller.abort()
    await flush()
    expect(ended).not.toHaveBeenCalled()
    saved()
    await pending
    expect(announced).toHaveBeenCalledOnce()
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ code: 'canceled' }))
  })
})

describe('refreshing the model list', () => {
  beforeEach(resetOpenRouterCatalogForTests)
  afterEach(resetOpenRouterCatalogForTests)

  it('aborts a request that ignores the time limit and leaves no timer after an answer', async () => {
    vi.useFakeTimers()
    let stalled: AbortSignal | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      stalled = init.signal!
      return { ok: true, json: () => new Promise(() => {}) }
    }))
    const refresh = ensureOpenRouterCatalogFresh({ force: true, now: 1 })
    await vi.advanceTimersByTimeAsync(60_000)
    await refresh
    expect(stalled?.aborted).toBe(true)
    expect(getOpenRouterCatalogSnapshot(1)).toMatchObject({ status: 'offline', lastRefreshFailed: true })

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [] })))
    await ensureOpenRouterCatalogFresh({ force: true, now: 2 })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('cancelling a local AI tool', () => {
  it('asks the tool to stop, then waits until it has stopped', async () => {
    let finish!: (result: { ok: false; error: 'canceled' }) => void
    const cancel = vi.fn(async () => {})
    const run = vi.fn((_request: { requestId: string }) => new Promise((resolve) => { finish = resolve }))
    vi.stubGlobal('window', { eidoAiHarness: { run, cancel, steer: vi.fn() } })
    const controller = new AbortController()
    const removed = vi.spyOn(controller.signal, 'removeEventListener')
    const ended = vi.fn()
    const pending = localProviderCompletions({}).codex!('Draft', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '',
      signal: controller.signal, onChunk: vi.fn(), conversation: { key: 'k', message: 'm', history: [] },
      cli: { workKey: 'room', task: 'Draft', ideaId: 'board', onInput: vi.fn() },
    }).catch(ended)
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    expect(liveRoomInput('room')).toBeDefined()
    controller.abort()
    await flush()
    expect(cancel).toHaveBeenCalledWith(run.mock.calls[0][0].requestId)
    expect(ended).not.toHaveBeenCalled()
    finish({ ok: false, error: 'canceled' })
    await pending
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ message: 'canceled' }))
    expect(liveRoomInput('room')).toBeUndefined()
    expect(getCliWork('room')?.status).toBe('stopped')
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
  })
})
