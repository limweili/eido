import { EIDO_SYSTEM_PROMPT } from '../shared/openRouterProtocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { unavailableAssetUrl } from '../graph/unreadable'
import {
  THINKING_STEP_KEEP_CHARS,
  thinkingStepFrom,
  type EidoExecutedTool,
  type EidoToolSet,
} from './agenticRun'
import type { AiAccessDecision, AiAccessGrant } from './aiAccess'
import { resolveAiAccess } from './aiAccess'
import {
  AiError,
  contextOverflowLimit,
  streamCompletionWithAccess,
  TOOL_FAILURE_STOP_LIMIT,
  TOOL_FAILURE_STOP_NOTE,
  type ChatMessage,
  type StreamOptions,
} from './openRouter'
import type { RunToolStep } from './agenticRun'
import {
  COMPACTION_FAILURE_LIMIT,
  COMPACTION_HANDOFF_PREAMBLE,
  COMPACTION_SYSTEM_PROMPT,
  CONTEXT_EXHAUSTED_NOTE,
  estimateConversationTokens,
} from './conversationCompaction'
import { contextWindowFor, recordModelWindow, resetModelWindowsForTests } from './modelWindows'
import { calibratedTokens, resetTokenCalibrationForTests } from './tokenCalibration'

function streamingResponse(text = 'Done') {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`),
        )
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    }),
    { status: 200 },
  )
}

function requireGrant(decision: AiAccessDecision) {
  if (!decision.ok) throw new Error(`expected access grant: ${decision.code}`)
  return decision.grant
}

function byokGrant(credential: string, model: string) {
  return requireGrant(resolveAiAccess({
    source: 'in-app',
    byokCredential: credential,
    requestedModel: model,
    providerModelIds: [model],
    executionPlan: {
      version: 1,
      visibleTurns: 1,
      providerCalls: 1,
      providerCallManifest: [{ callClass: 'visible-reply', providerModelId: model }],
    },
  }))
}

describe('OpenRouter completion boundary', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('never sends a file that is no longer available, and says it is missing', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _request?: RequestInit) => streamingResponse())
    vi.stubGlobal('fetch', fetchMock)
    const image = (name: string, dataUrl: string) => ({ kind: 'image' as const, name, mimeType: 'image/png', dataUrl })
    await streamCompletionWithAccess('Look at these', {
      accessGrant: byokGrant('test-key', 'openai/gpt-4o-mini'),
      provider: 'openrouter',
      model: 'openai/gpt-4o-mini',
      reasoningEffort: 'medium',
      systemPrompt: '',
      assets: [image('ok.png', 'data:image/png;base64,AAAA'), image('gone.png', unavailableAssetUrl('b'.repeat(64)))],
      onChunk: () => {},
    })
    const body = String(fetchMock.mock.calls[0]![1]!.body)
    expect(body).toContain('data:image/png;base64,AAAA')
    expect(body).toContain('no longer available: picture \\"gone.png\\"')
    expect(body).not.toContain('eido-unavailable')
  })

  it('sends a summary request on its own, with no Eido prompt', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _request?: RequestInit) => streamingResponse())
    vi.stubGlobal('fetch', fetchMock)
    await streamCompletionWithAccess('Shorten these Cards', {
      accessGrant: byokGrant('test-key', 'openai/gpt-4o-mini'),
      provider: 'openrouter', model: 'openai/gpt-4o-mini', reasoningEffort: 'medium', systemPrompt: '', purpose: 'summary',
      onChunk: () => {},
    })
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).messages).toEqual([{ role: 'user', content: 'Shorten these Cards' }])
  })

  it('sends a level that OpenRouter knows when a tool level is saved', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _request?: RequestInit) => streamingResponse())
    vi.stubGlobal('fetch', fetchMock)
    await streamCompletionWithAccess('Shorten these Cards', {
      accessGrant: byokGrant('test-key', 'openai/gpt-4o-mini'),
      provider: 'openrouter', model: 'openai/gpt-4o-mini', reasoningEffort: 'veryHigh', systemPrompt: '', purpose: 'summary',
      onChunk: () => {},
    })
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).reasoning).toEqual({ effort: 'xhigh' })
  })

  it('sends the Eido prompt first, then the user guidance, then the message', async () => {
    const requests: RequestInit[] = []
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) => {
      requests.push(request ?? {})
      return streamingResponse()
    })
    vi.stubGlobal('fetch', fetchMock)

    await streamCompletionWithAccess('Compiled card instruction', {
      accessGrant: byokGrant('test-key', 'openai/gpt-4o-mini'),
      provider: 'openrouter',
      model: 'openai/gpt-4o-mini',
      reasoningEffort: 'medium',
      systemPrompt: 'Keep answers concise. This Idea is a neighborhood bakery.',
      variationNote: 'Offer a substantially different direction.',
      onChunk: () => {},
    })

    const request = requests[0]
    const body = JSON.parse(String(request.body)) as {
      messages: Array<{ role: string; content: string }>
    }

    expect(body.messages).toEqual([
      {
        role: 'system',
        content: EIDO_SYSTEM_PROMPT
          + "\n\nThe user's standing guidance:\nKeep answers concise. This Idea is a neighborhood bakery."
          + '\n\nOffer a substantially different direction.',
      },
      { role: 'user', content: 'Compiled card instruction' },
    ])
  })

  it('fails closed before network egress when review receives any other model', async () => {
    vi.stubGlobal('window', {
      eidoDesktop: true,
      eidoProfileReview: true,
    })
    const fetchMock = vi.fn(async () => streamingResponse())
    vi.stubGlobal('fetch', fetchMock)

    await expect(streamCompletionWithAccess('Compiled card instruction', {
      accessGrant: byokGrant('present', 'another/provider-model'),
      provider: 'openrouter',
      model: 'another/provider-model',
      reasoningEffort: 'medium',
      systemPrompt: '',
      onChunk: () => {},
    })).rejects.toThrow('Development Profile review model is unavailable')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    [401, 'Invalid API key', 'bad-key'],
    [403, 'Access denied', 'key-blocked'],
    [402, 'Insufficient credits', 'http-402: Insufficient credits'],
    [429, 'Rate limited', 'http-429: Rate limited'],
    [500, 'Provider error', 'http-500: Provider error'],
  ] as const)('reports HTTP %i using the user key without retrying', async (status, body, message) => {
    const fetchMock = vi.fn(async () => new Response(body, { status }))
    vi.stubGlobal('fetch', fetchMock)

    const failure = await streamCompletionWithAccess('Compiled instruction', {
      accessGrant: byokGrant('user-key', 'test/model'),
      provider: 'openrouter',
      model: 'test/model',
      reasoningEffort: 'medium',
      systemPrompt: '',
      onChunk: () => {},
    }).then(() => undefined, (error: unknown) => error)

    expect(failure).toBeInstanceOf(AiError)
    expect((failure as AiError).message).toBe(message)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('runs a local provider through its completion function', async () => {
    const completion = vi.fn(async (_instruction: string, options: StreamOptions) => {
      options.onChunk('Local answer')
      return 'Local answer'
    })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const grant = requireGrant(resolveAiAccess({
      source: 'in-app',
      byokCredential: '',
      requestedModel: 'local-model',
      providerModelIds: ['local-model'],
      executionPlan: {
        version: 1,
        visibleTurns: 1,
        providerCalls: 1,
        providerCallManifest: [{ callClass: 'visible-reply', providerModelId: 'local-model', provider: 'codex' }],
      },
      localCompletions: { codex: completion },
    }))
    const chunks: string[] = []

    await expect(streamCompletionWithAccess('Compiled instruction', {
      accessGrant: grant,
      provider: 'codex',
      model: 'local-model',
      reasoningEffort: 'medium',
      systemPrompt: '',
      onChunk: (text) => chunks.push(text),
    })).resolves.toBe('Local answer')
    expect(chunks).toEqual(['Local answer'])
    expect(completion).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Agentic Runs on OpenRouter', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function captureRequest(response: () => Response) {
    const requests: RequestInit[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) => {
      requests.push(request ?? {})
      return response()
    }))
    return () => JSON.parse(String(requests[0].body)) as Record<string, unknown>
  }

  function sse(payloads: unknown[]) {
    const encoder = new TextEncoder()
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const payload of payloads) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        },
      }),
      { status: 200 },
    )
  }

  const base = {
    provider: 'openrouter' as const,
    model: 'openai/gpt-4o-mini',
    reasoningEffort: 'medium' as const,
    systemPrompt: '',
    onChunk: () => {},
  }

  function grant(): AiAccessGrant {
    return byokGrant('test-key', base.model)
  }

  it('declares web search and web fetch, with no ceiling on their use', async () => {
    const body = captureRequest(() => streamingResponse())

    await streamCompletionWithAccess('Find out what shipped.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
    })

    expect(body().tools).toEqual([
      { type: 'openrouter:web_search', parameters: { engine: 'auto' } },
      { type: 'openrouter:web_fetch', parameters: { engine: 'openrouter' } },
    ])
    expect(JSON.stringify(body().tools)).not.toContain('max_uses')
  })

  it('sends no tools at all when the Card did not ask for an Agentic Run', async () => {
    const body = captureRequest(() => streamingResponse())

    await streamCompletionWithAccess('Write three story ideas.', {
      ...base,
      accessGrant: grant(),
    })

    expect(body()).not.toHaveProperty('tools')
  })

  it('reports each search and page as the stream reports them', async () => {
    const steps: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async () => sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'web_search', arguments: '{"query":"electron' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ' 40 release notes"}' } }] } }] },
      { choices: [{ delta: { annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.test/40', title: 'Electron 40' } }] } }] },
      { choices: [{ delta: { content: 'Electron 40 shipped.' } }] },
    ])))

    await streamCompletionWithAccess('What shipped?', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      onToolStep: (step) => steps.push(step),
    })

    expect(steps).toEqual([
      { kind: 'search', detail: 'electron 40 release notes' },
      { kind: 'read', detail: 'https://example.test/40', title: 'Electron 40' },
    ])
  })

  it('reports the same activity when it arrives only on the finished message', async () => {
    const steps: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async () => sse([
      { choices: [{ delta: { content: 'Electron 40 shipped.' } }] },
      {
        choices: [{
          message: {
            tool_calls: [{ function: { name: 'web_search', arguments: '{"query":"electron 40 release notes"}' } }],
            annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.test/40', title: 'Electron 40' } }],
          },
        }],
      },
    ])))

    await streamCompletionWithAccess('What shipped?', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      onToolStep: (step) => steps.push(step),
    })

    expect(steps).toEqual([
      { kind: 'search', detail: 'electron 40 release notes' },
      { kind: 'read', detail: 'https://example.test/40', title: 'Electron 40' },
    ])
  })

  it('reports a page once, however many times it is cited', async () => {
    const steps: unknown[] = []
    const citation = { type: 'url_citation', url_citation: { url: 'https://example.test/40', title: 'Electron 40' } }
    vi.stubGlobal('fetch', vi.fn(async () => sse([
      { choices: [{ delta: { annotations: [citation] } }] },
      { choices: [{ delta: { content: 'One. ' } }] },
      { choices: [{ delta: { annotations: [citation, citation] } }] },
      { choices: [{ message: { annotations: [citation] } }] },
    ])))

    await streamCompletionWithAccess('What shipped?', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      onToolStep: (step) => steps.push(step),
    })

    expect(steps).toEqual([{ kind: 'read', detail: 'https://example.test/40', title: 'Electron 40' }])
  })

  it('still reports a tool whose arguments never finished arriving', async () => {
    const steps: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async () => sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'web_search', arguments: '{"query":"unfinis' } }] } }] },
      { choices: [{ delta: { content: 'Partial.' } }] },
    ])))

    await streamCompletionWithAccess('What shipped?', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      onToolStep: (step) => steps.push(step),
    })

    expect(steps).toEqual([{ kind: 'search', detail: '' }])
  })

  it('reports nothing when the model chose to use no tools', async () => {
    const steps: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse('Answered from what I already knew.')))

    await streamCompletionWithAccess('What shipped?', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      onToolStep: (step) => steps.push(step),
    })

    expect(steps).toEqual([])
  })
})

describe('Eido runs the tool loop', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const base = {
    provider: 'openrouter' as const,
    model: 'openai/gpt-4o-mini',
    reasoningEffort: 'medium' as const,
    systemPrompt: '',
    onChunk: () => {},
  }

  function grant(): AiAccessGrant {
    return byokGrant('test-key', base.model)
  }

  function sse(payloads: unknown[]) {
    const encoder = new TextEncoder()
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const payload of payloads) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        },
      }),
      { status: 200 },
    )
  }

  function scriptedFetch(turns: unknown[][]) {
    const bodies: Array<Record<string, unknown>> = []
    const mock = vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) => {
      bodies.push(JSON.parse(String(request?.body)) as Record<string, unknown>)
      return sse(turns[Math.min(bodies.length - 1, turns.length - 1)])
    })
    vi.stubGlobal('fetch', mock)
    return { bodies, mock }
  }

  function searchToolStub() {
    const calls: Record<string, unknown>[] = []
    const tool: EidoExecutedTool = {
      declaration: {
        type: 'function',
        function: { name: 'web_search', description: 'Search.', parameters: { type: 'object' } },
      },
      matches: (name) => name.includes('search'),
      execute: async (args) => {
        calls.push(args)
        return { resultText: `results for ${String(args.query)}`, step: { kind: 'search', detail: String(args.query) } }
      },
    }
    return { tool, calls }
  }

  function toolSet(tool: EidoExecutedTool, brief = ''): EidoToolSet {
    return { tools: [tool], promptReserveTokens: 0, brief }
  }

  it('holds the model to the set\'s required first call, then lets the loop go', async () => {
    const { bodies } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] }],
      [{ choices: [{ delta: { content: 'Answered.' } }] }],
    ])
    const { tool } = searchToolStub()

    const text = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: { ...toolSet(tool), requireFirstCall: 'web_search' },
    })

    expect(text).toBe('Answered.')
    expect(bodies[0].tool_choice).toEqual({ type: 'function', function: { name: 'web_search' } })
    expect(bodies[1].tool_choice).toBeUndefined()
  })

  it('strips all tools on turns 2+ after the required call succeeds when endToolsAfterRequiredCall is set', async () => {
    const { bodies } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_r', function: { name: 'research', arguments: '{"query":"q"}' } }] } }] }],
      [{ choices: [{ delta: { content: 'Synthesized from report.' } }] }],
    ])
    const { tool: rawSearch } = searchToolStub()
    const search: EidoExecutedTool = { ...rawSearch, matches: (name) => name === 'web_search' }
    const research: EidoExecutedTool = {
      declaration: {
        type: 'function',
        function: { name: 'research', description: 'Research', parameters: { type: 'object', properties: {} } },
      },
      matches: (name) => name === 'research',
      execute: async () => ({ resultText: 'Paid report.' }),
    }

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: {
        tools: [search, research],
        promptReserveTokens: 0,
        brief: '',
        requireFirstCall: 'research',
        endToolsAfterRequiredCall: true,
      },
    })

    expect(text).toBe('Synthesized from report.')
    expect(bodies[0].tool_choice).toEqual({ type: 'function', function: { name: 'research' } })
    expect(bodies[0].tools).toHaveLength(1)
    expect((bodies[0].tools as Array<{ function: { name: string } }>)[0]?.function.name).toBe('research')
    expect(bodies[1].tools).toBeUndefined()
    expect(bodies[1].tool_choice).toBeUndefined()
  })

  it('keeps the required first call enforced when the first attempt fails validation or calls another tool', async () => {
    const { bodies } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_bad', function: { name: 'research', arguments: '{}' } }] } }] }],
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_ok', function: { name: 'research', arguments: '{"query":"q"}' } }] } }] }],
      [{ choices: [{ delta: { content: 'Done.' } }] }],
    ])
    let attempts = 0
    const research: EidoExecutedTool = {
      declaration: {
        type: 'function',
        function: { name: 'research', description: 'Research', parameters: { type: 'object', properties: {} } },
      },
      matches: (name) => name === 'research',
      execute: async (args) => {
        attempts += 1
        if (!args.query) return { resultText: 'research needs query', failed: true }
        return { resultText: 'Paid report.' }
      },
    }

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: {
        tools: [research],
        promptReserveTokens: 0,
        brief: '',
        requireFirstCall: 'research',
        endToolsAfterRequiredCall: true,
      },
    })

    expect(text).toBe('Done.')
    expect(attempts).toBe(2)
    expect(bodies[0].tool_choice).toEqual({ type: 'function', function: { name: 'research' } })
    expect(bodies[1].tool_choice).toEqual({ type: 'function', function: { name: 'research' } })
    expect(bodies[2].tools).toBeUndefined()
  })

  it('nudges once when a model ignores requireFirstCall and fails cleanly if it refuses twice', async () => {
    const { bodies: recoveredBodies } = scriptedFetch([
      [{ choices: [{ delta: { content: 'From memory.' } }] }],
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_r', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] }],
      [{ choices: [{ delta: { content: 'Grounded answer.' } }] }],
    ])
    const { tool } = searchToolStub()
    const restarts: number[] = []

    const recovered = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      onAnswerRestart: () => restarts.push(1),
      eidoTools: { ...toolSet(tool), requireFirstCall: 'web_search', endToolsAfterRequiredCall: true },
    })

    expect(recovered).toBe('Grounded answer.')
    expect(restarts.length).toBeGreaterThanOrEqual(1)
    expect(recoveredBodies[1].tool_choice).toEqual({ type: 'function', function: { name: 'web_search' } })
    expect(recoveredBodies[2].tools).toBeUndefined()

    scriptedFetch([
      [{ choices: [{ delta: { content: 'From memory 1.' } }] }],
      [{ choices: [{ delta: { content: 'From memory 2.' } }] }],
    ])
    await expect(
      streamCompletionWithAccess('Look.', {
        ...base,
        accessGrant: grant(),
        agentic: true,
        eidoTools: { ...toolSet(tool), requireFirstCall: 'web_search', endToolsAfterRequiredCall: true },
      }),
    ).rejects.toThrow('research-not-started')
  })

  it('closes remaining same-turn tool calls after a required call succeeds with endToolsAfterRequiredCall', async () => {
    const { bodies } = scriptedFetch([
      [
        {
          choices: [{
            delta: {
              tool_calls: [
                { index: 0, id: 'call_r1', function: { name: 'research', arguments: '{"query":"q1"}' } },
                { index: 1, id: 'call_s1', function: { name: 'web_search', arguments: '{"query":"extra"}' } },
                { index: 2, id: 'call_r2', function: { name: 'research', arguments: '{"query":"q2"}' } },
              ],
            },
          }],
        },
      ],
      [{ choices: [{ delta: { content: 'Report synthesis.' } }] }],
    ])
    const { tool: rawSearch, calls: searchCalls } = searchToolStub()
    const search: EidoExecutedTool = { ...rawSearch, matches: (name) => name === 'web_search' }
    let researchCalls = 0
    const research: EidoExecutedTool = {
      declaration: {
        type: 'function',
        function: { name: 'research', description: 'Research', parameters: { type: 'object', properties: {} } },
      },
      matches: (name) => name === 'research',
      execute: async () => {
        researchCalls += 1
        return { resultText: 'Paid report.' }
      },
    }

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: {
        tools: [search, research],
        promptReserveTokens: 0,
        brief: '',
        requireFirstCall: 'research',
        endToolsAfterRequiredCall: true,
      },
    })

    expect(text).toBe('Report synthesis.')
    expect(researchCalls).toBe(1)
    expect(searchCalls).toHaveLength(0)
    expect(bodies[1].tools).toBeUndefined()
    const toolReplies = (bodies[1].messages as Array<{ role: string; tool_call_id?: string }>)
      .filter((m) => m.role === 'tool')
    expect(toolReplies.map((m) => m.tool_call_id)).toEqual(['call_r1', 'call_s1', 'call_r2'])
  })

  it('refuses wrong-tool calls without executing them while requireFirstCall is active and fails after 3 failures', async () => {
    const { tool: rawSearch, calls: searchCalls } = searchToolStub()
    const search: EidoExecutedTool = { ...rawSearch, matches: (name) => name === 'web_search' }
    const failingResearch: EidoExecutedTool = {
      declaration: {
        type: 'function',
        function: { name: 'research', description: 'Research', parameters: { type: 'object', properties: {} } },
      },
      matches: (name) => name === 'research',
      execute: async () => ({ resultText: 'bad mode', failed: true }),
    }

    const { bodies } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c0', function: { name: 'web_search', arguments: '{"query":"q1"}' } }] } }] }],
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"q2"}' } }] } }] }],
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c2', function: { name: 'web_search', arguments: '{"query":"q3"}' } }] } }] }],
    ])

    await expect(
      streamCompletionWithAccess('Investigate.', {
        ...base,
        accessGrant: grant(),
        agentic: true,
        eidoTools: {
          tools: [search, failingResearch],
          promptReserveTokens: 0,
          brief: '',
          requireFirstCall: 'research',
          endToolsAfterRequiredCall: true,
        },
      }),
    ).rejects.toThrow('research-not-started')

    expect(searchCalls).toHaveLength(0)
    expect(bodies[0].tools).toHaveLength(1)
    expect((bodies[0].tools as Array<{ function: { name: string } }>)[0]?.function.name).toBe('research')
    expect(bodies[1].tool_choice).toEqual({ type: 'function', function: { name: 'research' } })
    expect(bodies).toHaveLength(3)
  })

  it.each([
    'research-interrupted',
    'research-uncertain',
    'research-failed',
  ] as const)('stops the tool loop immediately on terminalError %s without retrying or throwing research-not-started', async (terminalError) => {
    const steps: unknown[] = []
    const research: EidoExecutedTool = {
      declaration: {
        type: 'function',
        function: { name: 'research', description: 'Research', parameters: { type: 'object', properties: {} } },
      },
      matches: (name) => name === 'research',
      execute: async () => ({
        resultText: 'terminal failure',
        step: { kind: 'trouble', detail: 'q', title: 'trouble' },
        failed: true,
        terminalError,
      }),
    }

    const { bodies } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'research', arguments: '{"query":"q","mode":"research"}' } }] } }] }],
      [{ choices: [{ delta: { content: 'Should never be reached.' } }] }],
    ])

    await expect(
      streamCompletionWithAccess('Investigate.', {
        ...base,
        accessGrant: grant(),
        agentic: true,
        onToolStep: (step) => steps.push(step),
        eidoTools: {
          tools: [research],
          promptReserveTokens: 0,
          brief: '',
          requireFirstCall: 'research',
          endToolsAfterRequiredCall: true,
        },
      }),
    ).rejects.toThrow(terminalError)

    expect(bodies).toHaveLength(1)
    expect(steps).toEqual([{ kind: 'trouble', detail: 'q', title: 'trouble' }])
  })

  it('leaves the model free when the set requires no first call', async () => {
    const { bodies } = scriptedFetch([[{ choices: [{ delta: { content: 'From memory.' } }] }]])
    const { tool } = searchToolStub()

    await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    })

    expect(bodies[0].tool_choice).toBeUndefined()
  })

  it('executes the call, appends the result in the model shape, and streams the final answer', async () => {
    const { bodies } = scriptedFetch([
      [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'web_search', arguments: '{"query":"electr' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'on 40"}' } }] } }] },
      ],
      [{ choices: [{ delta: { content: 'Electron 40 shipped.' } }] }],
    ])
    const { tool, calls } = searchToolStub()
    const steps: unknown[] = []

    const text = await streamCompletionWithAccess('What shipped?', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
      onToolStep: (step) => steps.push(step),
    })

    expect(text).toBe('Electron 40 shipped.')
    expect(calls).toEqual([{ query: 'electron 40' }])
    expect(steps).toEqual([{ kind: 'search', detail: 'electron 40' }])
    const second = bodies[1] as { messages: Array<Record<string, unknown>>; tools: unknown }
    expect(second.tools).toEqual([tool.declaration])
    expect(second.messages[second.messages.length - 2]).toMatchObject({
      role: 'assistant',
      tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'web_search', arguments: '{"query":"electron 40"}' } }],
    })
    expect(second.messages[second.messages.length - 1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: 'results for electron 40',
    })
  })

  it('keeps iterations apart: indices restart at zero, and the same search paid for twice is two lines', async () => {
    scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"same thing"}' } }] } }] }],
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c2', function: { name: 'web_search', arguments: '{"query":"same thing"}' } }] } }] }],
      [{ choices: [{ delta: { content: 'Done.' } }] }],
    ])
    const { tool, calls } = searchToolStub()
    const steps: unknown[] = []

    const text = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
      onToolStep: (step) => steps.push(step),
    })

    expect(text).toBe('Done.')
    expect(calls).toEqual([{ query: 'same thing' }, { query: 'same thing' }])
    expect(steps).toEqual([
      { kind: 'search', detail: 'same thing' },
      { kind: 'search', detail: 'same thing' },
    ])
  })

  it('drops between-tools prose from the answer and says so through onAnswerRestart', async () => {
    scriptedFetch([
      [
        { choices: [{ delta: { content: 'Let me look. ' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] },
      ],
      [{ choices: [{ delta: { content: 'The answer.' } }] }],
    ])
    const { tool } = searchToolStub()
    const heard: string[] = []
    let restarts = 0

    const text = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
      onChunk: (chunk) => heard.push(chunk),
      onAnswerRestart: () => {
        restarts += 1
        heard.length = 0
      },
    })

    expect(text).toBe('The answer.')
    expect(restarts).toBe(1)
    expect(heard.join('')).toBe('The answer.')
  })

  it('echoes the assistant turn reasoning back with the tool results', async () => {
    const { bodies } = scriptedFetch([
      [
        { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', text: 'thinking ', index: 0, format: 'unknown' }] } }] },
        { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', text: 'hard', index: 0 }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] },
      ],
      [{ choices: [{ delta: { content: 'Done.' } }] }],
    ])
    const { tool } = searchToolStub()

    await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    })

    const second = bodies[1] as { messages: Array<Record<string, unknown>> }
    const assistant = second.messages.find((message) => message.role === 'assistant')!
    expect(assistant.reasoning_details).toEqual([
      { type: 'reasoning.text', text: 'thinking hard', index: 0, format: 'unknown' },
    ])
  })

  it('says what the model was thinking before the calls it led to, in order', async () => {
    scriptedFetch([
      [
        { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', text: 'Two are resellers, ', index: 0 }] } }] },
        { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', text: 'so the register decides it.', index: 0 }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"DOP register"}' } }] } }] },
      ],
      [
        { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', text: 'Now I can answer.', index: 0 }] } }] },
        { choices: [{ delta: { content: 'Done.' } }] },
      ],
    ])
    const { tool } = searchToolStub()
    const steps: Array<{ kind: string; detail: string }> = []

    await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
      onToolStep: (step) => steps.push(step),
    })

    expect(steps).toEqual([
      { kind: 'thinking', detail: 'Two are resellers, so the register decides it.' },
      { kind: 'search', detail: 'DOP register' },
    ])
  })

  it('makes no thinking row from a signed or redacted block with no words', async () => {
    scriptedFetch([
      [
        { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque-signature', index: 0 }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] },
      ],
      [{ choices: [{ delta: { content: 'Done.' } }] }],
    ])
    const { tool } = searchToolStub()
    const steps: Array<{ kind: string }> = []

    await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
      onToolStep: (step) => steps.push(step),
    })

    expect(steps).toEqual([{ kind: 'search', detail: 'q' }])
  })

  it('bounds a kept thinking passage per step and marks the cut', () => {
    const long = Array.from({ length: 600 }, (_, index) => `word${index}`).join(' ')
    const step = thinkingStepFrom([{ type: 'reasoning.text', text: long, index: 0 }])!

    expect(step.kind).toBe('thinking')
    expect(step.detail.length).toBeLessThanOrEqual(THINKING_STEP_KEEP_CHARS + 2)
    expect(step.detail.endsWith(' …')).toBe(true)
    expect(step.detail.startsWith('word0 word1')).toBe(true)

    expect(thinkingStepFrom([{ type: 'reasoning.text', text: 'short', index: 0 }])).toEqual({
      kind: 'thinking',
      detail: 'short',
    })
    expect(thinkingStepFrom([])).toBeNull()
  })

  it('puts the travelling brief in the system text when the tools ride, before the user turn', async () => {
    const { bodies } = scriptedFetch([[{ choices: [{ delta: { content: 'Done.' } }] }]])
    const { tool } = searchToolStub()

    await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool, 'How to phrase a lookup.'),
    })

    const first = bodies[0] as { messages: Array<{ role: string; content: string }> }
    const briefIndex = first.messages.findIndex((m) => m.content === 'How to phrase a lookup.')
    expect(first.messages[briefIndex]).toMatchObject({ role: 'system' })
    expect(briefIndex).toBeGreaterThanOrEqual(0)
    expect(briefIndex).toBeLessThan(first.messages.length - 1)
    expect(first.messages[first.messages.length - 1]).toMatchObject({ role: 'user' })
  })

  it('keeps the brief out of the prompt when reach is off or the tools do not ride', async () => {
    const { bodies } = scriptedFetch([[{ choices: [{ delta: { content: 'Done.' } }] }]])

    await streamCompletionWithAccess('Plain.', { ...base, accessGrant: grant() })
    await streamCompletionWithAccess('Provider tools.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
    })

    for (const body of bodies as Array<{ messages: Array<{ content: string }> }>) {
      expect(body.messages.some((m) => m.content.includes('phrase a lookup'))).toBe(false)
    }
  })

  it('never stops a run that is making progress, however many calls it spends', async () => {
    const failuresPerBurst = TOOL_FAILURE_STOP_LIMIT - 1
    const bursts = 3
    const turns: unknown[][] = []
    for (let burst = 0; burst < bursts; burst++) {
      for (let call = 0; call < failuresPerBurst; call++) {
        turns.push([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `f${burst}-${call}`, function: { name: 'web_search', arguments: '{"query":"missing"}' } }] } }] }])
      }
      turns.push([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `ok${burst}`, function: { name: 'web_search', arguments: '{"query":"found"}' } }] } }] }])
    }
    turns.push([{ choices: [{ delta: { content: 'Got there.' } }] }])
    const { mock } = scriptedFetch(turns)
    let executed = 0
    const tool: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'web_search', description: 'Search.', parameters: {} } },
      matches: (name) => name.includes('search'),
      execute: async (args) => {
        executed += 1
        return args.query === 'found'
          ? { resultText: 'a result' }
          : { resultText: 'nothing came back', failed: true }
      },
    }

    const text = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    })

    expect(text).toBe('Got there.')
    expect(executed).toBe(bursts * (failuresPerBurst + 1))
    expect(mock).toHaveBeenCalledTimes(turns.length)
  })

  it('ends a run whose calls keep failing with nothing succeeding between them', async () => {
    const { bodies, mock } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] }],
    ])
    let executed = 0
    const tool: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'web_search', description: 'Search.', parameters: {} } },
      matches: (name) => name.includes('search'),
      execute: async () => {
        executed += 1
        return { resultText: 'the lookup failed', failed: true }
      },
    }

    await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    })

    expect(executed).toBe(TOOL_FAILURE_STOP_LIMIT)
    expect(mock).toHaveBeenCalledTimes(TOOL_FAILURE_STOP_LIMIT + 1)
    const terminal = bodies[bodies.length - 1] as {
      messages: Array<{ role: string; content: string }>
      tool_choice?: unknown
    }
    expect(terminal.tool_choice).toBe('none')
    expect(terminal.messages.some(
      (message) => message.role === 'system' && message.content === TOOL_FAILURE_STOP_NOTE,
    )).toBe(true)
  })

  it('ends a run stuck on a tool name no executor claims', async () => {
    const { mock } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'make_coffee', arguments: '{}' } }] } }] }],
    ])
    const { tool, calls } = searchToolStub()

    await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    })

    expect(calls).toEqual([])
    expect(mock).toHaveBeenCalledTimes(TOOL_FAILURE_STOP_LIMIT + 1)
  })

  it('ends a run stuck on arguments that never parse', async () => {
    const { mock } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{not json' } }] } }] }],
    ])
    const { tool, calls } = searchToolStub()

    await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    })

    expect(calls).toEqual([])
    expect(mock).toHaveBeenCalledTimes(TOOL_FAILURE_STOP_LIMIT + 1)
  })

  it('answers every reported call when the guard trips inside one turn of parallel calls', async () => {
    const calls = Array.from({ length: TOOL_FAILURE_STOP_LIMIT + 2 }, (_, index) => ({
      index,
      id: `c${index}`,
      function: { name: 'web_search', arguments: '{"query":"q"}' },
    }))
    const { bodies } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: calls } }] }],
      [{ choices: [{ delta: { content: 'Best I have.' } }] }],
    ])
    let executed = 0
    const tool: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'web_search', description: 'Search.', parameters: {} } },
      matches: (name) => name.includes('search'),
      execute: async () => {
        executed += 1
        return { resultText: 'the lookup failed', failed: true }
      },
    }

    const text = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    })

    expect(text).toBe('Best I have.')
    expect(executed).toBe(TOOL_FAILURE_STOP_LIMIT)
    const second = bodies[1] as { messages: Array<{ role: string; tool_call_id?: string; content: string }> }
    const toolMessages = second.messages.filter((message) => message.role === 'tool')
    expect(toolMessages).toHaveLength(TOOL_FAILURE_STOP_LIMIT + 2)
    expect(toolMessages[toolMessages.length - 1]).toMatchObject({
      tool_call_id: `c${TOOL_FAILURE_STOP_LIMIT + 1}`,
      content: TOOL_FAILURE_STOP_NOTE,
    })
  })

  it('waits out a rate limit before the next request instead of retrying into it', async () => {
    vi.useFakeTimers()
    const { mock } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] }],
      [{ choices: [{ delta: { content: 'Done.' } }] }],
    ])
    const tool: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'web_search', description: 'Search.', parameters: {} } },
      matches: (name) => name.includes('search'),
      execute: async () => ({
        resultText: 'slow down',
        step: { kind: 'trouble', detail: 'q', title: 'Rate limited' },
        waitSeconds: 5,
      }),
    }

    const done = streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(mock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4000)
    expect(mock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(done).resolves.toBe('Done.')
    expect(mock).toHaveBeenCalledTimes(2)
  })

  it('cancel reaches an in-flight tool call, not just the stream', async () => {
    scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] }],
    ])
    const controller = new AbortController()
    let sawAbort = false
    let started!: () => void
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve
    })
    const tool: EidoExecutedTool = {
      declaration: { type: 'function', function: { name: 'web_search', description: 'Search.', parameters: {} } },
      matches: (name) => name.includes('search'),
      execute: (_args, signal) => {
        started()
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              sawAbort = true
              reject(new Error('canceled'))
            },
            { once: true },
          )
        })
      },
    }

    const done = streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      signal: controller.signal,
      eidoTools: toolSet(tool),
    })

    await startedPromise
    controller.abort()
    await expect(done).rejects.toThrow('canceled')
    expect(sawAbort).toBe(true)
  })

  it('answers a call for a tool that was never declared and keeps going, with no step', async () => {
    const { bodies } = scriptedFetch([
      [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'make_coffee', arguments: '{}' } }] } }] }],
      [{ choices: [{ delta: { content: 'Done.' } }] }],
    ])
    const { tool, calls } = searchToolStub()
    const steps: unknown[] = []

    const text = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
      onToolStep: (step) => steps.push(step),
    })

    expect(text).toBe('Done.')
    expect(calls).toEqual([])
    expect(steps).toEqual([])
    const second = bodies[1] as { messages: Array<Record<string, unknown>> }
    expect(second.messages[second.messages.length - 1]).toMatchObject({ role: 'tool', tool_call_id: 'c1' })
  })

  it('without an Eido-executed set, the request is the single provider-tools request it always was', async () => {
    const { bodies, mock } = scriptedFetch([
      [
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] },
        { choices: [{ delta: { content: 'Answer.' } }] },
      ],
    ])
    const steps: unknown[] = []

    const text = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      onToolStep: (step) => steps.push(step),
    })

    expect(text).toBe('Answer.')
    expect(mock).toHaveBeenCalledTimes(1)
    expect((bodies[0] as { tools: unknown }).tools).toEqual([
      { type: 'openrouter:web_search', parameters: { engine: 'auto' } },
      { type: 'openrouter:web_fetch', parameters: { engine: 'openrouter' } },
    ])
    expect(steps).toEqual([{ kind: 'search', detail: 'q' }])
  })

  it('reports a provider refusal during the tool loop without retrying the action', async () => {
    const { tool } = searchToolStub()
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"q"}' } }] } }] }])
      }
      return new Response(
        '{"error":{"code":402,"message":"Insufficient credits. Add more credits at https://openrouter.ai/settings/credits"}}',
        { status: 402 },
      )
    }))

    const failure = await streamCompletionWithAccess('Look.', {
      ...base,
      accessGrant: grant(),
      agentic: true,
      eidoTools: toolSet(tool),
    }).then(() => undefined, (error: unknown) => error)

    expect(calls).toBe(2)
    expect(failure).toBeInstanceOf(AiError)
    expect((failure as AiError).message).toMatch(/^http-402:/)
  })
})

describe('staying inside the model window', () => {
  const WINDOW = 40_000
  const THRESHOLD = WINDOW * 0.8
  const MODEL = 'test/window'

  afterEach(() => {
    vi.unstubAllGlobals()
    resetModelWindowsForTests()
  })

  const base = {
    provider: 'openrouter' as const,
    accessGrant: byokGrant('test-key', MODEL),
    model: MODEL,
    reasoningEffort: 'medium' as const,
    systemPrompt: '',
    onChunk: () => {},
  }

  type Frame = Record<string, unknown>

  function sseOf(payloads: Frame[]) {
    const encoder = new TextEncoder()
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const payload of payloads) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        },
      }),
      { status: 200 },
    )
  }

  const callTurn = (id: string, query: string): Frame[] => [
    { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name: 'web_search', arguments: JSON.stringify({ query }) } }] } }] },
  ]
  const answerTurn = (text: string): Frame[] => [{ choices: [{ delta: { content: text } }] }]

  type Sent = { body: Record<string, unknown>; messages: ChatMessage[]; isSummariser: boolean }

  function scripted(script: Array<Frame[] | Response>) {
    const sent: Sent[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) => {
      const body = JSON.parse(String(request?.body)) as Record<string, unknown>
      const messages = body.messages as ChatMessage[]
      sent.push({
        body,
        messages,
        isSummariser: !body.tools && String((messages[0] as { content?: string }).content ?? '')
          === COMPACTION_SYSTEM_PROMPT,
      })
      const entry = script[Math.min(sent.length - 1, script.length - 1)]
      return entry instanceof Response ? entry : sseOf(entry)
    }))
    return sent
  }

  function bigTool(chars: number) {
    const tool: EidoExecutedTool = {
      declaration: {
        type: 'function',
        function: { name: 'web_search', description: 'Search.', parameters: { type: 'object' } },
      },
      matches: (name) => name.includes('search'),
      execute: async (args) => ({
        resultText: `result for ${String(args.query)} `.padEnd(chars, 'x'),
        step: { kind: 'search', detail: String(args.query) },
      }),
    }
    return { tools: [tool], promptReserveTokens: 0, brief: '' } satisfies EidoToolSet
  }

  function pairingBreaks(messages: readonly ChatMessage[]): string[] {
    const problems: string[] = []
    const offered = new Set<string>()
    const answered = new Set<string>()
    for (const message of messages) {
      if (message.role === 'assistant') for (const call of message.tool_calls ?? []) offered.add(call.id)
      if (message.role === 'tool') {
        if (!offered.has(message.tool_call_id)) problems.push(`orphan ${message.tool_call_id}`)
        answered.add(message.tool_call_id)
      }
    }
    for (const id of offered) if (!answered.has(id)) problems.push(`unanswered ${id}`)
    return problems
  }

  it('compacts before the request that would pass the threshold, and keeps it valid', async () => {
    recordModelWindow(MODEL, WINDOW)
    const steps: RunToolStep[] = []
    const sent = scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      callTurn('c3', 'three'),
      answerTurn('The handoff note.'),
      answerTurn('Final answer.'),
    ])

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(60_000),
      onToolStep: (step) => steps.push(step),
    })

    expect(text).toBe('Final answer.')
    const summarisers = sent.filter((entry) => entry.isSummariser)
    expect(summarisers).toHaveLength(1)
    expect(sent.indexOf(summarisers[0])).toBe(3)

    const resumed = sent[4]
    expect(resumed.isSummariser).toBe(false)
    expect(pairingBreaks(resumed.messages)).toEqual([])
    expect(estimateConversationTokens(resumed.messages)).toBeLessThan(THRESHOLD)
    expect(resumed.messages.some((m) => m.role === 'user' && m.content === 'Investigate.')).toBe(true)
    expect(
      resumed.messages.some((m) => m.role === 'user' && String(m.content).includes('The handoff note.')),
    ).toBe(true)
  })

  it('recovers from a refusal Eido did not predict, then stops rather than looping', async () => {
    let mainRequests = 0
    let summariserRequests = 0
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) => {
      const body = JSON.parse(String(request?.body)) as Record<string, unknown>
      const messages = body.messages as ChatMessage[]
      const isSummariser = !body.tools
        && String((messages[0] as { content?: string }).content ?? '') === COMPACTION_SYSTEM_PROMPT
      if (isSummariser) {
        summariserRequests += 1
        return sseOf(answerTurn('The handoff note.'))
      }
      mainRequests += 1
      if (mainRequests <= 3) return sseOf(callTurn(`c${mainRequests}`, `query ${mainRequests}`))
      return new Response(
        JSON.stringify({ error: { message: 'maximum context length is 40000 tokens.' } }),
        { status: 400 },
      )
    }))

    await expect(
      streamCompletionWithAccess('Investigate.', { ...base, agentic: true, eidoTools: bigTool(40_000) }),
    ).rejects.toThrow()

    expect(mainRequests).toBe(5)
    expect(summariserRequests).toBe(1)
  })

  it('shows the compaction in the trail, with the note behind it', async () => {
    recordModelWindow(MODEL, WINDOW)
    const steps: RunToolStep[] = []
    scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      callTurn('c3', 'three'),
      answerTurn('What we established so far.'),
      answerTurn('Final answer.'),
    ])

    await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(60_000),
      onToolStep: (step) => steps.push(step),
    })

    const compactions = steps.filter((step) => step.kind === 'compaction')
    expect(compactions).toHaveLength(1)
    expect(compactions[0].detail).toBe('What we established so far.')
    expect(steps.filter((step) => step.kind === 'search')).toHaveLength(3)
    expect(steps.indexOf(compactions[0])).toBeGreaterThan(steps.findIndex((s) => s.kind === 'search'))
  })

  it('leaves a short run alone', async () => {
    recordModelWindow(MODEL, WINDOW)
    const sent = scripted([callTurn('c1', 'one'), answerTurn('Done.')])

    await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(400),
    })

    expect(sent.some((entry) => entry.isSummariser)).toBe(false)
  })

  it('believes the provider about what it just spent, not only its own estimate', async () => {
    recordModelWindow(MODEL, WINDOW)
    const sent = scripted([
      [
        ...callTurn('c1', 'one'),
        { usage: { prompt_tokens: 25_000, completion_tokens: 100 } },
      ],
      answerTurn('The note.'),
      answerTurn('Final answer.'),
    ])

    await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(40_000),
    })

    expect(sent[1].isSummariser).toBe(true)
  })

  it('carries one note through a second compaction rather than stacking two', async () => {
    recordModelWindow(MODEL, WINDOW)
    const sent = scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      callTurn('c3', 'three'),
      answerTurn('First note.'),
      callTurn('c4', 'four'),
      callTurn('c5', 'five'),
      callTurn('c6', 'six'),
      answerTurn('Second note.'),
      answerTurn('Final answer.'),
    ])

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(60_000),
    })

    expect(text).toBe('Final answer.')
    const summarisers = sent.filter((entry) => entry.isSummariser)
    expect(summarisers).toHaveLength(2)
    const material = String(summarisers[1].messages[1].content)
    expect(material).toContain('First note.')
    expect(material.split('First note.')).toHaveLength(2)
    expect(material).not.toContain(COMPACTION_HANDOFF_PREAMBLE)

    const resumed = sent[sent.length - 1]
    const notes = resumed.messages.filter(
      (m) => m.role === 'user' && String(m.content).includes('handoff note'),
    )
    expect(notes).toHaveLength(1)
    expect(String(notes[0].content)).toContain('Second note.')
    expect(String(notes[0].content)).not.toContain('First note.')
  })

  it('stops asking for tools, truthfully, when the note did not make room', async () => {
    recordModelWindow(MODEL, WINDOW)
    const sent = scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      callTurn('c3', 'three'),
      answerTurn('note '.repeat(40_000)),
      answerTurn('Answered with what I had.'),
    ])

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(60_000),
    })

    expect(text).toBe('Answered with what I had.')
    const resumed = sent[4]
    expect(resumed.body.tool_choice).toBe('none')
    const notes = resumed.messages.filter((m) => m.role === 'system').map((m) => String(m.content))
    expect(notes).toContain(CONTEXT_EXHAUSTED_NOTE)
    expect(notes).not.toContain(TOOL_FAILURE_STOP_NOTE)
  })

  it('carries on with the history it had when the summariser fails', async () => {
    recordModelWindow(MODEL, WINDOW)
    const sent = scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      callTurn('c3', 'three'),
      new Response('upstream exploded', { status: 500 }),
      answerTurn('Answered anyway.'),
    ])

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(60_000),
    })

    expect(text).toBe('Answered anyway.')
    expect(sent[4].messages.filter((m) => m.role === 'tool')).toHaveLength(3)
  })

  it('recovers from a refusal it did not predict by compacting and sending again', async () => {
    const sent = scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      new Response(
        JSON.stringify({ error: { message: "This model's maximum context length is 40000 tokens." } }),
        { status: 400 },
      ),
      answerTurn('The note.'),
      answerTurn('Final answer.'),
    ])

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(60_000),
    })

    expect(text).toBe('Final answer.')
    expect(sent[3].isSummariser).toBe(true)
    expect(contextWindowFor(MODEL)).toBe(40_000)
  })

  it('fails the run when a second refusal follows the retry', async () => {
    const refusal = () =>
      new Response(JSON.stringify({ error: { message: 'maximum context length exceeded' } }), { status: 400 })
    scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      refusal(),
      answerTurn('The note.'),
      refusal(),
    ])

    await expect(
      streamCompletionWithAccess('Investigate.', { ...base, agentic: true, eidoTools: bigTool(40_000) }),
    ).rejects.toThrow(/http-400/)
  })

  it('does not retry a refusal that has nothing to do with length', async () => {
    const sent = scripted([
      callTurn('c1', 'one'),
      new Response(JSON.stringify({ error: { message: 'that model is not available to you' } }), { status: 400 }),
    ])

    await expect(
      streamCompletionWithAccess('Investigate.', { ...base, agentic: true, eidoTools: bigTool(40_000) }),
    ).rejects.toThrow(/http-400/)
    expect(sent.some((entry) => entry.isSummariser)).toBe(false)
  })

  it('does not lose a turn from the count when the provider reports no usage', async () => {
    recordModelWindow(MODEL, WINDOW)
    const sent = scripted([
      [...callTurn('c1', 'one'), { usage: { prompt_tokens: 5_000, completion_tokens: 100 } }],
      callTurn('c2', 'two'),
      callTurn('c3', 'three'),
      answerTurn('The note.'),
      answerTurn('Final answer.'),
    ])

    await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(40_000),
    })

    expect(sent[3].isSummariser).toBe(true)
  })

  it('keeps its tools when the summariser fails, and claims no room it has not proved', async () => {
    recordModelWindow(MODEL, WINDOW)
    const sent = scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      callTurn('c3', 'three'),
      new Response('upstream exploded', { status: 500 }),
      answerTurn('Answered anyway.'),
    ])

    await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(60_000),
    })

    const resumed = sent[4]
    expect(resumed.body.tools).toBeTruthy()
    expect(resumed.body.tool_choice).toBeUndefined()
    expect(resumed.messages.map((m) => String(m.content))).not.toContain(CONTEXT_EXHAUSTED_NOTE)
  })

  it('stops asking a summariser that keeps failing, without taking the tools away', async () => {
    recordModelWindow(MODEL, WINDOW)
    const broken = () => new Response('upstream exploded', { status: 500 })
    const sent = scripted([
      callTurn('c1', 'one'),
      callTurn('c2', 'two'),
      callTurn('c3', 'three'),
      broken(),
      callTurn('c4', 'four'),
      broken(),
      callTurn('c5', 'five'),
      answerTurn('Answered anyway.'),
    ])

    const text = await streamCompletionWithAccess('Investigate.', {
      ...base,
      agentic: true,
      eidoTools: bigTool(60_000),
    })

    expect(text).toBe('Answered anyway.')
    expect(sent.filter((entry) => entry.isSummariser)).toHaveLength(COMPACTION_FAILURE_LIMIT)
    expect(sent[sent.length - 1].body.tools).toBeTruthy()
  })

  it('does not pay for a retry of a request that cannot have changed', async () => {
    const sent = scripted([
      new Response(
        JSON.stringify({ error: { message: 'prompt is too long: 210000 tokens' } }),
        { status: 400 },
      ),
    ])

    await expect(
      streamCompletionWithAccess('An enormous compiled instruction.', {
        ...base,
        agentic: true,
        eidoTools: bigTool(60_000),
      }),
    ).rejects.toThrow(/http-400/)
    expect(sent).toHaveLength(1)
  })
})

describe('reading a provider refusal', () => {
  it('takes the limit, not the count that broke it', () => {
    expect(
      contextOverflowLimit(
        400,
        "This model's maximum context length is 128000 tokens. However, your messages resulted in 143021 tokens.",
      ),
    ).toBe(128_000)
  })

  it('discards a number the body cap clipped in half', () => {
    expect(contextOverflowLimit(400, 'maximum context length is 1280')).toBeNull()
  })

  it('is an overflow with no usable number when the message states none', () => {
    expect(contextOverflowLimit(400, 'context length exceeded')).toBeNull()
  })

  it('does not read a completion ceiling as a context window', () => {
    expect(
      contextOverflowLimit(
        400,
        'max_tokens: 200000 > 32768, which is the maximum allowed number of output tokens for '
          + 'claude-sonnet-4. Please reduce the length of the messages or completion.',
      ),
    ).toBeUndefined()
  })

  it('reads the stated limit, not the smallest number in the breakdown', () => {
    expect(
      contextOverflowLimit(
        400,
        "This model's maximum context length is 128000 tokens. However, you requested 132000 "
          + 'tokens (116000 in the messages, 16000 in the completion). Please reduce the length '
          + 'of the messages or completion.',
      ),
    ).toBe(128_000)
  })

  it('reads a limit that the provider states inside brackets', () => {
    expect(
      contextOverflowLimit(
        400,
        'The input token count (1050000) exceeds the maximum number of tokens allowed (1000000).',
      ),
    ).toBe(1_000_000)
  })

  it('still takes the smaller number when nothing says which is the limit', () => {
    expect(contextOverflowLimit(400, 'context length exceeded: 143021 against 128000.')).toBe(
      128_000,
    )
  })

  it('leaves every unrelated failure alone', () => {
    expect(contextOverflowLimit(400, 'that model is not available to you')).toBeUndefined()
    expect(contextOverflowLimit(429, 'context length exceeded')).toBeUndefined()
    expect(contextOverflowLimit(500, 'context length exceeded')).toBeUndefined()
  })

  it('trusts the one status that cannot mean anything else', () => {
    expect(contextOverflowLimit(413, '<html><body>Payload Too Large</body></html>')).toBeNull()
  })
})

describe('what the provider says a request really cost', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetTokenCalibrationForTests()
  })

  function responseWithUsage(promptTokens: number, cachedTokens = 0) {
    const encoder = new TextEncoder()
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const payload of [
            { choices: [{ delta: { content: 'Done' } }] },
            {
              usage: {
                prompt_tokens: promptTokens,
                completion_tokens: 40,
                prompt_tokens_details: { cached_tokens: cachedTokens },
              },
            },
          ]) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        },
      }),
      { status: 200 },
    )
  }

  it('corrects later estimates for this model by what it was just charged', async () => {
    resetTokenCalibrationForTests()
    const instruction = 'word '.repeat(8_000)
    const estimated = estimateConversationTokens([{ role: 'user', content: instruction }])
    vi.stubGlobal('fetch', vi.fn(async () => responseWithUsage(Math.round(estimated * 1.3))))

    await streamCompletionWithAccess(instruction, {
      accessGrant: byokGrant('test-key', 'heavy/tokenizer'),
      provider: 'openrouter',
      model: 'heavy/tokenizer',
      reasoningEffort: 'medium',
      systemPrompt: '',
      onChunk: () => {},
    })

    expect(calibratedTokens('heavy/tokenizer', 10_000)).toBeGreaterThan(12_000)
    expect(calibratedTokens('heavy/tokenizer', 10_000)).toBeLessThan(14_000)
  })

  it('learns nothing from a request carrying a picture', async () => {
    resetTokenCalibrationForTests()
    const instruction = 'word '.repeat(8_000)
    const estimated = estimateConversationTokens([{ role: 'user', content: instruction }])
    vi.stubGlobal('fetch', vi.fn(async () => responseWithUsage(Math.round(estimated * 1.6))))

    await streamCompletionWithAccess(instruction, {
      accessGrant: byokGrant('test-key', 'seen/with-a-picture'),
      provider: 'openrouter',
      model: 'seen/with-a-picture',
      reasoningEffort: 'medium',
      systemPrompt: '',
      assets: [{ kind: 'image', name: 'chart.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }],
      onChunk: () => {},
    })

    expect(calibratedTokens('seen/with-a-picture', 10_000)).toBe(10_000)
  })

  it('learns nothing from a request that declares tools', async () => {
    resetTokenCalibrationForTests()
    const instruction = 'word '.repeat(8_000)
    const estimated = estimateConversationTokens([{ role: 'user', content: instruction }])
    vi.stubGlobal('fetch', vi.fn(async () => responseWithUsage(Math.round(estimated * 1.6))))

    await streamCompletionWithAccess(instruction, {
      accessGrant: byokGrant('test-key', 'seen/with-tools'),
      provider: 'openrouter',
      model: 'seen/with-tools',
      reasoningEffort: 'medium',
      systemPrompt: '',
      agentic: true,
      onChunk: () => {},
    })

    expect(calibratedTokens('seen/with-tools', 10_000)).toBe(10_000)
  })

  it('learns nothing when the provider served part of the prompt from its cache', async () => {
    resetTokenCalibrationForTests()
    const instruction = 'word '.repeat(8_000)
    const estimated = estimateConversationTokens([{ role: 'user', content: instruction }])
    vi.stubGlobal('fetch', vi.fn(async () => responseWithUsage(Math.round(estimated * 0.6), 4_000)))

    await streamCompletionWithAccess(instruction, {
      accessGrant: byokGrant('test-key', 'seen/with-a-cache'),
      provider: 'openrouter',
      model: 'seen/with-a-cache',
      reasoningEffort: 'medium',
      systemPrompt: '',
      onChunk: () => {},
    })

    expect(calibratedTokens('seen/with-a-cache', 10_000)).toBe(10_000)
  })

  it('leaves the estimate alone for a model it has never been told about', async () => {
    resetTokenCalibrationForTests()
    expect(calibratedTokens('never/seen', 10_000)).toBe(10_000)
  })
})
