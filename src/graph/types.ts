import type { Mod } from '../mods/model'
import type { ModValuesSnapshot } from '../mods/snapshot'
import type { LocalHtmlPreview } from '../shared/localHtmlPreview'
import type { AiProvider, ProviderModelSettingsMap } from '../brain/aiProviderTypes'
import type { RunToolStep } from '../brain/agenticRun'
import type { ProviderRouteProvenance } from './providerRouteProvenance'
import type { SettingsEnvelope } from '../persistence/settingsEnvelope'

export type { AiProvider } from '../brain/aiProviderTypes'
export type { RunToolStep } from '../brain/agenticRun'

export type CardKind = 'note' | 'askAi' | 'result' | 'mod' | 'group' | 'conversation' | 'title'

export type ActorKind = 'user' | 'agent' | 'system'

export type CardAuthorship = Readonly<{
  kind: ActorKind
  client: string
  sessionId: string
}>

export type ConversationStyle = 'debate' | 'critique' | 'interview' | 'collaborate'

export const CONVERSATION_STYLES: ConversationStyle[] = [
  'debate',
  'critique',
  'interview',
  'collaborate',
]

export type ConversationSettings = {
  topic: string
  style: ConversationStyle
  turnsPerParticipant: number
}

export type CardHeaderFill = 'half' | 'full' | 'pattern'

export type CardSource = {
  url: string
  retrievedAt: string
  title?: string
}

export type BlockKind = 'line' | 'heading' | 'bullet' | 'generated'

export type Block = {
  id: string
  text: string
  kind?: BlockKind
}

export type CardAssetKind = 'image' | 'file'

export type CardAsset = {
  id: string
  kind: CardAssetKind
  name: string
  mimeType: string
  dataUrl: string
  size: number
  createdAt: string
  width?: number
  height?: number
  originalSize?: number
  originalMimeType?: string
  compression?: 'compressed'
}

export type LinkPreviewStatus = 'loading' | 'ready' | 'fallback'

export type LinkPreview = Readonly<{
  url: string
  status: LinkPreviewStatus
  title?: string
  description?: string
  siteName?: string
}>

export type Card = {
  id: string
  kind: CardKind
  createdBy?: CardAuthorship
  lastModifiedBy?: CardAuthorship
  title?: string
  headerColor?: string
  headerFill?: CardHeaderFill
  blocks: Block[]
  assets?: CardAsset[]
  linkPreview?: LinkPreview
  localHtmlPreview?: LocalHtmlPreview
  compressionPrompt?: string
  modV2?: Mod
  model?: string
  conversationStyle?: ConversationStyle
  conversationTurns?: number
  source?: CardSource
  agentic?: boolean
  zIndex?: number
  position: { x: number; y: number }
  size?: { width: number; height: number }
  groupId?: string
  meta?: Record<string, unknown>
}

export type HighlightTag = {
  id: string
  name: string
  color: string
  createdAt: string
}

export type Highlight = {
  id: string
  cardId: string
  tagId: string
  text: string
  occurrence: number
  createdAt: string
}

export type Anchor = {
  cardId: string
  blockId?: string
}

export type ConnectionStrength = 'strong' | 'weak'
export type ConnectionPolarity = 'helps' | 'pushesAgainst'
export type ConnectionRole = 'feeds' | 'modifies'
export type ConnectionGroupMode = 'full' | 'compress'

export type Connection = {
  id: string
  from: Anchor
  to: Anchor
  strength: ConnectionStrength
  polarity: ConnectionPolarity
  role: ConnectionRole
  reason?: string
  meta?: {
    aiParticipant?: { model: string; provider?: AiProvider; reasoningEffort?: ReasoningEffort }
    contextOrder?: number
    groupMode?: ConnectionGroupMode
    [key: string]: unknown
  }
}

export type SourceContextFingerprint = {
  cardId: string
  kind: CardKind
  label: string
  groupMode?: ConnectionGroupMode
  hash: string
}

export type SourceContextSnapshot = {
  version: 1
  sources: SourceContextFingerprint[]
}

export type TranscriptSpeakerKind = 'participant' | 'user'

