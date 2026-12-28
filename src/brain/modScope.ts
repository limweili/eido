import type { Card, SavedBoard } from '../graph/types'

const LINE_BREAK = /[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/

export const oneLine = (value: string) => value.split(LINE_BREAK).map((line) => line.trim()).filter(Boolean).join(' ')

export const singleLineName = (value: string) => LINE_BREAK.test(value.trim()) ? oneLine(value) : value

export const attributeText = (value: string) => oneLine(value).replace(/\s+/g, ' ')
  .replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function quotedNames(labels: readonly string[]): string {
  const names = [...new Set(labels.map(attributeText).filter(Boolean))].map((label) => `"${label}"`)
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
