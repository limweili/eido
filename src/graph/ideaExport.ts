import type { IdeaExport, IdeaSummary, SavedBoard } from './types'
import { withoutBoardDeviceState } from '../persistence/cardDeviceState'

export const serializeIdeaExport = (
  idea: IdeaSummary,
  board: SavedBoard,
): string =>
  JSON.stringify(
    { version: 1, exportedAt: new Date().toJSON(), idea, board: withoutBoardDeviceState(board) } satisfies IdeaExport,
    null,
    2,
  )
