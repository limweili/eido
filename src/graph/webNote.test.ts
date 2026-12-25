import { beforeEach, describe, expect, it } from 'vitest'
import { useGraph } from './store'
import { gatherConnectedThought } from '../brain/compiler'
import { validateSavedBoardTransport } from '../persistence/profileLogicalProjection'
import type { Card } from './types'

const page = {
  title: 'What shipped in Electron 40',
  url: 'https://example.test/electron-40',
  markdown: '# Electron 40\n\nThe release notes, as markdown.',
  retrievedAt: '2026-08-16T02:00:00.000Z',
}

function resetStore() {
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    intentLog: [],
    compactionSummaries: [],
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    hydrated: false,
    currentIdeaId: null,
  })
}

function seedWebNote(): string {
  const note: Card = {
    id: 'note-web',
    kind: 'note',
    title: page.title,
    blocks: [{ id: 'note-web-body', text: page.markdown }],
    source: { url: page.url, retrievedAt: page.retrievedAt, title: page.title },
    position: { x: 0, y: 0 },
  }
  useGraph.setState({ cards: [note] })
  return note.id
}

beforeEach(resetStore)

describe('a saved web page on the Board', () => {
  it('reads into an Ask AI Card as the page text, like any other Note', () => {
    const noteId = seedWebNote()
    const askId = useGraph.getState().addCard('askAi', { x: 600, y: 0 })
    useGraph.getState().setCardText(askId, 'Summarise the release.')
    expect(useGraph.getState().addConnection(noteId, askId)).toBe(true)

    const compiled = gatherConnectedThought(useGraph.getState().snapshot(), askId)

    expect(compiled.text).toContain('The release notes, as markdown.')
    expect(compiled.usedCardIds).toContain(noteId)
  })

  it('survives the persistence boundary with its provenance intact', () => {
    seedWebNote()

    const board = JSON.parse(JSON.stringify(useGraph.getState().snapshot())) as unknown
    const restored = validateSavedBoardTransport(board)

    expect(restored.cards.find((card) => card.kind === 'note')?.source?.url).toBe(page.url)
  })
})
