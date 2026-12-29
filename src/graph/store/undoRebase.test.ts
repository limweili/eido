import { describe, expect, it } from 'vitest'
import { applyRingPatches, captureCommitPatches, type BoardCommitState, type PatchUndoEntry } from '../commitFunnel'
import { groupMembersReorderedAction, type HistoryEntry } from '../history'
import { ASK_V3_META_KEY, writeAskV3Meta, type AskRoom } from '../../brain/askMode'
import type { Card, Connection, Output } from '../types'
import { newSend, putSendBack, takeSendBack, undoStacksWithSend } from './askSends'
import { rebaseUndoStackForAuthoritativeUpdate } from './undoRebase'

const cardOf = (id: string, x = 0): Card => ({
  id,
  kind: 'note',
  blocks: [{ id: `${id}-block`, text: id }],
  position: { x, y: 0 },
})

const connectionOf = (id: string): Connection => ({
  id,
  from: { cardId: 'a' },
  to: { cardId: 'b' },
  strength: 'strong',
  polarity: 'helps',
  role: 'feeds',
})

type Version = Output['versions'][number]

const versionOf = (id: string, number: number): Version => ({
  id, number, text: id, createdAt: '2026-01-01T00:00:00.000Z', fromRunId: `run-${id}`,
})

const outputOf = (...versions: Version[]): Output => ({
  id: 'output', resultCardId: 'a', versions, chosenVersionId: versions[0]!.id,
})

const boardOf = (parts: Partial<BoardCommitState> = {}): BoardCommitState => ({
  cards: [cardOf('a'), cardOf('b'), cardOf('c')],
  connections: [],
  outputs: [],
  runs: [],
  highlights: [],
  highlightTags: [],
  compactionSummaries: [],
  ...parts,
} as BoardCommitState)

function edit(board: BoardCommitState, change: (draft: BoardCommitState) => void) {
  const { next, forwardPatches, inversePatches } = captureCommitPatches(board, change)
  const entry: PatchUndoEntry = {
    kind: 'patches',
    id: 'entry',
    commitId: 'commit',
    label: 'Edit',
    createdAt: '2026-01-01T00:00:00.000Z',
    forwardPatches,
    inversePatches,
  } as PatchUndoEntry
  return { next, entry }
}

const change = (board: BoardCommitState, by: (draft: BoardCommitState) => void) => edit(board, by).next

