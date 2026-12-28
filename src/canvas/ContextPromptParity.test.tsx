// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../brain/aiAccess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../brain/aiAccess')>()
  return {
    ...actual,
    resolveEngineAiAccess: vi.fn(async (request: Parameters<typeof actual.resolveEngineAiAccess>[0]) =>
      actual.resolveAiAccess(request)),
  }
})

vi.mock('../brain/openRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../brain/openRouter')>()
  const streamCompletionWithAccess = vi.fn()
  return {
    ...actual,
    streamCompletionWithAccess,
    bindCompletionAccess: (
      accessGrant: Parameters<typeof actual.bindCompletionAccess>[0],
      injected?: Parameters<typeof actual.bindCompletionAccess>[1],
    ) => injected ?? ((instruction: string, options: Parameters<typeof actual.streamCompletionWithAccess>[1]) =>
      streamCompletionWithAccess(instruction, { ...options, accessGrant })),
  }
})

import { resetOpenRouterCatalogForTests, seedOpenRouterCatalogForTests, type OpenRouterCatalogModel } from '../brain/openRouterCatalog'
import { aiCardDisplayName } from '../brain/askOutput'
import { resolveEngineAiAccess } from '../brain/aiAccess'
import {
  ASK_V3_META_KEY,
  readAskV3State,
  roomParticipants,
  type AskV3State,
  type DebateParticipant,
  type InlineAnswerVersion,
  type InlineChatMessage,
  type InlineDebateMessage,
} from '../brain/askMode'
import {
  ANSWER_TASK_FALLBACK,
  CHAT_TRANSCRIPT_HEADING,
  SHARED_CARDS_HEADING,
} from '../brain/askV3Prompt'
import { DEFAULT_MODEL_SLUGS } from '../brain/models'
import { runInlineAnswer, runInlineChat, runInlineDebate } from '../brain/askV3Runner'
import { legacySimulatedReplyReplacement } from '../brain/askV3Prompt'
import type { CompletionStream } from '../brain/openRouter'
import { runGroupCompression } from '../brain/runEngine'
import { streamCompletionWithAccess } from '../brain/openRouter'
import { groupDigestCacheKey } from '../brain/groupDigestFreshness'
import { cardTextFromBlocks, membersOf } from '../graph/graphHelpers'
import { useGraph } from '../graph/store'
import type { Card, CardAsset, Connection, Output } from '../graph/types'
import { createSeedMod } from '../mods/seeds'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { AskContextPeek } from './AskContextPeek'
import { modelShortName } from './ContextPeek'

const streamMock = vi.mocked(streamCompletionWithAccess)
const accessMock = vi.mocked(resolveEngineAiAccess)
const fetchSpy = vi.fn(async () => {
  throw new Error('Network is disabled in parity tests')
})

const SYSTEM_PROMPT = 'SYSTEM-SENTINEL: Board guidance stays outside the instruction.'

type Captured = Readonly<{
  instruction: string
  sent: string
  model: string
  systemPrompt: string
  roomRules: string | undefined
  assetNames: readonly string[]
}>

const captured: Captured[] = []
const compactionCalls: string[] = []
const FRESH_DIGEST = 'FRESH-DIGEST: the crew settled on Monday.'
const CARD_SUMMARY = 'CARD-SUMMARY: partners may slip.'

function isCompactionCall(instruction: string): boolean {
  return instruction.startsWith('Shorten the following context') || instruction.includes('\n\nCards in this group:\n')
}

const CHART: CardAsset = {
  id: 'chart-asset',
  kind: 'image',
  name: 'pass-rate.png',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,AAAA',
  size: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
}

