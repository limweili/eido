import { describe, expect, it } from 'vitest'
import { DEFAULT_RESEARCH_DEPTH, researchDepthOf } from '../brain/researchDepth'
import { researchJobOf } from '../brain/researchJobMeta'
import { DEFAULT_REACH_MODE, reachModeOf } from '../brain/reachMode'
import { DEFAULT_NOTE_FONT_SIZE, noteFontSizeOf } from '../graph/noteFontSize'
import type { NoteFontSize } from '../graph/noteFontSize'
import { NOTE_FONT_STEP_TOKENS } from '../ui/tokens'
import type { Card, IdeaSummary, SavedBoard } from '../graph/types'
import {
  profileFixtureCorpus,
  SYNTHETIC_FOREIGN_BOARD_AI_SETTINGS,
  SYNTHETIC_FOREIGN_SETTINGS_CARD,
  SYNTHETIC_LEGACY_FONT_SIZE_CARD,
  SYNTHETIC_MALFORMED_SETTINGS_CARD,
  SYNTHETIC_MIGRATED_FONT_SIZE_CARD,
  SYNTHETIC_UNKNOWN_BOARD_SETTINGS,
  SYNTHETIC_UNKNOWN_SETTINGS_CARD,
} from './fixtures/profileFixtureCorpus'
import { createCompleteProfileFixture } from './fixtures/profileLogicalProjectionFixture'
import {
  PRE_ENVELOPE_BOARD_KEYS,
  PRE_ENVELOPE_BOARD_SETTINGS_KEYS,
  PRE_ENVELOPE_IDEA_KEYS,
  PreEnvelopeBoardValidationError,
  validatePreEnvelopeBoard,
  validatePreEnvelopeBoardSettings,
  validatePreEnvelopeIdea,
} from './fixtures/preEnvelopeBoardValidator'
import {
  PRE_ENVELOPE_CARD_KEYS,
  PreEnvelopeValidationError,
  validatePreEnvelopeBoardCards,
  validatePreEnvelopeCard,
} from './fixtures/preEnvelopeCardValidator'
import {
  boardAiSettingsOf,
  BOARD_AI_MODELS_SETTING,
  DEFAULT_BOARD_AI_MODEL,
  DEFAULT_BOARD_AI_MODELS,
  DEFAULT_BOARD_AI_REASONING_EFFORT,
  foreignBoardAiSettings,
  mergeForeignBoardAiSettings,
} from '../graph/boardAiSettings'
import {
  hydrateProfileLogicalDocument,
  projectProfileSnapshot,
  ProfileLogicalProjectionError,
} from './profileLogicalProjection'
import {
  clearSetting,
  defineChoiceSetting,
  defineSetting,
  foreignEnvelopeKeys,
  hasSetting,
  isSettingsEnvelope,
  mergeForeignEnvelopeKeys,
  readSetting,
  settingsEnvelopeOf,
  writeSetting,
} from './settingsEnvelope'

