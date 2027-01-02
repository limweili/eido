// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { modelLabel } from '../brain/models'
import {
  resetOpenRouterCatalogForTests,
  seedOpenRouterCatalogForTests,
} from '../brain/openRouterCatalog'
import {
  AI_PROVIDERS,
  isLocalHarness,
  type LocalHarnessId,
} from '../brain/aiProviderTypes'
import { useGraph } from '../graph/store'
import { createBrowserFallbackCliMcpSnapshot, type EidoCliMcpBridge } from '../shared/eidoCliMcpContract'
import { PROFILE_REVIEW_MODEL } from '../shared/profileReviewPolicy'
import { words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { loadRecommendedModelCatalogState } from '../ui/recommendedModelCatalog'
import { SettingsModal } from './SettingsModal'

const LOCAL_HARNESS_IDS = AI_PROVIDERS.filter(isLocalHarness)

const HARNESS_COMMANDS: Readonly<Record<LocalHarnessId, string>> = {
  'claude-code': 'claude',
  codex: 'codex',
  antigravity: 'agy',
}

function harnessCommands(
  overrides: Partial<Record<LocalHarnessId, string>> = {},
): Record<LocalHarnessId, { command: string }> {
  return Object.fromEntries(LOCAL_HARNESS_IDS.map((id) => [
    id,
    { command: overrides[id] ?? HARNESS_COMMANDS[id] },
  ])) as Record<LocalHarnessId, { command: string }>
}

function seedModelLibrary() {
  const nowSec = Math.floor(Date.now() / 1000)
  seedOpenRouterCatalogForTests([
    {
      id: 'openai/gpt-6.3-astra',
      name: 'GPT-6.3 Astra',
      vendor: 'openai',
      weeklyRank: 1,
      intelligenceIndex: 64,
      created: nowSec - 2 * 86_400,
      contextLength: 1_050_000,
      promptPerMillion: 8,
      completionPerMillion: 24,
      supportsTools: true,
      supportsReasoning: true,
      supportsVision: true,
      isFree: false,
      isVariant: false,
    },
    {
      id: 'deepseek/deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      vendor: 'deepseek',
      weeklyRank: 2,
      intelligenceIndex: 41,
      created: nowSec - 3 * 86_400,
      contextLength: 1_048_576,
      promptPerMillion: 0.034,
      completionPerMillion: 0.1,
      supportsTools: true,
      supportsReasoning: false,
      supportsVision: false,
      isFree: false,
      isVariant: false,
    },
  ])
}

describe('SettingsModal', () => {
  afterEach(() => {
    cleanup()
    document.body.replaceChildren()
    Reflect.deleteProperty(window, 'eidoDesktop')
    Reflect.deleteProperty(window, 'eidoProfileReview')
    vi.unstubAllGlobals()
    resetOpenRouterCatalogForTests()
  })

  beforeEach(() => {
    localStorage.clear()
    resetOpenRouterCatalogForTests()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })))
    useGraph.setState({
      hydrated: false,
      currentIdeaId: null,
      apiKeyLocked: false,
      linkupKeyLocked: false,
      settings: {
        apiKey: 'local-key',
        model: 'openai/gpt-4o-mini',
        models: ['openai/gpt-4o-mini'],
        reasoningEffort: 'medium',
        systemPrompt: 'Existing Idea context',
      },
    })
  })

  it.each([
    [{ backend: 'disk', dataFile: '/synthetic/Boards.sqlite' }, '/synthetic/Boards.sqlite', words.settingsStorageLocalValue],
    [{ backend: 'disk', dataFile: '' }, words.settingsStorageDiskHint, words.settingsStorageLocalValue],
    [{ backend: 'browser', warning: 'Temporary storage' }, 'Temporary storage', words.settingsStorageBrowserValue],
    [{ backend: 'browser', warning: '' }, words.settingsStorageBrowserHint, words.settingsStorageBrowserValue],
  ] as const)('shows local storage details for %o on General', (storageStatus, hint, value) => {
    const previous = useGraph.getState().storageStatus
    onTestFinished(() => { useGraph.setState({ storageStatus: previous }) })
    useGraph.setState({ storageStatus })
    render(<OverlayProvider><SettingsModal onClose={vi.fn()} /></OverlayProvider>)
    expect(screen.getByText(hint)).toBeInTheDocument()
    expect(screen.getByText(value)).toBeInTheDocument()
  })

  it('reads and updates the device web search reminder only for OpenRouter', async () => {
    const user = userEvent.setup()
    localStorage.setItem('eido-v3-settings', JSON.stringify({ openRouterWebSearchReminderDismissed: true }))
    render(<OverlayProvider><SettingsModal initialCategory="ai" onClose={vi.fn()} /></OverlayProvider>)
    const reminder = { name: words.settingsWebSearchReminderLabel }
    const toggle = screen.getByRole('switch', reminder)
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    expect(toggle).toBeChecked()
    expect(JSON.parse(localStorage.getItem('eido-v3-settings')!)).toMatchObject({
      openRouterWebSearchReminderDismissed: false,
    })
    await user.click(toggle)
    expect(JSON.parse(localStorage.getItem('eido-v3-settings')!)).toMatchObject({
      openRouterWebSearchReminderDismissed: true,
    })
    for (const name of [words.aiProviderClaudeCode, words.aiProviderCodex, words.aiProviderAntigravity]) {
      await user.click(screen.getByRole('radio', { name }))
      expect(screen.queryByRole('switch', reminder)).toBeNull()
    }
    await user.click(screen.getByRole('radio', { name: words.aiProviderOpenRouter }))
    expect(screen.getByRole('switch', reminder)).not.toBeChecked()
  })

  it('places Other apps directly after Ask AI and opens General by default', async () => {
    localStorage.setItem('eido-v3-settings', JSON.stringify({ theme: 'system' }))
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal
          onClose={vi.fn()}
        />
      </OverlayProvider>,
    )

    const navigation = screen.getByRole('navigation', { name: words.settingsCategoriesLabel })
    expect(within(navigation).getAllByRole('button').map(button => button.textContent?.trim())).toEqual([
      'General', 'Ask AI', 'Other apps', 'Board', 'Diagnostics',
    ])
    expect(within(navigation).queryByText('Always know')).not.toBeInTheDocument()
    expect(within(navigation).queryByText('Key & models')).not.toBeInTheDocument()
    expect(within(navigation).queryByText('Limits')).not.toBeInTheDocument()

    expect(screen.getByRole('button', { name: words.settingsGeneralNav })).toHaveAttribute('aria-pressed', 'true')

    expect(screen.getByRole('radiogroup', { name: words.themeLabel })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: words.themeMatchSystem })).toHaveAttribute('aria-checked', 'true')

    await user.pointer({
      target: screen.getByRole('radio', { name: words.themeDark }),
      keys: '[MouseLeft>][/MouseLeft]',
    })

    expect(JSON.parse(localStorage.getItem('eido-v3-settings') ?? '{}')).toMatchObject({ theme: 'dark' })
  })

  it('offers OpenRouter models without an account', async () => {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    expect(screen.getByRole('radio', {
      name: new RegExp(`^${modelLabel('openai/gpt-4o-mini')}`),
    })).toBeChecked()
    expect(screen.queryByRole('button', { name: 'Account' })).not.toBeInTheDocument()
  })

  it('pins a custom OpenRouter slug directly from the library search input', async () => {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))

    const searchInput = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    expect(searchInput).toHaveAttribute('placeholder', words.modelLibrarySearchPlaceholder)
    await user.type(searchInput, 'anthropic/claude-sonnet-4')
    await user.click(screen.getByRole('button', { name: `${words.modelLibraryPin} anthropic/claude-sonnet-4` }))

    expect(useGraph.getState().settings.recommendedModelCatalog)
      .toContain('anthropic/claude-sonnet-4')
    expect(useGraph.getState().settings.providerModels?.openrouter.models)
      .toContain('anthropic/claude-sonnet-4')
    expect(searchInput).toHaveValue('')
  })

  it('browses curated OpenRouter recommendations, filters live, and pins/unpins with one click', async () => {
    seedModelLibrary()
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    expect(screen.getByText('GPT-6.3 Astra')).toBeInTheDocument()
    expect(screen.getByText('DeepSeek V4.1 Flash')).toBeInTheDocument()

    const modelInput = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(modelInput, 'deepseek')
    expect(screen.getByText('DeepSeek V4.1 Flash')).toBeInTheDocument()
    expect(screen.queryByText('GPT-6.3 Astra')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: `${words.modelLibraryPin} DeepSeek V4.1 Flash` }))
    expect(useGraph.getState().settings.recommendedModelCatalog)
      .toContain('deepseek/deepseek-v4.1-flash')
    expect(screen.getByRole('button', { name: `${words.modelLibraryUnpin} DeepSeek V4.1 Flash`, pressed: true })).toBeInTheDocument()

    await user.clear(modelInput)
    const pinnedGroup = within(screen.getByRole('group', { name: words.modelLibrarySectionPinned }))
    const recommendedGroup = within(screen.getByRole('group', { name: words.modelLibrarySectionRecommended }))
    expect(pinnedGroup.getByRole('radio', { name: /^DeepSeek V4.1 Flash/ })).toBeInTheDocument()
    expect(recommendedGroup.getByRole('button', { name: /^DeepSeek V4.1 Flash/ })).toBeInTheDocument()

    await user.click(pinnedGroup.getByRole('radio', { name: /^DeepSeek V4.1 Flash/ }))
    const modelsGroup = screen.getByRole('radiogroup', { name: words.models })
    expect(within(modelsGroup).getAllByRole('radio', { checked: true })).toHaveLength(1)

    await user.click(pinnedGroup.getByRole('button', {
      name: `${words.modelLibraryUnpin} DeepSeek V4.1 Flash`, pressed: true,
    }))
    expect(pinnedGroup.queryByRole('radio', { name: /^DeepSeek V4.1 Flash/ })).not.toBeInTheDocument()
    expect(recommendedGroup.getByRole('radio', { name: /^DeepSeek V4.1 Flash/ })).toBeInTheDocument()
    expect(useGraph.getState().settings.recommendedModelCatalog)
      .not.toContain('deepseek/deepseek-v4.1-flash')
  })

  it('does not contact OpenRouter when opening Settings without a configured key until explicit catalog interaction', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        apiKey: '',
      },
      apiKeyLocked: false,
    })

    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal initialCategory="ai" onClose={vi.fn()} />
      </OverlayProvider>,
    )

    useGraph.setState({ apiKeyLocked: true })
    expect(fetchMock).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: words.settingsGeneralNav }))
    await user.click(screen.getByRole('radio', { name: words.themeDark }))
    expect(fetchMock).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    expect(fetchMock).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: words.modelLibraryLoad }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  })

  it('supports roving tabIndex and arrow-key navigation across Settings model radios', async () => {
    seedModelLibrary()
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal initialCategory="ai" onClose={vi.fn()} />
      </OverlayProvider>,
    )

    const modelsGroup = screen.getByRole('radiogroup', { name: words.models })
    const radios = within(modelsGroup).getAllByRole('radio')
    expect(radios.length).toBeGreaterThan(1)
    expect(radios.filter((radio) => radio.getAttribute('tabindex') === '0')).toHaveLength(1)

    const checkedRadio = within(modelsGroup).getByRole('radio', { checked: true })
    checkedRadio.focus()
    await user.keyboard('{ArrowDown}')
    const firstPinned = within(modelsGroup).getByRole('radio', { checked: true })
    expect(firstPinned).not.toBe(checkedRadio)
    expect(firstPinned).toHaveFocus()
    expect(firstPinned).toHaveAttribute('tabindex', '0')

    await user.keyboard('{ArrowDown}')
    const secondPinned = within(modelsGroup).getByRole('radio', { checked: true })
    expect(secondPinned).not.toBe(firstPinned)
    expect(secondPinned).toHaveFocus()
    expect(secondPinned).toHaveAttribute('tabindex', '0')
    expect(firstPinned).toHaveAttribute('tabindex', '-1')

    await user.keyboard('{ArrowDown}')
    const firstRec = within(modelsGroup).getByRole('radio', { checked: true })
    expect(firstRec).toHaveAccessibleName('GPT-6.3 Astra')
    expect(firstRec).toHaveFocus()

    await user.keyboard('{ArrowDown}')
    const secondRec = within(modelsGroup).getByRole('radio', { checked: true })
    expect(secondRec).toHaveAccessibleName('DeepSeek V4.1 Flash')
    expect(secondRec).toHaveFocus()
    expect(within(modelsGroup).getAllByRole('radio').filter((r) => r.getAttribute('tabindex') === '0')).toHaveLength(1)
  })

  it('keeps custom selection stable during full arrow traversal with pinned and recommended models', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    seedOpenRouterCatalogForTests([
      {
        id: 'openai/rec-a',
        name: 'Rec A',
        vendor: 'openai',
        weeklyRank: 1,
        intelligenceIndex: 70,
        created: nowSec - 2 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 5,
        completionPerMillion: 15,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'anthropic/rec-b',
        name: 'Rec B',
        vendor: 'anthropic',
        weeklyRank: 2,
        intelligenceIndex: 60,
        created: nowSec - 3 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 4,
        completionPerMillion: 12,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'google/rec-c',
        name: 'Rec C',
        vendor: 'google',
        weeklyRank: 3,
        intelligenceIndex: 50,
        created: nowSec - 4 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 3,
        completionPerMillion: 9,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'deepseek/rec-d',
        name: 'Rec D',
        vendor: 'deepseek',
        weeklyRank: 4,
        intelligenceIndex: 40,
        created: nowSec - 5 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 1,
        completionPerMillion: 3,
        supportsTools: true,
        supportsReasoning: false,
        supportsVision: false,
        isFree: false,
        isVariant: false,
      },
    ])
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'vendor/custom-x',
        models: ['vendor/pin-p', 'vendor/custom-x'],
        recommendedModelCatalog: ['vendor/pin-p'],
        providerModels: {
          openrouter: { model: 'vendor/custom-x', models: ['vendor/pin-p', 'vendor/custom-x'] },
          'claude-code': { model: 'sonnet', models: ['sonnet'] },
          codex: { model: 'gpt-5.6-codex', models: ['gpt-5.6-codex'] },
          antigravity: { model: 'gemini-3.7-pro', models: ['gemini-3.7-pro'] },
        },
      },
    })

    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal initialCategory="ai" onClose={vi.fn()} />
      </OverlayProvider>,
    )

    const modelsGroup = screen.getByRole('radiogroup', { name: words.models })
    const initialRadio = within(modelsGroup).getByRole('radio', { checked: true })
    expect(initialRadio).toHaveAccessibleName(modelLabel('vendor/custom-x'))
    initialRadio.focus()

    await user.keyboard('{ArrowDown}')
    expect(within(modelsGroup).getByRole('radio', { checked: true }))
      .toHaveAccessibleName(modelLabel('vendor/pin-p'))
    await user.keyboard('{ArrowUp}')
    expect(within(modelsGroup).getByRole('radio', { checked: true }))
      .toHaveAccessibleName(modelLabel('vendor/custom-x'))

    const expectedCycle = [
      modelLabel('vendor/pin-p'),
      'Rec A',
      'Rec B',
      'Rec C',
      'Rec D',
      modelLabel('vendor/custom-x'),
    ]
    for (const expectedName of expectedCycle) {
      await user.keyboard('{ArrowDown}')
      const active = within(modelsGroup).getByRole('radio', { checked: true })
      expect(active).toHaveAccessibleName(expectedName)
      expect(active).toHaveFocus()
    }
  })

  it('walks recommended radios sequentially when pinned models are empty', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    seedOpenRouterCatalogForTests([
      {
        id: 'openai/rec-a',
        name: 'Rec A',
        vendor: 'openai',
        weeklyRank: 1,
        intelligenceIndex: 70,
        created: nowSec - 2 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 5,
        completionPerMillion: 15,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'anthropic/rec-b',
        name: 'Rec B',
        vendor: 'anthropic',
        weeklyRank: 2,
        intelligenceIndex: 60,
        created: nowSec - 3 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 4,
        completionPerMillion: 12,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'google/rec-c',
        name: 'Rec C',
        vendor: 'google',
        weeklyRank: 3,
        intelligenceIndex: 50,
        created: nowSec - 4 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 3,
        completionPerMillion: 9,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'deepseek/rec-d',
        name: 'Rec D',
        vendor: 'deepseek',
        weeklyRank: 4,
        intelligenceIndex: 40,
        created: nowSec - 5 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 1,
        completionPerMillion: 3,
        supportsTools: true,
        supportsReasoning: false,
        supportsVision: false,
        isFree: false,
        isVariant: false,
      },
    ])
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'openai/rec-a',
        models: ['openai/rec-a'],
        recommendedModelCatalog: [],
        providerModels: {
          openrouter: { model: 'openai/rec-a', models: ['openai/rec-a'] },
          'claude-code': { model: 'sonnet', models: ['sonnet'] },
          codex: { model: 'gpt-5.6-codex', models: ['gpt-5.6-codex'] },
          antigravity: { model: 'gemini-3.7-pro', models: ['gemini-3.7-pro'] },
        },
      },
    })

    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal initialCategory="ai" onClose={vi.fn()} />
      </OverlayProvider>,
    )

    const modelsGroup = screen.getByRole('radiogroup', { name: words.models })
    const initialRadio = within(modelsGroup).getByRole('radio', { checked: true })
    expect(initialRadio).toHaveAccessibleName('Rec A')
    initialRadio.focus()

    for (const expectedName of ['Rec B', 'Rec C', 'Rec D', 'Rec A']) {
      await user.keyboard('{ArrowDown}')
      const active = within(modelsGroup).getByRole('radio', { checked: true })
      expect(active).toHaveAccessibleName(expectedName)
      expect(active).toHaveFocus()
    }
  })

  it('preserves active search query on radio arrow navigation and avoids stale Home/End focus hijacks', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    seedOpenRouterCatalogForTests([
      {
        id: 'openai/alpha-one',
        name: 'Alpha One',
        vendor: 'openai',
        weeklyRank: 1,
        intelligenceIndex: 70,
        created: nowSec - 2 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 5,
        completionPerMillion: 15,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'anthropic/alpha-two',
        name: 'Alpha Two',
        vendor: 'anthropic',
        weeklyRank: 2,
        intelligenceIndex: 60,
        created: nowSec - 3 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 4,
        completionPerMillion: 12,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'deepseek/beta-three',
        name: 'Beta Three',
        vendor: 'deepseek',
        weeklyRank: 3,
        intelligenceIndex: 50,
        created: nowSec - 4 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 1,
        completionPerMillion: 3,
        supportsTools: true,
        supportsReasoning: false,
        supportsVision: false,
        isFree: false,
        isVariant: false,
      },
    ])
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'openai/alpha-one',
        models: ['openai/alpha-one'],
        recommendedModelCatalog: ['openai/alpha-one'],
        providerModels: {
          openrouter: { model: 'openai/alpha-one', models: ['openai/alpha-one'] },
          'claude-code': { model: 'sonnet', models: ['sonnet'] },
          codex: { model: 'gpt-5.6-codex', models: ['gpt-5.6-codex'] },
          antigravity: { model: 'gemini-3.7-pro', models: ['gemini-3.7-pro'] },
        },
      },
    })

    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal initialCategory="ai" onClose={vi.fn()} />
      </OverlayProvider>,
    )

    const modelsGroup = screen.getByRole('radiogroup', { name: words.models })

    const alphaOne = within(modelsGroup).getByRole('radio', { name: 'Alpha One' })
    alphaOne.focus()
    await user.keyboard('{Home}')
    expect(alphaOne).toHaveFocus()

    const betaThree = within(modelsGroup).getByRole('radio', { name: 'Beta Three' })
    await user.click(betaThree)
    expect(betaThree).toBeChecked()
    expect(betaThree).toHaveFocus()

    await user.keyboard('{End}')
    expect(betaThree).toHaveFocus()
    await user.click(alphaOne)
    expect(alphaOne).toBeChecked()
    expect(alphaOne).toHaveFocus()

    const searchInput = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(searchInput, 'alpha')
    expect(within(modelsGroup).getAllByRole('radio')).toHaveLength(2)

    const filteredFirst = within(modelsGroup).getByRole('radio', { name: 'Alpha One' })
    filteredFirst.focus()
    await user.keyboard('{ArrowDown}')

    expect(searchInput).toHaveValue('alpha')
    expect(within(modelsGroup).getAllByRole('radio')).toHaveLength(2)
    const filteredSecond = within(modelsGroup).getByRole('radio', { name: 'Alpha Two' })
    expect(filteredSecond).toBeChecked()
    expect(filteredSecond).toHaveFocus()
  })

  it('keeps original custom selection stable during filtered arrow traversal across non-recommended matches', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    seedOpenRouterCatalogForTests([
      {
        id: 'openai/rec-a',
        name: 'Rec A',
        vendor: 'openai',
        weeklyRank: 1,
        intelligenceIndex: 70,
        created: nowSec - 2 * 86_400,
        contextLength: 200_000,
        promptPerMillion: 5,
        completionPerMillion: 15,
        supportsTools: true,
        supportsReasoning: true,
        supportsVision: true,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'vendor/catalog-y',
        name: 'Vendor Catalog Y',
        vendor: 'vendor',
        weeklyRank: 201,
        intelligenceIndex: null,
        created: nowSec - 60 * 86_400,
        contextLength: 128_000,
        promptPerMillion: 1,
        completionPerMillion: 3,
        supportsTools: true,
        supportsReasoning: false,
        supportsVision: false,
        isFree: false,
        isVariant: false,
      },
      {
        id: 'vendor/catalog-z',
        name: 'Vendor Catalog Z',
        vendor: 'vendor',
        weeklyRank: 202,
        intelligenceIndex: null,
        created: nowSec - 61 * 86_400,
        contextLength: 128_000,
        promptPerMillion: 1,
        completionPerMillion: 3,
        supportsTools: true,
        supportsReasoning: false,
        supportsVision: false,
        isFree: false,
        isVariant: false,
      },
    ])
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'vendor/custom-x',
        models: ['openai/rec-a', 'vendor/custom-x'],
        recommendedModelCatalog: ['openai/rec-a'],
        providerModels: {
          openrouter: { model: 'vendor/custom-x', models: ['openai/rec-a', 'vendor/custom-x'] },
          'claude-code': { model: 'sonnet', models: ['sonnet'] },
          codex: { model: 'gpt-5.6-codex', models: ['gpt-5.6-codex'] },
          antigravity: { model: 'gemini-3.7-pro', models: ['gemini-3.7-pro'] },
        },
      },
    })

    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal initialCategory="ai" onClose={vi.fn()} />
      </OverlayProvider>,
    )

    const searchInput = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(searchInput, 'vendor')

    const modelsGroup = screen.getByRole('radiogroup', { name: words.models })
    expect(within(modelsGroup).getAllByRole('radio')).toHaveLength(3)

    const customRadio = within(modelsGroup).getByRole('radio', { checked: true })
    expect(customRadio).toHaveAccessibleName(modelLabel('vendor/custom-x'))
    customRadio.focus()

    await user.keyboard('{ArrowDown}')
    expect(within(modelsGroup).getByRole('radio', { checked: true })).toHaveAccessibleName('Vendor Catalog Y')
    expect(within(modelsGroup).getAllByRole('radio')).toHaveLength(3)

    await user.keyboard('{ArrowUp}')
    expect(within(modelsGroup).getByRole('radio', { checked: true })).toHaveAccessibleName(modelLabel('vendor/custom-x'))

    for (const expectedName of ['Vendor Catalog Y', 'Vendor Catalog Z', modelLabel('vendor/custom-x')]) {
      await user.keyboard('{ArrowDown}')
      const active = within(modelsGroup).getByRole('radio', { checked: true })
      expect(active).toHaveAccessibleName(expectedName)
      expect(active).toHaveFocus()
    }
    expect(searchInput).toHaveValue('vendor')
  })

  it('excludes synthetic custom slug search actions from Settings radio traversal in Free tab', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    seedOpenRouterCatalogForTests([
      {
        id: 'vendor/model:free',
        name: 'Vendor Model Free',
        vendor: 'vendor',
        weeklyRank: 5,
        intelligenceIndex: 42,
        created: nowSec - 5 * 86_400,
        contextLength: 128_000,
        promptPerMillion: 0,
        completionPerMillion: 0,
        supportsTools: true,
        supportsReasoning: false,
        supportsVision: false,
        isFree: true,
        isVariant: true,
      },
    ])
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'vendor/model:free',
        models: ['vendor/model:free'],
        recommendedModelCatalog: ['openai/gpt-5.6-luna'],
        providerModels: {
          openrouter: { model: 'vendor/model:free', models: ['vendor/model:free'] },
          'claude-code': { model: 'sonnet', models: ['sonnet'] },
          codex: { model: 'gpt-5.6-codex', models: ['gpt-5.6-codex'] },
          antigravity: { model: 'gemini-3.7-pro', models: ['gemini-3.7-pro'] },
        },
      },
    })

    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal initialCategory="ai" onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('tab', { name: words.modelLibraryFilterFree }))
    const searchInput = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(searchInput, 'vendor/model')

    const modelsGroup = screen.getByRole('radiogroup', { name: words.models })
    expect(within(modelsGroup).getByRole('button', { name: 'vendor/model' })).toBeInTheDocument()
    const radios = within(modelsGroup).getAllByRole('radio')
    expect(radios).toHaveLength(1)
    expect(radios[0]).toHaveAccessibleName('Vendor Model Free')
    expect(radios[0]).toBeChecked()

    radios[0]!.focus()
    await user.keyboard('{Home}')
    expect(within(modelsGroup).getByRole('radio', { checked: true })).toHaveAccessibleName('Vendor Model Free')
    expect(radios[0]).toHaveFocus()
    expect(searchInput).toHaveValue('vendor/model')
  })

  it.each(['enter', 'pin-button'] as const)(
    'clears stale retained custom selection when pinning a custom slug from search via %s',
    async (trigger) => {
      const nowSec = Math.floor(Date.now() / 1000)
      seedOpenRouterCatalogForTests([
        {
          id: 'openai/rec-a',
          name: 'Rec A',
          vendor: 'openai',
          weeklyRank: 1,
          intelligenceIndex: 70,
          created: nowSec - 2 * 86_400,
          contextLength: 200_000,
          promptPerMillion: 5,
          completionPerMillion: 15,
          supportsTools: true,
          supportsReasoning: true,
          supportsVision: true,
          isFree: false,
          isVariant: false,
        },
        {
          id: 'vendor/catalog-y',
          name: 'Vendor Catalog Y',
          vendor: 'vendor',
          weeklyRank: 201,
          intelligenceIndex: null,
          created: nowSec - 60 * 86_400,
          contextLength: 128_000,
          promptPerMillion: 1,
          completionPerMillion: 3,
          supportsTools: true,
          supportsReasoning: false,
          supportsVision: false,
          isFree: false,
          isVariant: false,
        },
      ])
      useGraph.setState({
        settings: {
          ...useGraph.getState().settings,
          provider: 'openrouter',
          model: 'vendor/custom-x',
          models: ['openai/rec-a', 'vendor/custom-x'],
          recommendedModelCatalog: ['openai/rec-a'],
          providerModels: {
            openrouter: { model: 'vendor/custom-x', models: ['openai/rec-a', 'vendor/custom-x'] },
            'claude-code': { model: 'sonnet', models: ['sonnet'] },
            codex: { model: 'gpt-5.6-codex', models: ['gpt-5.6-codex'] },
            antigravity: { model: 'gemini-3.7-pro', models: ['gemini-3.7-pro'] },
          },
        },
      })

      const user = userEvent.setup()
      render(
        <OverlayProvider>
          <SettingsModal initialCategory="ai" onClose={vi.fn()} />
        </OverlayProvider>,
      )

      const searchInput = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
      const modelsGroup = screen.getByRole('radiogroup', { name: words.models })

      await user.type(searchInput, 'vendor')
      const customRadio = within(modelsGroup).getByRole('radio', { checked: true })
      expect(customRadio).toHaveAccessibleName(modelLabel('vendor/custom-x'))
      customRadio.focus()
      await user.keyboard('{ArrowDown}')
      expect(within(modelsGroup).getByRole('radio', { checked: true })).toHaveAccessibleName('Vendor Catalog Y')

      await user.type(searchInput, '/other')
      if (trigger === 'enter') {
        await user.keyboard('{Enter}')
      } else {
        await user.click(screen.getByRole('button', { name: `${words.modelLibraryPin} vendor/other` }))
      }
      expect(searchInput).toHaveValue('')

      const yRadio = within(modelsGroup).getByRole('radio', { checked: true })
      expect(yRadio).toHaveAccessibleName('Vendor Catalog Y')
      yRadio.focus()

      await user.keyboard('{ArrowDown}')
      expect(within(modelsGroup).getByRole('radio', { checked: true })).toHaveAccessibleName('Rec A')

      await user.keyboard('{ArrowUp}')
      const returned = within(modelsGroup).getByRole('radio', { checked: true })
      expect(returned).toHaveAccessibleName('Vendor Catalog Y')
      expect(returned).toHaveFocus()
    },
  )

  it('can explicitly pin the selected custom identity while it is absent from recommendations', async () => {
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'vendor/custom',
        models: ['vendor/old', 'vendor/custom'],
        recommendedModelCatalog: ['vendor/old'],
        providerModels: {
          openrouter: { model: 'vendor/custom', models: ['vendor/old', 'vendor/custom'] },
          'claude-code': { model: 'sonnet', models: ['sonnet'] },
          codex: { model: 'gpt-5.6-codex', models: ['gpt-5.6-codex'] },
          antigravity: { model: 'gemini-3.7-pro', models: ['gemini-3.7-pro'] },
        },
      },
    })
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )
    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    expect(screen.getByRole('radio', { name: /Custom/i })).toBeChecked()

    const searchInput = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(searchInput, 'vendor/custom')
    await user.click(screen.getByRole('button', { name: `${words.modelLibraryPin} Custom` }))

    expect(useGraph.getState().settings.recommendedModelCatalog)
      .toEqual(['vendor/old', 'vendor/custom'])
    expect(useGraph.getState().settings.model).toBe('vendor/custom')
    expect(useGraph.getState().snapshot().aiSettings)
      .not.toHaveProperty('recommendedModelCatalog')
  })

  it('keeps a compatibility-only selected row truthful and non-editable', async () => {
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'vendor/compatibility-only',
        models: ['vendor/recommended', 'vendor/other', 'vendor/compatibility-only'],
        recommendedModelCatalog: ['vendor/recommended', 'vendor/other'],
        providerModels: {
          ...useGraph.getState().settings.providerModels!,
          openrouter: {
            model: 'vendor/compatibility-only',
            models: ['vendor/recommended', 'vendor/other', 'vendor/compatibility-only'],
          },
        },
      },
    })
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))

    expect(screen.getByRole('radio', { name: /Compatibility Only/i })).toBeChecked()
    expect(screen.queryByRole('button', { name: `${words.modelLibraryUnpin} Compatibility Only` }))
      .not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: `${words.modelLibraryPin} Compatibility Only` })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `${words.modelLibraryUnpin} Recommended` })).toBeInTheDocument()
    expect(useGraph.getState().settings.recommendedModelCatalog)
      .toEqual(['vendor/recommended', 'vendor/other'])
    expect(useGraph.getState().snapshot().aiSettings?.model).toBe('vendor/compatibility-only')
    expect(useGraph.getState().snapshot().aiSettings)
      .not.toHaveProperty('recommendedModelCatalog')
  })

  it('selects and unpins a device catalog slug without touching Profile-shaped settings', async () => {
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'vendor/old',
        models: ['vendor/old', 'vendor/other'],
        recommendedModelCatalog: ['vendor/old', 'vendor/other'],
        providerModels: {
          openrouter: {
            model: 'vendor/old',
            models: ['vendor/old', 'vendor/other'],
          },
          'claude-code': { model: 'sonnet', models: ['sonnet'] },
          codex: { model: 'gpt-5.6-codex', models: ['gpt-5.6-codex'] },
          antigravity: { model: 'gemini-3.7-pro', models: ['gemini-3.7-pro'] },
        },
      },
    })
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    expect(screen.queryByRole('button', { name: /Edit Old/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: `${words.modelLibraryUnpin} Old` }))
      .toHaveClass('e-model-row__pin', 'is-pinned')

    await user.click(screen.getByRole('radio', { name: /^Other/i }))
    await user.click(screen.getByRole('button', { name: `${words.modelLibraryUnpin} Old` }))
    expect(useGraph.getState().settings.recommendedModelCatalog).toEqual(['vendor/other'])
    expect(useGraph.getState().snapshot().aiSettings)
      .not.toHaveProperty('recommendedModelCatalog')
    expect(useGraph.getState().snapshot().aiSettings)
      .not.toHaveProperty('openrouterModelListFormat')
    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))
    expect(useGraph.getState().settings.model).toBe('vendor/other')
    expect(useGraph.getState().snapshot().aiSettings)
      .not.toHaveProperty('recommendedModelCatalog')
  })

  it('exposes the same pin/unpin catalog seam in browser Settings and chooses a deterministic fallback', async () => {
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        model: 'vendor/old',
        models: ['vendor/old', 'vendor/other', 'vendor/third'],
        recommendedModelCatalog: ['vendor/old', 'vendor/other', 'vendor/third'],
        providerModels: {
          ...useGraph.getState().settings.providerModels!,
          openrouter: { model: 'vendor/old', models: ['vendor/old', 'vendor/other', 'vendor/third'] },
        },
      },
    })
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    await user.click(screen.getByRole('button', { name: `${words.modelLibraryUnpin} Other` }))
    expect(useGraph.getState().settings.recommendedModelCatalog)
      .toEqual(['vendor/old', 'vendor/third'])
    expect(JSON.parse(localStorage.getItem('eido-v3-settings') ?? '{}'))
      .toMatchObject({ recommendedModelCatalog: ['vendor/old', 'vendor/third'], recommendedModelCatalogExplicit: true })

    expect(loadRecommendedModelCatalogState(localStorage)).toEqual({
      models: ['vendor/old', 'vendor/third'],
      explicit: true,
    })

    await user.click(screen.getByRole('button', { name: `${words.modelLibraryUnpin} Old` }))
    expect(useGraph.getState().settings.recommendedModelCatalog).toEqual(['vendor/third'])
    expect(useGraph.getState().settings.model).toBe('vendor/third')
    expect(JSON.parse(localStorage.getItem('eido-v3-settings') ?? '{}'))
      .toMatchObject({ recommendedModelCatalog: ['vendor/third'], recommendedModelCatalogExplicit: true })
    expect(screen.getByRole('button', { name: `${words.modelRemoveLast} Third`, pressed: true })).toBeDisabled()

    expect(loadRecommendedModelCatalogState(localStorage)).toEqual({
      models: ['vendor/third'],
      explicit: true,
    })
  })

  it('cleans a pasted OpenRouter slug in library search and lets a harness keep bare names', async () => {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    const searchInput = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })

    fireEvent.change(searchInput, { target: { value: '  "anthropic/claude-opus-5"  ' } })
    await user.click(screen.getByRole('button', { name: `${words.modelLibraryPin} anthropic/claude-opus-5` }))
    expect(screen.getByRole('radio', { name: /^Claude Opus 5/ })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Claude Opus 5/ })).toHaveAttribute('title', 'anthropic/claude-opus-5')

    fireEvent.change(searchInput, { target: { value: 'sonnet' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: `${words.modelLibraryPin} sonnet` })).not.toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: words.aiProviderClaudeCode }))
    const harnessInput = screen.getByRole('textbox', { name: `${words.aiProviderClaudeCode} model` })
    const addModel = screen.getByRole('button', { name: words.modelAdd })
    expect(harnessInput.closest('.model-add')).toContainElement(addModel)
    expect(addModel).toHaveClass('e-button', 'e-button--quiet', 'e-button--field-mate')
    expect(addModel).toBeDisabled()
    await user.type(harnessInput, 'sonnet-custom')
    expect(addModel).toBeEnabled()
    await user.click(addModel)
    expect(harnessInput).toHaveValue('')
    expect(addModel).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Sonnet-Custom' })).toBeInTheDocument()
    expect(screen.queryByText('sonnet-custom')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: `${words.modelRemove} Sonnet-Custom` }))
    expect(screen.queryByRole('radio', { name: 'Sonnet-Custom' })).not.toBeInTheDocument()
  })

  it('selects and removes the saved Antigravity model and no other level while there is no list', async () => {
    const user = userEvent.setup()
    useGraph.getState().setProvider('antigravity', {
      ...useGraph.getState().settings.providerModels,
      antigravity: { model: 'default', models: ['default', 'gemini-3.1-pro-high'] },
    } as never)
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )
    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    await user.click(screen.getByRole('radio', { name: 'Gemini 3.1 Pro' }))
    await user.click(screen.getByRole('radio', { name: /^Default/ }))
    await user.click(screen.getByRole('button', { name: `${words.modelRemove} Gemini 3.1 Pro` }))
    expect(screen.queryByRole('radio', { name: 'Gemini 3.1 Pro' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))
    expect(useGraph.getState().settings.models).toEqual(['default'])
  })

  it('keeps the Claude level when the same level is clicked for Codex', async () => {
    const user = userEvent.setup()
    useGraph.getState().setReasoningEffort('veryHigh')
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )
    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    await user.click(screen.getByRole('radio', { name: words.aiProviderCodex }))
    const levels = screen.getByRole('radiogroup', { name: words.reasoningEffort })
    await user.click(within(levels).getByRole('radio', { name: words.reasoningVeryHigh }))
    expect(useGraph.getState().settings.reasoningEffort).toBe('veryHigh')
    await user.click(within(levels).getByRole('radio', { name: words.reasoningHigh }))
    expect(useGraph.getState().settings.reasoningEffort).toBe('high')
    await user.click(within(levels).getByRole('radio', { name: words.reasoningVeryHigh }))
    expect(useGraph.getState().settings.reasoningEffort).toBe('veryHigh')
    await user.click(screen.getByRole('radio', { name: words.aiProviderClaudeCode }))
    expect(within(screen.getByRole('radiogroup', { name: words.reasoningEffort })).getByRole('radio', { checked: true })).toHaveTextContent(words.reasoningVeryHigh)
  })

  it('stages provider changes, keeps each provider catalog, and offers the selected model reasoning ladder', async () => {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    const openRouterReasoning = screen.getByRole('radiogroup', { name: words.reasoningEffort })
    expect(within(openRouterReasoning).getByRole('radio', { name: words.reasoningNone })).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: words.aiProviderClaudeCode }))
    expect(useGraph.getState().settings.provider).not.toBe('claude-code')
    const claudeReasoning = screen.getByRole('radiogroup', { name: words.reasoningEffort })
    expect(within(claudeReasoning).getAllByRole('radio').map(option => option.textContent)).toEqual(['Low', 'Medium', 'High', 'XHigh', 'Max'])
    expect(within(claudeReasoning).queryByRole('radio', { name: words.reasoningNone })).not.toBeInTheDocument()
    expect(within(claudeReasoning).queryByRole('radio', { name: words.reasoningMinimal })).not.toBeInTheDocument()

    const claudeModelInput = screen.getByRole('textbox', { name: `${words.aiProviderClaudeCode} model` })
    fireEvent.change(claudeModelInput, { target: { value: 'claude-fable-5' } })
    await user.click(screen.getByRole('button', { name: words.modelAdd }))
    await user.click(screen.getByRole('radio', { name: 'claude-fable-5' }))

    await user.click(screen.getByRole('radio', { name: words.aiProviderCodex }))
    const codexReasoning = screen.getByRole('radiogroup', { name: words.reasoningEffort })
    expect(within(codexReasoning).getAllByRole('radio').map(option => option.textContent)).toEqual(['Low', 'Medium', 'High', 'XHigh'])
    expect(within(codexReasoning).getByRole('radio', { name: words.reasoningLow })).toBeInTheDocument()
    expect(within(codexReasoning).queryByRole('radio', { name: words.reasoningNone })).not.toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Default/ })).toBeChecked()

    await user.click(screen.getByRole('radio', { name: words.aiProviderAntigravity }))
    expect(screen.queryByRole('radiogroup', { name: words.reasoningEffort })).not.toBeInTheDocument()
    expect(screen.getByText(words.reasoningModelOwnedAntigravity)).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Default/ })).toBeChecked()
    const antigravityModelInput = screen.getByRole('textbox', { name: `${words.aiProviderAntigravity} model` })
    fireEvent.change(antigravityModelInput, { target: { value: 'MY_OPAQUE_MODEL_ID' } })
    await user.click(screen.getByRole('button', { name: words.modelAdd }))
    await user.click(screen.getByRole('radio', { name: /my_opaque_model_id/i }))
    expect(screen.queryByRole('radiogroup', { name: words.reasoningEffort })).not.toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: words.aiProviderClaudeCode }))
    expect(screen.getByRole('radio', { name: /^claude-fable-5/ })).toBeChecked()

    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))
    expect(useGraph.getState().settings).toMatchObject({
      provider: 'claude-code',
      model: 'claude-fable-5',
      models: ['default', 'fable', 'opus', 'sonnet', 'haiku', 'claude-fable-5'],
    })
  })

  it('places the shared harness description under Local CLI and explains each CLI access mode', async () => {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    await user.click(screen.getByRole('radio', { name: words.aiProviderClaudeCode }))

    const accessHeading = screen.getByRole('heading', { level: 4, name: words.settingsHarnessAccessTitle })
    const headingRegion = accessHeading.closest('.settings-section-head') as HTMLElement
    const accessGroup = accessHeading.closest('.settings-section') as HTMLElement
    const commandControl = within(accessGroup).getByLabelText(words.localHarnessCommandLabel)
      .closest('.settings-field-block') as HTMLElement

    expect(within(headingRegion).getByText(words.localHarnessLoginHint)).toBeInTheDocument()
    expect(within(commandControl).queryByText(words.localHarnessLoginHint)).not.toBeInTheDocument()
    expect(within(commandControl).getByText(words.localHarnessCommandHint)).toBeInTheDocument()
    expect(within(commandControl).getByText(words.localHarnessAccessClaudeCode)).toBeInTheDocument()
    expect(within(commandControl).getByText(words.localHarnessHistoryHint)).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: words.aiProviderCodex }))
    expect(within(accessGroup).queryByText(words.localHarnessAccessClaudeCode)).not.toBeInTheDocument()
    expect(within(accessGroup).getByText(words.localHarnessAccessCodex)).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: words.aiProviderAntigravity }))
    expect(within(accessGroup).queryByText(words.localHarnessAccessCodex)).not.toBeInTheDocument()
    expect(within(accessGroup).getByText(words.localHarnessAccessAntigravity)).toBeInTheDocument()
  })

  it('disables credential and model edits while still allowing review settings to close', async () => {
    Object.defineProperty(window, 'eidoDesktop', { configurable: true, value: true })
    seedModelLibrary()
    Object.defineProperty(window, 'eidoProfileReview', { configurable: true, value: true })
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        model: PROFILE_REVIEW_MODEL,
        models: [PROFILE_REVIEW_MODEL],
      },
    })
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <OverlayProvider>
        <SettingsModal onClose={onClose} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))

    expect(screen.getByLabelText(words.apiKeyLabel)).toBeDisabled()
    expect(screen.getByRole('radio', { name: /GPT 5\.6 Luna/i })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })).toBeDisabled()
    for (const input of screen.getByRole('dialog').querySelectorAll('input')) {
      expect(input).toBeDisabled()
    }
    for (const action of [words.modelLibraryPin, words.modelLibraryUnpin]) {
      for (const button of screen.getAllByRole('button', { name: new RegExp(`^${action} `) })) {
        expect(button).toBeDisabled()
      }
    }

    const dialog = screen.getByRole('dialog', { name: words.settings })
    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))
    fireEvent.transitionEnd(dialog.parentElement!, { propertyName: 'opacity' })
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it('navigates categories and saves the Idea system prompt', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <OverlayProvider>
        <SettingsModal onClose={onClose} />
      </OverlayProvider>,
    )

    const dialog = screen.getByRole('dialog', { name: words.settings })
    expect(within(dialog).getByRole('heading', { level: 2, name: words.settings }))
      .toBeInTheDocument()
    expect(within(dialog).queryByText('AI for this Idea.')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: words.settingsBoardNav }))
    expect(within(dialog).getByRole('heading', { name: words.settingsBoardTitle }))
      .toBeInTheDocument()
    expect(within(dialog).getByText(words.systemPromptHint))
      .toBeInTheDocument()
    expect(within(dialog).queryByText(
      'Add communication preferences, standing context, or facts about this Idea that should apply everywhere.',
    )).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Applied quietly to every run')).not.toBeInTheDocument()
    expect(within(dialog).queryByText(
      'Eido adds this before its run instructions. It stays out of card prompts and does not mark AI sources as changed.',
    )).not.toBeInTheDocument()

    const prompt = screen.getByLabelText(words.systemPromptLabel)
    expect(prompt).toHaveValue('Existing Idea context')

    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    expect(screen.getByLabelText(words.apiKeyLabel)).toBeInTheDocument()
    expect(screen.queryByLabelText(words.systemPromptLabel)).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Device')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Idea')).not.toBeInTheDocument()
    expect(dialog.querySelector('.e-chip--scope')).toBeNull()

    expect(within(dialog).getByRole('radiogroup', { name: words.reasoningEffort }))
      .toBeInTheDocument()
    expect(within(dialog).queryByText('Choose your OpenRouter access, available models, and default reasoning level.'))
      .not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: words.settingsBoardNav }))
    await user.clear(screen.getByLabelText(words.systemPromptLabel))
    await user.type(screen.getByLabelText(words.systemPromptLabel), 'Prefer short answers in Australian English.')
    const backdrop = screen.getByRole('dialog', { name: words.settings }).parentElement!
    const saveAndClose = screen.getByRole('button', { name: words.settingsSaveAndClose })
    expect(saveAndClose).toHaveClass('e-button', 'e-button--primary')
    await user.click(saveAndClose)

    expect(useGraph.getState().settings.systemPrompt).toBe('Prefer short answers in Australian English.')
    fireEvent.transitionEnd(backdrop, { propertyName: 'opacity' })
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it('presents Board controls as compact direct choices', async () => {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    const panel = screen.getByRole('main')
    panel.scrollTop = 180
    await user.click(screen.getByRole('button', { name: words.settingsBoardNav }))

    expect(panel.scrollTop).toBe(0)
    expect(screen.getByRole('heading', { name: words.settingsBoardTitle })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: words.themeLabel })).toBeNull()
    expect(screen.getByRole('spinbutton', { name: words.chainConfirmLabel })).toHaveValue(2)
    expect(screen.getByText('Ask before running more than 2 extra cards.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: words.chainConfirmIncrease })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: words.chainConfirmDecrease }))
    expect(screen.getByText('Ask before running more than 1 extra card.')).toBeInTheDocument()
    const compaction = screen.getByRole('radiogroup', { name: 'Compaction' })
    expect(within(compaction).getAllByRole('radio')).toHaveLength(3)
    expect(within(compaction).getByRole('radio', { name: /^Auto/ })).toBeChecked()
    expect(within(compaction).getByText('Keep full text; omit overflow if needed')).toBeInTheDocument()
    expect(within(compaction).getByText('Compact lighter context when needed')).toBeInTheDocument()
    expect(within(compaction).getByText('Compact lighter context to keep more room')).toBeInTheDocument()
    for (const [name, saved] of [
      [/^Off/, 'never'],
      [/^Early/, 'eager'],
      [/^Auto/, 'when-needed'],
    ] as const) {
      const radio = within(compaction).getByRole('radio', { name })
      await user.click(radio)
      expect(radio).toBeChecked()
      expect(useGraph.getState().settings.compactionMode).toBe(saved)
    }
    expect(screen.queryByText(/Running a card can also re-run/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/A big board can gather/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: words.settingsRendererCountersLabel })).toBeNull()
    expect(screen.queryByRole('switch', { name: words.settingsWireRecordLabel })).toBeNull()
  })

  it.each([false, true])('opens the injected setup only on Other apps (review = %s)', async (review) => {
    const user = userEvent.setup()
    Object.defineProperty(window, 'eidoDesktop', { configurable: true, value: true })
    Object.defineProperty(window, 'eidoProfileReview', { configurable: true, value: review })
    const bridge: EidoCliMcpBridge = {
      inspect: vi.fn(async () => ({
        ...createBrowserFallbackCliMcpSnapshot(),
        environment: 'packaged-desktop' as const,
        cliState: 'not-installed' as const,
        canInstallCommand: true,
        cliInvokeCommand: '/test/bin/eido',
      })),
      installCommand: vi.fn(),
      connectClient: vi.fn(),
      testConnection: vi.fn(),
    }
    render(<OverlayProvider><SettingsModal cliMcpBridge={bridge} onClose={vi.fn()} /></OverlayProvider>)
    expect(bridge.inspect).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Ask AI' }))
    expect(screen.getByRole('region', { name: 'Ask AI' })).toBeVisible()
    expect(bridge.inspect).not.toHaveBeenCalled()
    const connect = screen.getByRole('button', { name: 'Other apps' })
    await user.click(connect)
    expect(connect).toHaveAttribute('aria-pressed', 'true')
    const panel = within(screen.getByRole('region', { name: 'Other apps' }))
    expect(await panel.findByRole('heading', { name: words.cliMcpInstallTitle })).toBeVisible()
    expect(panel.getByText(/-- \/test\/bin\/eido mcp/)).toBeVisible()
    expect(panel.getByRole('radio', { name: 'Claude Code' })).toBeChecked()
    expect(bridge.inspect).toHaveBeenCalledTimes(1)
    const install = panel.getByRole('button', { name: 'Install eido' })
    const dialog = screen.getByRole('dialog')
    if (review) {
      expect(install).toBeDisabled()
      expect(panel.getByText(words.cliMcpReview)).toBeVisible()
      expect(dialog.querySelector('.e-button--primary')).toBeNull()
    } else {
      expect(install).toBeEnabled()
      expect([...dialog.querySelectorAll('.e-button--primary')]).toEqual([install])
    }
    await user.click(screen.getByRole('button', { name: 'Board' }))
    expect(screen.getByRole('button', { name: 'Done' })).toHaveClass('e-button--primary')
    expect(screen.queryByText(words.cliMcpInstallTitle)).toBeNull()
  })

  it('keeps Board Info in Diagnostics and moves command setup out', async () => {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('button', { name: words.settingsDiagnosticsNav }))

    expect(screen.queryByText('Local CLI & MCP')).toBeNull()
    expect(screen.queryByText(words.cliMcpInstallTitle)).toBeNull()
    expect(screen.getByRole('heading', { name: words.settingsBoardInfoTitle })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: words.settingsRendererCountersLabel })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: words.settingsWireRecordLabel })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: words.themeLabel })).toBeNull()
  })

  it('saves a backdrop dismissal and retires through the shared modal exit', async () => {
    const onClose = vi.fn()
    render(
      <OverlayProvider>
        <SettingsModal onClose={onClose} />
      </OverlayProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: words.settingsBoardNav }))
    fireEvent.change(screen.getByLabelText(words.systemPromptLabel), {
      target: { value: 'Keep the useful detail.' },
    })
    const dialog = screen.getByRole('dialog', { name: words.settings })
    const backdrop = dialog.parentElement!
    fireEvent.pointerDown(backdrop)

    await waitFor(() => {
      expect(useGraph.getState().settings.systemPrompt).toBe('Keep the useful detail.')
      expect(backdrop).toHaveAttribute('data-state', 'exiting')
    })
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.transitionEnd(backdrop, { propertyName: 'opacity' })
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(screen.queryByRole('dialog', { name: words.settings })).toBeNull()
  })
  it('says why a save failed and still lets every close path out', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const realSetApiKey = useGraph.getState().setApiKey
    onTestFinished(() => { useGraph.setState({ setApiKey: realSetApiKey }) })
    useGraph.setState({
      setApiKey: async () => { throw new Error('Local credential storage is unavailable') },
    })
    render(
      <OverlayProvider>
        <SettingsModal onClose={onClose} />
      </OverlayProvider>,
    )

    const dialog = screen.getByRole('dialog', { name: words.settings })
    const backdrop = dialog.parentElement!
    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    await user.type(screen.getByLabelText(words.apiKeyLabel), '-edited')
    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))

    expect(await screen.findByRole('alert')).toHaveTextContent(words.settingsSaveFailed)
    expect(backdrop).not.toHaveAttribute('data-state', 'exiting')

    await user.click(within(dialog).getByRole('button', { name: words.settingsClose }))

    await waitFor(() => expect(backdrop).toHaveAttribute('data-state', 'exiting'))
    fireEvent.transitionEnd(backdrop, { propertyName: 'opacity' })
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })
})

