import { describe, expect, it, vi } from 'vitest'
import { createSeedMod, snapshotModValues } from '../mods'
import { rewriteMarkdownProse, unescapeMarkdownPunctuation } from '../shared/markdown'
import type { Card, Output, RunRecord } from './types'
import {
  copyBoardSelection,
  createBoardSearchIndex,
  queryBoardSearchIndex,
  serializeBoardSelection,
  type SemanticBoard,
} from './boardSemantics'

vi.mock('../shared/markdown', { spy: true })

it('opens on a single page without indexing hidden Card bodies until the first text query', () => {
  const hidden = card('hidden', 'Other', 'another page', 1)
  const read = vi.fn(() => 'another page')
  Object.defineProperty(hidden.blocks[0], 'text', { get: read })
  const index = createBoardSearchIndex({
    cards: [card('a', 'First', 'start here', 0), hidden], connections: [], outputs: [], runs: [],
  })
  const initial = queryBoardSearchIndex(index, '  ')
  expect(initial.count).toBe(2)
  expect(initial.results(0, 1)).toEqual([{ cardId: 'a', label: 'First', excerpt: 'start here' }])
  expect(read).not.toHaveBeenCalled()
  expect(queryBoardSearchIndex(index, 'another').count).toBe(1)
  expect(read).toHaveBeenCalled()
  read.mockClear()
  expect(queryBoardSearchIndex(index, 'page').count).toBe(1)
  expect(read).not.toHaveBeenCalled()
})

it('formats only the requested search page in Board order and retains the full match count', () => {
  const index = createBoardSearchIndex({
    cards: [card('a', 'First', 'text A', 0), card('b', 'Next', 'text B', 1), card('c', 'Last', 'text C', 2)],
    connections: [], outputs: [], runs: [],
  })
  const hidden = vi.fn(() => 'text A')
  Object.defineProperty(index.entries[0], 'visibleBody', { get: hidden })
  const matches = queryBoardSearchIndex(index, 'text')
  expect(matches.count).toBe(3)
  expect(matches.results(1, 2)).toEqual([{ cardId: 'b', label: 'Next', excerpt: 'text B' }])
  expect(matches.results(3, 4)).toEqual([])
  expect(hidden).not.toHaveBeenCalled()
  expect(matches.results(0, 1)[0].excerpt).toBe('text A')
  expect(hidden).toHaveBeenCalledOnce()
})

it('reuses a search projection across queries without folding case in the displayed excerpt', () => {
  const body = 'Start    Here\n' + 'a '.repeat(40) + 'CAFÉ\n\t Finish'
  const index = createBoardSearchIndex({
    cards: [card('note', 'My title', body, 0)], connections: [], outputs: [], runs: [],
  })
  expect(queryBoardSearchIndex(index, 'café   TITLE').results()).toEqual([
    { cardId: 'note', label: 'My title', excerpt: '…' + 'a '.repeat(24) + 'CAFÉ Finish' },
  ])
  expect(queryBoardSearchIndex(index, 'missing').results()).toEqual([])
  expect(queryBoardSearchIndex(index, '  ').results()[0].excerpt).toBe('Start Here ' + 'a '.repeat(40) + 'CAFÉ Finish')
})

it('finds a Note by the text that it shows and by its saved text', () => {
  const body = 'a '.repeat(40) + String.raw`Snake\_case \==b== C:\new\_folder \&amp;`
  const index = createBoardSearchIndex({
    cards: [card('note', 'My title', body, 0)], connections: [], outputs: [], runs: [],
  })
  for (const shown of ['snake_case', '==b==', String.raw`c:\new_folder`, '&amp;', String.raw`snake\_case`]) {
    expect(queryBoardSearchIndex(index, shown).count).toBe(1)
  }
  const shownExcerpt = String.raw`Snake_case ==b== C:\new_folder &amp;`
  expect(queryBoardSearchIndex(index, 'snake_case').results()[0].excerpt).toBe('…' + 'a '.repeat(24) + shownExcerpt)
  expect(queryBoardSearchIndex(index, 'snake').results()[0].excerpt).toBe('…' + 'a '.repeat(24) + shownExcerpt)
  expect(queryBoardSearchIndex(index, '').results()[0].excerpt).toBe('a '.repeat(40) + shownExcerpt)
  expect(queryBoardSearchIndex(index, String.raw`snake\_case`).results()[0].excerpt)
    .toBe('…' + 'a '.repeat(24) + String.raw`Snake\_case \==b== C:\new\_folder \&amp;`)
})

