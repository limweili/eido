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

  it('uses the starter list until the tool answers', () => {
    expect(values(cliModelChoices('claude-code', 'default', [], []))).toEqual(expect.arrayContaining(['default', 'opus', 'sonnet']))
    const neon = cliModelChoices('antigravity', 'default', [], []).find(row => row.label === 'Gemini Neon')
    expect(neon).toMatchObject({ value: 'gemini-4-neon-medium', variants: { length: 4 } })
  })

  it('shows one Antigravity row per model and keeps its reasoning levels together', () => {
    const live = ['high', 'low', 'medium'].map(level => ({ id: 'gemini-x-' + level, name: `Gemini X (${level[0].toUpperCase()}${level.slice(1)})` }))
    expect(cliModelChoices('antigravity', 'gemini-x-high', [], live)[1]).toEqual({
      label: 'Gemini X', value: 'gemini-x-high', variants: ['gemini-x-low', 'gemini-x-medium', 'gemini-x-high'],
    })
    expect(cliModelChoices('antigravity', 'default', [], live)[1].value).toBe('gemini-x-medium')
    expect(cliModelLabel('antigravity', 'gemini-x-low', { antigravity: { models: live, readAt: 0 } })).toBe('Gemini X')
  })

  afterEach(() => { vi.useRealTimers(); delete (window as { eidoCliSetup?: unknown }).eidoCliSetup })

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
})
