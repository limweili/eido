import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveCardAiSettings } from '../brain/cardAiSettings'
import { nearestReasoningEffort } from '../graph/types'
import { resetGraphPersistenceForTests, useGraph } from '../graph/store'
import { loadSettings, settingsWithResolvedBoardAiSettings } from '../graph/store/aiSettings'

const SETTINGS_KEY = 'eido-v3-settings'
let saved: Map<string, string>

function storage(overrides: Partial<Storage> = {}): Partial<Storage> {
  return {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => { saved.set(key, value) },
    removeItem: (key) => { saved.delete(key) },
    ...overrides,
  }
}

beforeEach(() => {
  resetGraphPersistenceForTests()
  saved = new Map()
  vi.stubGlobal('localStorage', storage())
  useGraph.setState({ settings: loadSettings(), currentIdeaId: null, hydrated: false })
})

afterEach(() => vi.unstubAllGlobals())

it('never gives the AI guidance of one Board to an older Board that has no AI settings', () => {
  const previous = { ...loadSettings(), model: 'synthetic/chosen', systemPrompt: 'Private guidance of the first Board' }

  const opened = settingsWithResolvedBoardAiSettings(previous, undefined)

  expect(opened.model).toBe('synthetic/chosen')
  expect(opened.systemPrompt).toBe('')
})

it('does not switch from a subscription tool to paid OpenRouter when an OpenRouter model is chosen', () => {
  useGraph.getState().setProvider('claude-code')
  const before = useGraph.getState().settings

  useGraph.getState().setOpenRouterModel('synthetic/paid-model')

  const after = useGraph.getState().settings
  expect(after.providerModels?.openrouter.model).toBe('synthetic/paid-model')
  expect(after.provider).toBe('claude-code')
  expect(after.model).toBe(before.model)
  expect(after.models).toEqual(before.models)
})

it('saves the next device choice after the saved device settings were damaged', () => {
  saved.set(SETTINGS_KEY, '{damaged')
  useGraph.setState({ settings: loadSettings() })

  useGraph.getState().setHarnessPaused('codex', true)

  expect(loadSettings().harnesses?.codex.paused).toBe(true)
})

it('still pauses a tool when this device cannot store the choice', () => {
  vi.stubGlobal('localStorage', storage({ setItem: () => { throw new Error('storage is full') } }))

  useGraph.getState().setHarnessPaused('codex', true)

  expect(useGraph.getState().settings.harnesses?.codex.paused).toBe(true)
})

it.each(['claude-code', 'codex', 'openrouter'] as const)('never rewrites a saved XHigh or Max on %s', (provider) => {
  expect(nearestReasoningEffort(provider, 'xhigh')).toBe('xhigh')
  expect(nearestReasoningEffort(provider, 'veryHigh')).toBe('veryHigh')
})

it.each(['xhigh', 'veryHigh'] as const)('keeps the level %s of Claude Cards when the default AI changes and comes back', (level) => {
  const claude = { id: 'ask', kind: 'askAi', blocks: [], position: { x: 0, y: 0 }, meta: { aiProvider: 'claude-code' } } as never
  const store = useGraph.getState()
  store.setProvider('claude-code')
  store.setReasoningEffort(level)
  for (const provider of ['codex', 'openrouter', 'claude-code'] as const) {
    useGraph.getState().setProvider(provider)
    expect(useGraph.getState().settings.reasoningEffort).toBe(level)
    expect(resolveCardAiSettings(claude, useGraph.getState().settings).reasoningEffort).toBe(level)
  }
})

it('steps a missing thinking level up when two levels are equally near', () => {
  expect(nearestReasoningEffort('antigravity', 'medium', 'gemini-3.1-pro')).toBe('high')
})
