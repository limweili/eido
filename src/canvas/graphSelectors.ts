import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  cardUsesPaidResearch,
  type PaidResearchSettings,
} from '../brain/agenticRun'
import { readAskV3State } from '../brain/askMode'
import { chosenInlineAnswer } from '../brain/askOutput'
import {
  askStepFreshness,
  chainRunPreview,
  willRunCount,
  type ChainStepReason,
} from '../brain/chainStaleness'
import { sourceChangeStatus, type SourceChangeStatus } from '../brain/sourceContext'
import type { BoardChange } from '../graph/boardChange'
import { CONNECTED_THOUGHT_POLICY, gatherContext } from '../graph/contextQuery'
import type { BoardGraphIndex } from '../graph/graphIndex'
import { useGraph } from '../graph/store'
import type { Card, FollowUpMessage, Output, OutputVersion, RunRecord, SavedBoard } from '../graph/types'
import { currentProfileReviewPolicy } from '../shared/profileReviewPolicy'

export function useCard(cardId: string): Card | undefined {
  return useGraph((s) => s.graph().cardById(cardId))
}

export function useOutputForResultCard(resultCardId: string) {
  return useGraph((s) => s.graph().outputForResultCard(resultCardId))
}

export function useRunForVersion(versionId: string | undefined): RunRecord | undefined {
  return useGraph((s) => (versionId ? s.graph().runForVersion(versionId) : undefined))
}

export function useRunById(runId: string | undefined): RunRecord | undefined {
  return useGraph((s) => (runId ? s.graph().runById(runId) : undefined))
}

export function useProducingAskId(resultCardId: string): string | undefined {
  return useGraph((s) => {
    const graph = s.graph()
    for (const connection of graph.incomingConnections(resultCardId)) {
      if (graph.cardById(connection.from.cardId)?.kind === 'askAi') return connection.from.cardId
    }
    return undefined
  })
}

export function useIsAskRunning(askAiCardId: string | undefined): boolean {
  return useGraph((s) => {
    if (!askAiCardId) return false
    return s
      .graph()
      .runsForCard(askAiCardId)
      .some((run) => (run.kind ?? 'ask') === 'ask' && run.status === 'running')
  })
}

export function useIsConversationResult(resultCardId: string): boolean {
  return useGraph((s) => {
    const graph = s.graph()
    for (const connection of graph.incomingConnections(resultCardId)) {
      if (graph.cardById(connection.from.cardId)?.kind === 'conversation') return true
    }
    const output = graph.outputForResultCard(resultCardId)
    return Boolean(output?.versions.some((version) => version.transcript))
  })
}

function boardOf(state: {
  cards: Card[]
  connections: SavedBoard['connections']
  outputs: SavedBoard['outputs']
  runs: RunRecord[]
  compactionSummaries?: SavedBoard['compactionSummaries']
  settings?: SavedBoard['aiSettings']
}): SavedBoard {
  return {
    version: 1,
    cards: state.cards,
    connections: state.connections,
    outputs: state.outputs,
    runs: state.runs,
    compactionSummaries: state.compactionSummaries,
    aiSettings: state.settings,
    updatedAt: '',
  }
}

let sourceChangeStatusDerivationCount = 0
let sourceFollowUpProjectionVisitCount = 0
let sourceFollowUpProjectionBuildCount = 0
let sourceGroupMemberProjectionVisitCount = 0

function deriveSourceChangeStatus(
  board: SavedBoard,
  version: OutputVersion,
  ownerCardId?: string,
): SourceChangeStatus | null {
  sourceChangeStatusDerivationCount += 1
  return sourceChangeStatus(board, version, ownerCardId ? { ownerCardId } : undefined)
}

export function sourceChangeStatusDerivationCountForTests(): number {
  return sourceChangeStatusDerivationCount
}

export function resetSourceChangeStatusDerivationCountForTests(): void {
  sourceChangeStatusDerivationCount = 0
  sourceFollowUpProjectionVisitCount = 0
  sourceFollowUpProjectionBuildCount = 0
  sourceGroupMemberProjectionVisitCount = 0
}

export function sourceFollowUpProjectionVisitCountForTests(): number {
  return sourceFollowUpProjectionVisitCount
}

export function sourceFollowUpProjectionBuildCountForTests(): number {
  return sourceFollowUpProjectionBuildCount
}

export function sourceGroupMemberProjectionVisitCountForTests(): number {
  return sourceGroupMemberProjectionVisitCount
}

const settledFollowUpSourceCache = new WeakMap<FollowUpMessage, boolean>()

type SettledFollowUpSemanticCacheEntry = {
  messages: readonly FollowUpMessage[]
  lastMessage: FollowUpMessage | undefined
  fields: readonly unknown[]
}

type SourceSemanticProjectionCache = {
  cards: readonly Card[] | undefined
  outputs: readonly Output[] | undefined
  changeSeq: number | undefined
  sourceContext: OutputVersion['sourceContext'] | undefined
  dismissedSignature: OutputVersion['sourceChangeDismissedSignature'] | undefined
  projection: readonly unknown[] | undefined
  dependencyCardIds: Set<string>
  dependencyOutputIds: Set<string>
  outputResultCardIds: Map<string, string>
  chosenResultSemanticsByCardId: Map<string, ChosenResultSemanticCacheEntry>
  settledFollowUpsByCardId: Map<string, SettledFollowUpSemanticCacheEntry>
  activeResultCardIds: Set<string>
}

type ChosenResultSemanticCacheEntry = {
  outputId: string | undefined
  resultCardId: string
  versionId: string
  text: string
  digestKey: string | undefined
  transcript: OutputVersion['transcript']
  followUpFields: readonly unknown[]
}

const EMPTY_FOLLOW_UP_MESSAGES: readonly FollowUpMessage[] = []

function createSourceSemanticProjectionCache(): SourceSemanticProjectionCache {
  return {
    cards: undefined,
    outputs: undefined,
    changeSeq: undefined,
    sourceContext: undefined,
    dismissedSignature: undefined,
    projection: undefined,
    dependencyCardIds: new Set(),
    dependencyOutputIds: new Set(),
    outputResultCardIds: new Map(),
    chosenResultSemanticsByCardId: new Map(),
    settledFollowUpsByCardId: new Map(),
    activeResultCardIds: new Set(),
  }
}

function shallowProjectionEqual(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
}

function isSettledFollowUpSource(message: FollowUpMessage): boolean {
  const cached = settledFollowUpSourceCache.get(message)
  if (cached !== undefined) return cached
  const settled =
    message.status !== 'streaming' &&
    message.status !== 'failed' &&
    Boolean(message.text.trim())
  settledFollowUpSourceCache.set(message, settled)
  return settled
}

