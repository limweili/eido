import type { SavedBoard } from './types'

export type BackgroundBoardPart = 'outputs' | 'runs'

export type BackgroundBoardMutation = ((board: SavedBoard) => SavedBoard | null) & Readonly<{
  editsInPlace?: readonly BackgroundBoardPart[]
}>

export function editingOnly(
  editsInPlace: readonly BackgroundBoardPart[],
  mutate: (board: SavedBoard) => SavedBoard | null,
): BackgroundBoardMutation {
  return Object.assign((board: SavedBoard) => mutate(board), { editsInPlace })
}

export function copyForBackgroundMutation(
  board: SavedBoard,
  { editsInPlace }: BackgroundBoardMutation,
): SavedBoard {
  if (!editsInPlace) return structuredClone(board)
  const copy = { ...board }
  if (editsInPlace.includes('outputs')) copy.outputs = structuredClone(board.outputs)
  if (editsInPlace.includes('runs')) copy.runs = structuredClone(board.runs)
  return copy
}
