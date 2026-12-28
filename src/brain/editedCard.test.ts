import { describe, expect, it } from 'vitest'
import type { Card, Connection, SavedBoard } from '../graph/types'
import { editedCard } from './editedCard'

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id, kind: 'note', title: id, blocks: [{ id: `${id}-b`, text: `Text of ${id}` }], position: { x: 0, y: 0 }, ...extra,
})
const photo = { id: 'photo', kind: 'image' as const, name: 'photo.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA', size: 3, createdAt: '' }
const inside: Connection = {
  id: 'inside', from: { cardId: 'one' }, to: { cardId: 'two' }, strength: 'strong', polarity: 'helps', role: 'feeds',
}
const board = (change: (item: Card) => Card = (item) => item, connections: Connection[] = [inside]) => ({
  cards: [
    card('facts', { kind: 'group', blocks: [] }),
    card('one', { groupId: 'facts', assets: [photo] }),
    card('two', { groupId: 'facts' }),
    card('note', { assets: [photo] }),
    card('chat', { kind: 'conversation' }),
    card('mod', { kind: 'mod' }),
  ].map(change),
  connections, outputs: [], runs: [],
}) as unknown as SavedBoard
const only = (id: string, extra: Partial<Card>) => (item: Card) => item.id === id ? { ...item, ...extra } : item
const text = [{ id: 'new', text: 'Edited' }]

describe('editedCard', () => {
  it.each([
    ['its text', board(only('note', { blocks: text })), 'note'],
    ['the text of a Conversation', board(only('chat', { blocks: text })), 'chat'],
    ['its file', board(only('note', { assets: [] })), 'note'],
    ['the text of a Card in the Group', board(only('two', { blocks: text })), 'facts'],
    ['a file in the Group', board(only('one', { assets: [] })), 'facts'],
    ['a Card taken out of the Group', board(only('two', { groupId: undefined })), 'facts'],
    ['a Connection in the Group', board(undefined, [{ ...inside, polarity: 'pushesAgainst' }]), 'facts'],
    ['the prompt of the Group', board(only('facts', { compressionPrompt: 'Only dates.' })), 'facts'],
    ['the name of the Group', board(only('facts', { title: 'Renamed' })), 'facts'],
  ])('finds a change of %s', (_what, after, id) => {
    expect(editedCard(board(), after, ['facts', 'note', 'chat'])?.id).toBe(id)
  })

  it.each([
    ['nothing changed', board(), ['facts', 'note']],
    ['a Mod was put into the Group', board(only('mod', { groupId: 'facts' })), ['facts']],
    ['a Card was moved', board(only('note', { position: { x: 9, y: 9 } })), ['note']],
    ['a Card that is not asked about changed', board(only('note', { blocks: text })), ['facts']],
    ['the Card is deleted', { ...board(), cards: board().cards.filter(({ id }) => id !== 'note') }, ['note']],
  ])('finds none when %s', (_what, after, ids) => {
    expect(editedCard(board(), after, ids)).toBeUndefined()
  })
})
