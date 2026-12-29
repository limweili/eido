import { COMPACTION_TARGET_CHARS, planContextBudget, type BudgetEntryInput } from '../graph/contextBudget'
import { contractFor } from '../graph/contextContracts'
import { CONNECTED_THOUGHT_POLICY, gatherContext, strongChainCardIds, type ContextPolicy } from '../graph/contextQuery'
import { cardById, cardLabel, cardText, isCutOffVersion, membersOf } from '../graph/graphHelpers'
import type {
  AppliedMod,
  Card,
  CardAsset,
  CompactionMode,
  ConnectionGroupMode,
  OutputVersion,
  RunContextBudget,
  SavedBoard,
} from '../graph/types'
import { isV2ModCard } from '../mods/card'
import { readModContext, sentSentences, type ModContext } from '../mods/prompt'
import { snapshotModValues } from '../mods/snapshot'
import { estimateTokens } from '../shared/tokenEstimate'
import { chatHistoryLabel } from '../shared/words'
import { roomParticipants } from './askMode'
import { debateSharedBoard } from './roomPrivacy'
import { askInlineOutputText, askOutputMessageCount, resolvedLegacyResultOutput } from './askOutput'
import { followUpDiscussionSection } from './followUpThread'
import { leftOutConnectionsLine, leftOutLine, sendableAssets, withLeftOut } from './leftOut'
import {
  chosenDigestVersion, groupContentMembers, groupMemberCompressionText, groupModeToSend, groupRelationshipText, imagesNotInSummaryLine,
} from './groupDigestFreshness'
import { renderCard, renderCardsBlock } from './cardBlock'
import { renderModBlockEntry, renderModsBlock } from './modBlock'
import { modScope, singleLineName } from './modScope'

export type CompiledInstruction = {
  text: string
  assets: CompiledAsset[]
  usedCardIds: string[]
  usedConnectionIds: string[]
  modIds: string[]
  appliedMods: AppliedMod[]
  sections: {
    mods: ModContext[]
    buildOn: ContextEntry[]
    influences: ContextEntry[]
    alreadyExplored: ContextEntry[]
    leftOut?: string
    omitted?: string[]
    task: string
  }
  preview: {
    context: ContextPreviewContextEntry[]
    mods: ContextPreviewModEntry[]
  }
  isEmpty: boolean
  budget?: RunContextBudget
  compactionInputs?: Record<string, string>
}

export type CompileBudgetOptions = {
  budgetTokens: number
  mode: CompactionMode
  summaries: Map<string, string>
}

export type CompiledAsset = CardAsset & {
  cardId: string
  cardLabel: string
  connectionId?: string
}

type Gathered = {
  card: Card
  strength: 'strong' | 'weak'
  connectionId: string
  connectionLabel: string
  relation: ContextPreviewRelation
  hop: number
  groupMode?: ConnectionGroupMode
  reason?: string
  orderIndex: number
}

export type ContextPreviewRelation = 'direct' | 'light' | 'avoid'
export type ContextPreviewBudgetStatus = 'full' | 'compacted' | 'will-compact' | 'dropped'

export type ContextEntry = {
  cardId: string
  label: string
  text: string
  assets: CardAsset[]
  leftOut?: string
  note?: string
  connectionId?: string
  connectionLabel?: string
  relation?: ContextPreviewRelation
  hop?: number
  groupMode?: ConnectionGroupMode
  reason?: string
  memberLabels?: string[]
  strength?: 'strong' | 'weak'
  orderIndex?: number
  compacted?: boolean
  budgetStatus?: ContextPreviewBudgetStatus
}

export type ContextPreviewContextEntry = ContextEntry & {
  connectionId: string
  connectionLabel: string
  relation: ContextPreviewRelation
  hop: number
  budgetStatus: ContextPreviewBudgetStatus
}

type ContextPreviewModEntryCommon = {
  cardId: string
  label: string
  connectionId: string
  connectionLabel: string
  hop: number
  appliedInstructions: string[]
}

