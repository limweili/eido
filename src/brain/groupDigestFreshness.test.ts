import { describe, expect, it } from 'vitest'
import type { Card, Connection, Output, RunRecord, SavedBoard } from '../graph/types'
import { createSeedMod } from '../mods/seeds'
import {
  buildGroupDigestInstruction,
  DEFAULT_COMPRESSION_PROMPT,
  groupDigestCacheKey,
  groupDigestCompatibleCacheKeys,
  groupDigestFreshness,
  groupDigestInput,
  groupRelationshipText,
  isDigestCurrent,
  isGroupDigestCurrent,
  settleInterruptedGroupDigestRuns,
  withoutUnsettledGroupDigests,
} from './groupDigestFreshness'

const group = (prompt = 'Sum this up'): Card => ({
  id: 'group-1',
  kind: 'group',
  title: 'Brand voice',
  blocks: [{ id: 'blk-group', text: '' }],
  compressionPrompt: prompt,
  position: { x: 0, y: 0 },
})

const note = (id: string, text: string): Card => ({
  id,
  kind: 'note',
  blocks: [{ id: `blk-${id}`, text }],
  position: { x: 0, y: 0 },
  groupId: 'group-1',
})

const askAi = (text = 'What comes next?'): Card => ({
  id: 'ask-1',
  kind: 'askAi',
  blocks: [{ id: 'blk-ask', text }],
  model: 'openai/gpt-4o',
  position: { x: 0, y: 0 },
  groupId: 'group-1',
})

const mod = (value = 5): Card => {
  const seed = createSeedMod('slider', {
    title: 'Idea pressure',
    createId: (_, ordinal) => `seed-${ordinal}`,
  })
  return {
    id: 'mod-1',
    kind: 'mod',
    blocks: [{ id: 'blk-mod', text: '' }],
    position: { x: 0, y: 0 },
    groupId: 'group-1',
    modV2: {
      ...seed,
      state: {
        ...seed.state,
        items: [{ id: 'novelty', label: 'Novelty', v: value * 10, frame: '' }],
      },
    },
  }
}

const result = (): Card => ({
  id: 'result-1',
  kind: 'result',
  title: 'Answer',
  blocks: [{ id: 'blk-result', text: '' }],
  position: { x: 0, y: 0 },
  groupId: 'group-1',
})

function board(cards: Card[], outputs: Output[] = [], connections: Connection[] = []): SavedBoard {
  return {
    version: 1,
    cards: [group(), ...cards],
    connections,
    outputs,
    runs: [],
    updatedAt: '',
  }
}

function outputWith(key: string): Output {
  return {
    id: 'out-1',
    resultCardId: 'group-1',
    chosenVersionId: 'ver-1',
    versions: [
      {
        id: 'ver-1',
        number: 1,
        text: 'Clear, dry, exact.',
        createdAt: '2026-06-16T00:00:00.000Z',
        fromRunId: 'run-1',
        digestKey: key,
      },
    ],
  }
}

