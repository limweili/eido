import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createCompleteProfileFixture } from './fixtures/profileLogicalProjectionFixture'
import {
  projectProfileSnapshot,
  ProfileLogicalProjectionError,
  STRICT_CONTENT_SURFACE,
} from './profileLogicalProjection'

type KeyPin = {
  validator: string
  content: readonly string[]
  envelope: readonly string[]
  instead: string
}

const KEY_PIN: Record<keyof typeof STRICT_CONTENT_SURFACE.keys, KeyPin> = {
  board: {
    validator: 'validateBoard',
    content: [
      'version',
      'cards',
      'connections',
      'outputs',
      'runs',
      'highlights',
      'highlightTags',
      'intentLog',
      'visualDecayEnabled',
      'compactionSummaries',
      'updatedAt',
    ],
    envelope: ['aiSettings', 'settings'],
    instead: '`Board.settings`, or `Board.aiSettings` when it is an AI setting',
  },
  idea: {
    validator: 'validateIdea',
    content: ['id', 'name', 'createdAt', 'updatedAt', 'lastOpenedAt'],
    envelope: ['settings'],
    instead: '`Idea.settings`',
  },
  card: {
    validator: 'validateCard',
    content: [
      'id',
      'kind',
      'createdBy',
      'lastModifiedBy',
      'title',
      'headerColor',
      'headerFill',
      'blocks',
      'assets',
      'linkPreview',
      'localHtmlPreview',
      'compressionPrompt',
      'mod',
      'modV2',
      'model',
      'conversationStyle',
      'conversationTurns',
      'fontSize',
      'source',
      'agentic',
      'zIndex',
      'position',
      'size',
      'groupId',
    ],
    envelope: ['meta'],
    instead: '`Card.meta`, which is the Card settings envelope',
  },
  block: {
    validator: 'validateBlock',
    content: ['id', 'text', 'kind'],
    envelope: [],
    instead: 'the owning Card\'s `meta` envelope, keyed by Block id if it has to be per Block',
  },
  connection: {
    validator: 'validateConnection',
    content: ['id', 'from', 'to', 'strength', 'polarity', 'role', 'reason', 'meta'],
    envelope: [],
    instead: 'a Connection envelope, which does not exist yet: decide it first '
      + 'before writing anything, because `connection.meta` is content and is checked by value',
  },
  output: {
    validator: 'validateOutput',
    content: ['id', 'resultCardId', 'versions', 'chosenVersionId'],
    envelope: [],
    instead: 'the result Card\'s `meta` envelope',
  },
  outputVersion: {
    validator: 'validateOutputVersion',
    content: [
      'id',
      'number',
      'text',
      'createdAt',
      'fromRunId',
      'digestKey',
      'accepted',
      'transcript',
      'provisional',
      'provisionalReason',
      'provisionalMessage',
      'followUpThread',
      'sourceContext',
      'sourceChangeDismissedSignature',
    ],
    envelope: [],
    instead: 'the result Card\'s `meta` envelope, keyed by Version id if it has to be per Version',
  },
  followUpThread: {
    validator: 'validateOutputVersion, on `followUpThread`',
    content: ['messages', 'collapsed'],
    envelope: [],
    instead: 'the result Card\'s `meta` envelope',
  },
  followUpMessage: {
    validator: 'validateFollowUpMessage',
    content: ['id', 'role', 'text', 'createdAt', 'status', 'toolSteps', 'inputs', 'provider', 'model'],
    envelope: [],
    instead: 'the result Card\'s `meta` envelope',
  },
  followUpInput: {
    validator: 'validFollowUpInput',
    content: ['sourceId', 'title', 'text', 'fingerprint', 'replaces', 'assets'],
    envelope: [],
    instead: 'the result Card\'s `meta` envelope',
  },
  followUpInputAsset: {
    validator: 'validFollowUpInput',
    content: ['kind', 'name', 'mimeType', 'dataUrl'],
    envelope: [],
    instead: 'the result Card\'s `meta` envelope',
  },
  transcriptMessage: {
    validator: 'validateTranscriptMessage',
    content: [
      'id', 'speakerKind', 'speakerName', 'participantCardId', 'text', 'turnNumber', 'streaming',
    ],
    envelope: [],
    instead: 'the conversation Card\'s `meta` envelope',
  },
}

