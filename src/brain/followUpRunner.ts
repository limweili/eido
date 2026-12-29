import {
  isActiveBoardReplacing,
  isProfileMutationAdmitted,
  registerFollowUpStreamStopper,
  useGraph,
} from '../graph/store'
import { isCutOffVersion } from '../graph/graphHelpers'
import type { FollowUpInput, FollowUpMessage, OutputVersion, ReasoningEffort, RunRecord, RunToolStep } from '../graph/types'
import { newId } from '../shared/ids'
import { isValidFollowUpInputs } from '../persistence/profileLogicalProjection'
import { filesRoomUsed } from '../persistence/profileRoom'
import {
  aiAccessFailure,
  resolveEngineAiAccess,
  type AiAccessFailure,
  type AiAccessGrant,
} from './aiAccess'
import { createAiExecutionBatch } from './aiExecutionBatch'
import { planAiExecution } from './executionPlan'
import { flattenFollowUpThread } from './followUpThread'
import { INCOMPLETE_TEXT_NOTE } from './compiler'
import { withLeftOut } from './leftOut'
import {
  completedDiscussion, discussionForReplay, followUpContent, replayedInputs, visibleCheckpoint, visibleHistory, type ReplayPreview,
} from './followUpDelivery'
import { agenticReachFor, type EidoToolSet } from './agenticRun'
import { reachModeOf } from './reachMode'
import { AiError, bindCompletionAccess, type CompletionStream, type StreamOptions } from './openRouter'
import { localProviderCompletions } from './aiProvider'
import { resolveBoardWorkspaceId } from './boardFolders'
import { followUpModel, resolveCardAiSettings } from './cardAiSettings'
import { providerIdentity, providerOf, type AiProvider } from './aiProviderTypes'
import {
  buildThreadNoteInstruction,
  CARD_COMPACTION_SYSTEM_PROMPT,
  cardCompactionThreshold,
  cardContextTokens,
  compactedThread,
  coveredMessageIds,
  handoffNoteMessage,
  planThreadCompaction,
  renderThreadMaterial,
  type ThreadCompactionPlan,
} from './cardContextCompaction'
import {
  COMPACTION_REASONING_EFFORT,
  compactionMaterialFloor,
  compactionStep,
} from './conversationCompaction'
import { abortWhenTakenBack, createAbortRegistry, mayStartRun, plainError } from './runLifecycle'
import { imagesNotSent, withoutImages } from './imageInput'
import { eidoWebToolSetFor } from './webTools'

export type FollowUpStream = (
  instruction: string,
  opts: {
    model: string
    provider: AiProvider
    conversation?: StreamOptions['conversation']
    assets?: StreamOptions['assets']
    cli?: StreamOptions['cli']
    reasoningEffort: ReasoningEffort
    signal?: AbortSignal
    onChunk: (text: string) => void
    agentic?: boolean
    onToolStep?: (step: RunToolStep) => void
    eidoTools?: EidoToolSet
    onAnswerRestart?: () => void
  },
) => Promise<string>

export type FollowUpOutcome =
  | { ok: true; messageId: string; status: 'done' | 'stopped' }
  | { ok: true; status: 'cancelled-before-start' }
  | { ok: false; reason: 'no-key' | 'missing-version' | 'missing-run' | 'plan-changed' | 'failed'; message: string }
  | AiAccessFailure

type FollowUpPromptInput = {
  originalInstruction: string
  resultText: string
  priorMessages: FollowUpMessage[]
  question: string
}

type LocatedVersion = {
  version: OutputVersion
  run?: RunRecord
}

const activeFollowUps = createAbortRegistry()
const activitySubscribers = new Map<string, Set<() => void>>()

function emitFollowUpActivity(versionId: string): void {
  for (const subscriber of activitySubscribers.get(versionId) ?? []) {
    try {
      subscriber()
    } catch {
    }
  }
}

