import { canBeAiConnection, withoutAiParticipant, type WireRole } from './aiConnection'
import { aiWireWouldOverfillRoom } from './aiRoomCapacity'
import { create } from 'zustand'
import { withRunsLeftRunningEnded } from './store/endedRuns'
import {
  migrateRoomWires,
  roomParticipants,
  settleInterruptedAsk,
  withOwnAi,
  withoutAi,
} from '../brain/askMode'
import { isAiProvider, type AiProvider } from '../brain/aiProviderTypes'
import { CARD_CLI_REASONING_SETTING, cardAiProvider } from '../brain/cardAiSettings'
import { withConversationProviders } from '../brain/conversationProviderIdentity'
import { flattenTranscript } from '../brain/transcript'
import type { SettingsEnvelope } from '../persistence/settingsEnvelope'
import { foreignBoardAiSettings } from './boardAiSettings'
import { newId } from '../shared/ids'
import { isProfileReviewExecution } from '../shared/profileReviewPolicy'
import { chosenVersion } from './graphHelpers'
import { migrateLegacyHighlights } from './highlights'
import { makeSavedBoard, type StorageStatus } from './save'
import { graphIndexForBoard, type BoardGraphIndex } from './graphIndex'
import {
  nearestReasoningEffort,
  type BoardAiSettings,
  type CompactionSummary,
  type Card,
  type Connection,
  type Highlight,
  type HighlightTag,
  type ConnectionGroupMode,
  type ConnectionPolarity,
  type ConnectionStrength,
  type IdeaSummary,
  type IntentLogEvent,
  type IntentLogEventDraft,
  type Output,
  type OutputVersion,
  type RunRecord,
  type SavedBoard,
  type ReasoningEffort,
} from './types'
import {
  captureCommitPatches,
  findDraftItem,
  type BoardCommitState,
  type CommitResult,
  type UndoEntry,
} from './commitFunnel'
import type { BoardChangeEmission } from './boardChange'
import { planConnectionAddition } from './connectionAddition'
import type {
  ProfileRendererAuthoritativeApplyResult,
  ProfileRendererAuthoritativeUpdate,
  ProfileRendererHydration,
  ProfileRendererPersistenceSelection,
} from './profileRendererPersistence'
import type { ProfileRecoveryPointSummary } from '../persistence/profileServiceContract'
import { createResultCardFor, feedsConnection, repairAskToAskConnections } from './resultRouting'
import type {
  IdeaVisualPreview,
  Selection,
  CanvasTool,
  CardFocusRequest,
  SaveState,
  ProfileStartupState,
  Settings,
  CardClipboard,
  PackagedProfileCaptureTiming,
  StartRunFields,
} from './store/types'
import {
  packagedDeletingIds,
  packagedInFlightDeleteIds,
  sessionModOrigins,
  stagedModOrigins,
  shared,
} from './store/sharedState'
import {
  loadSettings,
  settingsWithResolvedBoardAiSettings,
  hasLinkupKey,
  boardAiSettingsFrom,
  normalizeAiSettings,
  stripDeviceOpenRouterCatalog,
} from './store/aiSettings'
import { createBackgroundWrites } from './store/backgroundWrites'
import { createBoardCatalogActions, type BoardCatalogActions } from './store/boardCatalog'
import { createBoardCommits } from './store/boardCommits'
import {
  settleBoardFollowUps,
  normalizeCardMods,
  normalizeIntentLogCardMods,
} from './store/boardNormalization'
import { createBoardSaving } from './store/boardSaving'
import { createBoardTransferActions, type BoardTransferActions } from './store/boardTransfer'
import { createCardAiActions, type CardAiActions } from './store/cardAi'
import { cloneForLog } from './store/cardHelpers'
import { createCardLayoutActions, type CardLayoutActions } from './store/cardLayout'
import { createCardActions, type CardActions } from './store/cards'
import { unmarkPackagedBoardDeleting } from './store/catalogQueue'
import { createConnectionChanges } from './store/connectionChanges'
import {
  planConnectionContextOrders,
  contextOrderNormalizationEvents,
  applyContextOrderNormalization,
  reorderedContextSlots,
} from './store/contextOrders'
import { createConversationRunActions, type ConversationRunActions } from './store/conversationRuns'
import { createCredentialActions, type CredentialActions } from './store/credentials'
import { createDurableCommits } from './store/durableCommits'
import {
  createFollowUpDestinations,
  createFollowUpActions,
  type FollowUpActions,
} from './store/followUps'
import { createGroupActions, type GroupActions } from './store/groups'
import { createHighlightActions, type HighlightActions } from './store/highlightActions'
import { deriveIdeaVisualPreview } from './store/ideaPreviews'
import { createModActions, type ModActions } from './store/mods'
import { createProfileAuthority } from './store/profileAuthority'
import {
  deferPackagedProfileState,
  holdTextForSave,
  schedulePackagedProfileState,
  advancePackagedBoardActivationEpoch,
  cancelDeferredPackagedProfileCapture,
} from './store/profileCapture'
import {
  rendererRequestsPackagedProfile,
  packagedProfilePersistence,
  currentPersistenceKind,
} from './store/profileSession'
import { cloneAiAccessPhases, createRunActions, type RunActions } from './store/runs'
import { createRunSettlement, versionChosenBeforeRun } from './store/runSettlement'
import { createSaveRecoveryActions, type SaveRecoveryActions } from './store/saveRecovery'
import { createProfileRoom, type ProfileRoomActions, type ProfileRoomNotice } from './store/profileRoom'
import { createSelectionActions, type SelectionActions } from './store/selection'
import { createSettingsActions, type SettingsActions } from './store/settings'
import { createUndoActions, type UndoActions } from './store/undo'
import {
  authorityChangedAnyBoardCollection,
  rebaseUndoStackForAuthoritativeUpdate,
  undoStackAfterAgentChange,
} from './store/undoRebase'