it('finds the text between tildes, which a Note does not show as code', () => {
  const index = createBoardSearchIndex({
    cards: [card('note', 'Text', '~~~\na\\_b\n~~~', 0)], connections: [], outputs: [], runs: [],
  })
  expect(queryBoardSearchIndex(index, 'a_b').results()[0].excerpt).toBe('~~~ a_b ~~~')
  expect(queryBoardSearchIndex(index, String.raw`a\_b`).count).toBe(1)
})

it('finds an AI answer by the text that it shows', () => {
  const index = createBoardSearchIndex({
    cards: [{ ...card('result', 'Answer', '', 0), kind: 'result' }],
    connections: [],
    outputs: [{
      id: 'output',
      resultCardId: 'result',
      versions: [{ id: 'version', number: 1, text: String.raw`Use snake\_case`, createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run',
        followUpThread: { messages: [{ id: 'm', role: 'user', text: String.raw`and dot\.ted`, createdAt: '2026-01-01T00:00:00.000Z', status: 'complete' }] } }],
      chosenVersionId: 'version',
    }],
    runs: [],
  })
  expect(queryBoardSearchIndex(index, 'snake_case').results()).toEqual([
    { cardId: 'result', label: 'Answer', excerpt: 'Use snake_case and dot.ted' },
  ])
  expect(queryBoardSearchIndex(index, 'dot.ted').count).toBe(1)
})

it.each([
  ['code between signs', { title: 'Text', text: String.raw`run `+'`a\\_b`' }],
  ['a code block', { title: 'Text', text: '```\na\\_b\n```' }],
  ['a title', { title: String.raw`a\_b`, text: 'Text' }],
  ['a Title Card', { title: '', text: String.raw`a\_b`, kind: 'title' as const }],
  ['a question in an Ask AI Card', { title: '', text: String.raw`a\_b`, kind: 'askAi' as const }],
])('does not take a backslash out of %s', (_name, { title, text, ...kind }) => {
  const index = createBoardSearchIndex({
    cards: [{ ...card('note', title, text, 0), ...kind }], connections: [], outputs: [], runs: [],
  })
  expect(queryBoardSearchIndex(index, 'a_b').count).toBe(0)
  expect(queryBoardSearchIndex(index, String.raw`a\_b`).count).toBe(1)
  expect(queryBoardSearchIndex(index, '').results()[0].excerpt).toBe(text.replace(/\n/g, ' '))
})

it('finds a Conversation by the text that its Card and its messages show', () => {
  const index = createBoardSearchIndex({
    cards: [
      { ...card('conversation', 'Talk', String.raw`about big\_topic`, 0), kind: 'conversation' },
      { ...card('result', 'Answer', '', 1), kind: 'result' },
      { ...card('old', 'Old answer', '', 2), kind: 'result' },
    ],
    connections: [],
    outputs: [{
      id: 'old-output',
      resultCardId: 'old',
      versions: [{
        id: 'old-version', number: 1, text: String.raw`only flat\_text`, createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run',
        transcript: [],
      }],
      chosenVersionId: 'old-version',
    }, {
      id: 'output',
      resultCardId: 'result',
      versions: [{
        id: 'version', number: 1, text: 'Flat', createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run',
        transcript: [{ id: 'turn', speakerKind: 'participant', speakerName: 'Ann', text: String.raw`says first\_turn` }],
      }],
      chosenVersionId: 'version',
    }],
    runs: [],
  })
  expect(queryBoardSearchIndex(index, 'big_topic').results()).toEqual([
    { cardId: 'conversation', label: 'Talk', excerpt: 'about big_topic' },
  ])
  expect(queryBoardSearchIndex(index, 'first_turn').results()).toEqual([
    { cardId: 'result', label: 'Answer', excerpt: 'says first_turn' },
  ])
  expect(queryBoardSearchIndex(index, 'flat_text').results()).toEqual([
    { cardId: 'old', label: 'Old answer', excerpt: 'only flat_text' },
  ])
})

it('shows the text of a Note without backslashes when only its title was found', () => {
  const index = createBoardSearchIndex({
    cards: [card('note', 'My title', String.raw`snake\_case`, 0)], connections: [], outputs: [], runs: [],
  })
  expect(queryBoardSearchIndex(index, 'title').results()[0].excerpt).toBe('snake_case')
})

