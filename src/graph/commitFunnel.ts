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

export type PatchUndoEntry = {
  kind: 'patches'
  id: string
  commitId: string
  label: string
  createdAt: string
  inversePatches: Patch[]
  forwardPatches: Patch[]
}

export type UndoEntry = HistoryEntry | PatchUndoEntry

export function isPatchUndoEntry(entry: UndoEntry): entry is PatchUndoEntry {
  return 'kind' in entry && entry.kind === 'patches'
}

function sameItems(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

function keepUnchangedCollections<T extends object>(base: T, next: T): T {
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

function restoreItems(live: readonly unknown[], recorded: readonly unknown[]): unknown[] {
  const unchanged = new Set(live)
  const changed = recorded.filter((item) => !unchanged.has(item))
  const copies = applyPatches<{ items: unknown[] }>(
    { items: [] },
    [{ op: 'replace', path: ['items'], value: changed }],
  ).items
  let nextCopy = 0
  return recorded.map((item) => unchanged.has(item) ? item : copies[nextCopy++])
}

export function applyRingPatches<T extends object>(base: T, patches: Patch[]): T {
  let state = base
  let pending: Patch[] = []
  for (const patch of patches) {
    const collection = patch.path[0] as keyof T
    if (patch.op !== 'replace' || patch.path.length !== 1 || !Array.isArray(patch.value)) {
      pending.push(patch)
      continue
    }
    if (pending.length) state = applyPatches(state, pending)
    pending = []
    const live = state[collection]
    state = {
      ...state,
      [collection]: restoreItems(Array.isArray(live) ? live : [], patch.value),
    }
  }
  if (pending.length) state = applyPatches(state, pending)
  return keepUnchangedCollections(base, state)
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
  return drafts.map(
    (draft, index) =>
      ({
        ...draft,
        id: newId('evt'),
        at: ctx.at,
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