export type {
  SaveState,
  IdeaVisualPreviewCard,
  IdeaVisualPreviewConnection,
  IdeaVisualPreview,
  ProfileStartupState,
  Selection,
  CanvasTool,
  CardFocusRequest,
  SettleRunOptions,
} from './store/types'
export { settleBoardSnapshotForDuplicate } from './store/boardNormalization'
export { registerFollowUpStreamStopper } from './store/followUps'
export { registerConversationStopper } from './store/restoredRuns'
export {
  PACKAGED_PROFILE_CAPTURE_QUIET_MS,
  PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS,
  captureCurrentProfileRendererCommitState,
  profileRendererCheckpointPersistence,
  applyProfileRendererSaveStatus,
  configureGraphPersistence,
  resetGraphPersistenceForTests,
} from './store/profileCapture'
export { deriveIdeaVisualPreview } from './store/ideaPreviews'
export { linkupKeyOf, hasLinkupKey } from './store/aiSettings'
export { configureGraphApiCredential } from './store/credentials'
export { closedBoard } from './store/profileSession'
export {
  isActiveBoardReplacing,
  isProfileMutationAdmitted,
  registerLiveTextFlusher,
  waitForActiveProfileTransition,
  freezeProfileRendererMutationAdmissionForUpdate,
} from './store/profileTransitions'

const DEFAULT_CANVAS_TOOL: CanvasTool = 'select'

export type GraphState = {
  cards: Card[]
  connections: Connection[]
  outputs: Output[]
  runs: RunRecord[]
  highlights: Highlight[]
  highlightTags: HighlightTag[]
  compactionSummaries: CompactionSummary[]
  intentLog: IntentLogEvent[]
  boardSettings: SettingsEnvelope | undefined
  foreignAiSettings: SettingsEnvelope
  lastBoardChange: BoardChangeEmission | null
  boardChangeSeq: number

  ideas: IdeaSummary[]
  ideaVisualPreviews: Record<string, IdeaVisualPreview>
  currentIdeaId: string | null
  selection: Selection
  selectedCardIds: string[]
  connectionEditorId: string | null
  connectionPulse: { connectionId: string; seq: number } | null
  connectionFlip: { connectionId: string; fromPolarity: ConnectionPolarity; seq: number } | null
  activeTool: CanvasTool
  activeHighlightTagId: string | null
  highlightsPanelOpen: boolean
  cardFocusRequest: CardFocusRequest | null
  undoStack: UndoEntry[]
  redoStack: UndoEntry[]
  saveState: SaveState
  lastSavedAt: string | null
  storageStatus: StorageStatus | null
  hydrated: boolean
  persistenceKind: ProfileRendererPersistenceSelection['kind']
  profileStartupState: ProfileStartupState
  profileStartupError: string | null
  profileStartupErrorKind: 'restore' | 'restore-backup' | 'start-fresh' | 'too-large' | null
  profileRoomNotice: ProfileRoomNotice | null
  undoNoticeId: string | null
  nativeTransferError: 'import' | 'restore' | null
  filesMissingFromExport: number
  recoveryCandidates: readonly ProfileRecoveryPointSummary[]
  restoringRecoveryCandidateId: string | null
  startingFreshProfile: boolean
  settings: Settings
  keyPromptOpen: boolean
  settingsIntent?: 'general' | 'keys' | 'ai'
  linkupKeyPresent: boolean
  apiKeyLocked: boolean
  linkupKeyLocked: boolean
  ideaManagerOpen: boolean
  pendingIdeaDelete: Readonly<{ id: string; name: string }> | null
  cardClipboard: CardClipboard | null

  addConnection: (fromCardId: string, toCardId: string) => boolean
  setConnectionStrength: (id: string, strength: ConnectionStrength) => void
  setConnectionAsAi: (id: string, model: string, provider?: AiProvider, effort?: ReasoningEffort) => void
  clearConnectionAsAi: (id: string) => void
  removeAskParticipant: (askId: string, participantId: string) => void
  setConnectionAiModel: (id: string, model: string, provider?: AiProvider, effort?: ReasoningEffort) => void
  setConnectionRole: (id: string, role: WireRole) => void
  setConnectionGroupMode: (id: string, mode: ConnectionGroupMode) => void
  setConnectionReason: (id: string, reason: string | undefined) => void
  reorderContextItems: (connectionIds: string[]) => CommitResult
  deleteConnection: (id: string) => void
  deleteConnections: (ids: string[]) => void

  commit: (
    label: string,
    updater: (draft: BoardCommitState) => void,
    events: IntentLogEventDraft[],
  ) => CommitResult
  applyAuthoritativeProfileUpdate: (
    update: ProfileRendererAuthoritativeUpdate,
  ) => ProfileRendererAuthoritativeApplyResult

  snapshot: () => SavedBoard

  graph: () => BoardGraphIndex
  flushBackgroundIdeaWrites: (ideaId?: string | null) => Promise<void>
}
  & UndoActions
  & BoardCatalogActions
  & BoardTransferActions
  & SaveRecoveryActions
  & ProfileRoomActions
  & CardActions
  & CardAiActions
  & CardLayoutActions
  & GroupActions
  & ModActions
  & SelectionActions
  & HighlightActions
  & CredentialActions
  & SettingsActions
  & RunActions
  & FollowUpActions
  & ConversationRunActions