describe('moving undo steps onto a Board that an agent changed', () => {
  it('drops a step whose value the agent changed, also when the Board still shows the user value', () => {
    const { next, entry } = edit(boardOf(), (draft) => { draft.cards[0]!.position.x = 10 })
    const agent = change(next, (draft) => { draft.cards[0]!.position.x = 99 })

    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'undo', next, agent)).toEqual([])
    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'undo', next, next, next, agent)).toEqual([])
  })

  it('drops an older step that built on a dropped step', () => {
    const first = edit(boardOf(), (draft) => { draft.cards[0]!.position.x = 10 })
    const second = edit(first.next, (draft) => {
      draft.cards[0]!.position.x = 20
      draft.cards[1]!.position.x = 20
    })
    const agent = change(second.next, (draft) => { draft.cards[1]!.position.x = 99 })

    expect(rebaseUndoStackForAuthoritativeUpdate(
      [first.entry, second.entry], 'undo', second.next, agent,
    )).toEqual([])
  })

  it('keeps a step that added a Card when a save only marked who made it, and drops it when the agent changed it', () => {
    const { next, entry } = edit(boardOf(), (draft) => { draft.cards = [...draft.cards, cardOf('mine')] })
    const marked = (kind: 'user' | 'agent', x = 0) => change(next, (draft) => {
      const card = draft.cards[3]!
      card.createdBy = { kind: 'user', client: 'synthetic', sessionId: 'synthetic' }
      card.lastModifiedBy = { kind, client: 'synthetic', sessionId: 'synthetic' }
      card.position.x = x
    })

    expect(entry.inversePatches.map(({ path }) => path)).toEqual([['cards']])
    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'undo', next, marked('user'))).toEqual([entry])
    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'undo', next, marked('agent', 99))).toEqual([])
    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'undo', next, next, next, marked('agent', 99))).toEqual([])
  })

  it('does not redo a Connection that the agent added or removed itself', () => {
    const { entry } = edit(boardOf(), (draft) => { draft.connections.push(connectionOf('mine')) })
    const without = boardOf()
    const withMine = boardOf({ connections: [connectionOf('mine')] })

    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'redo', without, withMine, withMine, withMine)).toEqual([])
    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'redo', without, without, withMine, without)).toEqual([])
  })

  it('drops a step that writes one Connection over another', () => {
    const { next, entry } = edit(
      boardOf({ connections: [connectionOf('old')] }),
      (draft) => { draft.connections[0] = connectionOf('new') },
    )
    const agent = change(next, (draft) => { draft.cards.push(cardOf('agent')) })

    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'undo', next, agent)).toEqual([])
  })

  it('drops a step that would remove the wrong Connection after the agent reordered the list', () => {
    const start = boardOf()
    const { next, entry } = edit(start, (draft) => {
      draft.connections.push(connectionOf('one'), connectionOf('two'))
    })
    const agent = change(next, (draft) => { draft.connections.reverse() })
    const longer = change(next, (draft) => { draft.connections.unshift(connectionOf('agent')) })

    const removals = { ...entry, inversePatches: [
      { op: 'remove' as const, path: ['connections', 1] },
      { op: 'remove' as const, path: ['connections', 0] },
    ] }
    expect(rebaseUndoStackForAuthoritativeUpdate([removals], 'undo', next, agent)).toEqual([])
    const [kept] = rebaseUndoStackForAuthoritativeUpdate([removals], 'undo', next, longer) as PatchUndoEntry[]
    expect(applyRingPatches(longer, kept!.inversePatches).connections.map(({ id }) => id)).toEqual(['agent'])
  })

  it('drops a step whose Output would lose its Result Card or its chosen Version', () => {
    const start = boardOf({ outputs: [outputOf(versionOf('one', 1))] })
    const removed = edit(start, (draft) => { draft.outputs.splice(0, 1) })
    const withoutResult = change(removed.next, (draft) => { draft.cards.splice(0, 1) })
    expect(rebaseUndoStackForAuthoritativeUpdate(
      [removed.entry], 'undo', removed.next, withoutResult,
    )).toEqual([])

    const two = boardOf({ outputs: [outputOf(versionOf('one', 1), versionOf('two', 2))] })
    const chosen = edit(two, (draft) => { draft.outputs[0]!.chosenVersionId = 'two' })
    const withoutFirst = change(chosen.next, (draft) => { draft.outputs[0]!.versions.splice(0, 1) })
    expect(rebaseUndoStackForAuthoritativeUpdate(
      [chosen.entry], 'undo', chosen.next, withoutFirst,
    )).toEqual([])
  })

  it('keeps a step whose Output had already lost its chosen Version before the change', () => {
    const start = boardOf({ outputs: [outputOf(versionOf('one', 1), versionOf('two', 2))] })
    const chosen = edit(start, (draft) => { draft.outputs[0]!.chosenVersionId = 'two' })
    const before = change(chosen.next, (draft) => { draft.outputs[0]!.versions.splice(0, 1) })
    const after = change(before, (draft) => { draft.cards.push(cardOf('agent')) })
    expect(rebaseUndoStackForAuthoritativeUpdate([chosen.entry], 'undo', before, after)).toHaveLength(1)
  })

  it('drops a step that no longer fits the Board, and the steps below it, instead of throwing', () => {
    const { next, entry } = edit(boardOf(), (draft) => { draft.cards[0]!.position.x = 10 })
    const broken = { ...entry, inversePatches: [
      { op: 'replace' as const, path: ['outputs', 3, 'versions', 1, 'text'], value: '' },
    ] }
    const agent = change(next, (draft) => { draft.cards.push(cardOf('agent')) })

    expect(rebaseUndoStackForAuthoritativeUpdate([entry], 'undo', next, agent)).toHaveLength(1)
    expect(rebaseUndoStackForAuthoritativeUpdate([entry, broken], 'undo', next, agent)).toEqual([])
  })

  it('keeps a new order of Group members only while that order can still be undone', () => {
    const member = (id: string): Card => ({ ...cardOf(id), groupId: 'group' })
    const groupOf = (...ids: string[]) => boardOf({
      cards: [{ ...cardOf('group'), kind: 'group' }, ...ids.map(member)],
    })
    const entry: HistoryEntry = {
      id: 'reorder',
      createdAt: '2026-01-01T00:00:00.000Z',
      scope: 'structural',
      action: groupMembersReorderedAction('group', ['a', 'b'], ['b', 'a'])!,
    }
    const reordered = groupOf('b', 'x', 'a')
    const rebasedOnto = (board: BoardCommitState) => (
      rebaseUndoStackForAuthoritativeUpdate([entry], 'undo', reordered, board, reordered, reordered)
    )

    expect(rebasedOnto(groupOf('b', 'c', 'a'))).toEqual([entry])
    expect(rebasedOnto(groupOf('a', 'b'))).toEqual([])
    expect(rebasedOnto(groupOf('b'))).toEqual([])
  })

  it('does not copy every Card for a step that replaces the whole list', () => {
    let reads = 0
    const watched = cardOf('watched')
    const { position } = watched
    Object.defineProperty(watched, 'position', { enumerable: true, get: () => { reads += 1; return position } })
    const { next, entry } = edit(boardOf(), (draft) => { draft.cards = [...draft.cards, cardOf('mine')] })
    const step = { ...entry, inversePatches: [
      { op: 'replace' as const, path: ['cards'], value: [watched] },
    ] }

    const agent = change(next, (draft) => { draft.cards.push(cardOf('agent')) })
    expect(rebaseUndoStackForAuthoritativeUpdate([step], 'undo', next, agent)).toEqual([])
    expect(reads).toBe(0)
  })
})