function settledFollowUpSemantics(
  cache: SourceSemanticProjectionCache,
  resultCardId: string,
  messages: readonly FollowUpMessage[],
): readonly unknown[] {
  cache.activeResultCardIds.add(resultCardId)
  const cached = cache.settledFollowUpsByCardId.get(resultCardId)
  if (cached?.messages === messages) return cached.fields

  const lastMessage = messages[messages.length - 1]
  if (
    cached &&
    cached.messages.length === messages.length &&
    cached.lastMessage?.id === lastMessage?.id &&
    cached.lastMessage !== lastMessage &&
    !isSettledFollowUpSource(cached.lastMessage) &&
    !isSettledFollowUpSource(lastMessage)
  ) {
    cache.settledFollowUpsByCardId.set(resultCardId, {
      messages,
      lastMessage,
      fields: cached.fields,
    })
    return cached.fields
  }

  sourceFollowUpProjectionBuildCount += 1
  const fields: unknown[] = []

  for (const message of messages) {
    sourceFollowUpProjectionVisitCount += 1
    if (!isSettledFollowUpSource(message)) continue
    fields.push(message.role, message.text)
  }

  const canonical = cached && shallowProjectionEqual(cached.fields, fields)
    ? cached.fields
    : fields
  cache.settledFollowUpsByCardId.set(resultCardId, { messages, lastMessage, fields: canonical })
  return canonical
}

function appendChosenResultSemantics(
  projection: unknown[],
  cache: SourceSemanticProjectionCache,
  graph: BoardGraphIndex,
  resultCardId: string,
): void {
  cache.dependencyCardIds.add(resultCardId)
  const output = graph.outputForResultCard(resultCardId)
  if (output) {
    cache.dependencyOutputIds.add(output.id)
    cache.outputResultCardIds.set(output.id, resultCardId)
  }
  const chosen = graph.chosenVersionForResultCard(resultCardId)
  if (!chosen) {
    cache.settledFollowUpsByCardId.delete(resultCardId)
    cache.chosenResultSemanticsByCardId.delete(resultCardId)
    projection.push('chosen-result:missing')
    return
  }

  const followUpFields = settledFollowUpSemantics(
    cache,
    resultCardId,
    chosen.followUpThread?.messages ?? EMPTY_FOLLOW_UP_MESSAGES,
  )
  cache.chosenResultSemanticsByCardId.set(resultCardId, {
    outputId: output?.id,
    resultCardId,
    versionId: chosen.id,
    text: chosen.text,
    digestKey: chosen.digestKey,
    transcript: chosen.transcript,
    followUpFields,
  })

  projection.push(
    'chosen-result',
    chosen.id,
    chosen.text,
    chosen.digestKey,
    chosen.transcript,
    'chosen-result-follow-ups',
    followUpFields,
  )
}

function appendSourceSemantics(
  projection: unknown[],
  cache: SourceSemanticProjectionCache,
  graph: BoardGraphIndex,
  card: Card,
  groupMode?: NonNullable<
    OutputVersion['sourceContext']
  >['sources'][number]['groupMode'],
): void {
  cache.dependencyCardIds.add(card.id)
  projection.push('card', card.id, card.kind, card.title, card.blocks, card.assets)

  if (card.kind === 'mod') {
    projection.push(
      'mod',
      card.modV2?.kind,
      card.modV2?.title,
      card.modV2?.state,
      card.modV2?.treatOverride,
    )
  }

  if (card.kind === 'conversation') {
    projection.push(
      'conversation',
      card.conversationStyle,
      card.conversationTurns,
    )
  }

  if (card.kind === 'result') {
    appendChosenResultSemantics(projection, cache, graph, card.id)
  }

  if (card.kind === 'group') {
    const resolvedMode = groupMode ?? 'digest'
    const members = graph.membersOf(card.id)
    projection.push(
      'group',
      resolvedMode,
      resolvedMode === 'full' ? undefined : card.compressionPrompt,
      members.length,
    )
    for (const member of members) {
      sourceGroupMemberProjectionVisitCount += 1
      projection.push('group-member', member.id)
      appendSourceSemantics(projection, cache, graph, member)
    }
    if (resolvedMode === 'compress') {
      appendChosenResultSemantics(projection, cache, graph, card.id)
    }
  }
}

function sourceSemanticProjection(
  state: Pick<ReturnType<typeof useGraph.getState>, 'cards' | 'outputs' | 'graph' | 'lastBoardChange' | 'boardChangeSeq'>,
  sourceContext: OutputVersion['sourceContext'],
  dismissedSignature: OutputVersion['sourceChangeDismissedSignature'],
  cache: SourceSemanticProjectionCache,
): readonly unknown[] {
  const sources = sourceContext?.sources
  if (!sources?.length) return EMPTY_SOURCE_SEMANTICS

  const sameSemanticContext =
    cache.sourceContext === sourceContext &&
    cache.dismissedSignature === dismissedSignature
  if (sameSemanticContext && cache.projection) {
    if (cache.cards === state.cards && cache.outputs === state.outputs) {
      return cache.projection
    }

    const change = state.lastBoardChange
    if (
      change &&
      cache.changeSeq !== undefined &&
      change.seq === cache.changeSeq + 1 &&
      sourceChangeDoesNotAffectProjection(change.change, cache, state.outputs)
    ) {
      cache.cards = state.cards
      cache.outputs = state.outputs
      cache.changeSeq = change.seq
      return cache.projection
    }
  }

  const graph = state.graph()
  cache.activeResultCardIds.clear()
  cache.dependencyCardIds.clear()
  cache.dependencyOutputIds.clear()
  cache.outputResultCardIds.clear()
  cache.chosenResultSemanticsByCardId.clear()
  const projection: unknown[] = [
    'source-context',
    dismissedSignature,
    sources.length,
  ]
  for (const source of sources) {
    projection.push('source', source.cardId, source.groupMode)
    const card = graph.cardById(source.cardId)
    if (!card) {
      projection.push('source:deleted')
      continue
    }
    appendSourceSemantics(projection, cache, graph, card, source.groupMode)
  }
  for (const resultCardId of cache.settledFollowUpsByCardId.keys()) {
    if (!cache.activeResultCardIds.has(resultCardId)) {
      cache.settledFollowUpsByCardId.delete(resultCardId)
    }
  }
  cache.cards = state.cards
  cache.outputs = state.outputs
  cache.changeSeq = state.lastBoardChange?.seq ?? state.boardChangeSeq
  cache.sourceContext = sourceContext
  cache.dismissedSignature = dismissedSignature
  cache.projection = projection
  return projection
}

const EMPTY_SOURCE_SEMANTICS: readonly unknown[] = []
const STRUCTURAL_SOURCE_NEUTRAL_ASPECTS = new Set(['position', 'size', 'layer'])

