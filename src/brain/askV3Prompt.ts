import { cardLabel, cardTextFromBlocks, membersOf } from '../graph/graphHelpers'
import {
  DEFAULT_COMPACTION_MODE,
  type BoardAiSettings,
  type Card,
  type CompactionMode,
  type SavedBoard,
} from '../graph/types'
import type { AiProvider } from './aiProviderTypes'
import type {
  AskV3State,
  DebateParticipant,
  InlineChatMessage,
  InlineDebateMessage,
} from './askMode'
import {
  chatTranscript,
  debateRosterIndex,
  debateSpeakerPublicLabel,
  debateTranscript,
  modelShortName,
  publicDebateMessages,
} from './askOutput'
import { renderCard, renderCardsBlock } from './cardBlock'
import { contextEntryForCard, renderTask, type CompiledAsset, type CompiledInstruction } from './compiler'
import { gatherConnectedThoughtWithCachedSummaries } from './contextCompaction'
import { askAiSettingsForBoard } from './cardAiSettings'
import { withoutUnsettledGroupDigests } from './groupDigestFreshness'
import { WEB_TOOL_PROMPT_RESERVE_TOKENS } from './webTools'
import { budgetFor } from './modelWindows'
import { isV2ModCard } from '../mods/card'
import { readModContext, type ModContext } from '../mods/prompt'
import { leftOutLine, sendableAssets, withLeftOut } from './leftOut'
import { renderModsBlock } from './modBlock'
import { modScope, singleLineName } from './modScope'

export {
  chatTranscript,
  debateSpeakerPublicLabel,
  debateTranscript,
  legacySimulatedReplyReplacement,
  modelShortName,
} from './askOutput'

export const ANSWER_TASK_FALLBACK = 'Summarise the connected notes.'

export const CHAT_TRANSCRIPT_HEADING = '## CONVERSATION'

export const SHARED_CARDS_HEADING = '## CARDS (shared with everyone in this chat)'

export const DEBATE_TURN_DIRECTIVE = 'Give your response, engaging directly with the points in the conversation.'

export type AskPrompt = Readonly<{
  instruction: string
  assets: CompiledAsset[]
}>

export type AskPromptBudget = Readonly<{
  budgetTokens: number
  mode: CompactionMode
}>

export type AskPromptSettings = Readonly<{
  model: string
  models: string[]
  reasoningEffort?: BoardAiSettings['reasoningEffort']
  provider?: AiProvider
  providerModels?: BoardAiSettings['providerModels']
  systemPrompt?: string
  compactionMode?: CompactionMode
}>

export function askPromptBoard(
  board: SavedBoard,
  settings: AskPromptSettings,
): SavedBoard {
  return {
    ...board,
    aiSettings: {
      model: settings.model,
      models: settings.models,
      reasoningEffort: settings.reasoningEffort ?? 'medium',
      provider: settings.provider ?? 'openrouter',
      ...(settings.providerModels ? { providerModels: settings.providerModels } : {}),
      systemPrompt: settings.systemPrompt,
      compactionMode: settings.compactionMode ?? DEFAULT_COMPACTION_MODE,
    },
  }
}

type RoomModel = string | Pick<DebateParticipant, 'model' | 'provider'>

export function askPromptBudget(
  models: readonly RoomModel[],
  settings: Pick<AskPromptSettings, 'provider' | 'compactionMode'>,
): AskPromptBudget {
  const provider = settings.provider ?? 'openrouter'
  const budgets = models.filter(Boolean).map((model) => typeof model === 'string'
    ? budgetFor(model, provider) : budgetFor(model.model, model.provider ?? provider))
  return {
    budgetTokens: budgets.length ? Math.min(...budgets) : budgetFor('', provider),
    mode: settings.compactionMode ?? DEFAULT_COMPACTION_MODE,
  }
}

export function roomBudget(models: readonly RoomModel[], settings: Pick<AskPromptSettings, 'provider' | 'compactionMode'>, reach: string): AskPromptBudget {
  const budget = askPromptBudget(models, settings)
  if (reach !== 'linkup-web' && reach !== 'linkup-research') return budget
  return { ...budget, budgetTokens: Math.max(budget.budgetTokens - WEB_TOOL_PROMPT_RESERVE_TOKENS, Math.ceil(budget.budgetTokens / 2)) }
}

function withAskTask(board: SavedBoard, askAiCardId: string, task: string): SavedBoard {
  return {
    ...board,
    cards: board.cards.map((card) => {
      if (card.id !== askAiCardId) return card
      const first = card.blocks[0]
      return { ...card, blocks: [{ ...(first ?? { id: `${askAiCardId}-task` }), text: task }] }
    }),
  }
}

