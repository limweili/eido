// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import { cliModelChoices, cliModelLabel, loadCliModels, useCliModels } from './cliModels'

const values = (rows: ReturnType<typeof cliModelChoices>) => rows.map(row => row.value)

describe('model names from an installed tool', () => {
  it('replaces the starter list, keeping the current and personally added names', () => {
    const live = [{ id: 'default', name: 'Default (recommended)' }, { id: 'gpt-next', name: 'GPT Next' }]
    expect(values(cliModelChoices('codex', 'default', ['default', 'gpt-5.6-sol', 'my/custom'], live))).toEqual(['default', 'gpt-next', 'my/custom'])
    expect(values(cliModelChoices('codex', 'gpt-5.6-sol', ['default'], live))).toEqual(['default', 'gpt-next', 'gpt-5.6-sol'])
  })

  it('names no fixed version until the tool answers', () => {
    expect(values(cliModelChoices('claude-code', 'default', [], []))).toEqual(['default', 'fable', 'opus', 'sonnet', 'haiku'])
    expect(values(cliModelChoices('codex', 'default', ['default'], []))).toEqual(['default'])
    expect(values(cliModelChoices('codex', 'default', ['default', 'gpt-5.6-sol', 'my/custom'], []))).toEqual(['default', 'gpt-5.6-sol', 'my/custom'])
    expect(values(cliModelChoices('antigravity', 'default', ['default'], []))).toEqual(['default'])
  })

  it('names a saved Antigravity model from its id and offers only saved levels until the tool answers', () => {
    expect(cliModelLabel('antigravity', 'gemini-4-carbon-low', {})).toBe('Gemini 4 Carbon')
    expect(cliModelLabel('antigravity', 'claude-opus-5-5-high', {})).toBe('Claude Opus 5.5')
    expect(cliModelChoices('antigravity', 'gemini-4-carbon-low', ['default', 'gemini-4-carbon-high'], [])).toEqual([
      { label: 'Default', value: 'default', variants: [] },
      { label: 'Gemini 4 Carbon', value: 'gemini-4-carbon-low', variants: ['gemini-4-carbon-low', 'gemini-4-carbon-high'] },
    ])
    expect(cliModelChoices('antigravity', 'default', ['default', 'gemini-3.1-pro-high'], [])[1])
      .toEqual({ label: 'Gemini 3.1 Pro', value: 'gemini-3.1-pro-high', variants: [] })
    expect(cliModelChoices('codex', 'gpt-x-high', [], [])[1]).toEqual({ label: 'GPT-X-High', value: 'gpt-x-high', variants: [] })
  })

  it('shows one Antigravity row per model and keeps its reasoning levels together', () => {
    const live = ['high', 'low', 'medium'].map(level => ({ id: 'gemini-x-' + level, name: `Gemini X (${level[0].toUpperCase()}${level.slice(1)})` }))
    expect(cliModelChoices('antigravity', 'gemini-x-high', [], live)[1]).toEqual({
      label: 'Gemini X', value: 'gemini-x-high', variants: ['gemini-x-low', 'gemini-x-medium', 'gemini-x-high'],
    })
    expect(cliModelChoices('antigravity', 'default', [], live)[1].value).toBe('gemini-x-medium')
    expect(cliModelLabel('antigravity', 'gemini-x-low', { antigravity: { models: live, readAt: 0 } })).toBe('Gemini X')
  })

  afterEach(() => { vi.useRealTimers(); vi.resetModules(); localStorage.clear(); delete (window as { eidoCliSetup?: unknown }).eidoCliSetup })

  it('asks a silent tool at most once a minute and drops the list for a custom command', async () => {
    vi.useFakeTimers()
    const models = vi.fn(async () => [] as { id: string; name: string }[])
    Object.assign(window, { eidoCliSetup: { models } })
    const shown = () => renderHook(() => useCliModels()).result.current.codex?.models
    await loadCliModels('codex')
    await loadCliModels('codex')
    expect(models).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(61_000)
    models.mockResolvedValue([{ id: 'gpt-live', name: 'GPT Live' }])
    await loadCliModels('codex')
    expect(shown()).toEqual([{ id: 'gpt-live', name: 'GPT Live' }])
    const settings = useGraph.getState().settings
    useGraph.setState({ settings: { ...settings, harnesses: { ...settings.harnesses, codex: { command: '/opt/other' } } } as never })
    await loadCliModels('codex')
    expect(shown()).toEqual([])
    expect(models).toHaveBeenCalledTimes(2)
    useGraph.setState({ settings })
  })

  const freshModule = async (models: unknown) => {
    Object.assign(window, { eidoCliSetup: { models } })
    vi.resetModules()
    const loaded = await import('./cliModels')
    return { load: loaded.loadCliModels, shown: () => renderHook(() => loaded.useCliModels()).result.current }
  }

  it('asks again a minute after a good answer, so an updated tool shows its new models', async () => {
    vi.useFakeTimers()
    const models = vi.fn(async () => [{ id: 'opus', name: 'Opus 5.5' }])
    const { load, shown } = await freshModule(models)
    await load('claude-code')
    models.mockResolvedValue([{ id: 'opus', name: 'Opus 5.6' }])
    await load('claude-code')
    expect(models).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(61_000)
    await load('claude-code')
    expect(shown()['claude-code']?.models).toEqual([{ id: 'opus', name: 'Opus 5.6' }])
  })

  it('asks at once after an update and ignores the answer of the old tool', async () => {
    const answers: ((list: { id: string; name: string }[]) => void)[] = []
    const { load, shown } = await freshModule(() => new Promise(resolve => { answers.push(resolve) }))
    const before = load('claude-code')
    const after = load('claude-code', true)
    expect(answers).toHaveLength(2)
    answers[1]!([{ id: 'opus', name: 'Opus 5.6' }])
    await after
    answers[0]!([{ id: 'opus', name: 'Opus 5.5' }])
    await before
    expect(shown()['claude-code']?.models).toEqual([{ id: 'opus', name: 'Opus 5.6' }])
  })

  it('drops an answer that arrives after the command became a custom one', async () => {
    let answer!: (list: { id: string; name: string }[]) => void
    const { load, shown } = await freshModule(() => new Promise(resolve => { answer = resolve }))
    const store = (await import('../graph/store')).useGraph
    const asked = load('codex')
    const settings = store.getState().settings
    store.setState({ settings: { ...settings, harnesses: { ...settings.harnesses, codex: { command: '/opt/other' } } } as never })
    await load('codex')
    expect(shown().codex).toMatchObject({ models: [] })
    expect(shown().codex?.loading).toBeFalsy()
    answer([{ id: 'gpt-live', name: 'GPT Live' }])
    await asked
    expect(shown().codex?.models).toEqual([])
  })

  it('starts with the last list of the tool and still asks for a new one', async () => {
    const first = await freshModule(async () => [{ id: 'gemini-x-low', name: 'Gemini X (Low)' }])
    await first.load('antigravity')
    const models = vi.fn(async () => [])
    const second = await freshModule(models)
    expect(second.shown().antigravity?.models).toEqual([{ id: 'gemini-x-low', name: 'Gemini X (Low)' }])
    await second.load('antigravity')
    expect(models).toHaveBeenCalledOnce()
    expect(second.shown().antigravity?.models).toHaveLength(1)
  })

  it.each(['not json', 'null', '{"codex":"text"}', '{"codex":[{"id":"--flag value"}]}'])('ignores a damaged saved list (%s)', async saved => {
    localStorage.setItem('eido-cli-models-v1', saved)
    expect((await freshModule(vi.fn())).shown()).toEqual({})
  })
})
