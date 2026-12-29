import type { Patch } from 'immer'
import { stableStringify } from '../../shared/stableHash'
import type { BoardCommitState, BoardPatch, PatchUndoEntry } from '../commitFunnel'
import type { Card } from '../types'

type Item = { id: string }
type Fields = Record<string, unknown>
type Replay<T = unknown> = { live: T; undone: T }

function isFields(value: unknown): value is Fields {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isItem(value: unknown): value is Item {
  return isFields(value) && typeof value.id === 'string'
}

export type ItemsById = Map<string, Item>

export function itemsById(value: unknown): ItemsById | null {
  if (value === undefined) return new Map()
  if (!Array.isArray(value) || !value.every(isItem)) return null
  const byId = new Map(value.map((item) => [item.id, item]))
  return byId.size === value.length ? byId : null
}

function replayItems(from: Map<string, Item>, to: Map<string, Item>, live: Map<string, Item>): Replay<Item[]> {
  const changed = new Map<string, Item>()
  const sameOrder = stableStringify([...from.keys()]) === stableStringify([...to.keys()])
  const order = sameOrder ? live.keys() : new Set([...to.keys(), ...live.keys()])
  return {
    live: [...order].flatMap((id) => {
      const before = from.get(id)
      const item = to.get(id)
      const current = live.get(id)
      if (!item) return before ? [] : current!
      if (!before) return item
      if (!current) return []
      const change = replayChange(before, item, current) as Replay<Item>
      changed.set(id, change.undone)
      return change.live
    }),
    undone: [...from].flatMap(([id, item]) => (
      to.has(id) ? changed.get(id) ?? item : live.get(id) ?? []
    )),
  }
}

function replayFields(from: Fields, to: Fields, live: Fields): Replay<Fields> {
  const next = { ...live }
  const undone = { ...from }
  for (const field of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const change = replayChange(from[field], to[field], live[field])
    if (change.live === undefined) delete next[field]
    else next[field] = change.live
    if (change.undone === undefined) delete undone[field]
    else undone[field] = change.undone
  }
  return { live: next, undone }
}

export function replayChange(from: unknown, to: unknown, live: unknown): Replay {
  if (from === to) return { live, undone: from }
  if (isFields(from) && isFields(to) && isFields(live) && from.id === to.id && from.id === live.id) {
    return replayFields(from, to, live)
  }
  const items = [from, to, live].map(itemsById)
  if (Array.isArray(live) && items.every((list) => list !== null)) {
    const [fromItems, toItems, liveItems] = items as Map<string, Item>[]
    const change = replayItems(fromItems!, toItems!, liveItems!)
    return {
      live: to === undefined && !change.live.length ? undefined : change.live,
      undone: change.undone,
    }
  }
  if (stableStringify(from) === stableStringify(to)) return { live, undone: from }
  return { live: to, undone: live }
}

function valueAt(board: BoardCommitState, path: Patch['path']): unknown {
  return path.reduce<unknown>((value, part) => (value as Fields | undefined)?.[part], board)
}

function withValue({ value: _value, ...patch }: BoardPatch, value: unknown): BoardPatch {
  if (value === undefined) return { ...patch, op: 'remove' }
  return { ...patch, op: patch.op === 'remove' ? 'replace' : patch.op, value }
}

function onLiveItem(board: BoardCommitState, patch: BoardPatch): BoardPatch | [] {
  const [collection, index, ...rest] = patch.path
  if (patch.itemId === undefined) return patch
  const items = board[collection as keyof BoardCommitState] as Item[]
  if (items[index as number]?.id === patch.itemId) return patch
  const liveIndex = items.findIndex((item) => item.id === patch.itemId)
  return liveIndex < 0 ? [] : { ...patch, path: [collection!, liveIndex, ...rest] }
}

const pathKey = (patch: Patch) => patch.path.join('/')

export function replayStepOnLiveBoard(
  board: BoardCommitState,
  recordedEntry: PatchUndoEntry,
  direction: 'undo' | 'redo',
): { patches: Patch[]; entry: PatchUndoEntry } {
  const [own, opposite] = direction === 'undo'
    ? ['inversePatches', 'forwardPatches'] as const
    : ['forwardPatches', 'inversePatches'] as const
  const entry = {
    ...recordedEntry,
    [own]: recordedEntry[own].flatMap((patch) => onLiveItem(board, patch)),
    [opposite]: recordedEntry[opposite].flatMap((patch) => onLiveItem(board, patch)),
  }
  const recorded = new Map(entry[opposite].map((patch) => [pathKey(patch), patch]))
  const undone = new Map<string, Patch>()

  const patches = entry[own].map((patch) => {
    const key = pathKey(patch)
    const counterpart = recorded.get(key)
    if (!counterpart) return patch
    const from: unknown = counterpart.value
    const inList = typeof patch.path[patch.path.length - 1] === 'number'
    const live = valueAt(board, patch.path)
    if (inList && (live as Item | undefined)?.id !== (from as Item | undefined)?.id) return patch
    const change = replayChange(from, patch.value, live)
    undone.set(key, withValue(counterpart, change.undone))
    return withValue(patch, change.live)
  })
  const refreshed = entry[opposite].map((patch) => undone.get(pathKey(patch)) ?? patch)
  return { patches, entry: { ...entry, [opposite]: refreshed } }
}

export function withoutMissingGroups(cards: readonly Card[]): readonly Card[] {
  const cardIds = new Set(cards.map((card) => card.id))
  return cards.map((card) => {
    if (card.groupId === undefined || cardIds.has(card.groupId)) return card
    const { groupId: _groupId, ...ungrouped } = card
    return ungrouped
  })
}
