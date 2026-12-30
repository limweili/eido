import { isActiveBoardReplacing, isProfileMutationAdmitted, linkupKeyOf, registerLiveTextFlusher, useGraph } from '../graph/store'
import { SEND_TAKEN_BACK, isSendTakenBack, newSend, type Send } from '../graph/store/askSends'
import type { AskWriteOptions } from '../graph/store/cardAi'
import { CONNECTED_THOUGHT_POLICY, gatherContext } from '../graph/contextQuery'
import { cardLabel, cardText } from '../graph/graphHelpers'
import type { BoardAiSettings, CardAsset, SavedBoard } from '../graph/types'
import { newId } from '../shared/ids'
import { groupNotCompacted, groupStillNotCompacted, words } from '../shared/words'
import {
  cardUsesPaidResearch,
  effectiveCardReach,
  type PaidResearchSettings,
} from './agenticRun'
import { localProviderCompletions } from './aiProvider'
import { providerIdentity, type AiProvider } from './aiProviderTypes'
import {
  askAiSettingsForBoard, cardAiProvider, resolveCardAiSettings, resolveRoomAiSettings,
} from './cardAiSettings'
import { resolveBoardWorkspaceId } from './boardFolders'
import { createChunkBatch } from './chunkBatch'
import { captureCliWorkFiles } from './cliWork'
import { parseCliSkill } from './cliSkill'
import { canReply, replyText, withReplyContext, type RoomReply } from './roomReplies'
import { beginRoomTurn, groupInputKey, openRoomInput, stopRoomTurn } from './roomInput'
import { currentNames, hasLeft, keepRoomNames, knownNames, roomAddresses, roomGuidance, roomMentions, runMentioned, type ListenForMentions } from './roomMentions'
import { prepareRoomDelivery, publicTurnHistory, roomTurnPrompt, type RoomTurnInput } from './roomDelivery'
import { interruptedText, mayStartRun, plainError } from './runLifecycle'
import { resolveEngineAiAccess } from './aiAccess'
import {
  streamCompletionWithAccess,
  AiError,
  type CompletionStream,
} from './openRouter'
import {
  readAskV3State,
  activeVersion, newRoomVersion, roomParticipants, isSingleAnswer,
  seatColors,
  type AskV3State,
  type RoomVersion, type RoomMessage,
} from './askMode'
import { chosenInlineAnswer, isSettledInlineAnswer, publicChatHistory } from './askOutput'
import {
  type AskPrompt,
  answerPrompt,
  askPromptBoard,
  roomBudget,
  chatPrompt,
  compileAnswerContext,
  compileChatContext,
  compileDebateSharedContext,
  debatePrivateCardIds,
  debateSeatBoard,
  debateSharedBoard,
  debateSpeakerPrompt,
  debateSpeakerPublicLabel,
  debateSpeakerSeat,
  resolveAnswerTask,
} from './askV3Prompt'
import type { CompiledInstruction } from './compiler'
import { withoutImagesNotSent } from './imageInput'
import {
  compactionModelForSettings,
  ensureCompactionSummaries,
  validCachedSummaries,
} from './contextCompaction'
import { groupDigestFreshness } from './groupDigestFreshness'
import { askStepFreshness, chainRunPreview } from './chainStaleness'
import type { ReachMode } from './reachMode'
import { researchDepthOf } from './researchDepth'
import { researchJobOf } from './researchJobMeta'
import { createSourceContextSnapshot, sourceRefsForCompiled } from './sourceContext'
import {
  buildApprovedPaidPlan,
  runGroupCompression,
  sameApprovedPaidPlan,
  validateStepPaidSpend,
  type ApprovedPaidPlan,
  type ChainApprovedPaidPlan,
  type PaidResearchStepPlan,
  type RunOutcome,
} from './runEngine'
import { eidoWebToolSetFor } from './webTools'
import {
  IDLE_SLOT,
  runSlotTransition,
  slotQueuedRounds,
  type InlineRunOutcome,
  type RunKind,
  type RunSlot,
  type RunSlotEvent,
} from './askRunSlot'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'

export type { InlineRunOutcome } from './askRunSlot'

const slots = new Map<string, RunSlot>()
const runningListeners = new Map<string, Set<() => void>>()

function emitRunning(askCardId: string): void {
  const listeners = runningListeners.get(askCardId)
  if (!listeners) return
  for (const listener of listeners) listener()
}

function slotOf(askCardId: string): RunSlot {
  return slots.get(askCardId) ?? IDLE_SLOT
}

function dispatchSlot(askCardId: string, event: RunSlotEvent): RunSlot {
  const before = slotOf(askCardId)
  const after = runSlotTransition(before, event)
  if (after === before) return before
  if (after.kind === 'idle') slots.delete(askCardId)
  else slots.set(askCardId, after)
  emitRunning(askCardId)
  return after
}

function occupySlot(
  askCardId: string,
  kind: RunKind | 'chain',
  send: Send,
  body: (signal: AbortSignal) => Promise<InlineRunOutcome>,
): Promise<InlineRunOutcome> | undefined {
  if (slotOf(askCardId).kind !== 'idle') return undefined
  const controller = new AbortController()
  const origin = useGraph.getState().currentIdeaId
  let settle!: (outcome: InlineRunOutcome) => void
  const done = new Promise<InlineRunOutcome>((resolve) => { settle = resolve })
  dispatchSlot(askCardId, kind === 'chain'
    ? { type: 'startChain', controller, done }
    : { type: 'start', run: kind, controller, done })
  const isWholeSend = !send.recorded
  if (isWholeSend) useGraph.getState().openSend(send)
  let destinationLost = false
  const unsubscribe = useGraph.subscribe((state) => {
    if (!isOriginIdeaActive(origin) || state.graph().cardById(askCardId)?.kind !== 'askAi') {
      destinationLost = true
      cancelAskV3Run(askCardId)
    } else if (isSendTakenBack(send.id)) cancelAskV3Run(askCardId, SEND_TAKEN_BACK)
  })
  void done.then(() => {
    unsubscribe()
    if (isWholeSend) useGraph.getState().closeSend(send)
    dispatchSlot(askCardId, { type: 'settled', done })
  })
  if (!isOriginIdeaActive(origin)) settle('plan-changed')
  else body(controller.signal).then(
    outcome => settle(destinationLost ? 'plan-changed' : outcome),
    () => settle(destinationLost ? 'plan-changed' : 'failed'),
  )
  return done
}

export function isAskV3Running(askCardId: string): boolean {
  return slotOf(askCardId).kind !== 'idle'
}

export function isAskV3Stopping(askCardId: string): boolean {
  return slotOf(askCardId).kind === 'cancelling'
}

export function subscribeAskV3Running(askCardId: string, listener: () => void): () => void {
  let set = runningListeners.get(askCardId)
  if (!set) {
    set = new Set()
    runningListeners.set(askCardId, set)
  }
  set.add(listener)
  return () => {
    set?.delete(listener)
    if (set && set.size === 0) runningListeners.delete(askCardId)
  }
}

export function cancelAskV3Run(askCardId: string, reason?: DOMException, visited = new Set<string>()): void {
  if (visited.has(askCardId)) return
  visited.add(askCardId)
  const slot = slotOf(askCardId)
  if (slot.kind !== 'running' && slot.kind !== 'chain') return
  dispatchSlot(askCardId, { type: 'cancel' })
  slot.controller.abort(reason)
  if (slot.kind === 'chain' && slot.activeStepCardId && slot.activeStepCardId !== askCardId) {
    cancelAskV3Run(slot.activeStepCardId, reason, visited)
  }
}

function isOriginIdeaActive(originIdeaId: string | null): boolean {
  return !isActiveBoardReplacing() && useGraph.getState().currentIdeaId === originIdeaId
}

