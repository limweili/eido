// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../../graph/store'
import type { Card, Connection, RunRecord } from '../../graph/types'
import { words } from '../../shared/words'
import { ASK_V3_META_KEY } from '../../brain/askMode'
import { runInlineChain, runInlineChat } from '../../brain/askV3Runner'
import { resetOpenRouterCatalogForTests } from '../../brain/openRouterCatalog'
import { OverlayProvider } from '../../ui/overlays'
import { setOpenRouterWebSearchReminderDismissed } from '../../ui/openRouterWebSearchReminder'
import { AskAiCard } from './AskAiCard'

vi.mock('../../brain/askV3Runner', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../brain/askV3Runner')>(),
  runInlineChain: vi.fn(async () => 'done'),
  runInlineChat: vi.fn(async () => 'done'),
  runInlineDebate: vi.fn(async () => 'done'),
  runInlineAnswer: vi.fn(async () => 'done'),
}))

vi.mock('../../brain/openRouterCatalog', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../brain/openRouterCatalog')>(),
  ensureOpenRouterCatalogFresh: vi.fn(async () => {}),
}))

const CREATED = '2026-01-01T00:00:00.000Z'

const answeredMeta = {
  [ASK_V3_META_KEY]: {
    versions: [{
      id: 'v1', number: 1, createdAt: CREATED,
      messages: [
        { id: 'u1', role: 'user', text: 'Write the memo.', createdAt: CREATED },
        { id: 'a1', role: 'assistant', text: 'The memo.', model: 'card/model', createdAt: CREATED },
      ],
    }],
    activeVersionId: 'v1',
    standaloneParticipants: [],
  },
}

function askCard(id: string, extra: Partial<Card> = {}): Card {
  return { id, kind: 'askAi', blocks: [{ id: `${id}-b`, text: 'Write the memo.' }], position: { x: 0, y: 0 }, model: 'card/model', ...extra }
}

