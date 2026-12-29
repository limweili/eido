// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../brain/openRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../brain/openRouter')>()
  const streamCompletionWithAccess = vi.fn()
  return {
    ...actual,
    streamCompletionWithAccess,
    bindCompletionAccess: (accessGrant: never, injected?: never) => injected
      ?? ((instruction: string, options: object) => streamCompletionWithAccess(instruction, { ...options, accessGrant })),
  }
})
vi.mock('../../brain/openRouterCatalog', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../brain/openRouterCatalog')>(),
  ensureOpenRouterCatalogFresh: vi.fn(async () => {}),
}))

import { followUpModel } from '../../brain/cardAiSettings'
import { runConversation } from '../../brain/conversationRunner'
import { compileDebateSharedContext, debateSpeakerPrompt, privateAssets, privateBriefText } from '../../brain/askV3Prompt'
import { contextEntryForCard, gatherConnectedThought } from '../../brain/compiler'
import { planAiExecution } from '../../brain/executionPlan'
import { listFollowUpInputCandidates, materializeFollowUpInput } from '../../brain/followUpInputs'
import { runFollowUp } from '../../brain/followUpRunner'
import { groupModeToSend } from '../../brain/groupDigestFreshness'
import { InterruptedAnswerError, streamCompletionWithAccess } from '../../brain/openRouter'
import { resetOpenRouterCatalogForTests, seedOpenRouterCatalogForTests } from '../../brain/openRouterCatalog'
import { runCard, runGroupCompression } from '../../brain/runEngine'
import { useGraph } from '../../graph/store'
import type { Card, Connection } from '../../graph/types'
import { createSeedMod } from '../../mods/seeds'
import { words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { AskContextPeek } from '../AskContextPeek'
import { ConversationCard } from './ConversationCard'
import { GroupCard } from './GroupCard'
import { ResultCard } from './ResultCard'

const DAY = 24 * 60 * 60 * 1000
const BLIND = 'maker/blind'
const SEES = 'maker/sees'
const FIRST_STATE = useGraph.getState()

type Sent = Readonly<{ model: string; images: string[]; instruction: string }>
let sent: Sent[]

function models(blindReads = false, fetchedAt = Date.now()) {
  seedOpenRouterCatalogForTests([[BLIND, blindReads], [SEES, true]].map(([id, supportsVision]) => ({
    id: id as string, name: id === BLIND ? 'Blind' : 'Sees', vendor: 'maker', created: 1, contextLength: 100_000, promptPerMillion: 1, completionPerMillion: 1,
    supportsTools: true, supportsReasoning: true, supportsVision: supportsVision as boolean, isFree: false, isVariant: false, weeklyRank: 1, intelligenceIndex: null,
  })), fetchedAt)
}

const picture = (name: string) => ({
  id: name, kind: 'image' as const, name, mimeType: 'image/png', size: 3, createdAt: '2026-01-01T00:00:00.000Z', dataUrl: 'data:image/png;base64,AAAA',
})
const card = (id: string, kind: Card['kind'], text: string, extra: Partial<Card> = {}): Card => ({
  id, kind, title: id, blocks: text ? [{ id: `${id}-text`, text }] : [], position: { x: 0, y: 0 }, ...extra,
})
const feed = (from: string, to: string, extra: Partial<Connection> = {}): Connection => ({
  id: `${from}-${to}`, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...extra,
})

function board(cards: Card[], connections: Connection[], model = BLIND) {
  useGraph.setState((state) => ({
    settings: { ...state.settings, provider: 'openrouter', model, models: [BLIND, SEES], apiKey: 'made-up' },
    cards, connections, outputs: [], runs: [], selectedCardIds: [],
  }))
}

function show(Shown: ComponentType<NodeProps>, id: string) {
  return render(<OverlayProvider><ReactFlowProvider>
    <Shown {...({ id, selected: true, data: { selectedCardCount: 1 } } as unknown as NodeProps)} />
  </ReactFlowProvider></OverlayProvider>)
}

function openContext() {
  render(<OverlayProvider><AskContextPeek askAiCardId="ask" activeDraft="What is on them?" onClose={() => {}} /></OverlayProvider>)
  for (let level = 0; level < 5; level += 1) {
    document.querySelectorAll('.context-item__disclosure[aria-expanded="false"]').forEach((item) => fireEvent.click(item))
  }
  return document.body.textContent!
}

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn() as never
  sent = []
  models()
  vi.mocked(streamCompletionWithAccess).mockImplementation((async (instruction: string, options: {
    model: string; assets?: { name: string }[]; onChunk: (chunk: string) => void
  }) => {
    sent.push({ model: options.model, images: (options.assets ?? []).map((asset) => asset.name), instruction })
    options.onChunk('Reply.')
    return 'Reply.'
  }) as never)
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  resetOpenRouterCatalogForTests()
  useGraph.setState(FIRST_STATE, true)
})