function updateCardAskState(
  askCardId: string,
  updater: (current: AskV3State) => AskV3State,
  originIdeaId?: string | null,
  options?: AskWriteOptions,
): void {
  if (originIdeaId !== undefined && !isOriginIdeaActive(originIdeaId)) return
  useGraph.getState().updateAskV3State(askCardId, updater, options)
}

function getCardStateAndContext(askCardId: string) {
  const store = useGraph.getState()
  const card = store.graph().cardById(askCardId)
  const ai = resolveCardAiSettings(card, store.settings)
  const defaults = {
    primaryModel: ai.model,
    pinnedModels: store.settings.recommendedModelCatalog,
    savedModels: ai.models,
    provider: ai.provider,
  }
  const askState = readAskV3State(card?.meta, defaults)
  return { store, card, askState }
}

function livePromptBoard(): SavedBoard {
  const store = useGraph.getState()
  return askPromptBoard(store.snapshot(), store.settings)
}

class InlineContextError extends Error {
  constructor(message: string, readonly reason?: unknown) {
    super(message)
  }
}

class InlinePlanChangedError extends Error {}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Canceled.')
}

function compactedGroupIds(board: SavedBoard, askCardId: string): string[] {
  const ids: string[] = []
  for (const entry of gatherContext(board, askCardId, CONNECTED_THOUGHT_POLICY).entries) {
    if (entry.groupMode !== 'compress' || ids.includes(entry.cardId)) continue
    const card = board.cards.find((candidate) => candidate.id === entry.cardId)
    if (card?.kind === 'group') ids.push(entry.cardId)
  }
  return ids
}

type GroupDigestStatus = Readonly<{ label: string; current: boolean }>

function groupDigestStatus(groupId: string): GroupDigestStatus | undefined {
  const store = useGraph.getState()
  const board = store.snapshot()
  const group = board.cards.find((candidate) => candidate.id === groupId)
  if (!group || group.kind !== 'group') return undefined
  const freshness = groupDigestFreshness(board, group, store.settings.model)
  if (freshness === 'empty') return undefined
  return { label: cardLabel(group), current: freshness === 'current' }
}

function compactedGroupsCurrent(board: SavedBoard, askCardId: string, selected?: ReadonlySet<string>): boolean {
  return compactedGroupIds(board, askCardId).every((groupId) =>
    (selected && !selected.has(groupId)) || (groupDigestStatus(groupId)?.current ?? true))
}

function outcomeDetail(outcome: RunOutcome): string {
  if (outcome.ok) return outcome.status === 'canceled' ? words.groupCompactionStopped : ''
  return words[outcome.message as keyof typeof words] ?? outcome.message
}

async function ensureCompactedGroups(
  groupBoard: () => SavedBoard,
  askCardId: string,
  signal: AbortSignal,
  assertValid?: () => void,
  selected?: ReadonlySet<string>,
): Promise<void> {
  const attempted = new Set<string>()
  while (true) {
    throwIfAborted(signal)
    assertValid?.()
    const nextGroupId = compactedGroupIds(groupBoard(), askCardId).find((groupId) =>
      !attempted.has(groupId) && (!selected || selected.has(groupId)))
    if (!nextGroupId) return
    attempted.add(nextGroupId)
    const before = groupDigestStatus(nextGroupId)
    if (!before || before.current) continue
    const outcome = await runGroupCompression(nextGroupId, { signal, partOfSend: true })
    throwIfAborted(signal)
    assertValid?.()
    if (!outcome.ok || outcome.status !== 'done') {
      const detail = outcomeDetail(outcome)
      throw new InlineContextError(
        groupNotCompacted(before.label, detail),
      )
    }
    if (!groupDigestStatus(nextGroupId)?.current) {
      throw new InlineContextError(
        groupStillNotCompacted(before.label),
      )
    }
  }
}

function uncompactedCardIds(compiled: CompiledInstruction): string[] {
  const { buildOn, influences, alreadyExplored } = compiled.sections
  return [...buildOn, ...influences, ...alreadyExplored]
    .filter((entry) => entry.budgetStatus === 'will-compact')
    .map((entry) => entry.cardId)
}

function plannedCompactionInputs(compiled: CompiledInstruction): Record<string, string> {
  return compiled.budget?.compactedCardIds.length ? compiled.compactionInputs ?? {} : {}
}

async function createCardSummaries(
  missing: Record<string, string>,
  settings: BoardAiSettings & { provider: AiProvider },
  signal: AbortSignal,
  isStillMissing: (cardId: string) => boolean,
  assertValid?: () => void,
  canCompactCard?: (cardId: string) => boolean,
): Promise<void> {
  const missingIds = Object.keys(missing)
  const compactionModel = compactionModelForSettings(settings)
  const device = useGraph.getState().settings
  const access = await resolveEngineAiAccess(
    {
      action: 'ask',
      source: 'in-app',
      byokCredential: device.apiKey?.trim() ?? '',
      requestedModel: compactionModel,
      providerModelIds: [compactionModel],
      executionPlan: {
        version: 1,
        visibleTurns: 0,
        providerCalls: missingIds.length,
        providerCallManifest: missingIds.map(() => ({
          callClass: 'context-compaction' as const,
          providerModelId: compactionModel,
          ...providerIdentity(settings.provider),
        })),
      },
      localCompletions: localProviderCompletions(device),
    },
    { signal },
  )
  throwIfAborted(signal)
  assertValid?.()
  if (!access.ok) {
    throw new InlineContextError(`Could not compact the connected cards, so nothing was sent. ${words.errNoKey}`)
  }
  const stream: CompletionStream = (instruction, options) =>
    streamCompletionWithAccess(instruction, { ...options, accessGrant: access.grant })
  let skippedPrivateCard = false
  const shouldContinue = (assertValid || canCompactCard)
    ? (cardId?: string) => {
        try {
          assertValid?.()
        } catch {
          return false
        }
        if (cardId && canCompactCard && !canCompactCard(cardId)) {
          skippedPrivateCard = true
          return false
        }
        return true
      }
    : undefined
  let textChanged = false
  const isStillSent = (cardId: string) => {
    const isSame = isStillMissing(cardId)
    if (!isSame) textChanged = true
    return isSame
  }
  const summaries = await ensureCompactionSummaries(missing, {
    stream, signal, settings, shouldContinue, isStillSent, stopOnFailure: true,
  }).catch((error: unknown) => {
    const reason = words[plainError(error) as keyof typeof words]
    throw new InlineContextError(`Could not compact the connected cards, so nothing was sent. ${reason}`, error)
  })
  throwIfAborted(signal)
  assertValid?.()
  if (skippedPrivateCard || textChanged) return
  if (missingIds.some((cardId) => !summaries.has(cardId) && (!canCompactCard || canCompactCard(cardId)))) {
    throw new InlineContextError('Could not compact the connected cards, so nothing was sent. Try again.')
  }
}

const MAX_COMPACTION_PASSES = 4