it('reads the shown text of a Note again only after that Note changed', () => {
  const plain = card('plain', 'Plain', 'text with `code`', 0)
  const escaped = card('escaped', 'Escaped', String.raw`snake\_case`, 1)
  const search = (cards: Card[], query: string) =>
    queryBoardSearchIndex(createBoardSearchIndex({ cards, connections: [], outputs: [], runs: [] }), query).count
  vi.mocked(rewriteMarkdownProse).mockClear()
  const [{ normalizedText }] = createBoardSearchIndex({ cards: [plain], connections: [], outputs: [], runs: [] }).entries
  expect(normalizedText.split('code')).toHaveLength(2)
  vi.mocked(unescapeMarkdownPunctuation).mockClear()
  expect(search([plain, escaped], 'snake_case')).toBe(1)
  expect(search([{ ...plain, position: { x: 5, y: 5 } }, { ...escaped, position: { x: 5, y: 5 } }], 'snake_case')).toBe(1)
  expect(rewriteMarkdownProse).not.toHaveBeenCalled()
  expect(unescapeMarkdownPunctuation).toHaveBeenCalledOnce()
  escaped.blocks[0].text = String.raw`camel\_case`
  expect(search([plain, escaped], 'snake_case')).toBe(0)
  expect(search([plain, escaped], 'camel_case')).toBe(1)
})

it('keeps a backslash that the user typed', () => {
  const index = createBoardSearchIndex({
    cards: [card('note', 'Paths', String.raw`C:\new and \\\\server\\\_a`, 0)], connections: [], outputs: [], runs: [],
  })
  expect(queryBoardSearchIndex(index, String.raw`c:\new`).count).toBe(1)
  expect(queryBoardSearchIndex(index, String.raw`\\server\_a`).count).toBe(1)
  expect(queryBoardSearchIndex(index, 'c:new').count).toBe(0)
  expect(queryBoardSearchIndex(index, 'server_a').count).toBe(0)
})

const searchBoardContent = (
  board: Parameters<typeof createBoardSearchIndex>[0],
  query: string,
  creator?: Parameters<typeof queryBoardSearchIndex>[2],
) => queryBoardSearchIndex(createBoardSearchIndex(board), query, creator).results()

const LONG_OFFSCREEN_MARKER = 'offscreen-complete-content-' + 'kept '.repeat(80).trim()

function card(id: string, title: string, text: string, x: number): Card {
  return {
    id,
    kind: 'note',
    title,
    blocks: [{ id: `${id}-body`, text }],
    position: { x, y: 0 },
  }
}

const resultCard: Card = {
  id: 'result',
  kind: 'result',
  title: 'Research result',
  blocks: [],
  position: { x: 120_000, y: 0 },
}

const output: Output = {
  id: 'output',
  resultCardId: resultCard.id,
  chosenVersionId: 'v2',
  versions: [
    {
      id: 'v1',
      number: 1,
      text: 'Earlier saved version marker',
      createdAt: '2026-07-19T00:00:00.000Z',
      fromRunId: 'run-1',
    },
    {
      id: 'v2',
      number: 2,
      text: 'Chosen saved version marker',
      createdAt: '2026-07-19T00:01:00.000Z',
      fromRunId: 'run-2',
      transcript: [{ id: 'transcript', speakerKind: 'participant', speakerName: 'Mira', text: 'Transcript-only marker' }],
      followUpThread: {
        messages: [{
          id: 'follow-up',
          role: 'user',
          text: 'Follow-up-only marker',
          createdAt: '2026-07-19T00:02:00.000Z',
          status: 'complete',
        }],
      },
    },
  ],
}

const board: SemanticBoard = {
  cards: [
    card('visible', 'Visible note', 'Visible short text', 0),
    card('offscreen', 'Offscreen note', LONG_OFFSCREEN_MARKER, 90_000),
    resultCard,
  ],
  connections: [
    {
      id: 'connection',
      from: { cardId: 'visible' },
      to: { cardId: 'offscreen' },
      strength: 'strong',
      polarity: 'pushesAgainst',
      role: 'feeds',
      reason: 'Connection-only marker',
    },
  ],
  outputs: [output],
  runs: [
    {
      id: 'run-1',
      startedAt: '2026-07-19T00:00:00.000Z',
      finishedAt: '2026-07-19T00:00:30.000Z',
      askAiCardId: 'visible',
      model: 'test-model',
      usedCardIds: ['offscreen'],
      usedConnectionIds: ['connection'],
      modIds: [],
      appliedMods: [],
      compiledInstruction: 'Run-provenance-only marker',
      status: 'done',
    },
  ],
}