function card(id: string, kind: Card['kind'], text: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-block`, text }],
    position: { x: 0, y: 0 },
    ...extra,
  }
}

function note(id: string, title: string | undefined, text: string, extra: Partial<Card> = {}): Card {
  return card(id, 'note', text, title === undefined ? extra : { title, ...extra })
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

function ask(state: Partial<AskV3State>, text = '', extra: Partial<Card> = {}): Card {
  return card('ask', 'askAi', text, { ...extra, meta: { [ASK_V3_META_KEY]: state } })
}

function seat(id: string, model: string, noteId?: string): DebateParticipant {
  return noteId ? { id, noteId, model, auto: false } : { id, model, auto: false }
}

const CREATED = '2026-01-01T00:00:00.000Z'

function sharedBoard(): { cards: Card[]; connections: Connection[] } {
  return {
    cards: [
      note('facts', 'Launch facts', 'FACTS: desktop passes at **99.4%**.', { assets: [CHART] }),
      note('untitled', undefined, 'UNTITLED: first line becomes the label\nSecond line stays in the body.'),
      note('weak', 'Weak hunch', 'WEAK: partners might slip.'),
      note('facts-up', 'Facts source', 'INDIRECT: upstream of facts.'),
      note('dead', 'Dead end', 'AVOID: never ship on Sunday.'),
      card('tone', 'mod', '', { title: 'Tone', modV2: createSeedMod('switch') }),
      card('crew', 'group', '', { title: 'Launch crew' }),
      note('member', 'Crew member', 'GROUP-MEMBER: member text.', { groupId: 'crew' }),
      note('island', 'Island', 'UNCONNECTED: island text.'),
    ],
    connections: [
      feed('w-facts', 'facts', 'ask', { meta: { contextOrder: 0 } }),
      feed('w-untitled', 'untitled', 'ask', { meta: { contextOrder: 1 } }),
      feed('w-weak', 'weak', 'ask', { strength: 'weak', meta: { contextOrder: 2 } }),
      feed('w-facts-up', 'facts-up', 'facts'),
      feed('w-dead', 'dead', 'ask', { polarity: 'pushesAgainst', reason: 'tried already', meta: { contextOrder: 3 } }),
      feed('w-tone', 'tone', 'ask', { role: 'modifies', meta: { contextOrder: 4 } }),
      feed('w-crew', 'crew', 'ask', { meta: { contextOrder: 5 } }),
    ],
  }
}

function seed(askCard: Card, extraCards: Card[] = [], extraConnections: Connection[] = []) {
  const shared = sharedBoard()
  useGraph.setState({
    cards: [askCard, ...shared.cards, ...extraCards],
    connections: [...shared.connections, ...extraConnections],
  })
}

function askCardNow(): Card {
  const found = useGraph.getState().cards.find((candidate) => candidate.id === 'ask')
  if (!found) throw new Error('Ask card missing')
  return found
}

function askStateNow(): AskV3State {
  return readAskV3State(askCardNow().meta)
}

function cardModel(): string {
  return resolveProfileReviewModel(askCardNow().model || useGraph.getState().settings.model)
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
    settings: {
      ...state.settings,
      provider: 'openrouter',
      systemPrompt: SYSTEM_PROMPT,
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      recommendedModelCatalog: ['openai/gpt-5', 'anthropic/claude-sonnet-4'],
      reasoningEffort: 'medium',
      compactionMode: 'when-needed',
      linkupKey: '',
    },
    linkupKeyPresent: false,
  }))
}

beforeEach(() => {
  resetStore()
  captured.length = 0
  compactionCalls.length = 0
  accessMock.mockClear()
  fetchSpy.mockClear()
  vi.stubGlobal('fetch', fetchSpy)
  streamMock.mockReset()
  streamMock.mockImplementation(async (instruction, options) => {
    if (isCompactionCall(instruction)) {
      compactionCalls.push(instruction)
      const text = instruction.startsWith('Shorten the following') ? CARD_SUMMARY : FRESH_DIGEST
      options.onChunk(text)
      return text
    }
    captured.push({
      instruction,
      sent: [options.roomRules, instruction].filter(Boolean).join('\n\n'),
      model: options.model,
      systemPrompt: options.systemPrompt,
      roomRules: options.roomRules,
      assetNames: (options.assets ?? []).map((asset) => asset.name),
    })
    const reply = `Synthetic reply ${captured.length}.`
    options.onChunk(reply)
    return reply
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  closeAll()
})

function renderInApp(children: ReactNode) {
  const appRoot = document.createElement('div')
  appRoot.id = 'root'
  document.body.append(appRoot)
  return render(<OverlayProvider>{children}</OverlayProvider>, { container: appRoot })
}

function closeAll() {
  cleanup()
  document.body.replaceChildren()
}

type Preview = Readonly<{ text: string; speaker: string | undefined }>

async function previewPrompt(activeDraft: string, tab?: string, replyTo?: { id: string }): Promise<Preview> {
  const user = userEvent.setup()
  renderInApp(<AskContextPeek askAiCardId="ask" activeDraft={activeDraft} replyTo={replyTo} onClose={vi.fn()} />)
  const dialog = screen.getByRole('dialog', { name: words.peekTitle })
  await user.click(within(dialog).getByRole('radio', { name: words.askAiHeading }))
  const raw = within(dialog).getByRole('region', { name: words.peekRawLabel })
  expect(within(raw).queryAllByRole('radiogroup').filter(
    (group) => group.getAttribute('aria-label') !== words.peekSpeakerPrompt,
  )).toEqual([])
  if (tab) await user.click(within(raw).getByRole('radio', { name: tab }))
  const text = raw.querySelector('pre.context-surface__raw-text')?.textContent
  const speaker = within(raw).queryByRole('radio', { checked: true })?.textContent ?? undefined
  closeAll()
  if (text === undefined || text === null) throw new Error('No raw prompt rendered')
  return { text, speaker }
}

async function groupParity(message: string, seats: readonly DebateParticipant[], label: (id: string) => string) {
  const previews = new Map<string, Preview>()
  for (const { id, model } of seats) previews.set(model, await previewPrompt(`  ${message}  `, label(id)))
  const before = captured.length
  await runInlineDebate('ask', { userMessage: message })
  const calls = captured.slice(before)
  expect(calls.map((call) => call.model).sort()).toEqual(seats.map((s) => s.model).sort())
  for (const call of calls) {
    expect(call.sent, call.model).toBe(previews.get(call.model)!.text)
    expect(call.systemPrompt).toBe(SYSTEM_PROMPT)
    expect(call.roomRules).toMatch(/^You are @/)
    expect(call.sent).not.toContain('SYSTEM-SENTINEL')
  }
  return seats.map((s) => calls.find((call) => call.model === s.model)!)
}

function currentDigestKey(groupId: string): string {
  const board = useGraph.getState().snapshot()
  const group = board.cards.find((candidate) => candidate.id === groupId)
  if (!group) throw new Error(`Group ${groupId} missing`)
  const model = resolveProfileReviewModel(group.model || useGraph.getState().settings.model)
  return groupDigestCacheKey(board, group, membersOf(board, group.id), model)
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

function expectNoNetwork() {
  expect(fetchSpy).not.toHaveBeenCalled()
}

function expectSystemPromptSeparate(preview: string, call: Captured) {
  expect(call.systemPrompt).toBe(SYSTEM_PROMPT)
  expect(call.instruction).not.toContain('SYSTEM-SENTINEL')
  expect(preview).not.toContain('SYSTEM-SENTINEL')
}

function block(instruction: string, heading: string): string {
  const start = instruction.indexOf(`${heading}\n`)
  if (start < 0) return ''
  const rest = instruction.slice(start + heading.length + 1)
  const next = rest.search(/\n\n## /)
  return next < 0 ? rest : rest.slice(0, next)
}

function cardsWith(strength: 'light' | 'strong' | 'avoid', instruction: string): string {
  return (instruction.match(/<card [^>]*>[\s\S]*?<\/card>/g) ?? [])
    .filter((sent) => sent.slice(0, sent.indexOf('>')).includes(` strength="${strength}"`)).join('\n\n')
}

const SWITCH_MODS = '## MODS\n\n### SWITCHES\nHow to read it: These are on.\n- CITE SOURCES.\n- END WITH A SUMMARY.'
const AVOIDED = '<card title="Dead end" strength="avoid" reason="tried already">\nAVOID: never ship on Sunday.\n</card>'

function expectFullBoardContext(instruction: string, label: string) {
  const strong = cardsWith('strong', instruction)
  const light = cardsWith('light', instruction)
  expect(strong, label).toContain('<card title="Launch facts" strength="strong">\nFACTS: desktop passes at **99.4%**.\n[image: pass-rate.png]\n</card>')
  expect(strong, label).toContain('>\nUNTITLED: first line becomes the label\nSecond line stays in the body.\n</card>')
  expect(strong.indexOf('Launch facts'), label).toBeLessThan(strong.indexOf('UNTITLED'))
  expect(strong, label).toContain('GROUP-MEMBER: member text.')
  expect(light, label).toContain('<card title="Weak hunch" strength="light">\nWEAK: partners might slip.\n</card>')
  expect(strong, label).toContain('<card title="Facts source" strength="strong">\nINDIRECT: upstream of facts.\n</card>')
  expect(cardsWith('avoid', instruction), label).toContain(AVOIDED)
  expect(instruction, label).not.toContain('UNCONNECTED')
}

describe('Answer parity', () => {
  const versions: InlineAnswerVersion[] = [
    { id: 'v1', number: 1, text: 'First answer.', prompt: '  Chosen earlier prompt  ', model: 'default/model', createdAt: CREATED },
    { id: 'v2', number: 2, text: 'Second answer.', prompt: 'Latest prompt', model: 'default/model', createdAt: CREATED },
  ]

  async function runAsCard(activeDraft: string) {
    const state = askStateNow()
    const trimmedDraft = activeDraft.trim()
    const chosen =
      state.answerVersions.find((version) => version.id === state.chosenAnswerVersionId)
      ?? state.answerVersions[state.answerVersions.length - 1]
    const promptToRun = trimmedDraft || chosen?.prompt?.trim() || cardTextFromBlocks(askCardNow().blocks).trim()
    if (trimmedDraft) useGraph.getState().setCardText('ask', trimmedDraft)
    await runInlineAnswer('ask', promptToRun, cardModel())
  }

  async function expectParity(activeDraft: string, label: string) {
    const before = captured.length
    const preview = await previewPrompt(activeDraft)
    await runAsCard(activeDraft)
    expect(captured, label).toHaveLength(before + 1)
    const call = captured[before]!
    expect(call.instruction, label).toBe(preview.text)
    expectSystemPromptSeparate(preview.text, call)
    return call
  }

  it('sends the full Board compile with the active task, byte for byte with the Prompt tab', async () => {
    const cases: Array<{ label: string; state: Partial<AskV3State>; text: string; draft: string; prompt: string }> = [
      { label: 'draft', state: { mode: 'answer' }, text: 'Stored task', draft: '  Typed **question**?\n  ', prompt: 'Typed **question**?' },
      { label: 'chosen answer', state: { mode: 'answer', answerVersions: versions, chosenAnswerVersionId: 'v1' }, text: 'Stored task', draft: '', prompt: 'Chosen earlier prompt' },
      { label: 'latest answer', state: { mode: 'answer', answerVersions: versions, chosenAnswerVersionId: 'gone' }, text: 'Stored task', draft: '', prompt: 'Latest prompt' },
      { label: 'stored task', state: { mode: 'answer' }, text: '  Stored task\nwith two lines  ', draft: '   ', prompt: 'Stored task\nwith two lines' },
      { label: 'summary fallback', state: { mode: 'answer' }, text: '   ', draft: '', prompt: ANSWER_TASK_FALLBACK },
    ]
    for (const scenario of cases) {
      seed(ask(scenario.state, scenario.text, { model: 'anthropic/claude-sonnet-4' }))
      const call = await expectParity(scenario.draft, scenario.label)
      expect(call.model, scenario.label).toBe('anthropic/claude-sonnet-4')
      expect(call.instruction.endsWith(`\n\n## TASK\n${scenario.prompt}`), scenario.label).toBe(true)
      expect(occurrences(call.instruction, '## TASK'), scenario.label).toBe(1)
      expect(occurrences(call.instruction, scenario.prompt), scenario.label).toBe(1)
      expectFullBoardContext(call.instruction, scenario.label)
      expect(call.assetNames, scenario.label).toEqual(['pass-rate.png'])
    }
    expect(accessMock).toHaveBeenCalledTimes(cases.length)
    expectNoNetwork()
  })

  it('matches the first typed follow-up to a single answer', async () => {
    seed(ask({ mode: 'answer' }))
    await runInlineAnswer('ask', 'First prompt', cardModel())
    const preview = await previewPrompt('Why Friday?')
    await runInlineChat('ask', 'Why Friday?', cardModel())
    expect(captured[1]?.instruction).toBe(preview.text)
  })

  it('stays equal after a run adds and chooses a new answer version', async () => {
    seed(ask({ mode: 'answer', answerVersions: versions, chosenAnswerVersionId: 'v1' }, 'Stored task'))
    await runInlineAnswer('ask', 'First typed prompt', cardModel())
    expect(askStateNow().answerVersions).toHaveLength(3)
    const second = await expectParity('', 'after run')
    expect(second.instruction.endsWith('\n\n## TASK\nFirst typed prompt')).toBe(true)
    expectNoNetwork()
  })

  it('changes the exact instruction at once for every Context control, and the Prompt tab follows', async () => {
    useGraph.setState({
      cards: [
        ask({ mode: 'answer' }, 'Pick the launch day.'),
        note('facts', 'Launch facts', 'FACTS: desktop passes at 99.4%.'),
        note('untitled', undefined, 'UNTITLED: partner slots at 9am.'),
        note('weak', 'Weak hunch', 'WEAK: partners might slip.'),
        note('facts-up', 'Facts source', 'INDIRECT: upstream of facts.'),
        note('dead', 'Dead end', 'AVOID: never ship on Sunday.'),
        card('tone', 'mod', '', { title: 'Tone', modV2: createSeedMod('switch') }),
        card('crew', 'group', '', { title: 'Launch crew' }),
        note('member', 'Crew member', 'GROUP-MEMBER: member text.', { groupId: 'crew' }),
      ],
      connections: [
        feed('w-facts', 'facts', 'ask', { meta: { contextOrder: 0 } }),
        feed('w-untitled', 'untitled', 'ask', { meta: { contextOrder: 1 } }),
        feed('w-weak', 'weak', 'ask', { strength: 'weak', meta: { contextOrder: 2 } }),
        feed('w-facts-up', 'facts-up', 'facts'),
      ],
    })

    const history: string[] = []
    async function step(label: string) {
      const before = captured.length
      const preview = await previewPrompt('')
      expect((await previewPrompt('')).text, label).toBe(preview.text)
      await runInlineAnswer('ask', 'Pick the launch day.', cardModel())
      expect(captured, label).toHaveLength(before + 1)
      const call = captured[before]!
      expect(call.instruction, label).toBe(preview.text)
      expect(history, label).not.toContain(call.instruction)
      history.push(call.instruction)
      return call.instruction
    }

    const base = await step('baseline')
    expect(cardsWith('strong', base)).toContain('Launch facts')
    expect(cardsWith('light', base)).not.toContain('Launch facts')
    expect(base).not.toContain('## MODS')
    expect(base).not.toContain('strength="avoid"')
    expect(base).not.toContain('GROUP-MEMBER')

    act(() => useGraph.getState().setConnectionStrength('w-facts', 'weak'))
    const light = await step('Strong to Light')
    expect(cardsWith('strong', light)).not.toContain('Launch facts')
    expect(cardsWith('light', light)).toContain('<card title="Launch facts" strength="light">\nFACTS: desktop passes at 99.4%.')
    act(() => useGraph.getState().setConnectionStrength('w-facts', 'strong'))
    const preview = await previewPrompt('')
    expect(preview.text).toBe(base)

    act(() => { useGraph.getState().reorderContextItems(['w-untitled', 'w-facts']) })
    const reordered = await step('reorder')
    const buildOn = cardsWith('strong', reordered)
    expect(buildOn.indexOf('UNTITLED')).toBeLessThan(buildOn.indexOf('Launch facts'))

    act(() => useGraph.setState(({ connections }) => ({
      connections: [...connections, feed('w-tone', 'tone', 'ask', { role: 'modifies' })],
    })))
    const modded = await step('Mod connected')
    expect(block(modded, '## MODS')).not.toBe('')

    act(() => useGraph.setState(({ cards }) => ({
      cards: cards.map((candidate) => (
        candidate.id === 'tone' && candidate.modV2
          ? { ...candidate, modV2: { ...candidate.modV2, title: 'Launch tone' } }
          : candidate
      )),
    })))
    const edited = await step('Mod edited')
    expect(block(edited, '## MODS')).toContain('Launch tone')

    act(() => useGraph.setState(({ connections }) => ({
      connections: [...connections, feed('w-dead', 'dead', 'ask', { polarity: 'pushesAgainst' })],
    })))
    act(() => useGraph.getState().setConnectionReason('w-dead', 'tried already'))
    const avoided = await step('Avoid connected')
    expect(cardsWith('avoid', avoided))
      .toContain(AVOIDED)

    act(() => useGraph.setState(({ connections }) => ({
      connections: [...connections, feed('w-crew', 'crew', 'ask')],
    })))
    const full = await step('Group Full')
    expect(cardsWith('strong', full)).toContain('GROUP-MEMBER: member text.')

    const digest: Output = {
      id: 'crew-output',
      resultCardId: 'crew',
      chosenVersionId: 'crew-digest',
      versions: [{
        id: 'crew-digest',
        number: 1,
        text: 'DIGEST: the crew agrees on Monday.',
        digestKey: currentDigestKey('crew'),
        fromRunId: 'run-crew-digest',
        createdAt: CREATED,
      }],
    }
    act(() => useGraph.setState(({ outputs }) => ({ outputs: [...outputs, digest] })))
    act(() => useGraph.getState().setConnectionGroupMode('w-crew', 'compress'))
    const compacted = await step('Group Compacted')
    expect(cardsWith('strong', compacted)).toContain('DIGEST: the crew agrees on Monday.')
    expect(compacted).not.toContain('GROUP-MEMBER')

    expect(accessMock).toHaveBeenCalledTimes(captured.length)
    expectNoNetwork()
  })
})

