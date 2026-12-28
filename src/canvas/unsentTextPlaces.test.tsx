// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as conversationRunner from '../brain/conversationRunner'
import { userMessage } from '../brain/transcript'
import * as clipboardAssets from '../shared/clipboardAssets'
import * as followUpRunner from '../brain/followUpRunner'
import { openRoomInput } from '../brain/roomInput'
import { useGraph } from '../graph/store'
import type { Card, CardAsset, Connection, Output, OutputVersion, RunRecord } from '../graph/types'
import { mountModSettings } from '../mods/faces/settings'
import { createSeedMod } from '../mods/seeds'
import { restartHold, unsentTextOutOfView, unsentTexts } from '../shared/unsentWork'
import { updateWords } from '../shared/updateWords'
import { words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { AskAiCard } from './cards/AskAiCard'
import { ConversationResultCard } from './cards/ConversationResultCard'
import { ResultCard } from './cards/ResultCard'
import { BoardFolderButton } from './BoardFolders'
import { ConnectionPopover } from './connections/ConnectionPopover'
import { HighlighterTray } from './HighlighterTray'
import { SettingsModal } from './SettingsModal'

const { runs } = vi.hoisted(() => ({ runs: { active: false } }))

vi.mock('../brain/askV3Runner', async (importOriginal) => ({
  ...await importOriginal<typeof import('../brain/askV3Runner')>(),
  isAskV3Running: () => runs.active,
}))
vi.mock('../brain/openRouterCatalog', async (importOriginal) => ({
  ...await importOriginal<typeof import('../brain/openRouterCatalog')>(),
  ensureOpenRouterCatalogFresh: vi.fn(async () => {}),
}))
vi.mock('@xyflow/react', async (importOriginal) => ({
  ...await importOriginal<typeof import('@xyflow/react')>(),
  useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
  ViewportPortal: ({ children }: { children: ReactNode }) => children,
}))

const initialState = useGraph.getState()
const createdAt = '2026-07-18T00:00:00.000Z'
const card = (id: string, kind: Card['kind'], more: Partial<Card> = {}): Card => ({
  id, kind, blocks: [{ id: `${id}-body`, text: '' }], position: { x: 0, y: 0 }, ...more,
})
const feeds = (from: string, to: string): Connection => ({
  id: `${from}-${to}`, from: { cardId: from }, to: { cardId: to },
  strength: 'strong', polarity: 'helps', role: 'feeds',
})

function showResult(sourceKind: 'askAi' | 'conversation', status: RunRecord['status'] = 'done') {
  const version = (id: string, number: number): OutputVersion => ({
    id, number, text: 'An answer', createdAt, fromRunId: 'run',
    ...(sourceKind === 'conversation'
      ? { transcript: [{ id: `${id}-first`, speakerKind: 'participant', speakerName: 'Critic', text: 'A concern' }] }
      : {}),
  } as OutputVersion)
  const output: Output = {
    id: 'output', resultCardId: 'result', chosenVersionId: 'v2', versions: [version('v1', 1), version('v2', 2)],
  }
  const run: RunRecord = {
    id: 'run', askAiCardId: 'source', producedVersionId: 'v2', kind: sourceKind === 'askAi' ? 'ask' : 'conversation',
    startedAt: createdAt, model: 'openai/fable-5', usedCardIds: [], usedConnectionIds: [],
    modIds: [], appliedMods: [], compiledInstruction: 'Frozen instruction', status,
  }
  useGraph.setState({
    cards: [card('source', sourceKind), card('result', 'result')],
    connections: [feeds('source', 'result')], outputs: [output], runs: [run],
  })
}

const nodeProps = (id: string) => (
  { id, selected: true, data: { selectedCardCount: 1 } } as unknown as NodeProps
)
const show = (element: ReactNode) => render(
  <OverlayProvider><ReactFlowProvider>{element}</ReactFlowProvider></OverlayProvider>,
)
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })

beforeEach(() => {
  runs.active = false
  HTMLElement.prototype.scrollTo = () => undefined
  useGraph.setState({
    cards: [], connections: [], outputs: [], runs: [], selectedCardIds: [], currentIdeaId: null,
    settings: {
      ...initialState.settings, apiKey: 'saved-key', provider: 'openrouter',
      model: 'default/model', models: ['default/model'], systemPrompt: 'Saved instructions',
    },
  })
  expect(restartHold()).toBeUndefined()
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  useGraph.setState(initialState)
  expect(restartHold()).toBeUndefined()
})