function feed(id: string, from: string, to: string): Connection {
  return { id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds' }
}

function reset(cards: Card[], connections: Connection[] = [], linkupKeyPresent = false) {
  useGraph.setState({
    cards, connections, outputs: [], runs: [], intentLog: [], undoStack: [], redoStack: [],
    selection: null, selectedCardIds: [], activeTool: 'select', hydrated: false, keyPromptOpen: false,
    linkupKeyPresent,
    settings: {
      ...useGraph.getState().settings,
      apiKey: 'test-key', provider: 'openrouter', model: 'default/model', models: ['default/model', 'card/model'],
    },
  })
}

function renderCard(id: string) {
  const props = { id, selected: false, data: { selectedCardCount: 0 } } as unknown as NodeProps
  return render(
    <OverlayProvider>
      <ReactFlowProvider>
        <AskAiCard {...props} />
      </ReactFlowProvider>
    </OverlayProvider>,
  )
}

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn()
  resetOpenRouterCatalogForTests()
  vi.mocked(runInlineChain).mockClear()
  vi.mocked(runInlineChat).mockReset()
  vi.mocked(runInlineChat).mockImplementation(async () => 'done')
  setOpenRouterWebSearchReminderDismissed(true)
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('Ask AI composer regressions', () => {
  it('the paid notice re-counts jobs when another action re-arms it', async () => {
    const room = askCard('room', {
      agentic: true,
      meta: {
        reachMode: 'research',
        [ASK_V3_META_KEY]: {
          versions: [], standaloneParticipants: [
            { id: 's1', model: 'a/one' }, { id: 's2', model: 'b/two' }, { id: 's3', model: 'c/three' },
          ],
        },
      },
    })
    reset([room], [], true)
    const { container } = renderCard('room')
    const faces = container.querySelectorAll<HTMLButtonElement>('.ask-face-trigger')
    expect(faces).toHaveLength(3)

    fireEvent.click(faces[0]!)
    expect(screen.getByRole('textbox', { name: 'Ask AI' })).toHaveValue('@one ')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByText('Starts one paid research job. Press again to confirm.')).toBeInTheDocument()

    fireEvent.change(screen.getByRole('textbox', { name: 'Ask AI' }), { target: { value: '@all Go.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByText('Up to 3 paid jobs. Prices are per job. Press again to confirm.')).toBeInTheDocument()
    expect(screen.queryByText('Starts one paid research job. Press again to confirm.')).toBeNull()
  })

  it('Run in the Chain preview runs the chain after the first answer', async () => {
    reset(
      [askCard('up', { blocks: [{ id: 'up-b', text: 'Research the market.' }] }), askCard('down', { meta: answeredMeta })],
      [feed('w', 'up', 'down')],
    )
    renderCard('down')
    fireEvent.click(screen.getByRole('button', { name: 'Chain' }))
    const dialog = await screen.findByRole('dialog', { name: words.whatWillRun })
    const run = within(dialog).getAllByRole('button').find((button) => /^Run( \d+)?$/.test(button.textContent?.trim() ?? ''))!
    fireEvent.click(run)
    await waitFor(() => expect(runInlineChain).toHaveBeenCalledTimes(1))
    expect(runInlineChat).not.toHaveBeenCalled()
    expect(vi.mocked(runInlineChain).mock.calls[0]![1]).toMatchObject({ targetPrompt: 'Write the memo.', newVersion: true })
  })

  it('a refused chat turn gives the typed message back with a reason', async () => {
    reset([askCard('chat', { meta: answeredMeta })])
    vi.mocked(runInlineChat).mockImplementation(async () => 'plan-changed')
    renderCard('chat')
    const input = screen.getByRole('textbox', { name: 'Ask AI' })
    fireEvent.change(input, { target: { value: 'Why Friday?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(runInlineChat).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(input).toHaveValue('Why Friday?'))
    expect(screen.getByText(words.errGeneric)).toBeInTheDocument()
  })

  it('a refused chat turn returns the message after typing and erasing while waiting', async () => {
    reset([askCard('chat', { meta: answeredMeta })])
    let finish!: () => void
    vi.mocked(runInlineChat).mockImplementation(() => new Promise(resolve => { finish = () => resolve('plan-changed') }))
    renderCard('chat')
    const input = screen.getByRole('textbox', { name: 'Ask AI' })
    fireEvent.change(input, { target: { value: 'Why Friday?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(input).toHaveValue(''))
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.change(input, { target: { value: '' } })
    await act(async () => finish())
    expect(input).toHaveValue('Why Friday?')
  })

  it.each([
    ['gives the typed message back when Undo comes before it was written', false, 'Why Friday?'],
    ['does not bring the typed message back when Undo comes after it was written', true, ''],
  ])('%s', async (_, isWritten, left) => {
    reset([askCard('chat', { meta: answeredMeta })])
    let finish!: () => void
    vi.mocked(runInlineChat).mockImplementation(() => new Promise(resolve => { finish = () => resolve('canceled') }))
    renderCard('chat')
    const input = screen.getByRole('textbox', { name: 'Ask AI' })
    fireEvent.change(input, { target: { value: 'Why Friday?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(input).toHaveValue(''))
    const [version] = answeredMeta[ASK_V3_META_KEY].versions
    const question = { id: 'u2', role: 'user', text: 'Why Friday?', createdAt: CREATED }
    const written = { ...answeredMeta[ASK_V3_META_KEY], versions: [{ ...version, messages: [...version!.messages, question] }] }
    if (isWritten) {
      act(() => useGraph.setState({ cards: [askCard('chat', { meta: { [ASK_V3_META_KEY]: written } })] }))
      act(() => useGraph.setState({ cards: [askCard('chat', { meta: answeredMeta })] }))
    }
    await act(async () => finish())
    expect(input).toHaveValue(left)
    expect(screen.queryByText(words.errGeneric)).toBeNull()
  })

  it.each([
    ['spreadsheet cells with a picture of them', 'Total\t42', 'image.png', true],
    ['a copied picture file and its name', 'chart.png', 'chart.png', false],
    ['a screenshot', '', 'image.png', false],
  ])('pastes %s', (_, text, name, pastesText) => {
    reset([askCard('chat', { meta: answeredMeta })])
    renderCard('chat')
    const file = new File(['x'], name, { type: 'image/png' })
    const native = fireEvent.paste(screen.getByRole('textbox', { name: 'Ask AI' }), {
      clipboardData: { files: [file], items: [], getData: () => text },
    })
    expect(native).toBe(pastesText)
  })

  it('Escape in a thread removes the quote first, then closes the thread', async () => {
    const [version] = answeredMeta[ASK_V3_META_KEY].versions
    reset([askCard('chat', { meta: { [ASK_V3_META_KEY]: {
      ...answeredMeta[ASK_V3_META_KEY],
      versions: [{ ...version, messages: [...version.messages,
        { id: 'u2', role: 'user', text: 'Why this one?', createdAt: CREATED, replyTo: { id: 'a1' } },
        { id: 'a2', role: 'assistant', text: 'It is shorter.', model: 'card/model', createdAt: CREATED, replyTo: { id: 'u2' } },
      ] }],
    } } })])
    renderCard('chat')
    fireEvent.click(screen.getAllByRole('button', { name: /View thread/ })[0])
    const pane = await screen.findByRole('dialog', { name: 'Thread' })
    fireEvent.click(within(pane).getAllByRole('button', { name: /^Reply/ })[0])
    const box = within(pane).getByRole('textbox', { name: 'Reply in thread' })
    expect(within(pane).getByRole('button', { name: 'Cancel reply' })).toBeInTheDocument()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(within(pane).queryByRole('button', { name: 'Cancel reply' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Thread' })).toBeInTheDocument()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Thread' })).toBeNull()
  })

  it('sends a drafted reply as a plain message when Undo took its message away', async () => {
    const [version] = answeredMeta[ASK_V3_META_KEY].versions
    reset([askCard('chat', { meta: { [ASK_V3_META_KEY]: {
      ...answeredMeta[ASK_V3_META_KEY],
      versions: [{ ...version, messages: [...version.messages,
        { id: 'u2', role: 'user', text: 'Why this one?', createdAt: CREATED },
        { id: 'a2', role: 'assistant', text: 'It is shorter.', model: 'card/model', createdAt: CREATED },
      ] }],
    } } })])
    renderCard('chat')
    fireEvent.click(screen.getAllByRole('button', { name: /^Reply/ }).reverse()[0]!)
    expect(screen.getByRole('button', { name: 'Cancel reply' })).toBeInTheDocument()
    act(() => useGraph.setState({ cards: [askCard('chat', { meta: answeredMeta })] }))
    const input = screen.getByRole('textbox', { name: 'Ask AI' })
    fireEvent.change(input, { target: { value: 'And a title?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(runInlineChat).toHaveBeenCalledTimes(1))
    expect(vi.mocked(runInlineChat).mock.calls[0]![1]).toBe('And a title?')
    expect(JSON.stringify(vi.mocked(runInlineChat).mock.calls[0])).not.toContain('a2')
  })

  it('a busy card says so and keeps the message', async () => {
    reset([askCard('chat', { meta: answeredMeta })])
    vi.mocked(runInlineChat).mockImplementation(async () => 'busy')
    renderCard('chat')
    const input = screen.getByRole('textbox', { name: 'Ask AI' })
    fireEvent.change(input, { target: { value: 'Again?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByText(words.askRunBusy)).toBeInTheDocument())
    expect(input).toHaveValue('Again?')
  })

  it('adding a Linkup key drops an open reminder for good', async () => {
    setOpenRouterWebSearchReminderDismissed(false)
    reset([askCard('web')])
    renderCard('web')
    fireEvent.click(screen.getByRole('button', { name: 'Web' }))
    expect(await screen.findByRole('dialog', { name: words.openRouterWebSearchTitle })).toBeInTheDocument()

    act(() => useGraph.setState({ linkupKeyPresent: true }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: words.openRouterWebSearchTitle })).toBeNull())
    act(() => useGraph.setState({ linkupKeyPresent: false }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('dialog', { name: words.openRouterWebSearchTitle })).toBeNull()
  })

  it('groups the add menu into files, AIs, and connected Cards', () => {
    reset([askCard('room'), askCard('source', { title: 'Onboarding' })], [feed('wire', 'source', 'room')])
    renderCard('room')
    fireEvent.click(screen.getByRole('button', { name: 'Add files or AI' }))
    const models = screen.getByRole('group', { name: 'Add AI model' })
    const cards = screen.getByRole('group', { name: 'Add connected Card' })
    const attach = screen.getByRole('menuitem', { name: 'Attach images or PDFs' })
    expect(within(models).getByRole('menuitem', { name: 'Browse all models' })).toBeVisible()
    expect(within(cards).getAllByRole('menuitem')).toHaveLength(1)
    expect(models).not.toContainElement(attach)
    expect(cards).not.toContainElement(attach)
  })

  it('adds the chosen connected Card as an AI', () => {
    reset([askCard('room'), askCard('source', { title: 'Onboarding' })], [feed('wire', 'source', 'room')])
    renderCard('room')
    fireEvent.click(screen.getByRole('button', { name: 'Add files or AI' }))
    fireEvent.click(within(screen.getByRole('group', { name: 'Add connected Card' })).getByRole('menuitem'))
    expect(useGraph.getState().connections[0]!.meta?.aiParticipant).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Browse all models' })).toBeNull()
  })

  it('hides connected Cards from the add menu while a reply is running', () => {
    reset([askCard('room'), askCard('source', { title: 'Onboarding' })], [feed('wire', 'source', 'room')])
    useGraph.setState({ runs: [{ id: 'run', kind: 'ask', askAiCardId: 'room', status: 'running' } as RunRecord] })
    renderCard('room')
    fireEvent.click(screen.getByRole('button', { name: 'Add files or AI' }))
    expect(screen.getByRole('group', { name: 'Add AI model' })).toBeVisible()
    expect(screen.queryByRole('group', { name: 'Add connected Card' })).toBeNull()
  })

  it('Add AI is unavailable in a full room', () => {
    const seats = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, model: `m/${i}` }))
    reset([askCard('full', { meta: { [ASK_V3_META_KEY]: { versions: [], standaloneParticipants: seats } } })])
    renderCard('full')
    expect(screen.queryByRole('button', { name: 'Add files or AI' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Attach images or PDFs' }))
    expect(screen.getByRole('menuitem', { name: 'Attach images or PDFs' })).toBeVisible()
    expect(screen.queryByText('Browse all models')).toBeNull()
  })
})