const RESUMED_SWITCH_MODS = SWITCH_MODS.replace('## MODS', '## MODS\nThese replace all earlier Mods.')

describe('Native Ask parity', () => {
  it('previews the first prompt, the automatic updates and a plain continuation', async () => {
    const initial = ask({}, '', { model: 'default' })
    seed({ ...initial, meta: { ...initial.meta, aiProvider: 'codex' } })
    const start = await previewPrompt('  Launch?  ')
    expectFullBoardContext(start.text, 'native')
    await runInlineAnswer('ask', 'Launch?', 'default')
    expect(captured[0]?.instruction).toBe(start.text)
    const followUp = await previewPrompt('Make it shorter')
    expect(followUp.text).toBe(`${RESUMED_SWITCH_MODS}\n\n## TASK\nMake it shorter`)
    await runInlineChat('ask', 'Make it shorter', 'default')
    expect(captured[1]?.instruction).toBe(followUp.text)
    expect(captured[1]?.assetNames).toEqual([])

    useGraph.getState().setCardText('facts', 'Updated value')
    const updated = await previewPrompt('Try again')
    expect(updated.text).toContain('Updated value')
    expect(updated.text).not.toContain('GROUP-MEMBER')
    expect(updated.text).toContain('Try again')
    expect(captured).toHaveLength(2)
    await runInlineChat('ask', 'Try again', 'default')
    expect(captured[2]?.instruction).toBe(updated.text)
    expect((await previewPrompt('Continue')).text).toBe(`${RESUMED_SWITCH_MODS}\n\n## TASK\nContinue`)
    expectNoNetwork()
  })
})