describe('Board semantic content', () => {
  it('searches saved-order graph content, including unmounted long Cards and every saved result version', () => {
    expect(searchBoardContent(board, 'offscreen-complete-content').map((result) => result.cardId)).toEqual([
      'offscreen',
    ])
    expect(searchBoardContent(board, 'Earlier saved version marker').map((result) => result.cardId)).toEqual([
      'result',
    ])
    expect(searchBoardContent(board, 'Transcript-only marker')[0]?.cardId).toBe('result')
    expect(searchBoardContent(board, 'Transcript-only marker')[0]?.excerpt).toBe('Transcript-only marker')
    expect(searchBoardContent(board, 'Run-provenance-only marker')[0]?.cardId).toBe('visible')
    expect(searchBoardContent(board, 'Connection-only marker').map((result) => result.cardId)).toEqual([
      'visible',
      'offscreen',
    ])
  })

  it('filters by durable creator while treating legacy Cards as user work', () => {
    const agent = { kind: 'agent', client: 'codex', sessionId: 'agent-session' } as const
    const user = { kind: 'user', client: 'eido-desktop', sessionId: 'user-session' } as const
    const agentCard = { ...card('agent', 'AI note', 'shared phrase', 0), createdBy: agent, lastModifiedBy: agent }
    const adoptedAgentCard = {
      ...card('adopted-agent', 'Adopted AI note', 'shared phrase', 300),
      createdBy: agent,
      lastModifiedBy: user,
    }
    const userCard = { ...card('user', 'User note', 'shared phrase', 600), createdBy: user, lastModifiedBy: user }
    const legacyCard = card('legacy', 'Legacy note', 'shared phrase', 900)
    const creatorBoard: SemanticBoard = {
      cards: [agentCard, adoptedAgentCard, userCard, legacyCard],
      connections: [],
      outputs: [],
      runs: [],
    }

    expect(searchBoardContent(creatorBoard, 'shared phrase', 'agent').map(result => result.cardId))
      .toEqual(['agent', 'adopted-agent'])
    expect(searchBoardContent(creatorBoard, 'shared phrase', 'user').map(result => result.cardId))
      .toEqual(['user', 'legacy'])
  })

  it('presents the chosen Result text and its visible follow-up thread as the body', () => {
    const plainResultOutput: Output = {
      id: 'plain-output',
      resultCardId: resultCard.id,
      chosenVersionId: 'plain-version',
      versions: [{
        id: 'plain-version',
        number: 1,
        text: 'Plain chosen answer',
        createdAt: '2026-07-19T00:00:00.000Z',
        fromRunId: 'plain-run',
        followUpThread: {
          messages: [{
            id: 'plain-follow-up',
            role: 'assistant',
            text: 'Plain follow-up answer',
            createdAt: '2026-07-19T00:01:00.000Z',
            status: 'complete',
          }],
        },
      }],
    }
    const result = searchBoardContent({
      cards: [resultCard],
      connections: [],
      outputs: [plainResultOutput],
      runs: [],
    }, 'Plain follow-up answer')[0]

    expect(result?.excerpt).toContain('Plain chosen answer')
    expect(result?.excerpt).toContain('Plain follow-up answer')
  })

  it('keeps visible website preview metadata searchable and copyable with its source URL', () => {
    const linkCard: Card = {
      ...card('link', '', 'https://example.studio/', 0),
      linkPreview: {
        url: 'https://example.studio/',
        status: 'ready',
        title: 'Example Studios',
        description: 'Products, tools, games and experiments.',
        siteName: 'example.studio',
      },
    }
    const linkBoard: SemanticBoard = {
      cards: [linkCard],
      connections: [],
      outputs: [],
      runs: [],
    }

    expect(searchBoardContent(linkBoard, 'games and experiments')[0]).toMatchObject({
      cardId: 'link',
      excerpt: 'https://example.studio/',
    })
    expect(serializeBoardSelection(linkBoard, ['link'])).toContain(
      '### Website preview\nExample Studios\nProducts, tools, games and experiments.\nexample.studio',
    )
    expect(serializeBoardSelection(linkBoard, ['link'])).toContain('https://example.studio/')
  })

  it('says which copied version is incomplete', () => {
    const cutOff = { id: 'v3', number: 3, text: 'Half an', createdAt: '', fromRunId: 'run-3', provisional: true, provisionalReason: 'failed' } as const
    const serialized = serializeBoardSelection(
      { ...board, outputs: [{ ...output, versions: [...output.versions, cutOff] }] }, [resultCard.id],
    )
    expect(serialized).toContain('### Version 3 · Incomplete\nHalf an')
    expect(serialized.match(/Incomplete/g)).toHaveLength(1)
  })

  it('serializes the complete selected graph content and routes that exact text to the clipboard writer', async () => {
    const selectedIds = board.cards.map((entry) => entry.id)
    const serialized = serializeBoardSelection(board, selectedIds)

    expect(serialized).toContain(LONG_OFFSCREEN_MARKER)
    expect(serialized).toContain('Earlier saved version marker')
    expect(serialized).toContain('Chosen saved version marker')
    expect(serialized).toContain('Transcript-only marker')
    expect(serialized).toContain('Follow-up-only marker')
    expect(serialized).toContain('Connection-only marker')
    expect(serialized).toContain('Run-provenance-only marker')

    const writeText = vi.fn(async () => true)
    await expect(copyBoardSelection({ board, cardIds: selectedIds, writeText })).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledOnce()
    expect(writeText).toHaveBeenCalledWith(serialized)
  })

  it.each([
    { strength: 'strong', label: 'Strong', other: 'Light' },
    { strength: 'weak', label: 'Light', other: 'Strong' },
  ] as const)('names a $label connection in search and copied selections', ({ strength, label, other }) => {
    const strengthBoard: SemanticBoard = {
      cards: [
        card('launch', 'Launch facts', 'Pricing lands in March', 0),
        card('angle', 'Campaign angle', 'Lead with speed', 300),
      ],
      connections: [{
        id: 'wire',
        from: { cardId: 'launch' },
        to: { cardId: 'angle' },
        strength,
        polarity: 'helps',
        role: 'feeds',
      }],
      outputs: [],
      runs: [],
    }

    expect(searchBoardContent(strengthBoard, label)).toHaveLength(2)
    expect(searchBoardContent(strengthBoard, label).map((result) => result.cardId)).toEqual(['launch', 'angle'])
    expect(searchBoardContent(strengthBoard, other)).toHaveLength(0)
    expect(searchBoardContent(strengthBoard, 'Direct')).toHaveLength(0)
    const serialized = serializeBoardSelection(strengthBoard, ['launch', 'angle'])
    expect(serialized).toContain(`## Connections\n- Launch facts · to · Campaign angle · Helps · ${label}`)
    expect(serialized).not.toContain('Direct')
  })

  it('labels a Group compaction prompt and copies the authored prompt exactly', () => {
    const prompt = '  Compress these into three bullets.\n\nKeep every number.'
    const group: Card = {
      id: 'group',
      kind: 'group',
      title: 'Launch research',
      blocks: [],
      position: { x: 0, y: 0 },
      compressionPrompt: prompt,
    }
    const serialized = serializeBoardSelection({ cards: [group], connections: [], outputs: [], runs: [] }, ['group'])

    expect(serialized).toContain(`\n\nCompaction prompt:\n${prompt}`)
    expect(serialized).not.toContain('Compress prompt:')
  })

  it('searches and summarizes v2 Mod guidance from durable Run provenance', () => {
    const mod = createSeedMod('switch', { createId: (_, ordinal) => `switch-${ordinal}` })
    const run: RunRecord = {
      id: 'run-v2-mod',
      startedAt: '2026-07-19T00:00:00.000Z',
      finishedAt: '2026-07-19T00:00:30.000Z',
      askAiCardId: 'visible',
      model: 'test-model',
      usedCardIds: ['mod-v2'],
      usedConnectionIds: ['connection-v2'],
      modIds: ['mod-v2'],
      appliedMods: [{
        modVersion: 2,
        modCardId: 'mod-v2',
        controlValues: snapshotModValues(mod),
        appliedInstructions: [
          'Only statements switched on apply. Off means left out on purpose, do not infer it.',
          'jargon is off, says nothing.',
        ],
      }],
      compiledInstruction: '',
      status: 'done',
    }
    const provenanceBoard: SemanticBoard = { ...board, runs: [run] }

    expect(searchBoardContent(provenanceBoard, 'jargon is off')[0]?.cardId).toBe('visible')
    expect(serializeBoardSelection(provenanceBoard, ['visible'])).toContain(
      'Guidance applied:\nOnly statements switched on apply. Off means left out on purpose, do not infer it.\njargon is off, says nothing.',
    )
  })
})
