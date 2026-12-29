// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const boundary = vi.hoisted(() => ({
  resolveEngineAiAccess: vi.fn(),
  streamCompletionWithAccess: vi.fn(),
}))

vi.mock('../brain/aiAccess', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../brain/aiAccess')>()),
  resolveEngineAiAccess: boundary.resolveEngineAiAccess,
}))

vi.mock('../brain/openRouter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../brain/openRouter')>()),
  streamCompletionWithAccess: boundary.streamCompletionWithAccess,
}))

import * as clipboard from '../shared/clipboardText'
import {
  ASK_V3_META_KEY,
  readAskV3State,
  roomParticipants,
  type AskV3State,
  type DebateParticipant,
  type InlineChatMessage,
} from '../brain/askMode'
import { ANSWER_TASK_FALLBACK, CHAT_TRANSCRIPT_HEADING, SHARED_CARDS_HEADING } from '../brain/askV3Prompt'
import { isAskV3Running } from '../brain/askV3Runner'
import { roomGuidance } from '../brain/roomMentions'
import { type CompiledInstruction } from '../brain/compiler'
import { compactionFingerprint, gatherConnectedThoughtWithCachedSummaries } from '../brain/contextCompaction'
import { budgetFor } from '../brain/modelWindows'
import { groupDigestCacheKey } from '../brain/groupDigestFreshness'
import { membersOf } from '../graph/graphHelpers'
import { useGraph } from '../graph/store'
import { unavailableAssetUrl } from '../graph/unreadable'
import { DEFAULT_COMPACTION_MODE, type Card, type Connection, type Output, type SavedBoard } from '../graph/types'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { resetOpenRouterCatalogForTests, seedOpenRouterCatalogForTests } from '../brain/openRouterCatalog'
import { createSeedMod } from '../mods/seeds'
import {
  chatHistoryLabel,
  contextGoToCardLabel,
  contextGroupModeLabel,
  contextHeldBackLine,
  contextImagesNotSentLine,
  contextRemoveConnectionLabel,
  contextStrengthLabel,
  words,
} from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { AskContextPeek } from './AskContextPeek'
import { ContextPeek, modelShortName, type LiveAskContext } from './ContextPeek'

const originalReorderContextItems = useGraph.getState().reorderContextItems
const originalSetConnectionStrength = useGraph.getState().setConnectionStrength
const fetchSpy = vi.fn(async () => {
  throw new Error('Network is disabled in Context tests')
})

function card(id: string, kind: Card['kind'], text: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-block`, text }],
    position: { x: 0, y: 0 },
    ...extra,
  }
}

function note(id: string, title: string, text: string, extra: Partial<Card> = {}): Card {
  return card(id, 'note', text, { title, ...extra })
}

function feed(id: string, from: string, to: string, extra: Partial<Connection> = {}): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: to },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
    ...extra,
  }
}

function ask(state: Partial<AskV3State> = {}, text = '', extra: Partial<Card> = {}): Card {
  return card('ask', 'askAi', text, { ...extra, meta: { [ASK_V3_META_KEY]: state } })
}

function seat(id: string, model: string, noteId?: string): DebateParticipant {
  return noteId ? { id, noteId, model, auto: false } : { id, model, auto: false }
}

function chatMessage(id: string, role: InlineChatMessage['role'], text: string, extra: Partial<InlineChatMessage> = {}): InlineChatMessage {
  return { id, role, text, createdAt: '2026-01-01T00:00:00.000Z', ...extra }
}

function seed(cards: Card[], connections: Connection[] = []) {
  useGraph.setState({ cards, connections })
}

function renderInApp(children: ReactNode) {
  const appRoot = document.createElement('div')
  appRoot.id = 'root'
  document.body.append(appRoot)
  return render(<OverlayProvider>{children}</OverlayProvider>, { container: appRoot })
}

function openAsk(activeDraft = '') {
  return renderInApp(<AskContextPeek askAiCardId="ask" activeDraft={activeDraft} onClose={vi.fn()} />)
}

function closeAll() {
  cleanup()
  document.body.replaceChildren()
}

function resetStore() {
  useGraph.setState((state) => ({
    currentIdeaId: null,
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    compactionSummaries: [],
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    activeTool: 'pan',
    cardFocusRequest: null,
    settings: {
      ...state.settings,
      provider: 'openrouter',
      systemPrompt: '',
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      recommendedModelCatalog: ['openai/gpt-5', 'anthropic/claude-sonnet-4'],
      reasoningEffort: 'medium',
      compactionMode: 'when-needed',
      linkupKey: '',
    },
    linkupKeyPresent: false,
    reorderContextItems: originalReorderContextItems,
    setConnectionStrength: originalSetConnectionStrength,
  }))
}

beforeEach(() => {
  resetStore()
  boundary.resolveEngineAiAccess.mockReset()
  boundary.streamCompletionWithAccess.mockReset()
  fetchSpy.mockClear()
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  closeAll()
})

function dialog() {
  return screen.getByRole('dialog', { name: words.peekTitle })
}

function headerCount() {
  return dialog().querySelector('.context-peek__count')?.textContent
}

function section(name: string) {
  return within(dialog()).getByRole('region', { name })
}

function sectionCount(name: string) {
  return section(name).querySelector(':scope > .context-surface__section-head .context-surface__section-count')?.textContent
}

function slot(key: string) {
  return document.querySelector<HTMLElement>(`li.context-surface__row-slot[data-row-key="${key}"]`)
}

function row(key: string) {
  const found = slot(key)?.querySelector<HTMLElement>(':scope > .context-item')
  if (!found) throw new Error(`No Context row ${key}`)
  return found
}

function disclosure(item: HTMLElement) {
  return item.querySelector<HTMLButtonElement>(':scope > .context-item__head > .context-item__disclosure')!
}

function goTo(item: HTMLElement) {
  return item.querySelector<HTMLButtonElement>(':scope > .context-item__head .context-item__go-to')
}

function groupCountBadge(item: HTMLElement) {
  return item.querySelector(':scope > .context-item__head .context-item__count')?.textContent
}

function groupModeControl(item: HTMLElement) {
  return item.querySelector<HTMLElement>(
    ':scope > .context-item__head .context-item__group-mode, :scope > .context-item__head .context-item__group-mode-static',
  )
}

function title(item: HTMLElement) {
  return item.querySelector(':scope > .context-item__head .context-item__title')?.textContent
}

function secondary(item: HTMLElement) {
  return item.querySelector(':scope > .context-item__head .context-item__secondary')?.textContent
}

function rootKeys(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll<HTMLElement>('ul.context-list > li.context-surface__row-slot'),
    (item) => item.dataset.rowKey,
  )
}

function childKeys(key: string) {
  return Array.from(
    slot(key)?.querySelectorAll<HTMLElement>(':scope > .context-list__children > li.context-surface__row-slot') ?? [],
    (item) => item.dataset.rowKey,
  )
}

function rawText() {
  return dialog().querySelector('pre.context-surface__raw-text')?.textContent
}

function rawRegion() {
  return within(dialog()).getByRole('region', { name: words.peekRawLabel })
}

async function showPrompt(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(dialog()).getByRole('radio', { name: words.askAiHeading }))
  return rawRegion()
}

async function showOverview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(dialog()).getByRole('radio', { name: words.peekOverview }))
}

function speakerPicker() {
  return within(dialog()).getByRole('radiogroup', { name: words.peekSpeakerPrompt })
}

async function chooseSpeaker(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(within(speakerPicker()).getByRole('radio', { name: label }))
}

function previewBoard(): SavedBoard {
  const state = useGraph.getState()
  return {
    ...state.snapshot(),
    aiSettings: {
      model: state.settings.model,
      models: state.settings.models,
      reasoningEffort: state.settings.reasoningEffort ?? 'medium',
      provider: state.settings.provider ?? 'openrouter',
      systemPrompt: state.settings.systemPrompt,
      compactionMode: state.settings.compactionMode ?? DEFAULT_COMPACTION_MODE,
    },
  }
}

function compileAsk(): CompiledInstruction {
  const state = useGraph.getState()
  return gatherConnectedThoughtWithCachedSummaries(previewBoard(), 'ask', {
    budgetTokens: budgetFor(state.settings.model, state.settings.provider ?? 'openrouter'),
    mode: state.settings.compactionMode ?? DEFAULT_COMPACTION_MODE,
  })
}

function liveFor(activeDraft = ''): LiveAskContext {
  const state = useGraph.getState()
  const board = previewBoard()
  const askCard = board.cards.find((candidate) => candidate.id === 'ask')
  const model = askCard?.model || state.settings.model
  const askState = readAskV3State(askCard?.meta, {
    primaryModel: model,
    pinnedModels: state.settings.recommendedModelCatalog,
    savedModels: state.settings.models,
    provider: state.settings.provider ?? 'openrouter',
  })
  return {
    board,
    askAiCardId: 'ask',
    state: askState,
    participants: askCard ? roomParticipants(board, askCard, askState, model) : [],
    activeDraft,
    model,
    systemPrompt: state.settings.systemPrompt ?? '',
  }
}

function expectNoAiWork() {
  expect(boundary.resolveEngineAiAccess).not.toHaveBeenCalled()
  expect(boundary.streamCompletionWithAccess).not.toHaveBeenCalled()
  expect(fetchSpy).not.toHaveBeenCalled()
  expect(isAskV3Running('ask')).toBe(false)
}

describe('Answer mode', () => {
  const versions = [
    { id: 'v1', number: 1, text: 'First answer.', prompt: 'First prompt', model: 'default/model', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'v2', number: 2, text: 'Second answer.', prompt: 'Second prompt', model: 'default/model', createdAt: '2026-01-02T00:00:00.000Z' },
    { id: 'v3', number: 3, text: 'Blank prompt answer.', prompt: '   ', model: 'default/model', createdAt: '2026-01-03T00:00:00.000Z' },
  ]

  function taskText() {
    const region = within(dialog()).queryByRole('region', { name: words.peekTask })
    return region?.querySelector('.context-surface__task')?.textContent ?? null
  }

  it('omits the Task panel and shows the quiet empty state when nothing is written or connected', async () => {
    const user = userEvent.setup()
    seed([ask({ mode: 'answer' }, '   ')])
    openAsk()
    expect(within(dialog()).queryByRole('region', { name: words.peekTask })).toBeNull()
    expect(within(dialog()).getByText(words.peekNothing)).toBeVisible()
    expect(headerCount()).toBe('0')
    expect(within(dialog()).queryByText(/Summarise the connected notes/)).toBeNull()
    await showPrompt(user)
    expect(rawText()).toBe(`## TASK\n${ANSWER_TASK_FALLBACK}`)
    expectNoAiWork()
  })

  it('marks what was left out because Eido could not read it, and says why', async () => {
    const user = userEvent.setup()
    const lost = note('lost', 'Old plan', '', { blocks: [], meta: { unreadable: { reason: 'damaged', records: [] } } })
    const partly = note('partly', 'Mood board', 'Warm colours.', { assets: [{
      id: 'gone', kind: 'image', name: 'gone.png', mimeType: 'image/png', size: 3, createdAt: '',
      dataUrl: unavailableAssetUrl('e'.repeat(64)),
    }] })
    seed([ask({ mode: 'answer' }), lost, partly], [feed('w-lost', 'lost', 'ask'), feed('w-partly', 'partly', 'ask')])
    openAsk()
    expect(within(dialog()).getByText(words.leftOutOfContext)).toBeVisible()
    expect(within(dialog()).getByText(words.partlyLeftOutOfContext)).toBeVisible()
    await showPrompt(user)
    expect(rawText()).toContain("this card's saved data is damaged")
    expect(rawText()).toContain('picture "gone.png"')
  })

  it('does not say that a partial Result was left out', () => {
    seed([ask({ mode: 'answer' }), card('result', 'result', '')], [feed('w-result', 'result', 'ask')])
    useGraph.setState({ outputs: [{ id: 'output', resultCardId: 'result', chosenVersionId: 'half', versions: [{
      id: 'half', number: 1, text: 'Half an answer', createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run',
      provisional: true, provisionalReason: 'failed',
    }] }] })
    openAsk()
    expect(within(dialog()).queryByText(words.partlyLeftOutOfContext)).toBeNull()
    expect(within(dialog()).queryAllByText(words.leftOutOfContext)).toHaveLength(0)
  })

  it('shows the same Task in Overview and Prompt on a new empty version', async () => {
    const user = userEvent.setup()
    const room = {
      versions: [
        {
          id: 'v1',
          number: 1,
          messages: [
            { id: 'v1-u', role: 'user' as const, text: 'Old prompt', createdAt: '2026-01-01T00:00:00.000Z' },
            { id: 'v1-a', role: 'assistant' as const, text: 'Old answer.', createdAt: '2026-01-01T00:00:00.000Z' },
          ],
        },
        { id: 'v2', number: 2, messages: [] },
      ],
      activeVersionId: 'v2',
      standaloneParticipants: [],
    }
    seed([card('ask', 'askAi', 'Old prompt', { meta: { [ASK_V3_META_KEY]: room } })])
    openAsk()
    expect(taskText()).toBeNull()
    await showPrompt(user)
    expect(rawText()).toBe(`## TASK\n${ANSWER_TASK_FALLBACK}`)
    expect(rawText()).not.toContain('Old prompt')
    expectNoAiWork()
  })

  it('resolves the Task as draft, then chosen answer prompt, then latest answer prompt, then stored card text', async () => {
    const user = userEvent.setup()
    const notes = [note('facts', 'Launch facts', 'Desktop passes at 99.4%.')]
    const wires = [feed('w-facts', 'facts', 'ask')]
    const cases: Array<{ name: string; state: Partial<AskV3State>; draft: string; expected: string }> = [
      { name: 'draft wins', state: { mode: 'answer' }, draft: '  Draft question  ', expected: 'Draft question' },
      { name: 'chosen version', state: { mode: 'answer', answerVersions: versions, chosenAnswerVersionId: 'v1' }, draft: '', expected: 'First prompt' },
      { name: 'missing chosen version', state: { mode: 'answer', answerVersions: versions.slice(0, 2), chosenAnswerVersionId: 'v-gone' }, draft: '', expected: 'Second prompt' },
      { name: 'blank chosen prompt', state: { mode: 'answer', answerVersions: versions, chosenAnswerVersionId: 'v3' }, draft: '', expected: 'Stored task' },
      { name: 'stored text', state: { mode: 'answer' }, draft: '   ', expected: 'Stored task' },
    ]
    for (const scenario of cases) {
      seed([ask(scenario.state, '  Stored task  '), ...notes], wires)
      openAsk(scenario.draft)
      expect(taskText(), scenario.name).toBe(scenario.expected)
      expect(headerCount(), scenario.name).toBe('1')
      await showPrompt(user)
      expect(rawText(), scenario.name).toBe(
        `## CARDS\n<card title="Launch facts" strength="strong">\nDesktop passes at 99.4%.\n</card>\n\n## TASK\n${scenario.expected}`,
      )
      closeAll()
    }
    expectNoAiWork()
  })

  it('keeps a valid Task above the empty state when no context is connected', () => {
    seed([ask({ mode: 'answer' }, 'Only a task')])
    openAsk()
    const task = within(dialog()).getByRole('region', { name: words.peekTask })
    const empty = within(dialog()).getByText(words.peekNothing)
    expect(task.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(headerCount()).toBe('0')
  })
})