describe('a follow-up on a Result', () => {
  const LINE = 'Not sent, because Blind can’t read pictures: photo.png'

  async function firstAnswer() {
    board([
      card('ask', 'askAi', 'What is this?', { model: BLIND }),
      card('late', 'note', 'Look at the chart.', { title: 'Photo Card', assets: [picture('photo.png')] }),
    ], [])
    expect(await runCard('ask')).toMatchObject({ ok: true })
    return useGraph.getState().outputs[0]!
  }

  const followUp = async () => askOnce((await firstAnswer()).resultCardId)

  async function askOnce(resultCardId: string) {
    act(() => useGraph.setState((state) => ({ selectedCardIds: [resultCardId], connections: [...state.connections, feed('late', resultCardId)] })))
    const view = show(ResultCard, resultCardId)
    fireEvent.click(screen.getByRole('button', { name: 'Add Card' }))
    fireEvent.click([...document.querySelectorAll('.reply-source')].find((source) => source.textContent!.includes('Photo Card'))!)
    const preview = document.querySelector('.reply-review')!.textContent
    fireEvent.click(screen.getByRole('button', { name: 'Add to next message' }))
    await waitFor(() => expect(document.querySelector('.reply-chip')).toBeInTheDocument())
    const composer = document.querySelector('.followup-ask')!.textContent
    const ask = async () => {
      const calls = sent.length
      const field = document.querySelector('.followup-input')!
      fireEvent.change(field, { target: { value: 'What does it say?' } })
      await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
      await waitFor(() => expect(sent).toHaveLength(calls + 1))
    }
    await ask()
    return { preview, composer, receipt: () => view.container.querySelector('.followup-bubble.user')!.textContent, ask }
  }

  it('says before and after sending which image the model does not get', async () => {
    const { preview, composer, receipt } = await followUp()
    expect(sent[1]!.images).toEqual([])
    expect(preview).toContain(LINE)
    expect(composer).toContain(LINE)
    expect(receipt()).toContain(LINE)
    fireEvent.click(screen.getByRole('button', { name: 'Photo Card' }))
    expect(document.querySelector('.reply-review')!.textContent).toContain(LINE)
  })

  it('also says it about an image of an earlier question, before and after sending the next one', async () => {
    models(true)
    const { ask, receipt } = await followUp()
    act(() => models())
    expect(document.querySelector('.followup-ask .reply-not-sent.nowheel')).toHaveTextContent(LINE)
    await ask()
    expect(sent[2]!.images).toEqual([])
    expect(sent[2]!.instruction).toContain('cannot read pictures: "photo.png"')
    expect(document.querySelectorAll('.followup-bubble.user')[1]).toHaveTextContent(LINE)
    expect(receipt()).not.toContain('Not sent')
    act(() => models(true))
    expect(document.querySelectorAll('.followup-bubble.user')[1]).toHaveTextContent(LINE)
    expect(document.querySelector('.followup-ask')).not.toHaveTextContent('Not sent')
  })

  it('shows the line and the broken-off answer, also after a retry and when the Card is opened again', async () => {
    const { resultCardId } = await firstAnswer()
    vi.mocked(streamCompletionWithAccess).mockImplementationOnce((async (instruction: string, options: {
      model: string; assets?: { name: string }[]; onChunk: (chunk: string) => void
    }) => {
      sent.push({ model: options.model, images: (options.assets ?? []).map((asset) => asset.name), instruction })
      options.onChunk('Half an ')
      throw new InterruptedAnswerError('answer-cut-off', 'Half an ')
    }) as never)
    const { ask } = await askOnce(resultCardId)
    const bubbles = () => [...document.querySelectorAll('.followup-bubble')].map((bubble) => [
      bubble.classList.contains('user') ? 'question' : bubble.querySelector('.bubble-text')?.textContent?.trim(),
      bubble.textContent!.split(LINE).length - 1,
      bubble.textContent!.split(words.followUpFailed).length - 1,
    ])
    await waitFor(() => expect(bubbles()).toEqual([['question', 1, 0], ['Half an', 0, 1]]))
    await waitFor(() => expect(document.querySelector('.reply-chip')).toBeInTheDocument())
    await ask()
    const afterRetry = [['question', 1, 0], ['Half an', 0, 1], ['question', 1, 0], ['Reply.', 0, 0]]
    await waitFor(() => expect(bubbles()).toEqual(afterRetry))
    expect(sent.slice(1).map(({ images }) => images)).toEqual([[], []])
    expect(sent[2]!.instruction.split('cannot read pictures: "photo.png"')).toHaveLength(2)
    expect(sent[2]!.instruction).not.toContain('Half an')
    cleanup()
    act(() => models(true))
    show(ResultCard, resultCardId)
    expect(bubbles()).toEqual(afterRetry)
  })

  it('says nothing when the image is sent', async () => {
    models(true)
    const { preview, composer, receipt } = await followUp()
    expect(sent[1]!.images).toEqual(['photo.png'])
    expect([preview, composer, receipt()].join()).not.toContain('Not sent')
  })

  it('uses the model of the Card when the Card has one, and else the model of the run', () => {
    const settings = { ...useGraph.getState().settings, provider: 'openrouter' as const, model: 'maker/board' }
    const run = { provider: 'openrouter' as const, model: BLIND }
    expect(followUpModel(run, { model: SEES }, settings)).toBe(SEES)
    expect(followUpModel(run, {}, settings)).toBe(BLIND)
    expect(followUpModel({ ...run, provider: 'codex' }, {}, settings)).toBe('maker/board')
  })

  it('keeps saying what was really sent when the list of models changes later', async () => {
    const { receipt } = await followUp()
    act(() => models(true))
    expect(receipt()).toContain(LINE)
    act(() => models(false, Date.now() - 40 * DAY))
    expect(receipt()).toContain(LINE)
  })

  it('keeps the line of each question, names an image once, and opens a Card without images without the line', async () => {
    const { resultCardId, versions } = await firstAnswer()
    useGraph.setState((state) => ({ cards: [...state.cards, card('plain', 'note', 'No picture.'), card('other', 'note', 'Only text.'),
      card('again', 'note', 'Same name.', { assets: [picture('photo.png')] })] }))
    const input = (id: string) => {
      const made = materializeFollowUpInput(useGraph.getState().snapshot(), versions[0]!.id, id)
      return made.ok ? [made.input] : []
    }
    expect(await runFollowUp(versions[0]!.id, 'Without an image?', { inputs: input('plain') })).toMatchObject({ ok: true })
    expect(useGraph.getState().graph().cardById(resultCardId)).not.toHaveProperty('meta')
    expect(await runFollowUp(versions[0]!.id, 'With one?', { inputs: [...input('late'), ...input('again')] })).toMatchObject({ ok: true })
    await new Promise((done) => setTimeout(done, 5))
    expect(await runFollowUp(versions[0]!.id, 'And now?', { inputs: input('other') })).toMatchObject({ ok: true })
    const [copyId] = useGraph.getState().duplicateCard(resultCardId)
    expect(useGraph.getState().graph().cardById(copyId!)).not.toHaveProperty('meta')
    show(ResultCard, resultCardId)
    const lines = [...document.querySelectorAll('.followup-bubble.user')].map((bubble) => bubble.querySelector('.reply-not-sent')?.textContent)
    expect(lines).toEqual([undefined, LINE, LINE])
    fireEvent.click(document.querySelectorAll('.followup-bubble.user')[2]!.querySelector('.reply-receipts button')!)
    expect(document.querySelector('.reply-review pre')).toHaveTextContent('Only text.')
    expect(document.querySelector('.reply-review')).not.toHaveTextContent('Not sent')
  })

  it('does not say of an image that was sent that it was not, when the list says so later', async () => {
    models(true)
    const { receipt } = await followUp()
    act(() => models())
    expect(sent[1]!.images).toEqual(['photo.png'])
    expect(receipt()).toContain('Photo Card')
    expect(receipt()).not.toContain('Not sent')
    fireEvent.click(screen.getByRole('button', { name: 'Photo Card' }))
    expect(document.querySelector('.reply-review')).not.toHaveTextContent('Not sent')
  })

  it('says nothing about a question from before the names were saved', async () => {
    const { receipt } = await followUp()
    act(() => useGraph.setState((state) => ({ cards: state.cards.map(({ meta: _meta, ...item }) => item) })))
    expect(receipt()).toContain('Photo Card')
    expect(receipt()).not.toContain('Not sent')
  })

  it('decides once, so that the request and the saved names agree when the list changes in between', async () => {
    const { resultCardId, versions } = await firstAnswer()
    const begin = useGraph.getState().beginFollowUpTurn
    useGraph.setState({ beginFollowUpTurn: async (...turn) => {
      await begin(...turn)
      models(true)
    } })
    const input = materializeFollowUpInput(useGraph.getState().snapshot(), versions[0]!.id, 'late')
    expect(await runFollowUp(versions[0]!.id, 'What does it say?', { inputs: input.ok ? [input.input] : [] })).toMatchObject({ ok: true })
    expect(sent[1]!.images).toEqual([])
    expect(sent[1]!.instruction).toContain('cannot read pictures: "photo.png"')
    show(ResultCard, resultCardId)
    expect(document.querySelector('.followup-bubble.user')).toHaveTextContent(LINE)
  })

  it('keeps the line after Undo and Redo of an earlier move of the Result', async () => {
    const { resultCardId } = await firstAnswer()
    act(() => useGraph.getState().moveCard(resultCardId, { x: 300, y: 300 }))
    const { receipt } = await askOnce(resultCardId)
    const position = () => useGraph.getState().graph().cardById(resultCardId)!.position
    const steps = useGraph.getState().undoStack.length
    for (let step = 0; step < steps && position().x === 300; step += 1) {
      act(() => useGraph.getState().undo())
      if (document.querySelector('.followup-bubble.user')) expect(receipt()).toContain(LINE)
    }
    expect(position()).not.toEqual({ x: 300, y: 300 })
    while (useGraph.getState().redoStack.length > 0) {
      act(() => useGraph.getState().redo())
      if (document.querySelector('.followup-bubble.user')) expect(receipt()).toContain(LINE)
    }
    expect(position()).toEqual({ x: 300, y: 300 })
    expect(receipt()).toContain(LINE)
  })
})