function registerFollowUpActivity(versionId: string, controller: AbortController): void {
  const wasActive = activeFollowUps.has(versionId)
  activeFollowUps.add(versionId, controller)
  if (!wasActive) emitFollowUpActivity(versionId)
}

function removeFollowUpActivity(versionId: string, controller: AbortController): void {
  const wasActive = activeFollowUps.has(versionId)
  activeFollowUps.remove(versionId, controller)
  if (wasActive && !activeFollowUps.has(versionId)) emitFollowUpActivity(versionId)
}

export function subscribeFollowUpActivity(
  versionId: string,
  subscriber: () => void,
): () => void {
  const subscribers = activitySubscribers.get(versionId) ?? new Set<() => void>()
  subscribers.add(subscriber)
  activitySubscribers.set(versionId, subscribers)
  return () => {
    subscribers.delete(subscriber)
    if (subscribers.size === 0) activitySubscribers.delete(versionId)
  }
}

function defaultStream(accessGrant: AiAccessGrant, systemPrompt: string): FollowUpStream {
  const bound = bindCompletionAccess(accessGrant)
  return (instruction, opts) => bound(instruction, {
    ...opts,
    systemPrompt,
  })
}

function locateVersion(versionId: string): LocatedVersion | undefined {
  const graph = useGraph.getState().graph()
  const version = graph.versionById(versionId)?.version
  if (!version) return undefined
  const producingRun = graph.runForVersion(versionId)
  return {
    version,
    run: producingRun?.id === version.fromRunId ? producingRun : graph.runById(version.fromRunId),
  }
}

export function buildFollowUpInstruction(input: FollowUpPromptInput): string {
  return [
    'You are continuing a previous AI result. Answer the new follow-up using the frozen run context and the selected result version below.',
    'Use the frozen material and the Cards explicitly included in later messages. A newer revision supersedes the earlier one. Do not infer live Board state or repeat earlier requests.',
    '## FROZEN RUN CONTEXT',
    input.originalInstruction.trim() || '(No original context was recorded.)',
    '## SELECTED RESULT VERSION',
    input.resultText.trim() || '(The selected version has no result text.)',
    '## FOLLOW-UP THREAD SO FAR',
    flattenFollowUpThread(input.priorMessages) || '(No follow-up messages yet.)',
    '## NEW FOLLOW-UP',
    input.question.trim(),
  ].join('\n\n')
}

function userFollowUp(text: string): FollowUpMessage {
  return {
    id: newId('fu'),
    role: 'user',
    text,
    createdAt: new Date().toISOString(),
    status: 'complete',
  }
}

function assistantFollowUp(): FollowUpMessage {
  return {
    id: newId('fu'),
    role: 'assistant',
    text: '',
    createdAt: new Date().toISOString(),
    status: 'streaming',
  }
}

type CardNote = { note: string; covers: Set<string> }

const cardNotes = new Map<string, CardNote>()

const CARD_MEMORY_LIMIT = 64

function remember<T>(store: Map<string, T>, key: string, value: T): void {
  store.delete(key)
  store.set(key, value)
  if (store.size <= CARD_MEMORY_LIMIT) return
  const oldest = store.keys().next()
  if (!oldest.done) store.delete(oldest.value)
}

const declinedMaterial = new Map<string, Set<string>>()

export function forgetCardNotesForTests(): void {
  cardNotes.clear()
  declinedMaterial.clear()
}

function realCoveredIds(
  plan: ThreadCompactionPlan,
  priorMessages: readonly FollowUpMessage[],
): string[] {
  const present = new Set(priorMessages.map((message) => message.id))
  return coveredMessageIds(plan).filter((id) => present.has(id))
}

function applyCardNote(versionId: string, messages: FollowUpMessage[]): FollowUpMessage[] {
  const stored = cardNotes.get(versionId)
  if (!stored) return messages
  const remaining = messages.filter((message) => !stored.covers.has(message.id))
  if (messages.length - remaining.length !== stored.covers.size) {
    cardNotes.delete(versionId)
    return messages
  }
  return [handoffNoteMessage(stored.note), ...remaining]
}