function sourceChangeDoesNotAffectProjection(
  change: BoardChange,
  cache: SourceSemanticProjectionCache,
  outputs: readonly Output[],
): boolean {
  const cardChange = change.cards
  if (cardChange) {
    if (cardChange.added?.length || cardChange.removed?.length) return false
    const updated = cardChange.updated ?? []
    if (updated.length) {
      if (change.cardAspects?.includes('grouping')) return false
      if (!change.cardAspects?.length) return false
      if (!change.cardAspects.every((aspect) => STRUCTURAL_SOURCE_NEUTRAL_ASPECTS.has(aspect))) {
        if (updated.some((id) => cache.dependencyCardIds.has(id))) return false
      }
    }
  }

  const outputChange = change.outputs
  if (outputChange) {
    if (outputChange.added?.length || outputChange.removed?.length) return false
    for (const outputId of outputChange.updated ?? []) {
      if (!cache.dependencyOutputIds.has(outputId)) continue
      const resultCardId = cache.outputResultCardIds.get(outputId)
      const previous = resultCardId
        ? cache.chosenResultSemanticsByCardId.get(resultCardId)
        : undefined
      const output = outputs.find((candidate) => candidate.id === outputId)
      if (!resultCardId || !previous || !output || output.resultCardId !== resultCardId) return false
      const chosenId = output.chosenVersionId ?? output.versions[output.versions.length - 1]?.id
      const chosen = output.versions.find((version) => version.id === chosenId)
      if (!chosen || chosen.id !== previous.versionId) return false
      const followUpFields = settledFollowUpSemantics(
        cache,
        resultCardId,
        chosen.followUpThread?.messages ?? EMPTY_FOLLOW_UP_MESSAGES,
      )
      if (
        chosen.text !== previous.text ||
        chosen.digestKey !== previous.digestKey ||
        chosen.transcript !== previous.transcript ||
        followUpFields !== previous.followUpFields
      ) return false
      cache.chosenResultSemanticsByCardId.set(resultCardId, {
        ...previous,
        outputId,
        followUpFields,
      })
    }
  }
  return true
}

export function useSourceChangeStatus(
  version: OutputVersion | undefined,
  ownerCardId?: string,
): SourceChangeStatus | null {
  const sourceContext = version?.sourceContext
  const dismissedSignature = version?.sourceChangeDismissedSignature
  const fromRunId = version?.fromRunId
  const projectionCache = useMemo(
    () => createSourceSemanticProjectionCache(),
    [sourceContext],
  )
  const semanticVersion = useMemo(() => {
    if (!sourceContext) return undefined
    return {
      sourceContext,
      sourceChangeDismissedSignature: dismissedSignature,
    } as OutputVersion
  }, [dismissedSignature, sourceContext])
  const sourceSemantics = useGraph(
    useShallow((state) =>
      sourceSemanticProjection(state, sourceContext, dismissedSignature, projectionCache),
    ),
  )
  return useMemo(() => {
    if (!semanticVersion?.sourceContext?.sources.length) return null
    const board = boardOf(useGraph.getState())
    const resolvedOwner = ownerCardId
      ?? (fromRunId ? board.runs.find((run) => run.id === fromRunId)?.askAiCardId : undefined)
    return deriveSourceChangeStatus(
      board,
      semanticVersion,
      resolvedOwner,
    )
  }, [fromRunId, ownerCardId, semanticVersion, sourceSemantics])
}

export function boardSnapshotNow(): SavedBoard {
  return boardOf(useGraph.getState())
}

export function useBoardSnapshot(): SavedBoard {
  return useGraph(useShallow(boardOf))
}

export type AskChainSummary = Readonly<{
  isChain: boolean
  willRunCount: number
}>

type AskChainSummaryState = Pick<
  ReturnType<typeof useGraph.getState>,
  | 'cards'
  | 'connections'
  | 'outputs'
  | 'runs'
  | 'compactionSummaries'
  | 'settings'
  | 'linkupKeyPresent'
  | 'graph'
  | 'lastBoardChange'
  | 'boardChangeSeq'
>

type AskFreshnessReason = 'never-ran' | 'source-changed' | 'fresh'

type OwnResultFreshnessSnapshot = {
  outputId: string | undefined
  versionId: string | undefined
  hasText: boolean
  provisional: boolean | undefined
  fromRunId: string | undefined
  sourceContext: OutputVersion['sourceContext'] | undefined
  dismissedSignature: OutputVersion['sourceChangeDismissedSignature'] | undefined
}

type SourceResultSemanticSnapshot = {
  outputId: string | undefined
  versionId: string | undefined
  text: string | undefined
  digestKey: string | undefined
  transcript: OutputVersion['transcript'] | undefined
  followUpMessages: readonly FollowUpMessage[]
  lastFollowUpMessage: FollowUpMessage | undefined
  settledFollowUpFields: readonly unknown[]
}

type AskNodeFreshnessState = {
  sourcesChanged: boolean
  reason: AskFreshnessReason
  resultCardId: string | undefined
  ownResult: OwnResultFreshnessSnapshot | undefined
  runId: string | undefined
  dependencyCardIds: Set<string>
  dependencyGroupIds: Set<string>
  sourceResultSnapshots: Map<string, SourceResultSemanticSnapshot>
}

type AskTopologyState = {
  askIds: string[]
  parentsByAskId: Map<string, readonly string[]>
  childrenByAskId: Map<string, string[]>
  resultCardIdByAskId: Map<string, string | undefined>
  topoOrder: string[]
  topoIndexByAskId: Map<string, number>
  cyclicAskIds: Set<string>
}

type BoardAskChainSummaryCache = {
  cards: readonly Card[] | undefined
  connections: SavedBoard['connections'] | undefined
  outputs: SavedBoard['outputs'] | undefined
  runs: readonly RunRecord[] | undefined
  paidResearchEnabled: boolean | undefined
  executionSettings?: AskChainSummaryState['settings']
  reviewPolicyKey: string | undefined
  changeSeq: number | undefined
  cardsById: Map<string, Card>
  outputsById: Map<string, Output>
  runsById: Map<string, RunRecord>
  topology: AskTopologyState | undefined
  freshnessByAskId: Map<string, AskNodeFreshnessState>
  asksByDependencyCardId: Map<string, Set<string>>
  asksByDependencyGroupId: Map<string, Set<string>>
  asksByOwnResultCardId: Map<string, Set<string>>
  asksBySourceResultCardId: Map<string, Set<string>>
  asksByDependencyRunId: Map<string, Set<string>>
  willRunAsUpstreamByAskId: Map<string, boolean>
  upstreamWillRunCountByAskId: Map<string, number>
  summariesByAskId: Map<string, AskChainSummary>
}

const EMPTY_ASK_IDS: readonly string[] = []

const STANDALONE_CHAIN_SUMMARY: AskChainSummary = Object.freeze({
  isChain: false,
  willRunCount: 1,
})

let askChainSummaryTopologyBuildCount = 0
let askChainSummaryFreshnessEvalCount = 0
let askChainSummaryDagStepCount = 0
let askChainSummaryCyclicEvalCount = 0

export function askChainSummaryTopologyBuildCountForTests(): number {
  return askChainSummaryTopologyBuildCount
}

export function askChainSummaryFreshnessEvalCountForTests(): number {
  return askChainSummaryFreshnessEvalCount
}

export function askChainSummaryDagStepCountForTests(): number {
  return askChainSummaryDagStepCount
}

export function resetAskChainSummaryPerfCountersForTests(): void {
  askChainSummaryTopologyBuildCount = 0
  askChainSummaryFreshnessEvalCount = 0
  askChainSummaryDagStepCount = 0
  askChainSummaryCyclicEvalCount = 0
}

