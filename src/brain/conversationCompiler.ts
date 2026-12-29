import { cardAiSettingsForBoard, resolveCardAiSettings } from './cardAiSettings'
import type { AiProvider } from './aiProviderTypes'
import { contractFor } from '../graph/contextContracts'
import { deepThoughtPolicy, gatherContext, PARTICIPANT_PRIVATE_CONTEXT_POLICY } from '../graph/contextQuery'
import { cardById, cardText } from '../graph/graphHelpers'
import type {
  AppliedMod,
  BoardAiSettings,
  Card,
  CompactionMode,
  ConversationSettings,
  ConversationStyle,
  RunContextBudget,
  SavedBoard,
  TranscriptMessage,
} from '../graph/types'
import {
  boardSharedWith,
  gatherConnectedThought,
  hasContextEntry,
  renderTask,
  type CompiledAsset,
  type CompiledInstruction,
  type ContextEntry,
} from './compiler'
import type { ModContext } from '../mods/prompt'
import { renderCard, renderCardsBlock } from './cardBlock'
import { groupDigestFreshness, withoutUnsettledGroupDigests } from './groupDigestFreshness'
import { imagesNotSent, readsNoImages } from './imageInput'
import { renderModsBlock } from './modBlock'
import { singleLineName } from './modScope'
import { transcriptForPrompt } from './transcript'

const STYLE_GUIDANCE: Record<ConversationStyle, string> = {
  debate:
    'This is a debate. Argue your own position with conviction, engage directly with what others said, ' +
    'and press on weak points but stay honest and on-topic.',
  critique:
    'This is a critique. Examine the topic and the points already raised carefully, name strengths and ' +
    'weaknesses, and suggest concrete improvements rather than just reacting.',
  interview:
    'This is an interview. Ask sharp, building questions and follow up on the answers already given; ' +
    'go deeper rather than wider.',
  collaborate:
    'This is a collaborative exploration. Build on what others said, add new angles, and move the shared ' +
    'thinking forward together rather than competing.',
}

export const DEFAULT_CONVERSATION_STYLE: ConversationStyle = 'debate'
export const DEFAULT_CONVERSATION_TURNS = 3

export type ResolvedParticipant = {
  cardId: string
  title: string
  model?: string
  provider?: AiProvider
  role: string
  privateContext: CompiledInstruction
  participantMods: ConversationModGuidance[]
  assets: CompiledAsset[]
}

export type SharedContextEntry = {
  cardId: string
  label: string
  text: string
  assets?: ContextEntry['assets']
  strength?: 'strong' | 'light'
  groupMode?: ContextEntry['groupMode']
}

export type ConversationModGuidance = {
  cardId: string
  label: string
  instructions: string[]
}

export type ResolvedConversation = {
  settings: ConversationSettings
  participants: ResolvedParticipant[]
  sharedContext: SharedContextEntry[]
  alreadyExplored: ContextEntry[]
  topLevelMods: ConversationModGuidance[]
  topLevelModContexts: ModContext[]
  appliedMods: AppliedMod[]
  sharedAssets: CompiledAsset[]
  alreadyExploredAssets: CompiledAsset[]
  contextBudget?: RunContextBudget
}

export type ConversationBudgetOptions = {
  mode: CompactionMode
  summaries: ReadonlyMap<string, string>
  budgetTokensForModel: (model?: string, provider?: AiProvider) => number
}

function mergeContextBudgets(
  budgets: RunContextBudget[],
  mode: CompactionMode,
): RunContextBudget | undefined {
  const touched = budgets.filter(
    (budget) => budget.compactedCardIds.length > 0 || budget.droppedCardIds.length > 0,
  )
  if (!touched.length) return undefined
  return {
    budgetTokens: budgets.reduce((sum, budget) => sum + budget.budgetTokens, 0),
    estimatedTokens: budgets.reduce((sum, budget) => sum + budget.estimatedTokens, 0),
    finalTokens: budgets.reduce((sum, budget) => sum + budget.finalTokens, 0),
    compactedCardIds: [...new Set(touched.flatMap((budget) => budget.compactedCardIds))],
    droppedCardIds: [...new Set(touched.flatMap((budget) => budget.droppedCardIds))],
    mode,
  }
}

