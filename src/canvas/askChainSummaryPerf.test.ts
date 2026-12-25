// @vitest-environment jsdom

import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chainRunPreview, willRunCount } from '../brain/chainStaleness'
import { createSourceContextSnapshot } from '../brain/sourceContext'
import {
  connectionAdjacencyBuildCountForTests,
  resetConnectionAdjacencyBuildCountForTests,
} from '../graph/graphHelpers'
import { useGraph } from '../graph/store'
import type { Card, Connection, Output, RunRecord, SavedBoard } from '../graph/types'
import {
  askChainSummaryDagStepCountForTests,
  askChainSummaryFreshnessEvalCountForTests,
  askChainSummaryTopologyBuildCountForTests,
  resetAskChainSummaryCacheForTests,
  resetAskChainSummaryPerfCountersForTests,
  selectAskChainSummary,
  useAskChainSummary,
  type AskChainSummary,
} from './graphSelectors'

type ChainFixture = {
  board: SavedBoard
  askIds: string[]
  resultIds: string[]
  noteIds: string[]
  versionIds: string[]
  unrelatedNoteId: string
  unrelatedResultId: string
  unrelatedVersionId: string
}

function makeCard(id: string, kind: Card['kind'], text: string, extra?: Partial<Card>): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-blk`, text }],
    position: { x: 0, y: 0 },
    ...extra,
  }
}

function makeConnection(id: string, fromCardId: string, toCardId: string): Connection {
  return {
    id,
    from: { cardId: fromCardId },
    to: { cardId: toCardId },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
  }
}

function buildChainFixture(length: number): ChainFixture {
  const cards: Card[] = []
  const connections: Connection[] = []
  const outputs: Output[] = []
  const runs: RunRecord[] = []
  const askIds: string[] = []
  const resultIds: string[] = []
  const noteIds: string[] = []
  const versionIds: string[] = []

  const unrelatedNoteId = 'note-unrelated'
  const unrelatedAskId = 'ask-unrelated'
  const unrelatedResultId = 'result-unrelated'
  const unrelatedVersionId = 'ver-unrelated'
  cards.push(
    makeCard(unrelatedNoteId, 'note', 'Scratch note outside the chain'),
    makeCard(unrelatedAskId, 'askAi', 'Unrelated ask', { model: 'model-a' }),
    makeCard(unrelatedResultId, 'result', ''),
  )
  connections.push(makeConnection('conn-unrelated-res', unrelatedAskId, unrelatedResultId))
  outputs.push({
    id: 'out-unrelated',
    resultCardId: unrelatedResultId,
    chosenVersionId: unrelatedVersionId,
    versions: [
      {
        id: unrelatedVersionId,
        number: 1,
        text: 'Initial unrelated output',
        createdAt: '2026-09-01T00:00:00.000Z',
        fromRunId: 'run-unrelated',
      },
    ],
  })
  runs.push({
    id: 'run-unrelated',
    startedAt: '2026-09-01T00:00:00.000Z',
    finishedAt: '2026-09-01T00:00:01.000Z',
    askAiCardId: unrelatedAskId,
    model: 'model-a',
    usedCardIds: [],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: '',
    status: 'done',
    producedVersionId: unrelatedVersionId,
  })

  for (let i = 1; i <= length; i += 1) {
    const askId = `ask-${i}`
    const resultId = `result-${i}`
    askIds.push(askId)
    resultIds.push(resultId)

    if (i === 1 || i === Math.floor(length / 2)) {
      const noteId = `note-${i}`
      noteIds.push(noteId)
      cards.push(makeCard(noteId, 'note', `Seed input for step ${i}`))
      connections.push(makeConnection(`conn-note-${i}`, noteId, askId))
    }

    cards.push(makeCard(askId, 'askAi', `Question ${i}`, { model: 'model-a' }))
    cards.push(makeCard(resultId, 'result', ''))
    connections.push(makeConnection(`conn-ask-res-${i}`, askId, resultId))
    if (i > 1) {
      connections.push(makeConnection(`conn-res-ask-${i - 1}-${i}`, `result-${i - 1}`, askId))
    }
  }

  const draftBoard: SavedBoard = {
    version: 1,
    cards,
    connections,
    outputs,
    runs,
    updatedAt: '',
  }

  for (let i = 1; i <= length; i += 1) {
    const askId = `ask-${i}`
    const resultId = `result-${i}`
    const versionId = `ver-${i}`
    const runId = `run-${i}`
    versionIds.push(versionId)

    const sourceRefs: { cardId: string }[] = [{ cardId: askId }]
    if (i === 1 || i === Math.floor(length / 2)) sourceRefs.push({ cardId: `note-${i}` })
    if (i > 1) sourceRefs.push({ cardId: `result-${i - 1}` })

    const sourceContext = createSourceContextSnapshot(draftBoard, sourceRefs)
    outputs.push({
      id: `out-${i}`,
      resultCardId: resultId,
      chosenVersionId: versionId,
      versions: [
        {
          id: versionId,
          number: 1,
          text: `Answer ${i}`,
          createdAt: '2026-09-01T00:00:00.000Z',
          fromRunId: runId,
          sourceContext,
        },
      ],
    })
    runs.push({
      id: runId,
      startedAt: '2026-09-01T00:00:00.000Z',
      finishedAt: '2026-09-01T00:00:01.000Z',
      askAiCardId: askId,
      model: 'model-a',
      usedCardIds: sourceRefs.map((ref) => ref.cardId),
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
      compiledInstruction: '',
      status: 'done',
      producedVersionId: versionId,
    })
  }

  return {
    board: {
      version: 1,
      cards,
      connections,
      outputs,
      runs,
      updatedAt: '',
    },
    askIds,
    resultIds,
    noteIds,
    versionIds,
    unrelatedNoteId,
    unrelatedResultId,
    unrelatedVersionId,
  }
}

function loadBoardIntoStore(board: SavedBoard): void {
  useGraph.setState({
    cards: board.cards,
    connections: board.connections,
    outputs: board.outputs,
    runs: board.runs,
    compactionSummaries: [],
    selection: null,
    selectedCardIds: [],
    lastBoardChange: null,
    boardChangeSeq: 0,
    saveState: 'saved',
    hydrated: false,
    keyPromptOpen: false,
    linkupKeyPresent: false,
    settings: {
      ...useGraph.getState().settings,
      provider: 'openrouter',
      linkupKey: '',
    },
  })
}

function oracleSummary(askId: string): AskChainSummary {
  const state = useGraph.getState()
  const graph = state.graph()
  const card = graph.cardById(askId)
  if (!card || card.kind !== 'askAi' || graph.incomingConnections(askId).length === 0) {
    return { isChain: false, willRunCount: 1 }
  }
  const board: SavedBoard = {
    version: 1,
    cards: state.cards,
    connections: state.connections,
    outputs: state.outputs,
    runs: state.runs,
    updatedAt: '',
  }
  const statuses = chainRunPreview(board, askId, {
    provider: state.settings.provider,
    linkupKey: state.settings.linkupKey,
    linkupKeyPresent: state.linkupKeyPresent,
  })
  return {
    isChain: statuses.length > 1,
    willRunCount: willRunCount(statuses),
  }
}

describe('useAskChainSummary correctness and 100-Ask performance', () => {
  beforeEach(() => {
    resetAskChainSummaryCacheForTests()
    resetAskChainSummaryPerfCountersForTests()
    resetConnectionAdjacencyBuildCountForTests()
  })

  afterEach(() => {
    cleanup()
  })

  it('matches chainRunPreview oracle across standalone, fresh, stale, paid-research, diamond, and cyclic graphs', () => {
    const fixture = buildChainFixture(6)
    loadBoardIntoStore(fixture.board)

    const verifyAllMatchOracle = (ids: readonly string[]) => {
      const state = useGraph.getState()
      for (const id of ids) {
        expect(selectAskChainSummary(state, id)).toEqual(oracleSummary(id))
      }
    }

    expect(selectAskChainSummary(useGraph.getState(), 'ask-unrelated')).toEqual({
      isChain: false,
      willRunCount: 1,
    })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-1')).toEqual({
      isChain: false,
      willRunCount: 1,
    })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-6')).toEqual({
      isChain: true,
      willRunCount: 1,
    })
    verifyAllMatchOracle(['ask-unrelated', ...fixture.askIds])

    useGraph.getState().setCardText('note-3', 'Edited mid-chain seed')
    expect(selectAskChainSummary(useGraph.getState(), 'ask-3')).toEqual({
      isChain: true,
      willRunCount: 1,
    })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-4')).toEqual({
      isChain: true,
      willRunCount: 2,
    })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-6')).toEqual({
      isChain: true,
      willRunCount: 4,
    })
    verifyAllMatchOracle(['ask-unrelated', ...fixture.askIds])

    useGraph.setState((s) => ({
      linkupKeyPresent: true,
      settings: { ...s.settings, provider: 'openrouter' },
    }))
    useGraph.getState().setCardReach('ask-4', 'research')
    verifyAllMatchOracle(['ask-unrelated', ...fixture.askIds])
    expect(selectAskChainSummary(useGraph.getState(), 'ask-5')).toEqual({
      isChain: true,
      willRunCount: 2,
    })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-6')).toEqual({
      isChain: true,
      willRunCount: 2,
    })

    useGraph.getState().setCardAiModel('ask-2', 'model-b', 'openrouter')
    verifyAllMatchOracle(['ask-unrelated', ...fixture.askIds])

    const diamondBoard: SavedBoard = {
      version: 1,
      cards: [
        makeCard('note-root', 'note', 'root'),
        makeCard('ask-a', 'askAi', 'A'),
        makeCard('res-a', 'result', ''),
        makeCard('ask-b', 'askAi', 'B'),
        makeCard('res-b', 'result', ''),
        makeCard('ask-c', 'askAi', 'C'),
        makeCard('res-c', 'result', ''),
        makeCard('ask-d', 'askAi', 'D'),
        makeCard('res-d', 'result', ''),
        makeCard('ask-e', 'askAi', 'E'),
      ],
      connections: [
        makeConnection('c0', 'note-root', 'ask-a'),
        makeConnection('c1', 'ask-a', 'res-a'),
        makeConnection('c2', 'res-a', 'ask-b'),
        makeConnection('c3', 'ask-b', 'res-b'),
        makeConnection('c4', 'res-a', 'ask-c'),
        makeConnection('c5', 'ask-c', 'res-c'),
        makeConnection('c6', 'res-b', 'ask-d'),
        makeConnection('c7', 'res-c', 'ask-d'),
        makeConnection('c8', 'ask-d', 'res-d'),
        makeConnection('c9', 'res-d', 'ask-e'),
      ],
      outputs: [],
      runs: [],
      updatedAt: '',
    }
    loadBoardIntoStore(diamondBoard)
    verifyAllMatchOracle(['ask-a', 'ask-b', 'ask-c', 'ask-d', 'ask-e'])
    expect(selectAskChainSummary(useGraph.getState(), 'ask-d')).toEqual({
      isChain: true,
      willRunCount: 4,
    })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-e')).toEqual({
      isChain: true,
      willRunCount: 5,
    })

    const cycleBoard: SavedBoard = {
      version: 1,
      cards: [
        makeCard('ask-a', 'askAi', 'A'),
        makeCard('res-a', 'result', ''),
        makeCard('ask-b', 'askAi', 'B'),
        makeCard('res-b', 'result', ''),
        makeCard('ask-c', 'askAi', 'C'),
      ],
      connections: [
        makeConnection('c1', 'ask-a', 'res-a'),
        makeConnection('c2', 'res-a', 'ask-b'),
        makeConnection('c3', 'ask-b', 'res-b'),
        makeConnection('c4', 'res-b', 'ask-a'),
        makeConnection('c5', 'res-b', 'ask-c'),
      ],
      outputs: [],
      runs: [],
      updatedAt: '',
    }
    loadBoardIntoStore(cycleBoard)
    verifyAllMatchOracle(['ask-a', 'ask-b', 'ask-c'])

    const groupCards: Card[] = [
      makeCard('grp-1', 'group', 'Research group'),
      makeCard('member-1', 'note', 'Member 1', { groupId: 'grp-1' }),
      makeCard('loose-note', 'note', 'Loose note'),
      makeCard('ask-g1', 'askAi', 'Summarize group', { model: 'model-a' }),
      makeCard('res-g1', 'result', ''),
      makeCard('ask-g2', 'askAi', 'Follow-up ask', { model: 'model-a' }),
    ]
    const groupConns: Connection[] = [
      makeConnection('cg1', 'grp-1', 'ask-g1'),
      makeConnection('cg2', 'ask-g1', 'res-g1'),
      makeConnection('cg3', 'res-g1', 'ask-g2'),
    ]
    const groupDraft: SavedBoard = {
      version: 1,
      cards: groupCards,
      connections: groupConns,
      outputs: [],
      runs: [],
      updatedAt: '',
    }
    const groupSourceContext = createSourceContextSnapshot(groupDraft, [
      { cardId: 'ask-g1' },
      { cardId: 'grp-1', groupMode: 'full' },
    ])
    const groupBoard: SavedBoard = {
      ...groupDraft,
      outputs: [
        {
          id: 'out-g1',
          resultCardId: 'res-g1',
          chosenVersionId: 'ver-g1',
          versions: [
            {
              id: 'ver-g1',
              number: 1,
              text: 'Group summary',
              createdAt: '2026-09-01T00:00:00.000Z',
              fromRunId: 'run-g1',
              sourceContext: groupSourceContext,
            },
          ],
        },
      ],
      runs: [
        {
          id: 'run-g1',
          startedAt: '2026-09-01T00:00:00.000Z',
          finishedAt: '2026-09-01T00:00:01.000Z',
          askAiCardId: 'ask-g1',
          model: 'model-a',
          usedCardIds: ['grp-1', 'member-1'],
          usedConnectionIds: ['cg1'],
          modIds: [],
          appliedMods: [],
          compiledInstruction: '',
          status: 'done',
          producedVersionId: 'ver-g1',
        },
      ],
    }
    loadBoardIntoStore(groupBoard)
    expect(selectAskChainSummary(useGraph.getState(), 'ask-g2')).toEqual({
      isChain: true,
      willRunCount: 1,
    })
    verifyAllMatchOracle(['ask-g1', 'ask-g2'])

    useGraph.getState().addCardToGroup('loose-note', 'grp-1')
    expect(selectAskChainSummary(useGraph.getState(), 'ask-g2')).toEqual({
      isChain: true,
      willRunCount: 2,
    })
    verifyAllMatchOracle(['ask-g1', 'ask-g2'])
  })

  it('refreshes provider-qualified freshness after card and Idea provider changes', () => {
    const fixture = buildChainFixture(3)
    loadBoardIntoStore(fixture.board)
    expect(selectAskChainSummary(useGraph.getState(), 'ask-3').willRunCount).toBe(1)
    useGraph.setState({ cards: useGraph.getState().cards.map((card) => (
      card.id === 'ask-1' ? { ...card, meta: { aiProvider: 'codex' } } : card
    )) })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-3').willRunCount).toBe(3)
    useGraph.setState({ cards: fixture.board.cards })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-3').willRunCount).toBe(1)
    useGraph.setState({ settings: { ...useGraph.getState().settings, provider: 'claude-code' } })
    expect(selectAskChainSummary(useGraph.getState(), 'ask-3').willRunCount).toBe(3)
  })

  it('eliminates O(N^2) rescans across 100 mounted Ask cards on unrelated edits, streaming, and mid-chain edits', () => {
    const fixture = buildChainFixture(100)
    loadBoardIntoStore(fixture.board)

    const renderCounts = new Map<string, number>()
    const latestSummaries = new Map<string, AskChainSummary>()

    const AskFootProbe = React.memo(function AskFootProbe({ askId }: { askId: string }) {
      const summary = useAskChainSummary(askId)
      renderCounts.set(askId, (renderCounts.get(askId) ?? 0) + 1)
      latestSummaries.set(askId, summary)
      return null
    })

    function MountedChainBoard() {
      return React.createElement(
        React.Fragment,
        null,
        ...fixture.askIds.map((askId) =>
          React.createElement(AskFootProbe, { key: askId, askId }),
        ),
      )
    }

    resetAskChainSummaryPerfCountersForTests()
    resetConnectionAdjacencyBuildCountForTests()
    const mountStart = performance.now()
    render(React.createElement(MountedChainBoard))
    const mountMs = performance.now() - mountStart

    expect(askChainSummaryTopologyBuildCountForTests()).toBe(1)
    expect(askChainSummaryFreshnessEvalCountForTests()).toBe(99)
    expect(askChainSummaryDagStepCountForTests()).toBe(101)
    expect(connectionAdjacencyBuildCountForTests()).toBe(0)
    expect(latestSummaries.get('ask-1')).toEqual({ isChain: false, willRunCount: 1 })
    expect(latestSummaries.get('ask-100')).toEqual({ isChain: true, willRunCount: 1 })

    const resetRenders = () => {
      for (const askId of fixture.askIds) renderCounts.set(askId, 0)
    }
    const totalRenders = () => {
      let sum = 0
      for (const count of renderCounts.values()) sum += count
      return sum
    }

    resetRenders()
    resetAskChainSummaryPerfCountersForTests()
    resetConnectionAdjacencyBuildCountForTests()
    const unrelatedEditStart = performance.now()
    act(() => {
      for (let step = 1; step <= 20; step += 1) {
        useGraph.getState().setCardText(fixture.unrelatedNoteId, `Typing unrelated edit ${step}`)
      }
    })
    const unrelatedEditMs = performance.now() - unrelatedEditStart

    expect(askChainSummaryTopologyBuildCountForTests()).toBe(0)
    expect(askChainSummaryFreshnessEvalCountForTests()).toBe(0)
    expect(askChainSummaryDagStepCountForTests()).toBe(0)
    expect(connectionAdjacencyBuildCountForTests()).toBe(0)
    expect(totalRenders()).toBe(0)

    act(() => {
      useGraph.setState((state) => ({
        runs: state.runs
          .filter((run) => run.producedVersionId !== fixture.versionIds[49])
          .map((run) => (
            run.producedVersionId === fixture.unrelatedVersionId
            || run.producedVersionId === fixture.versionIds[99]
              ? { ...run, status: 'running' as const, finishedAt: undefined }
              : run
          )),
      }))
    })
    resetRenders()
    resetAskChainSummaryPerfCountersForTests()
    resetConnectionAdjacencyBuildCountForTests()
    const leafStreamStart = performance.now()
    act(() => {
      for (let chunk = 1; chunk <= 25; chunk += 1) {
        useGraph.getState().appendVersionText(fixture.unrelatedVersionId, ` chunk-${chunk}`)
        useGraph.getState().appendVersionText(fixture.versionIds[99]!, ` tail-${chunk}`)
      }
    })
    const leafStreamMs = performance.now() - leafStreamStart

    expect(askChainSummaryTopologyBuildCountForTests()).toBe(0)
    expect(askChainSummaryFreshnessEvalCountForTests()).toBe(0)
    expect(askChainSummaryDagStepCountForTests()).toBe(0)
    expect(connectionAdjacencyBuildCountForTests()).toBe(0)
    expect(totalRenders()).toBe(0)

    resetRenders()
    resetAskChainSummaryPerfCountersForTests()
    resetConnectionAdjacencyBuildCountForTests()
    act(() => {
      useGraph.getState().appendVersionText(fixture.versionIds[49]!, ' first-stream-chunk')
    })
    expect(askChainSummaryTopologyBuildCountForTests()).toBe(0)
    expect(askChainSummaryFreshnessEvalCountForTests()).toBe(1)
    expect(askChainSummaryDagStepCountForTests()).toBe(49)
    expect(latestSummaries.get('ask-51')).toEqual({ isChain: true, willRunCount: 1 })
    expect(latestSummaries.get('ask-52')).toEqual({ isChain: true, willRunCount: 2 })
    expect(latestSummaries.get('ask-100')).toEqual({ isChain: true, willRunCount: 50 })

    resetRenders()
    resetAskChainSummaryPerfCountersForTests()
    resetConnectionAdjacencyBuildCountForTests()
    const midStreamStart = performance.now()
    act(() => {
      for (let chunk = 2; chunk <= 30; chunk += 1) {
        useGraph.getState().appendVersionText(fixture.versionIds[49]!, ` chunk-${chunk}`)
      }
    })
    const midStreamMs = performance.now() - midStreamStart

    expect(askChainSummaryTopologyBuildCountForTests()).toBe(0)
    expect(askChainSummaryFreshnessEvalCountForTests()).toBe(29)
    expect(askChainSummaryDagStepCountForTests()).toBe(0)
    expect(connectionAdjacencyBuildCountForTests()).toBe(0)
    expect(totalRenders()).toBe(0)

    const freshFixture = buildChainFixture(100)
    act(() => {
      loadBoardIntoStore(freshFixture.board)
    })
    resetRenders()
    resetAskChainSummaryPerfCountersForTests()
    resetConnectionAdjacencyBuildCountForTests()
    const midEditStart = performance.now()
    act(() => {
      useGraph.getState().setCardText('note-50', 'Edited step 50 seed note')
    })
    const midEditMs = performance.now() - midEditStart

    expect(askChainSummaryTopologyBuildCountForTests()).toBe(0)
    expect(askChainSummaryFreshnessEvalCountForTests()).toBe(1)
    expect(askChainSummaryDagStepCountForTests()).toBe(50)
    expect(connectionAdjacencyBuildCountForTests()).toBe(0)
    for (let i = 1; i <= 50; i += 1) {
      expect(renderCounts.get(`ask-${i}`)).toBe(0)
      expect(latestSummaries.get(`ask-${i}`)).toEqual({
        isChain: i > 1,
        willRunCount: 1,
      })
    }
    for (let i = 51; i <= 100; i += 1) {
      expect(renderCounts.get(`ask-${i}`)).toBe(1)
      expect(latestSummaries.get(`ask-${i}`)).toEqual({
        isChain: true,
        willRunCount: i - 49,
      })
    }

    let connectionElementReads = 0
    const trackedConnections = new Proxy(freshFixture.board.connections, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          connectionElementReads += 1
        }
        return Reflect.get(target, prop, receiver)
      },
    })
    const trackedBoard: SavedBoard = {
      ...freshFixture.board,
      connections: trackedConnections,
    }
    resetConnectionAdjacencyBuildCountForTests()
    const directPreviewStart = performance.now()
    for (const askId of freshFixture.askIds) {
      const statuses = chainRunPreview(trackedBoard, askId)
      expect(statuses.length).toBeGreaterThan(0)
    }
    const directPreviewMs = performance.now() - directPreviewStart

    expect(connectionAdjacencyBuildCountForTests()).toBe(1)
    expect(connectionElementReads).toBe(freshFixture.board.connections.length)

    console.log(
      `[100-Ask benchmark] mount=${mountMs.toFixed(2)}ms ` +
      `20x-unrelated-edit=${unrelatedEditMs.toFixed(2)}ms ` +
      `50x-leaf-stream=${leafStreamMs.toFixed(2)}ms ` +
      `29x-mid-stream=${midStreamMs.toFixed(2)}ms ` +
      `step50-edit=${midEditMs.toFixed(2)}ms ` +
      `100x-direct-chainRunPreview=${directPreviewMs.toFixed(2)}ms ` +
      `(connectionReads=${connectionElementReads}/${freshFixture.board.connections.length})`,
    )
    expect(unrelatedEditMs).toBeLessThan(500)
    expect(leafStreamMs).toBeLessThan(500)
    expect(midEditMs).toBeLessThan(500)
  })

  it('keeps Route badge willRunCount consistent with ChainPreview while an upstream Ask transitions from running empty placeholder to done with text', () => {
    const fixture = buildChainFixture(2)
    const [ask1, ask2] = fixture.askIds
    const [res1] = fixture.resultIds
    const board: SavedBoard = {
      ...fixture.board,
      cards: fixture.board.cards.filter((c) => c.id !== fixture.resultIds[1]),
      connections: fixture.board.connections.filter(
        (conn) => conn.from.cardId !== fixture.resultIds[1] && conn.to.cardId !== fixture.resultIds[1],
      ),
      outputs: fixture.board.outputs
        .filter((o) => o.resultCardId === res1)
        .map((o) => ({
          ...o,
          versions: o.versions.map((v) => ({ ...v, text: '' })),
        })),
      runs: fixture.board.runs
        .filter((r) => r.askAiCardId === ask1)
        .map((r) => ({ ...r, status: 'running' as const, finishedAt: undefined })),
    }
    loadBoardIntoStore(board)

    expect(selectAskChainSummary(useGraph.getState(), ask2)).toEqual(oracleSummary(ask2))
    expect(selectAskChainSummary(useGraph.getState(), ask2)).toEqual({ isChain: true, willRunCount: 2 })

    const v1Id = board.outputs[0]!.versions[0]!.id
    useGraph.getState().appendVersionText(v1Id, 'Upstream answer text')
    expect(selectAskChainSummary(useGraph.getState(), ask2)).toEqual(oracleSummary(ask2))
    expect(selectAskChainSummary(useGraph.getState(), ask2)).toEqual({ isChain: true, willRunCount: 2 })

    const r1Id = board.runs[0]!.id
    useGraph.getState().finishRun(r1Id)
    expect(selectAskChainSummary(useGraph.getState(), ask2)).toEqual(oracleSummary(ask2))
    expect(selectAskChainSummary(useGraph.getState(), ask2)).toEqual({ isChain: true, willRunCount: 1 })
  })
})
