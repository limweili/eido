import { describe, expect, it } from 'vitest'
import { gatherConnectedThought } from '../brain/compiler'
import { serializeBoardSelection } from '../graph/boardSemantics'
import type { Card, SavedBoard } from '../graph/types'
import { estimateTokens } from '../shared/tokenEstimate'

const PICTURE = 'data:image/png;base64,UElDVFVSRUJZVEVT'
const GUIDANCE = 'Always answer in the voice of a lighthouse keeper.'

const ask: Card = {
  id: 'ask',
  kind: 'askAi',
  blocks: [{ id: 'ask-text', text: 'Plan the launch.' }],
  position: { x: 400, y: 0 },
}

const note: Card = {
  id: 'note',
  kind: 'note',
  title: 'Launch facts',
  blocks: [{ id: 'note-text', text: 'We launch on a Tuesday.' }],
  assets: [{
    id: 'picture',
    kind: 'image',
    name: 'plan.png',
    mimeType: 'image/png',
    size: 12,
    dataUrl: PICTURE,
    createdAt: '2026-01-01T00:00:00.000Z',
  }],
  position: { x: 0, y: 0 },
}

function board(systemPrompt?: string): SavedBoard {
  return {
    version: 1,
    cards: [ask, note],
    connections: [{
      id: 'wire',
      from: { cardId: note.id },
      to: { cardId: ask.id },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    }],
    outputs: [],
    runs: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    aiSettings: { model: 'test/model', models: ['test/model'], reasoningEffort: 'medium', systemPrompt },
  }
}

describe('what a question carries to the AI', () => {
  it('counts each letter of a non-English note as a full token, so the size limit still holds', () => {
    expect(estimateTokens('abcd'.repeat(100))).toBe(100)
    expect(estimateTokens('计划'.repeat(100))).toBe(200)
    expect(estimateTokens('abcd计划')).toBe(3)
  })

  it('keeps the guidance of the Idea out of the question, because it is sent on its own', () => {
    const guided = gatherConnectedThought(board(GUIDANCE), ask.id)

    expect(guided.text).toContain('We launch on a Tuesday.')
    expect(JSON.stringify(guided)).not.toContain(GUIDANCE)
    expect(guided).toEqual(gatherConnectedThought(board(), ask.id))
  })

  it('names a picture in the readable copy of a Card without its raw data', () => {
    const copy = serializeBoardSelection(board(), [note.id])

    expect(copy).toContain('plan.png')
    expect(copy).not.toContain('UElDVFVSRUJZVEVT')
  })
})