export function conversationSettings(card: Card): ConversationSettings {
  return {
    topic: cardText(card),
    style: card.conversationStyle ?? DEFAULT_CONVERSATION_STYLE,
    turnsPerParticipant: Math.max(1, card.conversationTurns ?? DEFAULT_CONVERSATION_TURNS),
  }
}

export function conversationCompactedGroups(board: SavedBoard, conversationCardId: string): string[] {
  const linked = gatherContext(board, conversationCardId, deepThoughtPolicy(1)).entries
  const participants = linked.filter((entry) => {
    const source = cardById(board, entry.cardId)
    return entry.relation !== 'constrains' && source && contractFor(source.kind).conversationInput === 'participant'
  })
  const entries = [
    ...linked,
    ...participants.flatMap(({ cardId }) => (
      gatherContext(boardSharedWith(board, cardId), cardId, PARTICIPANT_PRIVATE_CONTEXT_POLICY).entries
    )),
  ]
  return [...new Set(entries.filter((entry) => entry.groupMode === 'compress').map((entry) => entry.cardId))]
}

export function conversationGroupsToCompact(board: SavedBoard, conversationCardId: string): string[] {
  return conversationCompactedGroups(board, conversationCardId).filter((groupId) => {
    const group = cardById(board, groupId)
    return group && groupDigestFreshness(board, group) === 'stale'
  })
}

export function resolveConversation(
  savedBoard: SavedBoard,
  conversationCardId: string,
  budget?: ConversationBudgetOptions,
): ResolvedConversation {
  const board = withoutUnsettledGroupDigests(savedBoard)
  const card = cardById(board, conversationCardId)
  const settings = card
    ? conversationSettings(card)
    : { topic: '', style: DEFAULT_CONVERSATION_STYLE, turnsPerParticipant: DEFAULT_CONVERSATION_TURNS }
  const participants: ResolvedParticipant[] = []
  const sharedContext: SharedContextEntry[] = []
  const alreadyExplored: ContextEntry[] = []
  const sharedAssets: CompiledAsset[] = []
  const alreadyExploredAssets: CompiledAsset[] = []
  const topLevelContext = gatherConnectedThought(
    board,
    conversationCardId,
    undefined,
    deepThoughtPolicy(1),
  )

  const orderedTopLevelEntries = [...topLevelContext.preview.context].sort(
    (left, right) => (left.orderIndex ?? 0) - (right.orderIndex ?? 0),
  )
  const { leftOut } = topLevelContext.sections
  if (leftOut) sharedContext.push({ cardId: conversationCardId, label: 'Connections', text: leftOut })
  for (const entry of orderedTopLevelEntries) {
    const source = cardById(board, entry.cardId)
    if (!source) continue
    const input = contractFor(source.kind).conversationInput
    if (input === 'none') continue

    if (entry.relation === 'avoid') {
      if (hasContextEntry(entry)) {
        alreadyExplored.push(entry)
        alreadyExploredAssets.push(
          ...entry.assets.map((asset) => ({
            ...asset,
            cardId: entry.cardId,
            cardLabel: entry.label,
            connectionId: entry.connectionId,
          })),
        )
      }
      continue
    }

    if (input === 'participant') {
      const ai = cardAiSettingsForBoard(board, source)
      const privateContext = gatherConnectedThought(
        board,
        source.id,
        budget
          ? {
              budgetTokens: budget.budgetTokensForModel(ai.model || undefined, ai.provider),
              mode: budget.mode,
              summaries: new Map(budget.summaries),
            }
          : undefined,
        PARTICIPANT_PRIVATE_CONTEXT_POLICY,
      )
      participants.push({
        cardId: source.id,
        title: source.title?.trim() ?? '',
        model: ai.model || undefined,
        provider: ai.provider,
        role: cardText(source),
        privateContext,
        participantMods: privateContext.preview.mods.map((mod) => ({
          cardId: mod.cardId,
          label: mod.label,
          instructions: mod.appliedInstructions,
        })),
        assets: privateContext.assets,
      })
      continue
    }

    if (hasContextEntry(entry)) {
      sharedContext.push({
        cardId: entry.cardId,
        label: entry.label,
        text: entry.text,
        ...(entry.assets.length ? { assets: entry.assets } : {}),
        strength: entry.relation === 'direct' ? 'strong' : 'light',
        ...(entry.groupMode ? { groupMode: entry.groupMode } : {}),
      })
    }
    for (const asset of entry.assets) {
      sharedAssets.push({
        ...asset,
        cardId: entry.cardId,
        cardLabel: entry.label,
        connectionId: entry.connectionId,
      })
    }
  }

  const topLevelMods: ConversationModGuidance[] = topLevelContext.preview.mods.map((mod) => ({
    cardId: mod.cardId,
    label: mod.label,
    instructions: mod.appliedInstructions,
  }))

  const contextBudget = budget
    ? mergeContextBudgets(
        participants.map((p) => p.privateContext.budget).filter((b): b is RunContextBudget => Boolean(b)),
        budget.mode,
      )
    : undefined

  return {
    settings,
    participants,
    sharedContext,
    alreadyExplored,
    topLevelMods,
    topLevelModContexts: topLevelContext.sections.mods,
    appliedMods: [
      ...topLevelContext.appliedMods,
      ...participants.flatMap((participant) =>
        participant.privateContext.appliedMods.map((mod) => ({
          ...mod,
          participantCardId: participant.cardId,
        })),
      ),
    ],
    sharedAssets,
    alreadyExploredAssets,
    contextBudget,
  }
}