describe('Chat mode', () => {
  const notes = [note('facts', 'Launch facts', 'Desktop passes at 99.4%.')]
  const wires = [feed('w-facts', 'facts', 'ask')]

  it('keeps a zero-message Chat as a normal Cards projection with no history row and no Task', () => {
    seed([ask({ mode: 'chat', chatMessages: [] }, 'Card task text'), ...notes], wires)
    openAsk()
    expect(within(dialog()).queryByRole('region', { name: words.peekTask })).toBeNull()
    expect(slot('history:ask')).toBeNull()
    expect(within(dialog()).queryByText(/Chat history/)).toBeNull()
    expect(rootKeys(section(words.strong))).toEqual(['wire:w-facts'])
    expect(within(dialog()).queryByRole('region', { name: words.weak })).toBeNull()
    expect(headerCount()).toBe('1')
  })

  it('shows one history row for the messages being sent and orders guidance, Cards, history, Mods and Avoid', async () => {
    const user = userEvent.setup()
    useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: 'Be precise.' } }))
    const mod = card('tone', 'mod', '', { title: 'Tone', modV2: createSeedMod('switch') })
    const avoided = note('dead', 'Dead end', 'Tried already.')
    const extraWires = [
      feed('w-tone', 'tone', 'ask', { role: 'modifies' }),
      feed('w-dead', 'dead', 'ask', { polarity: 'pushesAgainst' }),
    ]

    seed([ask({ mode: 'chat', chatMessages: [chatMessage('m1', 'user', 'Only question')] }), ...notes, mod, avoided], [...wires, ...extraWires])
    openAsk()
    expect(title(row('history:ask'))).toBe(chatHistoryLabel('This chat', 1))
    expect(title(row('history:ask'))).toBe('This chat (1 message)')
    expect(headerCount()).toBe('5')
    closeAll()

    const messages = [
      chatMessage('m1', 'user', 'First question'),
      chatMessage('m2', 'assistant', 'First **answer**.', { model: 'openai/gpt-5' }),
      chatMessage('m3', 'user', 'Second question'),
      chatMessage('m4', 'assistant', 'Unfinished draft', { model: 'openai/gpt-5', error: 'Provider failed.' }),
    ]
    seed([ask({ mode: 'chat', chatMessages: messages }), ...notes, mod, avoided], [...wires, ...extraWires])
    openAsk('Unsent draft')
    const history = row('history:ask')
    expect(title(history)).toBe('This chat (3 messages)')
    expect(headerCount()).toBe('5')
    expect(history.dataset.kind).toBe('history')
    expect(history.querySelector('.context-item__grip, .context-item__strength')).toBeNull()
    expect(goTo(history)).toBeNull()

    const order = [
      section(words.peekModifiers),
      row('guidance:ask'),
      section(words.strong),
      history,
      section(words.peekAvoid),
    ]
    for (let index = 1; index < order.length; index += 1) {
      expect(order[index - 1]!.compareDocumentPosition(order[index]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }

    await user.click(disclosure(history))
    const turns = Array.from(history.querySelectorAll<HTMLElement>('.context-surface__transcript-turn'))
    expect(turns.map((turn) => turn.dataset.role)).toEqual(['user', 'assistant', 'user'])
    expect(turns[0]).toHaveTextContent('First question')
    expect(turns[1]!.querySelector('strong')).toHaveTextContent('answer')
    expect(turns[1]!.querySelector('.context-surface__transcript-role')).toHaveTextContent(modelShortName('openai/gpt-5'))
    expect(turns[2]).toHaveTextContent('Second question')
    expect(history).not.toHaveTextContent('Unfinished draft')
    expect(history).not.toHaveTextContent('Provider failed.')
    expect(history).not.toHaveTextContent('Unsent draft')
    expectNoAiWork()
  })

  it('renders the active draft once at the end of the Chat instruction and never invents a turn without one', async () => {
    const user = userEvent.setup()
    const messages = [
      chatMessage('m1', 'user', 'First question'),
      chatMessage('m2', 'assistant', 'First answer.', { model: 'openai/gpt-5' }),
    ]
    seed([ask({ mode: 'chat', chatMessages: messages }, 'Card task'), ...notes], wires)
    openAsk('  Follow up?  ')
    await showPrompt(user)
    expect(within(rawRegion()).queryByRole('radiogroup')).toBeNull()
    const context = '## CARDS\n<card title="Launch facts" strength="strong">\nDesktop passes at 99.4%.\n</card>'
    expect(rawText()).toBe(
      `${context}\n\n${CHAT_TRANSCRIPT_HEADING}\n`
      + 'User: First question\n\nAssistant: First answer.\n\n## TASK\nFollow up?',
    )
    expect(rawText()!.match(/Follow up\?/g)).toHaveLength(1)
    expect(rawText()).not.toContain('Card task')
    closeAll()

    openAsk('')
    await showPrompt(user)
    expect(rawText()).toBe(
      `${context}\n\n${CHAT_TRANSCRIPT_HEADING}\nUser: First question\n\nAssistant: First answer.`,
    )
    expect(rawText()).not.toMatch(/User: $/)
    expectNoAiWork()
  })
})

function groupRules(name: string, other: string) {
  return roomGuidance([{ id: 'self', name }, { id: 'other', name: other }], 'self')
}

