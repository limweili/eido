import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import type { Card } from '../graph/types'
import { runChain } from './fixtures/runChain'
import { runCard, runGroupCompression } from './runEngine'
import { ensureModelWindowsFresh } from './modelWindows'
import { planAgentRunAdmission } from './agentRunSession'
import { resolveAiAccess } from './aiAccess'
import { planAiExecution } from './executionPlan'
import { cardAiSettingsForBoard } from './cardAiSettings'
import { compactionFingerprint, validCachedSummaries } from './contextCompaction'
import { DEFAULT_LOCAL_HARNESS_SETTINGS } from './aiProviderTypes'
import type { AiHarnessRunRequest } from '../../electron/aiHarnessBridgeContract'

vi.mock('./modelWindows', async (original) => ({ ...await original<typeof import('./modelWindows')>(), ensureModelWindowsFresh: vi.fn() }))

function ask(id: string, provider: 'openrouter' | 'codex' | 'claude-code' | 'antigravity', model = 'default'): Card {
  return { id, kind: 'askAi', model, meta: { aiProvider: provider }, blocks: [{ id: `${id}-text`, text: `Answer ${id}` }], position: { x: 0, y: 0 } }
}
function remoteAnswer(text: string): Response {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`))
    controller.close()
  } }))
}


beforeEach(() => {
  vi.mocked(ensureModelWindowsFresh).mockClear()
  useGraph.setState({
    cards: [], connections: [], outputs: [], runs: [], compactionSummaries: [],
    selection: null, selectedCardIds: [], undoStack: [], redoStack: [],
    saveState: 'saved', hydrated: false, currentIdeaId: null, linkupKeyPresent: false,
    settings: { apiKey: 'synthetic-key', provider: 'openrouter', model: 'remote/model', models: ['remote/model'], reasoningEffort: 'medium' },
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('independent Ask providers', () => {
  it('streams all three CLI subscriptions and OpenRouter concurrently into their own Result versions', async () => {
    const pending: Array<() => void> = []
    const local = vi.fn((request: AiHarnessRunRequest, onChunk: (text: string) => void) => new Promise((resolve) => {
      onChunk(`${request.harness}: `)
      pending.push(() => { onChunk('done'); resolve({ ok: true, text: `${request.harness}: done` }) })
    }))
    vi.stubGlobal('window', { eidoAiHarness: { run: local, cancel: vi.fn() } })
    const remote = vi.fn(async () => remoteAnswer('OpenRouter done'))
    vi.stubGlobal('fetch', remote)
    useGraph.setState({ cards: [ask('codex', 'codex'), ask('claude', 'claude-code'), ask('agy', 'antigravity'), ask('remote', 'openrouter', 'remote/model')] })
    const codex = runCard('codex')
    const claude = runCard('claude')
    const agy = runCard('agy')
    const openrouter = runCard('remote')
    await vi.waitFor(() => expect(local).toHaveBeenCalledTimes(3))
    expect(useGraph.getState().runs.filter((run) => run.status === 'running')).toHaveLength(3)
    expect(useGraph.getState().outputs.flatMap((output) => output.versions.map((version) => version.text)))
      .toEqual(expect.arrayContaining(['codex: ', 'claude-code: ', 'antigravity: ', 'OpenRouter done']))
    useGraph.setState({ settings: { ...useGraph.getState().settings, provider: 'antigravity', harnesses: { ...DEFAULT_LOCAL_HARNESS_SETTINGS, codex: { command: 'different-command' } } } })
    for (const finish of pending) finish()
    const outcomes = await Promise.all([codex, claude, agy, openrouter])
    expect(outcomes.every((outcome) => outcome.ok && outcome.status === 'done')).toBe(true)
    expect(useGraph.getState().runs.map((run) => [run.askAiCardId, run.provider ?? 'openrouter']))
      .toEqual(expect.arrayContaining([['codex', 'codex'], ['claude', 'claude-code'], ['agy', 'antigravity'], ['remote', 'openrouter']]))
    expect(remote).toHaveBeenCalledOnce()
    expect(ensureModelWindowsFresh).toHaveBeenCalledOnce()
  })

  it('runs a mixed-provider dependency chain with each result feeding only its next Ask', async () => {
    const local = vi.fn(async (_request: AiHarnessRunRequest, onChunk: (text: string) => void) => {
      onChunk('Local source answer')
      return { ok: true, text: 'Local source answer' }
    })
    vi.stubGlobal('window', { eidoAiHarness: { run: local, cancel: vi.fn() } })
    const remote = vi.fn(async (_url: unknown, init: RequestInit) => {
      expect(String(init.body)).toContain('Local source answer')
      return remoteAnswer('Remote synthesis')
    })
    vi.stubGlobal('fetch', remote)
    useGraph.setState({ cards: [ask('first', 'codex'), ask('second', 'openrouter', 'remote/model')] })
    useGraph.getState().addConnection('first', 'second')
    await expect(runChain('second')).resolves.toMatchObject({ ok: true, status: 'done' })
    expect(local).toHaveBeenCalledOnce()
    expect(remote).toHaveBeenCalledOnce()
  })

  it('keeps only the final native assistant message on Ask and Group results', async () => {
    const local = vi.fn(async (_request: AiHarnessRunRequest, onChunk: (text: string) => void, onReset?: () => void) => {
      onChunk('I will investigate this first.')
      onReset?.()
      onChunk('Final answer')
      return { ok: true, text: 'Final answer' }
    })
    vi.stubGlobal('window', { eidoAiHarness: { run: local, cancel: vi.fn() } })
    useGraph.setState({ cards: [
      ask('question', 'claude-code'),
      { ...ask('group', 'claude-code'), kind: 'group' },
      { id: 'note', kind: 'note', groupId: 'group', blocks: [{ id: 'note-text', text: 'Useful context' }], position: { x: 0, y: 0 } },
    ] })
    await expect(runCard('question')).resolves.toMatchObject({ ok: true, status: 'done' })
    await expect(runGroupCompression('group')).resolves.toMatchObject({ ok: true, status: 'done' })
    expect(useGraph.getState().outputs.flatMap((output) => output.versions.map((version) => version.text)))
      .toEqual(['Final answer', 'Final answer'])
    expect(useGraph.getState().runs.every((run) => !run.toolSteps?.length)).toBe(true)
  })

  it('requires a remote key for a mixed plan and keeps delegated runs limited to bounded OpenRouter work', () => {
    useGraph.setState({ cards: [ask('local', 'codex'), ask('remote', 'openrouter', 'remote/model')] })
    const board = useGraph.getState().snapshot()
    const plan = planAiExecution(board, { kind: 'chain', targetAskAiCardId: 'remote', askAiCardIds: ['local', 'remote'] })!
    expect(resolveAiAccess({ source: 'in-app', byokCredential: '', requestedModel: 'default', providerModelIds: ['default', 'remote/model'], executionPlan: plan, localCompletions: {} })).toMatchObject({ ok: false, code: 'api-key-required' })
    expect(planAgentRunAdmission(board, 'local')).toEqual({ ok: false, code: 'invalid-target' })
  })

  it('resolves local model defaults and separates summary caches even when provider model names coincide', () => {
    const board = useGraph.getState().snapshot()
    expect(cardAiSettingsForBoard(board, { meta: { aiProvider: 'codex' } }).model).toBe('default')
    const input = 'A shared piece of context'
    board.compactionSummaries = [{ cardId: 'note', model: 'default', summary: 'Summary', createdAt: '2026-01-01T00:00:00Z', fingerprint: compactionFingerprint(input, 'default', '', 'codex') }]
    expect(validCachedSummaries(board, { note: input }, 'default', 'codex').get('note')).toBe('Summary')
    expect(validCachedSummaries(board, { note: input }, 'default', 'claude-code').size).toBe(0)
  })
})
