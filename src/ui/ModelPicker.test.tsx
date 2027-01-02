// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { useState } from 'react'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetOpenRouterCatalogForTests,
  seedOpenRouterCatalogForTests,
  type OpenRouterCatalogModel,
} from '../brain/openRouterCatalog'
import { words } from '../shared/words'
import { ModalShell, OverlayProvider } from './overlays'
import { FloatingPortalScope } from './primitives'
import { ModelPicker } from './ModelPicker'
import { OpenRouterModelList } from './OpenRouterModelList'

const NOW_SEC = Math.floor(Date.now() / 1000)

const CATALOG_MODELS: OpenRouterCatalogModel[] = [
  {
    id: 'openai/gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    vendor: 'openai',
    created: NOW_SEC - 2 * 86_400,
    contextLength: 1_050_000,
    promptPerMillion: 8,
    completionPerMillion: 24,
    supportsTools: true,
    supportsReasoning: true,
    supportsVision: true,
    isFree: false,
    isVariant: false,
    weeklyRank: 12,
    intelligenceIndex: 64,
  },
  {
    id: 'deepseek/deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    vendor: 'deepseek',
    created: NOW_SEC - 3 * 86_400,
    contextLength: 1_048_576,
    promptPerMillion: 0.034,
    completionPerMillion: 0.1,
    supportsTools: true,
    supportsReasoning: false,
    supportsVision: false,
    isFree: false,
    isVariant: false,
    weeklyRank: 2,
    intelligenceIndex: 41,
  },
  {
    id: 'anthropic/claude-fable-5.2',
    name: 'Claude Fable 5.2',
    vendor: 'anthropic',
    created: NOW_SEC - 40 * 86_400,
    contextLength: 200_000,
    promptPerMillion: 8,
    completionPerMillion: 24,
    supportsTools: true,
    supportsReasoning: true,
    supportsVision: true,
    isFree: false,
    isVariant: false,
    weeklyRank: 10,
    intelligenceIndex: 65,
  },
  {
    id: 'z-ai/glm-5.3:free',
    name: 'GLM 5.3',
    vendor: 'z-ai',
    created: NOW_SEC - 5 * 86_400,
    contextLength: 1_048_576,
    promptPerMillion: 0,
    completionPerMillion: 0,
    supportsTools: true,
    supportsReasoning: true,
    supportsVision: false,
    isFree: true,
    isVariant: true,
    weeklyRank: 40,
    intelligenceIndex: 32,
  },
]

beforeEach(() => {
  localStorage.clear()
  resetOpenRouterCatalogForTests()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  resetOpenRouterCatalogForTests()
})