describe('a Compacted Group whose own model reads only text', () => {
  const group = (answering: string, texts: [string, string] = ['', '']) => board([
    card('ask', 'askAi', 'What is on them?', { model: answering }),
    card('crew', 'group', '', { model: BLIND }),
    card('one', 'note', texts[0], { groupId: 'crew', assets: [picture('one.png')] }),
    card('two', 'note', texts[1], { groupId: 'crew', assets: [picture('two.png')] }),
  ], [feed('crew', 'ask', { meta: { groupMode: 'compress' } })])
  const plannedCalls = () => planAiExecution(useGraph.getState().snapshot(), { kind: 'ask', askAiCardId: 'ask' })!
    .providerCallManifest.map((call) => call.callClass)

  it('sends Cards that hold only images in full, and pays for no summary', async () => {
    group(SEES)
    const before = openContext()
    expect(before).toContain(words.groupOnlyImages)
    expect(before).toContain('image: one.png')
    expect(before).not.toContain(words.peekNoSummaryYet)
    expect(screen.queryByRole('button', { name: /Full|Compacted/ })).not.toBeInTheDocument()
    expect(plannedCalls()).not.toContain('group-digest')
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent.map(({ model, images }) => [model, images])).toEqual([[SEES, ['one.png', 'two.png']]])
    expect(sent[0]!.instruction).toContain('[image: one.png] [image: two.png]')
    expect(sent[0]!.instruction).not.toContain('summarized="true"')
    expect(useGraph.getState().runs[0]!.usedCardIds).toEqual(expect.arrayContaining(['crew', 'one', 'two']))
    const { versions } = useGraph.getState().outputs[0]!
    expect(listFollowUpInputCandidates(useGraph.getState().snapshot(), versions[0]!.id)
      .filter(({ sourceId }) => sourceId === 'one' || sourceId === 'two').map(({ state }) => state)).toEqual(['already-included', 'already-included'])
    expect(materializeFollowUpInput(useGraph.getState().snapshot(), versions[0]!.id, 'crew', { resend: true }))
      .toMatchObject({ ok: true, input: { assets: [{ name: 'one.png' }, { name: 'two.png' }] } })
  })

  it.each<[string, Card[], string]>([
    ['only images', [card('a', 'note', '', { assets: [picture('a.png')] }), card('b', 'note', '')], 'full'],
    ['only images and a damaged Card', [card('a', 'note', '', { assets: [picture('a.png')] }),
      card('b', 'note', 'Old text.', { meta: { unreadable: { reason: 'damaged', records: [] } } })], 'full'],
    ['an image and text', [card('a', 'note', 'Text.', { assets: [picture('a.png')] })], 'compress'],
    ['an image and a file', [card('a', 'note', '', { assets: [picture('a.png'), { ...picture('b.pdf'), kind: 'file' }] })], 'compress'],
    ['an image and an answer', [card('a', 'note', '', { assets: [picture('a.png')] }), card('b', 'result', '')], 'compress'],
    ['nothing', [card('a', 'note', '')], 'compress'],
  ])('is sent as it should be when it holds %s', (_name, members, mode) => {
    const crew = card('crew', 'group', '', { model: BLIND })
    board([crew, ...members], [])
    expect(groupModeToSend(useGraph.getState().snapshot(), crew, members, 'compress')).toBe(mode)
  })

  it('plans the same calls as a Full Group, and no summary from its own button', () => {
    group(SEES)
    const compacted = plannedCalls()
    expect(planAiExecution(useGraph.getState().snapshot(), { kind: 'groupCompression', groupCardId: 'crew' })).toBeUndefined()
    useGraph.setState((state) => ({ connections: state.connections.map((wire) => ({ ...wire, meta: { groupMode: 'full' } })) }))
    expect(compacted).toEqual(plannedCalls())
  })

  it('keeps an open Context equal to the plan when the list of models changes', () => {
    group(SEES)
    expect(openContext()).toContain(words.groupOnlyImages)
    act(() => models(true))
    expect(plannedCalls()).toContain('group-digest')
    expect(document.body).not.toHaveTextContent(words.groupOnlyImages)
    expect(document.body).toHaveTextContent(words.peekNoSummaryYet)
  })

  it('keeps a Mod on one Card on that Card when the Group is sent in full', () => {
    group(SEES)
    useGraph.setState((state) => ({
      cards: [...state.cards, card('tone', 'mod', '', { modV2: createSeedMod('switch') })],
      connections: [...state.connections, feed('tone', 'one', { role: 'modifies' }), feed('crew', 'one')],
    }))
    const scope = () => gatherConnectedThought(useGraph.getState().snapshot(), 'ask').sections.mods.map((mod) => mod.scope)
    const compacted = scope()
    useGraph.setState((state) => ({ connections: state.connections.map((wire) => wire.id === 'crew-ask' ? { ...wire, meta: { groupMode: 'full' } } : wire) }))
    expect(compacted).toHaveLength(1)
    expect(compacted[0]).toContain('one')
    expect(compacted).toEqual(scope())
  })

  it('gives an AI the Cards of its own Group in full, as a Full Group does', () => {
    group(SEES)
    const speaker = { id: 'crew-ask', noteId: 'crew', model: SEES, auto: false }
    const own = () => {
      const { cards, connections } = useGraph.getState()
      const crew = cards.find(({ id }) => id === 'crew')!
      const snapshot = useGraph.getState().snapshot()
      return [
        contextEntryForCard(snapshot, { card: crew, groupMode: connections[0]!.meta!.groupMode }),
        privateBriefText(snapshot, crew, [speaker], { ...speaker, id: 'wire:crew-ask' }),
        privateAssets(snapshot, crew, [speaker], { ...speaker, id: 'wire:crew-ask' }).map(({ name }) => name),
      ] as const
    }
    const compacted = own()
    expect(compacted[0].assets.map(({ name }) => name)).toEqual(['one.png', 'two.png'])
    expect(compacted[0].text).toContain('Title: one')
    expect(compacted[1]).toContain('Title: two')
    expect(compacted[2]).toEqual(['one.png', 'two.png'])
    useGraph.setState((state) => ({ connections: state.connections.map((wire) => ({ ...wire, meta: { groupMode: 'full' } })) }))
    expect(compacted).toEqual(own())
  })

  it('has no note about its summary when it is sent in full', async () => {
    group(SEES, ['Ship on Friday.', ''])
    useGraph.setState((state) => ({ connections: state.connections.map((wire) => ({ ...wire, meta: { groupMode: 'full' } })) }))
    expect(openContext()).not.toContain(words.partlyLeftOutOfContext)
    cleanup()
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent.map(({ images }) => images)).toEqual([['one.png', 'two.png']])
    expect(sent[0]!.instruction).not.toContain('cannot read pictures')
  })

  it('tells an answering AI that reads only text which images there are', async () => {
    group(BLIND)
    expect(openContext()).toContain('Not sent, because Blind can’t read pictures: one.png, two.png')
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent.map(({ images }) => images)).toEqual([[]])
    expect(sent[0]!.instruction).toContain('cannot read pictures: "one.png" and "two.png"')
  })

  it('names the images that a summary of the other text does not hold', async () => {
    const line = '(Not in this summary because the model that writes it cannot read pictures: "one.png" and "two.png".)'
    group(SEES, ['Ship on Friday.', ''])
    expect(openContext()).toContain(line)
    cleanup()
    expect(plannedCalls()).toContain('group-digest')
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent.map(({ model, images }) => [model, images])).toEqual([[BLIND, []], [SEES, []]])
    expect(sent[1]!.instruction).toContain(`Reply.\n${line}`)
    models(true)
    expect(openContext()).toContain(line)
  })

  it('says nothing about images that the summary was made from', async () => {
    models(true)
    group(SEES)
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent.map(({ model, images }) => [model, images])).toEqual([[BLIND, ['one.png', 'two.png']], [SEES, []]])
    models()
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent).toHaveLength(3)
    expect(sent[2]!.instruction).toBe(sent[1]!.instruction)
    expect(sent[1]!.instruction).toContain('summarized="true"')
    expect(sent[1]!.instruction).not.toContain('cannot read pictures')
    expect(await runGroupCompression('crew')).toMatchObject({ ok: false, message: 'groupOnlyImages' })
    expect(sent).toHaveLength(3)
    show(GroupCard, 'crew')
    fireEvent.click(screen.getByRole('button', { name: words.groupDetails }))
    expect(screen.getByText(words.groupKeepsSummary)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: words.groupCompress })).toBeDisabled()
  })

  it('offers no summary in the Group details', async () => {
    group(SEES)
    show(GroupCard, 'crew')
    fireEvent.click(screen.getByRole('button', { name: words.groupDetails }))
    expect(screen.getByText(words.groupOnlyImages)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: words.groupCompress })).toBeDisabled()
    expect(await runGroupCompression('crew')).toMatchObject({ ok: false, message: 'groupOnlyImages' })
    expect(sent).toEqual([])
    act(() => models(true))
    expect(screen.getByRole('button', { name: words.groupCompress })).toBeEnabled()
  })
})