describe('Debate mode', () => {
  it('shows the two default participants as standalone speakers', async () => {
    const user = userEvent.setup()
    seed([ask({ mode: 'debate' }, 'Should we ship?')])
    openAsk()
    const speakers = section(words.peekSpeakers)
    expect(rootKeys(speakers)).toEqual(['speaker:auto-1', 'speaker:auto-2'])
    expect(title(row('speaker:auto-1'))).toBe(modelShortName('default/model'))
    expect(title(row('speaker:auto-2'))).toBe(modelShortName('openai/gpt-5'))
    for (const key of ['speaker:auto-1', 'speaker:auto-2']) {
      expect(row(key).dataset.kind).toBe('speaker')
      expect(goTo(row(key))).toBeNull()
      expect(secondary(row(key))).toBeUndefined()
      expect(row(key).querySelector('.context-item__seat-dot')).toBeInTheDocument()
    }
    expect(within(dialog()).queryByRole('region', { name: words.peekTask })).toBeNull()
    expect(headerCount()).toBe('2')
    expect(sectionCount(words.peekSpeakers)).toBe('2')

    await user.click(disclosure(row('speaker:auto-2')))
    expect(row('speaker:auto-2').querySelector('.context-item__body')).toHaveTextContent(
      'Receives the full conversation and any shared Cards.',
    )

    await showPrompt(user)
    const picker = within(speakerPicker()).getByRole('radio', { checked: true })
    expect(picker).toHaveTextContent(modelShortName('default/model'))
    expect(within(rawRegion()).getAllByRole('radiogroup')).toEqual([speakerPicker()])
    expect(rawText()).toBe(groupRules('model', 'gpt-5'))
    await user.click(picker)
    expect(within(speakerPicker()).getAllByRole('radio').map((option) => option.textContent)).toEqual([
      modelShortName('default/model'),
      modelShortName('openai/gpt-5'),
    ])
    expect(useGraph.getState().cards[0]!.meta).toEqual({ [ASK_V3_META_KEY]: { mode: 'debate' } })
    expectNoAiWork()
  })

  it('names an untitled Card by its own words in Context, and keeps them out of the name other AIs get', async () => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'pricing'), seat('seat-b', 'anthropic/claude-sonnet-4')] }),
        card('pricing', 'note', 'Pricing strategy for the launch.'),
      ],
      [feed('w-pricing', 'pricing', 'ask')],
    )
    openAsk()
    expect(title(row('speaker:seat-a'))).toBe('Pricing strategy for the launch.')
    await showPrompt(user)
    expect(within(speakerPicker()).getByRole('radio', { checked: true })).toHaveTextContent(
      `Pricing strategy for the launch. · ${modelShortName('openai/gpt-5')}`,
    )
    expect(rawText()).toContain('Speak from this perspective:\n<card title="Speaker 1">')
  })

  it('titles a paired speaker with its Note and a standalone speaker with its model', async () => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'growth'), seat('seat-b', 'anthropic/claude-sonnet-4')] }),
        note('growth', 'Growth lead', 'Ship desktop **Friday**.', { headerColor: '#123456' }),
      ],
      [feed('w-growth', 'growth', 'ask')],
    )
    openAsk()
    const paired = row('speaker:seat-a')
    expect(title(paired)).toBe('Growth lead')
    expect(paired).toHaveTextContent(modelShortName('openai/gpt-5'))
    expect(paired.dataset.cardId).toBe('growth')
    expect(goTo(paired)).toHaveAccessibleName(contextGoToCardLabel('Growth lead'))
    expect(paired.querySelector<HTMLElement>('.context-item__seat-dot')?.style.background).toBe('rgb(18, 52, 86)')
    expect(paired.querySelector('.context-item__grip, .context-item__strength')).toBeNull()

    const standalone = row('speaker:seat-b')
    expect(title(standalone)).toBe(modelShortName('anthropic/claude-sonnet-4'))
    expect(secondary(standalone)).toBeUndefined()
    expect(goTo(standalone)).toBeNull()

    expect(within(dialog()).queryByRole('region', { name: words.ctxSharedContext })).toBeNull()
    expect(slot('wire:w-growth')).toBeNull()
    expect(headerCount()).toBe('2')

    await user.click(disclosure(paired))
    expect(paired.querySelector('.context-item__body strong')).toHaveTextContent('Friday')
    await user.click(disclosure(standalone))
    expect(standalone.querySelector('.context-item__body')).toHaveTextContent(
      'Receives the full conversation and any shared Cards.',
    )

    await showPrompt(user)
    expect(rawText()).toBe(
      groupRules('Growth-lead', 'claude-sonnet-4') + '\n\nSpeak from this perspective:\n<card title="Growth lead">\nShip desktop **Friday**.\n</card>',
    )
    await chooseSpeaker(user, modelShortName('anthropic/claude-sonnet-4'))
    expect(rawText()).toBe(groupRules('claude-sonnet-4', 'Growth-lead'))
    expectNoAiWork()
  })

  it('turns a disconnected speaker into its model without persisting the change', async () => {
    const user = userEvent.setup()
    const participants = [seat('seat-a', 'openai/gpt-5', 'growth'), seat('seat-b', 'anthropic/claude-sonnet-4', 'qa')]
    seed(
      [
        ask({ mode: 'debate', debateParticipants: participants }),
        note('growth', 'Growth lead', 'Ship Friday.'),
        note('qa', 'QA lead', 'Hold until Monday.'),
        note('growth-up', 'Q3 target', 'Four thousand activations.'),
      ],
      [feed('w-growth', 'growth', 'ask'), feed('w-qa', 'qa', 'ask'), feed('w-up', 'growth-up', 'growth')],
    )
    openAsk()
    expect(title(row('speaker:seat-a'))).toBe('Growth lead')
    expect(childKeys('speaker:seat-a')).toEqual(['private:seat-a:growth-up'])
    expect(headerCount()).toBe('3')

    act(() => useGraph.setState(({ connections }) => ({
      connections: connections.filter((connection) => connection.id !== 'w-growth'),
    })))
    const former = row('speaker:seat-a')
    expect(title(former)).toBe(modelShortName('openai/gpt-5'))
    expect(secondary(former)).toBeUndefined()
    expect(goTo(former)).toBeNull()
    expect(former.dataset.cardId).toBeUndefined()
    expect(childKeys('speaker:seat-a')).toEqual([])
    expect(within(dialog()).queryByRole('region', { name: words.ctxSharedContext })).toBeNull()
    expect(headerCount()).toBe('2')

    await showPrompt(user)
    expect(rawText()).toBe(groupRules('gpt-5', 'QA-lead'))
    expect(rawText()).not.toContain('Ship Friday.')
    expect(rawText()).not.toContain('Four thousand activations.')

    const stored = readAskV3State(useGraph.getState().cards.find((candidate) => candidate.id === 'ask')!.meta)
    expect(stored.debateParticipants).toEqual(participants)
    expectNoAiWork()
  })

  it('nests private upstream Notes depth-first in Board connection order with no hop cap', async () => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'speaker'), seat('seat-b', 'anthropic/claude-sonnet-4')] }),
        note('speaker', 'Speaker note', 'Position.'),
        note('u1', 'Upstream one', 'One.'),
        note('u1a', 'Upstream one A', 'One A.'),
        note('u1b', 'Upstream one B', 'One B.'),
        note('deep', 'Deep source', 'Four hops away.'),
        note('u2', 'Upstream two', 'Two.'),
      ],
      [
        feed('w-speaker', 'speaker', 'ask'),
        feed('w-u1', 'u1', 'speaker'),
        feed('w-u1b', 'u1b', 'u1', { meta: { contextOrder: 1 } }),
        feed('w-u1a', 'u1a', 'u1', { meta: { contextOrder: 0 } }),
        feed('w-deep', 'deep', 'u1a'),
        feed('w-u2', 'u2', 'speaker'),
      ],
    )
    openAsk()
    expect(childKeys('speaker:seat-a')).toEqual([
      'private:seat-a:u1',
      'private:seat-a:u2',
    ])
    expect(childKeys('private:seat-a:u1')).toEqual([
      'private:seat-a:u1b',
      'private:seat-a:u1a',
    ])
    expect(childKeys('private:seat-a:u1a')).toEqual([
      'private:seat-a:deep',
    ])
    expect(row('private:seat-a:u1').dataset.depth).toBe('1')
    expect(row('private:seat-a:u1b').dataset.depth).toBe('2')
    expect(row('private:seat-a:u1a').dataset.depth).toBe('2')
    expect(row('private:seat-a:deep').dataset.depth).toBe('3')
    expect(row('private:seat-a:u2').dataset.depth).toBe('1')
    expect(childKeys('speaker:seat-b')).toEqual([])
    expect(headerCount()).toBe('7')
    expect(sectionCount(words.peekSpeakers)).toBe('2')

    const allPrivateKeys = [
      'private:seat-a:u1',
      'private:seat-a:u1b',
      'private:seat-a:u1a',
      'private:seat-a:deep',
      'private:seat-a:u2',
    ]
    for (const key of allPrivateKeys) {
      const child = row(key)
      expect(child.dataset.kind).toBe('private-note')
      expect(child.querySelector('.context-item__signal .context-item__branch')).toBeInTheDocument()
      expect(child.querySelector('.context-item__grip, .context-item__strength')).toBeNull()
      expect(goTo(child)).toBeInTheDocument()
      expect(disclosure(child)).toHaveAttribute('aria-expanded', 'false')
    }
    await user.click(disclosure(row('private:seat-a:deep')))
    expect(row('private:seat-a:deep').querySelector('.context-item__body')).toHaveTextContent('Four hops away.')

    await showPrompt(user)
    const headings = rawText()!.split('\n').flatMap((line) => /^<card title="([^"]+)"/.exec(line)?.[1] ?? [])
    expect(headings).toEqual([
      'Speaker note',
      'Upstream one',
      'Upstream one B',
      'Upstream one A',
      'Deep source',
      'Upstream two',
    ])
    expectNoAiWork()
  })

  it('says under an AI which Cards are held back from it, and keeps that line out of the prompt', async () => {
    const user = userEvent.setup()
    const picture = { id: 'pic', kind: 'image' as const, name: 'plan.png', mimeType: 'image/png', size: 3, createdAt: '', dataUrl: 'data:image/png;base64,AAAA' }
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'growth'), seat('seat-b', 'anthropic/claude-sonnet-4', 'quality')] }),
        note('growth', 'Growth note', 'Position.', { assets: [picture] }), note('quality', 'Quality note', 'Doubts.'),
        card('crew', 'group', '', { title: 'Launch crew' }),
        note('fact', 'Crew fact', 'Crew fact text.', { groupId: 'crew' }), note('proof', 'Quality proof', 'Proof text.', { groupId: 'crew' }),
      ],
      [feed('w-growth', 'growth', 'ask'), feed('w-quality', 'quality', 'ask'), feed('w-crew', 'crew', 'growth'), feed('w-crew-b', 'crew', 'quality'),
        feed('w-proof', 'proof', 'quality'), feed('w-quality-growth', 'quality', 'growth')],
    )
    openAsk()
    const crew = row('private:seat-a:crew')
    expect(within(crew).getByText(words.peekStatusPartial)).toBeVisible()
    expect(within(row('private:seat-b:crew')).queryByText(words.peekStatusPartial)).toBeNull()
    await user.click(disclosure(crew))
    expect(crew).toHaveTextContent('Crew fact text.')
    expect(crew).not.toHaveTextContent('Proof text.')
    expect(crew).toHaveTextContent(contextHeldBackLine(['Quality proof']))
    const lead = row('speaker:seat-a')
    expect(within(lead).getByText(words.peekStatusPartial)).toBeVisible()
    await user.click(disclosure(lead))
    expect(lead).toHaveTextContent(contextHeldBackLine(['Quality note']))
    expect(lead).toHaveTextContent('image: plan.png')
    await showPrompt(user)
    expect(rawText()).not.toContain('Held back')
    expect(rawText()).not.toMatch(/Quality proof|Quality note/)
    expectNoAiWork()
  })

  it('says which images an AI that reads only text does not get, for each AI and for a chat with one AI', async () => {
    const user = userEvent.setup()
    const picture = (name: string) => ({ id: name, kind: 'image' as const, name, mimeType: 'image/png', size: 3, createdAt: '', dataUrl: 'data:image/png;base64,AAAA' })
    const textOnly = {
      id: 'maker/text', name: 'Texty', vendor: 'maker', created: 1, contextLength: 100_000, promptPerMillion: 1, completionPerMillion: 1,
      supportsTools: true, supportsReasoning: true, supportsVision: false, isFree: false, isVariant: false, weeklyRank: 1, intelligenceIndex: null,
    }
    seedOpenRouterCatalogForTests([textOnly])
    const cards = [note('growth', 'Growth note', 'Position.', { assets: [picture('own.png')] }), note('quality', 'Quality note', 'Doubts.', { assets: [picture('theirs.png')] }),
      note('facts', 'Facts', 'Facts.', { assets: [picture('open.png'), { ...picture('open.png'), id: 'copy' }] })]
    const wires = [feed('w-growth', 'growth', 'ask'), feed('w-quality', 'quality', 'ask'), feed('w-facts', 'facts', 'ask')]
    seed([ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'maker/text', 'growth'), seat('seat-b', 'openai/gpt-5', 'quality'), seat('seat-c', 'maker/text')] }), ...cards], wires)
    openAsk()
    const partial = (key: string) => within(row(key)).queryByText(words.peekStatusPartial)
    expect(partial('speaker:seat-a')).toBeVisible()
    expect(partial('speaker:seat-b')).toBeNull()
    expect(partial('speaker:seat-c')).toBeVisible()
    for (const key of ['speaker:seat-a', 'speaker:seat-b', 'speaker:seat-c']) await user.click(disclosure(row(key)))
    expect(row('speaker:seat-a')).toHaveTextContent(contextImagesNotSentLine('Texty', ['own.png', 'open.png']))
    expect(row('speaker:seat-b')).not.toHaveTextContent('Not sent')
    expect(row('speaker:seat-c')).toHaveTextContent(contextImagesNotSentLine('Texty', ['open.png']))
    closeAll()

    seed([ask({ mode: 'answer' }, '', { model: 'maker/text' }), cards[2]!], [wires[2]!])
    openAsk()
    expect(within(dialog()).getByText(contextImagesNotSentLine('Texty', ['open.png']))).toBeVisible()
    await showPrompt(user)
    expect(rawText()).toContain('cannot read pictures: "open.png"')
    closeAll()

    seed([ask({ mode: 'chat', chatMessages: [chatMessage('m1', 'user', 'First')] }, '', { model: 'maker/text' }), cards[2]!], [wires[2]!])
    openAsk()
    await showPrompt(user)
    expect(rawText()).toContain('cannot read pictures: "open.png"')
    act(() => seedOpenRouterCatalogForTests([]))
    expect(rawText()).not.toContain('cannot read pictures')
    await showOverview(user)
    expect(dialog()).not.toHaveTextContent('Not sent')
    act(() => seedOpenRouterCatalogForTests([textOnly]))
    expect(within(dialog()).getByText(contextImagesNotSentLine('Texty', ['open.png']))).toBeVisible()
    closeAll()

    seed([ask({ mode: 'answer' }, '', { model: 'openai/gpt-5' }), cards[2]!], [wires[2]!])
    openAsk()
    expect(dialog()).not.toHaveTextContent('Not sent')
    resetOpenRouterCatalogForTests()
    expectNoAiWork()
  })

  it('names the images that a private summary will not hold before the summary exists', async () => {
    const user = userEvent.setup()
    seedOpenRouterCatalogForTests([{
      id: 'maker/text', name: 'Texty', vendor: 'maker', created: 1, contextLength: 100_000, promptPerMillion: 1, completionPerMillion: 1,
      supportsTools: true, supportsReasoning: true, supportsVision: false, isFree: false, isVariant: false, weeklyRank: 1, intelligenceIndex: null,
    }])
    const picture = { id: 'pic', kind: 'image' as const, name: 'plan.png', mimeType: 'image/png', size: 3, createdAt: '', dataUrl: 'data:image/png;base64,AAAA' }
    seed([ask({ mode: 'debate', debateParticipants: [seat('wire:w-crew', 'openai/gpt-5', 'crew'), seat('seat-b', 'openai/gpt-5', 'quality')] }),
      card('crew', 'group', '', { title: 'Launch crew', model: 'maker/text' }), note('fact', 'Crew fact', 'Crew fact text.', { groupId: 'crew', assets: [picture] }),
      note('quality', 'Quality note', 'Doubts.')],
    [feed('w-crew', 'crew', 'ask', { meta: { groupMode: 'compress' } }), feed('w-quality', 'quality', 'ask')])
    openAsk()
    for (const speaker of dialog().querySelectorAll('.context-item__disclosure[aria-expanded="false"]')) await user.click(speaker)
    expect(dialog()).toHaveTextContent('(Not in this summary because the model that writes it cannot read pictures: "plan.png".)')
    closeAll()
    resetOpenRouterCatalogForTests()
  })

  it('gives no reason about pictures when a Compacted Group is sent in full because it holds a private Card', async () => {
    const user = userEvent.setup()
    seed([ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'growth'), seat('seat-b', 'openai/gpt-5', 'quality')] }),
      note('growth', 'Growth note', 'Position.', { groupId: 'crew' }), note('quality', 'Quality note', 'Doubts.'),
      card('crew', 'group', '', { title: 'Launch crew' }), note('fact', 'Crew fact', 'Crew fact text.', { groupId: 'crew' })],
    [feed('w-growth', 'growth', 'ask'), feed('w-quality', 'quality', 'ask'), feed('w-crew', 'crew', 'ask', { meta: { groupMode: 'compress' } })])
    openAsk()
    const crew = row('wire:w-crew')
    await user.click(disclosure(crew))
    expect(crew).toHaveTextContent('Crew fact text.')
    expect(crew).not.toHaveTextContent(words.groupOnlyImages)
    closeAll()
  })

  it('lists an image on a Mod inside a shared Group', async () => {
    const user = userEvent.setup()
    const picture = { id: 'pic', kind: 'image' as const, name: 'tone.png', mimeType: 'image/png', size: 3, createdAt: '', dataUrl: 'data:image/png;base64,AAAA' }
    seed([ask({ mode: 'answer' }), card('crew', 'group', '', { title: 'Launch crew' }), note('fact', 'Crew fact', 'Crew fact text.', { groupId: 'crew' }),
      card('tone', 'mod', '', { title: 'Tone', groupId: 'crew', modV2: createSeedMod('switch'), assets: [picture] }),
      card('plain', 'mod', '', { title: 'Plain', groupId: 'crew', modV2: { ...createSeedMod('switch'), title: 'Plain Mod' } })],
    [feed('w-crew', 'crew', 'ask')])
    openAsk()
    const crew = row('wire:w-crew')
    await user.click(disclosure(crew))
    expect(crew).toHaveTextContent('image: tone.png')
    expect(crew).not.toHaveTextContent('Plain Mod')
    closeAll()

    useGraph.setState(({ cards, connections }) => ({
      cards: [ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'growth'), seat('seat-b', 'anthropic/claude-sonnet-4', 'quality')] }),
        note('growth', 'Growth note', 'Position.'), note('quality', 'Quality note', 'Doubts.'), ...cards.filter((item) => item.id !== 'ask')],
      connections: [...connections, feed('w-growth', 'growth', 'ask'), feed('w-quality', 'quality', 'ask'), feed('w-tone', 'tone', 'quality', { role: 'modifies' })],
    }))
    openAsk()
    const shared = row('wire:w-crew')
    await user.click(disclosure(shared))
    expect(shared).toHaveTextContent('Crew fact text.')
    expect(shared).not.toHaveTextContent('tone.png')
    expectNoAiWork()
  })

  it.each(['note', 'group'] as const)('lists a Card that feeds a %s inside an AI\'s own Group, with its image and what is held back there', async (kind) => {
    const user = userEvent.setup()
    const picture = { id: 'pic', kind: 'image' as const, name: 'source.png', mimeType: 'image/png', size: 3, createdAt: '', dataUrl: 'data:image/png;base64,AAAA' }
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'crew'), seat('seat-b', 'anthropic/claude-sonnet-4', 'quality')] }),
        card('crew', 'group', '', { title: 'Launch crew' }), card('fact', kind, 'Crew fact text.', { title: 'Crew fact', groupId: 'crew' }),
        note('source', 'Source note', 'Source text.', { assets: [picture] }), note('quality', 'Quality note', 'Doubts.'),
      ],
      [feed('w-crew', 'crew', 'ask'), feed('w-quality', 'quality', 'ask'), feed('w-source', 'source', 'fact'), feed('w-quality-source', 'quality', 'source')],
    )
    openAsk()
    const source = row('private:seat-a:source')
    expect(within(source).getByText(words.peekStatusPartial)).toBeVisible()
    await user.click(disclosure(source))
    expect(source).toHaveTextContent('image: source.png')
    expect(source).toHaveTextContent(contextHeldBackLine(['Quality note']))
    expectNoAiWork()
  })

  it.each(['full', 'compress'] as const)('shows a shared %s Group without an answer that only one AI gets', async (groupMode) => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'growth'), seat('seat-b', 'anthropic/claude-sonnet-4')] }),
        note('growth', 'Growth note', 'Position.'),
        card('crew', 'group', '', { title: 'Launch crew' }),
        note('fact', 'Crew fact', 'Crew fact text.', { groupId: 'crew' }),
        card('asked', 'askAi', 'Crew question', { title: 'Asked card', groupId: 'crew' }),
        card('reply', 'result', '', { title: 'Reply card' }),
      ],
      [
        feed('w-growth', 'growth', 'ask'),
        feed('w-crew', 'crew', 'ask', { meta: { groupMode } }),
        feed('w-asked', 'asked', 'reply'),
        feed('w-reply', 'reply', 'growth'),
      ],
    )
    useGraph.setState({ outputs: [{
      id: 'out', resultCardId: 'reply', chosenVersionId: 'v',
      versions: [{ id: 'v', number: 1, text: 'ONLY-GROWTH-ANSWER', fromRunId: 'run', createdAt: '2026-01-01T00:00:00.000Z' }],
    }] })
    openAsk()
    const crew = row('wire:w-crew')
    await user.click(disclosure(crew))
    expect(crew).toHaveTextContent('Crew fact text.')
    expect(crew).not.toHaveTextContent('ONLY-GROWTH-ANSWER')
    expect(within(crew).queryByRole('button', { name: contextGroupModeLabel('Launch crew') })).toBeNull()
    expect(groupModeControl(crew)).toHaveTextContent(words.groupFull)
    expectNoAiWork()
  })

  it('includes weak private feeds and lists only what the speaker prompt carries', async () => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'speaker'), seat('seat-b', 'anthropic/claude-sonnet-4')] }),
        note('speaker', 'Speaker note', 'Position.'),
        note('weak', 'Weak hunch', 'Maybe partners slip.'),
        note('avoided', 'Avoided path', 'Never ship on Sunday.'),
        card('crew', 'group', '', { title: 'Launch crew' }),
        note('m1', 'Member one', 'Member one text.', { groupId: 'crew' }),
        note('m2', 'Member two', 'Member two text.', { groupId: 'crew' }),
      ],
      [
        feed('w-speaker', 'speaker', 'ask'),
        feed('w-weak', 'weak', 'speaker', { strength: 'weak' }),
        feed('w-avoided', 'avoided', 'speaker', { polarity: 'pushesAgainst' }),
        feed('w-crew', 'crew', 'speaker'),
      ],
    )
    openAsk()
    expect(childKeys('speaker:seat-a')).toEqual(['private:seat-a:weak', 'private:seat-a:crew'])
    expect(slot('indirect:w-crew')).toBeNull()
    expect(within(dialog()).queryByText('Avoided path')).toBeNull()
    expect(headerCount()).toBe('4')

    await showPrompt(user)
    expect(rawText()).toContain('<card title="Weak hunch">\nMaybe partners slip.')
    expect(rawText()).not.toContain('Never ship on Sunday.')
    expect(rawText()).toContain('Member one text.')
    expectNoAiWork()
  })

  it('terminates private cycles and lists every Note once per speaker', async () => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'speaker'), seat('seat-b', 'anthropic/claude-sonnet-4')] }),
        note('speaker', 'Speaker note', 'Position.'),
        note('a', 'Cycle A', 'A text.'),
        note('b', 'Cycle B', 'B text.'),
      ],
      [
        feed('w-speaker', 'speaker', 'ask'),
        feed('w-a', 'a', 'speaker'),
        feed('w-b', 'b', 'a'),
        feed('w-ab', 'a', 'b'),
        feed('w-back', 'speaker', 'b'),
        feed('w-self', 'b', 'b'),
      ],
    )
    openAsk()
    expect(childKeys('speaker:seat-a')).toEqual(['private:seat-a:a'])
    expect(childKeys('private:seat-a:a')).toEqual(['private:seat-a:b'])
    expect(childKeys('private:seat-a:b')).toEqual([])
    expect(headerCount()).toBe('4')
    await showPrompt(user)
    expect(rawText()!.match(/<card /g)).toHaveLength(3)
    expectNoAiWork()
  })

  it('shows a private branch under every speaker that reaches it and counts each occurrence', async () => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-1', 'openai/gpt-5', 's1'), seat('seat-2', 'anthropic/claude-sonnet-4', 's2')] }),
        note('s1', 'Growth lead', 'Ship.'),
        note('s2', 'QA lead', 'Hold.'),
        note('u', 'Shared metric', 'Pass rate 99.4%.'),
      ],
      [
        feed('w-s1', 's1', 'ask'),
        feed('w-s2', 's2', 'ask'),
        feed('w-u1', 'u', 's1'),
        feed('w-u2', 'u', 's2'),
      ],
    )
    openAsk()
    expect(childKeys('speaker:seat-1')).toEqual(['private:seat-1:u'])
    expect(childKeys('speaker:seat-2')).toEqual(['private:seat-2:u'])
    expect(document.querySelector('[data-kind="indirect"]')).toBeNull()
    expect(headerCount()).toBe('4')

    await showPrompt(user)
    expect(rawText()).toContain('<card title="Shared metric">\nPass rate 99.4%.')
    await chooseSpeaker(user, `QA lead · ${modelShortName('anthropic/claude-sonnet-4')}`)
    expect(rawText()).toContain('Speak from this perspective:\n<card title="QA lead">')
    expect(rawText()).toContain('<card title="Shared metric">\nPass rate 99.4%.')
    expectNoAiWork()
  })

  it('keeps a Shared Note that is also private upstream in both places', async () => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-1', 'openai/gpt-5', 's1'), seat('seat-2', 'anthropic/claude-sonnet-4')] }),
        note('s1', 'Growth lead', 'Ship.'),
        note('n', 'Launch facts', 'Desktop passes.'),
      ],
      [
        feed('w-s1', 's1', 'ask'),
        feed('w-n', 'n', 'ask'),
        feed('w-n-s1', 'n', 's1'),
      ],
    )
    openAsk()
    expect(childKeys('speaker:seat-1')).toEqual(['private:seat-1:n'])
    expect(rootKeys(section(words.ctxSharedContext))).toEqual(['wire:w-n'])
    expect(headerCount()).toBe('4')
    expect(sectionCount(words.peekSpeakers)).toBe('2')
    expect(sectionCount(words.ctxSharedContext)).toBe('1')
    expect(within(row('wire:w-n')).getByRole('button', { name: contextStrengthLabel('Launch facts') })).toBeInTheDocument()
    expect(row('speaker:seat-1').querySelector('.context-item__strength')).toBeNull()

    await showPrompt(user)
    expect(rawText()!.match(/<card title="Launch facts">/g)).toHaveLength(1)
    expect(rawText()).toContain(
      `${SHARED_CARDS_HEADING}\n<card title="Launch facts" strength="strong">\nDesktop passes.\n</card>`,
    )
    await chooseSpeaker(user, modelShortName('anthropic/claude-sonnet-4'))
    expect(rawText()!.match(/<card title="Launch facts">/g)).toBeNull()
    expect(rawText()!.match(/<card title="Launch facts" strength="strong">\nDesktop passes\./g)).toHaveLength(1)
    expectNoAiWork()
  })

  it('places speakers, guidance, Shared context, Mods and Avoid in order', () => {
    useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: 'Be precise.' } }))
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-1', 'openai/gpt-5', 's1'), seat('seat-2', 'anthropic/claude-sonnet-4')] }),
        note('s1', 'Growth lead', 'Ship.'),
        note('n', 'Launch facts', 'Desktop passes.'),
        card('tone', 'mod', '', { title: 'Tone', modV2: createSeedMod('switch') }),
        note('dead', 'Dead end', 'Tried already.'),
      ],
      [
        feed('w-s1', 's1', 'ask'),
        feed('w-n', 'n', 'ask'),
        feed('w-tone', 'tone', 'ask', { role: 'modifies' }),
        feed('w-dead', 'dead', 'ask', { polarity: 'pushesAgainst' }),
      ],
    )
    openAsk()
    const order = [
      section(words.peekModifiers),
      section(words.peekSpeakers),
      row('guidance:ask'),
      section(words.ctxSharedContext),
      section(words.peekAvoid),
    ]
    for (let index = 1; index < order.length; index += 1) {
      expect(order[index - 1]!.compareDocumentPosition(order[index]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    expect(within(dialog()).queryByRole('region', { name: words.strong })).toBeNull()
    expect(within(dialog()).queryByRole('region', { name: words.weak })).toBeNull()
  })
})

