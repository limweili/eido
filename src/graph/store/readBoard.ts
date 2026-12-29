import { graphIndexForBoard, type BoardGraphIndex } from '../graphIndex'
import type { SavedBoard } from '../types'
import { settingsWithResolvedBoardAiSettings } from './aiSettings'
import { closedBoard } from './profileSession'
import { shared } from './sharedState'
import type { Settings } from './types'

export type ReadBoard = Readonly<{ board: SavedBoard; graph: BoardGraphIndex; settings: Settings }>

export function readBoard(ideaId: string | null): ReadBoard | undefined {
  const state = shared.useGraph!.getState()
  if (state.currentIdeaId === ideaId) {
    return { board: state.snapshot(), graph: state.graph(), settings: state.settings }
  }
  const board = state.ideas.some(({ id }) => id === ideaId) ? closedBoard(ideaId) : undefined
  return board && {
    board,
    graph: graphIndexForBoard(board),
    settings: settingsWithResolvedBoardAiSettings(state.settings, board.aiSettings),
  }
}
