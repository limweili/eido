import { isActiveBoardReplacing, isProfileMutationAdmitted, linkupKeyOf, readBoard, useGraph } from '../graph/store'
import { SEND_TAKEN_BACK } from '../graph/store/askSends'
import { versionChosenBeforeRun } from '../graph/store/runSettlement'
import { keepRun, markRunTakenBack } from '../graph/store/savableOutputs'
import { cardById, cardLabel, membersOf } from '../graph/graphHelpers'
import type { ResultPlacementContext } from '../graph/resultCardPlacement'
import { DEFAULT_COMPACTION_MODE } from '../graph/types'
import type { AgentRunAttribution, Card, RunRecord, SavedBoard } from '../graph/types'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { isSingleAnswer } from './askMode'
import { gatherConnectedThought, type CompiledInstruction } from './compiler'
import {
  AGENT_RUN_VARIATION_LIMITS,
  type AgentRunArtifactReference,
} from './agentRunContract'
import { sendableAssets } from './leftOut'
import { budgetFor } from './modelWindows'
import {
  groupDigestSteps,
  planAiExecution,
  planAskRun,
  type AiProviderCallClass,
  type AiProviderCallManifestItem,
  type ExecutionPlan,
} from './executionPlan'
import {
  buildGroupDigestInstruction,
  chosenDigestVersion,
  groupContentMembers,
  groupDigestCacheKey,
  groupDigestCompatibleCacheKeys,
  groupDigestFreshness,
  groupSummaryInput,
  groupRelationshipConnectionIds,
  hasOnlyImagesTheSummaryCannotRead,
  isDigestCurrent,
  withoutUnsettledGroupDigests,
} from './groupDigestFreshness'
import {
  AiError,
  bindCompletionAccess,
  type CompletionStream as ProviderCompletionStream,
} from './openRouter'
import {
  aiAccessFailure,
  resolveEngineAiAccess,
  type AiAccessFailure,
} from './aiAccess'
import {
  createAiExecutionBatch,
  type AiExecutionBatch,
} from './aiExecutionBatch'
import { localProviderCompletions } from './aiProvider'
import { cardAiProvider, cardAiSettingsForBoard, resolveCardAiSettings } from './cardAiSettings'
import { providerIdentity, type AiProvider } from './aiProviderTypes'
import {
  effectiveCardReach,
  type EffectiveCardReach,
  type PaidResearchSettings,
  type RunToolStep,
} from './agenticRun'
import { editedCard } from './editedCard'
import { abortWhenRunIsTakenBack, compileUnderBudget, ContextChangedMeanwhile, createAbortRegistry, interruptedText, isRunCanceled, mayStartRun, plainError } from './runLifecycle'
import { researchDepthOf } from './researchDepth'
import type { ResearchReasoningDepth } from './linkup'
import { resolveBoardWorkspaceId } from './boardFolders'
import { researchJobOf } from './researchJobMeta'
import type { ReachMode } from './reachMode'
import {
  eidoWebToolSetFor,
  resumeResearchJob,
  WEB_TOOL_PROMPT_RESERVE_TOKENS,
} from './webTools'
import { withoutImagesNotSent } from './imageInput'
import {
  createSourceContextSnapshot,
  sourceRefsForCompiled,
  type SourceContextRef,
} from './sourceContext'

export type RunOutcome =
  | {
      ok: true
      status: 'done'
      versionId: string
      artifacts: readonly AgentRunArtifactReference[]
    }
  | {
      ok: true
      status: 'canceled'
      versionId?: string
      artifacts: readonly AgentRunArtifactReference[]
    }
  | {
      ok: false
      reason: 'no-key' | 'no-connections' | 'plan-changed' | 'failed'
      message: string
      changedCard?: string
      artifacts: readonly AgentRunArtifactReference[]
    }
  | (AiAccessFailure & Readonly<{
      artifacts: readonly AgentRunArtifactReference[]
    }>)

export type CompletionStream = ProviderCompletionStream

type RunOptions = {
  variationNote?: string
  temperature?: number
  stream?: CompletionStream
  chainPlan?: ExecutionPlan
  resultPlacementContext?: ResultPlacementContext
  triggeredBy?: AgentRunAttribution
  admittedPlan?: ExecutionPlan
  approvedPaidPlan?: ChainApprovedPaidPlan
  admissionGuard?: (inFlightArtifacts: readonly AgentRunArtifactReference[]) => boolean
}

type AdmittedRunOptions = RunOptions & Readonly<{
  executionBatch: AiExecutionBatch
}>

export type AgentAskVariationOptions = Readonly<{
  admittedPlan: ExecutionPlan
  chainPlan: ExecutionPlan
  admissionGuard: (inFlightArtifacts: readonly AgentRunArtifactReference[]) => boolean
  triggeredBy: AgentRunAttribution
  variationIndex: number
  variationCount: number
  stream?: CompletionStream
}>

type StreamRunOptions = {
  stream: CompletionStream
  executionBatch: AiExecutionBatch
  controller: AbortController
  ideaId: string | null
  triggeredBy?: AgentRunAttribution
  admissionGuard?: () => boolean
  partOfSend?: boolean
}

class CanceledRun extends Error {
  constructor(readonly artifacts: readonly AgentRunArtifactReference[]) {
    super('canceled')
  }
}

class FailedRun extends Error {
  constructor(
    readonly detail: unknown,
    readonly artifacts: readonly AgentRunArtifactReference[],
  ) {
    super('failed')
  }
}

class PlanChangedRun extends Error {
  constructor(readonly artifacts: readonly AgentRunArtifactReference[] = Object.freeze([]), readonly changedCard?: Card) {
    super('plan-changed')
  }
}

const activeRuns = createAbortRegistry()
const activePaidResearchRuns = new Set<string>()

function runScopeKey(ideaId: string | null, cardId: string): string {
  return `${ideaId ?? '__none__'}:${cardId}`
}

function runKind(run: RunRecord): NonNullable<RunRecord['kind']> {
  return run.kind ?? 'ask'
}

function runningAiRuns(cardId: string): RunRecord[] {
  return useGraph
    .getState()
    .runs.filter((run) => run.askAiCardId === cardId && run.status === 'running' && runKind(run) !== 'conversation')
}

function throwIfCanceled(signal: AbortSignal): void {
  if (signal.aborted) throw new CanceledRun(Object.freeze([]))
}

const activeRunProgress = new Map<string, {
  finalText: () => string
  toolSteps: () => readonly RunToolStep[]
}>()

export function cancelAiRun(
  cardId: string,
  ideaId: string | null = useGraph.getState().currentIdeaId,
): void {
  activeRuns.abort(runScopeKey(ideaId, cardId))
  const state = useGraph.getState()
  if (state.currentIdeaId !== ideaId) return
  for (const run of runningAiRuns(cardId)) {
    const progress = activeRunProgress.get(run.id)
    const opts = progress
      ? {
          finalText: progress.finalText(),
          ...(progress.toolSteps().length > 0 ? { appendToolSteps: [...progress.toolSteps()] } : {}),
        }
      : undefined
    void state.cancelRun(run.id, ideaId, opts).catch(() => state.cancelRun(run.id, ideaId)).catch(() => {})
  }
}

function assetsForCards(cards: Card[]) {
  return cards.flatMap((card) =>
    sendableAssets(card).map((asset) => ({
      kind: asset.kind,
      name: asset.name,
      mimeType: asset.mimeType,
      dataUrl: asset.dataUrl,
    })),
  )
}

function hasExecutionBatch(options: RunOptions | AdmittedRunOptions): options is AdmittedRunOptions {
  return 'executionBatch' in options
}