export type ContextPreviewModEntry = ContextPreviewModEntryCommon & {
  modVersion: 2
  context: ModContext
  markdown: string
}

type ModInput = {
  card: Card
  connectionId: string
  connectionLabel: string
  hop: number
}

type ModApplication = {
  input: ModInput
  appliedMod: AppliedMod
  context: ModContext
}

export const INCOMPLETE_TEXT_NOTE = '(The text of this card is incomplete: the AI stopped before it finished.)'

function chosenVersion(board: SavedBoard, resultCardId: string): OutputVersion | undefined {
  const output = board.outputs.find((o) => o.resultCardId === resultCardId)
  if (!output) return undefined
  const chosenId = output.chosenVersionId ?? output.versions[output.versions.length - 1]?.id
  return output.versions.find((v) => v.id === chosenId)
}

export function resultText(board: SavedBoard, resultCardId: string): string {
  return chosenVersion(board, resultCardId)?.text.trim() ?? ''
}

function digestText(board: SavedBoard, groupId: string): string {
  return isCutOffVersion(chosenVersion(board, groupId)) ? '' : resultText(board, groupId)
}

function cardNote(board: SavedBoard, card: Card): string {
  const incomplete = contractFor(card.kind).contributes === 'chosenOutput'
    && resolvedLegacyResultOutput(board, card.id)?.source !== 'inline'
    && isCutOffVersion(chosenVersion(board, card.id))
  return withLeftOut(incomplete ? INCOMPLETE_TEXT_NOTE : '', leftOutLine(card))
}

export function contextText(board: SavedBoard, card: Card): string {
  return withLeftOut(readableContextText(board, card), cardNote(board, card))
}

function readableContextText(board: SavedBoard, card: Card): string {
  const contributes = contractFor(card.kind).contributes
  if (contributes === 'chosenOutput') {
    const resolved = resolvedLegacyResultOutput(board, card.id)
    if (resolved?.source === 'inline') return resolved.text
    const answer = resultText(board, card.id)
    const discussion = followUpDiscussionSection(
      chosenVersion(board, card.id)?.followUpThread?.messages ?? [],
    )
    return [answer, discussion].filter(Boolean).join('\n\n')
  }
  if (contributes === 'askOutput') {
    return askInlineOutputText(board, card)
  }
  return cardText(card)
}

function emptyGroupHoldsRetiredDigest(board: SavedBoard, group: Card, members: readonly Card[]): boolean {
  if (members.length) return false
  const output = board.outputs.find((candidate) => candidate.resultCardId === group.id)
  return Boolean(chosenDigestVersion(output)?.digestKey)
}

function groupLeftOut(
  board: SavedBoard, group: Card, members: readonly Card[], lineOf: (member: Card) => string = leftOutLine,
): string {
  return [leftOutLine(group), ...members.map((member) => {
    const line = lineOf(member)
    return line && `${contextLabel(board, member)}: ${line}`
  })].filter(Boolean).join('\n')
}

function groupContextText(
  board: SavedBoard, group: Card, groupMode: ConnectionGroupMode, leftOut: string, note: string,
): string {
  const members = membersOf(board, group.id)
  const content = groupContentMembers(members)
  if (members.length && !content.length) return leftOut
  if (groupMode === 'compress') {
    const digest = emptyGroupHoldsRetiredDigest(board, group, members) ? '' : digestText(board, group.id)
    return digest || !members.length ? withLeftOut(digest, note) : ''
  }
  const memberText = content
    .map((member) => {
      const label = contextLabel(board, member)
      const text = groupMemberCompressionText(board, member)
      return label && label !== text.split('\n')[0] ? `${label}\n${text}` : text
    })
    .filter(Boolean)
    .join('\n\n')
  const relationships = groupRelationshipText(board, group, members)
  return [leftOutLine(group), memberText, relationships ? `Relationships in this group:\n${relationships}` : '']
    .filter(Boolean)
    .join('\n\n')
}