type ValuePin = {
  field: string
  members: readonly string[]
  instead: string
}

const VALUE_PIN: Record<keyof typeof STRICT_CONTENT_SURFACE.closedValues, ValuePin> = {
  cardKind: {
    field: 'Card.kind',
    members: ['note', 'askAi', 'result', 'mod', 'group', 'conversation', 'title'],
    instead: 'nowhere: a Card kind is content by definition, and a new one is a deliberate '
      + 'format change with its own downgrade note',
  },
  cardHeaderFill: {
    field: 'Card.headerFill',
    members: ['half', 'full', 'pattern'],
    instead: 'a `defineChoiceSetting` in `Card.meta`, where an unknown fill reads as the default',
  },
  cardConversationStyle: {
    field: 'Card.conversationStyle',
    members: ['debate', 'critique', 'interview', 'collaborate'],
    instead: 'a `defineChoiceSetting` in `Card.meta`',
  },
  cardLegacyFontSize: {
    field: 'Card.fontSize, retired and read-only',
    members: ['small', 'medium', 'large'],
    instead: 'graph/noteFontSize.ts, which already owns the live Note scale in `meta`. '
      + 'Nothing writes the legacy key any more and nothing may widen it',
  },
  blockKind: {
    field: 'Block.kind',
    members: ['line', 'heading', 'bullet', 'generated'],
    instead: 'nowhere: a Block kind decides what the block MEANS, so it is content',
  },
  connectionStrength: {
    field: 'Connection.strength',
    members: ['strong', 'weak'],
    instead: 'nowhere: the context builder reads it, so it is content',
  },
  connectionPolarity: {
    field: 'Connection.polarity',
    members: ['helps', 'pushesAgainst'],
    instead: 'nowhere: the context builder reads it, so it is content',
  },
  connectionRole: {
    field: 'Connection.role',
    members: ['feeds', 'modifies'],
    instead: 'nowhere: the context builder reads it, so it is content',
  },
  connectionGroupMode: {
    field: 'Connection.meta.groupMode',
    members: ['full', 'compress'],
    instead: 'nowhere: it decides how much of a group reaches a prompt, so it is content. '
      + 'Note that `connection.meta` is an open record but this value is not, so a new '
      + 'member here still fails an older build',
  },
  outputVersionProvisionalReason: {
    field: 'OutputVersion.provisionalReason',
    members: ['canceled', 'failed'],
    instead: 'nowhere: it records what actually happened to a Run, so it is content',
  },
  transcriptSpeakerKind: {
    field: 'TranscriptMessage.speakerKind',
    members: ['participant', 'user'],
    instead: 'nowhere: it records who actually spoke, so it is content',
  },
  followUpMessageRole: {
    field: 'FollowUpMessage.role',
    members: ['user', 'assistant'],
    instead: 'nowhere: it records who actually spoke, so it is content',
  },
  followUpMessageStatus: {
    field: 'FollowUpMessage.status',
    members: ['complete', 'streaming', 'stopped', 'failed'],
    instead: 'nowhere: it records how a Run actually ended, so it is content',
  },
}

function driftHeading(
  headline: string,
  added: readonly string[],
  removed: readonly string[],
): readonly string[] {
  return [
    headline,
    ...added.length > 0 ? [`  ADDED: ${added.join(', ')}`] : [],
    ...removed.length > 0 ? [`  REMOVED: ${removed.join(', ')}`] : [],
  ]
}

