import { describe, expect, it } from 'vitest'
import type { Card, Connection, Output, SavedBoard } from '../graph/types'
import { gatherConnectedThought } from './compiler'

function card(
  id: string,
  kind: Card['kind'],
  text: string,
  overrides: Partial<Card> = {},
): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-block`, text }],
    position: { x: 0, y: 0 },
    ...overrides,
  }
}

function conn(id: string, from: string, to: string, overrides: Partial<Connection> = {}): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: to },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
    ...overrides,
  }
}

function board(cards: Card[], connections: Connection[], outputs: Output[] = []): SavedBoard {
  return {
    version: 1,
    cards,
    connections,
    outputs,
    runs: [],
    updatedAt: '',
  }
}

describe('compiler golden prompts (Cards, then Task)', () => {
  it('locks strong, light, avoid, groups, result versions, note bodies, and reasons', () => {
    const ask = card('ask', 'askAi', 'Draft the launch narrative for Eido.')
    const audience = card(
      'audience',
      'note',
      'Independent product builders who dislike prompt fiddling.',
      { title: 'Audience' },
    )
    const mood = card(
      'mood',
      'note',
      'Quiet tools that feel precise rather than theatrical.',
      { title: 'Reference mood' },
    )
    const rejected = card(
      'rejected',
      'note',
      'Position Eido as an AI project manager with dashboards.',
      { title: 'Rejected angle' },
    )
    const result = card('result', 'result', '')
    const groupFull = card('voice-group', 'group', '', { title: 'Voice stack' })
    const calm = card('calm', 'note', 'Keep sentences short and composed.', {
      title: 'Calm voice',
      groupId: 'voice-group',
    })
    const concrete = card('concrete', 'note', 'Use tangible workflow details.', {
      title: 'Concrete detail',
      groupId: 'voice-group',
    })
    const groupDigest = card('research-group', 'group', '', { title: 'Prior research' })
    const saved = board(
      [ask, audience, mood, rejected, result, groupFull, calm, concrete, groupDigest],
      [
        conn('c-audience', 'audience', 'ask', { meta: { contextOrder: 0 } }),
        conn('c-mood', 'mood', 'ask', { strength: 'weak', meta: { contextOrder: 1 } }),
        conn('c-rejected', 'rejected', 'ask', {
          polarity: 'pushesAgainst',
          reason: 'too operational and generic',
          meta: { contextOrder: 2 },
        }),
        conn('c-result', 'result', 'ask', { meta: { contextOrder: 3 } }),
        conn('c-group-full', 'voice-group', 'ask', { meta: { contextOrder: 4, groupMode: 'full' } }),
        conn('c-group-digest', 'research-group', 'ask', {
          meta: { contextOrder: 5, groupMode: 'compress' },
        }),
      ],
      [
        {
          id: 'out-result',
          resultCardId: 'result',
          chosenVersionId: 'v2',
          versions: [
            {
              id: 'v1',
              number: 1,
              text: 'Old route: make a generic productivity app.',
              createdAt: '2026-07-06T00:00:00.000Z',
              fromRunId: 'run-1',
            },
            {
              id: 'v2',
              number: 2,
              text: 'Chosen route: spatial thinking partner.\nMake the board feel like arranging thought.',
              createdAt: '2026-07-06T00:00:00.000Z',
              fromRunId: 'run-2',
            },
          ],
        },
        {
          id: 'out-digest',
          resultCardId: 'research-group',
          chosenVersionId: 'digest-v1',
          versions: [
            {
              id: 'digest-v1',
              number: 1,
              text: 'Digest: local-first users want visible provenance.',
              createdAt: '2026-07-06T00:00:00.000Z',
              fromRunId: 'run-digest',
            },
          ],
        },
      ],
    )

    const compiled = gatherConnectedThought(saved, 'ask')

    expect(compiled.text).toBe([
      '## CARDS',
      '<card title="Reference mood" strength="light">',
      'Quiet tools that feel precise rather than theatrical.',
      '</card>',
      '',
      '<card title="Audience" strength="strong">',
      'Independent product builders who dislike prompt fiddling.',
      '</card>',
      '',
      '<card title="Chosen route: spatial thinking partner." strength="strong">',
      'Chosen route: spatial thinking partner.',
      'Make the board feel like arranging thought.',
      '</card>',
      '',
      '<card title="Voice stack" strength="strong">',
      'Calm voice',
      'Type: Note',
      'Title: Calm voice',
      'Text:',
      'Keep sentences short and composed.',
      '',
      'Concrete detail',
      'Type: Note',
      'Title: Concrete detail',
      'Text:',
      'Use tangible workflow details.',
      '</card>',
      '',
      '<card title="Prior research" strength="strong" summarized="true">',
      'Digest: local-first users want visible provenance.',
      '</card>',
      '',
      '<card title="Rejected angle" strength="avoid" reason="too operational and generic">',
      'Position Eido as an AI project manager with dashboards.',
      '</card>',
      '',
      '## TASK',
      'Draft the launch narrative for Eido.',
    ].join('\n'))
  })

  it('locks budget compaction against the new context sections', () => {
    const ask = card('ask-budget', 'askAi', 'Synthesize the plan without dropping the request.')
    const direct = card(
      'direct-budget',
      'note',
      'Primary material stays full even when another card is compacted.',
      { title: 'Primary material' },
    )
    const light = card(
      'light-budget',
      'note',
      'Light background detail that can safely become a compact cached summary.',
      { title: 'Ambient detail' },
    )
    const saved = board(
      [ask, direct, light],
      [
        conn('c-direct-budget', 'direct-budget', 'ask-budget', { meta: { contextOrder: 0 } }),
        conn('c-light-budget', 'light-budget', 'ask-budget', {
          strength: 'weak',
          meta: { contextOrder: 1 },
        }),
      ],
    )

    const compiled = gatherConnectedThought(saved, 'ask-budget', {
      budgetTokens: 100_000,
      mode: 'eager',
      summaries: new Map([['light-budget', 'Compact light summary: keep this only as atmosphere.']]),
    })

    expect(compiled.text).toBe([
      '## CARDS',
      '<card title="Ambient detail" strength="light" summarized="true">',
      'Compact light summary: keep this only as atmosphere.',
      '</card>',
      '',
      '<card title="Primary material" strength="strong">',
      'Primary material stays full even when another card is compacted.',
      '</card>',
      '',
      '## TASK',
      'Synthesize the plan without dropping the request.',
    ].join('\n'))
    expect(compiled.budget?.compactedCardIds).toEqual(['light-budget'])
    expect(compiled.compactionInputs).toEqual({
      'light-budget': 'Light background detail that can safely become a compact cached summary.',
    })
  })
})
