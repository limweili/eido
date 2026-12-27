import type { SavedBoard } from './types'

const RUN_PROGRESS_PARTS: ReadonlySet<string> = new Set(['outputs', 'runs', 'updatedAt'])

export function editClosedBoard(
  board: SavedBoard,
  mutate: (board: SavedBoard) => SavedBoard | null,
): SavedBoard | null {
  const untouched = new Set<string>(Object.keys(board))
  const editable = {} as SavedBoard
  for (const [part, value] of Object.entries(board)) {
    const replacePart = (next: unknown) => {
      untouched.delete(part)
      Object.defineProperty(editable, part, { value: next, configurable: true, enumerable: true, writable: true })
      return next
    }
    Object.defineProperty(editable, part, {
      get: () => replacePart(structuredClone(value)),
      set: replacePart,
      configurable: true,
      enumerable: true,
    })
  }
  const edited = mutate(editable)
  if (edited !== editable) return edited
  return Object.fromEntries(Object.keys(edited).map((part) => {
    const key = part as keyof SavedBoard
    return [part, untouched.has(part) ? board[key] : edited[key]]
  })) as unknown as SavedBoard
}

export function onlyRunProgressChanged(base: SavedBoard, next: SavedBoard): boolean {
  return Object.keys({ ...base, ...next }).every((part) => (
    RUN_PROGRESS_PARTS.has(part) || base[part as keyof SavedBoard] === next[part as keyof SavedBoard]
  ))
}