function keyDriftMessage(
  entry: string,
  pin: KeyPin,
  added: readonly string[],
  removed: readonly string[],
): string {
  return [
    ...driftHeading(
      `${pin.validator} no longer matches its pin in strictContentSurface.test.ts.`,
      added,
      removed,
    ),
    '',
    'Every key on this list is CONTENT and fails closed. Each build already',
    'installed carries its own copy of the list, refuses any record holding a key',
    'it was not compiled to know, and the revision store reports that refusal as a',
    'corrupt Profile for every Board the person owns.',
    '',
    'Exactly one of these is true. Which one decides what you do next.',
    '',
    '1. IT IS CONTENT. The canvas, the semantic context, or a Run reads it to',
    '   decide what the record MEANS, and an older build SHOULD refuse a record',
    '   it cannot understand. Then this pin is out of date on purpose: update',
    `   KEY_PIN.${entry} in this file in the same commit, say so in the PR, and`,
    `   prove the downgrade outcome you claim.`,
    '',
    '2. IT IS A SETTING OR PRESENTATION STATE. Its absence only costs a default',
    '   look, or state that would be wrong to lose on a second machine. Then it',
    '   must not be on this list at all, and no pin update makes it safe.',
    `   Where it belongs instead: ${pin.instead}.`,
    '   Declare it once with defineSetting or defineChoiceSetting and read it',
    '   through the envelope helpers. Nothing inside an envelope is pinned by',
    `   this test, so growing one is free.`,
    '',
    'Unsure still means setting. Content misfiled as a setting costs one feature',
    'its stored state. A setting misfiled as content costs a person every Board.',
  ].join('\n')
}

function valueDriftMessage(
  entry: string,
  pin: ValuePin,
  added: readonly string[],
  removed: readonly string[],
): string {
  return [
    ...driftHeading(
      `The closed value set for ${pin.field} no longer matches its pin in strictContentSurface.test.ts.`,
      added,
      removed,
    ),
    '',
    'A new member of a closed set on the strict path costs exactly what a new key',
    'costs. The older build was not compiled to accept the value, so it refuses the',
    'record carrying it, and one unfamiliar value becomes a corrupt Profile.',
    '',
    'Exactly one of these is true.',
    '',
    '1. IT IS CONTENT and an older build SHOULD refuse it. Then update',
    `   VALUE_PIN.${entry} in this file in the same commit, say so in the PR, and`,
    `   prove the downgrade outcome you claim.`,
    '',
    '2. IT IS A PREFERENCE, meaning a build that cannot read the value should just',
    '   show the default. Then it does not belong in this set.',
    `   Where it belongs instead: ${pin.instead}.`,
    '   Inside an envelope the rule inverts: widen the setting contract\'s',
    '   `choices` or `accepts` freely, because a value this build cannot read',
    `   already resolves to the documented default.`,
  ].join('\n')
}

function difference(left: readonly string[], right: readonly string[]): readonly string[] {
  const known = new Set(right)
  return left.filter((value) => !known.has(value))
}