type WindowGuardInput = {
  versionId: string
  assistantMessageId: string
  priorMessages: FollowUpMessage[]
  build: (messages: FollowUpMessage[]) => string
  model: string
  provider: AiProvider
  systemPrompt: string
  signal: AbortSignal
}

type CompactionInput = WindowGuardInput & { stream: CompletionStream | FollowUpStream }

type PreparedInstruction = {
  instruction: string
  compaction?: { plan: ThreadCompactionPlan; previousNote?: string }
}

function prepareInstruction(input: WindowGuardInput): PreparedInstruction {
  const threshold = cardCompactionThreshold(input.model, input.provider)
  const whole = input.build(input.priorMessages)
  if (cardContextTokens(whole, input.systemPrompt, input.model) < threshold) {
    return { instruction: whole }
  }
  const messages = applyCardNote(input.versionId, input.priorMessages)
  const instruction = messages === input.priorMessages ? whole : input.build(messages)
  if (cardContextTokens(instruction, input.systemPrompt, input.model) < threshold) {
    return { instruction }
  }
  const plan = planThreadCompaction(messages, threshold)
  if (!plan) return { instruction }
  const declined = declinedMaterial.get(input.versionId)
  if (declined && freshMaterialTokens(plan, declined) < compactionMaterialFloor(threshold)) {
    return { instruction }
  }
  return { instruction, compaction: { plan, previousNote: cardNotes.get(input.versionId)?.note } }
}

function freshMaterialTokens(plan: ThreadCompactionPlan, declined: ReadonlySet<string>): number {
  let total = 0
  for (const turn of plan.summarize) {
    if (turn.messages.every((message) => declined.has(message.id))) continue
    total += turn.materialTokens
  }
  return total
}

async function compactedInstruction(
  input: CompactionInput,
  prepared: PreparedInstruction,
): Promise<string> {
  const { instruction } = prepared
  const compaction = prepared.compaction
  if (!compaction) return instruction
  const { plan, previousNote } = compaction

  if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) {
    throw new AiError('plan-changed')
  }
  if (input.signal.aborted) {
    throw new Error('canceled')
  }
  let note = ''
  try {
    await input.stream(
      `${CARD_COMPACTION_SYSTEM_PROMPT}\n\n${buildThreadNoteInstruction(
        renderThreadMaterial(plan.summarize, previousNote),
      )}`,
      {
        model: input.model,
        provider: input.provider,
        systemPrompt: input.systemPrompt,
        reasoningEffort: COMPACTION_REASONING_EFFORT,
        signal: input.signal,
        onChunk: (chunk) => {
          note += chunk
        },
      },
    )
  } catch (err) {
    if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) {
      throw new AiError('plan-changed')
    }
    if (input.signal.aborted) throw err
    return instruction
  }
  if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) {
    throw new AiError('plan-changed')
  }
  if (input.signal.aborted) {
    throw new Error('canceled')
  }
  note = note.trim()
  if (!note) return instruction

  const rebuilt = input.build(compactedThread(plan, note))
  if (
    cardContextTokens(rebuilt, input.systemPrompt, input.model)
    >= cardContextTokens(instruction, input.systemPrompt, input.model)
  ) {
    remember(
      declinedMaterial,
      input.versionId,
      new Set([
        ...(declinedMaterial.get(input.versionId) ?? []),
        ...realCoveredIds(plan, input.priorMessages),
      ]),
    )
    return instruction
  }

  const covers = new Set([
    ...(cardNotes.get(input.versionId)?.covers ?? []),
    ...realCoveredIds(plan, input.priorMessages),
  ])
  remember(cardNotes, input.versionId, { note, covers })
  useGraph.getState().recordFollowUpToolStep(input.versionId, input.assistantMessageId, compactionStep(note))
  return rebuilt
}

