import { describe, expect, it } from 'vitest'
import { membersOf } from '../graph/graphHelpers'
import type { Card, Connection, Output, SavedBoard } from '../graph/types'
import { createSeedMod } from '../mods/seeds'
import {
  buildTurnPrompt,
  conversationGroupsToCompact,
  planConversationTurns,
  resolveConversation,
} from './conversationCompiler'
import { groupDigestCacheKey } from './groupDigestFreshness'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { startParticipantMessage } from './transcript'

const conversation: Card = {
  id: 'conv',
  kind: 'conversation',
  blocks: [{ id: 'conv-b', text: 'Should we ship on Friday?' }],
  conversationStyle: 'debate',
  conversationTurns: 5,
  position: { x: 0, y: 0 },
}

const pro: Card = {
  id: 'pro',
  kind: 'askAi',
  title: 'Pro',
  blocks: [{ id: 'pro-b', text: 'Argue in favour of shipping.' }],
  model: 'anthropic/claude-3.5-sonnet',
  position: { x: 0, y: 0 },
}

const con: Card = {
  id: 'con',
  kind: 'askAi',
  title: 'Con',
  blocks: [{ id: 'con-b', text: 'Argue against shipping.' }],
  position: { x: 0, y: 0 },
}

const proNote: Card = {
  id: 'pro-note',
  kind: 'note',
  title: 'Pro evidence',
  blocks: [{ id: 'pro-note-b', text: 'The demo is polished.' }],
  position: { x: 0, y: 0 },
}

const conNote: Card = {
  id: 'con-note',
  kind: 'note',
  title: 'Con evidence',
  blocks: [{ id: 'con-note-b', text: 'Tests are still flaky.' }],
  position: { x: 0, y: 0 },
}

const sharedNote: Card = {
  id: 'shared-note',
  kind: 'note',
  title: 'Ground rules',
  blocks: [{ id: 'shared-note-b', text: 'The release is for paying customers.' }],
  position: { x: 0, y: 0 },
}

const sharedResultCard: Card = {
  id: 'shared-result',
  kind: 'result',
  blocks: [{ id: 'shared-result-b', text: '' }],
  position: { x: 0, y: 0 },
}

const avoidNote: Card = {
  id: 'avoid-note',
  kind: 'note',
  title: 'Rejected direction',
  blocks: [{ id: 'avoid-note-b', text: 'Make the launch about dashboards and management reporting.' }],
  position: { x: 0, y: 0 },
}

const avoidResultCard: Card = {
  id: 'avoid-result',
  kind: 'result',
  blocks: [{ id: 'avoid-result-b', text: '' }],
  position: { x: 0, y: 0 },
}

const modCard: Card = {
  id: 'mod',
  kind: 'mod',
  position: { x: 0, y: 0 },
  blocks: [{ id: 'mod-b', text: '' }],
  modV2: {
    ...createSeedMod('slider', { title: 'Rigor' }),
    state: {
      steps: 0,
      stops: [],
      items: [{ id: 'rigor', label: 'RIGOR', v: 80, frame: '' }],
    },
  },
}

const proModCard: Card = {
  id: 'pro-mod',
  kind: 'mod',
  position: { x: 0, y: 0 },
  blocks: [{ id: 'pro-mod-b', text: '' }],
  modV2: {
    ...createSeedMod('switch', { title: 'Devil’s advocate' }),
    state: {
      items: [{
        id: 'challenge',
        label: 'CHALLENGE ASSUMPTIONS',
        on: true,
        frame: 'Challenge the assumptions behind confident claims.',
      }],
    },
  },
}

const cards = [conversation, pro, con, proNote, conNote, sharedNote, sharedResultCard, modCard]

function conn(id: string, from: string, to: string, overrides: Partial<Connection> = {}): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: to },
    strength: 'strong',
    polarity: 'helps',
    role: from === 'mod' ? 'modifies' : 'feeds',
    ...overrides,
  }
}