type BegunRunIdentity = Readonly<{
  runId: string
  versionId: string
  outputId: string
  resultCardId: string
}>

function durableArtifacts(
  identity: BegunRunIdentity,
  sourceCardId: string,
): readonly AgentRunArtifactReference[] {
  const artifacts: AgentRunArtifactReference[] = []
  if (useGraph.getState().runs.some((run) => run.id === identity.runId)) {
    artifacts.push(Object.freeze({
      kind: 'run-record',
      recordId: identity.runId,
      cardId: sourceCardId,
    }))
  }
  const output = useGraph.getState().outputs.find((candidate) => candidate.id === identity.outputId)
  if (output?.versions.some((version) => version.id === identity.versionId)) {
    artifacts.push(Object.freeze({
      kind: 'output-version',
      recordId: identity.versionId,
      outputId: identity.outputId,
      versionId: identity.versionId,
      cardId: identity.resultCardId,
    }))
  }
  return Object.freeze(artifacts)
}

const NOT_STARTED: RunOutcome = Object.freeze({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })

export async function runCard(
  askAiCardId: string,
  opts: RunOptions = {},
): Promise<RunOutcome> {
  return runCardWithAccess(askAiCardId, opts)
}

async function runCardWithAccess(
  askAiCardId: string,
  opts: RunOptions | AdmittedRunOptions,
): Promise<RunOutcome> {
  if (!mayStartRun()) {
    if (hasExecutionBatch(opts)) await opts.executionBatch.release('cancelled')
    return NOT_STARTED
  }
  const store = useGraph.getState()
  if (
    isActiveBoardReplacing()
    || (opts.approvedPaidPlan?.ideaId !== undefined
      && store.currentIdeaId !== opts.approvedPaidPlan.ideaId)
  ) {
    if (hasExecutionBatch(opts)) await opts.executionBatch.release('failed')
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }
  const initialIdeaId = opts.approvedPaidPlan?.ideaId !== undefined
    ? opts.approvedPaidPlan.ideaId
    : store.currentIdeaId
  const { apiKey } = store.settings
  let prerequisiteArtifacts: readonly AgentRunArtifactReference[] = Object.freeze([])
  const admissionIsCurrent = (): boolean => (
    opts.admissionGuard?.(prerequisiteArtifacts) ?? true
  )

  const initialBoard = store.snapshot()
  const askCard = store.cards.find((c) => c.id === askAiCardId)
  if (askCard?.kind === 'askAi' && !isSingleAnswer(initialBoard, askCard)) {
    if (hasExecutionBatch(opts)) await opts.executionBatch.release('failed')
    return {
      ok: false,
      reason: 'failed',
      message: 'errGeneric',
      artifacts: Object.freeze([]),
    }
  }
  const executionSettings = resolveCardAiSettings(askCard, store.settings)
  const { model, provider, reasoningEffort, systemPrompt = '' } = executionSettings
  const initialPaidSettings = paidResearchSettingsOf(store)
  const initialEffectiveReach = effectiveCardReach(askCard, initialPaidSettings)
  const approvedPaidPlan = opts.approvedPaidPlan ?? buildApprovedPaidPlan(
    initialBoard, [askAiCardId], initialPaidSettings, initialIdeaId,
  )
  if (
    (initialEffectiveReach === 'linkup-research' || initialEffectiveReach === 'linkup-web')
    && !linkupKeyOf(store.settings)
  ) {
    if (hasExecutionBatch(opts)) await opts.executionBatch.release('failed')
    return {
      ok: false,
      reason: opts.approvedPaidPlan !== undefined ? 'plan-changed' : 'failed',
      message: opts.approvedPaidPlan !== undefined ? 'chainPlanChanged' : 'webSearchErrorNoKey',
      artifacts: Object.freeze([]),
    }
  }
  const initialViolation = validateStepPaidSpend(askCard, initialPaidSettings, approvedPaidPlan)
  if (initialViolation && initialViolation.reason === 'plan-changed') {
    if (hasExecutionBatch(opts)) await opts.executionBatch.release('failed')
    return {
      ok: false,
      reason: initialViolation.reason,
      message: initialViolation.message,
      artifacts: Object.freeze([]),
    }
  }
  const runKey = runScopeKey(initialIdeaId, askAiCardId)
  let holdsPaidResearchLock = false
  if (initialEffectiveReach === 'linkup-research') {
    if (activePaidResearchRuns.has(runKey) || researchJobOf(askCard) !== null) {
      if (hasExecutionBatch(opts)) await opts.executionBatch.release('failed')
      return {
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
        artifacts: Object.freeze([]),
      }
    }
    activePaidResearchRuns.add(runKey)
    holdsPaidResearchLock = true
  }

  const controller = new AbortController()
  activeRuns.add(runKey, controller)
  try {
  const plan = planAskRun(useGraph.getState().snapshot(), askAiCardId)
  if (opts.admittedPlan && JSON.stringify(opts.admittedPlan) !== JSON.stringify(plan)) {
    if (hasExecutionBatch(opts)) await opts.executionBatch.release('failed')
    activeRuns.remove(runKey, controller)
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }

  const ownsExecutionBatch = !hasExecutionBatch(opts)
  let executionBatch: AiExecutionBatch
  if (hasExecutionBatch(opts)) {
    executionBatch = opts.executionBatch
  } else {
    const aiExecutionPlan = planAiExecution(store.snapshot(), {
      kind: 'ask',
      askAiCardId,
    })
    const providerModelIds = aiExecutionPlan?.providerCallManifest.map(
      (occurrence) => occurrence.providerModelId,
    )
    const accessRequest = aiExecutionPlan && providerModelIds
      ? Object.freeze({
          action: (opts.variationNote === undefined ? 'ask' : 'variation') as 'ask' | 'variation',
          source: (opts.triggeredBy ? 'agent-cli' : 'in-app') as 'agent-cli' | 'in-app',
          byokCredential: apiKey,
          requestedModel: model,
          providerModelIds,
          executionPlan: aiExecutionPlan,
          localCompletions: localProviderCompletions(store.settings),
        })
      : undefined
    const accessDecision = accessRequest
      ? await resolveEngineAiAccess(accessRequest)
      : undefined
    if (!accessDecision?.ok) {
      activeRuns.remove(runKey, controller)
      return accessDecision
        ? { ...aiAccessFailure(accessDecision), artifacts: Object.freeze([]) }
        : { ok: false, reason: 'failed', message: 'errGeneric', artifacts: Object.freeze([]) }
    }
    executionBatch = createAiExecutionBatch(accessDecision.grant, aiExecutionPlan!)
  }
  const stream = bindCompletionAccess(executionBatch.grant, opts.stream)
  const finishOwnedBatch = async (): Promise<void> => {
    if (ownsExecutionBatch) await executionBatch.finish()
  }
  const terminalize = async (outcome: 'failed' | 'cancelled'): Promise<void> => {
    await executionBatch.release(outcome)
    await finishOwnedBatch()
  }

  if (initialViolation) {
    activeRuns.remove(runKey, controller)
    await terminalize('failed')
    return {
      ok: false,
      reason: initialViolation.reason,
      message: initialViolation.message,
      artifacts: Object.freeze([]),
    }
  }
  if (
    isActiveBoardReplacing()
    || (!hasExecutionBatch(opts)
      && !matchesApprovedSteps(useGraph.getState(), initialIdeaId, approvedPaidPlan))
  ) {
    activeRuns.remove(runKey, controller)
    await terminalize('failed')
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }

  const interactiveBoard = provider !== 'openrouter' && !opts.triggeredBy && initialIdeaId
  let workspaceId: string | undefined
  if (interactiveBoard) {
    try { workspaceId = await resolveBoardWorkspaceId(interactiveBoard) }
    catch {
      activeRuns.remove(runKey, controller)
      await terminalize('failed')
      return { ok: false, reason: 'failed', message: 'errWorkspaceUnavailable', artifacts: prerequisiteArtifacts }
    }
    if (controller.signal.aborted || isActiveBoardReplacing() || useGraph.getState().currentIdeaId !== interactiveBoard) {
      activeRuns.remove(runKey, controller)
      await terminalize(controller.signal.aborted ? 'cancelled' : 'failed')
      return controller.signal.aborted
        ? { ok: true, status: 'canceled', artifacts: prerequisiteArtifacts }
        : { ok: false, reason: 'plan-changed', message: 'chainPlanChanged', artifacts: prerequisiteArtifacts }
    }
  }
  let usedGroupDigests: RunRecord['usedGroupDigests'] = []
  try {
    const prerequisites = await ensureCompressedGroups(plan, {
      stream,
      executionBatch,
      controller,
      ideaId: initialIdeaId,
      triggeredBy: opts.triggeredBy,
      admissionGuard: admissionIsCurrent,
    })
    usedGroupDigests = prerequisites.usedGroupDigests
    prerequisiteArtifacts = prerequisites.artifacts
  } catch (err) {
    activeRuns.remove(runKey, controller)
    if (err instanceof PlanChangedRun) {
      await terminalize('failed')
      return {
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
        artifacts: err.artifacts,
      }
    }
    if (err instanceof CanceledRun) {
      await terminalize('cancelled')
      return { ok: true, status: 'canceled', artifacts: err.artifacts }
    }
    if (controller.signal.aborted) {
      await terminalize('cancelled')
      return { ok: true, status: 'canceled', artifacts: prerequisiteArtifacts }
    }
    if (err instanceof FailedRun) {
      await terminalize('failed')
      return { ok: false, reason: 'failed', message: plainError(err.detail), artifacts: err.artifacts }
    }
    await terminalize('failed')
    return { ok: false, reason: 'failed', message: plainError(err), artifacts: prerequisiteArtifacts }
  }

  const liveStore = useGraph.getState()
  const liveAskCard = liveStore.cards.find((candidate) => candidate.id === askAiCardId)
  const livePaidSettings = paidResearchSettingsOf(liveStore)
  if (
    isActiveBoardReplacing()
    || liveStore.currentIdeaId !== initialIdeaId
    || !liveAskCard
    || liveAskCard.kind !== 'askAi'
    || !isSingleAnswer(liveStore, liveAskCard)
  ) {
    activeRuns.remove(runKey, controller)
    await terminalize('failed')
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: prerequisiteArtifacts,
    }
  }
  const postPrepViolation = validateStepPaidSpend(liveAskCard, livePaidSettings, approvedPaidPlan)
  if (postPrepViolation) {
    activeRuns.remove(runKey, controller)
    await terminalize('failed')
    return {
      ok: false,
      reason: postPrepViolation.reason,
      message: postPrepViolation.message,
      artifacts: prerequisiteArtifacts,
    }
  }
  const reachArmed = initialEffectiveReach !== 'off'
  const needsWebToolsReserve = initialEffectiveReach === 'linkup-research' || initialEffectiveReach === 'linkup-web'

  let prepared: Readonly<{
    compiled: CompiledInstruction
    sent: Readonly<{ instruction: string; assets: CompiledInstruction['assets'] }>
    runId: string
    versionId: string
    outputId: string
    resultCardId: string
    createdResultCard: boolean
    eidoTools: ReturnType<typeof eidoWebToolSetFor>
    settledResearchJobId: () => string | null
  }>
  try {
    const compactionMode = store.settings.compactionMode ?? DEFAULT_COMPACTION_MODE
    const fullBudget = budgetFor(model, provider)
    const budgetTokens = needsWebToolsReserve
      ? Math.max(fullBudget - WEB_TOOL_PROMPT_RESERVE_TOKENS, Math.ceil(fullBudget / 2))
      : fullBudget
    const startBoard = useGraph.getState().snapshot()
    let board = startBoard
    const compiled: CompiledInstruction = await compileUnderBudget(
      (summaries) => {
        board = useGraph.getState().snapshot()
        const currentAsk = board.cards.find((candidate) => candidate.id === askAiCardId)
        if (!currentAsk || currentAsk.kind !== 'askAi' || !isSingleAnswer(useGraph.getState(), currentAsk)) {
          throw new PlanChangedRun()
        }
        const changedGroup = groupDigestSteps(plan).find(({ cardId }) => {
          const group = cardById(board, cardId)
          return group?.kind === 'group' && groupDigestFreshness(board, group, store.settings.model) === 'stale'
        })
        if (changedGroup) throw new PlanChangedRun(undefined, editedCard(initialBoard, board, [changedGroup.cardId]))
        const pass = gatherConnectedThought(withoutUnsettledGroupDigests(board), askAiCardId, {
          budgetTokens,
          mode: compactionMode,
          summaries,
        })
        return {
          compiled: pass,
          compactionInputs:
            pass.budget?.compactedCardIds.length && pass.compactionInputs ? pass.compactionInputs : {},
        }
      },
      {
        stream: batchCompletionStream(executionBatch, 'context-compaction', stream),
        signal: controller.signal,
        settings: executionSettings,
        shouldContinue: () => {
          if (isActiveBoardReplacing() || useGraph.getState().currentIdeaId !== initialIdeaId) return false
          const currentAsk = useGraph.getState().cards.find((candidate) => candidate.id === askAiCardId)
          return Boolean(currentAsk && currentAsk.kind === 'askAi' && isSingleAnswer(useGraph.getState(), currentAsk))
        },
      },
    ).catch((error: unknown) => {
      throw error instanceof ContextChangedMeanwhile ? new PlanChangedRun(undefined, editedCard(startBoard, useGraph.getState().snapshot(), error.cardIds)) : error
    })
    if (!admissionIsCurrent()) throw new PlanChangedRun()
    const postCompileStore = useGraph.getState()
    const postCompileCard = postCompileStore.cards.find((candidate) => candidate.id === askAiCardId)
    if (
      isActiveBoardReplacing()
      || postCompileStore.currentIdeaId !== initialIdeaId
      || !postCompileCard
      || postCompileCard.kind !== 'askAi'
      || !isSingleAnswer(postCompileStore, postCompileCard)
    ) {
      throw new PlanChangedRun()
    }
    const postCompilePaidSettings = paidResearchSettingsOf(postCompileStore)
    const postCompileViolation = validateStepPaidSpend(
      postCompileCard,
      postCompilePaidSettings,
      approvedPaidPlan,
    )
    if (postCompileViolation) {
      if (postCompileViolation.reason === 'plan-changed') throw new PlanChangedRun()
      throw new FailedRun(new Error(postCompileViolation.message), prerequisiteArtifacts)
    }
    if (initialEffectiveReach === 'linkup-research' && researchJobOf(postCompileCard) !== null) {
      throw new PlanChangedRun()
    }
    const isLiveResearchPostureIntact = (state: ReturnType<typeof useGraph.getState>): boolean => {
      if (isActiveBoardReplacing() || state.currentIdeaId !== initialIdeaId) return false
      const card = state.graph().cardById(askAiCardId)
      return card?.kind === 'askAi'
        && validateStepPaidSpend(card, paidResearchSettingsOf(state), approvedPaidPlan) === null
        && (initialEffectiveReach !== 'linkup-research' || researchJobOf(card) === null)
    }
    const armedReachMode: ReachMode | null = initialEffectiveReach === 'linkup-research'
      ? 'research'
      : initialEffectiveReach === 'linkup-web'
        ? 'web'
        : null
    let settledResearchJobId: string | null = null
    const builtEidoTools = armedReachMode
      ? eidoWebToolSetFor(postCompileStore.settings, armedReachMode, {
          depth: researchDepthOf(postCompileCard),
          beforeSubmit: () => isLiveResearchPostureIntact(useGraph.getState()),
          hooks: {
            onSubmitted: (jobId) => (
              useGraph.getState().recordCardResearchJob(askAiCardId, jobId, initialIdeaId)
            ),
            onSettled: (jobId) => {
              settledResearchJobId = jobId
            },
          },
        })
      : undefined
    if (armedReachMode && !builtEidoTools) {
      throw new FailedRun(new Error('webSearchErrorNoKey'), prerequisiteArtifacts)
    }
    const sourceContext = createSourceContextSnapshot(
      board,
      sourceRefsForCompiled(askAiCardId, compiled),
      { ownerCardId: askAiCardId },
    )
    if (isActiveBoardReplacing() || useGraph.getState().currentIdeaId !== initialIdeaId) {
      throw new PlanChangedRun()
    }
    const sent = withoutImagesNotSent({ instruction: compiled.text, assets: compiled.assets }, provider, model)
    const begun = store.beginRun(askAiCardId, {
      text: sent.instruction,
      model,
      provider,
      usedCardIds: compiled.usedCardIds,
      usedConnectionIds: compiled.usedConnectionIds,
      usedGroupDigests,
      modIds: compiled.modIds,
      appliedMods: compiled.appliedMods,
      sourceContext,
      contextBudget: compiled.budget,
      plan: opts.chainPlan,
      resultPlacementContext: opts.resultPlacementContext,
      triggeredBy: opts.triggeredBy,
      ...(reachArmed ? { agentic: true as const } : {}),
      aiAccessPhases: [executionBatch.grant],
    })
    prepared = {
      compiled,
      sent,
      runId: begun.runId,
      versionId: begun.versionId,
      outputId: begun.outputId,
      resultCardId: begun.resultCardId,
      createdResultCard: begun.createdResultCard,
      eidoTools: builtEidoTools,
      settledResearchJobId: () => settledResearchJobId,
    }
  } catch (err) {
    activeRuns.remove(runKey, controller)
    if (err instanceof PlanChangedRun) {
      await terminalize('failed')
      return {
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
        ...(err.changedCard ? { changedCard: cardLabel(err.changedCard) } : {}),
        artifacts: prerequisiteArtifacts,
      }
    }
    const cancelled = err instanceof CanceledRun || controller.signal.aborted
    await terminalize(cancelled ? 'cancelled' : 'failed')
    if (cancelled) return { ok: true, status: 'canceled', artifacts: prerequisiteArtifacts }
    if (
      err instanceof FailedRun
      && err.detail instanceof Error
      && (err.detail.message === 'errResearchNoLinkupKey' || err.detail.message === 'webSearchErrorNoKey')
    ) {
      return { ok: false, reason: 'failed', message: err.detail.message, artifacts: prerequisiteArtifacts }
    }
    return { ok: false, reason: 'failed', message: plainError(err), artifacts: prerequisiteArtifacts }
  }
  const {
    compiled,
    sent,
    runId,
    versionId,
    outputId,
    resultCardId,
    createdResultCard,
    eidoTools,
    settledResearchJobId,
  } = prepared
  const runIdentity: BegunRunIdentity = { runId, versionId, outputId, resultCardId }
  let streamedFinalText = ''
  const recordedToolSteps: RunToolStep[] = []
  activeRunProgress.set(runId, {
    finalText: () => streamedFinalText,
    toolSteps: () => recordedToolSteps,
  })
  const stopWatching = abortWhenRunIsTakenBack(controller, runId, initialIdeaId)

  const visibleReply = (): Promise<string> => executionBatch.runProvider(
    providerOccurrence('visible-reply', model, provider),
    () => stream(sent.instruction, {
      model,
      provider,
      conversation: { key: JSON.stringify([initialIdeaId, runId, versionId]), history: [], message: sent.instruction },
      ...(provider === 'openrouter' ? {} : {
        cli: { workKey: versionId, ...(interactiveBoard ? { ideaId: interactiveBoard, cardId: resultCardId, workspaceId } : {}), task: compiled.sections.task },
      }),
      reasoningEffort,
      systemPrompt,
      assets: sent.assets,
      variationNote: opts.variationNote,
      temperature: opts.temperature,
      signal: controller.signal,
      ...(reachArmed ? { agentic: true } : {}),
      ...(eidoTools ? { eidoTools } : {}),
      onAnswerRestart: () => {
        if (isRunCanceled(runId, controller.signal, initialIdeaId)) return
        streamedFinalText = ''
        useGraph.getState().resetVersionText(versionId, initialIdeaId)
      },
      onChunk: (chunk) => {
        if (isRunCanceled(runId, controller.signal, initialIdeaId)) return
        streamedFinalText += chunk
        useGraph.getState().appendVersionText(versionId, chunk, initialIdeaId)
      },
      ...(reachArmed
        ? {
            onToolStep: (step: RunToolStep) => {
              if (isRunCanceled(runId, controller.signal, initialIdeaId)) return
              recordedToolSteps.push(step)
              useGraph.getState().recordRunToolStep(runId, step, initialIdeaId)
            },
          }
        : {}),
    }),
  )

  try {
    throwIfCanceled(controller.signal)
    const replyText = await visibleReply()
    if (isRunCanceled(runId, controller.signal, initialIdeaId)) {
      await useGraph.getState().cancelRun(runId, initialIdeaId, {
        finalText: streamedFinalText,
        ...(recordedToolSteps.length > 0 ? { appendToolSteps: recordedToolSteps } : {}),
      })
      await terminalize('cancelled')
      return {
        ok: true,
        status: 'canceled',
        versionId,
        artifacts: Object.freeze([...prerequisiteArtifacts, ...durableArtifacts(runIdentity, askAiCardId)]),
      }
    }
    const settledJobId = settledResearchJobId()
    const finalText = streamedFinalText || replyText
    if (settledJobId && !finalText.trim()) {
      await useGraph.getState().failRun(runId, 'errResearchInterrupted', initialIdeaId, {
        ...(recordedToolSteps.length > 0 ? { appendToolSteps: recordedToolSteps } : {}),
      })
      await terminalize('failed')
      return {
        ok: false,
        reason: 'failed',
        message: 'errResearchInterrupted',
        artifacts: Object.freeze([...prerequisiteArtifacts, ...durableArtifacts(runIdentity, askAiCardId)]),
      }
    }
    const completed = await executionBatch.completeOutput()
    if (!completed) {
      await useGraph.getState().failRun(runId, 'AI returned no durable visible output', initialIdeaId, {
        ...(recordedToolSteps.length > 0 ? { appendToolSteps: recordedToolSteps } : {}),
      })
      await terminalize('failed')
      return {
        ok: false,
        reason: 'failed',
        message: 'errGeneric',
        artifacts: Object.freeze([...prerequisiteArtifacts, ...durableArtifacts(runIdentity, askAiCardId)]),
      }
    }
    await useGraph.getState().finishRun(runId, initialIdeaId, {
      finalText,
      ...(recordedToolSteps.length > 0 ? { appendToolSteps: recordedToolSteps } : {}),
      ...(settledJobId
        ? { clearResearchJob: { cardId: askAiCardId, expectedJobId: settledJobId } }
        : {}),
    })
    await finishOwnedBatch()
    return {
      ok: true,
      status: 'done',
      versionId,
      artifacts: Object.freeze([...prerequisiteArtifacts, ...durableArtifacts(runIdentity, askAiCardId)]),
    }
  } catch (err) {
    if (isRunCanceled(runId, controller.signal, initialIdeaId)) {
      try {
        await useGraph.getState().cancelRun(runId, initialIdeaId, {
          finalText: streamedFinalText,
          ...(recordedToolSteps.length > 0 ? { appendToolSteps: recordedToolSteps } : {}),
        })
      } catch {
      }
      await terminalize('cancelled')
      return {
        ok: true,
        status: 'canceled',
        versionId,
        artifacts: Object.freeze([...prerequisiteArtifacts, ...durableArtifacts(runIdentity, askAiCardId)]),
      }
    }
    const planChanged = err instanceof AiError && err.message === 'plan-changed'
    const vendorDeclaredFailed = err instanceof AiError && err.message === 'research-failed'
    const settledJobId = settledResearchJobId()
    try {
      await useGraph.getState().failRun(
        runId,
        plainError(err),
        initialIdeaId,
        {
          ...(planChanged ? { cleanupEmptyResult: createdResultCard } : {}),
          keptText: interruptedText(err),
          ...(recordedToolSteps.length > 0 ? { appendToolSteps: recordedToolSteps } : {}),
          ...(vendorDeclaredFailed && settledJobId
            ? { clearResearchJob: { cardId: askAiCardId, expectedJobId: settledJobId } }
            : {}),
        },
      )
    } catch {
    }
    await terminalize('failed')
    if (planChanged) {
      return {
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
        artifacts: Object.freeze([...prerequisiteArtifacts, ...durableArtifacts(runIdentity, askAiCardId)]),
      }
    }
    return {
      ok: false,
      reason: 'failed',
      message: plainError(err),
      artifacts: Object.freeze([...prerequisiteArtifacts, ...durableArtifacts(runIdentity, askAiCardId)]),
    }
  } finally {
    stopWatching()
    activeRunProgress.delete(runId)
    activeRuns.remove(runKey, controller)
  }
  } finally {
    if (holdsPaidResearchLock) activePaidResearchRuns.delete(runKey)
  }
}