export function contextLabel(board: SavedBoard, card: Card): string {
  return singleLineName(rawContextLabel(board, card))
}

function rawContextLabel(board: SavedBoard, card: Card): string {
  if (card.title?.trim()) return card.title.trim()
  const contributes = contractFor(card.kind).contributes
  if (contributes !== 'chosenOutput' && contributes !== 'askOutput') return cardLabel(card)

  const text = readableContextText(board, card)
  if (!text) return cardLabel(card)

  const count = contributes === 'askOutput' ? askOutputMessageCount(card) : 0
  if (count) return chatHistoryLabel('Ask AI chat', count)

  const firstLine = text.split('\n')[0]
  return firstLine.length > 60 ? firstLine.slice(0, 57) + '…' : firstLine
}

export type ContextEntryInput = {
  card: Card
  connectionId?: string
  connectionLabel?: string
  relation?: ContextPreviewRelation
  hop?: number
  groupMode?: ConnectionGroupMode
  reason?: string
  strength?: 'strong' | 'weak'
  orderIndex?: number
  budgetStatus?: ContextPreviewBudgetStatus
}

export function contextEntryForCard(board: SavedBoard, input: ContextEntryInput): ContextEntry {
  const { card, connectionId, connectionLabel, relation, hop, groupMode, reason, strength, orderIndex, budgetStatus } =
    input
  if (contractFor(card.kind).contributes === 'groupContent') {
    const members = membersOf(board, card.id)
    const mode = groupModeToSend(board, card, members, groupMode ?? 'full')
    const imagesLine = mode === 'compress' ? imagesNotInSummaryLine(board, card, members) : ''
    const leftOut = withLeftOut(groupLeftOut(board, card, members), imagesLine)
    const note = withLeftOut(groupLeftOut(board, card, members, (member) => cardNote(board, member)), imagesLine)
    return {
      cardId: card.id,
      label: contextLabel(board, card),
      text: groupContextText(board, card, mode, leftOut, note),
      assets: mode === 'full'
        ? members.flatMap(sendableAssets)
        : members.length ? sendableAssets(card) : [],
      ...(leftOut ? { leftOut } : {}),
      ...(note ? { note } : {}),
      connectionId,
      connectionLabel,
      relation,
      hop,
      groupMode: mode,
      reason,
      memberLabels: groupContentMembers(members).map((member) => contextLabel(board, member)),
      strength,
      orderIndex,
      budgetStatus,
    }
  }
  const note = cardNote(board, card)
  const leftOut = leftOutLine(card)
  return {
    cardId: card.id,
    label: contextLabel(board, card),
    text: contextText(board, card),
    assets: sendableAssets(card),
    ...(leftOut ? { leftOut } : {}),
    ...(note ? { note } : {}),
    connectionId,
    connectionLabel,
    relation,
    hop,
    reason,
    strength,
    orderIndex,
    budgetStatus,
  }
}

export function hasContextEntry(entry: ContextEntry): boolean {
  return Boolean(entry.text || entry.assets.length)
}

function appliedInstructions(context: ModContext): string[] {
  const sent = sentSentences(context).map(({ text }) => text)
  return sent.length ? [context.treatment, ...sent] : []
}

export function gatherConnectedThought(
  board: SavedBoard,
  askAiCardId: string,
  budgetOpts?: CompileBudgetOptions,
  contextPolicy: ContextPolicy = CONNECTED_THOUGHT_POLICY,
): CompiledInstruction {
  return assembleConnectedThought(boardSharedWith(board, askAiCardId), askAiCardId, budgetOpts, contextPolicy)
}

export function boardSharedWith(board: SavedBoard, askAiCardId: string): SavedBoard {
  const root = cardById(board, askAiCardId)
  return root && contractFor(root.kind).contributes === 'askOutput'
    ? debateSharedBoard(board, roomParticipants(board, root).filter((_person, _at, all) => all.length > 1), askAiCardId)
    : board
}