describe('graph grouping', () => {
  it('keeps duplicate first-hop wires as separate roots and attaches the selected child once', async () => {
    const user = userEvent.setup()
    seed(
      [ask({ mode: 'answer' }, 'Task'), note('x', 'Twice wired', 'Said twice.'), note('c', 'Child', 'Child text.')],
      [
        feed('w1', 'x', 'ask', { meta: { contextOrder: 0 } }),
        feed('w2', 'x', 'ask', { meta: { contextOrder: 1 } }),
        feed('w-c', 'c', 'x'),
      ],
    )
    openAsk()
    expect(rootKeys(section(words.strong))).toEqual(['wire:w1', 'wire:w2'])
    expect(childKeys('wire:w1')).toEqual(['indirect:w-c'])
    expect(childKeys('wire:w2')).toEqual([])
    expect(row('wire:w1').dataset.cardId).toBe('x')
    expect(row('wire:w2').dataset.cardId).toBe('x')
    expect(headerCount()).toBe('3')
    expect(sectionCount(words.strong)).toBe('3')
    await showPrompt(user)
    expect(rawText()!.match(/<card title="Twice wired" strength="strong">\nSaid twice\./g)).toHaveLength(2)
    expect(rawText()!.match(/<card title="Child" strength="strong">\nChild text\./g)).toHaveLength(1)
  })

  it('lists a Card under Strong when it is sent as Strong, even if a Light Card leads to it first', async () => {
    const user = userEvent.setup()
    seed(
      [ask({ mode: 'answer' }, 'Task'), note('mood', 'Mood', 'Mood text.'), note('facts', 'Facts', 'Facts text.'),
        note('proof', 'Proof', 'Proof text.'), note('source', 'Source', 'Source text.'), note('aside', 'Aside', 'Aside text.')],
      [
        feed('w-mood', 'mood', 'ask', { strength: 'weak', meta: { contextOrder: 0 } }),
        feed('w-facts', 'facts', 'ask', { meta: { contextOrder: 1 } }),
        feed('w-proof-mood', 'proof', 'mood'), feed('w-proof-facts', 'proof', 'facts'),
        feed('w-source', 'source', 'proof'), feed('w-aside', 'aside', 'mood'),
      ],
    )
    openAsk()
    expect(rootKeys(section(words.strong))).toEqual(['wire:w-facts', 'indirect:w-proof-mood'])
    expect(childKeys('indirect:w-proof-mood')).toEqual(['indirect:w-source'])
    expect(rootKeys(section(words.weak))).toEqual(['wire:w-mood'])
    expect(childKeys('wire:w-mood')).toEqual(['indirect:w-aside'])
    expect(sectionCount(words.strong)).toBe('3')
    expect(sectionCount(words.weak)).toBe('2')
    await showPrompt(user)
    for (const title of ['Facts', 'Proof', 'Source']) expect(rawText()).toContain(`<card title="${title}" strength="strong">`)
    for (const title of ['Mood', 'Aside']) expect(rawText()).toContain(`<card title="${title}" strength="light">`)
  })

  it('renders a Group child with its chip, never walks through a Group parent, and keeps an orphan read-only', () => {
    seed(
      [
        ask({ mode: 'answer' }, 'Task'),
        note('p', 'Parent note', 'Parent text.'),
        card('crew', 'group', '', { title: 'Launch crew' }),
        note('m1', 'Member one', 'One.', { groupId: 'crew' }),
        note('m2', 'Member two', 'Two.', { groupId: 'crew' }),
        card('box', 'group', '', { title: 'Empty box' }),
        note('behind', 'Behind the box', 'Hidden by the Group barrier.'),
      ],
      [
        feed('w-p', 'p', 'ask', { meta: { contextOrder: 0 } }),
        feed('w-crew', 'crew', 'p'),
        feed('w-box', 'box', 'ask', { meta: { contextOrder: 1 } }),
        feed('w-behind', 'behind', 'box'),
      ],
    )
    openAsk()
    expect(childKeys('wire:w-p')).toEqual(['indirect:w-crew'])
    const group = row('indirect:w-crew')
    expect(groupCountBadge(group)).toBe('2')
    expect(groupModeControl(group)).toHaveTextContent(words.groupFull)
    expect(group.querySelector('.context-item__branch')).toBeInTheDocument()
    expect(childKeys('wire:w-box')).toEqual([])
    expect(groupCountBadge(row('wire:w-box'))).toBe('0')
    expect(groupModeControl(row('wire:w-box'))).toHaveTextContent(words.groupFull)
    expect(within(dialog()).queryByText('Behind the box')).toBeNull()
    expect(headerCount()).toBe('3')
    closeAll()

    const compiled = compileAsk()
    const injected: CompiledInstruction = {
      ...compiled,
      preview: {
        ...compiled.preview,
        context: [
          ...compiled.preview.context,
          {
            cardId: 'behind',
            label: 'Behind the box',
            text: 'Hidden by the Group barrier.',
            assets: [],
            connectionId: 'ghost-wire',
            connectionLabel: 'From nowhere',
            relation: 'light',
            hop: 2,
            orderIndex: 99,
            budgetStatus: 'full',
          },
        ],
      },
    }
    renderInApp(<ContextPeek compiled={injected} askAiCardId="ask" onReorder={vi.fn()} onClose={vi.fn()} />)
    const light = section(words.weak)
    const roots = rootKeys(light)
    expect(roots[roots.length - 1]).toBe('indirect:ghost-wire')
    const orphan = row('indirect:ghost-wire')
    expect(orphan.dataset.kind).toBe('indirect')
    expect(orphan.querySelector('.context-item__branch')).toBeInTheDocument()
    expect(orphan.querySelector('.context-item__grip, .context-item__strength')).toBeNull()
    expect(slot('indirect:ghost-wire')).not.toHaveAttribute('data-band')
    expect(headerCount()).toBe('4')
  })

  it('moves a whole branch with its parent strength and keeps controlled expansion', async () => {
    const user = userEvent.setup()
    const reorder = vi.fn(originalReorderContextItems)
    const setStrength = vi.fn(originalSetConnectionStrength)
    useGraph.setState({ reorderContextItems: reorder, setConnectionStrength: setStrength })
    seed(
      [
        ask({ mode: 'answer' }, 'Task'),
        note('p', 'Parent note', 'Parent text.'),
        note('c', 'Child note', 'Child text.'),
        note('q', 'Quiet note', 'Quiet text.'),
        note('r', 'Strong peer', 'Peer text.'),
      ],
      [
        feed('w-p', 'p', 'ask', { meta: { contextOrder: 0 } }),
        feed('w-q', 'q', 'ask', { strength: 'weak', meta: { contextOrder: 1 } }),
        feed('w-r', 'r', 'ask', { meta: { contextOrder: 2 } }),
        feed('w-c', 'c', 'p'),
      ],
    )
    openAsk()
    const positiveKeys = () => [
      ...rootKeys(section(words.strong)),
      ...rootKeys(section(words.weak)),
    ]
    expect(rootKeys(section(words.strong))).toEqual(['wire:w-p', 'wire:w-r'])
    expect(rootKeys(section(words.weak))).toEqual(['wire:w-q'])
    await user.click(disclosure(row('wire:w-p')))
    await user.click(disclosure(row('indirect:w-c')))
    expect(headerCount()).toBe('4')

    const stem = () => within(row('wire:w-p')).getByRole('button', { name: contextStrengthLabel('Parent note') })
    await user.click(stem())
    expect(setStrength).toHaveBeenCalledExactlyOnceWith('w-p', 'weak')
    expect(rootKeys(section(words.strong))).toEqual(['wire:w-r'])
    expect(rootKeys(section(words.weak))).toEqual(['wire:w-p', 'wire:w-q'])
    expect(positiveKeys()).toEqual(['wire:w-r', 'wire:w-p', 'wire:w-q'])
    expect(slot('wire:w-p')).toHaveAttribute('data-band', 'weak')
    expect(childKeys('wire:w-p')).toEqual(['indirect:w-c'])
    expect(disclosure(row('wire:w-p'))).toHaveAttribute('aria-expanded', 'true')
    expect(disclosure(row('indirect:w-c'))).toHaveAttribute('aria-expanded', 'true')
    expect(row('indirect:w-c').querySelector('.context-item__body')).toHaveTextContent('Child text.')
    expect(document.activeElement).toBe(stem())
    expect(headerCount()).toBe('4')
    expect(reorder).not.toHaveBeenCalled()
    const wire = useGraph.getState().connections.find((connection) => connection.id === 'w-p')!
    expect(wire).toMatchObject({ strength: 'weak', role: 'feeds', polarity: 'helps', meta: { contextOrder: 0 } })

    await user.keyboard('{Enter}')
    expect(rootKeys(section(words.strong))).toEqual(['wire:w-p', 'wire:w-r'])
    expect(rootKeys(section(words.weak))).toEqual(['wire:w-q'])
    expect(disclosure(row('indirect:w-c'))).toHaveAttribute('aria-expanded', 'true')
    expectNoAiWork()
  })
})

