import type { Patch } from 'immer'
import type { BoardCommitState } from './commitFunnel'
import { samePosition, sameSize } from './history'
import type { Card } from './types'

export type BoardChangeCollection = {
  added?: string[]
  updated?: string[]
  removed?: string[]
}

export type BoardChangeCardAspect = 'position' | 'size' | 'content' | 'grouping' | 'layer' | 'order'

export type BoardChange = {
  cards?: BoardChangeCollection
  connections?: BoardChangeCollection
  outputs?: BoardChangeCollection
  runs?: BoardChangeCollection
  cardAspects?: BoardChangeCardAspect[]
}

export type BoardChangeSource = 'commit' | 'progress' | 'undo' | 'redo' | 'external-authority'

export type BoardChangeEmission = {
  seq: number
  source: BoardChangeSource
  change: BoardChange
  commitId?: string
  targetCommitId?: string
  label?: string
}

function collectionChange<T extends { id: string }>(
  before: T[],
  after: T[],
  touchedIds: Set<string>,
  onUpdate?: (previous: T, next: T) => void,
  onReorder?: () => void,
): BoardChangeCollection | undefined {
  if (before === after && !touchedIds.size) return undefined
  const common = Math.min(before.length, after.length)
  if (!touchedIds.size) {
    let i = 0
    while (i < common && before[i].id === after[i].id) i++
    if (i === common) {
      const updated: string[] = []
      for (let index = 0; index < common; index++) {
        if (before[index] === after[index]) continue
        updated.push(after[index].id)
        onUpdate?.(before[index], after[index])
      }
      if (!updated.length && before.length === after.length) return undefined
      return {
        added: after.length > common ? after.slice(common).map((item) => item.id) : undefined,
        updated: updated.length ? updated : undefined,
        removed: before.length > common ? before.slice(common).map((item) => item.id) : undefined,
      }
    }
  }

  const beforeById = new Map<string, T>()
  const afterById = new Map<string, T>()
  const moved: string[] = []
  let beforeEnd = before.length
  let afterEnd = after.length
  if (beforeEnd !== afterEnd) {
    while (beforeEnd && afterEnd && before[beforeEnd - 1] === after[afterEnd - 1]) {
      if (touchedIds.has(before[beforeEnd - 1].id)) break
      beforeEnd--
      afterEnd--
    }
  }
  for (let i = 0; i < Math.max(beforeEnd, afterEnd); i++) {
    const previous = i < beforeEnd ? before[i] : undefined
    const next = i < afterEnd ? after[i] : undefined
    if (previous && previous === next && !touchedIds.has(previous.id)) continue
    if (previous) beforeById.set(previous.id, previous)
    if (next) afterById.set(next.id, next)
    if (onReorder && before.length === after.length && next && next.id !== previous?.id) {
      moved.push(next.id)
    }
  }
  const added: string[] = []
  const removed: string[] = []
  const updated: string[] = []

  for (const id of afterById.keys()) {
    if (!beforeById.has(id)) added.push(id)
  }
  for (const [id, previous] of beforeById) {
    const next = afterById.get(id)
    if (!next) removed.push(id)
    else if (next !== previous) touchedIds.add(id)
  }
  if (moved.length && !added.length && !removed.length) {
    onReorder?.()
    for (const id of moved) touchedIds.add(id)
  }
  for (const id of touchedIds) {
    const previous = beforeById.get(id)
    const next = afterById.get(id)
    if (previous && next) {
      updated.push(id)
      onUpdate?.(previous, next)
    }
  }

  if (!added.length && !updated.length && !removed.length) return undefined
  return {
    added: added.length ? added : undefined,
    updated: updated.length ? updated : undefined,
    removed: removed.length ? removed : undefined,
  }
}

function cardAspectForPath(pathPart: unknown): BoardChangeCardAspect {
  if (pathPart === 'position') return 'position'
  if (pathPart === 'size') return 'size'
  if (pathPart === 'groupId') return 'grouping'
  if (pathPart === 'zIndex') return 'layer'
  return 'content'
}

const PLACEMENT_FIELDS: ReadonlySet<string> = new Set(['position', 'size', 'groupId', 'zIndex'])

function contentReplaced(before: Card, after: Card): boolean {
  return Object.keys({ ...before, ...after }).some((field) => (
    !PLACEMENT_FIELDS.has(field)
    && before[field as keyof Card] !== after[field as keyof Card]
  ))
}

function addCardAspects(aspects: Set<BoardChangeCardAspect>, before: Card, after: Card) {
  const moved = !samePosition(before.position, after.position)
  const resized = !sameSize(before.size, after.size)
  const regrouped = before.groupId !== after.groupId
  const restacked = before.zIndex !== after.zIndex
  if (moved) aspects.add('position')
  if (resized) aspects.add('size')
  if (regrouped) aspects.add('grouping')
  if (restacked) aspects.add('layer')
  if (before === after) return
  const placed = moved || resized || regrouped || restacked
  if (!placed || contentReplaced(before, after)) aspects.add('content')
}

function itemAt<T>(items: T[], index: unknown): T | undefined {
  return typeof index === 'number' ? items[index] : undefined
}

export function deriveBoardChange(
  before: BoardCommitState,
  after: BoardCommitState,
  patches: Patch[],
): BoardChange | null {
  const touched = {
    cards: new Set<string>(),
    connections: new Set<string>(),
    outputs: new Set<string>(),
    runs: new Set<string>(),
  }
  const cardAspects = new Set<BoardChangeCardAspect>()

  for (const patch of patches) {
    const [collection, index, field] = patch.path
    if (collection === 'cards') {
      const beforeCard = itemAt(before.cards, index)
      const afterCard = itemAt(after.cards, index)
      const id = afterCard?.id ?? beforeCard?.id
      if (id) touched.cards.add(id)
      if (field !== undefined) cardAspects.add(cardAspectForPath(field))
    } else if (collection === 'connections') {
      const id = itemAt(after.connections, index)?.id ?? itemAt(before.connections, index)?.id
      if (id) touched.connections.add(id)
    } else if (collection === 'outputs') {
      const id = itemAt(after.outputs, index)?.id ?? itemAt(before.outputs, index)?.id
      if (id) touched.outputs.add(id)
    } else if (collection === 'runs') {
      const id = itemAt(after.runs, index)?.id ?? itemAt(before.runs, index)?.id
      if (id) touched.runs.add(id)
    }
  }

  const change: BoardChange = {
    cards: collectionChange(before.cards, after.cards, touched.cards, (previous, next) => {
      addCardAspects(cardAspects, previous, next)
    }, () => {
      cardAspects.add('layer')
      cardAspects.add('order')
    }),
    connections: collectionChange(before.connections, after.connections, touched.connections),
    outputs: collectionChange(before.outputs, after.outputs, touched.outputs),
    runs: collectionChange(before.runs, after.runs, touched.runs),
  }
  if (cardAspects.size) change.cardAspects = [...cardAspects]

  return change.cards || change.connections || change.outputs || change.runs ? change : null
}