async function compileWithCompaction(params: Readonly<{
  askCardId: string
  groupBoard: () => SavedBoard
  compile: () => CompiledInstruction
  signal: AbortSignal
  assertValid?: () => void
  canCompactCard?: (cardId: string) => boolean
  selected?: ReadonlySet<string>
  settings: BoardAiSettings & { provider: AiProvider }
}>): Promise<CompiledInstruction> {
  const { askCardId, groupBoard, compile, signal, assertValid, canCompactCard, selected, settings } = params
  assertValid?.()
  for (let pass = 0; pass < MAX_COMPACTION_PASSES; pass += 1) {
    assertValid?.()
    await ensureCompactedGroups(groupBoard, askCardId, signal, assertValid, selected)
    assertValid?.()
    const compiled = compile()
    const inputs = plannedCompactionInputs(compiled)
    const board = livePromptBoard()
    const compactionModel = compactionModelForSettings(settings)
    const cached = validCachedSummaries(board, inputs, compactionModel, settings.provider)
    const missing = Object.fromEntries(
      Object.entries(inputs).filter(([cardId]) => !cached.has(cardId) && (!selected || selected.has(cardId))),
    )
    if (Object.keys(missing).length) {
      assertValid?.()
      const isStillMissing = (cardId: string) => plannedCompactionInputs(compile())[cardId] === missing[cardId]
      await createCardSummaries(missing, settings, signal, isStillMissing, assertValid, canCompactCard)
      assertValid?.()
      continue
    }
    if (uncompactedCardIds(compiled).some(id => !selected || selected.has(id))) {
      throw new InlineContextError('Could not compact the connected cards, so nothing was sent. Try again.')
    }
    assertValid?.()
    if (compactedGroupsCurrent(groupBoard(), askCardId, selected)) return compiled
  }
  throw new InlineContextError(
    'The connected cards kept changing while they were compacted, so nothing was sent. Try again.',
  )
}

type RoomInput = {
  replyTo?: RoomReply
  attachments?: readonly CardAsset[]
  onSetup?: (provider: AiProvider, message: string) => void
}

export type RoomRunOptions = RoomInput & {
  implicitTask?: boolean
  onFirstReply?: () => void
  userMessage?: string
  participantId?: string
  singleNextSpeaker?: boolean
  newVersion?: boolean
  queue?: boolean
  approvedPaidPlan?: ChainApprovedPaidPlan
  originIdeaId?: string | null
  send?: Send
}

type BoardScope = Readonly<{ workspaceId: string | undefined }>

async function captureBoardScope(origin: string | null): Promise<BoardScope | 'workspace-unavailable'> {
  try {
    return { workspaceId: await resolveBoardWorkspaceId(origin) }
  } catch {
    return 'workspace-unavailable'
  }
}

function withAttachments(prompt: AskPrompt, cardId: string, files?: readonly CardAsset[]): AskPrompt {
  if (!files?.length) return prompt
  const incoming = files.map(file => ({ ...file, cardId, cardLabel: 'This message' }))
  return { ...prompt, assets: [...prompt.assets, ...incoming] }
}

export function queuedRounds(id: string): number {
  return slotQueuedRounds(slotOf(id))
}

export function runRound(id: string, options: RoomRunOptions = {}): Promise<InlineRunOutcome> {
  const slot = slotOf(id)
  if (slot.kind === 'running' && slot.run === 'roomQueue') {
    dispatchSlot(id, { type: 'queueRound' })
    return Promise.resolve('done')
  }
  return runRoom(id, { ...options, queue: true })
}

function paidSettings(store: ReturnType<typeof useGraph.getState>): PaidResearchSettings {
  return {
    provider: store.settings.provider ?? 'openrouter',
    linkupKey: store.settings.linkupKey,
    linkupKeyPresent: store.linkupKeyPresent,
  }
}

function runRoom(
  id: string, options: RoomRunOptions, soloModel?: string, followUp = false, scope?: BoardScope | null,
): Promise<InlineRunOutcome> {
  const run: RunKind = soloModel ? (followUp ? 'chat' : 'answer') : options.queue ? 'roomQueue' : 'room'
  const send = options.send ?? newSend()
  return occupySlot(id, run, send, (signal) => executeRoom(id, options, signal, send, soloModel, followUp, scope))
    ?? Promise.resolve('busy')
}