describe('Chat parity', () => {
  const history: InlineChatMessage[] = [
    { id: 'c1', role: 'user', text: 'First question', createdAt: CREATED },
    { id: 'c2', role: 'assistant', text: 'First **answer**.\n\n- point', model: 'openai/gpt-5', createdAt: CREATED },
    { id: 'c3', role: 'user', text: 'Second question', createdAt: CREATED },
    { id: 'c4', role: 'assistant', text: '', model: 'openai/gpt-5', createdAt: CREATED, error: 'Provider failed.' },
  ]

  async function runAsCard(activeDraft: string) {
    const trimmed = activeDraft.trim()
    if (!trimmed) throw new Error('The card does not send an empty Chat message')
    await runInlineChat('ask', trimmed, cardModel())
  }

  async function expectParity(activeDraft: string) {
    const before = captured.length
    const preview = await previewPrompt(activeDraft)
    await runAsCard(activeDraft)
    expect(captured).toHaveLength(before + 1)
    const call = captured[before]!
    expect(call.instruction).toBe(preview.text)
    expectSystemPromptSeparate(preview.text, call)
    return call
  }

  it('sends the compiled Board context and the transcript, then again after the generated reply', async () => {
    seed(ask({ mode: 'chat', chatMessages: history }, 'Card task never enters Chat'))
    const first = await expectParity('  Follow up?  ')
    expectFullBoardContext(first.instruction, 'chat')
    expect(first.instruction).not.toContain('Card task never enters Chat')
    expect(first.assetNames).toEqual(['pass-rate.png'])
    const conversation = first.instruction.slice(first.instruction.indexOf(`${CHAT_TRANSCRIPT_HEADING}\n`))
    expect(conversation).toBe(
      `${CHAT_TRANSCRIPT_HEADING}\nUser: First question\n\nAssistant: First **answer**.\n\n- point\n\n`
      + `User: Second question\n\n${SWITCH_MODS}\n\n## TASK\nFollow up?`,
    )
    expect(occurrences(first.instruction, 'Follow up?')).toBe(1)

    expect(askStateNow().chatMessages.map((message) => message.text)).toEqual([
      'First question', 'First **answer**.\n\n- point', 'Second question', '', 'Follow up?', 'Synthetic reply 1.',
    ])
    const second = await expectParity('Another one')
    expect(occurrences(second.instruction, 'Follow up?')).toBe(1)
    expect(occurrences(second.instruction, 'Synthetic reply 1.')).toBe(1)
    expect(second.instruction.endsWith(`Assistant: Synthetic reply 1.\n\n${SWITCH_MODS}\n\n## TASK\nAnother one`)).toBe(true)
    expectNoNetwork()
  })

  it('follows Strong and Light, Avoid and Group changes in the Chat instruction', async () => {
    seed(ask({ mode: 'chat', chatMessages: [] }))
    const base = await expectParity('Hello there')
    expect(base.instruction.endsWith(`${SWITCH_MODS}\n\n## TASK\nHello there`)).toBe(true)

    act(() => useGraph.getState().setConnectionStrength('w-facts', 'weak'))
    const light = await expectParity('Hello again')
    expect(cardsWith('strong', light.instruction)).not.toContain('Launch facts')
    expect(cardsWith('light', light.instruction)).toContain('Launch facts')

    act(() => useGraph.setState(({ connections }) => ({
      connections: connections.filter((connection) => connection.id !== 'w-dead' && connection.id !== 'w-tone'),
    })))
    const trimmed = await expectParity('And again')
    expect(trimmed.instruction).not.toContain('strength="avoid"')
    expect(trimmed.instruction).not.toContain('## MODS')
    expectNoNetwork()
  })
})

describe('Debate parity', () => {
  const participants = [
    seat('seat-growth', 'openai/gpt-5', 'growth'),
    seat('seat-qa', 'anthropic/claude-sonnet-4', 'qa'),
    seat('seat-solo', 'google/gemini-2.5-pro'),
  ]

  const priorTurns: InlineDebateMessage[] = [
    { id: 'p1', role: 'user', text: 'Earlier framing', createdAt: CREATED },
    {
      id: 'p2', role: 'speaker', text: 'Earlier growth point.', participantId: 'seat-growth', noteId: 'growth',
      noteTitle: 'Growth lead', model: 'openai/gpt-5', createdAt: CREATED,
    },
    { id: 'p3', role: 'speaker', text: '   ', participantId: 'seat-growth', model: 'openai/gpt-5', createdAt: CREATED, error: 'Cut off.' },
    { id: 'p4', role: 'speaker', text: 'Standalone point.', participantId: 'seat-solo', model: 'google/gemini-2.5-pro', createdAt: CREATED },
    { id: 'p5', role: 'speaker', text: 'Anonymous point.', participantId: 'seat-removed', createdAt: CREATED },
  ]

  const privateCards = [
    note('growth', 'Growth lead', 'GROWTH-SEAT: ship desktop Friday.'),
    note('qa', 'QA lead', 'QA-SEAT: hold until Monday.'),
    note('growth-up', 'Q3 target', 'GROWTH-PRIVATE: four thousand activations.'),
    note('growth-deep', 'Partner slots', 'GROWTH-DEEP: three newsletters at 9am.'),
    note('qa-up', 'Safari bugs', 'QA-PRIVATE: three P1 retry bugs.'),
    note('island-up', 'Unrelated private', 'UNCONNECTED: feeds only the island.'),
  ]

  const privateConnections = [
    feed('w-growth', 'growth', 'ask'),
    feed('w-qa', 'qa', 'ask'),
    feed('w-growth-up', 'growth-up', 'growth'),
    feed('w-growth-deep', 'growth-deep', 'growth-up'),
    feed('w-qa-up', 'qa-up', 'qa', { strength: 'weak' }),
    feed('w-island-up', 'island-up', 'island'),
    feed('w-growth-facts', 'growth', 'facts'),
  ]

  const PRIVATE_MARKERS: Record<string, readonly string[]> = {
    'seat-growth': ['GROWTH-SEAT', 'GROWTH-PRIVATE', 'GROWTH-DEEP'],
    'seat-qa': ['QA-SEAT', 'QA-PRIVATE'],
    'seat-solo': [],
  }

  function speakerLabel(participantId: string): string {
    const participant = participants.find((candidate) => candidate.id === participantId)!
    const noteCard = participant.noteId
      ? useGraph.getState().cards.find((candidate) => candidate.id === participant.noteId)
      : undefined
    const name = modelShortName(participant.model)
    return noteCard ? `${noteCard.title} · ${name}` : name
  }

  function participantForModel(model: string): string {
    return participants.find((participant) => participant.model === model)!.id
  }

  function sharedContextOf(instruction: string): string {
    const start = instruction.indexOf(`${SHARED_CARDS_HEADING}\n`)
    if (start < 0) return ''
    const rest = instruction.slice(start)
    const end = rest.search(/\n\n## (CONVERSATION|TASK)\n/)
    return end < 0 ? rest : rest.slice(0, end)
  }

  function expectIsolation(call: Captured, participantId: string) {
    expect(participantForModel(call.model)).toBe(participantId)
    for (const [owner, markers] of Object.entries(PRIVATE_MARKERS)) {
      for (const marker of markers) {
        expect(occurrences(call.instruction, marker), `${participantId} reading ${marker}`).toBe(owner === participantId ? 1 : 0)
      }
    }
    const shared = sharedContextOf(call.instruction)
    for (const marker of Object.values(PRIVATE_MARKERS).flat()) {
      expect(shared, `Shared Context leaking ${marker}`).not.toContain(marker)
    }
  }

  function expectSpeakerInstruction(call: Captured, participantId: string) {
    expectIsolation(call, participantId)
    const shared = sharedContextOf(call.instruction)
    expectFullBoardContext(shared, participantId)
    expect(block(call.instruction, '## MODS')).not.toBe('')
    expect(call.instruction).not.toContain('UNCONNECTED')
    expect(call.assetNames).toEqual(['pass-rate.png'])
  }

  it('matches every participant on a first and a later message with private isolation', async () => {
    seed(
      ask({ mode: 'debate', debateParticipants: participants, debateMessages: priorTurns }, 'Card task never enters Debate'),
      privateCards,
      privateConnections,
    )
    const calls = await groupParity('@all Should we ship Friday?', participants, speakerLabel)
    calls.forEach((call, index) => expectSpeakerInstruction(call, participants[index]!.id))
    const [growth, , solo] = calls
    expect(growth!.instruction.startsWith(
      'Speak from this perspective:\n<card title="Growth lead">\nGROWTH-SEAT: ship desktop Friday.\n</card>\n\n'
      + '<card title="Q3 target">\nGROWTH-PRIVATE: four thousand activations.\n</card>\n\n'
      + '<card title="Partner slots">\nGROWTH-DEEP: three newsletters at 9am.\n</card>\n\n'
      + `${SHARED_CARDS_HEADING}\n`,
    )).toBe(true)
    expect(solo!.instruction.startsWith(`${SHARED_CARDS_HEADING}\n`)).toBe(true)
    for (const call of calls) {
      expect(call.sent).not.toMatch(/Speak(ing)? (directly )?as /)
      expect(call.instruction).toContain('## CONVERSATION\nUser: Earlier framing\n\n@Growth-lead: Earlier growth point.')
      expect(call.instruction).toContain('\n\n@gemini-2-5-pro: Standalone point.')
      expect(call.instruction).toContain('\n\nFormer participant: Anonymous point.')
      expect(call.instruction).not.toContain('Card task never enters Debate')
      expect(call.instruction.endsWith('Addressed to you now\nUser: @all Should we ship Friday?')).toBe(true)
    }

    const later = await groupParity('@all And Monday?', participants, speakerLabel)
    later.forEach((call, index) => {
      expectSpeakerInstruction(call, participants[index]!.id)
      expect(occurrences(call.instruction, 'Should we ship Friday?')).toBe(1)
      for (const reply of [1, 2, 3]) expect(call.instruction).toContain(`Synthetic reply ${reply}.`)
    })
    expect(accessMock).toHaveBeenCalledTimes(captured.length)
    expectNoNetwork()
  })

  it('previews a reply with its excerpt, and says who will not be asked', async () => {
    seed(ask({ mode: 'debate', debateParticipants: participants, debateMessages: priorTurns }), privateCards, privateConnections)
    const replyTo = { id: 'p4' }
    const message = '@Growth-lead is that right?'
    const preview = await previewPrompt(message, undefined, replyTo)
    expect(preview.speaker).toBe(speakerLabel('seat-growth'))
    expect((await previewPrompt(message, speakerLabel('seat-qa'))).text).toBe('This AI will see the conversation the next time you mention it.')
    await runInlineDebate('ask', { userMessage: message, replyTo })
    expect(captured).toHaveLength(1)
    expect(captured[0]!.sent).toBe(preview.text)
    expect(preview.text).toContain('> Standalone point.')
  })

  it('follows Strong and Light in Shared Context for every speaker', async () => {
    seed(
      ask({ mode: 'debate', debateParticipants: participants.slice(0, 2), debateMessages: [] }),
      privateCards,
      privateConnections,
    )
    const before = await previewPrompt('')
    act(() => useGraph.getState().setConnectionStrength('w-facts', 'weak'))
    const after = await previewPrompt('')
    expect(after.text).not.toBe(before.text)
    expect(cardsWith('light', sharedContextOf(after.text))).toContain('Launch facts')
    await groupParity('@all Go', participants.slice(0, 2), speakerLabel)
    expectIsolation(captured[0]!, 'seat-growth')
    expect(cardsWith('strong', sharedContextOf(captured[0]!.instruction))).not.toContain('Launch facts')
    expectNoNetwork()
  })

  it('lists exactly the compiled Debate inputs in Overview Speakers, Shared context, Mods and Avoid', async () => {
    const user = userEvent.setup()
    seed(
      ask({ mode: 'debate', debateParticipants: participants, debateMessages: [] }),
      privateCards,
      privateConnections,
    )
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.peekTitle })
    const rowCards = (region: HTMLElement, selector: string) => Array.from(
      region.querySelectorAll<HTMLElement>(selector),
      (row) => row.dataset.cardId,
    )
    const speakers = within(dialog).getByRole('region', { name: words.peekSpeakers })
    expect(rowCards(speakers, ':scope .context-list > li > .context-item')).toEqual(['growth', 'qa', undefined])
    expect(rowCards(speakers, '[data-kind="private-note"]')).toEqual(['growth-up', 'growth-deep', 'qa-up'])
    const shared = within(dialog).getByRole('region', { name: words.ctxSharedContext })
    expect(rowCards(shared, '.context-item')).toEqual(['facts', 'facts-up', 'untitled', 'crew', 'weak'])
    const mods = within(dialog).getByRole('region', { name: words.peekModifiers })
    expect(rowCards(mods, '.context-item')).toEqual(['tone'])
    const avoid = within(dialog).getByRole('region', { name: words.peekAvoid })
    expect(rowCards(avoid, '.context-item')).toEqual(['dead'])
    expect(rowCards(shared, '.context-item')).not.toContain('growth')
    expect(rowCards(shared, '.context-item')).not.toContain('qa')

    await user.click(within(dialog).getByRole('radio', { name: words.askAiHeading }))
    const text = dialog.querySelector('pre.context-surface__raw-text')?.textContent ?? ''
    const sharedText = sharedContextOf(text)
    for (const title of ['Launch facts', 'Facts source', 'UNTITLED', 'GROUP-MEMBER', 'Weak hunch']) {
      expect(sharedText, title).toContain(title)
    }
    expect(block(sharedText, '## MODS')).not.toBe('')
    expect(cardsWith('avoid', sharedText)).toContain('Dead end')
    expectNoNetwork()
  })

  it('matches a speaker whose paired Note was disconnected', async () => {
    seed(
      ask({ mode: 'debate', debateParticipants: participants.slice(0, 2), debateMessages: [] }),
      privateCards,
      privateConnections.filter(
        (connection) => connection.id !== 'w-growth' && connection.id !== 'w-growth-facts',
      ),
    )
    const seats = participants.slice(0, 2)
    const calls = await groupParity('@all Typed while Growth was unplugged', seats,
      (id) => id === 'seat-growth' ? modelShortName('openai/gpt-5') : speakerLabel(id))
    expect(calls[0]!.instruction).not.toContain('Speak from this perspective')
    for (const call of calls) {
      expect(call.instruction).not.toContain('GROWTH-PRIVATE')
      expect(call.instruction).not.toContain('GROWTH-DEEP')
    }
    expectNoNetwork()
  })

  it('matches the two default participants on a fresh Start', async () => {
    useGraph.setState(({ settings }) => ({ settings: { ...settings, recommendedModelCatalog: undefined } }))
    seed(ask({ mode: 'debate' }, 'Should we ship?'))
    const seats = roomParticipants(useGraph.getState().snapshot(), askCardNow(), readAskV3State(askCardNow().meta, {
      primaryModel: cardModel(), pinnedModels: DEFAULT_MODEL_SLUGS, savedModels: useGraph.getState().settings.models,
    }), cardModel())
    expect(seats).toHaveLength(2)
    const calls = await groupParity('@all Should we ship?', seats, (id) => modelShortName(seats.find((s) => s.id === id)!.model))
    for (const call of calls) expectFullBoardContext(sharedContextOf(call.instruction), call.model)
    expectNoNetwork()
  })
})