describe('The strict content surface is pinned', () => {
  it('pins every strict content validator the surface declares', () => {
    expect(
      Object.keys(STRICT_CONTENT_SURFACE.keys).sort(),
      'A strict content key list joined or left STRICT_CONTENT_SURFACE without a pin.\n'
      + `Add or remove the matching entry in KEY_PIN:\n`
      + 'a validator that needs a settings envelope needs one before it needs a pin.',
    ).toEqual(Object.keys(KEY_PIN).sort())

    expect(
      Object.keys(STRICT_CONTENT_SURFACE.closedValues).sort(),
      'A closed value set joined or left STRICT_CONTENT_SURFACE without a pin.\n'
      + 'Add or remove the matching entry in VALUE_PIN. A NEW closed set on the strict\n'
      + `path is itself a decision.`,
    ).toEqual(Object.keys(VALUE_PIN).sort())
  })

  for (const [entry, pin] of Object.entries(KEY_PIN)) {
    it(`holds the strict key allowlist of ${pin.validator}`, () => {
      const live = STRICT_CONTENT_SURFACE.keys[entry as keyof typeof STRICT_CONTENT_SURFACE.keys]
      const pinned = [...pin.content, ...pin.envelope]
      const added = difference(live, pinned)
      const removed = difference(pinned, live)
      expect({ added, removed }, keyDriftMessage(entry, pin, added, removed))
        .toEqual({ added: [], removed: [] })
    })
  }

  for (const [entry, pin] of Object.entries(VALUE_PIN)) {
    it(`holds the closed value set of ${pin.field}`, () => {
      const live = STRICT_CONTENT_SURFACE.closedValues[
        entry as keyof typeof STRICT_CONTENT_SURFACE.closedValues
      ]
      const added = difference(live, pin.members)
      const removed = difference(pin.members, live)
      expect({ added, removed }, valueDriftMessage(entry, pin, added, removed))
        .toEqual({ added: [], removed: [] })
    })
  }

  const ENVELOPE_CONTAINERS: Partial<Record<keyof typeof KEY_PIN, readonly string[]>> = {
    board: ['aiSettings', 'settings'],
    idea: ['settings'],
    card: ['meta'],
  }

  it('pins each settings envelope as a container and never as content', () => {
    for (const [entry, pin] of Object.entries(KEY_PIN)) {
      const containers = ENVELOPE_CONTAINERS[entry as keyof typeof KEY_PIN] ?? []
      const advice = 'An envelope is pinned as a container and nothing else. What goes inside\n'
        + 'it is pinned by nothing, and growing it is always allowed.'
      expect(
        [...pin.envelope].sort(),
        `KEY_PIN.${entry} does not describe its settings envelope correctly.\n${advice}`,
      ).toEqual([...containers].sort())
      expect(
        pin.content.filter((key) => containers.includes(key)),
        `KEY_PIN.${entry} lists its own settings envelope in the content half.\n${advice}`,
      ).toEqual([])
    }
  })

  it('keeps every pinned list wired into the validator it gates', () => {
    const source = readFileSync('src/persistence/profileLogicalProjection.ts', 'utf8')
    for (const [entry, pin] of Object.entries(KEY_PIN)) {
      expect(
        source,
        `${pin.validator} must gate with STRICT_CONTENT_SURFACE.keys.${entry}.\n`
        + 'An inline key list beside it would be invisible to this pin, which is the\n'
        + 'exact hole this file was written to close.',
      ).toContain(`STRICT_CONTENT_SURFACE.keys.${entry}`)
    }
    for (const entry of Object.keys(VALUE_PIN)) {
      expect(
        source,
        `A closed value check must read STRICT_CONTENT_SURFACE.closedValues.${entry}\n`
        + 'rather than an inline list, or this pin holds nothing.',
      ).toContain(`STRICT_CONTENT_SURFACE.closedValues.${entry}`)
    }
  })

  it('still refuses a stranger key on a Card, a Board, and an Idea', () => {
    const fixture = createCompleteProfileFixture()
    const stranger = 'futureStrictKey'

    const onCard = structuredClone(fixture.snapshot)
    Object.assign(onCard.boards['idea-main']!.cards[0]!, { [stranger]: 'value' })
    expect(() => projectProfileSnapshot(onCard, fixture.projectAsset))
      .toThrow(ProfileLogicalProjectionError)

    const onBoard = structuredClone(fixture.snapshot)
    Object.assign(onBoard.boards['idea-main']!, { [stranger]: 'value' })
    expect(() => projectProfileSnapshot(onBoard, fixture.projectAsset))
      .toThrow(ProfileLogicalProjectionError)

    const onIdea = structuredClone(fixture.snapshot)
    Object.assign(onIdea.ideas[0]!, { [stranger]: 'value' })
    expect(() => projectProfileSnapshot(onIdea, fixture.projectAsset))
      .toThrow(ProfileLogicalProjectionError)
  })
})