it('knows the question in an Ask AI box until it is cleared', () => {
  useGraph.setState({ cards: [card('ask', 'askAi')] })
  show(<AskAiCard {...nodeProps('ask')} />)
  const box = screen.getByRole('textbox', { name: 'Ask AI' })
  expect(restartHold()).toBeUndefined()
  type(box, 'Which day is best?')
  expect(unsentTexts()).toEqual(['Which day is best?'])
  expect(restartHold()).toBe('text')
  type(box, '   ')
  expect(restartHold()).toBeUndefined()
})

it('knows pictures that are still being added to an Ask AI box', async () => {
  let finish!: (assets: CardAsset[]) => void
  vi.spyOn(clipboardAssets, 'assetsFromFiles').mockReturnValue(new Promise((resolve) => { finish = resolve }))
  useGraph.setState({ cards: [card('ask', 'askAi')] })
  const { container } = show(<AskAiCard {...nodeProps('ask')} />)
  fireEvent.paste(screen.getByRole('textbox', { name: 'Ask AI' }), {
    clipboardData: { files: [new File(['photo'], 'photo.png', { type: 'image/png' })], items: [], getData: () => '' },
  })
  expect(container).toHaveTextContent('Adding')
  expect(restartHold()).toBe('text')
  expect(unsentTexts()).toEqual([])
  await act(async () => finish([]))
  expect(restartHold()).toBeUndefined()
})

it.each(['change', 'cancel'])('waits while the picture window of an Ask AI box is open, until %s', async (end) => {
  useGraph.setState({ cards: [card('ask', 'askAi')] })
  const { container, unmount } = show(<AskAiCard {...nodeProps('ask')} />)
  const choose = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add files or AI' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Attach images or PDFs' }))
  }
  await choose()
  expect(restartHold()).toBe('file')
  await act(async () => { container.querySelector('input[type=file]')!.dispatchEvent(new Event(end)) })
  expect(restartHold()).toBeUndefined()
  await choose()
  expect(restartHold()).toBe('file')
  await act(async () => unmount())
  expect(restartHold()).toBeUndefined()
})

it('waits while the Add folder window is open', async () => {
  let choose!: (folders: { folders: [] }) => void
  Object.defineProperty(window, 'eidoWorkspaces', { configurable: true, value: {
    boardFolders: async () => ({ folders: [] }),
    addBoardFolder: () => new Promise((resolve) => { choose = resolve }),
  } })
  useGraph.setState({ currentIdeaId: 'board' })
  show(<BoardFolderButton />)
  fireEvent.click(await screen.findByRole('button', { name: 'Board folders' }))
  const add = await screen.findByRole('button', { name: 'Add folder' })
  await waitFor(() => expect(add).toBeEnabled())
  fireEvent.click(add)
  await waitFor(() => expect(restartHold()).toBe('file'))
  await act(async () => choose({ folders: [] }))
  await waitFor(() => expect(restartHold()).toBeUndefined())
  cleanup()
  Reflect.deleteProperty(window, 'eidoWorkspaces')
})