describe('SettingsModal Linkup key editor', () => {
  const STORED_KEY = 'stored-linkup-secret-998'

  afterEach(() => {
    cleanup()
    document.body.replaceChildren()
    Reflect.deleteProperty(window, 'eidoDesktop')
    Reflect.deleteProperty(window, 'eidoProfileReview')
    vi.unstubAllGlobals()
    resetOpenRouterCatalogForTests()
  })

  beforeEach(() => {
    localStorage.clear()
    resetOpenRouterCatalogForTests()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })))
    useGraph.setState({
      hydrated: false,
      currentIdeaId: null,
      apiKeyLocked: false,
      linkupKeyLocked: false,
      settings: {
        apiKey: 'local-key',
        linkupKey: STORED_KEY,
        model: 'openai/gpt-4o-mini',
        models: ['openai/gpt-4o-mini'],
        reasoningEffort: 'medium',
        systemPrompt: 'Existing Idea context',
      },
      linkupKeyPresent: true,
    })
  })

  async function openAiCategory() {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )
    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    return user
  }

  it('retries the failed key without rewriting the key that was saved', async () => {
    const { setApiKey, setLinkupKey } = useGraph.getState()
    onTestFinished(() => { useGraph.setState({ setApiKey, setLinkupKey }) })
    const writeOpenRouter = vi.fn(setApiKey)
    const writeLinkup = vi.fn(setLinkupKey).mockRejectedValueOnce(new Error('Storage unavailable'))
    useGraph.setState({ setApiKey: writeOpenRouter, setLinkupKey: writeLinkup })
    const user = await openAiCategory()
    await user.type(screen.getByLabelText(words.apiKeyLabel), '-new')
    await user.type(screen.getByLabelText(words.linkupKeyLabel), '-new')
    const done = screen.getByRole('button', { name: words.settingsSaveAndClose })
    await user.click(done)
    expect(await screen.findByRole('alert')).toHaveTextContent(words.settingsSaveFailed)
    await user.click(done)
    expect(writeOpenRouter).toHaveBeenCalledTimes(1)
    expect(writeLinkup).toHaveBeenCalledTimes(2)
    expect(useGraph.getState().settings.linkupKey).toBe(STORED_KEY + '-new')
  })

  it('edits and saves the device-local Linkup key', async () => {
    const user = await openAiCategory()

    const field = screen.getByLabelText(words.linkupKeyLabel) as HTMLInputElement
    expect(field).not.toHaveAttribute('data-locked')
    expect(field).not.toHaveAttribute('readonly')
    expect(field.value).toBe(STORED_KEY)
    expect(screen.getByText(words.settingsWebSearchHint)).toBeInTheDocument()
    expect(screen.getByText(words.linkupKeyHint)).toBeInTheDocument()

    await user.clear(field)
    await user.type(field, 'replacement-key')
    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))
    expect(useGraph.getState().settings.linkupKey).toBe('replacement-key')
  })

  it('shows keys loaded after opening Settings without replacing an in-progress edit', async () => {
    useGraph.setState((state) => ({ settings: { ...state.settings, apiKey: '', linkupKey: '' } }))
    const user = await openAiCategory()
    const openrouterField = screen.getByLabelText(words.apiKeyLabel)
    const linkupField = screen.getByLabelText(words.linkupKeyLabel)
    expect(openrouterField).toHaveValue('')
    await user.type(linkupField, 'lk-synthetic-edit')

    act(() => useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic-loaded', linkupKey: STORED_KEY },
    })))

    expect(openrouterField).toHaveValue('sk-synthetic-loaded')
    expect(linkupField).toHaveValue('lk-synthetic-edit')
    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))
    expect(useGraph.getState().settings).toMatchObject({
      apiKey: 'sk-synthetic-loaded',
      linkupKey: 'lk-synthetic-edit',
    })
  })

  it('keeps key editing disabled in profile review', async () => {
    Object.defineProperty(window, 'eidoDesktop', { configurable: true, value: true })
    Object.defineProperty(window, 'eidoProfileReview', { configurable: true, value: true })
    useGraph.setState({
      settings: {
        ...useGraph.getState().settings,
        model: PROFILE_REVIEW_MODEL,
        models: [PROFILE_REVIEW_MODEL],
      },
    })
    await openAiCategory()

    const field = screen.getByLabelText(words.linkupKeyLabel)
    expect(field).toBeDisabled()
    expect(field).not.toHaveAttribute('data-locked')
    expect(field).not.toHaveAttribute('aria-describedby')
  })

  it('offers the optional Linkup key without an account', async () => {
    await openAiCategory()

    const field = screen.getByLabelText(words.linkupKeyLabel) as HTMLInputElement
    expect(field).not.toHaveAttribute('data-locked')
    expect(field.value).toBe(STORED_KEY)
    expect(screen.getByText(words.linkupKeyGet)).toBeInTheDocument()
  })
})

