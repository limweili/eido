import type { Patch } from 'immer'
import { stableStringify } from '../../shared/stableHash'
import type { BoardCommitState, BoardPatch, PatchUndoEntry } from '../commitFunnel'
import type { Card, Output, OutputVersion } from '../types'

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

function onLiveItem(board: BoardCommitState, patch: BoardPatch, isApplied: boolean): BoardPatch | [] {
  const [collection, index, ...rest] = patch.path
  if (patch.itemId === undefined) return patch
  const items = board[collection as keyof BoardCommitState] as Item[]
  const liveIndex = items.findIndex((item) => item.id === patch.itemId)
  const addsItem = !rest.length && patch.op === (isApplied ? 'add' : 'remove')
  if (addsItem !== liveIndex < 0) return []
  return addsItem || liveIndex === index ? patch : { ...patch, path: [collection!, liveIndex, ...rest] }
}

function onLiveVersion(board: BoardCommitState, patch: BoardPatch, isApplied: boolean): BoardPatch | [] {
  if (patch.versionId === undefined) return patch
  const [collection, index, field, , ...rest] = patch.path
  const versions = board.outputs[index as number]?.versions ?? []
  const liveIndex = versions.findIndex(({ id }) => id === patch.versionId)
  if (liveIndex >= 0) return { ...patch, path: [collection!, index!, field!, liveIndex, ...rest] }
  return isApplied && (patch.op !== 'add' || rest.length) ? [] : patch
}

const pathKey = (patch: Patch) => patch.path.join('/')

function hasGroup(cards: unknown, cardId: string): boolean {
  return [cards].flat().some((card) => (card as Card | undefined)?.id === cardId)
}

const isWhole = ({ provisional, accepted }: OutputVersion) => !provisional || accepted

function laterSummaries(step: Output, live: Output): Output | undefined {
  const own = new Set(step.versions.map(({ id }) => id))
  const versions = live.versions.filter((version) => !own.has(version.id) && isWhole(version))
  if (!versions.length) return undefined
  const chosen = versions.find(({ id }) => id === live.chosenVersionId) ?? versions[versions.length - 1]!
  return { ...live, versions, chosenVersionId: chosen.id }
}

function summariesAfterStep(board: BoardCommitState, entry: PatchUndoEntry, step: Output, live: Output): Output | undefined {
  const isGroup = board.cards.some(({ id, kind }) => id === live.resultCardId && kind === 'group')
  const addedGroup = entry.forwardPatches.some(({ path, value }) => path[0] === 'cards' && hasGroup(value, live.resultCardId))
  return isGroup && !addedGroup ? laterSummaries(step, live) : undefined
}

function summariesKeptInList(board: BoardCommitState, entry: PatchUndoEntry, patch: Patch, from: unknown): Output[] | undefined {
  const [step, left] = [from, patch.value].map((value) => itemsById(value) as Map<string, Output> | null)
  if (!step || !left) return undefined
  const kept = new Map(board.outputs.flatMap((live) => {
    const removed = left.has(live.id) ? undefined : step.get(live.id)
    const summaries = removed && summariesAfterStep(board, entry, removed, live)
    return summaries ? [[live.id, summaries] as const] : []
  }))
  if (!kept.size) return undefined
  const others = replayChange(from, patch.value, board.outputs).live as Output[]
  return [...others, ...kept.values()]
}

function summaryKeptOnUndo(board: BoardCommitState, entry: PatchUndoEntry, patch: Patch, from: unknown): unknown {
  const [collection, index, field] = patch.path
  if (collection !== 'outputs') return undefined
  if (index === undefined) return summariesKeptInList(board, entry, patch, from)
  const output = board.outputs[index as number]
  if (!output) return undefined
  if (field === 'chosenVersionId') {
    const isGroup = board.cards.some(({ id, kind }) => id === output.resultCardId && kind === 'group')
    const chosen = output.versions.find(({ id }) => id === output.chosenVersionId)
    return isGroup && chosen && chosen.id !== from && isWhole(chosen) ? chosen.id : undefined
  }
  const isStepsOutput = patch.path.length === 2 && patch.value === undefined && (from as Item | undefined)?.id === output.id
  return isStepsOutput ? summariesAfterStep(board, entry, from as Output, output) : undefined
}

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
    [own]: recordedEntry[own].flatMap((patch) => onLiveItem(board, patch, true)).flatMap((patch) => onLiveVersion(board, patch, true)),
    [opposite]: recordedEntry[opposite].flatMap((patch) => onLiveItem(board, patch, false)).flatMap((patch) => onLiveVersion(board, patch, false)),
  }
  const recorded = new Map(entry[opposite].map((patch) => [pathKey(patch), patch]))
  const undone = new Map<string, Patch>()
  const kept = new Map<string, Patch>()

  const patches = entry[own].map((patch) => {
    const key = pathKey(patch)
    const counterpart = recorded.get(key)
    if (!counterpart) return patch
    const from: unknown = counterpart.value
    const inList = typeof patch.path[patch.path.length - 1] === 'number'
    const live = valueAt(board, patch.path)
    if (inList && (live as Item | undefined)?.id !== (from as Item | undefined)?.id) return patch
    const summary = direction === 'undo' ? summaryKeptOnUndo(board, entry, patch, from) : undefined
    if (summary !== undefined) {
      const replay = { ...patch, op: 'replace' as const, value: summary }
      kept.set(key, replay)
      undone.set(key, { ...counterpart, op: 'replace', value: live })
      return replay
    }
    const change = replayChange(from, patch.value, live)
    undone.set(key, withValue(counterpart, change.undone))
    return withValue(patch, change.live)
  })
  const refreshed = entry[opposite].map((patch) => undone.get(pathKey(patch)) ?? patch)
  const replayed = entry[own].map((patch) => kept.get(pathKey(patch)) ?? patch)
  return { patches, entry: { ...entry, [own]: replayed, [opposite]: refreshed } }
}

export function withoutMissingGroups(cards: readonly Card[]): readonly Card[] {
  const cardIds = new Set(cards.map((card) => card.id))
  return cards.map((card) => {
    if (card.groupId === undefined || cardIds.has(card.groupId)) return card
    const { groupId: _groupId, ...ungrouped } = card
    return ungrouped
  })
}