function providerOccurrence(
  callClass: AiProviderCallClass,
  providerModelId: string,
  provider: AiProvider,
): AiProviderCallManifestItem {
  return Object.freeze({ callClass, providerModelId, ...providerIdentity(provider) })
}

function batchCompletionStream(
  executionBatch: AiExecutionBatch,
  callClass: AiProviderCallClass,
  stream: CompletionStream,
): CompletionStream {
  return (instruction, options) => executionBatch.runProvider(
    providerOccurrence(callClass, options.model, options.provider),
    () => stream(instruction, options),
  )
}

export async function resumeResearchRun(
  askAiCardId: string,
  opts: { resultPlacementContext?: ResultPlacementContext } = {},
): Promise<RunOutcome> {
  if (!mayStartRun()) return NOT_STARTED
  if (isActiveBoardReplacing()) {
    return { ok: false, reason: 'plan-changed', message: 'chainPlanChanged', artifacts: Object.freeze([]) }
  }
  const store = useGraph.getState()
  const initialIdeaId = store.currentIdeaId
  const askCard = store.cards.find((c) => c.id === askAiCardId)
  const job = researchJobOf(askCard)
  if (!askCard || !job) {
    return { ok: false, reason: 'failed', message: 'errGeneric', artifacts: Object.freeze([]) }
  }
  const runKey = runScopeKey(initialIdeaId, askAiCardId)
  if (activePaidResearchRuns.has(runKey)) {
    return { ok: false, reason: 'plan-changed', message: 'chainPlanChanged', artifacts: Object.freeze([]) }
  }
  activePaidResearchRuns.add(runKey)
  const model = resolveProfileReviewModel(askCard.model || store.settings.model)

  const controller = new AbortController()
  activeRuns.add(runKey, controller)

  let begun: ReturnType<typeof store.beginRun> | null = null
  let settledJobId: string | null = null
  let stopWatching = () => {}
  try {
    begun = store.beginRun(askAiCardId, {
      text: '',
      model,
      usedCardIds: [],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
      resultPlacementContext: opts.resultPlacementContext,
      agentic: true,
    })
    const { runId, versionId } = begun
    stopWatching = abortWhenRunIsTakenBack(controller, runId, initialIdeaId)
    const resumed = await resumeResearchJob(useGraph.getState().settings, job.id, {
      signal: controller.signal,
      onSettled: (jobId) => {
        settledJobId = jobId
      },
    })
    if (isRunCanceled(runId, controller.signal, initialIdeaId) || resumed.status === 'canceled') {
      await useGraph.getState().cancelRun(runId, initialIdeaId)
      return {
        ok: true,
        status: 'canceled',
        versionId,
        artifacts: durableArtifacts(begun, askAiCardId),
      }
    }
    if (resumed.status === 'failed') {
      await useGraph.getState().failRun(
        runId,
        resumed.messageKey,
        initialIdeaId,
        settledJobId
          ? { clearResearchJob: { cardId: askAiCardId, expectedJobId: settledJobId } }
          : undefined,
      )
      return {
        ok: false,
        reason: 'failed',
        message: resumed.messageKey,
        artifacts: durableArtifacts(begun, askAiCardId),
      }
    }
    if (!resumed.answerText.trim()) {
      await useGraph.getState().failRun(runId, 'errResearchInterrupted', initialIdeaId)
      return {
        ok: false,
        reason: 'failed',
        message: 'errResearchInterrupted',
        artifacts: durableArtifacts(begun, askAiCardId),
      }
    }
    await useGraph.getState().finishRun(runId, initialIdeaId, {
      appendToolSteps: [{ kind: 'research', detail: '' }],
      finalText: resumed.answerText,
      ...(settledJobId
        ? { clearResearchJob: { cardId: askAiCardId, expectedJobId: settledJobId } }
        : {}),
    })
    return {
      ok: true,
      status: 'done',
      versionId,
      artifacts: durableArtifacts(begun, askAiCardId),
    }
  } catch (err) {
    if (begun && isRunCanceled(begun.runId, controller.signal, initialIdeaId)) {
      try {
        await useGraph.getState().cancelRun(begun.runId, initialIdeaId)
      } catch {
      }
      return {
        ok: true,
        status: 'canceled',
        versionId: begun.versionId,
        artifacts: durableArtifacts(begun, askAiCardId),
      }
    }
    if (begun) {
      try {
        await useGraph.getState().failRun(begun.runId, plainError(err), initialIdeaId)
      } catch {
      }
    }
    return {
      ok: false,
      reason: 'failed',
      message: plainError(err),
      artifacts: begun ? durableArtifacts(begun, askAiCardId) : Object.freeze([]),
    }
  } finally {
    stopWatching()
    activeRuns.remove(runKey, controller)
    activePaidResearchRuns.delete(runKey)
  }
}