function createBoardAskChainSummaryCache(): BoardAskChainSummaryCache {
  return {
    cards: undefined,
    connections: undefined,
    outputs: undefined,
    runs: undefined,
    paidResearchEnabled: undefined,
    reviewPolicyKey: undefined,
    changeSeq: undefined,
    cardsById: new Map(),
    outputsById: new Map(),
    runsById: new Map(),
    topology: undefined,
    freshnessByAskId: new Map(),
    asksByDependencyCardId: new Map(),
    asksByDependencyGroupId: new Map(),
    asksByOwnResultCardId: new Map(),
    asksBySourceResultCardId: new Map(),
    asksByDependencyRunId: new Map(),
    willRunAsUpstreamByAskId: new Map(),
    upstreamWillRunCountByAskId: new Map(),
    summariesByAskId: new Map(),
  }
}

let sharedAskChainSummaryCache = createBoardAskChainSummaryCache()

export function resetAskChainSummaryCacheForTests(): void {
  sharedAskChainSummaryCache = createBoardAskChainSummaryCache()
}

function isGeometryOnlyBoardChange(change: BoardChange): boolean {
  if (change.connections || change.outputs || change.runs) return false
  const cardChange = change.cards
  if (!cardChange) return false
  if (cardChange.added?.length || cardChange.removed?.length) return false
  if (!change.cardAspects?.length) return false
  return change.cardAspects.every((aspect) => STRUCTURAL_SOURCE_NEUTRAL_ASPECTS.has(aspect))
}

function isGeometryOnlyCardReplacement(prev: Card, next: Card): boolean {
  return (
    prev.kind === next.kind &&
    prev.title === next.title &&
    prev.blocks === next.blocks &&
    prev.assets === next.assets &&
    prev.model === next.model &&
    prev.agentic === next.agentic &&
    prev.meta === next.meta &&
    prev.modV2 === next.modV2 &&
    prev.conversationStyle === next.conversationStyle &&
    prev.conversationTurns === next.conversationTurns &&
    prev.compressionPrompt === next.compressionPrompt &&
    prev.groupId === next.groupId
  )
}

function paidResearchSettingsOf(state: Pick<AskChainSummaryState, 'settings' | 'linkupKeyPresent'>): PaidResearchSettings {
  return {
    provider: state.settings.provider,
    linkupKey: state.settings.linkupKey,
    linkupKeyPresent: state.linkupKeyPresent,
  }
}

function isPaidResearchEnabled(settings: PaidResearchSettings): boolean {
  return Boolean(settings.linkupKeyPresent) || Boolean(settings.linkupKey?.trim())
}

function addReverseDep(index: Map<string, Set<string>>, key: string, askId: string): void {
  let bucket = index.get(key)
  if (!bucket) {
    bucket = new Set()
    index.set(key, bucket)
  }
  bucket.add(askId)
}

function removeReverseDep(index: Map<string, Set<string>>, key: string, askId: string): void {
  const bucket = index.get(key)
  if (!bucket) return
  bucket.delete(askId)
  if (bucket.size === 0) index.delete(key)
}

function ownResultSnapshotFor(
  graph: BoardGraphIndex,
  resultCardId: string,
): OwnResultFreshnessSnapshot {
  const output = graph.outputForResultCard(resultCardId)
  const chosen = graph.chosenVersionForResultCard(resultCardId)
  return {
    outputId: output?.id,
    versionId: chosen?.id,
    hasText: Boolean(chosen?.text.trim()),
    provisional: chosen?.provisional,
    fromRunId: chosen?.fromRunId,
    sourceContext: chosen?.sourceContext,
    dismissedSignature: chosen?.sourceChangeDismissedSignature,
  }
}

function sameOwnResultSnapshot(
  prev: OwnResultFreshnessSnapshot | undefined,
  next: OwnResultFreshnessSnapshot,
): boolean {
  return (
    prev !== undefined &&
    prev.outputId === next.outputId &&
    prev.versionId === next.versionId &&
    prev.hasText === next.hasText &&
    prev.provisional === next.provisional &&
    prev.fromRunId === next.fromRunId &&
    prev.sourceContext === next.sourceContext &&
    prev.dismissedSignature === next.dismissedSignature
  )
}

function settledFollowUpFieldsFrom(messages: readonly FollowUpMessage[]): readonly unknown[] {
  if (!messages.length) return EMPTY_SOURCE_SEMANTICS
  const fields: unknown[] = []
  for (const message of messages) {
    if (!isSettledFollowUpSource(message)) continue
    fields.push(message.role, message.text)
  }
  return fields.length ? fields : EMPTY_SOURCE_SEMANTICS
}

function sourceResultSnapshotFor(
  graph: BoardGraphIndex,
  resultCardId: string,
  previous?: SourceResultSemanticSnapshot,
): SourceResultSemanticSnapshot {
  const output = graph.outputForResultCard(resultCardId)
  const chosen = graph.chosenVersionForResultCard(resultCardId)
  if (!chosen) {
    return {
      outputId: output?.id,
      versionId: undefined,
      text: undefined,
      digestKey: undefined,
      transcript: undefined,
      followUpMessages: EMPTY_FOLLOW_UP_MESSAGES,
      lastFollowUpMessage: undefined,
      settledFollowUpFields: EMPTY_SOURCE_SEMANTICS,
    }
  }
  const messages = chosen.followUpThread?.messages ?? EMPTY_FOLLOW_UP_MESSAGES
  const lastMessage = messages[messages.length - 1]
  let settledFields: readonly unknown[]
  if (previous && previous.followUpMessages === messages) {
    settledFields = previous.settledFollowUpFields
  } else if (
    previous &&
    previous.followUpMessages.length === messages.length &&
    previous.lastFollowUpMessage?.id === lastMessage?.id &&
    previous.lastFollowUpMessage !== lastMessage &&
    previous.lastFollowUpMessage !== undefined &&
    lastMessage !== undefined &&
    !isSettledFollowUpSource(previous.lastFollowUpMessage) &&
    !isSettledFollowUpSource(lastMessage)
  ) {
    settledFields = previous.settledFollowUpFields
  } else {
    const nextFields = settledFollowUpFieldsFrom(messages)
    settledFields =
      previous && shallowProjectionEqual(previous.settledFollowUpFields, nextFields)
        ? previous.settledFollowUpFields
        : nextFields
  }
  return {
    outputId: output?.id,
    versionId: chosen.id,
    text: chosen.text,
    digestKey: chosen.digestKey,
    transcript: chosen.transcript,
    followUpMessages: messages,
    lastFollowUpMessage: lastMessage,
    settledFollowUpFields: settledFields,
  }
}

function sameSourceResultSnapshot(
  prev: SourceResultSemanticSnapshot | undefined,
  next: SourceResultSemanticSnapshot,
): boolean {
  return (
    prev !== undefined &&
    prev.outputId === next.outputId &&
    prev.versionId === next.versionId &&
    prev.text === next.text &&
    prev.digestKey === next.digestKey &&
    prev.transcript === next.transcript &&
    prev.settledFollowUpFields === next.settledFollowUpFields
  )
}

