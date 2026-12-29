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
import { gatherConnectedThought } from '../../brain/compiler'
import { planAiExecution } from '../../brain/executionPlan'
import { listFollowUpInputCandidates, materializeFollowUpInput } from '../../brain/followUpInputs'
import { groupModeToSend } from '../../brain/groupDigestFreshness'
import { streamCompletionWithAccess } from '../../brain/openRouter'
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

  async function followUp() {
    board([
      card('ask', 'askAi', 'What is this?', { model: BLIND }),
      card('late', 'note', 'Look at the chart.', { title: 'Photo Card', assets: [picture('photo.png')] }),
    ], [])
    expect(await runCard('ask')).toMatchObject({ ok: true })
    const { resultCardId } = useGraph.getState().outputs[0]!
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
    act(() => models(true))
    expect(receipt()).not.toContain('Not sent')
    expect(document.querySelector('.followup-ask')).not.toHaveTextContent('Not sent')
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

  it('judges the receipt by the day of the message', async () => {
    const { receipt } = await followUp()
    const age = (days: number) => act(() => useGraph.setState((state) => ({
      outputs: state.outputs.map((output) => ({ ...output, versions: output.versions.map((version) => ({
        ...version, followUpThread: { messages: version.followUpThread!.messages.map((message) => ({
          ...message, createdAt: new Date(Date.now() - days * DAY).toISOString(),
        })) },
      })) })),
    })))
    act(() => models(false, Date.now() - 40 * DAY))
    expect(receipt()).not.toContain('Not sent')
    age(20)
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

  it('follows a change while another answer is written, and reads the Board at most once a second then', () => {
    vi.useFakeTimers()
    try {
      talk()
      let reads = 0
      const heavy = Object.defineProperty(picture('heavy.png'), 'dataUrl', { enumerable: true, get: () => { reads += 1; return 'data:image/png;base64,AAAA' } })
      useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'faint' ? { ...item, assets: [heavy] } : item) }))
      const write = (times: number) => {
        let rounds = 0
        for (let step = 0; step < times; step += 1) {
          const before = reads
          act(() => {
            useGraph.setState({ outputs: [] })
            vi.advanceTimersByTime(50)
          })
          if (reads > before) rounds += 1
        }
        return rounds
      }
      show(ConversationCard, 'talk')
      expect(write(8)).toBe(1)
      expect(screen.getByText(/heavy\.png/).closest('.nowheel')).toBeInTheDocument()
      const rounds = write(60)
      expect(rounds).toBeGreaterThan(0)
      expect(rounds).toBeLessThanOrEqual(3)
      act(() => useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'blind' ? { ...item, model: SEES } : item) })))
      write(8)
      expect(screen.queryByText(/^Not sent, because/)).not.toBeInTheDocument()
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
