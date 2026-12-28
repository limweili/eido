import type { SavedBoard } from './types'

const RUN_PROGRESS_PARTS: ReadonlySet<string> = new Set(['outputs', 'runs', 'updatedAt'])

export function editClosedBoard(
  board: SavedBoard,
  mutate: (board: SavedBoard) => SavedBoard | null,
): SavedBoard | null {
  const editable = {} as SavedBoard
  for (const [part, value] of Object.entries(board)) {
    const replacePart = (next: unknown) => {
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
  const original = Object.getOwnPropertyDescriptors(editable)
  const edited = mutate(editable)
  if (edited !== editable) return edited
  return Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(edited)).map(([name, { get }]) => {
    const part = name as keyof SavedBoard
    return [part, get && get === original[part]?.get ? board[part] : edited[part]]
  })) as unknown as SavedBoard
}

export function onlyRunProgressChanged(base: SavedBoard, next: SavedBoard): boolean {
  return Object.keys({ ...base, ...next }).every((part) => (
    RUN_PROGRESS_PARTS.has(part) || base[part as keyof SavedBoard] === next[part as keyof SavedBoard]
  ))
}
