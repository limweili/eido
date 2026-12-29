import { isActiveBoardReplacing, isProfileMutationAdmitted, readBoard, registerConversationStopper, useGraph, type ReadBoard } from '../graph/store'
import { cardLabel, incomingConnections, membersOf } from '../graph/graphHelpers'
import {
  DEFAULT_COMPACTION_MODE,
  nearestReasoningEffort,
  type BoardAiSettings,
  type AgentRunAttribution,
  type SavedBoard,
  type Card,
  type ConversationProvenance,
  type ConversationTurnRecord,
  type TranscriptMessage,
} from '../graph/types'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import {
  buildTurnPrompt,
  conversationAssets,
  conversationCompactedGroups,
  conversationGroupsToCompact,
  planConversationTurns,
  resolveConversation,
  type ResolvedConversation,
  type ResolvedParticipant,
} from './conversationCompiler'
import { budgetFor } from './modelWindows'
import {
  AGENT_RUN_VARIATION_LIMITS,
  type AgentRunArtifactReference,
} from './agentRunContract'
import {
  planAiExecution,
  planConversationRun,
  type ConversationExecutionPlan,
} from './executionPlan'
import {
  bindCompletionAccess,
  streamCompletionWithAccess,
  type CompletionAsset,
} from './openRouter'
import { runGroupCompression, type CompletionStream } from './runEngine'
import { editedCard } from './editedCard'
import { compileUnderBudget, ContextChangedMeanwhile, createAbortRegistry, isRunCanceled, mayStartRun, plainError } from './runLifecycle'
import { createSourceContextSnapshot, sourceRefsForConversation } from './sourceContext'
import { INCOMPLETE_TURN_NOTE, participantTurnCount, startParticipantMessage, userMessage, withRoundMessages } from './transcript'
import {
  aiAccessFailure,
  resolveEngineAiAccess,
  type AiAccessFailure,
  type AiAccessGrant,
} from './aiAccess'
import {
  createAiExecutionBatch,
  type AiExecutionBatch,
} from './aiExecutionBatch'
import { localProviderCompletions } from './aiProvider'
import { providerIdentity, providerOf, type AiProvider } from './aiProviderTypes'
import { conversationProviders } from './conversationProviderIdentity'
import { resolveCardAiSettings } from './cardAiSettings'
import { groupDigestCacheKey, groupSummaryInput } from './groupDigestFreshness'
import { withoutImagesNotSent } from './imageInput'
import { words } from '../shared/words'

export type ConversationStream = (
  instruction: string,
  opts: {
    model: string
    provider?: AiProvider
    assets: CompletionAsset[]
    variationNote?: string
    temperature?: number
    signal?: AbortSignal
    onChunk: (text: string) => void
    onAnswerRestart?: () => void
  },
) => Promise<string>

export type ConversationRunOptions = {
  ideaId?: string | null
  continueInVersionId?: string
  leadingUserMessage?: string
  leadingMessageId?: string
  onMessageSaved?: () => void
  rounds?: number
  variationNote?: string
  temperature?: number
  stream?: ConversationStream
  compactionStream?: CompletionStream
  generateSpeakerName?: (participant: ResolvedParticipant) => Promise<string>
  admittedPlan?: ConversationExecutionPlan
  triggeredBy?: AgentRunAttribution
  admissionGuard?: (activeArtifacts: readonly AgentRunArtifactReference[]) => boolean
}

export type ConversationOutcome =
  | {
      ok: true
      versionId: string
      status: 'done'
      artifacts: readonly AgentRunArtifactReference[]
    }
  | {
      ok: true
      versionId?: string
      status: 'canceled'
      artifacts: readonly AgentRunArtifactReference[]
    }
  | {
      ok: false
      reason: 'no-key' | 'no-participants' | 'plan-changed' | 'board-left' | 'not-saved' | 'failed'
      message: string
      group?: Readonly<{ label: string; cause: string }>
      changedCard?: string
      artifacts: readonly AgentRunArtifactReference[]
    }
  | (AiAccessFailure & Readonly<{
      artifacts: readonly AgentRunArtifactReference[]
    }>)

export type AgentConversationRunOptions = Readonly<{
  ideaId?: string | null
  admittedPlan: ConversationExecutionPlan
  triggeredBy: AgentRunAttribution
  mode: 'run' | 'variations'
  variationIndex: number
  variationCount: number
  admissionGuard?: (activeArtifacts: readonly AgentRunArtifactReference[]) => boolean
  stream?: ConversationStream
  compactionStream?: CompletionStream
}>

class ConversationPlanChanged extends Error {
  constructor(readonly changedCard?: Card) { super('plan-changed') }
}
class ConversationGone extends Error {}
class ConversationNotSaved extends Error {}
class LinkedGroupChanged extends Error {
  constructor(readonly groupId: string) { super('linked-group-changed') }
}

const CLOSED_BOARD_SAVE_INTERVAL_MS = 5_000
const CLOSED_BOARD_SAVE_ATTEMPTS = 3

const activeRuns = createAbortRegistry()
const writingRuns = new Map<AbortController, Readonly<{
  versionId: string
  key: string
  showAll: () => void
  end: () => Promise<void>
}>>()

const endingRuns = new Set<Promise<void>>()
const unsavedMessages = new Set<() => Promise<void>>()

function holdCloseUntil(work: Promise<unknown>): Promise<void> {
  const ended = work.then(() => {}, () => {}).finally(() => { endingRuns.delete(ended) })
  endingRuns.add(ended)
  return ended
}

const runKeyOf = (ideaId: string | null, conversationCardId: string) => JSON.stringify([ideaId, conversationCardId])

function stopWriting(controller: AbortController): Promise<void> {
  const run = writingRuns.get(controller)
  writingRuns.delete(controller)
  controller.abort()
  if (!run) return Promise.resolve()
  const ending = run.end().finally(() => { endingRuns.delete(ending) })
  endingRuns.add(ending)
  return ending
}

export async function stopAllConversations(): Promise<void> {
  activeRuns.abortAll()
  for (const controller of [...writingRuns.keys()]) void stopWriting(controller)
  for (const keep of unsavedMessages) void keep()
  await Promise.all(endingRuns)
}

registerConversationStopper((versionIds) => {
  if (!versionIds) activeRuns.abortAll()
  for (const [controller, { versionId }] of [...writingRuns]) {
    if (!versionIds || versionIds.includes(versionId)) void stopWriting(controller)
  }
})

type BoardWatch = Readonly<{
  runId: string
  versionId: string
  conversationCardId: string
  ideaId: string | null
  isSavedOnClosedBoard: () => boolean
  onSeen: (transcript: readonly TranscriptMessage[]) => void
  onClosed: () => void
  onOpened: () => void
}>

