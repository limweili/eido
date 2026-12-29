import { beforeEach, describe, expect, it } from 'vitest'
import { commitV2Mod } from '../mods/commit'
import { createSeedMod } from '../mods/seeds'
import { UNDO_RING_LIMIT, isPatchUndoEntry } from './commitFunnel'
import { useGraph } from './store'
import type { Card, Connection, Output } from './types'

function resetStore() {
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    intentLog: [],
    lastBoardChange: null,
    boardChangeSeq: 0,
    selection: null,
    selectedCardIds: [],
    connectionEditorId: null,
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    hydrated: false,
    currentIdeaId: null,
    keyPromptOpen: false,
    ideaManagerOpen: false,
  })
}

function card(id: string, kind: Card['kind'], extra: Partial<Card> = {}): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-block`, text: '' }],
    position: { x: 0, y: 0 },
    ...extra,
  }
}

function connection(id: string, from: string, to: string): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: to },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
  }
}

describe('structural undo/redo in the graph store', () => {
  beforeEach(resetStore)

  it('undoes and redoes card creation', () => {
    const id = useGraph.getState().addCard('note', { x: 12, y: 34 })

    expect(useGraph.getState().cards.some((candidate) => candidate.id === id)).toBe(true)
    expect(useGraph.getState().undoStack).toHaveLength(1)
    const entry = useGraph.getState().undoStack[0]
    expect(isPatchUndoEntry(entry)).toBe(true)
    if (!isPatchUndoEntry(entry)) return
    expect(entry.label).toBe('Create card')
    expect(entry.id).toMatch(/^hist_/)
    expect(entry.createdAt).toBeTruthy()
    expect(entry.commitId).toMatch(/^commit_/)

    useGraph.getState().undo()
    expect(useGraph.getState().cards.some((candidate) => candidate.id === id)).toBe(false)
    expect(useGraph.getState().redoStack).toHaveLength(1)

    useGraph.getState().redo()
    expect(useGraph.getState().cards.find((candidate) => candidate.id === id)?.position).toEqual({ x: 12, y: 34 })
  })

  it('undoes and redoes a move on the same Card after the list of Cards shifted', () => {
    useGraph.setState({ cards: [card('a', 'note'), card('b', 'note')] })
    const places = () => Object.fromEntries(useGraph.getState().cards.map(({ id, position }) => [id, position.x]))
    const shift = () => useGraph.setState(({ cards }) => ({ cards: [...cards].reverse() }))
    useGraph.getState().moveCard('b', { x: 40, y: 0 })

    shift()
    useGraph.getState().undo()
    expect(places()).toEqual({ a: 0, b: 0 })
    useGraph.getState().redo()
    expect(places()).toEqual({ a: 0, b: 40 })

    useGraph.getState().undo()
    shift()
    useGraph.getState().redo()
    expect(places()).toEqual({ a: 0, b: 40 })
  })

  it(`bounds the undo ring at ${UNDO_RING_LIMIT} entries`, () => {
    for (let index = 0; index < UNDO_RING_LIMIT + 5; index += 1) {
      useGraph.getState().addCard('note', { x: index * 10, y: 0 })
    }

    expect(useGraph.getState().undoStack).toHaveLength(UNDO_RING_LIMIT)
  })

  it('undoes a move without reverting later text edits', () => {
    const id = useGraph.getState().addCard('note', { x: 0, y: 0 })
    useGraph.getState().moveCard(id, { x: 100, y: 40 })
    useGraph.getState().setCardText(id, 'Edited after the move')

    useGraph.getState().undo()

    const restored = useGraph.getState().cards.find((candidate) => candidate.id === id)!
    expect(restored.position).toEqual({ x: 0, y: 0 })
    expect(restored.blocks[0]?.text).toBe('Edited after the move')
  })

  it('restores a deleted card with its connections and output versions', () => {
    const result = card('result-1', 'result', {
      title: 'Answer',
      blocks: [{ id: 'result-block', text: 'Rendered card text' }],
      position: { x: 80, y: 120 },
    })
    const output: Output = {
      id: 'out-1',
      resultCardId: result.id,
      chosenVersionId: 'ver-1',
      versions: [
        {
          id: 'ver-1',
          number: 1,
          text: 'Generated answer',
          createdAt: '2026-06-20T00:00:00.000Z',
          fromRunId: 'run-1',
        },
      ],
    }
    useGraph.setState({
      cards: [card('ask-1', 'askAi'), result],
      connections: [connection('conn-1', 'ask-1', result.id)],
      outputs: [output],
    })

    useGraph.getState().deleteCard(result.id)
    expect(useGraph.getState().cards.some((candidate) => candidate.id === result.id)).toBe(false)

    useGraph.getState().undo()

    expect(useGraph.getState().cards.find((candidate) => candidate.id === result.id)?.title).toBe('Answer')
    expect(useGraph.getState().connections.find((candidate) => candidate.id === 'conn-1')).toBeTruthy()
    expect(useGraph.getState().outputs.find((candidate) => candidate.id === 'out-1')?.versions[0]?.text).toBe(
      'Generated answer',
    )
  })

  it('undoes and redoes group creation as a member grouping change', () => {
    useGraph.setState({
      cards: [
        card('note-a', 'note', { position: { x: 20, y: 20 } }),
        card('note-b', 'note', { position: { x: 240, y: 20 } }),
      ],
    })

    const groupId = useGraph.getState().createGroupFromSelection(['note-a', 'note-b'])!
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'note-a')?.groupId).toBe(groupId)

    useGraph.getState().undo()
    expect(useGraph.getState().cards.some((candidate) => candidate.id === groupId)).toBe(false)
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'note-a')?.groupId).toBeUndefined()

    useGraph.getState().redo()
    expect(useGraph.getState().cards.some((candidate) => candidate.id === groupId)).toBe(true)
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'note-b')?.groupId).toBe(groupId)
  })

  it('restores a deleted group and its member assignments', () => {
    useGraph.setState({
      cards: [
        card('group-1', 'group', {
          title: 'Group',
          size: { width: 420, height: 320 },
          compressionPrompt: 'Compress this.',
        }),
        card('note-a', 'note', { groupId: 'group-1' }),
        card('note-b', 'note', { groupId: 'group-1' }),
        card('ask-1', 'askAi'),
      ],
      connections: [connection('conn-1', 'group-1', 'ask-1')],
    })

    useGraph.getState().deleteCard('group-1')
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'note-a')?.groupId).toBeUndefined()

    useGraph.getState().undo()
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'group-1')?.kind).toBe('group')
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'note-a')?.groupId).toBe('group-1')
    expect(useGraph.getState().connections.find((candidate) => candidate.id === 'conn-1')).toBeTruthy()

    useGraph.getState().redo()
    expect(useGraph.getState().cards.some((candidate) => candidate.id === 'group-1')).toBe(false)
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'note-b')?.groupId).toBeUndefined()
  })

  it('undoes group member reorder without changing the member cards', () => {
    useGraph.setState({
      cards: [
        card('group-1', 'group', { title: 'Group', compressionPrompt: 'Compress this.' }),
        card('note-a', 'note', { groupId: 'group-1', blocks: [{ id: 'a-block', text: 'A' }] }),
        card('note-b', 'note', { groupId: 'group-1', blocks: [{ id: 'b-block', text: 'B' }] }),
        card('note-c', 'note', { groupId: 'group-1', blocks: [{ id: 'c-block', text: 'C' }] }),
      ],
    })

    useGraph.getState().reorderGroupMembers('group-1', ['note-c', 'note-a', 'note-b'])
    expect(useGraph.getState().cards.filter((candidate) => candidate.groupId === 'group-1').map((c) => c.id)).toEqual([
      'note-c',
      'note-a',
      'note-b',
    ])

    useGraph.getState().undo()
    expect(useGraph.getState().cards.filter((candidate) => candidate.groupId === 'group-1').map((c) => c.id)).toEqual([
      'note-a',
      'note-b',
      'note-c',
    ])
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'note-c')?.blocks[0]?.text).toBe('C')
  })

  it('undoes and redoes connection meaning changes', () => {
    useGraph.setState({
      cards: [card('note-1', 'note'), card('ask-1', 'askAi')],
      connections: [connection('conn-1', 'note-1', 'ask-1')],
    })

    useGraph.getState().setConnectionRole('conn-1', { kind: 'avoid' })
    expect(useGraph.getState().connections[0]?.polarity).toBe('pushesAgainst')

    useGraph.getState().undo()
    expect(useGraph.getState().connections[0]?.polarity).toBe('helps')

    useGraph.getState().redo()
    expect(useGraph.getState().connections[0]?.polarity).toBe('pushesAgainst')
  })
})

function modCard(id: string): Card {
  return {
    id,
    kind: 'mod',
    title: 'Slider',
    blocks: [],
    modV2: createSeedMod('slider', { createId: (_, ordinal) => `${id}-part-${ordinal}` }),
    position: { x: 0, y: 0 },
  }
}

function sliderValue(id: string): number {
  const mod = useGraph.getState().cards.find((candidate) => candidate.id === id)?.modV2
  if (mod?.kind !== 'slider') throw new Error('Expected a committed slider')
  return mod.state.items[0]?.v ?? -1
}

function commitSliderValue(id: string, value: number): void {
  const current = useGraph.getState().cards.find((candidate) => candidate.id === id)?.modV2
  const next = structuredClone(current)
  if (next?.kind !== 'slider') throw new Error('Expected a slider fixture')
  next.state.items[0]!.v = value
  expect(commitV2Mod(useGraph.getState(), id, next, 'Adjust slider')).toBe(true)
}

function topUndo() {
  const stack = useGraph.getState().undoStack
  return stack[stack.length - 1]
}

function topRedo() {
  const stack = useGraph.getState().redoStack
  return stack[stack.length - 1]
}

function recordSemanticMove(id: string, position: { x: number; y: number }): void {
  const before = useGraph.getState().cards
  useGraph.getState().moveCard(id, position, { recordHistory: false })
  useGraph.getState().recordCardStructuralChange('moveCard', before, useGraph.getState().cards)
}

describe('selection survives Board history replay', () => {
  beforeEach(resetStore)

  describe('patch entries', () => {
    it('keeps a selected edited Mod and another selected Card through Undo and Redo', () => {
      useGraph.setState({
        cards: [modCard('mod-1'), card('note-1', 'note'), card('ask-1', 'askAi')],
        connections: [connection('conn-1', 'note-1', 'ask-1')],
      })
      useGraph.getState().select({ kind: 'card', id: 'mod-1' })
      useGraph.getState().setSelectedCardIds(['mod-1', 'note-1'])
      const selection = useGraph.getState().selection
      const ids = useGraph.getState().selectedCardIds

      commitSliderValue('mod-1', 87)
      expect(isPatchUndoEntry(topUndo())).toBe(true)

      useGraph.getState().undo()
      expect(sliderValue('mod-1')).toBe(62)
      expect(useGraph.getState().selection).toBe(selection)
      expect(useGraph.getState().selectedCardIds).toBe(ids)

      expect(isPatchUndoEntry(topRedo())).toBe(true)
      useGraph.getState().redo()
      expect(sliderValue('mod-1')).toBe(87)
      expect(useGraph.getState().selection).toBe(selection)
      expect(useGraph.getState().selectedCardIds).toBe(ids)
    })

    it('keeps a surviving selected Connection and still closes its editor', () => {
      useGraph.setState({
        cards: [card('note-1', 'note'), card('ask-1', 'askAi')],
        connections: [connection('conn-1', 'note-1', 'ask-1')],
      })
      useGraph.getState().select({ kind: 'connection', id: 'conn-1' })
      const selection = useGraph.getState().selection
      const ids = useGraph.getState().selectedCardIds

      useGraph.getState().setConnectionRole('conn-1', { kind: 'avoid' })
      expect(isPatchUndoEntry(topUndo())).toBe(true)
      useGraph.getState().openConnectionEditor('conn-1')

      useGraph.getState().undo()
      expect(useGraph.getState().connections[0]?.polarity).toBe('helps')
      expect(useGraph.getState().selection).toBe(selection)
      expect(useGraph.getState().selectedCardIds).toBe(ids)
      expect(useGraph.getState().connectionEditorId).toBeNull()

      useGraph.getState().openConnectionEditor('conn-1')
      useGraph.getState().redo()
      expect(useGraph.getState().connections[0]?.polarity).toBe('pushesAgainst')
      expect(useGraph.getState().selection).toBe(selection)
      expect(useGraph.getState().connectionEditorId).toBeNull()
    })

    it('keeps a null primary with an ordered multiselection', () => {
      useGraph.setState({
        cards: [card('note-a', 'note'), modCard('mod-1'), card('note-b', 'note')],
      })
      useGraph.getState().setSelectedCardIds(['note-b', 'mod-1', 'note-a'])
      const ids = useGraph.getState().selectedCardIds

      commitSliderValue('mod-1', 20)
      useGraph.getState().undo()
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toBe(ids)
      expect(useGraph.getState().selectedCardIds).toEqual(['note-b', 'mod-1', 'note-a'])

      useGraph.getState().redo()
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toBe(ids)
    })

    it('keeps a primary that is set independently of the selected ID list', () => {
      useGraph.setState({
        cards: [card('note-a', 'note'), modCard('mod-1')],
      })
      useGraph.getState().select({ kind: 'card', id: 'note-a' })
      useGraph.getState().setSelectedCardIds(['mod-1'])

      commitSliderValue('mod-1', 20)
      useGraph.getState().undo()
      expect(useGraph.getState().selection).toEqual({ kind: 'card', id: 'note-a' })
      expect(useGraph.getState().selectedCardIds).toEqual(['mod-1'])

      useGraph.getState().redo()
      expect(useGraph.getState().selection).toEqual({ kind: 'card', id: 'note-a' })
      expect(useGraph.getState().selectedCardIds).toEqual(['mod-1'])
    })

    it('prunes only the Card that creation Undo removes, and Redo invents no selection', () => {
      useGraph.setState({ cards: [card('note-a', 'note'), card('note-b', 'note')] })
      const id = useGraph.getState().addCard('note', { x: 40, y: 40 })
      expect(isPatchUndoEntry(topUndo())).toBe(true)
      useGraph.getState().select({ kind: 'card', id })
      useGraph.getState().setSelectedCardIds(['note-a', id, 'note-b'])

      useGraph.getState().undo()
      expect(useGraph.getState().cards.some((candidate) => candidate.id === id)).toBe(false)
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toEqual(['note-a', 'note-b'])

      useGraph.getState().redo()
      expect(useGraph.getState().cards.some((candidate) => candidate.id === id)).toBe(true)
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toEqual(['note-a', 'note-b'])
    })

    it('does not promote a surviving Card when the primary disappears', () => {
      useGraph.setState({ cards: [card('note-a', 'note')] })
      const id = useGraph.getState().addCard('note', { x: 40, y: 40 })
      useGraph.getState().select({ kind: 'card', id })
      useGraph.getState().setSelectedCardIds([id, 'note-a'])

      useGraph.getState().undo()
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toEqual(['note-a'])
    })

    it('keeps the order of mixed IDs when only one survives', () => {
      useGraph.setState({ cards: [card('note-a', 'note')] })
      const first = useGraph.getState().addCard('note', { x: 40, y: 40 })
      useGraph.getState().setSelectedCardIds([first, 'note-a', 'ghost'])

      useGraph.getState().undo()
      expect(useGraph.getState().selectedCardIds).toEqual(['note-a'])
    })

    it('prunes a deliberately reselected Card when Redo deletes it again', () => {
      useGraph.setState({ cards: [card('note-a', 'note'), card('note-b', 'note')] })
      useGraph.getState().deleteCard('note-a')
      expect(isPatchUndoEntry(topUndo())).toBe(true)

      useGraph.getState().undo()
      expect(useGraph.getState().cards.some((candidate) => candidate.id === 'note-a')).toBe(true)
      useGraph.getState().select({ kind: 'card', id: 'note-a' })
      useGraph.getState().setSelectedCardIds(['note-b', 'note-a'])

      useGraph.getState().redo()
      expect(useGraph.getState().cards.some((candidate) => candidate.id === 'note-a')).toBe(false)
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toEqual(['note-b'])
    })

    it('prunes a deliberately reselected Connection when Redo deletes it again', () => {
      useGraph.setState({
        cards: [card('note-1', 'note'), card('ask-1', 'askAi')],
        connections: [connection('conn-1', 'note-1', 'ask-1')],
      })
      useGraph.getState().deleteConnections(['conn-1'])
      expect(isPatchUndoEntry(topUndo())).toBe(true)

      useGraph.getState().undo()
      useGraph.getState().select({ kind: 'connection', id: 'conn-1' })
      useGraph.getState().setSelectedCardIds(['note-1'])
      const ids = useGraph.getState().selectedCardIds

      useGraph.getState().redo()
      expect(useGraph.getState().connections).toHaveLength(0)
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toBe(ids)
    })

    it('never treats a Connection ID as a Card ID', () => {
      useGraph.setState({
        cards: [card('shared', 'note'), card('ask-1', 'askAi')],
        connections: [connection('conn-1', 'shared', 'ask-1')],
      })
      useGraph.getState().deleteConnections(['conn-1'])
      useGraph.getState().undo()
      useGraph.getState().select({ kind: 'card', id: 'conn-1' })
      useGraph.getState().redo()
      expect(useGraph.getState().selection).toBeNull()
    })
  })

  describe('semantic entries', () => {
    it('keeps live selections and leaves a valid connection editor open', () => {
      useGraph.setState({
        cards: [card('note-1', 'note'), card('note-2', 'note')],
        connections: [connection('conn-1', 'note-1', 'note-2')],
      })
      recordSemanticMove('note-1', { x: 80, y: 20 })
      expect(isPatchUndoEntry(topUndo())).toBe(false)
      useGraph.getState().select({ kind: 'card', id: 'note-1' })
      useGraph.getState().setSelectedCardIds(['note-1', 'note-2'])
      useGraph.getState().openConnectionEditor('conn-1')
      const selection = useGraph.getState().selection
      const ids = useGraph.getState().selectedCardIds

      useGraph.getState().undo()
      expect(useGraph.getState().cards[0]?.position).toEqual({ x: 0, y: 0 })
      expect(useGraph.getState().selection).toBe(selection)
      expect(useGraph.getState().selectedCardIds).toBe(ids)
      expect(useGraph.getState().connectionEditorId).toBe('conn-1')

      expect(isPatchUndoEntry(topRedo())).toBe(false)
      useGraph.getState().redo()
      expect(useGraph.getState().cards[0]?.position).toEqual({ x: 80, y: 20 })
      expect(useGraph.getState().selection).toBe(selection)
      expect(useGraph.getState().selectedCardIds).toBe(ids)
      expect(useGraph.getState().connectionEditorId).toBe('conn-1')
    })

    it('prunes stale Card and Connection IDs injected before each direction', () => {
      useGraph.setState({
        cards: [card('note-1', 'note'), card('note-2', 'note')],
        connections: [connection('conn-1', 'note-1', 'note-2')],
      })
      recordSemanticMove('note-1', { x: 80, y: 20 })

      useGraph.getState().select({ kind: 'card', id: 'ghost' })
      useGraph.getState().setSelectedCardIds(['ghost', 'note-2', 'note-1'])
      useGraph.getState().undo()
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toEqual(['note-2', 'note-1'])

      useGraph.getState().select({ kind: 'connection', id: 'ghost-conn' })
      useGraph.getState().setSelectedCardIds(['note-1', 'ghost'])
      useGraph.getState().redo()
      expect(useGraph.getState().selection).toBeNull()
      expect(useGraph.getState().selectedCardIds).toEqual(['note-1'])

      useGraph.getState().select({ kind: 'connection', id: 'conn-1' })
      useGraph.getState().undo()
      expect(useGraph.getState().selection).toEqual({ kind: 'connection', id: 'conn-1' })
    })
  })

  describe('stack integrity', () => {
    it('treats empty stacks as no-ops that keep every selection', () => {
      useGraph.setState({ cards: [card('note-a', 'note')] })
      useGraph.getState().select({ kind: 'card', id: 'note-a' })
      useGraph.getState().setSelectedCardIds(['note-a', 'ghost'])
      const before = useGraph.getState()

      useGraph.getState().undo()
      useGraph.getState().redo()

      const after = useGraph.getState()
      expect(after.cards).toBe(before.cards)
      expect(after.selection).toBe(before.selection)
      expect(after.selectedCardIds).toBe(before.selectedCardIds)
      expect(after.lastBoardChange).toBe(before.lastBoardChange)
    })

    it('keeps ring order, labels, target commits, change sources and the Intent Log', () => {
      useGraph.setState({ cards: [modCard('mod-1'), card('note-1', 'note')] })
      useGraph.getState().setSelectedCardIds(['mod-1'])
      commitSliderValue('mod-1', 10)
      commitSliderValue('mod-1', 20)
      recordSemanticMove('note-1', { x: 30, y: 30 })
      const [first, second, third] = useGraph.getState().undoStack
      const logLength = useGraph.getState().intentLog.length

      useGraph.getState().undo()
      expect(useGraph.getState().lastBoardChange).toMatchObject({
        source: 'undo',
        targetCommitId: third!.commitId,
      })
      useGraph.getState().undo()
      expect(useGraph.getState().lastBoardChange).toMatchObject({
        source: 'undo',
        targetCommitId: second!.commitId,
        label: 'Adjust slider',
      })
      expect(useGraph.getState().undoStack).toEqual([first])
      expect(useGraph.getState().redoStack.map((entry) => entry.commitId)).toEqual([
        third!.commitId,
        second!.commitId,
      ])
      expect(sliderValue('mod-1')).toBe(10)
      expect(useGraph.getState().cards[1]?.position).toEqual({ x: 0, y: 0 })

      useGraph.getState().redo()
      expect(useGraph.getState().lastBoardChange).toMatchObject({
        source: 'redo',
        targetCommitId: second!.commitId,
        label: 'Adjust slider',
      })
      useGraph.getState().redo()
      expect(useGraph.getState().undoStack.map((entry) => entry.commitId)).toEqual([
        first!.commitId,
        second!.commitId,
        third!.commitId,
      ])
      expect(useGraph.getState().redoStack).toEqual([])
      expect(sliderValue('mod-1')).toBe(20)
      expect(useGraph.getState().cards[1]?.position).toEqual({ x: 30, y: 30 })
      expect(useGraph.getState().intentLog).toHaveLength(logLength)
      expect(useGraph.getState().selectedCardIds).toEqual(['mod-1'])
    })

    it(`keeps the ring bounded at ${UNDO_RING_LIMIT} entries across replay`, () => {
      useGraph.setState({ cards: [modCard('mod-1')] })
      for (let index = 0; index < UNDO_RING_LIMIT + 3; index += 1) {
        commitSliderValue('mod-1', index % 2 === 0 ? 30 : 70)
      }
      const ids = useGraph.getState().undoStack.map((entry) => entry.commitId)
      expect(ids).toHaveLength(UNDO_RING_LIMIT)

      useGraph.getState().undo()
      useGraph.getState().redo()
      expect(useGraph.getState().undoStack.map((entry) => entry.commitId)).toEqual(ids)
    })
  })
})