export type TranscriptMessage = {
  id: string
  speakerKind: TranscriptSpeakerKind
  speakerName: string
  participantCardId?: string
  text: string
  turnNumber?: number
  streaming?: boolean
}

export type FollowUpRole = 'user' | 'assistant'

export type FollowUpStatus = 'complete' | 'streaming' | 'stopped' | 'failed'

export type FollowUpInput = {
  sourceId: string
  title: string
  text: string
  fingerprint: string
  replaces?: string
  assets?: { kind: 'image' | 'file'; name: string; mimeType: string; dataUrl: string }[]
}

export type FollowUpMessage = {
  id: string
  role: FollowUpRole
  text: string
  createdAt: string
  status: FollowUpStatus
  inputs?: FollowUpInput[]
  provider?: AiProvider
  model?: string
  toolSteps?: RunToolStep[]
}

export type FollowUpThread = {
  messages: FollowUpMessage[]
  collapsed?: boolean
}

export type OutputVersion = {
  id: string
  number: number
  text: string
  createdAt: string
  fromRunId: string
  digestKey?: string
  accepted?: boolean
  transcript?: TranscriptMessage[]
  provisional?: boolean
  provisionalReason?: 'canceled' | 'failed'
  provisionalMessage?: string
  followUpThread?: FollowUpThread
  sourceContext?: SourceContextSnapshot
  sourceChangeDismissedSignature?: string
}

export type Output = {
  id: string
  resultCardId: string
  versions: OutputVersion[]
  chosenVersionId?: string
}

type AppliedModCommon = {
  modCardId: string
  participantCardId?: string
  appliedInstructions: string[]
}

export type LegacyAppliedMod = AppliedModCommon & {
  modVersion?: never
  controlValues: Record<string, unknown>
}

export type V2AppliedMod = AppliedModCommon & {
  modVersion: 2
  controlValues: ModValuesSnapshot
}

export type AppliedMod = LegacyAppliedMod | V2AppliedMod

export type RunStatus = 'running' | 'done' | 'failed' | 'canceled'

export type RunKind = 'ask' | 'groupDigest' | 'conversation'

export type ReasoningEffort = 'xhigh' | 'veryHigh' | 'high' | 'medium' | 'low' | 'minimal' | 'none'

export const REASONING_EFFORTS: ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'veryHigh', 'xhigh']

const HIGHEST_EFFORTS: readonly ReasoningEffort[] = ['veryHigh', 'xhigh']

const REASONING_EFFORTS_BY_PROVIDER: Readonly<Record<AiProvider, readonly ReasoningEffort[]>> = {
  openrouter: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  'claude-code': ['low', 'medium', 'high', 'veryHigh', 'xhigh'],
  codex: ['low', 'medium', 'high', 'veryHigh'],
  antigravity: ['low', 'medium', 'high'],
}

const ANTIGRAVITY_EFFORTS_BY_MODEL: Readonly<Record<string, readonly ReasoningEffort[]>> = {
  'gemini-3.7-flash': ['low', 'medium', 'high'],
  'gemini-3.1-pro': ['low', 'high'],
}

export function reasoningEffortsFor(provider: AiProvider, model?: string): readonly ReasoningEffort[] {
  if (provider === 'antigravity' && model) {
    return ANTIGRAVITY_EFFORTS_BY_MODEL[model] ?? REASONING_EFFORTS_BY_PROVIDER[provider]
  }
  return REASONING_EFFORTS_BY_PROVIDER[provider]
}

export function nearestReasoningEffort(
  provider: AiProvider,
  effort: ReasoningEffort,
  model?: string,
): ReasoningEffort {
  const available = reasoningEffortsFor(provider, model)
  if (available.includes(effort) || (HIGHEST_EFFORTS.includes(effort) && available.some(value => HIGHEST_EFFORTS.includes(value)))) return effort
  const target = REASONING_EFFORTS.indexOf(effort)
  const distance = (candidate: ReasoningEffort) => Math.abs(REASONING_EFFORTS.indexOf(candidate) - target)
  return available.reduce((best, candidate) => (distance(candidate) <= distance(best) ? candidate : best))
}

