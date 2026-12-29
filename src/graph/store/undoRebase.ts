import { applyPatches, type Patch } from 'immer'
import { newId } from '../../shared/ids'
import { stableStringify } from '../../shared/stableHash'
import type { Connection } from '../types'
import {
  UNDO_RING_LIMIT,
  isAgentUndoEntry,
  isPatchUndoEntry,
  isSendUndoEntry,
  type BoardCommitState,
  type UndoEntry,
} from '../commitFunnel'
import { putSendBack, takeSendBack } from './askSends'
import { choosesItsVersion, withSavableOutputs } from './savableOutputs'
import { boardStepBetween, mergeOrder, replayBoardStep, sameItems } from './agentSteps'
import { itemsById, replayChange, type ItemsById } from './stepReplay'
import { applyHistoryAction, sameStructural, type CardStructuralPatch, type HistoryEntry } from '../history'

const PATCH_IDENTITY_COLLECTIONS = new Set([
  'cards',
  'connections',
  'outputs',
  'runs',
  'highlights',
  'highlightTags',
  'compactionSummaries',
] as const)

function patchIdentity(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const candidate = value as { id?: unknown; cardId?: unknown }
  const id = candidate.id ?? candidate.cardId
  return typeof id === 'string' ? id : undefined
}

type Path = readonly (string | number)[]

function isRecord(value: unknown): value is Record<string | number, unknown> {
  return Boolean(value) && typeof value === 'object'
}

function sameContent(left: unknown, right: unknown): boolean {
  return stableStringify(withoutAuthorship(left)) === stableStringify(withoutAuthorship(right))
}

function withoutAuthorship(value: unknown): unknown {
  if (!isRecord(value) || Array.isArray(value)) return value
  const { createdBy: _createdBy, lastModifiedBy: _lastModifiedBy, ...content } = value
  return content
}

function indexOfIdentity(items: unknown, identity: string, expectedIndex = 0): number {
  if (!Array.isArray(items)) return -1
  return patchIdentity(items[expectedIndex]) === identity
    ? expectedIndex
    : items.findIndex((item) => patchIdentity(item) === identity)
}

function locatePath(path: Path, source: unknown, target: unknown): { path: Path; value: unknown } | null {
  const located: (string | number)[] = []
  let from = source
  let to = target
  for (const part of path) {
    if (!isRecord(from) || !isRecord(to)) return null
    const identity = typeof part === 'number' ? patchIdentity(from[part]) : undefined
    const key = identity ? indexOfIdentity(to, identity, part as number) : part
    if (key === -1) return null
    located.push(key)
    from = from[part]
    to = to[key]
  }
  return { path: located, value: to }
}

export function authorityChangedAnyBoardCollection(
  before: BoardCommitState,
  after: BoardCommitState,
): boolean {
  const content = (items: readonly unknown[]) => stableStringify(items.map(withoutAuthorship))
  return [...PATCH_IDENTITY_COLLECTIONS].some((collection) => (
    content(before[collection]) !== content(after[collection])
  ))
}

type AuthorityTransition = {
  before: BoardCommitState
  after: BoardCommitState
  changed: boolean
  mergesLists: boolean
}

function rebaseCollection(
  patch: Patch,
  before: BoardCommitState,
  after: BoardCommitState,
  authority: AuthorityTransition,
): Patch | null {
  const collection = patch.path[0] as keyof BoardCommitState
  const boards = [before, { [collection]: patch.value as unknown }, after, authority.before, authority.after]
  const lists = boards.map((board) => itemsById((board as BoardCommitState)[collection]))
  if (!lists.every((list) => list !== null)) return null
  const [from, to, live, authorityBefore, authorityAfter] = lists as [ItemsById, ItemsById, ItemsById, ItemsById, ItemsById]
  const overlaps = [...new Set([...from.keys(), ...to.keys()])].some((id) => (
    from.get(id) !== to.get(id)
    && !sameContent(from.get(id), to.get(id))
    && !(sameContent(from.get(id), live.get(id)) && sameContent(authorityBefore.get(id), authorityAfter.get(id)))
  ))
  if (overlaps) return null
  const items = itemsById(replayChange(before[collection], patch.value, after[collection]).live)!
  const order = mergeOrder([...from.keys()], [...to.keys()], [...live.keys()])
  return { ...patch, value: order.flatMap((id) => items.get(id) ?? []) }
}

