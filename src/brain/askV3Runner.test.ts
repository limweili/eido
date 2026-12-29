import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./boardFolders', () => ({ resolveBoardWorkspaceId: vi.fn() }))

vi.mock('./aiAccess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./aiAccess')>()
  return {
    ...actual,
    resolveEngineAiAccess: vi.fn(async (request: Parameters<typeof actual.resolveEngineAiAccess>[0]) =>
      actual.resolveAiAccess(request)),
  }
})

vi.mock('./openRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./openRouter')>()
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

import { resetOpenRouterCatalogForTests, seedOpenRouterCatalogForTests } from './openRouterCatalog'
import { useGraph } from '../graph/store'
import { membersOf } from '../graph/graphHelpers'
import type { Card, Connection, Output } from '../graph/types'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { resolveEngineAiAccess } from './aiAccess'
import { ASK_V3_META_KEY, activeVersion, nextAiModelForRoom, readAskV3State, writeAskV3Meta, roomParticipants, seatColors, type AskV3State, type DebateParticipant } from './askMode'
import { aiCardDisplayName, askInlineOutputText, askOutputPayloadForFingerprint } from './askOutput'
import { cardIdentityColor } from '../graph/aiConnection'
import { cancelAskV3Run, queuedRounds, runRound, runInlineAnswer, runInlineChain, runInlineChat, runInlineDebate } from './askV3Runner'
import { askStepFreshness } from './chainStaleness'
import { groupInputKey, liveRoomInput } from './roomInput'
import { gatherConnectedThought } from './compiler'
import { planChainRun } from './executionPlan'
import { gatherContext } from '../graph/contextQuery'
import { researchJobOf } from './researchJobMeta'
import { runCard, runGroupCompression, type PaidResearchStepPlan } from './runEngine'
import {
  groupDigestCacheKey,
  groupDigestCompatibleCacheKeys,
  isDigestCurrent,
} from './groupDigestFreshness'
import { InterruptedAnswerError, streamCompletionWithAccess } from './openRouter'
import { resolveBoardWorkspaceId } from './boardFolders'
import { words } from '../shared/words'

const folderMock = vi.mocked(resolveBoardWorkspaceId)

const streamMock = vi.mocked(streamCompletionWithAccess)
const accessMock = vi.mocked(resolveEngineAiAccess)

const CREATED = '2026-01-01T00:00:00.000Z'
const FRESH_DIGEST = 'FRESH-DIGEST: the crew settled on Monday.'
const HUNCH_SUMMARY = 'HUNCH-SUMMARY: partners may slip.'
const HUNCH_FULL = 'HUNCH-FULL-TEXT: partners might slip by a week because two newsletters move.'

type CallKind = 'digest' | 'summary' | 'reply'
type Call = Readonly<{ kind: CallKind; instruction: string; model: string }>

const calls: Call[] = []
const script: {
  digest: 'ok' | 'fail' | 'empty'
  summary: 'ok' | 'fail' | 'cut-off'
  digestText: string
  duringSummary?: () => void
} = { digest: 'ok', summary: 'ok', digestText: '' }

function classify(instruction: string): CallKind {
  if (instruction.startsWith('Shorten the following context')) return 'summary'
  if (instruction.includes('\n\nCards in this group:\n')) return 'digest'
  return 'reply'
}

const replies = () => calls.filter((call) => call.kind === 'reply')
const digests = () => calls.filter((call) => call.kind === 'digest')
const summaries = () => calls.filter((call) => call.kind === 'summary')

beforeEach(() => {
  calls.length = 0
  script.digest = 'ok'
  script.summary = 'ok'
  script.digestText = FRESH_DIGEST
  script.duringSummary = undefined
  folderMock.mockReset().mockResolvedValue(undefined)
  accessMock.mockClear()
  streamMock.mockReset()
  streamMock.mockImplementation(async (instruction, options) => {
    const kind = classify(instruction)
    calls.push({ kind, instruction, model: options.model })
    let text: string
    if (kind === 'digest') {
      if (script.digest === 'fail') throw new Error('Provider refused the digest.')
      text = script.digest === 'empty' ? '' : script.digestText
    } else if (kind === 'summary') {
      const during = script.duringSummary
      script.duringSummary = undefined
      during?.()
      if (script.summary === 'fail') throw new Error('Provider refused the summary.')
      if (script.summary === 'cut-off') throw new InterruptedAnswerError('answer-cut-off', 'HALF-SUMMARY')
      text = HUNCH_SUMMARY
    } else {
      text = `Synthetic reply ${replies().length}.`
    }
    if (text) options.onChunk(text)
    return text
  })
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
    linkupKeyPresent: false,
    settings: {
      ...state.settings,
      provider: 'openrouter',
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      reasoningEffort: 'medium',
      systemPrompt: '',
      compactionMode: 'when-needed',
      linkupKey: '',
    },
  }))
})

type Mode = 'answer' | 'chat' | 'debate'
const MODES: readonly Mode[] = ['answer', 'chat', 'debate']

const PARTICIPANTS: DebateParticipant[] = [
  { id: 'seat-growth', noteId: 'growth', model: 'openai/gpt-5', auto: false },
  { id: 'seat-solo', model: 'google/gemini-2.5-pro', auto: false },
]

function card(id: string, kind: Card['kind'], text: string, extra: Partial<Card> = {}): Card {
  return { id, kind, blocks: [{ id: `${id}-block`, text }], position: { x: 0, y: 0 }, ...extra }
}

function feed(id: string, from: string, to: string, extra: Partial<Connection> = {}): Connection {
  return { id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...extra }
}

function askCard(mode: Mode): Card {
  const state: Partial<AskV3State> = mode === 'debate'
    ? { mode, debateParticipants: PARTICIPANTS, debateMessages: [] }
    : { mode }
  return card('ask', 'askAi', 'Pick the launch day.', { meta: { [ASK_V3_META_KEY]: state } })
}

function seedCompactedGroup(mode: Mode, outputs: (groupKey: () => string) => Output[] = () => []) {
  useGraph.setState({
    cards: [
      askCard(mode),
      card('facts', 'note', 'SHARED-FACTS: desktop passes at 99.4%.', { title: 'Launch facts' }),
      card('crew', 'group', '', { title: 'Launch crew' }),
      card('crew-a', 'note', 'CREW-MEMBER-A: desktop is ready.', { title: 'Desktop', groupId: 'crew' }),
      card('crew-b', 'note', 'CREW-MEMBER-B: Safari is not.', { title: 'Safari', groupId: 'crew' }),
      card('growth', 'note', 'GROWTH-SEAT: ship Friday.', { title: 'Growth lead' }),
    ],
    connections: [
      feed('w-facts', 'facts', 'ask'),
      feed('w-crew', 'crew', 'ask', { meta: { groupMode: 'compress' } }),
      ...(mode === 'debate' ? [feed('w-growth', 'growth', 'ask')] : []),
    ],
    outputs: [],
  })
  useGraph.setState({ outputs: outputs(() => currentKey('crew')) })
}

function seedEagerLight(mode: Mode) {
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, compactionMode: 'eager' },
    cards: [
      askCard(mode),
      card('facts', 'note', 'SHARED-FACTS: desktop passes at 99.4%.', { title: 'Launch facts' }),
      card('hunch', 'note', HUNCH_FULL, { title: 'Weak hunch' }),
      card('growth', 'note', 'GROWTH-SEAT: ship Friday.', { title: 'Growth lead' }),
    ],
    connections: [
      feed('w-facts', 'facts', 'ask'),
      feed('w-hunch', 'hunch', 'ask', { strength: 'weak' }),
      ...(mode === 'debate' ? [feed('w-growth', 'growth', 'ask')] : []),
    ],
    outputs: [],
  }))
}

function currentKey(groupId: string): string {
  const board = useGraph.getState().snapshot()
  const group = board.cards.find((candidate) => candidate.id === groupId)!
  const model = resolveProfileReviewModel(group.model || useGraph.getState().settings.model)
  return groupDigestCacheKey(board, group, membersOf(board, group.id), model)
}

function digestIsCurrent(groupId: string): boolean {
  const board = useGraph.getState().snapshot()
  const group = board.cards.find((candidate) => candidate.id === groupId)!
  const members = membersOf(board, group.id)
  const model = resolveProfileReviewModel(group.model || useGraph.getState().settings.model)
  return isDigestCurrent(
    board.outputs.find((output) => output.resultCardId === groupId),
    groupDigestCompatibleCacheKeys(board, group, members, model),
    board.runs,
  )
}

function storedDigest(text: string, extra: Partial<Output['versions'][number]>): Output {
  return {
    id: 'crew-output',
    resultCardId: 'crew',
    chosenVersionId: 'crew-old',
    versions: [{ id: 'crew-old', number: 1, text, fromRunId: 'run-crew-old', createdAt: CREATED, ...extra }],
  }
}

const DIGEST_STATES: ReadonlyArray<Readonly<{
  label: string
  stale?: string
  outputs: (groupKey: () => string) => Output[]
}>> = [
  { label: 'no digest', outputs: () => [] },
  {
    label: 'stale digest',
    stale: 'STALE-DIGEST',
    outputs: () => [storedDigest('STALE-DIGEST: the crew wanted Sunday.', { digestKey: 'digest:stale-request' })],
  },
  {
    label: 'provisional digest',
    stale: 'PROVISIONAL-DIGEST',
    outputs: (groupKey) => [storedDigest('PROVISIONAL-DIGEST: half written', { digestKey: groupKey(), provisional: true })],
  },
]

function askState(): AskV3State {
  return readAskV3State(useGraph.getState().cards.find((candidate) => candidate.id === 'ask')?.meta)
}

async function run(mode: Mode) {
  if (mode === 'answer') await runInlineAnswer('ask', 'Pick the launch day.', 'openai/gpt-5')
  else if (mode === 'chat') await runInlineChat('ask', 'Which day?', 'openai/gpt-5')
  else await runRound('ask', { userMessage: 'Which day?' })
}

function turnErrors(mode: Mode): string[] {
  const state = askState()
  if (mode === 'answer') return state.answerVersions.map((version) => version.error ?? '')
  if (mode === 'chat') return state.chatMessages.filter((message) => message.role === 'assistant').map((message) => message.error ?? '')
  return state.debateMessages.filter((message) => message.role === 'speaker').map((message) => message.error ?? '')
}

describe('inline provider admission', () => {
  for (const mode of MODES) {
    it(`${mode}: missing provider access fails without inventing a reply`, async () => {
      useGraph.setState(state => ({
        cards: [askCard(mode), card('growth', 'note', 'Private brief')],
        settings: { ...state.settings, apiKey: '', compactionMode: 'never' },
      }))

      await run(mode)

      expect(accessMock).toHaveBeenCalled()
      expect(streamMock).not.toHaveBeenCalled()
      expect(turnErrors(mode).some(error => error.length > 0)).toBe(true)
      expect(askState().versions.flatMap(version => version.messages)
        .filter(message => message.role === 'assistant')
        .every(message => message.text === '')).toBe(true)
    })
  }
})

describe('Compacted Groups are current before any inline dispatch', () => {
  for (const mode of MODES) {
    for (const state of DIGEST_STATES) {
      it(`${mode}: ${state.label} is compacted first, then sent as the fresh digest`, async () => {
        seedCompactedGroup(mode, state.outputs)
        expect(digestIsCurrent('crew')).toBe(false)
        await run(mode)

        expect(digests()).toHaveLength(1)
        expect(calls[0]!.kind).toBe('digest')
        expect(digests()[0]!.instruction).toContain('CREW-MEMBER-A')
        const expectedReplies = mode === 'debate' ? PARTICIPANTS.length : 1
        expect(replies()).toHaveLength(expectedReplies)
        for (const reply of replies()) {
          expect(reply.instruction).toContain(FRESH_DIGEST)
          expect(reply.instruction).toContain('SHARED-FACTS')
          expect(reply.instruction).not.toContain('CREW-MEMBER-A')
          if (state.stale) expect(reply.instruction).not.toContain(state.stale)
        }
        const owner = mode === 'debate' ? PARTICIPANTS[0]!.model : undefined
        for (const reply of replies().filter((candidate) => candidate.model !== owner)) {
          expect(reply.instruction).not.toContain('GROWTH-SEAT')
        }
        expect(digestIsCurrent('crew')).toBe(true)
        expect(turnErrors(mode).every((error) => error === '')).toBe(true)
      })
    }
  }

  it('compacts nothing when the stored digest is already current', async () => {
    seedCompactedGroup('answer', (groupKey) => [storedDigest('CURRENT-DIGEST: Monday.', { digestKey: groupKey() })])
    expect(digestIsCurrent('crew')).toBe(true)
    await run('answer')
    expect(digests()).toHaveLength(0)
    expect(replies()).toHaveLength(1)
    expect(replies()[0]!.instruction).toContain('CURRENT-DIGEST: Monday.')
  })

  it('reuses a digest made by an earlier run without compacting again', async () => {
    seedCompactedGroup('chat')
    await run('chat')
    expect(digests()).toHaveLength(1)
    await runInlineChat('ask', 'And again?', 'openai/gpt-5')
    expect(digests()).toHaveLength(1)
    expect(replies()).toHaveLength(2)
    expect(replies()[1]!.instruction).toContain(FRESH_DIGEST)
  })

  it('debate: a Compacted Group holding a seat Note is read in Full from what remains, with no compaction', async () => {
    seedCompactedGroup('debate')
    useGraph.setState(({ cards }) => ({
      cards: cards.map((candidate) => (candidate.id === 'growth' ? { ...candidate, groupId: 'crew' } : candidate)),
      outputs: [storedDigest('TAINTED-DIGEST: GROWTH-SEAT wants Friday.', { digestKey: 'digest:any' })],
    }))
    await run('debate')
    expect(digests()).toHaveLength(0)
    expect(replies()).toHaveLength(2)
    for (const reply of replies()) {
      expect(reply.instruction).not.toContain('TAINTED-DIGEST')
      expect(reply.instruction).toContain('CREW-MEMBER-A')
    }
    expect(replies()[0]!.instruction).toContain('GROWTH-SEAT')
    expect(replies()[1]!.instruction).not.toContain('GROWTH-SEAT')
  })
})