function watchBoard(controller: AbortController, watch: BoardWatch): () => void {
  const { runId, versionId, conversationCardId, ideaId } = watch
  const stopIfDeletedOnClosedBoard = () => {
    const state = useGraph.getState()
    if (
      ideaId !== null && state.currentIdeaId !== ideaId && watch.isSavedOnClosedBoard()
      && !state.closedConversationGoesOn(runId, ideaId)
    ) controller.abort()
  }
  return useGraph.subscribe((state, previous) => {
    if (state.profileStartupState === 'failed') {
      controller.abort()
      return
    }
    const isListed = ({ ideas }: typeof state) => ideas.some(({ id }) => id === ideaId)
    if (state.ideas !== previous.ideas && isListed(previous) && !isListed(state)) {
      controller.abort()
      return
    }
    const wasOpen = previous.currentIdeaId === ideaId
    if (state.currentIdeaId !== ideaId) {
      if (wasOpen) watch.onClosed()
      else if (state.ideas !== previous.ideas) queueMicrotask(stopIfDeletedOnClosedBoard)
      return
    }
    if (!wasOpen) watch.onOpened()
    else if (state.outputs === previous.outputs && state.runs === previous.runs && state.cards === previous.cards) return
    const version = state.graph().versionById(versionId)?.version
    if (version) watch.onSeen(version.transcript ?? [])
    const goesOn = version && state.graph().cardById(conversationCardId)
      && state.runs.some(({ id, status }) => id === runId && status === 'running')
    if (!goesOn) controller.abort()
  })
}

export function cancelConversation(
  conversationCardId: string,
  ideaId: string | null = useGraph.getState().currentIdeaId,
): void {
  const key = runKeyOf(ideaId, conversationCardId)
  for (const run of writingRuns.values()) if (run.key === key) run.showAll()
  activeRuns.abort(key)
  if (useGraph.getState().currentIdeaId !== ideaId) return
  for (const run of runningConversationRuns(conversationCardId)) {
    useGraph.getState().cancelConversationRun(run.id)
  }
}

function runningConversationRuns(conversationCardId: string) {
  return useGraph
    .getState()
    .runs.filter(
      (run) =>
        run.kind === 'conversation' &&
        run.askAiCardId === conversationCardId &&
        run.status === 'running',
    )
}

function defaultStream(accessGrant: AiAccessGrant, settings: BoardAiSettings): ConversationStream {
  return (instruction, opts) => {
    const { systemPrompt = '' } = settings
    const provider = opts.provider ?? providerOf(settings)
    return streamCompletionWithAccess(instruction, {
      accessGrant,
      model: opts.model,
      provider,
      reasoningEffort: nearestReasoningEffort(provider, settings.reasoningEffort, opts.model),
      systemPrompt,
      assets: opts.assets,
      variationNote: opts.variationNote,
      temperature: opts.temperature,
      signal: opts.signal,
      onChunk: opts.onChunk,
      onAnswerRestart: opts.onAnswerRestart,
    })
  }
}

async function defaultGenerateSpeakerName(
  participant: ResolvedParticipant,
  accessGrant: AiAccessGrant,
  providerModelId: string,
  settings: BoardAiSettings,
  signal?: AbortSignal,
): Promise<string> {
  const { reasoningEffort, systemPrompt = '' } = settings
  const seed = [participant.role, participant.privateContext.text].filter(Boolean).join('\n\n')
  const prompt =
    'Read the role and context below for one participant in a conversation. Reply with a SHORT ' +
    'speaker name for them \u2014 at most three words, no quotes, no punctuation, no explanation.\n\n' +
    seed
  let full = ''
  await streamCompletionWithAccess(prompt, {
    accessGrant,
    model: providerModelId,
    provider: providerOf(settings),
    reasoningEffort,
    systemPrompt,
    temperature: 0.3,
    signal,
    onAnswerRestart: () => { full = '' },
    onChunk: (chunk) => {
      full += chunk
    },
  })
  return full
}

function cleanSpeakerName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .split('\n')[0]
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[.!?,;:]+$/g, '')
    .trim()
  if (!cleaned) return fallback
  return cleaned.length > 40 ? cleaned.slice(0, 40).trim() : cleaned
}

type ConversationVariation = Readonly<{
  variationNote?: string
  temperature?: number
}>

type AdmittedConversationBatch = Readonly<{
  admitted: true
  executionBatch: AiExecutionBatch
  rounds: number
  visibleTurnsPerVariation: number
  settings: BoardAiSettings
  replies: string
}>

type RejectedConversationBatch = Readonly<{
  admitted: false
  outcome: ConversationOutcome
}>

export function runConversation(
  conversationCardId: string,
  opts: ConversationRunOptions = {},
): Promise<ConversationOutcome> {
  return runConversationBatch(conversationCardId, opts, [{}])
}

async function admitConversationBatch(
  conversationCardId: string,
  opts: ConversationRunOptions,
  count: number,
  ideaId: string | null,
): Promise<AdmittedConversationBatch | RejectedConversationBatch> {
  const read = readBoard(ideaId)
  if (!read) return { admitted: false, outcome: whyGone(ideaId) }
  const { board, settings: boardSettings } = read
  if (opts.admittedPlan && !sameConversationPlan(
    opts.admittedPlan,
    planConversationRun(board, conversationCardId),
  )) {
    return {
      admitted: false,
      outcome: {
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
        artifacts: Object.freeze([]),
      },
    }
  }
  const preview = resolveConversation(board, conversationCardId)
  if (preview.participants.length === 0) {
    return {
      admitted: false,
      outcome: {
        ok: false,
        reason: 'no-participants',
        message: 'errNoParticipants',
        artifacts: Object.freeze([]),
      },
    }
  }
  const delegated = Boolean(opts.triggeredBy)
  const rounds = opts.admittedPlan?.turnsPerParticipant
    ?? opts.rounds
    ?? preview.settings.turnsPerParticipant
  const aiExecutionPlan = planAiExecution(board, {
    kind: 'conversation',
    conversationCardId,
    count,
    delegated,
    turnsPerParticipant: rounds,
  })
  if (!aiExecutionPlan) {
    return {
      admitted: false,
      outcome: { ok: false, reason: 'failed', message: 'errGeneric', artifacts: Object.freeze([]) },
    }
  }
  const providerModelIds = aiExecutionPlan.providerCallManifest.map(
    (occurrence) => occurrence.providerModelId,
  )
  const requestedModel = resolveProfileReviewModel(
    preview.participants[0]?.model || boardSettings.model,
  )
  const executionSettings = resolveCardAiSettings(undefined, boardSettings)
  const replies = plannedReplies(board, conversationCardId, executionSettings, rounds, delegated)
  const accessDecision = await resolveEngineAiAccess({
    action: count > 1 ? 'variation' : 'conversation',
    source: delegated ? 'agent-cli' : 'in-app',
    byokCredential: boardSettings.apiKey,
    requestedModel,
    providerModelIds,
    executionPlan: aiExecutionPlan,
    localCompletions: localProviderCompletions(executionSettings),
  })
  if (!accessDecision.ok) {
    return {
      admitted: false,
      outcome: {
        ...aiAccessFailure(accessDecision),
        artifacts: Object.freeze([]),
      },
    }
  }
  return Object.freeze({
    admitted: true,
    executionBatch: createAiExecutionBatch(accessDecision.grant, aiExecutionPlan),
    rounds,
    visibleTurnsPerVariation: aiExecutionPlan.visibleTurns / count,
    settings: executionSettings,
    replies,
  })
}