function rebasePatch(
  patch: Patch,
  before: BoardCommitState,
  after: BoardCommitState,
  authority: AuthorityTransition,
  restored?: BoardCommitState,
): Patch | null {
  const { path } = patch
  if (path.length === 1) {
    if (!authority.changed) return patch
    return authority.mergesLists ? rebaseCollection(patch, before, after, authority) : null
  }
  const index = path[path.length - 1]
  const added = patch.op === 'add' && typeof index === 'number' ? patchIdentity(patch.value) : undefined
  if (added) {
    const listPath = path.slice(0, -1)
    const list = locatePath(listPath, before, after)
    if (!list || !Array.isArray(list.value) || indexOfIdentity(list.value, added) >= 0) return null
    const restoredIndex = indexOfIdentity(locatePath(listPath, before, restored)?.value, added)
    return { ...patch, path: [...list.path, restoredIndex >= 0 ? restoredIndex : index as number] }
  }

  const value = locatePath(path, before, before)?.value
  if (patch.op === 'replace' && typeof index === 'number'
    && patchIdentity(patch.value) !== patchIdentity(value)) return null
  const located = locatePath(path, before, after)
  if (!located || !sameContent(value, located.value)) return null
  const inAuthorityBefore = locatePath(path, before, authority.before)
  const inAuthorityAfter = locatePath(path, before, authority.after)
  if (!sameContent(inAuthorityBefore?.value, inAuthorityAfter?.value)) return null
  return { ...patch, path: [...located.path] }
}

function rebasePatches(
  patches: Patch[],
  before: BoardCommitState,
  after: BoardCommitState,
  authority: AuthorityTransition,
  restored?: BoardCommitState,
): Patch[] | null {
  const rebased: Patch[] = []
  for (const patch of patches) {
    const next = rebasePatch(patch, before, after, authority, restored)
    if (!next) return null
    rebased.push(next)
  }
  return rebased
}

function replayEntry(
  entry: UndoEntry,
  direction: 'undo' | 'redo',
  board: BoardCommitState,
): BoardCommitState | null {
  if (isAgentUndoEntry(entry)) return replayBoardStep(board, entry.step, direction)
  if (isSendUndoEntry(entry)) return (direction === 'undo' ? takeSendBack : putSendBack)(board, entry).next
  if (!isPatchUndoEntry(entry)) {
    return {
      ...board,
      ...applyHistoryAction(board, entry.action, direction === 'undo' ? 'backward' : 'forward'),
    }
  }
  const patches = direction === 'undo' ? entry.inversePatches : entry.forwardPatches
  if (patches.every((patch) => patch.path.length === 1)) {
    return {
      ...board,
      ...Object.fromEntries(patches.map((patch) => [patch.path[0], patch.value as unknown])),
    }
  }
  try {
    return applyPatches(board, patches)
  } catch {
    return null
  }
}

function outputsToRepair(board: BoardCommitState): string[] {
  const cardIds = new Set(board.cards.map(({ id }) => id))
  return board.outputs
    .filter((output) => !cardIds.has(output.resultCardId) || !choosesItsVersion(output))
    .map(({ id }) => id)
}