function buildAskTopology(board: SavedBoard, graph: BoardGraphIndex): AskTopologyState {
  askChainSummaryTopologyBuildCount += 1
  const askCards = graph.cardsByKind('askAi')
  const askIds: string[] = []
  const parentsByAskId = new Map<string, readonly string[]>()
  const childrenByAskId = new Map<string, string[]>()
  const resultCardIdByAskId = new Map<string, string | undefined>()

  for (const ask of askCards) {
    askIds.push(ask.id)
    childrenByAskId.set(ask.id, [])
    resultCardIdByAskId.set(ask.id, graph.resultCardFor(ask.id)?.id)
  }

  for (const ask of askCards) {
    if (graph.incomingConnections(ask.id).length === 0) {
      parentsByAskId.set(ask.id, EMPTY_ASK_IDS)
      continue
    }
    const selection = gatherContext(board, ask.id, CONNECTED_THOUGHT_POLICY, graph)
    const parents: string[] = []
    for (const entry of selection.entries) {
      if (entry.relation === 'constrains') continue
      const entryCard = graph.cardById(entry.cardId)
      if (entryCard?.kind === 'askAi') {
        if (!parents.includes(entryCard.id)) parents.push(entryCard.id)
        continue
      }
      if (entryCard?.kind !== 'result') continue
      const producer = graph.producingAskFor(entry.cardId)
      if (!producer || parents.includes(producer.id)) continue
      parents.push(producer.id)
    }
    parentsByAskId.set(ask.id, parents.length ? parents : EMPTY_ASK_IDS)
    for (const parentId of parents) {
      const children = childrenByAskId.get(parentId)
      if (children) children.push(ask.id)
    }
  }

  const inDegree = new Map<string, number>()
  const queue: string[] = []
  for (const askId of askIds) {
    const degree = parentsByAskId.get(askId)?.length ?? 0
    inDegree.set(askId, degree)
    if (degree === 0) queue.push(askId)
  }

  const topoOrder: string[] = []
  const topoIndexByAskId = new Map<string, number>()
  for (let head = 0; head < queue.length; head += 1) {
    const askId = queue[head]!
    topoIndexByAskId.set(askId, topoOrder.length)
    topoOrder.push(askId)
    for (const childId of childrenByAskId.get(askId) ?? EMPTY_ASK_IDS) {
      const nextDegree = (inDegree.get(childId) ?? 0) - 1
      inDegree.set(childId, nextDegree)
      if (nextDegree === 0) queue.push(childId)
    }
  }

  const cyclicAskIds = new Set<string>()
  if (topoOrder.length < askIds.length) {
    for (const askId of askIds) {
      if (!topoIndexByAskId.has(askId)) cyclicAskIds.add(askId)
    }
  }

  return {
    askIds,
    parentsByAskId,
    childrenByAskId,
    resultCardIdByAskId,
    topoOrder,
    topoIndexByAskId,
    cyclicAskIds,
  }
}

function unregisterAskFreshness(cache: BoardAskChainSummaryCache, askId: string): void {
  const prev = cache.freshnessByAskId.get(askId)
  if (!prev) return
  for (const cardId of prev.dependencyCardIds) {
    removeReverseDep(cache.asksByDependencyCardId, cardId, askId)
  }
  for (const groupId of prev.dependencyGroupIds) {
    removeReverseDep(cache.asksByDependencyGroupId, groupId, askId)
  }
  if (prev.resultCardId) {
    removeReverseDep(cache.asksByOwnResultCardId, prev.resultCardId, askId)
  }
  for (const sourceResultId of prev.sourceResultSnapshots.keys()) {
    removeReverseDep(cache.asksBySourceResultCardId, sourceResultId, askId)
  }
  if (prev.runId) {
    removeReverseDep(cache.asksByDependencyRunId, prev.runId, askId)
  }
  cache.freshnessByAskId.delete(askId)
}

function evaluateAndRegisterAskFreshness(
  cache: BoardAskChainSummaryCache,
  board: SavedBoard,
  graph: BoardGraphIndex,
  askId: string,
): AskNodeFreshnessState {
  unregisterAskFreshness(cache, askId)
  askChainSummaryFreshnessEvalCount += 1

  const freshness = askStepFreshness(board, askId, graph)
  const resultCardId = cache.topology?.resultCardIdByAskId.get(askId)
  const dependencyCardIds = new Set<string>([askId])
  const dependencyGroupIds = new Set<string>()
  const sourceResultSnapshots = new Map<string, SourceResultSemanticSnapshot>()
  let ownResult: OwnResultFreshnessSnapshot | undefined
  let runId: string | undefined

  const askCard = graph.cardById(askId)
  const inlineState = askCard?.kind === 'askAi' ? readAskV3State(askCard.meta) : undefined
  const inline = inlineState && chosenInlineAnswer(inlineState)
  const inlineSourceContext = inline?.sourceContext
  const sourcesChanged = freshness.reason === 'source-changed' || Boolean(
    inline && inlineSourceContext && inlineState?.mode !== 'answer'
    && sourceChangeStatus(board, { ...inline, fromRunId: '' }, { ownerCardId: askId }),
  )
  for (const source of inlineSourceContext?.sources ?? []) {
    dependencyCardIds.add(source.cardId)
    const sourceCard = graph.cardById(source.cardId)
    if (!sourceCard) continue
    if (sourceCard.kind === 'result') {
      sourceResultSnapshots.set(sourceCard.id, sourceResultSnapshotFor(graph, sourceCard.id))
      addReverseDep(cache.asksBySourceResultCardId, sourceCard.id, askId)
    } else if (sourceCard.kind === 'group') {
      dependencyGroupIds.add(sourceCard.id)
      if (source.groupMode === 'compress') {
        sourceResultSnapshots.set(sourceCard.id, sourceResultSnapshotFor(graph, sourceCard.id))
        addReverseDep(cache.asksBySourceResultCardId, sourceCard.id, askId)
      }
      for (const member of graph.membersOf(sourceCard.id)) {
        dependencyCardIds.add(member.id)
        if (member.kind === 'result') {
          sourceResultSnapshots.set(member.id, sourceResultSnapshotFor(graph, member.id))
          addReverseDep(cache.asksBySourceResultCardId, member.id, askId)
        }
      }
    }
  }

  if (resultCardId) {
    ownResult = ownResultSnapshotFor(graph, resultCardId)
    addReverseDep(cache.asksByOwnResultCardId, resultCardId, askId)
    if (ownResult.versionId && !ownResult.provisional) {
      runId = ownResult.fromRunId
      if (runId) addReverseDep(cache.asksByDependencyRunId, runId, askId)
      for (const source of ownResult.sourceContext?.sources ?? []) {
        dependencyCardIds.add(source.cardId)
        const sourceCard = graph.cardById(source.cardId)
        if (!sourceCard) continue
        if (sourceCard.kind === 'result') {
          sourceResultSnapshots.set(sourceCard.id, sourceResultSnapshotFor(graph, sourceCard.id))
          addReverseDep(cache.asksBySourceResultCardId, sourceCard.id, askId)
        } else if (sourceCard.kind === 'group') {
          dependencyGroupIds.add(sourceCard.id)
          if (source.groupMode === 'compress') {
            sourceResultSnapshots.set(sourceCard.id, sourceResultSnapshotFor(graph, sourceCard.id))
            addReverseDep(cache.asksBySourceResultCardId, sourceCard.id, askId)
          }
          for (const member of graph.membersOf(sourceCard.id)) {
            dependencyCardIds.add(member.id)
            if (member.kind === 'result') {
              sourceResultSnapshots.set(member.id, sourceResultSnapshotFor(graph, member.id))
              addReverseDep(cache.asksBySourceResultCardId, member.id, askId)
            }
          }
        }
      }
    }
  }

  for (const cardId of dependencyCardIds) {
    addReverseDep(cache.asksByDependencyCardId, cardId, askId)
  }
  for (const groupId of dependencyGroupIds) {
    addReverseDep(cache.asksByDependencyGroupId, groupId, askId)
  }

  const next: AskNodeFreshnessState = {
    reason: freshness.reason,
    sourcesChanged,
    resultCardId,
    ownResult,
    runId,
    dependencyCardIds,
    dependencyGroupIds,
    sourceResultSnapshots,
  }
  cache.freshnessByAskId.set(askId, next)
  return next
}