describe('group digest freshness', () => {
  it('produces a stable key for the same prompt and member text', () => {
    const members = [note('a', 'Be plain.'), note('b', 'Avoid hype.')]
    const saved = board(members)

    expect(groupDigestCacheKey(saved, group(), members)).toBe(groupDigestCacheKey(saved, group(), members))
  })

  it('reports the chosen digest current for the same inputs', () => {
    const members = [note('a', 'Be plain.'), note('b', 'Avoid hype.')]
    const saved = board(members)
    const key = groupDigestCacheKey(saved, group(), members)

    expect(isDigestCurrent(outputWith(key), key)).toBe(true)
  })

  it('reports stale when the prompt changes', () => {
    const members = [note('a', 'Be plain.'), note('b', 'Avoid hype.')]
    const saved = board(members)
    const oldKey = groupDigestCacheKey(saved, group('Sum this up'), members)
    const newKey = groupDigestCacheKey(saved, group('Keep only constraints'), members)

    expect(isDigestCurrent(outputWith(oldKey), newKey)).toBe(false)
  })

  it('reports stale when a member note changes', () => {
    const oldMembers = [note('a', 'Be plain.'), note('b', 'Avoid hype.')]
    const newMembers = [note('a', 'Be plain.'), note('b', 'Avoid jokes.')]
    const oldKey = groupDigestCacheKey(board(oldMembers), group(), oldMembers)
    const newKey = groupDigestCacheKey(board(newMembers), group(), newMembers)

    expect(isDigestCurrent(outputWith(oldKey), newKey)).toBe(false)
  })

  it('binds member assets and provider-facing Board settings into digest freshness', () => {
    const member = {
      ...note('a', 'Use the attached evidence.'),
      assets: [{
        id: 'asset-1',
        kind: 'image' as const,
        name: 'evidence.png',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,aaa',
        size: 3,
        createdAt: '2026-06-16T00:00:00.000Z',
      }],
    }
    const saved = {
      ...board([member]),
      aiSettings: {
        model: 'openai/gpt-4o',
        models: ['openai/gpt-4o'],
        reasoningEffort: 'medium' as const,
        systemPrompt: '',
      },
    }
    const changedAsset = {
      ...saved,
      cards: saved.cards.map((candidate) => candidate.id === member.id
        ? {
            ...candidate,
            assets: candidate.assets?.map((asset) => ({
              ...asset,
              dataUrl: 'data:image/png;base64,bbb',
            })),
          }
        : candidate),
    }
    const changedPrompt = {
      ...saved,
      aiSettings: { ...saved.aiSettings, systemPrompt: 'Preserve visual details.' },
    }
    const changedReasoning = {
      ...saved,
      aiSettings: { ...saved.aiSettings, reasoningEffort: 'high' as const },
    }
    const changedProvider = {
      ...saved,
      aiSettings: { ...saved.aiSettings, provider: 'codex' as const },
    }
    const renamedGroup = { ...group(), title: 'Renamed voice' }

    expect(new Set([
      groupDigestCacheKey(saved, group(), [member], 'openai/gpt-4o'),
      groupDigestCacheKey(changedAsset, group(), [changedAsset.cards[1]!], 'openai/gpt-4o'),
      groupDigestCacheKey(changedPrompt, group(), [member], 'openai/gpt-4o'),
      groupDigestCacheKey(changedReasoning, group(), [member], 'openai/gpt-4o'),
      groupDigestCacheKey(changedProvider, group(), [member], 'openai/gpt-4o'),
      groupDigestCacheKey(saved, renamedGroup, [member], 'openai/gpt-4o'),
    ])).toHaveProperty('size', 6)
    expect(buildGroupDigestInstruction(saved, renamedGroup, [member]))
      .not.toBe(buildGroupDigestInstruction(saved, group(), [member]))
  })

  it('includes ask ai tasks, mod variables, and result versions in the digest input', () => {
    const members = [askAi(), mod(7), result()]
    const saved = board(members, [
      {
        id: 'out-result',
        resultCardId: 'result-1',
        chosenVersionId: 'ver-2',
        versions: [
          {
            id: 'ver-1',
            number: 1,
            text: 'First answer.',
            createdAt: '2026-06-16T00:00:00.000Z',
            fromRunId: 'run-1',
          },
          {
            id: 'ver-2',
            number: 2,
            text: 'Second answer.',
            createdAt: '2026-06-16T00:00:00.000Z',
            fromRunId: 'run-2',
            accepted: true,
          },
        ],
      },
    ])

    const input = groupDigestInput(saved, group(), members)

    expect(input).toContain('Question or action:\nWhat comes next?')
    expect(input).not.toContain('Intent signal:')
    expect(input).not.toContain('Model:')
    expect(input).toContain('Mod title: Idea pressure')
    expect(input).toContain('How to read it: Each value runs 0 to 100')
    expect(input).toContain('Novelty: 70%.')
    expect(input).toContain('v1:\nFirst answer.')
    expect(input).toContain('v2 (chosen, kept):\nSecond answer.')
  })

  it('carries the chosen version follow-up thread into the digest input and cache key', () => {
    const members = [result()]
    const followUp = (id: string, role: 'user' | 'assistant', text: string) => ({
      id,
      role,
      text,
      createdAt: '2026-06-16T00:00:00.000Z',
      status: 'complete' as const,
    })
    const resultOutput = (withThread: boolean): Output => ({
      id: 'out-result',
      resultCardId: 'result-1',
      chosenVersionId: 'ver-2',
      versions: [
        {
          id: 'ver-1',
          number: 1,
          text: 'First answer.',
          createdAt: '2026-06-16T00:00:00.000Z',
          fromRunId: 'run-1',
          followUpThread: { messages: [followUp('fu-x', 'user', 'Old-version question')] },
        },
        {
          id: 'ver-2',
          number: 2,
          text: 'Second answer.',
          createdAt: '2026-06-16T00:00:00.000Z',
          fromRunId: 'run-2',
          followUpThread: withThread
            ? {
                messages: [
                  followUp('fu-1', 'user', 'Why is it second?'),
                  followUp('fu-2', 'assistant', 'It replaced the first.'),
                ],
              }
            : undefined,
        },
      ],
    })

    const withThread = board(members, [resultOutput(true)])
    const input = groupDigestInput(withThread, group(), members)
    expect(input).toContain('Follow-up discussion on this result:')
    expect(input).toContain('User: Why is it second?')
    expect(input).toContain('Assistant: It replaced the first.')
    expect(input).not.toContain('Old-version question')
    expect(input.indexOf('Second answer.')).toBeLessThan(
      input.indexOf('Follow-up discussion on this result:'),
    )

    const without = board(members, [resultOutput(false)])
    expect(groupDigestCacheKey(withThread, group(), members)).not.toBe(
      groupDigestCacheKey(without, group(), members),
    )
  })

  it('adds a simple card-type guide and plain-English relationships to the instruction', () => {
    const members = [note('note-a', 'A useful distinction.'), askAi('Turn it into a song.'), mod(6)]
    const saved = board(members, [], [
      {
        id: 'conn-note-ask',
        from: { cardId: 'note-a' },
        to: { cardId: 'ask-1' },
        strength: 'strong',
        polarity: 'helps',
        role: 'feeds',
      },
      {
        id: 'conn-mod-ask',
        from: { cardId: 'mod-1' },
        to: { cardId: 'ask-1' },
        strength: 'weak',
        polarity: 'helps',
        role: 'modifies',
      },
    ])

    const instruction = buildGroupDigestInstruction(saved, group(), members)

    expect(instruction).not.toContain('Group intent:')
    expect(instruction).toContain('How to read these cards:')
    expect(instruction).toContain('Ask AI: a question or action')
    expect(instruction).toContain('Read its treatment first, then its statements in order.')
    expect(instruction).toContain('Relationships in this group:')
    expect(instruction).toContain('A useful distinction supports Turn it into a song as primary context.')
    expect(instruction).toContain('Idea pressure modifies how Turn it into a song should be interpreted.')
  })

  it('summarises negative relationships as constraints or tensions', () => {
    const members = [note('note-a', 'Keep it short.'), askAi('Write copy.')]
    const saved = board(members, [], [
      {
        id: 'conn-note-ask',
        from: { cardId: 'note-a' },
        to: { cardId: 'ask-1' },
        strength: 'weak',
        polarity: 'pushesAgainst',
        role: 'feeds',
      },
    ])

    expect(groupRelationshipText(saved, group(), members)).toBe(
      '- Keep it short creates a light constraint or tension for Write copy.',
    )
  })

  it('reports stale when a mod variable changes', () => {
    const oldMembers = [mod(3)]
    const newMembers = [mod(8)]
    const oldKey = groupDigestCacheKey(board(oldMembers), group(), oldMembers)
    const newKey = groupDigestCacheKey(board(newMembers), group(), newMembers)

    expect(isDigestCurrent(outputWith(oldKey), newKey)).toBe(false)
  })

  it('reports stale when an internal relationship changes', () => {
    const members = [note('note-a', 'Keep it short.'), askAi('Write copy.')]
    const oldBoard = board(members, [], [
      {
        id: 'conn-note-ask',
        from: { cardId: 'note-a' },
        to: { cardId: 'ask-1' },
        strength: 'strong',
        polarity: 'helps',
        role: 'feeds',
      },
    ])
    const newBoard = board(members, [], [
      {
        id: 'conn-note-ask',
        from: { cardId: 'note-a' },
        to: { cardId: 'ask-1' },
        strength: 'strong',
        polarity: 'pushesAgainst',
        role: 'feeds',
      },
    ])

    const oldKey = groupDigestCacheKey(oldBoard, group(), members)
    const newKey = groupDigestCacheKey(newBoard, group(), members)

    expect(isDigestCurrent(outputWith(oldKey), newKey)).toBe(false)
  })

  it('rejects empty, provisional, or non-done group digests even when the digestKey matches', () => {
    const members = [note('a', 'Be plain.'), note('b', 'Avoid hype.')]
    const saved = board(members)
    const key = groupDigestCacheKey(saved, group(), members)
    const baseOutput = outputWith(key)

    const emptyOutput = {
      ...baseOutput,
      versions: baseOutput.versions.map((v) => ({ ...v, text: '   ' })),
    }
    expect(isDigestCurrent(emptyOutput, key)).toBe(false)

    const provisionalOutput = {
      ...baseOutput,
      versions: baseOutput.versions.map((v) => ({ ...v, provisional: true })),
    }
    expect(isDigestCurrent(provisionalOutput, key)).toBe(false)

    const makeRun = (status: 'running' | 'failed' | 'canceled' | 'done') => [
      {
        id: 'run-1',
        startedAt: '2026-09-01T00:00:00.000Z',
        askAiCardId: 'group-1',
        model: 'default/model',
        usedCardIds: ['a', 'b'],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
        compiledInstruction: '',
        status,
        producedVersionId: 'ver-1',
        kind: 'groupDigest' as const,
      },
    ]

    expect(isDigestCurrent(baseOutput, key, makeRun('running'))).toBe(false)
    expect(isDigestCurrent(baseOutput, key, makeRun('failed'))).toBe(false)
    expect(isDigestCurrent(baseOutput, key, makeRun('canceled'))).toBe(false)
    expect(isDigestCurrent(baseOutput, key, makeRun('done'))).toBe(true)
  })
})

