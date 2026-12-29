import { flattenTranscript, publicMessages, withRoundMessages } from '../../brain/transcript'
import type { BoardCommitState } from '../commitFunnel'
import type { ConversationParticipantRecord, ConversationTurnRecord, RunRecord, TranscriptMessage } from '../types'
import { isRunWritable } from './restoredRuns'

export type ConversationProgress = Readonly<{
  messages: readonly TranscriptMessage[]
  turns: readonly ConversationTurnRecord[]
  turnsBefore: number
  titles: ReadonlyMap<string, string>
  participants?: ConversationParticipantRecord[]
}>

type ConversationBoard = Pick<BoardCommitState, 'cards' | 'outputs' | 'runs'>
type Card = ConversationBoard['cards'][number]

export function conversationGoesOn(board: ConversationBoard, runId: string): boolean {
  const run = board.runs.find(({ id }) => id === runId)
  return run !== undefined && isRunWritable(run)
    && board.cards.some(({ id }) => id === run.askAiCardId)
    && board.outputs.some(({ versions }) => versions.some(({ id }) => id === run.producedVersionId))
}

export function applyConversationProgress(
  board: ConversationBoard,
  run: RunRecord,
  { messages, turns, turnsBefore, titles, participants }: ConversationProgress,
  knownCards: readonly Card[] = board.cards,
): void {
  for (const { versions } of board.outputs) {
    const version = versions.find(({ id }) => id === run.producedVersionId)
    if (!version) continue
    version.transcript = withRoundMessages(version.transcript ?? [], messages)
    version.text = flattenTranscript(publicMessages(version.transcript))
  }
  if (run.conversation) {
    run.conversation = {
      ...run.conversation,
      ...(participants ? { participants } : {}),
      turns: [...run.conversation.turns.slice(0, turnsBefore), ...turns],
    }
  }
  const needsTitle = (card: Card) => titles.has(card.id) && !card.title?.trim()
  if (!knownCards.some(needsTitle)) return
  for (const card of board.cards) if (needsTitle(card)) card.title = titles.get(card.id)
}

export function applyConversationProgressTo(
  board: ConversationBoard,
  runId: string,
  progress: ConversationProgress,
  knownCards: readonly Card[] = board.cards,
): boolean {
  if (!conversationGoesOn({ cards: [...knownCards], outputs: board.outputs, runs: board.runs }, runId)) return false
  applyConversationProgress(board, board.runs.find(({ id }) => id === runId)!, progress, knownCards)
  return true
}