describe('Native group parity', () => {
  const seats = [
    { ...seat('codex', 'gpt-6-luna'), provider: 'codex' as const },
    { ...seat('claude', 'sonnet'), provider: 'claude-code' as const },
  ]
  const send = (userMessage: string, replyTo?: { id: string }) => runInlineDebate('ask', { userMessage, replyTo })

  it('previews a first turn, a resumed turn, news from others and a reply exactly as sent', async () => {
    seed(ask({ mode: 'debate', debateParticipants: seats }))
    const first = await previewPrompt('@Codex Launch?')
    expect(first.speaker).toMatch(/^Codex/)
    expect(first.text.startsWith('You are @Codex in a group chat with the user and @Claude.')).toBe(true)
    expect(first.text).not.toMatch(/gpt-6-luna|Speak directly/)
    await send('@Codex Launch?')
    expect(captured[0]!.sent).toBe(first.text)

    const resumed = await previewPrompt('@Codex Shorter')
    expect(resumed.text).toBe(`${RESUMED_SWITCH_MODS}\n\n## TASK\nAddressed to you now\nUser: @Codex Shorter`)
    await send('@Codex Shorter')
    expect(captured[1]!.instruction).toBe(resumed.text)

    await send('@Claude Your view?')
    const between = await previewPrompt('@Codex Do you agree?')
    expect(between.text).toBe('## CONVERSATION\nUser: @Claude Your view?\n\n@Claude: Synthetic reply 3.\n\n'
      + `${RESUMED_SWITCH_MODS}\n\n## TASK\nAddressed to you now\nUser: @Codex Do you agree?`)
    await send('@Codex Do you agree?')
    expect(captured[3]!.instruction).toBe(between.text)

    const replyTo = { id: askStateNow().debateMessages.find((m) => m.text === 'Synthetic reply 3.')!.id }
    const reply = await previewPrompt('@Codex Why?', undefined, replyTo)
    expect(reply.text).toContain('> Synthetic reply 3.')
    await send('@Codex Why?', replyTo)
    expect(captured[4]!.instruction).toBe(reply.text)

    renderInApp(<AskContextPeek askAiCardId="ask" activeDraft="" onClose={vi.fn()} />)
    const speakers = screen.getByRole('region', { name: words.peekSpeakers })
    const rows = Array.from(speakers.querySelectorAll('.context-item'), (row) => row.textContent)
    expect(rows).toEqual([expect.stringMatching(/^Codex/), expect.stringMatching(/^Claude/), '4 new messages'])
    expect(rows[1]).not.toContain('new')
    fireEvent.click(within(speakers).getByRole('button', { name: '4 new messages' }))
    expect(speakers.querySelectorAll('.context-surface__transcript-turn')).toHaveLength(4)
    expect(speakers.textContent).toContain('@Codex Do you agree?')
    expectNoNetwork()
  })
})

