import { enablePatches, setAutoFreeze, produceWithPatches, applyPatches, castDraft, current, isDraft, type Patch } from 'immer'
import { newId } from '../shared/ids'
import type { HistoryEntry } from './history'
import type {
  Card,
  CompactionSummary,
  Connection,
  Highlight,
  HighlightTag,
  IntentLogEvent,
  IntentLogEventDraft,
  Output,
  RunRecord,
} from './types'

enablePatches()
setAutoFreeze(false)

export const UNDO_RING_LIMIT = 100

export type BoardCommitState = {
  cards: Card[]
  connections: Connection[]
  outputs: Output[]
  runs: RunRecord[]
  highlights: Highlight[]
  highlightTags: HighlightTag[]
  compactionSummaries: CompactionSummary[]
}

export type CommitResult = { commitId: string | null; changed: boolean }

export type CommitHistory = 'user' | 'external' | 'ending'

export type BoardPatch = Patch & { itemId?: string }

export type PatchUndoEntry = {
  kind: 'patches'
  id: string
  commitId: string
  label: string
  createdAt: string
  inversePatches: BoardPatch[]
  forwardPatches: BoardPatch[]
  highlightsBeforeReplay?: Highlight[]
}

export type StepSide = { items: Map<string, unknown>; order: string[] }

export type CollectionStep = { before: StepSide; after: StepSide }

export type BoardStep = Partial<Record<keyof BoardCommitState, CollectionStep>>

export type AgentUndoEntry = {
  kind: 'agent'
  id: string
  commitId?: undefined
  label: string
  createdAt: string
  step: BoardStep
}

export type UndoEntry = HistoryEntry | PatchUndoEntry | AgentUndoEntry

export function isAgentUndoEntry(entry: UndoEntry): entry is AgentUndoEntry {
  return 'kind' in entry && entry.kind === 'agent'
}

export function isPatchUndoEntry(entry: UndoEntry): entry is PatchUndoEntry {
  return 'kind' in entry && entry.kind === 'patches'
}

function sameItems(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

export function keepUnchangedCollections<T extends object>(base: T, next: T): T {
  const kept: Partial<T> = {}
  for (const collection of Object.keys(next) as (keyof T)[]) {
    const before = base[collection]
    const after = next[collection]
    if (before !== after && Array.isArray(before) && Array.isArray(after) && sameItems(before, after)) {
      kept[collection] = before
    }
  }
  return Object.keys(kept).length ? { ...next, ...kept } : next
}

export function captureCommitPatches<T extends object>(
  base: T,
  updater: (draft: T) => void,
): { next: T; forwardPatches: Patch[]; inversePatches: Patch[] } {
  const [next, forwardPatches, inversePatches] = produceWithPatches(base, updater)
  return { next: keepUnchangedCollections(base, next), forwardPatches, inversePatches }
}

function sameContent(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== 'object' || typeof right !== 'object' || !left || !right) return false
  const prototype: unknown = Object.getPrototypeOf(left)
  if (prototype !== Object.getPrototypeOf(right)) return false
  if (prototype !== Object.prototype && prototype !== Array.prototype) return false
  if (Array.isArray(left) && left.length !== (right as unknown[]).length) return false
  const leftFields = Object.entries(left)
  const rightFields = Object.entries(right)
  return leftFields.length === rightFields.length && leftFields.every(([key, value], index) => (
    key === rightFields[index]![0] && sameContent(value, rightFields[index]![1])
  ))
}

function idOf(item: unknown): unknown {
  return (item as { id?: unknown } | null | undefined)?.id
}

function keepEqualItems<T extends object>(base: T, next: T): T {
  const kept = { ...next }
  for (const collection of Object.keys(next) as (keyof T)[]) {
    const before: unknown = base[collection]
    const after: unknown = next[collection]
    if (before === after || !Array.isArray(before) || !Array.isArray(after)) continue
    const liveById = new Map<unknown, unknown>(before.map((item) => [idOf(item), item]))
    kept[collection] = after.map((item: unknown) => {
      const live = liveById.get(idOf(item))
      return sameContent(live, item) ? live : item
    }) as T[keyof T]
  }
  return keepUnchangedCollections(base, kept)
}

