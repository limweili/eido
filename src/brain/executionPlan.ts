import {
  boardAiSettingsOf,
  DEFAULT_BOARD_AI_PROVIDER,
  DEFAULT_BOARD_AI_REASONING_EFFORT,
} from '../graph/boardAiSettings'
import { CONNECTED_THOUGHT_POLICY, gatherContext } from '../graph/contextQuery'
import { cardById, membersOf, producingAskFor, resultCardFor } from '../graph/graphHelpers'
import type { BoardGraphIndex } from '../graph/graphIndex'
import {
  DEFAULT_COMPACTION_MODE,
  type ExecutionPlanRecord,
  type ExecutionStepRecord,
  type SavedBoard,
} from '../graph/types'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { stableContentHash } from '../shared/stableHash'
import { gatherConnectedThought } from './compiler'
import { isSingleAnswer } from './askMode'
import { resolveConversation } from './conversationCompiler'
import {
  compactionModelForBoard,
  validCachedSummaries,
} from './contextCompaction'
import {
  groupDigestCompatibleCacheKeys,
  groupSummaryInput,
  isDigestCurrent,
} from './groupDigestFreshness'
import { budgetFor } from './modelWindows'
import { askAiSettingsForBoard, cardAiSettingsForBoard } from './cardAiSettings'
import { providerIdentity, providerOf, type AiProvider } from './aiProviderTypes'

export type ExecutionStep = ExecutionStepRecord
export type ExecutionPlan = ExecutionPlanRecord

export type AiExecutionPlan = Readonly<{
  version: 1
  visibleTurns: number
  providerCalls: number
  providerCallManifest: readonly AiProviderCallManifestItem[]
}>

export type AiProviderCallClass =
  | 'visible-reply'
  | 'follow-up'
  | 'group-digest'
  | 'context-compaction'
  | 'speaker-name'

export type AiProviderCallManifestItem = Readonly<{
  callClass: AiProviderCallClass
  providerModelId: string
  provider?: AiProvider
  optional?: true
}>

export type AiExecutionAction =
  | Readonly<{ kind: 'ask'; askAiCardId: string }>
  | Readonly<{
      kind: 'chain'
      targetAskAiCardId: string
      askAiCardIds: readonly string[]
    }>
  | Readonly<{
      kind: 'conversation'
      conversationCardId: string
      count?: number
      turnsPerParticipant?: number
      delegated?: boolean
    }>
  | Readonly<{
      kind: 'variations'
      askAiCardId: string
      count: number
      askAiCardIds: readonly string[]
    }>
  | Readonly<{ kind: 'followUp'; providerModelId: string; provider?: AiProvider }>
  | Readonly<{ kind: 'groupCompression'; groupCardId: string }>
  | Readonly<{ kind: 'modComposed' }>

export type ConversationExecutionPlan = Readonly<{
  version: 1
  rootCardId: string
  targetKind: 'conversation'
  participants: readonly Readonly<{
    cardId: string
    speakerLabel: string
  }>[]
  turnsPerParticipant: number
  totalTurns: number
  fingerprint: string
}>

export function boardExecutionEnvelope(board: SavedBoard): Readonly<{
  provider: string
  defaultModel: string
  systemPrompt: string
  reasoningEffort: string
  compactionMode: string
}> {
  const settings = boardAiSettingsOf(board)
  return Object.freeze({
    provider: settings?.provider ?? DEFAULT_BOARD_AI_PROVIDER,
    defaultModel: effectiveExecutionModel(board),
    systemPrompt: settings?.systemPrompt ?? '',
    reasoningEffort: settings?.reasoningEffort ?? DEFAULT_BOARD_AI_REASONING_EFFORT,
    compactionMode: settings?.compactionMode ?? DEFAULT_COMPACTION_MODE,
  })
}

export function effectiveExecutionModel(board: SavedBoard, cardModel?: string): string {
  const settings = boardAiSettingsOf(board)
  return resolveProfileReviewModel(
    cardModel?.trim()
      || settings?.model?.trim()
      || settings?.models[0]?.trim()
      || '',
  )
}