describe('Debate private-Note isolation through the runner and the Prompt tab', () => {
  const speakers = [
    seat('seat-a', 'openai/gpt-5', 'a'),
    seat('seat-b', 'anthropic/claude-sonnet-4', 'b'),
    seat('seat-c', 'google/gemini-2.5-pro', 'c'),
  ]

  const PRIVATE_PNG: CardAsset = { ...CHART, id: 'private-asset', name: 'private.png' }
  const UPSTREAM_PNG: CardAsset = { ...CHART, id: 'upstream-asset', name: 'a-up.png' }

  const MARKERS: Record<string, readonly string[]> = {
    'seat-a': ['A-SEAT-MARK', 'A-UP-MARK'],
    'seat-b': ['B-SEAT-MARK', 'B-UP-MARK'],
    'seat-c': ['C-SEAT-MARK'],
  }
  const TEXT_ONLY: OpenRouterCatalogModel = {
    id: '', name: 'Text only', vendor: 'maker', created: 1, contextLength: 1_000_000, promptPerMillion: 1, completionPerMillion: 1,
    supportsTools: true, supportsReasoning: true, supportsVision: false, isFree: false, isVariant: false, weeklyRank: 1, intelligenceIndex: null,
  }
  const PRIVATE_ASSET_NAMES = ['private.png', 'a-up.png']

  type Scenario = Readonly<{
    cards?: (cards: Card[]) => Card[]
    connections?: Connection[]
    groupMode?: 'full' | 'compress'
    taintedDigest?: string
    debateMessages?: InlineDebateMessage[]
  }>

  function seatCards(): Card[] {
    return [
      note('a', 'Growth lead', 'A-SEAT-MARK ship desktop Friday.', { assets: [PRIVATE_PNG] }),
      note('b', 'QA lead', 'B-SEAT-MARK hold until Monday.'),
      note('c', 'Finance lead', 'C-SEAT-MARK watch refunds.'),
      note('a-up', 'Q3 target', 'A-UP-MARK four thousand activations.', { assets: [UPSTREAM_PNG] }),
      note('b-up', 'Safari bugs', 'B-UP-MARK three P1 retry bugs.'),
    ]
  }

  function seedScenario(scenario: Scenario) {
    const cards = (scenario.cards ?? ((list) => list))(seatCards())
    seed(
      ask({ mode: 'debate', debateParticipants: speakers, debateMessages: scenario.debateMessages ?? [] }),
      cards,
      [
        feed('w-a', 'a', 'ask'),
        feed('w-b', 'b', 'ask'),
        feed('w-c', 'c', 'ask'),
        feed('w-a-up', 'a-up', 'a'),
        feed('w-b-up', 'b-up', 'b'),
        ...(scenario.connections ?? []),
      ],
    )
    if (scenario.groupMode === 'compress') {
      act(() => useGraph.getState().setConnectionGroupMode('w-crew', 'compress'))
    }
    if (scenario.taintedDigest) {
      const digest: Output = {
        id: 'crew-output',
        resultCardId: 'crew',
        chosenVersionId: 'crew-digest',
        versions: [{
          id: 'crew-digest',
          number: 1,
          text: scenario.taintedDigest,
          digestKey: currentDigestKey('crew'),
          fromRunId: 'run-crew-digest',
          createdAt: CREATED,
        }],
      }
      act(() => useGraph.setState(({ outputs }) => ({ outputs: [...outputs, digest] })))
    }
  }

  function ownerOf(call: Captured): string {
    return speakers.find((participant) => participant.model === call.model)!.id
  }

  function speakerTab(participantId: string): string {
    const participant = speakers.find((candidate) => candidate.id === participantId)!
    const noteCard = useGraph.getState().cards.find((candidate) => candidate.id === participant.noteId)
    const name = aiCardDisplayName(noteCard)
    return `${name} · ${modelShortName(participant.model)}`
  }

  async function runScenario(scenario: Scenario, forbiddenEverywhere: readonly string[] = []) {
    seedScenario(scenario)
    const calls = await groupParity('@all Should we ship Friday?', speakers, speakerTab)
    expect(compactionCalls).toEqual([])
    for (const call of calls) {
      const owner = ownerOf(call)
      for (const [seatId, markers] of Object.entries(MARKERS)) {
        for (const marker of markers) {
          const count = occurrences(call.instruction, marker)
          if (seatId === owner) expect(count, `${owner} own ${marker}`).toBe(1)
          else expect(count, `${owner} reading ${marker}`).toBe(0)
        }
      }
      for (const name of PRIVATE_ASSET_NAMES) {
        expect(call.assetNames.filter((asset) => asset === name), `${owner} receiving ${name}`)
          .toHaveLength(owner === 'seat-a' ? 1 : 0)
      }
      for (const marker of forbiddenEverywhere) {
        expect(call.instruction, `${owner} reading ${marker}`).not.toContain(marker)
      }
      expect(call.assetNames).toContain('pass-rate.png')
      expect(call.instruction).toContain('FACTS: desktop passes at **99.4%**.')
    }
    expectNoNetwork()
    return calls
  }

  it('scenario 1: ordinary independent speaker Notes', async () => {
    const calls = await runScenario({})
    expect(calls[0]!.instruction.startsWith(
      'Speak from this perspective:\n<card title="Growth lead">\nA-SEAT-MARK ship desktop Friday.\n[image: private.png]\n</card>\n\n<card title="Q3 target">\nA-UP-MARK',
    )).toBe(true)
  })

  it('leaves images out for an AI that reads only text, and shows that in the Prompt tab', async () => {
    seedOpenRouterCatalogForTests([{ ...TEXT_ONLY, id: speakers[0]!.model }])
    seedScenario({})
    const calls = await groupParity('@all Should we ship Friday?', speakers, speakerTab)
    expect(calls.map((call) => call.assetNames)).toEqual([[], ['pass-rate.png'], ['pass-rate.png']])
    expect(calls.map((call) => call.instruction.includes('cannot read pictures: "private.png", "a-up.png" and "pass-rate.png"')))
      .toEqual([true, false, false])
    resetOpenRouterCatalogForTests()
  })

  it('scenario 2: a seat Note in a shared Full Group, with its attachment and an intra-group wire', async () => {
    const calls = await runScenario({
      cards: (cards) => cards.map((candidate) => (candidate.id === 'a' ? { ...candidate, groupId: 'crew' } : candidate)),
      connections: [feed('w-a-member', 'a', 'member')],
    })
    for (const call of calls) {
      expect(call.instruction).toContain('GROUP-MEMBER: member text.')
      expect(call.instruction).not.toContain('Relationships in this group')
    }

    const user = userEvent.setup()
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.peekTitle })
    const shared = within(dialog).getByRole('region', { name: words.ctxSharedContext })
    const crewRow = shared.querySelector<HTMLElement>('.context-surface__row-slot[data-connection-id="w-crew"] > .context-item')!
    await user.click(crewRow.querySelector<HTMLButtonElement>(':scope > .context-item__head > .context-item__disclosure')!)
    const body = crewRow.querySelector<HTMLElement>(':scope > .context-item__body')!
    expect(body).toHaveTextContent('GROUP-MEMBER: member text.')
    expect(body.textContent).not.toContain('A-SEAT-MARK')
    expect(body.textContent).not.toContain('Growth lead')
    expect(body.textContent).not.toContain('private.png')
    expect(shared.textContent).not.toContain('A-SEAT-MARK')
    closeAll()
  })

  it('scenario 2: a seat Note in a Compacted Group never sends its tainted cached digest', async () => {
    const calls = await runScenario({
      cards: (cards) => cards.map((candidate) => (candidate.id === 'a' ? { ...candidate, groupId: 'crew' } : candidate)),
      connections: [feed('w-a-member', 'a', 'member')],
      groupMode: 'compress',
      taintedDigest: 'TAINTED-DIGEST: the crew quotes A-SEAT-MARK.',
    }, ['TAINTED-DIGEST'])
    for (const call of calls) expect(call.instruction).toContain('GROUP-MEMBER: member text.')
    expect(useGraph.getState().outputs.find((output) => output.resultCardId === 'crew')).toBeDefined()
    expect(useGraph.getState().connections.find((wire) => wire.id === 'w-crew')?.meta?.groupMode).toBe('compress')
  })

  for (const groupMode of ['full', 'compress'] as const) {
    it(`scenario 3: a private upstream Note in a shared ${groupMode === 'full' ? 'Full' : 'Compacted'} Group`, async () => {
      const calls = await runScenario({
        cards: (cards) => cards.map((candidate) => (candidate.id === 'a-up' ? { ...candidate, groupId: 'crew' } : candidate)),
        connections: [feed('w-up-member', 'a-up', 'member')],
        groupMode,
        ...(groupMode === 'compress' ? { taintedDigest: 'TAINTED-DIGEST: the crew quotes A-UP-MARK.' } : {}),
      }, ['TAINTED-DIGEST'])
      for (const call of calls) {
        expect(call.instruction).toContain('GROUP-MEMBER: member text.')
        if (ownerOf(call) !== 'seat-a') expect(call.instruction).not.toContain('Q3 target')
      }
    })
  }

  it('scenario 4: a seat Note that also feeds another seat Note', async () => {
    const calls = await runScenario({ connections: [feed('w-a-b', 'a', 'b')] })
    expect(calls[1]!.instruction.startsWith(
      'Speak from this perspective:\n<card title="QA lead">\nB-SEAT-MARK hold until Monday.\n</card>\n\n<card title="Safari bugs">\nB-UP-MARK three P1 retry bugs.\n</card>\n\n',
    )).toBe(true)
  })

  it('scenario 5: an untitled seat Note is named Speaker 1 in every request, never by its first line', async () => {
    const untitled = (cards: Card[]) => cards.map((candidate) => (
      candidate.id === 'a'
        ? { ...candidate, title: undefined, blocks: [{ id: 'a-block', text: 'A-SEAT-MARK first line stays private.\nSecond private line.' }] }
        : candidate
    ))
    const calls = await runScenario({
      cards: untitled,
      debateMessages: [{
        id: 'legacy', role: 'speaker', text: 'Earlier synthetic point.', participantId: 'seat-a', noteId: 'a',
        noteTitle: 'A-SEAT-MARK first line stays private.', model: 'openai/gpt-5', createdAt: CREATED,
      }],
    })
    expect(calls[0]!.instruction.startsWith(
      'Speak from this perspective:\n<card title="Speaker 1">\nA-SEAT-MARK first line stays private.\nSecond private line.',
    )).toBe(true)
    for (const call of calls.slice(1)) {
      expect(call.instruction).not.toContain('first line stays private')
      expect(call.instruction).toContain('@gpt-5: Earlier synthetic point.')
    }
    const stored = askStateNow().debateMessages.filter((message) => message.participantId === 'seat-a')
    expect(stored.map((message) => message.noteTitle)).toEqual(['A-SEAT-MARK first line stays private.', 'Speaker 1'])
  })
})

