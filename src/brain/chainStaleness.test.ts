import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Card, Connection, IdeaSummary, SavedBoard } from '../graph/types'
import { resetStorageBackendForTests } from '../graph/save'
import { resetGraphPersistenceForTests, useGraph } from '../graph/store'
import { PROFILE_REVIEW_MODEL } from '../shared/profileReviewPolicy'
import * as aiAccess from './aiAccess'
import { cardUsesPaidResearch } from './agenticRun'
import { recordModelWindow, resetModelWindowsForTests } from './modelWindows'
import { AiError } from './openRouter'
import { researchJobOf } from './researchJobMeta'
import {
  chainRunPreview,
  chainStepStatuses,
  extraRunCount,
  reusedUpstreamCount,
  willRunCount,
} from './chainStaleness'
import { planChainRun } from './executionPlan'
import { groupDigestCacheKey, isDigestCurrent } from './groupDigestFreshness'
import {
  buildApprovedPaidPlan,
  cancelAiRun,
  makeVariations,
  resumeResearchRun,
  runCard,
  runGroupCompression,
  type CompletionStream,
} from './runEngine'
import { runChain } from './fixtures/runChain'

function resetStore() {
  resetGraphPersistenceForTests()
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    hydrated: false,
    currentIdeaId: null,
    keyPromptOpen: false,
    settings: {
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      reasoningEffort: 'medium',
    },
  })
}

function card(id: string, kind: Card['kind'], extra: Partial<Card> = {}): Card {
  return { id, kind, blocks: [{ id: `${id}-b`, text: '' }], position: { x: 0, y: 0 }, ...extra }
}

function feed(id: string, from: string, to: string): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: to },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
  }
}

function chainBoard() {
  useGraph.setState({
    cards: [
      card('note-a', 'note', { blocks: [{ id: 'na-b', text: 'Fact for A.' }] }),
      card('ask-a', 'askAi', { blocks: [{ id: 'a-b', text: 'Summarise the fact.' }] }),
      card('result-a', 'result'),
      card('note-b', 'note', { blocks: [{ id: 'nb-b', text: 'Fact for B.' }] }),
      card('ask-b', 'askAi', { blocks: [{ id: 'b-b', text: 'Expand on the summary.' }] }),
    ],
    connections: [
      feed('c0', 'note-a', 'ask-a'),
      feed('c1', 'ask-a', 'result-a'),
      feed('c2', 'result-a', 'ask-b'),
      feed('c3', 'note-b', 'ask-b'),
    ],
  })
}

function editCardText(cardId: string, text: string) {
  useGraph.setState((state) => ({
    cards: state.cards.map((c) =>
      c.id === cardId ? { ...c, blocks: [{ ...c.blocks[0], text }] } : c,
    ),
  }))
}

const okStream: CompletionStream = async (_instruction, opts) => {
  opts.onChunk('answer')
  return 'answer'
}

function statusesNow() {
  const board = useGraph.getState().snapshot()
  const plan = planChainRun(board, 'ask-b')
  return chainStepStatuses(board, plan)
}

function reasonsByStepId() {
  return Object.fromEntries(statusesNow().map((s) => [s.step.id, s.reason]))
}

beforeEach(resetStore)
afterEach(() => vi.unstubAllGlobals())

