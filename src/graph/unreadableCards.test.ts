import { beforeEach, describe, expect, it } from 'vitest'
import { captureProfileGuiInertJson } from '../persistence/profileGuiSaveScheduler'
import { words } from '../shared/words'
import { planConnectionAddition } from './connectionAddition'
import { cardLabel } from './graphHelpers'
import { graphIndexForBoard } from './graphIndex'
import { createBoardSearchIndex, queryBoardSearchIndex, serializeBoardSelection } from './boardSemantics'
import { resetGraphPersistenceForTests, useGraph } from './store'
import type { Card, CardAsset, Connection } from './types'
import {
  recoveredCardText,
  UNREADABLE_KEY,
  unavailableAssetUrl,
  unreadableCard,
  type UnreadableRecord,
} from './unreadable'

const SECRET = 'ORIGINAL-RECORD-TEXT'

function record(kind: string, recordId: string, extra: Partial<UnreadableRecord> = {}): UnreadableRecord {
  return { recordId, kind, ownerId: 'lost', parentId: null, ordinal: 0, recordVersion: 1, ...extra }
}

function asset(id: string, extra: Partial<CardAsset> = {}): CardAsset {
  return {
    id, kind: 'image', name: `${id}.png`, mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,AAAA', size: 3, createdAt: '2026-01-01T00:00:00.000Z', ...extra,
  }
}

function lostCard(extra: Partial<Card> = {}, records = [
  record('card', 'lost', { payload: { kind: 'hologram' } }),
  record('block', 'lost-block', { payload: { text: SECRET } }),
]): Card {
  return {
    id: 'lost', kind: 'note', title: 'Old plan', blocks: [], position: { x: 10, y: 20 },
    size: { width: 300, height: 200 }, meta: { [UNREADABLE_KEY]: { reason: 'unsupported', records } }, ...extra,
  }
}

function plain(id: string, kind: Card['kind'] = 'note', extra: Partial<Card> = {}): Card {
  return { id, kind, blocks: [{ id: `${id}-block`, text: id }], position: { x: 900, y: 0 }, ...extra }
}

