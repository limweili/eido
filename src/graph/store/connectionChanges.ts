import type { Connection, ConnectionPolarity } from '../types'
import type { SetGraph, GetGraph } from './types'
import type { BoardCommits } from './boardCommits'
import { cloneForLog } from './cardHelpers'

const CONNECT_PULSE_RETIRE_MS = 1100
const POLARITY_FLIP_RETIRE_MS = 350
let connectionFeelSeq = 0

export function createConnectionChanges(
  set: SetGraph,
  get: GetGraph,
  { commit }: BoardCommits,
) {
  const commitConnectionReplacement = (label: string, before: Connection, after: Connection) =>
    commit(
      label,
      (draft, base) => {
        draft.connections = base.connections.map((connection) =>
          connection.id === before.id ? after : connection,
        )
      },
      [
        {
          type: 'connection.changed',
          connectionId: before.id,
          data: { before: cloneForLog(before), after: cloneForLog(after) },
        },
      ],
    )

  const beginConnectionPulse = (connectionId: string) => {
    const seq = ++connectionFeelSeq
    set({ connectionPulse: { connectionId, seq } })
    setTimeout(() => get().clearConnectionPulse(seq), CONNECT_PULSE_RETIRE_MS)
  }

  const beginConnectionFlip = (connectionId: string, fromPolarity: ConnectionPolarity) => {
    const seq = ++connectionFeelSeq
    set({ connectionFlip: { connectionId, fromPolarity, seq } })
    setTimeout(() => get().clearConnectionFlip(seq), POLARITY_FLIP_RETIRE_MS)
  }

  return {
    commitConnectionReplacement,
    beginConnectionPulse,
    beginConnectionFlip,
  }
}