export type PaidResearchStepPlan = Readonly<{
  cardId: string
  depth: ResearchReasoningDepth
  provider: AiProvider
}>

export type ApprovedPaidPlan = Readonly<{
  mode: 'normal' | 'everything'
  steps: readonly PaidResearchStepPlan[]
}>

export type ApprovedStepSpend = Readonly<{
  provider: AiProvider
  reach: EffectiveCardReach
  researchDepth?: ResearchReasoningDepth
}>

export type ChainApprovedPaidPlan = Readonly<{
  mode?: 'normal' | 'everything'
  orderedPaidSteps?: readonly PaidResearchStepPlan[]
  ideaId?: string | null
  linkupKey?: string
  steps: Readonly<Record<string, ApprovedStepSpend>>
}>

function paidResearchSettingsOf(state: ReturnType<typeof useGraph.getState>): PaidResearchSettings {
  return {
    provider: state.settings.provider,
    linkupKey: state.settings.linkupKey,
    linkupKeyPresent: state.linkupKeyPresent,
  }
}

function matchesApprovedSteps(
  state: ReturnType<typeof useGraph.getState>,
  initialIdeaId: string | null,
  plan: ChainApprovedPaidPlan,
): boolean {
  if (isActiveBoardReplacing() || state.currentIdeaId !== initialIdeaId) return false
  const settings = paidResearchSettingsOf(state)
  const graph = state.graph()
  return Object.keys(plan.steps).every((cardId) => {
    const card = graph.cardById(cardId)
    return card?.kind === 'askAi' && validateStepPaidSpend(card, settings, plan) === null
  })
}

