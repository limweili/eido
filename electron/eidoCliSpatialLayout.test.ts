import { describe, expect, it } from 'vitest'
import { assertZeroOverlap, layoutSpatialMap, type SpatialNode } from './eidoCliSpatialLayout'

const note = (id: string) => ({ id, heading: id })
const board = {
  title: 'Map',
  autoChain: true,
  columns: [{
    title: 'First',
    identity: 'mint',
    groups: [
      { title: 'Questions', cards: [note('a'), note('b')] },
      { title: 'Evidence', identity: 'red', cards: [note('c')] },
    ],
    ungroupedCards: [note('d'), { ...note('e'), identity: 'blue' }],
  }, {
    title: 'Second', autoChain: false, ungroupedCards: [note('f'), note('g')],
  }],
  connections: [{ from: 'b', to: 'c', strength: 'weak', polarity: 'pushesAgainst', reason: 'Check' }],
}

describe('declarative spatial layout', () => {
  it('places aligned titles and exact nested frames with the three spacing tiers', () => {
    const layout = layoutSpatialMap(board)
    expect(layout).toEqual(layoutSpatialMap(board))
    expect(layout.nodes).toMatchObject([
      { kind: 'title', x: 20, y: -160, width: 340, height: 70 },
      { kind: 'group', identity: 'mint', x: 0, y: 0, width: 380, height: 520 },
      { id: 'a', x: 40, y: 70, width: 300, height: 150, identity: 'mint' },
      { id: 'b', x: 40, y: 330 },
      { kind: 'group', x: 0, y: 740, width: 380, height: 260, identity: 'red' },
      { id: 'c', y: 810 },
      { id: 'd', y: 1220 },
      { id: 'e', y: 1480, identity: 'blue' },
      { kind: 'title', x: 800, y: -160 },
      { id: 'f', x: 820, y: 0 },
      { id: 'g', x: 820, y: 260 },
    ])
    expect(layout.connections).toEqual([
      board.connections[0],
      { from: 'a', to: 'b', strength: 'strong', polarity: 'helps' },
      { from: 'c', to: 'd', strength: 'strong', polarity: 'helps' },
      { from: 'd', to: 'e', strength: 'strong', polarity: 'helps' },
    ])
  })

  it('expands for headings, wrapped text and newlines without losing the 110 pixel gap', () => {
    const { nodes, connections } = layoutSpatialMap({ columns: [{
      title: 'Tall', autoChain: true, groups: [{ title: 'Group', cards: [
        { id: 'a', heading: 'A'.repeat(260) },
        { ...note('b'), body: '文'.repeat(120) },
        { ...note('c'), body: 'line\n'.repeat(40) },
      ] }],
    }] })
    const notes = nodes.slice(2)
    for (const [i, card] of notes.entries()) {
      expect(card.height).toBeGreaterThan(150)
      if (i) expect(card.y).toBe(notes[i - 1]!.y + notes[i - 1]!.height + 110)
    }
    expect(nodes[1]!.height).toBe(notes[2]!.y + notes[2]!.height + 40)
    expect(connections).toHaveLength(2)
  })

  it('detects every forbidden collision while allowing containment and touching edges', () => {
    const [title, group, a, b, other] = layoutSpatialMap(board).nodes as SpatialNode[]
    const collide = (one: SpatialNode, two: SpatialNode) => assertZeroOverlap([
      one, { ...two, x: one.x, y: one.y },
    ])
    expect(() => collide(a!, b!)).toThrow(/overlap.*note:a.*note:b/)
    expect(() => collide(a!, title!)).toThrow(/overlap/)
    expect(() => collide(group!, other!)).toThrow(/overlap/)
    expect(() => collide(group!, title!)).toThrow(/overlap/)
    expect(() => collide(other!, a!)).toThrow(/overlap/)
    expect(() => assertZeroOverlap([group!, a!, { ...title!, y: -70 }])).not.toThrow()
  })

  it.each([
    [{ columns: [] }, /at least one column/],
    [{ columns: [{}] }, /title/],
    [{ ...board, autoChain: 1 }, /boolean/],
    [{ columns: [{ title: 'A', groups: null }] }, /array/],
    [{ columns: [{ title: 'A', groups: [{ title: 'G' }] }] }, /cards/],
    [{ columns: [{ title: 'A', identity: 'gold' }] }, /identity/],
    [{ columns: [{ title: 'A', ungroupedCards: [note(' ')] }] }, /id/],
    [{ columns: [...board.columns, { title: 'C', ungroupedCards: [note('a')] }] }, /duplicate/],
    [{ ...board, connections: [{ from: 'a', to: 'a' }] }, /itself/],
    [{ ...board, connections: [{ from: 'missing', to: 'c' }] }, /declared/],
    [{ ...board, connections: [{ from: 'a', to: 'b', strength: 'high' }] }, /strength/],
    [{ ...board, connections: [{ from: 'a', to: 'b', polarity: 'bad' }] }, /polarity/],
    [{ ...board, connections: [...board.connections, ...board.connections] }, /duplicates/],
    [{ ...board, connections: [{ from: 'a', to: 'b', reason: 'x'.repeat(8193) }] }, /reason/],
  ] as const)('rejects invalid structure or references (case %$)', (input, pattern) => {
    expect(() => layoutSpatialMap(input)).toThrow(pattern)
  })
})