export function resolveAnswerTask(
  state: Pick<AskV3State, 'answerVersions' | 'chosenAnswerVersionId'>,
  activeDraft: string,
  storedTask: string,
): string {
  const chosen =
    state.answerVersions.find((version) => version.id === state.chosenAnswerVersionId)
    ?? state.answerVersions[state.answerVersions.length - 1]
  return activeDraft.trim() || chosen?.prompt?.trim() || storedTask.trim()
}

export function compileAnswerContext(
  board: SavedBoard,
  askAiCardId: string,
  task: string,
  budget: AskPromptBudget,
): CompiledInstruction {
  return gatherConnectedThoughtWithCachedSummaries(
    withAskTask(withoutUnsettledGroupDigests(board), askAiCardId, task.trim() || ANSWER_TASK_FALLBACK),
    askAiCardId,
    budget,
  )
}

export function answerPrompt(compiled: CompiledInstruction): AskPrompt {
  return { instruction: compiled.text, assets: compiled.assets }
}

export function compileChatContext(
  board: SavedBoard,
  askAiCardId: string,
  budget: AskPromptBudget,
): CompiledInstruction {
  return gatherConnectedThoughtWithCachedSummaries(
    withAskTask(withoutUnsettledGroupDigests(board), askAiCardId, ''),
    askAiCardId,
    budget,
  )
}

export type MessageParts = Readonly<{
  lead?: string
  cards?: string
  conversation?: string
  mods?: string
  task?: string
}>

export function composeMessage({ lead, cards, conversation, mods, task }: MessageParts): string {
  return [
    lead,
    cards,
    conversation ? `${CHAT_TRANSCRIPT_HEADING}\n${conversation}` : '',
    mods,
    task ? renderTask(task) : '',
  ].filter(Boolean).join('\n\n')
}

export function chatMessageParts(
  messages: readonly InlineChatMessage[],
  pending: string,
): Pick<MessageParts, 'conversation' | 'task'> {
  const draft = pending.trim()
  const last = messages[messages.length - 1]
  const newest = !draft && last?.role === 'user' ? last.text : ''
  return {
    conversation: chatTranscript(newest ? messages.slice(0, -1) : messages, ''),
    task: draft || newest,
  }
}

export function chatPrompt(
  compiled: CompiledInstruction,
  messages: readonly InlineChatMessage[],
  pending: string,
): AskPrompt {
  return {
    instruction: composeMessage({
      cards: renderCardsBlock(compiled.sections),
      mods: renderModsBlock(compiled.sections.mods),
      ...chatMessageParts(messages, pending),
    }),
    assets: compiled.assets,
  }
}

export * from './roomPrivacy'
import { debateSeatBoard, debateSharedBoard, debateSpeakerSeat } from './roomPrivacy'

export function compileDebateSharedContext(
  board: SavedBoard,
  askAiCardId: string,
  participants: readonly DebateParticipant[],
  budget: AskPromptBudget,
): CompiledInstruction {
  return gatherConnectedThoughtWithCachedSummaries(
    withAskTask(
      withoutUnsettledGroupDigests(debateSharedBoard(board, participants, askAiCardId)),
      askAiCardId,
      '',
    ),
    askAiCardId,
    budget,
    askAiSettingsForBoard(board, board.cards.find(card => card.id === askAiCardId)),
  )
}

function formatNotesSection(
  heading: string,
  notes: readonly Card[],
  titleFor: (note: Card) => string = cardLabel,
  bodyFor: (note: Card) => string = (note) => cardTextFromBlocks(note.blocks),
  assetsFor: (note: Card) => CompiledAsset[] = () => [],
): string {
  if (!notes.length) return ''
  const parts = notes.map((note) => {
    const title = titleFor(note)
    const body = bodyFor(note).trim()
    const assets = assetsFor(note)
    return renderCard({ label: title, text: body || (assets.length ? '' : '(empty note)'), assets })
  })
  return `${heading}:\n${parts.join('\n\n')}`
}

export function privateBriefText(
  board: Pick<SavedBoard, 'cards' | 'connections'>,
  card: Card,
  participants: readonly DebateParticipant[],
  owner: DebateParticipant,
): string {
  if (!('outputs' in board) || card.kind === 'note') return withLeftOut(cardTextFromBlocks(card.blocks), leftOutLine(card))
  return privateEntry(board as SavedBoard, card, participants, owner).text
}

function privateEntry(board: SavedBoard, card: Card, participants: readonly DebateParticipant[], owner: DebateParticipant) {
  const wire = board.connections.find((c) => c.from.cardId === card.id && 'wire:' + c.id === owner.id)
  const safe = debateSeatBoard(board, participants, owner, wire?.to.cardId)
  const groupMode = safe.connections.find((c) => c.id === wire?.id)?.meta?.groupMode
  return contextEntryForCard(withoutUnsettledGroupDigests(safe), { card, groupMode })
}