describe('counts', () => {
  function seedCountBoard(state: Partial<AskV3State>) {
    useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: 'Be precise.' } }))
    seed(
      [
        ask(state, 'A long task that never counts.'),
        note('n1', 'Alpha', 'Alpha text.'),
        note('n1-up', 'Alpha source', 'Alpha source text.'),
        note('n2', 'Bravo', 'Bravo text.'),
        card('tone', 'mod', '', { title: 'Tone', modV2: createSeedMod('switch') }),
        note('dead', 'Dead end', 'Tried already.'),
      ],
      [
        feed('w-n1', 'n1', 'ask', { meta: { contextOrder: 0 } }),
        feed('w-n2', 'n2', 'ask', { strength: 'weak', meta: { contextOrder: 1 } }),
        feed('w-up', 'n1-up', 'n1'),
        feed('w-tone', 'tone', 'ask', { role: 'modifies', meta: { contextOrder: 2 } }),
        feed('w-dead', 'dead', 'ask', { polarity: 'pushesAgainst', meta: { contextOrder: 3 } }),
      ],
    )
  }

  async function expectStableInPrompt(user: ReturnType<typeof userEvent.setup>, expected: string) {
    expect(headerCount()).toBe(expected)
    await showPrompt(user)
    expect(headerCount()).toBe(expected)
    await showOverview(user)
    expect(headerCount()).toBe(expected)
  }

  it('counts Answer as P + I + M + A + G', async () => {
    const user = userEvent.setup()
    seedCountBoard({ mode: 'answer' })
    openAsk('Draft never counts')
    expect(sectionCount(words.strong)).toBe('2')
    expect(sectionCount(words.weak)).toBe('1')
    expect(sectionCount(words.peekModifiers)).toBe('1')
    expect(sectionCount(words.peekAvoid)).toBe('1')
    await expectStableInPrompt(user, '6')
  })

  it('counts Chat as P + I + M + A + G + H', async () => {
    const user = userEvent.setup()
    seedCountBoard({ mode: 'chat', chatMessages: [] })
    openAsk()
    await expectStableInPrompt(user, '6')
    closeAll()
    seedCountBoard({
      mode: 'chat',
      chatMessages: [chatMessage('m1', 'user', 'Q'), chatMessage('m2', 'assistant', 'A'), chatMessage('m3', 'user', 'Q2')],
    })
    openAsk('Draft never counts')
    await expectStableInPrompt(user, '7')
  })

  it('counts Debate as S + U + P + I + M + A + G', async () => {
    const user = userEvent.setup()
    seedCountBoard({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'n1'), seat('seat-b', 'anthropic/claude-sonnet-4')] })
    openAsk()
    expect(childKeys('speaker:seat-a')).toEqual(['private:seat-a:n1-up'])
    expect(sectionCount(words.peekSpeakers)).toBe('2')
    expect(sectionCount(words.ctxSharedContext)).toBe('1')
    await expectStableInPrompt(user, '7')
  })

  it('badges Speakers with the number of people while the header counts every visible row', () => {
    seed(
      [
        ask({
          mode: 'debate',
          debateParticipants: [
            seat('seat-a', 'openai/gpt-5', 'n1'),
            seat('seat-b', 'anthropic/claude-sonnet-4'),
            seat('seat-c', 'google/gemini-2.5-pro'),
          ],
        }),
        note('n1', 'Alpha', 'Alpha text.'),
        note('n1-up', 'Alpha source', 'Alpha source text.'),
        note('n2', 'Bravo', 'Bravo text.'),
        card('tone', 'mod', '', { title: 'Tone', modV2: createSeedMod('switch') }),
      ],
      [
        feed('w-n1', 'n1', 'ask'),
        feed('w-up', 'n1-up', 'n1'),
        feed('w-n2', 'n2', 'ask'),
        feed('w-tone', 'tone', 'ask', { role: 'modifies' }),
      ],
    )
    openAsk()
    expect(rootKeys(section(words.peekSpeakers))).toEqual(['speaker:seat-a', 'speaker:seat-b', 'speaker:seat-c'])
    expect(childKeys('speaker:seat-a')).toEqual(['private:seat-a:n1-up'])
    expect(sectionCount(words.peekSpeakers)).toBe('3')
    expect(sectionCount(words.ctxSharedContext)).toBe('1')
    expect(sectionCount(words.peekModifiers)).toBe('1')
    expect(headerCount()).toBe('6')
  })

  it('shows 0 for no visible rows in Answer and Chat, and the default roster in Debate', () => {
    for (const [state, expected] of [
      [{ mode: 'answer' }, '0'],
      [{ mode: 'chat' }, '0'],
      [{ mode: 'debate' }, '2'],
    ] as const) {
      seed([ask(state, 'Task')])
      openAsk()
      expect(headerCount(), state.mode).toBe(expected)
      closeAll()
    }
  })
})

