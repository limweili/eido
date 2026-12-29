// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT,
  PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT,
  type InstalledProfileBridge,
  type ProfileRendererAgentBarrierAck,
  PROFILE_RENDERER_CHECKPOINT_ACK_EVENT,
  PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT,
  type ProfileRendererCheckpointAck,
} from '../../electron/profileBridgeContract'
import { cancelAiRun, runCard } from '../brain/runEngine'
import * as aiAccess from '../brain/aiAccess'
import { CARD_COMPACTION_SYSTEM_PROMPT } from '../brain/cardContextCompaction'
import { forgetCardNotesForTests, runFollowUp } from '../brain/followUpRunner'
import { recordModelWindow, resetModelWindowsForTests } from '../brain/modelWindows'
import { AiError, InterruptedAnswerError } from '../brain/openRouter'
import { researchJobOf } from '../brain/researchJobMeta'
import { restartHold } from '../shared/unsentWork'
import { rememberRunsLeftRunning } from './store/endedRuns'
import { projectBoardAt } from './timeline'
import {
  mergeGuiProfileProjectionFromLogical,
  type GuiProfileProjection,
  type ProfileGuiProjectionDependencies,
} from '../persistence/profileGuiProjection'
import { mergeGuiProfileSnapshot } from '../persistence/fixtures/mergeGuiProfileSnapshot'
import {
  hydrateProfileLogicalDocument,
  projectProfileSnapshot,
} from '../persistence/profileLogicalProjection'
import { registerProfileAgentMutationBarrierHandler } from '../desktop/profileAgentMutationBarrier'
import { createSeedMod, listModPartIdentities, remapModPartIdentities } from '../mods'
import { createCompleteProfileFixture } from '../persistence/fixtures/profileLogicalProjectionFixture'
import {
  profileServiceFailure,
  type ProfileRecoveryPointSummary,
  type ProfileSnapshot,
} from '../persistence/profileServiceContract'
import {
  createProfileRendererPersistence,
  ProfileRendererPersistenceError,
  type ProfileRendererHydration,
  type ProfileRendererPersistence,
  type ProfileRendererStateSink,
  registerProfileRendererCheckpointHandler,
} from './profileRendererPersistence'
import type { ProfileModOriginCompanion } from './profileModOrigins'
import {
  applyProfileRendererSaveStatus,
  captureCurrentProfileRendererCommitState,
  configureGraphApiCredential,
  configureGraphPersistence,
  freezeProfileRendererMutationAdmissionForUpdate,
  PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS,
  PACKAGED_PROFILE_CAPTURE_QUIET_MS,
  profileRendererCheckpointPersistence,
  resetGraphPersistenceForTests,
  useGraph,
  waitForActiveProfileTransition,
} from './store'
import type { InstalledKeychainBridge } from '../../electron/keychainBridgeContract'
import type { Card, IdeaSummary, SavedBoard } from './types'

const IDEA: IdeaSummary = {
  id: 'idea-main',
  name: 'Main Idea',
  createdAt: '2026-07-20T00:00:00.000Z',
  updatedAt: '2026-07-20T00:00:00.000Z',
  lastOpenedAt: '2026-07-20T00:00:00.000Z',
}

function board(cards: Card[] = []): SavedBoard {
  return {
    version: 1,
    cards,
    connections: [],
    outputs: [],
    runs: [],
    updatedAt: '2026-07-20T00:00:00.000Z',
  }
}

function v2ModCard(id: string): Card {
  return {
    id,
    kind: 'mod',
    blocks: [{ id: `block-${id}`, text: '' }],
    position: { x: 0, y: 0 },
    modV2: createSeedMod('slider', {
      createId: (role, ordinal) => `${id}-${role}-${ordinal}`,
    }),
  }
}

function hydration(input: Partial<ProfileRendererHydration> = {}): ProfileRendererHydration {
  const hydratedBoard = input.board ?? board()
  const idea = input.idea ?? IDEA
  return {
    intentActorId: input.intentActorId ?? 'actor-trusted-owner',
    idea,
    board: hydratedBoard,
    ideas: input.ideas ?? [idea],
    userModTemplates: input.userModTemplates ?? [],
    modOrigins: input.modOrigins ?? {},
  }
}

function fakePersistence(
  overrides: Partial<ProfileRendererPersistence> = {},
  applyHydrationOnConnect = true,
): ProfileRendererPersistence {
  const current = hydration()
  let sink: ProfileRendererStateSink | undefined
  const base: ProfileRendererPersistence = {
    connectStateSink: vi.fn((candidate) => {
      sink = candidate
    }),
    hydrate: vi.fn(async () => current),
    waitForProfileOperation: () => undefined,
    applyAuthoritativeSnapshot: vi.fn((snapshot) => ({
      status: 'applied' as const,
      revision: snapshot.revision,
    })),
    beginAuthoritativeMutation: vi.fn(async () => ({
      generation: 1,
      nativeGeneration: 1,
      revision: 2,
    })),
    sealAuthoritativeMutation: vi.fn(async () => ({
      generation: 1,
      nativeGeneration: 1,
      revision: 2,
    })),
    captureAuthoritativeMutationProgress: vi.fn(() => false),
    finishAuthoritativeMutation: vi.fn(async () => ({
      generation: 1,
      nativeGeneration: 1,
      revision: 2,
    })),
    stampModTemplate: vi.fn(() => {
      throw new Error('No stamped fixture was configured')
    }),
    schedule: vi.fn(() => 1),
    flush: vi.fn(async () => ({ generation: 1, nativeGeneration: 1, revision: 2 })),
    peekIdea: vi.fn(() => null),
    getCachedBoards: vi.fn(() => ({ [current.idea.id]: current.board })),
    loadIdea: vi.fn(async () => current),
    createOrdinaryIdea: vi.fn(async () => current),
    renameIdea: vi.fn(async () => current),
    renameCurrentIdea: vi.fn(async () => current),
    deleteIdea: vi.fn(async () => current),
    duplicateIdea: vi.fn(async () => ({
      receipt: {
        kind: 'duplicate-idea' as const,
        operationId: 'duplicate-operation',
        previousRevision: 1,
        revision: 2,
        targetIdeaId: current.idea.id,
        insertedRecordIds: [],
        importedAssetIds: [],
        replayed: false,
      },
      hydration: current,
    })),
    duplicateCurrentIdea: vi.fn(async () => ({
      receipt: {
        kind: 'duplicate-idea' as const,
        operationId: 'duplicate-operation',
        previousRevision: 1,
        revision: 2,
        targetIdeaId: current.idea.id,
        insertedRecordIds: [],
        importedAssetIds: [],
        replayed: false,
      },
      hydration: current,
    })),
    exportPortable: vi.fn(async () => ({ cancelled: true as const })),
    exportIdeaClosure: vi.fn(async () => ({ cancelled: true as const })),
    importIdeaClosure: vi.fn(async () => ({ cancelled: true as const })),
    restorePortableBackup: vi.fn(async () => ({ cancelled: true as const })),
    inspectRecovery: vi.fn(async () => ({
      mode: 'inspect' as const,
      currentRevision: 1,
      candidates: [],
      rejectedCandidateIds: [],
      quarantinedCurrentState: false as const,
    })),
    restoreRecovery: vi.fn(async () => ({
      receipt: {
        mode: 'restore' as const,
        selectedCandidateId: 'candidate-1',
        rejectedCandidateIds: [],
        quarantinedCurrentState: true,
        previousRevision: 1,
        revision: 2,
      },
      hydration: current,
    })),
    startFreshProfile: vi.fn(async () => ({
      receipt: {
        mode: 'start-fresh' as const,
        operationId: 'start-fresh-operation',
        previousRevision: 1,
        profileId: 'profile-fresh',
        revision: 0,
        quarantinedCurrentState: true,
      },
      hydration: current,
    })),
  }
  const merged = { ...base, ...overrides }
  const configuredConnect = merged.connectStateSink
  return {
    ...merged,
    connectStateSink: vi.fn((candidate) => {
      sink = candidate
      if (configuredConnect !== base.connectStateSink) configuredConnect(candidate)
      if (applyHydrationOnConnect) candidate.applyHydration(current)
    }),
    hydrate: vi.fn(async () => {
      const value = await merged.hydrate()
      sink?.applyHydration(value)
      sink?.admitHydration()
      return value
    }),
    duplicateIdea: vi.fn(async (sourceIdeaId, name) => {
      const value = overrides.duplicateIdea
        ? await merged.duplicateIdea(sourceIdeaId, name)
        : await merged.duplicateCurrentIdea(name)
      sink?.applyHydration(value.hydration)
      sink?.admitHydration()
      return value
    }),
    duplicateCurrentIdea: vi.fn(async (name) => {
      const value = await merged.duplicateCurrentIdea(name)
      sink?.applyHydration(value.hydration)
      sink?.admitHydration()
      return value
    }),
    importIdeaClosure: vi.fn(async (request) => {
      const value = await merged.importIdeaClosure(request)
      if (!('cancelled' in value)) {
        sink?.applyHydration(value.hydration)
        sink?.admitHydration()
      }
      return value
    }),
    restoreRecovery: vi.fn(async (candidateId) => {
      const value = await merged.restoreRecovery(candidateId)
      sink?.applyHydration(value.hydration, true)
      sink?.admitHydration()
      return value
    }),
  }
}

function configure(persistence: ProfileRendererPersistence): void {
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    highlights: [],
    highlightTags: [],
    compactionSummaries: [],
    intentLog: [],
    ideas: [IDEA],
    currentIdeaId: IDEA.id,
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    hydrated: true,
    saveState: 'saved',
    profileStartupState: 'ready',
    profileStartupError: null,
    recoveryCandidates: [],
    restoringRecoveryCandidateId: null,
    settings: { ...useGraph.getState().settings },
  })
}

describe('installed Profile store wiring', () => {
  beforeEach(() => {
    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    localStorage.clear()
  })

  afterEach(() => {
    resetGraphPersistenceForTests()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('rejects user mutation after the terminal update seal freezes admission', () => {
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))
    const before = useGraph.getState().cards

    freezeProfileRendererMutationAdmissionForUpdate()
    useGraph.getState().addCard('note', { x: 20, y: 30 })

    expect(useGraph.getState().cards).toEqual(before)
    expect(schedule).not.toHaveBeenCalled()
  })

  it('uses the hydrated actor for sequential packaged commits without consulting localStorage', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))

    useGraph.getState().addCard('note', { x: 20, y: 30 })
    useGraph.getState().addCard('note', { x: 40, y: 50 })

    expect(getItem).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(schedule).toHaveBeenCalledTimes(2)
    expect(schedule.mock.calls.map(([state]) => {
      const intentLog = state.board.intentLog
      return intentLog?.[intentLog.length - 1]?.actorId
    })).toEqual(['actor-trusted-owner', 'actor-trusted-owner'])
  })

  it('hydrates native idea.create with device defaults plus the active selected identity', async () => {
    const created = hydration({
      idea: { ...IDEA, id: 'idea-created-native' },
      board: board(),
      ideas: [{ ...IDEA, id: 'idea-created-native' }],
    })
    const createOrdinaryIdea = vi.fn(async () => created)
    configure(fakePersistence({ createOrdinaryIdea }))
    const selected = 'vendor/active-selected'
    useGraph.setState((state) => ({
      settings: {
        ...state.settings,
        provider: 'openrouter',
        model: selected,
        models: [selected],
        providerModels: {
          ...state.settings.providerModels!,
          openrouter: { model: selected, models: [selected] },
        },
        recommendedModelCatalog: ['openai/gpt-5.6-luna', 'google/gemini-3.7-flash'],
        recommendedModelCatalogExplicit: false,
      },
    }))

    await useGraph.getState().createIdea('Native defaults')

    expect(createOrdinaryIdea).toHaveBeenCalledWith('Native defaults')
    expect(useGraph.getState().settings.model).toBe(selected)
    expect(useGraph.getState().settings.models).toEqual([
      'openai/gpt-5.6-luna',
      'google/gemini-3.7-flash',
      selected,
    ])
    expect(useGraph.getState().settings.recommendedModelCatalog).toEqual([
      'openai/gpt-5.6-luna',
      'google/gemini-3.7-flash',
    ])
  })

  it('keeps packaged text input off the synchronous whole-Profile capture path', async () => {
    vi.useFakeTimers()
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    const flush = vi.fn<ProfileRendererPersistence['flush']>(async () => ({
      generation: 1,
      nativeGeneration: 1,
      revision: 2,
    }))
    configure(fakePersistence({ schedule, flush }))

    const totalCharacters = 135_000
    const cardCount = 27
    const textPerCard = Math.floor(totalCharacters / cardCount)
    const cards = Array.from({ length: cardCount }, (_, index): Card => ({
      id: `typing-latency-note-${index}`,
      kind: 'note',
      blocks: [{
        id: `typing-latency-block-${index}`,
        text: 'x'.repeat(index === cardCount - 1
          ? totalCharacters - textPerCard * (cardCount - 1)
          : textPerCard),
      }],
      position: { x: index * 20, y: index * 20 },
    }))
    const group: Card = {
      id: 'typing-latency-group',
      kind: 'group',
      title: 'Research group',
      blocks: [{ id: 'typing-latency-group-block', text: '' }],
      compressionPrompt: 'Initial compression prompt',
      position: { x: 800, y: 800 },
    }
    useGraph.setState({ cards: [...cards, group] })

    useGraph.getState().setCardText(cards[0]!.id, `${cards[0]!.blocks[0]!.text}a`)
    useGraph.getState().setCardText(cards[0]!.id, `${cards[0]!.blocks[0]!.text}ab`)
    useGraph.getState().setCardTitle(cards[0]!.id, 'Edited title')
    useGraph.getState().setGroupCompressionPrompt(group.id, 'Edited compression prompt')

    expect(schedule).not.toHaveBeenCalled()

    await vi.advanceTimersToNextFrame()
    await vi.advanceTimersByTimeAsync(PACKAGED_PROFILE_CAPTURE_QUIET_MS)
    expect(schedule).toHaveBeenCalledTimes(1)
    expect(schedule.mock.calls[0]?.[0].board.cards[0]?.blocks[0]?.text).toBe(
      `${cards[0]!.blocks[0]!.text}ab`,
    )
    expect(schedule.mock.calls[0]?.[0].board.cards[0]?.title).toBe('Edited title')
    expect(schedule.mock.calls[0]?.[0].board.cards.find((card) => card.id === group.id)).toMatchObject({
      compressionPrompt: 'Edited compression prompt',
    })

    useGraph.getState().setCardText(cards[0]!.id, `${cards[0]!.blocks[0]!.text}abc`)
    useGraph.getState().recordCardContentEdited(cards[0]!.id)
    expect(schedule).toHaveBeenCalledTimes(1)
    const intentLog = useGraph.getState().intentLog
    expect(intentLog[intentLog.length - 1]).toMatchObject({
      type: 'card.content.edited',
      cardId: cards[0]!.id,
    })
    await vi.advanceTimersToNextFrame()
    await vi.advanceTimersByTimeAsync(PACKAGED_PROFILE_CAPTURE_QUIET_MS - 1)
    expect(schedule).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(schedule).toHaveBeenCalledTimes(2)
    expect(schedule.mock.calls[1]?.[0].board.cards[0]?.blocks[0]?.text).toBe(
      `${cards[0]!.blocks[0]!.text}abc`,
    )

    useGraph.getState().setCardText(cards[0]!.id, `${cards[0]!.blocks[0]!.text}abcd`)
    const checkpoint = profileRendererCheckpointPersistence().flush()
    await vi.runAllTimersAsync()
    await checkpoint

    expect(schedule).toHaveBeenCalledTimes(3)
    expect(schedule.mock.calls[2]?.[0].board.cards[0]?.blocks[0]?.text).toBe(
      `${cards[0]!.blocks[0]!.text}abcd`,
    )
    expect(flush).toHaveBeenCalledOnce()
  })

  it('captures alternating text and geometry once after the global quiet window and enforces max-wait', async () => {
    vi.useFakeTimers()
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))

    const card: Card = {
      id: 'alternating-card',
      kind: 'note',
      blocks: [{ id: 'alternating-block', text: 'initial' }],
      position: { x: 0, y: 0 },
    }
    useGraph.setState({ cards: [card] })

    useGraph.getState().setCardText(card.id, 'first text')
    await vi.advanceTimersToNextFrame()
    await vi.advanceTimersByTimeAsync(Math.floor(PACKAGED_PROFILE_CAPTURE_QUIET_MS / 2))

    const beforeMove = structuredClone(useGraph.getState().cards)
    useGraph.getState().moveCard(card.id, { x: 120, y: 180 }, { recordHistory: false })
    useGraph.getState().recordCardStructuralChange(
      'moveCard',
      beforeMove,
      useGraph.getState().cards,
    )
    await vi.advanceTimersToNextFrame()
    await vi.advanceTimersByTimeAsync(Math.floor(PACKAGED_PROFILE_CAPTURE_QUIET_MS / 2))

    useGraph.getState().setCardText(card.id, 'latest text')
    await vi.advanceTimersToNextFrame()
    applyProfileRendererSaveStatus('saved')

    expect(useGraph.getState().saveState).not.toBe('saving')
    await vi.advanceTimersByTimeAsync(PACKAGED_PROFILE_CAPTURE_QUIET_MS - 1)
    expect(schedule).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(schedule).toHaveBeenCalledOnce()
    expect(schedule.mock.calls[0]![0].board.cards[0]).toEqual(
      expect.objectContaining({
        position: { x: 120, y: 180 },
        blocks: [expect.objectContaining({ text: 'latest text' })],
      }),
    )

    const stepMs = Math.floor(PACKAGED_PROFILE_CAPTURE_QUIET_MS / 2)
    const steps = Math.ceil(PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS / stepMs) + 1
    for (let i = 0; i < steps; i += 1) {
      useGraph.getState().setCardText(card.id, `typing-${i}`)
      await vi.advanceTimersByTimeAsync(stepMs)
    }
    expect(schedule.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('coalesces packaged Card gesture summaries until after the release paint', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate',
        'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
      ],
    })
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))

    const fixture = createCompleteProfileFixture()
    const fixtureBoard = fixture.snapshot.boards[fixture.snapshot.activeIdeaId]!
    const resultCard = structuredClone(fixtureBoard.cards.find((card) => card.kind === 'result')!)
    const resultOutput = structuredClone(
      fixtureBoard.outputs.find((output) => output.resultCardId === resultCard.id)!,
    )
    const longText = 'x'.repeat(1_000_000)
    let longTextReads = 0
    Object.defineProperty(resultOutput.versions[0]!, 'text', {
      configurable: true,
      enumerable: true,
      get() {
        longTextReads += 1
        return longText
      },
    })
    useGraph.setState({ cards: [resultCard], outputs: [resultOutput] })

    const firstStart = structuredClone(useGraph.getState().cards)
    longTextReads = 0
    useGraph.getState().moveCard(resultCard.id, { x: 180, y: 210 }, { recordHistory: false })
    const firstEnd = structuredClone(useGraph.getState().cards)
    useGraph.getState().recordCardStructuralChange('moveCard', firstStart, firstEnd)

    const secondStart = structuredClone(useGraph.getState().cards)
    useGraph.getState().moveCard(resultCard.id, { x: 260, y: 310 }, { recordHistory: false })
    useGraph.getState().recordCardStructuralChange(
      'moveCard',
      secondStart,
      useGraph.getState().cards,
    )

    expect(longTextReads).toBe(0)
    expect(schedule).not.toHaveBeenCalled()

    await vi.advanceTimersToNextFrame()
    expect(schedule).not.toHaveBeenCalled()
    await vi.runOnlyPendingTimersAsync()

    expect(schedule).toHaveBeenCalledOnce()
    expect(schedule.mock.calls[0]![0].board.cards[0]!.position).toEqual({ x: 260, y: 310 })
    expect(schedule.mock.calls[0]![0].board.outputs[0]!.versions[0]!.text).toHaveLength(1_000_000)
  })

  it('keeps a completed gesture capture alive across interrupted follow-on progress', async () => {
    vi.useFakeTimers()
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))

    const card: Card = {
      id: 'interrupted-gesture-card',
      kind: 'note',
      blocks: [{ id: 'interrupted-gesture-block', text: 'final' }],
      position: { x: 0, y: 0 },
    }
    useGraph.setState({ cards: [card] })
    const completedBefore = structuredClone(useGraph.getState().cards)
    useGraph.getState().moveCard(card.id, { x: 120, y: 180 }, { recordHistory: false })
    useGraph.getState().recordCardStructuralChange(
      'moveCard',
      completedBefore,
      useGraph.getState().cards,
    )
    expect(schedule).not.toHaveBeenCalled()

    useGraph.getState().moveCard(card.id, { x: 240, y: 300 }, { recordHistory: false })
    useGraph.getState().moveCard(card.id, { x: 120, y: 180 }, { recordHistory: false })

    await vi.advanceTimersToNextFrame()
    await vi.runOnlyPendingTimersAsync()

    expect(schedule).toHaveBeenCalledOnce()
    expect(schedule.mock.calls[0]![0].board.cards[0]!.position).toEqual({ x: 120, y: 180 })
  })

  it('uses the global quiet period when the renderer has no rAF scheduler', async () => {
    vi.useFakeTimers()
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))

    const originalRequestAnimationFrame = globalThis.requestAnimationFrame
    vi.stubGlobal('requestAnimationFrame', undefined)
    try {
      const card: Card = {
        id: 'fallback-gesture-card',
        kind: 'note',
        blocks: [{ id: 'fallback-gesture-block', text: 'final' }],
        position: { x: 0, y: 0 },
      }
      useGraph.setState({ cards: [card] })
      const before = structuredClone(useGraph.getState().cards)
      useGraph.getState().moveCard(card.id, { x: 120, y: 180 }, { recordHistory: false })
      useGraph.getState().recordCardStructuralChange(
        'moveCard',
        before,
        useGraph.getState().cards,
      )

      expect(schedule).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(PACKAGED_PROFILE_CAPTURE_QUIET_MS - 1)
      expect(schedule).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(schedule).toHaveBeenCalledOnce()
      expect(schedule.mock.calls[0]![0].board.cards[0]!.position).toEqual({ x: 120, y: 180 })
    } finally {
      vi.stubGlobal('requestAnimationFrame', originalRequestAnimationFrame)
    }
  })

  it('cancels deferred gesture capture when an immediate mutation is committed', async () => {
    vi.useFakeTimers()
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))

    const card: Card = {
      id: 'immediate-cancel-card',
      kind: 'note',
      blocks: [{ id: 'immediate-cancel-block', text: 'final' }],
      position: { x: 0, y: 0 },
    }
    useGraph.setState({ cards: [card] })
    const before = structuredClone(useGraph.getState().cards)
    useGraph.getState().moveCard(card.id, { x: 120, y: 180 }, { recordHistory: false })
    useGraph.getState().recordCardStructuralChange(
      'moveCard',
      before,
      useGraph.getState().cards,
    )
    expect(schedule).not.toHaveBeenCalled()

    const addedCardId = useGraph.getState().addCard('note', { x: 300, y: 340 })
    expect(schedule).toHaveBeenCalledOnce()
    expect(schedule.mock.calls[0]![0].board.cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: card.id, position: { x: 120, y: 180 } }),
        expect.objectContaining({ id: addedCardId }),
      ]),
    )

    await vi.advanceTimersByTimeAsync(3_000)
    await vi.runOnlyPendingTimersAsync()
    expect(schedule).toHaveBeenCalledOnce()
  })

  it('flushes deferred Card gesture geometry exactly at a Profile checkpoint', async () => {
    vi.useFakeTimers()
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    const flush = vi.fn<ProfileRendererPersistence['flush']>(async () => ({
      generation: 1,
      nativeGeneration: 1,
      revision: 2,
    }))
    configure(fakePersistence({ schedule, flush }))

    const fixture = createCompleteProfileFixture()
    const fixtureBoard = fixture.snapshot.boards[fixture.snapshot.activeIdeaId]!
    const resultCard = structuredClone(fixtureBoard.cards.find((card) => card.kind === 'result')!)
    const resultOutput = structuredClone(
      fixtureBoard.outputs.find((output) => output.resultCardId === resultCard.id)!,
    )
    resultOutput.versions[0]!.text = 'x'.repeat(1_000_000)
    useGraph.setState({ cards: [resultCard], outputs: [resultOutput] })

    const dragStart = structuredClone(useGraph.getState().cards)
    useGraph.getState().moveCard(resultCard.id, { x: 640, y: 480 }, { recordHistory: false })
    useGraph.getState().recordCardStructuralChange(
      'moveCard',
      dragStart,
      useGraph.getState().cards,
    )
    expect(schedule).not.toHaveBeenCalled()

    const checkpoint = profileRendererCheckpointPersistence().flush()
    expect(schedule).toHaveBeenCalledOnce()
    await checkpoint
    await vi.runAllTimersAsync()

    expect(schedule.mock.calls[0]![0].board.cards[0]!.position).toEqual({ x: 640, y: 480 })
    expect(schedule.mock.calls[0]![0].board.outputs[0]!.versions[0]!.text).toHaveLength(1_000_000)
    expect(schedule).toHaveBeenCalledOnce()
    expect(flush).toHaveBeenCalledOnce()
  })

  it('saves a real Ask result through the strict packaged Profile capture', async () => {
    const fixture = createCompleteProfileFixture()
    const snapshot = structuredClone(fixture.snapshot)
    const idea = snapshot.ideas.find((candidate) => candidate.id === 'idea-main')!
    const ask = snapshot.boards[idea.id]!.cards.find((card) => card.kind === 'askAi')!
    snapshot.boards[idea.id] = {
      version: 1,
      cards: [ask],
      connections: [],
      outputs: [],
      runs: [],
      intentLog: [],
      updatedAt: '2026-07-20T00:00:00.000Z',
    }
    snapshot.modInstances = []

    let nativeGeneration = 0
    let nativeRevision = snapshot.revision
    const commitGuiProjection = vi.fn(async (
      _projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0],
    ) => {
      nativeGeneration += 1
      nativeRevision += 1
      return {
        ok: true as const,
        value: {
          generation: nativeGeneration,
          revision: nativeRevision,
          durable: true as const,
          dirty: false as const,
        },
      }
    })
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot,
          acknowledgement: { epoch: 'epoch-ask-result', revision: snapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection,
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge
    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })

    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'synthetic-key', model: 'synthetic/model' },
    }))
    const outcome = await runCard(ask.id, {
      stream: async (_prompt, options) => {
        options.onChunk('Synthetic answer')
        return 'Synthetic answer'
      },
    })
    await persistence.flush()

    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    expect(useGraph.getState().saveState).toBe('saved')
    expect(commitGuiProjection).toHaveBeenCalled()
    expect(commitGuiProjection.mock.calls[commitGuiProjection.mock.calls.length - 1]![0].boardReplacements[idea.id])
      .toMatchObject({ outputs: [{ versions: [{ text: 'Synthetic answer' }] }] })
  })

  async function openLiveProfile(initial: ProfileSnapshot) {
    let currentSnapshot = initial
    let nativeGeneration = 0
    let nativeRevision = initial.revision
    const submitted: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: {
            epoch: `epoch-${currentSnapshot.revision}`,
            revision: currentSnapshot.revision,
          },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (
        projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0],
      ) => {
        submitted.push(projection)
        nativeGeneration += 1
        nativeRevision += 1
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge
    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    return {
      persistence,
      bridge,
      submitted,
      publish(snapshot: ProfileSnapshot) {
        currentSnapshot = snapshot
        nativeGeneration += 1
        nativeRevision = snapshot.revision
      },
    }
  }

  function newProfile(): ProfileSnapshot {
    return {
      ...createCompleteProfileFixture().snapshot,
      activeIdeaId: IDEA.id,
      ideas: [IDEA],
      boards: { [IDEA.id]: board() },
      modTemplates: [],
      modInstances: [],
    }
  }

  it('keeps the first live dry-run on a fresh Idea read-only through cancellation and flush', async () => {
    const initial = newProfile()
    const { persistence, bridge, submitted } = await openLiveProfile(initial)
    const capture = captureCurrentProfileRendererCommitState()
    expect(initial.boards[IDEA.id]!.aiSettings).toBeUndefined()
    expect(capture.board.aiSettings).toBeDefined()
    const checkpoint = { generation: 0, nativeGeneration: 0, revision: initial.revision }
    await expect(persistence.beginAuthoritativeMutation(capture)).resolves.toEqual(checkpoint)
    await expect(persistence.finishAuthoritativeMutation()).resolves.toEqual(checkpoint)
    await expect(profileRendererCheckpointPersistence().flush()).resolves.toEqual(checkpoint)
    expect(bridge.commitGuiProjection).not.toHaveBeenCalled()
    expect(useGraph.getState().saveState).toBe('saved')

    await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    useGraph.getState().setSystemPrompt('Real edit while held')
    expect(submitted).toHaveLength(0)
    await expect(persistence.finishAuthoritativeMutation()).resolves.toMatchObject({
      revision: initial.revision + 1,
    })
    expect(submitted).toHaveLength(1)
    expect(submitted[0]!.boardReplacements[IDEA.id]!.aiSettings?.systemPrompt)
      .toBe('Real edit while held')
  })

  it('flushes a pre-existing user edit once before a dry-run and retires its quiet timer', async () => {
    vi.useFakeTimers()
    const initial = newProfile()
    initial.boards[IDEA.id] = board([{
      id: 'note', kind: 'note', position: { x: 0, y: 0 },
      blocks: [{ id: 'note-block', text: 'Before' }],
    }])
    const { persistence, submitted } = await openLiveProfile(initial)
    useGraph.getState().setCardText('note', 'Before the barrier')
    expect(submitted).toHaveLength(0)
    const checkpoint = await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    expect(checkpoint.revision).toBe(initial.revision + 1)
    await expect(persistence.finishAuthoritativeMutation()).resolves.toEqual(checkpoint)
    await vi.runAllTimersAsync()
    await expect(persistence.flush()).resolves.toEqual(checkpoint)
    expect(submitted).toHaveLength(1)
    expect(submitted[0]!.boardReplacements[IDEA.id]!.cards[0]!.blocks[0]!.text)
      .toBe('Before the barrier')
  })

  it('keeps a live Group removal through unrelated canvas edits and a checkpoint', async () => {
    const initial = newProfile()
    const group: Card = {
      id: 'group', kind: 'group', position: { x: 0, y: 0 },
      size: { width: 500, height: 400 }, blocks: [{ id: 'group-block', text: '' }],
    }
    const note: Card = {
      id: 'member', kind: 'note', position: { x: 60, y: 60 },
      size: { width: 260, height: 180 }, blocks: [{ id: 'member-block', text: 'Note' }],
    }
    initial.boards[IDEA.id] = board([group, { ...note, groupId: group.id }])
    const { persistence, submitted, publish } = await openLiveProfile(initial)
    await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    const revision = initial.revision + 1
    const removed = { ...initial, revision, boards: { [IDEA.id]: board([group, note]) } }
    publish(removed)
    expect(persistence.applyAuthoritativeSnapshot(removed)).toEqual({ status: 'applied', revision })
    await persistence.finishAuthoritativeMutation()

    const other = useGraph.getState().addCard('note', { x: 800, y: 0 })
    useGraph.getState().moveCard(other, { x: 900, y: 40 })
    useGraph.getState().setCardSize(other, { width: 300, height: 180 })
    await profileRendererCheckpointPersistence().flush()
    const saved = submitted[submitted.length - 1]!.boardReplacements[IDEA.id]!
    expect(saved.cards.find((card) => card.id === note.id)).toEqual(note)
    expect(useGraph.getState().graph().cardById(note.id)).toEqual(note)

    useGraph.getState().moveCard(note.id, { x: 70, y: 70 })
    await profileRendererCheckpointPersistence().flush()
    expect(useGraph.getState().graph().cardById(note.id)?.groupId).toBe(group.id)
  })

  it('keeps a live Agent create at one revision through layout until the user resizes', async () => {
    const initial = newProfile()
    const { persistence, submitted, publish } = await openLiveProfile(initial)
    const agent = { kind: 'agent' as const, client: 'codex', sessionId: 'live-create' }
    const card: Card = {
      id: 'created', kind: 'note', position: { x: 30, y: 10 },
      blocks: [{ id: 'block-created', text: 'Agent note' }],
      createdBy: agent, lastModifiedBy: agent,
    }
    await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    const revision = initial.revision + 1
    const created = { ...initial, revision, boards: { [IDEA.id]: board([card]) } }
    publish(created)
    expect(persistence.applyAuthoritativeSnapshot(created)).toEqual({ status: 'applied', revision })
    await expect(persistence.finishAuthoritativeMutation()).resolves.toMatchObject({ revision })

    const measured = { id: card.id, size: { width: 260, height: 180 } }
    useGraph.getState().adoptRenderedCardSizes([measured])
    useGraph.getState().adoptRenderedCardSizes([measured])
    expect(useGraph.getState().cards).toEqual([card])
    expect(captureCurrentProfileRendererCommitState().board.cards).toEqual([card])
    await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    await expect(persistence.finishAuthoritativeMutation()).resolves.toMatchObject({ revision })
    expect(submitted).toHaveLength(0)

    const size = { width: 500, height: 300 }
    useGraph.getState().setCardSize(card.id, size)
    useGraph.getState().adoptRenderedCardSizes([measured])
    await expect(persistence.flush()).resolves.toMatchObject({ revision: revision + 1 })
    expect(submitted).toHaveLength(1)
    expect(submitted[0]!.boardReplacements[IDEA.id]).toMatchObject({
      cards: [{ size, createdBy: agent, lastModifiedBy: { kind: 'user' } }],
      intentLog: [{ type: 'card.resized', cardId: card.id }],
    })
  })

  it('adopts only a new local footprint in a batch with auto-sized Profile Cards', async () => {
    const initial = newProfile()
    const legacy: Card = {
      id: 'legacy', kind: 'note', position: { x: 0, y: 0 },
      blocks: [{ id: 'legacy-block', text: 'Loaded note' }],
    }
    const edited: Card = {
      id: 'edited', kind: 'note', position: { x: 400, y: 0 },
      blocks: [{ id: 'edited-block', text: 'Agent edit' }],
      lastModifiedBy: { kind: 'agent', client: 'codex', sessionId: 'latest-agent' },
    }
    initial.boards[IDEA.id] = board([legacy, edited])
    const { persistence, submitted } = await openLiveProfile(initial)
    const size = { width: 270, height: 180 }
    const loaded = [legacy, edited].map(({ id }) => ({ id, size }))
    useGraph.getState().adoptRenderedCardSizes(loaded)
    await expect(persistence.flush()).resolves.toMatchObject({ revision: initial.revision })
    expect(submitted).toHaveLength(0)

    const id = useGraph.getState().addCard('note', { x: 800, y: 0 })
    await persistence.flush()
    const measurements = [...loaded, { id, size }]
    useGraph.getState().adoptRenderedCardSizes(measurements)
    useGraph.getState().adoptRenderedCardSizes(measurements)
    await expect(persistence.flush()).resolves.toMatchObject({ revision: initial.revision + 2 })
    expect(submitted).toHaveLength(2)
    expect(submitted[1]!.boardReplacements[IDEA.id]!.cards)
      .toEqual([legacy, edited, expect.objectContaining({ id, size })])
  })

  it('preserves a streamed chunk that arrives after a live Agent barrier begins', async () => {
    const initial = structuredClone(createCompleteProfileFixture().snapshot)
    const ideaId = initial.activeIdeaId
    const initialBoard = initial.boards[ideaId]!
    const version = initialBoard.outputs[0]!.versions[0]!
    const activeRun = initialBoard.runs.find((run) => run.producedVersionId === version.id)
    if (activeRun) {
      activeRun.status = 'running'
      delete activeRun.finishedAt
      initialBoard.intentLog = initialBoard.intentLog?.filter(({ type }) => type !== 'run.completed')
    }
    const streamedChunk = ' streamed after begin'
    const { persistence, bridge, submitted, publish } = await openLiveProfile(initial)
    const target = new EventTarget()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const terminalFailures: Error[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    const dispose = registerProfileAgentMutationBarrierHandler(
      target,
      bridge,
      persistence,
      captureCurrentProfileRendererCommitState,
      {
        maxApplyAttempts: 1,
        waitForRetry: async () => undefined,
        onTerminalFailure: (error) => terminalFailures.push(error),
      },
    )

    target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
      detail: { token: 'stream-race', phase: 'begin' },
    }))
    await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
      candidate.token === 'stream-race' && candidate.phase === 'begin' && candidate.ok
    ))).toBeDefined())
    const began = acknowledgements.find((candidate) => (
      candidate.token === 'stream-race' && candidate.phase === 'begin' && candidate.ok
    ))
    if (!began || began.phase !== 'begin' || !began.ok) {
      throw new Error('Synthetic live Agent barrier did not begin')
    }

    useGraph.getState().appendVersionText(version.id, streamedChunk)
    const agentCard: Card = {
      id: 'card-agent-after-stream',
      kind: 'note',
      position: { x: 800, y: 100 },
      blocks: [{ id: 'block-agent-after-stream', text: 'Agent mutation' }],
      createdBy: { kind: 'agent', client: 'codex', sessionId: 'synthetic-live' },
      lastModifiedBy: { kind: 'agent', client: 'codex', sessionId: 'synthetic-live' },
    }
    const currentSnapshot = {
      ...initial,
      revision: began.revision + 1,
      boards: {
        ...initial.boards,
        [ideaId]: {
          ...initialBoard,
          cards: [...initialBoard.cards, agentCard],
          updatedAt: '2026-07-22T00:01:00.000Z',
        },
      },
    }
    publish(currentSnapshot)
    target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
      detail: { token: 'stream-race', phase: 'complete', revision: currentSnapshot.revision },
    }))
    await vi.waitFor(() => expect(acknowledgements.some((candidate) => (
      candidate.token === 'stream-race' && candidate.phase === 'complete'
    ))).toBe(true))

    expect(acknowledgements).toContainEqual({
      token: 'stream-race', phase: 'complete', ok: true,
    })
    expect(terminalFailures).toEqual([])
    expect(useGraph.getState().outputs[0]!.versions[0]!.text).toBe(
      `${version.text}${streamedChunk}`,
    )
    expect(useGraph.getState().cards).toContainEqual(agentCard)
    const finalSubmittedBoard = submitted[submitted.length - 1]!.boardReplacements[ideaId]!
    expect(finalSubmittedBoard.cards).toContainEqual(agentCard)
    expect(finalSubmittedBoard.outputs
      .flatMap((output) => output.versions)
      .find((candidate) => candidate.id === version.id)?.text).toBe(
      `${version.text}${streamedChunk}`,
    )
    dispose()
  })

  it('hydrates and writes the packaged API key only through the protected bridge', async () => {
    localStorage.setItem('eido-v3-settings', JSON.stringify({
      apiKey: 'sk-legacy',
      theme: 'dark',
    }))
    const bridge: InstalledKeychainBridge = {
      get: vi.fn(async () => ({ ok: true, value: { apiKey: 'sk-protected' } } as const)),
      set: vi.fn(async () => ({ ok: true, value: { stored: true } } as const)),
      clear: vi.fn(async () => ({ ok: true, value: { cleared: true } } as const)),
      migrateLegacy: vi.fn(async () => ({ ok: true, value: { migrated: true } } as const)),
    }
    configure(fakePersistence())

    await configureGraphApiCredential('packaged-profile', bridge, localStorage)

    expect(bridge.migrateLegacy).toHaveBeenCalledWith('sk-legacy')
    expect(useGraph.getState().settings.apiKey).toBe('sk-protected')
    expect(JSON.parse(localStorage.getItem('eido-v3-settings') ?? '{}')).toEqual({ theme: 'dark' })
    expect(bridge.clear).not.toHaveBeenCalled()

    await useGraph.getState().setApiKey('sk-next')
    expect(bridge.set).toHaveBeenCalledWith('sk-next')
    expect(useGraph.getState().settings.apiKey).toBe('sk-next')

    await useGraph.getState().setApiKey('')
    expect(bridge.clear).toHaveBeenCalledWith()
    expect(useGraph.getState().settings.apiKey).toBe('')
    expect(JSON.parse(localStorage.getItem('eido-v3-settings') ?? '{}')).toEqual({ theme: 'dark' })
  })

  it('installs the hydrated actor before a ready observer can commit', async () => {
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }, false))
    useGraph.setState({
      cards: [],
      intentLog: [],
      hydrated: false,
      profileStartupState: 'idle',
    })
    const unsubscribe = useGraph.subscribe((state, previous) => {
      if (previous.profileStartupState !== 'ready' && state.profileStartupState === 'ready') {
        state.addCard('note', { x: 20, y: 30 })
      }
    })

    await useGraph.getState().hydrate()
    unsubscribe()

    expect(schedule).toHaveBeenCalledOnce()
    const intentLog = schedule.mock.calls[0]![0].board.intentLog
    expect(intentLog?.[intentLog.length - 1]?.actorId).toBe('actor-trusted-owner')
  })

  it.each([
    ['whitespace', '   '],
    ['multibyte byte overflow', 'é'.repeat(257)],
  ])('rejects a %s actor before applying or admitting native hydration', (_case, intentActorId) => {
    let sink: ProfileRendererStateSink | undefined
    configure(fakePersistence({
      connectStateSink: vi.fn((candidate) => {
        sink = candidate
      }),
    }, false))
    useGraph.setState({ hydrated: false, profileStartupState: 'loading' })

    expect(() => sink!.applyHydration(hydration({ intentActorId }))).toThrow(
      'Packaged Profile Intent actor identity is invalid',
    )
    expect(useGraph.getState()).toMatchObject({
      hydrated: false,
      profileStartupState: 'loading',
    })
  })

  it('schedules packaged mutations immediately and restages the exact direct origin on reintroduction', () => {
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))

    const source = v2ModCard('mod-source-reintroduction')
    useGraph.setState({ cards: [source] })
    const [cardId] = useGraph.getState().duplicateCard(source.id)
    const firstOrigin = schedule.mock.calls[0]![0].newModOrigins[cardId!]

    expect(firstOrigin).toMatchObject({ kind: 'direct', instanceId: expect.any(String) })
    expect(schedule.mock.calls[0]![0].board.cards.some((card) => card.id === cardId)).toBe(true)

    useGraph.getState().undo()
    expect(schedule.mock.calls[1]![0].newModOrigins).toEqual({})
    useGraph.getState().redo()
    expect(schedule.mock.calls[2]![0].newModOrigins[cardId!]).toBe(firstOrigin)

    useGraph.getState().deleteCard(cardId)
    expect(schedule.mock.calls[3]![0].newModOrigins).toEqual({})
    useGraph.getState().undo()
    expect(schedule.mock.calls[4]![0].newModOrigins[cardId!]).toBe(firstOrigin)
  })

  it('saves once when a selection is deleted and restages every Mod origin on undo', () => {
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))
    const agent = { kind: 'agent', client: 'codex', sessionId: 'agent-session' } as const
    const sources = [v2ModCard('mod-a'), v2ModCard('mod-b')]
    useGraph.setState({ cards: sources })
    const copies = useGraph.getState().duplicateCards(sources.map((card) => card.id))
    const origins = schedule.mock.calls[0]![0].newModOrigins
    useGraph.setState({
      cards: useGraph.getState().cards.map((card) => ({ ...card, createdBy: agent, lastModifiedBy: agent })),
    })
    schedule.mockClear()

    useGraph.getState().deleteCardsAndConnections(copies, [])
    expect(schedule).toHaveBeenCalledOnce()
    expect(schedule.mock.calls[0]![0].board.cards.map((card) => card.id)).toEqual(['mod-a', 'mod-b'])
    expect(schedule.mock.calls[0]![0].newModOrigins).toEqual({})

    useGraph.getState().undo()
    expect(schedule).toHaveBeenCalledTimes(2)
    expect(copies).toHaveLength(2)
    for (const id of copies) expect(schedule.mock.calls[1]![0].newModOrigins[id]).toBe(origins[id])
  })

  it('refuses to delete a selection while edits are frozen', () => {
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))
    useGraph.setState({ cards: [v2ModCard('mod-a'), v2ModCard('mod-b')], selectedCardIds: ['mod-a', 'mod-b'] })

    freezeProfileRendererMutationAdmissionForUpdate()
    useGraph.getState().deleteCardsAndConnections(['mod-a', 'mod-b'], [])

    expect(useGraph.getState().cards).toHaveLength(2)
    expect(useGraph.getState().selectedCardIds).toEqual(['mod-a', 'mod-b'])
    expect(schedule).not.toHaveBeenCalled()
  })

  it.each([
    ['direct', { kind: 'direct', instanceId: 'mod-instance-native-existing' } as const],
    ['stamped', {
      kind: 'stamped',
      instanceId: 'mod-instance-native-existing',
      sourceTemplateId: 'template-native',
      sourceTemplateVersion: 4,
      sourceToInstanceIdMap: {
        mod: { sourceId: 'template-native', instanceId: 'mod-instance-native-existing' },
        controls: [
          { sourceId: 'template-item-0', instanceId: 'native-item-0' },
          { sourceId: 'template-item-1', instanceId: 'native-item-1' },
        ],
      },
    } as const],
  ])('restages a %s Mod origin loaded from native state after delete and undo', (_kind, origin) => {
    let sink: ProfileRendererStateSink | undefined
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({
      schedule,
      connectStateSink: vi.fn((candidate) => {
        sink = candidate
      }),
    }))
    const loadedCard: Card = {
      id: 'card-native-existing',
      kind: 'mod',
      blocks: [{ id: 'block-native-existing', text: '' }],
      position: { x: 0, y: 0 },
      modV2: createSeedMod('slider', {
        createId: (role, ordinal) => `native-${role}-${ordinal}`,
      }),
    }
    sink!.applyHydration(hydration({
      board: board([loadedCard]),
      modOrigins: { [loadedCard.id]: origin },
    }))

    useGraph.getState().deleteCard(loadedCard.id)
    expect(schedule.mock.calls[0]![0].newModOrigins).toEqual({})
    useGraph.getState().undo()

    expect(schedule.mock.calls[1]![0].newModOrigins[loadedCard.id]).toBe(origin)
  })

  it('revokes packaged mutation admission immediately on an explicit terminal projection', () => {
    let sink: ProfileRendererStateSink | undefined
    configure(fakePersistence({
      connectStateSink: vi.fn((candidate) => {
        sink = candidate
      }),
    }))

    sink!.applyTerminalFailure({
      kind: 'terminal',
      error: new ProfileRendererPersistenceError('synthetic utility loss'),
    })

    expect(useGraph.getState()).toMatchObject({
      hydrated: false,
      profileStartupState: 'failed',
      saveState: 'failed',
    })
    expect(useGraph.getState().addCard('note', { x: 0, y: 0 })).toBe('')
    expect(useGraph.getState().cards).toEqual([])
  })

  it('keeps a staged origin until the quiet capture schedule accepts', async () => {
    vi.useFakeTimers()
    const captured: Parameters<ProfileRendererPersistence['schedule']>[0][] = []
    const schedule = vi.fn((state: Parameters<ProfileRendererPersistence['schedule']>[0]) => {
      captured.push(state)
      if (captured.length === 1) throw new Error('synthetic admission failure')
      return captured.length
    })
    configure(fakePersistence({ schedule }))

    const source = v2ModCard('mod-source-retry')
    useGraph.setState({ cards: [source] })
    const [cardId] = useGraph.getState().duplicateCard(source.id)
    expect(useGraph.getState().saveState).toBe('failed')

    useGraph.getState().setCardTitle(cardId!, 'Accepted on retry')
    expect(captured).toHaveLength(1)

    await vi.advanceTimersToNextFrame()
    await vi.advanceTimersByTimeAsync(3_000)

    expect(captured[1]!.newModOrigins[cardId!]).toMatchObject({
      kind: 'direct',
      instanceId: expect.any(String),
    })
  })

  it('captures duplicate and paste Mods as fresh direct instances', () => {
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    configure(fakePersistence({ schedule }))
    const semanticProjection = (mod: NonNullable<Card['modV2']>) => (
      remapModPartIdentities(mod, ({ ordinal }) => `semantic-part-${ordinal}`).value
    )
    const source: Card = {
      id: 'mod-card-source',
      kind: 'mod',
      blocks: [{ id: 'block-source', text: '' }],
      position: { x: 0, y: 0 },
      modV2: createSeedMod('slider', {
        title: 'SOURCE',
        createId: (role, ordinal) => `source-${role}-${ordinal}`,
      }),
    }
    useGraph.setState({ cards: [source] })
    const sourcePartIds = new Set(
      listModPartIdentities(source.modV2!).map(({ sourceId }) => sourceId),
    )

    const [duplicateId] = useGraph.getState().duplicateCard(source.id)
    const duplicate = useGraph.getState().cards.find((card) => card.id === duplicateId)!
    const duplicateCommit = schedule.mock.calls[schedule.mock.calls.length - 1]![0]
    const duplicatePartIds = listModPartIdentities(duplicate.modV2!).map(({ sourceId }) => sourceId)
    expect(semanticProjection(duplicate.modV2!)).toEqual(semanticProjection(source.modV2!))
    expect(duplicatePartIds).not.toHaveLength(0)
    expect(duplicatePartIds.every((id) => !sourcePartIds.has(id))).toBe(true)
    expect(duplicateCommit.newModOrigins[duplicate.id]).toMatchObject({
      kind: 'direct',
      instanceId: expect.any(String),
    })

    useGraph.getState().copyCards([source.id])
    const [pasteId] = useGraph.getState().pasteCards({ x: 300, y: 200 })
    const pasted = useGraph.getState().cards.find((card) => card.id === pasteId)!
    const pasteCommit = schedule.mock.calls[schedule.mock.calls.length - 1]![0]
    const usedPartIds = new Set([...sourcePartIds, ...duplicatePartIds])
    const pastedPartIds = listModPartIdentities(pasted.modV2!).map(({ sourceId }) => sourceId)
    expect(semanticProjection(pasted.modV2!)).toEqual(semanticProjection(source.modV2!))
    expect(pastedPartIds).not.toHaveLength(0)
    expect(pastedPartIds.every((id) => !usedPartIds.has(id))).toBe(true)
    expect(pasteCommit.newModOrigins[pasted.id]).toMatchObject({
      kind: 'direct',
      instanceId: expect.any(String),
    })
  })

  it('uses the native template stamp and never writes the packaged Mod catalog to localStorage', () => {
    const stampedMod = createSeedMod('pad', {
      title: 'STAMPED',
      createId: (role, ordinal) => `stamped-${role}-${ordinal}`,
    })
    const stampedParts = listModPartIdentities(stampedMod)
    const companion: ProfileModOriginCompanion = Object.freeze({
      mod: stampedMod,
      origin: Object.freeze({
        kind: 'stamped',
        instanceId: 'mod-instance-stamped',
        sourceTemplateId: 'template-native',
        sourceTemplateVersion: 4,
        sourceToInstanceIdMap: {
          mod: { sourceId: 'template-native', instanceId: 'mod-instance-stamped' },
          controls: stampedParts.map((part) => ({
            sourceId: `template-${part.role}-${part.ordinal}`,
            instanceId: part.sourceId,
          })),
        },
      }),
    })
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    const stampModTemplate = vi.fn(() => companion)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    configure(fakePersistence({ schedule, stampModTemplate }))

    const cardId = useGraph.getState().addModFromLibrary('template-native', { x: 40, y: 50 })

    expect(cardId).toBeTruthy()
    expect(stampModTemplate).toHaveBeenCalledWith('template-native')
    expect(schedule.mock.calls[0]![0].newModOrigins[cardId!]).toBe(companion.origin)
    expect(setItem).not.toHaveBeenCalled()
  })

  it('settles and schedules the source Board before native Duplicate enters lifecycle preflush', async () => {
    const order: string[] = []
    const targetIdea = { ...IDEA, id: 'idea-copy', name: 'Main Idea copy' }
    const settledTarget = hydration({ idea: targetIdea, ideas: [IDEA, targetIdea] })
    const schedule = vi.fn((state: Parameters<ProfileRendererPersistence['schedule']>[0]) => {
      order.push(`schedule:${state.board.outputs[0]?.versions[0]?.followUpThread?.messages[0]?.status}`)
      return 1
    })
    const duplicateCurrentIdea = vi.fn(async () => {
      order.push('duplicate')
      return {
        receipt: {
          kind: 'duplicate-idea' as const,
          operationId: 'duplicate-operation',
          previousRevision: 1,
          revision: 2,
          targetIdeaId: targetIdea.id,
          insertedRecordIds: [],
          importedAssetIds: [],
          replayed: false,
        },
        hydration: settledTarget,
      }
    })
    configure(fakePersistence({ schedule, duplicateCurrentIdea }))
    useGraph.setState({
      outputs: [{
        id: 'output-1',
        resultCardId: 'result-1',
        chosenVersionId: 'version-1',
        versions: [{
          id: 'version-1',
          number: 1,
          text: 'Partial',
          createdAt: '2026-07-20T00:00:00.000Z',
          fromRunId: 'run-1',
          followUpThread: {
            messages: [{
              id: 'message-1',
              role: 'assistant',
              text: 'Still writing',
              createdAt: '2026-07-20T00:00:00.000Z',
              status: 'streaming',
            }],
          },
        }],
      }],
    })

    await useGraph.getState().duplicateCurrentIdea('Main Idea copy')

    expect(order).toEqual(['schedule:stopped', 'duplicate'])
    expect(useGraph.getState().currentIdeaId).toBe(targetIdea.id)
  })

  it('installs authoritative state synchronously while mutation stays closed until admission', async () => {
    resetGraphPersistenceForTests()
    let sink: ProfileRendererStateSink | undefined
    const nativeBoard = board([{
      id: 'card-native-hydration',
      kind: 'mod',
      blocks: [{ id: 'block-native-hydration', text: '' }],
      position: { x: 0, y: 0 },
      modV2: createSeedMod('switch', {
        title: 'NATIVE HYDRATION',
        createId: (role, ordinal) => `hydrated-${role}-${ordinal}`,
      }),
    }])
    const nativeHydration = hydration({
      board: nativeBoard,
      modOrigins: {
        'card-native-hydration': {
          kind: 'direct',
          instanceId: 'mod-instance-native-hydration',
        },
      },
    })
    const hydrate = vi.fn(async () => {
      expect(sink!.applyHydration(nativeHydration)).toBeUndefined()
      expect(useGraph.getState()).toMatchObject({
        hydrated: false,
        profileStartupState: 'loading',
        cards: nativeBoard.cards,
      })
      expect(useGraph.getState().addCard('note', { x: 10, y: 10 })).toBeTruthy()
      expect(useGraph.getState().cards).toEqual(nativeBoard.cards)
      expect(sink!.admitHydration()).toBeUndefined()
      expect(useGraph.getState()).toMatchObject({
        hydrated: true,
        profileStartupState: 'ready',
      })
      return nativeHydration
    })
    configureGraphPersistence({
      kind: 'packaged-profile',
      persistence: fakePersistence({
        hydrate,
        connectStateSink: vi.fn((candidate) => {
          sink = candidate
        }),
      }),
    })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle', cards: [] })

    await useGraph.getState().hydrate()

    expect(hydrate).toHaveBeenCalledOnce()
  })

  it('applies native hydration and enters constrained recovery without trying a legacy backend', async () => {
    resetGraphPersistenceForTests()
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    const candidate: ProfileRecoveryPointSummary = {
      id: 'candidate-1',
      recordVersion: 2,
      revision: 7,
      verified: true,
      createdAt: '2026-07-19T00:00:00.000Z',
    }
    const nativeTemplate = {
      templateId: 'native-template',
      mod: createSeedMod('radar', {
        title: 'NATIVE',
        createId: (role, ordinal) => `recovered-${role}-${ordinal}`,
      }),
    }
    const hydrate = vi.fn(async () => {
      throw new ProfileRendererPersistenceError(
        'Profile recovery is required',
        profileServiceFailure('corrupt-or-recovery-required'),
      )
    })
    const inspectRecovery = vi.fn(async () => ({
      mode: 'inspect' as const,
      currentRevision: 7,
      candidates: [candidate],
      rejectedCandidateIds: [],
      quarantinedCurrentState: false as const,
    }))
    const restored = hydration({ userModTemplates: [nativeTemplate] })
    const restoreRecovery = vi.fn(async () => ({
      receipt: {
        mode: 'restore' as const,
        selectedCandidateId: candidate.id,
        rejectedCandidateIds: [],
        quarantinedCurrentState: true,
        previousRevision: 7,
        revision: 8,
      },
      hydration: restored,
    }))
    configureGraphPersistence({
      kind: 'packaged-profile',
      persistence: fakePersistence({ hydrate, inspectRecovery, restoreRecovery }),
    })

    await useGraph.getState().hydrate()
    expect(useGraph.getState()).toMatchObject({
      hydrated: false,
      profileStartupState: 'recovery-required',
      recoveryCandidates: [candidate],
    })

    await useGraph.getState().restoreProfileRecovery(candidate.id)
    expect(restoreRecovery).toHaveBeenCalledWith(candidate.id)
    expect(useGraph.getState()).toMatchObject({
      hydrated: true,
      profileStartupState: 'ready',
      currentIdeaId: IDEA.id,
    })
    expect(useGraph.getState().settings.profileModLibrary).toEqual([nativeTemplate])
  })

  it('stays on the repair screen when a backup file fails or is not chosen, and opens when one works', async () => {
    resetGraphPersistenceForTests()
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    let sink: ProfileRendererStateSink | undefined
    const restored = hydration()
    const restorePortableBackup = vi.fn<ProfileRendererPersistence['restorePortableBackup']>()
      .mockRejectedValueOnce(new Error('synthetic unreadable backup'))
      .mockResolvedValueOnce({ cancelled: true })
      .mockImplementationOnce(async () => {
        sink!.applyHydration(restored, true)
        sink!.admitHydration()
        return { hydration: restored } as never
      })
    configureGraphPersistence({
      kind: 'packaged-profile',
      persistence: fakePersistence({
        connectStateSink: vi.fn((candidate) => { sink = candidate }),
        hydrate: vi.fn(async () => {
          throw new ProfileRendererPersistenceError(
            'Profile recovery is required',
            profileServiceFailure('corrupt-or-recovery-required'),
          )
        }),
        restorePortableBackup,
      }),
    })
    await useGraph.getState().hydrate()

    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(false)
    expect(useGraph.getState()).toMatchObject({
      hydrated: false, profileStartupState: 'recovery-required', profileStartupErrorKind: 'restore-backup',
    })
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(false)
    expect(useGraph.getState()).toMatchObject({
      hydrated: false, profileStartupState: 'recovery-required', profileStartupErrorKind: null,
    })
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(true)
    expect(useGraph.getState()).toMatchObject({ hydrated: true, profileStartupState: 'ready' })
  })

  it('lists only verified copies and restores the chosen one while Boards are open', async () => {
    const copy = (id: string, verified: boolean): ProfileRecoveryPointSummary => ({
      id, verified, recordVersion: 2, revision: 1, createdAt: '2026-07-19T00:00:00.000Z',
    })
    const base = fakePersistence()
    const restoreRecovery = vi.fn(base.restoreRecovery)
    configure(fakePersistence({
      inspectRecovery: vi.fn(async () => ({
        mode: 'inspect' as const,
        currentRevision: 1,
        candidates: [copy('good', true), copy('bad', false)],
        rejectedCandidateIds: [],
        quarantinedCurrentState: false as const,
      })),
      restoreRecovery,
    }))

    expect((await useGraph.getState().listEarlierCopies()).map(({ id }) => id)).toEqual(['good'])
    expect(await useGraph.getState().restoreEarlierCopy('good')).toBe(true)
    expect(restoreRecovery).toHaveBeenCalledWith('good')
    restoreRecovery.mockRejectedValueOnce(new Error('synthetic'))
    expect(await useGraph.getState().restoreEarlierCopy('good')).toBe(false)
    expect(useGraph.getState().profileStartupState).toBe('ready')
  })

  it('captures checkpoint state from the live store instead of a bootstrap closure', () => {
    configure(fakePersistence())
    useGraph.setState({ cards: [] })
    const first = captureCurrentProfileRendererCommitState()
    useGraph.setState({
      cards: [{
        id: 'note-live',
        kind: 'note',
        blocks: [{ id: 'block-live', text: 'Newest state' }],
        position: { x: 10, y: 20 },
      }],
    })

    const second = captureCurrentProfileRendererCommitState()

    expect(first.board.cards).toEqual([])
    expect(second.board.cards[0]?.blocks[0]?.text).toBe('Newest state')
  })

  it('preserves session Mod origins for undo when full backup restore is cancelled', async () => {
    let sink: ProfileRendererStateSink | undefined
    const schedule = vi.fn<ProfileRendererPersistence['schedule']>(() => 1)
    const restorePortableBackup = vi.fn(async () => ({ cancelled: true as const }))
    const directMod = createSeedMod('switch', {
      createId: (role, ordinal) => `cancel-mod-${role}-${ordinal}`,
    })
    const modOrigin = { kind: 'direct' as const, instanceId: 'mod-instance-cancel-test' }
    const modCard: Card = {
      id: 'card-mod-cancel-undo',
      kind: 'mod',
      blocks: [{ id: 'block-mod-cancel', text: 'Mod card' }],
      position: { x: 10, y: 20 },
      modV2: directMod,
    }
    configure(fakePersistence({
      connectStateSink: vi.fn((candidate) => {
        sink = candidate
      }),
      schedule,
      restorePortableBackup,
    }))
    sink!.applyHydration(hydration({
      board: board([modCard]),
      modOrigins: { [modCard.id]: modOrigin },
    }))
    sink!.admitHydration()

    useGraph.getState().deleteCard(modCard.id)
    expect(useGraph.getState().cards.some((c) => c.id === modCard.id)).toBe(false)

    const restored = await useGraph.getState().restoreFullBackupFromNative()
    expect(restored).toBe(false)
    expect(restorePortableBackup).toHaveBeenCalledOnce()

    schedule.mockClear()
    useGraph.getState().undo()
    expect(useGraph.getState().cards.some((c) => c.id === modCard.id)).toBe(true)
    expect(schedule.mock.calls[schedule.mock.calls.length - 1]?.[0].newModOrigins[modCard.id]).toEqual(modOrigin)
  })

  it('updates read-only lastSavedAt without mutating ideas so live Agent sync stays unblocked', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-08-10T12:34:56.000Z'))
    try {
      let sink: ProfileRendererStateSink | undefined
      configure(fakePersistence({
        connectStateSink: vi.fn((candidate) => {
          sink = candidate
        }),
      }))
      const baseHydration = hydration()
      sink!.applyHydration(baseHydration)
      sink!.admitHydration()
      const ideasBefore = JSON.stringify(useGraph.getState().ideas)
      expect(useGraph.getState().lastSavedAt).toBeNull()

      captureCurrentProfileRendererCommitState()
      applyProfileRendererSaveStatus('saved')

      expect(useGraph.getState().lastSavedAt).toBe('2026-08-10T12:34:56.000Z')
      expect(JSON.stringify(useGraph.getState().ideas)).toBe(ideasBefore)

      const agentBoard = {
        ...baseHydration.board,
        updatedAt: '2026-08-10T12:35:00.000Z',
        cards: [{
          id: 'card-agent-sync-ok',
          kind: 'note' as const,
          position: { x: 40, y: 40 },
          blocks: [{ id: 'block-agent-sync-ok', text: 'Agent edit after save' }],
        }],
      }
      const nextHydration = { ...baseHydration, board: agentBoard }
      const applied = sink!.applyAuthoritativeUpdate({
        previousRevision: 1,
        revision: 2,
        previous: baseHydration,
        next: nextHydration,
        authoritativeTransition: {
          previous: baseHydration,
          next: nextHydration,
        },
      })
      expect(applied).toEqual({ status: 'applied', revision: 2 })
      expect(useGraph.getState().lastSavedAt).toBe('2026-08-10T12:34:56.000Z')

      const secondIdea: IdeaSummary = {
        id: 'idea-second',
        name: 'Second Board',
        createdAt: '2026-07-21T00:00:00.000Z',
        updatedAt: '2026-07-21T00:00:00.000Z',
        lastOpenedAt: '2026-07-21T00:00:00.000Z',
      }
      const switchedNext = {
        ...nextHydration,
        idea: secondIdea,
        board: board([]),
        ideas: [baseHydration.idea, secondIdea],
      }
      const switchedApplied = sink!.applyAuthoritativeUpdate({
        previousRevision: 2,
        revision: 3,
        previous: nextHydration,
        next: switchedNext,
        authoritativeTransition: {
          previous: nextHydration,
          next: switchedNext,
        },
      })
      expect(switchedApplied).toEqual({ status: 'applied', revision: 3 })
      expect(useGraph.getState().currentIdeaId).toBe(secondIdea.id)
      expect(useGraph.getState().lastSavedAt).toBeNull()

      applyProfileRendererSaveStatus('saved')
      expect(useGraph.getState().lastSavedAt).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reconciles live Agent mutations during held renameIdea and deleteIdea commits without deadlock', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const ideaC: IdeaSummary = {
      id: 'idea-c',
      name: 'Board C',
      createdAt: '2026-07-20T00:02:00.000Z',
      updatedAt: '2026-07-20T00:02:00.000Z',
      lastOpenedAt: '2026-07-20T00:02:00.000Z',
    }
    const boardA = board([{
      id: 'card-a-initial',
      kind: 'note',
      position: { x: 10, y: 10 },
      blocks: [{ id: 'block-a-initial', text: 'Initial A' }],
    }])
    const boardB = board([{
      id: 'card-b-initial',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'block-b-initial', text: 'Initial B' }],
    }])
    const boardC = board([{
      id: 'card-c-initial',
      kind: 'note',
      position: { x: 30, y: 30 },
      blocks: [{ id: 'block-c-initial', text: 'Initial C' }],
    }])

    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-live-catalog-sync',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB, ideaC],
      boards: {
        [ideaA.id]: boardA,
        [ideaB.id]: boardB,
        [ideaC.id]: boardC,
      },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }

    const createGate = () => {
      let resolve!: () => void
      const promise = new Promise<void>((res) => {
        resolve = res
      })
      return { promise, resolve }
    }

    let nextSubmittedGate = createGate()
    let nextReceiptGate = createGate()
    let holdNextCommit = false
    let generation = 0

    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1',
        electron: '1',
        node: '1',
        sqlite: '1',
        profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          const replacement = projection.boardReplacements[idea.id]
          nextBoards[idea.id] = replacement ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        const receipt = {
          ok: true as const,
          value: {
            generation,
            revision: authoritative.revision,
            durable: true as const,
            dirty: false as const,
          },
        }
        if (holdNextCommit) {
          holdNextCommit = false
          const submitted = nextSubmittedGate
          const gate = nextReceiptGate
          submitted.resolve()
          await gate.promise
        }
        return receipt
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation, revision: authoritative.revision },
      })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    nextSubmittedGate = createGate()
    nextReceiptGate = createGate()
    holdNextCommit = true
    const inactiveRenamePromise = useGraph.getState().renameIdea(ideaB.id, 'Board B Renamed')
    await nextSubmittedGate.promise
    const barrier1 = persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    nextReceiptGate.resolve()
    await barrier1
    const agentCard1: Card = {
      id: 'card-agent-after-inactive-rename',
      kind: 'note',
      position: { x: 100, y: 100 },
      blocks: [{ id: 'block-agent-1', text: 'Agent card 1' }],
    }
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaA.id]: {
          ...authoritative.boards[ideaA.id]!,
          cards: [...authoritative.boards[ideaA.id]!.cards, agentCard1],
        },
      },
    }
    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    await inactiveRenamePromise
    expect(useGraph.getState().ideas.find((i) => i.id === ideaB.id)?.name).toBe('Board B Renamed')
    expect(useGraph.getState().cards.some((c) => c.id === agentCard1.id)).toBe(true)

    nextSubmittedGate = createGate()
    nextReceiptGate = createGate()
    holdNextCommit = true
    const activeRenamePromise = useGraph.getState().renameCurrentIdea('Board A Renamed')
    await nextSubmittedGate.promise
    const barrier2 = persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    nextReceiptGate.resolve()
    await barrier2
    const agentCard2: Card = {
      id: 'card-agent-after-active-rename',
      kind: 'note',
      position: { x: 140, y: 140 },
      blocks: [{ id: 'block-agent-2', text: 'Agent card 2' }],
    }
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaA.id]: {
          ...authoritative.boards[ideaA.id]!,
          cards: [...authoritative.boards[ideaA.id]!.cards, agentCard2],
        },
      },
    }
    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    await activeRenamePromise
    expect(useGraph.getState().ideas.find((i) => i.id === ideaA.id)?.name).toBe('Board A Renamed')
    expect(useGraph.getState().cards.some((c) => c.id === agentCard2.id)).toBe(true)

    nextSubmittedGate = createGate()
    nextReceiptGate = createGate()
    holdNextCommit = true
    const inactiveDeletePromise = useGraph.getState().deleteIdea(ideaC.id)
    await nextSubmittedGate.promise
    const barrier3 = persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    nextReceiptGate.resolve()
    await barrier3
    const agentCard3: Card = {
      id: 'card-agent-after-inactive-delete',
      kind: 'note',
      position: { x: 180, y: 180 },
      blocks: [{ id: 'block-agent-3', text: 'Agent card 3' }],
    }
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaA.id]: {
          ...authoritative.boards[ideaA.id]!,
          cards: [...authoritative.boards[ideaA.id]!.cards, agentCard3],
        },
      },
    }
    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    await inactiveDeletePromise
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id, ideaB.id])
    expect(useGraph.getState().cards.some((c) => c.id === agentCard3.id)).toBe(true)

    nextSubmittedGate = createGate()
    nextReceiptGate = createGate()
    holdNextCommit = true
    const activeDeletePromise = useGraph.getState().deleteIdea(ideaA.id)
    await nextSubmittedGate.promise
    const barrier4 = persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    nextReceiptGate.resolve()
    await barrier4
    const agentCard4: Card = {
      id: 'card-agent-after-active-delete',
      kind: 'note',
      position: { x: 220, y: 220 },
      blocks: [{ id: 'block-agent-4', text: 'Agent card 4 on successor B' }],
    }
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaB.id]: {
          ...authoritative.boards[ideaB.id]!,
          cards: [...authoritative.boards[ideaB.id]!.cards, agentCard4],
        },
      },
    }
    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    await activeDeletePromise
    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaB.id])
    expect(useGraph.getState().cards.some((c) => c.id === agentCard4.id)).toBe(true)

    nextSubmittedGate = createGate()
    nextReceiptGate = createGate()
    holdNextCommit = true
    const renameForBlockCheck = useGraph.getState().renameCurrentIdea('Board B Renamed Again')
    await nextSubmittedGate.promise
    const barrier5 = persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    nextReceiptGate.resolve()
    await barrier5
    useGraph.setState((state) => ({
      cards: state.cards.map((card, index) => (
        index === 0
          ? { ...card, blocks: [{ id: card.blocks[0]!.id, text: 'Unscheduled diverged user text' }] }
          : card
      )),
    }))
    const divergedAgentSnapshot = {
      ...structuredClone(authoritative),
      revision: authoritative.revision + 1,
    }
    expect(persistence.applyAuthoritativeSnapshot(divergedAgentSnapshot)).toEqual({
      status: 'blocked',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    await renameForBlockCheck
  })

  it('preserves first native Agent card.created Intent event through real GUI admission during held rename/inactive delete', async () => {
    const { planProfileAgentCommandBatch } = await import('../persistence/profileAgentCommandPlan')
    const { hydrateProfileLogicalDocument, projectProfileSnapshot } = await import(
      '../persistence/profileLogicalProjection'
    )
    const { stampIntentEvents } = await import('./commitFunnel')

    const ideaA: IdeaSummary = {
      id: 'idea-fresh-a',
      name: 'Fresh Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-fresh-b',
      name: 'Fresh Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    const initialRaw: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-first-intent-merge',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: {
        [ideaA.id]: {
          version: 1,
          updatedAt: '2026-07-20T00:00:00.000Z',
          cards: [],
          connections: [],
          outputs: [],
          runs: [],
        },
        [ideaB.id]: {
          version: 1,
          updatedAt: '2026-07-20T00:01:00.000Z',
          cards: [],
          connections: [],
          outputs: [],
          runs: [],
        },
      },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    const failAsset = () => {
      throw new Error('Unexpected asset operation')
    }
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      ...hydrateProfileLogicalDocument(projectProfileSnapshot(initialRaw, failAsset), failAsset),
    }
    expect(authoritative.boards[ideaA.id]!.intentLog).toBeUndefined()

    const createGate = () => {
      let resolve!: () => void
      const promise = new Promise<void>((res) => {
        resolve = res
      })
      return { promise, resolve }
    }
    let nextSubmittedGate = createGate()
    let nextReceiptGate = createGate()
    let holdNextCommit = false
    let generation = 0

    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1',
        electron: '1',
        node: '1',
        sqlite: '1',
        profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (rendererProjection) => {
        generation += 1
        const merged = mergeGuiProfileSnapshot(
          authoritative,
          {
            generation,
            expectedRevision: authoritative.revision,
            clientTxnId: `txn-gui-${generation}`,
            idempotencyKey: `idem-gui-${generation}`,
            committedAt: `2026-07-20T00:10:${String(generation).padStart(2, '0')}.000Z`,
            context: {
              trustedActorId: 'eido-desktop-gui',
              ordinaryNewIdeas: [],
            },
            projection: {
              ...rendererProjection,
              profileId: authoritative.profileId,
              profileSettings: [],
            },
          },
          {
            projectAsset: failAsset,
            materializeUserModTemplate: failAsset,
            materializeNewModInstance: failAsset,
          },
        )
        authoritative = {
          ...authoritative,
          ...hydrateProfileLogicalDocument(merged.logicalDocument, failAsset),
        }
        const receipt = {
          ok: true as const,
          value: {
            generation,
            revision: authoritative.revision,
            durable: true as const,
            dirty: false as const,
          },
        }
        if (holdNextCommit) {
          holdNextCommit = false
          const submitted = nextSubmittedGate
          const gate = nextReceiptGate
          submitted.resolve()
          await gate.promise
        }
        return receipt
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation, revision: authoritative.revision },
      })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    nextSubmittedGate = createGate()
    nextReceiptGate = createGate()
    holdNextCommit = true
    const renamePromise = useGraph.getState().renameIdea(ideaB.id, 'Fresh Board B Renamed')
    await nextSubmittedGate.promise

    const barrier = persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    nextReceiptGate.resolve()
    await barrier

    const currentLogical = projectProfileSnapshot(authoritative, failAsset)
    const planned = planProfileAgentCommandBatch(
      currentLogical,
      {
        version: 1,
        schemaVersion: 1,
        expectedRevision: authoritative.revision,
        idempotencyKey: 'agent-first-card-idem',
        dryRun: false,
        commands: [{
          version: 1,
          id: 'cmd-create-1',
          name: 'card.create',
          payload: {
            ideaId: ideaA.id,
            kind: 'note',
            position: { x: 80, y: 80 },
            text: 'Created by Agent on empty board',
          },
        }],
      },
      {
        profileId: authoritative.profileId,
        actor: {
          id: 'agent:cli',
          kind: 'agent',
          transport: 'cli',
          client: 'codex',
          sessionId: 'sess-1',
        },
        clientTxnId: 'txn-agent-first-card',
        contentSha256: (text) => `${text.length}`.padStart(64, '0'),
        deriveId: (scope) => `${scope.purpose}:${scope.commandId}`,
      },
    )
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    const stampedAgentEvents = stampIntentEvents(
      planned.value.intentEventDrafts.map((draft) => draft.event as Parameters<typeof stampIntentEvents>[0][number]),
      {
        commitId: 'commit-agent-first-card',
        actorId: 'agent:cli',
        clientTxnId: 'txn-agent-first-card',
        at: '2026-07-20T00:10:30.000Z',
        ideaId: ideaA.id,
        retainedEvents: authoritative.boards[ideaA.id]!.intentLog ?? [],
      },
    )
    expect(stampedAgentEvents.some((event) => event.type === 'card.created')).toBe(true)
    const createdCard = (stampedAgentEvents[0]!.data as { card: Card }).card
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaA.id]: {
          ...authoritative.boards[ideaA.id]!,
          updatedAt: '2026-07-20T00:10:30.000Z',
          cards: [...authoritative.boards[ideaA.id]!.cards, createdCard],
          intentLog: stampedAgentEvents,
        },
      },
    }

    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    await renamePromise

    useGraph.getState().addCard('note', { x: 240, y: 80 })
    await persistence.flush()
    expect(useGraph.getState().saveState).toBe('saved')
    const finalIntentLog = authoritative.boards[ideaA.id]!.intentLog ?? []
    expect(finalIntentLog[0]?.type).toBe('card.created')
    expect(finalIntentLog[0]?.id).toBe(stampedAgentEvents[0]!.id)
    expect(finalIntentLog.length).toBeGreaterThanOrEqual(2)
  })

  it('rejects edits to an actively deleting board so live Agent apply succeeds on first attempt', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-del-a',
      name: 'Deleting Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-del-b',
      name: 'Successor Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const boardA = board([{
      id: 'card-del-a-1',
      kind: 'note',
      position: { x: 10, y: 10 },
      blocks: [{ id: 'block-del-a-1', text: 'Board A note' }],
    }])
    const boardB = board([{
      id: 'card-del-b-1',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'block-del-b-1', text: 'Board B note' }],
    }])

    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-active-delete-edit',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: {
        [ideaA.id]: boardA,
        [ideaB.id]: boardB,
      },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }

    const createGate = () => {
      let resolve!: () => void
      const promise = new Promise<void>((res) => {
        resolve = res
      })
      return { promise, resolve }
    }
    const deleteSubmitted = createGate()
    const deleteReceiptGate = createGate()
    let generation = 0

    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1',
        electron: '1',
        node: '1',
        sqlite: '1',
        profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          const replacement = projection.boardReplacements[idea.id]
          nextBoards[idea.id] = replacement ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        deleteSubmitted.resolve()
        await deleteReceiptGate.promise
        return {
          ok: true as const,
          value: {
            generation,
            revision: authoritative.revision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation, revision: authoritative.revision },
      })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    const deletePromise = useGraph.getState().deleteIdea(ideaA.id)
    await deleteSubmitted.promise

    useGraph.getState().addCard('note', { x: 120, y: 120 })
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(['card-del-a-1'])

    const barrier = persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    deleteReceiptGate.resolve()
    await barrier

    const agentCardOnB: Card = {
      id: 'card-agent-successor-b',
      kind: 'note',
      position: { x: 200, y: 200 },
      blocks: [{ id: 'block-agent-successor-b', text: 'Agent card on B' }],
    }
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaB.id]: {
          ...authoritative.boards[ideaB.id]!,
          cards: [...authoritative.boards[ideaB.id]!.cards, agentCardOnB],
        },
      },
    }

    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    await deletePromise

    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaB.id])
    expect(useGraph.getState().cards.some((c) => c.id === agentCardOnB.id)).toBe(true)
  })

  it('prevents renameIdea and duplicateIdea from targeting successor B while A deletion is held', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-retire-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-successor-b',
      name: 'Successor B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-rename-dup-during-delete',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    const createGate = () => {
      let resolve!: () => void
      const promise = new Promise<void>((res) => {
        resolve = res
      })
      return { promise, resolve }
    }
    const deleteSubmitted = createGate()
    const deleteReceiptGate = createGate()
    let generation = 0
    const duplicateBridgeSpy = vi.fn(async () => profileServiceFailure('internal'))
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (generation === 1) {
          deleteSubmitted.resolve()
          await deleteReceiptGate.promise
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: duplicateBridgeSpy,
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    const deletePromise = useGraph.getState().deleteIdea(ideaA.id)
    await deleteSubmitted.promise

    const renameAttempt = useGraph.getState().renameIdea(ideaA.id, 'oops')
    const duplicateAttempt = useGraph.getState().duplicateIdea(ideaA.id, 'A copy')
    const directRenameAttempt = persistence.renameCurrentIdea('oops-direct')

    deleteReceiptGate.resolve()
    await Promise.all([deletePromise, renameAttempt, duplicateAttempt, directRenameAttempt])

    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(useGraph.getState().ideas).toHaveLength(1)
    expect(useGraph.getState().ideas[0]?.name).toBe('Successor B')
    expect(authoritative.ideas).toHaveLength(1)
    expect(authoritative.ideas[0]?.name).toBe('Successor B')
    expect(duplicateBridgeSpy).not.toHaveBeenCalled()
  })

  it('keeps stale deleting board locked after post-delete flush busy error and reconciles cleanly', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-busy-del-a',
      name: 'Busy Delete A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-busy-del-b',
      name: 'Successor B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-post-delete-flush-busy',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: {
        [ideaA.id]: board([{
          id: 'card-busy-a',
          kind: 'note',
          position: { x: 10, y: 10 },
          blocks: [{ id: 'blk-busy-a', text: 'Original A' }],
        }]),
        [ideaB.id]: board([{
          id: 'card-busy-b',
          kind: 'note',
          position: { x: 20, y: 20 },
          blocks: [{ id: 'blk-busy-b', text: 'Original B' }],
        }]),
      },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushShouldFailBusy = true
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushShouldFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaA.id)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(authoritative.ideas.map((i) => i.id)).toEqual([ideaB.id])

    useGraph.getState().addCard('note', { x: 100, y: 100 })
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(['card-busy-a'])

    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('failed')

    flushShouldFailBusy = false
    const barrier = await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    expect(barrier.revision).toBe(authoritative.revision)
    const agentCard: Card = {
      id: 'card-agent-after-busy-flush',
      kind: 'note',
      position: { x: 180, y: 180 },
      blocks: [{ id: 'blk-agent-after-busy', text: 'Agent card on B' }],
    }
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaB.id]: {
          ...authoritative.boards[ideaB.id]!,
          cards: [...authoritative.boards[ideaB.id]!.cards, agentCard],
        },
      },
    }
    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(useGraph.getState().cards.some((c) => c.id === agentCard.id)).toBe(true)
    expect(useGraph.getState().saveState).toBe('saved')
  })

  it('blocks board settings mutators and undo/redo while active deletion is in flight', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-gate-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-gate-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    let resolveDelete!: () => void
    const deleteGate = new Promise<void>((res) => {
      resolveDelete = res
    })
    const deleteIdea = vi.fn(async () => {
      await deleteGate
      return hydration({ idea: ideaB, board: board(), ideas: [ideaB] })
    })
    configure(fakePersistence({ deleteIdea }))
    useGraph.setState({
      currentIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      hydrated: true,
      profileStartupState: 'ready',
    })
    useGraph.getState().addCard('note', { x: 10, y: 10 })
    useGraph.getState().addCard('note', { x: 40, y: 40 })
    useGraph.getState().undo()
    const undoDepthBefore = useGraph.getState().undoStack.length
    const redoDepthBefore = useGraph.getState().redoStack.length
    const thresholdBefore = useGraph.getState().settings.chainConfirmThreshold
    const compactionBefore = useGraph.getState().settings.compactionMode
    const systemPromptBefore = useGraph.getState().settings.systemPrompt
    const cardsBefore = useGraph.getState().cards.map((c) => c.id)
    expect(undoDepthBefore).toBeGreaterThan(0)
    expect(redoDepthBefore).toBeGreaterThan(0)

    const deletePromise = useGraph.getState().deleteIdea(ideaA.id)

    useGraph.getState().setChainConfirmThreshold((thresholdBefore ?? 3) + 3)
    useGraph.getState().setCompactionMode(compactionBefore === 'never' ? 'eager' : 'never')
    useGraph.getState().setSystemPrompt('Blocked during deletion')
    useGraph.getState().undo()
    useGraph.getState().redo()

    expect(useGraph.getState().settings.chainConfirmThreshold).toBe(thresholdBefore)
    expect(useGraph.getState().settings.compactionMode).toBe(compactionBefore)
    expect(useGraph.getState().settings.systemPrompt).toBe(systemPromptBefore)
    expect(useGraph.getState().undoStack.length).toBe(undoDepthBefore)
    expect(useGraph.getState().redoStack.length).toBe(redoDepthBefore)
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(cardsBefore)

    resolveDelete()
    await deletePromise
    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
  })

  it('never lets a delayed save receipt from Board A stamp lastSavedAt on an unsaved successor Board B', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-receipt-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-receipt-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-receipt-epoch',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let resolveEditA!: () => void
    const editAGate = new Promise<void>((res) => {
      resolveEditA = res
    })
    let editASubmitted!: () => void
    const editASubmittedPromise = new Promise<void>((res) => {
      editASubmitted = res
    })
    let generation = 0
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (generation === 1) {
          editASubmitted()
          await editAGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().addCard('note', { x: 10, y: 10 })
    await editASubmittedPromise

    const loadBPromise = useGraph.getState().loadIdea(ideaB.id)
    resolveEditA()
    await loadBPromise

    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(useGraph.getState().lastSavedAt).toBeNull()

    useGraph.getState().addCard('note', { x: 50, y: 50 })
    await persistence.flush()
    expect(useGraph.getState().lastSavedAt).not.toBeNull()
  })

  it('reconciles to B real cards when renameIdea(B) runs after failed A delete flush', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r7-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r7-1-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r7-1',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: {
        [ideaA.id]: board([{
          id: 'card-a-real',
          kind: 'note',
          position: { x: 10, y: 10 },
          blocks: [{ id: 'blk-a-real', text: 'Board A card' }],
        }]),
        [ideaB.id]: board([{
          id: 'card-b-real',
          kind: 'note',
          position: { x: 20, y: 20 },
          blocks: [{ id: 'blk-b-real', text: 'Board B real card' }],
        }]),
      },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaA.id)
    expect(useGraph.getState().saveState).toBe('failed')

    flushFailBusy = false
    await useGraph.getState().renameIdea(ideaB.id, 'New B')

    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(useGraph.getState().ideas.find((i) => i.id === ideaB.id)?.name).toBe('New B')
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(['card-b-real'])

    const addedId = useGraph.getState().addCard('note', { x: 100, y: 100 })
    await persistence.flush()
    expect(authoritative.boards[ideaB.id]!.cards.map((c) => c.id)).toEqual(['card-b-real', addedId])
  })

  it('applies Agent card.create on attempt 1 after loadIdea(B) or renameIdea(B) following failed delete flush', async () => {
    for (const action of ['loadIdea', 'renameIdea'] as const) {
      resetGraphPersistenceForTests()
      const ideaA: IdeaSummary = {
        id: `idea-r7-2-${action}-a`,
        name: 'Board A',
        createdAt: '2026-07-20T00:00:00.000Z',
        updatedAt: '2026-07-20T00:00:00.000Z',
        lastOpenedAt: '2026-07-20T00:00:00.000Z',
      }
      const ideaB: IdeaSummary = {
        id: `idea-r7-2-${action}-b`,
        name: 'Board B',
        createdAt: '2026-07-20T00:01:00.000Z',
        updatedAt: '2026-07-20T00:01:00.000Z',
        lastOpenedAt: '2026-07-20T00:01:00.000Z',
      }
      const baseFixture = createCompleteProfileFixture().snapshot
      let authoritative: typeof baseFixture = {
        ...baseFixture,
        profileId: `profile-r7-2-${action}`,
        revision: 1,
        activeIdeaId: ideaA.id,
        ideas: [ideaA, ideaB],
        boards: { [ideaA.id]: board(), [ideaB.id]: board() },
        modTemplates: [],
        modInstances: [],
        profileSettings: [],
      }
      let generation = 0
      let flushFailBusy = true
      const bridge: InstalledProfileBridge = {
        runtimeProbe: vi.fn(async () => ({
          chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
        })),
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'eido-desktop-gui',
            snapshot: structuredClone(authoritative),
            acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
          ok: true as const,
          value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
        })),
        commitGuiProjection: vi.fn(async (projection) => {
          generation += 1
          const nextBoards: Record<string, SavedBoard> = {}
          for (const idea of projection.ideas) {
            nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
          }
          authoritative = {
            ...authoritative,
            revision: authoritative.revision + 1,
            activeIdeaId: projection.activeIdeaId,
            ideas: [...projection.ideas],
            boards: nextBoards,
          }
          return {
            ok: true as const,
            value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => (
          flushFailBusy
            ? profileServiceFailure('busy')
            : { ok: true as const, value: { generation, revision: authoritative.revision } }
        )),
        status: vi.fn(async () => profileServiceFailure('internal')),
        capabilities: vi.fn(async () => profileServiceFailure('internal')),
        query: vi.fn(async () => profileServiceFailure('internal')),
        exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
        importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
        restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
        startFresh: vi.fn(async () => profileServiceFailure('internal')),
      }

      const persistence = createProfileRendererPersistence(bridge, {
        now: () => '2026-07-20T00:10:00.000Z',
      })
      configure(persistence)
      await persistence.hydrate()

      await useGraph.getState().deleteIdea(ideaA.id)
      expect(useGraph.getState().saveState).toBe('failed')

      flushFailBusy = false
      if (action === 'loadIdea') {
        await useGraph.getState().loadIdea(ideaB.id)
      } else {
        await useGraph.getState().renameIdea(ideaB.id, 'Renamed B')
      }

      await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
      const agentCard: Card = {
        id: `card-agent-r7-2-${action}`,
        kind: 'note',
        position: { x: 80, y: 80 },
        blocks: [{ id: `blk-agent-r7-2-${action}`, text: 'Agent card on B' }],
      }
      authoritative = {
        ...authoritative,
        revision: authoritative.revision + 1,
        boards: {
          ...authoritative.boards,
          [ideaB.id]: {
            ...authoritative.boards[ideaB.id]!,
            cards: [...authoritative.boards[ideaB.id]!.cards, agentCard],
          },
        },
      }
      expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
        status: 'applied',
        revision: authoritative.revision,
      })
      await persistence.finishAuthoritativeMutation()
      expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
      expect(useGraph.getState().cards.some((c) => c.id === agentCard.id)).toBe(true)
    }
  })

  it('freezes mutations across retrySave hydration ack and applies hydration once cleanly', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r7-3-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r7-3-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r7-3',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: {
        [ideaA.id]: board(),
        [ideaB.id]: board([{
          id: 'card-b-existing',
          kind: 'note',
          position: { x: 10, y: 10 },
          blocks: [{ id: 'blk-b-existing', text: 'Existing B' }],
        }]),
      },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    let holdNextAck = false
    let ackEntered!: () => void
    const ackEnteredPromise = new Promise<void>((res) => {
      ackEntered = res
    })
    let releaseAck!: () => void
    const ackGate = new Promise<void>((res) => {
      releaseAck = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => {
        if (holdNextAck) {
          holdNextAck = false
          ackEntered()
          await ackGate
        }
        return { ok: true as const, value: { acknowledged: true as const, epoch, revision } }
      }),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaA.id)
    expect(useGraph.getState().saveState).toBe('failed')

    flushFailBusy = false
    holdNextAck = true
    const retryPromise = useGraph.getState().retrySave()
    await ackEnteredPromise

    expect(useGraph.getState().saveState).not.toBe('saved')
    useGraph.getState().addCard('note', { x: 100, y: 100 })
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(['card-b-existing'])

    releaseAck()
    await retryPromise
    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(['card-b-existing'])

    const postAckCard = useGraph.getState().addCard('note', { x: 200, y: 200 })
    await persistence.flush()
    expect(useGraph.getState().cards.some((c) => c.id === postAckCard)).toBe(true)
    expect(authoritative.boards[ideaB.id]!.cards.some((c) => c.id === postAckCard)).toBe(true)
  })

  it('keeps board B uneditable across overlapping deletions of A then B until B settles', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r7-4-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r7-4-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const ideaC: IdeaSummary = {
      id: 'idea-r7-4-c',
      name: 'Board C',
      createdAt: '2026-07-20T00:02:00.000Z',
      updatedAt: '2026-07-20T00:02:00.000Z',
      lastOpenedAt: '2026-07-20T00:02:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r7-4',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB, ideaC],
      boards: {
        [ideaA.id]: board(),
        [ideaB.id]: board([{
          id: 'card-r7-4-b',
          kind: 'note',
          position: { x: 10, y: 10 },
          blocks: [{ id: 'blk-r7-4-b', text: 'Board B' }],
        }]),
        [ideaC.id]: board(),
      },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    const createGate = () => {
      let resolve!: () => void
      const promise = new Promise<void>((res) => {
        resolve = res
      })
      return { promise, resolve }
    }
    const subA = createGate()
    const gateA = createGate()
    const subB = createGate()
    const gateB = createGate()
    let generation = 0
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (generation === 1) {
          subA.resolve()
          await gateA.promise
        } else if (generation === 2) {
          subB.resolve()
          await gateB.promise
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    const deleteA = useGraph.getState().deleteIdea(ideaA.id)
    await subA.promise

    const deleteB = useGraph.getState().deleteIdea(ideaB.id)

    gateA.resolve()
    await subB.promise
    await Promise.resolve()

    const cardsBeforeEditAttempt = useGraph.getState().cards.map((c) => c.id)
    useGraph.getState().addCard('note', { x: 100, y: 100 })
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(cardsBeforeEditAttempt)

    gateB.resolve()
    await Promise.all([deleteA, deleteB])
    expect(useGraph.getState().currentIdeaId).toBe(ideaC.id)
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaC.id])
  })

  it('unlocks surviving board A after pre-delete flush busy error and retrySave', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r7-5-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r7-5-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r7-5',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = false
    let holdEdit1 = false
    let edit1Submitted!: () => void
    const edit1SubmittedPromise = new Promise<void>((res) => {
      edit1Submitted = res
    })
    let releaseEdit1!: () => void
    const edit1Gate = new Promise<void>((res) => {
      releaseEdit1 = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdEdit1) {
          holdEdit1 = false
          edit1Submitted()
          await edit1Gate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async (request) => {
        const copyIdea: IdeaSummary = {
          id: 'idea-r7-5-a-copy',
          name: request.name ?? 'Board A copy',
          createdAt: '2026-07-20T00:11:00.000Z',
          updatedAt: '2026-07-20T00:11:00.000Z',
          lastOpenedAt: '2026-07-20T00:11:00.000Z',
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: copyIdea.id,
          ideas: [...authoritative.ideas, copyIdea],
          boards: {
            ...authoritative.boards,
            [copyIdea.id]: structuredClone(authoritative.boards[request.sourceIdeaId]!),
          },
        }
        return {
          ok: true as const,
          value: {
            kind: 'duplicate-idea' as const,
            operationId: request.operationId,
            previousRevision: authoritative.revision - 1,
            revision: authoritative.revision,
            targetIdeaId: copyIdea.id,
            insertedRecordIds: [],
            importedAssetIds: [],
            replayed: false,
          },
        }
      }),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    holdEdit1 = true
    useGraph.getState().addCard('note', { x: 10, y: 10 })
    await edit1SubmittedPromise

    flushFailBusy = true
    const deleteAttempt = useGraph.getState().deleteIdea(ideaA.id)
    releaseEdit1()
    await deleteAttempt
    expect(useGraph.getState().saveState).toBe('failed')
    expect(authoritative.ideas.some((i) => i.id === ideaA.id)).toBe(true)

    flushFailBusy = false
    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().currentIdeaId).toBe(ideaA.id)

    const addedAfterSurvive = useGraph.getState().addCard('note', { x: 50, y: 50 })
    expect(useGraph.getState().cards.some((c) => c.id === addedAfterSurvive)).toBe(true)
    await useGraph.getState().renameIdea(ideaA.id, 'Board A Survived')
    expect(useGraph.getState().ideas.find((i) => i.id === ideaA.id)?.name).toBe('Board A Survived')
    await useGraph.getState().duplicateIdea(ideaA.id, 'Board A Copy')
    expect(useGraph.getState().ideas.some((i) => i.name === 'Board A Copy')).toBe(true)
  })

  it('removes deleted inactive board B from catalog on retrySave after post-commit flush busy error', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r7-6-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r7-6-b',
      name: 'Inactive Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r7-6',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(authoritative.ideas.map((i) => i.id)).toEqual([ideaA.id])

    flushFailBusy = false
    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().currentIdeaId).toBe(ideaA.id)
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id])
  })

  it('drains deferred edits on surviving board A before reconciliation flush and hydrate', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r8-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r8-1-b',
      name: 'Inactive Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const cardA: Card = {
      id: 'card-r8-1-a',
      kind: 'note',
      title: 'Initial title',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'blk-r8-1-a', text: 'Initial body' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r8-1',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board([cardA]), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')

    useGraph.getState().setCardTitle(cardA.id, 'Updated title before retry')
    useGraph.getState().setCardText(cardA.id, 'Updated body before retry')

    flushFailBusy = false
    await useGraph.getState().retrySave()

    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id])
    const storeCard = useGraph.getState().cards.find((c) => c.id === cardA.id)
    expect(storeCard?.title).toBe('Updated title before retry')
    expect(storeCard?.blocks[0]?.text).toBe('Updated body before retry')
    const sqliteCard = authoritative.boards[ideaA.id]?.cards.find((c) => c.id === cardA.id)
    expect(sqliteCard?.title).toBe('Updated title before retry')
    expect(sqliteCard?.blocks[0]?.text).toBe('Updated body before retry')
  })

  it('retires pendingCatalogCommit when last-board successor authorization returns busy', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r8-2-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r8-2-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r8-2',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let authFailBusy = false
    let holdNextFlush = false
    let flushEntered!: () => void
    const flushEnteredPromise = new Promise<void>((res) => {
      flushEntered = res
    })
    let releaseHeldFlush!: () => void
    const heldFlushGate = new Promise<void>((res) => {
      releaseHeldFlush = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => (
        authFailBusy
          ? profileServiceFailure('busy')
          : {
              ok: true as const,
              value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
            }
      )),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => {
        if (holdNextFlush) {
          holdNextFlush = false
          flushEntered()
          await heldFlushGate
        }
        return { ok: true as const, value: { generation, revision: authoritative.revision } }
      }),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaA.id)
    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaB.id])

    authFailBusy = true
    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(authoritative.ideas.map((i) => i.id)).toEqual([ideaB.id])

    authFailBusy = false
    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('saved')
    const userNoteId = useGraph.getState().addCard('note', { x: 40, y: 40 })
    expect(useGraph.getState().cards.some((c) => c.id === userNoteId)).toBe(true)
    await persistence.flush()

    holdNextFlush = true
    const createBoardPromise = useGraph.getState().createIdea('Board C')
    await flushEnteredPromise

    await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())

    const agentCard: Card = {
      id: 'card-agent-r8-2',
      kind: 'note',
      position: { x: 120, y: 120 },
      blocks: [{ id: 'blk-agent-r8-2', text: 'Agent card on B' }],
    }
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaB.id]: {
          ...authoritative.boards[ideaB.id]!,
          cards: [...authoritative.boards[ideaB.id]!.cards, agentCard],
        },
      },
    }
    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    releaseHeldFlush()
    await createBoardPromise
    expect(authoritative.boards[ideaB.id]?.cards.some((c) => c.id === userNoteId)).toBe(true)
    expect(authoritative.boards[ideaB.id]?.cards.some((c) => c.id === agentCard.id)).toBe(true)
  })

  it('keeps saveState failed when ordinary edits settle while inactive deletion needs reconciliation', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r8-3-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r8-3-b',
      name: 'Inactive Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r8-3',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    let resolveSecondCommit!: () => void
    const secondCommitDone = new Promise<void>((res) => {
      resolveSecondCommit = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (generation === 2) resolveSecondCommit()
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id, ideaB.id])

    const noteId = useGraph.getState().addCard('note', { x: 60, y: 60 })
    await secondCommitDone
    await Promise.resolve()
    await Promise.resolve()

    expect(useGraph.getState().ideas.some((i) => i.id === ideaB.id)).toBe(true)
    expect(useGraph.getState().saveState).toBe('failed')

    flushFailBusy = false
    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id])
    expect(useGraph.getState().cards.some((c) => c.id === noteId)).toBe(true)
  })

  it('gates Mod duplication, paste, and library stamping on profileMutationAdmitted before staging origins', async () => {
    let authoritative = createCompleteProfileFixture().snapshot
    const ideaAId = authoritative.activeIdeaId
    const ideaBId = authoritative.ideas.find((idea) => idea.id !== ideaAId)!.id
    const modCardId = authoritative.boards[ideaAId]!.cards.find((card) => card.modV2 !== undefined)!.id
    const askCardId = authoritative.boards[ideaAId]!.cards.find((card) => card.kind === 'askAi')?.id ?? modCardId
    const userTemplate = authoritative.modTemplates[0]!
    expect(userTemplate).toBeDefined()
    let generation = 0
    let deleteSubmitted!: () => void
    const deleteSubmittedPromise = new Promise<void>((res) => {
      deleteSubmitted = res
    })
    let releaseDelete!: () => void
    const deleteGate = new Promise<void>((res) => {
      releaseDelete = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        deleteSubmitted()
        await deleteGate
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    const initialCardIds = useGraph.getState().cards.map((c) => c.id)
    useGraph.getState().copyCards([modCardId])

    const deleteA = useGraph.getState().deleteIdea(ideaAId)
    await deleteSubmittedPromise

    expect(useGraph.getState().duplicateCard(modCardId)).toEqual([])
    expect(useGraph.getState().duplicateCards([modCardId])).toEqual([])
    expect(useGraph.getState().pasteCards({ x: 120, y: 120 })).toEqual([])
    useGraph.getState().addMod(askCardId)
    expect(useGraph.getState().addModFromLibrary(userTemplate.recordId, { x: 160, y: 160 })).toBeNull()
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(initialCardIds)
    expect(Object.keys(captureCurrentProfileRendererCommitState().newModOrigins)).toEqual([])

    releaseDelete()
    await deleteA
    expect(useGraph.getState().currentIdeaId).toBe(ideaBId)
  })

  it('does not permanently wedge activePackagedReconcilePromise when capture throws synchronously during retrySave', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r9-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r9-1-b',
      name: 'Inactive Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const cardA: Card = {
      id: 'card-r9-1-a',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'blk-r9-1-a', text: 'Initial body' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r9-1',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board([cardA]), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')

    useGraph.getState().setCardText(cardA.id, 'Draft edit')
    useGraph.setState((state) => ({
      cards: state.cards.map((card) => (
        card.id === cardA.id ? { ...card, position: { x: Number.NaN, y: 20 } } : card
      )),
    }))

    flushFailBusy = false
    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('failed')

    useGraph.setState((state) => ({
      cards: state.cards.map((card) => (
        card.id === cardA.id ? { ...card, position: { x: 20, y: 20 } } : card
      )),
    }))
    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id])
    expect(authoritative.boards[ideaA.id]?.cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Draft edit')

    await useGraph.getState().renameIdea(ideaA.id, 'Board A Renamed')
    expect(useGraph.getState().ideas.find((i) => i.id === ideaA.id)?.name).toBe('Board A Renamed')
  })

  it('preserves deferred surviving edits across rejected 750ms capture so retrySave does not hydrate stale state over them', async () => {
    vi.useFakeTimers()
    try {
      const ideaA: IdeaSummary = {
        id: 'idea-r9-2-a',
        name: 'Board A',
        createdAt: '2026-07-20T00:00:00.000Z',
        updatedAt: '2026-07-20T00:00:00.000Z',
        lastOpenedAt: '2026-07-20T00:00:00.000Z',
      }
      const ideaB: IdeaSummary = {
        id: 'idea-r9-2-b',
        name: 'Inactive Board B',
        createdAt: '2026-07-20T00:01:00.000Z',
        updatedAt: '2026-07-20T00:01:00.000Z',
        lastOpenedAt: '2026-07-20T00:01:00.000Z',
      }
      const cardA: Card = {
        id: 'card-r9-2-a',
        kind: 'note',
        position: { x: 20, y: 20 },
        blocks: [{ id: 'blk-r9-2-a', text: 'Initial body' }],
      }
      const baseFixture = createCompleteProfileFixture().snapshot
      let authoritative: typeof baseFixture = {
        ...baseFixture,
        profileId: 'profile-r9-2',
        revision: 1,
        activeIdeaId: ideaA.id,
        ideas: [ideaA, ideaB],
        boards: { [ideaA.id]: board([cardA]), [ideaB.id]: board() },
        modTemplates: [],
        modInstances: [],
        profileSettings: [],
      }
      let generation = 0
      let flushFailBusy = true
      const bridge: InstalledProfileBridge = {
        runtimeProbe: vi.fn(async () => ({
          chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
        })),
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'eido-desktop-gui',
            snapshot: structuredClone(authoritative),
            acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
          ok: true as const,
          value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
        })),
        commitGuiProjection: vi.fn(async (projection) => {
          generation += 1
          const nextBoards: Record<string, SavedBoard> = {}
          for (const idea of projection.ideas) {
            nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
          }
          authoritative = {
            ...authoritative,
            revision: authoritative.revision + 1,
            activeIdeaId: projection.activeIdeaId,
            ideas: [...projection.ideas],
            boards: nextBoards,
          }
          return {
            ok: true as const,
            value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => (
          flushFailBusy
            ? profileServiceFailure('busy')
            : { ok: true as const, value: { generation, revision: authoritative.revision } }
        )),
        status: vi.fn(async () => profileServiceFailure('internal')),
        capabilities: vi.fn(async () => profileServiceFailure('internal')),
        query: vi.fn(async () => profileServiceFailure('internal')),
        exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
        importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
        restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
        startFresh: vi.fn(async () => profileServiceFailure('internal')),
      }

      const persistence = createProfileRendererPersistence(bridge, {
        now: () => '2026-07-20T00:10:00.000Z',
      })
      configure(persistence)
      await persistence.hydrate()
      expect(bridge.hydrate).toHaveBeenCalledTimes(1)

      await useGraph.getState().deleteIdea(ideaB.id)
      expect(useGraph.getState().saveState).toBe('failed')

      useGraph.getState().setCardText(cardA.id, 'Surviving user edit')
      useGraph.setState((state) => ({
        cards: state.cards.map((card) => (
          card.id === cardA.id ? { ...card, position: { x: Number.NaN, y: 20 } } : card
        )),
      }))
      vi.advanceTimersByTime(PACKAGED_PROFILE_CAPTURE_QUIET_MS + 50)
      expect(useGraph.getState().saveState).toBe('failed')

      flushFailBusy = false
      await useGraph.getState().retrySave()
      expect(useGraph.getState().saveState).toBe('failed')
      expect(bridge.hydrate).toHaveBeenCalledTimes(1)
      expect(useGraph.getState().cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Surviving user edit')

      useGraph.setState((state) => ({
        cards: state.cards.map((card) => (
          card.id === cardA.id ? { ...card, position: { x: 20, y: 20 } } : card
        )),
      }))
      await useGraph.getState().retrySave()
      expect(useGraph.getState().saveState).toBe('saved')
      expect(bridge.hydrate).toHaveBeenCalledTimes(2)
      expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id])
      expect(useGraph.getState().cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Surviving user edit')
      expect(authoritative.boards[ideaA.id]?.cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Surviving user edit')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps saveState failed when cancelling native export, backup, import, or restore pickers while reconciliation is required', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r9-3-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r9-3-b',
      name: 'Inactive Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r9-3',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')

    flushFailBusy = false
    expect(await useGraph.getState().exportIdea(ideaA.id)).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(await useGraph.getState().exportFullBackup()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(await useGraph.getState().importIdeaFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().lastSavedAt).toBeNull()

    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id])
  })

  it('clears obsolete reconciliation and deletion locks after successful full backup restore containing previously deleted board B', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r9-4-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r9-4-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    const initialSnapshot: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r9-4',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let authoritative = structuredClone(initialSnapshot)
    let generation = 0
    let flushFailBusy = true
    let resolveEditOnA!: () => void
    const editOnACommitted = new Promise<void>((res) => {
      resolveEditOnA = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (generation === 2) resolveEditOnA()
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async (request) => {
        const previousRevision = authoritative.revision
        const nextRevision = previousRevision + 1
        authoritative = {
          ...structuredClone(initialSnapshot),
          revision: nextRevision,
        }
        return {
          ok: true as const,
          value: {
            mode: 'restore-portable-backup' as const,
            operationId: request.operationId,
            previousRevision,
            profileId: authoritative.profileId,
            revision: nextRevision,
            quarantinedCurrentState: true,
          },
        }
      }),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')

    flushFailBusy = false
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(true)
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id, ideaB.id])

    const noteOnA = useGraph.getState().addCard('note', { x: 40, y: 40 })
    await editOnACommitted
    await Promise.resolve()
    await Promise.resolve()
    expect(useGraph.getState().cards.some((c) => c.id === noteOnA)).toBe(true)
    expect(useGraph.getState().saveState).toBe('saved')

    await useGraph.getState().loadIdea(ideaB.id)
    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    const noteOnB = useGraph.getState().addCard('note', { x: 80, y: 80 })
    expect(useGraph.getState().cards.some((c) => c.id === noteOnB)).toBe(true)
  })

  it('freezes edits across restoreFullBackupFromNative ackHydration and preserves deferred edits made immediately after admitHydration', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r10-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaR: IdeaSummary = {
      id: 'idea-r10-1-r',
      name: 'Restored Board R',
      createdAt: '2026-07-20T00:02:00.000Z',
      updatedAt: '2026-07-20T00:02:00.000Z',
      lastOpenedAt: '2026-07-20T00:02:00.000Z',
    }
    const cardR: Card = {
      id: 'card-r10-1-r',
      kind: 'note',
      position: { x: 30, y: 30 },
      blocks: [{ id: 'blk-r10-1-r', text: 'Restored initial' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r10-1',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA],
      boards: { [ideaA.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let ackCount = 0
    let ackEntered!: () => void
    const ackEnteredPromise = new Promise<void>((res) => {
      ackEntered = res
    })
    let releaseAck!: () => void
    const ackGate = new Promise<void>((res) => {
      releaseAck = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => {
        ackCount += 1
        if (ackCount === 2) {
          ackEntered()
          await ackGate
        }
        return {
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        }
      }),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async (request) => {
        const previousRevision = authoritative.revision
        const nextRevision = previousRevision + 1
        authoritative = {
          ...authoritative,
          revision: nextRevision,
          activeIdeaId: ideaR.id,
          ideas: [ideaR],
          boards: { [ideaR.id]: board([cardR]) },
        }
        return {
          ok: true as const,
          value: {
            mode: 'restore-portable-backup' as const,
            operationId: request.operationId,
            previousRevision,
            profileId: authoritative.profileId,
            revision: nextRevision,
            quarantinedCurrentState: true,
          },
        }
      }),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    const restorePromise = useGraph.getState().restoreFullBackupFromNative()
    await ackEnteredPromise

    expect(useGraph.getState().currentIdeaId).toBe(ideaR.id)
    useGraph.getState().setCardText(cardR.id, 'Blocked during ack')
    const blockedCardId = useGraph.getState().addCard('note', { x: 90, y: 90 })
    expect(useGraph.getState().cards.some((c) => c.id === blockedCardId)).toBe(false)
    expect(useGraph.getState().cards.find((c) => c.id === cardR.id)?.blocks[0]?.text).toBe('Restored initial')

    releaseAck()
    expect(await restorePromise).toBe(true)
    useGraph.getState().setCardText(cardR.id, 'Immediate post-admit edit')
    expect(useGraph.getState().cards.find((c) => c.id === cardR.id)?.blocks[0]?.text).toBe('Immediate post-admit edit')

    await profileRendererCheckpointPersistence().flush()
    expect(authoritative.boards[ideaR.id]?.cards.find((c) => c.id === cardR.id)?.blocks[0]?.text).toBe('Immediate post-admit edit')
  })

  it('persists deferred edits on active board A and saves text typed during importIdeaFromNative after it', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r10-2-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaImported: IdeaSummary = {
      id: 'idea-r10-2-imported',
      name: 'Imported Board',
      createdAt: '2026-07-20T00:03:00.000Z',
      updatedAt: '2026-07-20T00:03:00.000Z',
      lastOpenedAt: '2026-07-20T00:03:00.000Z',
    }
    const cardA: Card = {
      id: 'card-r10-2-a',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'blk-r10-2-a', text: 'Original A' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r10-2',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA],
      boards: { [ideaA.id]: board([cardA]) },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let importEntered!: () => void
    const importEnteredPromise = new Promise<void>((res) => {
      importEntered = res
    })
    let releaseImport!: () => void
    const importGate = new Promise<void>((res) => {
      releaseImport = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async (request) => {
        importEntered()
        await importGate
        const previousRevision = authoritative.revision
        const nextRevision = previousRevision + 1
        authoritative = {
          ...authoritative,
          revision: nextRevision,
          activeIdeaId: ideaImported.id,
          ideas: [...authoritative.ideas, ideaImported],
          boards: {
            ...authoritative.boards,
            [ideaImported.id]: board(),
          },
        }
        return {
          ok: true as const,
          value: {
            kind: 'import-idea' as const,
            operationId: request.operationId,
            previousRevision,
            revision: nextRevision,
            targetIdeaId: ideaImported.id,
            insertedRecordIds: [],
            importedAssetIds: [],
            replayed: false,
          },
        }
      }),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().setCardText(cardA.id, 'Deferred A before import')
    const importPromise = useGraph.getState().importIdeaFromNative()
    await importEnteredPromise

    useGraph.getState().setCardText(cardA.id, 'Typed during import')
    const blockedId = useGraph.getState().addCard('note', { x: 80, y: 80 })
    expect(useGraph.getState().cards.some((c) => c.id === blockedId)).toBe(false)
    expect(useGraph.getState().cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Deferred A before import')

    releaseImport()
    expect(await importPromise).toBe(true)
    expect(useGraph.getState().currentIdeaId).toBe(ideaImported.id)
    await useGraph.getState().flushBackgroundIdeaWrites()
    await persistence.flush()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(authoritative.boards[ideaA.id]?.cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Typed during import')
  })

  it('unlocks board A and keeps deferred edits intact when deferred capture throws before deleteIdea submission', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r10-3-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r10-3-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const cardA: Card = {
      id: 'card-r10-3-a',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'blk-r10-3-a', text: 'Initial A' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r10-3',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board([cardA]), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()
    expect(bridge.hydrate).toHaveBeenCalledTimes(1)

    useGraph.getState().setCardText(cardA.id, 'Surviving edit on A')
    useGraph.setState((state) => ({
      cards: state.cards.map((card) => (
        card.id === cardA.id ? { ...card, position: { x: Number.NaN, y: 20 } } : card
      )),
    }))
    await useGraph.getState().deleteIdea(ideaA.id)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(authoritative.ideas.map((i) => i.id)).toEqual([ideaA.id, ideaB.id])

    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('failed')
    expect(bridge.hydrate).toHaveBeenCalledTimes(1)
    expect(useGraph.getState().cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Surviving edit on A')

    useGraph.setState((state) => ({
      cards: state.cards.map((card) => (
        card.id === cardA.id ? { ...card, position: { x: 20, y: 20 } } : card
      )),
    }))
    useGraph.getState().setCardText(cardA.id, 'Surviving edit on A + unlocked')
    await useGraph.getState().retrySave()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(bridge.hydrate).toHaveBeenCalledTimes(1)
    expect(authoritative.boards[ideaA.id]?.cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Surviving edit on A + unlocked')
  })

  it('transitions cleanly to saved when a held ordinary write settles alongside successful importIdeaFromNative after failed inactive deletion', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r10-4-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r10-4-b',
      name: 'Inactive Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const ideaImported: IdeaSummary = {
      id: 'idea-r10-4-imported',
      name: 'Imported Board',
      createdAt: '2026-07-20T00:03:00.000Z',
      updatedAt: '2026-07-20T00:03:00.000Z',
      lastOpenedAt: '2026-07-20T00:03:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r10-4',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    let holdNextCommit = false
    let commitEntered!: () => void
    const commitEnteredPromise = new Promise<void>((res) => {
      commitEntered = res
    })
    let releaseCommit!: () => void
    const commitGate = new Promise<void>((res) => {
      releaseCommit = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdNextCommit) {
          holdNextCommit = false
          commitEntered()
          await commitGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async (request) => {
        const previousRevision = authoritative.revision
        const nextRevision = previousRevision + 1
        authoritative = {
          ...authoritative,
          revision: nextRevision,
          activeIdeaId: ideaImported.id,
          ideas: [...authoritative.ideas, ideaImported],
          boards: {
            ...authoritative.boards,
            [ideaImported.id]: board(),
          },
        }
        return {
          ok: true as const,
          value: {
            kind: 'import-idea' as const,
            operationId: request.operationId,
            previousRevision,
            revision: nextRevision,
            targetIdeaId: ideaImported.id,
            insertedRecordIds: [],
            importedAssetIds: [],
            replayed: false,
          },
        }
      }),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')

    flushFailBusy = false
    holdNextCommit = true
    const noteId = useGraph.getState().addCard('note', { x: 50, y: 50 })
    await commitEnteredPromise

    const importPromise = useGraph.getState().importIdeaFromNative()
    releaseCommit()
    expect(await importPromise).toBe(true)

    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().currentIdeaId).toBe(ideaImported.id)
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id, ideaImported.id])
    expect(authoritative.boards[ideaA.id]?.cards.some((c) => c.id === noteId)).toBe(true)
  })

  it('tracks nativeTransferError strictly for real import or restore failures and keeps it null on picker cancel', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r10-5-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r10-5-b',
      name: 'Inactive Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r10-5',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    let failImport = false
    let failRestore = false
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => (
        failImport
          ? profileServiceFailure('invalid')
          : { ok: true as const, value: { cancelled: true as const } }
      )),
      restorePortableBackup: vi.fn(async () => (
        failRestore
          ? profileServiceFailure('invalid')
          : { ok: true as const, value: { cancelled: true as const } }
      )),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()

    flushFailBusy = false

    expect(await useGraph.getState().importIdeaFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()

    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()

    failImport = true
    expect(await useGraph.getState().importIdeaFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBe('import')

    failImport = false
    expect(await useGraph.getState().importIdeaFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()

    failRestore = true
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBe('restore')

    failRestore = false
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()
  })

  it('keeps transfer freeze tokens and restore origin-reset op-owned across overlapping Retry and Restore calls', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r11-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaImported: IdeaSummary = {
      id: 'idea-r11-1-imported',
      name: 'Imported Board',
      createdAt: '2026-07-20T00:03:00.000Z',
      updatedAt: '2026-07-20T00:03:00.000Z',
      lastOpenedAt: '2026-07-20T00:03:00.000Z',
    }
    let sink: ProfileRendererStateSink | undefined
    let releaseImport!: () => void
    const importGate = new Promise<void>((res) => {
      releaseImport = res
    })
    let releaseRestore!: () => void
    const restoreGate = new Promise<void>((res) => {
      releaseRestore = res
    })
    const staleModCard = v2ModCard('mod-r11-1-stale')
    const staleOrigin = {
      kind: 'direct' as const,
      instanceId: 'inst-r11-1-stale',
    }
    const persistence = fakePersistence({
      connectStateSink: vi.fn((candidate) => {
        sink = candidate
      }),
      hydrate: vi.fn(async () => {
        const next = hydration({ idea: ideaA, ideas: [ideaA], board: board([staleModCard]), modOrigins: { [staleModCard.id]: staleOrigin } })
        sink!.applyHydration(next)
        sink!.admitHydration()
        return next
      }),
      importIdeaClosure: vi.fn(async () => {
        await importGate
        const next = hydration({ idea: ideaImported, ideas: [ideaA, ideaImported], board: board() })
        sink!.applyHydration(next)
        sink!.admitHydration()
        return {
          receipt: {
            kind: 'import-idea' as const,
            operationId: 'op-r11-1-import',
            previousRevision: 1,
            revision: 2,
            targetIdeaId: ideaImported.id,
            insertedRecordIds: [],
            importedAssetIds: [],
            replayed: false,
          },
          hydration: next,
        }
      }),
      restorePortableBackup: vi.fn(async (request) => {
        await restoreGate
        const next = hydration({ idea: ideaA, ideas: [ideaA], board: board(), modOrigins: {} })
        sink!.applyHydration(next)
        sink!.admitHydration()
        return {
          receipt: {
            mode: 'restore-portable-backup' as const,
            operationId: request.operationId,
            previousRevision: 2,
            profileId: 'profile-r11-1',
            revision: 3,
            quarantinedCurrentState: true,
          },
          hydration: next,
        }
      }),
    }, false)

    configure(persistence)
    await persistence.hydrate()

    const importPromise = useGraph.getState().importIdeaFromNative()
    await Promise.resolve()
    sink!.admitHydration()

    const blockedDuringImport = useGraph.getState().addCard('note', { x: 40, y: 40 })
    expect(useGraph.getState().cards.some((c) => c.id === blockedDuringImport)).toBe(false)

    releaseImport()
    expect(await importPromise).toBe(true)
    const allowedAfterImport = useGraph.getState().addCard('note', { x: 60, y: 60 })
    expect(useGraph.getState().cards.some((c) => c.id === allowedAfterImport)).toBe(true)

    const restore1 = useGraph.getState().restoreFullBackupFromNative()
    await Promise.resolve()
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe('busy')
    expect(useGraph.getState().nativeTransferError).toBeNull()

    releaseRestore()
    expect(await restore1).toBe(true)
    expect(useGraph.getState().cards).toEqual([])
    expect(useGraph.getState().nativeTransferError).toBeNull()
  })

  it('holds text typed in active board A while duplicating inactive board B with held post-commit hydration', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r11-2-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r11-2-b',
      name: 'Inactive Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const ideaBCopy: IdeaSummary = {
      id: 'idea-r11-2-b-copy',
      name: 'Board B Copy',
      createdAt: '2026-07-20T00:04:00.000Z',
      updatedAt: '2026-07-20T00:04:00.000Z',
      lastOpenedAt: '2026-07-20T00:04:00.000Z',
    }
    const cardA: Card = {
      id: 'card-r11-2-a',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'blk-r11-2-a', text: 'Original A' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r11-2',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board([cardA]), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let hydrateCount = 0
    let duplicateHydrateEntered!: () => void
    const duplicateHydrateEnteredPromise = new Promise<void>((res) => {
      duplicateHydrateEntered = res
    })
    let releaseDuplicateHydrate!: () => void
    const duplicateHydrateGate = new Promise<void>((res) => {
      releaseDuplicateHydrate = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => {
        hydrateCount += 1
        if (hydrateCount === 2) {
          duplicateHydrateEntered()
          await duplicateHydrateGate
        }
        return {
          ok: true as const,
          value: {
            intentActorId: 'eido-desktop-gui',
            snapshot: structuredClone(authoritative),
            acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
          },
        }
      }),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async (request) => {
        const previousRevision = authoritative.revision
        const nextRevision = previousRevision + 1
        authoritative = {
          ...authoritative,
          revision: nextRevision,
          activeIdeaId: ideaBCopy.id,
          ideas: [...authoritative.ideas, ideaBCopy],
          boards: {
            ...authoritative.boards,
            [ideaBCopy.id]: structuredClone(authoritative.boards[request.sourceIdeaId]!),
          },
        }
        return {
          ok: true as const,
          value: {
            kind: 'duplicate-idea' as const,
            operationId: request.operationId,
            previousRevision,
            revision: nextRevision,
            targetIdeaId: ideaBCopy.id,
            insertedRecordIds: [],
            importedAssetIds: [],
            replayed: false,
          },
        }
      }),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().setCardText(cardA.id, 'Deferred A before duplicate B')
    const duplicatePromise = useGraph.getState().duplicateIdea(ideaB.id, 'Board B Copy')
    await duplicateHydrateEnteredPromise

    useGraph.getState().setCardText(cardA.id, 'Typed during duplicate B')
    const blockedId = useGraph.getState().addCard('note', { x: 90, y: 90 })
    expect(useGraph.getState().cards.some((c) => c.id === blockedId)).toBe(false)
    expect(useGraph.getState().cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Deferred A before duplicate B')

    releaseDuplicateHydrate()
    await duplicatePromise
    expect(useGraph.getState().currentIdeaId).toBe(ideaBCopy.id)
    await useGraph.getState().flushBackgroundIdeaWrites()
    await persistence.flush()
    expect(authoritative.boards[ideaA.id]?.cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Typed during duplicate B')
  })

  it('keeps nativeTransferError null when local deferred capture preflight fails before import or restore IPC', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r11-4-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const cardA: Card = {
      id: 'card-r11-4-a',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'blk-r11-4-a', text: 'Initial' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    const authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r11-4',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA],
      boards: { [ideaA.id]: board([cardA]) },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async () => profileServiceFailure('internal')),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation: 0, revision: 1 } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().setCardText(cardA.id, 'Pending edit with -0')
    useGraph.setState((state) => ({
      cards: state.cards.map((card) => (
        card.id === cardA.id ? { ...card, position: { x: -0, y: 20 } } : card
      )),
    }))

    expect(await useGraph.getState().importIdeaFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()
    expect(bridge.importIdeaClosure).not.toHaveBeenCalled()

    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()
    expect(bridge.restorePortableBackup).not.toHaveBeenCalled()
  })

  it('freezes active board A edits while non-optimistic loadIdea(B) awaits a held prior write', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r12-1a-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r12-1a-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const cardA: Card = {
      id: 'card-r12-1a-a',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'blk-r12-1a-a', text: 'Original A' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r12-1a',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board([cardA]), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let holdFirstCommit = true
    let firstCommitEntered!: () => void
    const firstCommitEnteredPromise = new Promise<void>((res) => {
      firstCommitEntered = res
    })
    let releaseFirstCommit!: () => void
    const firstCommitGate = new Promise<void>((res) => {
      releaseFirstCommit = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdFirstCommit) {
          holdFirstCommit = false
          firstCommitEntered()
          await firstCommitGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().addCard('note', { x: 60, y: 60 })
    await firstCommitEnteredPromise
    const cardIdsBeforeSwitch = useGraph.getState().cards.map((c) => c.id)

    const switchPromise = useGraph.getState().loadIdea(ideaB.id)
    await Promise.resolve()

    useGraph.getState().setCardText(cardA.id, 'Blocked during switch')
    const blockedId = useGraph.getState().addCard('note', { x: 100, y: 100 })
    expect(useGraph.getState().cards.some((c) => c.id === blockedId)).toBe(false)
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(cardIdsBeforeSwitch)
    expect(useGraph.getState().cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Original A')

    releaseFirstCommit()
    await switchPromise
    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    const noteOnB = useGraph.getState().addCard('note', { x: 40, y: 40 })
    expect(useGraph.getState().cards.some((c) => c.id === noteOnB)).toBe(true)
  })

  it('freezes active board A edits while createIdea awaits a held prior write', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r12-1b-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const cardA: Card = {
      id: 'card-r12-1b-a',
      kind: 'note',
      position: { x: 20, y: 20 },
      blocks: [{ id: 'blk-r12-1b-a', text: 'Original A' }],
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r12-1b',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA],
      boards: { [ideaA.id]: board([cardA]) },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let holdFirstCommit = true
    let firstCommitEntered!: () => void
    const firstCommitEnteredPromise = new Promise<void>((res) => {
      firstCommitEntered = res
    })
    let releaseFirstCommit!: () => void
    const firstCommitGate = new Promise<void>((res) => {
      releaseFirstCommit = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdFirstCommit) {
          holdFirstCommit = false
          firstCommitEntered()
          await firstCommitGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().addCard('note', { x: 60, y: 60 })
    await firstCommitEnteredPromise
    const cardIdsBeforeCreate = useGraph.getState().cards.map((c) => c.id)

    const createPromise = useGraph.getState().createIdea('New Board')
    await Promise.resolve()

    useGraph.getState().setCardText(cardA.id, 'Blocked during create')
    const blockedId = useGraph.getState().addCard('note', { x: 100, y: 100 })
    expect(useGraph.getState().cards.some((c) => c.id === blockedId)).toBe(false)
    expect(useGraph.getState().cards.map((c) => c.id)).toEqual(cardIdsBeforeCreate)
    expect(useGraph.getState().cards.find((c) => c.id === cardA.id)?.blocks[0]?.text).toBe('Original A')

    releaseFirstCommit()
    await createPromise
    expect(useGraph.getState().currentIdeaId).not.toBe(ideaA.id)
    const noteOnNew = useGraph.getState().addCard('note', { x: 40, y: 40 })
    expect(useGraph.getState().cards.some((c) => c.id === noteOnNew)).toBe(true)
  })

  it('keeps nativeTransferError null when async checkpoint flush or held export fails before transfer IPC', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r12-2-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r12-2',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA],
      boards: { [ideaA.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let flushFailBusy = true
    let holdNextCommit = false
    let commitEntered!: () => void
    let commitEnteredPromise = new Promise<void>((res) => {
      commitEntered = res
    })
    let releaseCommit!: () => void
    let commitGate = new Promise<void>((res) => {
      releaseCommit = res
    })
    let exportEntered!: () => void
    const exportEnteredPromise = new Promise<void>((res) => {
      exportEntered = res
    })
    let releaseExport!: () => void
    const exportGate = new Promise<void>((res) => {
      releaseExport = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdNextCommit) {
          holdNextCommit = false
          commitEntered()
          await commitGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => {
        exportEntered()
        await exportGate
        return { ok: true as const, value: { cancelled: true as const } }
      }),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    expect(await useGraph.getState().importIdeaFromNative()).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()
    expect(bridge.importIdeaClosure).not.toHaveBeenCalled()

    holdNextCommit = true
    useGraph.getState().addCard('note', { x: 40, y: 40 })
    await commitEnteredPromise
    const restoreBusyPromise = useGraph.getState().restoreFullBackupFromNative()
    releaseCommit()
    expect(await restoreBusyPromise).toBe(false)
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().nativeTransferError).toBeNull()
    expect(bridge.restorePortableBackup).not.toHaveBeenCalled()

    flushFailBusy = false
    const exportPromise = useGraph.getState().exportFullBackup()
    await exportEnteredPromise

    const importPromise = useGraph.getState().importIdeaFromNative()

    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe('busy')
    expect(useGraph.getState().nativeTransferError).toBeNull()
    expect(bridge.restorePortableBackup).not.toHaveBeenCalled()

    expect(bridge.importIdeaClosure).not.toHaveBeenCalled()
    releaseExport()
    expect(await exportPromise).toBe(false)
    expect(await importPromise).toBe(false)
    expect(bridge.importIdeaClosure).toHaveBeenCalledTimes(1)
    expect(useGraph.getState().nativeTransferError).toBeNull()
    expect(useGraph.getState().saveState).toBe('saved')

    commitEnteredPromise = new Promise<void>((res) => { commitEntered = res })
    commitGate = new Promise<void>((res) => { releaseCommit = res })
    void commitEnteredPromise
    void commitGate
  })

  it('serializes overlapping createIdea and loadIdea behind a held write so create authorization never drifts against loadIdea', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r13-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r13-1-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r13-1',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let authTick = 0
    let pendingAuth: { ideaId: string; createdAt: string } | null = null
    let holdFirstWrite = true
    let firstWriteEntered!: () => void
    const firstWriteEnteredPromise = new Promise<void>((res) => {
      firstWriteEntered = res
    })
    let releaseFirstWrite!: () => void
    const firstWriteGate = new Promise<void>((res) => {
      releaseFirstWrite = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => {
        authTick += 1
        const createdAt = `2026-07-20T00:05:0${authTick}.000Z`
        pendingAuth = { ideaId, createdAt }
        return {
          ok: true as const,
          value: { ideaId, authorized: true as const, createdAt },
        }
      }),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const existingIds = new Set(authoritative.ideas.map((idea) => idea.id))
        const newlyAdded = projection.ideas.filter((idea: IdeaSummary) => !existingIds.has(idea.id))
        if (newlyAdded.length > 0) {
          if (newlyAdded.length !== 1
            || !pendingAuth
            || newlyAdded[0]!.id !== pendingAuth.ideaId
            || newlyAdded[0]!.createdAt !== pendingAuth.createdAt) {
            return profileServiceFailure('invalid')
          }
          pendingAuth = null
        } else if (pendingAuth) {
          authTick += 1
          pendingAuth = { ...pendingAuth, createdAt: `2026-07-20T00:05:0${authTick}.000Z` }
        }
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdFirstWrite) {
          holdFirstWrite = false
          firstWriteEntered()
          await firstWriteGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().addCard('note', { x: 40, y: 40 })
    await firstWriteEnteredPromise

    const createPromise = useGraph.getState().createIdea('Board New')
    const loadBPromise = useGraph.getState().loadIdea(ideaB.id)

    releaseFirstWrite()
    const [createdId] = await Promise.all([createPromise, loadBPromise])

    expect(typeof createdId).toBe('string')
    expect(useGraph.getState().hydrated).toBe(true)
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)
    expect(authoritative.ideas.some((i) => i.id === createdId && i.name === 'Board New')).toBe(true)
    expect(authoritative.activeIdeaId).toBe(ideaB.id)
  })

  it('returns created board id on createIdea success and null on failure', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r13-2-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r13-2',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA],
      boards: { [ideaA.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let failCreateAuth = true
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => (
        failCreateAuth
          ? profileServiceFailure('busy')
          : {
              ok: true as const,
              value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
            }
      )),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    expect(await useGraph.getState().createIdea('Will Fail')).toBeNull()
    expect(useGraph.getState().saveState).toBe('failed')
    expect(useGraph.getState().currentIdeaId).toBe(ideaA.id)

    failCreateAuth = false
    const createdId = await useGraph.getState().createIdea('Created Board')
    expect(typeof createdId).toBe('string')
    expect(createdId).not.toBe(ideaA.id)
    expect(useGraph.getState().currentIdeaId).toBe(createdId)
    expect(useGraph.getState().saveState).toBe('saved')
  })

  it('clears stale nativeTransferError before early overlap guard in importIdeaFromNative and restoreFullBackupFromNative', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r13-4-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r13-4',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA],
      boards: { [ideaA.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let createEntered!: () => void
    let createEnteredPromise = new Promise<void>((res) => {
      createEntered = res
    })
    let releaseCreate!: () => void
    let createGate = new Promise<void>((res) => {
      releaseCreate = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => {
        createEntered()
        await createGate
        return {
          ok: true as const,
          value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
        }
      }),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => profileServiceFailure('invalid')),
      restorePortableBackup: vi.fn(async () => profileServiceFailure('invalid')),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    expect(await useGraph.getState().importIdeaFromNative()).toBe(false)
    expect(useGraph.getState().nativeTransferError).toBe('import')

    const create1 = useGraph.getState().createIdea('Board 1')
    await createEnteredPromise
    const importAfterCreate = useGraph.getState().importIdeaFromNative()
    expect(useGraph.getState().nativeTransferError).toBeNull()
    expect(bridge.importIdeaClosure).toHaveBeenCalledTimes(1)
    releaseCreate()
    await create1
    expect(await importAfterCreate).toBe(false)
    expect(bridge.importIdeaClosure).toHaveBeenCalledTimes(2)
    expect(useGraph.getState().nativeTransferError).toBe('import')

    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(false)
    expect(useGraph.getState().nativeTransferError).toBe('restore')

    createEnteredPromise = new Promise<void>((res) => { createEntered = res })
    createGate = new Promise<void>((res) => { releaseCreate = res })
    const create2 = useGraph.getState().createIdea('Board 2')
    await createEnteredPromise
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe('busy')
    expect(useGraph.getState().nativeTransferError).toBeNull()
    releaseCreate()
    await create2
  })

  it('serializes createIdea followed by duplicateIdea, renameIdea, and exportIdea behind a held write without auth timestamp drift', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r14-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r14-1-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r14-1',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let authTick = 0
    let pendingAuth: { ideaId: string; createdAt: string } | null = null
    let holdFirstWrite = true
    let firstWriteEntered!: () => void
    const firstWriteEnteredPromise = new Promise<void>((res) => {
      firstWriteEntered = res
    })
    let releaseFirstWrite!: () => void
    const firstWriteGate = new Promise<void>((res) => {
      releaseFirstWrite = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => {
        authTick += 1
        const createdAt = `2026-07-20T00:05:0${authTick}.000Z`
        pendingAuth = { ideaId, createdAt }
        return {
          ok: true as const,
          value: { ideaId, authorized: true as const, createdAt },
        }
      }),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const existingIds = new Set(authoritative.ideas.map((idea) => idea.id))
        const newlyAdded = projection.ideas.filter((idea: IdeaSummary) => !existingIds.has(idea.id))
        if (newlyAdded.length > 0) {
          if (newlyAdded.length !== 1
            || !pendingAuth
            || newlyAdded[0]!.id !== pendingAuth.ideaId
            || newlyAdded[0]!.createdAt !== pendingAuth.createdAt) {
            return profileServiceFailure('invalid')
          }
          pendingAuth = null
        } else if (pendingAuth) {
          authTick += 1
          pendingAuth = { ...pendingAuth, createdAt: `2026-07-20T00:05:0${authTick}.000Z` }
        }
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdFirstWrite) {
          holdFirstWrite = false
          firstWriteEntered()
          await firstWriteGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async (request) => {
        const previousRevision = authoritative.revision
        const nextRevision = previousRevision + 1
        const copyIdea: IdeaSummary = {
          id: 'idea-r14-1-a-copy',
          name: request.name ?? 'Board A Copy',
          createdAt: '2026-07-20T00:06:00.000Z',
          updatedAt: '2026-07-20T00:06:00.000Z',
          lastOpenedAt: '2026-07-20T00:06:00.000Z',
        }
        authoritative = {
          ...authoritative,
          revision: nextRevision,
          activeIdeaId: copyIdea.id,
          ideas: [...authoritative.ideas, copyIdea],
          boards: {
            ...authoritative.boards,
            [copyIdea.id]: structuredClone(authoritative.boards[request.sourceIdeaId]!),
          },
        }
        return {
          ok: true as const,
          value: {
            kind: 'duplicate-idea' as const,
            operationId: request.operationId,
            previousRevision,
            revision: nextRevision,
            targetIdeaId: copyIdea.id,
            insertedRecordIds: [],
            importedAssetIds: [],
            replayed: false,
          },
        }
      }),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().addCard('note', { x: 40, y: 40 })
    await firstWriteEnteredPromise

    const createPromise = useGraph.getState().createIdea('Board New')
    const duplicatePromise = useGraph.getState().duplicateIdea(ideaA.id, 'Board A Copy')
    const renamePromise = useGraph.getState().renameIdea(ideaB.id, 'Board B Renamed')
    const exportPromise = useGraph.getState().exportIdea(ideaA.id)

    releaseFirstWrite()
    const [createdId] = await Promise.all([createPromise, duplicatePromise, renamePromise, exportPromise])

    expect(typeof createdId).toBe('string')
    expect(useGraph.getState().hydrated).toBe(true)
    expect(useGraph.getState().saveState).toBe('saved')
    expect(authoritative.ideas.some((i) => i.id === createdId && i.name === 'Board New')).toBe(true)
    expect(authoritative.ideas.some((i) => i.id === 'idea-r14-1-a-copy' && i.name === 'Board A Copy')).toBe(true)
    expect(authoritative.ideas.find((i) => i.id === ideaB.id)?.name).toBe('Board B Renamed')
  })

  it('stays failed after a loadIdea that failed post-commit, and Retry reconciles to the saved Board across a held ack', async () => {
    vi.useFakeTimers()
    try {
      const ideaA: IdeaSummary = {
        id: 'idea-r14-2-a',
        name: 'Board A',
        createdAt: '2026-07-20T00:00:00.000Z',
        updatedAt: '2026-07-20T00:00:00.000Z',
        lastOpenedAt: '2026-07-20T00:00:00.000Z',
      }
      const ideaB: IdeaSummary = {
        id: 'idea-r14-2-b',
        name: 'Board B',
        createdAt: '2026-07-20T00:01:00.000Z',
        updatedAt: '2026-07-20T00:01:00.000Z',
        lastOpenedAt: '2026-07-20T00:01:00.000Z',
      }
      const baseFixture = createCompleteProfileFixture().snapshot
      let authoritative: typeof baseFixture = {
        ...baseFixture,
        profileId: 'profile-r14-2',
        revision: 1,
        activeIdeaId: ideaA.id,
        ideas: [ideaA, ideaB],
        boards: { [ideaA.id]: board(), [ideaB.id]: board() },
        modTemplates: [],
        modInstances: [],
        profileSettings: [],
      }
      let generation = 0
      let flushCallCount = 0
      let flushFailBusy = false
      let holdFirstCommit = true
      let firstCommitEntered!: () => void
      const firstCommitEnteredPromise = new Promise<void>((res) => {
        firstCommitEntered = res
      })
      let releaseFirstCommit!: () => void
      const firstCommitGate = new Promise<void>((res) => {
        releaseFirstCommit = res
      })
      let holdNextAck = false
      let ackEntered!: () => void
      const ackEnteredPromise = new Promise<void>((res) => {
        ackEntered = res
      })
      let releaseAck!: () => void
      const ackGate = new Promise<void>((res) => {
        releaseAck = res
      })
      const bridge: InstalledProfileBridge = {
        runtimeProbe: vi.fn(async () => ({
          chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
        })),
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'eido-desktop-gui',
            snapshot: structuredClone(authoritative),
            acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => {
          if (holdNextAck) {
            holdNextAck = false
            ackEntered()
            await ackGate
          }
          return {
            ok: true as const,
            value: { acknowledged: true as const, epoch, revision },
          }
        }),
        createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
          ok: true as const,
          value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
        })),
        commitGuiProjection: vi.fn(async (projection) => {
          generation += 1
          const nextBoards: Record<string, SavedBoard> = {}
          for (const idea of projection.ideas) {
            nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
          }
          authoritative = {
            ...authoritative,
            revision: authoritative.revision + 1,
            activeIdeaId: projection.activeIdeaId,
            ideas: [...projection.ideas],
            boards: nextBoards,
          }
          if (holdFirstCommit) {
            holdFirstCommit = false
            firstCommitEntered()
            await firstCommitGate
          }
          return {
            ok: true as const,
            value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => {
          flushCallCount += 1
          return flushFailBusy || flushCallCount === 2
            ? profileServiceFailure('busy')
            : { ok: true as const, value: { generation, revision: authoritative.revision } }
        }),
        status: vi.fn(async () => profileServiceFailure('internal')),
        capabilities: vi.fn(async () => profileServiceFailure('internal')),
        query: vi.fn(async () => profileServiceFailure('internal')),
        exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
        importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
        restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
        startFresh: vi.fn(async () => profileServiceFailure('internal')),
      }

      const persistence = createProfileRendererPersistence(bridge, {
        now: () => '2026-07-20T00:10:00.000Z',
      })
      configure(persistence)
      await persistence.hydrate()

      useGraph.getState().addCard('note', { x: 40, y: 40 })
      await firstCommitEnteredPromise
      const switchPromise = useGraph.getState().loadIdea(ideaB.id)
      releaseFirstCommit()
      await switchPromise
      expect(flushCallCount).toBe(2)
      expect(authoritative.activeIdeaId).toBe(ideaB.id)
      expect(useGraph.getState().saveState).toBe('failed')

      holdNextAck = true
      const retryPromise = useGraph.getState().retrySave()
      await ackEnteredPromise

      releaseAck()
      await retryPromise
      expect(useGraph.getState().saveState).toBe('saved')
      expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)

      void flushFailBusy
    } finally {
      vi.useRealTimers()
    }
  })

  it('completes an earlier queued duplicateIdea(A) before a later queued deleteIdea(A) while blocking live edits and post-delete duplicates immediately', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r15-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r15-1-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r15-1',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let holdFirstWrite = true
    let firstWriteEntered!: () => void
    const firstWriteEnteredPromise = new Promise<void>((res) => {
      firstWriteEntered = res
    })
    let releaseFirstWrite!: () => void
    const firstWriteGate = new Promise<void>((res) => {
      releaseFirstWrite = res
    })
    const duplicateIdeaBridge = vi.fn(async (request: { operationId: string; sourceIdeaId: string; name?: string }) => {
      const previousRevision = authoritative.revision
      const nextRevision = previousRevision + 1
      const copyIdea: IdeaSummary = {
        id: 'idea-r15-1-a-copy',
        name: request.name ?? 'Board A Copy',
        createdAt: '2026-07-20T00:06:00.000Z',
        updatedAt: '2026-07-20T00:06:00.000Z',
        lastOpenedAt: '2026-07-20T00:06:00.000Z',
      }
      authoritative = {
        ...authoritative,
        revision: nextRevision,
        activeIdeaId: copyIdea.id,
        ideas: [...authoritative.ideas, copyIdea],
        boards: {
          ...authoritative.boards,
          [copyIdea.id]: structuredClone(authoritative.boards[request.sourceIdeaId]!),
        },
      }
      return {
        ok: true as const,
        value: {
          kind: 'duplicate-idea' as const,
          operationId: request.operationId,
          previousRevision,
          revision: nextRevision,
          targetIdeaId: copyIdea.id,
          insertedRecordIds: [],
          importedAssetIds: [],
          replayed: false,
        },
      }
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdFirstWrite) {
          holdFirstWrite = false
          firstWriteEntered()
          await firstWriteGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: duplicateIdeaBridge,
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().addCard('note', { x: 40, y: 40 })
    await firstWriteEnteredPromise

    const duplicateBeforeDelete = useGraph.getState().duplicateIdea(ideaA.id, 'Board A Copy')
    const deleteA = useGraph.getState().deleteIdea(ideaA.id)

    const blockedEditId = useGraph.getState().addCard('note', { x: 90, y: 90 })
    expect(useGraph.getState().cards.some((c) => c.id === blockedEditId)).toBe(false)
    const duplicateAfterDelete = useGraph.getState().duplicateIdea(ideaA.id, 'Blocked Copy')

    releaseFirstWrite()
    await Promise.all([duplicateBeforeDelete, deleteA, duplicateAfterDelete])

    expect(duplicateIdeaBridge).toHaveBeenCalledTimes(1)
    expect(useGraph.getState().saveState).toBe('saved')
    expect(authoritative.ideas.map((i) => i.id)).toEqual([ideaB.id, 'idea-r15-1-a-copy'])
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaB.id, 'idea-r15-1-a-copy'])
  })

  it('settles SQLite and Zustand consistently on A when loadIdea(A) is queued behind loadIdea(B) while A is displayed', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r15-2a-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r15-2a-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r15-2a',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    let holdFirstWrite = true
    let firstWriteEntered!: () => void
    const firstWriteEnteredPromise = new Promise<void>((res) => {
      firstWriteEntered = res
    })
    let releaseFirstWrite!: () => void
    const firstWriteGate = new Promise<void>((res) => {
      releaseFirstWrite = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdFirstWrite) {
          holdFirstWrite = false
          firstWriteEntered()
          await firstWriteGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    useGraph.getState().addCard('note', { x: 40, y: 40 })
    await firstWriteEnteredPromise

    const loadB = useGraph.getState().loadIdea(ideaB.id)
    await Promise.resolve()
    const loadA = useGraph.getState().loadIdea(ideaA.id)

    releaseFirstWrite()
    await Promise.all([loadB, loadA])

    expect(authoritative.activeIdeaId).toBe(ideaA.id)
    expect(useGraph.getState().currentIdeaId).toBe(ideaA.id)
    expect(useGraph.getState().saveState).toBe('saved')
  })

  it('latches packagedCatalogReconcileRequired when loadIdea(B) fails post-commit busy with loadIdea(A) queued behind it', async () => {
    vi.useFakeTimers()
    try {
      const ideaA: IdeaSummary = {
        id: 'idea-r15-2b-a',
        name: 'Board A',
        createdAt: '2026-07-20T00:00:00.000Z',
        updatedAt: '2026-07-20T00:00:00.000Z',
        lastOpenedAt: '2026-07-20T00:00:00.000Z',
      }
      const ideaB: IdeaSummary = {
        id: 'idea-r15-2b-b',
        name: 'Board B',
        createdAt: '2026-07-20T00:01:00.000Z',
        updatedAt: '2026-07-20T00:01:00.000Z',
        lastOpenedAt: '2026-07-20T00:01:00.000Z',
      }
      const baseFixture = createCompleteProfileFixture().snapshot
      let authoritative: typeof baseFixture = {
        ...baseFixture,
        profileId: 'profile-r15-2b',
        revision: 1,
        activeIdeaId: ideaA.id,
        ideas: [ideaA, ideaB],
        boards: { [ideaA.id]: board(), [ideaB.id]: board() },
        modTemplates: [],
        modInstances: [],
        profileSettings: [],
      }
      let generation = 0
      let flushCallCount = 0
      let failAfterFirstFlush = true
      let holdFirstWrite = true
      let firstWriteEntered!: () => void
      const firstWriteEnteredPromise = new Promise<void>((res) => {
        firstWriteEntered = res
      })
      let releaseFirstWrite!: () => void
      const firstWriteGate = new Promise<void>((res) => {
        releaseFirstWrite = res
      })
      const bridge: InstalledProfileBridge = {
        runtimeProbe: vi.fn(async () => ({
          chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
        })),
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'eido-desktop-gui',
            snapshot: structuredClone(authoritative),
            acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
          ok: true as const,
          value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
        })),
        commitGuiProjection: vi.fn(async (projection) => {
          generation += 1
          const nextBoards: Record<string, SavedBoard> = {}
          for (const idea of projection.ideas) {
            nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
          }
          authoritative = {
            ...authoritative,
            revision: authoritative.revision + 1,
            activeIdeaId: projection.activeIdeaId,
            ideas: [...projection.ideas],
            boards: nextBoards,
          }
          if (holdFirstWrite) {
            holdFirstWrite = false
            firstWriteEntered()
            await firstWriteGate
          }
          return {
            ok: true as const,
            value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => {
          flushCallCount += 1
          return failAfterFirstFlush && flushCallCount >= 2
            ? profileServiceFailure('busy')
            : { ok: true as const, value: { generation, revision: authoritative.revision } }
        }),
        status: vi.fn(async () => profileServiceFailure('internal')),
        capabilities: vi.fn(async () => profileServiceFailure('internal')),
        query: vi.fn(async () => profileServiceFailure('internal')),
        exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
        importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
        inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
        restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
        startFresh: vi.fn(async () => profileServiceFailure('internal')),
      }

      const persistence = createProfileRendererPersistence(bridge, {
        now: () => '2026-07-20T00:10:00.000Z',
      })
      configure(persistence)
      await persistence.hydrate()

      useGraph.getState().addCard('note', { x: 40, y: 40 })
      await firstWriteEnteredPromise

      const loadB = useGraph.getState().loadIdea(ideaB.id)
      await Promise.resolve()
      const loadA = useGraph.getState().loadIdea(ideaA.id)

      releaseFirstWrite()
      await Promise.all([loadB, loadA])

      expect(authoritative.activeIdeaId).toBe(ideaB.id)
      expect(useGraph.getState().saveState).toBe('failed')

      failAfterFirstFlush = false
      await useGraph.getState().retrySave()
      expect(useGraph.getState().saveState).toBe('saved')
      expect(useGraph.getState().currentIdeaId).toBe(ideaB.id)

    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves strict FIFO serialization when a synchronous Zustand subscriber triggers a second catalog op during enqueueStoreCatalogOp first op', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r15-3-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r15-3-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    let authoritative: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r15-3',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let generation = 0
    const commitOrder: string[] = []
    let createAuthEntered!: () => void
    const createAuthEnteredPromise = new Promise<void>((res) => {
      createAuthEntered = res
    })
    let releaseCreateAuth!: () => void
    const createAuthGate = new Promise<void>((res) => {
      releaseCreateAuth = res
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => {
        createAuthEntered()
        await createAuthGate
        return {
          ok: true as const,
          value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
        }
      }),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const existingIds = new Set(authoritative.ideas.map((idea) => idea.id))
        if (projection.ideas.some((idea: IdeaSummary) => !existingIds.has(idea.id))) {
          commitOrder.push('create')
        } else if (projection.ideas.some((idea: IdeaSummary) => idea.id === ideaB.id && idea.name === 'Renamed In Subscriber')) {
          commitOrder.push('rename')
        }
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({ ok: true as const, value: { generation, revision: authoritative.revision } })),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: vi.fn(async () => profileServiceFailure('internal')),
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    let subscriberRenamePromise: Promise<void> | undefined
    const unsubscribe = useGraph.subscribe((state) => {
      if (!subscriberRenamePromise && state.saveState === 'saving') {
        subscriberRenamePromise = useGraph.getState().renameIdea(ideaB.id, 'Renamed In Subscriber')
      }
    })
    try {
      const createPromise = useGraph.getState().createIdea('Board New')
      await createAuthEnteredPromise
      expect(subscriberRenamePromise).toBeDefined()

      await Promise.resolve()
      await Promise.resolve()
      expect(commitOrder).toEqual([])

      releaseCreateAuth()
      const [createdId] = await Promise.all([createPromise, subscriberRenamePromise!])
      expect(typeof createdId).toBe('string')
      expect(commitOrder).toEqual(['create', 'rename'])
      expect(authoritative.ideas.find((i) => i.id === ideaB.id)?.name).toBe('Renamed In Subscriber')
      expect(useGraph.getState().saveState).toBe('saved')
    } finally {
      unsubscribe()
    }
  })

  it('clears packagedDeletingAdmissionSeq during authoritative update reconciliation so a restored board ID can queue duplicateIdea before deleteIdea', async () => {
    const ideaA: IdeaSummary = {
      id: 'idea-r16-1-a',
      name: 'Board A',
      createdAt: '2026-07-20T00:00:00.000Z',
      updatedAt: '2026-07-20T00:00:00.000Z',
      lastOpenedAt: '2026-07-20T00:00:00.000Z',
    }
    const ideaB: IdeaSummary = {
      id: 'idea-r16-1-b',
      name: 'Board B',
      createdAt: '2026-07-20T00:01:00.000Z',
      updatedAt: '2026-07-20T00:01:00.000Z',
      lastOpenedAt: '2026-07-20T00:01:00.000Z',
    }
    const baseFixture = createCompleteProfileFixture().snapshot
    const initialSnapshot: typeof baseFixture = {
      ...baseFixture,
      profileId: 'profile-r16-1',
      revision: 1,
      activeIdeaId: ideaA.id,
      ideas: [ideaA, ideaB],
      boards: { [ideaA.id]: board(), [ideaB.id]: board() },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
    }
    let authoritative = structuredClone(initialSnapshot)
    let generation = 0
    let flushFailBusy = true
    let holdNextWrite = false
    let heldWriteEntered!: () => void
    const heldWriteEnteredPromise = new Promise<void>((res) => {
      heldWriteEntered = res
    })
    let releaseHeldWrite!: () => void
    const heldWriteGate = new Promise<void>((res) => {
      releaseHeldWrite = res
    })
    const duplicateIdeaBridge = vi.fn(async (request: { operationId: string; sourceIdeaId: string; name?: string }) => {
      const previousRevision = authoritative.revision
      const nextRevision = previousRevision + 1
      const copyIdea: IdeaSummary = {
        id: 'idea-r16-1-b-copy',
        name: request.name ?? 'Board B Copy',
        createdAt: '2026-07-20T00:08:00.000Z',
        updatedAt: '2026-07-20T00:08:00.000Z',
        lastOpenedAt: '2026-07-20T00:08:00.000Z',
      }
      authoritative = {
        ...authoritative,
        revision: nextRevision,
        activeIdeaId: copyIdea.id,
        ideas: [...authoritative.ideas, copyIdea],
        boards: {
          ...authoritative.boards,
          [copyIdea.id]: structuredClone(authoritative.boards[request.sourceIdeaId]!),
        },
      }
      return {
        ok: true as const,
        value: {
          kind: 'duplicate-idea' as const,
          operationId: request.operationId,
          previousRevision,
          revision: nextRevision,
          targetIdeaId: copyIdea.id,
          insertedRecordIds: [],
          importedAssetIds: [],
          replayed: false,
        },
      }
    })
    const bridge: InstalledProfileBridge = {
      runtimeProbe: vi.fn(async () => ({
        chromium: '1', electron: '1', node: '1', sqlite: '1', profileAuthority: 'installed' as const,
      })),
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'eido-desktop-gui',
          snapshot: structuredClone(authoritative),
          acknowledgement: { epoch: `epoch-${authoritative.revision}`, revision: authoritative.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-20T00:05:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection) => {
        generation += 1
        const nextBoards: Record<string, SavedBoard> = {}
        for (const idea of projection.ideas) {
          nextBoards[idea.id] = projection.boardReplacements[idea.id] ?? authoritative.boards[idea.id]!
        }
        authoritative = {
          ...authoritative,
          revision: authoritative.revision + 1,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...projection.ideas],
          boards: nextBoards,
        }
        if (holdNextWrite) {
          holdNextWrite = false
          heldWriteEntered()
          await heldWriteGate
        }
        return {
          ok: true as const,
          value: { generation, revision: authoritative.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => (
        flushFailBusy
          ? profileServiceFailure('busy')
          : { ok: true as const, value: { generation, revision: authoritative.revision } }
      )),
      status: vi.fn(async () => profileServiceFailure('internal')),
      capabilities: vi.fn(async () => profileServiceFailure('internal')),
      query: vi.fn(async () => profileServiceFailure('internal')),
      exportPortable: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      exportIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      duplicateIdea: duplicateIdeaBridge,
      importIdeaClosure: vi.fn(async () => ({ ok: true as const, value: { cancelled: true as const } })),
      restorePortableBackup: vi.fn(async (request) => {
        const previousRevision = authoritative.revision
        const nextRevision = previousRevision + 1
        authoritative = {
          ...structuredClone(initialSnapshot),
          revision: nextRevision,
        }
        return {
          ok: true as const,
          value: {
            mode: 'restore-portable-backup' as const,
            operationId: request.operationId,
            previousRevision,
            profileId: authoritative.profileId,
            revision: nextRevision,
            quarantinedCurrentState: true,
          },
        }
      }),
      inspectRecovery: vi.fn(async () => profileServiceFailure('internal')),
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
      startFresh: vi.fn(async () => profileServiceFailure('internal')),
    }

    const persistence = createProfileRendererPersistence(bridge, {
      now: () => '2026-07-20T00:10:00.000Z',
    })
    configure(persistence)
    await persistence.hydrate()

    await useGraph.getState().deleteIdea(ideaB.id)
    expect(useGraph.getState().saveState).toBe('failed')

    flushFailBusy = false
    await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    const agentCard: Card = {
      id: 'card-agent-r16-1',
      kind: 'note',
      position: { x: 80, y: 80 },
      blocks: [{ id: 'blk-agent-r16-1', text: 'Agent card' }],
    }
    authoritative = {
      ...authoritative,
      revision: authoritative.revision + 1,
      boards: {
        ...authoritative.boards,
        [ideaA.id]: {
          ...authoritative.boards[ideaA.id]!,
          cards: [...authoritative.boards[ideaA.id]!.cards, agentCard],
        },
      },
    }
    expect(persistence.applyAuthoritativeSnapshot(structuredClone(authoritative))).toEqual({
      status: 'applied',
      revision: authoritative.revision,
    })
    await persistence.finishAuthoritativeMutation()
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id])

    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe(true)
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id, ideaB.id])

    holdNextWrite = true
    useGraph.getState().addCard('note', { x: 40, y: 40 })
    await heldWriteEnteredPromise

    const duplicateB = useGraph.getState().duplicateIdea(ideaB.id, 'Board B Copy')
    const deleteB = useGraph.getState().deleteIdea(ideaB.id)

    releaseHeldWrite()
    await Promise.all([duplicateB, deleteB])

    expect(duplicateIdeaBridge).toHaveBeenCalledTimes(1)
    expect(authoritative.ideas.map((i) => i.id)).toEqual([ideaA.id, 'idea-r16-1-b-copy'])
    expect(useGraph.getState().ideas.map((i) => i.id)).toEqual([ideaA.id, 'idea-r16-1-b-copy'])
    expect(useGraph.getState().saveState).toBe('saved')
  })
  it('reconciles inactive Idea updatedAt after background Profile updates so the next foreground save never rewinds', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const activeIdea = base.ideas[0]!
    const inactiveIdea: IdeaSummary = {
      id: 'idea-two',
      name: 'Background Idea',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const inactiveAsk: Card = {
      id: 'ask-bg',
      kind: 'askAi',
      blocks: [{ id: 'ask-bg-b', text: 'Background research question' }],
      position: { x: 40, y: 40 },
      agentic: true,
      meta: { reachMode: 'research', researchDepth: 'S' },
    }
    const inactiveBoard: SavedBoard = {
      version: 1,
      cards: [inactiveAsk],
      connections: [],
      outputs: [],
      runs: [],
      updatedAt: '2026-07-19T00:00:00.000Z',
    }
    const snapshot = {
      ...base,
      ideas: [activeIdea, inactiveIdea],
      boards: {
        ...base.boards,
        [inactiveIdea.id]: inactiveBoard,
      },
    }

    const latestIdeaUpdatedAt = new Map(
      snapshot.ideas.map((item) => [item.id, item.updatedAt]),
    )
    const latestBoardUpdatedAt = new Map(
      Object.entries(snapshot.boards).map(([id, item]) => [id, item.updatedAt]),
    )
    let nativeGeneration = 0
    let nativeRevision = snapshot.revision
    const committed: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })

    const commitGuiProjection = vi.fn(async (
      projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0],
    ) => {
      for (const nextIdea of projection.ideas) {
        const previous = latestIdeaUpdatedAt.get(nextIdea.id)
        if (previous && Date.parse(nextIdea.updatedAt) < Date.parse(previous)) {
          throw new Error(`GUI projection Idea ${nextIdea.id} cannot rewind updatedAt`)
        }
        latestIdeaUpdatedAt.set(nextIdea.id, nextIdea.updatedAt)
      }
      for (const [ideaId, nextBoard] of Object.entries(projection.boardReplacements)) {
        const previous = latestBoardUpdatedAt.get(ideaId)
        if (previous && Date.parse(nextBoard.updatedAt) < Date.parse(previous)) {
          throw new Error(`GUI projection Board ${ideaId} cannot rewind updatedAt`)
        }
        latestBoardUpdatedAt.set(ideaId, nextBoard.updatedAt)
      }
      committed.push(projection)
      nativeGeneration += 1
      nativeRevision += 1
      return {
        ok: true as const,
        value: {
          generation: nativeGeneration,
          revision: nativeRevision,
          durable: true as const,
          dirty: false as const,
        },
      }
    })

    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot,
          acknowledgement: { epoch: 'epoch-bg-monotonic', revision: snapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection,
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })

    await useGraph.getState().hydrate()
    expect(useGraph.getState().currentIdeaId).toBe(activeIdea.id)

    await useGraph.getState().recordCardResearchJob('ask-bg', 'job-bg-profile', inactiveIdea.id)
    const afterBgIdea = useGraph.getState().ideas.find((item) => item.id === inactiveIdea.id)
    expect(afterBgIdea).toBeDefined()
    expect(Date.parse(afterBgIdea!.updatedAt)).toBeGreaterThan(Date.parse(inactiveIdea.updatedAt))

    useGraph.getState().addCard('note', { x: 120, y: 120 })
    await expect(persistence.flush()).resolves.toMatchObject({ revision: expect.any(Number) })
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')

    const staleState = captureCurrentProfileRendererCommitState()
    persistence.schedule({
      ...staleState,
      ideas: staleState.ideas.map((item) => (
        item.id === inactiveIdea.id
          ? { ...item, updatedAt: inactiveIdea.updatedAt }
          : item
      )),
    })
    await expect(persistence.flush()).resolves.toMatchObject({ revision: expect.any(Number) })
    expect(useGraph.getState().profileStartupState).toBe('ready')

    const bgCommit = committed.find((entry) => entry.boardReplacements[inactiveIdea.id] !== undefined)
    expect(
      researchJobOf(bgCommit?.boardReplacements[inactiveIdea.id]?.cards.find((c) => c.id === 'ask-bg'))?.id,
    ).toBe('job-bg-profile')
  })

  it('awaits packaged Profile flush on foreground recordCardResearchJob and propagates commit failures', async () => {
    const fixture = createCompleteProfileFixture()
    const snapshot = structuredClone(fixture.snapshot)
    const activeIdea = snapshot.ideas[0]!
    const askCard: Card = {
      id: 'ask-fg-profile',
      kind: 'askAi',
      blocks: [{ id: 'afp-b', text: 'Packaged foreground research' }],
      position: { x: 40, y: 40 },
      agentic: true,
      meta: { reachMode: 'research', researchDepth: 'S' },
    }
    snapshot.boards[activeIdea.id] = {
      ...snapshot.boards[activeIdea.id]!,
      cards: [askCard],
      connections: [],
      outputs: [],
      runs: [],
      intentLog: [],
    }
    snapshot.modInstances = []

    let pauseCommit = true
    let commitEntered!: () => void
    let releaseCommit!: () => void
    let failCommit = false
    let nativeGeneration = 0
    let nativeRevision = snapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })

    const commitGuiProjection = vi.fn(async () => {
      if (pauseCommit) {
        pauseCommit = false
        commitEntered()
        await new Promise<void>((resolve) => {
          releaseCommit = resolve
        })
      }
      if (failCommit) {
        return {
          ok: false as const,
          failure: profileServiceFailure('internal'),
        }
      }
      nativeGeneration += 1
      nativeRevision += 1
      return {
        ok: true as const,
        value: {
          generation: nativeGeneration,
          revision: nativeRevision,
          durable: true as const,
          dirty: false as const,
        },
      }
    })

    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot,
          acknowledgement: { epoch: 'epoch-fg-ack', revision: snapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection,
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const waitCommit = new Promise<void>((resolve) => {
      commitEntered = resolve
    })
    let resolved = false
    const pendingAck = useGraph.getState().recordCardResearchJob('ask-fg-profile', 'job-fg-profile-1').then(() => {
      resolved = true
    })
    await waitCommit
    await Promise.resolve()
    expect(resolved).toBe(false)

    releaseCommit()
    await pendingAck
    expect(resolved).toBe(true)
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === 'ask-fg-profile'))?.id).toBe('job-fg-profile-1')

    failCommit = true
    await expect(
      useGraph.getState().recordCardResearchJob('ask-fg-profile', 'job-fg-profile-1'),
    ).rejects.toThrow()
    expect(useGraph.getState().saveState).toBe('failed')

    freezeProfileRendererMutationAdmissionForUpdate()
    await expect(
      useGraph.getState().recordCardResearchJob('ask-fg-profile', 'job-fg-profile-1'),
    ).rejects.toThrow(/mutation admission is closed/i)
  })

  it('defers background updateIdeaBoard during a live Agent barrier so authoritative sync completes ok and both updates persist', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const activeIdea = base.ideas[0]!
    const inactiveIdea: IdeaSummary = {
      id: 'idea-bg-barrier',
      name: 'Inactive Board',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const inactiveAsk: Card = {
      id: 'ask-bg-barrier',
      kind: 'askAi',
      blocks: [{ id: 'abb-b', text: 'Background question' }],
      position: { x: 40, y: 40 },
      agentic: true,
      meta: { reachMode: 'research', researchDepth: 'S' },
    }
    const initial = {
      ...base,
      ideas: [activeIdea, inactiveIdea],
      boards: {
        ...base.boards,
        [inactiveIdea.id]: {
          version: 1 as const,
          cards: [inactiveAsk],
          connections: [],
          outputs: [],
          runs: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
    }

    let currentSnapshot = initial
    let nativeGeneration = 0
    let nativeRevision = initial.revision
    const submitted: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: {
            epoch: `epoch-${currentSnapshot.revision}`,
            revision: currentSnapshot.revision,
          },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (
        projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0],
      ) => {
        submitted.push(projection)
        nativeGeneration += 1
        nativeRevision += 1
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const target = new EventTarget()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const terminalFailures: Error[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    const dispose = registerProfileAgentMutationBarrierHandler(
      target,
      bridge,
      persistence,
      captureCurrentProfileRendererCommitState,
      {
        maxApplyAttempts: 1,
        waitForRetry: async () => undefined,
        onTerminalFailure: (error) => terminalFailures.push(error),
      },
    )

    try {
      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'bg-overlap', phase: 'begin' },
      }))
      await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
        candidate.token === 'bg-overlap' && candidate.phase === 'begin' && candidate.ok
      ))).toBeDefined())

      const bgAckPromise = useGraph.getState().recordCardResearchJob(
        inactiveAsk.id,
        'job-during-barrier',
        inactiveIdea.id,
      )

      const agentCard: Card = {
        id: 'card-agent-barrier',
        kind: 'note',
        position: { x: 640, y: 100 },
        blocks: [{ id: 'cab-b', text: 'Authoritative Agent note' }],
      }
      const authoritativeRevision = nativeRevision + 1
      const activeBoardBefore = currentSnapshot.boards[activeIdea.id]!
      currentSnapshot = {
        ...currentSnapshot,
        revision: authoritativeRevision,
        ideas: currentSnapshot.ideas.map((item) => (
          item.id === activeIdea.id
            ? { ...item, updatedAt: '2026-07-22T00:00:05.000Z' }
            : item
        )),
        boards: {
          ...currentSnapshot.boards,
          [activeIdea.id]: {
            ...activeBoardBefore,
            cards: [...activeBoardBefore.cards, agentCard],
            updatedAt: '2026-07-22T00:00:05.000Z',
          },
        },
      }
      nativeRevision = authoritativeRevision

      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'bg-overlap', phase: 'complete', revision: authoritativeRevision },
      }))
      await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
        candidate.token === 'bg-overlap' && candidate.phase === 'complete'
      ))).toBeDefined())

      const completed = acknowledgements.find((candidate) => (
        candidate.token === 'bg-overlap' && candidate.phase === 'complete'
      ))
      expect(completed).toMatchObject({ ok: true })
      expect(terminalFailures).toEqual([])

      await bgAckPromise
      expect(useGraph.getState().cards.some((c) => c.id === agentCard.id)).toBe(true)
      const bgCommit = submitted.find((entry) => entry.boardReplacements[inactiveIdea.id] !== undefined)
      expect(
        researchJobOf(bgCommit?.boardReplacements[inactiveIdea.id]?.cards.find((c) => c.id === inactiveAsk.id))?.id,
      ).toBe('job-during-barrier')
      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().saveState).toBe('saved')
    } finally {
      dispose()
    }
  })

  it('wakes lifecycle waiters and rejects queued background acknowledgements when authoritative apply enters terminal failure', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const activeIdea = base.ideas[0]!
    const inactiveIdea: IdeaSummary = {
      id: 'idea-bg-terminal',
      name: 'Inactive Board',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const inactiveAsk: Card = {
      id: 'ask-bg-terminal',
      kind: 'askAi',
      blocks: [{ id: 'abt-b', text: 'Background question' }],
      position: { x: 40, y: 40 },
      agentic: true,
      meta: { reachMode: 'research', researchDepth: 'S' },
    }
    const initial = {
      ...base,
      ideas: [activeIdea, inactiveIdea],
      boards: {
        ...base.boards,
        [inactiveIdea.id]: {
          version: 1 as const,
          cards: [inactiveAsk],
          connections: [],
          outputs: [],
          runs: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
    }

    let currentSnapshot = initial
    let nativeGeneration = 0
    let nativeRevision = initial.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: {
            epoch: `epoch-${currentSnapshot.revision}`,
            revision: currentSnapshot.revision,
          },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async () => {
        nativeGeneration += 1
        nativeRevision += 1
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    let ackSettledBeforeTerminal = false
    const queuedBgAck = useGraph.getState().recordCardResearchJob(
      inactiveAsk.id,
      'job-terminal-wake',
      inactiveIdea.id,
    )
    void queuedBgAck.then(
      () => {
        ackSettledBeforeTerminal = true
      },
      () => {
        ackSettledBeforeTerminal = true
      },
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(ackSettledBeforeTerminal).toBe(false)

    const invalidSnapshot = {
      ...initial,
      profileId: 'profile-mismatch-terminal',
      revision: nativeRevision + 1,
    }
    expect(() => persistence.applyAuthoritativeSnapshot(invalidSnapshot)).toThrow(
      ProfileRendererPersistenceError,
    )

    await expect(queuedBgAck).rejects.toThrow(ProfileRendererPersistenceError)
    await expect(useGraph.getState().flushBackgroundIdeaWrites(inactiveIdea.id)).resolves.toBeUndefined()
  })

  it('delivers background group and research settlements onto successor Board A after active Board B deletion handoff without mutating Board B', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const activeIdea = base.ideas[0]!
    const successorIdea: IdeaSummary = {
      id: 'idea-successor',
      name: 'Successor Idea',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const sharedAskId = 'ask-shared-handoff'
    const activeAsk: Card = {
      id: sharedAskId,
      kind: 'askAi',
      blocks: [{ id: 'ash-b', text: 'Active Board B Ask' }],
      position: { x: 20, y: 20 },
      agentic: true,
      meta: { reachMode: 'research', researchDepth: 'S' },
    }
    const successorAsk: Card = {
      id: sharedAskId,
      kind: 'askAi',
      blocks: [{ id: 'ssh-b', text: 'Successor Board A Ask' }],
      position: { x: 20, y: 20 },
      agentic: true,
      meta: {
        reachMode: 'research',
        researchDepth: 'S',
        researchJob: { id: 'job-handoff-settled', submittedAt: '2026-07-19T00:00:00.000Z' },
      },
    }
    const successorResult: Card = {
      id: 'res-handoff',
      kind: 'result',
      blocks: [{ id: 'rh-b', text: '' }],
      position: { x: 260, y: 20 },
    }
    const successorGroup: Card = {
      id: 'group-handoff',
      kind: 'group',
      title: 'Successor Group',
      blocks: [{ id: 'gh-b', text: '' }],
      position: { x: 20, y: 220 },
    }
    const initial = {
      ...base,
      ideas: [activeIdea, successorIdea],
      boards: {
        ...base.boards,
        [activeIdea.id]: {
          version: 1 as const,
          cards: [activeAsk],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [successorIdea.id]: {
          version: 1 as const,
          cards: [successorAsk, successorResult, successorGroup],
          connections: [],
          outputs: [
            {
              id: 'out-res-handoff',
              resultCardId: successorResult.id,
              chosenVersionId: 'ver-res-handoff',
              versions: [
                {
                  id: 'ver-res-handoff',
                  number: 1,
                  text: '',
                  createdAt: '2026-07-19T00:00:00.000Z',
                  fromRunId: 'run-res-handoff',
                },
              ],
            },
            {
              id: 'out-grp-handoff',
              resultCardId: successorGroup.id,
              chosenVersionId: 'ver-grp-handoff',
              versions: [
                {
                  id: 'ver-grp-handoff',
                  number: 1,
                  text: '',
                  createdAt: '2026-07-19T00:00:00.000Z',
                  fromRunId: 'run-grp-handoff',
                  digestKey: 'digest:handoff',
                },
              ],
            },
          ],
          runs: [
            {
              id: 'run-res-handoff',
              startedAt: '2026-07-19T00:00:00.000Z',
              askAiCardId: sharedAskId,
              model: 'default/model',
              usedCardIds: [],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Research question',
              status: 'running' as const,
              producedVersionId: 'ver-res-handoff',
              kind: 'ask' as const,
            },
            {
              id: 'run-grp-handoff',
              startedAt: '2026-07-19T00:00:00.000Z',
              askAiCardId: successorGroup.id,
              model: 'default/model',
              usedCardIds: [],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Compress group',
              status: 'running' as const,
              producedVersionId: 'ver-grp-handoff',
              kind: 'groupDigest' as const,
            },
          ],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
      modInstances: [],
    }

    let pauseDeleteCommit = false
    let deleteCommitEntered!: () => void
    let releaseDeleteCommit!: () => void
    let pauseSuccessorCommit = false
    let successorCommitEntered!: () => void
    let releaseSuccessorCommit!: () => void
    let failCommitIf: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => boolean) | null = null
    let nativeGeneration = 0
    let nativeRevision = initial.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: initial,
          acknowledgement: { epoch: 'epoch-delete-handoff', revision: initial.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseDeleteCommit) {
          pauseDeleteCommit = false
          deleteCommitEntered()
          await new Promise<void>((resolve) => {
            releaseDeleteCommit = resolve
          })
        } else if (pauseSuccessorCommit) {
          pauseSuccessorCommit = false
          successorCommitEntered()
          await new Promise<void>((resolve) => {
            releaseSuccessorCommit = resolve
          })
        }
        if (failCommitIf?.(projection)) {
          return {
            ok: false as const,
            failure: profileServiceFailure('internal'),
          }
        }
        nativeGeneration += 1
        nativeRevision += 1
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    expect(useGraph.getState().currentIdeaId).toBe(activeIdea.id)

    pauseDeleteCommit = true
    const waitDeleteCommit = new Promise<void>((resolve) => {
      deleteCommitEntered = resolve
    })
    const deletePromise = useGraph.getState().deleteIdea(activeIdea.id)
    await waitDeleteCommit
    expect(useGraph.getState().currentIdeaId).toBe(activeIdea.id)

    const groupSettlePromise = useGraph.getState().finishRun(
      'run-grp-handoff',
      successorIdea.id,
      { finalText: 'Completed group digest during handoff' },
    )
    const researchSettlePromise = useGraph.getState().finishRun(
      'run-res-handoff',
      successorIdea.id,
      {
        finalText: 'Completed paid report during handoff',
        clearResearchJob: { cardId: sharedAskId, expectedJobId: 'job-handoff-settled' },
      },
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(useGraph.getState().currentIdeaId).toBe(activeIdea.id)
    expect(useGraph.getState().runs).toEqual([])
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === sharedAskId))).toBeNull()

    pauseSuccessorCommit = true
    const waitSuccessorCommit = new Promise<void>((resolve) => {
      successorCommitEntered = resolve
    })
    let groupSettled = false
    let researchSettled = false
    void groupSettlePromise.then(() => {
      groupSettled = true
    })
    void researchSettlePromise.then(() => {
      researchSettled = true
    })

    releaseDeleteCommit()
    await deletePromise
    await waitSuccessorCommit
    await Promise.resolve()
    expect(groupSettled).toBe(false)
    expect(researchSettled).toBe(false)

    releaseSuccessorCommit()
    await Promise.all([groupSettlePromise, researchSettlePromise])
    expect(groupSettled).toBe(true)
    expect(researchSettled).toBe(true)

    expect(useGraph.getState().currentIdeaId).toBe(successorIdea.id)
    const liveRuns = useGraph.getState().runs
    expect(liveRuns.find((r) => r.id === 'run-grp-handoff')?.status).toBe('done')
    expect(liveRuns.find((r) => r.id === 'run-res-handoff')?.status).toBe('done')
    const allVersions = useGraph.getState().outputs.flatMap((o) => o.versions)
    expect(allVersions.find((v) => v.id === 'ver-grp-handoff')?.text).toBe('Completed group digest during handoff')
    expect(allVersions.find((v) => v.id === 'ver-res-handoff')?.text).toBe('Completed paid report during handoff')
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === sharedAskId))).toBeNull()

    const thirdIdea: IdeaSummary = {
      id: 'idea-third-fail',
      name: 'Third Idea',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const failFixture = {
      ...initial,
      ideas: [activeIdea, thirdIdea],
      boards: {
        [activeIdea.id]: initial.boards[activeIdea.id]!,
        [thirdIdea.id]: {
          ...initial.boards[successorIdea.id]!,
        },
      },
    }
    const failBridge = {
      ...bridge,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: failFixture,
          acknowledgement: { epoch: 'epoch-delete-handoff-fail', revision: failFixture.revision },
        },
      })),
    } as unknown as InstalledProfileBridge
    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    const failPersistence = createProfileRendererPersistence(failBridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: failPersistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    pauseDeleteCommit = true
    const waitDeleteCommit2 = new Promise<void>((resolve) => {
      deleteCommitEntered = resolve
    })
    const deletePromise2 = useGraph.getState().deleteIdea(activeIdea.id)
    await waitDeleteCommit2
    const rejectingSettle = useGraph.getState().finishRun(
      'run-grp-handoff',
      thirdIdea.id,
      { finalText: 'Should fail on rejected successor commit' },
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    failCommitIf = (projection) =>
      projection.boardReplacements[thirdIdea.id]?.runs.some(
        (run) => run.id === 'run-grp-handoff' && run.status === 'done',
      ) === true
    releaseDeleteCommit()
    await deletePromise2
    await expect(rejectingSettle).rejects.toThrow()
    expect(useGraph.getState().saveState).toBe('failed')
  })

  it('captures pending setCardText 3s debounce edits before authoritative apply so Agent completion succeeds on attempt 1 with both edits preserved', async () => {
    const fixture = createCompleteProfileFixture()
    const initial = structuredClone(fixture.snapshot)
    const ideaId = initial.activeIdeaId
    const initialBoard = initial.boards[ideaId]!
    const noteCard = initialBoard.cards.find((c) => c.kind === 'note')!
    let currentSnapshot = initial
    let nativeGeneration = 0
    let nativeRevision = initial.revision
    const submitted: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: {
            epoch: `epoch-${currentSnapshot.revision}`,
            revision: currentSnapshot.revision,
          },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (
        projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0],
      ) => {
        submitted.push(projection)
        nativeGeneration += 1
        nativeRevision += 1
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const target = new EventTarget()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const terminalFailures: Error[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    const dispose = registerProfileAgentMutationBarrierHandler(
      target,
      bridge,
      persistence,
      captureCurrentProfileRendererCommitState,
      {
        maxApplyAttempts: 1,
        waitForRetry: async () => undefined,
        onTerminalFailure: (error) => terminalFailures.push(error),
      },
    )

    try {
      useGraph.getState().setCardText(noteCard.id, 'Typed before barrier')

      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'typing-debounce', phase: 'begin' },
      }))
      await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
        candidate.token === 'typing-debounce' && candidate.phase === 'begin' && candidate.ok
      ))).toBeDefined())

      const boardCommittedAtBegin = submitted[submitted.length - 1]?.boardReplacements[ideaId]
      expect(boardCommittedAtBegin).toBeDefined()
      expect(boardCommittedAtBegin!.cards.find((c) => c.id === noteCard.id)?.blocks[0]?.text).toBe(
        'Typed before barrier',
      )

      useGraph.getState().setCardText(noteCard.id, 'Typed during 3s debounce window')

      const agentCard: Card = {
        id: 'card-agent-during-typing',
        kind: 'note',
        position: { x: 700, y: 120 },
        blocks: [{ id: 'cadt-b', text: 'Agent note added alongside typing' }],
      }
      const authoritativeRevision = nativeRevision + 1
      currentSnapshot = {
        ...currentSnapshot,
        revision: authoritativeRevision,
        ideas: currentSnapshot.ideas.map((item) => (
          item.id === ideaId
            ? { ...item, updatedAt: '2026-07-22T00:00:10.000Z' }
            : item
        )),
        boards: {
          ...currentSnapshot.boards,
          [ideaId]: {
            ...boardCommittedAtBegin!,
            cards: [...boardCommittedAtBegin!.cards, agentCard],
            updatedAt: '2026-07-22T00:00:10.000Z',
          },
        },
      }
      nativeRevision = authoritativeRevision

      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'typing-debounce', phase: 'complete', revision: authoritativeRevision },
      }))
      await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
        candidate.token === 'typing-debounce' && candidate.phase === 'complete'
      ))).toBeDefined())

      const completed = acknowledgements.find((candidate) => (
        candidate.token === 'typing-debounce' && candidate.phase === 'complete'
      ))
      expect(completed).toMatchObject({ ok: true })
      expect(terminalFailures).toEqual([])

      const liveCards = useGraph.getState().cards
      expect(liveCards.find((c) => c.id === noteCard.id)?.blocks[0]?.text).toBe(
        'Typed during 3s debounce window',
      )
      expect(liveCards.some((c) => c.id === agentCard.id)).toBe(true)
      const finalCommittedBoard = submitted[submitted.length - 1]?.boardReplacements[ideaId]
      expect(finalCommittedBoard?.cards.find((c) => c.id === noteCard.id)?.blocks[0]?.text).toBe(
        'Typed during 3s debounce window',
      )
      expect(finalCommittedBoard?.cards.some((c) => c.id === agentCard.id)).toBe(true)
    } finally {
      dispose()
    }
  })

  it('serializes live settlement behind queued streaming chunks after active Board deletion handoff and ignores delayed resetVersionText on completed runs', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const activeIdea: IdeaSummary = {
      id: 'idea-delete-race-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const successorIdea: IdeaSummary = {
      id: 'idea-delete-race-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-race-a'
    const groupId = 'grp-race-a'
    const initial = {
      ...base,
      activeIdeaId: activeIdea.id,
      ideas: [activeIdea, successorIdea],
      boards: {
        [activeIdea.id]: {
          version: 1 as const,
          cards: [
            { id: 'note-race-b', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nrb-b', text: 'Board B note' }] },
          ],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [successorIdea.id]: {
          version: 1 as const,
          cards: [
            { id: groupId, kind: 'group' as const, title: 'Group A', position: { x: 0, y: 0 }, size: { width: 320, height: 220 }, blocks: [] },
            { id: askId, kind: 'askAi' as const, position: { x: 360, y: 0 }, blocks: [{ id: 'ara-b', text: 'Research A' }] },
            { id: 'res-race-a', kind: 'result' as const, position: { x: 640, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-race-a', from: { cardId: askId }, to: { cardId: 'res-race-a' }, strength: 'strong' as const, polarity: 'helps' as const, role: 'produces' as const },
          ],
          outputs: [
            {
              id: 'out-grp-race',
              resultCardId: groupId,
              chosenVersionId: 'ver-grp-race',
              versions: [{ id: 'ver-grp-race', number: 1, text: '', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-grp-race' }],
            },
            {
              id: 'out-res-race',
              resultCardId: 'res-race-a',
              chosenVersionId: 'ver-res-race',
              versions: [{ id: 'ver-res-race', number: 1, text: 'Draft research', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-res-race' }],
            },
          ],
          runs: [
            {
              id: 'run-grp-race',
              kind: 'groupDigest' as const,
              digestKey: 'digest:race-a',
              startedAt: '2026-07-19T00:00:00.000Z',
              askAiCardId: groupId,
              model: 'default/model',
              usedCardIds: [],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Compress',
              status: 'running' as const,
              producedVersionId: 'ver-grp-race',
            },
            {
              id: 'run-res-race',
              kind: 'ask' as const,
              startedAt: '2026-07-19T00:00:00.000Z',
              askAiCardId: askId,
              model: 'default/model',
              usedCardIds: [askId],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Research A',
              status: 'running' as const,
              producedVersionId: 'ver-res-race',
            },
          ],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
      modInstances: [],
    }

    let pauseDeleteCommit = false
    let deleteCommitEntered!: () => void
    let releaseDeleteCommit!: () => void
    let pauseSuccessorCommit = false
    let successorCommitEntered!: () => void
    let releaseSuccessorCommit!: () => void
    let nativeGeneration = 0
    let nativeRevision = initial.revision
    const submitted: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: initial,
          acknowledgement: { epoch: 'epoch-stream-race', revision: initial.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        submitted.push(structuredClone(projection))
        if (pauseDeleteCommit) {
          pauseDeleteCommit = false
          deleteCommitEntered()
          await new Promise<void>((resolve) => {
            releaseDeleteCommit = resolve
          })
        } else if (pauseSuccessorCommit) {
          pauseSuccessorCommit = false
          successorCommitEntered()
          await new Promise<void>((resolve) => {
            releaseSuccessorCommit = resolve
          })
        }
        nativeGeneration += 1
        nativeRevision += 1
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    expect(useGraph.getState().currentIdeaId).toBe(activeIdea.id)

    pauseDeleteCommit = true
    const waitDeleteCommit = new Promise<void>((resolve) => {
      deleteCommitEntered = resolve
    })
    const deletePromise = useGraph.getState().deleteIdea(activeIdea.id)
    await waitDeleteCommit

    const researchAckPromise = useGraph.getState().recordCardResearchJob(
      askId,
      'job-race-1',
      successorIdea.id,
    )
    useGraph.getState().appendVersionText('ver-grp-race', 'one ', successorIdea.id)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    pauseSuccessorCommit = true
    const waitSuccessorCommit = new Promise<void>((resolve) => {
      successorCommitEntered = resolve
    })
    releaseDeleteCommit()
    await deletePromise
    expect(useGraph.getState().currentIdeaId).toBe(successorIdea.id)
    await waitSuccessorCommit

    const finishGroupPromise = useGraph.getState().finishRun(
      'run-grp-race',
      successorIdea.id,
      { finalText: 'one two three' },
    )

    releaseSuccessorCommit()
    await Promise.all([researchAckPromise, finishGroupPromise])
    await useGraph.getState().flushBackgroundIdeaWrites(successorIdea.id)

    const liveDigest = useGraph.getState().outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === 'ver-grp-race')
    expect(liveDigest?.text).toBe('one two three')
    expect(useGraph.getState().runs.find((r) => r.id === 'run-grp-race')?.status).toBe('done')
    const lastCommittedBoardA = submitted[submitted.length - 1]?.boardReplacements[successorIdea.id]
    expect(lastCommittedBoardA?.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === 'ver-grp-race')?.text).toBe('one two three')

    await useGraph.getState().finishRun(
      'run-res-race',
      successorIdea.id,
      {
        finalText: 'Completed paid research answer',
        clearResearchJob: { cardId: askId, expectedJobId: 'job-race-1' },
      },
    )
    useGraph.getState().resetVersionText('ver-res-race', successorIdea.id)
    useGraph.getState().appendVersionText('ver-res-race', ' stale late chunk', successorIdea.id)
    useGraph.getState().recordRunToolStep('run-res-race', { kind: 'research', detail: 'late-step' }, successorIdea.id)
    await useGraph.getState().flushBackgroundIdeaWrites(successorIdea.id)

    const liveResearch = useGraph.getState().outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === 'ver-res-race')
    expect(liveResearch?.text).toBe('Completed paid research answer')
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === askId))).toBeNull()
    expect(useGraph.getState().runs.find((r) => r.id === 'run-res-race')?.toolSteps ?? []).toEqual([])
  })

  it('never submits stale pre-deletion catalog or fails Profile persistence when Agent begin arrives during active Board deletion', async () => {
    const createDeletionFixture = () => {
      const fixture = createCompleteProfileFixture()
      const base = structuredClone(fixture.snapshot)
      const activeIdea: IdeaSummary = {
        id: 'idea-del-agent-b',
        name: 'Board B',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
        lastOpenedAt: '2026-07-19T00:00:00.000Z',
      }
      const successorIdea: IdeaSummary = {
        id: 'idea-del-agent-a',
        name: 'Board A',
        createdAt: '2026-07-18T00:00:00.000Z',
        updatedAt: '2026-07-18T00:00:00.000Z',
        lastOpenedAt: '2026-07-18T00:00:00.000Z',
      }
      const snapshot: typeof base = {
        ...base,
        activeIdeaId: activeIdea.id,
        ideas: [activeIdea, successorIdea],
        boards: {
          [activeIdea.id]: {
            version: 1 as const,
            cards: [
              { id: 'note-b', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nb-1', text: 'Board B' }] },
            ],
            connections: [],
            outputs: [],
            runs: [],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
          [successorIdea.id]: {
            version: 1 as const,
            cards: [
              { id: 'note-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'na-1', text: 'Board A' }] },
            ],
            connections: [],
            outputs: [],
            runs: [],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
        },
        modInstances: [],
      }
      return { activeIdea, successorIdea, snapshot }
    }

    const createGuardedBridge = (initial: ReturnType<typeof createDeletionFixture>['snapshot'], deletedId: string) => {
      let currentSnapshot = structuredClone(initial)
      let deletedCommitted = false
      let pauseDeleteCommit = false
      let deleteCommitEntered!: () => void
      let releaseDeleteCommit!: () => void
      let nativeGeneration = 0
      let nativeRevision = initial.revision
      const submitted: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
      const unavailable = vi.fn(async () => {
        throw new Error('not used')
      })
      const bridge = {
        runtimeProbe: unavailable,
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'actor-trusted-owner',
            snapshot: currentSnapshot,
            acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
          submitted.push(structuredClone(projection))
          if (deletedCommitted && (
            projection.activeIdeaId === deletedId
            || projection.ideas.some((idea) => idea.id === deletedId)
          )) {
            return {
              ok: false as const,
              failure: profileServiceFailure('invalid'),
            }
          }
          if (pauseDeleteCommit && !projection.ideas.some((idea) => idea.id === deletedId)) {
            pauseDeleteCommit = false
            deleteCommitEntered()
            await new Promise<void>((resolve) => {
              releaseDeleteCommit = resolve
            })
          }
          nativeGeneration += 1
          nativeRevision += 1
          if (!projection.ideas.some((idea) => idea.id === deletedId)) {
            deletedCommitted = true
          }
          const nextBoards = Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          )
          currentSnapshot = {
            ...currentSnapshot,
            revision: nativeRevision,
            activeIdeaId: projection.activeIdeaId,
            ideas: [...structuredClone(projection.ideas)],
            boards: nextBoards,
          }
          return {
            ok: true as const,
            value: {
              generation: nativeGeneration,
              revision: nativeRevision,
              durable: true as const,
              dirty: false as const,
            },
          }
        }),
        flush: vi.fn(async () => ({
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision },
        })),
        createOrdinaryIdea: unavailable,
        confirmRevision: unavailable,
        status: unavailable,
        capabilities: unavailable,
        query: unavailable,
        exportPortable: unavailable,
        duplicateIdea: unavailable,
        importIdeaClosure: unavailable,
        inspectRecovery: unavailable,
        restoreRecovery: unavailable,
      } as unknown as InstalledProfileBridge

      return {
        bridge,
        submitted,
        getSnapshot: () => currentSnapshot,
        setSnapshot: (next: typeof currentSnapshot) => {
          currentSnapshot = next
          nativeRevision = next.revision
        },
        armPauseDeleteCommit: () => {
          pauseDeleteCommit = true
          return new Promise<void>((resolve) => {
            deleteCommitEntered = resolve
          })
        },
        releaseDeleteCommit: () => releaseDeleteCommit(),
      }
    }

    const caseA = createDeletionFixture()
    const harnessA = createGuardedBridge(caseA.snapshot, caseA.activeIdea.id)
    const persistenceA = createProfileRendererPersistence(harnessA.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceA })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const waitDeleteA = harnessA.armPauseDeleteCommit()
    const deletePromiseA = useGraph.getState().deleteIdea(caseA.activeIdea.id)
    await waitDeleteA
    const staleState = captureCurrentProfileRendererCommitState()
    expect(staleState.activeIdeaId).toBe(caseA.activeIdea.id)
    expect(staleState.ideas.map((idea) => idea.id)).toEqual([caseA.activeIdea.id, caseA.successorIdea.id])

    const directBeginPromise = persistenceA.beginAuthoritativeMutation(staleState)
    harnessA.releaseDeleteCommit()
    const directReceipt = await directBeginPromise
    expect(directReceipt.revision).toBe(harnessA.getSnapshot().revision)
    await persistenceA.finishAuthoritativeMutation()
    await deletePromiseA

    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().currentIdeaId).toBe(caseA.successorIdea.id)
    expect(useGraph.getState().ideas.map((idea) => idea.id)).toEqual([caseA.successorIdea.id])
    expect(harnessA.submitted).toHaveLength(1)
    expect(harnessA.submitted[0]!.ideas.map((idea) => idea.id)).toEqual([caseA.successorIdea.id])

    resetGraphPersistenceForTests()
    const caseB = createDeletionFixture()
    const harnessB = createGuardedBridge(caseB.snapshot, caseB.activeIdea.id)
    const persistenceB = createProfileRendererPersistence(harnessB.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceB })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const target = new EventTarget()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const terminalFailures: Error[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    const dispose = registerProfileAgentMutationBarrierHandler(
      target,
      harnessB.bridge,
      persistenceB,
      captureCurrentProfileRendererCommitState,
      {
        waitForRendererTransition: waitForActiveProfileTransition,
        maxApplyAttempts: 1,
        waitForRetry: async () => undefined,
        onTerminalFailure: (error) => terminalFailures.push(error),
      },
    )

    try {
      const waitDeleteB = harnessB.armPauseDeleteCommit()
      const deletePromiseB = useGraph.getState().deleteIdea(caseB.activeIdea.id)
      await waitDeleteB
      expect(useGraph.getState().currentIdeaId).toBe(caseB.activeIdea.id)

      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'delete-race-barrier', phase: 'begin' },
      }))
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(acknowledgements).toEqual([])
      expect(harnessB.submitted).toHaveLength(1)

      harnessB.releaseDeleteCommit()
      await deletePromiseB
      await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
        candidate.token === 'delete-race-barrier' && candidate.phase === 'begin'
      ))).toBeDefined())

      const began = acknowledgements.find((candidate) => (
        candidate.token === 'delete-race-barrier' && candidate.phase === 'begin'
      ))
      expect(began).toMatchObject({ ok: true, revision: harnessB.getSnapshot().revision })
      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().currentIdeaId).toBe(caseB.successorIdea.id)

      const agentCard: Card = {
        id: 'card-agent-on-successor',
        kind: 'note',
        position: { x: 400, y: 80 },
        blocks: [{ id: 'caos-b', text: 'Agent note on Board A' }],
      }
      const afterDeleteSnapshot = harnessB.getSnapshot()
      const nextRevision = afterDeleteSnapshot.revision + 1
      harnessB.setSnapshot({
        ...afterDeleteSnapshot,
        revision: nextRevision,
        boards: {
          ...afterDeleteSnapshot.boards,
          [caseB.successorIdea.id]: {
            ...afterDeleteSnapshot.boards[caseB.successorIdea.id]!,
            cards: [...afterDeleteSnapshot.boards[caseB.successorIdea.id]!.cards, agentCard],
            updatedAt: '2026-07-22T00:00:20.000Z',
          },
        },
      })

      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'delete-race-barrier', phase: 'complete', revision: nextRevision },
      }))
      await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
        candidate.token === 'delete-race-barrier' && candidate.phase === 'complete'
      ))).toBeDefined())

      expect(acknowledgements.find((candidate) => (
        candidate.token === 'delete-race-barrier' && candidate.phase === 'complete'
      ))).toMatchObject({ ok: true })
      expect(terminalFailures).toEqual([])
      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().cards.some((card) => card.id === agentCard.id)).toBe(true)
      for (const projection of harnessB.submitted) {
        expect(projection.activeIdeaId).not.toBe(caseB.activeIdea.id)
        expect(projection.ideas.some((idea) => idea.id === caseB.activeIdea.id)).toBe(false)
      }
    } finally {
      dispose()
    }
  })

  it('waits for in-flight loadIdea transition before Agent begin so completion applies cleanly on the loaded Board', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-switch-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-switch-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-switch-b', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nsb', text: 'Board B' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-switch-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nsa', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let pauseSwitchCommit = false
    let switchCommitEntered!: () => void
    let releaseSwitchCommit!: () => void
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseSwitchCommit && projection.activeIdeaId === boardAIdea.id) {
          pauseSwitchCommit = false
          switchCommitEntered()
          await new Promise<void>((resolve) => {
            releaseSwitchCommit = resolve
          })
        }
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = Object.freeze({
      ...createProfileRendererPersistence(bridge),
      peekIdea: () => null,
    })
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

    const target = new EventTarget()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const terminalFailures: Error[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    const dispose = registerProfileAgentMutationBarrierHandler(
      target,
      bridge,
      persistence,
      captureCurrentProfileRendererCommitState,
      {
        waitForRendererTransition: waitForActiveProfileTransition,
        maxApplyAttempts: 1,
        waitForRetry: async () => undefined,
        onTerminalFailure: (error) => terminalFailures.push(error),
      },
    )

    try {
      pauseSwitchCommit = true
      const waitSwitchCommit = new Promise<void>((resolve) => {
        switchCommitEntered = resolve
      })
      const switchPromise = useGraph.getState().loadIdea(boardAIdea.id)
      await waitSwitchCommit
      expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'switch-race-barrier', phase: 'begin' },
      }))
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(acknowledgements).toEqual([])

      releaseSwitchCommit()
      await switchPromise
      await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
        candidate.token === 'switch-race-barrier' && candidate.phase === 'begin'
      ))).toBeDefined())
      expect(acknowledgements.find((candidate) => (
        candidate.token === 'switch-race-barrier' && candidate.phase === 'begin'
      ))).toMatchObject({ ok: true, revision: currentSnapshot.revision })
      expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)

      const agentCard: Card = {
        id: 'card-agent-after-switch',
        kind: 'note',
        position: { x: 400, y: 120 },
        blocks: [{ id: 'caas-b', text: 'Agent note on Board A after loadIdea' }],
      }
      nativeRevision = currentSnapshot.revision + 1
      currentSnapshot = {
        ...currentSnapshot,
        revision: nativeRevision,
        boards: {
          ...currentSnapshot.boards,
          [boardAIdea.id]: {
            ...currentSnapshot.boards[boardAIdea.id]!,
            cards: [...currentSnapshot.boards[boardAIdea.id]!.cards, agentCard],
            updatedAt: '2026-07-22T00:00:30.000Z',
          },
        },
      }
      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'switch-race-barrier', phase: 'complete', revision: nativeRevision },
      }))
      await vi.waitFor(() => expect(acknowledgements.find((candidate) => (
        candidate.token === 'switch-race-barrier' && candidate.phase === 'complete'
      ))).toBeDefined())
      expect(acknowledgements.find((candidate) => (
        candidate.token === 'switch-race-barrier' && candidate.phase === 'complete'
      ))).toMatchObject({ ok: true })
      expect(terminalFailures).toEqual([])
      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().cards.some((card) => card.id === agentCard.id)).toBe(true)
    } finally {
      dispose()
    }
  })

  it('never submits stale pre-deletion catalog from ordinary renderer checkpoints or 3s quiet timer during active Board deletion', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const activeIdea: IdeaSummary = {
      id: 'idea-ckpt-del-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const successorIdea: IdeaSummary = {
      id: 'idea-ckpt-del-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: activeIdea.id,
      ideas: [activeIdea, successorIdea],
      boards: {
        [activeIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-ckpt-b', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'ncb', text: 'Board B' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [successorIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-ckpt-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nca', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let deletedCommitted = false
    let pauseDeleteCommit = false
    let deleteCommitEntered!: () => void
    let releaseDeleteCommit!: () => void
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const submitted: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        submitted.push(structuredClone(projection))
        if (deletedCommitted && (
          projection.activeIdeaId === activeIdea.id
          || projection.ideas.some((idea) => idea.id === activeIdea.id)
        )) {
          return {
            ok: false as const,
            failure: profileServiceFailure('invalid'),
          }
        }
        if (pauseDeleteCommit && !projection.ideas.some((idea) => idea.id === activeIdea.id)) {
          pauseDeleteCommit = false
          deleteCommitEntered()
          await new Promise<void>((resolve) => {
            releaseDeleteCommit = resolve
          })
        }
        nativeGeneration += 1
        nativeRevision += 1
        if (!projection.ideas.some((idea) => idea.id === activeIdea.id)) {
          deletedCommitted = true
        }
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    vi.useFakeTimers()
    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    expect(useGraph.getState().currentIdeaId).toBe(activeIdea.id)

    const target = new EventTarget()
    const checkpointAcks: ProfileRendererCheckpointAck[] = []
    target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, (event) => {
      checkpointAcks.push((event as CustomEvent<ProfileRendererCheckpointAck>).detail)
    })
    const unregisterCheckpoint = registerProfileRendererCheckpointHandler(
      target,
      profileRendererCheckpointPersistence(),
      captureCurrentProfileRendererCommitState,
    )

    try {
      pauseDeleteCommit = true
      const waitDeleteCommit = new Promise<void>((resolve) => {
        deleteCommitEntered = resolve
      })
      const deletePromise = useGraph.getState().deleteIdea(activeIdea.id)
      await waitDeleteCommit
      expect(useGraph.getState().currentIdeaId).toBe(activeIdea.id)

      persistence.schedule(captureCurrentProfileRendererCommitState())
      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, {
        detail: { token: 'ckpt-during-delete' },
      }))
      useGraph.getState().setCardText('note-ckpt-b', 'Typed on deleted B while deletion paused')
      await vi.advanceTimersByTimeAsync(3_100)

      releaseDeleteCommit()
      await deletePromise
      await vi.advanceTimersByTimeAsync(100)

      expect(checkpointAcks).toContainEqual(expect.objectContaining({
        token: 'ckpt-during-delete',
        ok: true,
      }))
      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().currentIdeaId).toBe(successorIdea.id)
      expect(useGraph.getState().ideas.map((idea) => idea.id)).toEqual([successorIdea.id])
      for (const projection of submitted) {
        expect(projection.activeIdeaId).not.toBe(activeIdea.id)
        expect(projection.ideas.some((idea) => idea.id === activeIdea.id)).toBe(false)
      }
    } finally {
      unregisterCheckpoint()
      vi.useRealTimers()
    }
  })

  it('preserves live updates and paid Research durability on surviving active Board B when deleting inactive Board A', async () => {
    const createInactiveDeleteHarness = () => {
      const fixture = createCompleteProfileFixture()
      const base = structuredClone(fixture.snapshot)
      const activeIdea: IdeaSummary = {
        id: 'idea-surviving-b',
        name: 'Board B',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
        lastOpenedAt: '2026-07-19T00:00:00.000Z',
      }
      const inactiveIdea: IdeaSummary = {
        id: 'idea-inactive-a',
        name: 'Board A',
        createdAt: '2026-07-18T00:00:00.000Z',
        updatedAt: '2026-07-18T00:00:00.000Z',
        lastOpenedAt: '2026-07-18T00:00:00.000Z',
      }
      const askId = 'ask-surviving-b'
      const noteId = 'note-surviving-b'
      let currentSnapshot: typeof base = {
        ...base,
        activeIdeaId: activeIdea.id,
        ideas: [activeIdea, inactiveIdea],
        boards: {
          [activeIdea.id]: {
            version: 1 as const,
            cards: [
              { id: noteId, kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nsb-1', text: 'Original note B' }] },
              { id: askId, kind: 'askAi' as const, position: { x: 260, y: 0 }, blocks: [{ id: 'asb-1', text: 'Research B' }] },
              { id: 'res-surviving-b', kind: 'result' as const, position: { x: 520, y: 0 }, blocks: [] },
            ],
            connections: [
              { id: 'conn-surviving-b', from: { cardId: askId }, to: { cardId: 'res-surviving-b' }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
            ],
            outputs: [
              {
                id: 'out-surviving-b',
                resultCardId: 'res-surviving-b',
                chosenVersionId: 'ver-surviving-b',
                versions: [{ id: 'ver-surviving-b', number: 1, text: 'Initial', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-surviving-b' }],
              },
            ],
            runs: [
              {
                id: 'run-surviving-b',
                kind: 'ask' as const,
                startedAt: '2026-07-19T00:00:00.000Z',
                askAiCardId: askId,
                model: 'default/model',
                usedCardIds: [askId],
                usedConnectionIds: [],
                modIds: [],
                appliedMods: [],
                compiledInstruction: 'Research B',
                status: 'running' as const,
                producedVersionId: 'ver-surviving-b',
              },
            ],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
          [inactiveIdea.id]: {
            version: 1 as const,
            cards: [{ id: 'note-inactive-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nia-1', text: 'Inactive A' }] }],
            connections: [],
            outputs: [],
            runs: [],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
        },
        modInstances: [],
      }
      let deletedCommitted = false
      let pauseDeleteCommit = false
      let deleteCommitEntered!: () => void
      let releaseDeleteCommit!: () => void
      let nativeGeneration = 0
      let nativeRevision = currentSnapshot.revision
      const submitted: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
      const unavailable = vi.fn(async () => {
        throw new Error('not used')
      })
      const bridge = {
        runtimeProbe: unavailable,
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'actor-trusted-owner',
            snapshot: currentSnapshot,
            acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
          submitted.push(structuredClone(projection))
          if (deletedCommitted && (
            projection.activeIdeaId === inactiveIdea.id
            || projection.ideas.some((idea) => idea.id === inactiveIdea.id)
          )) {
            return {
              ok: false as const,
              failure: profileServiceFailure('invalid'),
            }
          }
          if (pauseDeleteCommit && !projection.ideas.some((idea) => idea.id === inactiveIdea.id)) {
            pauseDeleteCommit = false
            deleteCommitEntered()
            await new Promise<void>((resolve) => {
              releaseDeleteCommit = resolve
            })
          }
          nativeGeneration += 1
          nativeRevision += 1
          if (!projection.ideas.some((idea) => idea.id === inactiveIdea.id)) {
            deletedCommitted = true
          }
          currentSnapshot = {
            ...currentSnapshot,
            revision: nativeRevision,
            activeIdeaId: projection.activeIdeaId,
            ideas: [...structuredClone(projection.ideas)],
            boards: Object.fromEntries(
              projection.ideas.map((idea) => [
                idea.id,
                projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
              ]),
            ),
          }
          return {
            ok: true as const,
            value: {
              generation: nativeGeneration,
              revision: nativeRevision,
              durable: true as const,
              dirty: false as const,
            },
          }
        }),
        flush: vi.fn(async () => ({
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision },
        })),
        createOrdinaryIdea: unavailable,
        confirmRevision: unavailable,
        status: unavailable,
        capabilities: unavailable,
        query: unavailable,
        exportPortable: unavailable,
        duplicateIdea: unavailable,
        importIdeaClosure: unavailable,
        inspectRecovery: unavailable,
        restoreRecovery: unavailable,
      } as unknown as InstalledProfileBridge

      return {
        activeIdea,
        inactiveIdea,
        askId,
        noteId,
        bridge,
        submitted,
        armPauseDelete: () => {
          pauseDeleteCommit = true
          return new Promise<void>((resolve) => {
            deleteCommitEntered = resolve
          })
        },
        releaseDelete: () => releaseDeleteCommit(),
      }
    }

    const partA = createInactiveDeleteHarness()
    const persistenceA = createProfileRendererPersistence(partA.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceA })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const waitDeleteA = partA.armPauseDelete()
    const deletePromiseA = useGraph.getState().deleteIdea(partA.inactiveIdea.id)
    await waitDeleteA

    const ackPromise = useGraph.getState().recordCardResearchJob(
      partA.askId,
      'job-survive-b',
      partA.activeIdea.id,
    )
    partA.releaseDelete()
    await Promise.all([deletePromiseA, ackPromise])

    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().currentIdeaId).toBe(partA.activeIdea.id)
    expect(useGraph.getState().ideas.map((idea) => idea.id)).toEqual([partA.activeIdea.id])
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === partA.askId))?.id).toBe('job-survive-b')
    const persistedAckBoard = partA.submitted[partA.submitted.length - 1]?.boardReplacements[partA.activeIdea.id]
    expect(researchJobOf(persistedAckBoard?.cards.find((c) => c.id === partA.askId))?.id).toBe('job-survive-b')

    await useGraph.getState().finishRun(
      'run-surviving-b',
      partA.activeIdea.id,
      {
        finalText: 'Durable paid report on surviving B',
        clearResearchJob: { cardId: partA.askId, expectedJobId: 'job-survive-b' },
      },
    )
    await persistenceA.flush()

    expect(useGraph.getState().runs.find((r) => r.id === 'run-surviving-b')?.status).toBe('done')
    expect(useGraph.getState().outputs[0]!.versions[0]!.text).toBe('Durable paid report on surviving B')
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === partA.askId))).toBeNull()
    for (const projection of partA.submitted) {
      expect(projection.ideas.some((idea) => idea.id === partA.inactiveIdea.id)).toBe(false)
    }

    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    const partB = createInactiveDeleteHarness()
    const persistenceB = createProfileRendererPersistence(partB.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceB })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const barrierTarget = new EventTarget()
    const barrierAcks: ProfileRendererAgentBarrierAck[] = []
    const barrierFailures: Error[] = []
    barrierTarget.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      barrierAcks.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    const disposeBarrier = registerProfileAgentMutationBarrierHandler(
      barrierTarget,
      partB.bridge,
      persistenceB,
      captureCurrentProfileRendererCommitState,
      {
        waitForRendererTransition: waitForActiveProfileTransition,
        maxApplyAttempts: 1,
        waitForRetry: async () => undefined,
        onTerminalFailure: (error) => barrierFailures.push(error),
      },
    )

    try {
      const waitDeleteB = partB.armPauseDelete()
      const deletePromiseB = useGraph.getState().deleteIdea(partB.inactiveIdea.id)
      await waitDeleteB

      useGraph.getState().appendVersionText('ver-surviving-b', ' streamed during delete', partB.activeIdea.id)
      useGraph.getState().recordRunToolStep(
        'run-surviving-b',
        { kind: 'research', detail: 'step during inactive delete' },
        partB.activeIdea.id,
      )
      useGraph.getState().setCardText(partB.noteId, 'Note edited on B during inactive delete')
      barrierTarget.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'inactive-delete-begin', phase: 'begin' },
      }))
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(barrierAcks).toEqual([])

      partB.releaseDelete()
      await deletePromiseB
      await vi.waitFor(() => expect(barrierAcks.find((ack) => (
        ack.token === 'inactive-delete-begin' && ack.phase === 'begin'
      ))).toBeDefined())
      expect(barrierAcks.find((ack) => (
        ack.token === 'inactive-delete-begin' && ack.phase === 'begin'
      ))).toMatchObject({ ok: true })
      barrierTarget.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token: 'inactive-delete-begin', phase: 'cancel' },
      }))
      await vi.waitFor(() => expect(barrierAcks.find((ack) => (
        ack.token === 'inactive-delete-begin' && ack.phase === 'cancel'
      ))).toBeDefined())
      expect(barrierFailures).toEqual([])

      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().currentIdeaId).toBe(partB.activeIdea.id)
      expect(useGraph.getState().ideas.map((idea) => idea.id)).toEqual([partB.activeIdea.id])
      expect(useGraph.getState().outputs[0]!.versions[0]!.text).toBe('Initial streamed during delete')
      expect(useGraph.getState().runs.find((r) => r.id === 'run-surviving-b')?.toolSteps).toEqual([
        { kind: 'research', detail: 'step during inactive delete' },
      ])
      expect(useGraph.getState().cards.find((c) => c.id === partB.noteId)?.blocks[0]?.text).toBe(
        'Note edited on B during inactive delete',
      )

      await profileRendererCheckpointPersistence().flush()
      const lastBoardB = partB.submitted[partB.submitted.length - 1]?.boardReplacements[partB.activeIdea.id]
      expect(lastBoardB?.cards.find((c) => c.id === partB.noteId)?.blocks[0]?.text).toBe(
        'Note edited on B during inactive delete',
      )
      expect(lastBoardB?.outputs[0]!.versions[0]!.text).toBe('Initial streamed during delete')
      for (const projection of partB.submitted) {
        expect(projection.ideas.some((idea) => idea.id === partB.inactiveIdea.id)).toBe(false)
      }
    } finally {
      disposeBarrier()
    }
  })

  it('persists outgoing Board B paid Research ack and terminal settlement onto background Board B when loadIdea(A) is in flight', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-outgoing-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-incoming-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-outgoing-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'aob-1', text: 'Research B' }] },
            { id: 'res-outgoing-b', kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-outgoing-b', from: { cardId: askId }, to: { cardId: 'res-outgoing-b' }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [
            {
              id: 'out-outgoing-b',
              resultCardId: 'res-outgoing-b',
              chosenVersionId: 'ver-outgoing-b',
              versions: [{ id: 'ver-outgoing-b', number: 1, text: '', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-outgoing-b' }],
            },
          ],
          runs: [
            {
              id: 'run-outgoing-b',
              kind: 'ask' as const,
              startedAt: '2026-07-19T00:00:00.000Z',
              askAiCardId: askId,
              model: 'default/model',
              usedCardIds: [askId],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Research B',
              status: 'running' as const,
              producedVersionId: 'ver-outgoing-b',
            },
          ],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-incoming-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nia-1', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let pauseSwitchToA = false
    let switchEntered!: () => void
    let releaseSwitch!: () => void
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseSwitchToA && projection.activeIdeaId === boardAIdea.id) {
          pauseSwitchToA = false
          switchEntered()
          await new Promise<void>((resolve) => {
            releaseSwitch = resolve
          })
        }
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = Object.freeze({
      ...createProfileRendererPersistence(bridge),
      peekIdea: () => null,
    })
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

    pauseSwitchToA = true
    const waitSwitch1 = new Promise<void>((resolve) => {
      switchEntered = resolve
    })
    const switchPromise1 = useGraph.getState().loadIdea(boardAIdea.id)
    await waitSwitch1
    expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

    const ackPromise = useGraph.getState().recordCardResearchJob(
      askId,
      'job-outgoing-b',
      boardBIdea.id,
    )
    releaseSwitch()
    await Promise.all([switchPromise1, ackPromise])

    expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(researchJobOf(
      currentSnapshot.boards[boardBIdea.id]?.cards.find((c) => c.id === askId),
    )?.id).toBe('job-outgoing-b')

    await useGraph.getState().loadIdea(boardBIdea.id)
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === askId))?.id).toBe('job-outgoing-b')

    pauseSwitchToA = true
    const waitSwitch2 = new Promise<void>((resolve) => {
      switchEntered = resolve
    })
    const switchPromise2 = useGraph.getState().loadIdea(boardAIdea.id)
    await waitSwitch2
    expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

    const settlePromise = useGraph.getState().finishRun(
      'run-outgoing-b',
      boardBIdea.id,
      {
        finalText: 'Settled on outgoing B during switch to A',
        clearResearchJob: { cardId: askId, expectedJobId: 'job-outgoing-b' },
      },
    )
    releaseSwitch()
    await Promise.all([switchPromise2, settlePromise])

    expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
    const persistedBoardB = currentSnapshot.boards[boardBIdea.id]!
    expect(persistedBoardB.runs.find((r) => r.id === 'run-outgoing-b')?.status).toBe('done')
    expect(persistedBoardB.outputs[0]!.versions[0]!.text).toBe('Settled on outgoing B during switch to A')
    expect(researchJobOf(persistedBoardB.cards.find((c) => c.id === askId))).toBeNull()
  })

  it('aborts Research runs with plan-changed and holds text typed during paused loadIdea and createIdea transitions', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-guard-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-guard-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-guard-b'
    const noteId = 'note-guard-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: noteId, kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'ngb-1', text: 'Original note B' }] },
            {
              id: askId,
              kind: 'askAi' as const,
              agentic: true,
              position: { x: 260, y: 0 },
              blocks: [{ id: 'agb-1', text: 'Research question on B' }],
              meta: { reach: 'research' },
            },
          ],
          connections: [
            { id: 'conn-guard-b', from: { cardId: noteId }, to: { cardId: askId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-guard-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nga-1', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }

    let pauseTargetIdeaId: string | null = null
    let pauseEntered!: () => void
    let releasePause!: () => void
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: {
          ideaId,
          authorized: true as const,
          createdAt: '2026-07-22T00:00:00.000Z',
        },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseTargetIdeaId !== null && (
          pauseTargetIdeaId === '*'
          || projection.activeIdeaId === pauseTargetIdeaId
        )) {
          pauseTargetIdeaId = null
          pauseEntered()
          await new Promise<void>((resolve) => {
            releasePause = resolve
          })
        }
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: {
            generation: nativeGeneration,
            revision: nativeRevision,
            durable: true as const,
            dirty: false as const,
          },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('Unexpected network request while active Board is replacing')
    })

    try {
      const persistence = Object.freeze({
        ...createProfileRendererPersistence(bridge),
        peekIdea: () => null,
      })
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()
      useGraph.setState((state) => ({
        settings: {
          ...state.settings,
          apiKey: 'sk-synthetic',
          linkupKey: 'lk-synthetic',
          model: 'synthetic/model',
        },
        linkupKeyPresent: true,
      }))

      pauseTargetIdeaId = boardAIdea.id
      const waitLoad = new Promise<void>((resolve) => {
        pauseEntered = resolve
      })
      const loadPromise = useGraph.getState().loadIdea(boardAIdea.id)
      await waitLoad
      expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

      const loadOutcome = await runCard(askId, {
        stream: async () => 'Should never stream during switch',
      })
      expect(loadOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
      expect(fetchSpy).not.toHaveBeenCalled()

      useGraph.getState().setCardText(noteId, 'Outgoing edit during switch')
      useGraph.getState().setCardReach(askId, 'off')
      expect(useGraph.getState().cards.find((c) => c.id === noteId)?.blocks[0]?.text).toBe('Original note B')
      expect((useGraph.getState().cards.find((c) => c.id === askId)?.meta as Record<string, unknown> | undefined)?.reach).toBe('research')

      releasePause()
      await loadPromise
      expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
      expect(currentSnapshot.boards[boardBIdea.id]!.runs).toEqual([])
      expect(researchJobOf(currentSnapshot.boards[boardBIdea.id]!.cards.find((c) => c.id === askId))).toBeNull()

      await useGraph.getState().loadIdea(boardBIdea.id)
      expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

      pauseTargetIdeaId = '*'
      const waitCreate = new Promise<void>((resolve) => {
        pauseEntered = resolve
      })
      const createPromise = useGraph.getState().createIdea('Fresh Idea')
      await waitCreate
      expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

      const createOutcome = await runCard(askId, {
        stream: async () => 'Should never stream during createIdea',
      })
      expect(createOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
      expect(fetchSpy).not.toHaveBeenCalled()

      useGraph.getState().setCardText(noteId, 'Outgoing edit during create')
      useGraph.getState().setCardReach(askId, 'off')
      expect(useGraph.getState().cards.find((c) => c.id === noteId)?.blocks[0]?.text).toBe('Outgoing edit during switch')
      expect((useGraph.getState().cards.find((c) => c.id === askId)?.meta as Record<string, unknown> | undefined)?.reach).toBe('research')

      releasePause()
      await createPromise
      expect(useGraph.getState().currentIdeaId).not.toBe(boardBIdea.id)
      expect(currentSnapshot.boards[boardBIdea.id]!.runs).toEqual([])
      expect(researchJobOf(currentSnapshot.boards[boardBIdea.id]!.cards.find((c) => c.id === askId))).toBeNull()

      await useGraph.getState().loadIdea(boardBIdea.id)
      expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)
      expect(useGraph.getState().cards.find((c) => c.id === noteId)?.blocks[0]?.text).toBe('Outgoing edit during create')
      let accessEntered!: () => void
      let releaseAccess!: () => void
      const originalResolve = aiAccess.resolveEngineAiAccess
      const accessSpy = vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementationOnce(async (request) => {
        accessEntered()
        await new Promise<void>((resolve) => {
          releaseAccess = resolve
        })
        return originalResolve(request)
      })
      const streamSpy = vi.fn(async () => 'Should never run pre-compile or stream')
      try {
        const waitAccess = new Promise<void>((resolve) => {
          accessEntered = resolve
        })
        const midAccessRun = runCard(askId, { stream: streamSpy })
        await waitAccess

        pauseTargetIdeaId = boardAIdea.id
        const waitMidLoad = new Promise<void>((resolve) => {
          pauseEntered = resolve
        })
        const midLoadPromise = useGraph.getState().loadIdea(boardAIdea.id)
        await waitMidLoad

        releaseAccess()
        const midAccessOutcome = await midAccessRun
        expect(midAccessOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
        expect(streamSpy).not.toHaveBeenCalled()
        expect(fetchSpy).not.toHaveBeenCalled()

        releasePause()
        await midLoadPromise
        expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
      } finally {
        accessSpy.mockRestore()
      }
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('rejects finishRun targeting a background Board missing the persisted runId and preserves standing researchJob', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const activeIdea: IdeaSummary = {
      id: 'idea-active-a',
      name: 'Board A',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const bgIdea: IdeaSummary = {
      id: 'idea-bg-missing-run',
      name: 'Board B',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-bg-job'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: activeIdea.id,
      ideas: [activeIdea, bgIdea],
      boards: {
        [activeIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'na', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [bgIdea.id]: {
          version: 1 as const,
          cards: [{
            id: askId,
            kind: 'askAi' as const,
            position: { x: 0, y: 0 },
            blocks: [{ id: 'abj', text: 'Research B' }],
            meta: {
              researchJob: {
                id: 'job-preserved-on-b',
                submittedAt: '2026-07-19T00:00:00.000Z',
              },
            },
          }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: 'epoch-missing-run', revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    await expect(
      useGraph.getState().finishRun('run-missing-on-b', bgIdea.id, {
        finalText: 'Should never silently succeed',
        clearResearchJob: { cardId: askId, expectedJobId: 'job-preserved-on-b' },
      }),
    ).rejects.toThrow(/missing/i)

    expect(researchJobOf(
      currentSnapshot.boards[bgIdea.id]!.cards.find((c) => c.id === askId),
    )?.id).toBe('job-preserved-on-b')

    await expect(
      useGraph.getState().finishRun('run-missing-live', activeIdea.id),
    ).rejects.toThrow(/missing/i)

    currentSnapshot = {
      ...currentSnapshot,
      boards: {
        ...currentSnapshot.boards,
        [bgIdea.id]: {
          ...currentSnapshot.boards[bgIdea.id]!,
          runs: [{
            id: 'run-missing-ver-bg',
            kind: 'ask',
            startedAt: '2026-07-19T00:00:00.000Z',
            askAiCardId: askId,
            model: 'default/model',
            usedCardIds: [askId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Research B',
            status: 'running',
            producedVersionId: 'ver-deleted-bg',
          }],
        },
      },
    }
    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    const persistence2 = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistence2 })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    await expect(
      useGraph.getState().failRun('run-missing-ver-bg', 'vendor failed', bgIdea.id, {
        clearResearchJob: { cardId: askId, expectedJobId: 'job-preserved-on-b' },
      }),
    ).rejects.toThrow(/removed before delivery/i)
    expect(researchJobOf(
      currentSnapshot.boards[bgIdea.id]!.cards.find((c) => c.id === askId),
    )?.id).toBe('job-preserved-on-b')

    await useGraph.getState().loadIdea(bgIdea.id)
    await expect(
      useGraph.getState().failRun('run-missing-ver-bg', 'vendor failed', bgIdea.id, {
        clearResearchJob: { cardId: askId, expectedJobId: 'job-preserved-on-b' },
      }),
    ).rejects.toThrow(/removed before delivery/i)
    expect(researchJobOf(
      useGraph.getState().cards.find((c) => c.id === askId),
    )?.id).toBe('job-preserved-on-b')
  })

  it('preserves authorized rename across concurrent setCardReach and Ask runs while renameCurrentIdea is committing', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const ideaB: IdeaSummary = {
      id: 'idea-rename-b',
      name: 'B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const askId = 'ask-rename-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: ideaB.id,
      ideas: [ideaB],
      boards: {
        [ideaB.id]: {
          version: 1 as const,
          cards: [
            { id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'arb-1', text: 'Question during rename' }] },
          ],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let pauseRenameCommit = false
    let renameCommitEntered!: () => void
    let releaseRenameCommit!: () => void
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const submitted: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        submitted.push(structuredClone(projection))
        if (pauseRenameCommit && projection.ideas[0]?.name === 'NEW') {
          pauseRenameCommit = false
          renameCommitEntered()
          await new Promise<void>((resolve) => {
            releaseRenameCommit = resolve
          })
        }
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'synthetic/model' },
    }))
    expect(useGraph.getState().ideas[0]!.name).toBe('B')

    pauseRenameCommit = true
    const waitRename = new Promise<void>((resolve) => {
      renameCommitEntered = resolve
    })
    const renamePromise = useGraph.getState().renameCurrentIdea('NEW')
    await waitRename
    expect(useGraph.getState().ideas[0]!.name).toBe('B')

    useGraph.getState().setCardReach(askId, 'web')
    const runPromise = runCard(askId, {
      stream: async (_prompt, options) => {
        options.onChunk('Answer during rename')
        return 'Answer during rename'
      },
    })

    releaseRenameCommit()
    const [, runOutcome] = await Promise.all([renamePromise, runPromise])
    await persistence.flush()

    expect(runOutcome).toMatchObject({ ok: true, status: 'done' })
    expect(useGraph.getState().ideas[0]!.name).toBe('NEW')
    expect(currentSnapshot.ideas[0]!.name).toBe('NEW')
    expect(submitted.length).toBeGreaterThanOrEqual(2)
    for (const projection of submitted) {
      expect(projection.ideas[0]!.name).toBe('NEW')
    }
    expect(useGraph.getState().cards.find((c) => c.id === askId)?.agentic).toBe(true)
    expect(currentSnapshot.boards[ideaB.id]!.cards.find((c) => c.id === askId)?.agentic).toBe(true)
    expect(currentSnapshot.boards[ideaB.id]!.outputs[0]?.versions[0]?.text).toBe('Answer during rename')
  })

  it('fails runCard cleanly when destination Board B is deleted after paid ack before vendor report arrives', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-del-dest-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-del-dest-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-del-dest-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: 'note-ddb', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nddb', text: 'Seed B' }] },
            { id: askId, kind: 'askAi' as const, agentic: true, position: { x: 260, y: 0 }, blocks: [{ id: 'addb', text: 'Paid question B' }], meta: { reachMode: 'research', researchDepth: 'S' } },
          ],
          connections: [
            { id: 'conn-ddb', from: { cardId: 'note-ddb' }, to: { cardId: askId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-dda', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'ndda', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', linkupKey: 'lk-synthetic', model: 'synthetic/model' },
      linkupKeyPresent: true,
    }))

    let streamEntered!: () => void
    let releaseReport!: () => void
    const waitStream = new Promise<void>((resolve) => {
      streamEntered = resolve
    })
    const runPromise = runCard(askId, {
      stream: async (_prompt, options) => {
        streamEntered()
        await new Promise<void>((resolve) => {
          releaseReport = resolve
        })
        options.onChunk('Paid report after B deleted')
        return 'Paid report after B deleted'
      },
    })
    await waitStream

    await useGraph.getState().loadIdea(boardAIdea.id)
    await useGraph.getState().recordCardResearchJob(askId, 'job-deleted-b', boardBIdea.id)
    await useGraph.getState().deleteIdea(boardBIdea.id)
    expect(currentSnapshot.ideas.map((idea) => idea.id)).toEqual([boardAIdea.id])

    releaseReport()
    const outcome = await runPromise
    expect(outcome).toMatchObject({ ok: false, reason: 'failed' })
    expect(currentSnapshot.ideas.map((idea) => idea.id)).toEqual([boardAIdea.id])
    expect(currentSnapshot.boards[boardAIdea.id]!.runs).toEqual([])
    expect(currentSnapshot.boards[boardAIdea.id]!.outputs).toEqual([])
  })

  it('fails live Research completion and preserves standing researchJob when final settlement or paused loadIdea persistence fails', async () => {
    const createLiveFailCase = () => {
      const fixture = createCompleteProfileFixture()
      const base = structuredClone(fixture.snapshot)
      const boardBIdea: IdeaSummary = {
        id: 'idea-live-fail-b',
        name: 'Board B',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
        lastOpenedAt: '2026-07-19T00:00:00.000Z',
      }
      const boardAIdea: IdeaSummary = {
        id: 'idea-live-fail-a',
        name: 'Board A',
        createdAt: '2026-07-18T00:00:00.000Z',
        updatedAt: '2026-07-18T00:00:00.000Z',
        lastOpenedAt: '2026-07-18T00:00:00.000Z',
      }
      const askId = 'ask-live-fail-b'
      let currentSnapshot: typeof base = {
        ...base,
        activeIdeaId: boardBIdea.id,
        ideas: [boardBIdea, boardAIdea],
        boards: {
          [boardBIdea.id]: {
            version: 1 as const,
            cards: [
              { id: 'note-lfb', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nlfb', text: 'Seed' }] },
              { id: askId, kind: 'askAi' as const, agentic: true, position: { x: 260, y: 0 }, blocks: [{ id: 'alfb', text: 'Research live fail' }], meta: { reachMode: 'research', researchDepth: 'S' } },
            ],
            connections: [
              { id: 'conn-lfb', from: { cardId: 'note-lfb' }, to: { cardId: askId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
            ],
            outputs: [],
            runs: [],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
          [boardAIdea.id]: {
            version: 1 as const,
            cards: [{ id: 'note-lfa', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nlfa', text: 'Board A' }] }],
            connections: [],
            outputs: [],
            runs: [],
            intentLog: [],
            updatedAt: '2026-07-18T00:00:00.000Z',
          },
        },
        modInstances: [],
      }
      let rejectPredicate: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => boolean) | null = null
      let beforeCommitHook: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => Promise<void> | void) | null = null
      let pauseRejectPromise: Promise<void> | null = null
      let rejectEntered: (() => void) | null = null
      const rejectedProjections: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
      let nativeGeneration = 0
      let nativeRevision = currentSnapshot.revision
      const unavailable = vi.fn(async () => {
        throw new Error('not used')
      })
      const bridge = {
        runtimeProbe: unavailable,
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'actor-trusted-owner',
            snapshot: currentSnapshot,
            acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
          if (beforeCommitHook) await beforeCommitHook(projection)
          if (rejectPredicate?.(projection)) {
            rejectedProjections.push(structuredClone(projection))
            rejectEntered?.()
            if (pauseRejectPromise) await pauseRejectPromise
            return { ok: false as const, failure: profileServiceFailure('internal') }
          }
          nativeGeneration += 1
          nativeRevision += 1
          currentSnapshot = {
            ...currentSnapshot,
            revision: nativeRevision,
            activeIdeaId: projection.activeIdeaId,
            ideas: [...structuredClone(projection.ideas)],
            boards: Object.fromEntries(
              projection.ideas.map((idea) => [
                idea.id,
                projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
              ]),
            ),
          }
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => ({
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision },
        })),
        createOrdinaryIdea: unavailable,
        confirmRevision: unavailable,
        status: unavailable,
        capabilities: unavailable,
        query: unavailable,
        exportPortable: unavailable,
        duplicateIdea: unavailable,
        importIdeaClosure: unavailable,
        inspectRecovery: unavailable,
        restoreRecovery: unavailable,
      } as unknown as InstalledProfileBridge

      return {
        boardBIdea,
        boardAIdea,
        askId,
        bridge,
        rejectedProjections,
        getSnapshot: () => currentSnapshot,
        setRejectPredicate: (fn: typeof rejectPredicate) => { rejectPredicate = fn },
        setCommitHook: (fn: typeof beforeCommitHook) => { beforeCommitHook = fn },
        setRejectGate: (gate: Promise<void> | null, onEnter: (() => void) | null) => {
          pauseRejectPromise = gate
          rejectEntered = onEnter
        },
      }
    }

    const caseA = createLiveFailCase()
    const persistenceA = createProfileRendererPersistence(caseA.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceA })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', linkupKey: 'lk-synthetic', model: 'synthetic/model' },
      linkupKeyPresent: true,
    }))

    const linkupFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('linkup.so') && method === 'POST') {
        return new Response(JSON.stringify({ id: 'job-paid-live-a' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('linkup.so') && method === 'GET') {
        return new Response(JSON.stringify({ status: 'completed', output: { answer: 'Vendor paid report', sources: [] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`Unexpected fetch ${method} ${url}`)
    })
    try {
      caseA.setRejectPredicate((projection) => (
        projection.boardReplacements[caseA.boardBIdea.id]?.runs.some((run) => run.status === 'done') === true
      ))
      const outcomeA = await runCard(caseA.askId, {
        stream: async (_prompt, options) => {
          const researchTool = options.eidoTools?.tools.find((tool) => tool.matches('research'))
          expect(researchTool).toBeDefined()
          const result = await researchTool!.execute({ query: 'real settlement test', mode: 'research' }, options.signal)
          expect(result.failed).not.toBe(true)
          options.onChunk('Report that fails to persist')
          return 'Report that fails to persist'
        },
      })
      expect(outcomeA).toMatchObject({ ok: false, reason: 'failed' })
      expect(caseA.rejectedProjections).toHaveLength(1)
      const rejectedAsk = caseA.rejectedProjections[0]!.boardReplacements[caseA.boardBIdea.id]?.cards.find(
        (c) => c.id === caseA.askId,
      )
      expect(researchJobOf(rejectedAsk)).toBeNull()
      expect(researchJobOf(caseA.getSnapshot().boards[caseA.boardBIdea.id]!.cards.find((c) => c.id === caseA.askId))?.id).toBe('job-paid-live-a')
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === caseA.askId))?.id).toBe('job-paid-live-a')
      expect(useGraph.getState().runs.some((run) => run.status === 'done')).toBe(false)
      expect(useGraph.getState().undoStack.some((entry) => 'label' in entry && entry.label === 'Finish run')).toBe(false)
      expect(useGraph.getState().intentLog.some((event) => event.type === 'run.completed')).toBe(false)
    } finally {
      linkupFetchSpy.mockRestore()
    }

    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    const caseB = createLiveFailCase()
    const persistenceB = Object.freeze({
      ...createProfileRendererPersistence(caseB.bridge),
      peekIdea: () => null,
    })
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceB })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', linkupKey: 'lk-synthetic', model: 'synthetic/model' },
      linkupKeyPresent: true,
    }))

    let streamEnteredB!: () => void
    let releaseReportB!: () => void
    const waitStreamB = new Promise<void>((resolve) => { streamEnteredB = resolve })
    const runPromiseB = runCard(caseB.askId, {
      stream: async (_prompt, options) => {
        streamEnteredB()
        await new Promise<void>((resolve) => { releaseReportB = resolve })
        options.onChunk('Report after loadIdea failed')
        return 'Report after loadIdea failed'
      },
    })
    await waitStreamB
    await useGraph.getState().recordCardResearchJob(caseB.askId, 'job-paid-live-b', caseB.boardBIdea.id)

    caseB.setRejectPredicate((projection) => projection.activeIdeaId === caseB.boardAIdea.id)
    await useGraph.getState().loadIdea(caseB.boardAIdea.id)
    expect(useGraph.getState().profileStartupState).toBe('failed')

    releaseReportB()
    const outcomeB = await runPromiseB
    expect(outcomeB).toMatchObject({ ok: false, reason: 'failed' })
    expect(researchJobOf(caseB.getSnapshot().boards[caseB.boardBIdea.id]!.cards.find((c) => c.id === caseB.askId))?.id).toBe('job-paid-live-b')
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === caseB.askId))?.id).toBe('job-paid-live-b')

    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    const caseC = createLiveFailCase()
    const basePersistenceC = createProfileRendererPersistence(caseC.bridge)
    let failNextSchedule = false
    const persistenceC: ProfileRendererPersistence = {
      ...basePersistenceC,
      schedule(state) {
        if (failNextSchedule) {
          failNextSchedule = false
          throw new ProfileRendererPersistenceError('synthetic schedule failure')
        }
        return basePersistenceC.schedule(state)
      },
    }
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceC })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    const begunC = useGraph.getState().beginRun(caseC.askId, {
      text: 'Schedule fail test',
      model: 'synthetic/model',
      usedCardIds: [caseC.askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await useGraph.getState().recordCardResearchJob(caseC.askId, 'job-paid-live-c', caseC.boardBIdea.id)
    failNextSchedule = true
    await expect(
      useGraph.getState().finishRun(begunC.runId, caseC.boardBIdea.id, {
        finalText: 'Should fail on schedule error',
        clearResearchJob: { cardId: caseC.askId, expectedJobId: 'job-paid-live-c' },
      }),
    ).rejects.toThrow(/synthetic schedule failure/i)
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === caseC.askId))?.id).toBe('job-paid-live-c')
    expect(useGraph.getState().runs.find((r) => r.id === begunC.runId)?.status).toBe('running')
    expect(useGraph.getState().undoStack.some((entry) => 'label' in entry && entry.label === 'Finish run')).toBe(false)
    expect(useGraph.getState().intentLog.some((event) => event.type === 'run.completed')).toBe(false)
    useGraph.getState().setSystemPrompt('Unrelated edit after sync reject')
    await persistenceC.flush()
    const savedBoardC = caseC.getSnapshot().boards[caseC.boardBIdea.id]!
    expect(savedBoardC.aiSettings?.systemPrompt).toBe('Unrelated edit after sync reject')
    expect(savedBoardC.runs.find((r) => r.id === begunC.runId)?.status).toBe('running')
    expect(savedBoardC.intentLog?.some((event) => event.type === 'run.completed')).toBe(false)
    expect(researchJobOf(savedBoardC.cards.find((c) => c.id === caseC.askId))?.id).toBe('job-paid-live-c')
    expect(useGraph.getState().runs.find((r) => r.id === begunC.runId)?.status).toBe('running')

    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    const caseE = createLiveFailCase()
    const persistenceE = createProfileRendererPersistence(caseE.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceE })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    const begunE = useGraph.getState().beginRun(caseE.askId, {
      text: 'Async bridge reject test',
      model: 'synthetic/model',
      usedCardIds: [caseE.askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await useGraph.getState().recordCardResearchJob(caseE.askId, 'job-paid-live-e', caseE.boardBIdea.id)
    caseE.setRejectPredicate((projection) => (
      projection.boardReplacements[caseE.boardBIdea.id]?.runs.some((run) => run.status === 'done') === true
    ))
    await expect(
      useGraph.getState().finishRun(begunE.runId, caseE.boardBIdea.id, {
        finalText: 'Should fail on bridge projection rejection',
        clearResearchJob: { cardId: caseE.askId, expectedJobId: 'job-paid-live-e' },
      }),
    ).rejects.toThrow()
    expect(caseE.rejectedProjections).toHaveLength(1)
    expect(useGraph.getState().runs.find((r) => r.id === begunE.runId)?.status).toBe('running')
    expect(useGraph.getState().undoStack.some((entry) => 'label' in entry && entry.label === 'Finish run')).toBe(false)
    expect(useGraph.getState().intentLog.some((event) => event.type === 'run.completed')).toBe(false)
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === caseE.askId))?.id).toBe('job-paid-live-e')
    useGraph.getState().setSystemPrompt('Blocked on failed session')
    await expect(persistenceE.flush()).rejects.toThrow()
    caseE.setRejectPredicate(null)
    resetGraphPersistenceForTests()
    const reloadedPersistenceE = createProfileRendererPersistence(caseE.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: reloadedPersistenceE })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.getState().setSystemPrompt('Unrelated edit after bridge reject reload')
    await reloadedPersistenceE.flush()
    const savedBoardE = caseE.getSnapshot().boards[caseE.boardBIdea.id]!
    expect(savedBoardE.aiSettings?.systemPrompt).toBe('Unrelated edit after bridge reject reload')
    expect(savedBoardE.runs.find((r) => r.id === begunE.runId)).toMatchObject({ status: 'failed', errorMessage: 'errEidoClosed' })
    expect(savedBoardE.intentLog?.some((event) => event.type === 'run.completed')).toBe(false)
    expect(researchJobOf(savedBoardE.cards.find((c) => c.id === caseE.askId))?.id).toBe('job-paid-live-e')

    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    const caseF = createLiveFailCase()
    const persistenceF = createProfileRendererPersistence(caseF.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceF })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    const begunF1 = useGraph.getState().beginRun(caseF.askId, {
      text: 'Concurrent edit during candidate flush',
      model: 'synthetic/model',
      usedCardIds: [caseF.askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await useGraph.getState().recordCardResearchJob(caseF.askId, 'job-paid-f1', caseF.boardBIdea.id)
    let f1CommitPaused = false
    let f1Entered!: () => void
    let f1Release!: () => void
    const waitF1 = new Promise<void>((resolve) => { f1Entered = resolve })
    caseF.setCommitHook(async (projection) => {
      if (
        !f1CommitPaused
        && projection.boardReplacements[caseF.boardBIdea.id]?.runs.some((r) => r.id === begunF1.runId && r.status === 'done')
      ) {
        f1CommitPaused = true
        f1Entered()
        await new Promise<void>((resolve) => { f1Release = resolve })
      }
    })
    const settleF1 = useGraph.getState().finishRun(begunF1.runId, caseF.boardBIdea.id, {
      finalText: 'Merged durable report',
      clearResearchJob: { cardId: caseF.askId, expectedJobId: 'job-paid-f1' },
    })
    await waitF1
    useGraph.getState().setSystemPrompt('Concurrent edit during candidate flush')
    f1Release()
    await settleF1
    caseF.setCommitHook(null)
    const savedBoardF1 = caseF.getSnapshot().boards[caseF.boardBIdea.id]!
    expect(savedBoardF1.aiSettings?.systemPrompt).toBe('Concurrent edit during candidate flush')
    expect(savedBoardF1.runs.find((r) => r.id === begunF1.runId)?.status).toBe('done')
    expect(researchJobOf(savedBoardF1.cards.find((c) => c.id === caseF.askId))).toBeNull()

    const begunF2 = useGraph.getState().beginRun(caseF.askId, {
      text: 'Concurrent Result deletion during candidate flush',
      model: 'synthetic/model',
      usedCardIds: [caseF.askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await useGraph.getState().recordCardResearchJob(caseF.askId, 'job-paid-f2', caseF.boardBIdea.id)
    let f2CommitPaused = false
    let f2Entered!: () => void
    let f2Release!: () => void
    const waitF2 = new Promise<void>((resolve) => { f2Entered = resolve })
    caseF.setCommitHook(async (projection) => {
      if (
        !f2CommitPaused
        && projection.boardReplacements[caseF.boardBIdea.id]?.runs.some((r) => r.id === begunF2.runId && r.status === 'done')
      ) {
        f2CommitPaused = true
        f2Entered()
        await new Promise<void>((resolve) => { f2Release = resolve })
      }
    })
    const settleF2 = useGraph.getState().finishRun(begunF2.runId, caseF.boardBIdea.id, {
      finalText: 'Report whose Result was deleted mid-flush',
      clearResearchJob: { cardId: caseF.askId, expectedJobId: 'job-paid-f2' },
    })
    await waitF2
    useGraph.getState().deleteCard(begunF2.resultCardId)
    f2Release()
    await expect(settleF2).rejects.toThrow(/removed before delivery/i)
    caseF.setCommitHook(null)
    expect(useGraph.getState().runs.find((r) => r.id === begunF2.runId)?.status).toBe('running')
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === caseF.askId))?.id).toBe('job-paid-f2')
    const savedBoardF2 = caseF.getSnapshot().boards[caseF.boardBIdea.id]!
    expect(savedBoardF2.runs.find((r) => r.id === begunF2.runId)?.status).toBe('running')
    expect(researchJobOf(savedBoardF2.cards.find((c) => c.id === caseF.askId))?.id).toBe('job-paid-f2')

    resetGraphPersistenceForTests()
    rememberRunsLeftRunning([])
    const caseD = createLiveFailCase()
    const persistenceD = createProfileRendererPersistence(caseD.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: persistenceD })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    const begunD = useGraph.getState().beginRun(caseD.askId, {
      text: 'Cross-board rollback test',
      model: 'synthetic/model',
      usedCardIds: [caseD.askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await useGraph.getState().recordCardResearchJob(caseD.askId, 'job-b-only', caseD.boardBIdea.id)

    let rejectCommitEntered!: () => void
    let releaseRejectedCommit!: () => void
    const waitRejectEntered = new Promise<void>((resolve) => { rejectCommitEntered = resolve })
    const rejectGate = new Promise<void>((resolve) => { releaseRejectedCommit = resolve })
    caseD.setRejectPredicate((projection) => (
      projection.boardReplacements[caseD.boardBIdea.id]?.runs.some((run) => run.status === 'done') === true
    ))
    caseD.setRejectGate(rejectGate, rejectCommitEntered)

    const settleB = useGraph.getState().finishRun(begunD.runId, caseD.boardBIdea.id, {
      finalText: 'Done B',
      clearResearchJob: { cardId: caseD.askId, expectedJobId: 'job-b-only' },
    })
    await waitRejectEntered

    useGraph.setState({
      currentIdeaId: caseD.boardAIdea.id,
      cards: [{
        id: caseD.askId,
        kind: 'askAi',
        position: { x: 0, y: 0 },
        blocks: [{ id: 'shared-a', text: 'Board A ask with same ID' }],
      }],
    })
    releaseRejectedCommit()
    await expect(settleB).rejects.toThrow()
    expect(useGraph.getState().currentIdeaId).toBe(caseD.boardAIdea.id)
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === caseD.askId))).toBeNull()
  })

  it('aborts follow-ups with plan-changed and refuses setSystemPrompt, undo/redo, addCard, and renameCurrentIdea during paused replacement', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-adm-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-adm-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-adm-b'
    const resId = 'res-adm-b'
    const verId = 'ver-adm-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: 'note-adm-b', kind: 'note' as const, position: { x: 10, y: 10 }, blocks: [{ id: 'nab', text: 'Note B' }] },
            { id: askId, kind: 'askAi' as const, position: { x: 260, y: 10 }, blocks: [{ id: 'aab', text: 'Ask B' }] },
            { id: resId, kind: 'result' as const, position: { x: 520, y: 10 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-adm-b', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-adm-b',
            resultCardId: resId,
            chosenVersionId: verId,
            versions: [{ id: verId, number: 1, text: 'Completed answer B', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-adm-b' }],
          }],
          runs: [{
            id: 'run-adm-b',
            kind: 'ask' as const,
            startedAt: '2026-07-19T00:00:00.000Z',
            finishedAt: '2026-07-19T00:00:01.000Z',
            askAiCardId: askId,
            model: 'synthetic/model',
            usedCardIds: [askId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask B',
            status: 'done' as const,
            producedVersionId: verId,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-adm-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'naa', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let pauseNextCommit = false
    let pauseEntered!: () => void
    let releasePause!: () => void
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => ({
        ok: true as const,
        value: { ideaId, authorized: true as const, createdAt: '2026-07-22T00:00:00.000Z' },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseNextCommit) {
          pauseNextCommit = false
          pauseEntered()
          await new Promise<void>((resolve) => { releasePause = resolve })
        }
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'synthetic/model', systemPrompt: 'Initial prompt' },
    }))

    const beforeDrag = structuredClone(useGraph.getState().cards)
    useGraph.getState().moveCard('note-adm-b', { x: 110, y: 120 }, { recordHistory: false })
    useGraph.getState().recordCardStructuralChange('moveCard', beforeDrag, useGraph.getState().cards)
    const undoDepthBefore = useGraph.getState().undoStack.length
    expect(undoDepthBefore).toBeGreaterThan(0)
    await persistence.flush()

    const followUpStream = vi.fn(async () => 'Should never stream follow-up')

    pauseNextCommit = true
    const waitLoad = new Promise<void>((resolve) => { pauseEntered = resolve })
    const loadPromise = useGraph.getState().loadIdea(boardAIdea.id)
    await waitLoad
    expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)

    const fuLoadOutcome = await runFollowUp(verId, 'Question during switch', { stream: followUpStream })
    expect(fuLoadOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(followUpStream).not.toHaveBeenCalled()

    useGraph.getState().setSystemPrompt('Blocked prompt')
    expect(useGraph.getState().settings.systemPrompt).toBe('Initial prompt')

    const modelBefore = useGraph.getState().settings.model
    const providerBefore = useGraph.getState().settings.provider
    useGraph.getState().setOpenRouterModel('anthropic/claude-sonnet-4.6')
    expect(useGraph.getState().settings.model).toBe(modelBefore)
    useGraph.getState().setProvider('codex')
    expect(useGraph.getState().settings.provider).toBe(providerBefore)

    const selectionBefore = useGraph.getState().selection
    const selectedIdsBefore = [...useGraph.getState().selectedCardIds]
    expect(useGraph.getState().createGroupFromSelection(['note-adm-b', askId])).toBe('')
    expect(useGraph.getState().cards.some((c) => c.kind === 'group')).toBe(false)
    expect(useGraph.getState().selection).toEqual(selectionBefore)
    expect(useGraph.getState().selectedCardIds).toEqual(selectedIdsBefore)

    expect(useGraph.getState().addNoteWithLocalHtmlPreview({ id: 'src-1', name: 'page.html' }, { x: 0, y: 0 })).toBe('')
    expect(useGraph.getState().duplicateCard('note-adm-b')).toEqual([])
    expect(useGraph.getState().addConnection('note-adm-b', askId)).toBe(false)
    expect(useGraph.getState().createHighlightTag('Blocked tag')).toBe('')
    expect(useGraph.getState().addHighlight({ cardId: 'note-adm-b', text: 'Note B', occurrence: 0 })).toBeNull()
    expect(useGraph.getState().createVersionNote(verId, 'Blocked note', { x: 0, y: 0 }, 'version')).toBeNull()

    const cardsBeforeUndo = useGraph.getState().cards.length
    useGraph.getState().undo()
    expect(useGraph.getState().undoStack.length).toBe(undoDepthBefore)
    expect(useGraph.getState().redoStack.length).toBe(0)
    expect(useGraph.getState().cards.find((c) => c.id === 'note-adm-b')?.position).toEqual({ x: 110, y: 120 })

    expect(useGraph.getState().addCard('note', { x: 20, y: 20 })).toBe('')
    expect(useGraph.getState().cards.length).toBe(cardsBeforeUndo)

    await useGraph.getState().renameCurrentIdea('B renamed during switch')

    releasePause()
    await loadPromise
    expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
    expect(currentSnapshot.ideas.find((idea) => idea.id === boardAIdea.id)?.name).toBe('Board A')
    expect(currentSnapshot.ideas.find((idea) => idea.id === boardBIdea.id)?.name).toBe('Board B')
    expect(useGraph.getState().settings.provider).toBe(providerBefore)

    await useGraph.getState().loadIdea(boardBIdea.id)
    pauseNextCommit = true
    const waitCreate = new Promise<void>((resolve) => { pauseEntered = resolve })
    const createPromise = useGraph.getState().createIdea('Board C')
    await waitCreate

    const fuCreateOutcome = await runFollowUp(verId, 'Question during create', { stream: followUpStream })
    expect(fuCreateOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(followUpStream).not.toHaveBeenCalled()
    await useGraph.getState().renameCurrentIdea('B renamed during create')

    releasePause()
    await createPromise
    const createdIdea = currentSnapshot.ideas.find((idea) => idea.id === currentSnapshot.activeIdeaId)
    expect(createdIdea?.name).toBe('Board C')
    expect(currentSnapshot.ideas.find((idea) => idea.id === boardBIdea.id)?.name).toBe('Board B')

    await useGraph.getState().loadIdea(boardBIdea.id)
    await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
    currentSnapshot = {
      ...currentSnapshot,
      revision: nativeRevision + 1,
      ideas: currentSnapshot.ideas.map((idea) => (
        idea.id === boardAIdea.id ? { ...idea, name: 'Board A Authoritative' } : idea
      )),
    }
    nativeRevision = currentSnapshot.revision
    expect(persistence.applyAuthoritativeSnapshot(currentSnapshot)).toEqual({
      status: 'applied',
      revision: currentSnapshot.revision,
    })
    const staleDuringBarrier = captureCurrentProfileRendererCommitState()
    persistence.schedule({
      ...staleDuringBarrier,
      ideas: staleDuringBarrier.ideas.map((idea) => (
        idea.id === boardAIdea.id
          ? { ...idea, name: 'Board A', updatedAt: '2026-07-23T00:00:00.000Z' }
          : idea
      )),
    })
    await persistence.finishAuthoritativeMutation()
    expect(currentSnapshot.ideas.find((idea) => idea.id === boardAIdea.id)?.name).toBe('Board A Authoritative')
  })

  it('persists partial streamed text and tool steps on cancelRun during paused replacement and coalesces 50 rapid background chunks', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-stream-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-stream-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-stream-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: 'note-sb', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nsb', text: 'Seed B' }] },
            { id: askId, kind: 'askAi' as const, agentic: true, position: { x: 260, y: 0 }, blocks: [{ id: 'asb', text: 'Agentic ask B' }], meta: { reachMode: 'web' } },
          ],
          connections: [
            { id: 'conn-sb', from: { cardId: 'note-sb' }, to: { cardId: askId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-sa', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nsa', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let pauseLoadA = false
    let pauseEntered!: () => void
    let releasePause!: () => void
    let commitCount = 0
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        commitCount += 1
        if (pauseLoadA && projection.activeIdeaId === boardAIdea.id) {
          pauseLoadA = false
          pauseEntered()
          await new Promise<void>((resolve) => { releasePause = resolve })
        }
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', linkupKey: 'lk-synthetic', model: 'synthetic/model' },
      linkupKeyPresent: true,
    }))

    let streamEntered!: () => void
    let triggerStreamProgress!: () => void
    let finishStreamAfterCancel!: () => void
    const waitStream = new Promise<void>((resolve) => { streamEntered = resolve })
    const runPromise = runCard(askId, {
      stream: async (_prompt, options) => {
        streamEntered()
        await new Promise<void>((resolve) => { triggerStreamProgress = resolve })
        options.onToolStep?.({ kind: 'search', detail: 'query during paused replacement' })
        options.onChunk('Partial answer during paused replacement')
        await new Promise<void>((resolve) => { finishStreamAfterCancel = resolve })
        return 'Partial answer during paused replacement'
      },
    })
    await waitStream

    pauseLoadA = true
    const waitLoad = new Promise<void>((resolve) => { pauseEntered = resolve })
    const loadPromise = useGraph.getState().loadIdea(boardAIdea.id)
    await waitLoad

    triggerStreamProgress()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    cancelAiRun(askId, boardBIdea.id)
    finishStreamAfterCancel()

    releasePause()
    await Promise.all([loadPromise, runPromise])
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)

    const savedBoardB = currentSnapshot.boards[boardBIdea.id]!
    const canceledRun = savedBoardB.runs[0]
    const provisionalVersion = savedBoardB.outputs.flatMap((o) => o.versions).find((v) => v.id === canceledRun?.producedVersionId)
    expect(canceledRun?.status).toBe('canceled')
    expect(provisionalVersion?.provisional).toBe(true)
    expect(provisionalVersion?.text).toBe('Partial answer during paused replacement')
    expect(canceledRun?.toolSteps).toContainEqual({ kind: 'search', detail: 'query during paused replacement' })

    await useGraph.getState().loadIdea(boardBIdea.id)
    const begunBg = useGraph.getState().beginRun(askId, {
      text: 'Coalesce test',
      model: 'synthetic/model',
      usedCardIds: [askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await useGraph.getState().loadIdea(boardAIdea.id)
    const commitsBeforeBurst = commitCount

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let expectedText = ''
    for (let i = 1; i <= 50; i += 1) {
      const piece = `c${i} `
      expectedText += piece
      useGraph.getState().appendVersionText(begunBg.versionId, piece, boardBIdea.id)
      await vi.advanceTimersByTimeAsync(16)
    }
    const commitsDuringBurst = commitCount - commitsBeforeBurst
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)
    vi.useRealTimers()

    const burstCommits = commitCount - commitsBeforeBurst
    expect(commitsDuringBurst).toBeGreaterThan(0)
    expect(burstCommits).toBeLessThanOrEqual(5)
    const persistedBurstVersion = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === begunBg.versionId)
    expect(persistedBurstVersion?.text).toBe(expectedText)

    await useGraph.getState().loadIdea(boardBIdea.id)
    let streamEnteredDone!: () => void
    let releaseDoneStream!: () => void
    const waitStreamDone = new Promise<void>((resolve) => { streamEnteredDone = resolve })
    const donePromise = runCard(askId, {
      stream: async (_prompt, options) => {
        streamEnteredDone()
        await new Promise<void>((resolve) => { releaseDoneStream = resolve })
        options.onToolStep?.({ kind: 'search', detail: 'dedup-step' })
        options.onToolStep?.({ kind: 'search', detail: 'dedup-step' })
        options.onToolStep?.({ kind: 'fetch', detail: 'https://example.com/report' })
        options.onChunk('Done during paused replacement')
        return 'Done during paused replacement'
      },
    })
    await waitStreamDone
    pauseLoadA = true
    const waitLoadDone = new Promise<void>((resolve) => { pauseEntered = resolve })
    const loadDonePromise = useGraph.getState().loadIdea(boardAIdea.id)
    await waitLoadDone
    releaseDoneStream()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    releasePause()
    await Promise.all([loadDonePromise, donePromise])
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)
    const savedDoneRuns = currentSnapshot.boards[boardBIdea.id]!.runs
    const completedRun = savedDoneRuns[savedDoneRuns.length - 1]
    expect(completedRun?.status).toBe('done')
    expect(completedRun?.toolSteps).toEqual([
      { kind: 'search', detail: 'dedup-step' },
      { kind: 'fetch', detail: 'https://example.com/report' },
    ])

    await useGraph.getState().loadIdea(boardBIdea.id)
    let streamEnteredLate!: () => void
    let triggerLateEvents!: () => void
    const waitStreamLate = new Promise<void>((resolve) => { streamEnteredLate = resolve })
    const latePromise = runCard(askId, {
      stream: async (_prompt, options) => {
        streamEnteredLate()
        options.onToolStep?.({ kind: 'search', detail: 'before-cancel-step' })
        options.onChunk('Before cancel')
        await new Promise<void>((resolve) => { triggerLateEvents = resolve })
        options.onChunk(' LATE_CHUNK_MUST_DROP')
        options.onToolStep?.({ kind: 'search', detail: 'late-step-must-drop' })
        throw new Error('aborted after late events')
      },
    })
    await waitStreamLate
    await useGraph.getState().loadIdea(boardAIdea.id)
    expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
    cancelAiRun(askId, boardBIdea.id)
    triggerLateEvents()
    const lateOutcome = await latePromise
    expect(lateOutcome).toMatchObject({ ok: true, status: 'canceled' })
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)
    const savedLateBoard = currentSnapshot.boards[boardBIdea.id]!
    const lateCanceledRun = savedLateBoard.runs[savedLateBoard.runs.length - 1]!
    const lateVersion = savedLateBoard.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === lateCanceledRun.producedVersionId)
    expect(lateCanceledRun.status).toBe('canceled')
    expect(lateVersion?.text).toBe('Before cancel')
    expect(lateCanceledRun.toolSteps).toEqual([{ kind: 'search', detail: 'before-cancel-step' }])
  })

  it('persists follow-up messages durably before provider dispatch and blocks reply after paused createIdea during compaction', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const makeFollowUpCase = (longPriorMessages: boolean) => {
      const boardBIdea: IdeaSummary = {
        id: 'idea-fu-b',
        name: 'Board B',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
        lastOpenedAt: '2026-07-19T00:00:00.000Z',
      }
      const askId = 'ask-fu-b'
      const resId = 'res-fu-b'
      const verId = 'ver-fu-b'
      const bulk = 'detail '.repeat(6_000)
      const priorThread = longPriorMessages
        ? {
            collapsed: false,
            messages: [
              { id: 'u1', role: 'user' as const, text: 'First question', createdAt: '2026-07-19T00:00:02.000Z', status: 'complete' as const },
              { id: 'a1', role: 'assistant' as const, text: `First answer. ${bulk}`, createdAt: '2026-07-19T00:00:03.000Z', status: 'complete' as const },
              { id: 'u2', role: 'user' as const, text: 'Second question', createdAt: '2026-07-19T00:00:04.000Z', status: 'complete' as const },
              { id: 'a2', role: 'assistant' as const, text: `Second answer. ${bulk}`, createdAt: '2026-07-19T00:00:05.000Z', status: 'complete' as const },
              { id: 'u3', role: 'user' as const, text: 'Third question', createdAt: '2026-07-19T00:00:06.000Z', status: 'complete' as const },
              { id: 'a3', role: 'assistant' as const, text: `Third answer. ${bulk}`, createdAt: '2026-07-19T00:00:07.000Z', status: 'complete' as const },
              { id: 'u4', role: 'user' as const, text: 'Fourth question', createdAt: '2026-07-19T00:00:08.000Z', status: 'complete' as const },
              { id: 'a4', role: 'assistant' as const, text: `Fourth answer. ${bulk}`, createdAt: '2026-07-19T00:00:09.000Z', status: 'complete' as const },
              { id: 'u5', role: 'user' as const, text: 'Fifth question', createdAt: '2026-07-19T00:00:10.000Z', status: 'complete' as const },
              { id: 'a5', role: 'assistant' as const, text: `Fifth answer. ${bulk}`, createdAt: '2026-07-19T00:00:11.000Z', status: 'complete' as const },
            ],
          }
        : undefined
      let currentSnapshot: typeof base = {
        ...base,
        activeIdeaId: boardBIdea.id,
        ideas: [boardBIdea],
        boards: {
          [boardBIdea.id]: {
            version: 1 as const,
            cards: [
              { id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'afub', text: 'Ask B' }] },
              { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
            ],
            connections: [
              { id: 'conn-fu-b', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
            ],
            outputs: [{
              id: 'out-fu-b',
              resultCardId: resId,
              chosenVersionId: verId,
              versions: [{
                id: verId,
                number: 1,
                text: 'Base result B',
                createdAt: '2026-07-19T00:00:00.000Z',
                fromRunId: 'run-fu-b',
                ...(priorThread ? { followUpThread: priorThread } : {}),
              }],
            }],
            runs: [{
              id: 'run-fu-b',
              kind: 'ask' as const,
              startedAt: '2026-07-19T00:00:00.000Z',
              finishedAt: '2026-07-19T00:00:01.000Z',
              askAiCardId: askId,
              model: 'openai/gpt-4o-mini',
              usedCardIds: [askId],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Ask B',
              status: 'done' as const,
              producedVersionId: verId,
            }],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
        },
        modInstances: [],
      }
      let rejectFollowUpCommit = false
      let beforeCommitHook: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => Promise<void> | void) | null = null
      let pauseCreateIdea = false
      let createEntered!: () => void
      let releaseCreate!: () => void
      let nativeGeneration = 0
      let nativeRevision = currentSnapshot.revision
      const unavailable = vi.fn(async () => {
        throw new Error('not used')
      })
      const bridge = {
        runtimeProbe: unavailable,
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'actor-trusted-owner',
            snapshot: currentSnapshot,
            acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        createOrdinaryIdea: vi.fn(async (ideaId: string) => {
          if (pauseCreateIdea) {
            pauseCreateIdea = false
            createEntered()
            await new Promise<void>((resolve) => { releaseCreate = resolve })
          }
          return {
            ok: true as const,
            value: { ideaId, authorized: true as const, createdAt: '2026-07-22T00:00:00.000Z' },
          }
        }),
        commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
          if (beforeCommitHook) await beforeCommitHook(projection)
          const nextBoardB = projection.boardReplacements[boardBIdea.id]
          const nextMessages = nextBoardB?.outputs.flatMap((o) => o.versions).find((v) => v.id === verId)?.followUpThread?.messages ?? []
          if (rejectFollowUpCommit && nextMessages.length > 0) {
            return { ok: false as const, failure: profileServiceFailure('internal') }
          }
          nativeGeneration += 1
          nativeRevision += 1
          currentSnapshot = {
            ...currentSnapshot,
            revision: nativeRevision,
            activeIdeaId: projection.activeIdeaId,
            ideas: [...structuredClone(projection.ideas)],
            boards: Object.fromEntries(
              projection.ideas.map((idea) => [
                idea.id,
                projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
              ]),
            ),
          }
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => ({
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision },
        })),
        confirmRevision: unavailable,
        status: unavailable,
        capabilities: unavailable,
        query: unavailable,
        exportPortable: unavailable,
        duplicateIdea: unavailable,
        importIdeaClosure: unavailable,
        inspectRecovery: unavailable,
        restoreRecovery: unavailable,
      } as unknown as InstalledProfileBridge
      return {
        boardBIdea,
        verId,
        bridge,
        getSnapshot: () => currentSnapshot,
        setRejectFollowUpCommit: (val: boolean) => { rejectFollowUpCommit = val },
        setCommitHook: (fn: typeof beforeCommitHook) => { beforeCommitHook = fn },
        armCreatePause: () => {
          pauseCreateIdea = true
          return new Promise<void>((resolve) => { createEntered = resolve })
        },
        releaseCreatePause: () => { releaseCreate() },
      }
    }

    const asyncCase = makeFollowUpCase(false)
    const asyncPersistence = createProfileRendererPersistence(asyncCase.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: asyncPersistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'openai/gpt-4o-mini' },
    }))
    asyncCase.setRejectFollowUpCommit(true)
    const asyncStream = vi.fn(async () => 'Should never run')
    const asyncOutcome = await runFollowUp(asyncCase.verId, 'Will fail async', { stream: asyncStream })
    expect(asyncOutcome).toMatchObject({ ok: false, reason: 'failed' })
    expect(asyncStream).not.toHaveBeenCalled()
    expect(useGraph.getState().outputs[0]?.versions[0]?.followUpThread?.messages ?? []).toHaveLength(0)
    expect(asyncCase.getSnapshot().boards[asyncCase.boardBIdea.id]!.outputs[0]?.versions[0]?.followUpThread?.messages ?? []).toHaveLength(0)

    resetGraphPersistenceForTests()
    const syncCase = makeFollowUpCase(false)
    const baseSyncPersistence = createProfileRendererPersistence(syncCase.bridge)
    let failScheduleOnce = true
    const syncPersistence: ProfileRendererPersistence = {
      ...baseSyncPersistence,
      schedule(state) {
        if (failScheduleOnce) {
          failScheduleOnce = false
          throw new ProfileRendererPersistenceError('synthetic follow-up schedule failure')
        }
        return baseSyncPersistence.schedule(state)
      },
    }
    configureGraphPersistence({ kind: 'packaged-profile', persistence: syncPersistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'openai/gpt-4o-mini' },
    }))
    const syncStream = vi.fn(async () => 'Should never run')
    const syncOutcome = await runFollowUp(syncCase.verId, 'Will fail sync', { stream: syncStream })
    expect(syncOutcome).toMatchObject({ ok: false, reason: 'failed' })
    expect(syncStream).not.toHaveBeenCalled()
    expect(useGraph.getState().outputs[0]?.versions[0]?.followUpThread?.messages ?? []).toHaveLength(0)
    expect(syncCase.getSnapshot().boards[syncCase.boardBIdea.id]!.outputs[0]?.versions[0]?.followUpThread?.messages ?? []).toHaveLength(0)

    resetGraphPersistenceForTests()
    forgetCardNotesForTests()
    recordModelWindow('openai/gpt-4o-mini', 10_000)
    try {
      const compactCase = makeFollowUpCase(true)
      const compactPersistence = createProfileRendererPersistence(compactCase.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence: compactPersistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()
      useGraph.setState((state) => ({
        settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'openai/gpt-4o-mini' },
      }))

      let compactionEntered!: () => void
      let releaseCompaction!: () => void
      const waitCompaction = new Promise<void>((resolve) => { compactionEntered = resolve })
      let compactionCalls = 0
      let replyCalls = 0
      const compactStream = vi.fn(async (instruction: string, opts: { onChunk: (chunk: string) => void }) => {
        if (instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT)) {
          compactionCalls += 1
          compactionEntered()
          await new Promise<void>((resolve) => { releaseCompaction = resolve })
          opts.onChunk('Compact summary note')
          return 'Compact summary note'
        }
        replyCalls += 1
        opts.onChunk('Reply that must never run')
        return 'Reply that must never run'
      })

      const fuPromise = runFollowUp(compactCase.verId, 'Carry on after long thread', { stream: compactStream })
      await waitCompaction
      expect(compactionCalls).toBe(1)

      const waitCreatePaused = compactCase.armCreatePause()
      const createPromise = useGraph.getState().createIdea('Board C')
      await waitCreatePaused

      releaseCompaction()
      const compactOutcome = await fuPromise
      expect(compactOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
      expect(replyCalls).toBe(0)

      compactCase.releaseCreatePause()
      await createPromise
      const savedBoardBMessages = compactCase.getSnapshot().boards[compactCase.boardBIdea.id]!
        .outputs[0]?.versions[0]?.followUpThread?.messages ?? []
      expect(savedBoardBMessages.some((m) => m.role === 'assistant' && m.status === 'streaming')).toBe(false)
    } finally {
      resetModelWindowsForTests()
      forgetCardNotesForTests()
    }

    resetGraphPersistenceForTests()
    const handoffCase = makeFollowUpCase(false)
    const handoffPersistence = createProfileRendererPersistence(handoffCase.bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence: handoffPersistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'openai/gpt-4o-mini' },
    }))
    let turnCommitPaused = false
    let turnCommitEntered!: () => void
    let releaseTurnCommit!: () => void
    const waitTurnCommit = new Promise<void>((resolve) => { turnCommitEntered = resolve })
    handoffCase.setCommitHook(async (projection) => {
      const nextMsgs = projection.boardReplacements[handoffCase.boardBIdea.id]?.outputs[0]?.versions[0]?.followUpThread?.messages ?? []
      if (!turnCommitPaused && nextMsgs.some((m) => m.role === 'assistant' && m.status === 'streaming')) {
        turnCommitPaused = true
        turnCommitEntered()
        await new Promise<void>((resolve) => { releaseTurnCommit = resolve })
      }
    })
    const handoffStream = vi.fn(async () => 'Should never stream after handoff')
    const handoffFuPromise = runFollowUp(handoffCase.verId, 'Turn racing createIdea', { stream: handoffStream })
    await waitTurnCommit
    const createDuringTurnPromise = useGraph.getState().createIdea('Board C During Turn')
    releaseTurnCommit()
    const [handoffFuOutcome] = await Promise.all([handoffFuPromise, createDuringTurnPromise])
    handoffCase.setCommitHook(null)
    expect(handoffFuOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(handoffStream).not.toHaveBeenCalled()
    await useGraph.getState().flushBackgroundIdeaWrites(handoffCase.boardBIdea.id)
    const handoffSavedMsgs = handoffCase.getSnapshot().boards[handoffCase.boardBIdea.id]!
      .outputs[0]?.versions[0]?.followUpThread?.messages ?? []
    expect(handoffSavedMsgs.some((m) => m.role === 'assistant' && m.status === 'streaming')).toBe(false)
    expect(handoffSavedMsgs.some((m) => m.role === 'assistant' && m.status === 'stopped')).toBe(true)
  })

  it('emits compensating card.deleted Intent Log events on live and background plan-changed cleanup so projectBoardAt never resurrects empty Results', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-tl-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-tl-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-tl-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: 'note-tlb', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'ntlb', text: 'Seed' }] },
            { id: askId, kind: 'askAi' as const, agentic: true, position: { x: 260, y: 0 }, blocks: [{ id: 'atlb', text: 'Research question' }], meta: { reachMode: 'research', researchDepth: 'S' } },
          ],
          connections: [
            { id: 'conn-tlb', from: { cardId: 'note-tlb' }, to: { cardId: askId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-tla', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'ntla', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => {
      throw new Error('not used')
    })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', linkupKey: 'lk-synthetic', model: 'synthetic/model' },
      linkupKeyPresent: true,
    }))

    const liveOutcome = await runCard(askId, {
      stream: async (_prompt, options) => {
        useGraph.getState().setCardReach(askId, 'web')
        const researchTool = options.eidoTools?.tools.find((t) => t.matches('research'))
        const result = await researchTool!.execute({ query: 'disarmed live', mode: 'research' }, options.signal)
        expect(result.terminalError).toBe('plan-changed')
        throw new AiError('plan-changed')
      },
    })
    expect(liveOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    await persistence.flush()
    const liveBoard = useGraph.getState().snapshot()
    expect(liveBoard.cards.some((c) => c.kind === 'result')).toBe(false)
    expect(liveBoard.intentLog?.some((e) => e.type === 'card.deleted')).toBe(true)
    const liveProjected = projectBoardAt(liveBoard, Date.now() + 60_000)
    const liveProjectedNonGhost = liveProjected.cards.filter((c) => !liveProjected.ghostCardIds.has(c.id))
    expect(liveProjectedNonGhost.some((c) => c.kind === 'result')).toBe(false)

    useGraph.getState().setCardReach(askId, 'research')
    await persistence.flush()
    let bgStreamEntered!: () => void
    let releaseBgStream!: () => void
    const waitBgStream = new Promise<void>((resolve) => { bgStreamEntered = resolve })
    const bgRunPromise = runCard(askId, {
      stream: async (_prompt, options) => {
        bgStreamEntered()
        await new Promise<void>((resolve) => { releaseBgStream = resolve })
        const researchTool = options.eidoTools?.tools.find((t) => t.matches('research'))
        const result = await researchTool!.execute({ query: 'switched to A', mode: 'research' }, options.signal)
        expect(result.terminalError).toBe('plan-changed')
        throw new AiError('plan-changed')
      },
    })
    await waitBgStream
    await useGraph.getState().loadIdea(boardAIdea.id)
    expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
    releaseBgStream()
    const bgOutcome = await bgRunPromise
    expect(bgOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)

    const savedBgBoard = currentSnapshot.boards[boardBIdea.id]!
    expect(savedBgBoard.cards.some((c) => c.kind === 'result')).toBe(false)
    expect(savedBgBoard.intentLog?.filter((e) => e.type === 'card.deleted').length).toBeGreaterThanOrEqual(2)
    expect(savedBgBoard.intentLog?.some((e) => e.type === 'run.failed')).toBe(true)
    const bgProjected = projectBoardAt(savedBgBoard, Date.now() + 60_000)
    const bgProjectedNonGhost = bgProjected.cards.filter((c) => !bgProjected.ghostCardIds.has(c.id))
    expect(bgProjectedNonGhost.some((c) => c.kind === 'result')).toBe(false)
  })

  it.each([
    ['answer-cut-off', 'errAnswerCutOff', true], ['http-429', 'errRateLimited', false],
  ])('keeps the chosen version of a Result that fails with %s after the user opened another Board', async (reason, message, keepsText) => {
    const base = structuredClone(createCompleteProfileFixture().snapshot)
    const away: IdeaSummary = { ...IDEA, id: 'idea-away', name: 'Away' }
    const ask: Card = { id: 'ask-cut', kind: 'askAi', position: { x: 0, y: 0 }, blocks: [{ id: 'ask-cut-text', text: 'Question' }] }
    let saved: typeof base = {
      ...base, activeIdeaId: IDEA.id, ideas: [IDEA, away], modInstances: [],
      boards: { [IDEA.id]: board([ask]), [away.id]: board() },
    }
    let generation = 0
    const bridge = {
      hydrate: async () => ({ ok: true, value: {
        intentActorId: 'actor-synthetic', snapshot: saved,
        acknowledgement: { epoch: `epoch-${saved.revision}`, revision: saved.revision },
      } }),
      ackHydration: async (epoch: string, revision: number) => ({ ok: true, value: { acknowledged: true, epoch, revision } }),
      commitGuiProjection: async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        generation += 1
        saved = {
          ...saved, revision: saved.revision + 1, activeIdeaId: projection.activeIdeaId, ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(projection.ideas.map((idea) => [
            idea.id, projection.boardReplacements[idea.id] ?? saved.boards[idea.id]!,
          ])),
        }
        return { ok: true, value: { generation, revision: saved.revision, durable: true, dirty: false } }
      },
      flush: async () => ({ ok: true, value: { generation, revision: saved.revision } }),
    } as unknown as InstalledProfileBridge
    configureGraphPersistence({ kind: 'packaged-profile', persistence: createProfileRendererPersistence(bridge) })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({ settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'synthetic/model' } }))

    for (const text of ['Whole answer', 'Newer answer']) {
      await runCard(ask.id, { stream: async (_prompt, options) => { options.onChunk(text); return text } })
    }
    const before = useGraph.getState().outputs[0]!
    useGraph.getState().chooseVersion(before.id, before.versions[0]!.id)
    let breakOff!: () => void
    let started!: () => void
    const streaming = new Promise<void>((resolve) => { started = resolve })
    const pending = runCard(ask.id, { stream: async (_prompt, options) => {
      options.onChunk('Half an ')
      await new Promise<void>((resolve) => { breakOff = resolve; started() })
      options.onChunk('answer')
      throw keepsText ? new InterruptedAnswerError('answer-cut-off', 'Half an answer') : new AiError(reason)
    } })
    await streaming
    await useGraph.getState().loadIdea(away.id)
    breakOff()
    expect(await pending).toMatchObject({ ok: false, reason: 'failed', message })
    await useGraph.getState().flushBackgroundIdeaWrites(IDEA.id)

    const output = saved.boards[IDEA.id]!.outputs[0]!
    expect(output.versions).toMatchObject([
      { text: 'Whole answer' },
      { text: 'Newer answer' },
      ...(keepsText ? [{ text: 'Half an answer', provisional: true, provisionalReason: 'failed' }] : []),
    ])
    expect(output.chosenVersionId).toBe(output.versions[0]!.id)
    expect(saved.boards[IDEA.id]!.runs.map((run) => run.status)).toEqual(['done', 'done', 'failed'])
  })

  it('preserves exact append-only Intent prefix under real mergeGuiProfileProjection across concurrent edits, checkpoints, and competing follow-up turns', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-prefix-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-prefix-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-prefix-b'
    const ask2Id = 'ask-prefix-b-2'
    const noteId = 'note-prefix-b'
    const res1Id = 'res-prefix-1'
    const res2Id = 'res-prefix-2'
    const ver1Id = 'ver-prefix-1'
    const ver2Id = 'ver-prefix-2'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: noteId, kind: 'note' as const, title: 'Initial Title', position: { x: 0, y: 0 }, blocks: [{ id: 'npb', text: 'Initial Body' }] },
            { id: askId, kind: 'askAi' as const, position: { x: 260, y: 0 }, blocks: [{ id: 'apb', text: 'Ask B' }] },
            { id: ask2Id, kind: 'askAi' as const, position: { x: 260, y: 260 }, blocks: [{ id: 'apb2', text: 'Ask B 2' }] },
            { id: res1Id, kind: 'result' as const, position: { x: 520, y: 0 }, blocks: [] },
            { id: res2Id, kind: 'result' as const, position: { x: 520, y: 260 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-pb-1', from: { cardId: askId }, to: { cardId: res1Id }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
            { id: 'conn-pb-2', from: { cardId: askId }, to: { cardId: res2Id }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [
            {
              id: 'out-pb-1',
              resultCardId: res1Id,
              chosenVersionId: ver1Id,
              versions: [{ id: ver1Id, number: 1, text: 'Answer 1', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-pb-1' }],
            },
            {
              id: 'out-pb-2',
              resultCardId: res2Id,
              chosenVersionId: ver2Id,
              versions: [{ id: ver2Id, number: 1, text: 'Answer 2', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-pb-2' }],
            },
          ],
          runs: [
            {
              id: 'run-pb-1',
              kind: 'ask' as const,
              startedAt: '2026-07-19T00:00:00.000Z',
              finishedAt: '2026-07-19T00:00:01.000Z',
              askAiCardId: askId,
              model: 'synthetic/model',
              usedCardIds: [askId],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Ask 1',
              status: 'done' as const,
              producedVersionId: ver1Id,
            },
            {
              id: 'run-pb-2',
              kind: 'ask' as const,
              startedAt: '2026-07-19T00:00:00.000Z',
              finishedAt: '2026-07-19T00:00:01.000Z',
              askAiCardId: askId,
              model: 'synthetic/model',
              usedCardIds: [askId],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Ask 2',
              status: 'done' as const,
              producedVersionId: ver2Id,
            },
          ],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-prefix-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'npa', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let commitHook: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => Promise<void> | void) | null = null
    let nativeGeneration = 0
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (commitHook) await commitHook(projection)
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-prefix-${nativeGeneration}`,
          idempotencyKey: `idem-prefix-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: currentSnapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'synthetic/model' },
    }))

    const target = new EventTarget()
    const unregisterCheckpoint = registerProfileRendererCheckpointHandler(
      target,
      profileRendererCheckpointPersistence(),
      () => captureCurrentProfileRendererCommitState(),
    )
    const requestCheckpoint = (token: string) => new Promise<ProfileRendererCheckpointAck>((resolve) => {
      const onAck: EventListener = (event) => {
        const detail = (event as CustomEvent<ProfileRendererCheckpointAck>).detail
        if (detail.token !== token) return
        target.removeEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, onAck)
        resolve(detail)
      }
      target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, onAck)
      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, { detail: { token } }))
    })

    try {
      const begunA = useGraph.getState().beginRun(askId, {
        text: 'Prefix test A',
        model: 'synthetic/model',
        usedCardIds: [askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await useGraph.getState().recordCardResearchJob(askId, 'job-prefix-a', boardBIdea.id)

      let pausedA = false
      let enteredA!: () => void
      let releaseA!: () => void
      const waitPausedA = new Promise<void>((resolve) => { enteredA = resolve })
      commitHook = async (projection) => {
        if (!pausedA && projection.boardReplacements[boardBIdea.id]?.runs.some((r) => r.id === begunA.runId && r.status === 'done')) {
          pausedA = true
          enteredA()
          await new Promise<void>((resolve) => { releaseA = resolve })
        }
      }

      const settleAPromise = useGraph.getState().finishRun(begunA.runId, boardBIdea.id, {
        finalText: 'Settled report A',
        clearResearchJob: { cardId: askId, expectedJobId: 'job-prefix-a' },
      })
      await waitPausedA

      useGraph.getState().setCardTitle(noteId, 'Edited Title During Settlement')
      useGraph.getState().setCardText(noteId, 'Edited Body During Settlement')
      useGraph.getState().recordCardContentEdited(noteId, 'body')
      const concurrentJobAck = useGraph.getState().recordCardResearchJob(ask2Id, 'job-concurrent-ask2', boardBIdea.id)
      const ckptA = requestCheckpoint('ckpt-prefix-a')

      releaseA()
      const [, , ackA] = await Promise.all([settleAPromise, concurrentJobAck, ckptA])
      commitHook = null
      expect(ackA.ok).toBe(true)
      expect(useGraph.getState().profileStartupState).toBe('ready')

      const savedA = currentSnapshot.boards[boardBIdea.id]!
      expect(savedA.runs.find((r) => r.id === begunA.runId)?.status).toBe('done')
      expect(researchJobOf(savedA.cards.find((c) => c.id === askId))).toBeNull()
      expect(researchJobOf(savedA.cards.find((c) => c.id === ask2Id))?.id).toBe('job-concurrent-ask2')
      expect(savedA.cards.find((c) => c.id === noteId)?.title).toBe('Edited Title During Settlement')
      expect(savedA.cards.find((c) => c.id === noteId)?.blocks[0]?.text).toBe('Edited Body During Settlement')
      expect(useGraph.getState().runs.find((r) => r.id === begunA.runId)?.status).toBe('done')
      expect(useGraph.getState().cards.find((c) => c.id === noteId)?.title).toBe('Edited Title During Settlement')
      expect(useGraph.getState().intentLog.map((e) => e.id)).toEqual((savedA.intentLog ?? []).map((e) => e.id))
      const seqsA = (savedA.intentLog ?? []).map((e) => e.seq)
      expect(seqsA.length).toBeGreaterThanOrEqual(3)
      for (let i = 1; i < seqsA.length; i += 1) {
        expect(seqsA[i]).toBeGreaterThan(seqsA[i - 1]!)
      }

      let pausedB = false
      let enteredB!: () => void
      let releaseB!: () => void
      const waitPausedB = new Promise<void>((resolve) => { enteredB = resolve })
      commitHook = async (projection) => {
        const msgs1 = projection.boardReplacements[boardBIdea.id]?.outputs
          .flatMap((o) => o.versions)
          .find((v) => v.id === ver1Id)?.followUpThread?.messages ?? []
        if (!pausedB && msgs1.some((m) => m.id === 'fu-u1')) {
          pausedB = true
          enteredB()
          await new Promise<void>((resolve) => { releaseB = resolve })
        }
      }

      const turn1Promise = useGraph.getState().beginFollowUpTurn(
        ver1Id,
        { id: 'fu-u1', role: 'user', text: 'Turn 1 Q', createdAt: '2026-07-19T00:01:00.000Z', status: 'complete' },
        { id: 'fu-a1', role: 'assistant', text: '', createdAt: '2026-07-19T00:01:00.000Z', status: 'streaming' },
      )
      await waitPausedB

      useGraph.getState().setCardTitle(noteId, 'Edited Title During Turn 1')
      useGraph.getState().recordCardContentEdited(noteId, 'title')
      const turn2Promise = useGraph.getState().beginFollowUpTurn(
        ver2Id,
        { id: 'fu-u2', role: 'user', text: 'Turn 2 Q', createdAt: '2026-07-19T00:01:01.000Z', status: 'complete' },
        { id: 'fu-a2', role: 'assistant', text: '', createdAt: '2026-07-19T00:01:01.000Z', status: 'streaming' },
      )
      const ckptB = requestCheckpoint('ckpt-prefix-b')

      releaseB()
      const [, , ackB] = await Promise.all([turn1Promise, turn2Promise, ckptB])
      commitHook = null
      expect(ackB.ok).toBe(true)
      expect(useGraph.getState().profileStartupState).toBe('ready')

      const savedB = currentSnapshot.boards[boardBIdea.id]!
      const savedV1Msgs = savedB.outputs.flatMap((o) => o.versions).find((v) => v.id === ver1Id)?.followUpThread?.messages ?? []
      const savedV2Msgs = savedB.outputs.flatMap((o) => o.versions).find((v) => v.id === ver2Id)?.followUpThread?.messages ?? []
      expect(savedV1Msgs.map((m) => m.id)).toEqual(['fu-u1', 'fu-a1'])
      expect(savedV2Msgs.map((m) => m.id)).toEqual(['fu-u2', 'fu-a2'])
      expect(savedB.cards.find((c) => c.id === noteId)?.title).toBe('Edited Title During Turn 1')
      expect(useGraph.getState().intentLog.map((e) => e.id)).toEqual((savedB.intentLog ?? []).map((e) => e.id))
      const seqsB = (savedB.intentLog ?? []).map((e) => e.seq)
      for (let i = 1; i < seqsB.length; i += 1) {
        expect(seqsB[i]).toBeGreaterThan(seqsB[i - 1]!)
      }

      await useGraph.getState().stopFollowUpMessageDurably(ver1Id, 'fu-a1', boardBIdea.id)
      const savedAfterStop = currentSnapshot.boards[boardBIdea.id]!
      const stoppedA1 = savedAfterStop.outputs.flatMap((o) => o.versions).find((v) => v.id === ver1Id)?.followUpThread?.messages.find((m) => m.id === 'fu-a1')
      expect(stoppedA1?.status).toBe('stopped')
      await expect(
        useGraph.getState().stopFollowUpMessageDurably(ver1Id, 'fu-a1', 'idea-deleted-missing'),
      ).rejects.toThrow(/no longer available|could not be persisted/i)

      const begunC = useGraph.getState().beginRun(askId, {
        text: 'Handoff note edit preservation test',
        model: 'synthetic/model',
        usedCardIds: [askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      let pausedC = false
      let enteredC!: () => void
      let releaseC!: () => void
      const waitPausedC = new Promise<void>((resolve) => { enteredC = resolve })
      commitHook = async (projection) => {
        if (!pausedC && projection.boardReplacements[boardBIdea.id]?.runs.some((r) => r.id === begunC.runId && r.status === 'done')) {
          pausedC = true
          enteredC()
          await new Promise<void>((resolve) => { releaseC = resolve })
        }
      }
      const settleCPromise = useGraph.getState().finishRun(begunC.runId, boardBIdea.id, {
        finalText: 'Settled report before loadIdea',
      })
      await waitPausedC
      useGraph.getState().setCardTitle(noteId, 'Note Title Preserved Across Handoff')
      useGraph.getState().setCardText(noteId, 'Note Body Preserved Across Handoff')
      const loadAPromise = useGraph.getState().loadIdea(boardAIdea.id)
      releaseC()
      await Promise.all([settleCPromise, loadAPromise])
      commitHook = null
      expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
      const savedBAfterHandoff = currentSnapshot.boards[boardBIdea.id]!
      expect(savedBAfterHandoff.runs.find((r) => r.id === begunC.runId)?.status).toBe('done')
      expect(savedBAfterHandoff.cards.find((c) => c.id === noteId)?.title).toBe('Note Title Preserved Across Handoff')
      expect(savedBAfterHandoff.cards.find((c) => c.id === noteId)?.blocks[0]?.text).toBe('Note Body Preserved Across Handoff')
    } finally {
      unregisterCheckpoint()
    }
  })

  it('flushes buffered background chunks before checkpoints and loadIdea so chunks never drop or reorder across handoff', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-bgord-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-bgord-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-bgord-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [{ id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'abgo', text: 'Ask B' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-bgo-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nbga', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      createOrdinaryIdea: unavailable,
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const target = new EventTarget()
    const unregisterCheckpoint = registerProfileRendererCheckpointHandler(
      target,
      profileRendererCheckpointPersistence(),
      () => captureCurrentProfileRendererCommitState(),
    )
    const requestCheckpoint = (token: string) => new Promise<ProfileRendererCheckpointAck>((resolve) => {
      const onAck: EventListener = (event) => {
        const detail = (event as CustomEvent<ProfileRendererCheckpointAck>).detail
        if (detail.token !== token) return
        target.removeEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, onAck)
        resolve(detail)
      }
      target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, onAck)
      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, { detail: { token } }))
    })

    try {
      const begun1 = useGraph.getState().beginRun(askId, {
        text: 'Checkpoint chunk test',
        model: 'synthetic/model',
        usedCardIds: [askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await useGraph.getState().loadIdea(boardAIdea.id)
      useGraph.getState().appendVersionText(begun1.versionId, 'first', boardBIdea.id)
      const ack = await requestCheckpoint('ckpt-bg-chunk')
      expect(ack.ok).toBe(true)
      const savedAfterCkpt = currentSnapshot.boards[boardBIdea.id]!.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === begun1.versionId)
      expect(savedAfterCkpt?.text).toBe('first')

      await useGraph.getState().loadIdea(boardBIdea.id)
      const begun2 = useGraph.getState().beginRun(askId, {
        text: 'Reload order test',
        model: 'synthetic/model',
        usedCardIds: [askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await useGraph.getState().loadIdea(boardAIdea.id)
      useGraph.getState().appendVersionText(begun2.versionId, 'first', boardBIdea.id)
      await useGraph.getState().loadIdea(boardBIdea.id)
      useGraph.getState().appendVersionText(begun2.versionId, 'second', boardBIdea.id)
      const liveImmediate = useGraph.getState().outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === begun2.versionId)
      expect(liveImmediate?.text).toBe('firstsecond')
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
      const liveAfterTimer = useGraph.getState().outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === begun2.versionId)
      expect(liveAfterTimer?.text).toBe('firstsecond')
    } finally {
      unregisterCheckpoint()
    }
  })

  it('deduplicates settlement toolSteps by toolStepKey across reordered properties and keeps richer titles', async () => {
    resetGraphPersistenceForTests()
    useGraph.setState({
      hydrated: false,
      profileStartupState: 'idle',
      currentIdeaId: null,
      cards: [{ id: 'ask-dedup', kind: 'askAi', agentic: true, position: { x: 0, y: 0 }, blocks: [{ id: 'ad', text: 'Ask' }] }],
      connections: [],
      outputs: [],
      runs: [],
      intentLog: [],
    })
    const begun = useGraph.getState().beginRun('ask-dedup', {
      text: 'Dedup test',
      model: 'synthetic/model',
      usedCardIds: ['ask-dedup'],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    useGraph.getState().recordRunToolStep(begun.runId, { detail: 'https://example.com/a', kind: 'fetch' })
    await useGraph.getState().finishRun(begun.runId, null, {
      finalText: 'Done',
      appendToolSteps: [
        { kind: 'fetch', detail: 'https://example.com/a', title: 'Example Full Report Title' },
        { detail: 'https://example.com/a', kind: 'fetch', title: 'Short' },
        { kind: 'search', detail: 'unique query' },
      ],
    })
    const settled = useGraph.getState().runs.find((r) => r.id === begun.runId)
    expect(settled?.toolSteps).toEqual([
      { kind: 'fetch', detail: 'https://example.com/a', title: 'Example Full Report Title' },
      { kind: 'search', detail: 'unique query' },
    ])
  })

  it('serializes checkpoint capture and flush with concurrent follow-up and paid settlement under real mergeGuiProfileProjection', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-ckpt-race-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const askId = 'ask-ckpt-race'
    const resId = 'res-ckpt-race'
    const verId = 'ver-ckpt-race'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'acrb', text: 'Ask B' }] },
            { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-cr', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-cr',
            resultCardId: resId,
            chosenVersionId: verId,
            versions: [{ id: verId, number: 1, text: 'Base result', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-cr-base' }],
          }],
          runs: [{
            id: 'run-cr-base',
            kind: 'ask' as const,
            startedAt: '2026-07-19T00:00:00.000Z',
            finishedAt: '2026-07-19T00:00:01.000Z',
            askAiCardId: askId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask B',
            status: 'done' as const,
            producedVersionId: verId,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    const prefixErrors: unknown[] = []
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        nativeGeneration += 1
        try {
          const merged = mergeGuiProfileSnapshot(currentSnapshot, {
            generation: nativeGeneration,
            expectedRevision: currentSnapshot.revision,
            clientTxnId: `txn-cr-${nativeGeneration}`,
            idempotencyKey: `idem-cr-${nativeGeneration}`,
            committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
            context: {
              trustedActorId: 'actor-trusted-owner',
              ordinaryNewIdeas: [],
            },
            projection: {
              ...projection,
              profileId: currentSnapshot.profileId,
              profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
            },
          }, deps)
          currentSnapshot = merged.snapshot
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
          }
        } catch (error) {
          prefixErrors.push(error)
          throw error
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'openai/gpt-4o-mini' },
    }))

    let prepareEntered!: () => void
    let releasePrepare!: () => void
    const waitPrepare = new Promise<void>((resolve) => { prepareEntered = resolve })
    const target = new EventTarget()
    const unregisterCheckpoint = registerProfileRendererCheckpointHandler(
      target,
      profileRendererCheckpointPersistence(),
      () => captureCurrentProfileRendererCommitState(),
      {
        prepareForCheckpoint: async () => {
          prepareEntered()
          await new Promise<void>((resolve) => { releasePrepare = resolve })
          await Promise.resolve()
          await Promise.resolve()
        },
      },
    )
    const requestCheckpoint = (token: string) => new Promise<ProfileRendererCheckpointAck>((resolve) => {
      const onAck: EventListener = (event) => {
        const detail = (event as CustomEvent<ProfileRendererCheckpointAck>).detail
        if (detail.token !== token) return
        target.removeEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, onAck)
        resolve(detail)
      }
      target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, onAck)
      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, { detail: { token } }))
    })

    try {
      const begun = useGraph.getState().beginRun(askId, {
        text: 'Paid settlement during checkpoint',
        model: 'openai/gpt-4o-mini',
        usedCardIds: [askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await useGraph.getState().recordCardResearchJob(askId, 'job-ckpt-race', boardBIdea.id)

      const ckptPromise = requestCheckpoint('ckpt-interleave')
      await waitPrepare
      const settlePromise = useGraph.getState().finishRun(begun.runId, boardBIdea.id, {
        finalText: 'Settled report under checkpoint race',
        clearResearchJob: { cardId: askId, expectedJobId: 'job-ckpt-race' },
      })
      const fuPromise = runFollowUp(verId, 'Follow up during checkpoint', {
        stream: async (_instruction, opts) => {
          opts.onChunk('Follow-up answer')
          return 'Follow-up answer'
        },
      })
      releasePrepare()

      const [ack, , fuOutcome] = await Promise.all([ckptPromise, settlePromise, fuPromise])
      expect(prefixErrors).toEqual([])
      expect(ack.ok).toBe(true)
      expect(fuOutcome).toMatchObject({ ok: true, status: 'done' })
      expect(useGraph.getState().profileStartupState).toBe('ready')
      const savedBoard = currentSnapshot.boards[boardBIdea.id]!
      expect(savedBoard.runs.find((r) => r.id === begun.runId)?.status).toBe('done')
      expect(researchJobOf(savedBoard.cards.find((c) => c.id === askId))).toBeNull()
    } finally {
      unregisterCheckpoint()
    }
  })

  it('delivers already-dispatched paid Research settlement durably onto Board B across pending loadIdea(A) and createIdea(C)', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const makeBoardReplacementSettlementCase = () => {
      const boardBIdea: IdeaSummary = {
        id: 'idea-pend-b',
        name: 'Board B',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
        lastOpenedAt: '2026-07-19T00:00:00.000Z',
      }
      const boardAIdea: IdeaSummary = {
        id: 'idea-pend-a',
        name: 'Board A',
        createdAt: '2026-07-18T00:00:00.000Z',
        updatedAt: '2026-07-18T00:00:00.000Z',
        lastOpenedAt: '2026-07-18T00:00:00.000Z',
      }
      const ask1Id = 'ask-pend-1'
      const ask2Id = 'ask-pend-2'
      let currentSnapshot: typeof base = {
        ...base,
        activeIdeaId: boardBIdea.id,
        ideas: [boardBIdea, boardAIdea],
        boards: {
          [boardBIdea.id]: {
            version: 1 as const,
            cards: [
              { id: ask1Id, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'ap1', text: 'Ask 1' }] },
              {
                id: ask2Id,
                kind: 'askAi' as const,
                agentic: true,
                position: { x: 0, y: 260 },
                blocks: [{ id: 'ap2', text: 'Paid Research 2' }],
                meta: { reach: 'research' },
              },
            ],
            connections: [],
            outputs: [],
            runs: [],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
          [boardAIdea.id]: {
            version: 1 as const,
            cards: [{ id: 'note-pend-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'npa', text: 'Board A' }] }],
            connections: [],
            outputs: [],
            runs: [],
            intentLog: [],
            updatedAt: '2026-07-18T00:00:00.000Z',
          },
        },
        modInstances: [],
      }
      const deps: ProfileGuiProjectionDependencies = {
        projectAsset() { throw new Error('not used') },
        materializeUserModTemplate() { throw new Error('not used') },
        materializeNewModInstance() { throw new Error('not used') },
      }
      let commitHook: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => Promise<void> | void) | null = null
      let nativeGeneration = 0
      const pendingOrdinaryAuthorizations: Array<{
        authorizationId: string
        profileId: string
        baseRevision: number
        ideaId: string
        boardId: string
        createdAt: string
        expiresAt: string
      }> = []
      const unavailable = vi.fn(async () => { throw new Error('not used') })
      const bridge = {
        runtimeProbe: unavailable,
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'actor-trusted-owner',
            snapshot: currentSnapshot,
            acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        createOrdinaryIdea: vi.fn(async (ideaId: string) => {
          const createdAt = new Date(Date.now() + (nativeGeneration + 1) * 1000).toISOString()
          pendingOrdinaryAuthorizations.push({
            authorizationId: `auth-${ideaId}`,
            profileId: currentSnapshot.profileId,
            baseRevision: currentSnapshot.revision,
            ideaId,
            boardId: `board:${ideaId}`,
            createdAt,
            expiresAt: new Date(Date.parse(createdAt) + 60_000).toISOString(),
          })
          return {
            ok: true as const,
            value: { ideaId, authorized: true as const, createdAt },
          }
        }),
        commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
          if (commitHook) await commitHook(projection)
          nativeGeneration += 1
          const committedAt = new Date(Date.now() + nativeGeneration * 1000).toISOString()
          const matchingAuthorizations = pendingOrdinaryAuthorizations.filter(
            (auth) => auth.baseRevision === currentSnapshot.revision,
          )
          const merged = mergeGuiProfileSnapshot(currentSnapshot, {
            generation: nativeGeneration,
            expectedRevision: currentSnapshot.revision,
            clientTxnId: `txn-pend-${nativeGeneration}`,
            idempotencyKey: `idem-pend-${nativeGeneration}`,
            committedAt,
            context: {
              trustedActorId: 'actor-trusted-owner',
              ordinaryNewIdeas: matchingAuthorizations,
            },
            projection: {
              ...projection,
              profileId: currentSnapshot.profileId,
              profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
            },
          }, deps)
          if (matchingAuthorizations.length > 0) {
            const consumedIds = new Set(matchingAuthorizations.map((a) => a.ideaId))
            for (let i = pendingOrdinaryAuthorizations.length - 1; i >= 0; i -= 1) {
              if (consumedIds.has(pendingOrdinaryAuthorizations[i]!.ideaId)) {
                pendingOrdinaryAuthorizations.splice(i, 1)
              }
            }
          }
          currentSnapshot = merged.snapshot
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => ({
          ok: true as const,
          value: { generation: nativeGeneration, revision: currentSnapshot.revision },
        })),
        confirmRevision: unavailable,
        status: unavailable,
        capabilities: unavailable,
        query: unavailable,
        exportPortable: unavailable,
        duplicateIdea: unavailable,
        importIdeaClosure: unavailable,
        inspectRecovery: unavailable,
        restoreRecovery: unavailable,
      } as unknown as InstalledProfileBridge
      return {
        boardBIdea,
        boardAIdea,
        ask1Id,
        ask2Id,
        bridge,
        getSnapshot: () => currentSnapshot,
        setCommitHook: (fn: typeof commitHook) => { commitHook = fn },
      }
    }

    for (const replacementKind of ['loadIdea', 'createIdea'] as const) {
      resetGraphPersistenceForTests()
      const c = makeBoardReplacementSettlementCase()
      const persistence = createProfileRendererPersistence(c.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()
      useGraph.setState((state) => ({
        settings: {
          ...state.settings,
          apiKey: 'sk-synthetic',
          linkupKey: 'lk-synthetic',
          model: 'openai/gpt-4o-mini',
        },
        linkupKeyPresent: true,
      }))
      useGraph.getState().setCardReach(c.ask2Id, 'research')

      const begun1 = useGraph.getState().beginRun(c.ask1Id, {
        text: 'Run 1 on B',
        model: 'openai/gpt-4o-mini',
        usedCardIds: [c.ask1Id],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      const paidJobId = `job-paid-2-${replacementKind}`
      const reportText = `Paid Research report 2 (${replacementKind})`
      let researchDispatched!: () => void
      let releaseResearchReport!: () => void
      const waitResearchDispatched = new Promise<void>((resolve) => { researchDispatched = resolve })
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('/api/v1/models')) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.endsWith('/v1/research') && (init?.method ?? 'GET').toUpperCase() === 'POST') {
          return new Response(JSON.stringify({ id: paidJobId }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.endsWith(`/v1/research/${paidJobId}`)) {
          researchDispatched()
          await new Promise<void>((resolve) => { releaseResearchReport = resolve })
          return new Response(
            JSON.stringify({
              status: 'completed',
              output: { answer: reportText, sources: [] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        throw new Error(`Unexpected fetch URL in paid Research test: ${url}`)
      })
      let run2Outcome: Awaited<ReturnType<typeof runCard>>
      try {
        const run2Promise = runCard(c.ask2Id, {
          stream: async (_prompt, options) => {
            const researchTool = options.eidoTools?.tools.find((t) => t.declaration.function.name === 'research')
            if (!researchTool) throw new Error('Expected Linkup research tool on Research Ask AI card')
            const toolOutcome = await researchTool.execute(
              { query: 'Paid Research 2', mode: 'research' },
              options.signal,
            )
            if (toolOutcome.failed) throw new Error(toolOutcome.resultText)
            options.onChunk(reportText)
            return reportText
          },
        })
        await waitResearchDispatched
        expect(researchJobOf(useGraph.getState().cards.find((card) => card.id === c.ask2Id))?.id).toBe(paidJobId)
        expect(researchJobOf(c.getSnapshot().boards[c.boardBIdea.id]!.cards.find((card) => card.id === c.ask2Id))?.id).toBe(paidJobId)

        let paused1 = false
        let entered1!: () => void
        let release1!: () => void
        const waitPaused1 = new Promise<void>((resolve) => { entered1 = resolve })
        c.setCommitHook(async (projection) => {
          if (!paused1 && projection.boardReplacements[c.boardBIdea.id]?.runs.some((r) => r.id === begun1.runId && r.status === 'done')) {
            paused1 = true
            entered1()
            await new Promise<void>((resolve) => { release1 = resolve })
          }
        })
        const settle1Promise = useGraph.getState().finishRun(begun1.runId, c.boardBIdea.id, {
          finalText: 'Settled report 1',
        })
        await waitPaused1

        const replacePromise = replacementKind === 'loadIdea'
          ? useGraph.getState().loadIdea(c.boardAIdea.id)
          : useGraph.getState().createIdea('Board C')

        releaseResearchReport()
        await Promise.resolve()
        await Promise.resolve()

        release1()
        ;[, , run2Outcome] = await Promise.all([settle1Promise, replacePromise, run2Promise])
        c.setCommitHook(null)
      } finally {
        fetchSpy.mockRestore()
      }

      expect(run2Outcome).toMatchObject({ ok: true, status: 'done' })
      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().currentIdeaId).not.toBe(c.boardBIdea.id)

      const savedBoardB = c.getSnapshot().boards[c.boardBIdea.id]!
      const run1Saved = savedBoardB.runs.find((r) => r.id === begun1.runId)
      const run2Saved = savedBoardB.runs.find((r) => r.askAiCardId === c.ask2Id)
      expect(run1Saved?.status).toBe('done')
      expect(run2Saved?.status).toBe('done')
      expect(savedBoardB.intentLog?.some((e) => e.type === 'run.failed' && e.runId === run2Saved?.id)).toBe(false)
      expect(researchJobOf(savedBoardB.cards.find((card) => card.id === c.ask2Id))).toBeNull()
      const version2Saved = savedBoardB.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === run2Saved?.producedVersionId)
      expect(version2Saved?.text).toBe(reportText)
    }
  })

  it('terminalizes follow-up to stopped before releasing loadIdea(A) when switching Boards during follow-up admission', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-fuadm-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-fuadm-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-fuadm-b'
    const resId = 'res-fuadm-b'
    const verId = 'ver-fuadm-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'afab', text: 'Ask B' }] },
            { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-fuadm', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-fuadm',
            resultCardId: resId,
            chosenVersionId: verId,
            versions: [{ id: verId, number: 1, text: 'Base answer B', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-fuadm' }],
          }],
          runs: [{
            id: 'run-fuadm',
            kind: 'ask' as const,
            startedAt: '2026-07-19T00:00:00.000Z',
            finishedAt: '2026-07-19T00:00:01.000Z',
            askAiCardId: askId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask B',
            status: 'done' as const,
            producedVersionId: verId,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-fuadm-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nfaa', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let commitHook: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => Promise<void> | void) | null = null
    let nativeGeneration = 0
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (commitHook) await commitHook(projection)
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-fuadm-${nativeGeneration}`,
          idempotencyKey: `idem-fuadm-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: 'sk-synthetic', model: 'openai/gpt-4o-mini' },
    }))

    let paused = false
    let entered!: () => void
    let release!: () => void
    const waitPaused = new Promise<void>((resolve) => { entered = resolve })
    commitHook = async (projection) => {
      const msgs = projection.boardReplacements[boardBIdea.id]?.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === verId)?.followUpThread?.messages ?? []
      if (!paused && msgs.some((m) => m.role === 'assistant' && m.status === 'streaming')) {
        paused = true
        entered()
        await new Promise<void>((resolve) => { release = resolve })
      }
    }

    const providerStream = vi.fn(async () => 'Must never call provider')
    const fuPromise = runFollowUp(verId, 'Switch away during admission', { stream: providerStream })
    await waitPaused

    const loadAPromise = useGraph.getState().loadIdea(boardAIdea.id)
    release()

    const [fuOutcome] = await Promise.all([fuPromise, loadAPromise])
    commitHook = null

    expect(fuOutcome).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(providerStream).not.toHaveBeenCalled()
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)

    const savedBMessages = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages ?? []
    const assistant = savedBMessages.find((m) => m.role === 'assistant')
    expect(assistant?.status).toBe('stopped')
    expect(savedBMessages.some((m) => m.status === 'streaming')).toBe(false)

    await useGraph.getState().loadIdea(boardBIdea.id)
    const reloadedAssistant = useGraph.getState().outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages.find((m) => m.role === 'assistant')
    expect(reloadedAssistant?.status).toBe('stopped')

    await useGraph.getState().beginFollowUpTurn(
      verId,
      { id: 'fu-u2-direct', role: 'user', text: 'Direct stop Q', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
      { id: 'fu-a2-direct', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
    )
    const begunHold = useGraph.getState().beginRun(askId, {
      text: 'Hold queue for pending loadIdea',
      model: 'openai/gpt-4o-mini',
      usedCardIds: [askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    let holdPaused = false
    let holdEntered!: () => void
    let releaseHold!: () => void
    const waitHold = new Promise<void>((resolve) => { holdEntered = resolve })
    commitHook = async (projection) => {
      if (!holdPaused && projection.boardReplacements[boardBIdea.id]?.runs.some((r) => r.id === begunHold.runId && r.status === 'done')) {
        holdPaused = true
        holdEntered()
        await new Promise<void>((resolve) => { releaseHold = resolve })
      }
    }
    const holdSettlePromise = useGraph.getState().finishRun(begunHold.runId, boardBIdea.id, {
      finalText: 'Hold settled',
    })
    await waitHold
    const pendingLoadAPromise = useGraph.getState().loadIdea(boardAIdea.id)
    const directStopPromise = useGraph.getState().stopFollowUpMessageDurably(verId, 'fu-a2-direct', boardBIdea.id)
    releaseHold()
    await Promise.all([holdSettlePromise, pendingLoadAPromise, directStopPromise])
    commitHook = null
    expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
    expect(useGraph.getState().profileStartupState).toBe('ready')
    const savedA2 = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages.find((m) => m.id === 'fu-a2-direct')
    expect(savedA2?.status).toBe('stopped')
  })

  it('preserves buffered chunks across rapid B->A->B->A replacement when live appendVersionText arrives during closed admission', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-rapid-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-rapid-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-rapid-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [{ id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'arb', text: 'Ask B' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-rapid-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nra', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    let pauseLoadToA = false
    let loadToAEntered!: () => void
    let releaseLoadToA!: () => void
    let nativeGeneration = 0
    let nativeRevision = currentSnapshot.revision
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseLoadToA && projection.activeIdeaId === boardAIdea.id) {
          pauseLoadToA = false
          loadToAEntered()
          await new Promise<void>((resolve) => { releaseLoadToA = resolve })
        }
        nativeGeneration += 1
        nativeRevision += 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nativeRevision,
          activeIdeaId: projection.activeIdeaId,
          ideas: [...structuredClone(projection.ideas)],
          boards: Object.fromEntries(
            projection.ideas.map((idea) => [
              idea.id,
              projection.boardReplacements[idea.id] ?? currentSnapshot.boards[idea.id]!,
            ]),
          ),
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: nativeRevision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: nativeRevision },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const begun = useGraph.getState().beginRun(askId, {
      text: 'Rapid switch chunk test',
      model: 'synthetic/model',
      usedCardIds: [askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })

    await useGraph.getState().loadIdea(boardAIdea.id)
    useGraph.getState().appendVersionText(begun.versionId, 'first-', boardBIdea.id)
    await useGraph.getState().loadIdea(boardBIdea.id)

    const waitLoadToAPaused = new Promise<void>((resolve) => { loadToAEntered = resolve })
    pauseLoadToA = true
    const secondLoadAPromise = useGraph.getState().loadIdea(boardAIdea.id)
    await waitLoadToAPaused

    useGraph.getState().appendVersionText(begun.versionId, 'second-', boardBIdea.id)
    useGraph.getState().appendVersionText(begun.versionId, 'third', boardBIdea.id)

    releaseLoadToA()
    await secondLoadAPromise
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)

    const savedVersion = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === begun.versionId)
    expect(savedVersion?.text).toBe('first-second-third')
  })

  it('reconciles committed candidate Intent prefix and prevents follow-up streaming orphan when bridge.flush fails after commitGuiProjection', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-flushfail-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-flushfail-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-flushfail-b'
    const resId = 'res-flushfail-b'
    const verId = 'ver-flushfail-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            {
              id: askId,
              kind: 'askAi' as const,
              agentic: true,
              position: { x: 0, y: 0 },
              blocks: [{ id: 'afb', text: 'Research question' }],
              meta: {
                researchJob: {
                  id: 'job-paid',
                  question: 'Research question',
                  startedAt: '2026-07-19T00:00:00.000Z',
                },
              },
            },
            { id: resId, kind: 'result' as const, position: { x: 300, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-flushfail', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-flushfail-b',
            resultCardId: resId,
            chosenVersionId: verId,
            versions: [{
              id: verId,
              number: 1,
              text: 'Initial result',
              createdAt: '2026-07-19T00:00:00.000Z',
              fromRunId: 'run-flushfail-init',
            }],
          }],
          runs: [{
            id: 'run-flushfail-init',
            kind: 'ask' as const,
            startedAt: '2026-07-19T00:00:00.000Z',
            finishedAt: '2026-07-19T00:00:01.000Z',
            askAiCardId: askId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Research question',
            status: 'done' as const,
            producedVersionId: verId,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-flushfail-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nffa', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let failNextFlushOnce = false
    let flushHook: (() => Promise<void> | void) | null = null
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-flushfail-${nativeGeneration}`,
          idempotencyKey: `idem-flushfail-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => {
        if (flushHook) await flushHook()
        if (failNextFlushOnce) {
          failNextFlushOnce = false
          return profileServiceFailure('internal')
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: currentSnapshot.revision },
        }
      }),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const begun = useGraph.getState().beginRun(askId, {
      text: 'Research question',
      model: 'openai/gpt-4o-mini',
      usedCardIds: [askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await persistence.flush()

    failNextFlushOnce = true
    await expect(
      useGraph.getState().finishRun(begun.runId, boardBIdea.id, {
        finalText: 'Final paid report',
        clearResearchJob: { cardId: askId, expectedJobId: 'job-paid' },
      }),
    ).rejects.toThrow(/flush/i)

    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().runs.find((r) => r.id === begun.runId)?.status).toBe('done')
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === askId))).toBeNull()
    expect(useGraph.getState().intentLog.map((e) => e.id)).toEqual(
      (currentSnapshot.boards[boardBIdea.id]!.intentLog ?? []).map((e) => e.id),
    )

    const postFlushCardId = useGraph.getState().addCard('note', { x: 40, y: 40 })
    await persistence.flush()
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    expect(currentSnapshot.boards[boardBIdea.id]!.cards.some((c) => c.id === postFlushCardId)).toBe(true)

    let flushEntered!: () => void
    let releaseFlush!: () => void
    const waitFlushEntered = new Promise<void>((resolve) => { flushEntered = resolve })
    let armedFlushPause = true
    flushHook = async () => {
      if (!armedFlushPause) return
      armedFlushPause = false
      flushEntered()
      await new Promise<void>((resolve) => { releaseFlush = resolve })
    }
    failNextFlushOnce = true

    const turnPromise = useGraph.getState().beginFollowUpTurn(
      verId,
      { id: 'fu-u-flushfail', role: 'user', text: 'Question', createdAt: '2026-07-19T00:05:00.000Z', status: 'complete' },
      { id: 'fu-a-flushfail', role: 'assistant', text: '', createdAt: '2026-07-19T00:05:00.000Z', status: 'streaming' },
    )
    await waitFlushEntered

    const loadAPromise = useGraph.getState().loadIdea(boardAIdea.id)
    releaseFlush()

    await expect(turnPromise).rejects.toThrow()
    await loadAPromise
    flushHook = null

    expect(useGraph.getState().currentIdeaId).toBe(boardAIdea.id)
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    const savedBMessages = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages ?? []
    expect(savedBMessages.find((m) => m.id === 'fu-a-flushfail')?.status).toBe('stopped')
    expect(savedBMessages.some((m) => m.status === 'streaming')).toBe(false)
  })

  it('persists live-drained buffered chunks before switching away on B->A->B->A', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-livedrain-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-livedrain-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-livedrain-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [{ id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'alb', text: 'Ask B' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-livedrain-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nla', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let pauseLoadB = false
    let loadBEntered!: () => void
    let releaseLoadB!: () => void
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseLoadB && projection.activeIdeaId === boardBIdea.id) {
          pauseLoadB = false
          loadBEntered()
          await new Promise<void>((resolve) => { releaseLoadB = resolve })
        }
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-livedrain-${nativeGeneration}`,
          idempotencyKey: `idem-livedrain-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const begun = useGraph.getState().beginRun(askId, {
      text: 'Live drain test',
      model: 'synthetic/model',
      usedCardIds: [askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await persistence.flush()

    useGraph.getState().appendVersionText(begun.versionId, 'first', boardBIdea.id)
    await useGraph.getState().loadIdea(boardAIdea.id)

    const waitLoadB = new Promise<void>((resolve) => { loadBEntered = resolve })
    pauseLoadB = true
    const loadBPromise = useGraph.getState().loadIdea(boardBIdea.id)
    await waitLoadB
    useGraph.getState().appendVersionText(begun.versionId, 'middle', boardBIdea.id)
    releaseLoadB()
    await loadBPromise

    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)
    const liveMidVersion = useGraph.getState().outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === begun.versionId)
    expect(liveMidVersion?.text).toBe('firstmiddle')

    await useGraph.getState().loadIdea(boardAIdea.id)
    useGraph.getState().appendVersionText(begun.versionId, 'last', boardBIdea.id)
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)

    const savedVersion = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === begun.versionId)
    expect(savedVersion?.text).toBe('firstmiddlelast')
  })

  it('does not duplicate previously staged background chunks when retrying a rejected flush', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-nodup-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-nodup-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-nodup-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [{ id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'anb', text: 'Ask B' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-nodup-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nna', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let failNextFlushOnce = false
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-nodup-${nativeGeneration}`,
          idempotencyKey: `idem-nodup-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => {
        if (failNextFlushOnce) {
          failNextFlushOnce = false
          return profileServiceFailure('internal')
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: currentSnapshot.revision },
        }
      }),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const begun = useGraph.getState().beginRun(askId, {
      text: 'No duplicate chunk test',
      model: 'synthetic/model',
      usedCardIds: [askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await useGraph.getState().loadIdea(boardAIdea.id)

    failNextFlushOnce = true
    useGraph.getState().appendVersionText(begun.versionId, 'middle', boardBIdea.id)
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)

    await persistence.flush()
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)

    const savedAfterRetry = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === begun.versionId)
    expect(savedAfterRetry?.text).toBe('middle')

    useGraph.getState().appendVersionText(begun.versionId, '-tail', boardBIdea.id)
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)
    const savedAfterTail = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === begun.versionId)
    expect(savedAfterTail?.text).toBe('middle-tail')
  })

  it('retires buffered chunks for a deleted running Result card cleanly so checkpoints succeed immediately', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-delchunk-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-delchunk-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const askId = 'ask-delchunk-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [{ id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'adb', text: 'Ask B' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-delchunk-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nda', text: 'Board A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let pauseLoadB = false
    let loadBEntered!: () => void
    let releaseLoadB!: () => void
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseLoadB && projection.activeIdeaId === boardBIdea.id) {
          pauseLoadB = false
          loadBEntered()
          await new Promise<void>((resolve) => { releaseLoadB = resolve })
        }
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-delchunk-${nativeGeneration}`,
          idempotencyKey: `idem-delchunk-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const target = new EventTarget()
    const acks: ProfileRendererCheckpointAck[] = []
    target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, (event) => {
      acks.push((event as CustomEvent<ProfileRendererCheckpointAck>).detail)
    })
    const unregisterCheckpoint = registerProfileRendererCheckpointHandler(
      target,
      profileRendererCheckpointPersistence(),
      () => captureCurrentProfileRendererCommitState(),
    )
    try {
      const begun = useGraph.getState().beginRun(askId, {
        text: 'Delete running result test',
        model: 'synthetic/model',
        usedCardIds: [askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await useGraph.getState().loadIdea(boardAIdea.id)

      const waitLoadB = new Promise<void>((resolve) => { loadBEntered = resolve })
      pauseLoadB = true
      const loadBPromise = useGraph.getState().loadIdea(boardBIdea.id)
      await waitLoadB
      useGraph.getState().appendVersionText(begun.versionId, 'obsolete-buffered-chunk', boardBIdea.id)
      releaseLoadB()
      await loadBPromise

      useGraph.getState().deleteCard(begun.resultCardId)

      const ackPromise = new Promise<ProfileRendererCheckpointAck>((resolve) => {
        const listener = (event: Event) => {
          const detail = (event as CustomEvent<ProfileRendererCheckpointAck>).detail
          if (detail.token === 'ckpt-deleted-result') {
            target.removeEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, listener)
            resolve(detail)
          }
        }
        target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, listener)
      })
      target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, {
        detail: { token: 'ckpt-deleted-result' },
      }))
      const ack = await ackPromise
      expect(ack.ok).toBe(true)

      const generationAfterCheckpoint = nativeGeneration
      await new Promise<void>((resolve) => setTimeout(resolve, 300))
      expect(nativeGeneration).toBe(generationAfterCheckpoint)
      expect(useGraph.getState().cards.some((c) => c.id === begun.resultCardId)).toBe(false)
    } finally {
      unregisterCheckpoint()
    }
  })

  it('preserves catalog FIFO when duplicateIdea(A) is followed by deleteIdea(A) during a paused candidate commit on B', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-fifo-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-fifo-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const copyAIdea: IdeaSummary = {
      id: 'idea-fifo-a-copy',
      name: 'Board A copy',
      createdAt: '2026-07-19T00:01:00.000Z',
      updatedAt: '2026-07-19T00:01:00.000Z',
      lastOpenedAt: '2026-07-19T00:01:00.000Z',
    }
    const askId = 'ask-fifo-b'
    const resId = 'res-fifo-b'
    const verId = 'ver-fifo-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'afb-fifo', text: 'Ask B' }] },
            { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-fifo', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-fifo',
            resultCardId: resId,
            chosenVersionId: verId,
            versions: [{ id: verId, number: 1, text: 'Answer B', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-fifo' }],
          }],
          runs: [{
            id: 'run-fifo',
            kind: 'ask' as const,
            startedAt: '2026-07-19T00:00:00.000Z',
            finishedAt: '2026-07-19T00:00:01.000Z',
            askAiCardId: askId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask B',
            status: 'done' as const,
            producedVersionId: verId,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [{ id: 'note-fifo-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nfa', text: 'Original A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let pausedCandidate = false
    let candidateEntered!: () => void
    let releaseCandidate!: () => void
    const waitCandidatePaused = new Promise<void>((resolve) => { candidateEntered = resolve })
    const catalogOrder: string[] = []
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        const msgs = projection.boardReplacements[boardBIdea.id]?.outputs
          .flatMap((o) => o.versions)
          .find((v) => v.id === verId)?.followUpThread?.messages ?? []
        if (!pausedCandidate && msgs.some((m) => m.id === 'fu-a-fifo' && m.status === 'streaming')) {
          pausedCandidate = true
          candidateEntered()
          await new Promise<void>((resolve) => { releaseCandidate = resolve })
        }
        if (currentSnapshot.ideas.some((i) => i.id === boardAIdea.id)
          && !projection.ideas.some((i) => i.id === boardAIdea.id)) {
          catalogOrder.push('deleteIdea')
        }
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-fifo-${nativeGeneration}`,
          idempotencyKey: `idem-fifo-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      duplicateIdea: vi.fn(async (request: { sourceIdeaId: string; name?: string }) => {
        catalogOrder.push('duplicateIdea')
        expect(currentSnapshot.ideas.some((i) => i.id === request.sourceIdeaId)).toBe(true)
        const sourceBoard = currentSnapshot.boards[request.sourceIdeaId]!
        const nextRevision = currentSnapshot.revision + 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nextRevision,
          activeIdeaId: copyAIdea.id,
          ideas: [...currentSnapshot.ideas, { ...copyAIdea, name: request.name ?? copyAIdea.name }],
          boards: {
            ...currentSnapshot.boards,
            [copyAIdea.id]: {
              ...structuredClone(sourceBoard),
              cards: sourceBoard.cards.map((source) => ({
                ...structuredClone(source),
                id: `${source.id}-copy`,
                blocks: source.blocks.map((block) => ({ ...block, id: `${block.id}-copy` })),
              })),
            },
          },
        }
        return {
          ok: true as const,
          value: {
            ideaId: copyAIdea.id,
            revision: nextRevision,
            sourceIdeaId: request.sourceIdeaId,
            name: request.name ?? copyAIdea.name,
          },
        }
      }),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const candidatePromise = useGraph.getState().beginFollowUpTurn(
      verId,
      { id: 'fu-u-fifo', role: 'user', text: 'Hold candidate', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
      { id: 'fu-a-fifo', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
    )
    await waitCandidatePaused

    const dupPromise = useGraph.getState().duplicateIdea(boardAIdea.id, 'Board A copy')
    const delPromise = useGraph.getState().deleteIdea(boardAIdea.id)

    releaseCandidate()
    await expect(candidatePromise).rejects.toThrow('plan-changed')
    await Promise.all([dupPromise, delPromise])

    expect(catalogOrder).toEqual(['duplicateIdea', 'deleteIdea'])
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().currentIdeaId).toBe(copyAIdea.id)
    expect(useGraph.getState().ideas.some((i) => i.id === copyAIdea.id)).toBe(true)
    expect(useGraph.getState().ideas.some((i) => i.id === boardAIdea.id)).toBe(false)
    expect(currentSnapshot.boards[copyAIdea.id]?.cards.some((c) => c.blocks[0]?.text === 'Original A')).toBe(true)
  })

  it('drains committed candidate reconciliation and follow-up stop before native transfer freeze on canceled import and restore', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-xfer-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const askId = 'ask-xfer-b'
    const resId = 'res-xfer-b'
    const verId = 'ver-xfer-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'axb', text: 'Ask B' }] },
            { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-xfer', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-xfer',
            resultCardId: resId,
            chosenVersionId: verId,
            versions: [{ id: verId, number: 1, text: 'Answer B', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-xfer' }],
          }],
          runs: [{
            id: 'run-xfer',
            kind: 'ask' as const,
            startedAt: '2026-07-19T00:00:00.000Z',
            finishedAt: '2026-07-19T00:00:01.000Z',
            askAiCardId: askId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask B',
            status: 'done' as const,
            producedVersionId: verId,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let failNextFlushOnce = false
    let flushHook: (() => Promise<void> | void) | null = null
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-xfer-${nativeGeneration}`,
          idempotencyKey: `idem-xfer-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => {
        if (flushHook) await flushHook()
        if (failNextFlushOnce) {
          failNextFlushOnce = false
          return profileServiceFailure('internal')
        }
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: currentSnapshot.revision },
        }
      }),
      importIdeaClosure: vi.fn(async () => ({
        ok: true as const,
        value: { cancelled: true as const },
      })),
      restorePortableBackup: vi.fn(async () => ({
        ok: true as const,
        value: { cancelled: true as const },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    let flushEntered!: () => void
    let releaseFlush!: () => void
    let armedPause = true
    const waitImportFlush = new Promise<void>((resolve) => { flushEntered = resolve })
    flushHook = async () => {
      if (!armedPause) return
      armedPause = false
      flushEntered()
      await new Promise<void>((resolve) => { releaseFlush = resolve })
    }
    failNextFlushOnce = true

    const turn1Promise = useGraph.getState().beginFollowUpTurn(
      verId,
      { id: 'fu-u-import', role: 'user', text: 'Import race', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
      { id: 'fu-a-import', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
    )
    await waitImportFlush

    const importPromise = useGraph.getState().importIdeaFromNative()
    expect(await useGraph.getState().importIdeaFromNative()).toBe('busy')
    releaseFlush()

    await expect(turn1Promise).rejects.toThrow()
    expect(await importPromise).toBe(false)
    flushHook = null

    expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    const liveMsgsAfterImport = useGraph.getState().outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages ?? []
    const savedMsgsAfterImport = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages ?? []
    expect(liveMsgsAfterImport.find((m) => m.id === 'fu-a-import')?.status).toBe('stopped')
    expect(savedMsgsAfterImport.find((m) => m.id === 'fu-a-import')?.status).toBe('stopped')
    expect(savedMsgsAfterImport.some((m) => m.status === 'streaming')).toBe(false)

    const postImportCard = useGraph.getState().addCard('note', { x: 20, y: 20 })
    await persistence.flush()
    expect(currentSnapshot.boards[boardBIdea.id]!.cards.some((c) => c.id === postImportCard)).toBe(true)

    let restoreFlushEntered!: () => void
    let releaseRestoreFlush!: () => void
    let armedRestorePause = true
    const waitRestoreFlush = new Promise<void>((resolve) => { restoreFlushEntered = resolve })
    flushHook = async () => {
      if (!armedRestorePause) return
      armedRestorePause = false
      restoreFlushEntered()
      await new Promise<void>((resolve) => { releaseRestoreFlush = resolve })
    }
    failNextFlushOnce = true

    const turn2Promise = useGraph.getState().beginFollowUpTurn(
      verId,
      { id: 'fu-u-restore', role: 'user', text: 'Restore race', createdAt: '2026-07-19T00:03:00.000Z', status: 'complete' },
      { id: 'fu-a-restore', role: 'assistant', text: '', createdAt: '2026-07-19T00:03:00.000Z', status: 'streaming' },
    )
    await waitRestoreFlush

    const restorePromise = useGraph.getState().restoreFullBackupFromNative()
    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe('busy')
    releaseRestoreFlush()

    await expect(turn2Promise).rejects.toThrow()
    expect(await restorePromise).toBe(false)
    flushHook = null

    expect(useGraph.getState().currentIdeaId).toBe(boardBIdea.id)
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    const savedMsgsAfterRestore = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages ?? []
    expect(savedMsgsAfterRestore.find((m) => m.id === 'fu-a-restore')?.status).toBe('stopped')
    expect(savedMsgsAfterRestore.some((m) => m.status === 'streaming')).toBe(false)

    const postRestoreCard = useGraph.getState().addCard('note', { x: 40, y: 40 })
    await persistence.flush()
    expect(currentSnapshot.boards[boardBIdea.id]!.cards.some((c) => c.id === postRestoreCard)).toBe(true)
  })

  it('excludes already-committed active boardDeltas on background updateIdeaBoard and preserves untouched boardsCache references', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardAIdea: IdeaSummary = {
      id: 'idea-delta-a',
      name: 'Board A (32+ cards)',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardBIdea: IdeaSummary = {
      id: 'idea-delta-b',
      name: 'Board B',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const denseCardsA: Card[] = Array.from({ length: 34 }, (_, idx) => ({
      id: `note-dense-a-${idx}`,
      kind: 'note',
      position: { x: idx * 20, y: 0 },
      blocks: [{ id: `blk-dense-a-${idx}`, text: `Dense note ${idx}` }],
    }))
    const askBId = 'ask-delta-b'
    const resBId = 'res-delta-b'
    const verBId = 'ver-delta-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardAIdea.id,
      ideas: [boardAIdea, boardBIdea],
      boards: {
        [boardAIdea.id]: {
          version: 1 as const,
          cards: denseCardsA,
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askBId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'adb-d', text: 'Ask B' }] },
            { id: resBId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-delta-b', from: { cardId: askBId }, to: { cardId: resBId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-delta-b',
            resultCardId: resBId,
            chosenVersionId: verBId,
            versions: [{ id: verBId, number: 1, text: '', createdAt: '2026-07-18T00:00:00.000Z', fromRunId: 'run-delta-b' }],
          }],
          runs: [{
            id: 'run-delta-b',
            kind: 'ask' as const,
            startedAt: '2026-07-18T00:00:00.000Z',
            askAiCardId: askBId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askBId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask B',
            status: 'running' as const,
            producedVersionId: verBId,
          }],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let currentLogical = projectProfileSnapshot(currentSnapshot, deps.projectAsset)
    let nativeGeneration = 0
    const submittedProjections: Parameters<InstalledProfileBridge['commitGuiProjection']>[0][] = []
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        submittedProjections.push(projection)
        nativeGeneration += 1
        const merged = mergeGuiProfileProjectionFromLogical(currentLogical, {
          generation: nativeGeneration,
          expectedRevision: currentLogical.head.revision,
          clientTxnId: `txn-delta-${nativeGeneration}`,
          idempotencyKey: `idem-delta-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentLogical.head.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentLogical = merged.logicalDocument
        currentSnapshot = hydrateProfileLogicalDocument(currentLogical, () => {
          throw new Error('not used')
        })
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: currentSnapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    const addedCardId = useGraph.getState().addCard('note', { x: 100, y: 100 })
    await persistence.flush()
    expect(submittedProjections[submittedProjections.length - 1]?.boardDeltas?.[boardAIdea.id]).toBeDefined()
    const cachedBoardABeforeBg = persistence.getCachedBoards()[boardAIdea.id]

    useGraph.getState().appendVersionText(verBId, 'middle', boardBIdea.id)
    await useGraph.getState().flushBackgroundIdeaWrites(boardBIdea.id)

    expect(submittedProjections[submittedProjections.length - 1]?.boardDeltas).toBeUndefined()
    expect(persistence.getCachedBoards()[boardAIdea.id]).toBe(cachedBoardABeforeBg)
    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    expect(currentSnapshot.boards[boardAIdea.id]!.cards.some((c) => c.id === addedCardId)).toBe(true)
    const savedBVersion = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verBId)
    expect(savedBVersion?.text).toBe('middle')
  })

  it('reconciles committed follow-up and paid Research candidates when sole-Board deleteIdea fails successor creation', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const soleBoardB: IdeaSummary = {
      id: 'idea-sole-b',
      name: 'Sole Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const askId = 'ask-sole-b'
    const resId = 'res-sole-b'
    const verId = 'ver-sole-b'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: soleBoardB.id,
      ideas: [soleBoardB],
      boards: {
        [soleBoardB.id]: {
          version: 1 as const,
          cards: [
            {
              id: askId,
              kind: 'askAi' as const,
              agentic: true,
              position: { x: 0, y: 0 },
              blocks: [{ id: 'asb', text: 'Sole research question' }],
              meta: {
                researchJob: {
                  id: 'job-paid-sole',
                  question: 'Sole research question',
                  startedAt: '2026-07-19T00:00:00.000Z',
                },
              },
            },
            { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-sole', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-sole',
            resultCardId: resId,
            chosenVersionId: verId,
            versions: [{ id: verId, number: 1, text: 'Base answer', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-sole-init' }],
          }],
          runs: [{
            id: 'run-sole-init',
            kind: 'ask' as const,
            startedAt: '2026-07-19T00:00:00.000Z',
            finishedAt: '2026-07-19T00:00:01.000Z',
            askAiCardId: askId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Sole research question',
            status: 'done' as const,
            producedVersionId: verId,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let commitHook: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => Promise<void> | void) | null = null
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (commitHook) await commitHook(projection)
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-sole-${nativeGeneration}`,
          idempotencyKey: `idem-sole-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      createOrdinaryIdea: vi.fn(async () => profileServiceFailure('internal')),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      duplicateIdea: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    let fuPaused = false
    let fuEntered!: () => void
    let releaseFu!: () => void
    const waitFuPaused = new Promise<void>((resolve) => { fuEntered = resolve })
    commitHook = async (projection) => {
      const msgs = projection.boardReplacements[soleBoardB.id]?.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === verId)?.followUpThread?.messages ?? []
      if (!fuPaused && msgs.some((m) => m.id === 'fu-a-sole' && m.status === 'streaming')) {
        fuPaused = true
        fuEntered()
        await new Promise<void>((resolve) => { releaseFu = resolve })
      }
    }

    const fuPromise = useGraph.getState().beginFollowUpTurn(
      verId,
      { id: 'fu-u-sole', role: 'user', text: 'Sole follow-up', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
      { id: 'fu-a-sole', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
    )
    await waitFuPaused

    const del1Promise = useGraph.getState().deleteIdea(soleBoardB.id)
    releaseFu()
    await expect(fuPromise).rejects.toThrow('plan-changed')
    await del1Promise
    commitHook = null

    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().currentIdeaId).toBe(soleBoardB.id)
    const liveFuMsgs = useGraph.getState().outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages ?? []
    const savedFuMsgs = currentSnapshot.boards[soleBoardB.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verId)?.followUpThread?.messages ?? []
    expect(liveFuMsgs.find((m) => m.id === 'fu-a-sole')?.status).toBe('stopped')
    expect(savedFuMsgs.find((m) => m.id === 'fu-a-sole')?.status).toBe('stopped')
    expect(savedFuMsgs.some((m) => m.status === 'streaming')).toBe(false)
    expect(useGraph.getState().intentLog.map((e) => e.id)).toEqual(
      (currentSnapshot.boards[soleBoardB.id]!.intentLog ?? []).map((e) => e.id),
    )

    const postFuNote = useGraph.getState().addCard('note', { x: 10, y: 10 })
    await persistence.flush()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(currentSnapshot.boards[soleBoardB.id]!.cards.some((c) => c.id === postFuNote)).toBe(true)

    const begun = useGraph.getState().beginRun(askId, {
      text: 'Sole research question',
      model: 'openai/gpt-4o-mini',
      usedCardIds: [askId],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    await persistence.flush()

    let runPaused = false
    let runEntered!: () => void
    let releaseRun!: () => void
    const waitRunPaused = new Promise<void>((resolve) => { runEntered = resolve })
    commitHook = async (projection) => {
      const doneRun = projection.boardReplacements[soleBoardB.id]?.runs.find(
        (r) => r.id === begun.runId && r.status === 'done',
      )
      if (!runPaused && doneRun) {
        runPaused = true
        runEntered()
        await new Promise<void>((resolve) => { releaseRun = resolve })
      }
    }

    const finishPromise = useGraph.getState().finishRun(begun.runId, soleBoardB.id, {
      finalText: 'Final sole paid report',
      clearResearchJob: { cardId: askId, expectedJobId: 'job-paid-sole' },
    })
    await waitRunPaused

    const del2Promise = useGraph.getState().deleteIdea(soleBoardB.id)
    releaseRun()
    await Promise.all([finishPromise, del2Promise])
    commitHook = null

    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().currentIdeaId).toBe(soleBoardB.id)
    expect(useGraph.getState().runs.find((r) => r.id === begun.runId)?.status).toBe('done')
    expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === askId))).toBeNull()
    expect(useGraph.getState().intentLog.map((e) => e.id)).toEqual(
      (currentSnapshot.boards[soleBoardB.id]!.intentLog ?? []).map((e) => e.id),
    )

    const postRunNote = useGraph.getState().addCard('note', { x: 30, y: 30 })
    await persistence.flush()
    expect(useGraph.getState().saveState).toBe('saved')
    expect(currentSnapshot.boards[soleBoardB.id]!.cards.some((c) => c.id === postRunNote)).toBe(true)
  })

  it('defers paid Research job-paid acknowledgement past duplicateIdea(A) freeze while A lock is held and persists durably onto B', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-dupjob-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-dupjob-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const copyAIdea: IdeaSummary = {
      id: 'idea-dupjob-a-copy',
      name: 'Board A copy',
      createdAt: '2026-07-19T00:05:00.000Z',
      updatedAt: '2026-07-19T00:05:00.000Z',
      lastOpenedAt: '2026-07-19T00:05:00.000Z',
    }
    const askBId = 'ask-dupjob-b'
    const askAId = 'ask-dupjob-a'
    const resAId = 'res-dupjob-a'
    const verAId = 'ver-dupjob-a'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askBId, kind: 'askAi' as const, agentic: true, position: { x: 0, y: 0 }, blocks: [{ id: 'adjb', text: 'Research on B' }] },
          ],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askAId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'adja', text: 'Ask A' }] },
            { id: resAId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-dupjob-a', from: { cardId: askAId }, to: { cardId: resAId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-dupjob-a',
            resultCardId: resAId,
            chosenVersionId: verAId,
            versions: [{ id: verAId, number: 1, text: '', createdAt: '2026-07-18T00:00:00.000Z', fromRunId: 'run-dupjob-a' }],
          }],
          runs: [{
            id: 'run-dupjob-a',
            kind: 'ask' as const,
            startedAt: '2026-07-18T00:00:00.000Z',
            askAiCardId: askAId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askAId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask A',
            status: 'running' as const,
            producedVersionId: verAId,
          }],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let pauseBgChunkOnA = false
    let bgChunkEntered!: () => void
    let releaseBgChunk!: () => void
    const waitBgChunkOnA = new Promise<void>((resolve) => { bgChunkEntered = resolve })
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseBgChunkOnA && projection.boardReplacements[boardAIdea.id]) {
          pauseBgChunkOnA = false
          bgChunkEntered()
          await new Promise<void>((resolve) => { releaseBgChunk = resolve })
        }
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-dupjob-${nativeGeneration}`,
          idempotencyKey: `idem-dupjob-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      duplicateIdea: vi.fn(async (request: { sourceIdeaId: string; name?: string }) => {
        const sourceBoard = currentSnapshot.boards[request.sourceIdeaId]!
        const copiedVersionText = sourceBoard.outputs
          .flatMap((o) => o.versions)
          .find((v) => v.id === verAId)?.text ?? ''
        const remappedCopyBoard: SavedBoard = {
          version: 1,
          cards: [
            { id: `${askAId}-copy`, kind: 'askAi', position: { x: 0, y: 0 }, blocks: [{ id: 'adja-copy', text: 'Ask A' }] },
            { id: `${resAId}-copy`, kind: 'result', position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-dupjob-a-copy', from: { cardId: `${askAId}-copy` }, to: { cardId: `${resAId}-copy` }, strength: 'strong', polarity: 'helps', role: 'feeds' },
          ],
          outputs: [{
            id: 'out-dupjob-a-copy',
            resultCardId: `${resAId}-copy`,
            chosenVersionId: `${verAId}-copy`,
            versions: [{ id: `${verAId}-copy`, number: 1, text: copiedVersionText, createdAt: '2026-07-19T00:05:00.000Z', fromRunId: 'run-dupjob-a-copy' }],
          }],
          runs: [{
            id: 'run-dupjob-a-copy',
            kind: 'ask',
            startedAt: '2026-07-19T00:05:00.000Z',
            finishedAt: '2026-07-19T00:05:01.000Z',
            askAiCardId: `${askAId}-copy`,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [`${askAId}-copy`],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask A',
            status: 'canceled',
            producedVersionId: `${verAId}-copy`,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:05:00.000Z',
        }
        const nextRevision = currentSnapshot.revision + 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nextRevision,
          activeIdeaId: copyAIdea.id,
          ideas: [...currentSnapshot.ideas, { ...copyAIdea, name: request.name ?? copyAIdea.name }],
          boards: {
            ...currentSnapshot.boards,
            [copyAIdea.id]: remappedCopyBoard,
          },
        }
        return {
          ok: true as const,
          value: {
            ideaId: copyAIdea.id,
            revision: nextRevision,
            sourceIdeaId: request.sourceIdeaId,
            name: request.name ?? copyAIdea.name,
          },
        }
      }),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    pauseBgChunkOnA = true
    useGraph.getState().appendVersionText(verAId, 'chunk-holding-lock', boardAIdea.id)
    const bgFlushPromise = useGraph.getState().flushBackgroundIdeaWrites(boardAIdea.id)
    await waitBgChunkOnA

    const dupPromise = useGraph.getState().duplicateIdea(boardAIdea.id, 'Board A copy')
    await Promise.resolve()

    const ackPromise = useGraph.getState().recordCardResearchJob(askBId, 'job-paid', boardBIdea.id)

    releaseBgChunk()
    await Promise.all([bgFlushPromise, dupPromise, ackPromise])

    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().currentIdeaId).toBe(copyAIdea.id)
    expect(
      researchJobOf(currentSnapshot.boards[boardBIdea.id]!.cards.find((c) => c.id === askBId))?.id,
    ).toBe('job-paid')
    const savedCopyVersion = currentSnapshot.boards[copyAIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === `${verAId}-copy`)
    expect(savedCopyVersion?.text).toBe('chunk-holding-lock')
  })

  it('defers stopFollowUpMessageDurably queued behind a Board B lock when duplicateIdea(A) acquires its freeze token', async () => {
    const fixture = createCompleteProfileFixture()
    const base = structuredClone(fixture.snapshot)
    const boardBIdea: IdeaSummary = {
      id: 'idea-stopdefer-b',
      name: 'Board B',
      createdAt: '2026-07-19T00:00:00.000Z',
      updatedAt: '2026-07-19T00:00:00.000Z',
      lastOpenedAt: '2026-07-19T00:00:00.000Z',
    }
    const boardAIdea: IdeaSummary = {
      id: 'idea-stopdefer-a',
      name: 'Board A',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
      lastOpenedAt: '2026-07-18T00:00:00.000Z',
    }
    const copyAIdea: IdeaSummary = {
      id: 'idea-stopdefer-a-copy',
      name: 'Board A copy',
      createdAt: '2026-07-19T00:05:00.000Z',
      updatedAt: '2026-07-19T00:05:00.000Z',
      lastOpenedAt: '2026-07-19T00:05:00.000Z',
    }
    const askBId = 'ask-stopdefer-b'
    const resBId = 'res-stopdefer-b'
    const verBId = 'ver-stopdefer-b'
    const askAId = 'ask-stopdefer-a'
    const resAId = 'res-stopdefer-a'
    const verAId = 'ver-stopdefer-a'
    let currentSnapshot: typeof base = {
      ...base,
      activeIdeaId: boardBIdea.id,
      ideas: [boardBIdea, boardAIdea],
      boards: {
        [boardBIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askBId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'asdb', text: 'Ask B' }] },
            { id: resBId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-stopdefer-b', from: { cardId: askBId }, to: { cardId: resBId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-stopdefer-b',
            resultCardId: resBId,
            chosenVersionId: verBId,
            versions: [{
              id: verBId,
              number: 1,
              text: 'Base answer B',
              createdAt: '2026-07-19T00:00:00.000Z',
              fromRunId: 'run-stopdefer-b',
              followUpThread: {
                collapsed: false,
                messages: [
                  { id: 'fu-u1', role: 'user', text: 'Q1', createdAt: '2026-07-19T00:00:02.000Z', status: 'complete' },
                  { id: 'fu-a1', role: 'assistant', text: '', createdAt: '2026-07-19T00:00:02.000Z', status: 'streaming' },
                  { id: 'fu-u2', role: 'user', text: 'Q2', createdAt: '2026-07-19T00:00:03.000Z', status: 'complete' },
                  { id: 'fu-a2', role: 'assistant', text: '', createdAt: '2026-07-19T00:00:03.000Z', status: 'streaming' },
                ],
              },
            }],
          }],
          runs: [{
            id: 'run-stopdefer-b',
            kind: 'ask' as const,
            startedAt: '2026-07-19T00:00:00.000Z',
            finishedAt: '2026-07-19T00:00:01.000Z',
            askAiCardId: askBId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askBId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask B',
            status: 'done' as const,
            producedVersionId: verBId,
          }],
          intentLog: [],
          updatedAt: '2026-07-19T00:00:00.000Z',
        },
        [boardAIdea.id]: {
          version: 1 as const,
          cards: [
            { id: askAId, kind: 'askAi' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'asda', text: 'Ask A' }] },
            { id: resAId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
          ],
          connections: [
            { id: 'conn-stopdefer-a', from: { cardId: askAId }, to: { cardId: resAId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
          ],
          outputs: [{
            id: 'out-stopdefer-a',
            resultCardId: resAId,
            chosenVersionId: verAId,
            versions: [{ id: verAId, number: 1, text: '', createdAt: '2026-07-18T00:00:00.000Z', fromRunId: 'run-stopdefer-a' }],
          }],
          runs: [{
            id: 'run-stopdefer-a',
            kind: 'ask' as const,
            startedAt: '2026-07-18T00:00:00.000Z',
            askAiCardId: askAId,
            model: 'openai/gpt-4o-mini',
            usedCardIds: [askAId],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: 'Ask A',
            status: 'running' as const,
            producedVersionId: verAId,
          }],
          intentLog: [],
          updatedAt: '2026-07-18T00:00:00.000Z',
        },
      },
      modInstances: [],
    }
    const deps: ProfileGuiProjectionDependencies = {
      projectAsset() { throw new Error('not used') },
      materializeUserModTemplate() { throw new Error('not used') },
      materializeNewModInstance() { throw new Error('not used') },
    }
    let nativeGeneration = 0
    let pauseRenameA = false
    let renameAEntered!: () => void
    let releaseRenameA!: () => void
    let pauseStop1 = false
    let stop1Entered!: () => void
    let releaseStop1!: () => void
    let pauseBgChunkA = false
    let bgChunkAEntered!: () => void
    let releaseBgChunkA!: () => void
    const waitRenameA = new Promise<void>((resolve) => { renameAEntered = resolve })
    const waitStop1 = new Promise<void>((resolve) => { stop1Entered = resolve })
    const waitBgChunkA = new Promise<void>((resolve) => { bgChunkAEntered = resolve })
    const unavailable = vi.fn(async () => { throw new Error('not used') })
    const bridge = {
      runtimeProbe: unavailable,
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'actor-trusted-owner',
          snapshot: currentSnapshot,
          acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
        },
      })),
      ackHydration: vi.fn(async (epoch: string, revision: number) => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch, revision },
      })),
      commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
        if (pauseRenameA && projection.ideas.some((i) => i.id === boardAIdea.id && i.name === 'Renamed A')) {
          pauseRenameA = false
          renameAEntered()
          await new Promise<void>((resolve) => { releaseRenameA = resolve })
        }
        const bMsgs = projection.boardReplacements[boardBIdea.id]?.outputs
          .flatMap((o) => o.versions)
          .find((v) => v.id === verBId)?.followUpThread?.messages ?? []
        if (pauseStop1 && bMsgs.find((m) => m.id === 'fu-a1')?.status === 'stopped') {
          pauseStop1 = false
          stop1Entered()
          await new Promise<void>((resolve) => { releaseStop1 = resolve })
        }
        if (pauseBgChunkA && projection.boardReplacements[boardAIdea.id]) {
          pauseBgChunkA = false
          bgChunkAEntered()
          await new Promise<void>((resolve) => { releaseBgChunkA = resolve })
        }
        nativeGeneration += 1
        const merged = mergeGuiProfileSnapshot(currentSnapshot, {
          generation: nativeGeneration,
          expectedRevision: currentSnapshot.revision,
          clientTxnId: `txn-stopdefer-${nativeGeneration}`,
          idempotencyKey: `idem-stopdefer-${nativeGeneration}`,
          committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
          context: {
            trustedActorId: 'actor-trusted-owner',
            ordinaryNewIdeas: [],
          },
          projection: {
            ...projection,
            profileId: currentSnapshot.profileId,
            profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
          },
        }, deps)
        currentSnapshot = merged.snapshot
        return {
          ok: true as const,
          value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
        }
      }),
      flush: vi.fn(async () => ({
        ok: true as const,
        value: { generation: nativeGeneration, revision: currentSnapshot.revision },
      })),
      duplicateIdea: vi.fn(async (request: { sourceIdeaId: string; name?: string }) => {
        const remappedCopyBoard: SavedBoard = {
          version: 1,
          cards: [{ id: 'note-stopdefer-copy', kind: 'note', position: { x: 0, y: 0 }, blocks: [{ id: 'nsc', text: 'Copy A' }] }],
          connections: [],
          outputs: [],
          runs: [],
          intentLog: [],
          updatedAt: '2026-07-19T00:05:00.000Z',
        }
        const nextRevision = currentSnapshot.revision + 1
        currentSnapshot = {
          ...currentSnapshot,
          revision: nextRevision,
          activeIdeaId: copyAIdea.id,
          ideas: [...currentSnapshot.ideas, { ...copyAIdea, name: request.name ?? copyAIdea.name }],
          boards: {
            ...currentSnapshot.boards,
            [copyAIdea.id]: remappedCopyBoard,
          },
        }
        return {
          ok: true as const,
          value: {
            ideaId: copyAIdea.id,
            revision: nextRevision,
            sourceIdeaId: request.sourceIdeaId,
            name: request.name ?? copyAIdea.name,
          },
        }
      }),
      confirmRevision: unavailable,
      status: unavailable,
      capabilities: unavailable,
      query: unavailable,
      exportPortable: unavailable,
      importIdeaClosure: unavailable,
      inspectRecovery: unavailable,
      restoreRecovery: unavailable,
    } as unknown as InstalledProfileBridge

    const persistence = createProfileRendererPersistence(bridge)
    configureGraphPersistence({ kind: 'packaged-profile', persistence })
    useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
    await useGraph.getState().hydrate()

    pauseRenameA = true
    const renamePromise = useGraph.getState().renameIdea(boardAIdea.id, 'Renamed A')
    await waitRenameA
    pauseStop1 = true
    const stop1Promise = useGraph.getState().stopFollowUpMessageDurably(verBId, 'fu-a1', boardBIdea.id)
    releaseRenameA()
    await renamePromise
    await waitStop1

    const stop2Promise = useGraph.getState().stopFollowUpMessageDurably(verBId, 'fu-a2', boardBIdea.id)
    pauseBgChunkA = true
    useGraph.getState().appendVersionText(verAId, 'hold-a', boardAIdea.id)
    const bgAFlush = useGraph.getState().flushBackgroundIdeaWrites(boardAIdea.id)
    const dupPromise = useGraph.getState().duplicateIdea(boardAIdea.id, 'Board A copy')

    releaseStop1()
    await waitBgChunkA
    releaseBgChunkA()

    await Promise.all([stop1Promise, stop2Promise, bgAFlush, dupPromise])

    expect(useGraph.getState().profileStartupState).toBe('ready')
    expect(useGraph.getState().saveState).toBe('saved')
    expect(useGraph.getState().currentIdeaId).toBe(copyAIdea.id)
    const savedBMessages = currentSnapshot.boards[boardBIdea.id]!.outputs
      .flatMap((o) => o.versions)
      .find((v) => v.id === verBId)?.followUpThread?.messages ?? []
    expect(savedBMessages.find((m) => m.id === 'fu-a1')?.status).toBe('stopped')
    expect(savedBMessages.find((m) => m.id === 'fu-a2')?.status).toBe('stopped')
    expect(savedBMessages.some((m) => m.status === 'streaming')).toBe(false)
  })

  it('defers recordCardResearchJob, settleRun, and stopFollowUpMessageDurably past queued deleteIdea(B) behind a held catalog op', async () => {
    const createHarness = (withSecondBoard = false) => {
      const fixture = createCompleteProfileFixture()
      const base = structuredClone(fixture.snapshot)
      const boardBIdea: IdeaSummary = {
        id: 'idea-qdel-b',
        name: 'Board B',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
        lastOpenedAt: '2026-07-19T00:00:00.000Z',
      }
      const boardAIdea: IdeaSummary = {
        id: 'idea-qdel-a',
        name: 'Board A',
        createdAt: '2026-07-18T00:00:00.000Z',
        updatedAt: '2026-07-18T00:00:00.000Z',
        lastOpenedAt: '2026-07-18T00:00:00.000Z',
      }
      const askId = 'ask-qdel-b'
      const resId = 'res-qdel-b'
      const verId = 'ver-qdel-b'
      let currentSnapshot: typeof base = {
        ...base,
        activeIdeaId: boardBIdea.id,
        ideas: withSecondBoard ? [boardBIdea, boardAIdea] : [boardBIdea],
        boards: {
          [boardBIdea.id]: {
            version: 1 as const,
            cards: [
              { id: askId, kind: 'askAi' as const, agentic: true, position: { x: 0, y: 0 }, blocks: [{ id: 'aqb', text: 'Research Q' }] },
              { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
            ],
            connections: [
              { id: 'conn-qdel-b', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
            ],
            outputs: [{
              id: 'out-qdel-b',
              resultCardId: resId,
              chosenVersionId: verId,
              versions: [{ id: verId, number: 1, text: 'Base answer', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-qdel-init' }],
            }],
            runs: [{
              id: 'run-qdel-init',
              kind: 'ask' as const,
              startedAt: '2026-07-19T00:00:00.000Z',
              finishedAt: '2026-07-19T00:00:01.000Z',
              askAiCardId: askId,
              model: 'openai/gpt-4o-mini',
              usedCardIds: [askId],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Research Q',
              status: 'done' as const,
              producedVersionId: verId,
            }],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
          ...(withSecondBoard ? {
            [boardAIdea.id]: {
              version: 1 as const,
              cards: [{ id: 'note-qdel-a', kind: 'note' as const, position: { x: 0, y: 0 }, blocks: [{ id: 'nqa', text: 'Board A' }] }],
              connections: [],
              outputs: [],
              runs: [],
              intentLog: [],
              updatedAt: '2026-07-18T00:00:00.000Z',
            },
          } : {}),
        },
        modInstances: [],
      }
      const deps: ProfileGuiProjectionDependencies = {
        projectAsset() { throw new Error('not used') },
        materializeUserModTemplate() { throw new Error('not used') },
        materializeNewModInstance() { throw new Error('not used') },
      }
      let nativeGeneration = 0
      let commitHook: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => Promise<void> | void) | null = null
      let dupHook: (() => Promise<void> | void) | null = null
      const unavailable = vi.fn(async () => { throw new Error('not used') })
      const bridge = {
        runtimeProbe: unavailable,
        hydrate: vi.fn(async () => ({
          ok: true as const,
          value: {
            intentActorId: 'actor-trusted-owner',
            snapshot: currentSnapshot,
            acknowledgement: { epoch: `epoch-${currentSnapshot.revision}`, revision: currentSnapshot.revision },
          },
        })),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
          if (commitHook) await commitHook(projection)
          nativeGeneration += 1
          const merged = mergeGuiProfileSnapshot(currentSnapshot, {
            generation: nativeGeneration,
            expectedRevision: currentSnapshot.revision,
            clientTxnId: `txn-qdel-${nativeGeneration}`,
            idempotencyKey: `idem-qdel-${nativeGeneration}`,
            committedAt: new Date(Date.now() + nativeGeneration * 1000).toISOString(),
            context: {
              trustedActorId: 'actor-trusted-owner',
              ordinaryNewIdeas: [],
            },
            projection: {
              ...projection,
              profileId: currentSnapshot.profileId,
              profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
            },
          }, deps)
          currentSnapshot = merged.snapshot
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => ({
          ok: true as const,
          value: { generation: nativeGeneration, revision: currentSnapshot.revision },
        })),
        createOrdinaryIdea: vi.fn(async () => profileServiceFailure('internal')),
        duplicateIdea: vi.fn(async () => {
          if (dupHook) await dupHook()
          return profileServiceFailure('internal')
        }),
        confirmRevision: unavailable,
        status: unavailable,
        capabilities: unavailable,
        query: unavailable,
        exportPortable: unavailable,
        importIdeaClosure: unavailable,
        inspectRecovery: unavailable,
        restoreRecovery: unavailable,
      } as unknown as InstalledProfileBridge

      return {
        boardBIdea,
        boardAIdea,
        askId,
        verId,
        bridge,
        getSnapshot: () => currentSnapshot,
        setCommitHook: (hook: typeof commitHook) => { commitHook = hook },
        setDupHook: (hook: typeof dupHook) => { dupHook = hook },
      }
    }

    {
      resetGraphPersistenceForTests()
      const h = createHarness(false)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      let dupEntered!: () => void
      let releaseDup!: () => void
      const waitDup = new Promise<void>((resolve) => { dupEntered = resolve })
      h.setDupHook(async () => {
        dupEntered()
        await new Promise<void>((resolve) => { releaseDup = resolve })
      })

      const dupPromise = useGraph.getState().duplicateIdea(h.boardBIdea.id, 'Copy B')
      await waitDup
      const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)
      const ackPromise = useGraph.getState().recordCardResearchJob(h.askId, 'job-paid-qdel', h.boardBIdea.id)

      releaseDup()
      await Promise.all([dupPromise, delPromise, ackPromise])

      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().currentIdeaId).toBe(h.boardBIdea.id)
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === h.askId))?.id).toBe('job-paid-qdel')
      expect(
        researchJobOf(h.getSnapshot().boards[h.boardBIdea.id]!.cards.find((c) => c.id === h.askId))?.id,
      ).toBe('job-paid-qdel')
      const followOnCard = useGraph.getState().addCard('note', { x: 10, y: 10 })
      await persistence.flush()
      expect(useGraph.getState().saveState).toBe('saved')
      expect(h.getSnapshot().boards[h.boardBIdea.id]!.cards.some((c) => c.id === followOnCard)).toBe(true)
    }

    {
      resetGraphPersistenceForTests()
      const h = createHarness(true)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      let renamePaused = false
      let renameEntered!: () => void
      let releaseRename!: () => void
      const waitRename = new Promise<void>((resolve) => { renameEntered = resolve })
      h.setCommitHook(async (projection) => {
        if (!renamePaused && projection.ideas.some((i) => i.id === h.boardBIdea.id && i.name === 'Renamed B')) {
          renamePaused = true
          renameEntered()
          await new Promise<void>((resolve) => { releaseRename = resolve })
        }
      })

      const renamePromise = useGraph.getState().renameIdea(h.boardBIdea.id, 'Renamed B')
      await waitRename
      const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)
      const ackPromise = useGraph.getState().recordCardResearchJob(h.askId, 'job-paid-deleted', h.boardBIdea.id)

      releaseRename()
      await Promise.all([renamePromise, delPromise])
      await expect(ackPromise).rejects.toThrow(/no longer available/i)
      expect(useGraph.getState().currentIdeaId).toBe(h.boardAIdea.id)
      expect(h.getSnapshot().boards[h.boardBIdea.id]).toBeUndefined()
      expect(
        h.getSnapshot().boards[h.boardAIdea.id]!.cards.some((c) => researchJobOf(c) !== null),
      ).toBe(false)
      expect(useGraph.getState().cards.some((c) => researchJobOf(c) !== null)).toBe(false)
    }

    {
      resetGraphPersistenceForTests()
      const h = createHarness(false)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().recordCardResearchJob(h.askId, 'job-paid-settle', h.boardBIdea.id)
      const begun = useGraph.getState().beginRun(h.askId, {
        text: 'Research Q',
        model: 'openai/gpt-4o-mini',
        usedCardIds: [h.askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await persistence.flush()

      let renamePaused = false
      let renameEntered!: () => void
      let releaseRename!: () => void
      const waitRename = new Promise<void>((resolve) => { renameEntered = resolve })
      h.setCommitHook(async (projection) => {
        if (!renamePaused && projection.ideas.some((i) => i.id === h.boardBIdea.id && i.name === 'Renamed B')) {
          renamePaused = true
          renameEntered()
          await new Promise<void>((resolve) => { releaseRename = resolve })
        }
      })

      const renamePromise = useGraph.getState().renameIdea(h.boardBIdea.id, 'Renamed B')
      await waitRename
      const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)
      const settlePromise = useGraph.getState().finishRun(begun.runId, h.boardBIdea.id, {
        finalText: 'Paid report delivered after queued delete failure',
        clearResearchJob: { cardId: h.askId, expectedJobId: 'job-paid-settle' },
      })

      releaseRename()
      await Promise.all([renamePromise, delPromise, settlePromise])

      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().saveState).toBe('saved')
      expect(useGraph.getState().runs.find((r) => r.id === begun.runId)?.status).toBe('done')
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === h.askId))).toBeNull()
      const savedRun = h.getSnapshot().boards[h.boardBIdea.id]!.runs.find((r) => r.id === begun.runId)
      expect(savedRun?.status).toBe('done')
      expect(
        researchJobOf(h.getSnapshot().boards[h.boardBIdea.id]!.cards.find((c) => c.id === h.askId)),
      ).toBeNull()
      const savedVersion = h.getSnapshot().boards[h.boardBIdea.id]!.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === begun.versionId)
      expect(savedVersion?.text).toBe('Paid report delivered after queued delete failure')
    }

    {
      resetGraphPersistenceForTests()
      const h = createHarness(false)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().beginFollowUpTurn(
        h.verId,
        { id: 'fu-u-qdel', role: 'user', text: 'Follow-up Q', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
        { id: 'fu-a-qdel', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
      )

      const target = new EventTarget()
      const unregisterCheckpoint = registerProfileRendererCheckpointHandler(
        target,
        profileRendererCheckpointPersistence(),
        () => captureCurrentProfileRendererCommitState(),
      )
      try {
        let renamePaused = false
        let renameEntered!: () => void
        let releaseRename!: () => void
        const waitRename = new Promise<void>((resolve) => { renameEntered = resolve })
        h.setCommitHook(async (projection) => {
          if (!renamePaused && projection.ideas.some((i) => i.id === h.boardBIdea.id && i.name === 'Renamed B')) {
            renamePaused = true
            renameEntered()
            await new Promise<void>((resolve) => { releaseRename = resolve })
          }
        })

        const renamePromise = useGraph.getState().renameIdea(h.boardBIdea.id, 'Renamed B')
        await waitRename
        const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)
        const stopPromise = useGraph.getState().stopFollowUpMessageDurably(h.verId, 'fu-a-qdel', h.boardBIdea.id)

        releaseRename()
        await Promise.all([renamePromise, delPromise, stopPromise])

        const ackPromise = new Promise<ProfileRendererCheckpointAck>((resolve) => {
          const listener = (event: Event) => {
            const detail = (event as CustomEvent<ProfileRendererCheckpointAck>).detail
            if (detail.token === 'ckpt-qdel-stop') {
              target.removeEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, listener)
              resolve(detail)
            }
          }
          target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, listener)
        })
        target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, {
          detail: { token: 'ckpt-qdel-stop' },
        }))
        const ack = await ackPromise
        expect(ack.ok).toBe(true)

        const liveMsgs = useGraph.getState().outputs
          .flatMap((o) => o.versions)
          .find((v) => v.id === h.verId)?.followUpThread?.messages ?? []
        const savedMsgs = h.getSnapshot().boards[h.boardBIdea.id]!.outputs
          .flatMap((o) => o.versions)
          .find((v) => v.id === h.verId)?.followUpThread?.messages ?? []
        expect(liveMsgs.find((m) => m.id === 'fu-a-qdel')?.status).toBe('stopped')
        expect(savedMsgs.find((m) => m.id === 'fu-a-qdel')?.status).toBe('stopped')
        expect(savedMsgs.some((m) => m.status === 'streaming')).toBe(false)
      } finally {
        unregisterCheckpoint()
      }
    }

    {
      resetGraphPersistenceForTests()
      const h = createHarness(false)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().recordCardResearchJob(h.askId, 'job-paid-microtask', h.boardBIdea.id)
      const begun = useGraph.getState().beginRun(h.askId, {
        text: 'Research Q',
        model: 'openai/gpt-4o-mini',
        usedCardIds: [h.askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await persistence.flush()

      const settlePromise = useGraph.getState().finishRun(begun.runId, h.boardBIdea.id, {
        finalText: 'Same-tick paid report',
        clearResearchJob: { cardId: h.askId, expectedJobId: 'job-paid-microtask' },
      })
      const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)

      await Promise.all([settlePromise, delPromise])

      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().saveState).toBe('saved')
      expect(useGraph.getState().runs.find((r) => r.id === begun.runId)?.status).toBe('done')
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === h.askId))).toBeNull()
      expect(h.getSnapshot().boards[h.boardBIdea.id]!.runs.find((r) => r.id === begun.runId)?.status).toBe('done')
      expect(
        researchJobOf(h.getSnapshot().boards[h.boardBIdea.id]!.cards.find((c) => c.id === h.askId)),
      ).toBeNull()
    }
  })

  it('reconciles unresolved sole-Board deletion authority once after successor-commit busy flush for recordCardResearchJob, settleRun, and stopFollowUpMessageDurably without spinning on persistent failure', async () => {
    const createBusySuccessorHarness = () => {
      const fixture = createCompleteProfileFixture()
      const base = structuredClone(fixture.snapshot)
      const boardBIdea: IdeaSummary = {
        id: 'idea-busydel-b',
        name: 'Board B',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
        lastOpenedAt: '2026-07-19T00:00:00.000Z',
      }
      const askId = 'ask-busydel-b'
      const resId = 'res-busydel-b'
      const verId = 'ver-busydel-b'
      let currentSnapshot: typeof base = {
        ...base,
        activeIdeaId: boardBIdea.id,
        ideas: [boardBIdea],
        boards: {
          [boardBIdea.id]: {
            version: 1 as const,
            cards: [
              { id: askId, kind: 'askAi' as const, agentic: true, position: { x: 0, y: 0 }, blocks: [{ id: 'abdb', text: 'Research Q' }] },
              { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
            ],
            connections: [
              { id: 'conn-busydel-b', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
            ],
            outputs: [{
              id: 'out-busydel-b',
              resultCardId: resId,
              chosenVersionId: verId,
              versions: [{ id: verId, number: 1, text: 'Base answer', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-busydel-init' }],
            }],
            runs: [{
              id: 'run-busydel-init',
              kind: 'ask' as const,
              startedAt: '2026-07-19T00:00:00.000Z',
              finishedAt: '2026-07-19T00:00:01.000Z',
              askAiCardId: askId,
              model: 'openai/gpt-4o-mini',
              usedCardIds: [askId],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Research Q',
              status: 'done' as const,
              producedVersionId: verId,
            }],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
        },
        modInstances: [],
      }
      const deps: ProfileGuiProjectionDependencies = {
        projectAsset() { throw new Error('not used') },
        materializeUserModTemplate() { throw new Error('not used') },
        materializeNewModInstance() { throw new Error('not used') },
      }
      let nativeGeneration = 0
      let commitHook: ((projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => Promise<void> | void) | null = null
      let pendingAuth: {
        authorizationId: string
        profileId: string
        baseRevision: number
        ideaId: string
        boardId: string
        createdAt: string
        expiresAt: string
      } | null = null
      let failSuccessorFlushCount = 0
      let failHydrateAfterInitial = false
      let successorCommitted = false
      let hydrateCalls = 0
      const unavailable = vi.fn(async () => { throw new Error('not used') })
      const bridge = {
        runtimeProbe: unavailable,
        hydrate: vi.fn(async () => {
          hydrateCalls += 1
          if (failHydrateAfterInitial && hydrateCalls > 1) {
            return profileServiceFailure('busy')
          }
          return {
            ok: true as const,
            value: {
              intentActorId: 'actor-trusted-owner',
              snapshot: currentSnapshot,
              acknowledgement: { epoch: `epoch-${currentSnapshot.revision}-${hydrateCalls}`, revision: currentSnapshot.revision },
            },
          }
        }),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        createOrdinaryIdea: vi.fn(async (ideaId: string) => {
          const createdAt = new Date(Date.now() + (nativeGeneration + 1) * 1000).toISOString()
          const expiresAt = new Date(Date.parse(createdAt) + 60_000).toISOString()
          pendingAuth = {
            authorizationId: `auth-${ideaId}`,
            profileId: currentSnapshot.profileId,
            baseRevision: currentSnapshot.revision,
            ideaId,
            boardId: `board:${ideaId}`,
            createdAt,
            expiresAt,
          }
          return {
            ok: true as const,
            value: {
              ideaId,
              authorized: true as const,
              createdAt,
            },
          }
        }),
        commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
          if (commitHook) await commitHook(projection)
          nativeGeneration += 1
          const authForThisCommit = pendingAuth && projection.ideas.some((i) => i.id === pendingAuth!.ideaId)
            ? pendingAuth
            : null
          if (authForThisCommit) {
            pendingAuth = null
            successorCommitted = true
          }
          const committedAt = authForThisCommit
            ? authForThisCommit.createdAt
            : new Date(Date.now() + nativeGeneration * 1000).toISOString()
          const merged = mergeGuiProfileSnapshot(currentSnapshot, {
            generation: nativeGeneration,
            expectedRevision: currentSnapshot.revision,
            clientTxnId: `txn-busydel-${nativeGeneration}`,
            idempotencyKey: `idem-busydel-${nativeGeneration}`,
            committedAt,
            context: {
              trustedActorId: 'actor-trusted-owner',
              ordinaryNewIdeas: authForThisCommit ? [authForThisCommit] : [],
            },
            projection: {
              ...projection,
              profileId: currentSnapshot.profileId,
              profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
            },
          }, deps)
          currentSnapshot = merged.snapshot
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => {
          if (successorCommitted && failSuccessorFlushCount > 0) {
            failSuccessorFlushCount -= 1
            return profileServiceFailure('busy')
          }
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: currentSnapshot.revision },
          }
        }),
        confirmRevision: unavailable,
        status: unavailable,
        capabilities: unavailable,
        query: unavailable,
        exportPortable: unavailable,
        duplicateIdea: unavailable,
        importIdeaClosure: unavailable,
        inspectRecovery: unavailable,
        restoreRecovery: unavailable,
      } as unknown as InstalledProfileBridge

      return {
        boardBIdea,
        askId,
        verId,
        bridge,
        getSnapshot: () => currentSnapshot,
        getHydrateCalls: () => hydrateCalls,
        setCommitHook: (hook: typeof commitHook) => { commitHook = hook },
        setFailSuccessorFlushCount: (count: number) => { failSuccessorFlushCount = count },
        setFailHydrateAfterInitial: (fail: boolean) => { failHydrateAfterInitial = fail },
      }
    }

    {
      resetGraphPersistenceForTests()
      const h = createBusySuccessorHarness()
      h.setFailSuccessorFlushCount(1)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      let renamePaused = false
      let renameEntered!: () => void
      let releaseRename!: () => void
      const waitRename = new Promise<void>((resolve) => { renameEntered = resolve })
      h.setCommitHook(async (projection) => {
        if (!renamePaused && projection.ideas.some((i) => i.id === h.boardBIdea.id && i.name === 'Renamed B')) {
          renamePaused = true
          renameEntered()
          await new Promise<void>((resolve) => { releaseRename = resolve })
        }
      })

      const renamePromise = useGraph.getState().renameIdea(h.boardBIdea.id, 'Renamed B')
      await waitRename
      const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)
      const ackPromise = useGraph.getState().recordCardResearchJob(h.askId, 'job-paid-busy', h.boardBIdea.id)

      releaseRename()
      await Promise.all([renamePromise, delPromise, ackPromise])

      expect(h.getSnapshot().ideas.length).toBe(2)
      expect(
        researchJobOf(h.getSnapshot().boards[h.boardBIdea.id]!.cards.find((c) => c.id === h.askId))?.id,
      ).toBe('job-paid-busy')
      expect(useGraph.getState().profileStartupState).toBe('ready')
      expect(useGraph.getState().saveState).toBe('saved')

      await useGraph.getState().retrySave()
      await useGraph.getState().loadIdea(h.boardBIdea.id)
      expect(useGraph.getState().currentIdeaId).toBe(h.boardBIdea.id)
      expect(researchJobOf(useGraph.getState().cards.find((c) => c.id === h.askId))?.id).toBe('job-paid-busy')
      expect(useGraph.getState().saveState).toBe('saved')
    }

    {
      resetGraphPersistenceForTests()
      const h = createBusySuccessorHarness()
      h.setFailSuccessorFlushCount(1)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().recordCardResearchJob(h.askId, 'job-paid-busy-settle', h.boardBIdea.id)
      const begun = useGraph.getState().beginRun(h.askId, {
        text: 'Research Q',
        model: 'openai/gpt-4o-mini',
        usedCardIds: [h.askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await persistence.flush()

      let renamePaused = false
      let renameEntered!: () => void
      let releaseRename!: () => void
      const waitRename = new Promise<void>((resolve) => { renameEntered = resolve })
      h.setCommitHook(async (projection) => {
        if (!renamePaused && projection.ideas.some((i) => i.id === h.boardBIdea.id && i.name === 'Renamed B')) {
          renamePaused = true
          renameEntered()
          await new Promise<void>((resolve) => { releaseRename = resolve })
        }
      })

      const renamePromise = useGraph.getState().renameIdea(h.boardBIdea.id, 'Renamed B')
      await waitRename
      const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)
      const settlePromise = useGraph.getState().finishRun(begun.runId, h.boardBIdea.id, {
        finalText: 'Paid report after busy successor flush',
        clearResearchJob: { cardId: h.askId, expectedJobId: 'job-paid-busy-settle' },
      })

      releaseRename()
      await Promise.all([renamePromise, delPromise, settlePromise])

      expect(h.getSnapshot().boards[h.boardBIdea.id]!.runs.find((r) => r.id === begun.runId)?.status).toBe('done')
      expect(
        researchJobOf(h.getSnapshot().boards[h.boardBIdea.id]!.cards.find((c) => c.id === h.askId)),
      ).toBeNull()
      const savedVersion = h.getSnapshot().boards[h.boardBIdea.id]!.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === begun.versionId)
      expect(savedVersion?.text).toBe('Paid report after busy successor flush')
      await useGraph.getState().loadIdea(h.boardBIdea.id)
      expect(useGraph.getState().runs.find((r) => r.id === begun.runId)?.status).toBe('done')
      expect(useGraph.getState().saveState).toBe('saved')
    }

    {
      resetGraphPersistenceForTests()
      const h = createBusySuccessorHarness()
      h.setFailSuccessorFlushCount(1)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().beginFollowUpTurn(
        h.verId,
        { id: 'fu-u-busy', role: 'user', text: 'Follow-up Q', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
        { id: 'fu-a-busy', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
      )

      let renamePaused = false
      let renameEntered!: () => void
      let releaseRename!: () => void
      const waitRename = new Promise<void>((resolve) => { renameEntered = resolve })
      h.setCommitHook(async (projection) => {
        if (!renamePaused && projection.ideas.some((i) => i.id === h.boardBIdea.id && i.name === 'Renamed B')) {
          renamePaused = true
          renameEntered()
          await new Promise<void>((resolve) => { releaseRename = resolve })
        }
      })

      const renamePromise = useGraph.getState().renameIdea(h.boardBIdea.id, 'Renamed B')
      await waitRename
      const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)
      const stopPromise = useGraph.getState().stopFollowUpMessageDurably(h.verId, 'fu-a-busy', h.boardBIdea.id)

      releaseRename()
      await Promise.all([renamePromise, delPromise, stopPromise])

      const savedMsgs = h.getSnapshot().boards[h.boardBIdea.id]!.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === h.verId)?.followUpThread?.messages ?? []
      expect(savedMsgs.find((m) => m.id === 'fu-a-busy')?.status).toBe('stopped')
      expect(savedMsgs.some((m) => m.status === 'streaming')).toBe(false)
      expect(useGraph.getState().saveState).toBe('saved')
    }

    {
      resetGraphPersistenceForTests()
      const h = createBusySuccessorHarness()
      h.setFailSuccessorFlushCount(1)
      h.setFailHydrateAfterInitial(true)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().beginFollowUpTurn(
        h.verId,
        { id: 'fu-u-persistfail', role: 'user', text: 'Follow-up Q', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
        { id: 'fu-a-persistfail', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
      )

      let renamePaused = false
      let renameEntered!: () => void
      let releaseRename!: () => void
      const waitRename = new Promise<void>((resolve) => { renameEntered = resolve })
      h.setCommitHook(async (projection) => {
        if (!renamePaused && projection.ideas.some((i) => i.id === h.boardBIdea.id && i.name === 'Renamed B')) {
          renamePaused = true
          renameEntered()
          await new Promise<void>((resolve) => { releaseRename = resolve })
        }
      })

      const renamePromise = useGraph.getState().renameIdea(h.boardBIdea.id, 'Renamed B')
      await waitRename
      const delPromise = useGraph.getState().deleteIdea(h.boardBIdea.id)
      const stopPromise = useGraph.getState().stopFollowUpMessageDurably(h.verId, 'fu-a-persistfail', h.boardBIdea.id)

      releaseRename()
      await Promise.all([renamePromise, delPromise])
      await expect(stopPromise).rejects.toThrow(/mutation admission is closed/i)
      expect(h.getHydrateCalls()).toBe(2)
      expect(useGraph.getState().saveState).toBe('failed')
    }
  })

  it('reconciles late post-deleteIdea callbacks and shares single-flight mid-reconciliation waits across recordCardResearchJob, settleRun, and stopFollowUpMessageDurably', async () => {
    const createPostDeleteHarness = () => {
      const fixture = createCompleteProfileFixture()
      const base = structuredClone(fixture.snapshot)
      const boardBIdea: IdeaSummary = {
        id: 'idea-postdel-b',
        name: 'Board B',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
        lastOpenedAt: '2026-07-19T00:00:00.000Z',
      }
      const askId = 'ask-postdel-b'
      const resId = 'res-postdel-b'
      const verId = 'ver-postdel-b'
      let currentSnapshot: typeof base = {
        ...base,
        activeIdeaId: boardBIdea.id,
        ideas: [boardBIdea],
        boards: {
          [boardBIdea.id]: {
            version: 1 as const,
            cards: [
              { id: askId, kind: 'askAi' as const, agentic: true, position: { x: 0, y: 0 }, blocks: [{ id: 'apdb', text: 'Research Q' }] },
              { id: resId, kind: 'result' as const, position: { x: 260, y: 0 }, blocks: [] },
            ],
            connections: [
              { id: 'conn-postdel-b', from: { cardId: askId }, to: { cardId: resId }, strength: 'strong' as const, polarity: 'helps' as const, role: 'feeds' as const },
            ],
            outputs: [{
              id: 'out-postdel-b',
              resultCardId: resId,
              chosenVersionId: verId,
              versions: [{ id: verId, number: 1, text: 'Base answer', createdAt: '2026-07-19T00:00:00.000Z', fromRunId: 'run-postdel-init' }],
            }],
            runs: [{
              id: 'run-postdel-init',
              kind: 'ask' as const,
              startedAt: '2026-07-19T00:00:00.000Z',
              finishedAt: '2026-07-19T00:00:01.000Z',
              askAiCardId: askId,
              model: 'openai/gpt-4o-mini',
              usedCardIds: [askId],
              usedConnectionIds: [],
              modIds: [],
              appliedMods: [],
              compiledInstruction: 'Research Q',
              status: 'done' as const,
              producedVersionId: verId,
            }],
            intentLog: [],
            updatedAt: '2026-07-19T00:00:00.000Z',
          },
        },
        modInstances: [],
      }
      const deps: ProfileGuiProjectionDependencies = {
        projectAsset() { throw new Error('not used') },
        materializeUserModTemplate() { throw new Error('not used') },
        materializeNewModInstance() { throw new Error('not used') },
      }
      let nativeGeneration = 0
      let pendingAuth: {
        authorizationId: string
        profileId: string
        baseRevision: number
        ideaId: string
        boardId: string
        createdAt: string
        expiresAt: string
      } | null = null
      let successorCommitted = false
      let failSuccessorFlushCount = 1
      let failHydrateAfterInitial = false
      let hydrateHook: ((callIndex: number) => Promise<void> | void) | null = null
      let hydrateCalls = 0
      const unavailable = vi.fn(async () => { throw new Error('not used') })
      const bridge = {
        runtimeProbe: unavailable,
        hydrate: vi.fn(async () => {
          hydrateCalls += 1
          if (hydrateHook) await hydrateHook(hydrateCalls)
          if (failHydrateAfterInitial && hydrateCalls > 1) {
            return profileServiceFailure('busy')
          }
          return {
            ok: true as const,
            value: {
              intentActorId: 'actor-trusted-owner',
              snapshot: currentSnapshot,
              acknowledgement: { epoch: `epoch-${currentSnapshot.revision}-${hydrateCalls}`, revision: currentSnapshot.revision },
            },
          }
        }),
        ackHydration: vi.fn(async (epoch: string, revision: number) => ({
          ok: true as const,
          value: { acknowledged: true as const, epoch, revision },
        })),
        createOrdinaryIdea: vi.fn(async (ideaId: string) => {
          const createdAt = new Date(Date.now() + (nativeGeneration + 1) * 1000).toISOString()
          const expiresAt = new Date(Date.parse(createdAt) + 60_000).toISOString()
          pendingAuth = {
            authorizationId: `auth-${ideaId}`,
            profileId: currentSnapshot.profileId,
            baseRevision: currentSnapshot.revision,
            ideaId,
            boardId: `board:${ideaId}`,
            createdAt,
            expiresAt,
          }
          return {
            ok: true as const,
            value: { ideaId, authorized: true as const, createdAt },
          }
        }),
        commitGuiProjection: vi.fn(async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
          nativeGeneration += 1
          const authForThisCommit = pendingAuth && projection.ideas.some((i) => i.id === pendingAuth!.ideaId)
            ? pendingAuth
            : null
          if (authForThisCommit) {
            pendingAuth = null
            successorCommitted = true
          }
          const committedAt = authForThisCommit
            ? authForThisCommit.createdAt
            : new Date(Date.now() + nativeGeneration * 1000).toISOString()
          const merged = mergeGuiProfileSnapshot(currentSnapshot, {
            generation: nativeGeneration,
            expectedRevision: currentSnapshot.revision,
            clientTxnId: `txn-postdel-${nativeGeneration}`,
            idempotencyKey: `idem-postdel-${nativeGeneration}`,
            committedAt,
            context: {
              trustedActorId: 'actor-trusted-owner',
              ordinaryNewIdeas: authForThisCommit ? [authForThisCommit] : [],
            },
            projection: {
              ...projection,
              profileId: currentSnapshot.profileId,
              profileSettings: currentSnapshot.profileSettings as unknown as GuiProfileProjection['profileSettings'],
            },
          }, deps)
          currentSnapshot = merged.snapshot
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: merged.snapshot.revision, durable: true as const, dirty: false as const },
          }
        }),
        flush: vi.fn(async () => {
          if (successorCommitted && failSuccessorFlushCount > 0) {
            failSuccessorFlushCount -= 1
            return profileServiceFailure('busy')
          }
          return {
            ok: true as const,
            value: { generation: nativeGeneration, revision: currentSnapshot.revision },
          }
        }),
        confirmRevision: unavailable,
        status: unavailable,
        capabilities: unavailable,
        query: unavailable,
        exportPortable: unavailable,
        duplicateIdea: unavailable,
        importIdeaClosure: unavailable,
        inspectRecovery: unavailable,
        restoreRecovery: unavailable,
      } as unknown as InstalledProfileBridge

      return {
        boardBIdea,
        askId,
        verId,
        bridge,
        getSnapshot: () => currentSnapshot,
        getHydrateCalls: () => hydrateCalls,
        setHydrateHook: (hook: typeof hydrateHook) => { hydrateHook = hook },
        setFailHydrateAfterInitial: (fail: boolean) => { failHydrateAfterInitial = fail },
      }
    }

    {
      resetGraphPersistenceForTests()
      const h = createPostDeleteHarness()
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().deleteIdea(h.boardBIdea.id)
      expect(useGraph.getState().saveState).toBe('failed')

      await useGraph.getState().recordCardResearchJob(h.askId, 'job-late-postdel', h.boardBIdea.id)
      expect(
        researchJobOf(h.getSnapshot().boards[h.boardBIdea.id]!.cards.find((c) => c.id === h.askId))?.id,
      ).toBe('job-late-postdel')
      expect(useGraph.getState().saveState).toBe('saved')
      expect(h.getHydrateCalls()).toBe(2)
    }

    {
      resetGraphPersistenceForTests()
      const h = createPostDeleteHarness()
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().recordCardResearchJob(h.askId, 'job-late-settle', h.boardBIdea.id)
      const begun = useGraph.getState().beginRun(h.askId, {
        text: 'Research Q',
        model: 'openai/gpt-4o-mini',
        usedCardIds: [h.askId],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
      })
      await persistence.flush()

      await useGraph.getState().deleteIdea(h.boardBIdea.id)
      expect(useGraph.getState().saveState).toBe('failed')

      await useGraph.getState().finishRun(begun.runId, h.boardBIdea.id, {
        finalText: 'Late settled report after post-delete reconcile',
        clearResearchJob: { cardId: h.askId, expectedJobId: 'job-late-settle' },
      })
      expect(h.getSnapshot().boards[h.boardBIdea.id]!.runs.find((r) => r.id === begun.runId)?.status).toBe('done')
      expect(
        researchJobOf(h.getSnapshot().boards[h.boardBIdea.id]!.cards.find((c) => c.id === h.askId)),
      ).toBeNull()
      expect(useGraph.getState().saveState).toBe('saved')
      expect(h.getHydrateCalls()).toBe(2)
    }

    {
      resetGraphPersistenceForTests()
      const h = createPostDeleteHarness()
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().beginFollowUpTurn(
        h.verId,
        { id: 'fu-u-late', role: 'user', text: 'Follow-up Q', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
        { id: 'fu-a-late', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
      )

      await useGraph.getState().deleteIdea(h.boardBIdea.id)
      expect(useGraph.getState().saveState).toBe('failed')

      await useGraph.getState().stopFollowUpMessageDurably(h.verId, 'fu-a-late', h.boardBIdea.id)
      const savedMsgs = h.getSnapshot().boards[h.boardBIdea.id]!.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === h.verId)?.followUpThread?.messages ?? []
      expect(savedMsgs.find((m) => m.id === 'fu-a-late')?.status).toBe('stopped')
      expect(savedMsgs.some((m) => m.status === 'streaming')).toBe(false)
      expect(useGraph.getState().saveState).toBe('saved')
      expect(h.getHydrateCalls()).toBe(2)
    }

    {
      resetGraphPersistenceForTests()
      const h = createPostDeleteHarness()
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().beginFollowUpTurn(
        h.verId,
        { id: 'fu-u-peer', role: 'user', text: 'Peer Q', createdAt: '2026-07-19T00:02:00.000Z', status: 'complete' },
        { id: 'fu-a-peer', role: 'assistant', text: '', createdAt: '2026-07-19T00:02:00.000Z', status: 'streaming' },
      )

      await useGraph.getState().deleteIdea(h.boardBIdea.id)
      expect(useGraph.getState().saveState).toBe('failed')

      let reconcileHydrateEntered!: () => void
      let releaseReconcileHydrate!: () => void
      const waitReconcileHydrate = new Promise<void>((resolve) => { reconcileHydrateEntered = resolve })
      h.setHydrateHook(async (callIndex) => {
        if (callIndex === 2) {
          reconcileHydrateEntered()
          await new Promise<void>((resolve) => { releaseReconcileHydrate = resolve })
        }
      })

      const ackPromise = useGraph.getState().recordCardResearchJob(h.askId, 'job-peer-reconcile', h.boardBIdea.id)
      await waitReconcileHydrate

      const peerStopPromise = useGraph.getState().stopFollowUpMessageDurably(h.verId, 'fu-a-peer', h.boardBIdea.id)
      releaseReconcileHydrate()

      await Promise.all([ackPromise, peerStopPromise])

      expect(h.getHydrateCalls()).toBe(2)
      expect(
        researchJobOf(h.getSnapshot().boards[h.boardBIdea.id]!.cards.find((c) => c.id === h.askId))?.id,
      ).toBe('job-peer-reconcile')
      const savedMsgs = h.getSnapshot().boards[h.boardBIdea.id]!.outputs
        .flatMap((o) => o.versions)
        .find((v) => v.id === h.verId)?.followUpThread?.messages ?? []
      expect(savedMsgs.find((m) => m.id === 'fu-a-peer')?.status).toBe('stopped')
      expect(useGraph.getState().saveState).toBe('saved')
    }

    {
      resetGraphPersistenceForTests()
      const h = createPostDeleteHarness()
      h.setFailHydrateAfterInitial(true)
      const persistence = createProfileRendererPersistence(h.bridge)
      configureGraphPersistence({ kind: 'packaged-profile', persistence })
      useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
      await useGraph.getState().hydrate()

      await useGraph.getState().deleteIdea(h.boardBIdea.id)
      expect(useGraph.getState().saveState).toBe('failed')

      await expect(
        useGraph.getState().recordCardResearchJob(h.askId, 'job-late-persistfail', h.boardBIdea.id),
      ).rejects.toThrow(/mutation admission is closed/i)
      expect(h.getHydrateCalls()).toBe(2)
      expect(useGraph.getState().saveState).toBe('failed')
    }
  })
})

describe('an update that waits for a file operation', () => {
  beforeEach(resetGraphPersistenceForTests)
  afterEach(resetGraphPersistenceForTests)

  it.each([
    ['a backup', 'exportPortable', () => useGraph.getState().exportFullBackup()],
    ['an export', 'exportIdeaClosure', () => useGraph.getState().exportIdea(IDEA.id)],
    ['an import', 'importIdeaClosure', () => useGraph.getState().importIdeaFromNative()],
    ['a restore', 'restorePortableBackup', () => useGraph.getState().restoreFullBackupFromNative()],
  ] as const)('is held from the press to the end of %s', async (_case, name, press) => {
    let cancelDialog!: () => void
    configure(fakePersistence({
      [name]: vi.fn(() => new Promise((resolve) => { cancelDialog = () => resolve({ cancelled: true }) })),
    }))
    expect(restartHold()).toBeUndefined()
    const operation = press()
    expect(restartHold()).toBe('file')
    await vi.waitFor(() => expect(cancelDialog).toBeDefined())
    expect(restartHold()).toBe('file')
    cancelDialog()
    expect(await operation).toBe(false)
    expect(restartHold()).toBeUndefined()
  })
})

describe('a full backup restore that the user cancels in the file picker', () => {
  beforeEach(resetGraphPersistenceForTests)
  afterEach(resetGraphPersistenceForTests)

  it('still deletes the Boards that the user deleted', async () => {
    const deleteIdea = vi.fn(async () => hydration())
    let cancelPicker!: () => void
    configure(fakePersistence({
      deleteIdea,
      restorePortableBackup: vi.fn(() => new Promise<{ cancelled: true }>((resolve) => {
        cancelPicker = () => resolve({ cancelled: true })
      })),
    }))
    useGraph.setState({ ideas: ['idea-main', 'waiting', 'staged'].map((id) => ({ ...IDEA, id })) })
    await useGraph.getState().stageIdeaDelete('staged')
    const restore = useGraph.getState().restoreFullBackupFromNative()
    const waitingDelete = useGraph.getState().deleteIdea('waiting')
    await vi.waitFor(() => expect(cancelPicker).toBeDefined())
    expect(deleteIdea).not.toHaveBeenCalled()

    cancelPicker()
    expect(await restore).toBe(false)
    await waitingDelete
    await useGraph.getState().commitStagedIdeaDelete()

    expect(deleteIdea.mock.calls).toEqual([
      ['waiting', { inOneSave: false }],
      ['staged', { inOneSave: false }],
    ])
  })

  it('ends a copy that waits for an agent edit when saving stops for good', async () => {
    const duplicateIdea = vi.fn(async () => { throw new Error('Saving stopped') })
    configure(fakePersistence({
      duplicateIdea,
      waitForProfileOperation: () => Promise.reject(new Error('Saving stopped')),
    }))
    useGraph.setState({ ideas: [IDEA] })

    await useGraph.getState().duplicateIdea(IDEA.id, 'Copy')

    expect(duplicateIdea).toHaveBeenCalledOnce()
    expect(useGraph.getState().saveState).toBe('failed')
  })

  it.each([
    ['during', true],
    ['after', false],
  ])('shows a failed save, but a finished backup, when saving the text typed during it fails %s the backup', async (_when, during) => {
    const schedule = vi.fn(() => 1)
    configure(fakePersistence({
      schedule,
      exportPortable: vi.fn(async () => {
        useGraph.getState().setCardText('note', 'Typed')
        schedule.mockImplementation(() => { throw new Error('This text cannot be saved') })
        if (during) await vi.waitFor(() => expect(useGraph.getState().saveState).toBe('failed'), 2_000)
        return { missingFiles: 0 } as never
      }),
    }))
    useGraph.setState({
      ideas: [IDEA],
      cards: [{ id: 'note', kind: 'note', blocks: [{ id: 'line', text: '' }], position: { x: 0, y: 0 } }],
    })

    expect(await useGraph.getState().exportFullBackup()).toBe(true)
    expect(useGraph.getState().saveState).toBe('saving')
    await vi.waitFor(() => expect(useGraph.getState().saveState).toBe('failed'), 2_000)
    expect(schedule).toHaveBeenCalled()
  })

  it('starts no restore during a backup, also not later', async () => {
    let cancelBackup!: () => void
    const restorePortableBackup = vi.fn(async () => ({ cancelled: true as const }))
    const restoreRecovery = vi.fn()
    configure(fakePersistence({
      exportPortable: vi.fn(() => new Promise<{ cancelled: true }>((resolve) => {
        cancelBackup = () => resolve({ cancelled: true })
      })),
      restorePortableBackup,
      restoreRecovery,
    }))
    const backup = useGraph.getState().exportFullBackup()

    expect(await useGraph.getState().restoreFullBackupFromNative()).toBe('busy')
    expect(await useGraph.getState().restoreEarlierCopy('copy')).toBe('busy')

    cancelBackup()
    await backup
    expect(restorePortableBackup).not.toHaveBeenCalled()
    expect(restoreRecovery).not.toHaveBeenCalled()
  })

  it('starts no import while the restore waits for a rename', async () => {
    let finishRename!: () => void
    const importIdeaClosure = vi.fn(async () => ({ cancelled: true as const }))
    const restorePortableBackup = vi.fn(async () => ({ cancelled: true as const }))
    configure(fakePersistence({
      importIdeaClosure,
      restorePortableBackup,
      renameIdea: vi.fn(() => new Promise<ProfileRendererHydration>((resolve) => {
        finishRename = () => resolve(hydration())
      })),
    }))
    useGraph.setState({ ideas: [IDEA] })
    const rename = useGraph.getState().renameIdea(IDEA.id, 'Renamed')
    await vi.waitFor(() => expect(finishRename).toBeDefined())
    const restore = useGraph.getState().restoreFullBackupFromNative()

    expect(await useGraph.getState().importIdeaFromNative()).toBe('busy')
    expect(importIdeaClosure).not.toHaveBeenCalled()
    expect(restorePortableBackup).not.toHaveBeenCalled()

    finishRename()
    await rename
    await restore
    expect(restorePortableBackup).toHaveBeenCalledOnce()
    await useGraph.getState().importIdeaFromNative()
    expect(importIdeaClosure).toHaveBeenCalledOnce()
  })
})