describe('a Group with a broken-off answer and images, for an AI that reads only text', () => {
  const INCOMPLETE = '(The text of this card is incomplete: the AI stopped before it finished.)'
  const NOT_IN_SUMMARY = '(Not in this summary because the model that writes it cannot read pictures: "one.png".)'
  const NOT_SENT = '(Not sent because this model cannot read pictures: "one.png".)'
  const times = (text: string, part: string) => text.split(part).length - 1
  const VERSION = { number: 1, createdAt: '2026-01-01T00:00:00.000Z' }

  function group(groupMode: 'full' | 'compress') {
    board([
      card('ask', 'askAi', 'What is known?', { model: BLIND }),
      card('crew', 'group', '', { model: BLIND }),
      card('photo', 'note', 'Ship on Friday.', { groupId: 'crew', assets: [picture('one.png')] }),
      card('draft', 'result', '', { groupId: 'crew' }),
    ], [feed('crew', 'ask', { meta: { groupMode } })])
    useGraph.setState({ outputs: [{ id: 'out', resultCardId: 'draft', chosenVersionId: 'half', versions: [
      { ...VERSION, id: 'half', text: 'Half an answer', fromRunId: 'gone', provisional: true, provisionalReason: 'failed' },
    ] }] })
  }

  it('says both once when the Group is sent in full', async () => {
    group('full')
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent.map(({ images }) => images)).toEqual([[]])
    const { instruction } = sent[0]!
    expect(instruction).toContain('Half an answer')
    expect(times(instruction, 'incomplete')).toBe(1)
    expect(times(instruction, NOT_SENT)).toBe(1)
    expect(instruction).not.toContain('Not in this summary')
  })

  it('says both once when the Group is sent as a summary', async () => {
    group('compress')
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent.map(({ images }) => images)).toEqual([[], []])
    expect(times(sent[0]!.instruction, 'incomplete')).toBe(1)
    expect(times(sent[0]!.instruction, NOT_SENT)).toBe(1)
    const { instruction } = sent[1]!
    expect(instruction).toContain(`draft: ${INCOMPLETE}`)
    expect(times(instruction, INCOMPLETE)).toBe(1)
    expect(times(instruction, NOT_IN_SUMMARY)).toBe(1)
    expect(instruction).not.toContain('Not sent because')
  })

  it('says both once when a long summary is shortened again to fit', async () => {
    group('compress')
    expect(await runCard('ask')).toMatchObject({ ok: true })
    const snapshot = useGraph.getState().snapshot()
    const long = { ...snapshot, outputs: snapshot.outputs.map((output) => output.resultCardId !== 'crew' ? output : {
      ...output, versions: output.versions.map((version) => ({ ...version, text: 'word '.repeat(20_000) })),
    }) }
    const short = gatherConnectedThought(long, 'ask', {
      budgetTokens: 4_000, mode: 'when-needed', summaries: new Map([['crew', 'Short']]),
    })
    const [shown] = short.preview.context
    expect(shown!.text.startsWith('Short\n')).toBe(true)
    for (const text of [short.text, shown!.text]) {
      expect(times(text, INCOMPLETE)).toBe(1)
      expect(times(text, NOT_IN_SUMMARY)).toBe(1)
    }
  })

  it.each(['full', 'compress'] as const)('keeps both lines and every name from the speaker who does not hold the Group (%s)', async (groupMode) => {
    group(groupMode)
    if (groupMode === 'compress') expect(await runCard('ask')).toMatchObject({ ok: true })
    const snapshot = useGraph.getState().snapshot()
    const seat = (id: string, noteId?: string) => ({ id, provider: 'openrouter' as const, model: BLIND, ...(noteId ? { noteId } : {}) })
    const participants = [seat('wire:crew-ask', 'crew'), seat('second')]
    const shared = compileDebateSharedContext(snapshot, 'ask', participants, { budgetTokens: 1_000_000, mode: 'when-needed' })
    const [owner, other] = participants.map((participant) => debateSpeakerPrompt({
      participant, participants, board: snapshot, shared, messages: [], pending: 'Go on',
    }))
    expect(owner!.instruction).toContain('incomplete')
    for (const name of ['incomplete', 'one.png', 'photo', 'draft', 'crew', 'Half an', 'Friday']) expect(other!.instruction).not.toContain(name)
    expect(other!.assets).toEqual([])
  })

  it.each(['saved', 'gone'])('sends a Group of only images in full while its summary is broken off, with the run of the summary %s', async (run) => {
    models(true)
    board([
      card('ask', 'askAi', 'What is on them?', { model: SEES }),
      card('crew', 'group', '', { model: BLIND }),
      card('one', 'note', '', { groupId: 'crew', assets: [picture('one.png')] }),
    ], [feed('crew', 'ask', { meta: { groupMode: 'compress' } })])
    vi.mocked(streamCompletionWithAccess).mockImplementationOnce((async (_instruction: string, options: { onChunk: (chunk: string) => void }) => {
      options.onChunk('Half a summary')
      throw new InterruptedAnswerError('answer-cut-off', 'Half a summary')
    }) as never)
    expect(await runGroupCompression('crew')).toMatchObject({ ok: false, message: 'errAnswerCutOff' })
    expect(useGraph.getState().outputs[0]!.versions).toMatchObject([{ text: 'Half a summary', provisional: true }])
    if (run === 'gone') useGraph.setState({ runs: [] })
    models()
    expect(await runCard('ask')).toMatchObject({ ok: true })
    expect(sent.map(({ model, images }) => [model, images])).toEqual([[SEES, ['one.png']]])
    expect(sent[0]!.instruction).not.toContain('Half a summary')
    expect(sent[0]!.instruction).not.toContain('Not in this summary')
  })
})