function canonicalSummary(
  previous: AskChainSummary | undefined,
  isChain: boolean,
  nextWillRunCount: number,
): AskChainSummary {
  if (!isChain && nextWillRunCount === 1) return STANDALONE_CHAIN_SUMMARY
  if (previous && previous.isChain === isChain && previous.willRunCount === nextWillRunCount) {
    return previous
  }
  return Object.freeze({ isChain, willRunCount: nextWillRunCount })
}

function computeWillRunAsUpstream(
  cache: BoardAskChainSummaryCache,
  graph: BoardGraphIndex,
  askId: string,
  paidResearch: PaidResearchSettings,
  paidResearchEnabled: boolean,
): boolean {
  const topology = cache.topology!
  const freshness = cache.freshnessByAskId.get(askId)
  const parents = topology.parentsByAskId.get(askId) ?? EMPTY_ASK_IDS
  let reason: ChainStepReason = freshness?.reason ?? 'never-ran'
  if (reason === 'fresh' && parents.some((parentId) => cache.willRunAsUpstreamByAskId.get(parentId))) {
    reason = 'upstream-ran'
  }
  if (
    paidResearchEnabled &&
    (reason === 'source-changed' || reason === 'upstream-ran') &&
    cardUsesPaidResearch(graph.cardById(askId), paidResearch)
  ) {
    reason = 'research-reused'
  }
  return reason !== 'fresh' && reason !== 'research-reused'
}

function computeUpstreamWillRunCount(
  cache: BoardAskChainSummaryCache,
  askId: string,
): number {
  const topology = cache.topology!
  const parents = topology.parentsByAskId.get(askId) ?? EMPTY_ASK_IDS
  if (parents.length === 0) return 0
  if (parents.length === 1) {
    const parentId = parents[0]!
    return (
      (cache.upstreamWillRunCountByAskId.get(parentId) ?? 0) +
      (cache.willRunAsUpstreamByAskId.get(parentId) ? 1 : 0)
    )
  }
  let count = 0
  const seen = new Set<string>()
  const stack = [...parents]
  while (stack.length > 0) {
    const ancestorId = stack.pop()!
    if (seen.has(ancestorId)) continue
    seen.add(ancestorId)
    if (cache.willRunAsUpstreamByAskId.get(ancestorId)) count += 1
    for (const parentId of topology.parentsByAskId.get(ancestorId) ?? EMPTY_ASK_IDS) {
      if (!seen.has(parentId)) stack.push(parentId)
    }
  }
  return count
}

function updateAcyclicNode(
  cache: BoardAskChainSummaryCache,
  graph: BoardGraphIndex,
  askId: string,
  paidResearch: PaidResearchSettings,
  paidResearchEnabled: boolean,
): void {
  askChainSummaryDagStepCount += 1
  const topology = cache.topology!
  const parents = topology.parentsByAskId.get(askId) ?? EMPTY_ASK_IDS
  const upstreamCount = computeUpstreamWillRunCount(cache, askId)
  cache.upstreamWillRunCountByAskId.set(askId, upstreamCount)
  cache.summariesByAskId.set(
    askId,
    canonicalSummary(cache.summariesByAskId.get(askId), parents.length > 0, 1 + upstreamCount),
  )
  if ((topology.childrenByAskId.get(askId)?.length ?? 0) > 0) {
    cache.willRunAsUpstreamByAskId.set(
      askId,
      computeWillRunAsUpstream(cache, graph, askId, paidResearch, paidResearchEnabled),
    )
  }
}

function updateCyclicAsks(
  cache: BoardAskChainSummaryCache,
  board: SavedBoard,
  graph: BoardGraphIndex,
  paidResearch: PaidResearchSettings,
): void {
  const topology = cache.topology!
  for (const askId of topology.cyclicAskIds) {
    askChainSummaryCyclicEvalCount += 1
    const statuses = chainRunPreview(board, askId, paidResearch, graph)
    cache.summariesByAskId.set(
      askId,
      canonicalSummary(cache.summariesByAskId.get(askId), statuses.length > 1, willRunCount(statuses)),
    )
  }
}

function rebuildSnapshotsById(cache: BoardAskChainSummaryCache, state: AskChainSummaryState): void {
  cache.cardsById.clear()
  for (const card of state.cards) cache.cardsById.set(card.id, card)
  cache.outputsById.clear()
  for (const output of state.outputs) cache.outputsById.set(output.id, output)
  cache.runsById.clear()
  for (const run of state.runs) cache.runsById.set(run.id, run)
}

function commitObservedState(
  cache: BoardAskChainSummaryCache,
  state: AskChainSummaryState,
  paidResearchEnabled: boolean,
  reviewPolicyKey: string,
): void {
  cache.cards = state.cards
  cache.connections = state.connections
  cache.outputs = state.outputs
  cache.runs = state.runs
  cache.paidResearchEnabled = paidResearchEnabled
  cache.executionSettings = state.settings
  cache.reviewPolicyKey = reviewPolicyKey
  cache.changeSeq = state.lastBoardChange?.seq ?? state.boardChangeSeq
}