export { orderedIncomingConnections } from '../graph/contextQuery'

function assembleConnectedThought(
  board: SavedBoard,
  askAiCardId: string,
  budgetOpts?: CompileBudgetOptions,
  contextPolicy: ContextPolicy = CONNECTED_THOUGHT_POLICY,
): CompiledInstruction {
  const selection = gatherContext(board, askAiCardId, contextPolicy)
  const modIsChosen = (id: string) => modCards.some(({ card }) => card.id === id)
  const strongChain = strongChainCardIds(board, selection)
  const askCard = cardById(board, askAiCardId)

  const directHelps: Gathered[] = []
  const lightHelps: Gathered[] = []
  const avoidConnections: Gathered[] = []
  const modCards: ModInput[] = []

  for (const [orderIndex, entry] of selection.entries.entries()) {
    const card = cardById(board, entry.cardId)
    if (!card) continue
    const connectionLabel = connectionPreviewLabel(board, card, entry.connectionId, entry.hop)
    if (entry.relation === 'modifies') {
      modCards.push({ card, connectionId: entry.connectionId, connectionLabel, hop: entry.hop })
      continue
    }
    const connection = board.connections.find((candidate) => candidate.id === entry.connectionId)
    const strong = entry.relation === 'feeds-strong'
      || (entry.relation === 'feeds-weak' && entry.hop > 1 && strongChain.has(entry.cardId))
    const gathered: Gathered = {
      card,
      strength:
        strong || (entry.relation === 'constrains' && connection?.strength === 'strong')
          ? 'strong'
          : 'weak',
      connectionId: entry.connectionId,
      connectionLabel,
      relation:
        entry.relation === 'constrains'
          ? 'avoid'
          : strong
            ? 'direct'
            : 'light',
      hop: entry.hop,
      groupMode: entry.groupMode && groupModeToSend(board, card, membersOf(board, card.id), entry.groupMode),
      reason: connection?.reason?.trim() || undefined,
      orderIndex,
    }
    if (entry.relation === 'constrains') {
      avoidConnections.push(gathered)
    } else if (strong) {
      directHelps.push(gathered)
    } else {
      lightHelps.push(gathered)
    }
  }

  for (const { card: group, groupMode, hop } of [...directHelps, ...lightHelps].sort((a, b) => a.orderIndex - b.orderIndex)) {
    for (const member of groupMode ? membersOf(board, group.id) : []) {
      if (!isV2ModCard(member) || modIsChosen(member.id)
        || board.connections.some((wire) => wire.from.cardId === member.id && wire.to.cardId === askAiCardId)) continue
      modCards.push({ card: member, connectionId: '', connectionLabel: `From ${contextLabel(board, group)}`, hop: hop + 1 })
    }
  }
  const usedCardIds = [...new Set([
    ...selection.usedCardIds,
    ...[...directHelps, ...lightHelps, ...avoidConnections]
      .flatMap(({ card, groupMode }) => groupMode === 'full' ? membersOf(board, card.id).map(({ id }) => id) : []),
  ])]
  const scopeLabels = new Map<string, string>()
  for (const { card, groupMode } of [...directHelps, ...lightHelps]) {
    for (const member of groupMode ? membersOf(board, card.id) : []) {
      if (!scopeLabels.has(member.id)) scopeLabels.set(member.id, contextLabel(board, groupMode === 'compress' ? card : member))
    }
    scopeLabels.set(card.id, contextLabel(board, card))
  }
  const wholeIds = new Set([askAiCardId])
  const modApplications = modCards.flatMap<ModApplication>((input) => {
    if (!isV2ModCard(input.card)) return []
    const scope = modScope(board, input.card, wholeIds, scopeLabels)
    const context: ModContext = { ...readModContext(input.card.modV2), ...(input.hop > 1 && scope ? { scope } : {}) }
    return [{
      input,
      context,
      appliedMod: {
        modVersion: 2,
        modCardId: input.card.id,
        controlValues: snapshotModValues(input.card.modV2),
        appliedInstructions: appliedInstructions(context),
      },
    }]
  })
  const appliedMods = modApplications.map(({ appliedMod }) => appliedMod)
  const modIds = modApplications.map(({ input }) => input.card.id)

  const toEntry = (g: Gathered): ContextEntry =>
    contextEntryForCard(board, {
      card: g.card,
      connectionId: g.connectionId,
      connectionLabel: g.connectionLabel,
      relation: g.relation,
      hop: g.hop,
      groupMode: g.groupMode,
      reason: g.reason,
      strength: g.strength,
      orderIndex: g.orderIndex,
      budgetStatus: 'full',
    })
  const selectedBuildOn = directHelps.map(toEntry)
  const selectedInfluences = lightHelps.map(toEntry)
  const selectedAlreadyExplored = avoidConnections.map(toEntry)
  const buildOn = selectedBuildOn.filter(hasContextEntry)
  const influences = selectedInfluences.filter(hasContextEntry)
  const alreadyExplored = selectedAlreadyExplored.filter(hasContextEntry)
  const selectedContextEntries = [
    ...selectedBuildOn,
    ...selectedInfluences,
    ...selectedAlreadyExplored,
  ]
  const assets = [...influences, ...buildOn, ...alreadyExplored].flatMap((entry) =>
    entry.assets.map((asset) => ({
      ...asset,
      cardId: entry.cardId,
      cardLabel: entry.label,
      connectionId: entry.connectionId,
    })),
  )

  const task = askCard ? cardText(askCard) : ''
  const leftOut = leftOutConnectionsLine(board, [askAiCardId, ...usedCardIds])

  const sections: CompiledInstruction['sections'] = {
    mods: modApplications
      .filter(({ input }, index) => modIds.indexOf(input.card.id) === index)
      .map(({ context }) => context),
    buildOn,
    influences,
    alreadyExplored,
    ...(leftOut ? { leftOut } : {}),
    task,
  }

  const isEmpty =
    buildOn.length === 0 &&
    influences.length === 0 &&
    alreadyExplored.length === 0 &&
    modIds.length === 0

  let budget: RunContextBudget | undefined
  let compactionInputs: Record<string, string> | undefined
  let previewContext: ContextPreviewContextEntry[] = selectedContextEntries.map((entry) =>
    toPreviewContextEntry(entry, 'full'),
  )
  if (budgetOpts) {
    const allEntries = [...sections.buildOn, ...sections.influences, ...sections.alreadyExplored]
    const inputs: BudgetEntryInput[] = allEntries.map((entry) => ({
      cardId: entry.cardId,
      strength: (entry.hop ?? 1) > 1 ? 'weak' : entry.strength ?? 'weak',
      orderIndex: entry.orderIndex ?? 0,
      fullTokens: estimateTokens(renderCard(entry, 'strong')),
      compactTokens: estimateTokens(
        renderCard({
          ...entry,
          text: budgetOpts.summaries.get(entry.cardId) ?? 'x'.repeat(COMPACTION_TARGET_CHARS),
        }, 'strong'),
      ),
    }))
    const fixedTokens = estimateTokens(
      assembleInstruction({ ...sections, buildOn: [], influences: [], alreadyExplored: [] }),
    )
    const plan = planContextBudget(inputs, fixedTokens, budgetOpts.budgetTokens, budgetOpts.mode)

    if (plan.compact.length || plan.drop.length) {
      const budgetStatusFor = (cardId: string): ContextPreviewBudgetStatus => {
        if (plan.drop.includes(cardId)) return 'dropped'
        if (!plan.compact.includes(cardId)) return 'full'
        return budgetOpts.summaries.has(cardId) ? 'compacted' : 'will-compact'
      }
      budget = {
        budgetTokens: plan.budgetTokens,
        estimatedTokens: plan.estimatedTokens,
        finalTokens: plan.finalTokens,
        compactedCardIds: plan.compact,
        droppedCardIds: plan.drop,
        mode: budgetOpts.mode,
      }
      compactionInputs = {}
      for (const entry of allEntries) {
        if (plan.compact.includes(entry.cardId)) compactionInputs[entry.cardId] = entry.text
      }
      previewContext = selectedContextEntries.map((entry) => {
        const budgetStatus = budgetStatusFor(entry.cardId)
        const summary = budgetOpts.summaries.get(entry.cardId)
        return toPreviewContextEntry(
          budgetStatus === 'compacted' && summary
            ? { ...entry, text: withLeftOut(summary, entry.note), compacted: true, budgetStatus }
            : { ...entry, budgetStatus },
          budgetStatus,
        )
      })
      const apply = (list: ContextEntry[]) =>
        list
          .filter((entry) => !plan.drop.includes(entry.cardId))
          .map((entry) =>
            plan.compact.includes(entry.cardId) && budgetOpts.summaries.has(entry.cardId)
              ? {
                  ...entry,
                  text: withLeftOut(budgetOpts.summaries.get(entry.cardId)!, entry.note),
                  compacted: true,
                  budgetStatus: 'compacted' as const,
                }
              : plan.compact.includes(entry.cardId)
                ? { ...entry, budgetStatus: 'will-compact' as const }
                : { ...entry, budgetStatus: 'full' as const },
          )
      sections.buildOn = apply(sections.buildOn)
      sections.influences = apply(sections.influences)
      sections.alreadyExplored = apply(sections.alreadyExplored)
    }
  }

  if (budget?.droppedCardIds.length) {
    sections.omitted = selectedContextEntries
      .filter((entry) => budget?.droppedCardIds.includes(entry.cardId))
      .map((entry) => entry.label)
  }

  const text = assembleInstruction(sections)
  const previewMods: ContextPreviewModEntry[] = modApplications.map(({ input, appliedMod, context }) => ({
    modVersion: 2,
    cardId: appliedMod.modCardId,
    label: context.title,
    connectionId: input.connectionId,
    connectionLabel: input.connectionLabel,
    hop: input.hop,
    context,
    markdown: renderModBlockEntry(context),
    appliedInstructions: appliedMod.appliedInstructions,
  }))

  return {
    text,
    assets: assets.filter((asset) => !budget?.droppedCardIds.includes(asset.cardId)),
    usedCardIds,
    usedConnectionIds: selection.usedConnectionIds,
    modIds,
    appliedMods,
    sections,
    preview: {
      context: previewContext,
      mods: previewMods,
    },
    isEmpty,
    budget,
    compactionInputs,
  }
}

