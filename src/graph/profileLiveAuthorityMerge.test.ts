import { describe, expect, it } from 'vitest'
import type { RendererProfileProjection } from '../../electron/profileBridgeContract'
import {
  GUI_PROFILE_PROJECTION_VERSION,
  type GuiUserModTemplate,
} from '../persistence/profileGuiProjection'
import { createSeedMod } from '../mods'
import type { Card, Connection, IntentLogEvent, SavedBoard, IdeaSummary } from './types'
import { mergeLiveProfileAuthority } from './profileLiveAuthorityMerge'

const board: SavedBoard = {
  version: 1,
  cards: [],
  connections: [],
  outputs: [],
  runs: [],
  updatedAt: '2026-07-22T00:00:00.000Z',
}

describe('live Profile authority merge', () => {
  it('keeps a semantic renderer reorder while appending an Agent-only identity', () => {
    const a = idea('a')
    const b = idea('b')
    const c = idea('c')
    const state = (ideas: readonly IdeaSummary[]) => ({
      projection: projection(ideas),
      boards: Object.fromEntries(ideas.map((candidate) => [candidate.id, board])),
    })

    const merged = mergeLiveProfileAuthority(
      state([a, b]),
      state([b, a]),
      state([a, b, c]),
    )

    expect(merged.projection.ideas.map((candidate) => candidate.id)).toEqual(['b', 'a', 'c'])
  })

  it('keeps the authoritative Intent prefix ahead of held GUI events', () => {
    const onlyIdea = idea('a')
    const guiEvent = intentEvent('gui-event', 'user', '2026-07-22T00:00:01.000Z', 1)
    const agentEvent = intentEvent('agent-event', 'agent', '2026-07-22T00:00:02.000Z', 1)
    const state = (intentLog: readonly IntentLogEvent[]) => ({
      projection: projection([onlyIdea]),
      boards: {
        a: { ...board, intentLog: [...intentLog] },
      },
    })

    const merged = mergeLiveProfileAuthority(
      state([]),
      state([guiEvent]),
      state([agentEvent]),
    )

    expect(merged.boards.a?.intentLog).toEqual([
      agentEvent,
      {
        ...guiEvent,
        at: agentEvent.at,
        seq: 2,
      },
    ])
  })

  it('keeps held Idea and Board content without rewinding authoritative timestamps', () => {
    const baseIdea = idea('a')
    const heldIdea = {
      ...baseIdea,
      name: 'Held rename',
      createdAt: '2026-07-21T23:59:00.000Z',
      updatedAt: '2026-07-22T00:00:01.000Z',
      lastOpenedAt: '2026-07-22T00:00:01.000Z',
    }
    const authoritativeIdea = {
      ...baseIdea,
      updatedAt: '2026-07-22T00:00:02.000Z',
      lastOpenedAt: '2026-07-22T00:00:03.000Z',
    }
    const heldBoard = {
      ...board,
      cards: [{
        id: 'card-held',
        kind: 'note' as const,
        position: { x: 0, y: 0 },
        blocks: [{ id: 'block-held', kind: 'line' as const, text: 'Held content' }],
      }],
      updatedAt: '2026-07-22T00:00:01.000Z',
    }
    const authoritativeBoard = {
      ...board,
      cards: [{
        id: 'card-agent',
        kind: 'note' as const,
        position: { x: 100, y: 0 },
        blocks: [{ id: 'block-agent', kind: 'line' as const, text: 'Agent content' }],
      }],
      updatedAt: '2026-07-22T00:00:02.000Z',
    }
    const state = (candidateIdea: IdeaSummary, candidateBoard: SavedBoard) => ({
      projection: projection([candidateIdea]),
      boards: { a: candidateBoard },
    })

    const merged = mergeLiveProfileAuthority(
      state(baseIdea, board),
      state(heldIdea, heldBoard),
      state(authoritativeIdea, authoritativeBoard),
    )

    expect(merged.projection.ideas[0]).toEqual({
      ...heldIdea,
      createdAt: baseIdea.createdAt,
      updatedAt: authoritativeIdea.updatedAt,
      lastOpenedAt: authoritativeIdea.lastOpenedAt,
    })
    expect(merged.boards.a?.cards.map((card) => card.id)).toEqual(['card-held', 'card-agent'])
    expect(merged.boards.a?.updatedAt).toBe(authoritativeBoard.updatedAt)
  })

  it('keeps an acknowledged native Mod template and a non-conflicting held GUI edit', () => {
    const baseTemplate = userModTemplate('mod-user-held', 'Base title')
    const heldTemplate = userModTemplate('mod-user-held', 'Held GUI title')
    const nativeTemplate = userModTemplate('mod-agent-native', 'Agent title')

    const merged = mergeLiveProfileAuthority(
      stateWithTemplates([baseTemplate]),
      stateWithTemplates([heldTemplate]),
      stateWithTemplates([baseTemplate, nativeTemplate]),
    )

    expect(merged.projection.userModTemplates).toEqual([
      heldTemplate,
      nativeTemplate,
    ])
  })

  it.each([
    {
      name: 'held deletion',
      base: [true, true],
      held: [true, false],
      authoritative: [true, true],
    },
    {
      name: 'authoritative deletion',
      base: [true, true],
      held: [true, true],
      authoritative: [true, false],
    },
    {
      name: 'matching deletion',
      base: [true, true],
      held: [true, false],
      authoritative: [true, false],
    },
  ])('preserves $name by template identity', ({ base, held, authoritative }) => {
    const templates = {
      a: userModTemplate('mod-a', 'A'),
      b: userModTemplate('mod-b', 'B'),
    }
    const select = (presence: readonly boolean[]) => (
      [templates.a, templates.b].filter((_template, index) => presence[index])
    )

    const merged = mergeLiveProfileAuthority(
      stateWithTemplates(select(base)),
      stateWithTemplates(select(held)),
      stateWithTemplates(select(authoritative)),
    )

    expect(merged.projection.userModTemplates).toEqual([templates.a])
  })

  it('fails closed when held and authoritative writers diverge on one template', () => {
    const baseTemplate = userModTemplate('mod-shared', 'Base title')

    expect(() => mergeLiveProfileAuthority(
      stateWithTemplates([baseTemplate]),
      stateWithTemplates([userModTemplate('mod-shared', 'Held title')]),
      stateWithTemplates([userModTemplate('mod-shared', 'Authoritative title')]),
    )).toThrow('Live Profile Mod template mod-shared changed concurrently')
  })

  it('validates duplicate template IDs before catalog equality shortcuts', () => {
    const duplicate = userModTemplate('mod-duplicate', 'Duplicate')
    const ambiguousCatalog = [duplicate, duplicate]

    expect(() => mergeLiveProfileAuthority(
      stateWithTemplates(ambiguousCatalog),
      stateWithTemplates(ambiguousCatalog),
      stateWithTemplates(ambiguousCatalog),
    )).toThrow('Live Profile Mod template catalog is ambiguous')
  })

  it('drops a base-only template and orders authoritative additions before held additions', () => {
    const removed = userModTemplate('mod-removed', 'Removed')
    const held = userModTemplate('mod-held', 'Held')
    const authoritative = userModTemplate('mod-authoritative', 'Authoritative')

    const merged = mergeLiveProfileAuthority(
      stateWithTemplates([removed]),
      stateWithTemplates([held]),
      stateWithTemplates([authoritative]),
    )

    expect(merged.projection.userModTemplates).toEqual([authoritative, held])
  })

  it('preserves first authoritative Intent event and optional arrays when SQLite omitted empty arrays', () => {
    const hydratedBaseBoard: SavedBoard = {
      version: 1,
      updatedAt: '2026-07-22T00:00:00.000Z',
      cards: [{
        id: 'card-a',
        kind: 'note',
        position: { x: 0, y: 0 },
        blocks: [{ id: 'block-a', text: 'Initial' }],
      }],
      connections: [],
      outputs: [],
      runs: [],
    }
    const heldRendererBoard: SavedBoard = {
      ...hydratedBaseBoard,
      intentLog: [],
      highlights: [],
      highlightTags: [],
      compactionSummaries: [],
    }
    const agentCreatedEvent: IntentLogEvent = {
      id: 'evt-agent-first-card',
      at: '2026-07-22T00:00:05.000Z',
      actorId: 'agent:cli',
      seq: 1,
      type: 'card.created',
      cardId: 'card-agent-1',
      data: {
        card: {
          id: 'card-agent-1',
          kind: 'note',
          position: { x: 100, y: 100 },
          blocks: [{ id: 'block-agent-1', text: 'Agent card' }],
        },
      },
    }
    const authoritativeBoard: SavedBoard = {
      ...hydratedBaseBoard,
      updatedAt: '2026-07-22T00:00:05.000Z',
      cards: [
        ...hydratedBaseBoard.cards,
        {
          id: 'card-agent-1',
          kind: 'note',
          position: { x: 100, y: 100 },
          blocks: [{ id: 'block-agent-1', text: 'Agent card' }],
        },
      ],
      intentLog: [agentCreatedEvent],
    }

    const merged = mergeLiveProfileAuthority(
      { projection: projection([idea('a')]), boards: { a: hydratedBaseBoard } },
      { projection: projection([idea('a')]), boards: { a: heldRendererBoard } },
      { projection: projection([idea('a')]), boards: { a: authoritativeBoard } },
    )

    expect(merged.boards.a!.intentLog).toEqual([agentCreatedEvent])
    expect(merged.boards.a!.cards.map((card) => card.id)).toEqual(['card-a', 'card-agent-1'])

    const userEvent = intentEvent('evt-user-held', 'eido-desktop-gui', '2026-07-22T00:00:04.000Z', 1)
    const heldWithUserEvent: SavedBoard = {
      ...heldRendererBoard,
      intentLog: [userEvent],
    }
    const mergedBoth = mergeLiveProfileAuthority(
      { projection: projection([idea('a')]), boards: { a: hydratedBaseBoard } },
      { projection: projection([idea('a')]), boards: { a: heldWithUserEvent } },
      { projection: projection([idea('a')]), boards: { a: authoritativeBoard } },
    )
    expect(mergedBoth.boards.a!.intentLog?.map((event) => event.id)).toEqual([
      'evt-agent-first-card',
      'evt-user-held',
    ])
    expect(mergedBoth.boards.a!.intentLog?.map((event) => event.seq)).toEqual([1, 2])

    const baseNestedBoard: SavedBoard = {
      ...hydratedBaseBoard,
      settings: { schemaVersion: 1, settings: { nested: { keep: true } } },
    }
    const heldNestedBoard: SavedBoard = {
      ...hydratedBaseBoard,
      settings: { schemaVersion: 1, settings: { nested: { keep: true, highlights: [] } } },
    }
    const authoritativeNestedBoard: SavedBoard = {
      ...hydratedBaseBoard,
      settings: { schemaVersion: 1, settings: { nested: { keep: true, highlights: 'custom' } } },
    }
    const mergedNested = mergeLiveProfileAuthority(
      { projection: projection([idea('a')]), boards: { a: baseNestedBoard } },
      { projection: projection([idea('a')]), boards: { a: heldNestedBoard } },
      { projection: projection([idea('a')]), boards: { a: authoritativeNestedBoard } },
    )
    const nestedSettings = (mergedNested.boards.a!.settings?.settings as Record<string, unknown>)
      ?.nested as Record<string, unknown>
    expect(nestedSettings.highlights).toEqual([])
  })

  it('drops what the renderer linked to Cards and Groups that an Agent deleted', () => {
    const card = (id: string, kind: Card['kind'], groupId?: string): Card => ({
      id, kind, blocks: [], position: { x: 0, y: 0 }, ...(groupId ? { groupId } : {}),
    })
    const connection = (id: string, from: string, to: string): Connection => ({
      id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds',
    })
    const highlight = (id: string, cardId: string, tagId = 'tag') => ({
      id, cardId, tagId, text: id, occurrence: 0, createdAt: board.updatedAt,
    })
    const output = (id: string, resultCardId: string) => ({ id, resultCardId, versions: [] })
    const highlightTags = [{ id: 'tag', name: 'Tag', color: 'yellow' as const, createdAt: board.updatedAt }]
    const kept = card('kept', 'note')
    const keptResult = card('kept-result', 'result')
    const gone = [card('gone', 'note'), card('gone-result', 'result'), card('gone-group', 'group')]
    const state = (candidate: SavedBoard) => ({ projection: projection([idea('a')]), boards: { a: candidate } })

    const merged = mergeLiveProfileAuthority(
      state({ ...board, highlightTags, cards: [kept, keptResult, ...gone] }),
      state({
        ...board,
        highlightTags,
        cards: [card('kept', 'note', 'gone-group'), keptResult, ...gone],
        connections: [connection('kept-link', 'kept', 'kept-result'), connection('from', 'gone', 'kept'), connection('to', 'kept', 'gone')],
        outputs: [output('kept-output', 'kept-result'), output('gone-output', 'gone-result')],
        highlights: [highlight('kept-highlight', 'kept'), highlight('gone-highlight', 'gone'), highlight('untagged', 'kept', 'gone-tag')],
      }),
      state({ ...board, highlightTags, cards: [kept, keptResult] }),
    ).boards.a!

    expect(merged.cards).toEqual([kept, keptResult])
    expect(merged.connections.map(({ id }) => id)).toEqual(['kept-link'])
    expect(merged.outputs.map(({ id }) => id)).toEqual(['kept-output'])
    expect(merged.highlights?.map(({ id }) => id)).toEqual(['kept-highlight'])
  })

  it.each([
    ['keeps the Version that an Agent chose when the renderer removed another one', ['one', 'two'], 'one', 'one'],
    ['chooses the last Version when the renderer removed the one that an Agent chose', ['one', 'two'], 'removed', 'two'],
    ['chooses no Version when the renderer removed the only one', [], 'removed', undefined],
  ])('%s', (_name, left, agentChoice, chosenVersionId) => {
    const version = (id: string, number: number) => ({ id, number, text: id, fromRunId: id, createdAt: board.updatedAt })
    const state = (versionIds: readonly string[], chosen: string | undefined) => ({
      projection: projection([idea('a')]),
      boards: {
        a: {
          ...board,
          cards: [{ id: 'result', kind: 'result' as const, blocks: [], position: { x: 0, y: 0 } }],
          outputs: [{
            id: 'output',
            resultCardId: 'result',
            versions: versionIds.map(version),
            ...(chosen === undefined ? {} : { chosenVersionId: chosen }),
          }],
        },
      },
    })

    const merged = mergeLiveProfileAuthority(
      state([...left, 'removed'], left[1]),
      state(left, left[1]),
      state([...left, 'removed'], agentChoice),
    )

    expect(merged.boards.a!.outputs).toEqual(state(left, chosenVersionId).boards.a.outputs)
  })

  it.each([
    ['the Version that was chosen before a failed run', 'whole', ['first', 'whole', 'later'], 'first', 'first'],
    ['the newest whole Version, not a cut-off one', 'cut-off', ['first', 'whole', 'later'], undefined, 'whole'],
    ['the newest cut-off Version when none is whole', 'cut-off', ['later'], undefined, 'later'],
  ] as const)('goes back to %s when an Agent chose the Version of that run', (_name, later, left, held, expected) => {
    const version = (id: string, number: number) => ({
      id, number, text: id, fromRunId: id, createdAt: board.updatedAt,
      ...(id === 'later' && later === 'cut-off' ? { provisional: true, provisionalReason: 'failed' as const } : {}),
    })
    const state = (versionIds: readonly string[], chosenVersionId: string | undefined) => ({
      projection: projection([idea('a')]),
      boards: {
        a: {
          ...board,
          cards: [{ id: 'result', kind: 'result' as const, blocks: [], position: { x: 0, y: 0 } }],
          outputs: [{
            id: 'output', resultCardId: 'result', versions: versionIds.map(version),
            ...(chosenVersionId === undefined ? {} : { chosenVersionId }),
          }],
        },
      },
    })

    const merged = mergeLiveProfileAuthority(
      state([...left, 'failed'], held),
      state(left, held),
      state([...left, 'failed'], 'failed'),
    )

    expect(merged.boards.a!.outputs[0].chosenVersionId).toBe(expected)

    const mirrored = mergeLiveProfileAuthority(
      state([...left, 'failed'], held),
      state([...left, 'failed'], 'failed'),
      state(left, held),
    )
    expect(mirrored.boards.a!.outputs[0].chosenVersionId).toBe(expected)
  })
})