export type CompactionMode = 'never' | 'when-needed' | 'eager'

export const COMPACTION_MODES: CompactionMode[] = ['never', 'when-needed', 'eager']

export const DEFAULT_CHAIN_CONFIRM_THRESHOLD = 2
export const DEFAULT_COMPACTION_MODE: CompactionMode = 'when-needed'

export type BoardAiSettings = {
  model: string
  models: string[]
  reasoningEffort: ReasoningEffort
  provider?: AiProvider
  providerModels?: ProviderModelSettingsMap
  systemPrompt?: string
  chainConfirmThreshold?: number
  compactionMode?: CompactionMode
}

export type ConversationParticipantRecord = {
  cardId: string
  name: string
  model: string
  role: string
  participantMods?: ConversationModRecord[]
}

export type ConversationModRecord = {
  cardId: string
  label: string
  instructions: string[]
}

export type ConversationTurnRecord = {
  speakerName: string
  participantCardId: string
  currentTurn: number
  totalTurns: number
  instruction: string
}

export type ConversationProvenance = {
  settings: ConversationSettings
  participants: ConversationParticipantRecord[]
  sharedContext: { cardId: string; label: string; text: string }[]
  topLevelMods: ConversationModRecord[]
  turns: ConversationTurnRecord[]
}

export type AgentRunAttribution = Readonly<{
  kind: 'agent'
  client: string
  sessionId: string
}>

export type RunRecord = {
  id: string
  startedAt: string
  finishedAt?: string
  askAiCardId: string
  model: string
  provider?: AiProvider
  usedCardIds: string[]
  usedConnectionIds: string[]
  usedGroupDigests?: { groupCardId: string; versionId: string; connectionId: string }[]
  modIds: string[]
  appliedMods: AppliedMod[]
  compiledInstruction: string
  producedVersionId?: string
  status: RunStatus
  triggeredBy?: AgentRunAttribution
  aiAccessPhases?: readonly ProviderRouteProvenance[]
  errorMessage?: string
  kind?: RunKind
  conversation?: ConversationProvenance
  contextBudget?: RunContextBudget
  plan?: ExecutionPlanRecord
  toolSteps?: RunToolStep[]
  agentic?: true
}

export type RunContextBudget = {
  budgetTokens: number
  estimatedTokens: number
  finalTokens: number
  compactedCardIds: string[]
  droppedCardIds: string[]
  mode: CompactionMode
}

export type ExecutionStepRecord = {
  id: string
  kind: 'ask' | 'groupDigest'
  cardId: string
  dependsOn: string[]
  connectionId?: string
  contextPolicy?: { name: string; version: number }
}

export type ExecutionPlanRecord = {
  version: 1
  rootCardId: string
  steps: ExecutionStepRecord[]
}

export type CompactionSummary = {
  cardId: string
  fingerprint: string
  summary: string
  model: string
  createdAt: string
}

type IntentEventBase = {
  id: string
  at: string
  ideaId?: string
  commitId?: string
  actorId?: string
  clientTxnId?: string
  seq?: number
}

export type IntentClaimedTransitionEvidence = {
  version: 1
  count: number
  sha256: string
}

