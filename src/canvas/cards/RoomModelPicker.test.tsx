// @vitest-environment jsdom

import { useRef, useState } from 'react'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LOCAL_HARNESS_SETTINGS } from '../../brain/aiProviderTypes'
import { readAskV3State } from '../../brain/askMode'
import { resolveCardAiSettings } from '../../brain/cardAiSettings'
import { resetOpenRouterCatalogForTests, seedOpenRouterCatalogForTests } from '../../brain/openRouterCatalog'
import { useGraph } from '../../graph/store'
import { words } from '../../shared/words'
import { FloatingPortalScope } from '../../ui/primitives'
import { checkAi } from '../aiConnectionStatus'
import { changeBoardFolders } from '../useBoardFolders'
import { RoomModelPicker } from './RoomModelPicker'

const initial = useGraph.getState()

function primary() {
  const { cards, settings } = useGraph.getState()
  return resolveCardAiSettings(cards[0], settings)
}

function renderPrimary() {
  render(<FloatingPortalScope className="test-scope">
    <RoomModelPicker cardId="ask" ariaLabel="Model" />
  </FloatingPortalScope>)
  return screen.getByRole('combobox', { name: 'Model' })
}

const LISTED: Record<string, { id: string; name: string }[]> = {
  codex: [{ id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol' }],
  antigravity: [{ id: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)' }],
}

describe('Ask AI model picker', () => {
  beforeEach(() => {
    useGraph.setState({
      hydrated: false,
      cards: [
        { id: 'ask', kind: 'askAi', blocks: [], position: { x: 0, y: 0 }, model: 'default' },
        { id: 'note', kind: 'note', blocks: [], position: { x: 0, y: 0 } },
      ],
      connections: [{
        id: 'source', from: { cardId: 'note' }, to: { cardId: 'ask' }, strength: 'strong',
        polarity: 'helps', role: 'feeds', meta: { aiParticipant: { model: 'default' } },
      }],
      outputs: [], runs: [], intentLog: [], undoStack: [], redoStack: [],
      settings: {
        ...initial.settings, provider: 'codex', providerModels: undefined, model: 'default',
        models: ['default', 'gpt-5.6-sol'], reasoningEffort: 'medium',
      },
    })
  })
  afterEach(() => {
    cleanup()
    useGraph.setState(initial, true)
    vi.unstubAllGlobals()
    resetOpenRouterCatalogForTests()
  })

  it('distinguishes identical model aliases and commits the provider and effort together', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const user = userEvent.setup()
    const trigger = renderPrimary()
    expect(trigger).toHaveTextContent('Codex')
    await user.click(trigger)
    await user.click(screen.getByRole('radio', { name: 'Claude Code' }))
    await user.click(screen.getByRole('radio', { name: words.reasoningHigh }))
    expect(primary()).toMatchObject({ provider: 'codex', model: 'default', reasoningEffort: 'medium' })
    await user.click(screen.getByRole('option', { name: 'Default' }))
    expect(trigger).toHaveTextContent('Claude Code')
    expect(primary()).toMatchObject({ provider: 'claude-code', model: 'default', reasoningEffort: 'high' })
    expect(useGraph.getState().connections[0]?.meta?.aiParticipant?.provider).toBe('codex')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps Board folders out of the model trigger and menu when the workspace changes', async () => {
    const user = userEvent.setup()
    useGraph.setState({ currentIdeaId: 'picker-board' })
    vi.stubGlobal('eidoWorkspaces', {
      boardFolders: async () => ({ workspaceId: 'folder-ref', folders: [{ name: 'Studio' }] }),
      addBoardFolder: vi.fn(), removeBoardFolder: vi.fn(),
    })
    vi.stubGlobal('fetch', vi.fn())
    seedOpenRouterCatalogForTests([])
    const trigger = renderPrimary()
    expect(trigger).toHaveAccessibleDescription('Codex · Agent')
    expect(trigger).toHaveTextContent(/^Codex$/)
    await act(async () => changeBoardFolders('picker-board', { kind: 'load' }))
    expect(trigger).toHaveAccessibleDescription('Codex · Agent')
    expect(trigger).toHaveTextContent(/^Codex$/)
    await user.click(trigger)
    expect(screen.queryByText(/folder|Studio/i)).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'OpenRouter' }))
    expect(screen.queryByText(/folder|Studio/i)).not.toBeInTheDocument()
    expect(trigger).toHaveTextContent('Codex')
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    expect(primary().provider).toBe('codex')
  })

  it('adds a starred model to Starred without choosing it', async () => {
    const user = userEvent.setup()
    seedOpenRouterCatalogForTests([])
    useGraph.setState(state => ({
      cards: state.cards.map(card => card.id === 'ask' ? { ...card, model: 'vendor/in-use' } : card),
      settings: { ...state.settings, provider: 'openrouter', apiKey: 'test', model: 'vendor/in-use',
        models: ['vendor/in-use', 'vendor/kept'], recommendedModelCatalog: ['vendor/kept'] },
    }))
    const trigger = renderPrimary()
    await user.click(trigger)
    const inUse = within(screen.getByRole('group', { name: words.modelLibrarySectionInUse }))
    const star = inUse.getByRole('button', { pressed: false })
    const mine = () => within(screen.getByRole('group', { name: words.modelLibrarySectionPinned }))
    expect(mine().getAllByRole('option')).toHaveLength(1)
    expect(mine().getByRole('button')).toBeDisabled()
    await user.click(star)
    expect(mine().getAllByRole('option')).toHaveLength(2)
    expect(screen.queryByRole('group', { name: words.modelLibrarySectionInUse })).not.toBeInTheDocument()

    await user.type(screen.getByRole('textbox', { name: words.modelLibrarySearchLabel }), 'vendor/other')
    await user.click(screen.getByRole('button', { name: words.modelLibraryPin + ' vendor/other' }))
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(primary().model).toBe('vendor/in-use')
    await user.keyboard('{Escape}{Escape}')
    await user.click(trigger)
    expect(mine().getAllByRole('option')).toHaveLength(3)
    expect(useGraph.getState().settings.recommendedModelCatalog).toEqual(['vendor/kept', 'vendor/in-use', 'vendor/other'])
    await user.click(mine().getAllByRole('button')[2])
    expect(mine().getAllByRole('option')).toHaveLength(2)
  })

  it('returns to the saved provider on Escape and supports keyboard selection', async () => {
    vi.stubGlobal('eidoCliSetup', { request: vi.fn(), models: async (provider: string) => LISTED[provider] ?? [] })
    const user = userEvent.setup()
    const trigger = renderPrimary()
    await user.click(trigger)
    await user.click(screen.getByRole('radio', { name: 'Claude Code' }))
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('radio', { name: 'Codex' })).toHaveAttribute('aria-checked', 'true')
    await user.keyboard('{ArrowDown}{Enter}')
    expect(primary()).toMatchObject({ provider: 'codex', model: 'gpt-5.6-sol' })
  })

  it('changes OpenRouter reasoning for one Ask without changing other Asks or the Board default', async () => {
    const user = userEvent.setup()
    seedOpenRouterCatalogForTests([])
    vi.stubGlobal('fetch', vi.fn())
    const state = useGraph.getState()
    const model = 'openai/gpt-5.6-luna'
    useGraph.setState({
      cards: [{ ...state.cards[0], model }, { ...state.cards[0], id: 'other', model }],
      connections: [],
      settings: { ...state.settings, provider: 'openrouter', model, models: [model] },
    })
    await user.click(renderPrimary())
    await user.click(screen.getByRole('radio', { name: words.reasoningHigh }))
    const { cards, settings } = useGraph.getState()
    expect(primary().reasoningEffort).toBe('high')
    expect(screen.getByRole('radio', { name: words.reasoningHigh })).toBeChecked()
    expect(settings.reasoningEffort).toBe('medium')
    expect(resolveCardAiSettings(cards[1], settings).reasoningEffort).toBe('medium')
  })

  it.each([false, true])('requires connecting a paused provider before choosing its model (adding = %s)', async adding => {
    const user = userEvent.setup()
    const onConnect = vi.fn()
    const onSelect = vi.fn()
    vi.stubGlobal('eidoCliSetup', { request: vi.fn() })
    useGraph.setState(({ settings }) => ({
      settings: { ...settings, harnesses: {
        ...DEFAULT_LOCAL_HARNESS_SETTINGS, 'claude-code': { command: 'claude', paused: true },
      } },
    }))
    render(<FloatingPortalScope className="test-scope">
      <RoomModelPicker cardId="ask" ariaLabel="Model" adding={adding}
        onSelect={adding ? onSelect : undefined} onConnectAI={adding ? undefined : onConnect} />
    </FloatingPortalScope>)
    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('radio', { name: 'Claude Code' }))
    expect(screen.queryByRole('option', { name: 'Opus' })).toBeNull()
    expect(screen.queryByRole('radio', { name: words.reasoningHigh })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Connect Claude Code' }))
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false')
    if (adding) expect(useGraph.getState()).toMatchObject({ keyPromptOpen: true, settingsIntent: 'ai' })
    else expect(onConnect).toHaveBeenCalledTimes(1)
    expect(onSelect).not.toHaveBeenCalled()
    expect(primary()).toMatchObject({ provider: 'codex', model: 'default' })
  })

  it('offers a single Choose AI action on desktop before setup', async () => {
    const user = userEvent.setup()
    const onConnectAI = vi.fn()
    const request = vi.fn()
    vi.stubGlobal('eidoCliSetup', { request })
    useGraph.getState().setCardAiModel('ask', 'openai/gpt-5.6-luna', 'openrouter')
    render(<RoomModelPicker cardId="ask" ariaLabel="Model" onConnectAI={onConnectAI} />)
    expect(screen.queryByRole('combobox')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Choose AI' }))
    expect(onConnectAI).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
  })

  it('shows models again after reconnecting in Settings without additional account checks', async () => {
    const user = userEvent.setup()
    const request = vi.fn().mockResolvedValueOnce('signed-out').mockResolvedValueOnce('ready')
    vi.stubGlobal('eidoCliSetup', { request })
    await checkAi('codex')
    const trigger = renderPrimary()
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    await user.click(screen.getByRole('button', { name: 'Connect Codex' }))
    await checkAi('codex')
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-haspopup', 'listbox')
    expect(screen.getByRole('option', { name: 'Default' })).toBeVisible()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('uses the Add AI anchor without a second trigger or edits to the primary AI', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    function AddAI() {
      const ref = useRef<HTMLButtonElement>(null)
      const [open, setOpen] = useState(false)
      return <FloatingPortalScope className="test-scope">
        <button type="button" ref={ref} onClick={() => setOpen(true)}>Add AI</button>
        <RoomModelPicker cardId="ask" ariaLabel="Models" onSelect={onSelect} adding
          open={open} onOpenChange={setOpen} externalAnchorRef={ref} hideTrigger />
      </FloatingPortalScope>
    }
    render(<AddAI />)
    const add = screen.getByRole('button', { name: 'Add AI' })
    await user.click(add)
    expect(screen.queryByRole('combobox')).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'Claude Code' }))
    await user.click(screen.getByRole('option', { name: 'Opus' }))
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('opus', 'claude-code', 'medium')
    expect(add).toHaveFocus()
    expect(primary()).toMatchObject({ provider: 'codex', model: 'default' })
  })

  it.each(['wire:source', 'second'])('changes only the chosen participant (%s)', async id => {
    vi.stubGlobal('eidoCliSetup', { request: vi.fn(), models: async (provider: string) => LISTED[provider] ?? [] })
    const participant = { id, model: 'default' }
    const user = userEvent.setup()
    if (id === 'second') useGraph.getState().updateAskV3State('ask', room => ({
      ...room, standaloneParticipants: [participant],
    }))
    render(<FloatingPortalScope className="test-scope">
      <RoomModelPicker cardId="ask" participant={participant} ariaLabel="Participant model" />
    </FloatingPortalScope>)
    await user.click(screen.getByRole('combobox', { name: 'Participant model' }))
    await user.click(screen.getByRole('radio', { name: 'Antigravity' }))
    await user.click(await screen.findByRole('option', { name: 'Gemini Neon' }))
    const { connections, cards } = useGraph.getState()
    const chosen = id === 'second' ? readAskV3State(cards[0]?.meta).standaloneParticipants[0]
      : connections[0]?.meta?.aiParticipant
    expect(chosen).toMatchObject({ provider: 'antigravity', model: 'gemini-4-neon-medium' })
    expect(primary()).toMatchObject({ provider: 'codex', model: 'default' })
  })
})