describe('budget status', () => {
  function seedBranch() {
    seed(
      [ask({ mode: 'answer' }, 'Task'), note('p', 'Parent note', 'Parent text.'), note('c', 'Child note', 'Child text.')],
      [feed('w-p', 'p', 'ask'), feed('w-c', 'c', 'p')],
    )
  }

  function withStatus(compiled: CompiledInstruction, statuses: Record<string, CompiledInstruction['preview']['context'][number]['budgetStatus']>): CompiledInstruction {
    return {
      ...compiled,
      preview: {
        ...compiled.preview,
        context: compiled.preview.context.map((entry) => ({ ...entry, budgetStatus: statuses[entry.cardId] ?? entry.budgetStatus })),
      },
    }
  }

  function chipText(item: HTMLElement) {
    return Array.from(
      item.querySelectorAll(':scope > .context-item__head .context-item__budget-chip'),
      (chip) => chip.textContent,
    )
  }

  function budgetStrip() {
    return dialog().querySelector('.context-peek__budget')
  }

  it('marks root and child budget states independently and totals the strip from displayed rows', () => {
    seedBranch()
    const compiled = compileAsk()
    expect(compiled.preview.context.map((entry) => entry.cardId)).toEqual(['p', 'c'])
    const view = renderInApp(<ContextPeek compiled={compiled} askAiCardId="ask" onReorder={vi.fn()} onClose={vi.fn()} />)
    expect(budgetStrip()).toBeNull()
    expect(chipText(row('wire:w-p'))).toEqual([])

    const cases: Array<[Record<string, 'full' | 'compacted' | 'will-compact' | 'dropped'>, string[], string[], string]> = [
      [{ p: 'compacted', c: 'full' }, [words.peekStatusCompacted], [], '1 compacted to fit'],
      [{ p: 'full', c: 'will-compact' }, [], [words.peekStatusPending], '1 to compact to fit'],
      [{ p: 'dropped', c: 'compacted' }, [words.peekStatusOmitted], [words.peekStatusCompacted], '1 compacted, 1 omitted to fit'],
    ]
    for (const [statuses, parentChips, childChips, strip] of cases) {
      view.rerender(
        <OverlayProvider>
          <ContextPeek compiled={withStatus(compiled, statuses)} askAiCardId="ask" onReorder={vi.fn()} onClose={vi.fn()} />
        </OverlayProvider>,
      )
      expect(chipText(row('wire:w-p'))).toEqual(parentChips)
      expect(chipText(row('indirect:w-c'))).toEqual(childChips)
      expect(row('wire:w-p').dataset.budget).toBe(statuses.p === 'full' ? undefined : statuses.p)
      expect(row('indirect:w-c').dataset.budget).toBe(statuses.c === 'full' ? undefined : statuses.c)
      expect(childKeys('wire:w-p')).toEqual(['indirect:w-c'])
      expect(budgetStrip()).toHaveTextContent(new RegExp(`^${strip}$`))
      expect(budgetStrip()).toHaveAttribute('role', 'status')
      expect(headerCount()).toBe('2')
    }
  })

  it('never marks a speaker with a budget chip, because private sections are not budgeted', () => {
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'p'), seat('seat-b', 'anthropic/claude-sonnet-4')] }),
        note('p', 'Parent note', 'Parent text.'),
        note('c', 'Child note', 'Child text.'),
      ],
      [feed('w-p', 'p', 'ask'), feed('w-c', 'c', 'p')],
    )
    const compiled = withStatus(compileAsk(), { p: 'will-compact' })
    renderInApp(<ContextPeek compiled={compiled} askAiCardId="ask" live={liveFor()} onReorder={vi.fn()} onClose={vi.fn()} />)
    expect(chipText(row('speaker:seat-a'))).toEqual([])
    expect(row('speaker:seat-a').dataset.budget).toBeUndefined()
    expect(slot('wire:w-p')).toBeNull()
    expect(budgetStrip()).toBeNull()
  })

  it('keeps a summary written without Guidance for AI, and an older one only while its guidance is unchanged', async () => {
    const user = userEvent.setup()
    const fullText = 'Ambient fact that can be compacted.'
    useGraph.setState(({ settings }) => ({ settings: { ...settings, compactionMode: 'eager', systemPrompt: 'Be precise' } }))
    seed(
      [ask({ mode: 'answer' }, 'Review'), note('primary', 'Primary note', 'Primary fact.'), note('ambient', 'Ambient note', fullText)],
      [feed('w-primary', 'primary', 'ask', { meta: { contextOrder: 0 } }), feed('w-ambient', 'ambient', 'ask', { strength: 'weak', meta: { contextOrder: 1 } })],
    )
    const summary = (systemPrompt: string) => ({
      cardId: 'ambient',
      fingerprint: compactionFingerprint(fullText, 'default/model', systemPrompt),
      summary: 'Short ambient.',
      model: 'default/model',
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    useGraph.setState({ compactionSummaries: [summary('Be precise')] })
    openAsk()
    expect(chipText(row('wire:w-ambient'))).toEqual([words.peekStatusCompacted])
    expect(chipText(row('wire:w-primary'))).toEqual([])
    expect(budgetStrip()).toHaveTextContent(/^1 compacted to fit$/)
    await user.click(disclosure(row('wire:w-ambient')))
    expect(within(row('wire:w-ambient')).getByText('Short ambient.')).toBeVisible()
    expect(within(row('wire:w-ambient')).queryByText(fullText)).toBeNull()

    act(() => useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: 'Be playful' } })))
    expect(chipText(row('wire:w-ambient'))).toEqual([words.peekStatusPending])
    expect(budgetStrip()).toHaveTextContent(/^1 to compact to fit$/)
    expect(within(row('wire:w-ambient')).getByText(fullText)).toBeVisible()

    act(() => useGraph.setState({ compactionSummaries: [summary('')] }))
    expect(chipText(row('wire:w-ambient'))).toEqual([words.peekStatusCompacted])
    act(() => useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: '' } })))
    expect(chipText(row('wire:w-ambient'))).toEqual([words.peekStatusCompacted])

    await showPrompt(user)
    expect(within(rawRegion()).queryByRole('radiogroup')).toBeNull()
    expect(rawText()).toContain('Short ambient.')
    expect(rawText()).not.toContain(fullText)
    expect(useGraph.getState().compactionSummaries).toEqual([summary('')])
    expectNoAiWork()
  })
})