export type PlannedTurn = {
  participantCardId: string
  currentTurn: number
  totalTurns: number
  isFinalTurn: boolean
}

export function planConversationTurns(
  participantCardIds: string[],
  opts: { rounds: number; priorTurns?: Record<string, number> },
): PlannedTurn[] {
  const prior = opts.priorTurns ?? {}
  const rounds = Math.max(0, opts.rounds)
  const turns: PlannedTurn[] = []
  for (let round = 1; round <= rounds; round++) {
    for (const participantCardId of participantCardIds) {
      const base = prior[participantCardId] ?? 0
      const currentTurn = base + round
      const totalTurns = base + rounds
      turns.push({
        participantCardId,
        currentTurn,
        totalTurns,
        isFinalTurn: currentTurn === totalTurns,
      })
    }
  }
  return turns
}

export type TurnPromptInput = {
  settings: ConversationSettings
  participant: ResolvedParticipant
  speakerName: string
  sharedContext: SharedContextEntry[]
  alreadyExplored?: ContextEntry[]
  topLevelModContexts: ModContext[]
  transcript: TranscriptMessage[]
  turn: { currentTurn: number; totalTurns: number; isFinalTurn: boolean }
}

function inTextOrder(entries: readonly SharedContextEntry[]): SharedContextEntry[] {
  return [...entries.filter((entry) => entry.strength !== 'strong'), ...entries.filter((entry) => entry.strength === 'strong')]
}

export function conversationAssets(
  { sharedContext, sharedAssets, alreadyExploredAssets }: Pick<ResolvedConversation, 'sharedContext' | 'sharedAssets' | 'alreadyExploredAssets'>,
  participant: Pick<ResolvedParticipant, 'assets'>,
): CompiledAsset[] {
  const place = new Map(inTextOrder(sharedContext).map((entry, index) => [entry.cardId, index]))
  const shared = [...sharedAssets].sort((left, right) => (place.get(left.cardId) ?? 0) - (place.get(right.cardId) ?? 0))
  return [...shared, ...alreadyExploredAssets, ...participant.assets]
}

