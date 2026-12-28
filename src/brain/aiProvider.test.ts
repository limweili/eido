import { afterEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import { localProviderCompletions } from './aiProvider'
import { getCliWork } from './cliWork'
import { plainError } from './runLifecycle'
import { compactionModelForSettings } from './contextCompaction'
import { EIDO_SYSTEM_PROMPT } from '../shared/openRouterProtocol'

describe('AI provider routing', () => {
  it('honours a device pause at admission and again before launching a later turn', async () => {
    const run = vi.fn()
    vi.stubGlobal('window', { eidoAiHarness: { run } })
    const original = useGraph.getState().settings
    const options = { provider: 'codex' as const, model: 'default', reasoningEffort: 'medium' as const, systemPrompt: '', onChunk: vi.fn() }
    const beforePause = localProviderCompletions({}).codex!
    try {
      useGraph.getState().setHarnessPaused('codex', true)
      useGraph.getState().setHarnessCommand('codex', 'codex')
      const whilePaused = localProviderCompletions(useGraph.getState().settings).codex!
      await expect(beforePause('Next step', options)).rejects.toThrow('harness-paused')
      useGraph.getState().setHarnessPaused('codex', false)
      await expect(whilePaused('Task', options)).rejects.toThrow('harness-paused')
      expect(run).not.toHaveBeenCalled()
    } finally {
      useGraph.setState({ settings: original })
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps simultaneous local grants bound to their original commands', async () => {
    const run = vi.fn(async (_request: unknown) => ({ ok: true as const, text: 'answer' }))
    vi.stubGlobal('window', { eidoAiHarness: { run, cancel: vi.fn() } })
    const settings = {
      provider: 'codex' as const,
      harnesses: { codex: { command: '/my/codex' }, 'claude-code': { command: '/my/claude' } },
    }
    const completions = localProviderCompletions(settings)
    settings.harnesses.codex.command = '/different/codex'
    useGraph.setState({ settings: { ...useGraph.getState().settings, provider: 'openrouter' } })
    const options = { model: 'default', reasoningEffort: 'medium' as const, systemPrompt: '', onChunk: vi.fn() }
    await Promise.all([
      completions.codex!('First task', { ...options, provider: 'codex' }),
      completions['claude-code']!('Second task', { ...options, provider: 'claude-code' }),
    ])
    expect(run.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({ harness: 'codex', command: '/my/codex' }),
      expect.objectContaining({ harness: 'claude-code', command: '/my/claude' }),
    ])
  })

  it('sends visible continuation state separately from the full fresh prompt', async () => {
    const run = vi.fn(async (_request: unknown) => ({ ok: true as const, text: 'answer' }))
    vi.stubGlobal('window', { eidoAiHarness: { run, cancel: vi.fn() } })
    const completion = localProviderCompletions({}).codex!
    await completion('Frozen context and visible discussion', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: 'Be concise', onChunk: vi.fn(),
      conversation: { key: 'version-1', history: [{ role: 'assistant', text: 'First answer' }], message: 'Why?' },
    })
    expect(run.mock.calls[0]![0]).toEqual(expect.objectContaining({
      prompt: expect.stringContaining('Frozen context and visible discussion'),
      conversation: expect.objectContaining({ key: 'version-1', message: 'Why?', context: expect.stringContaining('Be concise') }),
    }))
  })

  it('keeps slash-prefixed prose as text and dispatches only installed skills', async () => {
    const run = vi.fn(async (_request: unknown) => ({ ok: true as const, text: 'answer' }))
    vi.stubGlobal('window', {
      eidoAiHarness: { run, cancel: vi.fn() },
      eidoWorkspaces: { skills: async () => [{ name: 'check' }] },
    })
    const completion = localProviderCompletions({}).codex!
    const send = (task: string) => completion(task, {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '', onChunk: vi.fn(),
      cli: { task, workKey: 'result' },
    })
    await send('/tmp is full, why?')
    expect(run.mock.calls[0]![0]).not.toHaveProperty('skill')
    await send('/check the report')
    expect(run.mock.calls[1]![0]).toMatchObject({ skill: { name: 'check', args: 'the report' } })
    await expect(send('/unknown')).rejects.toThrow('unknown-skill')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('pairs the Board identity and folder grant, including folderless interactive requests', async () => {
    const workspaceId = '11111111-aaaa-4bbb-8ccc-000000000001'
    const run = vi.fn(async (_request: unknown) => ({ ok: true as const, text: 'answer' }))
    const describe = vi.fn(async () => ({ name: 'Posters' }))
    vi.stubGlobal('window', { eidoAiHarness: { run }, eidoWorkspaces: { describe } })
    const completion = localProviderCompletions({}).codex!
    const send = (ideaId?: string, workspaceId?: string) => completion('Draft', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '', onChunk: vi.fn(),
      cli: { workKey: 'turn', task: 'Draft', ideaId, workspaceId },
    })
    await expect(send(undefined, workspaceId)).rejects.toThrow('workspace-unavailable')
    expect(describe).not.toHaveBeenCalled()
    await send('board-one', workspaceId)
    await send('board-two')
    expect(run.mock.calls[0][0]).toMatchObject({ ideaId: 'board-one', workspaceId })
    expect(run.mock.calls[1][0]).toMatchObject({ ideaId: 'board-two' })
    expect(run.mock.calls[1][0]).not.toHaveProperty('workspaceId')
    describe.mockRejectedValueOnce(new Error('Missing folder'))
    await expect(send('board-one', workspaceId)).rejects.toThrow('workspace-unavailable')
    expect(run).toHaveBeenCalledTimes(2)
    const assertWorkspace = vi.fn(async () => {})
    describe.mockClear()
    await completion('Draft', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '', onChunk: vi.fn(),
      cli: { workKey: 'turn', task: 'Draft', ideaId: 'board-one', workspaceId, assertWorkspace },
    })
    expect(assertWorkspace).toHaveBeenCalledOnce()
    expect(describe).not.toHaveBeenCalled()
  })

  it.each([['canceled', 'stopped'], ['still-running', 'still-running']] as const)('shows after Stop what really happened to the tool (%s)', async (error, status) => {
    const stop = new AbortController()
    let answer!: (result: { ok: false; error: typeof error }) => void
    const cancel = vi.fn(async () => answer({ ok: false, error }))
    vi.stubGlobal('window', { eidoAiHarness: { cancel, run: () => new Promise((resolve) => { answer = resolve }) } })
    const running = localProviderCompletions({}).codex!('Draft', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '', onChunk: vi.fn(), signal: stop.signal,
      cli: { workKey: `stop-${error}`, task: 'Draft', ideaId: 'board-one' },
    })
    await vi.waitFor(() => expect(answer).toBeDefined())
    stop.abort()
    await expect(running).rejects.toThrow(error)
    expect(cancel).toHaveBeenCalledOnce()
    expect(getCliWork(`stop-${error}`)?.status).toBe(status)
    if (error === 'still-running') expect(plainError(await running.catch((cause: unknown) => cause))).toBe('errHarnessStillRunning')
  })

  it.each([[{}, 'done'], [{ stillRunning: true }, 'still-running']] as const)('shows whether the tool of a finished answer has ended (%o)', async (tool, status) => {
    vi.stubGlobal('window', { eidoAiHarness: { run: async () => ({ ok: true, text: 'done', ...tool }) } })
    await expect(localProviderCompletions({}).codex!('Draft', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '', onChunk: vi.fn(),
      cli: { workKey: `finished-${status}`, task: 'Draft', ideaId: 'board-one' },
    })).resolves.toBe('done')
    expect(getCliWork(`finished-${status}`)?.status).toBe(status)
  })

  it('never retries an unavailable Board folder as a folderless session', async () => {
    const run = vi.fn(async () => ({ ok: false, error: 'workspace-unavailable' }))
    const recover = vi.fn()
    vi.stubGlobal('window', { eidoAiHarness: { run } })
    const completion = localProviderCompletions({}).codex!
    await expect(completion('Draft', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '', onChunk: vi.fn(),
      conversation: { key: 'v1', message: 'Draft', checkpoint: '0'.repeat(64), history: [] },
      cli: { workKey: 'turn', ideaId: 'board', task: 'Draft', recover },
    })).rejects.toThrow('workspace-unavailable')
    expect(run).toHaveBeenCalledTimes(1)
    expect(recover).not.toHaveBeenCalled()
  })

  it('checks Board scope again after looking up a skill and supplies the arguments only once', async () => {
    const run = vi.fn(async (_request: { prompt: string }) => ({ ok: true as const, text: 'ok' }))
    const skills = vi.fn(async () => [{ name: 'draft' }])
    const assertWorkspace = vi.fn(async () => {
      expect(skills).toHaveBeenCalled()
    })
    vi.stubGlobal('window', { eidoAiHarness: { run }, eidoWorkspaces: { skills } })
    const completion = localProviderCompletions({}).codex!
    const send = () => completion('## CONVERSATION\nYou: Earlier\n\n## MODS\n\n### TONE\n- WARMTH.\n\n## TASK\n/draft poster', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '', onChunk: vi.fn(),
      cli: { workKey: 'one', task: '/draft poster', assertWorkspace },
    })
    assertWorkspace.mockRejectedValueOnce(new Error('Board changed'))
    await expect(send()).rejects.toThrow('Board changed')
    expect(run).not.toHaveBeenCalled()
    await expect(send()).resolves.toBe('ok')
    expect(run.mock.calls[0][0]).toMatchObject({ skill: { name: 'draft', args: 'poster' } })
    expect(run.mock.calls[0][0].prompt).not.toContain('/draft poster')
    expect(run.mock.calls[0][0].prompt).toContain('- WARMTH.\n\n## TASK\n')
  })

  it('gives a CLI a summary request on its own', async () => {
    const run = vi.fn(async (_request: { prompt: string }) => ({ ok: true as const, text: 'ok' }))
    vi.stubGlobal('window', { eidoAiHarness: { run } })
    await localProviderCompletions({}).codex!('Shorten these Cards', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', onChunk: vi.fn(), systemPrompt: '', purpose: 'summary',
    })
    expect(run.mock.calls[0]![0].prompt).toBe('Shorten these Cards')
  })

  it('gives a CLI the Eido prompt, room rules and guidance in that order, before the message', async () => {
    const run = vi.fn(async (_request: { prompt: string }) => ({ ok: true as const, text: 'ok' }))
    vi.stubGlobal('window', { eidoAiHarness: { run } })
    await localProviderCompletions({}).codex!('## TASK\nShip', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', onChunk: vi.fn(),
      systemPrompt: 'Be warm.', roomRules: 'You are @Codex.', variationNote: 'Try another angle.',
    })
    const { prompt } = run.mock.calls[0]![0]
    const at = [EIDO_SYSTEM_PROMPT, 'You are @Codex.', "The user's standing guidance:\nBe warm.", 'Try another angle.', '## TASK\nShip']
      .map((part) => prompt.indexOf(part))
    expect(at[0]).toBe(0)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(at).not.toContain(-1)
  })

  it('uses a configured local harness without requiring an API key', async () => {
    const run = vi.fn(async (_request: unknown, onChunk: (text: string) => void) => {
      onChunk('hello')
      return { ok: true as const, text: 'hello world' }
    })
    const cancel = vi.fn(async () => undefined)
    vi.stubGlobal('window', { eidoAiHarness: { run, cancel } })
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        apiKey: '',
        provider: 'claude-code',
        harnesses: {
          'claude-code': { command: 'claude' },
          codex: { command: 'codex' },
          antigravity: { command: 'agy' },
        },
      },
    })

    const streamCompletion = localProviderCompletions(useGraph.getState().settings)['claude-code']!
    const chunks: string[] = []
    await expect(streamCompletion('Task', {
      provider: 'claude-code', model: 'sonnet',
      reasoningEffort: 'medium',
      systemPrompt: '',
      onChunk: (chunk) => chunks.push(chunk),
    })).resolves.toBe('hello world')

    expect(chunks).toEqual(['hello'])
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ harness: 'claude-code', command: 'claude', model: 'sonnet' }),
      expect.any(Function),
      undefined,
      undefined,
      expect.any(Function),
    )
  })

  it('asserts nothing about tools when an Agentic Run reaches a local harness', async () => {
    const run = vi.fn(async (_request: unknown) => ({ ok: true as const, text: 'answer' }))
    vi.stubGlobal('window', { eidoAiHarness: { run, cancel: vi.fn(async () => undefined) } })
    useGraph.setState({
      settings: { ...useGraph.getState().settings, apiKey: '', provider: 'codex' },
    })

    const streamCompletion = localProviderCompletions(useGraph.getState().settings).codex!
    const options = {
      provider: 'codex' as const, model: 'default',
      reasoningEffort: 'medium' as const,
      systemPrompt: '',
      onChunk: () => undefined,
    }
    await streamCompletion('Task', options)
    await streamCompletion('Task', { ...options, agentic: true, onToolStep: () => undefined })

    const withoutIdentity = (request: unknown) => {
      const { requestId: _requestId, ...rest } = request as Record<string, unknown>
      return rest
    }
    const [plain, requested] = run.mock.calls.map(([request]) => withoutIdentity(request))
    expect(requested).toEqual(plain)
    expect(JSON.stringify(requested)).not.toMatch(/agentic|tool|search|web_fetch/i)
  })

  it('uses the selected model for context compaction on every provider', () => {
    expect(compactionModelForSettings({ provider: 'claude-code', model: 'sonnet' })).toBe('sonnet')
    expect(compactionModelForSettings({ provider: 'codex', model: 'default' })).toBe('default')
    expect(compactionModelForSettings({ provider: 'antigravity', model: 'pro' })).toBe('pro')
    expect(compactionModelForSettings({ provider: 'openrouter', model: 'openai/gpt-5.6' })).toBe('openai/gpt-5.6')
  })
})

describe('local provider availability', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reports a missing CLI bridge without changing saved commands', async () => {
    vi.stubGlobal('window', {})
    useGraph.setState({ settings: { ...useGraph.getState().settings, provider: 'claude-code', apiKey: '' } })
    const before = useGraph.getState().settings.harnesses
    const streamCompletion = localProviderCompletions(useGraph.getState().settings)['claude-code']!
    await expect(streamCompletion('Task', {
      provider: 'claude-code', model: 'sonnet', reasoningEffort: 'medium', systemPrompt: '', onChunk: () => undefined,
    })).rejects.toThrow('harness-unavailable')
    expect(useGraph.getState().settings.harnesses).toBe(before)
  })

  it('keeps OpenRouter on the user-key route', () => {
    expect(Object.keys(localProviderCompletions({}))).not.toContain('openrouter')
  })
})