describe('Eager Light compaction is settled before any inline dispatch', () => {
  for (const mode of MODES) {
    it(`${mode}: a missing summary is created first, then sent instead of the full text`, async () => {
      seedEagerLight(mode)
      await run(mode)
      expect(summaries()).toHaveLength(1)
      expect(calls[0]!.kind).toBe('summary')
      expect(summaries()[0]!.instruction).toContain(HUNCH_FULL)
      const expectedReplies = mode === 'debate' ? PARTICIPANTS.length : 1
      expect(replies()).toHaveLength(expectedReplies)
      for (const reply of replies()) {
        expect(reply.instruction).toContain(HUNCH_SUMMARY)
        expect(reply.instruction).not.toContain('HUNCH-FULL-TEXT')
        expect(reply.instruction).toContain('SHARED-FACTS')
      }
      expect(useGraph.getState().compactionSummaries?.map((summary) => summary.cardId)).toEqual(['hunch'])
      expect(turnErrors(mode).every((error) => error === '')).toBe(true)
      expect(accessMock).toHaveBeenCalledTimes(1 + expectedReplies)
    })
  }

  it('reuses a cached summary without compacting again', async () => {
    seedEagerLight('answer')
    await run('answer')
    await run('answer')
    expect(summaries()).toHaveLength(1)
    expect(replies()).toHaveLength(2)
    expect(replies()[1]!.instruction).toContain(HUNCH_SUMMARY)
  })
})

describe('Compaction failures stop the turn with a plain error', () => {
  for (const mode of MODES) {
    it(`${mode}: a failed Group compaction sends nothing`, async () => {
      script.digest = 'fail'
      seedCompactedGroup(mode, () => [storedDigest('STALE-DIGEST: the crew wanted Sunday.', { digestKey: 'digest:stale-request' })])
      await run(mode)
      expect(digests()).toHaveLength(1)
      expect(replies()).toHaveLength(0)
      const errors = turnErrors(mode)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toContain('Could not compact the Group "Launch crew", so nothing was sent.')
    })

    it(`${mode}: a failed card summary sends nothing`, async () => {
      script.summary = 'fail'
      seedEagerLight(mode)
      await run(mode)
      expect(summaries()).toHaveLength(1)
      expect(replies()).toHaveLength(0)
      const errors = turnErrors(mode)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toContain('Could not compact the connected cards, so nothing was sent.')
      expect(useGraph.getState().compactionSummaries ?? []).toHaveLength(0)
    })
  }

  it('a Group compaction that returns no text sends nothing', async () => {
    script.digest = 'empty'
    seedCompactedGroup('answer')
    await run('answer')
    expect(replies()).toHaveLength(0)
    expect(turnErrors('answer')[0]).toContain('Could not compact the Group "Launch crew"')
    expect(digestIsCurrent('crew')).toBe(false)
  })
})

describe('an emptied Group never sends the digest its old members wrote', () => {
  const PRIVATE_DIGEST = 'PRIVATE-DIGEST-MARK: GROWTH-SEAT wants Friday.'

  async function seedEmptiedGroup(mode: Mode) {
    useGraph.setState({
      cards: [
        askCard(mode),
        card('facts', 'note', 'SHARED-FACTS: desktop passes at 99.4%.', { title: 'Launch facts' }),
        card('solo', 'group', '', { title: 'Solo group' }),
        card('growth', 'note', 'GROWTH-SEAT: ship Friday.', { title: 'Growth lead', groupId: 'solo' }),
      ],
      connections: [
        feed('w-facts', 'facts', 'ask'),
        feed('w-solo', 'solo', 'ask', { meta: { groupMode: 'compress' } }),
        ...(mode === 'debate' ? [feed('w-growth', 'growth', 'ask')] : []),
      ],
      outputs: [],
    })
    script.digestText = PRIVATE_DIGEST
    const outcome = await runGroupCompression('solo')
    expect(outcome.ok && outcome.status === 'done').toBe(true)
    expect(digestIsCurrent('solo')).toBe(true)
    useGraph.getState().removeCardFromGroup('growth')
    expect(membersOf(useGraph.getState().snapshot(), 'solo')).toEqual([])
    expect(useGraph.getState().outputs.find((output) => output.resultCardId === 'solo')?.versions[0]?.text).toBe(PRIVATE_DIGEST)
    expect(useGraph.getState().connections.find((wire) => wire.id === 'w-solo')?.meta?.groupMode).toBe('compress')
    calls.length = 0
  }

  for (const mode of MODES) {
    it(`${mode}: no request carries the historical digest, and nothing is compacted`, async () => {
      await seedEmptiedGroup(mode)
      await run(mode)
      expect(digests()).toHaveLength(0)
      const expectedReplies = mode === 'debate' ? PARTICIPANTS.length : 1
      expect(replies()).toHaveLength(expectedReplies)
      for (const reply of replies()) {
        expect(reply.instruction).not.toContain('PRIVATE-DIGEST-MARK')
        expect(reply.instruction).toContain('SHARED-FACTS')
      }
      expect(turnErrors(mode).every((error) => error === '')).toBe(true)
    })
  }
})

describe('a Group member edited while summaries are generated is compacted again before dispatch', () => {
  const SEEDED_DIGEST = 'SEEDED-DIGEST: written before the edit.'
  const EDITED_MEMBER = 'CREW-EDITED-MARK: desktop slipped to Monday.'

  function seedGroupAndEagerLight(mode: Mode) {
    useGraph.setState(({ settings }) => ({
      settings: { ...settings, compactionMode: 'eager' },
      cards: [
        askCard(mode),
        card('facts', 'note', 'SHARED-FACTS: desktop passes at 99.4%.', { title: 'Launch facts' }),
        card('hunch', 'note', HUNCH_FULL, { title: 'Weak hunch' }),
        card('crew', 'group', '', { title: 'Launch crew' }),
        card('crew-a', 'note', 'CREW-MEMBER-A: desktop is ready.', { title: 'Desktop', groupId: 'crew' }),
        card('crew-b', 'note', 'CREW-MEMBER-B: Safari is not.', { title: 'Safari', groupId: 'crew' }),
        card('growth', 'note', 'GROWTH-SEAT: ship Friday.', { title: 'Growth lead' }),
      ],
      connections: [
        feed('w-facts', 'facts', 'ask'),
        feed('w-hunch', 'hunch', 'ask', { strength: 'weak' }),
        feed('w-crew', 'crew', 'ask', { meta: { groupMode: 'compress' } }),
        ...(mode === 'debate' ? [feed('w-growth', 'growth', 'ask')] : []),
      ],
      outputs: [],
    }))
    useGraph.setState({ outputs: [storedDigest(SEEDED_DIGEST, { digestKey: currentKey('crew') })] })
    expect(digestIsCurrent('crew')).toBe(true)
    script.duringSummary = () => {
      useGraph.getState().setCardText('crew-a', EDITED_MEMBER)
      expect(digestIsCurrent('crew')).toBe(false)
    }
  }

  for (const mode of MODES) {
    it(`${mode}: the stale digest never reaches any request`, async () => {
      seedGroupAndEagerLight(mode)
      await run(mode)

      expect(calls.map((call) => call.kind).slice(0, 2)).toEqual(['summary', 'digest'])
      expect(summaries()).toHaveLength(1)
      expect(digests()).toHaveLength(1)
      expect(digests()[0]!.instruction).toContain('CREW-EDITED-MARK')
      const expectedReplies = mode === 'debate' ? PARTICIPANTS.length : 1
      expect(replies()).toHaveLength(expectedReplies)
      for (const reply of replies()) {
        expect(reply.instruction).not.toContain('SEEDED-DIGEST')
        expect(reply.instruction).toContain(FRESH_DIGEST)
        expect(reply.instruction).toContain(HUNCH_SUMMARY)
        expect(reply.instruction).not.toContain('HUNCH-FULL-TEXT')
        expect(reply.instruction).not.toContain('CREW-EDITED-MARK')
      }
      expect(digestIsCurrent('crew')).toBe(true)
      expect(turnErrors(mode).every((error) => error === '')).toBe(true)
    })

    it(`${mode}: a failed compaction during the re-check stops the turn and sends nothing`, async () => {
      seedGroupAndEagerLight(mode)
      script.digest = 'fail'
      await run(mode)
      expect(summaries()).toHaveLength(1)
      expect(digests()).toHaveLength(1)
      expect(replies()).toHaveLength(0)
      const errors = turnErrors(mode)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toContain('Could not compact the Group "Launch crew", so nothing was sent.')
    })
  }
})

