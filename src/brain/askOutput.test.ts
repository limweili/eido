import { describe, expect, it } from 'vitest'
import type { Card } from '../graph/types'
import { ASK_V3_META_KEY, roomKind } from './askMode'
import { askInlineOutputText, askOutputPayloadForFingerprint, debateTranscript } from './askOutput'
import { contextLabel } from './compiler'

const CREATED = '2026-01-01T00:00:00.000Z'

function answeredCard(standaloneParticipants: { id: string; model: string }[]): Card {
  return {
    id: 'ask',
    kind: 'askAi',
    blocks: [{ id: 'ask-b', text: 'Pick a day.' }],
    position: { x: 0, y: 0 },
    model: 'card/model',
    meta: {
      [ASK_V3_META_KEY]: {
        versions: [{
          id: 'v1', number: 1, createdAt: CREATED, accepted: true,
          messages: [
            { id: 'u1', role: 'user', text: 'Pick a day.', createdAt: CREATED },
            { id: 'a1', role: 'assistant', text: 'Friday.', model: 'card/model', createdAt: CREATED },
          ],
        }],
        activeVersionId: 'v1',
        standaloneParticipants,
      },
    },
  }
}

const board = (card: Card) => ({ cards: [card], connections: [], outputs: [] })

describe('roomKind', () => {
  it('reads only the messages', () => {
    expect(roomKind([])).toBe('answer')
    expect(roomKind([{ role: 'user' }, { role: 'assistant' }])).toBe('answer')
    expect(roomKind([{ role: 'user' }, { role: 'assistant' }, { role: 'user' }])).toBe('chat')
    expect(roomKind([{ role: 'user' }, { role: 'speaker' }])).toBe('debate')
  })
})

describe('a kept answer exports the same after a second AI joins', () => {
  it('keeps the export text and fingerprint until something runs', () => {
    const single = answeredCard([])
    const room = answeredCard([{ id: 'default', model: 'card/model' }, { id: 'seat-2', model: 'other/model' }])
    expect(askInlineOutputText(board(single), single)).toBe('Friday.')
    expect(askInlineOutputText(board(room), room)).toBe('Friday.')
    expect(askOutputPayloadForFingerprint(board(room), room)).toEqual(askOutputPayloadForFingerprint(board(single), single))
  })
})

describe('debate transcript labels', () => {
  it('names a seat without an empty model', () => {
    const text = debateTranscript([
      { id: 's1', role: 'speaker', text: 'Ship it.', noteTitle: 'Growth', createdAt: CREATED },
      { id: 's2', role: 'speaker', text: 'Hold.', noteTitle: 'QA', model: 'openai/gpt-5', createdAt: CREATED },
      { id: 's3', role: 'speaker', text: 'Maybe.', createdAt: CREATED },
    ], '')
    expect(text).toContain('Growth: Ship it.')
    expect(text).not.toContain('()')
    expect(text).toMatch(/QA \(.+\): Hold\./)
    expect(text).toContain('AI: Maybe.')
  })
})

describe('connected chat label', () => {
  const chat = (messages: Record<string, unknown>[], title?: string) => ({
    ...answeredCard([]), ...(title ? { title } : {}),
    meta: { askV3: { activeVersionId: 'v', versions: [{ id: 'v', createdAt: CREATED, messages: messages.map((m, i) => ({
      id: 'm' + i, createdAt: CREATED, model: 'openai/gpt-5', ...m })) }] } },
  }) as unknown as Card
  const turns = [
    { role: 'user', text: '@all say hi' }, { role: 'speaker', text: 'Hi', participantId: 'a' },
    { role: 'speaker', text: 'Hello', participantId: 'b' }, { role: 'speaker', text: 'Draft', participantId: 'a', error: 'Failed' },
  ]

  it('names the chat and counts only the messages it shares', () => {
    const card = chat(turns)
    expect(contextLabel(board(card) as never, card)).toBe('Ask AI chat (3 messages)')
    expect(askInlineOutputText(board(card), card)).not.toContain('Draft')
  })

  it('keeps a title the person gave it, and a single answer reads as its first line', () => {
    const titled = chat(turns, 'Launch talk')
    expect(contextLabel(board(titled) as never, titled)).toBe('Launch talk')
    const answer = chat([{ role: 'user', text: 'Why?' }, { role: 'assistant', text: 'Because.\nMore.' }])
    expect(contextLabel(board(answer) as never, answer)).toBe('Because.')
  })
})
