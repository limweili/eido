import type { Patch } from 'immer'
import { stableStringify } from '../../shared/stableHash'
import type { Connection } from '../types'
import {
  isPatchUndoEntry,
  type BoardCommitState,
  type PatchUndoEntry,
  type UndoEntry,
} from '../commitFunnel'
import type { CardStructuralPatch, HistoryEntry } from '../history'

const PATCH_IDENTITY_COLLECTIONS = new Set([
  'cards',
  'connections',
  'outputs',
  'runs',
  'highlights',
  'highlightTags',
  'compactionSummaries',
] as const)

type PatchIdentityCollection =
  | 'cards'
  | 'connections'
  | 'outputs'
  | 'runs'
  | 'highlights'
  | 'highlightTags'
  | 'compactionSummaries'

function patchIdentity(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const candidate = value as { id?: unknown; cardId?: unknown }
  const id = candidate.id ?? candidate.cardId
  return typeof id === 'string' ? id : undefined
}

function valueAtPath(value: unknown, path: readonly (string | number)[]): unknown {
  let current = value
  for (const part of path) {
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string | number, unknown>)[part]
  }
  return current
}

function identityItems(
  state: BoardCommitState,
  collection: PatchIdentityCollection,
): readonly unknown[] {
  return state[collection]
}

export function authorityChangedAnyBoardCollection(
  before: BoardCommitState,
  after: BoardCommitState,
): boolean {
  return [...PATCH_IDENTITY_COLLECTIONS].some((collection) => (
    stableStringify(before[collection]) !== stableStringify(after[collection])
  ))
}

function rebasePatchUndoEntry(
  entry: PatchUndoEntry,
  before: BoardCommitState,
  after: BoardCommitState,
  authoritativeBefore: BoardCommitState = before,
  authoritativeAfter: BoardCommitState = after,
  authoritativeBoardChanged = authorityChangedAnyBoardCollection(
    authoritativeBefore,
    authoritativeAfter,
  ),
): PatchUndoEntry | null {
  const identities = new Map<string, string>()
  const ambiguousIdentities = new Set<string>()
  const allPatches = [...entry.inversePatches, ...entry.forwardPatches]
  const replacesWholeCollection = allPatches.some((patch) => {
    const [collection] = patch.path
    return patch.path.length === 1
      && typeof collection === 'string'
      && PATCH_IDENTITY_COLLECTIONS.has(collection as PatchIdentityCollection)
  })
  if (replacesWholeCollection && authoritativeBoardChanged) {
    return null
  }
  for (const patch of allPatches) {
    const [collection, index] = patch.path
    if (typeof collection !== 'string'
      || !PATCH_IDENTITY_COLLECTIONS.has(collection as PatchIdentityCollection)
      || typeof index !== 'number') continue
    const key = `${collection}:${index}`
    const id = patchIdentity(patch.value)
    if (id && identities.has(key) && identities.get(key) !== id) {
      ambiguousIdentities.add(key)
      identities.delete(key)
    } else if (id && !ambiguousIdentities.has(key)) {
      identities.set(key, id)
    }
  }
  for (const patch of allPatches) {
    const [collection, index] = patch.path
    if (typeof collection !== 'string'
      || !PATCH_IDENTITY_COLLECTIONS.has(collection as PatchIdentityCollection)
      || typeof index !== 'number') continue
    const key = `${collection}:${index}`
    if (identities.has(key) || ambiguousIdentities.has(key)) continue
    const id = patchIdentity(identityItems(before, collection as PatchIdentityCollection)[index])
    if (id) identities.set(key, id)
  }

  const rebase = (patch: Patch): Patch | null => {
    const [collection, index, ...suffix] = patch.path
    if (typeof collection !== 'string'
      || !PATCH_IDENTITY_COLLECTIONS.has(collection as PatchIdentityCollection)
      || typeof index !== 'number') return patch
    const identityKey = `${collection}:${index}`
    if (ambiguousIdentities.has(identityKey)) return null
    const identity = identities.get(identityKey)
    if (!identity) return null
    const beforeItems = identityItems(before, collection as PatchIdentityCollection)
    const afterItems = identityItems(after, collection as PatchIdentityCollection)
    const beforeIndex = beforeItems.findIndex((item) => patchIdentity(item) === identity)
    const afterIndex = afterItems.findIndex((item) => patchIdentity(item) === identity)
    if (beforeIndex >= 0 && afterIndex < 0) return null
    if (beforeIndex < 0 && afterIndex >= 0) return null
    const authoritativeBeforeItems = identityItems(
      authoritativeBefore,
      collection as PatchIdentityCollection,
    )
    const authoritativeAfterItems = identityItems(
      authoritativeAfter,
      collection as PatchIdentityCollection,
    )
    const authoritativeBeforeIndex = authoritativeBeforeItems.findIndex(
      (item) => patchIdentity(item) === identity,
    )
    const authoritativeAfterIndex = authoritativeAfterItems.findIndex(
      (item) => patchIdentity(item) === identity,
    )
    if ((authoritativeBeforeIndex >= 0) !== (authoritativeAfterIndex >= 0)) return null
    if (authoritativeBeforeIndex >= 0 && authoritativeAfterIndex >= 0) {
      const beforeValue = valueAtPath(authoritativeBeforeItems[authoritativeBeforeIndex], suffix)
      const afterValue = valueAtPath(authoritativeAfterItems[authoritativeAfterIndex], suffix)
      if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) return null
    }
    const targetIndex = afterIndex >= 0 ? afterIndex : Math.min(index, afterItems.length)
    if (beforeIndex >= 0 && afterIndex >= 0) {
      const beforeValue = valueAtPath(beforeItems[beforeIndex], suffix)
      const afterValue = valueAtPath(afterItems[afterIndex], suffix)
      if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) return null
    }
    if (targetIndex === index) return patch
    return { ...patch, path: [collection, targetIndex, ...suffix] }
  }

  const inversePatches = entry.inversePatches.flatMap((patch) => {
    const rebased = rebase(patch)
    return rebased ? [rebased] : []
  })
  const forwardPatches = entry.forwardPatches.flatMap((patch) => {
    const rebased = rebase(patch)
    return rebased ? [rebased] : []
  })
  if (!inversePatches.length || !forwardPatches.length) return null
  if (inversePatches.every((patch, index) => patch === entry.inversePatches[index])
    && forwardPatches.every((patch, index) => patch === entry.forwardPatches[index])) {
    return entry
  }
  return { ...entry, inversePatches, forwardPatches }
}

