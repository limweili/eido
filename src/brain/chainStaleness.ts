import { cardById, chosenVersion, outputForResultCard, resultCardFor, runById } from '../graph/graphHelpers'
import { CONNECTED_THOUGHT_POLICY, gatherContext } from '../graph/contextQuery'
import type { BoardGraphIndex } from '../graph/graphIndex'
import type { SavedBoard } from '../graph/types'
import { providerOf } from './aiProviderTypes'
import { askAiSettingsForBoard } from './cardAiSettings'
import { cardUsesPaidResearch, type PaidResearchSettings } from './agenticRun'
import { isSingleAnswer, readAskV3State } from './askMode'
import { chosenInlineAnswer, hasSettledAskOutput, isSettledInlineAnswer } from './askOutput'
import { planChainRun, type ExecutionPlan, type ExecutionStep } from './executionPlan'
import { sourceChangeStatus } from './sourceContext'

export type ChainStepReason =
  | 'never-ran'
  | 'source-changed'
  | 'upstream-ran'
  | 'target-rerun'
  | 'fresh'
  | 'research-reused'

export type ChainStepStatusOptions = {
  rerunTarget?: boolean
  paidResearch?: PaidResearchSettings
}

export type ChainStepStatus = {
  step: ExecutionStep
  willRun: boolean
  reason: ChainStepReason
  modelChanged?: boolean
  changedSourceLabels?: string[]
}

function normalizeStatusOptions(
  input?: ChainStepStatusOptions | PaidResearchSettings,
): ChainStepStatusOptions {
  if (!input) return {}
  if ('rerunTarget' in input || 'paidResearch' in input) {
    return input as ChainStepStatusOptions
  }
  if ('provider' in input || 'linkupKey' in input || 'linkupKeyPresent' in input) {
    return { paidResearch: input as PaidResearchSettings }
  }
  return {}
}

export function chainStepStatuses(
  board: SavedBoard,
  plan: ExecutionPlan,
  optionsOrPaidResearch?: ChainStepStatusOptions | PaidResearchSettings,
  graph?: BoardGraphIndex,
): ChainStepStatus[] {
  const options = normalizeStatusOptions(optionsOrPaidResearch)
  const byStepId = new Map<string, ChainStepStatus>()
  const statuses: ChainStepStatus[] = []
  const resolveCard = (id: string) => (graph ? graph.cardById(id) : cardById(board, id))

  for (const step of plan.steps) {
    const freshness: AskFreshness = step.kind === 'ask'
      ? askStepFreshness(board, step.cardId, graph)
      : { reason: 'fresh' }
    let reason: ChainStepReason = freshness.reason
    if (reason === 'fresh' && step.dependsOn.some((id) => byStepId.get(id)?.willRun)) {
      reason = 'upstream-ran'
    }
    if (
      step.kind === 'ask'
      && step.cardId !== plan.rootCardId
      && (reason === 'source-changed' || reason === 'upstream-ran')
    ) {
      const ask = resolveCard(step.cardId)
      if (cardUsesPaidResearch(ask, options.paidResearch)) {
        reason = 'research-reused'
      }
    }
    if (reason === 'fresh' && options.rerunTarget && step.kind === 'ask' && step.cardId === plan.rootCardId) {
      reason = 'target-rerun'
    }
    const willRun = reason !== 'fresh' && reason !== 'research-reused'
    const status: ChainStepStatus = {
      step,
      willRun,
      reason,
      ...(freshness.modelChanged ? { modelChanged: true } : {}),
      ...(freshness.changedSourceLabels?.length
        ? { changedSourceLabels: freshness.changedSourceLabels }
        : {}),
    }
    byStepId.set(step.id, status)
    statuses.push(status)
  }

  return statuses
}

export function chainRunPreview(
  board: SavedBoard,
  targetAskAiCardId: string,
  optionsOrPaidResearch?: ChainStepStatusOptions | PaidResearchSettings,
  graph?: BoardGraphIndex,
): ChainStepStatus[] {
  const options = normalizeStatusOptions(optionsOrPaidResearch)
  return chainStepStatuses(
    board,
    planChainRun(board, targetAskAiCardId, graph),
    {
      rerunTarget: options.rerunTarget ?? true,
      paidResearch: options.paidResearch,
    },
    graph,
  )
}

export function extraRunCount(statuses: readonly ChainStepStatus[], targetAskAiCardId: string): number {
  return statuses.filter((status) => status.willRun && status.step.cardId !== targetAskAiCardId).length
}

export function reusedUpstreamCount(
  statuses: readonly ChainStepStatus[],
  targetAskAiCardId?: string,
): number {
  return statuses.filter(
    (status) => !status.willRun && (targetAskAiCardId === undefined || status.step.cardId !== targetAskAiCardId),
  ).length
}

export function willRunCount(statuses: readonly ChainStepStatus[]): number {
  return statuses.filter((status) => status.willRun).length
}

export type AskFreshness = {
  reason: 'never-ran' | 'source-changed' | 'fresh'
  modelChanged?: boolean
  changedSourceLabels?: string[]
}