export function privateSummaryNote(
  board: Pick<SavedBoard, 'cards' | 'connections'>,
  card: Card,
  participants: readonly DebateParticipant[],
  owner: DebateParticipant,
): string | undefined {
  if (!('outputs' in board) || card.kind !== 'group') return undefined
  const { text, leftOut } = privateEntry(board as SavedBoard, card, participants, owner)
  return text ? undefined : leftOut
}

export function privateAssets(
  board: Pick<SavedBoard, 'cards' | 'connections'>,
  card: Card,
  participants: readonly DebateParticipant[],
  owner: DebateParticipant,
): CompiledAsset[] {
  const holders = card.kind === 'group' ? [card, ...membersOf(board, card.id)] : [card]
  if (!('outputs' in board) || !holders.some((holder) => holder.assets?.length)) return []
  const saved = board as SavedBoard
  const assets = card.kind === 'group' ? privateEntry(saved, card, participants, owner).assets : sendableAssets(card)
  return assets.map((asset) => ({ ...asset, cardId: card.id, cardLabel: cardLabel(card) }))
}

const assetKey = (asset: CompiledAsset) => `${asset.id}\n${asset.dataUrl}`

export function withOwnAssets(own: readonly CompiledAsset[], shared: readonly CompiledAsset[]): CompiledAsset[] {
  const keys = new Set(own.map(assetKey))
  return [...own, ...shared.filter((asset) => !keys.has(assetKey(asset)))]
}

export function debateSpeakerAssets({ participant, participants, board }: SpeakerBrief): CompiledAsset[] {
  const { note, privateNotes } = debateSpeakerSeat(participant, board, participants)
  const seen = new Set<string>()
  return [...(note ? [note] : []), ...privateNotes]
    .flatMap((card) => privateAssets(board, card, participants, participant))
    .filter((asset) => !seen.has(assetKey(asset)) && seen.add(assetKey(asset)))
}

type SpeakerBrief = Readonly<{
  participant: DebateParticipant
  participants: readonly DebateParticipant[]
  board: Pick<SavedBoard, 'cards' | 'connections'>
  addressed?: boolean
}>

export function debateSpeakerBrief({ participant, participants, board, addressed }: SpeakerBrief): string {
  const seat = debateSpeakerSeat(participant, board, participants)
  const index = Math.max(0, debateRosterIndex(participants, participant.id, participant.noteId))
  const seatLabel = debateSpeakerPublicLabel(participant, seat.note, index)
  return seat.note && seatLabel
    ? formatNotesSection(
        addressed ? 'Speak from this perspective' : `Speak as ${singleLineName(seatLabel)}`,
        [seat.note, ...seat.privateNotes],
        (note) => (note.id === seat.note?.id ? seatLabel : cardLabel(note)),
        (note) => privateBriefText(board, note, participants, participant),
        (note) => privateAssets(board, note, participants, participant),
      )
    : addressed ? '' : `Speak directly as ${modelShortName(participant.model)}.`
}

export function debateSpeakerMods({ participant, participants, board }: SpeakerBrief): ModContext[] {
  const { note, mods, readableIds } = debateSpeakerSeat(participant, board, participants)
  if (!note || !mods.length) return []
  const readable = board.cards.filter((card) => readableIds.has(card.id))
  const labels = new Map(readable.map((card) => [card.id, cardLabel(card)] as const))
  const wholeIds = new Set([note.id, ...readable.filter((card) => card.groupId === note.id).map((card) => card.id)])
  return mods.flatMap((mod) => {
    if (!isV2ModCard(mod)) return []
    const scope = modScope(board, mod, wholeIds, labels)
    return [{ ...readModContext(mod.modV2), ...(scope ? { scope } : {}) }]
  })
}

export function debateSpeakerPrompt(input: SpeakerBrief & Readonly<{
  shared: CompiledInstruction
  messages: readonly InlineDebateMessage[]
  pending: string
}>): AskPrompt {
  const { participants, board, shared, messages, pending } = input
  return {
    instruction: composeMessage({
      lead: debateSpeakerBrief(input),
      cards: renderCardsBlock(shared.sections, SHARED_CARDS_HEADING),
      conversation: debateTranscript(publicDebateMessages(messages, board, participants), pending),
      mods: renderModsBlock([...shared.sections.mods, ...debateSpeakerMods(input)]),
      task: DEBATE_TURN_DIRECTIVE,
    }),
    assets: withOwnAssets(debateSpeakerAssets(input), shared.assets),
  }
}