function stepSpend(card: Card, settings: PaidResearchSettings): ApprovedStepSpend {
  const reach = effectiveCardReach(card, settings)
  const provider = cardAiProvider(card, settings)
  return {
    provider,
    reach,
    ...(reach === 'linkup-research' ? { researchDepth: researchDepthOf(card) } : {}),
  }
}

export function buildApprovedPaidPlan(
  board: SavedBoard,
  cardIds: readonly string[],
  settings: PaidResearchSettings,
  ideaId?: string | null,
  mode?: ApprovedPaidPlan['mode'],
): ChainApprovedPaidPlan {
  const steps: Record<string, ApprovedStepSpend> = Object.create(null)
  const orderedPaidSteps: PaidResearchStepPlan[] = []
  let usesLinkup = false
  for (const cardId of cardIds) {
    const card = cardById(board, cardId)
    if (!card) continue
    const spend = stepSpend(card, settings)
    steps[cardId] = spend
    if (spend.reach === 'linkup-research' || spend.reach === 'linkup-web') usesLinkup = true
    if (spend.researchDepth !== undefined) {
      orderedPaidSteps.push({ cardId, provider: spend.provider, depth: spend.researchDepth })
    }
  }
  return {
    ...(mode !== undefined ? { mode, orderedPaidSteps } : {}),
    ...(ideaId !== undefined ? { ideaId } : {}),
    ...(usesLinkup ? { linkupKey: linkupKeyOf(settings) } : {}),
    steps,
  }
}