export function isFollowUpRunning(versionId: string): boolean {
  return activeFollowUps.has(versionId)
}

export function cancelFollowUp(versionId: string): void {
  activeFollowUps.abort(versionId)
  const located = locateVersion(versionId)
  const streaming = located?.version.followUpThread?.messages.filter((m) => m.status === 'streaming') ?? []
  for (const message of streaming) {
    useGraph.getState().finishFollowUpMessage(versionId, message.id, 'stopped')
  }
}

export function cancelActiveFollowUps(versionIds: string[]): void {
  for (const versionId of versionIds) {
    if (activeFollowUps.has(versionId)) cancelFollowUp(versionId)
  }
}

registerFollowUpStreamStopper(cancelActiveFollowUps)

export async function runFollowUp(
  versionId: string,
  question: string,
  opts: {
    stream?: FollowUpStream
    approvedOpenRouterServerSearch?: boolean
    inputs?: FollowUpInput[]
    confirmReplay?: (preview: ReplayPreview) => Promise<boolean>
  } = {},
): Promise<FollowUpOutcome> {
  const trimmed = question.trim()
  if (!trimmed) return { ok: false, reason: 'failed', message: 'errGeneric' }
  if (opts.inputs && !isValidFollowUpInputs(opts.inputs)) {
    return { ok: false, reason: 'failed', message: 'errTooLong' }
  }

  if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) {
    return { ok: false, reason: 'plan-changed', message: 'chainPlanChanged' }
  }
  const state = useGraph.getState()

  const located = locateVersion(versionId)
  if (!located) return { ok: false, reason: 'missing-version', message: 'errGeneric' }
  const { version, run } = located
  if (!run) return { ok: false, reason: 'missing-run', message: 'versionContextMissing' }
  if (activeFollowUps.has(versionId)) return { ok: false, reason: 'failed', message: 'errGeneric' }
  const sourceCard = state.graph().cardById(run.askAiCardId)
  const settings = resolveCardAiSettings(sourceCard, state.settings)
  const { apiKey, reasoningEffort, systemPrompt = '' } = settings
  const currentProvider = settings.provider
  let workspaceId: string | undefined
  if (currentProvider !== 'openrouter') {
    try {
      workspaceId = await resolveBoardWorkspaceId(state.currentIdeaId)
    } catch {
      return { ok: false, reason: 'failed', message: 'cliFolderUnavailable' }
    }
    if (useGraph.getState().currentIdeaId !== state.currentIdeaId || activeFollowUps.has(versionId)) {
      return { ok: false, reason: 'plan-changed', message: 'chainPlanChanged' }
    }
  }
  const resolveFollowUpReach = (liveState: ReturnType<typeof useGraph.getState>) => {
    if (run.agentic !== true) return 'off' as const
    const provider = resolveCardAiSettings(liveState.graph().cardById(run.askAiCardId), liveState.settings).provider
    if (provider !== currentProvider) return 'provider-changed' as const
    if (agenticReachFor(provider) !== 'declared') return 'provider-owned' as const
    const hasLinkupKey =
      Boolean(liveState.linkupKeyPresent) || Boolean(liveState.settings.linkupKey?.trim())
    if (hasLinkupKey) return 'linkup-web' as const
    const sourceAsk = liveState.graph().cardById(run.askAiCardId)
    if (reachModeOf(sourceAsk) === 'research') return 'research-unavailable' as const
    if (opts.approvedOpenRouterServerSearch !== true) return 'unapproved-openrouter-web' as const
    return 'openrouter-web' as const
  }
  const initialReach = resolveFollowUpReach(state)
  if (initialReach === 'research-unavailable') {
    return { ok: false, reason: 'failed', message: 'errResearchNoLinkupKey' }
  }
  if (initialReach === 'unapproved-openrouter-web' || initialReach === 'provider-changed') {
    return { ok: false, reason: 'failed', message: 'chainPlanChanged' }
  }
  const runProvider = providerOf(run)
  const model = followUpModel(run, sourceCard, state.settings)
  const executionPlan = planAiExecution(state.snapshot(), {
    kind: 'followUp',
    providerModelId: model,
    provider: currentProvider,
  })
  if (!executionPlan) return { ok: false, reason: 'failed', message: 'errGeneric' }
  const priorMessages = version.followUpThread?.messages ?? []
  const discussion = completedDiscussion(priorMessages)
  const inputs = opts.inputs?.length ? structuredClone(opts.inputs) : undefined
  const messageText = followUpContent(trimmed, inputs)
  const newAssets = inputs?.flatMap(input => input.assets ?? []) ?? []
  if (newAssets.length > 0 && !useGraph.getState().admitNewContent(2 * filesRoomUsed(newAssets))) {
    return { ok: false, reason: 'failed', message: 'profileFull' }
  }
  const replayAssets = () => [
    ...replayedInputs(discussion).flatMap(input => input.assets ?? []),
    ...newAssets,
  ]
  const notSent = imagesNotSent(replayAssets(), currentProvider, model)
  const selectedText = version.text
  const frozenInstruction = run.compiledInstruction
  const buildInstruction = (messages: FollowUpMessage[]): string =>
    buildFollowUpInstruction({
      originalInstruction: run.compiledInstruction,
      resultText: isCutOffVersion(version) ? withLeftOut(version.text, INCOMPLETE_TEXT_NOTE) : version.text,
      priorMessages: messages,
      question: messageText,
    })

  const userMessage: FollowUpMessage = {
    ...userFollowUp(trimmed),
    ...(inputs ? { inputs } : {}),
    provider: currentProvider, model,
  }
  const assistantMessage = assistantFollowUp()
  const controller = new AbortController()
  const editableFolder = async () => {
    const folder = currentProvider !== 'openrouter' && workspaceId ? await window.eidoWorkspaces?.describe(workspaceId) : undefined
    return folder?.readOnly ? undefined : folder?.name
  }
  const confirmReplay = async (instruction: string) => {
    if (!opts.confirmReplay) return true
    const sent = withoutImages({ instruction, assets: replayAssets() }, notSent)
    return opts.confirmReplay({
      instruction: sent.instruction, provider: currentProvider, model, files: sent.assets.map(asset => asset.name),
      signal: controller.signal, folder: await editableFolder(),
    })
  }
  const sourceIdeaId = state.currentIdeaId
  const sourceRunId = version.fromRunId
  const sourceCreatedAt = version.createdAt

  const stillOwnsDestination = () => {
    if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) return false
    const current = locateVersion(versionId)
    const currentVersion = current?.version
    const messages = currentVersion?.followUpThread?.messages ?? []
    const additions = messages.slice(priorMessages.length)
    return useGraph.getState().currentIdeaId === sourceIdeaId
      && currentVersion?.fromRunId === sourceRunId
      && currentVersion.createdAt === sourceCreatedAt
      && currentVersion.text === selectedText
      && current?.run?.compiledInstruction === frozenInstruction
      && priorMessages.every(({ id, text, status }, index) => (
        messages[index]?.id === id && messages[index].text === text && messages[index].status === status
      ))
      && (additions.length === 0 || (additions.length === 2
        && additions[0]?.id === userMessage.id && additions[0].text === trimmed
        && additions[1]?.id === assistantMessage.id))
  }

  registerFollowUpActivity(versionId, controller)
  let stopWatching = () => {}

  try {
    const lastProvider = discussion[discussion.length - 2]?.provider ?? runProvider
    if (currentProvider === 'openrouter' && currentProvider !== lastProvider
      && !await confirmReplay(buildInstruction(discussionForReplay(discussion)))) {
      return { ok: true, status: 'cancelled-before-start' }
    }
    const accessDecision = await resolveEngineAiAccess(
      {
        action: 'follow-up',
        source: 'in-app',
        byokCredential: apiKey,
        requestedModel: model,
        providerModelIds: [model],
        executionPlan,
        localCompletions: localProviderCompletions(settings),
      },
      { signal: controller.signal },
    )
    if (!accessDecision.ok) {
      return controller.signal.aborted || !stillOwnsDestination()
        ? { ok: true, status: 'cancelled-before-start' }
        : aiAccessFailure(accessDecision)
    }
    const executionBatch = createAiExecutionBatch(accessDecision.grant, executionPlan)
    const liveState = useGraph.getState()
    const liveReach = resolveFollowUpReach(liveState)
    if (
      liveReach === 'research-unavailable'
      || liveReach === 'unapproved-openrouter-web'
      || liveReach === 'provider-changed'
    ) {
      await executionBatch.release('failed')
      await executionBatch.finish()
      return {
        ok: false,
        reason: 'failed',
        message: liveReach === 'research-unavailable' ? 'errResearchNoLinkupKey' : 'chainPlanChanged',
      }
    }
    const agentic = liveReach !== 'off'
    const eidoTools = liveReach === 'linkup-web'
      ? eidoWebToolSetFor(liveState.settings, 'web')
      : undefined
    if (liveReach === 'linkup-web' && !eidoTools) {
      await executionBatch.release('failed')
      await executionBatch.finish()
      return { ok: false, reason: 'failed', message: 'webSearchErrorNoKey' }
    }

    if (controller.signal.aborted) {
      await executionBatch.release('cancelled')
      await executionBatch.finish()
      return { ok: true, status: 'cancelled-before-start' }
    }
    if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) {
      await executionBatch.release('failed')
      await executionBatch.finish()
      return { ok: false, reason: 'plan-changed', message: 'chainPlanChanged' }
    }
    if (!stillOwnsDestination()) {
      await executionBatch.release('cancelled')
      await executionBatch.finish()
      return { ok: true, status: 'cancelled-before-start' }
    }

    const stillOwnsTurn = () => {
      if (!stillOwnsDestination()) return false
      const messages = locateVersion(versionId)?.version.followUpThread?.messages ?? []
      const hasUser = messages.some((message) => message.id === userMessage.id)
      const assistant = messages.find((message) => message.id === assistantMessage.id)
      return hasUser && assistant?.status === 'streaming'
    }

    try {
      await useGraph.getState().beginFollowUpTurn(
        versionId, userMessage, assistantMessage, notSent.map((image) => image.name),
      )
    } catch (err) {
      await executionBatch.release('failed')
      await executionBatch.finish()
      const planChanged = isActiveBoardReplacing()
        || (err instanceof Error && err.message === 'plan-changed')
      return planChanged
        ? { ok: false, reason: 'plan-changed', message: 'chainPlanChanged' }
        : { ok: false, reason: 'failed', message: 'errGeneric' }
    }
    if (!mayStartRun()) controller.abort()
    if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) {
      try {
        await useGraph.getState().stopFollowUpMessageDurably(versionId, assistantMessage.id, sourceIdeaId)
      } catch (stopErr) {
        await executionBatch.release('failed')
        await executionBatch.finish()
        return { ok: false, reason: 'failed', message: plainError(stopErr) }
      }
      await executionBatch.release('failed')
      await executionBatch.finish()
      return { ok: false, reason: 'plan-changed', message: 'chainPlanChanged' }
    }
    if (controller.signal.aborted) {
      try {
        await useGraph.getState().stopFollowUpMessageDurably(versionId, assistantMessage.id, sourceIdeaId)
      } catch (stopErr) {
        await executionBatch.release('failed')
        await executionBatch.finish()
        return { ok: false, reason: 'failed', message: plainError(stopErr) }
      }
      await executionBatch.release('cancelled')
      await executionBatch.finish()
      return { ok: true, messageId: assistantMessage.id, status: 'stopped' }
    }
    if (!stillOwnsTurn()) {
      try {
        await useGraph.getState().stopFollowUpMessageDurably(versionId, assistantMessage.id, sourceIdeaId)
      } catch (stopErr) {
        await executionBatch.release('failed')
        await executionBatch.finish()
        return { ok: false, reason: 'failed', message: plainError(stopErr) }
      }
      await executionBatch.release('failed')
      await executionBatch.finish()
      return { ok: false, reason: 'plan-changed', message: 'chainPlanChanged' }
    }

    stopWatching = abortWhenTakenBack(controller, sourceIdeaId, (graph) => (
      graph.versionById(versionId)?.version.followUpThread?.messages.some(({ id }) => id === assistantMessage.id) ?? false
    ))
    try {
      const stream = opts.stream
        ? bindCompletionAccess(accessDecision.grant, opts.stream)
        : defaultStream(accessDecision.grant, systemPrompt)
      const guard: WindowGuardInput = {
        versionId,
        assistantMessageId: assistantMessage.id,
        priorMessages: currentProvider === 'openrouter' ? discussionForReplay(discussion) : discussion,
        build: buildInstruction,
        model,
        provider: currentProvider,
        systemPrompt,
        signal: controller.signal,
      }
      const prepared = currentProvider === 'openrouter'
        ? prepareInstruction(guard)
        : { instruction: messageText }
      await executionBatch.runProvider(
        { callClass: 'follow-up', providerModelId: model, ...providerIdentity(currentProvider) },
        async () => {
          if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) {
            throw new AiError('plan-changed')
          }
          if (controller.signal.aborted) {
            throw new Error('canceled')
          }
          if (!stillOwnsTurn()) {
            throw new AiError('plan-changed')
          }
          const instruction = prepared.compaction
            ? await compactedInstruction({ ...guard, stream }, prepared)
            : prepared.instruction
          if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) {
            throw new AiError('plan-changed')
          }
          if (controller.signal.aborted) {
            throw new Error('canceled')
          }
          if (!stillOwnsTurn()) {
            throw new AiError('plan-changed')
          }
          const postCompactReach = resolveFollowUpReach(useGraph.getState())
          if (postCompactReach === 'research-unavailable') {
            throw new AiError('research-no-linkup-key')
          }
          if (postCompactReach === 'unapproved-openrouter-web' || postCompactReach === 'provider-changed') {
            throw new AiError('plan-changed')
          }
          if (postCompactReach !== liveReach) {
            throw new AiError('plan-changed')
          }
          const checkpoint = currentProvider === 'openrouter'
            ? undefined
            : await visibleCheckpoint(run, selectedText, discussion)
          if (controller.signal.aborted || !stillOwnsTurn()) throw new AiError('plan-changed')
          const sent = withoutImages({ instruction, assets: replayAssets() }, notSent)
          return stream(sent.instruction, {
            model,
            provider: currentProvider,
            ...(currentProvider !== 'openrouter' ? {
              conversation: {
                key: JSON.stringify([sourceIdeaId, run.id, versionId]),
                history: [],
                checkpoint,
                message: messageText,
              },
              assets: newAssets,
              cli: {
                workKey: assistantMessage.id,
                workspaceId,
                ideaId: sourceIdeaId ?? undefined,
                cardId: run.askAiCardId,
                assertWorkspace: async () => {
                  if (await resolveBoardWorkspaceId(sourceIdeaId) !== workspaceId || !stillOwnsTurn()) {
                    throw new AiError('plan-changed')
                  }
                },
                task: trimmed,
                recover: async () => {
                  const fresh = buildInstruction(discussionForReplay(discussion))
                  if (controller.signal.aborted || !stillOwnsTurn()) throw new AiError('plan-changed')
                  if (!await confirmReplay(fresh)) throw new AiError('replay-declined')
                  if (controller.signal.aborted || !stillOwnsTurn()) throw new AiError('plan-changed')
                  return { instruction: fresh, history: visibleHistory(run, selectedText, discussion), assets: replayAssets() }
                },
              },
            } : { assets: sent.assets }),
            reasoningEffort,
            systemPrompt,
            signal: controller.signal,
            ...(agentic ? { agentic: true as const } : {}),
            ...(eidoTools ? { eidoTools } : {}),
            onAnswerRestart: () => {
              if (!controller.signal.aborted && stillOwnsDestination()) {
                useGraph.getState().resetFollowUpMessageText(versionId, assistantMessage.id)
              }
            },
            onChunk: (chunk) => {
              if (controller.signal.aborted) return
              if (!stillOwnsDestination()) {
                controller.abort()
                return
              }
              useGraph.getState().appendFollowUpChunk(versionId, assistantMessage.id, chunk)
            },
            ...(agentic
              ? {
                  onToolStep: (step: RunToolStep) => {
                    if (!controller.signal.aborted && stillOwnsDestination()) {
                      useGraph.getState().recordFollowUpToolStep(versionId, assistantMessage.id, step)
                    }
                  },
                }
              : {}),
          })
        },
      )
      if (controller.signal.aborted || !stillOwnsDestination()) {
        controller.abort()
        try {
          await useGraph.getState().stopFollowUpMessageDurably(versionId, assistantMessage.id, sourceIdeaId)
        } catch (stopErr) {
          await executionBatch.release('failed')
          await executionBatch.finish()
          return { ok: false, reason: 'failed', message: plainError(stopErr) }
        }
        await executionBatch.release('cancelled')
        await executionBatch.finish()
        return { ok: true, messageId: assistantMessage.id, status: 'stopped' }
      }
      useGraph.getState().finishFollowUpMessage(versionId, assistantMessage.id, 'complete')
      const completed = await executionBatch.completeOutput()
      if (!completed) {
        useGraph.getState().finishFollowUpMessage(versionId, assistantMessage.id, 'failed')
        await executionBatch.finish()
        return { ok: false, reason: 'failed', message: 'errGeneric' }
      }
      await executionBatch.finish()
      return { ok: true, messageId: assistantMessage.id, status: 'done' }
    } catch (err) {
      if (err instanceof AiError && err.message === 'replay-declined'
        && !controller.signal.aborted && stillOwnsDestination()) {
        useGraph.getState().discardUnsentFollowUp(versionId, userMessage.id, assistantMessage.id)
        await executionBatch.release('cancelled')
        await executionBatch.finish()
        return { ok: true, status: 'cancelled-before-start' }
      }
      if (err instanceof AiError && err.message === 'plan-changed') {
        controller.abort()
        try {
          await useGraph.getState().stopFollowUpMessageDurably(versionId, assistantMessage.id, sourceIdeaId)
        } catch (stopErr) {
          await executionBatch.release('failed')
          await executionBatch.finish()
          return { ok: false, reason: 'failed', message: plainError(stopErr) }
        }
        await executionBatch.release('failed')
        await executionBatch.finish()
        return { ok: false, reason: 'plan-changed', message: 'chainPlanChanged' }
      }
      if (controller.signal.aborted || !stillOwnsDestination()) {
        controller.abort()
        try {
          await useGraph.getState().stopFollowUpMessageDurably(versionId, assistantMessage.id, sourceIdeaId)
        } catch (stopErr) {
          await executionBatch.release('failed')
          await executionBatch.finish()
          return { ok: false, reason: 'failed', message: plainError(stopErr) }
        }
        await executionBatch.release('cancelled')
        await executionBatch.finish()
        return { ok: true, messageId: assistantMessage.id, status: 'stopped' }
      }
      useGraph.getState().finishFollowUpMessage(versionId, assistantMessage.id, 'failed')
      await executionBatch.release('failed')
      await executionBatch.finish()
      return { ok: false, reason: 'failed', message: plainError(err) }
    }
  } finally {
    stopWatching()
    removeFollowUpActivity(versionId, controller)
  }
}