function toPreviewContextEntry(
  entry: ContextEntry,
  budgetStatus: ContextPreviewBudgetStatus,
): ContextPreviewContextEntry {
  return {
    ...entry,
    connectionId: entry.connectionId ?? '',
    connectionLabel: entry.connectionLabel ?? 'From connected card',
    relation: entry.relation ?? 'light',
    hop: entry.hop ?? 1,
    budgetStatus,
  }
}

function connectionPreviewLabel(board: SavedBoard, source: Card, connectionId: string, hop: number): string {
  const sourceLabel = contextLabel(board, source) || 'Untitled card'
  const connection = board.connections.find((candidate) => candidate.id === connectionId)
  const viaCard = hop > 1 && connection ? cardById(board, connection.to.cardId) : undefined
  const viaLabel = viaCard ? contextLabel(board, viaCard) : ''
  return viaLabel && viaLabel !== sourceLabel ? `From ${sourceLabel} via ${viaLabel}` : `From ${sourceLabel}`
}

export const MISSING_TASK = '(No task written yet.)'

export function renderTask(task: string): string {
  return `## TASK\n${task}`
}

function assembleInstruction(sections: CompiledInstruction['sections']): string {
  return [
    renderCardsBlock(sections),
    renderModsBlock(sections.mods),
    renderTask(sections.task || MISSING_TASK),
  ].filter(Boolean).join('\n\n')
}
