import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerFollowUpStreamStopper, resetGraphPersistenceForTests, useGraph } from './store'
import { createTimelineProjector } from './timeline'
import type { Card, Connection, Highlight, IntentLogEvent, Output } from './types'
import { UNREADABLE_KEY } from './unreadable'

const AGENT = { kind: 'agent', client: 'codex', sessionId: 'agent-session' } as const
const AT = '2026-07-20T00:00:00.000Z'

const card = (id: string, kind: Card['kind'] = 'note', extra: Partial<Card> = {}): Card => ({
  id, kind, blocks: [{ id: `${id}-block`, text: id }], position: { x: 0, y: 0 }, ...extra,
})
const connection = (id: string, from: string, to: string): Connection => ({
  id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds',
})
const output = (cardId: string): Output => ({
  id: `output-${cardId}`,
  resultCardId: cardId,
  chosenVersionId: `version-${cardId}`,
  versions: [{ id: `version-${cardId}`, number: 1, text: `Answer ${cardId}`, createdAt: AT, fromRunId: 'run-1' }],
})
const highlight = (cardId: string): Highlight => ({
  id: `highlight-${cardId}`, cardId, tagId: 'tag', text: cardId, occurrence: 0, createdAt: AT,
})

type TestBoard = { cards: Card[]; connections: Connection[]; outputs: Output[]; highlights: Highlight[] }

const state = () => useGraph.getState()
const board = (): TestBoard => {
  const { cards, connections, outputs, highlights } = state()
  return structuredClone({ cards, connections, outputs, highlights })
}
const cardIds = () => state().cards.map(({ id }) => id)

function show(input: Partial<TestBoard>) {
  resetGraphPersistenceForTests()
  useGraph.setState({
    cards: [], connections: [], outputs: [], runs: [], highlights: [], highlightTags: [],
    compactionSummaries: [], intentLog: [], selection: null, selectedCardIds: [], undoStack: [], redoStack: [],
    connectionEditorId: null, hydrated: false, currentIdeaId: null, saveState: 'saved',
    ...structuredClone(input),
  })
}

function updatesDuring(run: () => void): number {
  let updates = 0
  const unsubscribe = useGraph.subscribe(() => { updates += 1 })
  run()
  unsubscribe()
  return updates
}

function withoutStamp(event: IntentLogEvent) {
  const { id: _id, at: _at, commitId: _commitId, clientTxnId: _txn, seq: _seq, ...rest } = event
  return rest
}

function playback() {
  const projector = createTimelineProjector({ ...board(), intentLog: state().intentLog })
  return Array.from({ length: projector.eventCount + 1 }, (_, index) => {
    const { at: _at, ...projection } = projector.projectThrough(index)
    return projection
  })
}

function seededRandom(seed: number) {
  let value = seed
  return () => {
    value = (value * 48_271) % 2_147_483_647
    return value / 2_147_483_647
  }
}

function randomBoard(random: () => number): TestBoard {
  const kinds: Card['kind'][] = ['note', 'result', 'askAi', 'title', 'note', 'result']
  const groups = ['group-a', 'group-b']
  const cards = [
    ...Array.from({ length: 12 }, (_, index) => {
      const kind = kinds[index % kinds.length]!
      return card(`card-${index}`, kind, {
        zIndex: Math.floor(random() * 20),
        ...(random() < 0.6 ? { groupId: groups[Math.floor(random() * 2)] } : {}),
        ...(random() < 0.4 ? { createdBy: AGENT, lastModifiedBy: AGENT } : {}),
      })
    }),
    ...groups.map((id) => card(id, 'group', random() < 0.5 ? { createdBy: AGENT, lastModifiedBy: AGENT } : {})),
  ].sort(() => random() - 0.5)
  const connections = Array.from({ length: 24 }, (_, index) => connection(
    `connection-${index}`,
    cards[Math.floor(random() * cards.length)]!.id,
    cards[Math.floor(random() * cards.length)]!.id,
  ))
  return {
    cards,
    connections,
    outputs: cards.filter(({ kind }) => kind === 'result').map(({ id }) => output(id)),
    highlights: cards.filter(() => random() < 0.5).map(({ id }) => highlight(id)),
  }
}