function idea(id: string): IdeaSummary {
  return {
    id,
    name: id,
    createdAt: '2026-07-22T00:00:00.000Z',
    updatedAt: '2026-07-22T00:00:00.000Z',
    lastOpenedAt: '2026-07-22T00:00:00.000Z',
  }
}

function projection(
  ideas: readonly IdeaSummary[],
  userModTemplates: readonly GuiUserModTemplate[] = [],
): RendererProfileProjection {
  return {
    projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
    activeIdeaId: 'a',
    ideas,
    boardReplacements: {},
    userModTemplates,
    newModOrigins: {},
  }
}

function userModTemplate(templateId: string, title: string): GuiUserModTemplate {
  return {
    templateId,
    mod: createSeedMod('slider', {
      title,
      createId: (role, ordinal) => `${templateId}-${role}-${ordinal}`,
    }),
  }
}

function stateWithTemplates(userModTemplates: readonly GuiUserModTemplate[]) {
  return {
    projection: projection([idea('a')], userModTemplates),
    boards: { a: board },
  }
}

function intentEvent(id: string, actorId: string, at: string, seq: number): IntentLogEvent {
  return {
    id,
    at,
    actorId,
    seq,
    type: 'card.moved',
    cardId: 'card-a',
    data: {
      moves: [{
        cardId: 'card-a',
        from: { x: 0, y: 0 },
        to: { x: 1, y: 1 },
      }],
    },
  }
}