describe('Direct Ask AI to Ask AI chains and inline output as context', () => {
  it('runs a direct Ask AI -> Ask AI chain inline without creating Result cards', async () => {
    useGraph.setState({
      cards: [
        card('src', 'note', 'Desktop passes at 99.4%.', { title: 'Launch facts' }),
        card('ask-1', 'askAi', 'Summarise launch readiness.', {
          title: 'Step 1',
          meta: { [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
        card('ask-2', 'askAi', 'Write the executive memo.', {
          title: 'Step 2',
          meta: { [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
      ],
      connections: [
        feed('w-src', 'src', 'ask-1'),
        feed('w-chain', 'ask-1', 'ask-2'),
      ],
    })

    await runInlineChain('ask-2')
    expect(replies()).toHaveLength(2)
    expect(replies()[0]!.instruction).toContain('Desktop passes at 99.4%.')
    expect(replies()[1]!.instruction).toContain('Synthetic reply 1.')
    expect(useGraph.getState().cards.some((candidate) => candidate.kind === 'result')).toBe(false)
    const ask1State = readAskV3State(useGraph.getState().cards.find((c) => c.id === 'ask-1')?.meta)
    const ask2State = readAskV3State(useGraph.getState().cards.find((c) => c.id === 'ask-2')?.meta)
    expect(ask1State.answerVersions).toHaveLength(1)
    expect(ask1State.answerVersions[0]!.sourceContext).toBeDefined()
    expect(ask2State.answerVersions).toHaveLength(1)
    expect(ask2State.answerVersions[0]!.text).toBe('Synthetic reply 2.')
  })

  it('compiles upstream Chat and public-only Debate outputs into downstream Ask AI context without leaking private notes', () => {
    useGraph.setState({
      cards: [
        card('secret', 'note', 'SECRET-PRIVATE-NOTE: do not leak.', { title: 'Private brief' }),
        card('seat-note', 'note', 'SEAT-BRIEF: push hard for Friday.', { title: 'Growth lead' }),
        card('chat-ask', 'askAi', '', {
          title: 'Chat card',
          meta: {
            [ASK_V3_META_KEY]: {
              mode: 'chat',
              chatMessages: [
                { id: 'c1', role: 'user', text: 'Should we ship desktop first?', createdAt: CREATED },
                { id: 'c2', role: 'assistant', text: 'Yes, desktop is verified.', model: 'openai/gpt-5', createdAt: CREATED },
              ],
            },
          },
        }),
        card('debate-ask', 'askAi', '', {
          title: 'Debate card',
          meta: {
            [ASK_V3_META_KEY]: {
              mode: 'debate',
              debateParticipants: PARTICIPANTS,
              debateMessages: [
                { id: 'd1', role: 'user', text: 'Pick a launch day.', createdAt: CREATED },
                {
                  id: 'd2',
                  role: 'speaker',
                  participantId: 'seat-growth',
                  speakerLabel: 'Growth lead',
                  model: 'openai/gpt-5',
                  text: 'PUBLIC-DEBATE-LINE: ship desktop Friday.',
                  createdAt: CREATED,
                },
              ],
            },
          },
        }),
        card('downstream', 'askAi', 'Synthesise everything.', {
          title: 'Final synthesis',
          meta: { [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
      ],
      connections: [
        feed('w-priv', 'secret', 'seat-note'),
        feed('w-seat', 'seat-note', 'debate-ask'),
        feed('w-chat', 'chat-ask', 'downstream'),
        feed('w-debate', 'debate-ask', 'downstream'),
      ],
    })

    const board = useGraph.getState().snapshot()
    const gathered = gatherContext(board, 'downstream')
    expect(gathered.entries.map((e) => e.cardId)).toEqual(['chat-ask', 'debate-ask'])
    const compiled = gatherConnectedThought(board, 'downstream')
    expect(compiled.text).toContain('Yes, desktop is verified.')
    expect(compiled.text).toContain('PUBLIC-DEBATE-LINE: ship desktop Friday.')
    expect(compiled.text).not.toContain('SECRET-PRIVATE-NOTE')
    expect(compiled.text).not.toContain('SEAT-BRIEF')
  })

  it('compacts an Ask AI card inside a Group using its inline answer text', async () => {
    useGraph.setState({
      cards: [
        card('grp', 'group', '', { title: 'Strategy group' }),
        card('ask-member', 'askAi', 'What is our positioning?', {
          title: 'Positioning answer',
          groupId: 'grp',
          meta: {
            [ASK_V3_META_KEY]: {
              mode: 'answer',
              chosenAnswerVersionId: 'ans-1',
              answerVersions: [{
                id: 'ans-1',
                number: 1,
                text: 'INLINE-GROUP-ANSWER: position as a spatial thinking canvas.',
                prompt: 'What is our positioning?',
                model: 'openai/gpt-5',
                createdAt: CREATED,
              }],
            },
          },
        }),
      ],
      connections: [],
    })

    await runGroupCompression('grp')
    expect(digests()).toHaveLength(1)
    expect(digests()[0]!.instruction).toContain('INLINE-GROUP-ANSWER: position as a spatial thinking canvas.')
  })

  it('refuses to run Debate cards as Answer steps in both inline chains and delegated runCard', async () => {
    useGraph.setState({
      cards: [
        card('secret-a', 'note', 'SECRET-GROWTH-BRIEF', { title: 'Growth lead' }),
        card('secret-b', 'note', 'SECRET-QA-BRIEF', { title: 'QA lead' }),
        card('debate-a', 'askAi', '', {
          title: 'Debate',
          meta: {
            [ASK_V3_META_KEY]: {
              mode: 'debate',
              debateParticipants: [
                { id: 'p1', noteId: 'secret-a', model: 'openai/gpt-5', auto: false },
                { id: 'p2', noteId: 'secret-b', model: 'anthropic/claude-sonnet-4', auto: false },
              ],
              debateMessages: [],
            },
          },
        }),
        card('downstream', 'askAi', 'Summarise debate.', {
          title: 'Summary',
          meta: { [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
      ],
      connections: [
        feed('w-sa', 'secret-a', 'debate-a'),
        feed('w-sb', 'secret-b', 'debate-a'),
        feed('w-db', 'debate-a', 'downstream'),
      ],
    })

    const board = useGraph.getState().snapshot()
    expect(planChainRun(board, 'debate-a').steps).toEqual([])
    expect(planChainRun(board, 'downstream').steps.map((step) => step.cardId)).toEqual(['downstream'])

    expect(await runInlineAnswer('debate-a', 'Leak?', 'openai/gpt-5')).toBe('failed')
    expect(await runInlineChain('debate-a')).toBe('failed')
    const cardOutcome = await runCard('debate-a')
    expect(cardOutcome.ok).toBe(false)
    expect(replies()).toHaveLength(0)
  })

  it('keeps completed inline answers fresh on repeat runs and marks legacy versions without sourceContext stale', async () => {
    useGraph.setState({
      cards: [
        card('src', 'note', 'Desktop passes at 99.4%.', { title: 'Facts' }),
        card('ask-a', 'askAi', 'Step A prompt.', {
          title: 'Step A',
          meta: { [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
        card('ask-b', 'askAi', 'Step B prompt.', {
          title: 'Step B',
          meta: { [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
      ],
      connections: [feed('w1', 'src', 'ask-a'), feed('w2', 'ask-a', 'ask-b')],
    })

    expect(await runInlineChain('ask-b')).toBe('done')
    expect(replies()).toHaveLength(2)
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask-a').reason).toBe('fresh')
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask-b').reason).toBe('fresh')

    expect(await runInlineChain('ask-b')).toBe('done')
    expect(replies()).toHaveLength(3)

    useGraph.getState().setCardText('src', 'Revised desktop result.')
    expect(await runInlineChain('ask-b')).toBe('done')
    const refreshed = readAskV3State(useGraph.getState().graph().cardById('ask-a')?.meta)
    expect(refreshed.versions.map((v) => v.number)).toEqual([1, 2])
    expect(replies()[3]?.instruction).toContain('Revised desktop result.')
    expect(replies()[4]?.instruction).toContain('Synthetic reply 4.')

    useGraph.getState().updateAskV3State('ask-a', (current) => ({
      ...current,
      versions: current.versions.map((v) => ({ ...v, sourceContext: undefined })),
    }))
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask-a').reason).toBe('source-changed')
  })

  it('marks an answer stale when its AI changes but the model name stays the same', async () => {
    useGraph.setState({
      cards: [
        card('src', 'note', 'Desktop passes at 99.4%.'),
        card('ask', 'askAi', 'Summarise.', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
      ],
      connections: [feed('w1', 'src', 'ask')],
    })
    useGraph.getState().setCardAiModel('ask', 'default', 'openrouter')
    expect(await runInlineChain('ask')).toBe('done')
    const freshness = () => askStepFreshness(useGraph.getState().snapshot(), 'ask')
    expect(freshness()).toEqual({ reason: 'fresh' })

    useGraph.getState().setCardAiModel('ask', 'default', 'codex')
    expect(freshness()).toEqual({ reason: 'source-changed', modelChanged: true })

    useGraph.getState().setCardAiModel('ask', 'default', 'openrouter')
    expect(freshness()).toEqual({ reason: 'fresh' })
  })

  it('halts chains on canceled partial answers and excludes canceled/failed outputs from context and digests', async () => {
    let startedA!: () => void
    const enteredA = new Promise<void>((resolve) => { startedA = resolve })
    let releaseA!: () => void
    streamMock.mockImplementationOnce(async (_instruction, options) => {
      options.onChunk('PARTIAL-CANCELED-CHUNK')
      startedA()
      await new Promise<void>((resolve) => {
        releaseA = resolve
        options.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      return 'PARTIAL-CANCELED-CHUNK'
    })

    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'Step A', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('ask-b', 'askAi', 'Step B', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
      ],
      connections: [feed('w-ab', 'ask-a', 'ask-b')],
    })

    const chainPromise = runInlineChain('ask-b')
    await enteredA
    cancelAskV3Run('ask-b')
    releaseA?.()
    expect(await chainPromise).toBe('canceled')

    expect(streamMock).toHaveBeenCalledTimes(1)
    const board = useGraph.getState().snapshot()
    expect(askStepFreshness(board, 'ask-a').reason).toBe('never-ran')
    expect(gatherConnectedThought(board, 'ask-b').text).not.toContain('PARTIAL-CANCELED-CHUNK')
  })

  it('awaits a shared in-flight upstream dependency instead of running concurrent chains with empty context', async () => {
    let startedA!: () => void
    const enteredA = new Promise<void>((resolve) => { startedA = resolve })
    let releaseA!: () => void
    streamMock.mockImplementationOnce(async (instruction, options) => {
      calls.push({ kind: 'reply', instruction, model: options.model })
      options.onChunk('SHARED-UPSTREAM-A')
      startedA()
      await new Promise<void>((resolve) => { releaseA = resolve })
      return 'SHARED-UPSTREAM-A'
    })

    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'Shared A', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('ask-b', 'askAi', 'Target B', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('ask-c', 'askAi', 'Target C', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
      ],
      connections: [feed('w-ab', 'ask-a', 'ask-b'), feed('w-ac', 'ask-a', 'ask-c')],
    })

    const runB = runInlineChain('ask-b')
    await enteredA
    const runC = runInlineChain('ask-c')
    releaseA()
    const [outcomeB, outcomeC] = await Promise.all([runB, runC])
    expect(outcomeB).toBe('done')
    expect(outcomeC).toBe('done')
    const cReply = replies().find((call) => call.instruction.includes('Target C'))
    expect(cReply?.instruction).toContain('SHARED-UPSTREAM-A')
  })

  it('keeps legacy A -> Result -> B chains and Idea boundaries consistent', async () => {
    useGraph.setState({
      currentIdeaId: 'idea-1',
      cards: [
        card('ask-a', 'askAi', 'Step A', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('res-a', 'result', ''),
        card('ask-b', 'askAi', 'Step B', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
      ],
      connections: [feed('w1', 'ask-a', 'res-a'), feed('w2', 'res-a', 'ask-b')],
      outputs: [{
        id: 'out-a',
        resultCardId: 'res-a',
        chosenVersionId: 'old-v1',
        versions: [{ id: 'old-v1', number: 1, text: 'STALE-LEGACY-RESULT', fromRunId: 'old-run', createdAt: '2025-01-01T00:00:00.000Z' }],
      }],
    })

    expect(await runInlineChain('ask-b', { everything: true })).toBe('done')
    const bCall = replies().find((call) => call.instruction.includes('Step B'))
    expect(bCall?.instruction).toContain('Synthetic reply 1.')
    expect(bCall?.instruction).not.toContain('STALE-LEGACY-RESULT')

    let started!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve })
    let release!: () => void
    streamMock.mockImplementationOnce(async (_instruction, options) => {
      started()
      await new Promise<void>((resolve) => { release = resolve })
      options.onChunk('WRONG-BOARD-TEXT')
      return 'WRONG-BOARD-TEXT'
    })
    const inFlight = runInlineAnswer('ask-a', 'Prompt on Idea 1', 'openai/gpt-5')
    await entered
    useGraph.setState({ currentIdeaId: 'idea-2' })
    release()
    expect(await inFlight).toBe('plan-changed')
    const stateAfter = readAskV3State(useGraph.getState().cards.find((c) => c.id === 'ask-a')?.meta)
    expect(stateAfter.answerVersions.some((v) => v.text.includes('WRONG-BOARD-TEXT'))).toBe(false)
  })

  it('honors approvedPaidPlan and Linkup eidoTools for Research chains and fails closed on mismatch', async () => {
    let capturedOptions: Record<string, unknown> | undefined
    streamMock.mockImplementationOnce(async (instruction, options) => {
      calls.push({ kind: 'reply', instruction, model: options.model })
      capturedOptions = options as unknown as Record<string, unknown>
      options.onChunk('Research report.')
      return 'Research report.'
    })

    useGraph.setState((state) => ({
      currentIdeaId: 'idea-r',
      linkupKeyPresent: true,
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-live' },
      cards: [
        card('ask-r', 'askAi', 'Research competitors.', {
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'M', [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
      ],
      connections: [],
    }))

    const rejected = await runInlineChain('ask-r', {
      approvedPaidPlan: {
        mode: 'normal',
        ideaId: 'idea-r',
        linkupKey: 'lk-live',
        orderedPaidSteps: [{ cardId: 'ask-r', depth: 'S', provider: 'openrouter' }],
        steps: { 'ask-r': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' } },
      },
    })
    expect(rejected).toBe('plan-changed')
    expect(replies()).toHaveLength(0)

    const accepted = await runInlineChain('ask-r', {
      approvedPaidPlan: {
        mode: 'normal',
        ideaId: 'idea-r',
        linkupKey: 'lk-live',
        orderedPaidSteps: [{ cardId: 'ask-r', depth: 'M', provider: 'openrouter' }],
        steps: { 'ask-r': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'M' } },
      },
    })
    expect(accepted).toBe('done')
    expect(capturedOptions?.eidoTools).toBeDefined()
  })

  it('pairs the selected version question with its answer in Group compaction digests', async () => {
    useGraph.setState({
      cards: [
        card('grp', 'group', '', { title: 'Strategy group' }),
        card('ask-m', 'askAi', 'V2-QUESTION-SHOULD-NOT-APPEAR', {
          title: 'Positioning',
          groupId: 'grp',
          meta: {
            [ASK_V3_META_KEY]: {
              mode: 'answer',
              chosenAnswerVersionId: 'ans-1',
              answerVersions: [
                { id: 'ans-1', number: 1, prompt: 'V1-PAIRED-QUESTION', text: 'V1-ANSWER', model: 'openai/gpt-5', createdAt: CREATED },
                { id: 'ans-2', number: 2, prompt: 'V2-QUESTION-SHOULD-NOT-APPEAR', text: 'V2-ANSWER', model: 'openai/gpt-5', createdAt: CREATED },
              ],
            },
          },
        }),
      ],
      connections: [],
    })

    await runGroupCompression('grp')
    expect(digests()).toHaveLength(1)
    expect(digests()[0]!.instruction).toContain('V1-PAIRED-QUESTION')
    expect(digests()[0]!.instruction).toContain('V1-ANSWER')
    expect(digests()[0]!.instruction).not.toContain('V2-QUESTION-SHOULD-NOT-APPEAR')
    expect(digests()[0]!.instruction).not.toContain('treat it as intent, not as generated output')
  })

  it('aborts Answer runs if the card gains an AI wire during compaction without sending private notes', async () => {
    seedCompactedGroup('answer')
    useGraph.setState(({ cards, connections }) => ({
      cards,
      connections: [...connections, feed('w-growth', 'growth', 'ask')],
    }))
    streamMock.mockImplementationOnce(async (instruction, options) => {
      calls.push({ kind: 'digest', instruction, model: options.model })
      useGraph.getState().setConnectionAsAi('w-growth', 'anthropic/claude-sonnet-4')
      options.onChunk(FRESH_DIGEST)
      return FRESH_DIGEST
    })

    expect(await runInlineAnswer('ask', 'Pick the launch day.', 'openai/gpt-5')).toBe('plan-changed')
    expect(replies()).toHaveLength(0)

    seedCompactedGroup('answer')
    useGraph.setState(({ cards, connections }) => ({
      cards,
      connections: [...connections, feed('w-growth', 'growth', 'ask')],
    }))
    streamMock.mockImplementationOnce(async (instruction, options) => {
      calls.push({ kind: 'digest', instruction, model: options.model })
      useGraph.getState().setConnectionAsAi('w-growth', 'anthropic/claude-sonnet-4')
      options.onChunk(FRESH_DIGEST)
      return FRESH_DIGEST
    })
    const delegated = await runCard('ask')
    expect(delegated.ok).toBe(false)
    expect(replies()).toHaveLength(0)
  })

  it('re-reconciles Debate seats between speaker turns so a newly seated private Note stays isolated', async () => {
    useGraph.setState({
      cards: [
        card('ask', 'askAi', '', {
          meta: {
            [ASK_V3_META_KEY]: {
              mode: 'debate',
              debateParticipants: [
                { id: 'seat-growth', noteId: 'growth', model: 'openai/gpt-5', auto: false },
                { id: 'seat-solo', model: 'google/gemini-2.5-pro', auto: false },
              ],
              debateMessages: [],
            },
          },
        }),
        card('growth', 'note', 'GROWTH-SEAT: ship Friday.', { title: 'Growth lead' }),
        card('qa', 'note', 'QA-PRIVATE-BRIEF: hold Safari until Monday.', { title: 'QA lead' }),
      ],
      connections: [
        feed('w-growth', 'growth', 'ask'),
        feed('w-qa', 'qa', 'ask'),
      ],
    })

    let firstTurn = true
    streamMock.mockImplementation(async (instruction, options) => {
      calls.push({ kind: 'reply', instruction, model: options.model })
      if (firstTurn) {
        firstTurn = false
        useGraph.getState().setConnectionAsAi('w-qa', 'anthropic/claude-sonnet-4')
      }
      options.onChunk('Turn reply.')
      return 'Turn reply.'
    })

    await runRound('ask', { userMessage: 'Debate launch day.' })
    const soloReply = replies().find((call) => call.model === 'google/gemini-2.5-pro')
    expect(soloReply).toBeDefined()
    expect(soloReply!.instruction).not.toContain('QA-PRIVATE-BRIEF')
  })

  it('detects added or disconnected Notes as source-changed on inline Answers, including legacy versions without sourceContext', async () => {
    useGraph.setState({
      cards: [
        card('n1', 'note', 'Note one.', { title: 'N1' }),
        card('n2', 'note', 'Note two.', { title: 'N2' }),
        card('ask', 'askAi', 'Synthesise notes.', { model: 'openai/gpt-5', meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
      ],
      connections: [feed('w1', 'n1', 'ask')],
    })

    expect(await runInlineAnswer('ask', 'Synthesise notes.', 'openai/gpt-5')).toBe('done')
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('fresh')

    useGraph.setState(({ connections }) => ({ connections: [...connections, feed('w2', 'n2', 'ask')] }))
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('source-changed')

    expect(await runInlineAnswer('ask', 'Synthesise notes.', 'openai/gpt-5')).toBe('done')
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('fresh')
    useGraph.setState(({ connections }) => ({ connections: connections.filter((wire) => wire.id !== 'w2') }))
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('source-changed')

    useGraph.setState({ connections: [] })
    useGraph.getState().updateAskV3State('ask', (current) => ({
      ...current,
      versions: current.versions.map((v) => ({ ...v, sourceContext: undefined })),
    }))
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('source-changed')
  })

  it('pre-validates paid Research approval for every step before executing step 1 in an inline chain', async () => {
    useGraph.setState((state) => ({
      currentIdeaId: 'idea-paid',
      linkupKeyPresent: true,
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-live' },
      cards: [
        card('ask-1', 'askAi', 'Free step 1.', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('ask-2', 'askAi', 'Paid Research step 2.', {
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'L', [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
      ],
      connections: [feed('w-12', 'ask-1', 'ask-2')],
    }))

    const outcome = await runInlineChain('ask-2', {
      approvedPaidPlan: {
        mode: 'normal',
        ideaId: 'idea-paid',
        linkupKey: 'lk-live',
        orderedPaidSteps: [{ cardId: 'ask-2', depth: 'S', provider: 'openrouter' }],
        steps: { 'ask-2': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' } },
      },
    })
    expect(outcome).toBe('plan-changed')
    expect(replies()).toHaveLength(0)
  })

  describe('exact paid Research plan approval', () => {
    const FIRST = { cardId: 'ask-1', depth: 'S', provider: 'openrouter' } as const
    const SECOND = { cardId: 'ask-2', depth: 'S', provider: 'openrouter' } as const

    function runWithApproval(
      mode: 'normal' | 'everything',
      orderedPaidSteps: readonly PaidResearchStepPlan[],
      everything = false,
    ) {
      const paidMeta = { reachMode: 'research', researchDepth: 'S', [ASK_V3_META_KEY]: { mode: 'answer' } }
      useGraph.setState((state) => ({
        currentIdeaId: 'idea-exact',
        linkupKeyPresent: true,
        settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-live' },
        cards: [
          card('ask-1', 'askAi', 'Paid 1.', { agentic: true, meta: paidMeta }),
          card('ask-2', 'askAi', 'Paid 2.', { agentic: true, meta: paidMeta }),
        ],
        connections: [feed('w-12', 'ask-1', 'ask-2')],
      }))
      return runInlineChain('ask-2', {
        everything,
        approvedPaidPlan: {
          mode,
          ideaId: 'idea-exact',
          linkupKey: 'lk-live',
          orderedPaidSteps,
          steps: {
            'ask-1': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' },
            'ask-2': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' },
          },
        },
      })
    }

    it.each([
      { change: 'mode approved as everything, run as normal', mode: 'everything', steps: [FIRST, SECOND], everything: false },
      { change: 'mode approved as normal, run as everything', mode: 'normal', steps: [FIRST, SECOND], everything: true },
      { change: 'a step added since approval', mode: 'normal', steps: [FIRST], everything: false },
      { change: 'a step removed since approval', mode: 'normal', steps: [FIRST, SECOND, { ...SECOND, cardId: 'ask-3' }], everything: false },
      { change: 'step order', mode: 'normal', steps: [SECOND, FIRST], everything: false },
      { change: 'depth', mode: 'normal', steps: [FIRST, { ...SECOND, depth: 'XL' }], everything: false },
      { change: 'provider', mode: 'normal', steps: [FIRST, { ...SECOND, provider: 'codex' }], everything: false },
    ] as const)('rejects a different plan before step 1: $change', async ({ mode, steps, everything }) => {
      expect(await runWithApproval(mode, steps, everything)).toBe('plan-changed')
      expect(replies()).toHaveLength(0)
    })

    it.each([
      { mode: 'normal', everything: false },
      { mode: 'everything', everything: true },
    ] as const)('runs both steps when the $mode plan matches exactly', async ({ mode, everything }) => {
      expect(await runWithApproval(mode, [FIRST, SECOND], everything)).toBe('done')
      expect(replies()).toHaveLength(2)
    })
  })

  it('rejects reordered paid plans and pending resumable Research jobs before step 1, and preserves researchJob on empty streams', async () => {
    useGraph.setState((state) => ({
      currentIdeaId: 'idea-order',
      linkupKeyPresent: true,
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-live' },
      cards: [
        card('ask-1', 'askAi', 'Paid 1.', {
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S', [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
        card('ask-2', 'askAi', 'Paid 2.', {
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'M', [ASK_V3_META_KEY]: { mode: 'answer' } },
        }),
      ],
      connections: [feed('w-12', 'ask-1', 'ask-2')],
    }))
    const reordered = await runInlineChain('ask-2', {
      approvedPaidPlan: {
        mode: 'normal',
        ideaId: 'idea-order',
        linkupKey: 'lk-live',
        orderedPaidSteps: [
          { cardId: 'ask-2', depth: 'M', provider: 'openrouter' },
          { cardId: 'ask-1', depth: 'S', provider: 'openrouter' },
        ],
        steps: {
          'ask-1': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' },
          'ask-2': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'M' },
        },
      },
    })
    expect(reordered).toBe('plan-changed')
    expect(replies()).toHaveLength(0)

    useGraph.setState(({ cards }) => ({
      cards: cards.map((candidate) => (
        candidate.id === 'ask-2'
          ? {
              ...candidate,
              meta: {
                ...(candidate.meta ?? {}),
                researchJob: { id: 'job-pending', submittedAt: CREATED },
              },
            }
          : candidate
      )),
    }))
    const blockedByJob = await runInlineChain('ask-2', {
      approvedPaidPlan: {
        mode: 'normal',
        ideaId: 'idea-order',
        linkupKey: 'lk-live',
        orderedPaidSteps: [
          { cardId: 'ask-1', depth: 'S', provider: 'openrouter' },
          { cardId: 'ask-2', depth: 'M', provider: 'openrouter' },
        ],
        steps: {
          'ask-1': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' },
          'ask-2': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'M' },
        },
      },
    })
    expect(blockedByJob).toBe('plan-changed')
    expect(replies()).toHaveLength(0)

    useGraph.setState((state) => ({
      currentIdeaId: 'idea-rj',
      linkupKeyPresent: true,
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-live' },
      cards: [
        card('ask-r', 'askAi', 'Deep research.', {
          agentic: true,
          meta: {
            reachMode: 'research',
            researchDepth: 'M',
            [ASK_V3_META_KEY]: { mode: 'answer' },
          },
        }),
      ],
      connections: [],
    }))
    streamMock.mockImplementationOnce(async () => {
      useGraph.setState(({ cards }) => ({
        cards: cards.map((candidate) => (
          candidate.id === 'ask-r'
            ? {
                ...candidate,
                meta: {
                  ...(candidate.meta ?? {}),
                  researchJob: { id: 'job-live-123', submittedAt: CREATED },
                },
              }
            : candidate
        )),
      }))
      return ''
    })
    const emptyOutcome = await runInlineAnswer('ask-r', 'Deep research.', 'openai/gpt-5')
    expect(emptyOutcome).toBe('failed')
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-r'))?.id).toBe('job-live-123')

    seedEagerLight('answer')
    useGraph.setState({ currentIdeaId: 'idea-alpha' })
    script.duringSummary = () => {
      useGraph.setState({ currentIdeaId: 'idea-beta', compactionSummaries: [] })
    }
    expect(await runInlineAnswer('ask', 'Pick the launch day.', 'openai/gpt-5')).toBe('plan-changed')
    expect(useGraph.getState().currentIdeaId).toBe('idea-beta')
    expect(useGraph.getState().compactionSummaries ?? []).toHaveLength(0)
  })

  it('skips removed Debate speakers so a reassigned Note is never sent to the removed speaker model', async () => {
    useGraph.setState({
      cards: [
        card('ask', 'askAi', '', {
          meta: {
            [ASK_V3_META_KEY]: {
              mode: 'debate',
              debateParticipants: [
                { id: 'seat-a', noteId: 'note-a', model: 'openai/gpt-5', auto: false },
                { id: 'seat-b', noteId: 'note-b', model: 'removed/model-b', auto: false },
                { id: 'seat-c', model: 'google/gemini-2.5-pro', auto: false },
              ],
              debateMessages: [],
            },
          },
        }),
        card('note-a', 'note', 'BRIEF-A: alpha.', { title: 'Lead A' }),
        card('note-b', 'note', 'SECRET-BRIEF-B: do not send to removed model.', { title: 'Lead B' }),
      ],
      connections: [
        feed('w-a', 'note-a', 'ask'),
        feed('w-b', 'note-b', 'ask'),
      ],
    })

    let firstTurn = true
    streamMock.mockImplementation(async (instruction, options) => {
      calls.push({ kind: 'reply', instruction, model: options.model })
      if (firstTurn) {
        firstTurn = false
        useGraph.getState().updateAskV3State('ask', (current) => ({
          ...current,
          standaloneParticipants: [
            { id: 'seat-a', noteId: 'note-a', model: 'openai/gpt-5', auto: false },
            { id: 'seat-c', noteId: 'note-b', model: 'google/gemini-2.5-pro', auto: false },
          ],
        }))
      }
      options.onChunk('Turn reply.')
      return 'Turn reply.'
    })

    await runRound('ask', { userMessage: 'Debate.' })
    expect(replies().some((call) => call.model === 'removed/model-b')).toBe(false)
    expect(replies().some((call) => call.model === 'google/gemini-2.5-pro' && call.instruction.includes('SECRET-BRIEF-B'))).toBe(true)
  })

  it('stops batched summary compaction immediately if Answer gains an AI wire after summary 1', async () => {
    useGraph.setState(({ settings }) => ({
      settings: { ...settings, compactionMode: 'eager' },
      cards: [
        askCard('answer'),
        card('h1', 'note', 'FIRST-WEAK-NOTE: safe.', { title: 'Weak 1' }),
        card('h2', 'note', 'SECOND-PRIVATE-NOTE: must not compact after Debate switch.', { title: 'Weak 2' }),
      ],
      connections: [
        feed('w-h1', 'h1', 'ask', { strength: 'weak' }),
        feed('w-h2', 'h2', 'ask', { strength: 'weak' }),
      ],
    }))

    script.duringSummary = () => {
      useGraph.getState().setConnectionAsAi('w-h2', 'anthropic/claude-sonnet-4')
    }

    expect(await runInlineAnswer('ask', 'Pick the launch day.', 'openai/gpt-5')).toBe('plan-changed')
    expect(summaries()).toHaveLength(1)
    expect(summaries().some((call) => call.instruction.includes('SECOND-PRIVATE-NOTE'))).toBe(false)
    expect(replies()).toHaveLength(0)
  })

  it('re-evaluates live Debate seats between Group digests so Group 2 never compacts after a member is seated', async () => {
    useGraph.setState({
      cards: [
        askCard('debate'),
        card('g1', 'group', '', { title: 'Group 1' }),
        card('g1-m', 'note', 'GROUP-1-MEMBER', { title: 'G1M', groupId: 'g1' }),
        card('g2', 'group', '', { title: 'Group 2' }),
        card('g2-priv', 'note', 'GROUP-2-SEATED-SECRET', { title: 'G2 Secret', groupId: 'g2' }),
        card('growth', 'note', 'GROWTH-SEAT', { title: 'Growth lead' }),
      ],
      connections: [
        feed('w-g1', 'g1', 'ask', { meta: { groupMode: 'compress' } }),
        feed('w-g2', 'g2', 'ask', { meta: { groupMode: 'compress' } }),
        feed('w-growth', 'growth', 'ask'),
        feed('w-g2-priv', 'g2-priv', 'ask'),
      ],
    })

    let compactedFirst = false
    streamMock.mockImplementation(async (instruction, options) => {
      const kind = classify(instruction)
      calls.push({ kind, instruction, model: options.model })
      if (kind === 'digest' && !compactedFirst) {
        compactedFirst = true
        useGraph.getState().setConnectionAsAi('w-g2-priv', 'anthropic/claude-sonnet-4')
        options.onChunk(FRESH_DIGEST)
        return FRESH_DIGEST
      }
      options.onChunk('Reply.')
      return 'Reply.'
    })

    await runRound('ask', { userMessage: 'Debate.' })
    expect(digests()).toHaveLength(1)
    expect(digests().some((call) => call.instruction.includes('GROUP-2-SEATED-SECRET'))).toBe(false)
  })

  it('compacts an AI\'s own Group with a Card that also feeds another AI, and sends that summary to its AI alone', async () => {
    useGraph.setState({
      cards: [
        askCard('chat'),
        card('crew', 'group', '', { title: 'Launch crew' }),
        card('fact', 'note', 'CREW-FACT', { title: 'Fact', groupId: 'crew' }),
        card('proof', 'note', 'PROOF-BODY', { title: 'Proof title', groupId: 'crew' }),
        card('growth', 'note', 'GROWTH-SEAT', { title: 'Growth lead' }),
        card('finance', 'note', 'FINANCE-SEAT', { title: 'Finance lead' }),
      ],
      connections: [
        feed('w-crew', 'crew', 'ask', { meta: { groupMode: 'compress' } }),
        feed('w-growth', 'growth', 'ask'),
        feed('w-finance', 'finance', 'ask'),
        feed('w-proof', 'proof', 'growth'),
        feed('w-proof-fact', 'proof', 'fact'),
      ],
    })
    useGraph.getState().setConnectionAsAi('w-crew', 'anthropic/claude-sonnet-4')
    useGraph.getState().setConnectionAsAi('w-growth', 'openai/gpt-5')
    useGraph.getState().setConnectionAsAi('w-finance', 'google/gemini-2.5-pro')

    await runRound('ask', { userMessage: 'Debate.' })
    expect(digests()).toHaveLength(1)
    expect(digests()[0]!.instruction).toContain('PROOF-BODY')
    const reply = (model: string) => replies().filter((call) => call.model === model).map((call) => call.instruction).join('\n')
    const crew = reply('anthropic/claude-sonnet-4')
    const growth = reply('openai/gpt-5')
    const finance = reply('google/gemini-2.5-pro')
    expect(crew).toContain(FRESH_DIGEST)
    expect(growth).toContain('PROOF-BODY')
    expect(finance).toContain('FINANCE-SEAT')
    expect(growth).not.toContain(FRESH_DIGEST)
    expect(finance).not.toContain(FRESH_DIGEST)
    expect(finance).not.toMatch(/PROOF-BODY|Proof title/)
  })

  for (const feedsGrowth of [true, false]) {
    it(`sends an AI its Compacted Group in Full when an earlier chat in it names another AI${feedsGrowth ? ' and feeds that AI' : ''}`, async () => {
      useGraph.setState({
        cards: [
          askCard('chat'),
          card('crew', 'group', '', { title: 'Launch crew' }),
          card('fact', 'note', 'CREW-FACT', { title: 'Fact', groupId: 'crew' }),
          card('earlier', 'askAi', 'Earlier question', { title: 'Earlier chat', groupId: 'crew', meta: { [ASK_V3_META_KEY]: {
            mode: 'debate', debateParticipants: PARTICIPANTS, debateMessages: [
              { id: 'm1', role: 'user', text: 'Which day?', createdAt: CREATED },
              { id: 'm2', role: 'speaker', participantId: 'seat-growth', noteId: 'growth', noteTitle: 'Growth lead', model: 'openai/gpt-5', text: 'EARLIER-REPLY', source: 'provider', createdAt: CREATED },
            ],
          } } }),
          card('growth', 'note', 'GROWTH-SEAT', { title: 'Growth lead' }),
        ],
        connections: [
          feed('w-crew', 'crew', 'ask', { meta: { groupMode: 'compress' } }),
          feed('w-growth', 'growth', 'ask'),
          ...(feedsGrowth ? [feed('w-earlier', 'earlier', 'growth')] : []),
        ],
      })
      useGraph.getState().setConnectionAsAi('w-crew', 'anthropic/claude-sonnet-4')
      useGraph.getState().setConnectionAsAi('w-growth', 'openai/gpt-5')

      expect(await runRound('ask', { userMessage: 'Debate.' })).toBe('done')
      expect(digests()).toHaveLength(0)
      const reply = (model: string) => replies().filter((call) => call.model === model).map((call) => call.instruction).join('\n')
      const crew = reply('anthropic/claude-sonnet-4')
      const brief = crew.slice(0, crew.indexOf('## CONVERSATION'))
      expect(brief).toContain('CREW-FACT')
      expect(brief).toContain('EARLIER-REPLY')
      expect(brief).not.toContain('Growth lead')
      expect(reply('openai/gpt-5').includes('EARLIER-REPLY')).toBe(feedsGrowth)
    })
  }

  it('marks an inline Answer stale when adding a direct Avoid connection to an indirectly reachable Note', async () => {
    useGraph.setState({
      cards: [
        card('n', 'note', 'Indirect note content.', { title: 'Indirect N' }),
        card('m', 'note', 'Middle note content.', { title: 'Middle M' }),
        card('ask', 'askAi', 'Summarise.', { model: 'openai/gpt-5', meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
      ],
      connections: [
        feed('w-nm', 'n', 'm'),
        feed('w-ma', 'm', 'ask'),
      ],
    })

    expect(await runInlineAnswer('ask', 'Summarise.', 'openai/gpt-5')).toBe('done')
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('fresh')

    useGraph.setState(({ connections }) => ({
      connections: [...connections, feed('w-avoid', 'n', 'ask', { polarity: 'pushesAgainst' })],
    }))
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('source-changed')
  })

  it('cascades staleness through A -> Result -> B -> C when awaiting A inline refresh', async () => {
    let startedA!: () => void
    const enteredA = new Promise<void>((resolve) => { startedA = resolve })
    let releaseA!: () => void
    streamMock.mockImplementationOnce(async (instruction, options) => {
      calls.push({ kind: 'reply', instruction, model: options.model })
      options.onChunk('FRESH-INLINE-A')
      startedA()
      await new Promise<void>((resolve) => { releaseA = resolve })
      return 'FRESH-INLINE-A'
    })

    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'Alpha', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('res-a', 'result', ''),
        card('ask-b', 'askAi', 'Beta', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('res-b', 'result', ''),
        card('ask-c', 'askAi', 'Gamma', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
      ],
      connections: [
        feed('w-ar', 'ask-a', 'res-a'),
        feed('w-rb', 'res-a', 'ask-b'),
        feed('w-br', 'ask-b', 'res-b'),
        feed('w-rc', 'res-b', 'ask-c'),
      ],
      outputs: [
        {
          id: 'out-a',
          resultCardId: 'res-a',
          chosenVersionId: 'old-a',
          versions: [{ id: 'old-a', number: 1, text: 'OLD-A', fromRunId: 'r-a', createdAt: '2025-01-01T00:00:00.000Z' }],
        },
        {
          id: 'out-b',
          resultCardId: 'res-b',
          chosenVersionId: 'old-b',
          versions: [{ id: 'old-b', number: 1, text: 'STALE-B', fromRunId: 'r-b', createdAt: '2025-01-01T00:00:00.000Z' }],
        },
      ],
    })

    const refreshA = runInlineAnswer('ask-a', 'Alpha', 'openai/gpt-5')
    await enteredA
    const chainC = runInlineChain('ask-c')
    releaseA()
    expect(await refreshA).toBe('done')
    expect(await chainC).toBe('done')

    const bCall = replies().find((call) => call.instruction.includes('Beta'))
    const cCall = replies().find((call) => call.instruction.includes('Gamma'))
    expect(bCall?.instruction).toContain('FRESH-INLINE-A')
    expect(cCall?.instruction).not.toContain('STALE-B')
  })

  it('does not pair a newer v2 question onto a selected blank-prompt v1 answer in Group compaction', async () => {
    useGraph.setState({
      cards: [
        card('grp', 'group', '', { title: 'Strategy group' }),
        card('ask-blank', 'askAi', 'V2-NEW-QUESTION', {
          groupId: 'grp',
          meta: {
            [ASK_V3_META_KEY]: {
              mode: 'answer',
              chosenAnswerVersionId: 'ans-1',
              answerVersions: [
                { id: 'ans-1', number: 1, prompt: '', text: 'V1-BLANK-PROMPT-ANSWER', model: 'openai/gpt-5', createdAt: CREATED },
                { id: 'ans-2', number: 2, prompt: 'V2-NEW-QUESTION', text: 'V2-ANSWER', model: 'openai/gpt-5', createdAt: CREATED },
              ],
            },
          },
        }),
      ],
      connections: [],
    })

    await runGroupCompression('grp')
    expect(digests()).toHaveLength(1)
    expect(digests()[0]!.instruction).toContain('V1-BLANK-PROMPT-ANSWER')
    expect(digests()[0]!.instruction).not.toContain('V2-NEW-QUESTION')
  })

  it('shortens the other Cards once when one of them changed meanwhile', async () => {
    seedEagerLight('answer')
    const weak = ['second', 'third']
    useGraph.setState(({ cards, connections }) => ({
      cards: [...cards, ...weak.map((id) => card(id, 'note', `${id}-BEFORE`, { title: id }))],
      connections: [...connections, ...weak.map((id) => feed(`w-${id}`, id, 'ask', { strength: 'weak' }))],
    }))
    script.duringSummary = () => useGraph.setState(({ cards }) => ({
      cards: cards.map((item) => item.id === 'second' ? { ...item, blocks: [{ id: 'new', text: 'second-AFTER' }] } : item),
    }))
    await run('answer')
    const shortened = summaries().map(({ instruction }) => /HUNCH-FULL|second-\w+|third-\w+/.exec(instruction)?.[0])
    expect(shortened).toEqual(['HUNCH-FULL', 'third-BEFORE', 'second-AFTER'])
    expect(replies()).toHaveLength(1)
    expect(turnErrors('answer').filter(Boolean)).toEqual([])
  })

  it('sends nothing and says why when a shortening breaks off after another Card changed', async () => {
    seedEagerLight('answer')
    useGraph.setState(({ cards, connections }) => ({
      cards: [...cards, ...['second', 'third'].map((id) => card(id, 'note', `${id}-BEFORE`, { title: id }))],
      connections: [...connections, ...['second', 'third'].map((id) => feed(`w-${id}`, id, 'ask', { strength: 'weak' }))],
    }))
    script.duringSummary = () => {
      useGraph.setState(({ cards }) => ({
        cards: cards.map((item) => item.id === 'second' ? { ...item, blocks: [{ id: 'new', text: 'second-AFTER' }] } : item),
      }))
      script.duringSummary = () => { script.summary = 'cut-off' }
    }
    await run('answer')
    const shortened = summaries().map(({ instruction }) => /HUNCH-FULL|second-\w+|third-\w+/.exec(instruction)?.[0])
    expect(shortened).toEqual(['HUNCH-FULL', 'third-BEFORE'])
    expect(replies()).toEqual([])
    expect(turnErrors('answer')).toEqual([
      `Could not compact the connected cards, so nothing was sent. ${words.errAnswerCutOff}`,
    ])
    expect(JSON.stringify(useGraph.getState().compactionSummaries)).not.toContain('HALF-SUMMARY')
  })

  it.each(['answer', 'chat', 'debate'] as const)('makes a new Group summary when the Group changed while another Card was shortened: %s', async (mode) => {
    seedCompactedGroup(mode)
    useGraph.setState(({ settings, cards, connections }) => ({
      settings: { ...settings, compactionMode: 'eager' },
      cards: [card('hunch', 'note', HUNCH_FULL, { title: 'Weak hunch' }), ...cards],
      connections: [
        feed('w-hunch', 'hunch', 'ask', { strength: 'weak' }),
        ...connections.map((item) => item.id === 'w-crew' ? { ...item, strength: 'weak' as const } : item),
      ],
    }))
    script.digestText = 'OLD-SUMMARY'
    let callsBefore = 0
    script.duringSummary = () => {
      callsBefore = calls.length
      script.digestText = 'NEW-SUMMARY'
      useGraph.setState(({ cards }) => ({ cards: cards.map((item) => item.id === 'crew-b' ? { ...item, groupId: undefined } : item) }))
    }
    await run(mode)
    expect(calls[callsBefore - 1]!.instruction).toContain(HUNCH_FULL)
    expect(calls.slice(callsBefore).filter(({ instruction }) => /OLD-SUMMARY|CREW-MEMBER-B/.test(instruction))).toEqual([])
    expect(digests()).toHaveLength(2)
    expect(summaries().filter(({ instruction }) => instruction.includes(HUNCH_FULL))).toHaveLength(1)
    expect(replies().length).toBeGreaterThan(0)
    expect(turnErrors(mode).filter(Boolean)).toEqual([])
  })

  it('skips compacting a weak Note seated during a Debate summary batch without leaking its body', async () => {
    useGraph.setState(({ settings }) => ({
      settings: { ...settings, compactionMode: 'eager' },
      cards: [
        askCard('debate'),
        card('growth', 'note', 'GROWTH-SEAT', { title: 'Growth lead' }),
        card('w1', 'note', 'WEAK-SHARED-1', { title: 'Weak 1' }),
        card('w2', 'note', 'WEAK-NEWLY-PRIVATE-2', { title: 'Weak 2' }),
      ],
      connections: [
        feed('w-growth', 'growth', 'ask'),
        feed('w-1', 'w1', 'ask', { strength: 'weak' }),
        feed('w-2', 'w2', 'ask', { strength: 'weak' }),
      ],
    }))

    script.duringSummary = () => {
      useGraph.getState().setConnectionAsAi('w-2', 'anthropic/claude-sonnet-4')
    }

    await runRound('ask', { userMessage: 'Debate.' })
    expect(summaries().some((call) => call.instruction.includes('WEAK-NEWLY-PRIVATE-2'))).toBe(false)
    const soloReply = replies().find((call) => call.model === 'google/gemini-2.5-pro')
    expect(soloReply?.instruction).not.toContain('WEAK-NEWLY-PRIVATE-2')
  })

  it('re-runs a concurrent B that compiled against stale A before executing C', async () => {
    let startedA!: () => void
    const enteredA = new Promise<void>((resolve) => { startedA = resolve })
    let releaseA!: () => void
    let startedB!: () => void
    const enteredB = new Promise<void>((resolve) => { startedB = resolve })
    let releaseB!: () => void
    let bRuns = 0

    streamMock.mockImplementation(async (instruction, options) => {
      calls.push({ kind: 'reply', instruction, model: options.model })
      if (instruction.includes('Alpha')) {
        options.onChunk('FRESH-A')
        startedA()
        await new Promise<void>((resolve) => { releaseA = resolve })
        return 'FRESH-A'
      }
      if (instruction.includes('Beta')) {
        bRuns += 1
        if (bRuns === 1) {
          options.onChunk('STALE-CONCURRENT-B')
          startedB()
          await new Promise<void>((resolve) => { releaseB = resolve })
          return 'STALE-CONCURRENT-B'
        }
        options.onChunk('FRESH-B-OVER-A')
        return 'FRESH-B-OVER-A'
      }
      options.onChunk('FINAL-C')
      return 'FINAL-C'
    })

    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'Alpha', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('res-a', 'result', ''),
        card('ask-b', 'askAi', 'Beta', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
        card('ask-c', 'askAi', 'Gamma', { meta: { [ASK_V3_META_KEY]: { mode: 'answer' } } }),
      ],
      connections: [
        feed('w-ar', 'ask-a', 'res-a'),
        feed('w-rb', 'res-a', 'ask-b'),
        feed('w-bc', 'ask-b', 'ask-c'),
      ],
      outputs: [{
        id: 'out-a',
        resultCardId: 'res-a',
        chosenVersionId: 'old-a',
        versions: [{ id: 'old-a', number: 1, text: 'OLD-A', fromRunId: 'r-a', createdAt: '2025-01-01T00:00:00.000Z' }],
      }],
    })

    const runA = runInlineAnswer('ask-a', 'Alpha', 'openai/gpt-5')
    await enteredA
    const runB = runInlineAnswer('ask-b', 'Beta', 'openai/gpt-5')
    await enteredB
    const runC = runInlineChain('ask-c')
    releaseA()
    releaseB()
    await Promise.all([runA, runB])
    expect(await runC).toBe('done')

    const cCall = replies().find((call) => call.instruction.includes('Gamma'))
    expect(cCall?.instruction).toContain('FRESH-B-OVER-A')
    expect(cCall?.instruction).not.toContain('STALE-CONCURRENT-B')
  })
})

describe('unified room', () => {
  it('round trips all three legacy histories and the selected thread', () => {
    const migrated = readAskV3State({ askV3: {
      mode: 'chat', debateParticipants: PARTICIPANTS,
      answerVersions: [{ id: 'a', number: 1, prompt: 'Task', text: 'Answer', accepted: true, model: 'a', createdAt: CREATED }],
      chatMessages: [{ role: 'user', id: 'b', text: 'Chat', createdAt: CREATED }],
      debateMessages: [{ role: 'speaker', id: 'c', noteId: 'growth', text: 'Discussion', createdAt: CREATED }],
    } })
    const saved = writeAskV3Meta(undefined, migrated)
    expect(saved.askV3).not.toHaveProperty('mode')
    const state = readAskV3State(JSON.parse(JSON.stringify(saved)))
    expect(state.versions.map((v) => v.messages.map((m) => m.text))).toEqual([['Task', 'Answer'], ['Chat'], ['Discussion']])
    expect(state.versions[0]?.accepted).toBe(true)
    expect(state.activeVersionId).toBe(state.versions[1]?.id)
    expect(state.standaloneParticipants).toEqual(PARTICIPANTS)
  })

  it('changes only the AI you add, switch or remove, and undoes Avoid', () => {
    seedCompactedGroup('answer')
    const store = useGraph.getState()
    const models = () => roomParticipants(useGraph.getState(), askCard('answer'), askState(), 'default').map((p) => p.model)
    expect(models()).toEqual(['default'])
    store.setConnectionAsAi('w-crew', 'first')
    expect(models()).toEqual(['first', 'default'])
    store.setConnectionAsAi('w-facts', 'second')
    store.setConnectionAiModel('w-crew', 'third')
    expect(models()).toEqual(['second', 'third', 'default'])
    store.setConnectionRole('w-facts', { kind: 'avoid' })
    expect(models()).toEqual(['third', 'default'])
    store.undo()
    expect(models()).toEqual(['second', 'third', 'default'])
    store.clearConnectionAsAi('w-crew')
    expect(models()).toEqual(['second', 'default'])
    store.removeAskParticipant('ask', 'default')
    expect(models()).toEqual(['second'])
  })

  it('compacts a wired Group for its owner alone', async () => {
    seedCompactedGroup('answer')
    useGraph.getState().setConnectionAsAi('w-crew', 'crew/model')
    await runRound('ask')
    expect(digests()).toHaveLength(1)
    expect(replies()[0]?.instruction).toContain(FRESH_DIGEST)
    expect(replies()[1]?.instruction).not.toContain(FRESH_DIGEST)
    for (const reply of replies()) expect(reply.instruction).not.toContain('CREW-MEMBER')
  })

  it('never pays to shorten a Card that belongs to another AI', async () => {
    seedCompactedGroup('answer')
    useGraph.setState((state) => ({ connections: [...state.connections, feed('w-safari', 'crew-b', 'ask')] }))
    useGraph.getState().setConnectionAsAi('w-crew', 'crew/model')
    useGraph.getState().setConnectionAsAi('w-safari', 'safari/model')
    await runRound('ask')
    expect(replies().map((reply) => reply.model)).toEqual(expect.arrayContaining(['crew/model', 'safari/model']))
    for (const call of calls) {
      expect(call.instruction.includes('CREW-MEMBER-B'), `${call.kind} for ${call.model}`).toBe(call.model === 'safari/model')
    }
    expect(replies().find((reply) => reply.model === 'crew/model')?.instruction).toContain('CREW-MEMBER-A')
  })

  it('runs the chosen face alone and drains two complete rounds in connection order', async () => {
    useGraph.setState({
      cards: [askCard('answer'), card('seat', 'note', 'Private brief'), card('parent', 'note', 'Exclusive ancestor')],
      connections: [feed('up', 'parent', 'seat'), feed('wire', 'seat', 'ask', { meta: { aiParticipant: { model: 'wired/model' } } })],
    })
    await runInlineDebate('ask', { participantId: 'wire:wire' })
    expect(replies().map((c) => c.model)).toEqual(['wired/model'])
    const running = runRound('ask')
    void runRound('ask')
    expect(queuedRounds('ask')).toBe(2)
    await running
    expect(queuedRounds('ask')).toBe(0)
    expect(replies().map((c) => c.model)).toEqual(['wired/model', 'wired/model', 'default/model', 'wired/model', 'default/model'])
    for (const reply of replies()) {
      expect(reply.instruction.includes('Private brief')).toBe(reply.model === 'wired/model')
      expect(reply.instruction.includes('Exclusive ancestor')).toBe(reply.model === 'wired/model')
    }
  })

  it('caps the queue at five and cancels the remaining speakers on Stop', async () => {
    useGraph.setState({ cards: [askCard('debate')] })
    streamMock.mockImplementationOnce(async () => {
      cancelAskV3Run('ask')
      return ''
    })
    const running = runRound('ask')
    for (let i = 0; i < 8; i++) void runRound('ask')
    expect(queuedRounds('ask')).toBe(5)
    expect(await running).toBe('canceled')
    expect(streamMock).toHaveBeenCalledTimes(1)
    expect(queuedRounds('ask')).toBe(0)
  })

  it('removes a follow-up thread from automatic replay and preserves it on rerun', async () => {
    useGraph.setState({ cards: [askCard('answer'), card('next', 'askAi', 'Next')], connections: [feed('next', 'ask', 'next')] })
    await runInlineAnswer('ask', 'Original', 'first')
    await runInlineChat('ask', 'Explain', 'second')
    expect(planChainRun(useGraph.getState().snapshot(), 'next').steps.map((s) => s.cardId)).toEqual(['next'])
    await runInlineAnswer('ask', 'Original', 'third')
    expect(askState().versions.map((v) => v.messages.map((m) => m.text))).toEqual([
      ['Original', 'Synthetic reply 1.', 'Explain', 'Synthetic reply 2.'],
      ['Original', 'Synthetic reply 3.'],
    ])
  })

  it('assigns distinct vendor models as wired cards join as AI participants', () => {
    const ask = { ...askCard('answer'), model: 'anthropic/claude-sonnet-4' }
    useGraph.setState({
      cards: [ask, card('n1', 'note', 'One'), card('n2', 'note', 'Two'), card('n3', 'note', 'Three')],
      connections: [feed('w1', 'n1', 'ask'), feed('w2', 'n2', 'ask'), feed('w3', 'n3', 'ask')],
    })
    const opts = {
      primaryModel: 'anthropic/claude-sonnet-4',
      pinnedModels: ['anthropic/claude-sonnet-4', 'openai/gpt-5', 'google/gemini-2.5-pro'],
      savedModels: ['anthropic/claude-sonnet-4', 'openai/gpt-5', 'google/gemini-2.5-pro'],
      provider: 'openrouter',
    }
    const first = nextAiModelForRoom(useGraph.getState(), ask, opts)
    expect(first).toBe('openai/gpt-5')
    useGraph.getState().setConnectionAsAi('w1', first)
    const second = nextAiModelForRoom(useGraph.getState(), ask, opts)
    expect(second).toBe('google/gemini-2.5-pro')
    useGraph.getState().setConnectionAsAi('w2', second)
    useGraph.getState().removeAskParticipant('ask', 'default')
    const now = useGraph.getState().graph().cardById('ask')!
    expect(nextAiModelForRoom(useGraph.getState(), now, opts)).toBe('anthropic/claude-sonnet-4')
  })

  it('derives untitled AI note labels consistently from the first body line or top-to-bottom defaults and follows parent card color', () => {
    const titled = card('c1', 'note', 'Ignored body', { title: 'Growth lead', headerColor: '#f1666d', position: { x: 0, y: 0 } })
    const bodyOnly = card('c2', 'note', 'Ship desktop Friday morning behind a tripwire', { position: { x: 0, y: 100 } })
    const shortBody = card('c3', 'note', 'aaa', { position: { x: 0, y: 200 } })
    const emptyTop = card('c4', 'note', '   ', { position: { x: 0, y: 120 } })
    const emptyBottom = card('c5', 'note', '', { position: { x: 0, y: 420 } })
    const emptyGroup = card('c6', 'group', '', { position: { x: 0, y: 500 } })
    const peers = [titled, emptyBottom, emptyTop, emptyGroup]

    expect(aiCardDisplayName(titled, peers)).toBe('Growth lead')
    expect(aiCardDisplayName(bodyOnly, peers)).toBe('Ship desktop Friday morning behind a…')
    expect(aiCardDisplayName(card('c7', 'note', '# Youre a horse\nAnswer slowly'), peers)).toBe('Youre a horse')
    expect(aiCardDisplayName(shortBody, peers)).toBe('aaa')
    expect(aiCardDisplayName(emptyTop, peers)).toBe('Note 1')
    expect(aiCardDisplayName(emptyBottom, peers)).toBe('Note 2')
    expect(aiCardDisplayName(emptyTop, [titled, emptyTop])).toBe('Note')
    expect(aiCardDisplayName(emptyGroup, peers)).toBe('Group')

    expect(cardIdentityColor(titled)).toBe('#f1666d')
    expect(cardIdentityColor(bodyOnly)).toBe('var(--e-ink)')
    expect(seatColors([
      { id: 'w1', noteId: 'c1', model: 'openai/gpt-5' }, { id: 'w2', noteId: 'c2', model: 'openai/gpt-5' },
    ], id => id === 'c1' ? titled : bodyOnly)).toEqual(['#f1666d', 'var(--e-ink)'])
  })

  it('gives every AI in a chat its own colour', () => {
    const seat = (id: string, provider: DebateParticipant['provider'], model = 'default') => ({ id, provider, model })
    const team = seatColors([seat('a', 'antigravity'), seat('b', 'claude-code'), seat('c', 'codex')], () => undefined)
    expect(new Set(team).size).toBe(3)
    const other = seatColors([seat('b', 'claude-code'), seat('c', 'codex'), seat('a', 'antigravity')], () => undefined)
    expect(other).toEqual([team[1], team[2], team[0]])
    const card = { id: 'k', kind: 'note', headerColor: team[1] } as unknown as Card
    const crowded = seatColors([
      seat('b1', 'claude-code'), seat('b2', 'claude-code', 'opus'), { id: 'w', noteId: 'k', model: 'x/y' },
      seat('o', 'openrouter', 'anthropic/claude-sonnet-5'), seat('p', 'openrouter', 'openai/gpt-5'),
    ], () => card)
    expect(new Set(crowded).size).toBe(crowded.length)
    const plain = seatColors(['a', 'b', 'c'].map(id => ({ id, noteId: id, model: 'x/y' })), id => ({ id, kind: 'note' }) as unknown as Card)
    expect(plain[0]).toBe('var(--e-ink)')
    expect(new Set(plain).size).toBe(3)

    const bare = (id: string) => ({ id, kind: 'note' }) as unknown as Card
    const people = ['a', 'b', 'c'].map(id => ({ id: 'wire-' + id, noteId: id, provider: 'codex' as const, model: 'default' }))
    const before = seatColors(people, bare)
    const versions = [{ messages: people.map((p, i) => ({
      id: 'm' + i, role: 'speaker' as const, text: '', createdAt: '', noteId: p.noteId, provider: p.provider, noteColor: before[i] })) }]
    expect(seatColors([{ id: 'wire-d', noteId: 'd', provider: 'codex', model: 'default' }, people[2], people[1]], bare, versions).slice(1))
      .toEqual([before[2], before[1]])
    expect(before).not.toContain(seatColors([{ id: 'wire-d', noteId: 'd', provider: 'codex', model: 'default' }, people[1]], bare, versions)[0])
    expect(seatColors([people[1]], id => ({ ...bare(id), headerColor: 'teal' }), versions)).toEqual(['teal'])
  })

  it('exports the kept version downstream even while browsing another version tab', () => {
    const askWithVersions: Card = {
      ...askCard('answer'),
      meta: {
        [ASK_V3_META_KEY]: {
          activeVersionId: 'v2',
          standaloneParticipants: [],
          versions: [
            {
              id: 'v1',
              number: 1,
              accepted: true,
              createdAt: CREATED,
              messages: [
                { id: 'u1', role: 'user', text: 'Ship Friday?', createdAt: CREATED },
                { id: 'a1', role: 'assistant', text: 'Ship desktop Friday.', model: 'openai/gpt-5', createdAt: CREATED },
                { id: 'u1b', role: 'user', text: 'What about Safari?', createdAt: CREATED },
                { id: 'a1b', role: 'assistant', text: 'Gate mobile Safari until Monday.', model: 'openai/gpt-5', createdAt: CREATED },
              ],
            },
            {
              id: 'v2',
              number: 2,
              createdAt: CREATED,
              messages: [
                { id: 'u2', role: 'user', text: 'Wait until Monday?', createdAt: CREATED },
                { id: 'a2', role: 'assistant', text: 'Hold everything until Monday.', model: 'openai/gpt-5', createdAt: CREATED },
              ],
            },
          ],
        },
      },
    }
    const board = { cards: [askWithVersions], connections: [], outputs: [] }
    expect(askInlineOutputText(board, askWithVersions)).toContain('Ship desktop Friday.')
    expect(askInlineOutputText(board, askWithVersions)).toContain('Gate mobile Safari until Monday.')
    expect(askInlineOutputText(board, askWithVersions)).not.toContain('Hold everything until Monday.')
    const keptFp = askOutputPayloadForFingerprint(board, askWithVersions)
    expect(JSON.stringify(keptFp)).toContain('Ship desktop Friday.')

    const unkept: Card = {
      ...askWithVersions,
      meta: {
        [ASK_V3_META_KEY]: {
          ...(askWithVersions.meta![ASK_V3_META_KEY] as Record<string, unknown>),
          versions: (askWithVersions.meta![ASK_V3_META_KEY] as { versions: Array<Record<string, unknown>> }).versions.map(
            (v) => ({ ...v, accepted: false }),
          ),
        },
      },
    }
    expect(askInlineOutputText({ cards: [unkept], connections: [], outputs: [] }, unkept)).toBe('Hold everything until Monday.')
  })
})

describe('per-speaker admission', () => {
  it('does not simulate output when OpenRouter is unconfigured', async () => {
    useGraph.setState(({ settings }) => ({ cards: [askCard('answer')], settings: { ...settings, apiKey: '' } }))
    const onSetup = vi.fn()
    expect(await runInlineAnswer('ask', 'Try', 'openai/gpt-5', { onSetup })).toBe('failed')
    expect(onSetup).toHaveBeenCalledWith('openrouter', 'errNoKey')
    expect(replies()).toHaveLength(0)
  })

  it('keeps OpenRouter stateless and suppresses Eido web tools for an entire mixed room', async () => {
    useGraph.setState(({ settings }) => ({
      settings: { ...settings, linkupKey: 'fake-linkup' }, linkupKeyPresent: true,
      cards: [
        card('ask', 'askAi', '', { agentic: true, meta: { reachMode: 'research' } }),
        card('brief', 'note', 'PRIVATE-ONLY'),
        card('facts', 'note', 'SHARED-FOR-BOTH'),
      ],
      connections: [
        feed('private', 'brief', 'ask', { meta: { aiParticipant: { model: 'opus', provider: 'claude-code' } } }),
        feed('facts', 'facts', 'ask'),
      ],
    }))
    expect(await runInlineDebate('ask', { userMessage: '@all Question one' })).toBe('done')
    expect(await runInlineDebate('ask', { userMessage: '@all Question two' })).toBe('done')
    const [first, third] = streamMock.mock.calls.filter(([, opts]) => opts.provider === 'claude-code')
    const [second, fourth] = streamMock.mock.calls.filter(([, opts]) => opts.provider === 'openrouter')
    expect(first[1]).toMatchObject({ provider: 'claude-code', model: 'opus' })
    expect(first[0]).toContain('PRIVATE-ONLY')
    expect(second[1].provider).toBe('openrouter')
    expect(second[0]).not.toContain('PRIVATE-ONLY')
    expect(third[1].conversation?.checkpoint).toBeTruthy()
    expect(third[0]).not.toMatch(/SHARED-FOR-BOTH|Question one|PRIVATE-ONLY/)
    expect(fourth[1].conversation).toBeUndefined()
    expect(fourth[0]).toContain('Question one')
    expect(fourth[0]).toContain('Question two')
    expect(fourth[0]).toContain('SHARED-FOR-BOTH')
    for (const [, options] of streamMock.mock.calls) {
      expect(options.eidoTools).toBeUndefined()
      expect(options.agentic).toBeUndefined()
    }
  })

  it('resolves the live default model and effort when its seat begins after another speaker', async () => {
    useGraph.setState({
      cards: [askCard('answer'), card('seat', 'note', 'Private brief')],
      connections: [feed('wire', 'seat', 'ask', { meta: { aiParticipant: { model: 'wire/model' } } })],
    })
    streamMock.mockImplementationOnce(async (_instruction, options) => {
      useGraph.setState(({ settings }) => ({
        settings: { ...settings, model: 'openai/gpt-5', reasoningEffort: 'high' },
      }))
      options.onChunk('First answer')
      return 'First answer'
    })
    expect(await runRound('ask')).toBe('done')
    expect(streamMock.mock.calls[0][1].model).toBe('wire/model')
    expect(streamMock.mock.calls[1][1]).toMatchObject({ model: 'openai/gpt-5', reasoningEffort: 'high' })
    expect(accessMock.mock.calls[1][0].executionPlan.providerCallManifest).toEqual([
      { callClass: 'visible-reply', providerModelId: 'openai/gpt-5' },
    ])
  })

  it('stops before requesting reply access if reasoning changes during compaction', async () => {
    seedEagerLight('answer')
    script.duringSummary = () => useGraph.setState(({ settings }) => ({
      settings: { ...settings, reasoningEffort: 'high' },
    }))
    expect(await runInlineAnswer('ask', 'Use the facts', 'default/model')).toBe('plan-changed')
    expect(summaries()).toHaveLength(1)
    expect(replies()).toHaveLength(0)
    expect(accessMock.mock.calls.some(([request]) => request.executionPlan.visibleTurns > 0)).toBe(false)
  })
})

describe('Board folders and the current message', () => {
  const boardFolder = '11111111-2222-3333-4444-000000000000'
  const image = {
    id: 'image', kind: 'image' as const, name: 'draft.png', mimeType: 'image/png',
    size: 3, createdAt: CREATED, dataUrl: 'data:image/png;base64,QUJD',
  }
  function seedRoom() {
    folderMock.mockResolvedValue(boardFolder)
    useGraph.setState({
      currentIdeaId: 'my-board',
      cards: [
        card('ask', 'askAi', 'Draft', { model: 'default/model' }),
        card('one', 'note', 'First brief'),
        card('two', 'note', 'Second brief'),
      ],
      connections: [
        feed('a', 'one', 'ask', { meta: { aiParticipant: { provider: 'codex', model: 'agent-a' } } }),
        feed('b', 'two', 'ask', { meta: { aiParticipant: { provider: 'claude-code', model: 'agent-b' } } }),
      ],
    })
    useGraph.getState().updateAskV3State('ask', state => ({
      ...state, standaloneParticipants: [{ id: 'remote', provider: 'openrouter', model: 'default/model' }],
    }))
  }

  it('shares one Board folder across agents, keeps remote AI folderless and sends an image once per recipient', async () => {
    seedRoom()
    expect(await runInlineDebate('ask', { userMessage: '@all Use this', attachments: [image] })).toBe('done')
    expect(folderMock).toHaveBeenCalledWith('my-board')
    expect(streamMock.mock.calls).toHaveLength(3)
    for (const [, opts] of streamMock.mock.calls) {
      if (opts.provider === 'openrouter') expect(opts.cli).toBeUndefined()
      else expect(opts.cli).toMatchObject({ workspaceId: boardFolder, ideaId: 'my-board' })
    }
    for (const [, opts] of streamMock.mock.calls) {
      expect(opts.assets).toEqual([{ ...image, cardId: 'ask', cardLabel: 'This message' }])
    }
    const room = readAskV3State(useGraph.getState().cards[0].meta)
    expect(room.versions[0].messages[0].attachmentNames).toEqual(['draft.png'])
    expect(JSON.stringify(room)).not.toContain(image.dataUrl)
    expect(await runRound('ask')).toBe('done')
    for (const [, opts] of streamMock.mock.calls.slice(3)) expect(opts.assets).toBeUndefined()
  })

  for (const addressed of [true, false]) {
    it(`sends the image on an AI's own Card to that AI alone ${addressed ? 'when everyone is tagged' : 'in a round'}`, async () => {
      seedRoom()
      useGraph.setState(({ cards, connections }) => ({
        cards: [...cards.map(item => ({ ...item, assets: item.id === 'ask' ? undefined : [{ ...image, id: item.id, name: `${item.id}.png` }] })),
          card('three', 'note', 'Third brief', { assets: [{ ...image, id: 'three', name: 'three.png' }] })],
        connections: [...connections, feed('c', 'three', 'ask', { meta: { aiParticipant: { provider: 'openrouter', model: 'agent-c' } } })],
      }))
      expect(addressed ? await runInlineDebate('ask', { userMessage: '@all Use this' }) : await runRound('ask', { userMessage: 'Use this' })).toBe('done')
      const received = streamMock.mock.calls.map(([, opts]) => [opts.model, opts.assets?.map(asset => asset.name) ?? []])
      expect(Object.fromEntries(received)).toEqual({ 'agent-a': ['one.png'], 'agent-b': ['two.png'], 'agent-c': ['three.png'], 'default/model': [] })
      expect(Object.fromEntries(streamMock.mock.calls.map(([instruction, opts]) => [opts.model, instruction.match(/\[image: [^\]]+\]/g)?.join()])))
        .toEqual({ 'agent-a': '[image: one.png]', 'agent-b': '[image: two.png]', 'agent-c': '[image: three.png]', 'default/model': undefined })
    })

    it(`keeps Card images from a model that reads only text, but not an image in the message, ${addressed ? 'when everyone is tagged' : 'in a round'}`, async () => {
      seedOpenRouterCatalogForTests([{
        id: 'maker/text', name: 'Text', vendor: 'maker', created: 1, contextLength: 100_000, promptPerMillion: 1, completionPerMillion: 1,
        supportsTools: true, supportsReasoning: true, supportsVision: false, isFree: false, isVariant: false, weeklyRank: 1, intelligenceIndex: null,
      }])
      seedRoom()
      useGraph.setState(({ cards, connections }) => ({
        cards: [...cards, card('three', 'note', 'Third brief', { assets: [{ ...image, id: 'three', name: 'three.png' }] }),
          card('open', 'note', 'Open', { assets: [{ ...image, id: 'open', name: 'open.png' }] })],
        connections: [...connections, feed('open', 'open', 'ask'),
          feed('c', 'three', 'ask', { meta: { aiParticipant: { provider: 'openrouter', model: 'maker/text' } } })],
      }))
      const send = (extra: { attachments?: typeof image[] } = {}) => addressed
        ? runInlineDebate('ask', { userMessage: '@all Use this', ...extra }) : runRound('ask', { userMessage: 'Use this', ...extra })
      const received = () => Object.fromEntries(streamMock.mock.calls.map(([, opts]) => [opts.model, opts.assets?.map(asset => asset.name) ?? []]))
      expect(await send()).toBe('done')
      expect(received()).toEqual({ 'agent-a': ['open.png'], 'agent-b': ['open.png'], 'maker/text': [], 'default/model': ['open.png'] })
      expect(streamMock.mock.calls.filter(([instruction]) => instruction.includes('cannot read pictures')).map(([, opts]) => opts.model)).toEqual(['maker/text'])
      streamMock.mockClear()
      expect(await send({ attachments: [image] })).toBe('done')
      expect(received()['maker/text']).toEqual(['draft.png'])
      resetOpenRouterCatalogForTests()
    })
  }

  it('keeps Card images from a text-only model in a Group summary and in a run of a Card', async () => {
    const textOnly = {
      id: 'maker/text', name: 'Text', vendor: 'maker', created: 1, contextLength: 100_000, promptPerMillion: 1, completionPerMillion: 1,
      supportsTools: true, supportsReasoning: true, supportsVision: false, isFree: false, isVariant: false, weeklyRank: 1, intelligenceIndex: null,
    }
    const sent = async (supportsVision: boolean) => {
      seedOpenRouterCatalogForTests([{ ...textOnly, supportsVision }])
      streamMock.mockClear()
      useGraph.setState({
        cards: [card('ask', 'askAi', 'Question', { model: 'maker/text' }), card('crew', 'group', '', { model: 'maker/text' }),
          card('fact', 'note', 'Fact', { groupId: 'crew', assets: [image] }), card('open', 'note', 'Open', { assets: [image] })],
        connections: [feed('open', 'open', 'ask')], outputs: [], runs: [],
      })
      await runGroupCompression('crew')
      expect((await runCard('ask')).ok).toBe(true)
      expect(useGraph.getState().runs.map((run) => run.compiledInstruction))
        .toEqual(streamMock.mock.calls.map(([instruction]) => instruction))
      return streamMock.mock.calls.map(([instruction, opts]) => [opts.assets?.length ?? 0, instruction.includes('cannot read pictures: "draft.png"')])
    }
    expect(await sent(false)).toEqual([[0, true], [0, true]])
    expect(await sent(true)).toEqual([[1, false], [1, false]])
    resetOpenRouterCatalogForTests()
  })

  it('keeps a missing folder out of direct sends and chains before any messages or requests are created', async () => {
    const meta = { aiProvider: 'codex', cliWorkspaceId: boardFolder }
    useGraph.setState({
      currentIdeaId: 'my-board', cards: [card('ask', 'askAi', 'Original', { meta })],
    })
    folderMock.mockRejectedValue(new Error('Folder missing'))
    const onSetup = vi.fn()
    expect(await runInlineAnswer('ask', 'Try', 'default', { onSetup })).toBe('workspace-unavailable')
    expect(await runInlineChain('ask', { targetPrompt: 'Retry', attachments: [image], onSetup })).toBe('workspace-unavailable')
    expect(readAskV3State(useGraph.getState().cards[0].meta).versions).toEqual([])
    expect(onSetup).not.toHaveBeenCalled()
    expect(accessMock).not.toHaveBeenCalled()
    expect(streamMock).not.toHaveBeenCalled()
  })

  it('rolls back an unsent draft if the Board loses its folder during a later pre-launch check', async () => {
    useGraph.setState({
      currentIdeaId: 'my-board', cards: [card('ask', 'askAi', 'Original', { meta: { aiProvider: 'codex' } })],
    })
    folderMock.mockResolvedValue(boardFolder)
    expect(await runInlineAnswer('ask', 'Accepted', 'default')).toBe('done')
    const previous = readAskV3State(useGraph.getState().cards[0].meta).versions
    streamMock.mockImplementationOnce(async (_prompt, { cli }) => {
      folderMock.mockRejectedValueOnce(new Error('Folder removed'))
      await cli!.assertWorkspace!()
      return 'Should not reach the native tool'
    })
    expect(await runInlineChat('ask', 'Try', 'default', undefined, { attachments: [image] })).toBe('workspace-unavailable')
    expect(readAskV3State(useGraph.getState().cards[0].meta).versions).toEqual(previous)
  })

  it.each([false, true])('gives Redo back when a Send could not start, unless the Board changed meanwhile: %s', async (changed) => {
    useGraph.setState({
      currentIdeaId: 'my-board', cards: [card('ask', 'askAi', 'Original', { meta: { aiProvider: 'codex' } })],
    })
    folderMock.mockResolvedValue(boardFolder)
    const store = () => useGraph.getState()
    expect(await runInlineAnswer('ask', 'Accepted', 'default')).toBe('done')
    store().addCard('note', { x: 900, y: 0 })
    store().undo()
    const { undoStack, redoStack } = store()
    expect([undoStack.length, redoStack.length]).toEqual([1, 1])
    streamMock.mockImplementationOnce(async (_prompt, { cli }) => {
      expect(store().undoStack).toHaveLength(2)
      expect(store().redoStack).toEqual([])
      if (changed) store().addCard('note', { x: 0, y: 900 })
      folderMock.mockRejectedValueOnce(new Error('Folder removed'))
      await cli!.assertWorkspace!()
      return 'Should not reach the native tool'
    })
    expect(await runInlineChat('ask', 'Try', 'default')).toBe('workspace-unavailable')
    expect(store().undoStack).toHaveLength(changed ? 2 : 1)
    expect(store().undoStack[0]).toBe(undoStack[0])
    expect(store().undoStack.filter((entry) => 'kind' in entry && entry.kind === 'send')).toHaveLength(1)
    expect(store().redoStack).toEqual(changed ? [] : redoStack)
  })

  it('ends instead of asking without end when Web is turned on after Undo and Redo', async () => {
    useGraph.setState({
      cards: [card('ask', 'askAi', '', { model: 'first/alpha', meta: { [ASK_V3_META_KEY]: {
        versions: [], standaloneParticipants: [
          { id: 'default', model: 'first/alpha', auto: false },
          { id: 'second', provider: 'openrouter', model: 'second/beta', auto: false },
        ],
      } } })],
    })
    const finish = new Map<string, (text: string) => void>()
    streamMock.mockImplementation((_instruction, { model }) => new Promise(resolve => { finish.set(model, resolve) }))
    const messages = () => activeVersion(readAskV3State(useGraph.getState().cards[0].meta))!
    const done = runInlineDebate('ask', { userMessage: '@all Question one' })
    await vi.waitFor(() => expect(finish.size).toBe(2))
    const post = liveRoomInput(groupInputKey('ask', messages().id))!
    expect(await post({ id: 'two', text: '@alpha Question two' })).toBe('accepted')
    useGraph.getState().undo()
    useGraph.getState().redo()
    expect(messages().messages.some(({ id }) => id === 'two')).toBe(true)
    useGraph.setState(({ cards }) => ({ cards: cards.map((item) => ({ ...item, agentic: true })) }))

    let changes = 0
    const stopWatching = useGraph.subscribe(() => {
      changes += 1
      if (changes > 200) throw new Error('Asked again without end')
    })
    finish.get('second/beta')!('Beta is done.')
    await vi.waitFor(() => expect(messages().messages.some(({ text }) => text === 'Beta is done.')).toBe(true))
    finish.get('first/alpha')!('@beta please check this.')
    expect(await done).toBe('plan-changed')
    stopWatching()
    expect(changes).toBeLessThan(50)
    expect(streamMock).toHaveBeenCalledTimes(2)
    expect(messages().messages.some(({ streaming }) => streaming)).toBe(false)
  })

  it('keeps accepted group answers when the next agent loses file access', async () => {
    seedRoom()
    folderMock.mockResolvedValueOnce(boardFolder).mockRejectedValue(new Error('Folder removed'))
    const onFirstReply = vi.fn()
    expect(await runRound('ask', { userMessage: 'Draft', onFirstReply })).toBe('workspace-unavailable')
    expect(onFirstReply).toHaveBeenCalledTimes(1)
    expect(streamMock).toHaveBeenCalledTimes(1)
    const room = readAskV3State(useGraph.getState().cards[0].meta)
    expect(room.versions[0].messages[1].text).toBe('Synthetic reply 1.')
    expect(room.versions[0].messages[2]).toMatchObject({ streaming: false, error: words.cliFolderUnavailable })
  })

  it.each([
    ['a local agent answer', async () => {
      useGraph.setState({
        currentIdeaId: 'my-board', cards: [card('ask', 'askAi', '', { meta: { aiProvider: 'codex' } })],
      })
      return runInlineAnswer('ask', 'Try', 'default')
    }],
    ['a tagged reply', async () => {
      seedRoom()
      return runInlineDebate('ask', { userMessage: '@all Use this' })
    }],
  ])('shows %s only once it is complete', async (_name, start) => {
    folderMock.mockResolvedValue(boardFolder)
    const during: string[] = []
    streamMock.mockImplementation(async (_prompt, options) => {
      options.onChunk('half')
      await new Promise(resolve => setTimeout(resolve, 60))
      during.push(...readAskV3State(useGraph.getState().cards.find(c => c.id === 'ask')!.meta).versions[0].messages
        .filter(m => m.streaming).map(m => m.text))
      return 'half and whole'
    })
    expect(await start()).toBe('done')
    expect(during.length).toBeGreaterThan(0)
    expect(new Set(during)).toEqual(new Set(['']))
    expect(readAskV3State(useGraph.getState().cards.find(c => c.id === 'ask')!.meta).versions[0].messages
      .filter(m => m.role !== 'user').every(m => m.text === 'half and whole')).toBe(true)
  })

  it('does not check the project on a remote-only turn', async () => {
    useGraph.setState({ currentIdeaId: 'my-board', cards: [askCard('answer')] })
    folderMock.mockRejectedValue(new Error('Folder unavailable'))
    expect(await runInlineAnswer('ask', 'Write', 'default/model')).toBe('done')
    expect(folderMock).not.toHaveBeenCalled()
    expect(streamMock.mock.calls[0][1].cli).toBeUndefined()
  })

  it('routes a skill only to its deliberately chosen native speaker', async () => {
    seedRoom()
    const userMessage = '/outline the ending'
    expect(await runInlineDebate('ask', { userMessage })).toBe('failed')
    expect(await runInlineDebate('ask', { userMessage, participantId: 'remote' })).toBe('failed')
    expect(await runInlineDebate('ask', { userMessage, participantId: 'wire:a', queue: true })).toBe('failed')
    expect(streamMock).not.toHaveBeenCalled()
    expect(await runInlineDebate('ask', { userMessage, participantId: 'wire:b' })).toBe('done')
    expect(streamMock).toHaveBeenCalledTimes(1)
    expect(streamMock.mock.calls[0][1]).toMatchObject({
      provider: 'claude-code', cli: { task: userMessage, workspaceId: boardFolder },
    })
    const state = readAskV3State(useGraph.getState().cards[0].meta)
    expect(state.versions[0].messages[0].text).toBe(userMessage)
    expect(state.versions[0].messages[1].participantId).toBe('wire:b')
  })

  it('never passes a skill to a replacement recipient during folder lookup', async () => {
    seedRoom()
    folderMock.mockImplementationOnce(async () => {
      useGraph.setState(({ connections }) => ({
        connections: connections.map(c => c.id === 'a'
          ? feed('a', 'one', 'ask', { meta: { aiParticipant: { provider: 'openrouter', model: 'remote' } } }) : c),
      }))
      return boardFolder
    })
    expect(await runInlineDebate('ask', {
      participantId: 'wire:a', userMessage: '/outline the ending',
    })).toBe('plan-changed')
    expect(streamMock).not.toHaveBeenCalled()
  })

  it('does not redirect a pending chain step when the folder changes, or pass pasted images upstream', async () => {
    folderMock.mockResolvedValue(boardFolder)
    const meta = { aiProvider: 'codex', cliWorkspaceId: '99999999-2222-3333-4444-000000000000' }
    useGraph.setState({
      currentIdeaId: 'my-board',
      cards: [card('source', 'askAi', 'Source', { meta }), card('ask', 'askAi', 'Target', { meta })],
      connections: [feed('up', 'source', 'ask')],
    })
    streamMock.mockImplementationOnce(async (_text, opts) => {
      folderMock.mockResolvedValue('another-folder')
      opts.onChunk('Done')
      return 'Done'
    })
    expect(await runInlineChain('ask', { targetPrompt: 'Use this', attachments: [image] })).toBe('plan-changed')
    expect(streamMock).toHaveBeenCalledTimes(1)
    expect(streamMock.mock.calls[0][1].assets).toBeUndefined()
    expect(streamMock.mock.calls[0][1].cli?.workspaceId).toBe(boardFolder)
  })

  it('rebuilds a safe fresh turn from the live Board, retaining only this turn’s attachment', async () => {
    useGraph.setState({
      currentIdeaId: 'my-board',
      cards: [card('ask', 'askAi', 'Target', { meta: { aiProvider: 'codex' } }), card('detail', 'note', 'REMOVABLE')],
      connections: [feed('up', 'detail', 'ask')],
    })
    expect(await runInlineAnswer('ask', 'Start', 'default')).toBe('done')
    streamMock.mockImplementationOnce(async (_text, opts) => {
      useGraph.setState({ connections: [] })
      const replay = await opts.cli!.recover!()
      expect(replay.instruction).not.toContain('REMOVABLE')
      expect(replay.message).toEqual(replay.instruction)
      expect(replay.assets.map(asset => asset.name)).toEqual(['draft.png'])
      opts.onChunk('Done')
      return 'Done'
    })
    expect(await runInlineChat('ask', 'Continue', 'default', undefined, { attachments: [image] })).toBe('done')
    expect(streamMock.mock.calls[1][1].conversation?.checkpoint).toBeTruthy()
  })
})
