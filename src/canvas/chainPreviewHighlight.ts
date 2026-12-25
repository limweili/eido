import { useCallback, useSyncExternalStore } from 'react'

export type ChainPreviewCardRole =
  | Readonly<{ kind: 'run'; stepNumber: number }>
  | Readonly<{ kind: 'kept' }>

export type ChainPreviewCardHighlight =
  | Readonly<{ kind: 'run'; stepNumber: number; hovered: boolean }>
  | Readonly<{ kind: 'kept'; hovered: boolean }>

type Listener = () => void
type ListenerMap = Map<string, Set<Listener>>

let activeTargetId: string | null = null
let roles = new Map<string, ChainPreviewCardRole>()
let snapshots = new Map<string, ChainPreviewCardHighlight>()
let keptSourceIds = new Set<string>()
let hoveredCardId: string | null = null

const cardListeners: ListenerMap = new Map()
const connectionSourceListeners: ListenerMap = new Map()
const hoveredListeners = new Set<Listener>()

function subscribeToId(listeners: ListenerMap, id: string, listener: Listener): () => void {
  const idListeners = listeners.get(id) ?? new Set<Listener>()
  idListeners.add(listener)
  listeners.set(id, idListeners)
  return () => {
    idListeners.delete(listener)
    if (!idListeners.size) listeners.delete(id)
  }
}

function notifyId(listeners: ListenerMap, id: string): void {
  listeners.get(id)?.forEach((listener) => listener())
}

function notifyHovered(): void {
  hoveredListeners.forEach((listener) => listener())
}

function makeSnapshot(role: ChainPreviewCardRole, hovered: boolean): ChainPreviewCardHighlight {
  return role.kind === 'run'
    ? Object.freeze({ kind: 'run', stepNumber: role.stepNumber, hovered })
    : Object.freeze({ kind: 'kept', hovered })
}

function snapshotsEqual(
  left: ChainPreviewCardHighlight | undefined,
  right: ChainPreviewCardHighlight | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right || left.kind !== right.kind || left.hovered !== right.hovered) return false
  return left.kind === 'kept' || (right.kind === 'run' && left.stepNumber === right.stepNumber)
}

export function setChainPreviewHighlight(
  targetId: string,
  nextRoles: ReadonlyMap<string, ChainPreviewCardRole>,
  nextKeptSourceIds: ReadonlySet<string>,
): void {
  const previousSnapshots = snapshots
  const previousKeptSources = keptSourceIds
  const previousHovered = hoveredCardId

  activeTargetId = targetId
  roles = new Map(nextRoles)
  keptSourceIds = new Set(nextKeptSourceIds)
  if (hoveredCardId && !roles.has(hoveredCardId)) {
    hoveredCardId = null
  }

  const nextSnapshots = new Map<string, ChainPreviewCardHighlight>()
  for (const [cardId, role] of roles) {
    const candidate = makeSnapshot(role, cardId === hoveredCardId)
    const previous = previousSnapshots.get(cardId)
    nextSnapshots.set(cardId, snapshotsEqual(previous, candidate) ? previous! : candidate)
  }
  snapshots = nextSnapshots

  const touchedCards = new Set<string>([...previousSnapshots.keys(), ...nextSnapshots.keys()])
  for (const cardId of touchedCards) {
    if (previousSnapshots.get(cardId) !== nextSnapshots.get(cardId)) {
      notifyId(cardListeners, cardId)
    }
  }

  const touchedSources = new Set<string>([...previousKeptSources, ...nextKeptSourceIds])
  for (const sourceId of touchedSources) {
    if (previousKeptSources.has(sourceId) !== nextKeptSourceIds.has(sourceId)) {
      notifyId(connectionSourceListeners, sourceId)
    }
  }

  if (previousHovered !== hoveredCardId) notifyHovered()
}

export function clearChainPreviewHighlight(targetId?: string): void {
  if (targetId !== undefined && activeTargetId !== targetId) return
  if (activeTargetId === null && snapshots.size === 0 && keptSourceIds.size === 0 && hoveredCardId === null) {
    return
  }

  const previousCardIds = [...snapshots.keys()]
  const previousKeptSources = [...keptSourceIds]
  const hadHovered = hoveredCardId !== null

  activeTargetId = null
  roles = new Map()
  snapshots = new Map()
  keptSourceIds = new Set()
  hoveredCardId = null

  for (const cardId of previousCardIds) notifyId(cardListeners, cardId)
  for (const sourceId of previousKeptSources) notifyId(connectionSourceListeners, sourceId)
  if (hadHovered) notifyHovered()
}

export function setChainPreviewHoveredCard(cardId: string | null): void {
  const next = cardId && roles.has(cardId) ? cardId : null
  if (next === hoveredCardId) return

  const previous = hoveredCardId
  hoveredCardId = next

  if (previous) {
    const role = roles.get(previous)
    if (role) snapshots.set(previous, makeSnapshot(role, false))
    notifyId(cardListeners, previous)
  }
  if (next) {
    const role = roles.get(next)
    if (role) snapshots.set(next, makeSnapshot(role, true))
    notifyId(cardListeners, next)
  }
  notifyHovered()
}

export function useChainPreviewCardHighlight(cardId: string): ChainPreviewCardHighlight | null {
  const subscribe = useCallback(
    (listener: Listener) => subscribeToId(cardListeners, cardId, listener),
    [cardId],
  )
  const getSnapshot = useCallback(() => snapshots.get(cardId) ?? null, [cardId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useChainPreviewHoveredCardId(): string | null {
  const subscribe = useCallback((listener: Listener) => {
    hoveredListeners.add(listener)
    return () => {
      hoveredListeners.delete(listener)
    }
  }, [])
  const getSnapshot = useCallback(() => hoveredCardId, [])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useChainPreviewConnectionMuted(sourceCardId: string | undefined): boolean {
  const subscribe = useCallback(
    (listener: Listener) => (
      sourceCardId
        ? subscribeToId(connectionSourceListeners, sourceCardId, listener)
        : () => undefined
    ),
    [sourceCardId],
  )
  const getSnapshot = useCallback(
    () => (sourceCardId ? keptSourceIds.has(sourceCardId) : false),
    [sourceCardId],
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