describe('moving a Send onto a Board that an agent changed', () => {
  const room = (...texts: string[]): AskRoom => ({
    standaloneParticipants: [],
    ...(texts.length ? { activeVersionId: 'v1' } : {}),
    versions: texts.length ? [{
      id: 'v1', number: 1,
      messages: texts.map((text, index) => ({
        id: `m${index}`, role: index ? 'assistant' : 'user', text, createdAt: '2026-01-01T00:00:00.000Z',
      })),
    }] : [],
  })
  const start = boardOf({ cards: [{ ...cardOf('ask'), kind: 'askAi' }, cardOf('b')] })
  const older = edit(start, (draft) => { draft.cards[0]!.meta = { reachMode: 'research' } })
  const sent = change(older.next, (draft) => {
    draft.cards[0]!.meta = writeAskV3Meta(draft.cards[0]!.meta, room('Why?', 'Because.'))
  })
  const { undoStack } = undoStacksWithSend({ undoStack: [older.entry], redoStack: [] }, newSend(), older.next.cards[0]!, sent.cards[0]!, [])
  const entry = undoStack[1] as Parameters<typeof takeSendBack>[1]
  const withAgentNote = (board: BoardCommitState) => change(board, (draft) => { draft.cards.push(cardOf('agent')) })

  it('keeps the Send and the older step on the same Card', () => {
    expect(entry).toMatchObject({ kind: 'send' })
    expect(rebaseUndoStackForAuthoritativeUpdate(undoStack, 'undo', sent, withAgentNote(sent))).toEqual(undoStack)
  })

  it('keeps a Send that can be redone and the later step on the same Card', () => {
    const later = edit(sent, (draft) => {
      const { [ASK_V3_META_KEY]: _room, ...rest } = draft.cards[0]!.meta!
      draft.cards[0]!.meta = rest
    })
    const taken = takeSendBack(sent, entry)
    expect(putSendBack(taken.next, taken.entry!).next.cards).toEqual(sent.cards)
    const redoStack = [later.entry, taken.entry!]

    expect(rebaseUndoStackForAuthoritativeUpdate(redoStack, 'redo', taken.next, withAgentNote(taken.next))).toEqual(redoStack)
  })
})
