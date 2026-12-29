import { newId } from '../../shared/ids'
import { getActorId, stampIntentEvents } from '../commitFunnel'
import type { IntentLogEventDraft, SavedBoard } from '../types'
import { packagedProfilePersistence, requirePackagedIntentActorId } from './profileSession'

export function latestTimeOnBoard(board: Pick<SavedBoard, 'updatedAt' | 'intentLog'>): string {
  const history = board.intentLog ?? []
  const lastEventAt = history[history.length - 1]?.at
  return lastEventAt && Date.parse(lastEventAt) > Date.parse(board.updatedAt) ? lastEventAt : board.updatedAt
}

export function withEventsOnClosedBoard(
  board: SavedBoard,
  events: IntentLogEventDraft[],
  at: string,
  ideaId: string | undefined,
): SavedBoard {
  const retainedEvents = board.intentLog ?? []
  const stamped = events.length
    ? stampIntentEvents(events, {
        commitId: newId('commit'),
        actorId: packagedProfilePersistence() ? requirePackagedIntentActorId() : getActorId(),
        clientTxnId: newId('txn'),
        at,
        ideaId,
        retainedEvents,
      })
    : []
  const intentLog = stamped.length ? [...retainedEvents, ...stamped] : retainedEvents
  return { ...board, updatedAt: at, intentLog }
}