it('knows a thread reply while its thread exists, says where it is, and lets go when the thread is gone', () => {
  const messages = [
    { id: 'question', role: 'user', text: 'Plan it.', createdAt },
    { id: 'answer', role: 'assistant', text: 'A plan', createdAt },
    { id: 'reply', role: 'user', text: 'Why?', replyTo: { id: 'answer' }, createdAt },
  ]
  const versions = [{ id: 'v1', number: 1, createdAt, messages }, { id: 'v2', number: 2, createdAt, messages: [] }]
  const showVersion = (activeVersionId: string) => useGraph.setState({
    cards: [card('ask', 'askAi', { meta: { askV3: { activeVersionId, versions } } as Card['meta'] })],
  })
  showVersion('v1')
  show(<AskAiCard {...nodeProps('ask')} />)
  fireEvent.click(screen.getAllByRole('button', { name: /^View thread/ })[0]!)
  type(screen.getByRole('textbox', { name: 'Reply in thread' }), 'Because of the harbour?')
  expect(unsentTexts()).toEqual(['Because of the harbour?'])
  expect(unsentTextOutOfView()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
  expect(restartHold()).toBe('text')
  expect(unsentTextOutOfView()).toBe(updateWords.unsentInThread)
  act(() => showVersion('v2'))
  expect(restartHold()).toBeUndefined()
  expect(unsentTextOutOfView()).toBeUndefined()
})

it('knows a message to a working AI until the AI has taken it', async () => {
  runs.active = true
  useGraph.setState({
    cards: [card('ask', 'askAi', { meta: { askV3: {
      activeVersionId: 'v1',
      versions: [{ id: 'v1', number: 1, createdAt, messages: [
        { id: 'question', role: 'user', text: 'Plan it.', createdAt },
        { id: 'answer', role: 'assistant', text: 'Working', streaming: true, createdAt },
      ] }],
    } } as Card['meta'] })],
  })
  let accept!: (result: 'accepted') => void
  const closeInput = openRoomInput('answer', () => new Promise((resolve) => { accept = resolve }))
  show(<AskAiCard {...nodeProps('ask')} />)
  const box = screen.getByRole('textbox', { name: 'Ask AI' })
  type(box, 'Use May.')
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(box).toHaveValue(''))
  expect(unsentTexts()).toEqual(['Use May.'])
  await act(async () => accept('accepted'))
  await waitFor(() => expect(restartHold()).toBeUndefined())
  await act(async () => { await closeInput() })
})

it('knows a follow-up, also when another version is on screen and while a question about it is open', async () => {
  showResult('askAi')
  let review!: Promise<boolean>
  vi.spyOn(followUpRunner, 'runFollowUp').mockImplementation(async (_version, _text, options) => {
    review = options!.confirmReplay!({
      instruction: 'Everything', provider: 'codex', model: 'default', files: [], signal: new AbortController().signal,
    })
    await review
    return { ok: true, messageId: 'answer', status: 'cancelled-before-start' }
  })
  show(<ResultCard {...nodeProps('result')} />)
  const box = () => screen.getByPlaceholderText(words.followUpPlaceholder)
  type(box(), 'What does it cost?')
  act(() => useGraph.getState().chooseVersion('output', 'v1'))
  expect(box()).toHaveValue('')
  expect(unsentTexts()).toEqual(['What does it cost?'])
  expect(unsentTextOutOfView()).toBe('Look under v2 of a Result.')
  act(() => useGraph.getState().chooseVersion('output', 'v2'))
  expect(unsentTextOutOfView()).toBeUndefined()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: words.interjectionSend })) })
  expect(box()).toHaveValue('')
  expect(unsentTexts()).toEqual(['What does it cost?'])
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
  expect(await review).toBe(false)
  await waitFor(() => expect(box()).toHaveValue('What does it cost?'))
  type(box(), '')
})

it('knows a new Conversation message until the Conversation has it', async () => {
  showResult('conversation')
  let finish!: () => void
  let saved: (() => void) | undefined
  vi.spyOn(conversationRunner, 'runConversation').mockImplementation((_id, options) => new Promise((resolve) => {
    saved = options?.onMessageSaved
    finish = () => resolve({ ok: false, reason: 'busy' } as never)
  }))
  show(<ConversationResultCard {...nodeProps('result')} />)
  const box = screen.getByPlaceholderText(words.interjectionPlaceholder)
  type(box, 'Look at the risk.')
  expect(unsentTexts()).toEqual(['Look at the risk.'])
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(box).toHaveValue('')
  expect(unsentTexts()).toEqual(['Look at the risk.'])
  act(() => {
    useGraph.setState({ runs: [{ ...useGraph.getState().runs[0]!, status: 'running' }] })
    useGraph.getState().appendTranscriptMessage('v2', userMessage('Look at the risk.'))
    saved?.()
  })
  expect(restartHold()).toBeUndefined()
  await act(async () => finish())
  expect(box).toHaveValue('')
  act(() => useGraph.setState({ runs: [{ ...useGraph.getState().runs[0]!, status: 'done' }] }))
  expect(restartHold()).toBeUndefined()
})