export function applyRingPatches<T extends object>(base: T, patches: Patch[]): T {
  return keepEqualItems(base, applyPatches(base, patches))
}

const ACTOR_ID_KEY = 'eido-v3-actor-id'
let sessionActorId: string | null = null

export function getActorId(): string {
  if (sessionActorId) return sessionActorId
  try {
    const existing = localStorage.getItem(ACTOR_ID_KEY)
    if (existing) {
      sessionActorId = existing
      return existing
    }
    const fresh = newId('actor')
    localStorage.setItem(ACTOR_ID_KEY, fresh)
    sessionActorId = fresh
    return fresh
  } catch {
    sessionActorId = newId('actor')
    return sessionActorId
  }
}

export function withItemIds(board: BoardCommitState, patches: readonly Patch[]): BoardPatch[] {
  return patches.map((patch) => {
    const [collection, index] = patch.path
    if (patch.path.length < 3) return patch
    const itemId = idOf(board[collection as keyof BoardCommitState]?.[index as number])
    return typeof itemId === 'string' ? { ...patch, itemId } : patch
  })
}

export type EventStampContext = {
  commitId: string
  actorId: string
  clientTxnId: string
  at: string
  ideaId?: string
  retainedEvents: IntentLogEvent[]
}

export function stampIntentEvents(
  drafts: IntentLogEventDraft[],
  ctx: EventStampContext,
): IntentLogEvent[] {
  const baseSeq = ctx.retainedEvents.reduce(
    (maximum, event) =>
      typeof event.seq === 'number' && Number.isFinite(event.seq) ? Math.max(maximum, event.seq) : maximum,
    0,
  )
  const lastAt = ctx.retainedEvents[ctx.retainedEvents.length - 1]?.at
  const at = lastAt !== undefined && lastAt > ctx.at ? lastAt : ctx.at
  return drafts.map(
    (draft, index) =>
      ({
        ...draft,
        id: newId('evt'),
        at,
        ...(ctx.ideaId ? { ideaId: ctx.ideaId } : {}),
        commitId: ctx.commitId,
        actorId: ctx.actorId,
        clientTxnId: ctx.clientTxnId,
        seq: baseSeq + index + 1,
      }) as IntentLogEvent,
  )
}

export function readDraftArray<T>(items: T[]): readonly T[] {
  return isDraft(items) ? current<T[]>(castDraft(items)) : items
}

export function findDraftItem<T>(items: T[], matches: (item: T) => unknown): T | undefined {
  const index = readDraftArray(items).findIndex(matches)
  return index === -1 ? undefined : items[index]
}

export function assignStructuralCardChanges(draftCards: Card[], nextCards: Card[]): void {
  if (draftCards.length !== nextCards.length) {
    throw new Error('assignStructuralCardChanges expects an id-aligned next array (no adds/removes)')
  }
  const before = readDraftArray(draftCards)
  for (let i = 0; i < before.length; i += 1) {
    if (before[i] === nextCards[i]) continue
    const current = draftCards[i]
    const next = nextCards[i]
    if (current.id !== next.id) {
      throw new Error('assignStructuralCardChanges expects an id-aligned next array (no reorders)')
    }
    if (current.position.x !== next.position.x || current.position.y !== next.position.y) {
      current.position = { x: next.position.x, y: next.position.y }
    }
    const sizeChanged =
      current.size !== next.size &&
      (current.size?.width !== next.size?.width || current.size?.height !== next.size?.height)
    if (sizeChanged) {
      if (next.size) current.size = { width: next.size.width, height: next.size.height }
      else delete current.size
    }
    if (current.groupId !== next.groupId) {
      if (next.groupId === undefined) delete current.groupId
      else current.groupId = next.groupId
    }
  }
}