export function validateStepPaidSpend(
  card: Card | undefined,
  settings: PaidResearchSettings,
  approvedPaidPlan: ChainApprovedPaidPlan,
): { reason: 'plan-changed' | 'failed'; message: string } | null {
  const changed = { reason: 'plan-changed', message: 'chainPlanChanged' } as const
  if (!card || card.kind !== 'askAi') return changed
  const approved = approvedPaidPlan.steps[card.id]
  const live = stepSpend(card, settings)
  if (!approved || live.provider !== approved.provider || live.reach !== approved.reach
    || live.researchDepth !== approved.researchDepth) return changed
  if (live.reach === 'research-unavailable') return { reason: 'failed', message: 'errResearchNoLinkupKey' }
  if (approvedPaidPlan.linkupKey !== undefined || live.reach === 'linkup-web' || live.reach === 'linkup-research') {
    const expectedKey = approvedPaidPlan.linkupKey?.trim()
    if (!expectedKey || linkupKeyOf(settings) !== expectedKey) return changed
  }
  return null
}

export function sameApprovedPaidPlan(
  left: ApprovedPaidPlan,
  right: ApprovedPaidPlan,
): boolean {
  return (
    left.mode === right.mode
    && left.steps.length === right.steps.length
    && left.steps.every((step, index) => {
      const candidate = right.steps[index]
      return (
        candidate !== undefined
        && step.cardId === candidate.cardId
        && step.depth === candidate.depth
        && step.provider === candidate.provider
      )
    })
  )
}

async function ensureCompressedGroups(
  plan: ExecutionPlan,
  opts: StreamRunOptions,
): Promise<Readonly<{
  usedGroupDigests: NonNullable<RunRecord['usedGroupDigests']>
  artifacts: readonly AgentRunArtifactReference[]
}>> {
  const used: { groupCardId: string; versionId: string; connectionId: string }[] = []
  const artifacts: AgentRunArtifactReference[] = []
  const seen = new Set<string>()

  for (const step of groupDigestSteps(plan)) {
    throwIfCanceled(opts.controller.signal)
    const board = useGraph.getState().snapshot()
    const group = cardById(board, step.cardId)
    if (!group || group.kind !== 'group') continue
    const members = membersOf(board, group.id)
    const groupModel = resolveCardAiSettings(group, useGraph.getState().settings).model
    const cacheKey = groupDigestCacheKey(board, group, members, groupModel)
    const output = board.outputs.find((o) => o.resultCardId === group.id)

    const current = isDigestCurrent(
      output,
      groupDigestCompatibleCacheKeys(board, group, members, groupModel),
      board.runs,
    )
    if (!current && !seen.has(group.id)) {
      seen.add(group.id)
      const input = groupSummaryInput(board, group, members)
      if (!input) continue
      let digest: Awaited<ReturnType<typeof createGroupDigestVersion>>
      try {
        if (isActiveBoardReplacing() || useGraph.getState().currentIdeaId !== opts.ideaId) throw new PlanChangedRun()
        digest = await createGroupDigestVersion(board, group, members, groupModel, cacheKey, opts)
      } catch (error) {
        if (error instanceof PlanChangedRun) {
          throw new PlanChangedRun(Object.freeze([...artifacts, ...error.artifacts]))
        }
        if (error instanceof FailedRun) {
          throw new FailedRun(error.detail, Object.freeze([...artifacts, ...error.artifacts]))
        }
        throw error
      }
      artifacts.push(...digest.artifacts)
      if (digest.status === 'canceled') throw new CanceledRun(Object.freeze([...artifacts]))
    }

    const freshBoard = useGraph.getState().snapshot()
    const freshOutput = freshBoard.outputs.find((o) => o.resultCardId === group.id)
    const digestVersion = chosenDigestVersion(freshOutput)
    if (digestVersion && step.connectionId) {
      used.push({ groupCardId: group.id, versionId: digestVersion.id, connectionId: step.connectionId })
    }
  }

  return Object.freeze({
    usedGroupDigests: used,
    artifacts: Object.freeze(artifacts),
  })
}

type GroupCompressionOptions = { stream?: CompletionStream; signal?: AbortSignal; ideaId?: string | null; partOfSend?: boolean }
type SharedGroupCompression = { controller: AbortController; waiting: number; outcome: Promise<RunOutcome> }

const sharedGroupCompressions = new Map<string, SharedGroupCompression>()

function groupCompressionKey(groupCardId: string, ideaId: string | null): string | undefined {
  const read = readBoard(ideaId)
  if (!read) return undefined
  const { board, settings } = read
  const group = cardById(board, groupCardId)
  if (!group || group.kind !== 'group') return undefined
  const { model } = resolveCardAiSettings(group, settings)
  return JSON.stringify([
    ideaId, groupCardId, groupDigestCacheKey(board, group, membersOf(board, group.id), model),
  ])
}

export function runGroupCompression(
  groupCardId: string,
  opts: GroupCompressionOptions = {},
): Promise<RunOutcome> {
  if (!mayStartRun()) return Promise.resolve(NOT_STARTED)
  const { ideaId = useGraph.getState().currentIdeaId } = opts
  const key = groupCompressionKey(groupCardId, ideaId)
  if (!key || opts.signal?.aborted) return compressGroup(groupCardId, ideaId, opts)
  const running = sharedGroupCompressions.get(key)
  const shared = running ?? startSharedGroupCompression(key, groupCardId, ideaId, opts)
  shared.waiting += 1
  return new Promise((resolve, reject) => {
    const leave = () => {
      shared.waiting -= 1
      if (shared.waiting) {
        resolve({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })
        return
      }
      if (sharedGroupCompressions.get(key) === shared) sharedGroupCompressions.delete(key)
      shared.controller.abort(opts.signal?.reason)
    }
    opts.signal?.addEventListener('abort', leave, { once: true })
    shared.outcome.then(resolve, reject).finally(() => opts.signal?.removeEventListener('abort', leave))
  })
}