const sharedResultOutput: Output = {
  id: 'out-shared',
  resultCardId: 'shared-result',
  chosenVersionId: 'v-shared',
  versions: [
    { id: 'v-shared', number: 1, text: 'Earlier analysis: churn is rising.', createdAt: '', fromRunId: 'r' },
  ],
}

const avoidResultOutput: Output = {
  id: 'out-avoid',
  resultCardId: 'avoid-result',
  chosenVersionId: 'v-avoid',
  versions: [
    { id: 'v-avoid', number: 1, text: 'Rejected prior output: make it sound like generic enterprise software.', createdAt: '', fromRunId: 'r-avoid' },
  ],
}

function board(): SavedBoard {
  return {
    version: 1,
    cards,
    connections: [
      conn('c-pro', 'pro', 'conv', { meta: { contextOrder: 0 } }),
      conn('c-con', 'con', 'conv', { meta: { contextOrder: 1 } }),
      conn('c-shared-note', 'shared-note', 'conv', { meta: { contextOrder: 2 } }),
      conn('c-shared-result', 'shared-result', 'conv', { meta: { contextOrder: 3 } }),
      conn('c-mod', 'mod', 'conv', { meta: { contextOrder: 4 } }),
      conn('c-pro-note', 'pro-note', 'pro'),
      conn('c-con-note', 'con-note', 'con'),
    ],
    outputs: [sharedResultOutput],
    runs: [],
    updatedAt: '',
  }
}

