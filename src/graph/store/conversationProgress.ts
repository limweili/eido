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
  for (const card of board.cards) {
    const title = titles.get(card.id)
    if (title && !card.title?.trim()) card.title = title
  }
}

export function applyConversationProgressTo(
  board: ConversationBoard,
  runId: string,
  progress: ConversationProgress,
): boolean {
  if (!conversationGoesOn(board, runId)) return false
  applyConversationProgress(board, board.runs.find(({ id }) => id === runId)!, progress)
  return true
}
