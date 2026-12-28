import { describe, expect, it } from 'vitest'
import type { Card, Connection } from '../graph/types'
import type { DebateParticipant } from './askMode'
import { debateHeldBackCards } from './roomPrivacy'

function card(id: string, extra: Partial<Card> = {}): Card {
  return { id, kind: 'note', title: id, blocks: [{ id: id + '-block', text: id }], position: { x: 0, y: 0 }, ...extra }
}

function feed(from: string, to = 'ask', extra: Partial<Connection> = {}): Connection {
  return {
    id: `w-${from}-${to}`, from: { cardId: from }, to: { cardId: to },
    role: 'feeds', strength: 'strong', polarity: 'helps', ...extra,
  }
}

const left: DebateParticipant = { id: 'wire:w-left-ask', noteId: 'left', provider: 'codex', model: 'default' }
const right: DebateParticipant = { ...left, id: 'wire:w-right-ask', noteId: 'right' }
const inPack = (id: string, extra: Partial<Card> = {}) => card(id, { groupId: 'pack', ...extra })

function heldBack(cards: Card[], connections: Connection[], participant = left) {
  const board = {
    cards: [card('ask', { kind: 'askAi' }), card('left'), card('right'), ...cards],
    connections: [feed('left'), feed('right'), ...connections],
  }
  return Object.fromEntries([...debateHeldBackCards(participant, board, [left, right])]
    .map(([holder, held]) => [holder, held.map((item) => item.id)]))
}

const pack = card('pack', { kind: 'group' })
const bothRead = [feed('pack', 'left'), feed('pack', 'right')]

describe('debateHeldBackCards', () => {
  it('names nothing when every AI gets all of its Cards', () => {
    expect(heldBack([pack, inPack('fact')], bothRead)).toEqual({})
    expect(heldBack([pack, inPack('fact'), card('aside')], [...bothRead, feed('aside', 'right')])).toEqual({})
  })

  it('names a Card in a Group that both AIs read when it also feeds the other AI', () => {
    const cards = [pack, inPack('fact'), inPack('proof')]
    expect(heldBack(cards, [...bothRead, feed('proof', 'right')])).toEqual({ pack: ['proof'] })
    expect(heldBack(cards, [...bothRead, feed('proof', 'right')], right)).toEqual({})
  })

  it('names the answer held back from an AI that gets its question', () => {
    const cards = [pack, inPack('question', { kind: 'askAi' }), inPack('answer', { kind: 'result' })]
    expect(heldBack(cards, [...bothRead, feed('question', 'answer'), feed('answer', 'right')]))
      .toEqual({ pack: ['answer'] })
    expect(heldBack([pack, card('question', { kind: 'askAi' }), inPack('answer', { kind: 'result' })],
      [...bothRead, feed('question', 'left'), feed('question', 'answer'), feed('answer', 'right')]))
      .toEqual({ pack: ['answer'], question: ['answer'] })
  })

  it('names the own Card of another AI where it feeds this AI', () => {
    expect(heldBack([], [feed('right', 'left')])).toEqual({ left: ['right'] })
    expect(heldBack([card('upstream')], [feed('upstream', 'left'), feed('right', 'upstream')])).toEqual({ upstream: ['right'] })
  })

  it('leaves out Avoid, Mods and titles, which this AI would not read there anyway', () => {
    expect(heldBack([], [feed('right', 'left', { polarity: 'pushesAgainst' })])).toEqual({})
    expect(heldBack([], [feed('right', 'left', { role: 'modifies' })])).toEqual({})
    const theirs = card('theirs', { kind: 'group' })
    for (const kind of ['title', 'mod'] as const) {
      expect(heldBack([theirs, card('label', { kind, groupId: 'theirs' })], [feed('theirs', 'right'), feed('label', 'left')])).toEqual({})
    }
  })

  it('looks at what feeds the Cards inside the AI\'s own Group, but not inside a Group that supports it', () => {
    const crew = { ...left, id: 'wire:w-pack-ask', noteId: 'pack' }
    const board = (wires: Connection[]) => ({
      cards: [card('ask', { kind: 'askAi' }), card('left'), card('right'), pack, inPack('fact')],
      connections: [feed('right'), feed('right', 'fact'), ...wires],
    })
    const held = (participant: DebateParticipant, wires: Connection[]) =>
      [...debateHeldBackCards(participant, board(wires), [participant, right])].map(([holder, cards]) => [holder, cards.map((item) => item.id)])
    expect(held(crew, [feed('pack')])).toEqual([['pack', ['right']]])
    expect(held(left, [feed('left'), feed('pack', 'left')])).toEqual([])
  })

  it('does not look at what feeds a Card this AI does not get, or a Result Card', () => {
    const crew = { ...left, id: 'wire:w-pack-ask', noteId: 'pack' }
    const third = { ...left, id: 'wire:w-third-ask', noteId: 'third' }
    const board = {
      cards: [card('ask', { kind: 'askAi' }), inPack('right'), card('third'), pack, inPack('answer', { kind: 'result' })],
      connections: [feed('pack'), feed('right'), feed('third'), feed('third', 'right'), feed('third', 'answer')],
    }
    expect([...debateHeldBackCards(crew, board, [crew, right, third])].map(([holder, cards]) => [holder, cards.map((item) => item.id)]))
      .toEqual([['pack', ['right']]])
  })
})