function plannedReplies(
  board: SavedBoard,
  conversationCardId: string,
  settings: BoardAiSettings,
  turnsPerParticipant: number,
  delegated: boolean,
): string {
  const plan = planAiExecution({ ...board, aiSettings: settings }, {
    kind: 'conversation', conversationCardId, count: 1, delegated, turnsPerParticipant,
  })
  return JSON.stringify(plan?.providerCallManifest.filter(({ callClass }) => callClass === 'visible-reply'))
}

function continuesWithOtherAi(
  { board, graph }: ReadBoard,
  preview: ResolvedConversation,
  versionId: string | undefined,
  settings: BoardAiSettings,
): boolean {
  if (!versionId) return false
  const producingRun = graph.runForVersion(versionId)
  if (!producingRun) return false
  const defaultModel = resolveProfileReviewModel(settings.model)
  const currentProvider = providerOf(settings)
  if (providerOf(producingRun) !== currentProvider || resolveProfileReviewModel(producingRun.model) !== defaultModel) return true
  const output = board.outputs.find((candidate) => candidate.versions.some((version) => version.id === versionId))
  const version = output?.versions.find((candidate) => candidate.id === versionId)
  const recordedProviders = version
    ? conversationProviders(graph.cardById(output?.resultCardId ?? ''), version.number)
    : undefined
  const recordedParticipants = producingRun.conversation?.participants
  return recordedProviders === null
    || (recordedProviders !== undefined && recordedProviders.length !== preview.participants.length)
    || recordedParticipants?.length !== preview.participants.length
    || preview.participants.some((participant, recordedIndex) => {
      const recorded = recordedParticipants?.[recordedIndex]
      return !recorded || recorded.cardId !== participant.cardId
        || resolveProfileReviewModel(recorded.model) !== resolveProfileReviewModel(participant.model || defaultModel)
        || (recordedProviders?.[recordedIndex] ?? providerOf(producingRun))
          !== (participant.provider ?? currentProvider)
    })
}

const CANCELED: ConversationOutcome = Object.freeze({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })
const PLAN_CHANGED: ConversationOutcome = Object.freeze({
  ok: false, reason: 'plan-changed', message: 'chainPlanChanged', artifacts: Object.freeze([]),
})

const BOARD_LEFT: ConversationOutcome = Object.freeze({
  ok: false, reason: 'board-left', message: 'conversationBoardLeft', artifacts: Object.freeze([]),
})

function whyGone(ideaId: string | null): ConversationOutcome {
  if (readBoard(ideaId)) return PLAN_CHANGED
  return useGraph.getState().ideas.some(({ id }) => id === ideaId) ? BOARD_LEFT : CANCELED
}

function groupsToCompact(ideaId: string | null, conversationCardId: string, settings: BoardAiSettings): string[] {
  const read = readBoard(ideaId)
  return read ? conversationGroupsToCompact({ ...read.board, aiSettings: settings }, conversationCardId) : []
}

function compactedGroupKeys(
  ideaId: string | null,
  conversationCardId: string,
  settings: BoardAiSettings,
): ReadonlyMap<string, string> | undefined {
  const read = readBoard(ideaId)
  if (!read) return undefined
  const board = { ...read.board, aiSettings: settings }
  return new Map(conversationCompactedGroups(board, conversationCardId).flatMap((groupId) => {
    const group = read.graph.cardById(groupId)
    if (!group) return []
    const members = membersOf(board, groupId)
    const { model } = resolveCardAiSettings(group, settings)
    return [[groupId, groupSummaryInput(board, group, members) && groupDigestCacheKey(board, group, members, model)] as const]
  }))
}

function notCompacted(
  group: Card | undefined,
  cause: string,
  artifacts: readonly AgentRunArtifactReference[] = Object.freeze([]),
): ConversationOutcome {
  return {
    ok: false,
    reason: 'failed',
    message: 'errGroupNotCompacted',
    ...(group ? { group: { label: cardLabel(group), cause } } : {}),
    artifacts,
  }
}

function isGone(conversationCardId: string, resultVersionId: string | undefined, ideaId: string | null): boolean {
  const graph = readBoard(ideaId)?.graph
  return !graph?.cardById(conversationCardId)
    || Boolean(resultVersionId && !graph.versionById(resultVersionId))
}

function willContinueWithOtherAi(ideaId: string | null, conversationCardId: string, opts: ConversationRunOptions): boolean {
  const read = readBoard(ideaId)
  if (!read) return false
  const settings = resolveCardAiSettings(undefined, read.settings)
  const preview = resolveConversation({ ...read.board, aiSettings: settings }, conversationCardId)
  return continuesWithOtherAi(read, preview, opts.continueInVersionId, settings)
}

async function waitForConversationBoard(ideaId: string | null): Promise<void> {
  if (!isProfileMutationAdmitted()) await useGraph.getState().waitForConversationBoard(ideaId)
}