export type IntentLogEvent =
  | (IntentEventBase & {
      type: 'card.created'
      cardId: string
      data: {
        card: Card
        sourceCardId?: string
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'group.created'
      cardId: string
      data: {
        card: Card
        memberChanges?: Record<string, { from?: string; to?: string }>
      }
    })
  | (IntentEventBase & {
      type: 'card.deleted'
      cardId: string
      data: {
        card: Card
        connections: Connection[]
        memberIds?: string[]
        outputs?: Output[]
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'card.moved'
      cardId: string
      data: {
        moves: Array<{
          cardId: string
          from: Card['position']
          to: Card['position']
          previousGroupId?: string
          nextGroupId?: string
        }>
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'card.resized'
      cardId: string
      data: {
        from?: Card['size']
        to?: Card['size']
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'cards.arranged'
      cardId: string
      data: {
        changes: Array<{
          cardId: string
          before: {
            position: Card['position']
            size?: Card['size']
            groupId?: string
          }
          after: {
            position: Card['position']
            size?: Card['size']
            groupId?: string
          }
        }>
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'card.layer.changed'
      cardId: string
      data: {
        direction: 'front' | 'back'
        changes: Array<{ cardId: string; from?: number; to: number }>
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'card.content.edited'
      cardId: string
      data:
        | {
             field:
               | 'body'
               | 'title'
               | 'groupPrompt'
               | 'modControl'
               | 'conversationSettings'
             textLength?: number
             contentSha256?: string
             claimedTransitionEvidence?: IntentClaimedTransitionEvidence
           }
        | {
            field: 'model' | 'identity'
            claimedTransitionEvidence?: IntentClaimedTransitionEvidence
          }
        | {
            field: 'assets'
            action: 'add' | 'remove'
            assetId: string
            claimedTransitionEvidence?: IntentClaimedTransitionEvidence
          }
    })
  | (IntentEventBase & {
      type: 'group.members.changed'
      cardId: string
      data: {
        memberChanges: Record<string, { from?: string; to?: string }>
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'connection.created'
      connectionId: string
      data: {
        connection: Connection
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'connection.deleted'
      connectionId: string
      data: {
        connection: Connection
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'connection.changed'
      connectionId: string
      data: {
        before: Connection
        after: Connection
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'run.started' | 'run.continued' | 'run.completed' | 'run.failed' | 'run.canceled'
      runId: string
      data: { run: RunRecord; message?: string }
    })
  | (IntentEventBase & {
      type:
        | 'group.compression.started'
        | 'group.compression.completed'
        | 'group.compression.failed'
        | 'group.compression.canceled'
      cardId: string
      runId: string
      versionId?: string
      data: { run: RunRecord; message?: string }
    })
  | (IntentEventBase & {
      type: 'version.chosen'
      versionId: string
      data: {
        outputId: string
        previousVersionId?: string
        nextVersionId: string
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'version.acceptance.changed'
      versionId: string
      data: {
        outputId: string
        from: boolean
        to: boolean
        claimedTransitionEvidence?: IntentClaimedTransitionEvidence
      }
    })
  | (IntentEventBase & {
      type: 'version.note.created'
      versionId: string
      cardId: string
      data: {
        outputId?: string
        resultCardId?: string
        noteCardId: string
        source: 'version' | 'followup' | 'conversation'
        sourceMessageId?: string
        textLength: number
      }
    })
  | (IntentEventBase & {
      type: 'followup.message.added'
      versionId: string
      data: {
        outputId?: string
        resultCardId?: string
        message: FollowUpMessage
      }
    })
  | (IntentEventBase & {
      type: 'followup.message.finished'
      versionId: string
      data: {
        outputId?: string
        resultCardId?: string
        message: FollowUpMessage
      }
    })
  | (IntentEventBase & {
      type: 'followup.thread.cleared'
      versionId: string
      data: {
        outputId?: string
        resultCardId?: string
        previousMessages: FollowUpMessage[]
      }
    })

type WithoutIntentEventStamp<T> = T extends unknown
  ? Omit<T, 'id' | 'at' | 'ideaId' | 'commitId' | 'actorId' | 'clientTxnId' | 'seq'>
  : never
export type IntentLogEventDraft = WithoutIntentEventStamp<IntentLogEvent>

export type SavedBoard = {
  version: 1
  cards: Card[]
  connections: Connection[]
  outputs: Output[]
  runs: RunRecord[]
  highlights?: Highlight[]
  highlightTags?: HighlightTag[]
  intentLog?: IntentLogEvent[]
  visualDecayEnabled?: boolean
  aiSettings?: BoardAiSettings
  settings?: SettingsEnvelope
  compactionSummaries?: CompactionSummary[]
  updatedAt: string
}

export type IdeaSummary = {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  lastOpenedAt: string
  settings?: SettingsEnvelope
}

export type IdeaExport = {
  version: 1
  exportedAt: string
  idea: IdeaSummary
  board: SavedBoard
}
