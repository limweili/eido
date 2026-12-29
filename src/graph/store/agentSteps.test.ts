import { describe, expect, it } from 'vitest'
import {
  applyRingPatches,
  captureCommitPatches,
  withItemIds,
  type BoardCommitState,
  type PatchUndoEntry,
} from '../commitFunnel'
import type { Card, Connection, Highlight, Output } from '../types'
import { CARD_AI_PROVIDER_SETTING } from '../../brain/cardAiSettings'
import { writeSetting } from '../../persistence/settingsEnvelope'
import { LINK_PREVIEW_EXTRAS_SETTING } from '../../shared/linkPreview'
import { boardStepBetween, replayBoardStep } from './agentSteps'
import { replayStepOnLiveBoard } from './stepReplay'
import { olderStepsAfterReplay, undoStackAfterAgentChange } from './undoRebase'

const AT = '2026-01-01T00:00:00.000Z'

const cardOf = (id: string, parts: Partial<Card> = {}): Card => ({
  id, kind: 'note', blocks: [{ id: `${id}-block`, text: id }], position: { x: 0, y: 0 }, ...parts,
})

const connectionOf = (id: string, from: string, to: string): Connection => ({
  id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds',
})

const outputOf = (id: string, resultCardId: string): Output => ({ id, resultCardId, versions: [] })

const highlightOf = (id: string, cardId: string): Highlight => ({
  id, cardId, tagId: 'tag', text: id, occurrence: 0, createdAt: AT,
})

const TAG = { id: 'tag', name: 'Tag', color: 'yellow', createdAt: AT }

const boardOf = (cards: Card[], parts: Partial<BoardCommitState> = {}): BoardCommitState => ({
  cards, connections: [], outputs: [], runs: [], highlights: [], highlightTags: [], compactionSummaries: [], ...parts,
})

const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id)

const [a, b, c] = [cardOf('a'), cardOf('b'), cardOf('c')]
const added = cardOf('added')

function undoAgent(before: BoardCommitState, after: BoardCommitState, live: BoardCommitState) {
  return replayBoardStep(live, boardStepBetween(before, after)!, 'undo')
}

const stepOf = (board: BoardCommitState, change: (draft: BoardCommitState) => void) => {
  const { next, forwardPatches, inversePatches } = captureCommitPatches(board, change)
  const entry: PatchUndoEntry = {
    kind: 'patches', id: 'entry', commitId: 'commit', label: 'Edit', createdAt: AT,
    forwardPatches: withItemIds(board, forwardPatches), inversePatches: withItemIds(board, inversePatches),
  }
  return { next, entry }
}