describe('deleting a selection', () => {
  beforeEach(() => {
    show({})
    registerFollowUpStreamStopper(() => {})
  })

  it('restores more Cards than the undo limit with one undo', () => {
    const cards = Array.from({ length: 150 }, (_, index) => card(`card-${index}`))
    const connections = cards.slice(1).map(({ id }, index) => connection(`connection-${index}`, cards[index]!.id, id))
    show({ cards, connections })
    const before = board()

    state().deleteCardsAndConnections(cards.map(({ id }) => id), [])

    expect(state().cards).toEqual([])
    expect(state().undoStack).toHaveLength(1)
    expect(new Set(state().intentLog.map(({ commitId }) => commitId)).size).toBe(1)
    state().undo()
    expect(board()).toEqual(before)
    state().redo()
    expect(state().cards).toEqual([])
    expect(state().connections).toEqual([])
  })

  it('updates the store as often for 150 Cards as for one', () => {
    const cards = Array.from({ length: 150 }, (_, index) => card(`card-${index}`))
    show({ cards })
    const one = updatesDuring(() => state().deleteCardsAndConnections(['card-0'], []))
    show({ cards })
    const many = updatesDuring(() => state().deleteCardsAndConnections(cards.map(({ id }) => id), []))
    expect(many).toBe(one)
  })

  it('brings back Connections, Outputs, highlights, Group membership and layer order, and redo removes them', () => {
    const unreadable = card('lost', 'note', {
      meta: { [UNREADABLE_KEY]: { reason: 'damaged', records: [{
        recordId: 'lost', kind: 'card', ownerId: 'lost', parentId: null, ordinal: 0, recordVersion: 1, unparsed: '{',
      }] } },
    })
    show({
      cards: [
        card('member', 'note', { groupId: 'group', zIndex: 9 }),
        card('answer', 'result', { zIndex: 3 }),
        card('group', 'group', { zIndex: 1 }),
        unreadable,
        card('staying', 'note', { groupId: 'group', zIndex: 7 }),
        card('other', 'note', { zIndex: 5 }),
        card('other-answer', 'result'),
      ],
      connections: [
        connection('inside', 'member', 'answer'),
        connection('outward', 'other', 'lost'),
        connection('selected', 'staying', 'other'),
        connection('kept', 'other', 'other-answer'),
      ],
      outputs: [output('answer'), output('other-answer')],
      highlights: [highlight('member'), highlight('other')],
    })
    const before = board()

    state().deleteCardsAndConnections(['answer', 'group', 'member', 'lost'], ['selected', 'inside'])
    const after = board()

    expect(after).toEqual({
      cards: [
        { ...before.cards[4], groupId: undefined },
        before.cards[5],
        before.cards[6],
      ],
      connections: [before.connections[3]],
      outputs: [before.outputs[1]],
      highlights: [before.highlights[1]],
    })
    expect(state().undoStack).toHaveLength(1)
    state().undo()
    expect(board()).toEqual(before)
    state().redo()
    expect(board()).toEqual(after)
  })

  it('leaves collections it does not change out of the undo step', () => {
    show({
      cards: [card('note'), card('answer', 'result')],
      outputs: [output('answer')],
      highlights: [highlight('answer')],
      connections: [connection('kept', 'answer', 'answer')],
    })
    const { connections, outputs, highlights } = state()
    state().deleteCardsAndConnections(['note'], [])
    expect(state().connections).toBe(connections)
    expect(state().outputs).toBe(outputs)
    expect(state().highlights).toBe(highlights)
  })

  it('records the same Board, change events and Playback as deleting one Card at a time', () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const random = seededRandom(seed * 7_919)
      const input = randomBoard(random)
      const doomed = input.cards.map(({ id }) => id).filter(() => random() < 0.6).sort(() => random() - 0.5)
      if (!doomed.length) continue
      const doomedConnections = input.connections.map(({ id }) => id).filter(() => random() < 0.4)

      show(input)
      for (const id of doomed) state().deleteCard(id)
      state().deleteConnections(doomedConnections)
      const oneByOne = { board: board(), events: state().intentLog.map(withoutStamp), playback: playback() }

      show(input)
      state().deleteCardsAndConnections(doomed, doomedConnections)
      const together = { board: board(), events: state().intentLog.map(withoutStamp), playback: playback() }

      expect(together, `seed ${seed}`).toEqual(oneByOne)
    }
  })

  it('stops the follow-ups of every deleted answer and of no other', () => {
    const stop = vi.fn()
    registerFollowUpStreamStopper(stop)
    show({
      cards: [card('a', 'result'), card('b', 'result'), card('c', 'result')],
      outputs: [output('a'), output('b'), output('c')],
    })
    state().deleteCardsAndConnections(['a', 'c'], [])
    expect(stop.mock.calls.flatMap(([ids]) => ids)).toEqual(['version-a', 'version-c'])
  })

  it('keeps a stopped follow-up message in the undo step', () => {
    show({ cards: [card('a', 'result')], outputs: [output('a')] })
    registerFollowUpStreamStopper(() => {
      useGraph.setState({
        outputs: state().outputs.map((item) => ({
          ...item, versions: item.versions.map((version) => ({ ...version, text: 'Stopped' })),
        })),
      })
    })
    state().deleteCardsAndConnections(['a'], [])
    state().undo()
    expect(state().outputs[0]?.versions[0]?.text).toBe('Stopped')
  })

  it('clears the selection and keeps other selected Cards', () => {
    show({ cards: [card('a'), card('b')] })
    useGraph.setState({ selection: { kind: 'card', id: 'a' }, selectedCardIds: ['a', 'b'], connectionEditorId: 'x' })
    state().deleteCardsAndConnections(['a'], [])
    expect(state()).toMatchObject({ selection: null, selectedCardIds: ['b'], connectionEditorId: null })
  })

  it('still deletes selected Connections when every selected Card is already gone', () => {
    show({ cards: [card('a'), card('b')], connections: [connection('wire', 'a', 'b')] })
    state().deleteCardsAndConnections(['gone'], ['wire'])
    expect(cardIds()).toEqual(['a', 'b'])
    expect(state().connections).toEqual([])
    expect(state().undoStack).toHaveLength(1)
  })
})