it('knows a connection reason until Enter saves it', () => {
  const connection: Connection = { ...feeds('note', 'ask'), polarity: 'pushesAgainst' }
  useGraph.setState({ cards: [card('note', 'note'), card('ask', 'askAi')], connections: [connection] })
  show(<ConnectionPopover connection={connection} labelX={0} labelY={0} pillRef={{ current: null }} onClose={vi.fn()} />)
  const box = screen.getByRole('textbox', { name: words.connectionReason })
  type(box, 'Too risky')
  expect(unsentTexts()).toEqual(['Too risky'])
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(restartHold()).toBeUndefined()
})

it('knows a saved connection reason that was cleared but not saved', () => {
  const connection: Connection = { ...feeds('note', 'ask'), polarity: 'pushesAgainst', reason: 'Too risky' }
  useGraph.setState({ cards: [card('note', 'note'), card('ask', 'askAi')], connections: [connection] })
  show(<ConnectionPopover connection={connection} labelX={0} labelY={0} pillRef={{ current: null }} onClose={vi.fn()} />)
  type(screen.getByRole('textbox', { name: words.connectionReason }), '')
  expect(restartHold()).toBe('text')
  expect(unsentTexts()).toEqual([])
})

it('knows the name of a highlight tag that does not exist yet', () => {
  useGraph.setState({
    activeTool: 'highlight', activeHighlightTagId: 'tag',
    highlightTags: [{ id: 'tag', name: 'Important', color: 'yellow', createdAt }],
  })
  show(<HighlighterTray />)
  fireEvent.click(screen.getByRole('button', { name: /Important/ }))
  const box = screen.getByRole('textbox', { name: words.highlightTagPlaceholder })
  type(box, 'Urgent')
  expect(unsentTexts()).toEqual(['Urgent'])
  type(box, 'important')
  expect(restartHold()).toBeUndefined()
})

it('knows Settings text that is saved only on close', () => {
  show(<SettingsModal initialCategory="board" onClose={vi.fn()} />)
  expect(restartHold()).toBeUndefined()
  const box = screen.getByRole('textbox', { name: words.systemPromptLabel })
  type(box, 'Write in plain words.')
  expect(unsentTexts()).toEqual(['Write in plain words.'])
  type(box, '')
  expect(restartHold()).toBe('text')
  expect(unsentTexts()).toEqual([])
  type(box, 'Saved instructions')
  expect(restartHold()).toBeUndefined()
})

it('waits for a typed key but never gives the key out', () => {
  show(<SettingsModal initialCategory="ai" onClose={vi.fn()} />)
  type(screen.getByLabelText(words.apiKeyLabel), 'made-up-key')
  expect(restartHold()).toBe('text')
  expect(unsentTexts()).toEqual([])
  type(screen.getByLabelText(words.apiKeyLabel), 'saved-key')
  expect(restartHold()).toBeUndefined()
  type(screen.getByLabelText(words.apiKeyLabel), '')
  expect(restartHold()).toBe('text')
})

it('knows a start command that was cleared', () => {
  useGraph.setState({ settings: { ...useGraph.getState().settings, provider: 'codex' } })
  show(<SettingsModal initialCategory="ai" onClose={vi.fn()} />)
  type(screen.getByLabelText(words.localHarnessCommandLabel), '')
  expect(restartHold()).toBe('text')
})

it('knows a changed start command and a model that is not in the list yet', () => {
  useGraph.setState({ settings: { ...useGraph.getState().settings, provider: 'codex' } })
  show(<SettingsModal initialCategory="ai" onClose={vi.fn()} />)
  type(screen.getByLabelText(words.localHarnessCommandLabel), 'codex-next')
  type(screen.getByPlaceholderText(words.modelAddHarnessPlaceholder), 'gpt-next')
  expect(unsentTexts()).toEqual(['gpt-next', 'codex-next'])
})

it('knows the text of a Mod that the Board refused to save', () => {
  const root = document.createElement('div')
  document.body.append(root)
  const mod = createSeedMod('slider', { createId: (role, ordinal) => `${role}-${ordinal}` })
  let refuse = true
  const mounted = mountModSettings({ root, mod, interactive: true, commit: () => !refuse })
  const title = root.querySelector<HTMLInputElement>('input[aria-label="Formality title"]')!
  title.focus()
  title.value = 'TONE'
  fireEvent.input(title)
  expect(restartHold()).toBeUndefined()
  title.blur()
  expect(unsentTexts()).toEqual(['TONE'])
  refuse = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(restartHold()).toBeUndefined()
  mounted.dispose()
})