describe('SettingsModal installed CLI providers', () => {
  const STORED_COMMAND = 'my-tuned-claude --flag '
  afterEach(() => {
    cleanup()
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    resetOpenRouterCatalogForTests()
  })

  beforeEach(() => {
    localStorage.clear()
    resetOpenRouterCatalogForTests()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })))
    useGraph.setState({
      hydrated: false,
      currentIdeaId: null,
      apiKeyLocked: false,
      linkupKeyLocked: false,
      settings: {
        apiKey: 'local-key',
        model: 'openai/gpt-4o-mini',
        models: ['openai/gpt-4o-mini'],
        reasoningEffort: 'medium',
        systemPrompt: 'Existing Idea context',
        harnesses: harnessCommands({ 'claude-code': STORED_COMMAND }),
      },
    })
  })

  async function openAiCategory() {
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <SettingsModal onClose={vi.fn()} />
      </OverlayProvider>,
    )
    await user.click(screen.getByRole('button', { name: words.settingsAiNav }))
    return user
  }

  it('saves an OpenRouter key with installed CLI providers available', async () => {
    const user = await openAiCategory()

    const keyField = screen.getByLabelText(words.apiKeyLabel)
    expect(keyField).toBeEnabled()
    expect(keyField).not.toHaveAttribute('data-locked')
    expect(keyField).not.toHaveAttribute('readonly')
    expect(screen.getByRole('radio', { name: words.aiProviderOpenRouter })).toBeEnabled()
    await user.clear(keyField)
    await user.type(keyField, 'replacement-openrouter-key')
    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))
    expect(useGraph.getState().settings.apiKey).toBe('replacement-openrouter-key')
    expect(useGraph.getState().settings.provider ?? 'openrouter').toBe('openrouter')
  })

  it('selects and edits an installed CLI provider', async () => {
    const user = await openAiCategory()

    await user.click(screen.getByRole('radio', { name: words.aiProviderClaudeCode }))
    const command = screen.getByLabelText(words.localHarnessCommandLabel) as HTMLInputElement
    expect(command).not.toHaveAttribute('data-locked')
    expect(command).not.toHaveAttribute('readonly')
    expect(command.value).toBe(STORED_COMMAND)

    await user.click(screen.getByRole('button', { name: words.settingsSaveAndClose }))
    expect(useGraph.getState().settings.provider).toBe('claude-code')
    expect(useGraph.getState().settings.harnesses?.['claude-code']?.command)
      .toBe(STORED_COMMAND.trim())
  })

  it('offers every installed CLI provider without an account', async () => {
    const user = await openAiCategory()

    const claude = screen.getByRole('radio', { name: words.aiProviderClaudeCode })
    expect(claude).toBeEnabled()
    await user.click(claude)
    expect(screen.getByLabelText(words.localHarnessCommandLabel)).not.toHaveAttribute('data-locked')
  })
})
