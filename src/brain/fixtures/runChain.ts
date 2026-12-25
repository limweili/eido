import { useGraph } from '../../graph/store'
import { chainStepStatuses } from '../chainStaleness'
import { planChainRun } from '../executionPlan'
import { buildApprovedPaidPlan, runCard } from '../runEngine'

type RunOptions = NonNullable<Parameters<typeof runCard>[1]>

export async function runChain(
  targetAskAiCardId: string,
  { everything, rerunTarget, ...options }: RunOptions & {
    everything?: boolean
    rerunTarget?: boolean
  } = {},
) {
  const state = useGraph.getState()
  const board = state.snapshot()
  const paidResearch = {
    provider: state.settings.provider,
    linkupKey: state.settings.linkupKey,
    linkupKeyPresent: state.linkupKeyPresent,
  }
  const chainPlan = planChainRun(board, targetAskAiCardId)
  const statuses = chainStepStatuses(board, chainPlan, { rerunTarget, paidResearch })
  const stepsToRun = statuses.filter((status) => everything || status.willRun).map(({ step }) => step)
  const reusedStepIds = statuses.map(({ step }) => step.id)
    .filter((id) => !stepsToRun.some((step) => step.id === id))
  const approvedPaidPlan = options.approvedPaidPlan ?? buildApprovedPaidPlan(
    board, stepsToRun.map((step) => step.cardId), paidResearch, state.currentIdeaId,
  )
  const steps: { cardId: string; outcome: Awaited<ReturnType<typeof runCard>> }[] = []
  for (const step of stepsToRun) {
    const outcome = await runCard(step.cardId, {
      ...options,
      approvedPaidPlan,
      ...(step.cardId === targetAskAiCardId ? { chainPlan } : {}),
    })
    steps.push({ cardId: step.cardId, outcome })
    if (!outcome.ok) return { ...outcome, steps, reusedStepIds, failedStepId: step.id }
    if (outcome.status === 'canceled') {
      return { ok: true as const, status: 'canceled' as const, steps, reusedStepIds }
    }
  }
  return {
    ok: true as const,
    status: steps.length ? 'done' as const : 'fresh' as const,
    steps,
    reusedStepIds,
  }
}