async function compactLinkedGroups(
  conversationCardId: string,
  opts: ConversationRunOptions,
  signal: AbortSignal,
  ideaId: string | null,
  resultVersionId: string | undefined,
  admittedSettings?: BoardAiSettings,
): Promise<ConversationOutcome | undefined> {
  const attempted = new Set<string>()
  for (;;) {
    await waitForConversationBoard(ideaId)
    while (isActiveBoardReplacing()) await useGraph.getState().waitForConversationBoard(ideaId)
    if (signal.aborted) return CANCELED
    const read = readBoard(ideaId)
    if (!read) return whyGone(ideaId)
    const settings = admittedSettings ?? read.settings
    const waiting = groupsToCompact(ideaId, conversationCardId, settings)
    if (!waiting.length) return undefined
    const liveKeys = compactedGroupKeys(ideaId, conversationCardId, read.settings)
    const admittedKeys = compactedGroupKeys(ideaId, conversationCardId, settings)
    if (waiting.some((id) => liveKeys?.get(id) !== admittedKeys?.get(id))) return PLAN_CHANGED
    const groupId = waiting.find((id) => !attempted.has(id))
    const firstWaiting = read.graph.cardById(waiting[0]!)
    if (opts.admittedPlan) return notCompacted(firstWaiting, words.groupNeedsCompacting)
    if (!groupId) return notCompacted(firstWaiting, words.groupChangedMeanwhile)
    attempted.add(groupId)
    const group = read.graph.cardById(groupId)
    const outcome = await runGroupCompression(groupId, { stream: opts.compactionStream, signal, ideaId })
    if (signal.aborted) return CANCELED
    const hasKnownCause = !outcome.ok && outcome.reason !== 'plan-changed' && outcome.message !== 'errGeneric'
    const isLost = !readBoard(ideaId)
    if (!(hasKnownCause && isLost) && isGone(conversationCardId, resultVersionId, ideaId)) return whyGone(ideaId)
    if (!outcome.ok && outcome.reason === 'no-key') {
      return { ok: false, reason: 'no-key', message: outcome.message, artifacts: Object.freeze([]) }
    }
    if (!outcome.ok) return notCompacted(group, words[outcome.message as keyof typeof words] ?? words.errGeneric)
    if (outcome.status === 'canceled') return notCompacted(group, words.groupCompactionStopped)
  }
}

async function keepingMessageAtClose(
  ideaId: string | null,
  opts: ConversationRunOptions,
  run: (opts: ConversationRunOptions) => Promise<ConversationOutcome>,
): Promise<ConversationOutcome> {
  const { continueInVersionId: versionId, leadingUserMessage } = opts
  if (!versionId || !leadingUserMessage?.trim()) return run(opts)
  const message = userMessage(leadingUserMessage)
  const write = useGraph.getState().holdTranscriptMessage(ideaId, versionId, message)
  let keeping: Promise<void> | undefined
  const onMessageSaved = () => {
    keeping ??= Promise.resolve()
    opts.onMessageSaved?.()
  }
  const keep = () => keeping ??= holdCloseUntil(
    write().catch(write).then((isKept) => { if (isKept) onMessageSaved() }),
  )
  unsavedMessages.add(keep)
  try {
    const outcome = await run({ ...opts, leadingMessageId: message.id, onMessageSaved })
    if (!mayStartRun()) void keep()
    await keeping
    return outcome
  } finally {
    unsavedMessages.delete(keep)
  }
}

async function runConversationBatch(
  conversationCardId: string,
  opts: ConversationRunOptions,
  variations: readonly ConversationVariation[],
): Promise<ConversationOutcome> {
  const { ideaId = useGraph.getState().currentIdeaId } = opts
  return keepingMessageAtClose(ideaId, opts, async (kept) => {
    if (!mayStartRun()) return CANCELED
    const controller = new AbortController()
    const runKey = runKeyOf(ideaId, conversationCardId)
    activeRuns.add(runKey, controller)
    try {
      return await runAdmittedConversation(conversationCardId, ideaId, kept, variations, controller.signal)
    } finally {
      activeRuns.remove(runKey, controller)
    }
  })
}

async function runAdmittedConversation(
  conversationCardId: string,
  ideaId: string | null,
  opts: ConversationRunOptions,
  variations: readonly ConversationVariation[],
  signal: AbortSignal,
): Promise<ConversationOutcome> {
  let admission = await admitConversationBatch(conversationCardId, opts, variations.length, ideaId)
  if (signal.aborted) return CANCELED
  if (!admission.admitted) return admission.outcome
  if (groupsToCompact(ideaId, conversationCardId, admission.settings).length && !willContinueWithOtherAi(ideaId, conversationCardId, opts)) {
    await admission.executionBatch.finish()
    const stopped = await compactLinkedGroups(conversationCardId, opts, signal, ideaId, opts.continueInVersionId)
    if (stopped) return stopped
    admission = await admitConversationBatch(conversationCardId, opts, variations.length, ideaId)
    if (signal.aborted) return CANCELED
    if (!admission.admitted) return admission.outcome
  }
  let last: ConversationOutcome = {
    ok: false,
    reason: 'failed',
    message: 'errGeneric',
    artifacts: Object.freeze([]),
  }
  try {
    for (const [index, variation] of variations.entries()) {
      const resultVersionId = last.ok ? last.versionId : opts.continueInVersionId
      const afterEarlierVersions = (outcome: ConversationOutcome): ConversationOutcome => {
        if (!index || outcome.ok) return outcome
        if (outcome.reason === 'board-left') return { ...outcome, message: 'conversationVersionsKept' }
        return outcome.reason === 'plan-changed'
          && isGone(conversationCardId, resultVersionId, ideaId) && !isGone(conversationCardId, undefined, ideaId)
          ? CANCELED
          : outcome
      }
      if (isGone(conversationCardId, resultVersionId, ideaId)) return afterEarlierVersions(whyGone(ideaId))
      if (index) {
        const { board } = readBoard(ideaId)!
        if (plannedReplies(board, conversationCardId, admission.settings, admission.rounds, Boolean(opts.triggeredBy)) !== admission.replies) return PLAN_CHANGED
        const stoppedVariation = await compactLinkedGroups(conversationCardId, opts, signal, ideaId, resultVersionId, admission.settings)
        if (stoppedVariation) return afterEarlierVersions(stoppedVariation)
      }
      try {
        last = await runConversationVariation(
          conversationCardId,
          ideaId,
          { ...opts, ...variation, rounds: admission.rounds },
          {
            executionBatch: admission.executionBatch,
            visibleTurnsPerVariation: admission.visibleTurnsPerVariation,
            settings: admission.settings,
            resultVersionId,
          },
        )
      } catch (error) {
        await admission.executionBatch.release('failed')
        return {
          ok: false,
          reason: 'failed',
          message: plainError(error),
          artifacts: Object.freeze([]),
        }
      }
      if (!last.ok || last.status === 'canceled') return afterEarlierVersions(last)
    }
    return last
  } finally {
    await admission.executionBatch.finish()
  }
}