describe('undoing an agent step on a Board that the person changed afterwards', () => {
  it.each<[string, Partial<BoardCommitState>]>([
    ['connected to', { connections: [connectionOf('mine', 'a', 'added')] }],
    ['connected from', { connections: [connectionOf('mine', 'added', 'a')] }],
    ['got an answer in', { outputs: [outputOf('mine', 'added')] }],
    ['put another Card into', { cards: [cardOf('a', { groupId: 'added' }), added] }],
  ])('keeps an added Card that the person %s', (_work, later) => {
    const after = boardOf([a, added])
    const undone = undoAgent(boardOf([a]), after, { ...after, ...later })

    expect(ids(undone.cards)).toEqual(['a', 'added'])
    expect(undone).toMatchObject(later)
  })

  it('removes an added Group that the agent itself filled, and keeps its Cards', () => {
    const undone = undoAgent(
      boardOf([a]),
      boardOf([cardOf('a', { groupId: 'added' }), added]),
      boardOf([cardOf('a', { groupId: 'added' }), added]),
    )

    expect(undone.cards).toEqual([a])
  })

  it('keeps an added Connection that the person changed', () => {
    const wire = connectionOf('wire', 'a', 'b')
    const undone = undoAgent(
      boardOf([a, b]),
      boardOf([a, b], { connections: [wire] }),
      boardOf([a, b], { connections: [{ ...wire, strength: 'weak' }] }),
    )

    expect(undone.connections).toEqual([{ ...wire, strength: 'weak' }])
  })

  it('does not bring back what belonged to a Card or tag that is gone', () => {
    const before = boardOf([a, b], {
      connections: [connectionOf('wire', 'a', 'b')],
      outputs: [outputOf('answer', 'b')],
      highlights: [highlightOf('on-b', 'b'), highlightOf('on-a', 'a')],
      highlightTags: [TAG],
    })
    const undone = undoAgent(before, boardOf([a, b], { highlightTags: [TAG] }), boardOf([a]))

    expect(undone).toEqual(boardOf([a]))
  })

  it('brings a Card back outside a Group that is gone', () => {
    const group = cardOf('group', { kind: 'group' })
    const member = cardOf('b', { groupId: 'group' })

    expect(undoAgent(boardOf([group, member]), boardOf([group]), boardOf([])).cards).toEqual([b])
  })

  it('keeps the whole place of a Card that the person moved along one axis', () => {
    const at = (x: number, y: number) => boardOf([cardOf('a', { position: { x, y } })])

    expect(undoAgent(at(0, 0), at(50, 60), at(50, 90)).cards[0]?.position).toEqual({ x: 50, y: 90 })
  })

  it('keeps the whole size of a Card that the person resized along one axis', () => {
    const sized = (width: number, height: number) => boardOf([cardOf('a', { size: { width, height } })])

    expect(undoAgent(sized(200, 100), sized(300, 150), sized(300, 400)).cards[0]?.size)
      .toEqual({ width: 300, height: 400 })
  })

  it('keeps the whole Mod that the person set', () => {
    const mod = (title: string, accent: string) => boardOf([
      cardOf('a', { kind: 'mod', modV2: { title, accent } as Card['modV2'] }),
    ])

    expect(undoAgent(mod('Before', 'red'), mod('Agent', 'mint'), mod('Mine', 'mint')).cards[0]?.modV2)
      .toEqual({ title: 'Mine', accent: 'mint' })
  })

  it('keeps the colour and fill that the person chose together', () => {
    const coloured = (headerColor: string, headerFill: Card['headerFill']) => (
      boardOf([cardOf('a', { headerColor, headerFill })])
    )

    expect(undoAgent(coloured('red', 'full'), coloured('mint', 'half'), coloured('blue', 'half')))
      .toEqual(coloured('blue', 'half'))
    expect(undoAgent(coloured('red', 'full'), coloured('mint', 'half'), boardOf([a]))).toEqual(boardOf([a]))
  })

  it('keeps the model when the person chose another provider for it', () => {
    const ask = cardOf('a', { kind: 'askAi', model: 'model-1' })
    const agent = { ...ask, model: 'model-2' }
    const mine = { ...agent, meta: writeSetting(agent, CARD_AI_PROVIDER_SETTING, 'codex') }

    expect(undoAgent(boardOf([ask]), boardOf([agent]), boardOf([agent]))).toEqual(boardOf([ask]))
    expect(undoAgent(boardOf([ask]), boardOf([agent]), boardOf([mine]))).toEqual(boardOf([mine]))
  })

  it('keeps a colour without a fill that the person chose', () => {
    const undone = undoAgent(
      boardOf([cardOf('a', { headerColor: 'red', headerFill: 'full' })]),
      boardOf([cardOf('a', { headerColor: 'mint' })]),
      boardOf([cardOf('a', { headerColor: 'blue' })]),
    )

    expect(undone.cards).toStrictEqual([cardOf('a', { headerColor: 'blue' })])
  })

  it('keeps the Cards in an added Group that the person named, in the place they have there', () => {
    const member = cardOf('a', { groupId: 'added', position: { x: 3000, y: 3000 } })
    const group = cardOf('added', { kind: 'group' })
    const live = boardOf([member, { ...group, title: 'Mine' }])

    expect(undoAgent(boardOf([a]), boardOf([member, group]), live)).toEqual(live)
  })

  it('keeps the answers and highlights of an added Card that the person typed in', () => {
    const parts = { outputs: [outputOf('answer', 'added')], highlights: [highlightOf('mark', 'added')] }
    const live = boardOf([a, { ...added, title: 'Mine' }], { ...parts, highlightTags: [TAG] })

    expect(undoAgent(
      boardOf([a], { highlightTags: [TAG] }), boardOf([a, added], { ...parts, highlightTags: [TAG] }), live,
    )).toEqual(live)
  })

  it('removes an added Card on which the app only stored more link previews', () => {
    const preview = { url: 'https://example.invalid/', status: 'ready' as const }
    const previewed = { ...added, meta: writeSetting(added, LINK_PREVIEW_EXTRAS_SETTING, [preview]) }

    expect(undoAgent(boardOf([a]), boardOf([a, added]), boardOf([a, previewed]))).toEqual(boardOf([a]))
  })

  it('does not connect the same Cards twice', () => {
    const [wire, again] = [connectionOf('wire', 'a', 'b'), connectionOf('again', 'a', 'b')]
    const [before, after] = [boardOf([a, b], { connections: [wire] }), boardOf([a, b])]
    const live = boardOf([a, b], { connections: [again] })

    expect(undoAgent(before, after, live).connections).toEqual([again])
    expect(undoAgent(before, live, live).connections).toEqual([wire])
  })

  it('brings back a second Connection between two Cards that the agent deleted', () => {
    const [wire, twin] = [connectionOf('wire', 'a', 'b'), connectionOf('twin', 'a', 'b')]
    const [before, after] = [boardOf([a, b], { connections: [wire, twin] }), boardOf([a, b], { connections: [wire] })]

    expect(undoAgent(before, after, after)).toEqual(before)
  })

  it('removes an added Ask AI Card on which the app only noted the provider of the Board', () => {
    const ask = { ...added, kind: 'askAi' as const, model: 'model-1' }
    const noted = { ...ask, meta: writeSetting(ask, CARD_AI_PROVIDER_SETTING, 'openrouter') }

    expect(undoAgent(boardOf([a]), boardOf([a, ask]), boardOf([a, noted]))).toEqual(boardOf([a]))
  })

  it('does not choose an answer that is gone', () => {
    const answers = (chosenVersionId: string, ...versions: string[]) => boardOf([a], {
      outputs: [{ ...outputOf('answer', 'a'), chosenVersionId, versions: versions.map((id, index) => (
        { id, number: index + 1, text: id, createdAt: AT, fromRunId: `run-${id}` }
      )) }],
    })
    const live = answers('one', 'one')

    expect(undoAgent(answers('two', 'one', 'two'), answers('one', 'one', 'two'), live)).toEqual(live)
  })

  it.each<[string, Partial<Card>]>([
    ['moved', { position: { x: 90, y: 0 } }],
    ['resized', { size: { width: 300, height: 200 } }],
    ['brought to the front', { zIndex: 7 }],
    ['put into a Group', { groupId: 'group' }],
  ])('removes an added Card that was only %s', (_change, later) => {
    const group = cardOf('group', { kind: 'group' })

    expect(undoAgent(boardOf([group]), boardOf([group, added]), boardOf([group, { ...added, ...later }])))
      .toEqual(boardOf([group]))
  })

  it('keeps a deleted Card as it is when it is already back', () => {
    const live = boardOf([cardOf('a', { title: 'Mine' })])

    expect(undoAgent(boardOf([a]), boardOf([]), live)).toEqual(live)
  })

  it.each<[string, Partial<Card>, Partial<Card>, Partial<Card>, Partial<Card>]>([
    ['a paragraph the agent added and the person changed',
      { blocks: [{ id: 'one', text: 'One' }] },
      { blocks: [{ id: 'one', text: 'One' }, { id: 'two', text: 'Agent' }] },
      { blocks: [{ id: 'one', text: 'One' }, { id: 'two', text: 'Mine' }] },
      { blocks: [{ id: 'one', text: 'One' }, { id: 'two', text: 'Mine' }] }],
    ['two paragraphs that share an id',
      { blocks: [{ id: 'one', text: 'Before' }] },
      { blocks: [{ id: 'one', text: 'Agent' }] },
      { blocks: [{ id: 'one', text: 'Mine' }, { id: 'one', text: 'Also mine' }] },
      { blocks: [{ id: 'one', text: 'Mine' }, { id: 'one', text: 'Also mine' }] }],
    ['a list without ids', { meta: { list: ['before'] } }, { meta: { list: [] } }, { meta: { list: ['mine'] } }, { meta: { list: ['mine'] } }],
    ['a value that the agent replaced with another one',
      { meta: { value: { id: 'before', text: 'Before' } } },
      { meta: { value: { id: 'agent', text: 'Agent' } } },
      { meta: { value: { id: 'agent', text: 'Mine' } } },
      { meta: { value: { id: 'agent', text: 'Mine' } } }],
    ['a value that the person replaced with another one',
      { meta: { value: { id: 'one', text: 'Before' } } },
      { meta: { value: { id: 'one', text: 'Agent' } } },
      { meta: { value: { id: 'mine', text: 'Agent' } } },
      { meta: { value: { id: 'mine', text: 'Agent' } } }],
  ])('never mixes or loses %s', (_value, before, agent, mine, kept) => {
    expect(undoAgent(boardOf([cardOf('a', before)]), boardOf([cardOf('a', agent)]), boardOf([cardOf('a', mine)])))
      .toEqual(boardOf([cardOf('a', kept)]))
  })

  it('leaves no answer chosen when Undo removes the one that the person chose', () => {
    const answers = (chosenVersionId: string | undefined, ...versions: string[]) => boardOf([a], {
      outputs: [{ ...outputOf('answer', 'a'), ...(chosenVersionId ? { chosenVersionId } : {}), versions: versions.map((id, index) => (
        { id, number: index + 1, text: id, createdAt: AT, fromRunId: `run-${id}` }
      )) }],
    })

    expect(undoAgent(answers('one', 'one'), answers('one', 'one', 'two'), answers('two', 'one', 'two')))
      .toStrictEqual(answers(undefined, 'one'))
  })

  it('restores the order the agent changed, with a Card that the person added since', () => {
    const undone = undoAgent(boardOf([a, b, c]), boardOf([c, b, a]), boardOf([c, b, a, cardOf('mine')]))

    expect(ids(undone.cards)).toEqual(['a', 'mine', 'b', 'c'])
  })

  it('keeps an order that the person changed after the agent', () => {
    const undone = undoAgent(boardOf([a, b, c]), boardOf([c, b, a]), boardOf([b, c, a]))

    expect(ids(undone.cards)).toEqual(['b', 'c', 'a'])
  })
})