describe('chainStepStatuses', () => {
  it('marks every step never-ran on a board with no results yet', () => {
    chainBoard()
    expect(reasonsByStepId()).toEqual({ 'ask:ask-a': 'never-ran', 'ask:ask-b': 'never-ran' })
  })

  it('marks every step fresh after a successful chain run', async () => {
    chainBoard()
    await runChain('ask-b', { stream: okStream })
    expect(reasonsByStepId()).toEqual({ 'ask:ask-a': 'fresh', 'ask:ask-b': 'fresh' })
  })

  it('creates a new target version when Run is pressed again with unchanged sources', async () => {
    chainBoard()
    await runChain('ask-b', { stream: okStream })

    const outcome = await runChain('ask-b', { stream: okStream, rerunTarget: true })
    const state = useGraph.getState()
    const targetRunIds = new Set(state.runs.filter((run) => run.askAiCardId === 'ask-b').map((run) => run.id))
    const targetVersions = state.outputs.flatMap((output) =>
      output.versions.filter((version) => targetRunIds.has(version.fromRunId)),
    )

    expect(outcome).toMatchObject({ ok: true, status: 'done', reusedStepIds: ['ask:ask-a'] })
    expect(outcome.steps.map((step) => step.cardId)).toEqual(['ask-b'])
    expect(targetVersions).toHaveLength(2)
  })

  it('marks a step source-changed when its input note is edited, and cascades downstream', async () => {
    chainBoard()
    await runChain('ask-b', { stream: okStream })

    editCardText('note-a', 'Fact for A, revised.')

    expect(reasonsByStepId()).toEqual({
      'ask:ask-a': 'source-changed',
      'ask:ask-b': 'upstream-ran',
    })
  })

  it('marks only the target stale when only its own input changed', async () => {
    chainBoard()
    await runChain('ask-b', { stream: okStream })

    editCardText('note-b', 'Fact for B, revised.')

    expect(reasonsByStepId()).toEqual({ 'ask:ask-a': 'fresh', 'ask:ask-b': 'source-changed' })
  })

  it('marks only the changed Ask stale when its selected model differs from the completed run', async () => {
    chainBoard()
    await runChain('ask-b', { stream: okStream })

    useGraph.getState().setCardAiModel('ask-b', 'alternate/model', 'openrouter')

    expect(reasonsByStepId()).toEqual({ 'ask:ask-a': 'fresh', 'ask:ask-b': 'source-changed' })
  })

  it('compares chain freshness against the effective fixed review model', async () => {
    vi.stubGlobal('window', {
      eidoDesktop: true,
      eidoProfileReview: true,
    })
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((candidate) => candidate.kind === 'askAi'
        ? { ...candidate, model: 'historical/override' }
        : candidate),
    }))

    await runChain('ask-b', { stream: okStream })

    expect(useGraph.getState().runs.every((run) => run.model === PROFILE_REVIEW_MODEL)).toBe(true)
    expect(reasonsByStepId()).toEqual({ 'ask:ask-a': 'fresh', 'ask:ask-b': 'fresh' })
  })

  it('previews what will run without side effects and counts extra steps for the confirm gate', async () => {
    chainBoard()
    const beforeCards = useGraph.getState().cards
    const board = useGraph.getState().snapshot()

    const statuses = chainRunPreview(board, 'ask-b')

    expect(useGraph.getState().runs).toEqual([])
    expect(useGraph.getState().outputs).toEqual([])
    expect(useGraph.getState().cards).toBe(beforeCards)

    expect(statuses.map((s) => [s.step.cardId, s.willRun])).toEqual([
      ['ask-a', true],
      ['ask-b', true],
    ])
    expect(extraRunCount(statuses, 'ask-b')).toBe(1)

    await runChain('ask-b', { stream: okStream })
    const fresh = chainRunPreview(useGraph.getState().snapshot(), 'ask-b')
    expect(fresh.map((s) => [s.step.cardId, s.willRun, s.reason])).toEqual([
      ['ask-a', false, 'fresh'],
      ['ask-b', true, 'target-rerun'],
    ])
    expect(extraRunCount(fresh, 'ask-b')).toBe(0)
    expect(reusedUpstreamCount(fresh)).toBe(1)
    expect(willRunCount(fresh)).toBe(1)
  })

  it('marks a fresh target as target-rerun only when rerunTarget is enabled', async () => {
    chainBoard()
    await runChain('ask-b', { stream: okStream })

    const board = useGraph.getState().snapshot()
    const plan = planChainRun(board, 'ask-b')

    const stalenessOnly = chainStepStatuses(board, plan)
    expect(stalenessOnly.map((s) => [s.step.cardId, s.willRun, s.reason])).toEqual([
      ['ask-a', false, 'fresh'],
      ['ask-b', false, 'fresh'],
    ])
    expect(reusedUpstreamCount(stalenessOnly, 'ask-b')).toBe(1)

    const withRerun = chainStepStatuses(board, plan, { rerunTarget: true })
    expect(withRerun.map((s) => [s.step.cardId, s.willRun, s.reason])).toEqual([
      ['ask-a', false, 'fresh'],
      ['ask-b', true, 'target-rerun'],
    ])
    expect(reusedUpstreamCount(withRerun)).toBe(1)
    expect(willRunCount(withRerun)).toBe(1)
  })

  it('reports zero reused upstream steps on a standalone fresh card', async () => {
    useGraph.setState({
      cards: [
        card('note-1', 'note', { blocks: [{ id: 'n1-b', text: 'Context.' }] }),
        card('ask-1', 'askAi', { blocks: [{ id: 'a1-b', text: 'Write an answer.' }] }),
      ],
      connections: [feed('c0', 'note-1', 'ask-1')],
    })
    await runChain('ask-1', { stream: okStream })

    const preview = chainRunPreview(useGraph.getState().snapshot(), 'ask-1')
    expect(preview.map((s) => [s.step.cardId, s.willRun, s.reason])).toEqual([
      ['ask-1', true, 'target-rerun'],
    ])
    expect(reusedUpstreamCount(preview)).toBe(0)
    expect(willRunCount(preview)).toBe(1)
    expect(extraRunCount(preview, 'ask-1')).toBe(0)
  })

  it('attaches ephemeral changedSourceLabels and modelChanged details without leaking downstream', async () => {
    useGraph.setState({
      cards: [
        card('note-a', 'note', {
          title: 'Pricing notes',
          blocks: [{ id: 'na-b', text: 'Fact for A.' }],
        }),
        card('ask-a', 'askAi', { blocks: [{ id: 'a-b', text: 'Summarise the fact.' }] }),
        card('result-a', 'result'),
        card('note-b', 'note', {
          title: 'Launch constraints',
          blocks: [{ id: 'nb-b', text: 'Fact for B.' }],
        }),
        card('ask-b', 'askAi', { blocks: [{ id: 'b-b', text: 'Expand on the summary.' }] }),
      ],
      connections: [
        feed('c0', 'note-a', 'ask-a'),
        feed('c1', 'ask-a', 'result-a'),
        feed('c2', 'result-a', 'ask-b'),
        feed('c3', 'note-b', 'ask-b'),
      ],
    })
    await runChain('ask-b', { stream: okStream })

    editCardText('note-a', 'Updated pricing tiers.')
    const afterSourceEdit = chainRunPreview(useGraph.getState().snapshot(), 'ask-b')
    expect(afterSourceEdit[0]).toMatchObject({
      willRun: true,
      reason: 'source-changed',
      changedSourceLabels: ['Pricing notes'],
    })
    expect(afterSourceEdit[0].modelChanged).toBeUndefined()
    expect(afterSourceEdit[1]).toMatchObject({
      willRun: true,
      reason: 'upstream-ran',
    })
    expect(afterSourceEdit[1].changedSourceLabels).toBeUndefined()
    expect(afterSourceEdit[1].modelChanged).toBeUndefined()

    useGraph.getState().setCardAiModel('ask-b', 'alternate/model', 'openrouter')
    const afterModelChange = chainRunPreview(useGraph.getState().snapshot(), 'ask-b')
    expect(afterModelChange[1]).toMatchObject({
      willRun: true,
      reason: 'source-changed',
      modelChanged: true,
    })
    expect(afterModelChange[1].changedSourceLabels).toBeUndefined()

    editCardText('note-b', 'Revised launch constraints.')
    const afterBothChanges = chainRunPreview(useGraph.getState().snapshot(), 'ask-b')
    expect(afterBothChanges[1]).toMatchObject({
      willRun: true,
      reason: 'source-changed',
      modelChanged: true,
      changedSourceLabels: ['Launch constraints'],
    })
  })

  it('treats a canceled provisional version as never having run', async () => {
    chainBoard()
    const cancelingStream: CompletionStream = async (_instruction, opts) => {
      opts.onChunk('partial')
      cancelAiRun('ask-a')
      return 'partial'
    }
    await runChain('ask-b', { stream: cancelingStream })

    const reasons = reasonsByStepId()
    expect(reasons['ask:ask-a']).toBe('never-ran')
    expect(reasons['ask:ask-b']).toBe('never-ran')
  })

  it('reuses a stale upstream paid-Research result by default, runs when never-ran or everything=true', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } }
          : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    const paidResearch = { provider: 'openrouter' as const, linkupKeyPresent: true }
    const askA = useGraph.getState().cards.find((c) => c.id === 'ask-a')
    expect(cardUsesPaidResearch(askA, paidResearch)).toBe(true)
    expect(cardUsesPaidResearch(askA, { provider: 'codex', linkupKeyPresent: true })).toBe(false)
    expect(cardUsesPaidResearch(askA, { provider: 'openrouter', linkupKeyPresent: false })).toBe(false)

    const initial = chainRunPreview(useGraph.getState().snapshot(), 'ask-b', paidResearch)
    expect(initial.find((s) => s.step.cardId === 'ask-a')).toMatchObject({
      reason: 'never-ran',
      willRun: true,
    })

    await runChain('ask-b', { stream: okStream })
    editCardText('note-a', 'Fact for A, revised.')

    const stale = chainRunPreview(useGraph.getState().snapshot(), 'ask-b', paidResearch)
    expect(stale.find((s) => s.step.cardId === 'ask-a')).toMatchObject({
      reason: 'research-reused',
      willRun: false,
    })

    const ran: string[] = []
    const trackingStream: CompletionStream = async (instruction, opts) => {
      ran.push(instruction)
      opts.onChunk('answer')
      return 'answer'
    }

    const reuseOutcome = await runChain('ask-b', { stream: trackingStream, rerunTarget: true })
    expect(reuseOutcome).toMatchObject({ ok: true, status: 'done', reusedStepIds: ['ask:ask-a'] })
    expect(reuseOutcome.steps.map((s) => s.cardId)).toEqual(['ask-b'])

    const fullOutcome = await runChain('ask-b', { stream: trackingStream, everything: true })
    expect(fullOutcome).toMatchObject({ ok: true, status: 'done', reusedStepIds: [] })
    expect(fullOutcome.steps.map((s) => s.cardId)).toEqual(['ask-a', 'ask-b'])
    expect(ran.length).toBe(3)
  })

  it('does not construct eidoTools for a local CLI provider even when Research settings exist', async () => {
    useGraph.setState({
      cards: [
        card('ask-local', 'askAi', {
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'L' },
          blocks: [{ id: 'al-b', text: 'Investigate locally.' }],
        }),
      ],
      connections: [],
      settings: {
        apiKey: '',
        model: 'gpt-5.6-sol',
        models: ['gpt-5.6-sol'],
        provider: 'codex',
        linkupKey: 'lk-test',
        reasoningEffort: 'medium',
      },
      linkupKeyPresent: true,
    })

    let receivedTools: unknown = 'unset'
    const outcome = await runCard('ask-local', {
      stream: async (_instruction, opts) => {
        receivedTools = opts.eidoTools
        opts.onChunk('local answer')
        return 'local answer'
      },
    })

    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    expect(receivedTools).toBeUndefined()
  })

  it('aborts a chain if a queued non-Research step mutates into paid Research mid-chain', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    let calls = 0
    const mutatingStream: CompletionStream = async (_instruction, opts) => {
      calls += 1
      if (calls === 1) {
        useGraph.setState((state) => ({
          cards: state.cards.map((c) =>
            c.id === 'ask-b'
              ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'L' } }
              : c,
          ),
        }))
      }
      opts.onChunk('answer')
      return 'answer'
    }

    const outcome = await runChain('ask-b', { stream: mutatingStream })
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      failedStepId: 'ask:ask-b',
    })
    expect(calls).toBe(1)
  })

  it('aborts a chain if a queued paid Research step changes depth from S to XL mid-chain', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-b'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'S' } }
          : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    let calls = 0
    const mutatingStream: CompletionStream = async (_instruction, opts) => {
      calls += 1
      if (calls === 1) {
        useGraph.setState((state) => ({
          cards: state.cards.map((c) =>
            c.id === 'ask-b'
              ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'XL' } }
              : c,
          ),
        }))
      }
      opts.onChunk('answer')
      return 'answer'
    }

    const outcome = await runChain('ask-b', { stream: mutatingStream })
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      failedStepId: 'ask:ask-b',
    })
    expect(calls).toBe(1)
  })

  it('never classifies a running or empty upstream paid Research placeholder as reusable', () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } }
          : c,
      ),
      outputs: [
        {
          id: 'out-a',
          resultCardId: 'result-a',
          chosenVersionId: 'ver-running',
          versions: [
            {
              id: 'ver-running',
              number: 1,
              text: '',
              createdAt: '2026-08-18T00:00:00.000Z',
              fromRunId: 'run-a-live',
            },
          ],
        },
      ],
      runs: [
        {
          id: 'run-a-live',
          startedAt: '2026-08-18T00:00:00.000Z',
          askAiCardId: 'ask-a',
          model: 'openai/gpt-4o-mini',
          usedCardIds: [],
          usedConnectionIds: [],
          modIds: [],
          appliedMods: [],
          compiledInstruction: 'Summarise A.',
          status: 'running',
          producedVersionId: 'ver-running',
          kind: 'ask',
        },
      ],
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    const paidResearch = { provider: 'openrouter' as const, linkupKey: 'lk-test', linkupKeyPresent: true }
    const statuses = chainRunPreview(useGraph.getState().snapshot(), 'ask-b', paidResearch)
    expect(statuses[0]).toMatchObject({ reason: 'never-ran', willRun: true })
  })

  it('rejects unapproved paid Research or OpenRouter web search steps when explicit approvedPaidPlan is bound', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'L' } }
          : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    let calls = 0
    const stream: CompletionStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('answer')
      return 'answer'
    }

    const unapprovedResearch = await runChain('ask-b', {
      stream,
      approvedPaidPlan: { steps: {} },
    })
    expect(unapprovedResearch).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      failedStepId: 'ask:ask-a',
    })
    expect(calls).toBe(0)

    const wrongDepth = await runChain('ask-b', {
      stream,
      approvedPaidPlan: { steps: { 'ask-a': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' } } },
    })
    expect(wrongDepth).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      failedStepId: 'ask:ask-a',
    })
    expect(calls).toBe(0)

    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-a' ? { ...c, agentic: true, meta: undefined } : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: '' },
      linkupKeyPresent: false,
    }))
    const unapprovedOpenRouterWeb = await runChain('ask-b', {
      stream,
      approvedPaidPlan: { steps: {} },
    })
    expect(unapprovedOpenRouterWeb).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      failedStepId: 'ask:ask-a',
    })
    expect(calls).toBe(0)
  })

  it('fails closed without falling back to OpenRouter server tools when Research runs without a Linkup key', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } }
          : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: '' },
      linkupKeyPresent: false,
    }))

    let calls = 0
    const outcome = await runCard('ask-a', {
      stream: async (_instruction, opts) => {
        calls += 1
        opts.onChunk('should not run')
        return 'should not run'
      },
    })

    expect(outcome).toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'errResearchNoLinkupKey',
    })
    expect(calls).toBe(0)
  })

  it('aborts a chain with plan-changed if the Linkup key is removed mid-chain before a Web step', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-b' ? { ...c, agentic: true, meta: undefined } : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    let calls = 0
    const removingLinkupStream: CompletionStream = async (_instruction, opts) => {
      calls += 1
      if (calls === 1) {
        useGraph.setState((state) => ({
          settings: { ...state.settings, linkupKey: '' },
          linkupKeyPresent: false,
        }))
      }
      opts.onChunk('answer')
      return 'answer'
    }

    const outcome = await runChain('ask-b', { stream: removingLinkupStream })
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      failedStepId: 'ask:ask-b',
    })
    expect(calls).toBe(1)
  })

  it('keeps completed legacy versions with retired RunRecord reusable instead of regressing to never-ran', () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } }
          : c,
      ),
      outputs: [
        {
          id: 'out-a',
          resultCardId: 'result-a',
          chosenVersionId: 'ver-legacy',
          versions: [
            {
              id: 'ver-legacy',
              number: 1,
              text: 'Historical completed research report.',
              createdAt: '2026-08-01T00:00:00.000Z',
              fromRunId: 'run-retired-provenance',
              sourceContext: {
                version: 1,
                sources: [{ cardId: 'note-a', kind: 'note', label: 'Note A', hash: 'stale-hash' }],
              },
            },
          ],
        },
      ],
      runs: [],
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    const paidResearch = { provider: 'openrouter' as const, linkupKey: 'lk-test', linkupKeyPresent: true }
    const statuses = chainRunPreview(useGraph.getState().snapshot(), 'ask-b', paidResearch)
    expect(statuses[0]).toMatchObject({ reason: 'research-reused', willRun: false })
  })

  it('revalidates approved Research depth after async compressed-group preparation in runChain and makeVariations', async () => {
    const seedCompressedGroupBoard = () => {
      resetStore()
      useGraph.setState({
        cards: [
          card('group-1', 'group', {
            compressionPrompt: 'Compress notes.',
          }),
          card('member-1', 'note', {
            groupId: 'group-1',
            blocks: [{ id: 'm-b', text: 'Source evidence.' }],
          }),
          card('ask-r', 'askAi', {
            agentic: true,
            meta: { reachMode: 'research', researchDepth: 'S' },
            blocks: [{ id: 'ar-b', text: 'Investigate the compressed group.' }],
          }),
        ],
        connections: [
          {
            id: 'c-group-ask',
            from: { cardId: 'group-1' },
            to: { cardId: 'ask-r' },
            strength: 'strong',
            polarity: 'helps',
            role: 'feeds',
            meta: { groupMode: 'compress' },
          },
        ],
        settings: {
          apiKey: 'sk-test',
          model: 'openai/gpt-4o-mini',
          models: ['openai/gpt-4o-mini'],
          provider: 'openrouter',
          linkupKey: 'lk-test',
          reasoningEffort: 'medium',
        },
        linkupKeyPresent: true,
      })
    }

    seedCompressedGroupBoard()
    let chainCalls = 0
    const escalateDuringGroupDigest: CompletionStream = async (_instruction, opts) => {
      chainCalls += 1
      if (chainCalls === 1) {
        useGraph.setState((state) => ({
          cards: state.cards.map((c) =>
            c.id === 'ask-r'
              ? { ...c, meta: { reachMode: 'research', researchDepth: 'XL' } }
              : c,
          ),
        }))
      }
      opts.onChunk('digest')
      return 'digest'
    }
    const chainOutcome = await runChain('ask-r', {
      stream: escalateDuringGroupDigest,
      approvedPaidPlan: {
        linkupKey: 'lk-test',
        steps: { 'ask-r': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' } },
      },
    })
    expect(chainOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(chainCalls).toBe(1)

    seedCompressedGroupBoard()
    let variationCalls = 0
    const escalateVariation: CompletionStream = async (_instruction, opts) => {
      variationCalls += 1
      if (variationCalls === 1) {
        useGraph.setState((state) => ({
          cards: state.cards.map((c) =>
            c.id === 'ask-r'
              ? { ...c, meta: { reachMode: 'research', researchDepth: 'XL' } }
              : c,
          ),
        }))
      }
      opts.onChunk('digest')
      return 'digest'
    }
    const variationOutcome = await makeVariations('ask-r', 1, { stream: escalateVariation })
    expect(variationOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(variationCalls).toBe(1)

    seedCompressedGroupBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-r' ? { ...c, agentic: true, meta: undefined } : c,
      ),
    }))
    let providerSwitchCalls = 0
    const switchProviderDuringDigest: CompletionStream = async (_instruction, opts) => {
      providerSwitchCalls += 1
      if (providerSwitchCalls === 1) {
        useGraph.setState((state) => ({
          settings: { ...state.settings, provider: 'codex' },
        }))
      }
      opts.onChunk('digest')
      return 'digest'
    }
    const switchedOutcome = await runChain('ask-r', { stream: switchProviderDuringDigest })
    expect(switchedOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(providerSwitchCalls).toBe(1)
  })

  it.each([
    {
      label: 'deleting the Ask during async compilation',
      mutate: () => {
        useGraph.setState((state) => ({
          cards: state.cards.filter((c) => c.id !== 'ask-compile'),
        }))
      },
    },
    {
      label: 'disarming research -> off during async compilation',
      mutate: () => {
        useGraph.setState((state) => ({
          cards: state.cards.map((c) =>
            c.id === 'ask-compile' ? { ...c, agentic: undefined, meta: undefined } : c,
          ),
        }))
      },
    },
    {
      label: 'switching research -> web during async compilation',
      mutate: () => {
        useGraph.setState((state) => ({
          cards: state.cards.map((c) =>
            c.id === 'ask-compile' ? { ...c, agentic: true, meta: undefined } : c,
          ),
        }))
      },
    },
  ])('aborts with plan-changed and zero Research dispatch after $label', async ({ mutate }) => {
    resetStore()
    recordModelWindow('openai/gpt-4o-mini', 10_000)
    try {
      const huge = 'evidence '.repeat(4_000)
      useGraph.setState({
        cards: [
          card('note-huge', 'note', { blocks: [{ id: 'nh-b', text: huge }] }),
          card('ask-compile', 'askAi', {
            agentic: true,
            meta: { reachMode: 'research', researchDepth: 'L' },
            blocks: [{ id: 'ac-b', text: 'Investigate deeply.' }],
          }),
        ],
        connections: [feed('c-nh-ac', 'note-huge', 'ask-compile')],
        compactionSummaries: [],
        settings: {
          apiKey: 'sk-test',
          model: 'openai/gpt-4o-mini',
          models: ['openai/gpt-4o-mini'],
          provider: 'openrouter',
          linkupKey: 'lk-test',
          reasoningEffort: 'medium',
          compactionMode: 'when-needed',
        },
        linkupKeyPresent: true,
      })

      let calls = 0
      let sawToolsOnCall = false
      const stream: CompletionStream = async (_instruction, opts) => {
        calls += 1
        if (opts.eidoTools) sawToolsOnCall = true
        if (calls === 1) {
          mutate()
          opts.onChunk('short summary')
          return 'short summary'
        }
        opts.onChunk('should never reach visible reply')
        return 'should never reach visible reply'
      }

      const outcome = await runCard('ask-compile', { stream })
      expect(outcome).toMatchObject({ ok: false, reason: 'plan-changed' })
      expect(calls).toBe(1)
      expect(sawToolsOnCall).toBe(false)
    } finally {
      resetModelWindowsForTests()
    }
  })

  it('refuses a concurrent second paid Research run or downstream chain while Job 1 is in flight and preserves its handle', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } }
          : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    let releaseFirst!: () => void
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let finishFirst!: () => void
    const holdFirst = new Promise<void>((resolve) => {
      finishFirst = resolve
    })

    let calls = 0
    const firstStream: CompletionStream = async (_instruction, opts) => {
      calls += 1
      void useGraph.getState().recordCardResearchJob('ask-a', 'job-1').catch(() => {})
      releaseFirst()
      await holdFirst
      opts.onChunk('first report')
      return 'first report'
    }
    const secondStream: CompletionStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('second report')
      return 'second report'
    }

    const firstPromise = runCard('ask-a', { stream: firstStream })
    await firstEntered

    const concurrentChain = await runChain('ask-b', {
      stream: secondStream,
      approvedPaidPlan: {
        linkupKey: 'lk-test',
        steps: { 'ask-a': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'M' } },
      },
    })
    expect(concurrentChain).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      failedStepId: 'ask:ask-a',
    })
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-a'))?.id).toBe('job-1')
    expect(calls).toBe(1)

    finishFirst()
    const firstOutcome = await firstPromise
    expect(firstOutcome).toMatchObject({ ok: true, status: 'done' })

    const standingBlocked = await runCard('ask-a', { stream: secondStream })
    expect(standingBlocked).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(calls).toBe(1)
  })

  it('fails closed with webSearchErrorNoKey when linkupKeyPresent is true but linkupKey string is blank', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'S' } }
          : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: '' },
      linkupKeyPresent: true,
    }))

    let calls = 0
    const outcome = await runCard('ask-a', {
      stream: async (_instruction, opts) => {
        calls += 1
        opts.onChunk('should not run')
        return 'should not run'
      },
    })
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'webSearchErrorNoKey',
    })
    expect(calls).toBe(0)
  })

  it('aborts with zero Linkup POSTs when the Ask is deleted or disarmed during model turn 1 before research executes', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      currentIdeaId: 'idea-1',
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'L' } }
          : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    }))

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    try {
      const outcome = await runCard('ask-a', {
        stream: async (_instruction, opts) => {
          const researchTool = opts.eidoTools?.tools.find((t) => t.matches('research'))
          expect(researchTool).toBeDefined()
          useGraph.setState((state) => ({
            cards: state.cards.map((c) =>
              c.id === 'ask-a' ? { ...c, agentic: undefined, meta: undefined } : c,
            ),
          }))
          const toolOutcome = await researchTool!.execute(
            { query: 'investigate', mode: 'research' },
            opts.signal,
          )
          expect(toolOutcome).toMatchObject({ failed: true, terminalError: 'plan-changed' })
          expect(fetchMock).not.toHaveBeenCalled()
          throw new Error(toolOutcome.terminalError)
        },
      })
      expect(outcome.ok).toBe(false)
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('aborts runChain and makeVariations with plan-changed if the Board switches during resolveEngineAiAccess', async () => {
    const originalResolve = aiAccess.resolveEngineAiAccess
    const seedBoard = () => {
      chainBoard()
      useGraph.setState((state) => ({
        currentIdeaId: 'idea-original',
        cards: state.cards.map((c) =>
          c.id === 'ask-a'
            ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'S' } }
            : c,
        ),
        settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
        linkupKeyPresent: true,
      }))
    }

    let calls = 0
    const stream: CompletionStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('should not run')
      return 'should not run'
    }

    seedBoard()
    const switchSpy = vi
      .spyOn(aiAccess, 'resolveEngineAiAccess')
      .mockImplementation(async (request, options) => {
        const decision = await originalResolve(request, options)
        useGraph.setState({ currentIdeaId: 'idea-duplicate' })
        return decision
      })
    try {
      const chainOutcome = await runChain('ask-a', { stream })
      expect(chainOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
      expect(calls).toBe(0)

      seedBoard()
      const variationOutcome = await makeVariations('ask-a', 1, { stream })
      expect(variationOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
      expect(calls).toBe(0)
    } finally {
      switchSpy.mockRestore()
    }
  })

  it('aborts with plan-changed and zero POSTs if Linkup key is swapped during compilation or before beforeSubmit', async () => {
    resetStore()
    recordModelWindow('default/model', 10_000)
    useGraph.setState({
      currentIdeaId: 'idea-1',
      compactionSummaries: [],
      cards: [
        card('note-a', 'note', {
          blocks: [{ id: 'na-b', text: 'evidence '.repeat(4_000) }],
        }),
        {
          ...card('ask-a', 'askAi', { blocks: [{ id: 'a-b', text: 'Investigate carefully.' }] }),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
      ],
      connections: [feed('c0', 'note-a', 'ask-a')],
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        compactionMode: 'when-needed',
        linkupKey: 'lk-key-a',
      },
      linkupKeyPresent: true,
    })

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    try {
      let visibleReplyCalls = 0
      const compileSwapOutcome = await runCard('ask-a', {
        stream: async (_instruction, opts) => {
          if (!opts.eidoTools) {
            useGraph.setState((state) => ({
              settings: { ...state.settings, linkupKey: 'lk-key-b' },
              linkupKeyPresent: true,
            }))
            opts.onChunk('Compacted summary.')
            return 'Compacted summary.'
          }
          visibleReplyCalls += 1
          return 'should not run'
        },
      })
      expect(compileSwapOutcome).toMatchObject({
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
      })
      expect(visibleReplyCalls).toBe(0)
      expect(fetchMock).not.toHaveBeenCalled()

      chainBoard()
      useGraph.setState((state) => ({
        currentIdeaId: 'idea-1',
        compactionSummaries: [],
        cards: state.cards.map((c) =>
          c.id === 'ask-a'
            ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } }
            : c,
        ),
        settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-key-a' },
        linkupKeyPresent: true,
      }))
      const turnSwapOutcome = await runCard('ask-a', {
        stream: async (_instruction, opts) => {
          const researchTool = opts.eidoTools?.tools.find((t) => t.matches('research'))
          expect(researchTool).toBeDefined()
          useGraph.setState((state) => ({
            settings: { ...state.settings, linkupKey: 'lk-key-b' },
            linkupKeyPresent: true,
          }))
          const toolOutcome = await researchTool!.execute(
            { query: 'investigate', mode: 'research' },
            opts.signal,
          )
          expect(toolOutcome).toMatchObject({ failed: true, terminalError: 'plan-changed' })
          expect(fetchMock).not.toHaveBeenCalled()
          throw new AiError('plan-changed')
        },
      })
      expect(turnSwapOutcome).toMatchObject({
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
      })
      expect(fetchMock).not.toHaveBeenCalled()

      chainBoard()
      useGraph.setState((state) => ({
        currentIdeaId: 'idea-1',
        compactionSummaries: [],
        cards: state.cards.map((c) =>
          c.id === 'ask-a'
            ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } }
            : c,
        ),
        settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-key-a' },
        linkupKeyPresent: true,
      }))
      const blankKeyOutcome = await runCard('ask-a', {
        stream: async (_instruction, opts) => {
          const researchTool = opts.eidoTools?.tools.find((t) => t.matches('research'))
          expect(researchTool).toBeDefined()
          useGraph.setState((state) => ({
            settings: { ...state.settings, linkupKey: '' },
            linkupKeyPresent: true,
          }))
          const toolOutcome = await researchTool!.execute(
            { query: 'investigate', mode: 'research' },
            opts.signal,
          )
          expect(toolOutcome).toMatchObject({ failed: true, terminalError: 'plan-changed' })
          expect(fetchMock).not.toHaveBeenCalled()
          throw new AiError('plan-changed')
        },
      })
      expect(blankKeyOutcome).toMatchObject({
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
      })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      resetModelWindowsForTests()
    }
  })

  it('cleans up brand-new empty Result cards on beforeSubmit plan-changed while preserving prior versions', async () => {
    resetStore()
    useGraph.setState({
      currentIdeaId: 'idea-1',
      cards: [
        card('note-a', 'note', { blocks: [{ id: 'na-b', text: 'Context.' }] }),
        {
          ...card('ask-fresh', 'askAi', { blocks: [{ id: 'af-b', text: 'Research this.' }] }),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
      ],
      connections: [feed('c0', 'note-a', 'ask-fresh')],
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        linkupKey: 'lk-test',
      },
      linkupKeyPresent: true,
    })

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    try {
      const freshOutcome = await runCard('ask-fresh', {
        stream: async (_instruction, opts) => {
          const researchTool = opts.eidoTools?.tools.find((t) => t.matches('research'))
          useGraph.setState((state) => ({
            settings: { ...state.settings, linkupKey: 'lk-swapped' },
          }))
          const toolOutcome = await researchTool!.execute(
            { query: 'fresh query', mode: 'research' },
            opts.signal,
          )
          expect(toolOutcome).toMatchObject({ failed: true, terminalError: 'plan-changed' })
          throw new AiError('plan-changed')
        },
      })
      expect(freshOutcome).toMatchObject({
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
      })
      expect(useGraph.getState().cards.filter((c) => c.kind === 'result')).toHaveLength(0)
      expect(useGraph.getState().outputs).toHaveLength(0)
      expect(useGraph.getState().connections.filter((c) => c.from.cardId === 'ask-fresh')).toHaveLength(0)

      resetStore()
      useGraph.setState({
        currentIdeaId: 'idea-1',
        cards: [
          card('note-a', 'note', { blocks: [{ id: 'na-b', text: 'Context.' }] }),
          {
            ...card('ask-existing', 'askAi', { blocks: [{ id: 'ae-b', text: 'Research again.' }] }),
            agentic: true,
            meta: { reachMode: 'research', researchDepth: 'S' },
          },
          card('result-existing', 'result'),
        ],
        connections: [
          feed('c0', 'note-a', 'ask-existing'),
          feed('c-prod', 'ask-existing', 'result-existing'),
        ],
        outputs: [
          {
            id: 'out-existing',
            resultCardId: 'result-existing',
            chosenVersionId: 'v1',
            versions: [
              {
                id: 'v1',
                number: 1,
                text: 'Earlier verified answer.',
                createdAt: '2026-08-01T00:00:00.000Z',
                fromRunId: 'run-prior',
              },
            ],
          },
        ],
        settings: {
          ...useGraph.getState().settings,
          provider: 'openrouter',
          linkupKey: 'lk-test',
        },
        linkupKeyPresent: true,
      })

      const existingOutcome = await runCard('ask-existing', {
        stream: async (_instruction, opts) => {
          const researchTool = opts.eidoTools?.tools.find((t) => t.matches('research'))
          useGraph.setState((state) => ({
            settings: { ...state.settings, linkupKey: 'lk-swapped' },
          }))
          const toolOutcome = await researchTool!.execute(
            { query: 'second query', mode: 'research' },
            opts.signal,
          )
          expect(toolOutcome).toMatchObject({ failed: true, terminalError: 'plan-changed' })
          throw new AiError('plan-changed')
        },
      })
      expect(existingOutcome).toMatchObject({
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
      })
      expect(useGraph.getState().cards.some((c) => c.id === 'result-existing')).toBe(true)
      expect(useGraph.getState().connections.some((c) => c.id === 'c-prod')).toBe(true)
      const output = useGraph.getState().outputs.find((o) => o.id === 'out-existing')
      expect(output?.versions.map((v) => v.id)).toEqual(['v1'])
      expect(output?.chosenVersionId).toBe('v1')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('aborts runChain and makeVariations with plan-changed if Research is disarmed during resolveEngineAiAccess', async () => {
    const originalResolve = aiAccess.resolveEngineAiAccess
    const seedResearchBoard = () => {
      chainBoard()
      useGraph.setState((state) => ({
        currentIdeaId: 'idea-1',
        cards: state.cards.map((c) =>
          c.id === 'ask-a'
            ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } }
            : c,
        ),
        settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
        linkupKeyPresent: true,
      }))
    }

    for (const disarmTarget of ['off', 'web'] as const) {
      let calls = 0
      const stream: CompletionStream = async (_instruction, opts) => {
        calls += 1
        opts.onChunk('should not run')
        return 'should not run'
      }

      const disarmSpy = vi
        .spyOn(aiAccess, 'resolveEngineAiAccess')
        .mockImplementation(async (request, options) => {
          const decision = await originalResolve(request, options)
          useGraph.setState((state) => ({
            cards: state.cards.map((c) =>
              c.id === 'ask-a'
                ? disarmTarget === 'off'
                  ? { ...c, agentic: undefined, meta: undefined }
                  : { ...c, agentic: true, meta: undefined }
                : c,
            ),
          }))
          return decision
        })
      try {
        seedResearchBoard()
        const chainOutcome = await runChain('ask-a', { stream })
        expect(chainOutcome).toMatchObject({
          ok: false,
          reason: 'plan-changed',
          message: 'chainPlanChanged',
        })
        expect(calls).toBe(0)

        seedResearchBoard()
        const variationOutcome = await makeVariations('ask-a', 1, { stream })
        expect(variationOutcome).toMatchObject({
          ok: false,
          reason: 'plan-changed',
          message: 'chainPlanChanged',
        })
        expect(calls).toBe(0)
      } finally {
        disarmSpy.mockRestore()
      }
    }
  })

  it('durably routes researchJob handles and completed reports to the originating Board across switch and duplicate', async () => {
    const now = '2026-08-01T00:00:00.000Z'
    const ideaA: IdeaSummary = {
      id: 'idea-a',
      name: 'Board A',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }
    const ideaB: IdeaSummary = {
      id: 'idea-b',
      name: 'Board B',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }

    const storedBoards = new Map<string, SavedBoard>()
    const storedIdeas = new Map<string, IdeaSummary>([
      [ideaA.id, ideaA],
      [ideaB.id, ideaB],
    ])
    const boardAInitial: SavedBoard = {
      version: 1,
      cards: [
        card('note-a', 'note', { blocks: [{ id: 'na-b', text: 'Source A.' }] }),
        {
          ...card('ask-a', 'askAi', { blocks: [{ id: 'a-b', text: 'Research A.' }] }),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
      ],
      connections: [feed('c0', 'note-a', 'ask-a')],
      outputs: [],
      runs: [],
      updatedAt: now,
    }
    const boardBInitial: SavedBoard = {
      version: 1,
      cards: [
        card('note-b', 'note', { blocks: [{ id: 'nb-b', text: 'Source B.' }] }),
        {
          ...card('ask-a', 'askAi', { blocks: [{ id: 'a-b', text: 'Unrelated Ask on B.' }] }),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
      ],
      connections: [feed('c0', 'note-b', 'ask-a')],
      outputs: [],
      runs: [],
      updatedAt: now,
    }
    storedBoards.set(ideaA.id, structuredClone(boardAInitial))
    storedBoards.set(ideaB.id, structuredClone(boardBInitial))

    let linkupSubmitAck!: () => void
    const submitDispatched = new Promise<void>((resolve) => {
      linkupSubmitAck = resolve
    })
    let allowSubmitAck!: () => void
    const waitForSubmitAck = new Promise<void>((resolve) => {
      allowSubmitAck = resolve
    })
    let allowPollComplete!: () => void
    const waitForPollComplete = new Promise<void>((resolve) => {
      allowPollComplete = resolve
    })
    let pollStarted!: () => void
    const waitForPollStarted = new Promise<void>((resolve) => {
      pollStarted = resolve
    })

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    resetStorageBackendForTests()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      if (url === '/api/eido/status') {
        return jsonRes({ ok: true, dataFile: '/tmp/eido-test.json', ideaCount: storedIdeas.size, hasUserContent: true })
      }
      if (url === '/api/eido/initial' && method === 'GET') {
        return jsonRes({
          idea: ideaA,
          board: structuredClone(storedBoards.get(ideaA.id)!),
          ideas: [...storedIdeas.values()],
        })
      }
      if (url === '/api/eido/ideas' && method === 'GET') {
        return jsonRes({ ideas: [...storedIdeas.values()] })
      }
      if (url === '/api/eido/ideas' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; board: SavedBoard }
        const createdId = 'idea-a-copy'
        const createdIdea: IdeaSummary = {
          id: createdId,
          name: body.name,
          createdAt: now,
          updatedAt: now,
          lastOpenedAt: now,
        }
        storedIdeas.set(createdId, createdIdea)
        storedBoards.set(createdId, structuredClone(body.board))
        return jsonRes({ idea: createdIdea, board: structuredClone(body.board) })
      }
      const boardGetMatch = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardGetMatch && method === 'GET') {
        const id = decodeURIComponent(boardGetMatch[1])
        const board = storedBoards.get(id)
        if (!storedIdeas.has(id) || !board) return jsonRes({ error: 'Idea not found' }, 404)
        return jsonRes({ board: structuredClone(board) })
      }
      const boardPutMatch = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardPutMatch && method === 'PUT') {
        const id = decodeURIComponent(boardPutMatch[1])
        const body = JSON.parse(String(init?.body ?? '{}')) as { board: SavedBoard; ifExists?: boolean }
        if (body.ifExists && (!storedIdeas.has(id) || !storedBoards.has(id))) {
          return jsonRes({ error: 'Idea not found' }, 404)
        }
        storedBoards.set(id, structuredClone(body.board))
        const idea = storedIdeas.get(id) ?? ideaA
        return jsonRes({ idea })
      }
      const ideaGetMatch = url.match(/^\/api\/eido\/ideas\/([^/]+)$/)
      if (ideaGetMatch && method === 'GET') {
        const id = decodeURIComponent(ideaGetMatch[1])
        const idea = storedIdeas.get(id)
        const board = storedBoards.get(id)
        if (!idea || !board) return jsonRes({ error: 'Not found' }, 404)
        return jsonRes({ idea, board: structuredClone(board) })
      }
      if (url.includes('linkup.so') && method === 'POST') {
        linkupSubmitAck()
        await waitForSubmitAck
        return jsonRes({ id: 'job-origin-a' })
      }
      if (url.includes('linkup.so') && method === 'GET') {
        pollStarted()
        await waitForPollComplete
        return jsonRes({
          status: 'completed',
          output: { answer: 'Verified Board A report.', sources: [] },
        })
      }
      return jsonRes({ error: `Unexpected URL ${url}` }, 404)
    }))

    try {
      await useGraph.getState().hydrate()
      useGraph.setState({
        settings: {
          ...useGraph.getState().settings,
          apiKey: 'test-key',
          provider: 'openrouter',
          linkupKey: 'lk-test',
        },
        linkupKeyPresent: true,
      })

      const runPromise = runCard('ask-a', {
        stream: async (_instruction, opts) => {
          const researchTool = opts.eidoTools?.tools.find((t) => t.matches('research'))
          expect(researchTool).toBeDefined()
          const result = await researchTool!.execute(
            { query: 'investigate A', mode: 'research' },
            opts.signal,
            opts.onToolStep,
          )
          opts.onChunk(result.resultText)
          return result.resultText
        },
      })

      await submitDispatched
      await useGraph.getState().loadIdea(ideaB.id)
      expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)

      allowSubmitAck()
      await waitForPollStarted

      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-a'))).toBeNull()

      await useGraph.getState().loadIdea(ideaA.id)
      expect(useGraph.getState().currentIdeaId).toBe(ideaA.id)
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-a'))?.id).toBe('job-origin-a')

      await useGraph.getState().duplicateCurrentIdea('Board A copy')
      expect(useGraph.getState().currentIdeaId).toBe('idea-a-copy')

      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-a'))).toBeNull()
      expect(useGraph.getState().runs.some((r) => r.status === 'running')).toBe(false)

      allowPollComplete()
      const outcome = await runPromise
      expect(outcome).toMatchObject({ ok: true, status: 'done' })

      const copyOutputs = useGraph.getState().outputs
      expect(copyOutputs.flatMap((o) => o.versions).some((v) => v.text.includes('Verified Board A report.'))).toBe(false)

      await useGraph.getState().loadIdea(ideaA.id)
      expect(useGraph.getState().currentIdeaId).toBe(ideaA.id)
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-a'))).toBeNull()
      const boardAOutputs = useGraph.getState().outputs
      expect(boardAOutputs.flatMap((o) => o.versions).some((v) => v.text.includes('Verified Board A report.'))).toBe(true)
      expect(useGraph.getState().runs.some((r) => r.status === 'done')).toBe(true)
    } finally {
      vi.unstubAllGlobals()
      resetStorageBackendForTests()
    }
  })

  it('rejects blank-key approval even if a replacement Linkup key is installed before dispatch, and rejects Linkup approvals missing linkupKey', async () => {
    chainBoard()
    useGraph.setState((state) => ({
      currentIdeaId: 'idea-1',
      cards: state.cards.map((c) =>
        c.id === 'ask-a'
          ? { ...c, agentic: true, meta: { reachMode: 'research', researchDepth: 'S' } }
          : c,
      ),
      settings: { ...state.settings, provider: 'openrouter', linkupKey: '' },
      linkupKeyPresent: true,
    }))

    const blankApproval = buildApprovedPaidPlan(
      useGraph.getState().snapshot(),
      ['ask-a'],
      { provider: 'openrouter', linkupKey: '', linkupKeyPresent: true },
      'idea-1',
    )
    expect(blankApproval.linkupKey).toBe('')

    useGraph.setState((state) => ({
      settings: { ...state.settings, linkupKey: 'lk-key-b' },
      linkupKeyPresent: true,
    }))

    let calls = 0
    const stream: CompletionStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('should not run')
      return 'should not run'
    }

    const blankOutcome = await runChain('ask-a', { stream, approvedPaidPlan: blankApproval })
    expect(blankOutcome).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
    })
    expect(calls).toBe(0)

    const omittedKeyOutcome = await runChain('ask-a', {
      stream,
      approvedPaidPlan: {
        ideaId: 'idea-1',
        steps: { 'ask-a': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' } },
      },
    })
    expect(omittedKeyOutcome).toMatchObject({
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
    })
    expect(calls).toBe(0)
  })

  it('serializes loadIdea activation with background recordCardResearchJob arriving mid-load, prevents deleted-board resurrection, and preserves Resume handle on background persistence failure', async () => {
    const now = '2026-08-01T00:00:00.000Z'
    const ideaA: IdeaSummary = {
      id: 'idea-a',
      name: 'Board A',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }
    const ideaB: IdeaSummary = {
      id: 'idea-b',
      name: 'Board B',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }

    const storedIdeas = new Map<string, IdeaSummary>([
      [ideaA.id, ideaA],
      [ideaB.id, ideaB],
    ])
    const storedBoards = new Map<string, SavedBoard>([
      [
        ideaA.id,
        {
          version: 1,
          cards: [
            card('note-a', 'note', { blocks: [{ id: 'na-b', text: 'Source A.' }] }),
            {
              ...card('ask-a', 'askAi', { blocks: [{ id: 'a-b', text: 'Research A.' }] }),
              agentic: true,
              meta: { reachMode: 'research', researchDepth: 'S' },
            },
          ],
          connections: [feed('c0', 'note-a', 'ask-a')],
          outputs: [],
          runs: [],
          updatedAt: now,
        },
      ],
      [
        ideaB.id,
        {
          version: 1,
          cards: [card('note-b', 'note', { blocks: [{ id: 'nb-b', text: 'Source B.' }] })],
          connections: [],
          outputs: [],
          runs: [],
          updatedAt: now,
        },
      ],
    ])

    let pauseListIdeas = false
    let listIdeasEntered!: () => void
    let releaseListIdeas!: () => void
    let pauseLinkupGet = false
    let linkupGetEntered!: () => void
    let releaseLinkupGet!: () => void
    let failBoardGetForA = false
    let failBoardPutForA = false
    const rejectedPutPayloads: Array<{ board: SavedBoard; ifExists?: boolean }> = []
    let activeIdeaReads = 0

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    resetStorageBackendForTests()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      if (url === '/api/eido/status') {
        return jsonRes({ ok: true, dataFile: '/tmp/eido-test.json', ideaCount: storedIdeas.size, hasUserContent: true })
      }
      if (url === '/api/eido/initial' && method === 'GET') {
        return jsonRes({
          idea: ideaB,
          board: structuredClone(storedBoards.get(ideaB.id)!),
          ideas: [...storedIdeas.values()],
        })
      }
      if (url === '/api/eido/ideas' && method === 'GET') {
        if (pauseListIdeas) {
          pauseListIdeas = false
          listIdeasEntered()
          await new Promise<void>((resolve) => {
            releaseListIdeas = resolve
          })
        }
        return jsonRes({ ideas: [...storedIdeas.values()] })
      }
      const boardGetMatch = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardGetMatch && method === 'GET') {
        const id = decodeURIComponent(boardGetMatch[1])
        if (id === ideaA.id && failBoardGetForA) {
          return jsonRes({ error: 'Simulated disk read failure' }, 500)
        }
        const board = storedBoards.get(id)
        if (!storedIdeas.has(id) || !board) return jsonRes({ error: 'Idea not found' }, 404)
        return jsonRes({ board: structuredClone(board) })
      }
      const boardPutMatch = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardPutMatch && method === 'PUT') {
        const id = decodeURIComponent(boardPutMatch[1])
        const body = JSON.parse(String(init?.body ?? '{}')) as { board: SavedBoard; ifExists?: boolean }
        if (id === ideaA.id && failBoardPutForA) {
          rejectedPutPayloads.push(body)
          return jsonRes({ error: 'Simulated disk write failure' }, 500)
        }
        if (body.ifExists && (!storedIdeas.has(id) || !storedBoards.has(id))) {
          return jsonRes({ error: 'Idea not found' }, 404)
        }
        storedBoards.set(id, structuredClone(body.board))
        return jsonRes({ idea: storedIdeas.get(id) ?? ideaA })
      }
      const ideaDeleteMatch = url.match(/^\/api\/eido\/ideas\/([^/]+)$/)
      if (ideaDeleteMatch && method === 'DELETE') {
        const id = decodeURIComponent(ideaDeleteMatch[1])
        storedIdeas.delete(id)
        storedBoards.delete(id)
        const nextId = [...storedIdeas.keys()][0] ?? null
        return jsonRes({ nextId })
      }
      const ideaGetMatch = url.match(/^\/api\/eido\/ideas\/([^/]+)$/)
      if (ideaGetMatch && method === 'GET') {
        const id = decodeURIComponent(ideaGetMatch[1])
        if (id === ideaA.id) activeIdeaReads += 1
        const idea = storedIdeas.get(id)
        const board = storedBoards.get(id)
        if (!idea || !board) return jsonRes({ error: 'Not found' }, 404)
        return jsonRes({ idea, board: structuredClone(board) })
      }
      if (url.includes('linkup.so') && method === 'GET') {
        if (pauseLinkupGet) {
          pauseLinkupGet = false
          linkupGetEntered()
          await new Promise<void>((resolve) => {
            releaseLinkupGet = resolve
          })
        }
        return jsonRes({
          status: 'completed',
          output: { answer: 'Resumed paid report.', sources: [] },
        })
      }
      return jsonRes({ error: `Unexpected URL ${url}` }, 404)
    }))

    try {
      await useGraph.getState().hydrate()
      expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)

      pauseListIdeas = true
      const waitListIdeas = new Promise<void>((resolve) => {
        listIdeasEntered = resolve
      })
      const loadPromise = useGraph.getState().loadIdea(ideaA.id)
      await waitListIdeas
      useGraph.getState().recordCardResearchJob('ask-a', 'job-mid-load', ideaA.id)
      releaseListIdeas()
      await loadPromise
      await useGraph.getState().flushBackgroundIdeaWrites(ideaA.id)

      expect(useGraph.getState().currentIdeaId).toBe(ideaA.id)
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-a'))?.id).toBe('job-mid-load')
      expect(activeIdeaReads).toBe(1)

      useGraph.setState((state) => ({
        settings: { ...state.settings, apiKey: 'test-key', provider: 'openrouter', linkupKey: 'lk-test' },
        linkupKeyPresent: true,
      }))
      pauseLinkupGet = true
      const waitLinkupGet = new Promise<void>((resolve) => {
        linkupGetEntered = resolve
      })
      const resumePromise = resumeResearchRun('ask-a')
      await waitLinkupGet
      await useGraph.getState().loadIdea(ideaB.id)
      expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
      failBoardPutForA = true
      releaseLinkupGet()

      const resumeOutcome = await resumePromise
      expect(resumeOutcome).toMatchObject({ ok: false, reason: 'failed' })
      expect(rejectedPutPayloads.length).toBeGreaterThanOrEqual(1)
      expect(rejectedPutPayloads[0]?.ifExists).toBe(true)
      expect(
        rejectedPutPayloads[0]?.board.outputs
          .flatMap((o) => o.versions)
          .some((v) => v.text.includes('Resumed paid report.')),
      ).toBe(true)
      expect(researchJobOf(storedBoards.get(ideaA.id)?.cards.find((c) => c.id === 'ask-a'))?.id).toBe('job-mid-load')

      failBoardPutForA = false
      await useGraph.getState().loadIdea(ideaA.id)
      pauseLinkupGet = true
      const waitLinkupGet2 = new Promise<void>((resolve) => {
        linkupGetEntered = resolve
      })
      const readFailResumePromise = resumeResearchRun('ask-a')
      await waitLinkupGet2
      await useGraph.getState().loadIdea(ideaB.id)
      failBoardGetForA = true
      releaseLinkupGet()
      const readFailOutcome = await readFailResumePromise
      expect(readFailOutcome).toMatchObject({ ok: false, reason: 'failed' })
      expect(researchJobOf(storedBoards.get(ideaA.id)?.cards.find((c) => c.id === 'ask-a'))?.id).toBe('job-mid-load')
      failBoardGetForA = false

      await useGraph.getState().recordCardResearchJob('ask-a', 'job-mid-load', ideaA.id)
      await useGraph.getState().flushBackgroundIdeaWrites(ideaA.id)
      expect(researchJobOf(storedBoards.get(ideaA.id)?.cards.find((c) => c.id === 'ask-a'))?.id).toBe('job-mid-load')

      const deletePromise = useGraph.getState().deleteIdea(ideaA.id)
      const afterDeleteAck = useGraph.getState().recordCardResearchJob('ask-a', 'job-after-delete', ideaA.id)
      await deletePromise
      await expect(afterDeleteAck).rejects.toThrow(/no longer available|could not be persisted/i)
      await useGraph.getState().flushBackgroundIdeaWrites(ideaA.id)
      expect(storedIdeas.has(ideaA.id)).toBe(false)
      expect(storedBoards.has(ideaA.id)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
      resetStorageBackendForTests()
    }
  })

  it('propagates beforeSubmit plan-changed through the real OpenRouter tool loop, cleans up empty Result card, and reconciles UI selection', async () => {
    resetStore()
    useGraph.setState({
      currentIdeaId: 'idea-1',
      cards: [
        card('note-a', 'note', { blocks: [{ id: 'na-b', text: 'Context.' }] }),
        {
          ...card('ask-real', 'askAi', { blocks: [{ id: 'ar-b', text: 'Investigate via real loop.' }] }),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
      ],
      connections: [feed('c0', 'note-a', 'ask-real')],
      settings: {
        ...useGraph.getState().settings,
        apiKey: 'sk-openrouter-test',
        provider: 'openrouter',
        linkupKey: 'lk-key-a',
      },
      linkupKeyPresent: true,
    })

    const linkupCalls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('linkup.so')) {
        linkupCalls.push(url)
        return new Response(JSON.stringify({ id: 'should-never-happen' }), { status: 200 })
      }
      const createdResult = useGraph.getState().cards.find((c) => c.kind === 'result')
      const createdConn = useGraph.getState().connections.find((c) => c.to.cardId === createdResult?.id)
      if (createdResult && createdConn) {
        useGraph.setState((state) => ({
          selection: { kind: 'card', id: createdResult.id },
          selectedCardIds: [createdResult.id, 'note-a'],
          connectionEditorId: createdConn.id,
          settings: { ...state.settings, linkupKey: 'lk-key-b' },
        }))
      }
      const ssePayload = [
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_research_1',
                    type: 'function',
                    function: {
                      name: 'research',
                      arguments: '{"query":"real loop query","mode":"research"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        })}\n\n`,
        'data: [DONE]\n\n',
      ].join('')
      return new Response(ssePayload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }))

    try {
      const outcome = await runCard('ask-real')
      expect(outcome).toMatchObject({
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
      })
      expect(linkupCalls).toHaveLength(0)
      expect(useGraph.getState().cards.filter((c) => c.kind === 'result')).toHaveLength(0)
      expect(useGraph.getState().outputs).toHaveLength(0)
      expect(useGraph.getState().connections.filter((c) => c.from.cardId === 'ask-real')).toHaveLength(0)
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toEqual(['note-a'])
      expect(useGraph.getState().connectionEditorId).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves researchJob if the Result card is deleted during polling, and never resurrects a consumed handle on Undo', async () => {
    resetStore()
    useGraph.setState({
      currentIdeaId: 'idea-1',
      cards: [
        card('note-a', 'note', { blocks: [{ id: 'na-b', text: 'Context.' }] }),
        {
          ...card('ask-keep', 'askAi', { blocks: [{ id: 'ak-b', text: 'Research this.' }] }),
          agentic: true,
          meta: {
            reachMode: 'research',
            researchDepth: 'S',
            researchJob: { id: 'job-keep-1', submittedAt: '2026-08-01T00:00:00.000Z' },
          },
        },
      ],
      connections: [feed('c0', 'note-a', 'ask-keep')],
      settings: {
        ...useGraph.getState().settings,
        apiKey: 'test-key',
        provider: 'openrouter',
        linkupKey: 'lk-test',
      },
      linkupKeyPresent: true,
    })

    let pausePoll = true
    let pollEntered!: () => void
    let releasePoll!: () => void
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (pausePoll) {
        pausePoll = false
        pollEntered()
        await new Promise<void>((resolve) => {
          releasePoll = resolve
        })
      }
      return new Response(
        JSON.stringify({
          status: 'completed',
          output: { answer: 'Paid report preserved.', sources: [] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }))

    try {
      const waitPoll = new Promise<void>((resolve) => {
        pollEntered = resolve
      })
      const firstResume = resumeResearchRun('ask-keep')
      await waitPoll
      const createdResult = useGraph.getState().cards.find((c) => c.kind === 'result')
      expect(createdResult).toBeDefined()
      useGraph.getState().deleteCard(createdResult!.id)
      releasePoll()

      const deletedOutcome = await firstResume
      expect(deletedOutcome).toMatchObject({ ok: false, reason: 'failed' })
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-keep'))?.id).toBe('job-keep-1')

      pausePoll = true
      const waitPoll2 = new Promise<void>((resolve) => {
        pollEntered = resolve
      })
      const recoveredPromise = resumeResearchRun('ask-keep')
      await waitPoll2
      useGraph.getState().deleteCard('note-a')
      expect(useGraph.getState().cards.some((c) => c.id === 'note-a')).toBe(false)
      releasePoll()
      const recoveredOutcome = await recoveredPromise
      expect(recoveredOutcome).toMatchObject({ ok: true, status: 'done' })
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-keep'))).toBeNull()

      useGraph.getState().undo()
      useGraph.getState().undo()
      expect(useGraph.getState().cards.some((c) => c.id === 'note-a')).toBe(true)
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-keep'))).toBeNull()

      void useGraph.getState().recordCardResearchJob('ask-keep', 'job-active-undo').catch(() => {})
      useGraph.getState().deleteCard('ask-keep')
      expect(useGraph.getState().cards.some((c) => c.id === 'ask-keep')).toBe(false)
      useGraph.getState().undo()
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-keep'))?.id).toBe('job-active-undo')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps board.updatedAt monotonic when a preceding tool-step write finishes newer than submittedAt and propagates background ack persistence failures', async () => {
    resetStore()
    const baseTime = '2026-11-01T10:00:00.000Z'
    const futureToolStepTime = new Date(Date.now() + 60_000).toISOString()
    const ideaA: IdeaSummary = {
      id: 'idea-ack-a',
      name: 'Board A',
      createdAt: baseTime,
      updatedAt: baseTime,
      lastOpenedAt: baseTime,
    }
    const ideaB: IdeaSummary = {
      id: 'idea-ack-b',
      name: 'Board B',
      createdAt: baseTime,
      updatedAt: baseTime,
      lastOpenedAt: baseTime,
    }
    const storedIdeas = new Map<string, IdeaSummary>([
      [ideaA.id, ideaA],
      [ideaB.id, ideaB],
    ])
    const storedBoards = new Map<string, SavedBoard>([
      [
        ideaA.id,
        {
          version: 1,
          cards: [
            card('note-a', 'note', { blocks: [{ id: 'na-b', text: 'Source A.' }] }),
            {
              ...card('ask-a', 'askAi', { blocks: [{ id: 'a-b', text: 'Research A.' }] }),
              agentic: true,
              meta: { reachMode: 'research', researchDepth: 'S' },
            },
          ],
          connections: [feed('c0', 'note-a', 'ask-a')],
          outputs: [],
          runs: [
            {
              id: 'run-bg-1',
              startedAt: baseTime,
              askAiCardId: 'ask-a',
              model: 'default/model',
              usedCardIds: ['note-a'],
              usedConnectionIds: ['c0'],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Research A.',
              status: 'running',
            },
          ],
          updatedAt: futureToolStepTime,
        },
      ],
      [
        ideaB.id,
        {
          version: 1,
          cards: [card('note-b', 'note', { blocks: [{ id: 'nb-b', text: 'Source B.' }] })],
          connections: [],
          outputs: [],
          runs: [],
          updatedAt: baseTime,
        },
      ],
    ])

    let failBoardPutForA = false
    const putUpdatedAts: string[] = []
    let openRouterTurn = 0
    let linkupPosts = 0
    let linkupPolls = 0
    let releaseLinkupPost!: () => void
    let linkupPostEntered!: () => void

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    const sseRes = (events: string[]) =>
      new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder()
            for (const event of events) {
              controller.enqueue(encoder.encode(`data: ${event}\n\n`))
            }
            controller.close()
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )

    resetStorageBackendForTests()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      if (url === '/api/eido/status') {
        return jsonRes({ ok: true, dataFile: '/tmp/eido-ack.json', ideaCount: storedIdeas.size, hasUserContent: true })
      }
      if (url === '/api/eido/initial' && method === 'GET') {
        return jsonRes({
          idea: ideaB,
          board: structuredClone(storedBoards.get(ideaB.id)!),
          ideas: [...storedIdeas.values()],
        })
      }
      if (url === '/api/eido/ideas' && method === 'GET') {
        return jsonRes({ ideas: [...storedIdeas.values()] })
      }
      const boardGet = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardGet && method === 'GET') {
        const id = decodeURIComponent(boardGet[1])
        const b = storedBoards.get(id)
        return b ? jsonRes({ board: structuredClone(b) }) : jsonRes({ error: 'Not found' }, 404)
      }
      const boardPut = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardPut && method === 'PUT') {
        const id = decodeURIComponent(boardPut[1])
        const body = JSON.parse(String(init?.body ?? '{}')) as { board: SavedBoard }
        if (id === ideaA.id && failBoardPutForA) {
          return jsonRes({ error: 'Simulated ack write failure' }, 500)
        }
        putUpdatedAts.push(body.board.updatedAt)
        storedBoards.set(id, structuredClone(body.board))
        const updatedIdea = { ...(storedIdeas.get(id) ?? ideaA), updatedAt: body.board.updatedAt }
        storedIdeas.set(id, updatedIdea)
        return jsonRes({ idea: updatedIdea })
      }
      const ideaGet = url.match(/^\/api\/eido\/ideas\/([^/]+)$/)
      if (ideaGet && method === 'GET') {
        const id = decodeURIComponent(ideaGet[1])
        const i = storedIdeas.get(id)
        const b = storedBoards.get(id)
        return i && b ? jsonRes({ idea: i, board: structuredClone(b) }) : jsonRes({ error: 'Not found' }, 404)
      }
      if (url.includes('openrouter.ai/api/v1/models')) {
        return jsonRes({ data: [] })
      }
      if (url.includes('openrouter.ai/api/v1/chat/completions')) {
        openRouterTurn += 1
        if (openRouterTurn === 1) {
          return sseRes([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_research_ack',
                        type: 'function',
                        function: {
                          name: 'research',
                          arguments: JSON.stringify({ query: 'Check ack durability', mode: 'answer' }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            '[DONE]',
          ])
        }
        return sseRes(['[DONE]'])
      }
      if (url.includes('linkup.so') && method === 'POST') {
        linkupPosts += 1
        linkupPostEntered?.()
        await new Promise<void>((resolve) => {
          releaseLinkupPost = resolve
        })
        return jsonRes({ id: 'job-ack-fail-500' })
      }
      if (url.includes('linkup.so') && method === 'GET') {
        linkupPolls += 1
        return jsonRes({
          status: 'completed',
          output: { answer: 'Should never poll after ack failure', sources: [] },
        })
      }
      return jsonRes({ error: `Unexpected ${method} ${url}` }, 404)
    }))

    try {
      await useGraph.getState().hydrate()
      useGraph.setState((s) => ({
        linkupKeyPresent: true,
        settings: {
          ...s.settings,
          apiKey: 'test-key',
          provider: 'openrouter',
          linkupKey: 'lk-test',
        },
      }))

      useGraph.getState().recordRunToolStep('run-bg-1', { kind: 'research', detail: 'query' }, ideaA.id)
      await useGraph.getState().recordCardResearchJob('ask-a', 'job-monotonic-1', ideaA.id)

      const savedA = storedBoards.get(ideaA.id)!
      expect(Date.parse(savedA.updatedAt)).toBeGreaterThanOrEqual(Date.parse(futureToolStepTime))
      expect(putUpdatedAts.every((ts) => Date.parse(ts) >= Date.parse(futureToolStepTime))).toBe(true)
      expect(researchJobOf(savedA.cards.find((c) => c.id === 'ask-a'))?.id).toBe('job-monotonic-1')

      failBoardPutForA = true
      await expect(
        useGraph.getState().recordCardResearchJob('ask-a', 'job-monotonic-1', ideaA.id),
      ).rejects.toThrow(/500/)

      failBoardPutForA = false
      const cleanBoardA = storedBoards.get(ideaA.id)!
      const cleanAskA = cleanBoardA.cards.find((c) => c.id === 'ask-a')!
      cleanAskA.meta = { reachMode: 'research', researchDepth: 'S' }
      storedBoards.set(ideaA.id, cleanBoardA)
      await useGraph.getState().loadIdea(ideaA.id)

      const waitPost = new Promise<void>((resolve) => {
        linkupPostEntered = resolve
      })
      const runPromise = runCard('ask-a')
      await waitPost
      await useGraph.getState().loadIdea(ideaB.id)
      failBoardPutForA = true
      releaseLinkupPost()

      const outcome = await runPromise
      expect(outcome).toMatchObject({
        ok: false,
        reason: 'failed',
        message: 'errResearchUncertain',
      })
      expect(linkupPosts).toBe(1)
      expect(linkupPolls).toBe(0)
      expect(openRouterTurn).toBe(1)
    } finally {
      vi.unstubAllGlobals()
      resetStorageBackendForTests()
    }
  })

  it('preserves card.meta.researchJob and fails with errResearchInterrupted when OpenRouter synthesis streams only [DONE] after a paid Linkup report', async () => {
    resetStore()
    const askA: Card = {
      ...card('ask-empty-synth', 'askAi', { blocks: [{ id: 'aes-b', text: 'Investigate empty synthesis' }] }),
      agentic: true,
      meta: { reachMode: 'research', researchDepth: 'S' },
    }
    resetStorageBackendForTests()
    useGraph.setState({
      currentIdeaId: 'idea-empty-synth',
      hydrated: true,
      ideas: [
        {
          id: 'idea-empty-synth',
          name: 'Empty Synth Idea',
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
          lastOpenedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      cards: [
        card('note-1', 'note', { blocks: [{ id: 'n1-b', text: 'Context note' }] }),
        askA,
      ],
      connections: [feed('c1', 'note-1', askA.id)],
      outputs: [],
      runs: [],
      linkupKeyPresent: true,
      settings: {
        ...useGraph.getState().settings,
        apiKey: 'test-key',
        provider: 'openrouter',
        linkupKey: 'lk-test',
      },
    })

    let openRouterTurns = 0
    const sseRes = (events: string[]) =>
      new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder()
            for (const event of events) {
              controller.enqueue(encoder.encode(`data: ${event}\n\n`))
            }
            controller.close()
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      if (url === '/api/eido/status') {
        return jsonRes({ ok: true, dataFile: '/tmp/eido-empty-synth.json', ideaCount: 1, hasUserContent: true })
      }
      if (url === '/api/eido/ideas/idea-empty-synth/board' && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { board: SavedBoard }
        return jsonRes({
          idea: {
            id: 'idea-empty-synth',
            name: 'Empty Synth Idea',
            createdAt: '2026-11-01T00:00:00.000Z',
            updatedAt: body.board.updatedAt,
            lastOpenedAt: '2026-11-01T00:00:00.000Z',
          },
        })
      }
      if (url.includes('openrouter.ai/api/v1/models')) {
        return jsonRes({ data: [] })
      }
      if (url.includes('openrouter.ai/api/v1/chat/completions')) {
        openRouterTurns += 1
        if (openRouterTurns === 1) {
          return sseRes([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_paid_research',
                        type: 'function',
                        function: {
                          name: 'research',
                          arguments: JSON.stringify({ query: 'Paid market check', mode: 'answer' }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            '[DONE]',
          ])
        }
        return sseRes(['[DONE]'])
      }
      if (url.includes('linkup.so') && method === 'POST') {
        return jsonRes({ id: 'job-paid-empty-synth' })
      }
      if (url.includes('linkup.so') && method === 'GET') {
        return jsonRes({
          status: 'completed',
          output: { answer: 'Purchased Linkup report text.', sources: [] },
        })
      }
      return jsonRes({ error: `Unexpected ${method} ${url}` }, 404)
    }))

    try {
      vi.useFakeTimers()
      const runPromise = runCard(askA.id)
      await vi.advanceTimersByTimeAsync(2500)
      const outcome = await runPromise
      vi.useRealTimers()

      expect(outcome).toMatchObject({
        ok: false,
        reason: 'failed',
        message: 'errResearchInterrupted',
      })
      const liveAsk = useGraph.getState().cards.find((c) => c.id === askA.id)
      expect(researchJobOf(liveAsk)?.id).toBe('job-paid-empty-synth')
      const liveRun = useGraph.getState().runs[useGraph.getState().runs.length - 1]
      expect(liveRun?.status).toBe('failed')

      const begun = useGraph.getState().beginRun(askA.id, {
        text: 'direct check',
        model: 'default/model',
        usedCardIds: [],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await expect(
        useGraph.getState().finishRun(begun.runId, undefined, {
          finalText: '   ',
          clearResearchJob: { cardId: askA.id, expectedJobId: 'job-paid-empty-synth' },
        }),
      ).rejects.toThrow(/empty answer text/i)
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === askA.id))?.id).toBe('job-paid-empty-synth')
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      resetStorageBackendForTests()
    }
  })

  it('scopes run cancellation by (ideaId, cardId) so canceling a duplicate Board run never aborts the original Board paid poll', async () => {
    resetStore()
    const now = '2026-11-02T00:00:00.000Z'
    const ideaA: IdeaSummary = {
      id: 'idea-orig',
      name: 'Original Board',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }
    const ideaCopy: IdeaSummary = {
      id: 'idea-copy',
      name: 'Original Board (copy)',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }
    const sharedAskId = 'ask-shared'
    const boardA: SavedBoard = {
      version: 1,
      cards: [
        card('note-1', 'note', { blocks: [{ id: 'n1-b', text: 'Shared note' }] }),
        {
          ...card(sharedAskId, 'askAi', { blocks: [{ id: 'a1-b', text: 'Shared ask' }] }),
          agentic: true,
          meta: {
            reachMode: 'research',
            researchDepth: 'S',
            researchJob: { id: 'job-orig-poll', submittedAt: now },
          },
        },
      ],
      connections: [feed('c1', 'note-1', sharedAskId)],
      outputs: [],
      runs: [],
      updatedAt: now,
    }
    const boardCopy: SavedBoard = {
      version: 1,
      cards: [
        card('note-1', 'note', { blocks: [{ id: 'n1-b', text: 'Shared note' }] }),
        card(sharedAskId, 'askAi', { blocks: [{ id: 'a1-b', text: 'Shared ask' }] }),
      ],
      connections: [feed('c1', 'note-1', sharedAskId)],
      outputs: [],
      runs: [],
      updatedAt: now,
    }
    const storedIdeas = new Map<string, IdeaSummary>([
      [ideaA.id, ideaA],
      [ideaCopy.id, ideaCopy],
    ])
    const storedBoards = new Map<string, SavedBoard>([
      [ideaA.id, structuredClone(boardA)],
      [ideaCopy.id, structuredClone(boardCopy)],
    ])

    let pollEntered!: () => void
    let releasePoll!: () => void
    let pollSignalAborted = false
    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    resetStorageBackendForTests()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      if (url === '/api/eido/status') {
        return jsonRes({ ok: true, dataFile: '/tmp/eido-scope.json', ideaCount: storedIdeas.size, hasUserContent: true })
      }
      if (url === '/api/eido/initial' && method === 'GET') {
        return jsonRes({
          idea: ideaA,
          board: structuredClone(storedBoards.get(ideaA.id)!),
          ideas: [...storedIdeas.values()],
        })
      }
      if (url === '/api/eido/ideas' && method === 'GET') {
        return jsonRes({ ideas: [...storedIdeas.values()] })
      }
      const boardGet = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardGet && method === 'GET') {
        const id = decodeURIComponent(boardGet[1])
        const b = storedBoards.get(id)
        return b ? jsonRes({ board: structuredClone(b) }) : jsonRes({ error: 'Not found' }, 404)
      }
      const boardPut = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardPut && method === 'PUT') {
        const id = decodeURIComponent(boardPut[1])
        const body = JSON.parse(String(init?.body ?? '{}')) as { board: SavedBoard }
        storedBoards.set(id, structuredClone(body.board))
        const updated = { ...(storedIdeas.get(id) ?? ideaA), updatedAt: body.board.updatedAt }
        storedIdeas.set(id, updated)
        return jsonRes({ idea: updated })
      }
      const ideaGet = url.match(/^\/api\/eido\/ideas\/([^/]+)$/)
      if (ideaGet && method === 'GET') {
        const id = decodeURIComponent(ideaGet[1])
        const i = storedIdeas.get(id)
        const b = storedBoards.get(id)
        return i && b ? jsonRes({ idea: i, board: structuredClone(b) }) : jsonRes({ error: 'Not found' }, 404)
      }
      if (url.includes('linkup.so') && method === 'GET') {
        const signal = init?.signal
        signal?.addEventListener('abort', () => {
          pollSignalAborted = true
        })
        pollEntered()
        await new Promise<void>((resolve) => {
          releasePoll = resolve
        })
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError')
        }
        return jsonRes({
          status: 'completed',
          output: { answer: 'Original Board paid report landed.', sources: [] },
        })
      }
      return jsonRes({ error: `Unexpected ${method} ${url}` }, 404)
    }))

    try {
      await useGraph.getState().hydrate()
      useGraph.setState((s) => ({
        linkupKeyPresent: true,
        settings: {
          ...s.settings,
          apiKey: 'test-key',
          provider: 'openrouter',
          linkupKey: 'lk-test',
        },
      }))

      const waitPoll = new Promise<void>((resolve) => {
        pollEntered = resolve
      })
      const origResumePromise = resumeResearchRun(sharedAskId)
      await waitPoll

      await useGraph.getState().loadIdea(ideaCopy.id)
      expect(useGraph.getState().currentIdeaId).toBe(ideaCopy.id)

      let copyStreamEntered!: () => void
      const waitCopyStream = new Promise<void>((resolve) => {
        copyStreamEntered = resolve
      })
      const copyRunPromise = runCard(sharedAskId, {
        stream: async (_prompt, opts) => {
          copyStreamEntered()
          return new Promise<string>((_resolve, reject) => {
            opts.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'))
            })
          })
        },
      })
      await waitCopyStream
      cancelAiRun(sharedAskId)

      const copyOutcome = await copyRunPromise
      expect(copyOutcome).toMatchObject({ ok: true, status: 'canceled' })
      expect(pollSignalAborted).toBe(false)

      releasePoll()
      const origOutcome = await origResumePromise
      expect(origOutcome).toMatchObject({ ok: true, status: 'done' })
      const savedA = storedBoards.get(ideaA.id)!
      expect(
        savedA.outputs.flatMap((o) => o.versions).some((v) => v.text.includes('Original Board paid report landed.')),
      ).toBe(true)
      expect(researchJobOf(savedA.cards.find((c) => c.id === sharedAskId))).toBeNull()
    } finally {
      vi.unstubAllGlobals()
      resetStorageBackendForTests()
    }
  })

  it('awaits foreground browser persistence flush before resolving recordCardResearchJob, propagates rejected writes, and rejects missing Ask cards', async () => {
    resetStore()
    const now = '2026-11-03T00:00:00.000Z'
    const ideaA: IdeaSummary = {
      id: 'idea-fg-ack',
      name: 'Foreground Ack Board',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }
    const boardA: SavedBoard = {
      version: 1,
      cards: [
        {
          ...card('ask-fg', 'askAi', { blocks: [{ id: 'afg-b', text: 'Foreground research' }] }),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
      ],
      connections: [],
      outputs: [],
      runs: [],
      updatedAt: now,
    }

    let pausePut = false
    let putStarted!: () => void
    let releasePut!: () => void
    let failPut = false
    let putCount = 0
    let storedBoard = structuredClone(boardA)

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    resetStorageBackendForTests()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      if (url === '/api/eido/status') {
        return jsonRes({ ok: true, dataFile: '/tmp/eido-fg-ack.json', ideaCount: 1, hasUserContent: true })
      }
      if (url === '/api/eido/initial' && method === 'GET') {
        return jsonRes({ idea: ideaA, board: structuredClone(storedBoard), ideas: [ideaA] })
      }
      if (url === `/api/eido/ideas/${ideaA.id}/board` && method === 'PUT') {
        putCount += 1
        if (pausePut) {
          pausePut = false
          putStarted()
          await new Promise<void>((resolve) => {
            releasePut = resolve
          })
        }
        if (failPut) {
          return jsonRes({ error: 'Disk write failed' }, 500)
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { board: SavedBoard }
        storedBoard = structuredClone(body.board)
        return jsonRes({ idea: { ...ideaA, updatedAt: body.board.updatedAt } })
      }
      return jsonRes({ error: `Unexpected ${method} ${url}` }, 404)
    }))

    try {
      await useGraph.getState().hydrate()
      expect(useGraph.getState().currentIdeaId).toBe(ideaA.id)

      pausePut = true
      const waitPut = new Promise<void>((resolve) => {
        putStarted = resolve
      })
      let settled = false
      const ackPromise = useGraph.getState().recordCardResearchJob('ask-fg', 'job-fg-delayed').then(() => {
        settled = true
      })
      await waitPut
      await Promise.resolve()
      expect(settled).toBe(false)
      expect(putCount).toBe(1)

      releasePut()
      await ackPromise
      expect(settled).toBe(true)
      expect(researchJobOf(storedBoard.cards.find((c) => c.id === 'ask-fg'))?.id).toBe('job-fg-delayed')

      failPut = true
      await expect(
        useGraph.getState().recordCardResearchJob('ask-fg', 'job-fg-delayed'),
      ).rejects.toThrow(/500/)

      failPut = false
      await expect(
        useGraph.getState().recordCardResearchJob('ask-missing', 'job-missing-card'),
      ).rejects.toThrow(/not found/i)

      useGraph.setState((s) => ({
        ideas: [
          ...s.ideas,
          {
            id: 'idea-ghost-404',
            name: 'Ghost Board',
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
          },
        ],
      }))
      await expect(
        useGraph.getState().recordCardResearchJob('ask-fg', 'job-ghost-404', 'idea-ghost-404'),
      ).rejects.toThrow(/could not be persisted/i)

      useGraph.setState({ currentIdeaId: null })
      await expect(
        useGraph.getState().recordCardResearchJob('ask-fg', 'job-fg-delayed'),
      ).rejects.toThrow(/no active board/i)

      useGraph.setState({ hydrated: false, currentIdeaId: ideaA.id })
      await expect(
        useGraph.getState().recordCardResearchJob('ask-fg', 'job-fg-delayed'),
      ).rejects.toThrow(/not hydrated/i)
    } finally {
      vi.unstubAllGlobals()
      resetStorageBackendForTests()
    }
  })

  it('aborts runGroupCompression with plan-changed when the user switches to a duplicate Board during access resolution', async () => {
    resetStore()
    const groupCard: Card = {
      id: 'group-shared',
      kind: 'group',
      title: 'Shared Group',
      blocks: [{ id: 'g-b', text: '' }],
      position: { x: 0, y: 0 },
    }
    const memberA: Card = {
      ...card('member-1', 'note', { blocks: [{ id: 'm1-b', text: 'Board A member text' }] }),
      groupId: groupCard.id,
    }
    const memberB: Card = {
      ...card('member-1', 'note', { blocks: [{ id: 'm1-b', text: 'Board B duplicate member text' }] }),
      groupId: groupCard.id,
    }

    useGraph.setState({
      currentIdeaId: 'idea-group-a',
      cards: [groupCard, memberA],
      connections: [],
      outputs: [],
      runs: [],
      settings: {
        ...useGraph.getState().settings,
        apiKey: 'test-key',
        provider: 'openrouter',
      },
    })

    let accessEntered!: () => void
    let releaseAccess!: () => void
    const waitAccess = new Promise<void>((resolve) => {
      accessEntered = resolve
    })
    const realResolve = aiAccess.resolveEngineAiAccess
    const accessSpy = vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementation(async (req) => {
      accessEntered()
      await new Promise<void>((resolve) => {
        releaseAccess = resolve
      })
      return realResolve(req)
    })

    const streamSpy = vi.fn(async () => 'Should never run')
    try {
      const compressionPromise = runGroupCompression(groupCard.id, { stream: streamSpy })
      await waitAccess

      useGraph.setState({
        currentIdeaId: 'idea-group-b',
        cards: [structuredClone(groupCard), memberB],
        connections: [],
        outputs: [],
        runs: [],
      })
      releaseAccess()

      const outcome = await compressionPromise
      expect(outcome).toMatchObject({
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
      })
      expect(streamSpy).not.toHaveBeenCalled()
      expect(useGraph.getState().runs).toEqual([])
      expect(useGraph.getState().outputs).toEqual([])
    } finally {
      accessSpy.mockRestore()
    }
  })

  it('refuses to overwrite a standing researchJob on CAS 409 retry or IndexedDB transform while keeping same-ID replay idempotent', async () => {
    resetStore()
    const baseTime = '2026-11-04T00:00:00.000Z'
    const ideaA: IdeaSummary = {
      id: 'idea-cas-job',
      name: 'Board A',
      createdAt: baseTime,
      updatedAt: baseTime,
      lastOpenedAt: baseTime,
    }
    const ideaB: IdeaSummary = {
      id: 'idea-cas-other',
      name: 'Board B',
      createdAt: baseTime,
      updatedAt: baseTime,
      lastOpenedAt: baseTime,
    }
    let storedBoardA: SavedBoard = {
      version: 1,
      cards: [
        {
          ...card('ask-a', 'askAi', { blocks: [{ id: 'aa-b', text: 'Research A' }] }),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
      ],
      connections: [],
      outputs: [],
      runs: [],
      updatedAt: baseTime,
    }
    const j2SubmittedAt = '2026-11-04T00:00:02.000Z'
    let injectedJ2 = false
    let putAttempts = 0

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    resetStorageBackendForTests()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      if (url === '/api/eido/status') {
        return jsonRes({ ok: true, dataFile: '/tmp/eido-cas-job.json', ideaCount: 2, hasUserContent: true })
      }
      if (url === `/api/eido/ideas/${ideaA.id}/board` && method === 'GET') {
        const snapshot = structuredClone(storedBoardA)
        if (!injectedJ2) {
          injectedJ2 = true
          const ask = storedBoardA.cards.find((c) => c.id === 'ask-a')!
          ask.meta = {
            ...ask.meta,
            researchJob: { id: 'job-j2', submittedAt: j2SubmittedAt },
          }
          storedBoardA.updatedAt = j2SubmittedAt
        }
        return jsonRes({ board: snapshot })
      }
      if (url === `/api/eido/ideas/${ideaA.id}/board` && method === 'PUT') {
        putAttempts += 1
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          board: SavedBoard
          expectedUpdatedAt?: string
        }
        if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== storedBoardA.updatedAt) {
          return jsonRes({ error: 'Board changed concurrently' }, 409)
        }
        const nextTs = '2026-11-04T00:00:05.000Z'
        storedBoardA = { ...structuredClone(body.board), updatedAt: nextTs }
        return jsonRes({ idea: { ...ideaA, updatedAt: nextTs } })
      }
      return jsonRes({ error: `Unexpected ${method} ${url}` }, 404)
    }))

    try {
      useGraph.setState({
        currentIdeaId: ideaB.id,
        ideas: [ideaA, ideaB],
        cards: [card('note-b', 'note')],
        connections: [],
        outputs: [],
        runs: [],
        hydrated: true,
      })

      await expect(
        useGraph.getState().recordCardResearchJob('ask-a', 'job-j1', ideaA.id),
      ).rejects.toThrow(/already holds standing research job job-j2/i)
      expect(putAttempts).toBe(1)
      expect(researchJobOf(storedBoardA.cards.find((c) => c.id === 'ask-a'))).toEqual({
        id: 'job-j2',
        submittedAt: j2SubmittedAt,
      })

      await expect(
        useGraph.getState().recordCardResearchJob('ask-a', 'job-j2', ideaA.id),
      ).resolves.toBeUndefined()
      expect(researchJobOf(storedBoardA.cards.find((c) => c.id === 'ask-a'))).toEqual({
        id: 'job-j2',
        submittedAt: j2SubmittedAt,
      })
    } finally {
      vi.unstubAllGlobals()
      resetStorageBackendForTests()
    }
  })

  it('persists full accumulated digest text on cross-Board group compression even when a mid-stream chunk PUT fails', async () => {
    resetStore()
    const now = '2026-11-05T00:00:00.000Z'
    const ideaA: IdeaSummary = {
      id: 'idea-grp-a',
      name: 'Group Board A',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }
    const ideaB: IdeaSummary = {
      id: 'idea-grp-b',
      name: 'Other Board B',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    }
    const groupCard: Card = {
      id: 'group-bg',
      kind: 'group',
      title: 'Background Group',
      blocks: [{ id: 'gb-b', text: '' }],
      position: { x: 0, y: 0 },
    }
    const memberCard: Card = {
      ...card('member-bg', 'note', { blocks: [{ id: 'mb-b', text: 'Source fact for group digest.' }] }),
      groupId: groupCard.id,
    }
    const storedIdeas = new Map<string, IdeaSummary>([
      [ideaA.id, ideaA],
      [ideaB.id, ideaB],
    ])
    const storedBoards = new Map<string, SavedBoard>([
      [
        ideaA.id,
        {
          version: 1,
          cards: [groupCard, memberCard],
          connections: [],
          outputs: [],
          runs: [],
          updatedAt: now,
        },
      ],
      [
        ideaB.id,
        {
          version: 1,
          cards: [card('note-b', 'note', { blocks: [{ id: 'nb-b', text: 'Board B note' }] })],
          connections: [],
          outputs: [],
          runs: [],
          updatedAt: now,
        },
      ],
    ])

    let bgChunkPutCount = 0
    let failFinalSettleRunId: string | null = null
    let rejectedFinalSettlePuts = 0
    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })

    resetStorageBackendForTests()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      if (url === '/api/eido/status') {
        return jsonRes({ ok: true, dataFile: '/tmp/eido-grp.json', ideaCount: 2, hasUserContent: true })
      }
      if (url === '/api/eido/initial' && method === 'GET') {
        return jsonRes({
          idea: ideaA,
          board: structuredClone(storedBoards.get(ideaA.id)!),
          ideas: [...storedIdeas.values()],
        })
      }
      if (url === '/api/eido/ideas' && method === 'GET') {
        return jsonRes({ ideas: [...storedIdeas.values()] })
      }
      const boardGet = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardGet && method === 'GET') {
        const id = decodeURIComponent(boardGet[1])
        const b = storedBoards.get(id)
        return b ? jsonRes({ board: structuredClone(b) }) : jsonRes({ error: 'Not found' }, 404)
      }
      const boardPut = url.match(/^\/api\/eido\/ideas\/([^/]+)\/board$/)
      if (boardPut && method === 'PUT') {
        const id = decodeURIComponent(boardPut[1])
        const body = JSON.parse(String(init?.body ?? '{}')) as { board: SavedBoard; ifExists?: boolean }
        if (id === ideaA.id && body.ifExists) {
          const isFinalSettle = failFinalSettleRunId !== null
            ? body.board.runs.some((r) => r.id === failFinalSettleRunId && r.status === 'done')
            : body.board.runs.some((r) => r.status === 'done')
          if (isFinalSettle && failFinalSettleRunId !== null) {
            rejectedFinalSettlePuts += 1
            return jsonRes({ error: 'Simulated final settlement failure' }, 500)
          }
          if (!isFinalSettle) {
            bgChunkPutCount += 1
            if (bgChunkPutCount === 2) {
              return jsonRes({ error: 'Simulated mid-stream chunk write failure' }, 500)
            }
          }
        }
        storedBoards.set(id, structuredClone(body.board))
        const updated = { ...(storedIdeas.get(id) ?? ideaA), updatedAt: body.board.updatedAt }
        storedIdeas.set(id, updated)
        return jsonRes({ idea: updated })
      }
      const ideaGet = url.match(/^\/api\/eido\/ideas\/([^/]+)$/)
      if (ideaGet && method === 'GET') {
        const id = decodeURIComponent(ideaGet[1])
        const i = storedIdeas.get(id)
        const b = storedBoards.get(id)
        return i && b ? jsonRes({ idea: i, board: structuredClone(b) }) : jsonRes({ error: 'Not found' }, 404)
      }
      return jsonRes({ error: `Unexpected ${method} ${url}` }, 404)
    }))

    try {
      await useGraph.getState().hydrate()
      useGraph.setState((s) => ({
        settings: { ...s.settings, apiKey: 'test-key', provider: 'openrouter' },
      }))

      let streamEntered!: () => void
      let releaseStream!: () => void
      const waitStream = new Promise<void>((resolve) => {
        streamEntered = resolve
      })

      const compressionPromise = runGroupCompression(groupCard.id, {
        stream: async (_instruction, opts) => {
          streamEntered()
          await new Promise<void>((resolve) => {
            releaseStream = resolve
          })
          opts.onChunk('one ')
          await useGraph.getState().flushBackgroundIdeaWrites(ideaA.id)
          opts.onChunk('two ')
          opts.onChunk('three')
          return 'one two three'
        },
      })
      await waitStream

      await useGraph.getState().loadIdea(ideaB.id)
      expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)

      releaseStream()
      const outcome = await compressionPromise
      expect(outcome).toMatchObject({ ok: true, status: 'done' })

      const savedA = storedBoards.get(ideaA.id)!
      const digestVersion = savedA.outputs.flatMap((o) => o.versions)[0]
      expect(digestVersion?.text).toBe('one two three')
      expect(savedA.runs[0]?.status).toBe('done')
      expect(bgChunkPutCount).toBeGreaterThanOrEqual(2)

      await useGraph.getState().loadIdea(ideaA.id)
      let streamEntered2!: () => void
      let releaseStream2!: () => void
      const waitStream2 = new Promise<void>((resolve) => {
        streamEntered2 = resolve
      })
      const failingCompression = runGroupCompression(groupCard.id, {
        stream: async (_instruction, opts) => {
          streamEntered2()
          await new Promise<void>((resolve) => {
            releaseStream2 = resolve
          })
          opts.onChunk('partial')
          return 'partial'
        },
      })
      await waitStream2
      failFinalSettleRunId = useGraph.getState().runs[useGraph.getState().runs.length - 1]!.id
      await useGraph.getState().loadIdea(ideaB.id)
      releaseStream2()
      const failedOutcome = await failingCompression
      expect(failedOutcome).toMatchObject({ ok: false, reason: 'failed' })
      expect(rejectedFinalSettlePuts).toBe(1)
      const secondRun = storedBoards.get(ideaA.id)?.runs.find((r) => r.id === failFinalSettleRunId)
      expect(secondRun?.status).not.toBe('done')

      const savedAfterFail = storedBoards.get(ideaA.id)!
      const partialDigestKey = groupDigestCacheKey(savedAfterFail, groupCard, [memberCard], 'default/model')
      const truncatedBoard: SavedBoard = {
        ...savedAfterFail,
        outputs: [
          {
            id: 'out-trunc',
            resultCardId: groupCard.id,
            chosenVersionId: 'ver-trunc',
            versions: [
              {
                id: 'ver-trunc',
                number: 1,
                text: 'one three',
                createdAt: now,
                fromRunId: 'run-trunc',
                digestKey: partialDigestKey,
              },
            ],
          },
        ],
        runs: [
          {
            id: 'run-trunc',
            startedAt: now,
            askAiCardId: groupCard.id,
            model: 'default/model',
            usedCardIds: [memberCard.id],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: '',
            status: 'running',
            producedVersionId: 'ver-trunc',
            kind: 'groupDigest',
          },
        ],
      }
      expect(isDigestCurrent(truncatedBoard.outputs[0], partialDigestKey, truncatedBoard.runs)).toBe(false)
    } finally {
      failFinalSettleRunId = null
      vi.unstubAllGlobals()
      resetStorageBackendForTests()
    }
  })

  it('rejects empty or whitespace-only group digest completion and leaves the digest stale', async () => {
    resetStore()
    const groupCard: Card = {
      id: 'group-empty-digest',
      kind: 'group',
      title: 'Empty Digest Group',
      blocks: [{ id: 'ged-b', text: '' }],
      position: { x: 0, y: 0 },
    }
    const memberCard: Card = {
      ...card('member-empty', 'note', { blocks: [{ id: 'me-b', text: 'Member fact.' }] }),
      groupId: groupCard.id,
    }
    useGraph.setState({
      currentIdeaId: 'idea-empty-digest',
      cards: [groupCard, memberCard],
      connections: [],
      outputs: [],
      runs: [],
      settings: {
        ...useGraph.getState().settings,
        apiKey: 'test-key',
        provider: 'openrouter',
      },
    })

    const outcome = await runGroupCompression(groupCard.id, {
      stream: async (_instruction, opts) => {
        opts.onChunk('   \n  ')
        return '   \n  '
      },
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'failed' })
    const boardSnap = useGraph.getState().snapshot()
    const key = groupDigestCacheKey(boardSnap, groupCard, [memberCard], 'default/model')
    const out = boardSnap.outputs.find((o) => o.resultCardId === groupCard.id)
    expect(isDigestCurrent(out, key, boardSnap.runs)).toBe(false)
    expect(boardSnap.runs[0]?.status).toBe('failed')

    const begun = useGraph.getState().beginGroupDigestRun(groupCard.id, {
      text: 'Compress',
      model: 'default/model',
      usedCardIds: [memberCard.id],
      usedConnectionIds: [],
      digestKey: key,
    })
    await expect(
      useGraph.getState().finishRun(begun.runId, undefined, { finalText: '   ' }),
    ).rejects.toThrow(/empty text/i)
    const afterDirectSnap = useGraph.getState().snapshot()
    expect(
      isDigestCurrent(
        afterDirectSnap.outputs.find((o) => o.resultCardId === groupCard.id),
        key,
        afterDirectSnap.runs,
      ),
    ).toBe(false)
  })
})
