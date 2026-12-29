import { graphIndexForBoard, type BoardGraphIndex } from '../graphIndex'
import type { SavedBoard } from '../types'
import { settingsWithResolvedBoardAiSettings } from './aiSettings'
import { aiSettingsOfBoard } from './leftBoardAiSettings'
import { closedBoard } from './profileSession'
import { shared } from './sharedState'
import type { Settings } from './types'

export type ReadBoard = Readonly<{ board: SavedBoard; graph: BoardGraphIndex; settings: Settings }>

export function readBoard(ideaId: string | null): ReadBoard | undefined {
  const state = shared.useGraph!.getState()
  if (state.currentIdeaId === ideaId) {
    return { board: state.snapshot(), graph: state.graph(), settings: state.settings }
  }
  const board = closedBoard(ideaId)
  if (!board || ideaId === null) return undefined
  const aiSettings = aiSettingsOfBoard(ideaId, board)
  if (!aiSettings) return undefined
  return {
    board: aiSettings === board.aiSettings ? board : { ...board, aiSettings },
    graph: graphIndexForBoard(board),
    settings: settingsWithResolvedBoardAiSettings(state.settings, aiSettings),
  }
}
