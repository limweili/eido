export type RestartHold = 'text' | 'file'

type UnsentTexts = Readonly<{ read: () => readonly string[]; outOfView?: () => string | undefined }>

const unsent = new Set<UnsentTexts>()
const unsaved = new Set<() => boolean>()
let fileOperations = 0

const typed = ({ read }: UnsentTexts) => read().filter((text) => text.trim())

export function holdUnsentText(
  read: UnsentTexts['read'],
  outOfView?: UnsentTexts['outOfView'],
): () => void {
  const entry = { read, outOfView }
  unsent.add(entry)
  return () => { unsent.delete(entry) }
}

export function holdUnsavedChange(isUnsaved: () => boolean): () => void {
  const entry = () => isUnsaved()
  unsaved.add(entry)
  return () => { unsaved.delete(entry) }
}

export function unsentTexts(): string[] {
  return [...unsent].flatMap(typed)
}

export function unsentTextOutOfView(): string | undefined {
  return [...unsent].map(({ outOfView }) => outOfView?.()).find(Boolean)
}

export function duringFileOperation<T>(work: () => Promise<T>): Promise<T> {
  const operation = work()
  fileOperations += 1
  const end = () => { fileOperations -= 1 }
  operation.then(end, end)
  return operation
}

export function restartHold(): RestartHold | undefined {
  if (fileOperations > 0) return 'file'
  return unsentTexts().length > 0 || [...unsaved].some((isUnsaved) => isUnsaved()) ? 'text' : undefined
}