export function planAskRun(board: SavedBoard, askAiCardId: string): ExecutionPlan {
  const selection = gatherContext(board, askAiCardId, CONNECTED_THOUGHT_POLICY)

  const digestSteps: ExecutionStep[] = selection.entries
    .filter((entry) => entry.groupMode === 'compress')
    .map((entry) => ({
      id: `digest:${entry.connectionId}`,
      kind: 'groupDigest' as const,
      cardId: entry.cardId,
      dependsOn: [],
      connectionId: entry.connectionId,
    }))

  const askStep: ExecutionStep = {
    id: `ask:${askAiCardId}`,
    kind: 'ask',
    cardId: askAiCardId,
    dependsOn: digestSteps.map((step) => step.id),
    contextPolicy: selection.policy,
  }

  return { version: 1, rootCardId: askAiCardId, steps: [...digestSteps, askStep] }
}

export function groupDigestSteps(plan: ExecutionPlan): ExecutionStep[] {
  return plan.steps.filter((step) => step.kind === 'groupDigest')
}

export function planChainRun(
  board: SavedBoard,
  targetAskAiCardId: string,
  graph?: BoardGraphIndex,
): ExecutionPlan {
  const resolveCard = (id: string) => (graph ? graph.cardById(id) : cardById(board, id))
  const resolveProducer = (resultId: string) =>
    graph ? graph.producingAskFor(resultId) : producingAskFor(board, resultId)
  const steps: ExecutionStep[] = []
  const planned = new Map<string, string>()
  const visiting = new Set<string>()

  const visit = (askCardId: string): string | undefined => {
    const existing = planned.get(askCardId)
    if (existing) return existing
    if (visiting.has(askCardId)) return undefined
    visiting.add(askCardId)

    const selection = gatherContext(board, askCardId, CONNECTED_THOUGHT_POLICY, graph)
    const dependsOn: string[] = []
    for (const entry of selection.entries) {
      if (entry.relation === 'constrains') continue
      const entryCard = resolveCard(entry.cardId)
      if (entryCard?.kind === 'askAi') {
        if (!isSingleAnswer(board, entryCard)) continue
        const producerStepId = visit(entryCard.id)
        if (producerStepId && !dependsOn.includes(producerStepId)) dependsOn.push(producerStepId)
        continue
      }
      if (entryCard?.kind !== 'result') continue
      const producer = resolveProducer(entry.cardId)
      if (!producer) continue
      if (producer.kind === 'askAi' && !isSingleAnswer(board, producer)) continue
      const producerStepId = visit(producer.id)
      if (producerStepId && !dependsOn.includes(producerStepId)) dependsOn.push(producerStepId)
    }

    visiting.delete(askCardId)
    const stepId = `ask:${askCardId}`
    planned.set(askCardId, stepId)
    steps.push({
      id: stepId,
      kind: 'ask',
      cardId: askCardId,
      dependsOn,
      contextPolicy: selection.policy,
    })
    return stepId
  }

  const rootCard = resolveCard(targetAskAiCardId)
  if (rootCard?.kind === 'askAi' && isSingleAnswer(board, rootCard)) {
    visit(targetAskAiCardId)
  }
  return { version: 1, rootCardId: targetAskAiCardId, steps }
}

