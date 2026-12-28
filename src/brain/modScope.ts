import type { Card, SavedBoard } from '../graph/types'

const flat = (label: string) => label.replace(/\s+/g, ' ').trim()

export function quotedNames(labels: readonly string[]): string {
  const names = [...new Set(labels.map(flat).filter(Boolean))].map((label) => `"${label}"`)
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

export function modScope(
  board: Pick<SavedBoard, 'connections'>,
  mod: Pick<Card, 'id' | 'groupId'>,
  wholeIds: ReadonlySet<string>,
  labels: ReadonlyMap<string, string>,
): string | undefined {
  const wired = board.connections
    .filter((wire) => wire.from.cardId === mod.id && wire.role === 'modifies' && wire.polarity === 'helps')
    .map((wire) => wire.to.cardId)
    .filter((id) => wholeIds.has(id) || labels.has(id))
  const targets = wired.length || !mod.groupId ? wired : [mod.groupId]
  if (targets.some((id) => wholeIds.has(id))) return undefined
  return quotedNames(targets.flatMap((id) => labels.get(id) ?? [])) || undefined
}