async function executeRoom(
  id: string,
  options: RoomRunOptions,
  signal: AbortSignal,
  send: Send,
  soloModel?: string,
  followUp = false,
  inheritedScope?: BoardScope | null,
): Promise<InlineRunOutcome> {
  const { store, card, askState } = getCardStateAndContext(id)
  const origin = options.originIdeaId !== undefined ? options.originIdeaId
    : options.approvedPaidPlan?.ideaId !== undefined ? options.approvedPaidPlan.ideaId : store.currentIdeaId
  if (!isOriginIdeaActive(origin)) return 'plan-changed'
  if (!card || card.kind !== 'askAi') return 'failed'
  const primary = resolveCardAiSettings(card, store.settings)
  const initial = roomParticipants(store, card, askState, primary.model)
  const group = !soloModel
  if (group !== (initial.length > 1)) return 'failed'
  const settings = paidSettings(store)
  const approved = options.approvedPaidPlan ?? buildApprovedPaidPlan(store.snapshot(), [id], settings, origin)
  const webEnabled = primary.provider === 'openrouter'
    && initial.every(p => resolveRoomAiSettings(card, store.settings, p).provider === 'openrouter')
  const guardPlan = webEnabled || (!group && initial[0]?.id === 'default')
  const violation = guardPlan && validateStepPaidSpend(card, settings, approved)
  if (violation) return violation.reason === 'failed' ? 'failed' : 'plan-changed'
  const reach = webEnabled ? effectiveCardReach(card, settings) : 'off'
  if (reach === 'linkup-research' && researchJobOf(card)) return 'plan-changed'
  const previous = activeVersion(askState)
  const version = options.newVersion || !previous ? newRoomVersion(askState) : previous
  const replyTo = options.replyTo
  if (replyTo && !version.messages.some(m => m.id === replyTo.id && canReply(m))) return 'plan-changed'
  const userText = options.userMessage?.trim() ?? ''
  const task = userText || (options.attachments?.length
    ? 'Take a look at the attached material.' : resolveAnswerTask(askState, '', cardText(card)))
  let crew = initial
  let addresses = roomAddresses(crew, store.cards, primary.provider, askState.names)
  let known = knownNames(crew, addresses, askState.names)
  const tagged = group && !options.participantId && !options.queue && options.singleNextSpeaker === undefined
    ? roomMentions(userText, known) : undefined
  if (tagged && (!tagged.targets.size || [...tagged.unknown].some(name => !options.newVersion || !hasLeft(name, askState.names)))) return 'failed'
  let plan = tagged ? initial.filter(p => tagged.targets.has(p.id)) : initial
  if (options.participantId) plan = initial.filter((p) => p.id === options.participantId)
  if (options.singleNextSpeaker) {
    const last = [...askState.debateMessages].reverse().find((m) => m.role === 'speaker')
    const next = (initial.findIndex((p) => p.id === last?.participantId) + 1) % initial.length
    plan = [initial[next]!]
  }
  if (!plan.length) return 'plan-changed'
  const isNative = (p: typeof initial[number]) => resolveRoomAiSettings(card, store.settings, p).provider !== 'openrouter'
  const groupSkill = group && !options.implicitTask && initial.some(isNative) && parseCliSkill(userText)
  if (groupSkill && (!options.participantId || options.queue || options.singleNextSpeaker
    || plan.length !== 1 || !isNative(plan[0]))) return 'failed'
  if (inheritedScope === null && plan.some(isNative)) return 'plan-changed'
  let captured = inheritedScope ?? ((tagged ? initial : plan).some(isNative) ? await captureBoardScope(origin) : undefined)
  if (signal.aborted) return 'canceled'
  if (!isOriginIdeaActive(origin) || useGraph.getState().graph().cardById(id) !== card) return 'plan-changed'
  if (!mayStartRun() && options.newVersion) return 'canceled'
  if (captured === 'workspace-unavailable' && plan.some(isNative)) return captured
  const update = (edit: (v: RoomVersion) => RoomVersion, options?: AskWriteOptions) => updateCardAskState(id, (state) => ({
    ...state,
    versions: state.versions.map((v) => v.id === version.id ? edit(v) : v),
  }), origin, options)
  const userId = newId('user')
  const sends = [send]
  const sendOf = new Map([[userId, send]])
  const isStillAsked = (messageId: string) => !isSendTakenBack((sendOf.get(messageId) ?? send).id)
  const messageIdsNow = () => new Set(getCardStateAndContext(id).askState.versions
    .find(v => v.id === version.id)?.messages.map(m => m.id))
  const lostAQuestion = (messages: readonly RoomMessage[]) => {
    const shown = messageIdsNow()
    return messages.some(m => !isStillAsked(m.id) && !shown.has(m.id))
  }
  const oldestSend = (messageIds: readonly string[]) => (
    sends.find(candidate => messageIds.some(messageId => sendOf.get(messageId) === candidate)) ?? send
  )
  const openSend = (messageId: string, answeredBy?: string) => {
    const opened = newSend(answeredBy)
    sends.push(opened)
    sendOf.set(messageId, opened)
    return opened
  }
  let sent = false
  let firstRound = true
  updateCardAskState(id, (state) => {
    const versions = version === previous ? state.versions : [...state.versions, version]
    const user: RoomMessage = {
      id: userId, role: 'user', text: tagged ? currentNames(userText, known) : userText, createdAt: new Date().toISOString(),
      ...(replyTo ? { replyTo } : {}),
      ...(options.attachments?.length ? { attachmentNames: options.attachments.map(file => file.name) } : {}),
    }
    return {
      ...state, activeVersionId: version.id,
      ...(group ? { names: keepRoomNames(state.names ?? [], crew, addresses, store.cards) } : {}),
      versions: versions.map((v) => v.id !== version.id || (!userText && group && !options.attachments?.length) ? v
        : { ...v, messages: [...v.messages, user] }),
    }
  }, origin, { send })

  const everyone = () => {
    const live = useGraph.getState()
    const { askState, card } = getCardStateAndContext(id)
    return card ? roomParticipants(live, card, askState, resolveCardAiSettings(card, live.settings).model) : []
  }
  const rosterFor = (seats: typeof initial) => {
    const live = everyone().filter(p => p.noteId || seats.some(seat => seat.id === p.id))
    if (seats.every(seat => live.some(p => p.id === seat.id))) return live
    return [
      ...seats.map(seat => live.find(p => p.id === seat.id) ?? seat),
      ...live.filter(p => !seats.some(seat => seat.id === p.id)),
    ]
  }
  const validFor = (seats: typeof initial) => {
    throwIfAborted(signal)
    const live = useGraph.getState()
    const ask = live.graph().cardById(id)
    if (!isOriginIdeaActive(origin) || ask?.kind !== 'askAi'
      || activeVersion(readAskV3State(ask.meta))?.id !== version.id
      || (seats.length > 1) !== (rosterFor(seats).length > 1)
      || cardAiProvider(ask, live.settings) !== primary.provider
      || (guardPlan && validateStepPaidSpend(ask, paidSettings(live), approved))
      || (webEnabled && (
        effectiveCardReach(ask, paidSettings(live)) !== reach
        || (reach !== 'off' && rosterFor(seats).some(p => resolveRoomAiSettings(ask, live.settings, p).provider !== 'openrouter'))
      ))
      || (reach === 'linkup-research' && researchJobOf(ask))) throw new InlinePlanChangedError()
    return ask
  }

  const attempts = new Set<string>()
  const replaced = new Set<string>()
  const askAgain = new Set<string>()
  const refreshNames = () => {
    const { cards } = useGraph.getState()
    const kept = getCardStateAndContext(id).askState.names
    const here = everyone().filter(p => crew.some(seat => seat.id === p.id))
    const fresh = roomAddresses(here, cards, primary.provider, kept)
    const names = keepRoomNames(kept ?? [], here, fresh, cards)
    if (names !== kept) updateCardAskState(id, state => ({ ...state, names }), origin)
    const people = crew.flatMap(p => {
      const name = fresh.find(a => a.id === p.id)?.name
        ?? addresses.find(a => a.id === p.id && !fresh.some(f => f.name.toLowerCase() === a.name.toLowerCase()))?.name
      return name ? [{ p, name }] : []
    })
    addresses = people.map(({ p, name }) => ({ id: p.id, name }))
    known = knownNames(people.map(({ p }) => p), addresses, names)
  }
  const parentSignal = signal
  const reply = async (
    planned: typeof initial[number], triggers?: readonly string[],
    completed?: (id: string, text: string, roster: typeof addresses) => void,
  ): Promise<InlineRunOutcome> => {
    const seats = crew
    if (triggers && isOriginIdeaActive(origin)) refreshNames()
    const names = addresses
    const earlier = known
    const group = seats.length > 1
    const roster = () => rosterFor(seats)
    const valid = () => validFor(seats)
    if (parentSignal.aborted || !mayStartRun()) return 'canceled'
    if (!isOriginIdeaActive(origin)) return 'plan-changed'
    const participant = everyone().find((p) => p.id === planned.id)
    if (!participant) {
      return groupSkill && !triggers ? 'plan-changed' : 'done'
    }
    const msgId = newId('reply')
    attempts.add(msgId)
    const ownSend = oldestSend(triggers ?? [userId])
    sendOf.set(msgId, ownSend)
    const addressed = triggers ? { roster: names, triggers, known: earlier } : undefined
    const initialRequest = !triggers || triggers.includes(userId)
    const turnState = useGraph.getState()
    const turnCard = turnState.graph().cardById(id)
    const turnPrimary = resolveCardAiSettings(turnCard, turnState.settings)
    const ai = resolveRoomAiSettings(turnCard, turnState.settings, participant)
    const { provider, reasoningEffort } = ai
    if (provider !== 'openrouter' && captured === 'workspace-unavailable') return captured
    const scope = captured === 'workspace-unavailable' ? undefined : captured
    if (provider !== 'openrouter' && !scope) return 'plan-changed'
    if (addressed && (participant.noteId !== planned.noteId || participant.model !== planned.model
      || provider !== resolveRoomAiSettings(card, store.settings, planned).provider)) {
      replaced.add(planned.id)
      return 'plan-changed'
    }
    if (groupSkill && (planned.noteId !== participant.noteId
      || provider !== resolveRoomAiSettings(card, store.settings, planned).provider)) return 'plan-changed'
    const model = resolveProfileReviewModel(participant.id === 'default' && soloModel ? soloModel : ai.model)
    const history = readAskV3State(turnCard?.meta)
    const activeTurn = beginRoomTurn(msgId, parentSignal)
    const signal = activeTurn.signal
    const unwatch = useGraph.subscribe((now, before) => {
      if (isSendTakenBack(ownSend.id)) stopRoomTurn(msgId, SEND_TAKEN_BACK)
      if ((now.connections !== before.connections || now.cards !== before.cards) && isOriginIdeaActive(origin)
        && !everyone().some(p => p.id === participant.id)) stopRoomTurn(msgId)
    })
    const assertSpeaker = () => {
      throwIfAborted(signal)
      const current = valid()
      const seat = (participant.noteId ? everyone() : roster()).find(p => p.id === participant.id)
      if (!seat || seat.noteId !== participant.noteId) throw new InlinePlanChangedError()
      const settings = useGraph.getState().settings
      const live = resolveRoomAiSettings(current, settings, seat)
      const owner = resolveCardAiSettings(current, settings)
      if (live.provider !== provider || live.model !== ai.model || live.reasoningEffort !== reasoningEffort
        || owner.model !== turnPrimary.model || owner.reasoningEffort !== turnPrimary.reasoningEffort) {
        throw new InlinePlanChangedError()
      }
      return current
    }
    const inOrder = (messages: RoomMessage[]) =>
      [...messages.filter(m => !m.streaming), ...messages.filter(m => m.streaming)]
    const editMessage = (edit: (m: RoomMessage) => RoomMessage, options?: AskWriteOptions) => update((v) => ({
      ...v, messages: inOrder(v.messages.map((m) => m.id === msgId ? edit(m) : m)),
    }), options)
    const patch = (changes: Partial<Omit<RoomMessage, 'role'>>) => editMessage((m) => ({ ...m, ...changes }))
    const answer = createChunkBatch((text) => {
      let handled = !isOriginIdeaActive(origin)
      editMessage((m) => {
        handled = true
        return { ...m, text: m.text + text }
      }, { streamedText: true })
      return handled
    })
    const unregisterAnswer = registerLiveTextFlusher(answer.flush)
    const endWhenBoardStays = async () => {
      do await useGraph.getState().waitForConversationBoard(origin)
      while (isActiveBoardReplacing())
      patch({ streaming: false, provisional: true })
    }
    try {
      valid()
      const placeholder: RoomMessage = {
        id: msgId, role: group ? 'speaker' : 'assistant', text: '', streaming: true,
        ...(triggers?.length ? { replyTo: { id: triggers[triggers.length - 1] } }
          : replyTo || (groupSkill && userText) ? { replyTo: { id: userId } } : {}),
        model, provider, participantId: participant.id, createdAt: new Date().toISOString(),
      }
      update((v) => ({ ...v, messages: [...v.messages, placeholder] }), { send: ownSend })
      const groupBoard = () => group ? debateSharedBoard(livePromptBoard(), roster(), id) : livePromptBoard()
      const compile = () => {
        const live = roster()
        const models = group ? live.map(p => resolveRoomAiSettings(turnCard, turnState.settings, p)) : [{ model, provider }]
        const budget = roomBudget(models, turnPrimary, reach)
        const board = livePromptBoard()
        return group ? compileDebateSharedContext(board, id, live, budget)
          : followUp ? compileChatContext(board, id, budget) : compileAnswerContext(board, id, task, budget)
      }
      const transcript = activeVersion(history)?.messages ?? []
      const asked = transcript.filter(m => !addressed || !m.streaming)
      const acceptedInputs: RoomMessage[] = []
      const messagesNow = () => {
        const shown = messageIdsNow()
        return [...asked, ...acceptedInputs.filter(input => isStillAsked(input.id) || shown.has(input.id))]
      }
      const directed = group && !userText && !!(options.participantId || options.singleNextSpeaker || options.queue)
      const prior = publicTurnHistory(asked, livePromptBoard(), roster(), directed,
        addressed ? transcript.filter(m => m.streaming) : [], triggers)
      const native = provider !== 'openrouter'
      const files = firstRound && initialRequest ? options.attachments : undefined
      const turnInput = (participants = roster(), board = livePromptBoard(), compiled = compile()): RoomTurnInput => ({
        board, cardId: id, participants, speaker: { ...participant, model, provider },
        history: prior, compiled, task, followUp, provider, addressed,
      })
      const compact = async (selected: ReadonlySet<string> | undefined, guard: () => void) => {
        guard()
        if (selected?.size === 0) return
        if (participant.noteId && useGraph.getState().graph().cardById(participant.noteId)?.kind === 'group') {
          await ensureCompactedGroups(() => {
            const live = roster()
            const owner = live.find(p => p.id === participant.id)
            const safe = debateSeatBoard(livePromptBoard(), live, owner ?? participant, id)
            return { ...safe, connections: safe.connections.filter(c =>
              c.from.cardId === owner?.noteId && c.to.cardId === id && 'wire:' + c.id === owner.id) }
          }, id, signal, guard, selected)
        }
        await compileWithCompaction({
          askCardId: id, groupBoard, compile, signal, assertValid: guard,
          settings: group ? turnPrimary : ai, selected,
          canCompactCard: cardId => !group || !debatePrivateCardIds(livePromptBoard(), roster(), id).has(cardId),
        })
      }
      const initialTurn = native && prior.length ? roomTurnPrompt(turnInput()) : undefined
      const selected = initialTurn?.checkpoint ? new Set(initialTurn.changedIds) : undefined
      await compact(selected, assertSpeaker)
      const liveCard = valid()
      const participants = roster()
      const index = participants.findIndex((p) => p.id === participant.id)
      if (index < 0) {
        update((v) => ({ ...v, messages: v.messages.filter((m) => m.id !== msgId) }))
        return addressed ? 'plan-changed' : 'done'
      }
      const speaker = participants[index]!
      if (speaker.model !== participant.model || speaker.provider !== participant.provider
        || speaker.reasoningEffort !== participant.reasoningEffort || speaker.noteId !== participant.noteId) {
        throw new InlinePlanChangedError()
      }
      let board = livePromptBoard()
      let compiled = compile()
      if (uncompactedCardIds(compiled).some(key => !selected || selected.has(key))
        || !compactedGroupsCurrent(groupBoard(), id, selected)) {
        throw new InlinePlanChangedError()
      }
      const { note } = debateSpeakerSeat(speaker, board, participants)
      const noteTitle = debateSpeakerPublicLabel(speaker, note, index)
      const noteColor = seatColors(participants.map(p => ({ ...p, provider: resolveRoomAiSettings(turnCard, turnState.settings, p).provider })),
        id => board.cards.find(c => c.id === id), readAskV3State(turnCard?.meta).versions)[index]
      if (group) editMessage((m) => ({ ...m, ...(speaker.noteId ? { noteId: speaker.noteId, noteTitle } : {}),
        noteColor, model, source: 'provider' }))
      const privateIds = debatePrivateCardIds(board, participants, id)
      const assertValid = () => {
        const ask = assertSpeaker()
        const now = roster()
        const currentPrivate = debatePrivateCardIds(livePromptBoard(), now, id)
        if (currentPrivate.size !== privateIds.size || [...currentPrivate].some((key) => !privateIds.has(key))) {
          throw new InlinePlanChangedError()
        }
        if (now.length !== participants.length || now.some((p, i) =>
          p.id !== participants[i]?.id || p.noteId !== participants[i]?.noteId || p.model !== participants[i]?.model
          || p.provider !== participants[i]?.provider || p.reasoningEffort !== participants[i]?.reasoningEffort
        )) throw new InlinePlanChangedError()
        const messages = messagesNow()
        const liveMessages = activeVersion(readAskV3State(ask.meta))?.messages
        if (!liveMessages?.some(m => m.id === msgId && m.streaming)
          || messages.some((m, i) => m.id !== liveMessages[i]?.id || m.text !== liveMessages[i]?.text)
          || liveMessages.slice(messages.length).some(m => !attempts.has(m.id))) throw new InlinePlanChangedError()
      }
      const outgoing = (view: AskPrompt) => withAttachments(withoutImagesNotSent(view, provider, model), id, files)
      const project = () => {
        const view = roomTurnPrompt(turnInput(participants, board, compiled))
        return { ...view, current: outgoing(view.current), delta: outgoing(view.delta) }
      }
      const turn = native ? project() : undefined
      let dispatchState = useGraph.getState()
      let dispatchReceipt = turn?.receipt
      if (turn && selected && (!turn.checkpoint || turn.changedIds.some(key => !selected.has(key)))) {
        throw new InlinePlanChangedError()
      }
      const prompt = turn?.delta ?? (addressed ? project().current : outgoing(group
        ? debateSpeakerPrompt({ board, participant: speaker, participants, shared: compiled, pending: '',
          messages: directed ? prior.map(m => ({ ...m, role: m.role === 'user' ? 'user' : 'speaker' }))
            : history.debateMessages })
        : followUp ? chatPrompt(compiled, withReplyContext(publicChatHistory(history, board, participants)), '') : answerPrompt(compiled)))
      const assertWorkspace = async () => {
        assertValid()
        const current = await captureBoardScope(origin)
        if (current === 'workspace-unavailable') throw new AiError(current)
        if (!scope || current.workspaceId !== scope.workspaceId) throw new InlinePlanChangedError()
        assertValid()
      }
      const assertBeforeLaunch = async () => {
        await assertWorkspace()
        if (dispatchState !== useGraph.getState()
          && JSON.stringify(roomTurnPrompt(turnInput()).receipt) !== JSON.stringify(dispatchReceipt)) {
          throw new InlinePlanChangedError()
        }
      }
      if (turn && (inheritedScope || sent)) await assertWorkspace()
      const delivery = turn && await prepareRoomDelivery(turn, {
        signal, assertValid, assertWorkspace, workspaceId: scope?.workspaceId,
        ideaId: origin, cardId: id, versionId: version.id,
        speakerId: speaker.id, workKey: msgId,
        task: options.implicitTask || (group && !groupSkill) ? '' : userText,
        async restore() {
          await compact(undefined, assertValid)
          assertValid()
          board = livePromptBoard()
          compiled = compile()
          if (uncompactedCardIds(compiled).length || !compactedGroupsCurrent(groupBoard(), id)) {
            throw new InlinePlanChangedError()
          }
          const restored = project()
          dispatchState = useGraph.getState()
          dispatchReceipt = restored.receipt
          return restored
        },
      })
      const armed: ReachMode | null = reach === 'linkup-research' ? 'research' : reach === 'linkup-web' ? 'web' : null
      let settledJob: string | undefined
      const eidoTools = armed ? eidoWebToolSetFor(useGraph.getState().settings, armed, {
        depth: researchDepthOf(liveCard),
        beforeSubmit: () => {
          try {
            assertValid()
            return !!linkupKeyOf(useGraph.getState().settings)
          } catch {
            return false
          }
        },
        hooks: {
          onSubmitted: (jobId) => useGraph.getState().recordCardResearchJob(id, jobId, origin),
          onSettled: (jobId) => { settledJob = jobId },
        },
      }) : undefined
      if (armed && !eidoTools) throw new InlineContextError(words.webSearchErrorNoKey)
      assertValid()
      const access = await resolveEngineAiAccess({
        action: 'ask',
        source: 'in-app',
        byokCredential: turnState.settings.apiKey?.trim() ?? '',
        requestedModel: model,
        providerModelIds: [model],
        executionPlan: {
          version: 1,
          visibleTurns: 1,
          providerCalls: 1,
          providerCallManifest: [{ callClass: 'visible-reply', providerModelId: model, ...providerIdentity(provider) }],
        },
        localCompletions: localProviderCompletions(turnState.settings),
      }, { signal })
      assertValid()
      if (!access.ok) throw new AiError(native ? 'harness-unavailable' : 'no-key')
      if (delivery && !group && !options.implicitTask && userText && !files?.length) {
        delivery.cli.inputText = input => {
          if (everyone().length > 1) return undefined
          if (!input.replyTo) return input.text
          const parent = prior.find(m => m.id === input.replyTo?.id)
          return parent && canReply(parent) ? replyText(input.text, parent, input.replyTo) : undefined
        }
        delivery.cli.onInput = input => {
          assertValid()
          const received: RoomMessage = { ...input, role: 'user', createdAt: new Date().toISOString() }
          acceptedInputs.push(received)
          const messages = messagesNow()
          update(v => ({ ...v, messages: [...messages, ...v.messages.slice(messages.length - 1)] }), { send: openSend(input.id, msgId) })
        }
      }
      const text = await streamCompletionWithAccess(prompt.instruction, {
        accessGrant: access.grant, model, provider, reasoningEffort, signal,
        ...(prompt.assets.length ? { assets: prompt.assets } : {}),
        ...(delivery ? { conversation: delivery.conversation, cli: { ...delivery.cli, ideaId: origin ?? undefined, assertWorkspace: assertBeforeLaunch } } : {}),
        ...(reach !== 'off' ? { agentic: true } : {}),
        ...(eidoTools ? { eidoTools } : {}),
        systemPrompt: turnState.settings.systemPrompt ?? '',
        ...(addressed ? { roomRules: roomGuidance(names, participant.id) } : {}),
        onAnswerRestart: () => {
          if (signal.aborted) return
          answer.drop()
          patch({ text: '' })
        },
        onChunk: (chunk) => { if (!native && !addressed && !signal.aborted) answer.push(chunk) },
      })
      answer.flush()
      if (!isOriginIdeaActive(origin)) return 'plan-changed'
      const sourceContext = createSourceContextSnapshot(board, [
        ...sourceRefsForCompiled(id, compiled),
        ...Array.from(privateIds, (cardId) => ({ cardId })),
      ], { ownerCardId: id })
      const contextTopology = gatherContext(board, id, CONNECTED_THOUGHT_POLICY).entries.map((entry) => ({
        cardId: entry.cardId, relation: entry.relation, hop: entry.hop,
        ...(entry.groupMode ? { groupMode: entry.groupMode } : {}),
      }))
      const proof = delivery && !signal.aborted && text.trim()
        ? await delivery.settle({ ...placeholder, text, streaming: false }, acceptedInputs) : undefined
      const workFiles = native ? await captureCliWorkFiles(msgId, origin) : []
      if (!isOriginIdeaActive(origin)) return 'plan-changed'
      let settled = false
      update((v) => {
        const messages = v.messages.map((m) => {
          if (m.id !== msgId) return m
          const final = signal.aborted ? m.text : text
          settled = !signal.aborted && !!final.trim()
          return { ...m, text: final, streaming: false, provisional: !settled,
            ...(settled && addressed ? { createdAt: new Date().toISOString() } : {}),
            ...(settled && proof ? { delivery: proof } : {}),
            ...(workFiles.length ? { workFiles } : {}),
          }
        })
        if (!settled) return { ...v, messages: inOrder(messages) }
        return { ...v, messages: inOrder(messages), model, provider, sourceContext, contextTopology }
      })
      if (signal.aborted) return 'canceled'
      if (!settled) return 'failed'
      if (!sent) options.onFirstReply?.()
      sent = true
      completed?.(msgId, text, earlier)
      if (settledJob) useGraph.getState().clearCardResearchJob(id, settledJob, origin)
    } catch (error) {
      answer.flush()
      const workFiles = provider !== 'openrouter' && isOriginIdeaActive(origin)
        ? await captureCliWorkFiles(msgId, origin) : []
      if (workFiles.length && isOriginIdeaActive(origin)) patch({ workFiles })
      if (triggers && !signal.aborted && error instanceof InlinePlanChangedError && isOriginIdeaActive(origin)
        && lostAQuestion(activeVersion(history)?.messages ?? [])) {
        update(v => ({ ...v, messages: v.messages.filter(m => m.id !== msgId) }))
        askAgain.add(planned.id)
        return 'plan-changed'
      }
      if (signal.aborted || error instanceof InlinePlanChangedError || !isOriginIdeaActive(origin)) {
        patch({ streaming: false, provisional: true })
        return !isOriginIdeaActive(origin) ? 'plan-changed' : signal.aborted ? 'canceled' : 'plan-changed'
      }
      if (error instanceof AiError && error.message === 'workspace-unavailable') {
        if (sent || addressed) {
          patch({ streaming: false, error: words.cliFolderUnavailable })
        } else {
          updateCardAskState(id, state => {
            const versions = state.versions.flatMap(v => {
              if (v.id !== version.id) return [v]
              const messages = v.messages.filter(m => m.id !== msgId && m.id !== userId)
              return version !== previous && !messages.length ? [] : [{ ...v, messages }]
            })
            const keep = versions.some(v => v.id === state.activeVersionId)
            return { ...state, versions, activeVersionId: keep ? state.activeVersionId : previous?.id }
          }, origin)
          useGraph.getState().forgetUnsentSend(send)
        }
        return 'workspace-unavailable'
      }
      const key = plainError(error instanceof InlineContextError ? error.reason : error)
      if (key === 'errHarnessUnavailable' || key === 'errHarnessPaused' || key === 'errNoKey' || key === 'errKeyRefused') {
        options.onSetup?.(provider, key)
      }
      const message = error instanceof InlineContextError ? error.message : words[key as keyof typeof words] ?? key
      const text = interruptedText(error)
      patch({ streaming: false, ...(text ? { text, error: `${words.incompleteText} ${message}` } : { error: message }) })
      return 'failed'
    } finally {
      if (isActiveBoardReplacing() || !isProfileMutationAdmitted()) void endWhenBoardStays()
      unregisterAnswer()
      answer.close()
      unwatch()
      activeTurn.close()
    }
    return 'done'
  }

  const single = !tagged && (!group || groupSkill) && !options.queue ? plan[0] : undefined
  if (tagged || single) {
    let first: Promise<InlineRunOutcome> | undefined
    const listen: ListenForMentions = schedule => openRoomInput(groupInputKey(id, version.id), async input => {
      const people = everyone()
      const kept = getCardStateAndContext(id).askState.names
      const names = roomAddresses(people, useGraph.getState().cards, primary.provider, kept)
      const nextKnown = knownNames(people, names, kept)
      const { targets, unknown } = roomMentions(input.text, nextKnown)
      if (people.length < 2 || unknown.size || !targets.size || signal.aborted) return 'next-turn'
      const native = people.some(p => targets.has(p.id)
        && resolveRoomAiSettings(getCardStateAndContext(id).card, useGraph.getState().settings, p).provider !== 'openrouter')
      const folders = native && !captured ? await captureBoardScope(origin) : captured
      if (native && folders === 'workspace-unavailable') return 'next-turn'
      try { validFor(people) } catch { return 'next-turn' }
      if (input.replyTo && !activeVersion(getCardStateAndContext(id).askState)?.messages
        .some(m => m.id === input.replyTo!.id && canReply(m))) return 'next-turn'
      const accepted = schedule(input.id, targets, () => {
        captured = folders
        crew = people
        addresses = names
        known = nextKnown
        updateCardAskState(id, state => ({
          ...state, names: keepRoomNames(state.names ?? [], people, names, useGraph.getState().cards),
        }), origin)
        attempts.add(input.id)
        update(v => {
          const next: RoomMessage = { ...input, text: currentNames(input.text, nextKnown), role: 'user', createdAt: new Date().toISOString() }
          const messages = v.messages.filter(m => !m.streaming)
          return { ...v, messages: [...messages, next, ...v.messages.filter(m => m.streaming)
            .map(m => m.replyTo || !userText ? m : { ...m, replyTo: { id: userId } })] }
        }, { send: openSend(input.id) })
      })
      return accepted ? 'accepted' : 'next-turn'
    })
    const outcome = await runMentioned(() => addresses, tagged?.targets ?? new Set([single!.id]), userId, signal, async (target, triggers) => {
      const participant = crew.find(p => p.id === target)
      if (!participant) return { outcome: 'canceled' }
      if (single && !first) {
        first = reply(participant)
        return { outcome: await first }
      }
      let final: { id: string; text: string; roster: typeof addresses } | undefined
      const outcome = await reply(participant, triggers, (id, text, roster) => { final = { id, text, roster } })
      return {
        outcome, final: reach === 'linkup-research' ? undefined : final, replaced: replaced.delete(target),
        takenBack: isSendTakenBack(oldestSend(triggers).id), again: askAgain.delete(target),
      }
    }, reach === 'off' ? listen : undefined, isStillAsked)
    const own = await first
    return own && own !== 'done' ? own : outcome
  }

  do {
    for (const planned of plan) {
      const outcome = await reply(planned)
      if (outcome !== 'done') return outcome
    }
    if (!options.queue || signal.aborted || !isOriginIdeaActive(origin)) break
    firstRound = false
    dispatchSlot(id, { type: 'roundFinished' })
    plan = everyone()
  } while (queuedRounds(id) && plan.length > 1)
  return signal.aborted ? 'canceled' : 'done'
}