export function planConversationRun(
  board: SavedBoard,
  conversationCardId: string,
): ConversationExecutionPlan | undefined {
  if (cardById(board, conversationCardId)?.kind !== 'conversation') return undefined
  const resolved = resolveConversation(board, conversationCardId)
  const participants = Object.freeze(resolved.participants.map((participant, index) => (
    Object.freeze({
      cardId: participant.cardId,
      speakerLabel: participant.title.trim() || `Speaker ${index + 1}`,
    })
  )))
  const turnsPerParticipant = resolved.settings.turnsPerParticipant
  const fingerprint = `conversation:${stableContentHash({
    executionEnvelope: boardExecutionEnvelope(board),
    settings: resolved.settings,
    participants: resolved.participants.map((participant) => ({
      cardId: participant.cardId,
      title: participant.title,
      model: effectiveExecutionModel(board, participant.model),
      role: participant.role,
      privateContext: participant.privateContext.text,
      usedCardIds: participant.privateContext.usedCardIds,
      usedConnectionIds: participant.privateContext.usedConnectionIds,
      participantMods: participant.participantMods,
      assets: participant.assets,
    })),
    sharedContext: resolved.sharedContext,
    alreadyExplored: resolved.alreadyExplored.map((entry) => ({
      cardId: entry.cardId,
      connectionId: entry.connectionId,
      relation: entry.relation,
      text: entry.text,
      groupMode: entry.groupMode,
    })),
    topLevelMods: resolved.topLevelMods,
    appliedMods: resolved.appliedMods,
    sharedAssets: resolved.sharedAssets,
    alreadyExploredAssets: resolved.alreadyExploredAssets,
  })}`
  return Object.freeze({
    version: 1,
    rootCardId: conversationCardId,
    targetKind: 'conversation',
    participants,
    turnsPerParticipant,
    totalTurns: participants.length * turnsPerParticipant,
    fingerprint,
  })
}

export function planAiExecution(
  board: SavedBoard,
  action: AiExecutionAction,
): AiExecutionPlan | undefined {
  switch (action.kind) {
    case 'ask':
      return planAskBatch(board, [action.askAiCardId])
    case 'chain':
      if (cardById(board, action.targetAskAiCardId)?.kind !== 'askAi') return undefined
      return planAskBatch(board, action.askAiCardIds)
    case 'conversation': {
      const plan = planConversationRun(board, action.conversationCardId)
      const count = action.count ?? 1
      const turnsPerParticipant = action.turnsPerParticipant ?? plan?.turnsPerParticipant
      if (!plan || !validBatchCount(count) || !validBatchCount(turnsPerParticipant ?? 0)) {
        return undefined
      }
      const visibleTurns = plan.participants.length * turnsPerParticipant! * count
      const compactionCalls = uncachedConversationContextCompactionCount(
        board,
        action.conversationCardId,
      )
      const manifest = conversationProviderCallManifest(
        board,
        action.conversationCardId,
        count,
        turnsPerParticipant!,
        Boolean(action.delegated),
        compactionCalls,
      )
      return aiExecutionPlan(visibleTurns, manifest)
    }
    case 'variations':
      if (!validBatchCount(action.count)
        || action.askAiCardIds.filter((cardId) => cardId === action.askAiCardId).length
          !== action.count) return undefined
      return planAskBatch(board, action.askAiCardIds)
    case 'followUp':
      return aiExecutionPlan(1, [{
        callClass: 'follow-up',
        ...providerIdentity(providerOf(action)),
        providerModelId: resolveProfileReviewModel(action.providerModelId),
      }])
    case 'groupCompression': {
      const group = cardById(board, action.groupCardId)
      if (!group || group.kind !== 'group') return undefined
      const { provider, model } = cardAiSettingsForBoard(board, group)
      return groupSummaryInput(board, group, membersOf(board, group.id))
        ? aiExecutionPlan(0, [{
            callClass: 'group-digest',
            ...providerIdentity(provider),
            providerModelId: model,
          }])
        : undefined
    }
    case 'modComposed':
      return aiExecutionPlan(0, [])
  }
}