const GEMINI = [
  { id: 'gemini-4-carbon-low', name: 'Gemini Carbon (Low)' },
  { id: 'gemini-4-carbon-medium', name: 'Gemini Carbon (Medium)' },
  { id: 'gemini-4-carbon-high', name: 'Gemini Carbon (High)' },
  { id: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)' },
  { id: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
  { id: 'gemini-4-neon-xhigh', name: 'Gemini Neon (XHigh)' },
]

describe('ModelPicker', () => {
  it('opens on Recommended with starred models on top and searches every model', async () => {
    seedOpenRouterCatalogForTests(CATALOG_MODELS)
    const onValueChange = vi.fn()
    const user = userEvent.setup()

    render(
      <FloatingPortalScope className="test-scope">
        <ModelPicker
          provider="openrouter"
          ariaLabel={words.modelLabel}
          emptyLabel={words.none}
          value="openai/gpt-5.6-luna"
          savedModels={['openai/gpt-5.6-luna']}
          pinnedModels={['openai/gpt-5.6-luna']}
          onValueChange={onValueChange}
        />
      </FloatingPortalScope>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Recommended', 'New', 'Free'])
    const rows = (group: string) => within(screen.getByRole('group', { name: group })).getAllByRole('option').map(row => row.getAttribute('aria-label'))
    expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['Starred', 'Recommended'])
    expect(rows('Starred')).toEqual(['GPT 5.6 Luna'])
    expect(rows('Recommended')).not.toContain('GPT 5.6 Luna')
    expect(rows('Recommended')).toContain('Claude Fable 5.2')
    expect(screen.queryByRole('group', { name: words.modelLibrarySectionInUse })).not.toBeInTheDocument()

    const search = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(search, 'fable')
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    expect(search).toHaveFocus()
    await user.click(screen.getByRole('option', { name: 'Claude Fable 5.2' }))
    expect(onValueChange).toHaveBeenCalledWith('anthropic/claude-fable-5.2')
  })

  it('lists only new or only free models in their own tabs', async () => {
    seedOpenRouterCatalogForTests(CATALOG_MODELS)
    const user = userEvent.setup()
    render(<FloatingPortalScope className="test-scope">
      <ModelPicker provider="openrouter" ariaLabel={words.modelLabel} emptyLabel={words.none}
        value="openai/gpt-5.6-luna" savedModels={['openai/gpt-5.6-luna']} onValueChange={vi.fn()} />
    </FloatingPortalScope>)
    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const names = () => screen.getAllByRole('option').map(option => option.getAttribute('aria-label'))
    await user.click(screen.getByRole('tab', { name: words.modelLibraryFilterFree }))
    expect(names()).toEqual(['GLM 5.3'])
    await user.click(screen.getByRole('tab', { name: words.modelLibraryFilterNew }))
    expect(names()).toContain('DeepSeek V4.1 Flash')
    expect(names()).not.toContain('GPT 5.6 Luna')
    expect(screen.getByText('$0.03 / $0.10')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    expect(screen.getByRole('tab', { name: words.modelLibraryFilterRecommended })).toHaveAttribute('aria-selected', 'true')
  })

  it('lets a user pick an arbitrary vendor/model slug directly from the search input', async () => {
    seedOpenRouterCatalogForTests(CATALOG_MODELS)
    const onValueChange = vi.fn()
    const user = userEvent.setup()

    render(
      <FloatingPortalScope className="test-scope">
        <ModelPicker
          provider="openrouter"
          ariaLabel={words.modelLabel}
          emptyLabel={words.none}
          value="openai/gpt-5.6-luna"
          savedModels={['openai/gpt-5.6-luna']}
          onValueChange={onValueChange}
        />
      </FloatingPortalScope>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const search = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(search, 'mistralai/mistral-large-3{Enter}')
    expect(onValueChange).toHaveBeenCalledWith('mistralai/mistral-large-3')
  })

  it('uses the plain Picker with zero OpenRouter requests for local CLI providers', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const onValueChange = vi.fn()
    const user = userEvent.setup()

    render(
      <FloatingPortalScope className="test-scope">
        <ModelPicker
          provider="claude-code"
          ariaLabel={words.modelLabel}
          emptyLabel={words.none}
          value="sonnet"
          savedModels={['sonnet', 'opus']}
          onValueChange={onValueChange}
        />
      </FloatingPortalScope>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    expect(screen.queryByRole('textbox', { name: words.modelLibrarySearchLabel })).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'Opus' }))
    expect(onValueChange).toHaveBeenCalledWith('opus')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fills the list from the installed tool and never asks for a model name', async () => {
    let answer!: (models: { id: string; name: string }[]) => void
    const models = vi.fn(() => new Promise<{ id: string; name: string }[]>(resolve => { answer = resolve }))
    vi.stubGlobal('eidoCliSetup', { request: vi.fn(), models })
    const onValueChange = vi.fn()
    const user = userEvent.setup()
    render(<FloatingPortalScope className="test-scope">
      <ModelPicker provider="codex" ariaLabel={words.modelLabel} emptyLabel={words.none}
        value="default" savedModels={['default']} onValueChange={onValueChange} />
    </FloatingPortalScope>)
    expect(models).not.toHaveBeenCalled()

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    expect(models).toHaveBeenCalledExactlyOnceWith('codex')
    expect(screen.getByRole('status')).toHaveTextContent(words.cliModelsLoading)
    await act(async () => answer([{ id: 'gpt-next', name: 'GPT Next' }]))
    expect(screen.queryByText(words.cliModelsLoading)).not.toBeInTheDocument()
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Default✓', 'GPT Next'])
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'GPT Next' }))
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('gpt-next')
  })

  it('offers the native reasoning ladder independently of model selection', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const onValueChange = vi.fn()
    const onReasoningEffortChange = vi.fn()
    const user = userEvent.setup()
    render(<FloatingPortalScope className="test-scope">
      <ModelPicker provider="codex" ariaLabel={words.modelLabel} emptyLabel={words.none}
        value="default" savedModels={['default']} onValueChange={onValueChange}
        reasoningEffort="medium" onReasoningEffortChange={onReasoningEffortChange} />
    </FloatingPortalScope>)

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    expect(screen.getAllByRole('radio').map(option => option.textContent)).toEqual([
      words.reasoningLow, words.reasoningMedium, words.reasoningHigh, words.reasoningVeryHigh,
    ])
    await user.click(screen.getByRole('radio', { name: words.reasoningHigh }))

    expect(onReasoningEffortChange).toHaveBeenCalledExactlyOnceWith('high')
    expect(onValueChange).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([['codex', 'xhigh', 'XHigh'], ['codex', 'veryHigh', 'XHigh'], ['claude-code', 'veryHigh', 'XHigh'], ['claude-code', 'xhigh', 'Max'], ['openrouter', 'veryHigh', 'Max']] as const)('shows %s saved as %s as %s, and a click on it changes nothing', async (provider, reasoningEffort, label) => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const onReasoningEffortChange = vi.fn()
    render(<FloatingPortalScope className="test-scope">
      <ModelPicker provider={provider} ariaLabel={words.modelLabel} emptyLabel={words.none}
        value="default" savedModels={['default']} onValueChange={vi.fn()}
        reasoningEffort={reasoningEffort} onReasoningEffortChange={onReasoningEffortChange} />
    </FloatingPortalScope>)
    const user = userEvent.setup()
    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const selected = within(screen.getByRole('radiogroup', { name: words.reasoningEffort })).getByRole('radio', { checked: true })
    expect(selected).toHaveTextContent(label)
    await user.click(selected)
    expect(onReasoningEffortChange.mock.calls.every(([next]) => next === reasoningEffort)).toBe(true)
  })

  it('names the highest Antigravity variant as the tool does', async () => {
    vi.stubGlobal('eidoCliSetup', { request: vi.fn(), models: async () => GEMINI })
    render(<FloatingPortalScope className="test-scope">
      <ModelPicker provider="antigravity" ariaLabel={words.modelLabel} emptyLabel={words.none}
        value="gemini-4-neon-xhigh" savedModels={['default']} onValueChange={vi.fn()} />
    </FloatingPortalScope>)
    await userEvent.setup().click(screen.getByRole('combobox', { name: words.modelLabel }))
    expect(await screen.findByRole('radio', { name: 'XHigh' })).toBeChecked()
  })

  it('changes the actual Antigravity model ID when switching reasoning levels', async () => {
    vi.stubGlobal('eidoCliSetup', { request: vi.fn(), models: async () => GEMINI })
    const onValueChange = vi.fn()
    const onReasoningEffortChange = vi.fn()
    const user = userEvent.setup()
    render(<FloatingPortalScope className="test-scope">
      <ModelPicker provider="antigravity" ariaLabel={words.modelLabel} emptyLabel={words.none}
        value="gemini-4-carbon-high" savedModels={['default']} onValueChange={onValueChange}
        reasoningEffort="medium" onReasoningEffortChange={onReasoningEffortChange} />
    </FloatingPortalScope>)

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    expect(await screen.findByRole('radio', { name: words.reasoningHigh })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(screen.queryByRole('radio', { name: words.reasoningVeryHigh })).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: words.reasoningLow }))

    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('gemini-4-carbon-low')
    expect(onReasoningEffortChange).not.toHaveBeenCalled()
  })

  it('offers native Antigravity families without guessing an effort for a custom model', async () => {
    vi.stubGlobal('eidoCliSetup', { request: vi.fn(), models: async () => GEMINI })
    const onValueChange = vi.fn()
    const user = userEvent.setup()
    render(<FloatingPortalScope className="test-scope">
      <ModelPicker provider="antigravity" ariaLabel={words.modelLabel} emptyLabel={words.none}
        value="private-model" savedModels={['default']} onValueChange={onValueChange}
        reasoningEffort="medium" onReasoningEffortChange={vi.fn()} />
    </FloatingPortalScope>)
    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    expect(screen.queryByRole('radiogroup', { name: words.reasoningEffort })).toBeNull()
    await user.click(await screen.findByRole('option', { name: 'Gemini Neon' }))
    expect(onValueChange).toHaveBeenCalledWith('gemini-4-neon-medium')
  })

  it('exposes the Reasoning segmented control inside the popover when wired', async () => {
    seedOpenRouterCatalogForTests(CATALOG_MODELS)
    const onValueChange = vi.fn()
    const onReasoningEffortChange = vi.fn()
    const user = userEvent.setup()

    render(
      <FloatingPortalScope className="test-scope">
        <ModelPicker
          provider="openrouter"
          ariaLabel={words.modelLabel}
          emptyLabel={words.none}
          value="openai/gpt-5.6-luna"
          savedModels={['openai/gpt-5.6-luna']}
          pinnedModels={['openai/gpt-5.6-luna']}
          onValueChange={onValueChange}
          reasoningEffort="medium"
          onReasoningEffortChange={onReasoningEffortChange}
        />
      </FloatingPortalScope>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const reasoningGroup = screen.getByRole('radiogroup', { name: words.reasoningEffort })
    expect(reasoningGroup).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: words.reasoningHigh }))
    expect(onReasoningEffortChange).toHaveBeenCalledWith('high')
    expect(onValueChange).not.toHaveBeenCalled()
  })

  it('keeps Reasoning below the status bar while OpenRouter models load', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const user = userEvent.setup()
    render(
      <FloatingPortalScope className="test-scope">
        <ModelPicker
          provider="openrouter"
          ariaLabel={words.modelLabel}
          emptyLabel={words.none}
          value="openai/gpt-5.6-luna"
          savedModels={['openai/gpt-5.6-luna']}
          onValueChange={vi.fn()}
          reasoningEffort="medium"
          onReasoningEffortChange={vi.fn()}
        />
      </FloatingPortalScope>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const statusBar = document.querySelector('.e-model-picker__foot')
    expect(statusBar).toBeInTheDocument()
    const reasoning = screen.getByRole('radiogroup', { name: words.reasoningEffort })
    expect(statusBar!.compareDocumentPosition(reasoning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('commits the exact pasted slug on Enter even when a saved model shares the prefix', async () => {
    seedOpenRouterCatalogForTests([
      ...CATALOG_MODELS,
      {
        id: 'vendor/model-large',
        name: 'Model Large',
        vendor: 'vendor',
        created: NOW_SEC - 10 * 86_400,
        contextLength: 128_000,
        promptPerMillion: 1,
        completionPerMillion: 3,
        supportsTools: true,
        supportsReasoning: false,
        supportsVision: false,
        isFree: false,
        isVariant: false,
        weeklyRank: 50,
        intelligenceIndex: null,
      },
    ])
    const onValueChange = vi.fn()
    const user = userEvent.setup()

    render(
      <FloatingPortalScope className="test-scope">
        <ModelPicker
          provider="openrouter"
          ariaLabel={words.modelLabel}
          emptyLabel={words.none}
          value="vendor/model-large"
          savedModels={['vendor/model-large']}
          pinnedModels={['vendor/model-large']}
          onValueChange={onValueChange}
        />
      </FloatingPortalScope>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const search = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(search, 'vendor/model{Enter}')
    expect(onValueChange).toHaveBeenCalledWith('vendor/model')
  })

  it('prefers literal exact catalog spelling over a pinned case collision and ignores passive hover on Enter', async () => {
    seedOpenRouterCatalogForTests([
      ...CATALOG_MODELS,
      {
        id: 'vendor/model',
        name: 'Catalog Model',
        vendor: 'vendor',
        created: NOW_SEC - 10 * 86_400,
        contextLength: 128_000,
        promptPerMillion: 1,
        completionPerMillion: 3,
        supportsTools: true,
        supportsReasoning: false,
        supportsVision: false,
        isFree: false,
        isVariant: false,
        weeklyRank: 50,
        intelligenceIndex: null,
      },
    ])
    const onValueChange = vi.fn()
    const user = userEvent.setup()

    render(
      <FloatingPortalScope className="test-scope">
        <ModelPicker
          provider="openrouter"
          ariaLabel={words.modelLabel}
          emptyLabel={words.none}
          value="Vendor/Model"
          savedModels={['Vendor/Model']}
          pinnedModels={['Vendor/Model']}
          onValueChange={onValueChange}
        />
      </FloatingPortalScope>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const search = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    await user.type(search, 'vendor/model')

    const pinnedVariant = screen.getByRole('option', { name: 'Model' })
    await user.hover(pinnedVariant)
    await user.keyboard('{Enter}')
    expect(onValueChange).toHaveBeenCalledWith('vendor/model')
  })

  it('renders inside a modal floating layer with pointer events restored for selection and reasoning', async () => {
    const overlaysCss = readFileSync('src/styles/006-overlays.css', 'utf8')
    expect(overlaysCss).toMatch(/\.e-modal-floating-layer\s*>\s*\.e-model-picker__popover[\s\S]*pointer-events:\s*auto/)

    seedOpenRouterCatalogForTests(CATALOG_MODELS)
    const onValueChange = vi.fn()
    const onReasoningEffortChange = vi.fn()
    const user = userEvent.setup()

    render(
      <OverlayProvider>
        <ModalShell open title="Group details" dismissOnBackdrop={false} onDismiss={vi.fn()}>
          <ModelPicker
            provider="openrouter"
            ariaLabel={words.modelLabel}
            emptyLabel={words.none}
            value="openai/gpt-5.6-luna"
            savedModels={['openai/gpt-5.6-luna']}
            pinnedModels={['openai/gpt-5.6-luna']}
            onValueChange={onValueChange}
            reasoningEffort="medium"
            onReasoningEffortChange={onReasoningEffortChange}
          />
        </ModalShell>
      </OverlayProvider>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const popover = document.querySelector('.e-modal-floating-layer > .e-model-picker__popover')
    expect(popover).not.toBeNull()

    await user.click(screen.getByRole('radio', { name: words.reasoningHigh }))
    expect(onReasoningEffortChange).toHaveBeenCalledWith('high')

    await user.type(screen.getByRole('textbox', { name: words.modelLibrarySearchLabel }), 'fable')
    await user.click(screen.getByRole('option', { name: 'Claude Fable 5.2' }))
    expect(onValueChange).toHaveBeenCalledWith('anthropic/claude-fable-5.2')
  })

  it('omits the selected checkmark, keeps one unified row hover, and anchors scroll when starring a model', async () => {
    const primitivesCss = readFileSync('src/styles/005-primitives.css', 'utf8')
    expect(primitivesCss).not.toContain('.e-model-row__check')
    expect(primitivesCss).toMatch(/\.e-model-row__option:hover[^{]*\{[^}]*background:\s*transparent/)
    expect(primitivesCss).toMatch(/\.e-model-row__pin:hover:not\(:disabled\)\s*\{[^}]*background:\s*transparent/)

    seedOpenRouterCatalogForTests(CATALOG_MODELS)
    const user = userEvent.setup()

    function StatefulPicker() {
      const [pinned, setPinned] = useState<readonly string[]>(['openai/gpt-5.6-luna'])
      return (
        <FloatingPortalScope className="test-scope">
          <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <OpenRouterModelList
            mode="settings"
            ariaLabel={words.modelLabel}
            value="openai/gpt-5.6-luna"
            savedModels={pinned}
            pinnedModels={pinned}
            onSelect={vi.fn()}
            onTogglePin={(slug) => {
              setPinned((prev) => (prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug]))
            }}
          />
          </div>
        </FloatingPortalScope>
      )
    }

    render(<StatefulPicker />)

    expect(document.querySelector('.e-model-row__check')).toBeNull()
    expect(screen.queryByText('✓')).not.toBeInTheDocument()

    const list = screen.getByTestId('scroller')
    list.scrollTop = 120
    const row = screen.getByRole('radio', { name: /DeepSeek V4\.1 Flash/ }).closest('.e-model-row')!
    let calls = 0
    vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => {
      calls += 1
      const top = calls === 1 ? 240 : 304
      return {
        top,
        bottom: top + 60,
        left: 0,
        right: 400,
        width: 400,
        height: 60,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }
    })

    const scrollIntoViewSpy = vi.fn()
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy
    try {
      const starBtn = screen.getByRole('button', { name: `${words.modelLibraryPin} DeepSeek V4.1 Flash` })
      await user.click(starBtn)
      expect(list.scrollTop).toBe(184)
      expect(scrollIntoViewSpy).not.toHaveBeenCalled()

      const pinnedGroup = screen.getByRole('group', { name: words.modelLibrarySectionPinned })
      const followingPinnedRow = pinnedGroup.querySelectorAll('.e-model-row')[1]!
      let unpinCalls = 0
      vi.spyOn(followingPinnedRow, 'getBoundingClientRect').mockImplementation(() => {
        unpinCalls += 1
        const top = unpinCalls === 1 ? 180 : 116
        return {
          top,
          bottom: top + 60,
          left: 0,
          right: 400,
          width: 400,
          height: 60,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }
      })
      const firstUnstarBtn = pinnedGroup.querySelectorAll<HTMLButtonElement>('.e-model-row__pin')[0]!
      await user.click(firstUnstarBtn)
      expect(list.scrollTop).toBe(120)
      expect(scrollIntoViewSpy).not.toHaveBeenCalled()
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    }
  })

  it('resets scroll to top on search changes and scrolls active option on Home even at index 0', async () => {
    seedOpenRouterCatalogForTests(CATALOG_MODELS)
    const user = userEvent.setup()

    render(
      <FloatingPortalScope className="test-scope">
        <ModelPicker
          provider="openrouter"
          ariaLabel={words.modelLabel}
          emptyLabel={words.none}
          value="openai/gpt-5.6-luna"
          savedModels={['openai/gpt-5.6-luna']}
          pinnedModels={['openai/gpt-5.6-luna']}
          onValueChange={vi.fn()}
        />
      </FloatingPortalScope>,
    )

    await user.click(screen.getByRole('combobox', { name: words.modelLabel }))
    const search = screen.getByRole('textbox', { name: words.modelLibrarySearchLabel })
    const list = screen.getByRole('listbox', { name: words.modelLabel })

    const scrollSpy = vi.fn()
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollSpy
    try {
      await user.keyboard('{End}')
      list.scrollTop = 400
      scrollSpy.mockClear()

      await user.type(search, 'Claude')
      expect(list.scrollTop).toBe(0)
      expect(scrollSpy).toHaveBeenCalled()

      list.scrollTop = 250
      scrollSpy.mockClear()
      await user.keyboard('{Home}')
      expect(scrollSpy).toHaveBeenCalled()

      scrollSpy.mockClear()
      await user.keyboard('{ArrowDown}')
      expect(scrollSpy).toHaveBeenCalled()
      scrollSpy.mockClear()
      await user.keyboard('{End}')
      expect(scrollSpy).toHaveBeenCalled()

      list.scrollTop = 260
      scrollSpy.mockClear()
      await user.click(screen.getByRole('button', { name: words.modelLibraryClearSearch }))
      expect(list.scrollTop).toBe(0)
      expect(scrollSpy).toHaveBeenCalled()
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    }
  })
})