describe('Prompt tab parity after compaction', () => {
  it('matches a Compacted Group that had no digest', async () => {
    seed(ask({ mode: 'chat', chatMessages: [] }))
    act(() => useGraph.getState().setConnectionGroupMode('w-crew', 'compress'))
    await runInlineChat('ask', 'Which day?', cardModel())
    expect(compactionCalls).toHaveLength(1)
    expect(captured).toHaveLength(1)
    expect(captured[0]!.instruction).toContain(FRESH_DIGEST)
    expect(captured[0]!.instruction).not.toContain('GROUP-MEMBER')
    const preview = await previewPrompt('Which day?')
    const context = (text: string) => text.slice(0, text.search(/\n\n## (CONVERSATION|MODS)/))
    expect(context(preview.text)).toBe(context(captured[0]!.instruction))
    expectNoNetwork()
  })

  it('matches an eager Light card once its summary exists', async () => {
    useGraph.setState(({ settings }) => ({ settings: { ...settings, compactionMode: 'eager' } }))
    seed(ask({ mode: 'answer' }, 'Pick the launch day.'))
    await runInlineAnswer('ask', 'Pick the launch day.', cardModel())
    expect(compactionCalls.length).toBeGreaterThan(0)
    expect(captured).toHaveLength(1)
    expect(captured[0]!.instruction).toContain(CARD_SUMMARY)
    expect(captured[0]!.instruction).not.toContain('WEAK: partners might slip.')
    const preview = await previewPrompt('')
    expect(captured[0]!.instruction).toBe(preview.text)
    expectNoNetwork()
  })
})

describe('Round 3: formerly private material never reaches the preview or a request', () => {
  const speakers = [
    seat('seat-a', 'openai/gpt-5', 'a'),
    seat('seat-b', 'anthropic/claude-sonnet-4', 'b'),
  ]
  const UNTITLED_A_BODY = 'A-SEAT-MARK first line stays private.\nA-BODY-MARK more of the private brief.'

  function setMode(mode: 'answer' | 'chat' | 'debate') {
    useGraph.setState(({ cards }) => ({
      cards: cards.map((candidate) => {
        if (candidate.id !== 'ask') return candidate
        return { ...candidate, meta: { ...candidate.meta, [ASK_V3_META_KEY]: { mode, debateParticipants: mode === 'debate' ? speakers : [] } } }
      }),
    }))
  }

  function digestStream(text: string): CompletionStream {
    return async (_instruction, options) => {
      options.onChunk(text)
      return text
    }
  }

  function speakerOption(participantId: string): string {
    const index = speakers.findIndex((candidate) => candidate.id === participantId)
    const participant = speakers[index]!
    const noteCard = useGraph.getState().cards.find((candidate) => candidate.id === participant.noteId)
    const name = noteCard?.title?.trim() || `Speaker ${index + 1}`
    return `${name} · ${modelShortName(participant.model)}`
  }

  async function everyPromptText(mode: 'answer' | 'chat' | 'debate'): Promise<string[]> {
    const user = userEvent.setup()
    renderInApp(<AskContextPeek askAiCardId="ask" activeDraft="" onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.peekTitle })
    await user.click(within(dialog).getByRole('radio', { name: words.askAiHeading }))
    const read = () => dialog.querySelector('pre.context-surface__raw-text')?.textContent ?? ''
    const texts: string[] = []
    if (mode !== 'debate') {
      texts.push(read())
    } else {
      for (const participant of speakers) {
        await user.click(within(dialog).getByRole('radio', { name: speakerOption(participant.id) }))
        texts.push(read())
      }
    }
    closeAll()
    return texts
  }

  async function overviewRow(connectionId: string) {
    const user = userEvent.setup()
    renderInApp(<AskContextPeek askAiCardId="ask" activeDraft="" onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.peekTitle })
    const item = dialog.querySelector<HTMLElement>(`.context-surface__row-slot[data-connection-id="${connectionId}"] > .context-item`)!
    await user.click(item.querySelector<HTMLButtonElement>(':scope > .context-item__head > .context-item__disclosure')!)
    const result = {
      chips: Array.from(item.querySelectorAll(':scope > .context-item__head .e-chip'), (chip) => chip.textContent),
      body: item.querySelector<HTMLElement>(':scope > .context-item__body')?.textContent ?? '',
      dialogText: dialog.textContent ?? '',
    }
    closeAll()
    return result
  }

  async function runMode(mode: 'answer' | 'chat' | 'debate') {
    setMode(mode)
    if (mode === 'answer') await runInlineAnswer('ask', 'Pick the launch day.', cardModel())
    else if (mode === 'chat') await runInlineChat('ask', 'Which day?', cardModel())
    else await runInlineDebate('ask', { userMessage: '@all Which day?' })
  }

  it('a Group emptied of a private Note shows Empty and sends no historical digest in any mode', async () => {
    const PRIVATE_DIGEST = 'PRIVATE-DIGEST-MARK: the solo group quotes A-SEAT-MARK.'
    seed(
      ask({ mode: 'debate', debateParticipants: speakers, debateMessages: [] }),
      [
        note('a', 'Growth lead', 'A-SEAT-MARK ship desktop Friday.', { groupId: 'solo' }),
        note('b', 'QA lead', 'B-SEAT-MARK hold until Monday.'),
        card('solo', 'group', '', { title: 'Solo group' }),
      ],
      [
        feed('w-a', 'a', 'ask'),
        feed('w-b', 'b', 'ask'),
        feed('w-solo', 'solo', 'ask', { meta: { groupMode: 'compress', contextOrder: 6 } }),
      ],
    )
    const outcome = await act(() => runGroupCompression('solo', { stream: digestStream(PRIVATE_DIGEST) }))
    expect(outcome.ok && outcome.status === 'done').toBe(true)
    act(() => useGraph.getState().removeCardFromGroup('a'))
    expect(membersOf(useGraph.getState().snapshot(), 'solo')).toEqual([])
    expect(useGraph.getState().connections.find((wire) => wire.id === 'w-solo')?.meta?.groupMode).toBe('compress')
    expect(useGraph.getState().outputs.find((output) => output.resultCardId === 'solo')?.versions[0]?.text).toBe(PRIVATE_DIGEST)

    for (const mode of ['debate', 'answer', 'chat'] as const) {
      setMode(mode)
      const row = await overviewRow('w-solo')
      expect(row.chips, mode).toEqual([words.peekEmptyChip])
      expect(row.body, mode).toBe(words.peekNoText)
      expect(row.dialogText, mode).not.toContain('PRIVATE-DIGEST-MARK')
      for (const text of await everyPromptText(mode)) expect(text, mode).not.toContain('PRIVATE-DIGEST-MARK')
      const before = captured.length
      await runMode(mode)
      expect(captured.length - before, mode).toBe(mode === 'debate' ? speakers.length : 1)
      for (const call of captured.slice(before)) expect(call.instruction, mode).not.toContain('PRIVATE-DIGEST-MARK')
    }
    expect(compactionCalls).toEqual([])
    expectNoNetwork()
  })

  it('a Group that lost a formerly private member previews as pending, then sends a fresh digest', async () => {
    const FORMER = 'FORMER-PRIVATE-DIGEST: the crew quotes A-SEAT-MARK.'
    seed(
      ask({ mode: 'debate', debateParticipants: speakers, debateMessages: [] }),
      [
        note('a', 'Growth lead', 'A-SEAT-MARK ship desktop Friday.', { groupId: 'crew' }),
        note('b', 'QA lead', 'B-SEAT-MARK hold until Monday.'),
      ],
      [feed('w-a', 'a', 'ask'), feed('w-b', 'b', 'ask')],
    )
    act(() => useGraph.getState().setConnectionGroupMode('w-crew', 'compress'))
    const outcome = await act(() => runGroupCompression('crew', { stream: digestStream(FORMER) }))
    expect(outcome.ok && outcome.status === 'done').toBe(true)
    act(() => useGraph.getState().removeCardFromGroup('a'))
    expect(membersOf(useGraph.getState().snapshot(), 'crew').map((member) => member.id)).toEqual(['member'])

    for (const mode of ['debate', 'answer', 'chat'] as const) {
      setMode(mode)
      const row = await overviewRow('w-crew')
      expect(row.chips, mode).toEqual([words.peekStatusPending])
      expect(row.body, mode).toBe(words.peekNoSummaryYet)
      expect(row.dialogText, mode).not.toContain('FORMER-PRIVATE-DIGEST')
      for (const text of await everyPromptText(mode)) {
        expect(text, mode).not.toContain('FORMER-PRIVATE-DIGEST')
        expect(text, mode).not.toContain('GROUP-MEMBER')
      }
    }

    await runMode('debate')
    expect(compactionCalls.length).toBeGreaterThan(0)
    for (const call of compactionCalls) {
      expect(call).toContain('GROUP-MEMBER')
      expect(call).not.toContain('A-SEAT-MARK')
    }
    expect(captured).toHaveLength(speakers.length)
    for (const call of captured) {
      expect(call.instruction).toContain(FRESH_DIGEST)
      expect(call.instruction).not.toContain('FORMER-PRIVATE-DIGEST')
    }
    const settled = await overviewRow('w-crew')
    expect(settled.chips).toEqual([])
    expect(settled.body).toContain(FRESH_DIGEST)
    expectNoNetwork()
  })

  for (const state of ['still untitled', 'renamed', 'deleted'] as const) {
    it(`${state}: a stored first-line label never reaches the Prompt tab or the next speaker`, async () => {
      seed(
        ask({
          mode: 'debate',
          debateParticipants: speakers,
          debateMessages: [{
            id: 'legacy', role: 'speaker', text: 'Earlier synthetic point.', participantId: 'seat-a', noteId: 'a',
            noteTitle: 'A-SEAT-MARK first line stays private.', model: 'openai/gpt-5', createdAt: CREATED,
          }],
        }),
        [note('a', undefined, UNTITLED_A_BODY), note('b', 'QA lead', 'B-SEAT-MARK hold until Monday.')],
        [feed('w-a', 'a', 'ask'), feed('w-b', 'b', 'ask')],
      )
      if (state === 'renamed') act(() => useGraph.getState().setCardTitle('a', 'Renamed growth'))
      if (state === 'deleted') act(() => useGraph.getState().deleteCard('a'))
      const seatName = state === 'renamed' ? 'Renamed-growth' : 'gpt-5'

      const preview = await previewPrompt('@QA-lead go')
      expect(preview.speaker).toBe(`QA lead · ${modelShortName('anthropic/claude-sonnet-4')}`)
      await runInlineDebate('ask', { userMessage: '@QA-lead go' })
      expect(captured).toHaveLength(1)
      const call = captured[0]!
      expect(call.model).toBe('anthropic/claude-sonnet-4')
      expect(call.sent).toBe(preview.text)
      for (const text of [preview.text, call.sent]) {
        expect(text).not.toContain('A-SEAT-MARK')
        expect(text).not.toContain('first line stays private')
        expect(text).toContain(`## CONVERSATION\n@${seatName}: Earlier synthetic point.`)
      }
      expectNoNetwork()
    })
  }

  function seedPrivateSpeakerA(debateMessages: InlineDebateMessage[] = []) {
    seed(
      ask({ mode: 'debate', debateParticipants: speakers, debateMessages }),
      [
        note('a', undefined, UNTITLED_A_BODY),
        note('a-up', 'A-UP-TITLE private target', 'A-UP-MARK four thousand activations.'),
        note('b', 'QA lead', 'B-SEAT-MARK hold until Monday.'),
      ],
      [feed('w-a', 'a', 'ask'), feed('w-b', 'b', 'ask'), feed('w-a-up', 'a-up', 'a')],
    )
  }

  const A_PRIVATE = ['A-SEAT-MARK', 'A-BODY-MARK', 'A-UP-TITLE', 'A-UP-MARK', 'first line stays private']

  it('missing setup stores an error without simulating a reply or sharing a private brief', async () => {
    seedPrivateSpeakerA()
    useGraph.setState(({ settings }) => ({ settings: { ...settings, apiKey: '' } }))
    await act(() => runInlineDebate('ask', { userMessage: '@gpt-5 go' }))
    expect(captured).toHaveLength(0)
    const stored = askStateNow().debateMessages.filter((message) => message.role === 'speaker')
    expect(stored).toHaveLength(1)
    expect(stored[0]!.text.trim()).toBe('')
    expect(stored[0]!.error).toBeTruthy()
    expect(stored[0]!.noteTitle).toBe('Speaker 1')
    for (const marker of A_PRIVATE) expect(stored[0]!.text, marker).not.toContain(marker)

    useGraph.setState(({ settings }) => ({ settings: { ...settings, apiKey: 'test-key' } }))
    const preview = await previewPrompt('@QA-lead go')
    expect(preview.speaker).toBe(`QA lead · ${modelShortName('anthropic/claude-sonnet-4')}`)
    await runInlineDebate('ask', { userMessage: '@QA-lead go' })
    expect(captured).toHaveLength(1)
    expect(captured[0]!.model).toBe('anthropic/claude-sonnet-4')
    expect(captured[0]!.sent).toBe(preview.text)
    for (const text of [preview.text, captured[0]!.sent]) {
      for (const marker of A_PRIVATE) expect(text, marker).not.toContain(marker)
      expect(text).not.toContain('Speaking from Speaker 1:')
      expect(text).not.toContain(stored[0]!.error!)
    }
    expectNoNetwork()
  })

  it('an older saved simulated turn is retold without its private body or upstream title', async () => {
    const LEGACY = 'Speaking from A-SEAT-MARK first line stays private. grounded in A-UP-TITLE private target: '
      + 'A-SEAT-MARK first line stays private.\nA-BODY-MARK more of the private brief. '
      + 'Based on the shared notes (Launch facts), we should resolve that constraint directly before locking the final decision.'
    seedPrivateSpeakerA([{
      id: 'legacy-simulated', role: 'speaker', text: LEGACY, participantId: 'seat-a', noteId: 'a',
      noteTitle: 'A-SEAT-MARK first line stays private.', model: 'openai/gpt-5', createdAt: CREATED,
    }])
    const preview = await previewPrompt('@QA-lead go')
    await runInlineDebate('ask', { userMessage: '@QA-lead go' })
    expect(captured).toHaveLength(1)
    expect(captured[0]!.model).toBe('anthropic/claude-sonnet-4')
    expect(captured[0]!.sent).toBe(preview.text)
    for (const text of [preview.text, captured[0]!.sent]) {
      for (const marker of A_PRIVATE) expect(text, marker).not.toContain(marker)
      expect(text).toContain(
        `## CONVERSATION\n@gpt-5: ${legacySimulatedReplyReplacement('Speaker 1')}`,
      )
    }
    expectNoNetwork()
  })
})
