import { describe, expect, it } from 'vitest'
import type { Card, Connection, Output } from '../graph/types'
import { createSeedMod } from '../mods/seeds'
import { ASK_V3_META_KEY, type DebateParticipant } from './askMode'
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

const createdAt = '2026-01-01T00:00:00.000Z'
const outputs: Output[] = [{
  id: 'out', resultCardId: 'answer', chosenVersionId: 'v',
  versions: [{ id: 'v', number: 1, text: 'Result text', createdAt, fromRunId: 'run' }],
}]

function heldBack(cards: Card[], connections: Connection[], participant = left) {
  const board = {
    cards: [card('ask', { kind: 'askAi' }), card('left'), card('right'), ...cards],
    connections: [feed('left'), feed('right'), ...connections],
    outputs,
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

  it('does not name a Result Card under a question that sends its own newer answer', () => {
    const question = card('question', { kind: 'askAi', meta: { [ASK_V3_META_KEY]: { mode: 'answer', answerVersions: [
      { id: 'i', number: 1, prompt: 'Why?', text: 'Inline text', model: 'default', createdAt: '2026-02-01T00:00:00.000Z' },
    ] } } })
    expect(heldBack([pack, question, inPack('answer', { kind: 'result' })],
      [...bothRead, feed('question', 'left'), feed('question', 'answer'), feed('answer', 'right')]))
      .toEqual({ pack: ['answer'] })
  })

  it('names a Mod in a Group that both AIs read when it is set on a Card that only the other AI gets', () => {
    const tone = (target: string) => feed('tone', target, { role: 'modifies' })
    const cards = [pack, inPack('fact'), inPack('tone', { kind: 'mod', modV2: createSeedMod('switch') }), card('theirs')]
    expect(heldBack(cards, [...bothRead, tone('right')])).toEqual({ pack: ['tone'] })
    expect(heldBack(cards, [...bothRead, tone('right')], right)).toEqual({})
    expect(heldBack(cards, [...bothRead, feed('theirs', 'right'), tone('theirs')])).toEqual({ pack: ['tone'] })
    for (const target of ['left', 'fact', 'pack', 'ask']) expect(heldBack(cards, [...bothRead, tone(target)])).toEqual({})
    expect(heldBack(cards, [...bothRead, feed('pack'), tone('right')])).toEqual({ pack: ['tone'] })
    for (const target of ['left', 'fact', 'pack', 'ask']) expect(heldBack(cards, [...bothRead, feed('pack'), tone(target)])).toEqual({})
  })

  it('does not name a Mod that says nothing', () => {
    const mod = createSeedMod('switch')
    const silent = { ...mod, state: { ...mod.state, items: mod.state.items.map((item) => ({ ...item, on: false })) } }
    const cards = [pack, inPack('fact'), inPack('tone', { kind: 'mod', modV2: silent })]
    expect(heldBack(cards, [...bothRead, feed('tone', 'right', { role: 'modifies' })])).toEqual({})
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
      outputs,
    })
    const held = (participant: DebateParticipant, wires: Connection[]) =>
      [...debateHeldBackCards(participant, board(wires), [participant, right])].map(([holder, cards]) => [holder, cards.map((item) => item.id)])
    expect(held(crew, [feed('pack')])).toEqual([['pack', ['right']]])
    expect(held(left, [feed('left'), feed('pack', 'left')])).toEqual([])
  })

  it('names what feeds a Group or title inside the AI\'s own Group', () => {
    const crew = { ...left, id: 'wire:w-pack-ask', noteId: 'pack' }
    for (const kind of ['group', 'title'] as const) {
      const board = {
        cards: [card('ask', { kind: 'askAi' }), card('right'), pack, inPack('inner', { kind })],
        connections: [feed('pack'), feed('right'), feed('right', 'inner')],
        outputs,
      }
      expect(debateHeldBackCards(crew, board, [crew, right]).get('pack')?.map((item) => item.id)).toEqual(['right'])
    }
  })

  it('does not name the answer of a damaged question inside a Group, which would never be sent there', () => {
    const crew = { ...left, id: 'wire:w-pack-ask', noteId: 'pack' }
    const theirs = { ...left, id: 'wire:w-answer-ask', noteId: 'answer' }
    const held = (meta: Card['meta']) => debateHeldBackCards(crew, {
      cards: [card('ask', { kind: 'askAi' }), pack, inPack('question', { kind: 'askAi', meta }), card('answer', { kind: 'result' })],
      connections: [feed('pack'), feed('answer'), feed('question', 'answer')],
      outputs,
    }, [crew, theirs]).get('pack')?.map((item) => item.id)
    expect(held(undefined)).toEqual(['answer'])
    expect(held({ unreadable: { reason: 'damaged', records: [] } })).toBeUndefined()
  })

  it('names the answer of a damaged question that feeds this AI directly, where it would have been sent', () => {
    const question = card('question', { kind: 'askAi', meta: { unreadable: { reason: 'damaged', records: [] } } })
    expect(heldBack([pack, question, inPack('answer', { kind: 'result' })],
      [...bothRead, feed('question', 'left'), feed('question', 'answer'), feed('answer', 'right')]))
      .toEqual({ pack: ['answer'], question: ['answer'] })
  })

  it('does not look at what feeds a Card this AI does not get, or a Result Card', () => {
    const crew = { ...left, id: 'wire:w-pack-ask', noteId: 'pack' }
    const third = { ...left, id: 'wire:w-third-ask', noteId: 'third' }
    const board = {
      cards: [card('ask', { kind: 'askAi' }), inPack('right'), card('third'), pack, inPack('answer', { kind: 'result' })],
      connections: [feed('pack'), feed('right'), feed('third'), feed('third', 'right'), feed('third', 'answer')],
      outputs,
    }
    expect([...debateHeldBackCards(crew, board, [crew, right, third])].map(([holder, cards]) => [holder, cards.map((item) => item.id)]))
      .toEqual([['pack', ['right']]])
  })
})