function fullRebuildAskChainSummaries(
  cache: BoardAskChainSummaryCache,
  state: AskChainSummaryState,
  paidResearch: PaidResearchSettings,
  paidResearchEnabled: boolean,
  reviewPolicyKey: string,
): void {
  const board = boardOf(state)
  const graph = state.graph()
  const previousSummaries = new Map(cache.summariesByAskId)

  cache.freshnessByAskId.clear()
  cache.asksByDependencyCardId.clear()
  cache.asksByDependencyGroupId.clear()
  cache.asksByOwnResultCardId.clear()
  cache.asksBySourceResultCardId.clear()
  cache.asksByDependencyRunId.clear()
  cache.willRunAsUpstreamByAskId.clear()
  cache.upstreamWillRunCountByAskId.clear()
  cache.summariesByAskId.clear()

  const topology = buildAskTopology(board, graph)
  cache.topology = topology

  for (const askId of topology.askIds) {
    const prev = previousSummaries.get(askId)
    if (prev) cache.summariesByAskId.set(askId, prev)
  }

  for (const askId of topology.topoOrder) {
    if ((topology.childrenByAskId.get(askId)?.length ?? 0) > 0) {
      evaluateAndRegisterAskFreshness(cache, board, graph, askId)
    }
    updateAcyclicNode(cache, graph, askId, paidResearch, paidResearchEnabled)
  }

  if (topology.cyclicAskIds.size > 0) {
    updateCyclicAsks(cache, board, graph, paidResearch)
  }

  rebuildSnapshotsById(cache, state)
  commitObservedState(cache, state, paidResearchEnabled, reviewPolicyKey)
}

function hasCardTopologyChange(cache: BoardAskChainSummaryCache, nextCards: readonly Card[]): boolean {
  if (nextCards.length !== cache.cardsById.size) return true
  for (const card of nextCards) {
    const prev = cache.cardsById.get(card.id)
    if (!prev || prev.kind !== card.kind) return true
  }
  return false
}

