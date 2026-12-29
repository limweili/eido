import type { StoreApi } from 'zustand'
import type {
  AiProvider,
  LocalHarnessSettingsMap,
  ProviderModelSettingsMap,
} from '../../brain/aiProviderTypes'
import type {
  BoardAiSettings,
  CompactionMode,
  Card,
  CardKind,
  Connection,
  ConversationProvenance,
  IntentLogEvent,
  RunRecord,
  RunToolStep,
  SavedBoard,
  ReasoningEffort,
  SourceContextSnapshot,
  TranscriptMessage,
} from '../types'
import type { GuiUserModTemplate } from '../../persistence/profileGuiProjection'
import type { ResultPlacementContext } from '../resultCardPlacement'
import type { GraphState } from '../store'
import type { ConversationProgress } from './conversationProgress'

export type SaveState = 'saving' | 'saved' | 'failed'

export type IdeaVisualPreviewCard = Readonly<{
  id?: string
  x: number
  y: number
  w: number
  h: number
  kind: CardKind
  color?: string
  agentUnadopted?: boolean
}>

export type IdeaVisualPreviewConnection = Readonly<{
  fromId: string
  toId: string
  strength: Connection['strength']
  polarity: Connection['polarity']
  role?: Connection['role']
}>

export type IdeaVisualPreview = Readonly<{
  cardCount: number
  cards: readonly IdeaVisualPreviewCard[]
  connections?: readonly IdeaVisualPreviewConnection[]
}>

export type ProfileStartupState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'recovery-required'
  | 'failed'

export type Selection =
  | { kind: 'card'; id: string }
  | { kind: 'connection'; id: string }
  | null

export type CanvasTool = 'select' | 'pan' | 'highlight'

export type CardFocusRequest = {
  cardId: string
  requestId: number
}

export type Settings = {
  apiKey: string
  linkupKey?: string
  provider?: AiProvider
  harnesses?: LocalHarnessSettingsMap
  providerModels?: ProviderModelSettingsMap
  recommendedModelCatalog?: string[]
  recommendedModelCatalogExplicit?: boolean
  model: string
  models: string[]
  reasoningEffort: ReasoningEffort
  systemPrompt?: string
  chainConfirmThreshold?: number
  compactionMode?: CompactionMode
  profileModLibrary?: GuiUserModTemplate[]
}

export type StructuralMutationOptions = {
  recordHistory?: boolean
}

export type CardClipboard = {
  cards: Card[]
  connections: Connection[]
}

export type StartRunFields = {
  model: string
  provider?: AiProvider
  usedCardIds: string[]
  usedConnectionIds: string[]
  modIds: string[]
  appliedMods: RunRecord['appliedMods']
  compiledInstruction: string
  usedGroupDigests?: RunRecord['usedGroupDigests']
  contextBudget?: RunRecord['contextBudget']
  plan?: RunRecord['plan']
  triggeredBy?: RunRecord['triggeredBy']
  aiAccessPhases?: RunRecord['aiAccessPhases']
  conversation?: ConversationProvenance
  participantProviders?: Readonly<Record<string, AiProvider>>
  digestKey?: string
  seedTranscript?: TranscriptMessage[]
  sourceContext?: SourceContextSnapshot
  resultPlacementContext?: ResultPlacementContext
  agentic?: true
  partOfSend?: boolean
}

export type RunTerminalStatus = 'done' | 'failed' | 'canceled'

export type DuplicateCardsOptions = {
  cloneConnections?: boolean
  position?: { x: number; y: number }
}

export type SettleRunOptions = Readonly<{
  cleanupEmptyResult?: boolean
  finalText?: string
  keptText?: string
  appendToolSteps?: readonly RunToolStep[]
  clearResearchJob?: Readonly<{ cardId: string; expectedJobId?: string }>
  conversation?: ConversationProgress
}>

export type BrowserDevelopmentSaveRequest = Readonly<{
  ideaId: string
  board: SavedBoard
}>

export type PackagedProfileCaptureTiming = 'immediate' | 'routine-quiet' | 'after-current-save'

export type SetGraph = StoreApi<GraphState>['setState']
export type GetGraph = StoreApi<GraphState>['getState']

export type GraphCore = {
  persist: (captureTiming?: PackagedProfileCaptureTiming) => boolean
  replaceBoard: (board: SavedBoard) => Partial<GraphState>
  replaceBoardWithSettings: (ideaId: string, board: SavedBoard) => Partial<GraphState>
  boardWithResolvedAiSettings: (board: SavedBoard, fallback: BoardAiSettings) => SavedBoard
  appendStampedEvents: (
    s: GraphState,
    stamped: IntentLogEvent[],
    insertAt?: number,
  ) => Pick<GraphState, 'intentLog'> | null
  eventsAfterAuthoritativeUpdate: (stamped: readonly IntentLogEvent[]) => IntentLogEvent[]
  startRun: (
    sourceCardId: string,
    kind: RunRecord['kind'],
    fields: StartRunFields,
  ) => { runId: string; versionId: string; outputId: string; resultCardId: string; createdResultCard: boolean }
}
