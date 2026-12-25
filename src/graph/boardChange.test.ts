import { describe, expect, it } from 'vitest'
import { deriveBoardChange } from './boardChange'
import type { BoardCommitState } from './commitFunnel'
import type { Card } from './types'

function note(id: string): Card {
  return { id, kind: 'note', blocks: [], position: { x: 0, y: 0 } }
}

function board(cards: Card[]): BoardCommitState {
  return {
    cards, connections: [], outputs: [], runs: [], highlights: [], highlightTags: [], compactionSummaries: [],
  }
}

describe('Board change projection', () => {
  it('does not traverse untouched collections on a one-Card edit', () => {
    const card = note('a')
    const before = board([card])
    before.connections = new Proxy(before.connections, {
      get() { throw new Error('read an unrelated Connection') },
    })
    const after = { ...before, cards: [{ ...card, title: 'changed' }] }
    expect(deriveBoardChange(before, after, [
      { op: 'replace', path: ['cards', 0], value: after.cards[0] },
    ])).toEqual({ cards: { updated: ['a'] }, cardAspects: ['content'] })
  })

  it('reports patch order, then replacements, then displaced Cards in saved order', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(note)
    const before = board([a, b, c, d])
    const after = board([d, { ...b, groupId: 'g' }, { ...c, title: 'changed' }, a])
    expect(deriveBoardChange(before, after, [
      { op: 'replace', path: ['cards', 2, 'title'], value: 'changed' },
    ])).toEqual({
      cards: { updated: ['c', 'b', 'd', 'a'] },
      cardAspects: ['content', 'layer', 'order', 'grouping'],
    })
  })

  it('describes cloned records in an array replacement when undoing an insertion', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(note)
    const before = board([a, b, c])
    const after = board([{ ...a, groupId: 'g' }, { ...b }])
    expect(deriveBoardChange(before, after, [
      { op: 'replace', path: ['cards'], value: after.cards },
    ])).toEqual({
      cards: { updated: ['a', 'b'], removed: ['c'] },
      cardAspects: ['grouping', 'content'],
    })
  })

  it('distinguishes insertions, removals and edits from a pure reorder', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(note)
    const before = board([a, b, c])
    const inserted = board([d, a, b, c])
    expect(deriveBoardChange(before, inserted, [])).toEqual({ cards: { added: ['d'] } })
    expect(deriveBoardChange(inserted, before, [])).toEqual({ cards: { removed: ['d'] } })
    expect(deriveBoardChange(before, board([c, d, { ...a, position: { x: 1, y: 2 } }]), [])).toEqual({
      cards: { added: ['d'], removed: ['b'], updated: ['a'] },
      cardAspects: ['position'],
    })
    expect(deriveBoardChange(before, board([a, b, c]), [])).toBeNull()
  })
})