function boardReferencesResolve(board: BoardCommitState, before: BoardCommitState): boolean {
  const kinds = new Map(board.cards.map((card) => [card.id, card.kind]))
  const toRepair = outputsToRepair(board)
  const repairedBefore = new Set(toRepair.length ? outputsToRepair(before) : [])
  return board.cards.every((card) => card.groupId === undefined || kinds.get(card.groupId) === 'group')
    && board.connections.every(({ from, to }) => kinds.has(from.cardId) && kinds.has(to.cardId))
    && toRepair.every((id) => repairedBefore.has(id))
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

function groupMemberIds(board: BoardCommitState, groupId: string): string[] {
  return board.cards
    .filter((card) => card.groupId === groupId && card.kind !== 'group')
    .map((card) => card.id)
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
  return stableStringify(groupMemberIds(before, action.groupId))
    !== stableStringify(groupMemberIds(after, action.groupId))
    || Boolean(recordById(before.cards, action.groupId)) !== Boolean(recordById(after.cards, action.groupId))
}

function stepLayoutChanged(
  { action }: HistoryEntry,
  from: BoardCommitState,
  to: BoardCommitState,
): boolean {
  if (action.type === 'groupMembersReordered') {
    const fromMembers = groupMemberIds(from, action.groupId)
    const toMembers = groupMemberIds(to, action.groupId)
    const shared = fromMembers.filter((id) => toMembers.includes(id))
    return shared.length < 2
      || shared.join() !== toMembers.filter((id) => fromMembers.includes(id)).join()
  }
  if (action.type !== 'cardsUpdated') return false
  const fromCards = new Map(from.cards.map((card) => [card.id, card]))
  const toCards = new Map(to.cards.map((card) => [card.id, card]))
  return action.patches.some(({ id }) => {
    const fromCard = fromCards.get(id)
    const toCard = toCards.get(id)
    return !fromCard || !toCard || !sameStructural(fromCard, toCard)
  })
}

export function olderStepsAfterReplay(
  stack: UndoEntry[],
  direction: 'undo' | 'redo',
  expected: BoardCommitState,
  replayed: BoardCommitState,
): UndoEntry[] {
  return !stack.length || sameItems(expected, replayed)
    ? stack
    : rebaseStack(stack, direction, expected, replayed, {
      before: expected, after: replayed, changed: true, mergesLists: true,
    })
}

export function rebaseUndoStackForAuthoritativeUpdate(
  stack: UndoEntry[],
  direction: 'undo' | 'redo',
  before: BoardCommitState,
  after: BoardCommitState,
  authoritativeBefore: BoardCommitState = before,
  authoritativeAfter: BoardCommitState = after,
  authoritativeBoardChanged = authorityChangedAnyBoardCollection(
    authoritativeBefore,
    authoritativeAfter,
  ),
): UndoEntry[] {
  return rebaseStack(stack, direction, before, after, {
    before: authoritativeBefore,
    after: authoritativeAfter,
    changed: authoritativeBoardChanged,
    mergesLists: false,
  })
}

function rebaseStack(
  stack: UndoEntry[],
  direction: 'undo' | 'redo',
  before: BoardCommitState,
  after: BoardCommitState,
  authority: AuthorityTransition,
): UndoEntry[] {
  const rebaseEntry = (
    entry: UndoEntry,
    from: BoardCommitState,
    fromNext: BoardCommitState,
    to: BoardCommitState,
  ): { entry: UndoEntry; next: BoardCommitState } | null => {
    if (isAgentUndoEntry(entry)) return { entry, next: replayBoardStep(to, entry.step, direction) }
    if (isSendUndoEntry(entry)) return { entry, next: (direction === 'undo' ? takeSendBack : putSendBack)(to, entry).next }
    if (!isPatchUndoEntry(entry)) {
      if (semanticHistoryOverlapsAuthority(entry, authority.before, authority.after)
        || stepLayoutChanged(entry, from, to)) return null
      const next = replayEntry(entry, direction, to)
      return next && { entry, next }
    }
    const [first, second] = direction === 'undo'
      ? ['inversePatches', 'forwardPatches'] as const
      : ['forwardPatches', 'inversePatches'] as const
    const firstPatches = rebasePatches(entry[first], from, to, authority)
    if (!firstPatches) return null
    const next = replayEntry({ ...entry, [first]: firstPatches }, direction, to)
    if (!next) return null
    const secondPatches = rebasePatches(entry[second], fromNext, next, authority, to)
    return secondPatches && { entry: { ...entry, [first]: firstPatches, [second]: secondPatches }, next }
  }

  const rebased: UndoEntry[] = []
  let from = before
  let to = after
  const oldestOfPerson = stack.findIndex((entry) => !isAgentUndoEntry(entry))
  for (const [index, entry] of [...stack.entries()].reverse()) {
    if (index < oldestOfPerson || oldestOfPerson < 0) {
      rebased.push(entry)
      continue
    }
    const fromNext = replayEntry(entry, direction, from)
    if (!fromNext) break
    const kept = rebaseEntry(entry, from, fromNext, to)
    const returning = isPatchUndoEntry(entry) ? entry.removedOutputs : undefined
    if (kept && boardReferencesResolve(kept.next, fromNext)) {
      rebased.push(kept.entry)
      to = withSavableOutputs(to, kept.next, returning).board
    }
    from = withSavableOutputs(from, fromNext, returning).board
  }
  return rebased.reverse()
}

export function undoStackAfterAgentChange(
  stack: UndoEntry[],
  before: BoardCommitState,
  after: BoardCommitState,
  authoritativeBefore: BoardCommitState,
  authoritativeAfter: BoardCommitState,
  authoritativeBoardChanged: boolean,
): UndoEntry[] {
  const step = boardStepBetween(authoritativeBefore, authoritativeAfter)
  const undone = step && replayBoardStep(after, step, 'undo')
  if (!step || !undone || !boardStepBetween(undone, after)) {
    return rebaseUndoStackForAuthoritativeUpdate(
      stack, 'undo', before, after, authoritativeBefore, authoritativeAfter, authoritativeBoardChanged,
    )
  }
  return [
    ...olderStepsAfterReplay(stack, 'undo', before, undone),
    {
      kind: 'agent' as const,
      id: newId('hist'),
      label: 'Agent change',
      createdAt: new Date().toISOString(),
      step,
    },
  ].slice(-UNDO_RING_LIMIT)
}