function conversationProviderCallManifest(
  board: SavedBoard,
  conversationCardId: string,
  count: number,
  turnsPerParticipant: number,
  delegated: boolean,
  compactionCalls: number,
): readonly AiProviderCallManifestItem[] {
  const resolved = resolveConversation(board, conversationCardId)
  const defaultModel = effectiveExecutionModel(board)
  const participantSettings = resolved.participants.map((participant) => cardAiSettingsForBoard(board, cardById(board, participant.cardId)))
  const participantModels = participantSettings.map((settings) => settings.model)
  const defaultProvider = cardAiSettingsForBoard(board).provider
  const manifest: AiProviderCallManifestItem[] = []
  for (let variation = 0; variation < count; variation += 1) {
    manifest.push(...Array.from({ length: compactionCalls }, (): AiProviderCallManifestItem => (
      Object.freeze({
        callClass: 'context-compaction',
        ...providerIdentity(defaultProvider),
        providerModelId: compactionModelForBoard(board),
        optional: true,
      })
    )))
    if (variation === 0 && !delegated) {
      manifest.push(...resolved.participants
        .filter((participant) => !participant.title.trim())
        .map((): AiProviderCallManifestItem => Object.freeze({
          callClass: 'speaker-name',
          ...providerIdentity(defaultProvider),
          providerModelId: defaultModel,
          optional: true,
        })))
    }
    const visibleTurns = resolved.participants.length * turnsPerParticipant
    manifest.push(...Array.from({ length: visibleTurns }, (_, index): AiProviderCallManifestItem => (
      Object.freeze({
        callClass: 'visible-reply',
        ...providerIdentity(participantSettings[index % participantSettings.length]!.provider),
        providerModelId: participantModels[index % participantModels.length]!,
      })
    )))
  }
  return Object.freeze(manifest)
}

function planAskBatch(
  board: SavedBoard,
  askAiCardIds: readonly string[],
): AiExecutionPlan | undefined {
  if (askAiCardIds.length === 0
    || askAiCardIds.some((cardId) => cardById(board, cardId)?.kind !== 'askAi')) {
    return undefined
  }
  const plans = askAiCardIds.map((cardId) => planAskRun(board, cardId))
  const compactionCalls = conservativeAskCompactionCounts(board, plans)
  const providerGenerations = new Map<string, number>()
  const refreshedGroupGenerations = new Map<string, string>()
  const manifest: AiProviderCallManifestItem[] = []

  for (const [index, plan] of plans.entries()) {
    const seenGroups = new Set<string>()
    for (const step of groupDigestSteps(plan)) {
      if (seenGroups.has(step.cardId)) continue
      seenGroups.add(step.cardId)
      const group = cardById(board, step.cardId)
      if (!group || group.kind !== 'group') continue
      const members = membersOf(board, group.id)
      if (!groupSummaryInput(board, group, members)) continue
      const { model, provider } = cardAiSettingsForBoard(board, group)
      const producerIds = members.flatMap((member) => {
        if (member.kind === 'askAi') return [member.id]
        if (member.kind !== 'result') return []
        const producer = producingAskFor(board, member.id)
        return producer ? [producer.id] : []
      })
      const generation = producerIds
        .map((producerId) => `${producerId}:${providerGenerations.get(producerId) ?? 0}`)
        .join('|')
      const refreshedGeneration = refreshedGroupGenerations.get(group.id)
      const output = board.outputs.find((candidate) => candidate.resultCardId === group.id)
      const keys = groupDigestCompatibleCacheKeys(board, group, members, model)
      const invalidatedByEarlierAsk = producerIds.some((producerId) => (
        (providerGenerations.get(producerId) ?? 0) > 0
      ))
      const needsRefresh = refreshedGeneration === undefined
        ? invalidatedByEarlierAsk || !isDigestCurrent(output, keys, board.runs)
        : refreshedGeneration !== generation
      if (needsRefresh) {
        manifest.push(Object.freeze({
          callClass: 'group-digest',
          ...providerIdentity(provider),
          providerModelId: model,
        }))
        refreshedGroupGenerations.set(group.id, generation)
      }
    }

    const ask = cardById(board, plan.rootCardId)
    const askSettings = askAiSettingsForBoard(board, ask)
    manifest.push(...Array.from(
      { length: compactionCalls[index] ?? 0 },
      (): AiProviderCallManifestItem => Object.freeze({
        callClass: 'context-compaction',
        ...providerIdentity(askSettings.provider),
        providerModelId: askSettings.model,
        optional: true,
      }),
    ))
    manifest.push(Object.freeze({
      callClass: 'visible-reply',
      ...providerIdentity(askSettings.provider),
      providerModelId: askSettings.model,
    }))
    providerGenerations.set(
      plan.rootCardId,
      (providerGenerations.get(plan.rootCardId) ?? 0) + 1,
    )
  }

  return aiExecutionPlan(askAiCardIds.length, manifest)
}