async function runConversationVariation(
  conversationCardId: string,
  ideaId: string | null,
  opts: ConversationRunOptions,
  batch: Readonly<{
    executionBatch: AiExecutionBatch
    visibleTurnsPerVariation: number
    settings: BoardAiSettings
    resultVersionId: string | undefined
  }>,
): Promise<ConversationOutcome> {
  const startedOn = readBoard(ideaId)
  if (!startedOn) return whyGone(ideaId)
  const board = { ...startedOn.board, aiSettings: batch.settings }
  if (opts.admittedPlan && !sameConversationPlan(
    opts.admittedPlan,
    planConversationRun(board, conversationCardId),
  )) {
    await batch.executionBatch.release('failed')
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }
  const preview = resolveConversation(board, conversationCardId)
  if (preview.participants.length === 0) {
    await batch.executionBatch.release('failed')
    return {
      ok: false,
      reason: 'no-participants',
      message: 'errNoParticipants',
      artifacts: Object.freeze([]),
    }
  }
  const rounds = opts.admittedPlan?.turnsPerParticipant
    ?? opts.rounds
    ?? preview.settings.turnsPerParticipant
  const executionBatch = batch.executionBatch
  const stream = opts.stream ?? defaultStream(executionBatch.grant, batch.settings)
  const boundCompactionStream = bindCompletionAccess(
    executionBatch.grant,
    opts.compactionStream,
  )
  const compactionStream: CompletionStream = (instruction, options) => (
    executionBatch.runProvider(
      {
        callClass: 'context-compaction',
        providerModelId: options.model,
        ...providerIdentity(options.provider),
      },
      () => boundCompactionStream(instruction, options),
    )
  )

  const defaultModel = resolveProfileReviewModel(batch.settings.model)
  const currentProvider = providerOf(batch.settings)
  const isContinue = !!opts.continueInVersionId
  if (continuesWithOtherAi(startedOn, preview, opts.continueInVersionId, batch.settings)) {
    await batch.executionBatch.release('failed')
    return {
      ok: false,
      reason: 'failed',
      message: 'conversationProviderChanged',
      artifacts: Object.freeze([]),
    }
  }

  const compactionMode = batch.settings.compactionMode ?? DEFAULT_COMPACTION_MODE
  const budgetTokensForModel = (model?: string, provider?: AiProvider) => budgetFor(
    resolveProfileReviewModel(model || batch.settings.model),
    provider ?? currentProvider,
  )

  const controller = new AbortController()
  const runKey = runKeyOf(ideaId, conversationCardId)
  let stopWatching = () => {}
  activeRuns.add(runKey, controller)
  try {
  const boardNow = () => {
    const read = readBoard(ideaId)
    if (!read) throw new ConversationGone()
    return { ...read.board, aiSettings: batch.settings }
  }
  const resolveNow = (summaries: Map<string, string>) => resolveConversation(
    boardNow(), conversationCardId, { mode: compactionMode, summaries, budgetTokensForModel },
  )
  const requireSameCards = () => {
    controller.signal.throwIfAborted()
    if (opts.admissionGuard && !opts.admissionGuard(Object.freeze([]))) throw new ConversationPlanChanged()
    if (isGone(conversationCardId, batch.resultVersionId, ideaId)) throw new ConversationGone()
    const [changedGroup] = groupsToCompact(ideaId, conversationCardId, batch.settings)
    if (changedGroup) throw new LinkedGroupChanged(changedGroup)
  }
  const wordsNow = () => JSON.stringify([
    resolveNow(new Map()), planConversationRun(boardNow(), conversationCardId),
  ])
  const requireSameWords = (wordsSent: string) => {
    requireSameCards()
    const settings = resolveCardAiSettings(undefined, readBoard(ideaId)!.settings)
    if (wordsNow() !== wordsSent || continuesWithOtherAi(readBoard(ideaId)!, preview, opts.continueInVersionId, settings)) {
      throw new ConversationPlanChanged(editedCard(board, boardNow(), board.cards.map(({ id }) => id)))
    }
  }
  const stoppedBeforeStart = async (error: unknown): Promise<ConversationOutcome> => {
    const cancelled = controller.signal.aborted
    await executionBatch.release(cancelled ? 'cancelled' : 'failed')
    activeRuns.remove(runKey, controller)
    if (cancelled) return CANCELED
    if (error instanceof ConversationGone || !readBoard(ideaId)) return whyGone(ideaId)
    if (error instanceof ConversationPlanChanged) {
      return { ...PLAN_CHANGED, ...(error.changedCard ? { changedCard: cardLabel(error.changedCard) } : {}) }
    }
    if (error instanceof ConversationNotSaved) {
      return { ok: false, reason: 'not-saved', message: 'conversationNotSaved', artifacts: Object.freeze([]) }
    }
    return error instanceof LinkedGroupChanged
      ? notCompacted(readBoard(ideaId)?.graph.cardById(error.groupId), words.groupChangedMeanwhile)
      : { ok: false, reason: 'failed', message: plainError(error), artifacts: Object.freeze([]) }
  }
  let resolved: ResolvedConversation
  try {
    resolved = await compileUnderBudget(
      (summaries) => {
        const pass = resolveNow(summaries)
        const compactionInputs: Record<string, string> = {}
        for (const participant of pass.participants) {
          Object.assign(compactionInputs, participant.privateContext.compactionInputs ?? {})
        }
        return { compiled: pass, compactionInputs }
      },
      {
        stream: compactionStream,
        signal: controller.signal,
        settings: batch.settings,
        shouldContinue: () => !isGone(conversationCardId, batch.resultVersionId, ideaId),
        ideaId,
      },
    ).catch((error: unknown) => {
      if (!(error instanceof ContextChangedMeanwhile)) throw error
      const [groupId] = groupsToCompact(ideaId, conversationCardId, batch.settings)
      throw groupId ? new LinkedGroupChanged(groupId) : new ConversationPlanChanged(editedCard(board, boardNow(), error.cardIds))
    })
    controller.signal.throwIfAborted()
    if (isProfileMutationAdmitted()) requireSameCards()
    else {
      const wordsSent = wordsNow()
      await waitForConversationBoard(ideaId)
      requireSameWords(wordsSent)
    }
  } catch (error) {
    return stoppedBeforeStart(error)
  }
  if (resolved.participants.length === 0) {
    await executionBatch.release('failed')
    activeRuns.remove(runKey, controller)
    return {
      ok: false,
      reason: 'no-participants',
      message: 'errNoParticipants',
      artifacts: Object.freeze([]),
    }
  }
  if (resolved.participants.length * rounds !== batch.visibleTurnsPerVariation) {
    await executionBatch.release('failed')
    activeRuns.remove(runKey, controller)
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }

  const sourceContext = createSourceContextSnapshot(
    board,
    sourceRefsForConversation(conversationCardId, resolved),
  )
  if (opts.admittedPlan && !sameConversationPlan(
    opts.admittedPlan,
    planConversationRun(boardNow(), conversationCardId),
  )) {
    await executionBatch.release('failed')
    activeRuns.remove(runKey, controller)
    return {
      ok: false,
      reason: 'plan-changed',
      message: 'chainPlanChanged',
      artifacts: Object.freeze([]),
    }
  }

  const canonicalMods = {
    modIds: resolved.appliedMods.map((mod) => mod.modCardId),
    appliedMods: resolved.appliedMods,
  }

  const nameByCard = new Map<string, string>()
  const admittedLabels = new Map(opts.admittedPlan?.participants.map((participant) => (
    [participant.cardId, participant.speakerLabel] as const
  )))
  resolved.participants.forEach((p, i) => nameByCard.set(
    p.cardId,
    admittedLabels.get(p.cardId) ?? (p.title.trim() || `Speaker ${i + 1}`),
  ))

  const buildProvenance = (): ConversationProvenance => ({
    settings: resolved.settings,
    participants: resolved.participants.map((p) => ({
      cardId: p.cardId,
      name: nameByCard.get(p.cardId) ?? '',
      model: resolveProfileReviewModel(p.model || defaultModel),
      role: p.role,
      participantMods: p.participantMods,
    })),
    sharedContext: resolved.sharedContext.map((c) => ({
      cardId: c.cardId,
      label: c.label,
      text: c.text,
    })),
    topLevelMods: resolved.topLevelMods,
    turns: [],
  })

  const usedCardIds = new Set<string>()
  for (const p of resolved.participants) {
    usedCardIds.add(p.cardId)
    for (const id of p.privateContext.usedCardIds) usedCardIds.add(id)
  }
  for (const c of resolved.sharedContext) usedCardIds.add(c.cardId)
  for (const c of resolved.alreadyExplored) usedCardIds.add(c.cardId)
  for (const m of resolved.topLevelMods) usedCardIds.add(m.cardId)
  const usedConnectionIds = new Set(
    incomingConnections(board, conversationCardId).map((c) => c.id),
  )
  for (const p of resolved.participants) {
    for (const id of p.privateContext.usedConnectionIds) usedConnectionIds.add(id)
  }
  const continuation = isContinue ? {
    conversationCardId,
    versionId: opts.continueInVersionId!,
    provenance: buildProvenance(),
    sourceContext,
    mods: canonicalMods,
    aiAccessPhase: executionBatch.grant,
  } : undefined
  const init = {
    model: defaultModel,
    provider: currentProvider,
    ...(resolved.participants.some((p) => p.provider !== currentProvider)
      ? { participantProviders: Object.fromEntries(resolved.participants.map((p) => (
          [p.cardId, p.provider ?? currentProvider]
        ))) }
      : {}),
    usedCardIds: [...usedCardIds],
    usedConnectionIds: [...usedConnectionIds],
    ...canonicalMods,
    conversation: buildProvenance(),
    seedTranscript: [],
    sourceContext,
    contextBudget: resolved.contextBudget,
    triggeredBy: opts.triggeredBy,
    aiAccessPhases: [executionBatch.grant],
  }
  const startOnOpenBoard = () => {
    const store = useGraph.getState()
    return continuation
      ? store.continueConversationRun(
          conversationCardId, continuation.versionId, continuation.provenance, sourceContext, canonicalMods, executionBatch.grant,
        )
      : store.beginConversationRun(conversationCardId, init)
  }
  const startWhenPossible = async (onBoard: string) => {
    const wordsSent = wordsNow()
    const mayStart = () => {
      try {
        requireSameWords(wordsSent)
        return true
      } catch {
        return false
      }
    }
    for (let failures = 0; ;) {
      await waitForConversationBoard(ideaId)
      requireSameWords(wordsSent)
      const store = useGraph.getState()
      try {
        const started = continuation
          ? await store.continueConversationRunOnBoard(onBoard, continuation, mayStart)
          : await store.beginConversationRunOnBoard(onBoard, conversationCardId, init, mayStart)
        if (!started) continue
        return started
      } catch {
        failures += 1
        if (failures === CLOSED_BOARD_SAVE_ATTEMPTS) throw new ConversationNotSaved()
      }
    }
  }
  let begun: Readonly<{ runId: string; versionId: string }>
  if (ideaId === null || (useGraph.getState().currentIdeaId === ideaId && isProfileMutationAdmitted())) {
    begun = startOnOpenBoard()
  } else {
    const starting = startWhenPossible(ideaId)
    void holdCloseUntil(starting)
    try {
      begun = await starting
    } catch (error) {
      return stoppedBeforeStart(error)
    }
  }
  const { runId, versionId } = begun
  const { outputId, resultCardId } = placeOfVersion(ideaId, versionId)

  const round: TranscriptMessage[] = []
  const turns: ConversationTurnRecord[] = []
  const turnsBefore = readBoard(ideaId)?.graph.runById(runId)?.conversation?.turns.length ?? 0
  const unsavedTitles = new Map<string, string>()
  let seenTranscript: readonly TranscriptMessage[] = currentTranscript(ideaId, versionId)
  let isBehind = false
  let isSavedOnClosedBoard = false
  let closedBoardSaves = 0
  let closedBoardSaveEndedAt = 0
  let failedSaves = 0
  let isNotSaved = false
  const progress = () => ({
    messages: round.map((message) => ({ ...message })),
    turns: turns.map((turn) => ({ ...turn })),
    turnsBefore,
    titles: unsavedTitles,
    ...(unsavedTitles.size ? { participants: buildProvenance().participants } : {}),
  })
  const isOpen = () => useGraph.getState().currentIdeaId === ideaId && isProfileMutationAdmitted()
  const transcriptNow = () => withRoundMessages(isOpen() ? currentTranscript(ideaId, versionId) : seenTranscript, round)
  const mayWrite = () => writingRuns.has(controller)
  const showAll = () => {
    if (!isBehind || !isOpen()) return
    isBehind = false
    useGraph.getState().showConversationProgress(runId, progress())
    unsavedTitles.clear()
  }
  const saveOnClosedBoard = async () => {
    isBehind = true
    if (useGraph.getState().currentIdeaId === ideaId) return
    closedBoardSaves += 1
    const outcome = await useGraph.getState().saveConversationProgress(runId, progress, ideaId).catch(() => 'failed' as const)
    closedBoardSaves -= 1
    closedBoardSaveEndedAt = Date.now()
    failedSaves = outcome === 'failed' ? failedSaves + 1 : 0
    if (outcome === 'saved') isSavedOnClosedBoard = true
    if (failedSaves === CLOSED_BOARD_SAVE_ATTEMPTS) isNotSaved = true
    if (outcome === 'gone' || isNotSaved) controller.abort()
  }
  const write = async (toOpenBoard: () => void) => {
    if (!mayWrite()) return
    if (!isOpen()) await saveOnClosedBoard()
    else if (isBehind) showAll()
    else toOpenBoard()
  }
  const settle = async (status: 'done' | 'failed' | 'canceled', message = ''): Promise<void> => {
    const store = useGraph.getState()
    if (isOpen() || ideaId === null) {
      showAll()
      if (status === 'done') store.finishConversationRun(runId)
      else if (status === 'failed') store.failConversationRun(runId, message)
      else store.cancelConversationRun(runId)
      return
    }
    const written = { conversation: progress() }
    if (status === 'done') await store.finishRun(runId, ideaId, written)
    else if (status === 'failed') await store.failRun(runId, message, ideaId, written)
    else await store.cancelRun(runId, ideaId, written)
  }
  writingRuns.set(controller, {
    versionId,
    key: runKey,
    showAll,
    end: () => settle('canceled').catch(() => {}),
  })
  const cancelRun = async () => {
    if (mayWrite()) await settle('canceled').catch(() => {})
  }
  const failRun = async (message: string) => {
    stopWatching()
    if (mayWrite()) await settle('failed', message).catch(() => {})
  }
  const waitForBoard = () => waitForConversationBoard(ideaId)
  stopWatching = watchBoard(controller, {
    runId,
    versionId,
    conversationCardId,
    ideaId,
    isSavedOnClosedBoard: () => isSavedOnClosedBoard,
    onSeen: (transcript) => { seenTranscript = transcript },
    onClosed: () => {
      if (mayWrite()) void saveOnClosedBoard()
    },
    onOpened: () => void waitForBoard().then(() => { if (mayWrite()) showAll() }),
  })

  const artifacts: readonly AgentRunArtifactReference[] = Object.freeze([
    Object.freeze({ kind: 'run-record' as const, recordId: runId, cardId: conversationCardId }),
    ...(outputId && resultCardId
      ? [Object.freeze({
          kind: 'output-version' as const,
          recordId: versionId,
          outputId,
          versionId,
          cardId: resultCardId,
        })]
      : []),
  ])

  const endStopped = async (): Promise<ConversationOutcome> => {
    if (isNotSaved) {
      await failRun('conversationNotSaved')
      return { ok: false, reason: 'not-saved', message: 'conversationNotSaved', artifacts }
    }
    await cancelRun()
    return { ok: true, versionId, status: 'canceled', artifacts }
  }

  if (controller.signal.aborted || !readBoard(ideaId)?.graph.runById(runId)) {
    const outcome = await endStopped()
    await executionBatch.release('cancelled')
    return outcome
  }

  if (opts.leadingUserMessage?.trim()) {
    const message = userMessage(opts.leadingUserMessage)
    message.id = opts.leadingMessageId ?? message.id
    round.push(message)
    await write(() => useGraph.getState().appendTranscriptMessage(versionId, message))
    opts.onMessageSaved?.()
  }

  const generatedNames = new Map<string, string>()
  const groupKeys = opts.triggeredBy ? undefined : compactedGroupKeys(ideaId, conversationCardId, batch.settings)
  const generateName = opts.generateSpeakerName
    ?? ((participant: ResolvedParticipant) => defaultGenerateSpeakerName(
      participant,
      executionBatch.grant,
      defaultModel,
      batch.settings,
      controller.signal,
    ))
  if (!opts.triggeredBy) {
    for (let i = 0; i < resolved.participants.length; i++) {
      const participant = resolved.participants[i]
      if (participant.title.trim()) continue
      const fallback = `Speaker ${i + 1}`
      let name = fallback
      try {
        name = cleanSpeakerName(await executionBatch.runProvider(
          {
            callClass: 'speaker-name', providerModelId: defaultModel,
            ...providerIdentity(currentProvider),
          },
          () => generateName(participant),
        ), fallback)
      } catch {
        name = fallback
      }
      await waitForBoard()
      if (!mayWrite() || isRunCanceled(runId, controller.signal, ideaId)) {
        const outcome = await endStopped()
        await executionBatch.release('cancelled')
        return outcome
      }
      const keysNow = compactedGroupKeys(ideaId, conversationCardId, batch.settings)
      const changedGroup = keysNow
        ? [...groupKeys ?? []].find(([groupId, key]) => key && key !== keysNow.get(groupId))?.[0]
        : undefined
      if (changedGroup) {
        const stillLinked = keysNow!.has(changedGroup)
        await failRun(stillLinked ? 'errGroupNotCompacted' : 'chainPlanChanged')
        await executionBatch.release('failed')
        return stillLinked
          ? notCompacted(readBoard(ideaId)?.graph.cardById(changedGroup), words.groupChangedMeanwhile, artifacts)
          : { ...PLAN_CHANGED, artifacts }
      }
      nameByCard.set(participant.cardId, name)
      generatedNames.set(participant.cardId, name)
    }
  }
  if (generatedNames.size) {
    for (const [cardId, title] of generatedNames) {
      const store = useGraph.getState()
      if (!isOpen()) {
        unsavedTitles.set(cardId, title)
        continue
      }
      const ownTitle = store.graph().cardById(cardId)?.title?.trim()
      if (ownTitle) nameByCard.set(cardId, ownTitle)
      else store.setCardTitle(cardId, title)
    }
    await write(() => useGraph.getState().updateConversationProvenance(runId, {
      participants: buildProvenance().participants,
    }))
  }

  if (isRunCanceled(runId, controller.signal, ideaId)) {
    const outcome = await endStopped()
    await executionBatch.release('cancelled')
    activeRuns.remove(runKey, controller)
    return outcome
  }

  const priorTurns: Record<string, number> = {}
  for (const p of resolved.participants) {
    priorTurns[p.cardId] = participantTurnCount(transcriptNow(), p.cardId)
  }
  const plan = planConversationTurns(
    resolved.participants.map((p) => p.cardId),
    { rounds, priorTurns },
  )

    for (const turn of plan) {
      if (isRunCanceled(runId, controller.signal, ideaId)) {
        const outcome = await endStopped()
        await executionBatch.release('cancelled')
        return outcome
      }

      if (opts.admissionGuard && !opts.admissionGuard(artifacts)) {
        await failRun('chainPlanChanged')
        await executionBatch.release('failed')
        return {
          ok: false,
          reason: 'plan-changed',
          message: 'chainPlanChanged',
          artifacts,
        }
      }

      const participant = resolved.participants.find((p) => p.cardId === turn.participantCardId)!
      const speakerName = nameByCard.get(participant.cardId) ?? 'Speaker'

      const instruction = buildTurnPrompt({
        settings: resolved.settings,
        participant,
        speakerName,
        sharedContext: resolved.sharedContext,
        alreadyExplored: resolved.alreadyExplored,
        topLevelModContexts: resolved.topLevelModContexts,
        transcript: transcriptNow(),
        turn,
      })

      const message = startParticipantMessage({
        participantCardId: participant.cardId,
        speakerName,
        turnNumber: turn.currentTurn,
      })
      const place = round.length
      round.push(message)
      let unwrittenText = ''
      let restarted = false
      const rewrite = (partial: Partial<TranscriptMessage>) => { round[place] = { ...round[place]!, ...partial } }
      const writeAnswer = () => {
        if (!mayWrite()) return
        if (!isOpen() || isBehind) {
          restarted = false
          unwrittenText = ''
          isBehind = true
          showAll()
          const isSaveDue = !closedBoardSaves && Date.now() - closedBoardSaveEndedAt >= CLOSED_BOARD_SAVE_INTERVAL_MS
          if (isBehind && isSaveDue) void saveOnClosedBoard()
          return
        }
        if (restarted) useGraph.getState().resetTranscriptMessage(versionId, message.id)
        if (unwrittenText) useGraph.getState().appendTranscriptChunk(versionId, message.id, unwrittenText)
        restarted = false
        unwrittenText = ''
      }

      const endMessage = () => {
        const unfinished = isOpen() && currentTranscript(ideaId, versionId).some(({ id, streaming }) => id === message.id && streaming)
        if (unfinished && mayWrite()) useGraph.getState().finishTranscriptMessage(versionId, message.id)
      }

      const providerModelId = resolveProfileReviewModel(
        participant.model || defaultModel,
      )
      const sent = withoutImagesNotSent({
        instruction, assets: conversationAssets(resolved, participant),
      }, participant.provider ?? currentProvider, providerModelId)
      const turnRecord: ConversationTurnRecord = {
        speakerName,
        participantCardId: participant.cardId,
        currentTurn: turn.currentTurn,
        totalTurns: turn.totalTurns,
        instruction: sent.instruction,
      }
      turns.push(turnRecord)
      await write(() => {
        useGraph.getState().appendTranscriptMessage(versionId, message)
        useGraph.getState().recordConversationTurn(runId, turnRecord)
      })

      try {
        controller.signal.throwIfAborted()
        await executionBatch.runProvider(
          {
            callClass: 'visible-reply', providerModelId,
            ...providerIdentity(participant.provider ?? currentProvider),
          },
          () => stream(sent.instruction, {
            model: providerModelId,
            provider: participant.provider ?? currentProvider,
            assets: sent.assets,
            variationNote: opts.variationNote,
            temperature: opts.temperature,
            signal: controller.signal,
            onAnswerRestart: () => {
              if (isRunCanceled(runId, controller.signal, ideaId)) return
              rewrite({ text: '' })
              unwrittenText = ''
              restarted = true
              writeAnswer()
            },
            onChunk: (chunk) => {
              if (controller.signal.aborted) return
              rewrite({ text: round[place]!.text + chunk })
              unwrittenText += chunk
              writeAnswer()
            },
          }),
        ).finally(async () => {
          await waitForBoard()
          writeAnswer()
        })
      } catch (err) {
        if (isRunCanceled(runId, controller.signal, ideaId)) {
          const outcome = await endStopped()
          endMessage()
          await executionBatch.release('cancelled')
          return outcome
        }
        if (round[place]!.text.trim()) {
          rewrite({ text: round[place]!.text + INCOMPLETE_TURN_NOTE })
          unwrittenText += INCOMPLETE_TURN_NOTE
          writeAnswer()
        }
        await failRun(plainError(err))
        await executionBatch.release('failed')
        return {
          ok: false,
          reason: 'failed',
          message: plainError(err),
          artifacts,
        }
      }

      if (isRunCanceled(runId, controller.signal, ideaId)) {
        const outcome = await endStopped()
        endMessage()
        await executionBatch.release('cancelled')
        return outcome
      }

      rewrite({ streaming: false })
      await write(() => useGraph.getState().finishTranscriptMessage(versionId, message.id))
      const completed = await executionBatch.completeOutput()
      if (!completed) {
        await failRun('errGeneric')
        await executionBatch.release('failed')
        return { ok: false, reason: 'failed', message: 'errGeneric', artifacts }
      }
    }

    await waitForBoard()
    if (isRunCanceled(runId, controller.signal, ideaId)) {
      return endStopped()
    }
    stopWatching()
    try {
      await settle('done')
    } catch (error) {
      await failRun(plainError(error))
      return { ok: false, reason: 'failed', message: plainError(error), artifacts }
    }
    return { ok: true, versionId, status: 'done', artifacts }
  } finally {
    stopWatching()
    writingRuns.delete(controller)
    activeRuns.remove(runKey, controller)
  }
}