describe('a Conversation', () => {
  function talk(connections: Connection[] = []) {
    board([
      card('talk', 'conversation', 'Which one?', { conversationStyle: 'debate', conversationTurns: 1 }),
      card('blind', 'askAi', 'For.', { model: BLIND }),
      card('sees', 'askAi', 'Against.', { model: SEES }),
      card('strong', 'note', '', { assets: [picture('strong.png')] }),
      card('faint', 'note', 'Faint.', { assets: [picture('faint.png')] }),
      card('own', 'note', 'Own.', { assets: [picture('own.png')] }),
      card('crew', 'group', '', { model: BLIND }),
      card('member', 'note', '', { groupId: 'crew', assets: [picture('member.png')] }),
    ], [feed('blind', 'talk'), feed('sees', 'talk'), feed('strong', 'talk'), feed('faint', 'talk', { strength: 'weak' }), feed('own', 'sees'), ...connections])
  }

  it('names the images of the Cards that everyone sees, and sends them in that order', async () => {
    talk([feed('crew', 'talk', { meta: { groupMode: 'compress' } })])
    expect(await runConversation('talk')).toMatchObject({ ok: true })
    expect(sent.map(({ model }) => model)).toEqual([BLIND, SEES])
    const named = [...sent[1]!.instruction.matchAll(/\[image: ([^\]]+)\]/g)].map((match) => match[1])
    expect(named).toEqual(['faint.png', 'strong.png', 'member.png', 'own.png'])
    expect(sent[1]!.images).toEqual(named)
  })

  it('says on the Card, before the run, which images a model does not get', async () => {
    talk([feed('own', 'blind')])
    show(ConversationCard, 'talk')
    const line = () => screen.queryByText(/^Not sent, because/)?.textContent
    await waitFor(() => expect(line()).toBe('Not sent, because Blind can’t read pictures: faint.png, strong.png, own.png'))
    act(() => useGraph.setState((state) => ({ connections: state.connections.filter((wire) => wire.id !== 'strong-talk') })))
    await waitFor(() => expect(line()).toBe('Not sent, because Blind can’t read pictures: faint.png, own.png'))
    act(() => models(true))
    await waitFor(() => expect(line()).toBeUndefined())
  })

  it.each(['a Result Card', 'an Ask AI Card'])('follows a change while an answer is written in %s, and reads the Board about once a second then', (place) => {
    vi.useFakeTimers()
    try {
      talk()
      let reads = 0
      const heavy = Object.defineProperty(picture('heavy.png'), 'dataUrl', { enumerable: true, get: () => { reads += 1; return 'data:image/png;base64,AAAA' } })
      useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'faint' ? { ...item, assets: [heavy] } : item) }))
      const write = (times: number, stream: () => void) => {
        let rounds = 0
        for (let step = 0; step < times; step += 1) {
          const before = reads
          act(() => {
            stream()
            vi.advanceTimersByTime(50)
          })
          if (reads > before) rounds += 1
        }
        return rounds
      }
      const change = (id: string, next: (item: Card) => Partial<Card>) => useGraph.setState((state) => (
        { cards: state.cards.map((item) => item.id === id ? { ...item, ...next(item) } : item) }))
      show(ConversationCard, 'talk')
      const stream = () => place === 'a Result Card' ? useGraph.setState({ outputs: [] })
        : change('own', ({ blocks }) => ({ blocks: [{ id: 'own-text', text: `${blocks[0]?.text ?? ''}.` }] }))
      expect(write(22, stream)).toBe(1)
      expect(screen.getByText(/heavy\.png/).closest('.nowheel')).toBeInTheDocument()
      const rounds = write(60, stream)
      expect(rounds).toBeGreaterThanOrEqual(2)
      expect(rounds).toBeLessThanOrEqual(3)
      act(() => change('blind', () => ({ model: SEES })))
      write(22, stream)
      expect(screen.queryByText(/^Not sent, because/)).not.toBeInTheDocument()
      act(() => change('blind', () => ({ model: BLIND })))
      act(() => vi.advanceTimersByTime(300))
      expect(screen.getByText(/heavy\.png/)).toBeInTheDocument()
      act(() => vi.advanceTimersByTime(2000))
      act(() => change('blind', () => ({ model: undefined })))
      act(() => vi.advanceTimersByTime(1000))
      expect(screen.getByText(/heavy\.png/)).toBeInTheDocument()
      act(() => useGraph.setState((state) => ({ settings: { ...state.settings, model: SEES } })))
      act(() => vi.advanceTimersByTime(1000))
      expect(screen.queryByText(/^Not sent, because/)).not.toBeInTheDocument()
      act(() => useGraph.setState((state) => ({ settings: { ...state.settings, model: BLIND } })))
      act(() => vi.advanceTimersByTime(1000))
      let x = 0
      expect(write(60, () => change('own', () => ({ position: { x: x += 1, y: 0 } })))).toBe(0)
      expect(write(8, () => {})).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not read the Board after the Card is closed', () => {
    vi.useFakeTimers()
    try {
      talk()
      let reads = 0
      const heavy = Object.defineProperty(picture('heavy.png'), 'dataUrl', { enumerable: true, get: () => { reads += 1; return 'data:image/png;base64,AAAA' } })
      useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'faint' ? { ...item, assets: [heavy] } : item) }))
      const { unmount } = show(ConversationCard, 'talk')
      act(() => vi.advanceTimersByTime(300))
      expect(reads).toBeGreaterThan(0)
      act(() => useGraph.setState({ outputs: [] }))
      unmount()
      reads = 0
      vi.advanceTimersByTime(2000)
      expect(reads).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads no image while a Card is dragged', async () => {
    talk()
    let reads = 0
    const heavy = Object.defineProperty(picture('heavy.png'), 'dataUrl', { enumerable: true, get: () => { reads += 1; return 'data:image/png;base64,AAAA' } })
    useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'faint' ? { ...item, assets: [heavy] } : item) }))
    show(ConversationCard, 'talk')
    await waitFor(() => expect(screen.getByText(/heavy\.png/)).toBeInTheDocument())
    reads = 0
    for (let step = 1; step <= 20; step += 1) {
      act(() => useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'own' ? { ...item, position: { x: step, y: 0 } } : item) })))
    }
    expect(reads).toBe(0)
  })
})