export type ConversationImagesNotSent = Readonly<{ provider: AiProvider; model: string; names: string[] }>

export function conversationReadsNoImages(
  { cards, connections, settings }: Pick<SavedBoard, 'cards' | 'connections'> & { settings: BoardAiSettings },
  conversationCardId: string,
): boolean {
  return connections.some((wire) => {
    const source = wire.to.cardId === conversationCardId ? cards.find((card) => card.id === wire.from.cardId) : undefined
    if (!source || contractFor(source.kind).conversationInput !== 'participant') return false
    const { provider, model } = resolveCardAiSettings(source, settings)
    return readsNoImages(provider, model)
  })
}

export function conversationImagesNotSent(board: SavedBoard, conversationCardId: string): ConversationImagesNotSent[] {
  const resolved = resolveConversation(board, conversationCardId)
  const byModel = new Map<string, ConversationImagesNotSent>()
  for (const participant of resolved.participants) {
    const { provider = 'openrouter', model = '' } = participant
    const names = imagesNotSent(conversationAssets(resolved, participant), provider, model).map((image) => image.name)
    if (!names.length) continue
    const known = byModel.get(model)?.names ?? []
    byModel.set(model, { provider, model, names: [...new Set([...known, ...names])] })
  }
  return [...byModel.values()]
}

function sharedCards(sharedContext: readonly SharedContextEntry[], alreadyExplored: readonly ContextEntry[]): string {
  const cards = [
    ...inTextOrder(sharedContext.filter((entry) => entry.text.trim() || entry.assets?.length))
      .map((entry) => renderCard(entry, entry.strength)),
    ...alreadyExplored.map((entry) => renderCard(entry, 'avoid')),
  ]
  return cards.length ? `## CARDS (everyone can see these)\n${cards.join('\n\n')}` : ''
}

export function buildTurnPrompt(input: TurnPromptInput): string {
  const { settings, participant, sharedContext, topLevelModContexts, transcript, turn } = input
  const speakerName = singleLineName(input.speakerName)
  const remaining = Math.max(0, turn.totalTurns - turn.currentTurn)
  const turnLines = [
    `You get ${turn.totalTurns} turn(s) in total in this conversation.`,
    `This is your turn ${turn.currentTurn} of ${turn.totalTurns}.`,
    `You have ${remaining} turn(s) remaining after this one.`,
    turn.isFinalTurn
      ? 'This is your FINAL turn. Bring your contribution to a close rather than opening new threads.'
      : 'This is not your final turn. You can leave threads open for later turns.',
  ]

  return [
    `You are "${speakerName}", one participant in a multi-turn conversation. ` +
      'Write only your own next message, in your own voice. Do not narrate the conversation, ' +
      'speak for anyone else, or write a summary or final verdict for the whole exchange.',
    '## CONVERSATION STYLE\n' + STYLE_GUIDANCE[settings.style],
    '## YOUR TURN\n' + turnLines.map((line) => `- ${line}`).join('\n'),
    participant.role.trim() ? '## YOUR ROLE\n' + participant.role.trim() : '',
    sharedCards(sharedContext, input.alreadyExplored ?? []),
    renderCardsBlock(participant.privateContext.sections, '## YOUR PRIVATE CARDS (only you can see these)'),
    '## CONVERSATION SO FAR\n' + (transcriptForPrompt(transcript) || '(Nothing said yet. You are opening the conversation.)'),
    renderModsBlock([...topLevelModContexts, ...participant.privateContext.sections.mods]),
    renderTask([
      settings.topic.trim() || '(No topic written. Discuss the points raised.)',
      `Now write your next message as "${speakerName}".`,
    ].join('\n\n')),
  ].filter(Boolean).join('\n\n')
}