describe('older steps of the person after an agent step', () => {
  const { next: moved, entry: move } = stepOf(boardOf([a, b]), (draft) => { draft.cards[1]!.position.x = 40 })

  it('finds the same Card again when a kept agent Card shifts the list', () => {
    const [step] = olderStepsAfterReplay([move], 'undo', moved, { ...moved, cards: [added, ...moved.cards] })

    expect((step as PatchUndoEntry).inversePatches[0]?.path.slice(0, 2)).toEqual(['cards', 2])
  })

  it('never replays a step on another Card when the list is not what the step left', () => {
    const undone = (live: BoardCommitState) => {
      const { patches, entry } = replayStepOnLiveBoard(live, move, 'undo')
      return { next: applyRingPatches(live, patches), entry }
    }
    const movedB = cardOf('b', { position: { x: 45, y: 0 } })
    const shifted = undone(boardOf([added, a, movedB]))

    expect(shifted.next.cards).toEqual([added, a, b])
    const { patches } = replayStepOnLiveBoard(boardOf([b, a]), shifted.entry, 'redo')
    expect(applyRingPatches(boardOf([b, a]), patches).cards).toEqual([movedB, a])
    const elsewhere = cardOf('elsewhere', { position: { x: 7, y: 0 } })
    expect(undone(boardOf([a, elsewhere])).next.cards).toEqual([a, elsewhere])
  })

  it('finds the edited Card by id in a step that also removes the last Card', () => {
    const { entry } = stepOf(boardOf([a, b]), (draft) => {
      draft.cards[0]!.position.x = 40
      draft.cards.pop()
    })
    const live = boardOf([added, cardOf('a', { position: { x: 40, y: 0 } })])
    const { patches } = replayStepOnLiveBoard(live, entry, 'undo')

    expect(applyRingPatches(live, patches).cards).toEqual([added, b, a])
  })

  it('keeps the order of the kept agent Cards in a step that replaces the whole list', () => {
    const [first, second] = [cardOf('first'), cardOf('second')]
    const { next, entry } = stepOf(boardOf([a, b]), (draft) => { draft.cards.splice(1, 1) })
    const deletion = { ...entry, inversePatches: [{ op: 'replace' as const, path: ['cards'], value: [a, b] }] }
    const kept = (...cards: Card[]) => boardOf([a, ...cards])
    const stack = undoStackAfterAgentChange([deletion], next, kept(first), next, kept(first), true)
    const keptSecond = olderStepsAfterReplay(stack, 'undo', kept(first), kept(first, second))
    const [step] = olderStepsAfterReplay(keptSecond.slice(0, 1), 'undo', kept(second), kept(first, second))

    expect(ids((step as PatchUndoEntry).inversePatches[0]?.value as Card[])).toEqual(['a', 'b', 'first', 'second'])
  })

  it('drops a step on a Card whose content is not what the step left', () => {
    const { next, entry } = stepOf(boardOf([a, b]), (draft) => {
      draft.cards = [cardOf('a', { title: 'Mine' }), b]
    })
    const typed = boardOf([cardOf('a', { title: 'Typed later' }), b, added])
    const elsewhere = boardOf([next.cards[0]!, cardOf('b', { title: 'Typed later' }), added])
    const inOneList = { ...entry, inversePatches: [{ op: 'replace' as const, path: ['cards'], value: [a, b] }] }

    expect(olderStepsAfterReplay([inOneList], 'undo', next, typed)).toEqual([])
    expect(olderStepsAfterReplay([inOneList], 'undo', next, elsewhere)).toHaveLength(1)
  })

  it('finds the same Card again when Undo of the agent step gives another order', () => {
    const [before, after] = [boardOf([a, b]), boardOf([b, a])]
    const live = boardOf([a, b, c])
    const { next, entry } = stepOf(live, (draft) => { draft.cards[2]!.position.x = 40 })
    const stack = undoStackAfterAgentChange(
      [entry], next, { ...next, cards: [next.cards[1]!, next.cards[0]!, next.cards[2]!] }, before, after, true,
    )

    expect((stack[0] as PatchUndoEntry).inversePatches[0]?.path.slice(0, 2)).toEqual(['cards', 1])
    expect(stack).toHaveLength(2)
  })

  it('adds no agent step when the change of the person replaced all of it', () => {
    const typed = boardOf([cardOf('a', { title: 'Mine' })])

    expect(undoStackAfterAgentChange(
      [], typed, typed, boardOf([a]), boardOf([cardOf('a', { title: 'Agent' })]), true,
    )).toEqual([])
  })
})