export async function runInlineAnswer(
  id: string, prompt: string, model: string, options: RoomRunOptions = {},
): Promise<InlineRunOutcome> {
  const slot = slotOf(id)
  if (slot.kind === 'running' && slot.run === 'answer') return slot.done
  return runRoom(id, { ...options, userMessage: prompt, newVersion: options.newVersion ?? true }, model)
}

export async function runInlineChat(
  id: string, userMessage: string, model: string, approvedPaidPlan?: ChainApprovedPaidPlan,
  options: RoomRunOptions = {},
): Promise<InlineRunOutcome> {
  if (!userMessage.trim() && !options.attachments?.length) return 'done'
  return runRoom(id, { ...options, userMessage, approvedPaidPlan }, model, true)
}

export async function runInlineDebate(id: string, options: RoomRunOptions = {}): Promise<InlineRunOutcome> {
  return runRoom(id, options)
}

function awaitWithChainAbort(
  promise: Promise<InlineRunOutcome>,
  signal: AbortSignal,
): Promise<InlineRunOutcome> {
  if (signal.aborted) return Promise.resolve('canceled')
  return new Promise<InlineRunOutcome>((resolve) => {
    const onAbort = () => resolve('canceled')
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (outcome) => {
        signal.removeEventListener('abort', onAbort)
        resolve(outcome)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve('failed')
      },
    )
  })
}