function startSharedGroupCompression(
  key: string,
  groupCardId: string,
  ideaId: string | null,
  opts: GroupCompressionOptions,
): SharedGroupCompression {
  const controller = new AbortController()
  const shared: SharedGroupCompression = {
    controller,
    waiting: 0,
    outcome: compressGroup(groupCardId, ideaId, { ...opts, signal: controller.signal }).finally(() => {
      if (sharedGroupCompressions.get(key) === shared) sharedGroupCompressions.delete(key)
    }),
  }
  sharedGroupCompressions.set(key, shared)
  return shared
}

async function compressGroup(
  groupCardId: string,
  ideaId: string | null,
  opts: GroupCompressionOptions,
): Promise<RunOutcome> {
  const read = readBoard(ideaId)
  if (isActiveBoardReplacing() || !read) {
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }
  const { board, settings } = read
  const { apiKey } = settings
  const controller = new AbortController()
  if (opts.signal?.aborted) controller.abort(opts.signal.reason)
  else opts.signal?.addEventListener('abort', () => controller.abort(opts.signal?.reason), { once: true })

  const group = cardById(board, groupCardId)
  if (!group || group.kind !== 'group') {
    return { ok: false, reason: 'failed', message: 'errGeneric', artifacts: Object.freeze([]) }
  }

  const members = membersOf(board, group.id)
  const input = groupSummaryInput(board, group, members)
  const onlyImages = hasOnlyImagesTheSummaryCannotRead(board, group, members)
  if (!input || onlyImages) {
    return {
      ok: false,
      reason: 'no-connections',
      message: onlyImages ? 'groupOnlyImages' : 'groupNoMembers',
      artifacts: Object.freeze([]),
    }
  }

  const model = resolveCardAiSettings(group, settings).model
  const executionPlan = planAiExecution(board, { kind: 'groupCompression', groupCardId })
  if (!executionPlan) {
    return { ok: false, reason: 'failed', message: 'errGeneric', artifacts: Object.freeze([]) }
  }
  const accessDecision = await resolveEngineAiAccess({
    action: 'group-compression',
    source: 'in-app',
    byokCredential: apiKey,
    requestedModel: model,
    providerModelIds: executionPlan.providerCallManifest.map(
      (occurrence) => occurrence.providerModelId,
    ),
    executionPlan,
    localCompletions: localProviderCompletions(settings),
  }, { signal: controller.signal })
  if (!accessDecision.ok) {
    return { ...aiAccessFailure(accessDecision), artifacts: Object.freeze([]) }
  }
  const executionBatch = createAiExecutionBatch(accessDecision.grant, executionPlan)
  if (controller.signal.aborted) {
    await executionBatch.release('cancelled')
    await executionBatch.finish()
    return { ok: true, status: 'canceled', artifacts: Object.freeze([]) }
  }
  if (!isProfileMutationAdmitted()) await useGraph.getState().waitForConversationBoard(ideaId)
  if (!readBoard(ideaId)) {
    await executionBatch.release('failed')
    await executionBatch.finish()
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }
  const stream = bindCompletionAccess(executionBatch.grant, opts.stream)
  const cacheKey = groupDigestCacheKey(board, group, members, model)

  try {
    const digest = await createGroupDigestVersion(board, group, members, model, cacheKey, {
      stream,
      executionBatch,
      controller,
      ideaId,
      partOfSend: opts.partOfSend,
    })
    if (digest.status === 'canceled') {
      await executionBatch.release('cancelled')
      await executionBatch.finish()
      return {
        ok: true,
        status: 'canceled',
        versionId: digest.versionId,
        artifacts: digest.artifacts,
      }
    }
    await executionBatch.finish()
    return {
      ok: true,
      status: 'done',
      versionId: digest.versionId,
      artifacts: digest.artifacts,
    }
  } catch (err) {
    if (err instanceof PlanChangedRun) {
      await executionBatch.release('failed')
      await executionBatch.finish()
      return {
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
        artifacts: err.artifacts,
      }
    }
    const cancelled = err instanceof CanceledRun || controller.signal.aborted
    await executionBatch.release(cancelled ? 'cancelled' : 'failed')
    await executionBatch.finish()
    if (cancelled) {
      return {
        ok: true,
        status: 'canceled',
        artifacts: err instanceof CanceledRun ? err.artifacts : Object.freeze([]),
      }
    }
    if (controller.signal.aborted) {
      return { ok: true, status: 'canceled', artifacts: Object.freeze([]) }
    }
    if (err instanceof FailedRun) {
      return { ok: false, reason: 'failed', message: plainError(err.detail), artifacts: err.artifacts }
    }
    return { ok: false, reason: 'failed', message: plainError(err), artifacts: Object.freeze([]) }
  }
}