function recordById<T extends { id: string }>(items: readonly T[], id: string): T | undefined {
  return items.find((item) => item.id === id)
}

function recordChangedByAuthority<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
  id: string,
): boolean {
  return stableStringify(recordById(before, id)) !== stableStringify(recordById(after, id))
}

function structuralPatchOverlapsAuthority(
  patch: CardStructuralPatch,
  before: BoardCommitState,
  after: BoardCommitState,
): boolean {
  const beforeCard = recordById(before.cards, patch.id)
  const afterCard = recordById(after.cards, patch.id)
  if (!beforeCard || !afterCard) return beforeCard !== afterCard
  if (stableStringify(patch.before.position) !== stableStringify(patch.after.position)
    && stableStringify(beforeCard.position) !== stableStringify(afterCard.position)) return true
  if (stableStringify(patch.before.size) !== stableStringify(patch.after.size)
    && stableStringify(beforeCard.size) !== stableStringify(afterCard.size)) return true
  return patch.before.groupId !== patch.after.groupId
    && beforeCard.groupId !== afterCard.groupId
}

function cardClosureChangedByAuthority(
  cardIds: ReadonlySet<string>,
  before: BoardCommitState,
  after: BoardCommitState,
): boolean {
  if ([...cardIds].some((id) => recordChangedByAuthority(before.cards, after.cards, id))) {
    return true
  }
  const connected = (state: BoardCommitState) => state.connections.filter((connection) =>
    cardIds.has(connection.from.cardId) || cardIds.has(connection.to.cardId))
  const outputs = (state: BoardCommitState) => state.outputs.filter((output) =>
    cardIds.has(output.resultCardId))
  return stableStringify(connected(before)) !== stableStringify(connected(after))
    || stableStringify(outputs(before)) !== stableStringify(outputs(after))
}

function semanticHistoryOverlapsAuthority(
  entry: HistoryEntry,
  before: BoardCommitState,
  after: BoardCommitState,
): boolean {
  const action = entry.action
  if (action.type === 'cardsUpdated') {
    return action.patches.some((patch) => structuralPatchOverlapsAuthority(patch, before, after))
  }
  if (action.type === 'cardsAdded' || action.type === 'cardsRemoved') {
    const cardIds = new Set(action.cards.map(({ item }) => item.id))
    if (cardClosureChangedByAuthority(cardIds, before, after)) return true
    if (action.cardPatches?.some((patch) => structuralPatchOverlapsAuthority(patch, before, after))) {
      return true
    }
    return (action.connections ?? []).some(({ item }) =>
      recordChangedByAuthority(before.connections, after.connections, item.id))
      || (action.outputs ?? []).some(({ item }) =>
        recordChangedByAuthority(before.outputs, after.outputs, item.id))
  }
  if (action.type === 'connectionsAdded' || action.type === 'connectionsRemoved') {
    return action.connections.some(({ item }) =>
      recordChangedByAuthority(before.connections, after.connections, item.id))
  }
  if (action.type === 'connectionMeaningChanged') {
    const beforeConnection = recordById(before.connections, action.id)
    const afterConnection = recordById(after.connections, action.id)
    if (!beforeConnection || !afterConnection) return beforeConnection !== afterConnection
    const meaning = (connection: Connection) => ({
      strength: connection.strength,
      polarity: connection.polarity,
      groupMode: connection.meta?.groupMode,
    })
    return stableStringify(meaning(beforeConnection)) !== stableStringify(meaning(afterConnection))
  }
  const memberOrder = (state: BoardCommitState) => state.cards
    .filter((card) => card.groupId === action.groupId && card.kind !== 'group')
    .map((card) => card.id)
  return stableStringify(memberOrder(before)) !== stableStringify(memberOrder(after))
    || Boolean(recordById(before.cards, action.groupId)) !== Boolean(recordById(after.cards, action.groupId))
}

export function rebaseUndoStackForAuthoritativeUpdate(
  stack: UndoEntry[],
  before: BoardCommitState,
  after: BoardCommitState,
  authoritativeBefore: BoardCommitState = before,
  authoritativeAfter: BoardCommitState = after,
  authoritativeBoardChanged = authorityChangedAnyBoardCollection(
    authoritativeBefore,
    authoritativeAfter,
  ),
): UndoEntry[] {
  let changed = false
  const rebased: UndoEntry[] = []
  for (const entry of stack) {
    if (!isPatchUndoEntry(entry)) {
      if (semanticHistoryOverlapsAuthority(entry, authoritativeBefore, authoritativeAfter)) {
        changed = true
        continue
      }
      rebased.push(entry)
      continue
    }
    const next = rebasePatchUndoEntry(
      entry,
      before,
      after,
      authoritativeBefore,
      authoritativeAfter,
      authoritativeBoardChanged,
    )
    if (next === entry) {
      rebased.push(entry)
      continue
    }
    changed = true
    if (next) rebased.push(next)
  }
  return changed ? rebased : stack
}
