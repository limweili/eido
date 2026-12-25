import { MAX_DEBATE_PARTICIPANTS, roomParticipants } from '../brain/askMode'
import type { Card, Connection, SavedBoard } from './types'

type RoomBoard = Pick<SavedBoard, 'cards' | 'connections'>

export function aiWireWouldOverfillRoom(
  board: RoomBoard,
  ask: Pick<Card, 'kind' | 'id' | 'model' | 'meta'>,
  conn: Connection,
): boolean {
  if (conn.meta?.aiParticipant) return false
  const trial: RoomBoard = {
    cards: board.cards,
    connections: board.connections.map((candidate) =>
      candidate.id === conn.id
        ? { ...candidate, polarity: 'helps', meta: { ...candidate.meta, aiParticipant: { model: 'capacity-probe' } } }
        : candidate,
    ),
  }
  return roomParticipants(trial, ask).length > MAX_DEBATE_PARTICIPANTS
}
