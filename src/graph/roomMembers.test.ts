import { beforeEach, describe, expect, it } from 'vitest'
import { migrateRoomWires, readAskV3State, roomParticipants } from '../brain/askMode'
import { compileChatContext } from '../brain/askV3Prompt'
import { useGraph } from './store'
import type { Card, Connection, SavedBoard } from './types'

const card = (id: string, kind: Card['kind'], extra: Partial<Card> = {}): Card =>
  ({ id, kind, blocks: [{ id: id + '-text', text: id }], position: { x: 0, y: 0 }, ...extra })
const wire = (id: string): Connection =>
  ({ id: 'w-' + id, from: { cardId: id }, to: { cardId: 'ask' }, role: 'feeds', strength: 'strong', polarity: 'helps' })

const store = () => useGraph.getState()
const open = ({ cards, connections }: SavedBoard) => useGraph.setState({ cards, connections })
const people = () => roomParticipants(store(), store().graph().cardById('ask')!).map(p => p.id)
const reset = () => useGraph.setState({
  cards: [card('ask', 'askAi', { model: 'own/model' }), card('a', 'note'), card('b', 'note')],
  connections: [wire('a'), wire('b')], undoStack: [], redoStack: [],
})
beforeEach(reset)

const steps: Record<string, { can: (now: string[]) => boolean; run: () => void; adds?: string; takes?: string }> = {}
for (const id of ['a', 'b']) {
  const seat = 'wire:w-' + id
  steps['add ' + id] = { can: now => !now.includes(seat) && store().connections.some(c => c.id === 'w-' + id), run: () => store().setConnectionAsAi('w-' + id, 'm/' + id), adds: seat }
  steps['remove ' + id] = { can: now => now.includes(seat), run: () => store().removeAskParticipant('ask', seat), takes: seat }
  steps['avoid ' + id] = { can: now => now.includes(seat), run: () => store().setConnectionRole('w-' + id, { kind: 'avoid' }), takes: seat }
  steps['cut ' + id] = { can: now => now.includes(seat), run: () => store().deleteConnections(['w-' + id]), takes: seat }
  steps['delete ' + id] = { can: now => now.includes(seat), run: () => store().deleteCard(id), takes: seat }
}
steps['remove own'] = { can: now => now.includes('default') && now.length > 1, run: () => store().removeAskParticipant('ask', 'default'), takes: 'default' }

describe('who is in the chat', () => {
  it('changes only the AI you add or remove, in any order', () => {
    let tried = 0
    const walk = (path: string[]) => {
      if (path.length === 5) return
      for (const [name, step] of Object.entries(steps)) {
        reset()
        for (const earlier of path) steps[earlier].run()
        const before = people()
        if (!step.can(before)) continue
        step.run()
        const after = people()
        const left = before.filter(id => id !== step.takes)
        const expected = [...(left.length || step.adds ? left : ['default']), ...(step.adds ? [step.adds] : [])]
        expect(after.slice().sort(), [...path, name].join(' > ')).toEqual(expected.sort())
        expect(roomParticipants(store(), JSON.parse(JSON.stringify(store().graph().cardById('ask')))).map(p => p.id)).toEqual(after)
        tried++
        walk([...path, name])
      }
    }
    walk([])
    expect(tried).toBeGreaterThan(300)
  })

  it('keeps an older Board with two AI Cards as it was, then changes only what you remove', () => {
    const load = () => open(migrateRoomWires({ ...store().snapshot(),
      cards: [card('ask', 'askAi', { model: 'own/model' }), card('a', 'note'), card('b', 'note')],
      connections: ['a', 'b'].map(id => ({ ...wire(id), meta: { aiParticipant: { model: 'm/' + id } } })) }))
    for (const run of [() => store().deleteConnections(['w-a']), () => store().deleteCard('a')]) {
      load()
      expect(people()).toEqual(['wire:w-a', 'wire:w-b'])
      run()
      expect(people()).toEqual(['wire:w-b'])
    }
  })

  it('keeps an older Board with one Card AI and one added AI free of the own AI', () => {
    const old = migrateRoomWires({ ...store().snapshot(), connections: [{ ...wire('a'), meta: { aiParticipant: { model: 'm/a' } } }],
      cards: [card('ask', 'askAi', { model: 'own/model', meta: { askV3: { versions: [], standaloneParticipants: [{ id: 'x', model: 'm/x', auto: false }] } } }), card('a', 'note')] })
    open(old)
    expect(people()).toEqual(['wire:w-a', 'x'])
    store().removeAskParticipant('ask', 'x')
    expect(people()).toEqual(['wire:w-a'])
    expect(migrateRoomWires(old)).toBe(old)
    reset()
    const board = store().snapshot()
    expect(migrateRoomWires(board)).toBe(board)
  })

  it('never touches messages when an added AI is undone', () => {
    store().setConnectionAsAi('w-a', 'm/a')
    store().updateAskV3State('ask', room => ({ ...room, versions: [{ id: 'v', number: 1, messages: [
      { id: 'q', role: 'user', text: 'Hello', createdAt: '2026-12-22T00:00:00.000Z' }] }] }))
    store().undo()
    expect(people()).toEqual(['default'])
    expect(readAskV3State(store().graph().cardById('ask')!.meta).versions[0]?.messages[0]?.text).toBe('Hello')
  })
})

it('a Card that answers alone still reads its own words', () => {
  store().setConnectionAsAi('w-a', 'm/a')
  store().removeAskParticipant('ask', 'default')
  expect(people()).toEqual(['wire:w-a'])
  const compiled = compileChatContext(store().snapshot(), 'ask', { budgetTokens: 1_000_000, mode: 'when-needed' })
  expect(compiled.preview.context.map(entry => entry.cardId).sort()).toEqual(['a', 'b'])
  useGraph.setState({ cards: [...store().cards, card('far', 'note')], connections: [...store().connections,
    { ...wire('far'), to: { cardId: 'a' }, strength: 'weak' }] })
  expect(compileChatContext(store().snapshot(), 'ask', { budgetTokens: 1_000_000, mode: 'when-needed' }).preview.context
    .map(entry => entry.cardId).sort()).toEqual(['a', 'b', 'far'])
  store().setConnectionAsAi('w-b', 'm/b')
  expect(compileChatContext(store().snapshot(), 'ask', { budgetTokens: 1_000_000, mode: 'when-needed' }).preview.context).toEqual([])
})

it('a Group that answers alone reads what is wired into its Notes', () => {
  useGraph.setState({
    cards: [card('ask', 'askAi', { model: 'own/model' }), card('pack', 'group'), card('in', 'note', { groupId: 'pack' }), card('deep', 'note'), card('side', 'note')],
    connections: [wire('pack'), { ...wire('deep'), to: { cardId: 'in' } }, { ...wire('side'), to: { cardId: 'pack' } }],
  })
  store().setConnectionAsAi('w-pack', 'm/pack')
  store().removeAskParticipant('ask', 'default')
  expect(people()).toEqual(['wire:w-pack'])
  const read = compileChatContext(store().snapshot(), 'ask', { budgetTokens: 1_000_000, mode: 'when-needed' }).preview.context.map(entry => entry.cardId)
  expect(read).toEqual(expect.arrayContaining(['deep', 'side']))
})