export async function runInlineChain(
  targetAskCardId: string,
  options: ChainRunOptions = {},
): Promise<InlineRunOutcome> {
  if (isAskV3Running(targetAskCardId)) return 'busy'
  const store = useGraph.getState()
  const originIdeaId = options.approvedPaidPlan?.ideaId !== undefined
    ? options.approvedPaidPlan.ideaId
    : store.currentIdeaId
  if (!isOriginIdeaActive(originIdeaId)) return 'plan-changed'

  const targetCard = store.cards.find((candidate) => candidate.id === targetAskCardId)
  if (!targetCard || targetCard.kind !== 'askAi' || !isSingleAnswer(store, targetCard)) {
    return 'failed'
  }
  const send = newSend()
  return occupySlot(targetAskCardId, 'chain', send, (signal) =>
    executeChain(targetAskCardId, { ...options, send }, originIdeaId, signal, send),
  ) ?? 'busy'
}

type ChainRunOptions = RoomInput & {
  everything?: boolean
  targetPrompt?: string
  targetModel?: string
  newVersion?: boolean
  approvedPaidPlan?: ChainApprovedPaidPlan
  send?: Send
}

async function executeChain(
  targetAskCardId: string,
  options: ChainRunOptions,
  originIdeaId: string | null,
  signal: AbortSignal,
  send: Send,
): Promise<InlineRunOutcome> {
  const store = useGraph.getState()
  const setActiveStep = (cardId: string | null) =>
    dispatchSlot(targetAskCardId, { type: 'chainStep', cardId })
  const board = store.snapshot()
  const paidResearch: PaidResearchSettings = {
    provider: store.settings.provider ?? 'openrouter',
    linkupKey: store.settings.linkupKey,
    linkupKeyPresent: store.linkupKeyPresent,
  }
  const statuses = chainRunPreview(board, targetAskCardId, {
    rerunTarget: true,
    paidResearch,
  })
  const stepsToRun = options.everything
    ? statuses.map((status) => status.step)
    : statuses.filter((status) => status.willRun).map((status) => status.step)
  const runStepIds = new Set(stepsToRun.map((step) => step.cardId))
  const hasAgent = board.cards.some(card => runStepIds.has(card.id)
    && card.kind === 'askAi' && askAiSettingsForBoard(board, card).provider !== 'openrouter')
  const scope = hasAgent ? await captureBoardScope(originIdeaId) : null
  if (signal.aborted) return 'canceled'
  if (!isOriginIdeaActive(originIdeaId)) return 'plan-changed'
  if (scope === 'workspace-unavailable') return scope
  const runStep = (
    stepId: string, isTarget: boolean, prompt: string, model: string, stepOptions: RoomRunOptions,
  ): Promise<InlineRunOutcome> => {
    const input = { ...stepOptions, userMessage: prompt, newVersion: stepOptions.newVersion ?? true }
    return isTarget
      ? executeRoom(stepId, input, signal, send, model, false, scope)
      : runRoom(stepId, { ...input, attachments: undefined }, model, false, scope)
  }
  const approvedPaidPlan = options.approvedPaidPlan ?? buildApprovedPaidPlan(
    board, statuses.map(({ step }) => step.cardId), paidResearch, originIdeaId,
  )

  const currentPaidSteps: PaidResearchStepPlan[] = []
  for (const step of stepsToRun) {
    const stepCard = board.cards.find((candidate) => candidate.id === step.cardId)
    if (!cardUsesPaidResearch(stepCard, paidResearch)) continue
    currentPaidSteps.push({
      cardId: step.cardId,
      depth: researchDepthOf(stepCard),
      provider: cardAiProvider(stepCard, paidResearch),
    })
  }
  const currentPaidPlan: ApprovedPaidPlan = {
    mode: options.everything ? 'everything' : 'normal',
    steps: currentPaidSteps,
  }
  const expectedOrderedPlan: ApprovedPaidPlan | null =
    options.approvedPaidPlan?.mode !== undefined && options.approvedPaidPlan?.orderedPaidSteps !== undefined
      ? { mode: options.approvedPaidPlan.mode, steps: options.approvedPaidPlan.orderedPaidSteps }
      : null
  if (expectedOrderedPlan && !sameApprovedPaidPlan(expectedOrderedPlan, currentPaidPlan)) {
    return 'plan-changed'
  }

  for (const step of stepsToRun) {
    const stepCard = board.cards.find((candidate) => candidate.id === step.cardId)
    const violation = validateStepPaidSpend(stepCard, paidResearch, approvedPaidPlan)
    if (violation) {
      return violation.reason === 'plan-changed' ? 'plan-changed' : 'failed'
    }
    if (
      effectiveCardReach(stepCard, paidResearch) === 'linkup-research'
      && researchJobOf(stepCard) !== null
    ) {
      return 'plan-changed'
    }
  }

  const mutatedStepIds = new Set<string>()
  for (const status of statuses) {
    const step = status.step
    if (signal.aborted) return 'canceled'
    if (!isOriginIdeaActive(originIdeaId)) return 'plan-changed'
    const isTarget = step.cardId === targetAskCardId
    const busy = isTarget ? IDLE_SLOT : slotOf(step.cardId)
    if (busy.kind !== 'idle' && !(busy.kind === 'running' && busy.run === 'answer')) {
      await awaitWithChainAbort(busy.done, signal)
      if (signal.aborted) return 'canceled'
      if (!isOriginIdeaActive(originIdeaId)) return 'plan-changed'
    }
    const liveStore = useGraph.getState()
    const stepCard = liveStore.cards.find((candidate) => candidate.id === step.cardId)
    if (!stepCard || stepCard.kind !== 'askAi') continue
    let shouldRun = runStepIds.has(step.cardId)
    const stepSlot = isTarget ? IDLE_SLOT : slotOf(step.cardId)
    const inFlight = stepSlot.kind === 'running' && stepSlot.run === 'answer' ? stepSlot.done : undefined

    if (!shouldRun && !isTarget) {
      const upstreamMutated = step.dependsOn.some((depId) => mutatedStepIds.has(depId))
      if (upstreamMutated || (mutatedStepIds.size > 0 && askStepFreshness(liveStore.snapshot(), step.cardId).reason !== 'fresh')) {
        const livePaidSettings: PaidResearchSettings = {
          provider: liveStore.settings.provider ?? 'openrouter',
          linkupKey: liveStore.settings.linkupKey,
          linkupKeyPresent: liveStore.linkupKeyPresent,
        }
        const dynamicViolation = validateStepPaidSpend(stepCard, livePaidSettings, approvedPaidPlan)
        if (dynamicViolation) {
          return dynamicViolation.reason === 'plan-changed' ? 'plan-changed' : 'failed'
        }
        if (
          effectiveCardReach(stepCard, livePaidSettings) === 'linkup-research'
          && researchJobOf(stepCard) !== null
        ) {
          return 'plan-changed'
        }
        shouldRun = true
      }
    }

    if (!shouldRun) {
      if (!inFlight) continue
      const sharedOutcome = await awaitWithChainAbort(inFlight, signal)
      if (signal.aborted) return 'canceled'
      if (!isOriginIdeaActive(originIdeaId)) return 'plan-changed'
      if (sharedOutcome !== 'done') return sharedOutcome
      mutatedStepIds.add(step.id)
      continue
    }

    const stepState = readAskV3State(stepCard.meta)
    if (!isSingleAnswer(liveStore, stepCard)) {
      if (isTarget) return 'failed'
      continue
    }
    const stepModel = isTarget && options.targetModel
      ? options.targetModel
      : askAiSettingsForBoard(liveStore.snapshot(), stepCard).model
    const stepPrompt = isTarget && options.targetPrompt !== undefined
      ? options.targetPrompt
      : resolveAnswerTask(stepState, '', cardText(stepCard))

    let outcome: InlineRunOutcome
    if (inFlight) {
      outcome = await awaitWithChainAbort(inFlight, signal)
      if (signal.aborted) return 'canceled'
      if (!isOriginIdeaActive(originIdeaId)) return 'plan-changed'
      if (outcome !== 'done') return outcome
      if (
        !isTarget
        && step.dependsOn.some((depId) => mutatedStepIds.has(depId))
        && askStepFreshness(useGraph.getState().snapshot(), step.cardId).reason !== 'fresh'
      ) {
        const refreshStore = useGraph.getState()
        const refreshCard = refreshStore.cards.find((candidate) => candidate.id === step.cardId)
        const refreshPaidSettings: PaidResearchSettings = {
          provider: refreshStore.settings.provider ?? 'openrouter',
          linkupKey: refreshStore.settings.linkupKey,
          linkupKeyPresent: refreshStore.linkupKeyPresent,
        }
        const refreshViolation = validateStepPaidSpend(refreshCard, refreshPaidSettings, approvedPaidPlan)
        if (refreshViolation) {
          return refreshViolation.reason === 'plan-changed' ? 'plan-changed' : 'failed'
        }
        if (
          effectiveCardReach(refreshCard, refreshPaidSettings) === 'linkup-research'
          && researchJobOf(refreshCard) !== null
        ) {
          return 'plan-changed'
        }
        setActiveStep(step.cardId)
        outcome = await runStep(step.cardId, isTarget, stepPrompt, stepModel, {
          ...options,
          implicitTask: !isTarget,
          newVersion: isTarget ? options.newVersion : true,
          approvedPaidPlan,
          originIdeaId,
        })
        setActiveStep(null)
      }
    } else {
      setActiveStep(step.cardId)
      outcome = await runStep(step.cardId, isTarget, stepPrompt, stepModel, {
        ...options,
        implicitTask: !isTarget,
        newVersion: isTarget ? options.newVersion : true,
        approvedPaidPlan,
        originIdeaId,
      })
      setActiveStep(null)
    }

    if (signal.aborted) return 'canceled'
    if (!isOriginIdeaActive(originIdeaId)) return 'plan-changed'
    if (outcome !== 'done') return outcome

    if (!isTarget) {
      const afterCard = useGraph.getState().cards.find((candidate) => candidate.id === step.cardId)
      const afterState = readAskV3State(afterCard?.meta)
      const chosen = chosenInlineAnswer(afterState)
      if (!isSettledInlineAnswer(chosen)) return 'failed'
      mutatedStepIds.add(step.id)
    }
  }
  return 'done'
}