function normalizeBoardForRuntime(board: SavedBoard, liveCard?: (id: string) => Card | undefined): SavedBoard {
  const base = withRunsLeftRunningEnded(migrateRoomWires(makeSavedBoard(board)))
  const { cards, highlights, highlightTags } = migrateLegacyHighlights(base)
  const outputs = settleBoardFollowUps(base.outputs)
  return repairAskToAskConnections({
    ...base,
    cards: normalizeCardMods(cards).map(card => settleInterruptedAsk(card, liveCard?.(card.id))),
    intentLog: normalizeIntentLogCardMods(base.intentLog ?? []),
    highlights,
    highlightTags,
    outputs,
  })
}

function boardWithResolvedAiSettings(board: SavedBoard, fallback: BoardAiSettings): SavedBoard {
  const normalized = normalizeBoardForRuntime(board)
  const resolved = normalizeAiSettings(normalized.aiSettings, fallback)
  const { systemPrompt, ...rest } = resolved
  const persisted = stripDeviceOpenRouterCatalog(rest)
  return { ...normalized, aiSettings: systemPrompt ? { ...persisted, systemPrompt } : persisted }
}

export const useGraph = create<GraphState>((set, get) => {
  const initialSettings = loadSettings(!rendererRequestsPackagedProfile())

  const saving = createBoardSaving(get)
  const { profileMutationAdmitted, captureBrowserDevelopmentSave } = saving

  const persist = (captureTiming: PackagedProfileCaptureTiming = 'immediate') => {
    if (!get().hydrated || !get().currentIdeaId) return true
    const profilePersistence = packagedProfilePersistence()
    if (!profilePersistence) {
      const source = captureBrowserDevelopmentSave()
      if (!source) return true
      shared.debouncedSave?.(source)
      return true
    }
    if (shared.activeCandidateCommitCount > 0) {
      shared.deferredLivePersistWhileCandidateActive = true
      return true
    }
    try {
      if (shared.packagedReconciling || (get().currentIdeaId !== null && packagedDeletingIds.has(get().currentIdeaId!))) {
        return true
      }
      const waitForSave = captureTiming === 'after-current-save' && get().saveState === 'saving'
      if (captureTiming === 'routine-quiet' || waitForSave) {
        deferPackagedProfileState(profilePersistence, () => set({ saveState: 'failed' }))
        if (waitForSave) holdTextForSave(persist)
      } else {
        schedulePackagedProfileState(profilePersistence)
      }
      return true
    } catch {
      set({ saveState: 'failed' })
      return false
    }
  }

  const followUpDestinations = createFollowUpDestinations(get)
  const { stopCurrentBoardFollowUps, followUpsLosingAuthoritativeDestination } = followUpDestinations

  const replaceBoard = (board: SavedBoard) => {
    stopCurrentBoardFollowUps()
    const normalized = normalizeBoardForRuntime(board)
    const highlightTags = normalized.highlightTags ?? []
    return {
      cards: normalized.cards,
      connections: normalized.connections,
      outputs: normalized.outputs,
      runs: normalized.runs,
      highlights: normalized.highlights ?? [],
      highlightTags,
      intentLog: normalized.intentLog ?? [],
      compactionSummaries: normalized.compactionSummaries ?? [],
      boardSettings: normalized.settings,
      foreignAiSettings: foreignBoardAiSettings(normalized.aiSettings),
      lastBoardChange: null,
      boardChangeSeq: 0,
      selection: null,
      selectedCardIds: [],
      connectionEditorId: null,
      connectionPulse: null,
      connectionFlip: null,
      activeTool: DEFAULT_CANVAS_TOOL,
      activeHighlightTagId: highlightTags[0]?.id ?? null,
      highlightsPanelOpen: false,
      cardFocusRequest: null,
      undoStack: [],
      undoNoticeId: null,
      redoStack: [],
      cardClipboard: null,
    }
  }

  const replaceBoardWithSettings = (board: SavedBoard) => ({
    ...replaceBoard(board),
    settings: settingsWithResolvedBoardAiSettings(get().settings, board.aiSettings),
  })

  const authority = createProfileAuthority(set, get, { replaceBoard, boardWithResolvedAiSettings })
  const { rendererStateMatchesHydration, rememberAutoSizedCards } = authority

  const rebaseIntentSuffix = (
    suffix: readonly IntentLogEvent[],
    floorAt: string,
    floorSeq: number,
  ): IntentLogEvent[] => {
    let floorMs = Date.parse(floorAt)
    let nextSeq = floorSeq
    return suffix.map((event) => {
      const eventMs = Date.parse(event.at)
      const rebasedAt = Number.isFinite(floorMs) && (!Number.isFinite(eventMs) || eventMs < floorMs)
        ? new Date(floorMs).toISOString()
        : event.at
      if (Number.isFinite(eventMs) && (!Number.isFinite(floorMs) || eventMs >= floorMs)) {
        floorMs = eventMs
      }
      nextSeq += 1
      const rebasedSeq = typeof event.seq === 'number' && Number.isFinite(event.seq) && event.seq >= nextSeq
        ? event.seq
        : nextSeq
      nextSeq = rebasedSeq
      if (rebasedAt === event.at && rebasedSeq === event.seq) {
        return event
      }
      return {
        ...event,
        at: rebasedAt,
        seq: rebasedSeq,
      }
    })
  }

  const appendStampedEvents = (
    s: GraphState,
    stamped: IntentLogEvent[],
    insertAt?: number,
  ) => {
    if (!stamped.length) return null
    const rebased = insertAt !== undefined && insertAt < s.intentLog.length
      ? (() => {
          const prefix = s.intentLog.slice(0, insertAt)
          let maxPrefixSeq = 0
          for (const event of prefix) {
            if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
              maxPrefixSeq = Math.max(maxPrefixSeq, event.seq)
            }
          }
          for (const event of stamped) {
            if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
              maxPrefixSeq = Math.max(maxPrefixSeq, event.seq)
            }
          }
          const suffix = rebaseIntentSuffix(
            s.intentLog.slice(insertAt),
            stamped[stamped.length - 1]!.at,
            maxPrefixSeq,
          )
          return [...prefix, ...stamped, ...suffix]
        })()
      : null
    return { intentLog: rebased ?? [...s.intentLog, ...stamped] }
  }

  const eventsAfterAuthoritativeUpdate = (stamped: readonly IntentLogEvent[]): IntentLogEvent[] => {
    const { intentLog } = get()
    return rebaseIntentSuffix(
      stamped,
      intentLog[intentLog.length - 1]?.at ?? '',
      intentLog.reduce((highest, event) => Math.max(highest, event.seq ?? 0), 0),
    )
  }

  const commits = createBoardCommits(set, get, { ...saving, persist, appendStampedEvents })
  const { boardCommitState, boardChangePatch, boardChangeFor, commit, commitPublic } = commits

  const boardCommitStateFromHydration = (
    hydration: ProfileRendererHydration,
  ): BoardCommitState => {
    const board = normalizeBoardForRuntime(hydration.board)
    return {
      cards: board.cards,
      connections: board.connections,
      outputs: board.outputs,
      runs: board.runs,
      highlights: board.highlights ?? [],
      highlightTags: board.highlightTags ?? [],
      compactionSummaries: board.compactionSummaries ?? [],
    }
  }

  const applyAuthoritativeProfileUpdate = (
    update: ProfileRendererAuthoritativeUpdate,
  ): ProfileRendererAuthoritativeApplyResult => {
    if (!Number.isSafeInteger(update.previousRevision)
      || update.previousRevision < 0
      || !Number.isSafeInteger(update.revision)
      || update.revision <= update.previousRevision) {
      return Object.freeze({ status: 'stale' as const, revision: update.previousRevision })
    }
    const currentId = get().currentIdeaId
    const retiringDeletedActiveBoard = currentId !== null
      && packagedDeletingIds.has(currentId)
      && !update.next.ideas.some((idea) => idea.id === currentId)
    if (!retiringDeletedActiveBoard && !rendererStateMatchesHydration(update.previous)) {
      return Object.freeze({ status: 'blocked' as const, revision: update.previousRevision })
    }

    const liveGraph = currentId === update.next.idea.id ? get().graph() : undefined
    const normalized = normalizeBoardForRuntime(update.next.board, id => liveGraph?.cardById(id))
    for (const card of normalized.cards) {
      if (card.modV2 && !update.next.modOrigins[card.id]) {
        return Object.freeze({ status: 'blocked' as const, revision: update.previousRevision })
      }
    }
    const base = boardCommitState()
    const { next, forwardPatches } = captureCommitPatches(base, (draft) => {
      draft.cards = normalized.cards
      draft.connections = normalized.connections
      draft.outputs = normalized.outputs
      draft.runs = normalized.runs
      draft.highlights = normalized.highlights ?? []
      draft.highlightTags = normalized.highlightTags ?? []
      draft.compactionSummaries = normalized.compactionSummaries ?? []
    })
    const emission = boardChangeFor('external-authority', base, next, forwardPatches, {
      label: 'Apply authoritative Profile revision',
    })
    const authoritativeBefore = boardCommitStateFromHydration(
      update.authoritativeTransition.previous,
    )
    const authoritativeAfter = boardCommitStateFromHydration(
      update.authoritativeTransition.next,
    )
    const authoritativeBoardChanged = authorityChangedAnyBoardCollection(
      authoritativeBefore,
      authoritativeAfter,
    )
    const switchingIdea = update.next.idea.id !== get().currentIdeaId
    if (switchingIdea) {
      advancePackagedBoardActivationEpoch()
    }
    const nextSurvivingIds = new Set(update.next.ideas.map((idea) => idea.id))
    for (const deletingId of [...packagedDeletingIds]) {
      if (!nextSurvivingIds.has(deletingId)) unmarkPackagedBoardDeleting(deletingId)
    }
    if (shared.packagedCatalogReconcileRequired && packagedInFlightDeleteIds.size === 0) {
      shared.packagedCatalogReconcileRequired = false
      for (const deletingId of [...packagedDeletingIds]) {
        if (!packagedInFlightDeleteIds.has(deletingId)) unmarkPackagedBoardDeleting(deletingId)
      }
    }
    const undoStack = switchingIdea
      ? []
      : undoStackAfterAgentChange(
          get().undoStack,
          base,
          next,
          authoritativeBefore,
          authoritativeAfter,
          authoritativeBoardChanged,
        )
    const redoStack = switchingIdea
      ? []
      : rebaseUndoStackForAuthoritativeUpdate(
          get().redoStack,
          'redo',
          base,
          next,
          authoritativeBefore,
          authoritativeAfter,
          authoritativeBoardChanged,
        )

    const followUpsLosingAuthority = followUpsLosingAuthoritativeDestination(
      normalized,
      update.next.idea.id,
    )
    if (followUpsLosingAuthority.length > 0) {
      shared.stopLiveFollowUpStreams(followUpsLosingAuthority)
    }
    stagedModOrigins.clear()
    shared.authoritativeUpdateCount += 1
    cancelDeferredPackagedProfileCapture()
    for (const [modId, origin] of Object.entries(update.next.modOrigins)) {
      sessionModOrigins.set(modId, origin)
    }
    rememberAutoSizedCards(update.authoritativeTransition.next.board)
    set((state) => {
      const survivingIds = new Set(update.next.ideas.map((idea) => idea.id))
      const nextPreviews: Record<string, IdeaVisualPreview> = {}
      for (const [ideaId, preview] of Object.entries(state.ideaVisualPreviews)) {
        if (survivingIds.has(ideaId)) nextPreviews[ideaId] = preview
      }
      nextPreviews[update.next.idea.id] = deriveIdeaVisualPreview(normalized)
      return {
        ...next,
        intentLog: normalized.intentLog ?? [],
        boardSettings: normalized.settings,
        foreignAiSettings: foreignBoardAiSettings(normalized.aiSettings),
        settings: settingsWithResolvedBoardAiSettings(
          state.settings,
          normalized.aiSettings,
          update.next.userModTemplates,
        ),
        ideas: [...update.next.ideas],
        ideaVisualPreviews: nextPreviews,
        currentIdeaId: update.next.idea.id,
        saveState: 'saved',
        ...(switchingIdea ? { lastSavedAt: null } : {}),
        undoStack,
        redoStack,
        ...boardChangePatch(state, emission),
      }
    })
    return Object.freeze({ status: 'applied' as const, revision: update.revision })
  }

  shared.graphProfileAuthoritativeApplier = applyAuthoritativeProfileUpdate

  const connectionChanges = createConnectionChanges(set, get, commits)
  const { commitConnectionReplacement, beginConnectionPulse, beginConnectionFlip } = connectionChanges

  const background = createBackgroundWrites(set, get, { ...saving, ...authority, ...commits })
  const { flushPendingBackgroundBoardWrites } = background

  const durable = createDurableCommits(set, get, {
    ...saving,
    ...authority,
    ...commits,
    ...background,
    persist,
    appendStampedEvents,
    eventsAfterAuthoritativeUpdate,
  })

  const settlement = createRunSettlement(set, get, {
    ...saving,
    ...authority,
    ...commits,
    ...background,
    ...durable,
  })

  const startRun = (
    sourceCardId: string,
    kind: RunRecord['kind'],
    fields: StartRunFields,
  ): { runId: string; versionId: string; outputId: string; resultCardId: string; createdResultCard: boolean } => {
    if (!profileMutationAdmitted()) {
      throw new Error('Cannot start a run while the active Board is changing')
    }
    const runId = newId('run')
    const versionId = newId('ver')
    const now = new Date().toISOString()
    const index = get().graph()
    const aiAccessPhases = cloneAiAccessPhases(fields.aiAccessPhases)

    let createdResultCard: Card | undefined
    let createdResultConnection: Connection | undefined
    let normalizedResultSlots: Map<string, number> | undefined
    let normalizedResultEvents: Extract<IntentLogEventDraft, { type: 'connection.changed' }>[] = []
    let resultCardId = sourceCardId
    if (kind !== 'groupDigest') {
      let resultCard = index.resultCardFor(sourceCardId)
      if (!resultCard) {
        const ensured = createResultCardFor(
          get().cards,
          sourceCardId,
          fields.resultPlacementContext,
        )
        resultCard = ensured.resultCard
        createdResultCard = ensured.createdCard
        if (ensured.createdConnection) {
          const beforeConnections = get().connections
          const planned = planConnectionContextOrders(beforeConnections, [ensured.createdConnection])
          normalizedResultSlots = planned.normalizedSlots
          normalizedResultEvents = contextOrderNormalizationEvents(beforeConnections, planned.normalizedSlots)
          createdResultConnection = planned.additions[0] ?? ensured.createdConnection
        }
      }
      resultCardId = resultCard.id
    }

    const existingOutput = index.outputForResultCard(resultCardId)
    const outputId = existingOutput?.id ?? newId('out')
    const version: OutputVersion = {
      id: versionId,
      number: (existingOutput?.versions.length ?? 0) + 1,
      text: fields.seedTranscript ? flattenTranscript(fields.seedTranscript) : '',
      createdAt: now,
      fromRunId: runId,
      ...(fields.digestKey !== undefined ? { digestKey: fields.digestKey } : {}),
      ...(fields.seedTranscript
        ? { transcript: fields.seedTranscript.map((m) => ({ ...m, streaming: false })) }
        : {}),
      ...(fields.sourceContext === undefined ? {} : { sourceContext: fields.sourceContext }),
    }

    const run: RunRecord = {
      id: runId,
      startedAt: now,
      askAiCardId: sourceCardId,
      model: fields.model,
      provider: fields.provider ?? (kind === 'conversation'
        ? get().settings.provider
        : cardAiProvider(index.cardById(sourceCardId), get().settings)),
      usedCardIds: fields.usedCardIds,
      usedConnectionIds: fields.usedConnectionIds,
      ...(fields.usedGroupDigests !== undefined ? { usedGroupDigests: fields.usedGroupDigests } : {}),
      modIds: fields.modIds,
      appliedMods: fields.appliedMods,
      compiledInstruction: fields.compiledInstruction,
      status: 'running',
      ...(fields.triggeredBy !== undefined ? { triggeredBy: fields.triggeredBy } : {}),
      ...(aiAccessPhases === undefined ? {} : { aiAccessPhases }),
      producedVersionId: versionId,
      kind,
      ...(fields.conversation ? { conversation: fields.conversation } : {}),
      ...(fields.contextBudget !== undefined ? { contextBudget: fields.contextBudget } : {}),
      ...(fields.plan !== undefined ? { plan: fields.plan } : {}),
      ...(fields.agentic ? { agentic: true } : {}),
    }

    const conversationProviders = fields.participantProviders && fields.conversation
      ? fields.conversation.participants.map((participant) => fields.participantProviders![participant.cardId]!)
      : undefined
    if (createdResultCard && conversationProviders) {
      createdResultCard = withConversationProviders(createdResultCard, version.number, conversationProviders)
    }

    const events: IntentLogEventDraft[] = []
    if (createdResultCard) {
      events.push({
        type: 'card.created',
        cardId: createdResultCard.id,
        data: { card: cloneForLog(createdResultCard) },
      })
    }
    if (normalizedResultEvents.length > 0) {
      events.push(...normalizedResultEvents)
    }
    if (createdResultConnection) {
      events.push({
        type: 'connection.created',
        connectionId: createdResultConnection.id,
        data: { connection: cloneForLog(createdResultConnection) },
      })
    }
    events.push({ type: 'run.started', runId, data: { run: cloneForLog(run) } })
    if (kind === 'groupDigest') {
      events.push({
        type: 'group.compression.started',
        cardId: sourceCardId,
        runId,
        versionId,
        data: { run: cloneForLog(run) },
      })
    }

    commit(
      'Start run',
      (draft) => {
        if (createdResultCard) draft.cards.push(createdResultCard)
        else if (conversationProviders) {
          const resultIndex = draft.cards.findIndex((card) => card.id === resultCardId)
          if (resultIndex >= 0) {
            draft.cards[resultIndex] = withConversationProviders(
              draft.cards[resultIndex]!, version.number, conversationProviders,
            )
          }
        }
        if (createdResultConnection) {
          applyContextOrderNormalization(
            draft,
            normalizedResultSlots ?? new Map(),
            [createdResultConnection],
          )
        } else if (normalizedResultSlots && normalizedResultSlots.size > 0) {
          applyContextOrderNormalization(draft, normalizedResultSlots)
        }
        const output = findDraftItem(draft.outputs, (o) => o.id === outputId)
        if (output) {
          output.versions.push(version)
          output.chosenVersionId = versionId
        } else {
          draft.outputs.push({ id: outputId, resultCardId, versions: [version], chosenVersionId: versionId })
        }
        draft.runs.push(run)
      },
      events,
      run.triggeredBy?.kind === 'agent' ? 'external' : 'user',
    )
    const chosenBefore = chosenVersion(existingOutput)
    if (chosenBefore) versionChosenBeforeRun.set(runId, chosenBefore.id)

    return {
      runId,
      versionId,
      outputId,
      resultCardId,
      createdResultCard: Boolean(createdResultCard),
    }
  }

  const room = createProfileRoom(set, get)

  const core = {
    ...saving,
    ...room,
    ...followUpDestinations,
    ...authority,
    ...commits,
    ...background,
    ...durable,
    ...settlement,
    persist,
    replaceBoardWithSettings,
    boardWithResolvedAiSettings,
    appendStampedEvents,
    startRun,
  }

  return {
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    highlights: [],
    highlightTags: [],
    compactionSummaries: [],
    intentLog: [],
    boardSettings: undefined,
    foreignAiSettings: {},
    lastBoardChange: null,
    boardChangeSeq: 0,

    ideas: [],
    ideaVisualPreviews: {},
    currentIdeaId: null,
    selection: null,
    selectedCardIds: [],
    connectionEditorId: null,
    connectionPulse: null,
    connectionFlip: null,
    activeTool: DEFAULT_CANVAS_TOOL,
    activeHighlightTagId: null,
    highlightsPanelOpen: false,
    cardFocusRequest: null,
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    lastSavedAt: null,
    storageStatus: null,
    hydrated: false,
    persistenceKind: currentPersistenceKind(),
    profileStartupState: 'idle',
    profileStartupError: null,
    profileStartupErrorKind: null,
    profileRoomNotice: null,
    undoNoticeId: null,
    admitNewContent: room.admitNewContent,
    warnWhenNearlyFull: room.warnWhenNearlyFull,
    nativeTransferError: null,
    filesMissingFromExport: 0,
    recoveryCandidates: [],
    restoringRecoveryCandidateId: null,
    startingFreshProfile: false,
    settings: initialSettings,
    keyPromptOpen: false,
    linkupKeyPresent: hasLinkupKey(initialSettings),
    apiKeyLocked: false,
    linkupKeyLocked: false,
    ideaManagerOpen: false,
    pendingIdeaDelete: null,
    cardClipboard: null,

    commit: commitPublic,
    applyAuthoritativeProfileUpdate,

    ...createBoardCatalogActions(set, get, core),
    ...createBoardTransferActions(set, get, core),
    ...createSaveRecoveryActions(set, get, core),

    snapshot: () => {
      const {
        cards,
        connections,
        outputs,
        runs,
        highlights,
        highlightTags,
        intentLog,
        compactionSummaries,
        settings,
        boardSettings,
        foreignAiSettings,
      } = get()
      const updatedAt = new Date().toISOString()
      return makeSavedBoard({
        cards,
        connections,
        outputs,
        runs,
        highlights,
        highlightTags,
        intentLog,
        compactionSummaries,
        aiSettings: boardAiSettingsFrom(settings, foreignAiSettings),
        settings: boardSettings,
        updatedAt,
      })
    },

    graph: () => graphIndexForBoard(get()),

    flushBackgroundIdeaWrites: (ideaId) => flushPendingBackgroundBoardWrites(ideaId),

    ...createCardActions(set, get, core),
    ...createCardAiActions(set, get, core),
    ...createCardLayoutActions(get, core),
    ...createGroupActions(set, get, core),
    ...createModActions(set, get, core),

    addConnection: (fromCardId, toCardId) => {
      if (!profileMutationAdmitted()) return false
      const state = get()
      const plan = planConnectionAddition(state.graph(), fromCardId, toCardId)
      if (!plan) return false

      if (plan.kind === 'throughResult') {
        const ensured =
          plan.resultCardId === null
            ? createResultCardFor(state.cards, plan.sourceCardId)
            : null
        const routed = feedsConnection(
          plan.resultCardId ?? ensured!.resultCard.id,
          plan.targetCardId,
        )
        const planned = planConnectionContextOrders(state.connections, [
          ...(ensured?.createdConnection ? [ensured.createdConnection] : []),
          routed,
        ])
        const normalizationEvents = contextOrderNormalizationEvents(state.connections, planned.normalizedSlots)
        const addedConnections = planned.additions
        commit(
          'Route question through Result',
          (draft) => {
            if (ensured?.createdCard) draft.cards.push(ensured.createdCard)
            applyContextOrderNormalization(draft, planned.normalizedSlots, addedConnections)
          },
          [
            ...(ensured?.createdCard
              ? [
                  {
                    type: 'card.created' as const,
                    cardId: ensured.createdCard.id,
                    data: { card: cloneForLog(ensured.createdCard) },
                  },
                ]
              : []),
            ...normalizationEvents,
            ...addedConnections.map((connection) => ({
              type: 'connection.created' as const,
              connectionId: connection.id,
              data: { connection: cloneForLog(connection) },
            })),
          ],
        )
        beginConnectionPulse(routed.id)
        return true
      }
      const planned = planConnectionContextOrders(state.connections, [{
        id: newId('conn'),
        from: { cardId: plan.sourceCardId },
        to: { cardId: plan.targetCardId },
        strength: 'strong',
        polarity: 'helps',
        role: plan.role,
      }])
      const normalizationEvents = contextOrderNormalizationEvents(state.connections, planned.normalizedSlots)
      const conn = planned.additions[0]!
      commit(
        'Connect cards',
        (draft) => {
          applyContextOrderNormalization(draft, planned.normalizedSlots, [conn])
        },
        [
          ...normalizationEvents,
          {
            type: 'connection.created',
            connectionId: conn.id,
            data: { connection: cloneForLog(conn) },
          },
        ],
      )
      beginConnectionPulse(conn.id)
      return true
    },

    setConnectionStrength: (id, strength) => {
      const before = get().connections.find((c) => c.id === id)
      if (!before || before.strength === strength) return
      const after = { ...before, strength }
      commitConnectionReplacement('Change connection strength', before, after)
    },

    setConnectionRole: (id, role) => {
      if (!profileMutationAdmitted()) return
      const graph = get().graph()
      const before = graph.connectionById(id)
      if (!before) return
      const wasAi = Boolean(before.meta?.aiParticipant)
      if (role.kind === 'ai') {
        const model = role.model.trim()
        const target = graph.cardById(before.to.cardId)
        if (!model || !target || !canBeAiConnection(before, target, graph.cardById(before.from.cardId))) return
        if (isProfileReviewExecution() || aiWireWouldOverfillRoom(get(), target, before)) return
        const current = before.meta?.aiParticipant
        const provider = role.provider ?? current?.provider ?? cardAiProvider(target, get().settings)
        if (!isAiProvider(provider)) return
        const requested = role.reasoningEffort ?? (provider === current?.provider ? current?.reasoningEffort : undefined)
        const reasoningEffort = requested && CARD_CLI_REASONING_SETTING.accepts(requested)
          ? nearestReasoningEffort(provider, requested, model) : undefined
        if (before.polarity === 'helps' && current?.model === model && current.provider === provider
          && current.reasoningEffort === reasoningEffort) return
        const aiParticipant = { model, provider, ...(reasoningEffort ? { reasoningEffort } : {}) }
        const ask = get().graph().cardById(before.to.cardId)!
        if (roomParticipants(get(), ask).some(p => p.id === 'default')) {
          get().updateAskV3State(ask.id, room => withOwnAi(room, ask.model ?? get().settings.model))
        }
        commitConnectionReplacement('Add AI', before, {
          ...before, polarity: 'helps', meta: { ...before.meta, aiParticipant },
        })
        return
      }
      const polarity: ConnectionPolarity = role.kind === 'avoid' ? 'pushesAgainst' : 'helps'
      if (before.polarity === polarity && !wasAi) return
      const after = { ...withoutAiParticipant(before), polarity }
      const label = wasAi && before.polarity === polarity ? 'Remove AI' : 'Change connection polarity'
      commitConnectionReplacement(label, before, after)
      if (before.polarity !== polarity) beginConnectionFlip(id, before.polarity)
    },

    setConnectionAsAi: (id, model, provider, reasoningEffort) =>
      get().setConnectionRole(id, { kind: 'ai', model, provider, reasoningEffort }),

    removeAskParticipant: (askId, participantId) => {
      if (participantId.startsWith('wire:')) {
        get().clearConnectionAsAi(participantId.slice(5))
        return
      }
      get().updateAskV3State(askId, room => withoutAi(room, participantId))
    },

    clearConnectionAsAi: (id) => {
      const before = get().graph().connectionById(id)
      if (!before?.meta?.aiParticipant) return
      get().setConnectionRole(id, before.polarity === 'pushesAgainst' ? { kind: 'avoid' } : { kind: 'helps' })
    },

    setConnectionAiModel: (id, model, provider, effort) => {
      if (get().graph().connectionById(id)?.meta?.aiParticipant) get().setConnectionAsAi(id, model, provider, effort)
    },

    setConnectionGroupMode: (id, groupMode) => {
      const before = get().connections.find((c) => c.id === id)
      if (!before || before.meta?.groupMode === groupMode) return
      const after = { ...before, meta: { ...before.meta, groupMode } }
      commitConnectionReplacement('Change connection group mode', before, after)
    },

    setConnectionReason: (id, reason) => {
      const before = get().connections.find((c) => c.id === id)
      if (!before) return
      const next = reason?.trim() ? reason.trim() : undefined
      if (before.reason === next) return
      const after = next === undefined
        ? (({ reason: _reason, ...withoutReason }) => withoutReason)(before)
        : { ...before, reason: next }
      commitConnectionReplacement('Change connection reason', before, after)
    },

    reorderContextItems: (connectionIds) => {
      const beforeConnections = get().connections
      const order = reorderedContextSlots(beforeConnections, connectionIds)
      if (order.size === 0) return { commitId: null, changed: false }
      const events = contextOrderNormalizationEvents(beforeConnections, order)
      if (events.length === 0) return { commitId: null, changed: false }
      return commit(
        'Reorder context items',
        (draft) => {
          applyContextOrderNormalization(draft, order)
        },
        events,
      )
    },

    deleteConnection: (id) => {
      get().deleteConnections([id])
    },

    deleteConnections: (ids) => {
      if (!profileMutationAdmitted()) return
      const idSet = new Set(ids)
      const doomed = get().connections.filter((c) => idSet.has(c.id))
      if (!doomed.length) return
      commit(
        doomed.length === 1 ? 'Delete connection' : 'Delete connections',
        (draft, base) => {
          draft.connections = base.connections.filter((c) => !idSet.has(c.id))
        },
        doomed.map((connection) => ({
          type: 'connection.deleted' as const,
          connectionId: connection.id,
          data: { connection: cloneForLog(connection) },
        })),
      )
      set({ selection: null, connectionEditorId: null })
    },

    ...createUndoActions(set, get, core),

    ...createSelectionActions(set),

    ...createHighlightActions(set, get, core),

    ...createCredentialActions(set, get),
    ...createSettingsActions(set, get, core),

    ...createRunActions(get, core),
    ...createFollowUpActions(get, core),

    ...createConversationRunActions(get, core),
  }
})

shared.useGraph = useGraph