describe('Compacted Group digest states', () => {
  const OLD_DIGEST = 'UNSETTLED-DIGEST-MARK: the crew wanted Sunday.'
  const CURRENT_DIGEST = 'CURRENT-DIGEST: the crew settled on Monday.'
  type Mode = 'answer' | 'chat' | 'debate'

  function askFor(mode: Mode): Card {
    return mode === 'debate'
      ? ask({ mode, debateParticipants: [seat('seat-growth', 'openai/gpt-5', 'growth'), seat('seat-solo', 'google/gemini-2.5-pro')] })
      : ask({ mode }, 'Pick the launch day.')
  }

  function seedGroup(mode: Mode, members: boolean) {
    seed(
      [
        askFor(mode),
        note('facts', 'Launch facts', 'SHARED-FACTS: desktop passes.'),
        card('crew', 'group', '', { title: 'Launch crew' }),
        ...(members ? [note('crew-a', 'Desktop', 'CREW-MEMBER-A: desktop is ready.', { groupId: 'crew' })] : []),
        note('growth', 'Growth lead', 'GROWTH-SEAT: ship Friday.'),
      ],
      [
        feed('w-facts', 'facts', 'ask'),
        feed('w-crew', 'crew', 'ask', { meta: { groupMode: 'compress' } }),
        ...(mode === 'debate' ? [feed('w-growth', 'growth', 'ask')] : []),
      ],
    )
  }

  function keyNow(): string {
    const board = useGraph.getState().snapshot()
    const group = board.cards.find((candidate) => candidate.id === 'crew')!
    return groupDigestCacheKey(board, group, membersOf(board, 'crew'), resolveProfileReviewModel(useGraph.getState().settings.model))
  }

  function storeDigest(text: string, extra: Partial<Output['versions'][number]>) {
    const output: Output = {
      id: 'crew-output',
      resultCardId: 'crew',
      chosenVersionId: 'crew-digest',
      versions: [{ id: 'crew-digest', number: 1, text, fromRunId: 'run-crew', createdAt: '2026-01-01T00:00:00.000Z', ...extra }],
    }
    useGraph.setState({ outputs: [output] })
  }

  function chips(item: HTMLElement) {
    return Array.from(item.querySelectorAll(':scope > .context-item__head .e-chip'), (chip) => chip.textContent)
  }

  function crewRow() {
    return row('wire:w-crew')
  }

  async function expectPromptFree(user: ReturnType<typeof userEvent.setup>, mode: Mode, marker: string) {
    await showPrompt(user)
    expect(rawText(), mode).not.toContain(marker)
    if (mode === 'debate') {
      for (const label of [`Growth lead · ${modelShortName('openai/gpt-5')}`, modelShortName('google/gemini-2.5-pro')]) {
        await chooseSpeaker(user, label)
        expect(rawText(), `${mode} ${label}`).not.toContain(marker)
        expect(rawText(), `${mode} ${label}`).toContain('SHARED-FACTS')
      }
    }
    await showOverview(user)
  }

  const UNSETTLED: ReadonlyArray<readonly [string, () => Partial<Output['versions'][number]>]> = [
    ['stale', () => ({ digestKey: 'digest:an-older-request' })],
    ['provisional', () => ({ digestKey: keyNow(), provisional: true })],
  ]

  for (const mode of ['answer', 'chat', 'debate'] as const) {
    for (const [label, extra] of UNSETTLED) {
      it(`${mode}: a ${label} digest shows as pending compaction, never settled, in Overview and Prompt`, async () => {
        const user = userEvent.setup()
        seedGroup(mode, true)
        storeDigest(OLD_DIGEST, extra())
        openAsk()
        const item = crewRow()
        expect(groupCountBadge(item), mode).toBe('1')
        expect(groupModeControl(item), mode).toHaveTextContent(words.peekStatusCompacted)
        expect(chips(item), mode).toEqual([words.peekStatusPending])
        expect(dialog().textContent, mode).not.toContain('Group · ')
        await user.click(disclosure(item))
        const body = item.querySelector<HTMLElement>(':scope > .context-item__body')!
        expect(body, mode).toHaveTextContent(words.peekNoSummaryYet)
        expect(body.textContent, mode).not.toContain(words.peekStatusPending)
        expect(dialog().textContent, mode).not.toContain('UNSETTLED-DIGEST-MARK')
        expect(body.textContent, mode).not.toContain('CREW-MEMBER-A')
        await expectPromptFree(user, mode, 'UNSETTLED-DIGEST-MARK')
        expectNoAiWork()
        closeAll()
      })
    }

    it(`${mode}: a current digest shows as settled`, async () => {
      const user = userEvent.setup()
      seedGroup(mode, true)
      storeDigest(CURRENT_DIGEST, { digestKey: keyNow() })
      openAsk()
      const item = crewRow()
      expect(groupCountBadge(item), mode).toBe('1')
      expect(groupModeControl(item), mode).toHaveTextContent(words.peekStatusCompacted)
      expect(chips(item), mode).toEqual([])
      await user.click(disclosure(item))
      expect(item.querySelector(':scope > .context-item__body'), mode).toHaveTextContent(CURRENT_DIGEST)
      await showPrompt(user)
      expect(rawText(), mode).toContain(CURRENT_DIGEST)
      expectNoAiWork()
      closeAll()
    })

    it(`${mode}: an empty Group shows Empty and never its old digest or a pending state`, async () => {
      const user = userEvent.setup()
      seedGroup(mode, true)
      storeDigest(OLD_DIGEST, { digestKey: keyNow() })
      act(() => useGraph.getState().removeCardFromGroup('crew-a'))
      openAsk()
      const item = crewRow()
      expect(groupCountBadge(item), mode).toBe('0')
      expect(groupModeControl(item), mode).toHaveTextContent(words.peekStatusCompacted)
      expect(chips(item), mode).toEqual([words.peekEmptyChip])
      await user.click(disclosure(item))
      const body = item.querySelector<HTMLElement>(':scope > .context-item__body')!
      expect(body, mode).toHaveTextContent(words.peekNoText)
      expect(body.textContent, mode).not.toContain(words.peekStatusPending)
      expect(dialog().textContent, mode).not.toContain('UNSETTLED-DIGEST-MARK')
      await expectPromptFree(user, mode, 'UNSETTLED-DIGEST-MARK')
      expectNoAiWork()
      closeAll()
    })
  }
})