async function createGroupDigestVersion(
  board: SavedBoard,
  group: Card,
  members: Card[],
  model: string,
  cacheKey: string,
  opts: StreamRunOptions,
): Promise<Readonly<{
  status: 'done' | 'canceled'
  versionId: string
  artifacts: readonly AgentRunArtifactReference[]
}>> {
  const instruction = buildGroupDigestInstruction(board, group, members)
  const settings = cardAiSettingsForBoard(board, group)
  const content = groupContentMembers(members)
  const sourceRefs: SourceContextRef[] = [
    { cardId: group.id },
    ...content.map((member) => ({ cardId: member.id })),
  ]
  const sent = withoutImagesNotSent({ instruction, assets: assetsForCards(content) }, settings.provider, model)
  if (opts.admissionGuard && !opts.admissionGuard()) throw new PlanChangedRun()
  const isGroupThere = () => readBoard(opts.ideaId)?.graph.cardById(group.id)?.kind === 'group'
  if (!isGroupThere()) throw new PlanChangedRun()
  const groupRunKey = runScopeKey(opts.ideaId, group.id)
  activeRuns.add(groupRunKey, opts.controller)
  let begun: ReturnType<ReturnType<typeof useGraph.getState>['beginGroupDigestRun']> | null | undefined = null
  let streamedFinalText = ''
  let stopWatching = () => {}
  const { signal } = opts.controller
  const isSendTakenBack = () => Boolean(opts.partOfSend) && signal.reason === SEND_TAKEN_BACK
  const markTakenBack = () => {
    if (begun && isSendTakenBack()) markRunTakenBack(begun.runId, versionChosenBeforeRun.get(begun.runId))
  }
  const stopRun = async (runId: string) => {
    const state = useGraph.getState()
    const isTakenBack = isSendTakenBack()
      && !isActiveBoardReplacing() && state.currentIdeaId === opts.ideaId && state.takeRunBack(runId)
    if (isTakenBack) return
    keepRun(runId)
    await state.cancelRun(runId, opts.ideaId, { finalText: streamedFinalText })
  }
  signal.addEventListener('abort', markTakenBack, { once: true })
  try {
    const digest = {
      text: sent.instruction,
      model,
      provider: settings.provider,
      usedCardIds: content.map((member) => member.id),
      usedConnectionIds: groupRelationshipConnectionIds(board, content),
      digestKey: cacheKey,
      triggeredBy: opts.triggeredBy,
      partOfSend: opts.partOfSend,
      sourceContext: createSourceContextSnapshot(board, sourceRefs, { groupContentOnly: true }),
    }
    const store = useGraph.getState()
    begun = opts.ideaId === null || (store.currentIdeaId === opts.ideaId && isProfileMutationAdmitted())
      ? store.beginGroupDigestRun(group.id, digest)
      : await store.beginGroupDigestRunOnBoard(
          opts.ideaId, group.id, digest, () => !opts.controller.signal.aborted && isGroupThere(),
        )
    if (!begun) {
      throwIfCanceled(opts.controller.signal)
      throw new PlanChangedRun()
    }
    const { runId, versionId } = begun
    stopWatching = abortWhenRunIsTakenBack(opts.controller, runId, opts.ideaId)
    activeRunProgress.set(runId, {
      finalText: () => streamedFinalText,
      toolSteps: () => [],
    })
    throwIfCanceled(opts.controller.signal)
    const replyText = await opts.executionBatch.runProvider(
      providerOccurrence('group-digest', model, settings.provider),
      () => opts.stream(sent.instruction, {
        model,
        provider: settings.provider,
        reasoningEffort: settings.reasoningEffort,
        systemPrompt: '',
        purpose: 'summary',
        assets: sent.assets,
        temperature: 0.2,
        signal: opts.controller.signal,
        onAnswerRestart: () => {
          if (isRunCanceled(runId, opts.controller.signal, opts.ideaId)) return
          streamedFinalText = ''
          useGraph.getState().resetVersionText(versionId, opts.ideaId)
        },
        onChunk: (chunk) => {
          if (isRunCanceled(runId, opts.controller.signal, opts.ideaId)) return
          streamedFinalText += chunk
          useGraph.getState().appendVersionText(versionId, chunk, opts.ideaId)
        },
      }),
    )
    signal.removeEventListener('abort', markTakenBack)
    if (isRunCanceled(runId, opts.controller.signal, opts.ideaId)) {
      await stopRun(runId)
      return {
        status: 'canceled',
        versionId,
        artifacts: durableArtifacts(begun, group.id),
      }
    }
    const finalText = streamedFinalText || replyText
    if (!finalText.trim()) {
      throw new Error('Group compaction returned no text')
    }
    await useGraph.getState().finishRun(runId, opts.ideaId, { finalText })
    return { status: 'done', versionId, artifacts: durableArtifacts(begun, group.id) }
  } catch (err) {
    signal.removeEventListener('abort', markTakenBack)
    if (!begun) throw err
    if (isRunCanceled(begun.runId, opts.controller.signal, opts.ideaId)) {
      try {
        await stopRun(begun.runId)
      } catch {
      }
      return {
        status: 'canceled',
        versionId: begun.versionId,
        artifacts: durableArtifacts(begun, group.id),
      }
    }
    try {
      await useGraph.getState().failRun(begun.runId, plainError(err), opts.ideaId, {
        keptText: interruptedText(err),
      })
    } catch {
    }
    throw new FailedRun(err, durableArtifacts(begun, group.id))
  } finally {
    stopWatching()
    signal.removeEventListener('abort', markTakenBack)
    if (begun) activeRunProgress.delete(begun.runId)
    activeRuns.remove(groupRunKey, opts.controller)
  }
}

const VARIATION_NOTES = [
  'Give a focused, fairly conventional take.',
  'Take a different angle from the obvious one; surface a less expected option.',
  'Be bolder and more exploratory; favour the uncommon idea, while still respecting the connected requirements.',
]

export async function runAgentVariation(
  askAiCardId: string,
  options: AgentAskVariationOptions,
): Promise<RunOutcome> {
  if (!Number.isSafeInteger(options.variationIndex)
    || !Number.isSafeInteger(options.variationCount)
    || options.variationCount < 1
    || options.variationCount > AGENT_RUN_VARIATION_LIMITS.maxCount
    || options.variationIndex < 1
    || options.variationIndex > options.variationCount) {
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }
  const ordinal = options.variationIndex - 1
  return runCard(askAiCardId, {
    admittedPlan: options.admittedPlan,
    chainPlan: options.chainPlan,
    admissionGuard: options.admissionGuard,
    triggeredBy: options.triggeredBy,
    stream: options.stream,
    variationNote: VARIATION_NOTES[Math.min(ordinal, VARIATION_NOTES.length - 1)],
    temperature: Math.min(2, 0.5 + ordinal * 0.25),
  })
}

export async function makeVariations(
  askAiCardId: string,
  n = 3,
  opts: Readonly<{ stream?: CompletionStream; approvedPaidPlan?: ChainApprovedPaidPlan }> = {},
): Promise<RunOutcome> {
  const initialState = useGraph.getState()
  if (
    isActiveBoardReplacing()
    || (opts.approvedPaidPlan?.ideaId !== undefined
      && initialState.currentIdeaId !== opts.approvedPaidPlan.ideaId)
  ) {
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }
  const board = initialState.snapshot()
  const initialPaidSettings = paidResearchSettingsOf(initialState)
  const initialIdeaId = opts.approvedPaidPlan?.ideaId !== undefined
    ? opts.approvedPaidPlan.ideaId
    : initialState.currentIdeaId
  const approvedPaidPlan = opts.approvedPaidPlan ?? buildApprovedPaidPlan(
    board, [askAiCardId], initialPaidSettings, initialIdeaId,
  )
  const initialViolation = validateStepPaidSpend(
    cardById(board, askAiCardId),
    initialPaidSettings,
    approvedPaidPlan,
  )
  if (initialViolation) {
    return {
      ok: false,
      reason: initialViolation.reason,
      message: initialViolation.message,
      artifacts: Object.freeze([]),
    }
  }
  const executionPlan = planAiExecution(board, {
    kind: 'variations',
    askAiCardId,
    count: n,
    askAiCardIds: Array.from({ length: n }, () => askAiCardId),
  })
  const ask = cardById(board, askAiCardId)
  const requestedModel = resolveCardAiSettings(ask, initialState.settings).model
  const providerModelIds = executionPlan?.providerCallManifest.map(
    (occurrence) => occurrence.providerModelId,
  )
  const accessDecision = executionPlan && providerModelIds
    ? await resolveEngineAiAccess({
        action: 'variation',
        source: 'in-app',
        byokCredential: useGraph.getState().settings.apiKey,
        requestedModel,
        providerModelIds,
        executionPlan,
        localCompletions: localProviderCompletions(useGraph.getState().settings),
      })
    : undefined
  if (!accessDecision?.ok) {
    return accessDecision
      ? { ...aiAccessFailure(accessDecision), artifacts: Object.freeze([]) }
      : { ok: false, reason: 'failed', message: 'errGeneric', artifacts: Object.freeze([]) }
  }
  const executionBatch = createAiExecutionBatch(accessDecision.grant, executionPlan!)
  const admittedPlan = planAskRun(board, askAiCardId)
  let last: RunOutcome = {
    ok: false,
    reason: 'failed',
    message: 'errGeneric',
    artifacts: Object.freeze([]),
  }
  try {
    for (let i = 0; i < n; i++) {
      if (!matchesApprovedSteps(useGraph.getState(), initialIdeaId, approvedPaidPlan)) {
        await executionBatch.release('failed')
        return {
          ok: false,
          reason: 'plan-changed',
          message: 'chainPlanChanged',
          artifacts: Object.freeze([]),
        }
      }
      const note = VARIATION_NOTES[Math.min(i, VARIATION_NOTES.length - 1)]
      const temperature = 0.5 + i * 0.25
      last = await runCardWithAccess(askAiCardId, {
        ...opts,
        approvedPaidPlan,
        admittedPlan,
        executionBatch,
        variationNote: note,
        temperature,
      })
      if (!last.ok || last.status === 'canceled') return last
    }
    return last
  } finally {
    await executionBatch.finish()
  }
}