function syncAskChainSummaryCache(
  cache: BoardAskChainSummaryCache,
  state: AskChainSummaryState,
): void {
  const paidResearch = paidResearchSettingsOf(state)
  const paidResearchEnabled = isPaidResearchEnabled(paidResearch)
  const reviewPolicy = currentProfileReviewPolicy()
  const reviewPolicyKey = reviewPolicy.kind === 'review' ? `review:${reviewPolicy.model}` : 'ordinary'
  const executionSettingsChanged = cache.executionSettings?.provider !== state.settings.provider
    || cache.executionSettings?.model !== state.settings.model
    || cache.executionSettings?.providerModels !== state.settings.providerModels

  if (
    cache.topology &&
    !executionSettingsChanged &&
    cache.cards === state.cards &&
    cache.connections === state.connections &&
    cache.outputs === state.outputs &&
    cache.runs === state.runs &&
    cache.paidResearchEnabled === paidResearchEnabled &&
    cache.reviewPolicyKey === reviewPolicyKey
  ) {
    return
  }

  const lastChange = state.lastBoardChange
  const isSequential =
    Boolean(cache.topology) &&
    Boolean(lastChange) &&
    cache.changeSeq !== undefined &&
    lastChange!.seq === cache.changeSeq + 1

  if (
    isSequential &&
    !executionSettingsChanged &&
    cache.paidResearchEnabled === paidResearchEnabled &&
    cache.reviewPolicyKey === reviewPolicyKey &&
    isGeometryOnlyBoardChange(lastChange!.change)
  ) {
    const graph = state.graph()
    for (const cardId of lastChange!.change.cards?.updated ?? EMPTY_ASK_IDS) {
      const nextCard = graph.cardById(cardId)
      if (nextCard) cache.cardsById.set(cardId, nextCard)
    }
    commitObservedState(cache, state, paidResearchEnabled, reviewPolicyKey)
    return
  }

  const needsTopologyRebuild =
    !cache.topology ||
    cache.connections !== state.connections ||
    (isSequential
      ? Boolean(lastChange!.change.cards?.added?.length || lastChange!.change.cards?.removed?.length)
      : cache.cards !== state.cards && hasCardTopologyChange(cache, state.cards))

  if (needsTopologyRebuild) {
    fullRebuildAskChainSummaries(cache, state, paidResearch, paidResearchEnabled, reviewPolicyKey)
    return
  }

  const topology = cache.topology!
  const graph = state.graph()
  const board = boardOf(state)
  const dirtyFreshnessAskIds = new Set<string>()
  let needFullCascade = cache.paidResearchEnabled !== paidResearchEnabled || executionSettingsChanged
  let dirtyCyclic = topology.cyclicAskIds.size > 0 && needFullCascade

  if (cache.reviewPolicyKey !== reviewPolicyKey || executionSettingsChanged) {
    for (const askId of cache.freshnessByAskId.keys()) dirtyFreshnessAskIds.add(askId)
    if (topology.cyclicAskIds.size > 0) dirtyCyclic = true
  }

  if (cache.cards !== state.cards) {
    if (isSequential) {
      const cardChange = lastChange!.change.cards
      const aspects = lastChange!.change.cardAspects ?? []
      const geometryOnly =
        aspects.length > 0 && aspects.every((aspect) => STRUCTURAL_SOURCE_NEUTRAL_ASPECTS.has(aspect))
      const groupingOrOrder =
        !geometryOnly && (aspects.length === 0 || aspects.includes('grouping') || aspects.includes('order'))

      if (groupingOrOrder) {
        for (const askIds of cache.asksByDependencyGroupId.values()) {
          for (const askId of askIds) dirtyFreshnessAskIds.add(askId)
        }
        if (topology.cyclicAskIds.size > 0) dirtyCyclic = true
      }

      for (const cardId of cardChange?.updated ?? EMPTY_ASK_IDS) {
        const nextCard = graph.cardById(cardId)
        if (nextCard) cache.cardsById.set(cardId, nextCard)
        if (geometryOnly) continue
        const dependents = cache.asksByDependencyCardId.get(cardId)
        if (dependents) {
          for (const askId of dependents) dirtyFreshnessAskIds.add(askId)
        }
        if (topology.cyclicAskIds.size > 0) dirtyCyclic = true
      }
    } else {
      let groupingOrOrderChanged = false
      const prevCards = cache.cards ?? []
      for (let index = 0; index < state.cards.length; index += 1) {
        const nextCard = state.cards[index]!
        const prevCard = cache.cardsById.get(nextCard.id)
        if (prevCards[index]?.id !== nextCard.id) groupingOrOrderChanged = true
        if (!prevCard || prevCard === nextCard) continue
        cache.cardsById.set(nextCard.id, nextCard)
        if (prevCard.groupId !== nextCard.groupId) groupingOrOrderChanged = true
        if (isGeometryOnlyCardReplacement(prevCard, nextCard)) continue
        const dependents = cache.asksByDependencyCardId.get(nextCard.id)
        if (dependents) {
          for (const askId of dependents) dirtyFreshnessAskIds.add(askId)
        }
        if (topology.cyclicAskIds.size > 0) dirtyCyclic = true
      }
      if (groupingOrOrderChanged) {
        for (const askIds of cache.asksByDependencyGroupId.values()) {
          for (const askId of askIds) dirtyFreshnessAskIds.add(askId)
        }
        if (topology.cyclicAskIds.size > 0) dirtyCyclic = true
      }
    }
  }

  if (cache.outputs !== state.outputs) {
    const touchedOutputIds = new Set<string>()
    if (isSequential) {
      const outputChange = lastChange!.change.outputs
      for (const id of outputChange?.added ?? EMPTY_ASK_IDS) touchedOutputIds.add(id)
      for (const id of outputChange?.updated ?? EMPTY_ASK_IDS) touchedOutputIds.add(id)
      for (const id of outputChange?.removed ?? EMPTY_ASK_IDS) touchedOutputIds.add(id)
    } else {
      const nextIds = new Set<string>()
      for (const output of state.outputs) {
        nextIds.add(output.id)
        if (cache.outputsById.get(output.id) !== output) touchedOutputIds.add(output.id)
      }
      for (const id of cache.outputsById.keys()) {
        if (!nextIds.has(id)) touchedOutputIds.add(id)
      }
    }

    const touchedResultCardIds = new Set<string>()
    for (const outputId of touchedOutputIds) {
      const prevOutput = cache.outputsById.get(outputId)
      const nextOutput = graph.outputById(outputId)
      if (prevOutput) touchedResultCardIds.add(prevOutput.resultCardId)
      if (nextOutput) {
        touchedResultCardIds.add(nextOutput.resultCardId)
        cache.outputsById.set(outputId, nextOutput)
      } else {
        cache.outputsById.delete(outputId)
      }
    }

    for (const resultCardId of touchedResultCardIds) {
      const ownDependents = cache.asksByOwnResultCardId.get(resultCardId)
      if (ownDependents?.size) {
        const nextOwn = ownResultSnapshotFor(graph, resultCardId)
        for (const askId of ownDependents) {
          const prevOwn = cache.freshnessByAskId.get(askId)?.ownResult
          if (!sameOwnResultSnapshot(prevOwn, nextOwn)) {
            dirtyFreshnessAskIds.add(askId)
          }
        }
      }

      const sourceDependents = cache.asksBySourceResultCardId.get(resultCardId)
      if (sourceDependents?.size) {
        for (const askId of sourceDependents) {
          const prevState = cache.freshnessByAskId.get(askId)
          const prevSource = prevState?.sourceResultSnapshots.get(resultCardId)
          const nextSource = sourceResultSnapshotFor(graph, resultCardId, prevSource)
          if (!sameSourceResultSnapshot(prevSource, nextSource)) {
            dirtyFreshnessAskIds.add(askId)
          } else if (prevState) {
            prevState.sourceResultSnapshots.set(resultCardId, nextSource)
          }
        }
      }

      if (topology.cyclicAskIds.size > 0) dirtyCyclic = true
    }
  }

  if (cache.runs !== state.runs) {
    const touchedRunIds = new Set<string>()
    if (isSequential) {
      const runChange = lastChange!.change.runs
      for (const id of runChange?.added ?? EMPTY_ASK_IDS) touchedRunIds.add(id)
      for (const id of runChange?.updated ?? EMPTY_ASK_IDS) touchedRunIds.add(id)
      for (const id of runChange?.removed ?? EMPTY_ASK_IDS) touchedRunIds.add(id)
    } else {
      const nextIds = new Set<string>()
      for (const run of state.runs) {
        nextIds.add(run.id)
        if (cache.runsById.get(run.id) !== run) touchedRunIds.add(run.id)
      }
      for (const id of cache.runsById.keys()) {
        if (!nextIds.has(id)) touchedRunIds.add(id)
      }
    }

    for (const runId of touchedRunIds) {
      const prevRun = cache.runsById.get(runId)
      const nextRun = graph.runById(runId)
      if (nextRun) cache.runsById.set(runId, nextRun)
      else cache.runsById.delete(runId)

      if (prevRun?.model !== nextRun?.model || prevRun?.status !== nextRun?.status) {
        const dependents = cache.asksByDependencyRunId.get(runId)
        if (dependents) {
          for (const askId of dependents) dirtyFreshnessAskIds.add(askId)
        }
        if (topology.cyclicAskIds.size > 0) dirtyCyclic = true
      }
    }
  }

  if (dirtyFreshnessAskIds.size > 0) {
    for (const askId of dirtyFreshnessAskIds) {
      if (!topology.topoIndexByAskId.has(askId)) continue
      if ((topology.childrenByAskId.get(askId)?.length ?? 0) === 0) continue
      evaluateAndRegisterAskFreshness(cache, board, graph, askId)
    }
  }

  if (needFullCascade) {
    for (const askId of topology.topoOrder) {
      updateAcyclicNode(cache, graph, askId, paidResearch, paidResearchEnabled)
    }
  } else if (dirtyFreshnessAskIds.size > 0) {
    const sortedDirty = [...dirtyFreshnessAskIds]
      .filter((askId) => topology.topoIndexByAskId.has(askId) && (topology.childrenByAskId.get(askId)?.length ?? 0) > 0)
      .sort((a, b) => (topology.topoIndexByAskId.get(a) ?? 0) - (topology.topoIndexByAskId.get(b) ?? 0))

    const dirtyDownstream = new Set<string>()
    for (const askId of sortedDirty) {
      if (dirtyDownstream.has(askId)) continue
      const prevWillRun = cache.willRunAsUpstreamByAskId.get(askId)
      const nextWillRun = computeWillRunAsUpstream(cache, graph, askId, paidResearch, paidResearchEnabled)
      if (prevWillRun === nextWillRun) continue
      cache.willRunAsUpstreamByAskId.set(askId, nextWillRun)
      const queue = [...(topology.childrenByAskId.get(askId) ?? EMPTY_ASK_IDS)]
      for (let head = 0; head < queue.length; head += 1) {
        const childId = queue[head]!
        if (dirtyDownstream.has(childId)) continue
        dirtyDownstream.add(childId)
        for (const grandChildId of topology.childrenByAskId.get(childId) ?? EMPTY_ASK_IDS) {
          if (!dirtyDownstream.has(grandChildId)) queue.push(grandChildId)
        }
      }
    }

    if (dirtyDownstream.size > 0) {
      const orderedDownstream = [...dirtyDownstream].sort(
        (a, b) => (topology.topoIndexByAskId.get(a) ?? 0) - (topology.topoIndexByAskId.get(b) ?? 0),
      )
      for (const askId of orderedDownstream) {
        updateAcyclicNode(cache, graph, askId, paidResearch, paidResearchEnabled)
      }
    }
  }

  if (dirtyCyclic && topology.cyclicAskIds.size > 0) {
    updateCyclicAsks(cache, board, graph, paidResearch)
  }

  commitObservedState(cache, state, paidResearchEnabled, reviewPolicyKey)
}

export function selectAskChainSummary(
  state: AskChainSummaryState,
  askAiCardId: string,
): AskChainSummary {
  syncAskChainSummaryCache(sharedAskChainSummaryCache, state)
  return sharedAskChainSummaryCache.summariesByAskId.get(askAiCardId) ?? STANDALONE_CHAIN_SUMMARY
}

export function useAskChainSummary(askAiCardId: string): AskChainSummary {
  return useGraph((state) => selectAskChainSummary(state, askAiCardId))
}

export function useAskSourcesChanged(askId: string): boolean {
  return useGraph((state) => {
    syncAskChainSummaryCache(sharedAskChainSummaryCache, state)
    return sharedAskChainSummaryCache.freshnessByAskId.get(askId)?.sourcesChanged ?? false
  })
}