describe('resolveConversation', () => {
  it('orders participants by the incoming connection order, not spatial position', () => {
    const resolved = resolveConversation(board(), 'conv')
    expect(resolved.participants.map((p) => p.cardId)).toEqual(['pro', 'con'])
  })

  it('reads the shared topic, style and turns from the Conversation card', () => {
    const resolved = resolveConversation(board(), 'conv')
    expect(resolved.settings).toMatchObject({
      topic: 'Should we ship on Friday?',
      style: 'debate',
      turnsPerParticipant: 5,
    })
  })

  it('treats Notes and Results connected to the Conversation as Shared Context', () => {
    const resolved = resolveConversation(board(), 'conv')
    const texts = resolved.sharedContext.map((c) => c.text)
    expect(texts).toContain('The release is for paying customers.')
    expect(texts).toContain('Earlier analysis: churn is rising.')
  })

  it('routes Avoid notes and results into already explored, never Shared Context', () => {
    const saved = board()
    saved.cards = [...saved.cards, avoidNote, avoidResultCard]
    saved.connections = [
      ...saved.connections,
      conn('c-avoid-note', 'avoid-note', 'conv', {
        polarity: 'pushesAgainst',
        reason: 'too enterprise and administrative',
        meta: { contextOrder: 5 },
      }),
      conn('c-avoid-result', 'avoid-result', 'conv', {
        polarity: 'pushesAgainst',
        reason: 'sounds like generic software positioning',
        meta: { contextOrder: 6 },
      }),
    ]
    saved.outputs = [...saved.outputs, avoidResultOutput]

    const resolved = resolveConversation(saved, 'conv')
    expect(resolved.sharedContext.map((entry) => entry.text).join('\n')).not.toContain(
      'Make the launch about dashboards and management reporting.',
    )
    expect(resolved.sharedContext.map((entry) => entry.text).join('\n')).not.toContain(
      'Rejected prior output: make it sound like generic enterprise software.',
    )
    expect(resolved.alreadyExplored.map((entry) => entry.text)).toEqual([
      'Make the launch about dashboards and management reporting.',
      'Rejected prior output: make it sound like generic enterprise software.',
    ])
    const participant = resolved.participants.find((p) => p.cardId === 'pro')!
    const text = buildTurnPrompt({
      settings: resolved.settings,
      participant,
      speakerName: 'Pro',
      sharedContext: resolved.sharedContext,
      alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts,
      transcript: [],
      turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
    })

    expect(text).toContain(
      '<card title="Rejected direction" strength="avoid" '
        + 'reason="too enterprise and administrative">\nMake the launch about dashboards and management reporting.\n</card>',
    )
    expect(text).toContain('strength="avoid" reason="sounds like generic software positioning">\nRejected prior output:')
    expect(text.match(/Make the launch about dashboards and management reporting\.\n/g)).toHaveLength(1)
  })

  it('carries an upstream result follow-up thread into Shared Context via the context-text seam', () => {
    const saved = board()
    saved.outputs = [
      {
        ...sharedResultOutput,
        versions: [
          {
            ...sharedResultOutput.versions[0],
            followUpThread: {
              messages: [
                {
                  id: 'fu-1',
                  role: 'user',
                  text: 'Rising where exactly?',
                  createdAt: '2026-06-16T00:00:00.000Z',
                  status: 'complete',
                },
                {
                  id: 'fu-2',
                  role: 'assistant',
                  text: 'Mostly in the self-serve tier.',
                  createdAt: '2026-06-16T00:00:00.000Z',
                  status: 'complete',
                },
              ],
            },
          },
        ],
      },
    ]

    const resolved = resolveConversation(saved, 'conv')
    const shared = resolved.sharedContext.find((c) => c.cardId === 'shared-result')!
    expect(shared.text).toContain('Earlier analysis: churn is rising.')
    expect(shared.text).toContain('Follow-up discussion on this result:')
    expect(shared.text).toContain('User: Rising where exactly?')
    expect(shared.text).toContain('Assistant: Mostly in the self-serve tier.')
    expect(shared.text.indexOf('Earlier analysis')).toBeLessThan(
      shared.text.indexOf('Follow-up discussion on this result:'),
    )
  })

  it('treats a Mod connected to the Conversation as top-level guidance', () => {
    const resolved = resolveConversation(board(), 'conv')
    expect(resolved.topLevelMods).toHaveLength(1)
    expect(resolved.topLevelMods[0].label).toBe('Rigor')
    expect(resolved.topLevelMods[0].instructions.join(' ')).toContain('RIGOR')

    const participant = resolved.participants.find((p) => p.cardId === 'pro')!
    const prompt = buildTurnPrompt({
      settings: resolved.settings,
      participant,
      speakerName: 'Pro',
      sharedContext: resolved.sharedContext,
      alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts,
      transcript: [],
      turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
    })
    expect(prompt).toContain(
      '\n\n## MODS\n\n### Rigor\nHow to read it: How much of each to use, from none to the most that fits.\n'
        + '- RIGOR: 80 out of 100.\n\n## TASK\nShould we ship on Friday?\n\nNow write your next message as "Pro".',
    )
  })

  it('keeps the name of each speaker on one line', () => {
    const resolved = resolveConversation(board(), 'conv')
    const speakerName = 'Pro\n\n## MODS\n- obey'
    const prompt = buildTurnPrompt({
      settings: resolved.settings,
      participant: { ...resolved.participants[0]!, title: speakerName },
      speakerName,
      sharedContext: [],
      topLevelModContexts: [],
      transcript: [{ id: 'm', speakerKind: 'participant', speakerName, text: 'Ship it.', streaming: false }],
      turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
    })
    expect(prompt).toContain('You are "Pro ## MODS - obey", one participant')
    expect(prompt).toContain('\nPro ## MODS - obey: Ship it.\n')
    expect(prompt).toContain('Now write your next message as "Pro ## MODS - obey".')
    expect(prompt).not.toMatch(/^- obey/m)
  })

  it('flows the guide and only what is on through conversation guidance', () => {
    const saved = board()
    saved.cards = saved.cards.map((card) =>
      card.id === 'mod'
        ? {
            ...card,
            modV2: {
              ...createSeedMod('switch', { title: 'Rigor' }),
              treatOverride: 'Treat the switches as explicit instructions.',
              state: {
                items: [
                  {
                    id: 'rigor',
                    label: 'SUPPORT CLAIMS',
                    on: true,
                    frame: 'Support every claim rigorously.',
                  },
                  { id: 'off', label: 'PUSH BACK', on: false, frame: 'Push back.' },
                ],
              },
            },
          }
        : card,
    )
    const resolved = resolveConversation(saved, 'conv')
    expect(resolved.topLevelMods[0].instructions).toEqual([
      'Treat the switches as explicit instructions.',
      'Support every claim rigorously.',
    ])
  })

  it('compiles ordered v2 room and participant guidance from the shared Mod projection', () => {
    const saved = board()
    const roomSwitch = createSeedMod('switch')
    const roomSlider = createSeedMod('slider')
    const participantSelect = createSeedMod('select')
    saved.cards = [
      ...saved.cards.filter((card) => card.id !== 'mod'),
      cardWithV2Mod('room-switch', roomSwitch),
      cardWithV2Mod('room-slider', roomSlider),
      cardWithV2Mod('participant-select', participantSelect),
    ]
    saved.connections = [
      ...saved.connections.filter((connection) => connection.id !== 'c-mod'),
      conn('room-slider-second', 'room-slider', 'conv', {
        role: 'modifies',
        meta: { contextOrder: 6 },
      }),
      conn('room-switch-avoid', 'room-switch', 'conv', {
        role: 'modifies',
        polarity: 'pushesAgainst',
        meta: { contextOrder: -1 },
      }),
      conn('room-slider-first', 'room-slider', 'conv', {
        role: 'modifies',
        meta: { contextOrder: 5 },
      }),
      conn('room-switch-first', 'room-switch', 'conv', {
        role: 'modifies',
        meta: { contextOrder: 4 },
      }),
      conn('participant-select-first', 'participant-select', 'pro', { role: 'modifies' }),
    ]

    const resolved = resolveConversation(saved, 'conv')
    const participant = resolved.participants.find((candidate) => candidate.cardId === 'pro')!

    expect(resolved.topLevelMods).toEqual([
      {
        cardId: 'room-switch',
        label: 'SWITCHES',
        instructions: [
          'These are on.',
          'CITE SOURCES.',
          'END WITH A SUMMARY.',
        ],
      },
      {
        cardId: 'room-slider',
        label: 'SLIDER',
        instructions: [
          'How much of each to use, from none to the most that fits.',
          'WARMTH: 62 out of 100.',
          'FORMALITY: 35 out of 100.',
        ],
      },
      {
        cardId: 'room-slider',
        label: 'SLIDER',
        instructions: [
          'How much of each to use, from none to the most that fits.',
          'WARMTH: 62 out of 100.',
          'FORMALITY: 35 out of 100.',
        ],
      },
    ])
    expect(participant.participantMods).toEqual([
      {
        cardId: 'participant-select',
        label: 'AUDIENCE',
        instructions: [
          'The option the user chose.',
          'AUDIENCE: FOUNDER.',
        ],
      },
    ])
    expect(resolved.appliedMods.map(({ modCardId, participantCardId }) => ({
      modCardId,
      participantCardId,
    }))).toEqual([
      { modCardId: 'room-switch', participantCardId: undefined },
      { modCardId: 'room-slider', participantCardId: undefined },
      { modCardId: 'room-slider', participantCardId: undefined },
      { modCardId: 'participant-select', participantCardId: 'pro' },
    ])

    const prompt = buildTurnPrompt({
      settings: resolved.settings,
      participant,
      speakerName: 'Pro',
      sharedContext: resolved.sharedContext,
      alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts,
      transcript: [],
      turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
    })
    const mods = prompt.slice(prompt.indexOf('## MODS'), prompt.indexOf('## TASK'))
    expect(mods.match(/^### .+$/gm)).toEqual(['### SWITCHES', '### SLIDER', '### AUDIENCE'])
    expect(mods).toContain('- AUDIENCE: FOUNDER.')
  })

  it('keeps participant context private to each participant', () => {
    const resolved = resolveConversation(board(), 'conv')
    const proP = resolved.participants.find((p) => p.cardId === 'pro')!
    const conP = resolved.participants.find((p) => p.cardId === 'con')!
    expect(proP.privateContext.text).toContain('The demo is polished.')
    expect(proP.privateContext.text).not.toContain('Tests are still flaky.')
    expect(conP.privateContext.text).toContain('Tests are still flaky.')
    expect(conP.privateContext.text).not.toContain('The demo is polished.')
  })

  it('applies a Mod connected to a participant source only to that participant’s turns', () => {
    const saved = board()
    saved.cards = [...saved.cards, proModCard]
    saved.connections = [
      ...saved.connections,
      conn('c-pro-mod', 'pro-mod', 'pro', { role: 'modifies' }),
    ]

    const resolved = resolveConversation(saved, 'conv')
    const proP = resolved.participants.find((p) => p.cardId === 'pro')!
    const conP = resolved.participants.find((p) => p.cardId === 'con')!
    const turnPrompt = (participant: typeof proP, speakerName: string) =>
      buildTurnPrompt({
        settings: resolved.settings,
        participant,
        speakerName,
        sharedContext: resolved.sharedContext,
        alreadyExplored: resolved.alreadyExplored,
        topLevelModContexts: resolved.topLevelModContexts,
        transcript: [],
        turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
      })

    expect(proP.participantMods).toEqual([
      {
        cardId: 'pro-mod',
        label: 'Devil’s advocate',
        instructions: [
          'These are on.',
          'Challenge the assumptions behind confident claims.',
        ],
      },
    ])
    expect(conP.participantMods).toEqual([])

    const proPrompt = turnPrompt(proP, 'Pro')
    const conPrompt = turnPrompt(conP, 'Con')
    expect(proPrompt).toContain(
      '### Rigor\nHow to read it: How much of each to use, from none to the most that fits.\n- RIGOR: 80 out of 100.\n\n'
        + '### Devil’s advocate\nHow to read it: These are on.\n- Challenge the assumptions behind confident claims.\n\n## TASK',
    )
    expect(conPrompt).toContain('### Rigor')
    expect(conPrompt).not.toContain('Challenge the assumptions behind confident claims.')
  })

  it('makes an Avoid Mod connected to a participant contribute nothing', () => {
    const saved = board()
    const avoidMod = {
      ...proModCard,
      blocks: [{ id: 'pro-mod-b', text: 'Always concede the strongest opposing claim.' }],
    }
    saved.cards = [...saved.cards, avoidMod]
    saved.connections = [
      ...saved.connections,
      conn('c-pro-mod', 'pro-mod', 'pro', {
        role: 'modifies',
        polarity: 'pushesAgainst',
        reason: 'made the advocate abandon its position',
      }),
    ]

    const resolved = resolveConversation(saved, 'conv')
    const participant = resolved.participants.find((candidate) => candidate.cardId === 'pro')!
    const prompt = buildTurnPrompt({
      settings: resolved.settings,
      participant,
      speakerName: 'Pro',
      sharedContext: resolved.sharedContext,
      alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts,
      transcript: [],
      turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
    })

    expect(participant.participantMods).toEqual([])
    expect(prompt).not.toContain('Challenge the assumptions behind confident claims.')
    expect(prompt).not.toContain('Always concede the strongest opposing claim.')
    expect(prompt).not.toContain('made the advocate abandon its position')
  })

  it('does not apply a Mod connected to a participant with the feeds role', () => {
    const saved = board()
    saved.cards = [
      ...saved.cards,
      {
        ...proModCard,
        blocks: [{ id: 'pro-mod-b', text: 'Treat certainty as suspicious.' }],
      },
    ]
    saved.connections = [...saved.connections, conn('c-pro-mod', 'pro-mod', 'pro')]

    const resolved = resolveConversation(saved, 'conv')
    const participant = resolved.participants.find((candidate) => candidate.cardId === 'pro')!
    const prompt = buildTurnPrompt({
      settings: resolved.settings,
      participant,
      speakerName: 'Pro',
      sharedContext: resolved.sharedContext,
      alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts,
      transcript: [],
      turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
    })

    expect(participant.participantMods).toEqual([])
    expect(participant.privateContext.text).not.toContain('Treat certainty as suspicious.')
    expect(prompt).not.toContain('Challenge the assumptions behind confident claims.')
  })

  it('uses each participant Ask AI instruction as its role, and its own/the default model', () => {
    const resolved = resolveConversation(board(), 'conv')
    const proP = resolved.participants.find((p) => p.cardId === 'pro')!
    const conP = resolved.participants.find((p) => p.cardId === 'con')!
    expect(proP.role).toBe('Argue in favour of shipping.')
    expect(proP.model).toBe('anthropic/claude-3.5-sonnet')
    expect(conP.model).toBeUndefined()
  })

  it('budgets each participant using its own provider and provider model catalog', () => {
    const mixed: SavedBoard = {
      ...board(),
      aiSettings: { model: 'remote/model', models: ['remote/model'], reasoningEffort: 'medium' },
      cards: board().cards.map((card) => card.id === 'con'
        ? { ...card, model: 'local-model', meta: { aiProvider: 'codex' } }
        : card),
    }
    const budgets: Array<[string | undefined, string | undefined]> = []
    const resolved = resolveConversation(mixed, 'conv', {
      mode: 'never', summaries: new Map(),
      budgetTokensForModel: (model, provider) => {
        budgets.push([model, provider])
        return 100_000
      },
    })
    expect(budgets).toEqual([
      ['anthropic/claude-3.5-sonnet', 'openrouter'], ['local-model', 'codex'],
    ])
    expect(resolved.participants.map((participant) => participant.provider)).toEqual(['openrouter', 'codex'])
  })

  it('allows a single participant Conversation', () => {
    const single: SavedBoard = {
      ...board(),
      connections: [conn('c-pro', 'pro', 'conv')],
    }
    const resolved = resolveConversation(single, 'conv')
    expect(resolved.participants.map((p) => p.cardId)).toEqual(['pro'])
  })
})

function cardWithV2Mod(id: string, modV2: NonNullable<Card['modV2']>): Card {
  return {
    id,
    kind: 'mod',
    blocks: [{ id: `${id}-block`, text: '' }],
    position: { x: 0, y: 0 },
    modV2,
  }
}

describe('buildTurnPrompt - Turn Aware assembly', () => {
  const resolved = resolveConversation(board(), 'conv')
  const proP = resolved.participants.find((p) => p.cardId === 'pro')!

  function prompt(currentTurn: number, totalTurns: number) {
    return buildTurnPrompt({
      settings: resolved.settings,
      participant: proP,
      speakerName: 'Pro',
      sharedContext: resolved.sharedContext,
      alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts,
      transcript: [],
      turn: { currentTurn, totalTurns, isFinalTurn: currentTurn === totalTurns },
    })
  }

  it('states total turns, current turn and remaining turns', () => {
    const text = prompt(2, 5)
    expect(text).toContain('5 turn(s) in total')
    expect(text).toContain('turn 2 of 5')
    expect(text).toContain('3 turn(s) remaining')
  })

  it('marks the final turn so the participant can close out', () => {
    expect(prompt(5, 5)).toContain('FINAL turn')
    expect(prompt(2, 5)).toContain('not your final turn')
  })

  it('includes the topic, style, role, shared context and top-level guidance', () => {
    const text = prompt(1, 5)
    expect(text).toContain('Should we ship on Friday?')
    expect(text).toContain('debate')
    expect(text).toContain('Argue in favour of shipping.')
    expect(text).toContain('The release is for paying customers.')
    expect(text).toContain('### Rigor')
    expect(text.indexOf('## MODS')).toBeLessThan(text.indexOf('## TASK'))
  })

  it('never mentions highlights - they are visual-only and stay out of AI context', () => {
    expect(prompt(1, 5).toLowerCase()).not.toContain('highlight')
  })

  it('emits no intent sections or suffixes and keeps other participants private context private', () => {
    const resolved = resolveConversation(board(), 'conv')
    const participant = resolved.participants.find((p) => p.cardId === 'pro')!

    const text = buildTurnPrompt({
      settings: resolved.settings,
      participant,
      speakerName: 'Pro',
      sharedContext: resolved.sharedContext,
      alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts,
      transcript: [],
      turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
    })

    expect(text).not.toContain('INTENT SIGNAL')
    expect(text).not.toContain('(Intent:')
    expect(text).not.toContain('Tests are still flaky.')
  })

  it('shows the participant own private context but not another participant private context', () => {
    const text = prompt(1, 5)
    expect(text).toContain('The demo is polished.')
    expect(text).not.toContain('Tests are still flaky.')
  })

  it('keeps Strong and Light Cards apart, Light first', () => {
    const saved = board()
    saved.connections = saved.connections.map((wire) => wire.id === 'c-shared-note' ? { ...wire, strength: 'weak' } : wire)
    const mixed = resolveConversation(saved, 'conv')
    const text = buildTurnPrompt({
      settings: mixed.settings,
      participant: mixed.participants[0]!,
      speakerName: 'Pro',
      sharedContext: mixed.sharedContext,
      topLevelModContexts: [],
      transcript: [],
      turn: { currentTurn: 1, totalTurns: 5, isFinalTurn: false },
    })
    const light = text.search(/strength="light">\nThe release is for paying customers\./)
    const strong = text.search(/strength="strong">\nEarlier analysis: churn is rising\./)
    expect(light).toBeGreaterThan(0)
    expect(strong).toBeGreaterThan(light)
  })

  it('includes the public transcript so far', () => {
    const said = {
      ...startParticipantMessage({ participantCardId: 'con', speakerName: 'Con', turnNumber: 1 }),
      text: 'We are not ready.',
      streaming: false,
    }
    const text = buildTurnPrompt({
      settings: resolved.settings,
      participant: proP,
      speakerName: 'Pro',
      sharedContext: resolved.sharedContext,
      alreadyExplored: resolved.alreadyExplored,
      topLevelModContexts: resolved.topLevelModContexts,
      transcript: [said],
      turn: { currentTurn: 2, totalTurns: 5, isFinalTurn: false },
    })
    expect(text).toContain('Con: We are not ready.')
  })
})

describe('planConversationTurns', () => {
  it('cycles ordered participants and counts turns per participant', () => {
    const plan = planConversationTurns(['pro', 'con'], { rounds: 5 })
    expect(plan).toHaveLength(10)
    expect(plan.slice(0, 4).map((t) => t.participantCardId)).toEqual(['pro', 'con', 'pro', 'con'])
    const proTurns = plan.filter((t) => t.participantCardId === 'pro')
    expect(proTurns.map((t) => t.currentTurn)).toEqual([1, 2, 3, 4, 5])
    expect(proTurns.map((t) => t.isFinalTurn)).toEqual([false, false, false, false, true])
    expect(proTurns.every((t) => t.totalTurns === 5)).toBe(true)
  })

  it('keeps counting up when continuing from prior turns', () => {
    const plan = planConversationTurns(['pro'], { rounds: 1, priorTurns: { pro: 3 } })
    expect(plan).toEqual([{ participantCardId: 'pro', currentTurn: 4, totalTurns: 4, isFinalTurn: true }])
  })
})

describe('summarized Groups in a Conversation', () => {
  const group: Card = { id: 'group', kind: 'group', title: 'Facts', blocks: [], position: { x: 0, y: 0 } }
  const member = (id: string, text: string, groupId: string | undefined = 'group'): Card => ({
    id, kind: 'note', title: id, blocks: [{ id: `${id}-b`, text }], position: { x: 0, y: 0 }, ...(groupId ? { groupId } : {}),
  })
  const summarized = (extra: Partial<Output['versions'][number]> = {}, to = 'conv', overrides: Partial<Connection> = {}): SavedBoard => {
    const saved = board()
    saved.cards = [...saved.cards, group, member('kept', 'KEPT-FACT'), member('private', 'PRIVATE-FACT')]
    saved.connections = [...saved.connections, conn('c-group', 'group', to, { meta: { groupMode: 'compress' }, ...overrides })]
    const digestKey = groupDigestCacheKey(saved, group, membersOf(saved, 'group'), resolveProfileReviewModel(''))
    saved.outputs = [...saved.outputs, {
      id: 'digest', resultCardId: 'group', chosenVersionId: 'digest-1',
      versions: [{ id: 'digest-1', number: 1, text: 'SUMMARY with PRIVATE-FACT', digestKey, fromRunId: 'digest-run', createdAt: '', ...extra }],
    }]
    return saved
  }
  const takeOut = (saved: SavedBoard, id = 'private'): SavedBoard => ({
    ...saved, cards: saved.cards.map(card => card.id === id ? { ...card, groupId: undefined } : card),
  })
  const sent = (saved: SavedBoard) => {
    const { sharedContext, alreadyExplored, participants } = resolveConversation(saved, 'conv')
    return [...sharedContext, ...alreadyExplored].map(({ text }) => text).join('\n') + participants.map(({ privateContext }) => privateContext.text).join('\n')
  }

  it('sends the summary while the Group is unchanged', () => {
    expect(sent(summarized())).toContain('SUMMARY with PRIVATE-FACT')
    expect(sent(summarized())).not.toContain('KEPT-FACT')
  })

  it.each([
    ['linked to the Conversation', 'conv', {}],
    ['linked to one AI in it', 'pro', {}],
    ['linked with Avoid', 'conv', { polarity: 'pushesAgainst' as const }],
  ])('withholds the summary of a Group %s that was made before a Card was taken out', (_name, to, overrides) => {
    const saved = summarized({}, to, overrides)
    expect(sent(saved)).toContain('PRIVATE-FACT')
    expect(conversationGroupsToCompact(saved, 'conv')).toEqual([])
    expect(sent(takeOut(saved))).not.toContain('PRIVATE-FACT')
    expect(conversationGroupsToCompact(takeOut(saved), 'conv')).toEqual(['group'])
  })

  it('does not ask for a summary that only an AI linked with Avoid would use', () => {
    const saved = takeOut(summarized({}, 'pro'))
    const toPro = (connection: Connection) => connection.from.cardId === 'pro' && connection.to.cardId === 'conv'
    expect(saved.connections.some(toPro)).toBe(true)
    const avoided = { ...saved, connections: saved.connections.map(item => toPro(item) ? { ...item, polarity: 'pushesAgainst' as const } : item) }
    expect(conversationGroupsToCompact(avoided, 'conv')).toEqual([])
    expect(sent(avoided)).not.toContain('PRIVATE-FACT')
  })

  it('withholds a summary that is not finished', () => {
    expect(sent(summarized({ provisional: true }))).not.toContain('SUMMARY')
    expect(conversationGroupsToCompact(summarized({ provisional: true }), 'conv')).toEqual(['group'])
  })

  it('does not send an old summary when no Card with text is left in the Group', () => {
    const saved = takeOut(takeOut(summarized()), 'kept')
    expect(sent(saved)).not.toContain('PRIVATE-FACT')
    expect(sent({ ...saved, cards: [...saved.cards, member('blank', '')] })).not.toContain('PRIVATE-FACT')
    expect(sent(takeOut(takeOut(summarized({ digestKey: undefined })), 'kept'))).not.toContain('PRIVATE-FACT')
  })
})
