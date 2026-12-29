import type { StoreApi, UseBoundStore } from 'zustand'
import type { InstalledKeychainBridge } from '../../../electron/keychainBridgeContract'
import type { DebouncedSaver } from '../save'
import type {
  ProfileRendererAuthoritativeApplyResult,
  ProfileRendererAuthoritativeUpdate,
  ProfileRendererPersistenceSelection,
  ProfileRendererSaveStatus,
  ProfileRendererStateSink,
  ProfileRendererTerminalFailure,
} from '../profileRendererPersistence'
import type { GuiNewModOrigin } from '../../persistence/profileGuiProjection'
import type { GraphState } from '../store'
import type { Card } from '../types'
import type { BrowserDevelopmentSaveRequest } from './types'

export type FollowUpStreamStopper = (versionIds: string[]) => void

export const shared = {
  useGraph: undefined as unknown as UseBoundStore<StoreApi<GraphState>>,
  stopLiveFollowUpStreams: (() => {}) as FollowUpStreamStopper,
  debouncedSave: null as DebouncedSaver<BrowserDevelopmentSaveRequest> | null,
  browserDeletingIdeaId: null as string | null,
  catalogAdmissionSeq: 0,
  packagedReconciling: false,
  packagedCatalogReconcileRequired: false,
  activePackagedReconcilePromise: null as Promise<boolean> | null,
  activeNativeTransferCount: 0,
  activeRestoreCount: 0,
  packagedHydrationApplySeq: 0,
  allBoardsReplacedCount: 0,
  lastStagedDelete: Promise.resolve() as Promise<void>,
  boardsReplacedWhileBusy: false,
  saveWaitingText: (() => {}) as () => void,
  lastPersistenceSaveStatus: 'saved' as ProfileRendererSaveStatus,
  storeCatalogOpDepth: 0,
  storeCatalogOpChain: Promise.resolve() as Promise<void>,
  deferredPackagedProfileCapturePending: false,
  loadIdeaRequestSeq: 0,
  hydrationPromise: null as Promise<void> | null,
  configuredPersistenceSelection: undefined as ProfileRendererPersistenceSelection | undefined,
  configuredApiCredentialBridge: undefined as InstalledKeychainBridge | undefined,
  apiCredentialLoad: undefined as Promise<void> | undefined,
  pendingNativeExportOperationId: undefined as string | undefined,
  pendingNativeImportRequest: undefined as Readonly<{ operationId: string; idempotencyKey: string }> | undefined,
  packagedIntentActorId: undefined as string | undefined,
  graphProfileHydrationApplier: undefined as ProfileRendererStateSink['applyHydration'] | undefined,
  graphProfileAuthoritativeApplier: undefined as ((
    update: ProfileRendererAuthoritativeUpdate,
  ) => ProfileRendererAuthoritativeApplyResult) | undefined,
  graphProfileHydrationAdmitter: undefined as (() => undefined) | undefined,
  graphProfileTerminalApplier: undefined as ((failure: ProfileRendererTerminalFailure) => void) | undefined,
  profileRendererMutationAdmissionFrozen: false,
  activeBoardReplacingTransitions: 0,
  pendingBoardReplacementCount: 0,
  queuedCandidateCommitCount: 0,
  activeCandidateCommitCount: 0,
  deferredLivePersistWhileCandidateActive: false,
  authoritativeUpdateCount: 0,
  candidateCommitQueue: Promise.resolve() as Promise<void>,
}

export const packagedDeletingIds = new Set<string>()
export const packagedInFlightDeleteIds = new Set<string>()
export const packagedDeletingWaiters = new Map<string, Set<() => void>>()
export const packagedDeletingAdmissionSeq = new Map<string, number>()
export const packagedTransferFreezeTokens = new Set<symbol>()
export const transferFreezeWaiters = new Set<() => void>()
export const pendingPackagedRestoreResetTokens = new Set<symbol>()
export const sessionModOrigins = new Map<string, GuiNewModOrigin>()
export const stagedModOrigins = new Map<string, GuiNewModOrigin>()
export const activeProfileTransitions = new Set<Promise<void>>()
export const activeBoardReplacementPromises = new Set<Promise<void>>()
export const pendingBackgroundVersionChunks = new Map<string, Map<string, string>>()
export const backgroundChunkFlushTimers = new Map<string, ReturnType<typeof setTimeout>>()
export type WaitingText = Readonly<{
  ideaId: string
  cardId: string
  field: 'title' | 'text'
  before: string
  text: string
  blocks: Card['blocks']
}>

export const waitingTexts = new Map<string, WaitingText>()
export const liveTextFlushers = new Set<() => void>()
export const boardOperationLocks = new Map<string, Promise<void>>()