describe('Prompt view', () => {
  function seedAnswer() {
    seed(
      [ask({ mode: 'answer' }, 'Ship Friday?'), note('facts', 'Launch facts', 'Desktop passes at 99.4%.'), note('up', 'Upstream only', 'Graph-only material.')],
      [feed('w-facts', 'facts', 'ask'), feed('w-up', 'up', 'facts')],
    )
  }

  it('shows one Answer prompt and one Chat prompt, each the compile the Overview reads', async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    seedAnswer()
    const graphText = compileAsk().text
    openAsk()
    await showPrompt(user)
    expect(within(rawRegion()).queryByRole('radiogroup')).toBeNull()
    expect(rawText()).toBe(graphText)
    expect(rawText()).toContain('## TASK\nShip Friday?')
    expect(rawText()).toContain('Graph-only material.')
    expect(dialog().querySelector('.context-surface__raw-text')?.tagName).toBe('PRE')
    await user.click(within(rawRegion()).getByRole('button', { name: words.copy }))
    expect(copy).toHaveBeenLastCalledWith(graphText)
    await showOverview(user)
    expect(childKeys('wire:w-facts')).toEqual(['indirect:w-up'])
    closeAll()

    seed(
      [ask({ mode: 'chat', chatMessages: [chatMessage('m1', 'user', 'Hi')] }, 'Ship Friday?'), note('facts', 'Launch facts', 'Desktop passes at 99.4%.')],
      [feed('w-facts', 'facts', 'ask')],
    )
    openAsk()
    await showPrompt(user)
    expect(within(rawRegion()).queryByRole('radiogroup')).toBeNull()
    expect(rawText()).toContain('<card title="Launch facts" strength="strong">\nDesktop passes at 99.4%.\n</card>')
    expect(rawText()).not.toContain('Ship Friday?')
    expect(rawText()!.endsWith('</card>\n\n## TASK\nHi')).toBe(true)
    expectNoAiWork()
  })

  it('uses the injected compile as the one prompt for live and compiled-only mounts', async () => {
    const user = userEvent.setup()
    seedAnswer()
    const compiled = compileAsk()
    renderInApp(<ContextPeek compiled={compiled} askAiCardId="ask" live={liveFor()} onReorder={vi.fn()} onClose={vi.fn()} />)
    await showPrompt(user)
    expect(within(rawRegion()).queryByRole('radiogroup')).toBeNull()
    expect(rawText()).toBe(compiled.text)
    closeAll()

    renderInApp(<ContextPeek compiled={compiled} askAiCardId="ask" onReorder={vi.fn()} onClose={vi.fn()} />)
    await showPrompt(user)
    expect(within(rawRegion()).queryByRole('radiogroup')).toBeNull()
    expect(within(rawRegion()).queryByRole('combobox')).toBeNull()
    expect(rawText()).toBe(compiled.text)
  })

  it('never shows the combined graph instruction as a Debate request', async () => {
    const user = userEvent.setup()
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5', 'growth'), seat('seat-b', 'anthropic/claude-sonnet-4')], debateMessages: [] }, 'Ship Friday?'),
        note('growth', 'Growth lead', 'Ship.'),
        note('facts', 'Launch facts', 'Desktop passes.'),
      ],
      [feed('w-growth', 'growth', 'ask'), feed('w-facts', 'facts', 'ask')],
    )
    openAsk()
    await showPrompt(user)
    expect(within(rawRegion()).getAllByRole('radiogroup')).toEqual([speakerPicker()])
    expect(within(rawRegion()).queryByText(words.peekCurrentHistory)).toBeNull()
    expect(rawText()).not.toContain('## TASK')
    expect(rawText()).not.toContain('Ship Friday?')
    closeAll()

    openAsk('Typed question')
    await showPrompt(user)
    expect(within(rawRegion()).getByText(words.peekCurrentHistory)).toBeVisible()
    expect(rawText()).toContain('Addressed to you now\nUser: Typed question')
  })

  it('starts no feedback timer when a copy resolves after the modal closed', async () => {
    const user = userEvent.setup()
    let resolveLate: (ok: boolean) => void = () => undefined
    vi.spyOn(clipboard, 'writeTextToClipboard').mockImplementationOnce(
      () => new Promise<boolean>((resolve) => { resolveLate = resolve }),
    )
    seedAnswer()
    openAsk()
    await showPrompt(user)
    await user.click(within(rawRegion()).getByRole('button', { name: words.copy }))
    const setTimer = vi.spyOn(window, 'setTimeout')
    closeAll()
    await act(async () => resolveLate(true))
    expect(setTimer.mock.calls.filter(([, delay]) => delay === 1200)).toEqual([])
    setTimer.mockRestore()
  })

  it('opens on Overview every time, switches views, and reports copy failure accessibly', async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(false)
    seedAnswer()
    openAsk()
    const view = within(dialog()).getByRole('radiogroup', { name: words.peekView })
    expect(within(view).getByRole('radio', { name: words.peekOverview })).toHaveAttribute('aria-checked', 'true')
    await showPrompt(user)
    expect(within(dialog()).queryByRole('region', { name: words.strong })).toBeNull()
    expect(within(dialog()).queryByRole('region', { name: words.weak })).toBeNull()

    const copyButton = () => within(rawRegion()).getByRole('button', { name: /^(Copy|Copied)$/ })
    await user.click(copyButton())
    const failure = await within(rawRegion()).findByRole('status')
    expect(failure).toHaveTextContent(/^Couldn’t copy$/)
    expect(copyButton()).toHaveTextContent(words.copy)

    copy.mockResolvedValueOnce(true)
    await user.click(copyButton())
    expect(await within(rawRegion()).findByRole('button', { name: words.copied })).toBeVisible()
    expect(within(rawRegion()).queryByRole('status')).toBeNull()

    act(() => useGraph.getState().setConnectionStrength('w-facts', 'weak'))
    expect(copyButton()).toHaveTextContent(words.copy)

    let resolveLate: (ok: boolean) => void = () => undefined
    copy.mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveLate = resolve }))
    await user.click(copyButton())
    expect(copy).toHaveBeenLastCalledWith(rawText())
    act(() => useGraph.getState().setConnectionStrength('w-facts', 'strong'))
    await act(async () => resolveLate(true))
    expect(copyButton()).toHaveTextContent(words.copy)
    expect(within(rawRegion()).queryByRole('status')).toBeNull()

    await showOverview(user)
    expect(section(words.strong)).toBeVisible()
    closeAll()

    openAsk()
    expect(within(dialog()).getByRole('radio', { name: words.peekOverview })).toHaveAttribute('aria-checked', 'true')
    expectNoAiWork()
  })

  it('resets copy feedback when the prompt text changes, so returning does not re-show it', async () => {
    const user = userEvent.setup()
    vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    seedAnswer()
    openAsk()
    await showPrompt(user)
    await user.click(within(rawRegion()).getByRole('button', { name: words.copy }))
    expect(await within(rawRegion()).findByRole('button', { name: words.copied })).toBeVisible()
    act(() => useGraph.getState().setConnectionStrength('w-facts', 'weak'))
    expect(within(rawRegion()).getByRole('button', { name: words.copy })).toBeInTheDocument()
    act(() => useGraph.getState().setConnectionStrength('w-facts', 'strong'))
    expect(within(rawRegion()).getByRole('button', { name: /^(Copy|Copied)$/ })).toHaveTextContent(words.copy)
  })

  it('resets copy feedback when the Debate speaker changes, so returning does not re-show it', async () => {
    const user = userEvent.setup()
    vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    seed(
      [
        ask({ mode: 'debate', debateParticipants: [seat('seat-a', 'openai/gpt-5'), seat('seat-b', 'anthropic/claude-sonnet-4')] }),
      ],
    )
    openAsk()
    await showPrompt(user)
    await user.click(within(rawRegion()).getByRole('button', { name: words.copy }))
    expect(await within(rawRegion()).findByRole('button', { name: words.copied })).toBeVisible()
    await chooseSpeaker(user, modelShortName('anthropic/claude-sonnet-4'))
    expect(within(rawRegion()).getByRole('button', { name: words.copy })).toBeInTheDocument()
    await chooseSpeaker(user, modelShortName('openai/gpt-5'))
    expect(within(rawRegion()).getByRole('button', { name: /^(Copy|Copied)$/ })).toHaveTextContent(words.copy)
  })

  it('restores Copy after the confirmation interval', async () => {
    const user = userEvent.setup()
    vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    seedAnswer()
    openAsk()
    await showPrompt(user)
    vi.useFakeTimers()
    fireEvent.click(within(rawRegion()).getByRole('button', { name: words.copy }))
    await act(async () => undefined)
    expect(within(rawRegion()).getByRole('button', { name: words.copied })).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1199))
    expect(within(rawRegion()).getByRole('button', { name: words.copied })).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(within(rawRegion()).getByRole('button', { name: words.copy })).toBeInTheDocument()
  })

  it('shows No text and no Copy action for a whitespace-only instruction', async () => {
    const user = userEvent.setup()
    seedAnswer()
    const compiled = compileAsk()
    renderInApp(<ContextPeek compiled={{ ...compiled, text: '  \n  ' }} askAiCardId="ask" onReorder={vi.fn()} onClose={vi.fn()} />)
    await showPrompt(user)
    expect(within(rawRegion()).getByText(words.peekNoText)).toBeVisible()
    expect(within(rawRegion()).queryByRole('button', { name: words.copy })).toBeNull()
    expect(rawText()).toBeUndefined()
  })
})

describe('offline inspection', () => {
  it('starts no AI work while opening, inspecting, copying and navigating in every mode', async () => {
    const user = userEvent.setup()
    vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: 'Be precise.', compactionMode: 'eager' } }))
    const states: Array<Partial<AskV3State>> = [
      { mode: 'answer', answerVersions: [] },
      { mode: 'chat', chatMessages: [chatMessage('m1', 'user', 'Q'), chatMessage('m2', 'assistant', 'A', { model: 'openai/gpt-5' })] },
      {
        mode: 'debate',
        debateParticipants: [seat('seat-a', 'openai/gpt-5', 'n1'), seat('seat-b', 'anthropic/claude-sonnet-4')],
        debateMessages: [{ id: 'd1', role: 'user', text: 'Opening', createdAt: '2026-01-01T00:00:00.000Z' }],
      },
    ]
    for (const state of states) {
      seed(
        [
          ask(state, 'Task'),
          note('n1', 'Alpha', 'Alpha text.'),
          note('n1-up', 'Alpha source', 'Alpha source text.'),
          note('n2', 'Bravo', 'Bravo text.'),
          card('tone', 'mod', '', { title: 'Tone', modV2: createSeedMod('switch') }),
        ],
        [
          feed('w-n1', 'n1', 'ask'),
          feed('w-n2', 'n2', 'ask', { strength: 'weak' }),
          feed('w-up', 'n1-up', 'n1'),
          feed('w-tone', 'tone', 'ask', { role: 'modifies' }),
        ],
      )
      useGraph.setState({ activeTool: 'pan', cardFocusRequest: null })
      const before = useGraph.getState()
      const cardsBefore = before.cards
      openAsk('A draft')
      for (const button of Array.from(dialog().querySelectorAll<HTMLButtonElement>('.context-item__disclosure'))) {
        await user.click(button)
      }
      await showPrompt(user)
      await user.click(within(rawRegion()).getByRole('button', { name: words.copy }))
      await within(rawRegion()).findByRole('button', { name: words.copied })
      if (state.mode === 'debate') await chooseSpeaker(user, modelShortName('anthropic/claude-sonnet-4'))
      else expect(within(rawRegion()).queryByRole('radiogroup')).toBeNull()
      await showOverview(user)
      await user.click(goTo(rowFor('n2'))!)
      expect(useGraph.getState().cardFocusRequest?.cardId, state.mode).toBe('n2')
      expect(useGraph.getState().cards, state.mode).toBe(cardsBefore)
      expect(useGraph.getState().runs, state.mode).toBe(before.runs)
      expect(useGraph.getState().compactionSummaries, state.mode).toBe(before.compactionSummaries)
      expectNoAiWork()
      closeAll()
    }
  })

  it('deletes connections directly via the Trash icon, toggles Group Full/Compacted, and caps 7-hop visual nesting at depth 5', async () => {
    const user = userEvent.setup()
    const chainNotes = Array.from({ length: 8 }, (_, index) =>
      note(`hop-${index}`, `Hop ${index}`, `Body for hop ${index}.`),
    )
    const chainWires = [
      feed('w-hop-0', 'hop-0', 'ask', { meta: { contextOrder: 0 } }),
      ...Array.from({ length: 7 }, (_, index) =>
        feed(`w-hop-${index + 1}`, `hop-${index + 1}`, `hop-${index}`),
      ),
    ]
    seed(
      [
        ask({ mode: 'answer' }, 'Review deep chain'),
        ...chainNotes,
        card('crew', 'group', '', { title: 'Research crew' }),
        note('m1', 'Member 1', 'First member.', { groupId: 'crew' }),
        note('m2', 'Member 2', 'Second member.', { groupId: 'crew' }),
      ],
      [
        ...chainWires,
        feed('w-crew', 'crew', 'ask', { meta: { contextOrder: 1 } }),
      ],
    )
    openAsk()

    expect(headerCount()).toBe('9')
    expect(row('wire:w-hop-0').dataset.depth).toBe('0')
    expect(row('indirect:w-hop-1').dataset.depth).toBe('1')
    expect(row('indirect:w-hop-2').dataset.depth).toBe('2')
    expect(row('indirect:w-hop-3').dataset.depth).toBe('3')
    expect(row('indirect:w-hop-4').dataset.depth).toBe('4')
    expect(row('indirect:w-hop-5').dataset.depth).toBe('5')
    expect(row('indirect:w-hop-6').dataset.depth).toBe('5')
    expect(row('indirect:w-hop-7').dataset.depth).toBe('5')
    expect(row('indirect:w-hop-1').querySelector(':scope > .context-item__head > .context-item__grip-slot')).toBeNull()

    const crew = row('wire:w-crew')
    expect(groupCountBadge(crew)).toBe('2')
    const modeBtn = within(crew).getByRole('button', { name: contextGroupModeLabel('Research crew') })
    expect(modeBtn).toHaveTextContent(words.groupFull)
    expect(modeBtn).toHaveAttribute('aria-pressed', 'false')
    await user.click(modeBtn)
    expect(useGraph.getState().connections.find((c) => c.id === 'w-crew')?.meta?.groupMode).toBe('compress')
    expect(within(row('wire:w-crew')).getByRole('button', { name: contextGroupModeLabel('Research crew') }))
      .toHaveTextContent(words.peekStatusCompacted)
    expect(disclosure(row('wire:w-crew'))).toHaveAttribute('aria-expanded', 'false')

    await user.click(within(row('wire:w-crew')).getByRole('button', {
      name: contextRemoveConnectionLabel('Research crew'),
    }))
    expect(useGraph.getState().connections.some((c) => c.id === 'w-crew')).toBe(false)
    expect(slot('wire:w-crew')).toBeNull()
    expect(headerCount()).toBe('8')
    act(() => useGraph.getState().undo())
    expect(useGraph.getState().connections.some((c) => c.id === 'w-crew')).toBe(true)
    expect(headerCount()).toBe('9')
    expectNoAiWork()
  })
})

function rowFor(cardId: string) {
  const found = document.querySelector<HTMLElement>(`.context-list .context-item[data-card-id="${cardId}"]`)
  if (!found) throw new Error(`No Context row for card ${cardId}`)
  return found
}
