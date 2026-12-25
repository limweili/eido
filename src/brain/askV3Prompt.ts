import { cardLabel, cardTextFromBlocks } from '../graph/graphHelpers'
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
import { contextEntryForCard, renderInstructionContext, type CompiledAsset, type CompiledInstruction } from './compiler'
import { gatherConnectedThoughtWithCachedSummaries } from './contextCompaction'
import { askAiSettingsForBoard } from './cardAiSettings'
import { withoutUnsettledGroupDigests } from './groupDigestFreshness'
import { WEB_TOOL_PROMPT_RESERVE_TOKENS } from './webTools'
import { budgetFor } from './modelWindows'
import { isV2ModCard } from '../mods/card'
import { readModContext } from '../mods/prompt'
import { leftOutLine, withLeftOut } from './leftOut'
import { renderModsBlock } from './modBlock'

export {
  chatTranscript,
  debateSpeakerPublicLabel,
  debateTranscript,
  legacySimulatedReplyReplacement,
  modelShortName,
} from './askOutput'

export const ANSWER_TASK_FALLBACK = 'Summarise the connected notes.'

export const CHAT_TRANSCRIPT_HEADING = '## CONVERSATION'

export const DEBATE_SHARED_CONTEXT_HEADING = 'Shared context everyone reads:'

export const DEBATE_TURN_DIRECTIVE =
  'Give one sharp, concise, substantive response (2 to 4 sentences) engaging directly with the prior points.'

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

export function chatPrompt(
  compiled: CompiledInstruction,
  messages: readonly InlineChatMessage[],
  pending: string,
): AskPrompt {
  const transcript = chatTranscript(messages, pending)
  return {
    instruction: [
      renderInstructionContext(compiled.sections),
      transcript ? `${CHAT_TRANSCRIPT_HEADING}\n${transcript}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    assets: compiled.assets,
  }
}

export * from './roomPrivacy'
import { debateSharedBoard, debateSpeakerSeat } from './roomPrivacy'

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
): string {
  if (!notes.length) return ''
  const parts = notes.map((note) => {
    const title = titleFor(note)
    const body = bodyFor(note).trim()
    return `### ${title}\n${body || '(empty note)'}`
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
  const others = participants.filter((p) => p.id !== owner.id)
  const wire = board.connections.find((c) => c.from.cardId === card.id && 'wire:' + c.id === owner.id)
  const safe = debateSharedBoard(board as SavedBoard, others, wire?.to.cardId ?? '')
  const groupMode = safe.connections.find((c) => c.id === wire?.id)?.meta?.groupMode
  return contextEntryForCard(withoutUnsettledGroupDigests(safe), { card, groupMode }).text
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
    ? [formatNotesSection(
        addressed ? 'Speak from this perspective' : `Speak as ${seatLabel}`,
        [seat.note, ...seat.privateNotes],
        (note) => (note.id === seat.note?.id ? seatLabel : cardLabel(note)),
        (note) => privateBriefText(board, note, participants, participant),
      ), renderModsBlock(seat.mods.flatMap(mod => isV2ModCard(mod) ? [readModContext(mod.modV2)] : []))].filter(Boolean).join('\n\n')
    : addressed ? '' : `Speak directly as ${modelShortName(participant.model)}.`
}

export function debateSpeakerPrompt(input: SpeakerBrief & Readonly<{
  shared: CompiledInstruction
  messages: readonly InlineDebateMessage[]
  pending: string
}>): AskPrompt {
  const { participants, board, shared, messages, pending } = input
  const ownSection = debateSpeakerBrief(input)
  const sharedContext = renderInstructionContext(shared.sections)
  const transcript = debateTranscript(publicDebateMessages(messages, board, participants), pending)
  return {
    instruction: [
      ownSection,
      sharedContext ? `${DEBATE_SHARED_CONTEXT_HEADING}\n${sharedContext}` : '',
      transcript ? `Debate so far:\n${transcript}` : '',
      DEBATE_TURN_DIRECTIVE,
    ]
      .filter(Boolean)
      .join('\n\n'),
    assets: shared.assets,
  }
}
