import type { StoreApi } from 'zustand'
import type { GraphState } from '../store'
import type { BoardAiSettings, SavedBoard } from '../types'
import { boardAiSettingsFrom } from './aiSettings'

const shownWhenLeft = new Map<string, BoardAiSettings>()

export function rememberAiSettingsOfLeftBoards(graph: Pick<StoreApi<GraphState>, 'subscribe'>): void {
  graph.subscribe(({ currentIdeaId: opened }, { currentIdeaId: left, settings }) => {
    if (opened === left) return
    if (left) shownWhenLeft.set(left, boardAiSettingsFrom(settings))
    if (opened) shownWhenLeft.delete(opened)
  })
}

export function forgetAiSettingsOfLeftBoards(ideaId?: string): void {
  if (ideaId === undefined) shownWhenLeft.clear()
  else shownWhenLeft.delete(ideaId)
}

export function aiSettingsOfBoard(ideaId: string, board: SavedBoard): BoardAiSettings | undefined {
  return board.aiSettings ?? shownWhenLeft.get(ideaId)
}
