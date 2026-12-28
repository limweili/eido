import { describe, expect, it } from 'vitest'
import type { Card, Connection, SavedBoard } from '../graph/types'
import { createSeedMod } from '../mods/seeds'
import { snapshotModValues } from '../mods/snapshot'
import { gatherConnectedThought } from './compiler'

function card(id: string, kind: Card['kind'], text = '', overrides: Partial<Card> = {}): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-block`, text }],
    position: { x: 0, y: 0 },
    ...overrides,
  }
}

function connection(
  id: string,
  from: string,
  overrides: Partial<Connection> = {},
): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: 'ask' },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
    ...overrides,
  }
}

function board(cards: Card[], connections: Connection[]): SavedBoard {
  return { version: 1, cards, connections, outputs: [], runs: [], updatedAt: '' }
}

describe('v2 Mods in Ask compilation', () => {
  it('emits exact ordered entries per connection, sending a Mod with duplicate wires once and leaving out what is off', () => {
    const switches = createSeedMod('switch')
    const slider = createSeedMod('slider')
    const saved = board(
      [
        card('ask', 'askAi', 'Draft the launch note.'),
        card('switches', 'mod', '', { modV2: switches }),
        card('slider', 'mod', '', { modV2: slider }),
      ],
      [
        connection('slider-second', 'slider', { meta: { contextOrder: 2 } }),
        connection('switch-avoid', 'switches', {
          polarity: 'pushesAgainst',
          meta: { contextOrder: -1 },
        }),
        connection('slider-first', 'slider', { meta: { contextOrder: 1 } }),
        connection('switch-first', 'switches', { meta: { contextOrder: 0 } }),
      ],
    )

    const compiled = gatherConnectedThought(saved, 'ask')
    const switchEntry =
      '### SWITCHES\n' +
      'How to read it: These are on.\n' +
      '- CITE SOURCES.\n' +
      '- END WITH A SUMMARY.'
    const sliderEntry =
      '### SLIDER\n' +
      'How to read it: How much of each to use, from none to the most that fits.\n' +
      '- WARMTH: 62 out of 100.\n' +
      '- FORMALITY: 35 out of 100.'

    expect(compiled.text).toBe(
      `## MODS\n\n${switchEntry}\n\n${sliderEntry}\n\n## TASK\nDraft the launch note.`,
    )
    expect(compiled.modIds).toEqual(['switches', 'slider', 'slider'])
    expect(compiled.usedConnectionIds).toEqual(['switch-first', 'slider-first', 'slider-second'])
    expect(compiled.sections.mods.map(({ title }) => title)).toEqual(['SWITCHES', 'SLIDER'])
    expect(compiled.preview.mods.map(({ cardId, connectionId, modVersion }) => ({
      cardId,
      connectionId,
      modVersion,
    }))).toEqual([
      { cardId: 'switches', connectionId: 'switch-first', modVersion: 2 },
      { cardId: 'slider', connectionId: 'slider-first', modVersion: 2 },
      { cardId: 'slider', connectionId: 'slider-second', modVersion: 2 },
    ])
    expect(compiled.appliedMods).toEqual([
      {
        modVersion: 2,
        modCardId: 'switches',
        controlValues: snapshotModValues(switches),
        appliedInstructions: [
          'These are on.',
          'CITE SOURCES.',
          'END WITH A SUMMARY.',
        ],
      },
      {
        modVersion: 2,
        modCardId: 'slider',
        controlValues: snapshotModValues(slider),
        appliedInstructions: [
          'How much of each to use, from none to the most that fits.',
          'WARMTH: 62 out of 100.',
          'FORMALITY: 35 out of 100.',
        ],
      },
      {
        modVersion: 2,
        modCardId: 'slider',
        controlValues: snapshotModValues(slider),
        appliedInstructions: [
          'How much of each to use, from none to the most that fits.',
          'WARMTH: 62 out of 100.',
          'FORMALITY: 35 out of 100.',
        ],
      },
    ])
  })

  it('keeps the MODS block fixed while ordinary connected context is dropped', () => {
    const select = createSeedMod('select')
    const noteText = 'Context that should be trimmed under pressure. '.repeat(100)
    const saved = board(
      [
        card('ask', 'askAi', 'Answer briefly.'),
        card('note', 'note', noteText),
        card('audience', 'mod', '', { modV2: select }),
      ],
      [
        connection('note-connection', 'note', { strength: 'weak' }),
        connection('audience-connection', 'audience'),
      ],
    )

    const compiled = gatherConnectedThought(saved, 'ask', {
      budgetTokens: 1,
      mode: 'never',
      summaries: new Map(),
    })

    expect(compiled.text).toBe(
      '## MODS\n\n### AUDIENCE\n' +
      'How to read it: The option the user chose.\n' +
      '- AUDIENCE: FOUNDER.\n\n' +
      '## TASK\nAnswer briefly.',
    )
    expect(compiled.text).not.toContain(noteText.slice(0, 100))
    expect(compiled.budget?.droppedCardIds).toEqual(['note'])
  })

})