function wire(from: string, to: string): Connection {
  return { id: `${from}-${to}`, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds' }
}

const state = () => useGraph.getState()
const lost = () => state().cards.find((card) => card.id === 'lost')

function show(cards: Card[], connections: Connection[] = []) {
  useGraph.setState({ cards, connections })
}

describe('cards Eido could not read', () => {
  beforeEach(() => {
    resetGraphPersistenceForTests()
    useGraph.setState({
      cards: [], connections: [], outputs: [], runs: [], highlights: [], highlightTags: [],
      compactionSummaries: [], intentLog: [], selection: null, selectedCardIds: [], undoStack: [], redoStack: [],
      hydrated: false, currentIdeaId: null, saveState: 'saved', boardSettings: undefined,
    })
  })

  describe('recovered text', () => {
    it('reads blocks in their saved order', () => {
      expect(recoveredCardText(lostCard({}, [
        record('block', 'b', { ordinal: 1, payload: { text: 'Second' } }),
        record('block', 'a', { ordinal: 0, payload: { text: 'First' } }),
        record('block', 'c', { ordinal: 2, payload: { text: 7 } }),
        record('block', 'd', { ordinal: 3, unparsed: '{"text":"broken' }),
      ]))).toBe('First\n\nSecond')
    })

    const answer = (chosenVersionId?: string) => [
      record('follow-up-message', 'f2', { parentId: 'v1', ordinal: 1, payload: { role: 'assistant', text: 'Because.' } }),
      record('follow-up-message', 'f1', { parentId: 'v1', ordinal: 0, payload: { role: 'user', text: 'Why?' } }),
      record('follow-up-message', 'f3', { parentId: 'v1', ordinal: 2, payload: { role: 'user', text: null } }),
      record('transcript-message', 't1', { parentId: 'v1', payload: { speakerName: 'Ada', text: 'I agree.' } }),
      record('transcript-message', 't2', { parentId: 'v2', payload: { speakerName: 'Bo', text: 'I do not.' } }),
      record('output-version', 'v2', { parentId: 'o', ordinal: 1, payload: { text: 'Second answer' } }),
      record('output-version', 'v1', { parentId: 'o', ordinal: 0, payload: { text: 'First answer' } }),
      record('output', 'o', { payload: { chosenVersionId } }),
      record('block', 'b', { payload: { text: 'The question' } }),
    ]

    it('adds the chosen answer, then its transcript and follow-ups in order', () => {
      expect(recoveredCardText(lostCard({}, answer('v1')))).toBe(
        'The question\n\nFirst answer\n\nAda: I agree.\n\nYou: Why?\n\nAI: Because.',
      )
    })

    it('uses the last answer when the chosen one is missing', () => {
      expect(recoveredCardText(lostCard({}, answer('gone')))).toBe('The question\n\nSecond answer\n\nBo: I do not.')
      expect(recoveredCardText(lostCard({}, answer()))).toContain('Second answer')
    })
  })

  describe('convert to note', () => {
    it('adds a Note beside the old card, which stays exactly as it was', () => {
      const source = lostCard({ assets: [asset('ok'), asset('gone', { dataUrl: unavailableAssetUrl('a'.repeat(64)) })] })
      show([source])
      const before = structuredClone(source)
      const noteId = state().convertUnreadableCard('lost')!
      const note = state().cards.find((card) => card.id === noteId)!

      expect(lost()).toEqual(before)
      expect(note).toMatchObject({ kind: 'note', title: 'Old plan' })
      expect(note.meta?.[UNREADABLE_KEY]).toBeUndefined()
      expect(note.blocks[0].text).toBe(`${SECRET}\n\n${words.assetUnavailable}: gone.png`)
      expect(note.assets).toEqual([expect.objectContaining({ name: 'ok.png' })])
      expect(note.assets![0].id).not.toBe('ok')
      expect(note.position.x).toBeGreaterThanOrEqual(310)
      expect(state().selectedCardIds).toEqual([noteId])

      state().undo()
      expect(state().cards).toEqual([before])
      state().redo()
      expect(state().cards.map((card) => card.id)).toEqual(['lost', noteId])
    })

    it('says so when nothing could be read', () => {
      show([lostCard({}, [record('card', 'lost', { unparsed: '{' })])])
      const noteId = state().convertUnreadableCard('lost')
      expect(state().cards.find((card) => card.id === noteId)?.blocks[0].text).toBe(words.nothingRecovered)
    })

    it('does nothing to a card that can be read', () => {
      show([plain('fine')])
      expect(state().convertUnreadableCard('fine')).toBeUndefined()
      expect(state().cards).toHaveLength(1)
    })
  })

  it('comes back whole, with its connections, when a removal is undone', () => {
    const source = lostCard()
    show([source, plain('other')], [wire('lost', 'other')])
    state().deleteCard('lost')
    expect(lost()).toBeUndefined()
    expect(state().connections).toEqual([])
    state().undo()
    expect(lost()).toEqual(source)
    expect(state().connections).toHaveLength(1)
  })

  it('moves, but refuses every edit to its content', () => {
    const source = lostCard({ assets: [asset('ok')] })
    show([source])
    state().setCardTitle('lost', 'New')
    state().setCardText('lost', 'New')
    state().setCardHeaderColor('lost', '#ff0000', 'half')
    state().removeCardAsset('lost', 'ok')
    expect(lost()).toEqual(source)
    state().moveCard('lost', { x: 50, y: 60 })
    expect(lost()).toMatchObject({ position: { x: 50, y: 60 }, meta: source.meta })
  })

  it('takes ordinary connections, but never a Mod', () => {
    show([lostCard(), plain('ask', 'askAi')])
    expect(state().addMod('lost')).toBeNull()
    const graph = graphIndexForBoard({ ...state(), cards: [lostCard(), plain('mod', 'mod')], connections: [] })
    expect(planConnectionAddition(graph, 'mod', 'lost')).toBeNull()
    expect(planConnectionAddition(graph, 'lost', 'mod')).toBeNull()
    state().addConnection('lost', 'ask')
    expect(state().connections).toHaveLength(1)
    expect(state().connections[0].meta?.aiParticipant).toBeUndefined()
  })

  it('never joins a debate', () => {
    show([lostCard(), plain('a'), plain('b')])
    const askId = state().createDebateFromSelection(['lost', 'a', 'b'])
    expect(askId).toBeDefined()
    expect(state().connections.some((connection) => connection.from.cardId === 'lost')).toBe(false)
  })

  it('stays unreadable when duplicated or pasted, and leaves the first one alone', () => {
    const source = lostCard({ assets: [asset('ok')] })
    show([source])
    state().duplicateCard('lost')
    const copy = state().cards.find((card) => card.id !== 'lost')!
    expect(unreadableCard(copy)).toEqual(unreadableCard(source))
    expect(copy.assets![0].id).not.toBe('ok')
    expect(lost()).toEqual(source)
    state().deleteCard(copy.id)
    expect(lost()).toEqual(source)
  })

  it('is named honestly and never shows its original records', () => {
    expect(cardLabel(lostCard())).toBe('Old plan')
    expect(cardLabel(lostCard({ title: undefined }))).toBe(words.unreadableCard)
    show([lostCard()])
    const text = serializeBoardSelection(state().snapshot(), ['lost'])
    expect(text).toContain(words.cardUnsupported)
    expect(text).not.toContain(SECRET)
    expect(queryBoardSearchIndex(createBoardSearchIndex(state().snapshot()), SECRET).count).toBe(0)
  })

  it('keeps set-aside Board records untouched through edits and saves', () => {
    const boardSettings = {
      [UNREADABLE_KEY]: { reason: 'damaged', records: [record('connection', 'lost-wire', { payload: { text: SECRET } })] },
    }
    useGraph.setState({ cards: [plain('a')], boardSettings: structuredClone(boardSettings) })
    state().setCardText('a', 'Edited')
    state().undo()
    const saved = captureProfileGuiInertJson(state().snapshot(), '$board') as { settings?: unknown }
    expect(saved.settings).toEqual(boardSettings)
    expect(serializeBoardSelection(state().snapshot(), ['a'])).not.toContain(SECRET)
  })
})
