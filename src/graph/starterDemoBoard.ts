import type { Card, Connection, SavedBoard } from './types'
import { ASK_V3_META_KEY, type AskRoom } from '../brain/askMode'
import { cardIdentityPresetSolid } from './cardIdentityPresets'

export function createStarterDemoBoard(): SavedBoard {
  const now = new Date().toISOString()

  const coral = cardIdentityPresetSolid('coral')!
  const sky = cardIdentityPresetSolid('sky')!
  const mint = cardIdentityPresetSolid('mint')!

  const q3Id = 'demo-note-q3'
  const growthId = 'demo-note-growth'
  const qaId = 'demo-note-qa'
  const factsId = 'demo-note-facts'
  const askId = 'demo-ask-launch'

  const askState: AskRoom = {
    standaloneParticipants: [],
    activeVersionId: 'demo-v1',
    versions: [{ id: 'demo-v1', number: 1, createdAt: now, messages: [
      {
        id: 'demo-msg-u1',
        role: 'user',
        text: 'Should we ship on Friday or wait until Monday?',
        createdAt: now,
      },
      {
        id: 'demo-msg-s1',
        role: 'speaker',
        participantId: 'wire:demo-conn-growth-ask',
        noteId: growthId,
        noteTitle: 'Growth lead',
        noteColor: coral,
        model: 'anthropic/claude-sonnet-4',
        text: 'Ship desktop on Friday morning behind a 1.5% error tripwire. Three partner newsletters are already locked for 9am, and slipping misses the Q3 activation window by two weeks. Desktop pass rate is 99.4%, so we can route mobile Safari signups to a desktop continuation link until Monday.',
        createdAt: now,
      },
      {
        id: 'demo-msg-s2',
        role: 'speaker',
        participantId: 'wire:demo-conn-qa-ask',
        noteId: qaId,
        noteTitle: 'QA engineer',
        noteColor: sky,
        model: 'openai/gpt-5',
        text: 'Hold the public push until Monday. Mobile Safari is 22% of signups, and three open P1 bugs hit payment confirmation on flaky cellular networks. A failed charge on launch day costs more trust than delaying partner links by 72 hours, and Monday gives us full on-call coverage.',
        createdAt: now,
      },
    ] }],
  }

  const cards: Card[] = [
    {
      id: q3Id,
      kind: 'note',
      title: 'Q3 target',
      blocks: [
        {
          id: 'blk-q3',
          text: 'Hit 4,000 paid activations by Sept 30. Three partner newsletters are booked for Friday 9am and cannot slip without a two-week delay.',
        },
      ],
      position: { x: 40, y: 110 },
      size: { width: 236, height: 196 },
    },
    {
      id: growthId,
      kind: 'note',
      title: 'Growth lead',
      headerColor: coral,
      headerFill: 'half',
      blocks: [
        {
          id: 'blk-growth',
          text: 'Protect Friday launch momentum and partner distribution. Ship desktop on time behind a 1.5% error tripwire and fast rollback.',
        },
      ],
      position: { x: 332, y: 36 },
      size: { width: 256, height: 196 },
    },
    {
      id: qaId,
      kind: 'note',
      title: 'QA engineer',
      headerColor: sky,
      headerFill: 'half',
      blocks: [
        {
          id: 'blk-qa',
          text: 'Protect checkout reliability. Hold release until the three P1 mobile Safari payment retry bugs are verified fixed on flaky cellular.',
        },
      ],
      position: { x: 332, y: 256 },
      size: { width: 256, height: 196 },
    },
    {
      id: factsId,
      kind: 'note',
      title: 'Launch facts',
      headerColor: mint,
      headerFill: 'half',
      blocks: [
        {
          id: 'blk-facts',
          text: '12 open bugs (3 checkout P1s on mobile Safari, 9 cosmetic). Desktop pass rate is 99.4%. Mobile Safari is 22% of signups. Monday has full on-call.',
        },
      ],
      position: { x: 332, y: 476 },
      size: { width: 256, height: 204 },
    },
    {
      id: askId,
      kind: 'askAi',
      title: 'Launch decision',
      model: 'anthropic/claude-sonnet-4',
      blocks: [
        {
          id: 'blk-ask',
          text: 'Recommend whether to launch Friday or wait until Monday, weighing the partner campaign against the mobile Safari checkout bugs.',
        },
      ],
      position: { x: 784, y: 66 },
      size: { width: 540, height: 604 },
      meta: {
        [ASK_V3_META_KEY]: askState,
      },
    },
  ]

  const connections: Connection[] = [
    {
      id: 'demo-conn-q3-growth',
      from: { cardId: q3Id },
      to: { cardId: growthId },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    },
    {
      id: 'demo-conn-growth-ask',
      meta: { aiParticipant: { model: 'anthropic/claude-sonnet-4' } },
      from: { cardId: growthId },
      to: { cardId: askId },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    },
    {
      id: 'demo-conn-qa-ask',
      meta: { aiParticipant: { model: 'openai/gpt-5' } },
      from: { cardId: qaId },
      to: { cardId: askId },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    },
    {
      id: 'demo-conn-facts-ask',
      from: { cardId: factsId },
      to: { cardId: askId },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    },
  ]

  return {
    version: 1,
    cards,
    connections,
    outputs: [],
    runs: [],
    highlights: [],
    highlightTags: [],
    compactionSummaries: [],
    updatedAt: now,
  }
}