const PANEL_WIDTH = defineSetting<number>({
  key: 'panelWidth',
  fallback: 320,
  accepts: (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
})

const PANEL_SIDE = defineChoiceSetting<'left' | 'right'>({
  key: 'panelSide',
  fallback: 'left',
  choices: ['left', 'right'],
})

const PANEL_TABS = defineSetting<string[]>({
  key: 'panelTabs',
  fallback: ['home', 'notes'],
  accepts: (value) => Array.isArray(value) && value.every((entry) => typeof entry === 'string'),
})

const PANEL_CONTRACTS = [PANEL_WIDTH, PANEL_SIDE, PANEL_TABS]

describe('Settings envelope: the three tolerant-read rules', () => {
  it('reads a declared value and substitutes the documented default for everything else', () => {
    expect(readSetting({ meta: { panelWidth: 480 } }, PANEL_WIDTH)).toBe(480)

    for (const foreign of [0, -1, Number.NaN, '480', null, {}, [], undefined]) {
      expect(readSetting({ meta: { panelWidth: foreign } }, PANEL_WIDTH)).toBe(320)
    }
    expect(readSetting({ meta: {} }, PANEL_WIDTH)).toBe(320)
    expect(readSetting({}, PANEL_WIDTH)).toBe(320)
    expect(readSetting(undefined, PANEL_WIDTH)).toBe(320)

    expect(hasSetting({ meta: { panelWidth: 'wide' } }, PANEL_WIDTH)).toBe(true)
    expect(hasSetting({ meta: {} }, PANEL_WIDTH)).toBe(false)
  })

  it('never mutates or drops a stored value it cannot read', () => {
    const envelope = { panelWidth: 'from-a-newer-build', panelSide: 'floating' }
    const carrier = { meta: envelope }

    expect(readSetting(carrier, PANEL_WIDTH)).toBe(320)
    expect(readSetting(carrier, PANEL_SIDE)).toBe('left')
    expect(carrier.meta).toEqual({ panelWidth: 'from-a-newer-build', panelSide: 'floating' })
  })

  it('copies every key it does not own straight through a write', () => {
    const foreign = { futurePanel: { collapsed: true }, linkPreviewDismissedUrl: 'https://example.invalid/x' }

    const written = writeSetting({ meta: { ...foreign } }, PANEL_WIDTH, 480)
    expect(written).toEqual({ ...foreign, panelWidth: 480 })

    expect(writeSetting({ meta: written }, PANEL_WIDTH, 320)).toEqual(foreign)
    expect(clearSetting({ meta: written }, PANEL_WIDTH)).toEqual(foreign)

    expect(clearSetting({ meta: { panelWidth: 480 } }, PANEL_WIDTH)).toBeUndefined()
    expect(writeSetting(undefined, PANEL_WIDTH, 320)).toBeUndefined()
  })

  it('carries a value it cannot read back to disk, exactly like a key it does not know', () => {
    const stored = {
      panelWidth: 'from-a-newer-build',
      panelSide: 'right',
      panelTabs: ['home', 'notes'],
      futurePanel: { collapsed: true },
    }

    const foreign = foreignEnvelopeKeys(stored, PANEL_CONTRACTS)
    expect(foreign).toEqual({
      panelWidth: 'from-a-newer-build',
      futurePanel: { collapsed: true },
    })

    const own = { panelWidth: 320, panelSide: 'right', panelTabs: ['home', 'notes'] }
    expect(mergeForeignEnvelopeKeys(own, foreign, PANEL_CONTRACTS)).toEqual(stored)

    expect(mergeForeignEnvelopeKeys({ ...own, panelWidth: 480 }, foreign, PANEL_CONTRACTS))
      .toEqual({ ...stored, panelWidth: 480 })

    expect(mergeForeignEnvelopeKeys({ futurePanel: 'mine' }, foreign, PANEL_CONTRACTS).futurePanel)
      .toEqual({ collapsed: true })
  })

  it('compares a structured default by value, because every caller builds its own', () => {
    const foreign = foreignEnvelopeKeys({ panelTabs: 7 }, PANEL_CONTRACTS)
    expect(foreign).toEqual({ panelTabs: 7 })

    expect(mergeForeignEnvelopeKeys({ panelTabs: ['home', 'notes'] }, foreign, PANEL_CONTRACTS))
      .toEqual({ panelTabs: 7 })
    expect(mergeForeignEnvelopeKeys({ panelTabs: ['home'] }, foreign, PANEL_CONTRACTS))
      .toEqual({ panelTabs: ['home'] })

    expect(writeSetting({ meta: { panelTabs: ['home'] } }, PANEL_TABS, ['home', 'notes']))
      .toBeUndefined()
  })

  it('freezes every default, so one shared instance cannot become one record editing another', () => {
    expect(Object.isFrozen(PANEL_TABS.fallback)).toBe(true)
    expect(Object.isFrozen(BOARD_AI_MODELS_SETTING.fallback)).toBe(true)

    const first = boardAiSettingsOf({ aiSettings: { models: 'not-a-list' } })!
    const second = boardAiSettingsOf({ aiSettings: { models: 7 } })!
    expect(() => first.models.push('sneaked/in')).toThrow(TypeError)
    expect(second.models).toEqual([...DEFAULT_BOARD_AI_MODELS])
  })

  it('treats a container that is not a plain object as corruption, not a preference', () => {
    expect(isSettingsEnvelope({})).toBe(true)
    expect(isSettingsEnvelope(Object.create(null) as object)).toBe(true)
    for (const corrupt of [[], 'meta', 7, null, new Map()]) {
      expect(isSettingsEnvelope(corrupt)).toBe(false)
    }
    expect(settingsEnvelopeOf({ meta: [] as unknown as Record<string, unknown> })).toBeUndefined()
  })

  it('gives every shipped Card setting exactly one place to declare its default', () => {
    expect(reachModeOf({ meta: { reachMode: 'exhaustive' } })).toBe(DEFAULT_REACH_MODE)
    expect(researchDepthOf({ meta: { researchDepth: 'XXL' } })).toBe(DEFAULT_RESEARCH_DEPTH)
    expect(researchJobOf({ meta: { researchJob: { id: '', submittedAt: 42 } } })).toBeNull()
    expect(reachModeOf({ meta: { reachMode: 'research' } })).toBe('research')
    expect(researchDepthOf({ meta: { researchDepth: 'XL' } })).toBe('XL')

    expect(noteFontSizeOf({ meta: { noteFontSize: 1 } })).toBe(1)
    expect(noteFontSizeOf({ fontSize: 'large' })).toBe(3)
    expect(noteFontSizeOf({ meta: { noteFontSize: 1 }, fontSize: 'large' })).toBe(1)
    expect(noteFontSizeOf({ meta: { noteFontSize: 'small' } })).toBe(1)
    expect(noteFontSizeOf({ meta: { noteFontSize: 'x-large' } })).toBe(DEFAULT_NOTE_FONT_SIZE)
    expect(noteFontSizeOf({ meta: { noteFontSize: 'x-large' }, fontSize: 'large' })).toBe(DEFAULT_NOTE_FONT_SIZE)
    expect(noteFontSizeOf({ meta: { noteFontSize: NOTE_FONT_STEP_TOKENS.length + 1 } })).toBe(DEFAULT_NOTE_FONT_SIZE)
    expect(noteFontSizeOf({ fontSize: 4 })).toBe(DEFAULT_NOTE_FONT_SIZE)
    expect(noteFontSizeOf({})).toBe(DEFAULT_NOTE_FONT_SIZE)
    expect(noteFontSizeOf(undefined)).toBe(DEFAULT_NOTE_FONT_SIZE)
  })
})

describe('Settings envelope: the persistence boundary', () => {
  it('carries the corpus envelope vectors through project and hydrate unchanged', () => {
    const fixture = createCompleteProfileFixture()
    const snapshot = clone(fixture.snapshot)
    snapshot.boards['idea-main']!.cards!.push(
      clone(SYNTHETIC_UNKNOWN_SETTINGS_CARD),
      clone(SYNTHETIC_FOREIGN_SETTINGS_CARD),
    )

    const document = projectProfileSnapshot(snapshot, fixture.projectAsset)
    const hydrated = hydrateProfileLogicalDocument(document, fixture.hydrateAsset)
    const cards = hydrated.boards['idea-main']!.cards!

    const unknown = cards.find((card) => card.id === SYNTHETIC_UNKNOWN_SETTINGS_CARD.id)
    const foreign = cards.find((card) => card.id === SYNTHETIC_FOREIGN_SETTINGS_CARD.id)
    expect(unknown?.meta).toEqual(SYNTHETIC_UNKNOWN_SETTINGS_CARD.meta)
    expect(foreign?.meta).toEqual(SYNTHETIC_FOREIGN_SETTINGS_CARD.meta)

    const defaults = corpusCase().expectedRuntimeDefaults
    expect(reachModeOf(foreign)).toBe(defaults.reachMode)
    expect(researchDepthOf(foreign)).toBe(defaults.researchDepth)
    expect(researchJobOf(foreign)).toBe(defaults.researchJob)
    expect(noteFontSizeOf(foreign)).toBe(defaults.noteFontSize)
  })

  it('refuses only a settings envelope that is not a plain object', () => {
    const fixture = createCompleteProfileFixture()
    const snapshot = clone(fixture.snapshot)
    snapshot.boards['idea-main']!.cards!.push(
      clone(SYNTHETIC_MALFORMED_SETTINGS_CARD) as unknown as Card,
    )

    expect(() => projectProfileSnapshot(snapshot, fixture.projectAsset))
      .toThrow(ProfileLogicalProjectionError)
    expect(corpusCase().expectedMalformedOutcome).toBe('refused')
  })
})

describe('Settings envelope: downgrade safety', () => {
  it('opens a Board this build writes under the strict validator frozen from the previous build', () => {
    const fixture = createCompleteProfileFixture()
    const snapshot = clone(fixture.snapshot)
    const board = snapshot.boards['idea-main']!
    board.cards!.push(
      clone(SYNTHETIC_UNKNOWN_SETTINGS_CARD),
      clone(SYNTHETIC_FOREIGN_SETTINGS_CARD),
      clone(SYNTHETIC_MIGRATED_FONT_SIZE_CARD),
    )

    const document = projectProfileSnapshot(snapshot, fixture.projectAsset)
    const written = hydrateProfileLogicalDocument(document, fixture.hydrateAsset)
      .boards['idea-main'] as SavedBoard

    expect(() => validatePreEnvelopeBoardCards(written, '$board')).not.toThrow()
  })

  it('lets the previous build open a Note whose scale this build wrote, falling back to its default', () => {
    const migrated = clone(SYNTHETIC_MIGRATED_FONT_SIZE_CARD)

    expect(noteFontSizeOf(migrated)).toBe(1)
    expect(migrated).not.toHaveProperty('fontSize')
    expect(() => validatePreEnvelopeCard(migrated, '$card')).not.toThrow()

    expect(PRE_ENVELOPE_CARD_KEYS).toContain('meta')
    expect(readAsPreviousBuild(migrated)).toBe(DEFAULT_NOTE_FONT_SIZE)

    const legacy = clone(SYNTHETIC_LEGACY_FONT_SIZE_CARD) as unknown as Card
    expect(noteFontSizeOf(legacy)).toBe(3)
    expect(() => validatePreEnvelopeCard(legacy, '$card')).not.toThrow()
    expect(readAsPreviousBuild(legacy)).toBe('large')
  })

  it('rejects the same settings as a top-level Card field, which is why the envelope is meta', () => {
    const card = {
      ...clone(SYNTHETIC_UNKNOWN_SETTINGS_CARD),
      settings: { linkPreviewDismissedUrl: 'https://example.invalid/dismissed' },
    }
    delete (card as { meta?: unknown }).meta

    expect(() => validatePreEnvelopeCard(card, '$card')).toThrow(PreEnvelopeValidationError)
    expect(PRE_ENVELOPE_CARD_KEYS).not.toContain('settings')
    expect(PRE_ENVELOPE_CARD_KEYS).toContain('meta')

    expect(() => validatePreEnvelopeCard(
      { ...clone(SYNTHETIC_UNKNOWN_SETTINGS_CARD), fontSize: 'x-large' },
      '$card',
    )).toThrow(PreEnvelopeValidationError)
  })
})

describe('Settings envelope: Board and Idea level', () => {
  it('opens, hydrates, and re-writes a Board carrying settings this build has never met', () => {
    const fixture = createCompleteProfileFixture()
    const snapshot = clone(fixture.snapshot)
    const board = snapshot.boards['idea-main']!
    board.aiSettings = clone(SYNTHETIC_FOREIGN_BOARD_AI_SETTINGS) as SavedBoard['aiSettings']
    board.settings = clone(SYNTHETIC_UNKNOWN_BOARD_SETTINGS)
    snapshot.ideas[0]!.settings = { futureIdeaPin: true }

    const document = projectProfileSnapshot(snapshot, fixture.projectAsset)
    const written = hydrateProfileLogicalDocument(document, fixture.hydrateAsset)

    const reopened = written.boards['idea-main'] as SavedBoard
    expect(reopened.aiSettings).toEqual(SYNTHETIC_FOREIGN_BOARD_AI_SETTINGS)
    expect(reopened.settings).toEqual(SYNTHETIC_UNKNOWN_BOARD_SETTINGS)
    expect(written.ideas[0]?.settings).toEqual({ futureIdeaPin: true })

    const defaults = corpusCase().expectedBoardAiRuntimeDefaults
    const runtime = boardAiSettingsOf(reopened)!
    expect(runtime.reasoningEffort).toBe(defaults.reasoningEffort)
    expect(runtime.compactionMode).toBe(defaults.compactionMode)
    expect(foreignKeys(runtime).futureRunKnob).toEqual(SYNTHETIC_FOREIGN_BOARD_AI_SETTINGS.futureRunKnob)
    expect(runtime.model).toBe('synthetic/model')
    expect(runtime.models).toEqual(['synthetic/model'])
  })

  it('gives a required Board AI setting a documented default rather than a hole', () => {
    const resolved = boardAiSettingsOf({
      aiSettings: { model: 42, models: 'not-a-list', futureRunKnob: { retries: 3 } },
    })!

    expect(resolved.model).toBe(DEFAULT_BOARD_AI_MODEL)
    expect(resolved.models).toEqual([...DEFAULT_BOARD_AI_MODELS])
    expect(resolved.reasoningEffort).toBe(DEFAULT_BOARD_AI_REASONING_EFFORT)
    expect(foreignKeys(resolved).futureRunKnob).toEqual({ retries: 3 })

    const withoutRequiredKeys = boardAiSettingsOf({ aiSettings: { futureRunKnob: { retries: 3 } } })!
    expect(withoutRequiredKeys.model).toBe(DEFAULT_BOARD_AI_MODEL)
    expect(withoutRequiredKeys.models).toEqual([...DEFAULT_BOARD_AI_MODELS])
    expect(withoutRequiredKeys.reasoningEffort).toBe(DEFAULT_BOARD_AI_REASONING_EFFORT)
    expect(withoutRequiredKeys).not.toHaveProperty('provider')
    expect(withoutRequiredKeys).not.toHaveProperty('compactionMode')
    expect(boardAiSettingsOf({})).toBeUndefined()
  })

  it('carries every foreign part of a Board AI bag across the store seam, nested ones included', () => {
    const stored = {
      model: 'synthetic/model',
      models: ['synthetic/model'],
      reasoningEffort: 'ultra',
      futureRunKnob: { retries: 3 },
      providerModels: {
        openrouter: { model: 'a/b', models: ['a/b'] },
        futureprovider: { model: 'future/one', models: ['future/one'] },
      },
    }

    const foreign = foreignBoardAiSettings(stored)
    expect(foreign).toEqual({
      reasoningEffort: 'ultra',
      futureRunKnob: { retries: 3 },
      providerModels: { futureprovider: { model: 'future/one', models: ['future/one'] } },
    })

    const own = {
      model: 'synthetic/model',
      models: ['synthetic/model'],
      reasoningEffort: DEFAULT_BOARD_AI_REASONING_EFFORT,
      providerModels: { openrouter: { model: 'c/d', models: ['c/d'] } },
    } as unknown as SavedBoard['aiSettings'] & object

    const merged = mergeForeignBoardAiSettings(own, foreign)
    expect(merged.reasoningEffort).toBe('ultra')
    expect(foreignKeys(merged).futureRunKnob).toEqual({ retries: 3 })
    expect(merged.providerModels).toEqual({
      openrouter: { model: 'c/d', models: ['c/d'] },
      futureprovider: { model: 'future/one', models: ['future/one'] },
    })
  })

  it('still fails closed on a Board or Idea settings container that is not a plain object', () => {
    const fixture = createCompleteProfileFixture()
    for (const corrupt of [[] as unknown, 'settings' as unknown]) {
      const withBoardSettings = clone(fixture.snapshot)
      withBoardSettings.boards['idea-main']!.settings = corrupt as SavedBoard['settings']
      expect(() => projectProfileSnapshot(withBoardSettings, fixture.projectAsset))
        .toThrow(ProfileLogicalProjectionError)

      const withAiSettings = clone(fixture.snapshot)
      withAiSettings.boards['idea-main']!.aiSettings = corrupt as SavedBoard['aiSettings']
      expect(() => projectProfileSnapshot(withAiSettings, fixture.projectAsset))
        .toThrow(ProfileLogicalProjectionError)

      const withIdeaSettings = clone(fixture.snapshot)
      withIdeaSettings.ideas[0]!.settings = corrupt as IdeaSummary['settings']
      expect(() => projectProfileSnapshot(withIdeaSettings, fixture.projectAsset))
        .toThrow(ProfileLogicalProjectionError)
    }
  })

  it('shows exactly what the previous build refuses, which is the one-time price of the field', () => {
    const previousBuildBoard = {
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      cards: [],
      connections: [],
      outputs: [],
      runs: [],
    }
    expect(() => validatePreEnvelopeBoard(previousBuildBoard, '$board')).not.toThrow()

    expect(() => validatePreEnvelopeBoard(
      { ...previousBuildBoard, settings: clone(SYNTHETIC_UNKNOWN_BOARD_SETTINGS) },
      '$board',
    )).toThrow(PreEnvelopeBoardValidationError)
    expect(PRE_ENVELOPE_BOARD_KEYS).not.toContain('settings')

    const previousBuildIdea = {
      id: 'idea-main',
      name: 'Main',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    }
    expect(() => validatePreEnvelopeIdea(previousBuildIdea, '$idea')).not.toThrow()
    expect(() => validatePreEnvelopeIdea({ ...previousBuildIdea, settings: { futureIdeaPin: true } }, '$idea'))
      .toThrow(PreEnvelopeBoardValidationError)
    expect(PRE_ENVELOPE_IDEA_KEYS).not.toContain('settings')

    expect(() => validatePreEnvelopeBoard(
      { ...previousBuildBoard, aiSettings: clone(SYNTHETIC_FOREIGN_BOARD_AI_SETTINGS) },
      '$board',
    )).toThrow(PreEnvelopeBoardValidationError)
    expect(PRE_ENVELOPE_BOARD_SETTINGS_KEYS).not.toContain('futureRunKnob')

    const fixture = createCompleteProfileFixture()
    const snapshot = clone(fixture.snapshot)
    snapshot.boards['idea-main']!.aiSettings = clone(SYNTHETIC_FOREIGN_BOARD_AI_SETTINGS) as SavedBoard['aiSettings']
    snapshot.boards['idea-main']!.settings = clone(SYNTHETIC_UNKNOWN_BOARD_SETTINGS)
    snapshot.ideas[0]!.settings = { futureIdeaPin: true }
    expect(() => projectProfileSnapshot(snapshot, fixture.projectAsset)).not.toThrow()
  })
})

describe('Settings envelope: every frozen check is a live gate', () => {
  it('accepts the baselines the rejection tables mutate, so one wrong value is the only difference', () => {
    expect(() => validatePreEnvelopeCard(preEnvelopeCard(), '$card')).not.toThrow()
    expect(() => validatePreEnvelopeBoard(preEnvelopeBoard(), '$board')).not.toThrow()
    expect(() => validatePreEnvelopeIdea(preEnvelopeIdea(), '$idea')).not.toThrow()
    expect(() => validatePreEnvelopeBoardSettings(preEnvelopeBoardSettings(), '$settings')).not.toThrow()
    expect(() => validatePreEnvelopeBoardCards(preEnvelopeBoard(), '$board')).not.toThrow()
  })

  const CARD_REJECTIONS: Record<string, () => unknown> = {
    'a Card that is not a plain record': () => ['not', 'a', 'card'],
    'a top-level key outside the frozen allowlist': () => mutated(preEnvelopeCard(), { settings: {} }),
    'an empty Card id': () => mutated(preEnvelopeCard(), { id: '' }),
    'a Card kind from a later build': () => mutated(preEnvelopeCard(), { kind: 'sketch' }),
    'a createdBy that is not a record': () => mutated(preEnvelopeCard(), { createdBy: 'actor-1' }),
    'a lastModifiedBy that is not a record': () => mutated(preEnvelopeCard(), { lastModifiedBy: 7 }),
    'blocks that are not an array': () => mutated(preEnvelopeCard(), { blocks: {} }),
    'a position that is not a point': () => mutated(preEnvelopeCard(), { position: { x: 1 } }),
    'assets that are not an array': () => mutated(preEnvelopeCard(), { assets: {} }),
    'a link preview on a Card that is not a Note': () => mutated(preEnvelopeCard(), { kind: 'askAi' }),
    'a link preview that is not a record': () =>
      mutated(preEnvelopeCard(), { linkPreview: 'https://example.invalid/x' }),
    'a local HTML preview that is not a record': () =>
      mutated(preEnvelopeCard(), { localHtmlPreview: 'preview' }, ['linkPreview']),
    'a local HTML preview on a Card that is not a Note': () =>
      mutated(preEnvelopeCard(), { kind: 'askAi', localHtmlPreview: { assetId: 'asset-1' } }, ['linkPreview']),
    'both previews on one Card': () =>
      mutated(preEnvelopeCard(), { localHtmlPreview: { assetId: 'asset-1' } }),
    'a title that is not a string': () => mutated(preEnvelopeCard(), { title: 7 }),
    'a header color that is not a string': () => mutated(preEnvelopeCard(), { headerColor: 7 }),
    'a header fill outside the closed set': () => mutated(preEnvelopeCard(), { headerFill: 'gradient' }),
    'a compression prompt that is not a string': () =>
      mutated(preEnvelopeCard(), { compressionPrompt: 7 }),
    'an empty model name': () => mutated(preEnvelopeCard(), { model: '' }),
    'a conversation style outside the closed set': () =>
      mutated(preEnvelopeCard(), { conversationStyle: 'panel' }),
    'a conversation turn count that is not a positive integer': () =>
      mutated(preEnvelopeCard(), { conversationTurns: 0 }),
    'a Note scale outside the closed set': () => mutated(preEnvelopeCard(), { fontSize: 'x-large' }),
    'a source that is not a record': () => mutated(preEnvelopeCard(), { source: 'paste' }),
    'an agentic flag that is not a boolean': () => mutated(preEnvelopeCard(), { agentic: 'yes' }),
    'a zIndex that is not a finite number': () =>
      mutated(preEnvelopeCard(), { zIndex: Number.POSITIVE_INFINITY }),
    'a size with no extent': () => mutated(preEnvelopeCard(), { size: { width: 0, height: 20 } }),
    'an empty group id': () => mutated(preEnvelopeCard(), { groupId: '' }),
    'an envelope that is not a plain record': () =>
      mutated(preEnvelopeCard(), { meta: ['not', 'a', 'record'] }),
    'a retired legacy Mod payload': () => mutated(preEnvelopeCard(), { mod: { id: 'legacy-mod' } }),
    'a Block that is not a record': () => mutated(preEnvelopeCard(), { blocks: ['line'] }),
    'a Block key outside the frozen allowlist': () =>
      mutated(preEnvelopeCard(), { blocks: [{ id: 'block-1', text: 'body', indent: 2 }] }),
    'an empty Block id': () => mutated(preEnvelopeCard(), { blocks: [{ id: '', text: 'body' }] }),
    'Block text that is not a string': () =>
      mutated(preEnvelopeCard(), { blocks: [{ id: 'block-1', text: 7 }] }),
    'a Block kind outside the closed set': () =>
      mutated(preEnvelopeCard(), { blocks: [{ id: 'block-1', text: 'body', kind: 'quote' }] }),
  }

  for (const [check, build] of Object.entries(CARD_REJECTIONS)) {
    it(`the frozen Card validator refuses ${check}`, () => {
      expect(() => validatePreEnvelopeCard(build(), '$card')).toThrow(PreEnvelopeValidationError)
    })
  }

  const BOARD_CARDS_REJECTIONS: Record<string, () => unknown> = {
    'a Board that is not a record': () => 'board',
    'a Board whose cards are not an array': () => mutated(preEnvelopeBoard(), { cards: {} }),
    'a Card that only appears in the intent history': () => mutated(preEnvelopeBoard(), {
      intentLog: [{ id: 'event-1', data: { card: mutated(preEnvelopeCard(), { settings: {} }) } }],
    }),
  }

  for (const [check, build] of Object.entries(BOARD_CARDS_REJECTIONS)) {
    it(`the frozen Card walk refuses ${check}`, () => {
      expect(() => validatePreEnvelopeBoardCards(build(), '$board')).toThrow(PreEnvelopeValidationError)
    })
  }

  const BOARD_REJECTIONS: Record<string, () => unknown> = {
    'a Board that is not a plain record': () => [],
    'a top-level key outside the frozen allowlist': () => mutated(preEnvelopeBoard(), { settings: {} }),
    'a Board version this build did not write': () => mutated(preEnvelopeBoard(), { version: 2 }),
    'an updatedAt that is not a canonical timestamp': () =>
      mutated(preEnvelopeBoard(), { updatedAt: '2026-01-01' }),
    'cards that are not an array': () => mutated(preEnvelopeBoard(), { cards: {} }),
    'connections that are not an array': () => mutated(preEnvelopeBoard(), { connections: {} }),
    'outputs that are not an array': () => mutated(preEnvelopeBoard(), { outputs: {} }),
    'runs that are not an array': () => mutated(preEnvelopeBoard(), { runs: {} }),
    'an intent log that is not an array': () => mutated(preEnvelopeBoard(), { intentLog: {} }),
    'highlights that are not an array': () => mutated(preEnvelopeBoard(), { highlights: {} }),
    'highlight tags that are not an array': () => mutated(preEnvelopeBoard(), { highlightTags: {} }),
    'compaction summaries that are not an array': () =>
      mutated(preEnvelopeBoard(), { compactionSummaries: {} }),
    'the retired visual decay flag': () => mutated(preEnvelopeBoard(), { visualDecayEnabled: true }),
    'an AI settings bag the delegated check refuses': () =>
      mutated(preEnvelopeBoard(), { aiSettings: mutated(preEnvelopeBoardSettings(), { model: '' }) }),
  }

  for (const [check, build] of Object.entries(BOARD_REJECTIONS)) {
    it(`the frozen Board validator refuses ${check}`, () => {
      expect(() => validatePreEnvelopeBoard(build(), '$board')).toThrow(PreEnvelopeBoardValidationError)
    })
  }

  const IDEA_REJECTIONS: Record<string, () => unknown> = {
    'an Idea that is not a plain record': () => 'idea',
    'a key outside the frozen exact set': () => mutated(preEnvelopeIdea(), { settings: {} }),
    'an Idea missing one of the exact keys': () => mutated(preEnvelopeIdea(), {}, ['lastOpenedAt']),
    'an empty Idea id': () => mutated(preEnvelopeIdea(), { id: '' }),
    'a name that is not a string': () => mutated(preEnvelopeIdea(), { name: 7 }),
    'a createdAt that is not a canonical timestamp': () =>
      mutated(preEnvelopeIdea(), { createdAt: '2026-01-01' }),
    'an updatedAt that is not a canonical timestamp': () =>
      mutated(preEnvelopeIdea(), { updatedAt: 'yesterday' }),
    'a lastOpenedAt that is not a canonical timestamp': () =>
      mutated(preEnvelopeIdea(), { lastOpenedAt: 1 }),
  }

  for (const [check, build] of Object.entries(IDEA_REJECTIONS)) {
    it(`the frozen Idea validator refuses ${check}`, () => {
      expect(() => validatePreEnvelopeIdea(build(), '$idea')).toThrow(PreEnvelopeBoardValidationError)
    })
  }

  const BOARD_SETTINGS_REJECTIONS: Record<string, () => unknown> = {
    'a bag that is not a plain record': () => [],
    'a key outside the frozen allowlist': () =>
      mutated(preEnvelopeBoardSettings(), { futureRunKnob: { retries: 3 } }),
    'an empty model name': () => mutated(preEnvelopeBoardSettings(), { model: '' }),
    'a models list that is not an array': () => mutated(preEnvelopeBoardSettings(), { models: 'a/b' }),
    'a models list holding an empty name': () =>
      mutated(preEnvelopeBoardSettings(), { models: [''] }),
    'a provider outside the closed set': () =>
      mutated(preEnvelopeBoardSettings(), { provider: 'futureprovider' }),
    'a provider catalog naming a provider it has never met': () => mutated(preEnvelopeBoardSettings(), {
      providerModels: {
        ...preEnvelopeProviderModels(),
        futureprovider: { model: 'future/one', models: ['future/one'] },
      },
    }),
    'a provider catalog missing a live provider': () => mutated(preEnvelopeBoardSettings(), {
      providerModels: mutated(preEnvelopeProviderModels(), {}, ['codex']),
    }),
    'a catalog entry with a key outside its exact set': () => mutated(preEnvelopeBoardSettings(), {
      providerModels: mutated(preEnvelopeProviderModels(), {
        openrouter: { model: 'a/b', models: ['a/b'], pinned: true },
      }),
    }),
    'a catalog entry with an empty model name': () => mutated(preEnvelopeBoardSettings(), {
      providerModels: mutated(preEnvelopeProviderModels(), { openrouter: { model: '', models: ['a/b'] } }),
    }),
    'a catalog entry whose models are not names': () => mutated(preEnvelopeBoardSettings(), {
      providerModels: mutated(preEnvelopeProviderModels(), { openrouter: { model: 'a/b', models: [7] } }),
    }),
    'a catalog entry whose model is not in its own list': () => mutated(preEnvelopeBoardSettings(), {
      providerModels: mutated(preEnvelopeProviderModels(), { openrouter: { model: 'a/b', models: ['c/d'] } }),
    }),
    'a reasoning rung outside the closed set': () =>
      mutated(preEnvelopeBoardSettings(), { reasoningEffort: 'ultra' }),
    'a bag carrying no reasoning rung at all': () =>
      mutated(preEnvelopeBoardSettings(), {}, ['reasoningEffort']),
    'a system prompt that is not a string': () =>
      mutated(preEnvelopeBoardSettings(), { systemPrompt: 7 }),
    'a negative chain confirm threshold': () =>
      mutated(preEnvelopeBoardSettings(), { chainConfirmThreshold: -1 }),
    'a fractional chain confirm threshold': () =>
      mutated(preEnvelopeBoardSettings(), { chainConfirmThreshold: 1.5 }),
    'a compaction mode outside the closed set': () =>
      mutated(preEnvelopeBoardSettings(), { compactionMode: 'obsessive' }),
  }

  for (const [check, build] of Object.entries(BOARD_SETTINGS_REJECTIONS)) {
    it(`the frozen Board settings validator refuses ${check}`, () => {
      expect(() => validatePreEnvelopeBoardSettings(build(), '$settings'))
        .toThrow(PreEnvelopeBoardValidationError)
    })
  }
})

function preEnvelopeCard(): Record<string, unknown> {
  return {
    id: 'card-frozen',
    kind: 'note',
    createdBy: { actorId: 'actor-1' },
    lastModifiedBy: { actorId: 'actor-1' },
    title: 'A Note',
    headerColor: 'ink',
    headerFill: 'half',
    blocks: [{ id: 'block-1', text: 'body', kind: 'line' }],
    assets: [],
    linkPreview: { url: 'https://example.invalid/x' },
    compressionPrompt: 'shorter',
    model: 'a/b',
    conversationStyle: 'debate',
    conversationTurns: 2,
    fontSize: 'medium',
    source: { kind: 'paste' },
    agentic: true,
    zIndex: 3,
    position: { x: 1, y: 2 },
    size: { width: 10, height: 20 },
    groupId: 'group-1',
    meta: { reachMode: 'research', futurePanel: { collapsed: true } },
  }
}

function preEnvelopeBoard(): Record<string, unknown> {
  return {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    cards: [preEnvelopeCard()],
    connections: [],
    outputs: [],
    runs: [],
    highlights: [],
    highlightTags: [],
    intentLog: [],
    compactionSummaries: [],
    aiSettings: preEnvelopeBoardSettings(),
  }
}

function preEnvelopeIdea(): Record<string, unknown> {
  return {
    id: 'idea-frozen',
    name: 'Frozen',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastOpenedAt: '2026-01-01T00:00:00.000Z',
  }
}

function preEnvelopeBoardSettings(): Record<string, unknown> {
  return {
    model: 'a/b',
    models: ['a/b'],
    provider: 'openrouter',
    providerModels: preEnvelopeProviderModels(),
    reasoningEffort: 'medium',
    systemPrompt: 'be brief',
    chainConfirmThreshold: 3,
    compactionMode: 'when-needed',
  }
}

function preEnvelopeProviderModels(): Record<string, unknown> {
  return {
    openrouter: { model: 'a/b', models: ['a/b'] },
    'claude-code': { model: 'sonnet', models: ['sonnet'] },
    codex: { model: 'default', models: ['default'] },
    antigravity: { model: 'auto', models: ['auto'] },
  }
}

function mutated(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
  drop: readonly string[] = [],
): Record<string, unknown> {
  const built = { ...base, ...patch }
  for (const key of drop) delete built[key]
  return built
}

function foreignKeys(settings: object): Record<string, unknown> {
  return settings as Record<string, unknown>
}

function readAsPreviousBuild(card: unknown): string | NoteFontSize {
  const legacy = (card as { fontSize?: unknown }).fontSize
  return typeof legacy === 'string' ? legacy : DEFAULT_NOTE_FONT_SIZE
}

function corpusCase() {
  const found = profileFixtureCorpus.find((entry) => entry.id === 'settings-envelope-tolerant-read-input')
  if (!found) throw new Error('The settings-envelope corpus case is missing')
  return found.data as {
    expectedRuntimeDefaults: {
      reachMode: 'web'
      researchDepth: 'S'
      researchJob: null
      noteFontSize: 2
    }
    expectedBoardAiRuntimeDefaults: {
      reasoningEffort: 'medium'
      compactionMode: 'when-needed'
    }
    expectedMalformedOutcome: string
  }
}

function clone<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}
