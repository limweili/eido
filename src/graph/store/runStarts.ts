import { isDraft, original } from 'immer'
import { cardAiProvider } from '../../brain/cardAiSettings'
import { withConversationProviders } from '../../brain/conversationProviderIdentity'
import { flattenTranscript } from '../../brain/transcript'
import { newId } from '../../shared/ids'
import { resolveProfileReviewModel } from '../../shared/profileReviewPolicy'
import { findDraftItem, type BoardCommitState } from '../commitFunnel'
import { chosenVersion } from '../graphHelpers'
import { graphIndexForBoard, type GraphIndexBoard } from '../graphIndex'
import { parseProviderRouteProvenance } from '../providerRouteProvenance'
import { createResultCardFor } from '../resultRouting'
import type {
  BoardAiSettings,
  Card,
  Connection,
  ConversationProvenance,
  IntentLogEventDraft,
  OutputVersion,
  RunRecord,
  SourceContextSnapshot,
} from '../types'
import { cloneForLog } from './cardHelpers'
import {
  applyContextOrderNormalization,
  contextOrderNormalizationEvents,
  planConnectionContextOrders,
} from './contextOrders'
import type { StartRunFields } from './types'

function cloneAiAccessPhases(
  phases: RunRecord['aiAccessPhases'],
): NonNullable<RunRecord['aiAccessPhases']> | undefined {
  if (phases === undefined) return undefined
  if (phases.length < 1 || phases.length > 100) {
    throw new Error('AI access provenance is invalid')
  }
  return Object.freeze(phases.map((phase) => {
    const parsed = parseProviderRouteProvenance(phase)
    if (!parsed) throw new Error('AI access provenance is invalid')
    return parsed
  }))
}

export type StartedRun = Readonly<{
  runId: string
  versionId: string
  outputId: string
  resultCardId: string
  createdResultCard: boolean
}>

export type RunStartPlan = Readonly<{
  started: StartedRun
  events: IntentLogEventDraft[]
  chosenVersionBefore: string | undefined
  apply: (draft: BoardCommitState) => void
}>

export function planRunStart(
  board: GraphIndexBoard,
  settings: NonNullable<Parameters<typeof cardAiProvider>[1]>,
  sourceCardId: string,
  kind: RunRecord['kind'],
  fields: StartRunFields,
): RunStartPlan {
  const runId = newId('run')
  const versionId = newId('ver')
  const now = new Date().toISOString()
  const index = graphIndexForBoard(board)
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
        board.cards,
        sourceCardId,
        fields.resultPlacementContext,
      )
      resultCard = ensured.resultCard
      createdResultCard = ensured.createdCard
      if (ensured.createdConnection) {
        const beforeConnections = board.connections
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
      ? settings.provider
      : cardAiProvider(index.cardById(sourceCardId), settings)),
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

  return {
    started: { runId, versionId, outputId, resultCardId, createdResultCard: Boolean(createdResultCard) },
    events,
    chosenVersionBefore: chosenVersion(existingOutput)?.id,
    apply: (draft) => {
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
  }
}

export type ConversationContinuation = Readonly<{
  conversationCardId: string
  versionId: string
  provenance: ConversationProvenance
  sourceContext?: SourceContextSnapshot
  mods?: Pick<RunRecord, 'modIds' | 'appliedMods'>
  aiAccessPhase?: NonNullable<RunRecord['aiAccessPhases']>[number]
}>

export function planConversationContinuation(
  board: GraphIndexBoard,
  settings: BoardAiSettings,
  { conversationCardId, versionId, provenance, sourceContext, mods, aiAccessPhase }: ConversationContinuation,
): Readonly<{
  started: Readonly<{ runId: string; versionId: string }>
  events: IntentLogEventDraft[]
  apply: (draft: BoardCommitState) => void
}> {
  const index = graphIndexForBoard(board)
  const producing = index.runForVersion(versionId)
  const existing = producing?.kind === 'conversation' ? producing : undefined
  const now = new Date().toISOString()
  const provider = settings.provider ?? 'openrouter'
  const model = resolveProfileReviewModel(settings.model)
  if (existing && (
    (existing.provider ?? 'openrouter') !== provider
    || resolveProfileReviewModel(existing.model) !== model
  )) {
    throw new Error('Conversation provider or model changed')
  }
  const modIds = mods?.modIds ?? existing?.modIds ?? provenance.topLevelMods.map((mod) => mod.cardId)
  const appliedMods = mods?.appliedMods ?? existing?.appliedMods ?? []
  const aiAccessPhases = aiAccessPhase === undefined
    ? cloneAiAccessPhases(existing?.aiAccessPhases)
    : cloneAiAccessPhases([...(existing?.aiAccessPhases ?? []), aiAccessPhase])

  const continued: RunRecord = existing
    ? (({ errorMessage: _errorMessage, finishedAt: _finishedAt, ...activeRun }) => ({
        ...activeRun,
        model,
        provider,
        status: 'running' as const,
        modIds,
        appliedMods,
        ...(aiAccessPhases === undefined ? {} : { aiAccessPhases }),
        conversation: { ...provenance, turns: existing.conversation?.turns ?? [] },
      }))(existing)
    : {
        id: newId('run'),
        startedAt: now,
        askAiCardId: conversationCardId,
        model,
        provider,
        usedCardIds: [],
        usedConnectionIds: [],
        modIds,
        appliedMods,
        compiledInstruction: '',
        status: 'running',
        producedVersionId: versionId,
        kind: 'conversation',
        conversation: provenance,
        ...(aiAccessPhases === undefined ? {} : { aiAccessPhases }),
      }
  const runId = continued.id

  return {
    started: { runId, versionId },
    events: [
      existing
        ? { type: 'run.continued', runId, data: { run: cloneForLog(continued) } }
        : { type: 'run.started', runId, data: { run: cloneForLog(continued) } },
    ],
    apply: (draft) => {
      for (const output of draft.outputs) {
        const versionIndex = output.versions.findIndex((v) => v.id === versionId)
        if (versionIndex === -1) continue
        const {
          provisionalReason: _provisionalReason,
          provisionalMessage: _provisionalMessage,
          sourceChangeDismissedSignature: _sourceChangeDismissedSignature,
          ...version
        } = (isDraft(output) ? original(output)! : output).versions[versionIndex]!
        output.versions[versionIndex] = {
          ...version,
          provisional: false,
          ...(sourceContext === undefined ? {} : { sourceContext }),
        }
        output.chosenVersionId = versionId
      }
      const runIndex = draft.runs.findIndex((r) => r.id === runId)
      if (runIndex === -1) draft.runs.push(continued)
      else draft.runs[runIndex] = continued
    },
  }
}