function conservativeAskCompactionCounts(
  board: SavedBoard,
  plans: readonly ExecutionPlan[],
): readonly number[] {
  const settings = boardAiSettingsOf(board)
  const compactionMode = settings?.compactionMode ?? DEFAULT_COMPACTION_MODE
  const changedContextCardIds = new Set<string>()
  const groupCurrent = new Map<string, boolean>()
  const groupMemberIds = new Map<string, ReadonlySet<string>>()
  const groupIds = new Set(plans.flatMap((plan) => groupDigestSteps(plan)
    .map((step) => step.cardId)))

  for (const groupId of groupIds) {
    const group = cardById(board, groupId)
    if (!group || group.kind !== 'group') continue
    const members = membersOf(board, groupId)
    if (!groupSummaryInput(board, group, members)) continue
    const model = cardAiSettingsForBoard(board, group).model
    groupCurrent.set(groupId, isDigestCurrent(
      board.outputs.find((candidate) => candidate.resultCardId === groupId),
      groupDigestCompatibleCacheKeys(board, group, members, model),
      board.runs,
    ))
    groupMemberIds.set(groupId, new Set(members.map((member) => member.id)))
  }

  return plans.map((plan) => {
    for (const groupId of new Set(groupDigestSteps(plan).map((step) => step.cardId))) {
      if (groupCurrent.get(groupId) === false) {
        changedContextCardIds.add(groupId)
        groupCurrent.set(groupId, true)
      }
    }

    const ask = cardById(board, plan.rootCardId)
    const askSettings = askAiSettingsForBoard(board, ask)
    const model = askSettings.model
    const compactionModel = model
    const compiled = gatherConnectedThought(board, plan.rootCardId, {
      budgetTokens: budgetFor(model, askSettings.provider),
      mode: compactionMode,
      summaries: new Map(),
    })
    const inputs = compiled.compactionInputs ?? {}
    const cached = validCachedSummaries(board, inputs, compactionModel, askSettings.provider)
    const candidates = new Set(Object.keys(inputs))
    if (compactionMode !== 'never') {
      for (const entry of compiled.preview.context) {
        if (changedContextCardIds.has(entry.cardId)) candidates.add(entry.cardId)
      }
    }
    const count = [...candidates].filter((cardId) => (
      changedContextCardIds.has(cardId) || !cached.has(cardId)
    )).length

    const producedIds = [plan.rootCardId]
    const producedResultId = resultCardFor(board, plan.rootCardId)?.id
    if (producedResultId) producedIds.push(producedResultId)
    for (const producedId of producedIds) {
      changedContextCardIds.add(producedId)
      for (const [groupId, memberIds] of groupMemberIds) {
        if (!memberIds.has(producedId)) continue
        changedContextCardIds.add(groupId)
        groupCurrent.set(groupId, false)
      }
    }
    return count
  })
}

function uncachedConversationContextCompactionCount(
  board: SavedBoard,
  conversationCardId: string,
): number {
  const settings = boardAiSettingsOf(board)
  const resolved = resolveConversation(board, conversationCardId, {
    mode: settings?.compactionMode ?? DEFAULT_COMPACTION_MODE,
    summaries: new Map(),
    budgetTokensForModel: (candidate, provider) => budgetFor(
      effectiveExecutionModel(board, candidate),
      provider ?? settings?.provider ?? DEFAULT_BOARD_AI_PROVIDER,
    ),
  })
  const inputs: Record<string, string> = {}
  for (const participant of resolved.participants) {
    Object.assign(inputs, participant.privateContext.compactionInputs ?? {})
  }
  const cached = validCachedSummaries(board, inputs, compactionModelForBoard(board))
  return Object.keys(inputs).filter((cardId) => !cached.has(cardId)).length
}

function aiExecutionPlan(
  visibleTurns: number,
  providerCallManifest: readonly AiProviderCallManifestItem[],
): AiExecutionPlan {
  return Object.freeze({
    version: 1,
    visibleTurns,
    providerCalls: providerCallManifest.length,
    providerCallManifest: Object.freeze([...providerCallManifest]),
  })
}

function validBatchCount(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}