describe('digest keys stored under older built-in wording', () => {
  const FIRST_DEFAULT_KEY = 'digest:1wey6xf'
  const FIRST_CUSTOM_KEY = 'digest:i7s7cb'
  const SECOND_DEFAULT_KEY = 'digest:1fh8pvu'
  const SECOND_CUSTOM_KEY = 'digest:19o96g1'
  const FIRST_DEFAULT_PROMPT =
    'Compress these cards into a short, useful version. Keep the useful distinctions, preserve constraints, and do not add new ideas.'
  const CUSTOM_PROMPT = 'Keep only launch risks.'
  const MODEL = 'openai/gpt-5'

  const launchGroup = (compressionPrompt?: string): Card => ({
    id: 'launch-group',
    kind: 'group',
    title: 'Launch evidence',
    blocks: [{ id: 'launch-group-block', text: '' }],
    position: { x: 0, y: 0 },
    ...(compressionPrompt === undefined ? {} : { compressionPrompt }),
  })

  const facts = (text = 'Desktop passes at 99.4%.', dataUrl = 'data:image/png;base64,AAAA'): Card => ({
    id: 'facts',
    kind: 'note',
    title: 'Launch facts',
    blocks: [{ id: 'facts-block', text }],
    position: { x: 0, y: 0 },
    groupId: 'launch-group',
    assets: [{
      id: 'chart',
      kind: 'image',
      name: 'pass-rate.png',
      mimeType: 'image/png',
      dataUrl,
      size: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
  })

  const risk = (): Card => ({
    id: 'risk',
    kind: 'note',
    title: 'Safari risk',
    blocks: [{ id: 'risk-block', text: 'Three P1 retry bugs remain.' }],
    position: { x: 0, y: 0 },
    groupId: 'launch-group',
  })

  const insideWires = (): Connection[] => [
    { id: 'facts-risk', from: { cardId: 'facts' }, to: { cardId: 'risk' }, strength: 'strong', polarity: 'helps', role: 'feeds' },
    { id: 'risk-facts', from: { cardId: 'risk' }, to: { cardId: 'facts' }, strength: 'weak', polarity: 'pushesAgainst', role: 'feeds' },
  ]

  type Fixture = {
    group: Card
    members: Card[]
    connections: Connection[]
    model: string
    settings: NonNullable<SavedBoard['aiSettings']>
  }

  const fixture = (compressionPrompt?: string): Fixture => ({
    group: launchGroup(compressionPrompt),
    members: [facts(), risk()],
    connections: insideWires(),
    model: MODEL,
    settings: { model: MODEL, models: [MODEL], reasoningEffort: 'high', provider: 'openrouter', systemPrompt: 'Be exact.' },
  })

  const keysFor = (input: Fixture) => {
    const saved: SavedBoard = {
      version: 1,
      cards: [input.group, ...input.members],
      connections: input.connections,
      outputs: [],
      runs: [],
      updatedAt: '',
      aiSettings: input.settings,
    }
    return {
      current: groupDigestCacheKey(saved, input.group, input.members, input.model),
      compatible: groupDigestCompatibleCacheKeys(saved, input.group, input.members, input.model),
    }
  }

  const currentUnder = (storedKey: string, input: Fixture) =>
    isDigestCurrent(outputWith(storedKey), keysFor(input).compatible, [])

  it('keeps an unchanged default-prompt Group current under its first key', () => {
    for (const prompt of [FIRST_DEFAULT_PROMPT, undefined, DEFAULT_COMPRESSION_PROMPT]) {
      const { current, compatible } = keysFor(fixture(prompt))
      expect(current, String(prompt)).not.toBe(FIRST_DEFAULT_KEY)
      expect([...compatible][0], String(prompt)).toBe(current)
      expect([...compatible], String(prompt)).toContain(FIRST_DEFAULT_KEY)
      expect(currentUnder(FIRST_DEFAULT_KEY, fixture(prompt)), String(prompt)).toBe(true)
    }
  })

  it('keeps an unchanged custom-prompt Group current under its first key', () => {
    const { current, compatible } = keysFor(fixture(CUSTOM_PROMPT))
    expect(current).not.toBe(FIRST_CUSTOM_KEY)
    expect([...compatible]).toContain(FIRST_CUSTOM_KEY)
    expect(currentUnder(FIRST_CUSTOM_KEY, fixture(CUSTOM_PROMPT))).toBe(true)
    expect([...compatible]).not.toContain(FIRST_DEFAULT_KEY)
    expect(currentUnder(FIRST_DEFAULT_KEY, fixture(CUSTOM_PROMPT))).toBe(false)
  })

  it('keeps digests stored under the second wording current', () => {
    expect(currentUnder(SECOND_DEFAULT_KEY, fixture(undefined))).toBe(true)
    expect(currentUnder(SECOND_DEFAULT_KEY, fixture(DEFAULT_COMPRESSION_PROMPT))).toBe(true)
    expect(currentUnder(SECOND_CUSTOM_KEY, fixture(CUSTOM_PROMPT))).toBe(true)
  })

  it('keeps today\'s key current with the plain single-key check', () => {
    const { current, compatible } = keysFor(fixture(CUSTOM_PROMPT))
    expect(isDigestCurrent(outputWith(current), current)).toBe(true)
    expect(isDigestCurrent(outputWith(current), compatible)).toBe(true)
    expect(isDigestCurrent(outputWith(FIRST_CUSTOM_KEY), current)).toBe(false)
  })

  it('turns stale as soon as any substantive input changes', () => {
    const changes: Array<[string, (input: Fixture) => Fixture]> = [
      ['member text', (input) => ({ ...input, members: [facts('Desktop passes at 98%.'), risk()] })],
      ['member order', (input) => ({ ...input, members: [risk(), facts()] })],
      ['member asset', (input) => ({ ...input, members: [facts(undefined, 'data:image/png;base64,BBBB'), risk()] })],
      ['connection removed', (input) => ({ ...input, connections: input.connections.slice(0, 1) })],
      ['connection strength', (input) => ({
        ...input,
        connections: input.connections.map((wire) => (wire.id === 'facts-risk' ? { ...wire, strength: 'weak' } : wire)),
      })],
      ['connection polarity', (input) => ({
        ...input,
        connections: input.connections.map((wire) => (wire.id === 'risk-facts' ? { ...wire, polarity: 'helps' } : wire)),
      })],
      ['connection role', (input) => ({
        ...input,
        connections: input.connections.map((wire) => (wire.id === 'facts-risk' ? { ...wire, role: 'modifies' } : wire)),
      })],
      ['model', (input) => ({ ...input, model: 'anthropic/claude-sonnet-4' })],
      ['provider', (input) => ({ ...input, settings: { ...input.settings, provider: 'codex' } })],
      ['reasoning effort', (input) => ({ ...input, settings: { ...input.settings, reasoningEffort: 'low' } })],
      ['guidance', (input) => ({ ...input, settings: { ...input.settings, systemPrompt: 'Be playful.' } })],
    ]
    for (const [label, change] of changes) {
      expect(currentUnder(FIRST_DEFAULT_KEY, change(fixture(FIRST_DEFAULT_PROMPT))), `default: ${label}`).toBe(false)
      expect(currentUnder(SECOND_DEFAULT_KEY, change(fixture(undefined))), `default: ${label}`).toBe(false)
      expect(currentUnder(FIRST_CUSTOM_KEY, change(fixture(CUSTOM_PROMPT))), `custom: ${label}`).toBe(false)
    }
    expect(currentUnder(FIRST_CUSTOM_KEY, fixture('Keep only launch risks and dates.'))).toBe(false)
    expect(currentUnder(FIRST_DEFAULT_KEY, fixture(CUSTOM_PROMPT))).toBe(false)
  })
})

describe('digest keys stored under the older automatic Mod treatments', () => {
  const MODEL = 'openai/gpt-5'
  const CUSTOM_PROMPT = 'Keep only the launch-critical facts, in order.'
  const CUSTOM_TREATMENT = 'Read every value as a firm target.'
  const KINDS = ['note', 'slider', 'dial', 'pad', 'matrix', 'switch'] as const
  type Kind = (typeof KINDS)[number]
  type ModMemberKind = Exclude<Kind, 'note'>
  const PROMPTS = [['default', undefined], ['custom', CUSTOM_PROMPT]] as const

  const FIRST_KEYS: Record<`${Kind}:${'default' | 'custom'}`, string> = {
    'note:default': 'digest:1tbmz0g',
    'note:custom': 'digest:12mvo69',
    'slider:default': 'digest:1icm2uo',
    'slider:custom': 'digest:1ttj45p',
    'dial:default': 'digest:1xp5069',
    'dial:custom': 'digest:a463g2',
    'pad:default': 'digest:fq9mu',
    'pad:custom': 'digest:15xz42j',
    'matrix:default': 'digest:1rrjpf',
    'matrix:custom': 'digest:g34lh2',
    'switch:default': 'digest:ao79c9',
    'switch:custom': 'digest:t93b6',
  }
  const FIRST_OVERRIDE_KEYS: Record<'slider' | 'dial' | 'pad' | 'matrix', string> = {
    slider: 'digest:5c942w',
    dial: 'digest:1gfblhl',
    pad: 'digest:2p0wis',
    matrix: 'digest:1yuykr7',
  }

  const at = { x: 0, y: 0 }

  const mods = (): Record<ModMemberKind, NonNullable<Card['modV2']>> => ({
    slider: {
      kind: 'slider', title: 'Voice', accent: '#3568c6',
      state: { steps: 0, stops: [], items: [
        { id: 'slider-0', label: 'WARMTH', v: 62, frame: '' },
        { id: 'slider-1', label: 'FORMALITY', v: 35, frame: '' },
      ] },
      treatOverride: null,
    },
    dial: {
      kind: 'dial', title: 'Pace', accent: '#eca23b',
      state: { steps: 0, stops: [], items: [
        { id: 'dial-0', label: 'DETAIL', v: 40, frame: '' },
        { id: 'dial-1', label: 'HUMOR', v: 20, frame: '' },
        { id: 'dial-2', label: 'PACE', v: 70, frame: '' },
      ] },
      treatOverride: null,
    },
    pad: {
      kind: 'pad', title: 'Position', accent: '#d66be8',
      state: {
        axes: {
          x: { id: 'pad-0', label: 'WARMTH', lo: 'COOL', hi: 'WARM', steps: 0, frame: '' },
          y: { id: 'pad-1', label: 'DEPTH', lo: 'BRIEF', hi: 'THOROUGH', steps: 0, frame: '' },
        },
        v: { x: 62, y: 38 },
      },
      treatOverride: null,
    },
    matrix: {
      kind: 'matrix', title: 'Placement', accent: '#2e2b25',
      state: {
        steps: 3,
        stepNames: ['none', 'lightly', 'strongly'],
        rows: [{ id: 'matrix-0', label: 'WARMTH' }, { id: 'matrix-1', label: 'DETAIL' }],
        cols: [
          { id: 'matrix-2', label: 'INTRO' },
          { id: 'matrix-3', label: 'BODY' },
          { id: 'matrix-4', label: 'CLOSE' },
        ],
        cells: [[2, 0, 1], [0, 1, 0]],
      },
      treatOverride: null,
    },
    switch: {
      kind: 'switch', title: 'Rules', accent: '#1b7550',
      state: { items: [
        { id: 'switch-0', label: 'CITE SOURCES', on: true, frame: 'Cite sources for every claim.' },
        { id: 'switch-1', label: 'JARGON', on: false, frame: '' },
      ] },
      treatOverride: null,
    },
  } as unknown as Record<ModMemberKind, NonNullable<Card['modV2']>>)

  type Edit = Readonly<{
    treatOverride?: string
    factsText?: string
    modV2?: (mod: NonNullable<Card['modV2']>) => NonNullable<Card['modV2']>
  }>

  const fixture = (kind: Kind, compressionPrompt: string | undefined, edit: Edit = {}) => {
    const group: Card = {
      id: 'legacy-group',
      kind: 'group',
      title: 'Launch group',
      position: at,
      blocks: [{ id: 'legacy-group-block', text: '' }],
      ...(compressionPrompt === undefined ? {} : { compressionPrompt }),
    }
    const facts: Card = {
      id: 'legacy-facts',
      kind: 'note',
      title: 'Launch facts',
      position: at,
      groupId: 'legacy-group',
      blocks: [{ id: 'legacy-facts-block', text: edit.factsText ?? 'Desktop passes at 99.4%.' }],
    }
    let member: Card
    if (kind === 'note') {
      member = {
        id: 'legacy-member',
        kind: 'note',
        title: 'Safari risk',
        position: at,
        groupId: 'legacy-group',
        blocks: [{ id: 'legacy-member-block', text: 'Three P1 retry bugs remain.' }],
      }
    } else {
      const base = { ...mods()[kind], treatOverride: edit.treatOverride ?? null } as NonNullable<Card['modV2']>
      member = {
        id: 'legacy-member',
        kind: 'mod',
        position: at,
        groupId: 'legacy-group',
        blocks: [{ id: 'legacy-member-block', text: '' }],
        modV2: edit.modV2 ? edit.modV2(base) : base,
      }
    }
    const board: SavedBoard = {
      version: 1,
      cards: [group, facts, member],
      connections: [{
        id: 'legacy-wire',
        from: { cardId: 'legacy-facts' },
        to: { cardId: 'legacy-member' },
        strength: 'strong',
        polarity: 'helps',
        role: 'feeds',
      }],
      outputs: [],
      runs: [],
      updatedAt: '',
      aiSettings: { model: MODEL, models: [MODEL], reasoningEffort: 'high', provider: 'openrouter', systemPrompt: 'Be exact.' },
    }
    return { board, group, members: [facts, member] }
  }

  const compatibleKeys = (input: ReturnType<typeof fixture>) =>
    [...groupDigestCompatibleCacheKeys(input.board, input.group, input.members, MODEL)]

  const storedUnder = (digestKey: string): Output => ({
    id: 'legacy-output',
    resultCardId: 'legacy-group',
    chosenVersionId: 'legacy-digest',
    versions: [{
      id: 'legacy-digest',
      number: 1,
      text: 'Stored digest.',
      digestKey,
      fromRunId: 'legacy-run',
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
  })

  const currentUnder = (digestKey: string, input: ReturnType<typeof fixture>) =>
    isDigestCurrent(
      storedUnder(digestKey),
      groupDigestCompatibleCacheKeys(input.board, input.group, input.members, MODEL),
      [],
    )

  it('keeps all 12 unchanged Groups current under their exact first keys', () => {
    for (const kind of KINDS) {
      for (const [label, prompt] of PROMPTS) {
        const name = `${kind}:${label}` as const
        const input = fixture(kind, prompt)
        const keys = compatibleKeys(input)
        expect(keys[0], name).toBe(groupDigestCacheKey(input.board, input.group, input.members, MODEL))
        expect(keys, name).toContain(FIRST_KEYS[name])
        expect(new Set(keys).size, name).toBe(keys.length)
        expect(currentUnder(FIRST_KEYS[name], input), name).toBe(true)
      }
    }
  })

  it('only offers older treatment wording for automatic Slider, Dial, Pad and Matrix treatments', () => {
    const noteKeys = compatibleKeys(fixture('note', undefined))
    const switchKeys = compatibleKeys(fixture('switch', undefined))
    const sliderKeys = compatibleKeys(fixture('slider', undefined))
    expect(sliderKeys.length).toBeGreaterThan(noteKeys.length)
    expect(switchKeys).toHaveLength(noteKeys.length)
  })

  it('keeps a custom Mod treatment exact and never matches the automatic key', () => {
    for (const kind of ['slider', 'dial', 'pad', 'matrix'] as const) {
      const custom = fixture(kind, undefined, { treatOverride: CUSTOM_TREATMENT })
      expect(currentUnder(FIRST_OVERRIDE_KEYS[kind], custom), `${kind} custom`).toBe(true)
      expect(compatibleKeys(custom), `${kind} custom`).not.toContain(FIRST_KEYS[`${kind}:default`])
      expect(currentUnder(FIRST_KEYS[`${kind}:default`], custom), `${kind} custom`).toBe(false)
      expect(currentUnder(FIRST_OVERRIDE_KEYS[kind], fixture(kind, undefined)), `${kind} automatic`).toBe(false)
      const spelledOut = fixture(kind, undefined, { treatOverride: 'Each value applies only where it is named.' })
      expect(currentUnder(FIRST_KEYS[`${kind}:default`], spelledOut), `${kind} spelled out`).toBe(false)
    }
  })

  it('turns stale when member content or a Mod value changes', () => {
    const edits: Array<[string, Edit]> = [
      ['member text', { factsText: 'Desktop passes at 98%.' }],
      ['Mod title', { modV2: (mod) => ({ ...mod, title: `${mod.title} edited` }) as NonNullable<Card['modV2']> }],
      ['Mod value', {
        modV2: (mod) => {
          const copy = JSON.parse(JSON.stringify(mod)) as { state: Record<string, unknown> } & NonNullable<Card['modV2']>
          const state = copy.state as Record<string, unknown>
          if (Array.isArray(state.items)) (state.items as Array<{ v: number }>)[0]!.v += 7
          else if (state.v && typeof state.v === 'object') (state.v as { x: number }).x += 7
          else if (Array.isArray(state.cells)) (state.cells as number[][])[1]![0] = 2
          return copy
        },
      }],
    ]
    for (const kind of ['slider', 'dial', 'pad', 'matrix'] as const) {
      for (const [label, prompt] of PROMPTS) {
        const name = `${kind}:${label}` as const
        expect(currentUnder(FIRST_KEYS[name], fixture(kind, prompt)), name).toBe(true)
        for (const [change, edit] of edits) {
          expect(currentUnder(FIRST_KEYS[name], fixture(kind, prompt, edit)), `${name}: ${change}`).toBe(false)
        }
        expect(currentUnder(FIRST_KEYS[name], fixture(kind, `${CUSTOM_PROMPT} Also dates.`)), `${name}: prompt`).toBe(false)
      }
    }
  })
})

describe('settleInterruptedGroupDigestRuns', () => {
  const runningCompaction = (overrides: Partial<RunRecord> = {}): RunRecord => ({
    id: 'run-compact',
    startedAt: '2026-09-01T00:00:00.000Z',
    askAiCardId: 'group-1',
    model: 'default/model',
    usedCardIds: ['note-a', 'note-b'],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: '',
    status: 'running',
    producedVersionId: 'ver-1',
    kind: 'groupDigest',
    ...overrides,
  })

  const unfinishedOutput = (): Output => ({
    id: 'out-1',
    resultCardId: 'group-1',
    chosenVersionId: 'ver-1',
    versions: [{
      id: 'ver-1',
      number: 1,
      text: '',
      createdAt: '2026-09-01T00:00:00.000Z',
      fromRunId: 'run-compact',
    }],
  })

  const members = [note('note-a', 'Be plain.'), note('note-b', 'Avoid hype.')]
  const boardWithRuns = (runs: RunRecord[], outputs: Output[] = [unfinishedOutput()]): SavedBoard => ({
    ...board(members, outputs),
    runs,
  })

  it('settles a Group compression left running by a restart', () => {
    const saved = boardWithRuns([runningCompaction()])
    const settledAt = '2026-09-02T00:00:00.000Z'

    const settled = settleInterruptedGroupDigestRuns(saved, new Set(), settledAt)

    expect(settled.runs[0]).toMatchObject({ id: 'run-compact', status: 'failed', finishedAt: settledAt })
    expect(settled.runs[0]!.errorMessage).toBeTruthy()
    expect(settled.outputs[0]!.versions[0]).toMatchObject({ provisional: true, provisionalReason: 'failed' })
    expect(groupDigestFreshness(settled, group())).toBe('stale')
    expect(saved.runs[0]!.status).toBe('running')
  })

  it('leaves a Group compression that is still running in this process alone', () => {
    const saved = boardWithRuns([runningCompaction()])

    expect(settleInterruptedGroupDigestRuns(saved, new Set(['run-compact']))).toBe(saved)
  })

  it('leaves settled runs and other kinds of run untouched', () => {
    const done = boardWithRuns([runningCompaction({ status: 'done' })])
    expect(settleInterruptedGroupDigestRuns(done)).toBe(done)

    const ask = boardWithRuns([runningCompaction({ kind: 'ask' })])
    expect(settleInterruptedGroupDigestRuns(ask)).toBe(ask)
  })
})

describe('groupDigestFreshness and withoutUnsettledGroupDigests', () => {
  const ask: Card = { id: 'ask', kind: 'askAi', blocks: [{ id: 'blk-ask-root', text: '' }], position: { x: 0, y: 0 } }
  const compactedWire: Connection = {
    id: 'conn-group-ask',
    from: { cardId: 'group-1' },
    to: { cardId: 'ask' },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
    meta: { groupMode: 'compress' },
  }

  function boardWith(members: Card[], output: Output, extra: Partial<SavedBoard> = {}): SavedBoard {
    return { ...board([ask, ...members], [output], [compactedWire]), ...extra }
  }

  function keyFor(members: Card[]): string {
    return groupDigestCacheKey(board([ask, ...members]), group(), members, '')
  }

  const members = [note('note-a', 'Be plain.'), note('note-b', 'Avoid hype.')]

  it('reads current, stale (member left or changed), provisional, unfinished and empty', () => {
    const current = boardWith(members, outputWith(keyFor(members)))
    expect(groupDigestFreshness(current, group())).toBe('current')
    expect(isGroupDigestCurrent(current, group())).toBe(true)

    const left = boardWith([members[0]!, { ...members[1]!, groupId: undefined }], outputWith(keyFor(members)))
    expect(groupDigestFreshness(left, group())).toBe('stale')

    const edited = boardWith([members[0]!, note('note-b', 'Edited.')], outputWith(keyFor(members)))
    expect(groupDigestFreshness(edited, group())).toBe('stale')

    const provisional = outputWith(keyFor(members))
    provisional.versions[0]!.provisional = true
    expect(groupDigestFreshness(boardWith(members, provisional), group())).toBe('stale')

    const unfinished = boardWith(members, outputWith(keyFor(members)), {
      runs: [{
        id: 'run-1', startedAt: '', askAiCardId: 'group-1', model: '', usedCardIds: [], usedConnectionIds: [],
        modIds: [], appliedMods: [], compiledInstruction: '', status: 'running',
      }],
    })
    expect(groupDigestFreshness(unfinished, group())).toBe('stale')

    const emptied = boardWith(members.map((member) => ({ ...member, groupId: undefined })), outputWith(keyFor(members)))
    expect(groupDigestFreshness(emptied, group())).toBe('empty')
    expect(isGroupDigestCurrent(emptied, group())).toBe(false)
  })

  it('withdraws only unsettled digests read through a Compacted wire', () => {
    const current = boardWith(members, outputWith(keyFor(members)))
    expect(withoutUnsettledGroupDigests(current)).toBe(current)

    const stale = boardWith(members, outputWith('digest:older-request'))
    expect(withoutUnsettledGroupDigests(stale).outputs).toEqual([])
    expect(stale.outputs).toHaveLength(1)

    const emptied = boardWith(members.map((member) => ({ ...member, groupId: undefined })), outputWith(keyFor(members)))
    expect(withoutUnsettledGroupDigests(emptied).outputs).toEqual([])

    const full = { ...stale, connections: [{ ...compactedWire, meta: { groupMode: 'full' as const } }] }
    expect(withoutUnsettledGroupDigests(full)).toBe(full)
  })

  it('reads relationship labels from the members alone, without the rest of the Board', () => {
    const pair = [note('note-a', 'Keep it short.'), askAi('Write copy.')]
    const wire: Connection = {
      id: 'conn-note-ask',
      from: { cardId: 'note-a' },
      to: { cardId: 'ask-1' },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    }
    const outside: Connection = { ...wire, id: 'conn-outside', from: { cardId: 'note-a' }, to: { cardId: 'ask' } }
    expect(groupRelationshipText({ connections: [outside, wire] }, group(), pair)).toBe(
      '- Keep it short supports Write copy as primary context.',
    )
  })
})