export function askStepFreshness(
  board: SavedBoard,
  askAiCardId: string,
  graph?: BoardGraphIndex,
): AskFreshness {
  const ask = graph ? graph.cardById(askAiCardId) : cardById(board, askAiCardId)
  const selected = askAiSettingsForBoard(board, ask)
  const selectedModel = selected.model

  const result = graph ? graph.resultCardFor(askAiCardId) : resultCardFor(board, askAiCardId)
  const output = result
    ? (graph ? graph.outputForResultCard(result.id) : outputForResultCard(board, result.id))
    : undefined
  const chosen = chosenVersion(output)
  const chosenRun = chosen
    ? (graph ? graph.runById(chosen.fromRunId) : runById(board, chosen.fromRunId))
    : undefined
  const legacySettled = Boolean(
    chosen && !chosen.provisional && chosen.text.trim() && (!chosenRun || chosenRun.status === 'done'),
  )

  if (ask?.kind === 'askAi') {
    const askState = readAskV3State(ask.meta)
    if (isSingleAnswer(board, ask)) {
      const inlineChosen = chosenInlineAnswer(askState)
      const legacyIsNewer = Boolean(
        legacySettled
        && chosen
        && inlineChosen
        && Date.parse(chosen.createdAt) > Date.parse(inlineChosen.createdAt),
      )
      if (isSettledInlineAnswer(inlineChosen) && !legacyIsNewer) {
        const modelChanged = Boolean((selectedModel && inlineChosen.model && selectedModel !== inlineChosen.model)
          || (inlineChosen.provider && inlineChosen.provider !== selected.provider))
        if (!inlineChosen.sourceContext) {
          return {
            reason: 'source-changed',
            ...(modelChanged ? { modelChanged: true } : {}),
          }
        }
        const liveSelection = gatherContext(board, askAiCardId, CONNECTED_THOUGHT_POLICY, graph)
        let topologyChanged: boolean
        if (Array.isArray(inlineChosen.contextTopology)) {
          const liveEntries = liveSelection.entries
          const recordedEntries = inlineChosen.contextTopology
          topologyChanged =
            liveEntries.length !== recordedEntries.length
            || liveEntries.some((liveEntry, index) => {
              const recorded = recordedEntries[index]
              return (
                !recorded
                || liveEntry.cardId !== recorded.cardId
                || liveEntry.relation !== recorded.relation
                || liveEntry.hop !== recorded.hop
                || (liveEntry.groupMode ?? undefined) !== (recorded.groupMode ?? undefined)
              )
            })
        } else {
          const liveUsedIds = new Set(liveSelection.usedCardIds)
          const recordedInputIds = new Set(
            inlineChosen.sourceContext.sources
              .map((source) => source.cardId)
              .filter((cardId) => cardId !== askAiCardId),
          )
          topologyChanged =
            liveUsedIds.size !== recordedInputIds.size
            || [...liveUsedIds].some((id) => !recordedInputIds.has(id))
        }
        const sourceChanges = sourceChangeStatus(
          board,
          {
            id: inlineChosen.id,
            number: inlineChosen.number,
            text: inlineChosen.text,
            createdAt: inlineChosen.createdAt,
            fromRunId: '',
            sourceContext: inlineChosen.sourceContext,
          },
          { ownerCardId: askAiCardId },
        )
        const changedSourceLabels = sourceChanges
          ? uniqueLabels(sourceChanges.changes.map((change) => change.label))
          : []
        if (modelChanged || topologyChanged || sourceChanges) {
          return {
            reason: 'source-changed',
            ...(modelChanged ? { modelChanged: true } : {}),
            ...(changedSourceLabels.length ? { changedSourceLabels } : {}),
          }
        }
        return { reason: 'fresh' }
      }
    } else if (hasSettledAskOutput(board, ask)) {
      return { reason: 'fresh' }
    }
  }

  if (!result) return { reason: 'never-ran' }
  if (!chosen || chosen.provisional) return { reason: 'never-ran' }
  if (!chosen.text.trim() || (chosenRun && chosenRun.status !== 'done')) return { reason: 'never-ran' }
  const modelChanged = Boolean(chosenRun && ((selected.model && selected.model !== chosenRun.model)
    || selected.provider !== providerOf(chosenRun)))
  const sourceChanges = sourceChangeStatus(board, chosen, { ownerCardId: askAiCardId })
  const changedSourceLabels = sourceChanges
    ? uniqueLabels(sourceChanges.changes.map((change) => change.label))
    : []
  if (modelChanged || sourceChanges) {
    return {
      reason: 'source-changed',
      ...(modelChanged ? { modelChanged: true } : {}),
      ...(changedSourceLabels.length ? { changedSourceLabels } : {}),
    }
  }
  return { reason: 'fresh' }
}

function uniqueLabels(labels: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of labels) {
    const label = raw.trim()
    if (!label || seen.has(label)) continue
    seen.add(label)
    out.push(label)
  }
  return out
}