const CONVERSATION_VARIATION_NOTES = [
  'Run this conversation in a focused, fairly conventional way.',
  'Run this conversation from a different angle; surface less obvious tensions or options.',
  'Run this conversation more boldly and exploratorily, while still respecting the topic and context.',
]

export async function runAgentConversation(
  conversationCardId: string,
  options: AgentConversationRunOptions,
): Promise<ConversationOutcome> {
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
  return runConversation(conversationCardId, {
    ideaId: options.ideaId,
    admittedPlan: options.admittedPlan,
    admissionGuard: options.admissionGuard ?? (() => true),
    triggeredBy: options.triggeredBy,
    stream: options.stream,
    compactionStream: options.compactionStream,
    ...(options.mode === 'variations' ? {
      variationNote: CONVERSATION_VARIATION_NOTES[
        Math.min(ordinal, CONVERSATION_VARIATION_NOTES.length - 1)
      ],
      temperature: Math.min(2, 0.5 + ordinal * 0.25),
    } : {}),
  })
}

export async function makeConversationVariations(
  conversationCardId: string,
  n = 3,
  opts: Pick<ConversationRunOptions, 'stream' | 'compactionStream' | 'generateSpeakerName'> = {},
): Promise<ConversationOutcome> {
  const variations = Array.from({ length: n }, (_, index) => ({
    variationNote: CONVERSATION_VARIATION_NOTES[
      Math.min(index, CONVERSATION_VARIATION_NOTES.length - 1)
    ],
    temperature: 0.5 + index * 0.25,
  }))
  return runConversationBatch(conversationCardId, opts, variations)
}

function currentTranscript(ideaId: string | null, versionId: string) {
  return readBoard(ideaId)?.graph.versionById(versionId)?.version.transcript ?? []
}

function placeOfVersion(ideaId: string | null, versionId: string) {
  const output = readBoard(ideaId)?.board.outputs.find(({ versions }) => versions.some(({ id }) => id === versionId))
  return { outputId: output?.id, resultCardId: output?.resultCardId }
}

function sameConversationPlan(
  admitted: ConversationExecutionPlan,
  current: ConversationExecutionPlan | undefined,
): boolean {
  return current !== undefined && JSON.stringify(current) === JSON.stringify(admitted)
}
