import type { Card, CardKind } from './types'

const ORDINARY_CARD_FOOTPRINT = Object.freeze({ width: 260, height: 180 })
const GROUP_CARD_FOOTPRINT = Object.freeze({ width: 360, height: 360 })
const TITLE_CARD_FOOTPRINT = Object.freeze({ width: 320, height: 82 })

export const CARD_FRAME_ARRANGEMENT_LIMITS = Object.freeze({
  maxCards: 100,
  maxAbsoluteCoordinate: 1_000_000,
  maxDimension: 1_000_000,
})

export type CardFrameArrangement = Readonly<{
  cardId: string
  position: Readonly<{ x: number; y: number }>
  size?: Readonly<{ width: number; height: number }>
}>

export type CardFrameArrangementResult =
  | Readonly<{ ok: true; cards: Card[] }>
  | Readonly<{ ok: false; reason: 'invalid' }>
  | Readonly<{ ok: false; reason: 'card-not-found'; cardId: string }>

export type CardLayerDirection = 'front' | 'back'

export type GroupMembershipPlanResult =
  | Readonly<{ ok: true; cards: Card[] }>
  | Readonly<{ ok: false; reason: 'invalid' }>
  | Readonly<{ ok: false; reason: 'card-not-found'; cardId: string }>
  | Readonly<{ ok: false; reason: 'group-not-found'; groupId: string }>

const GROUP_FRAME_LAYOUT = Object.freeze({
  horizontalPadding: 28,
  topPadding: 46,
  bottomPadding: 30,
  minimumWidth: 320,
  minimumHeight: 220,
})

type GroupBounds = Readonly<{
  id: string
  x1: number
  y1: number
  x2: number
  y2: number
  area: number
  boardOrder: number
}>

export function defaultCardFootprint(
  kind: CardKind,
): Readonly<{ width: number; height: number }> {
  if (kind === 'group') return { ...GROUP_CARD_FOOTPRINT }
  if (kind === 'title') return { ...TITLE_CARD_FOOTPRINT }
  return { ...ORDINARY_CARD_FOOTPRINT }
}

export function cardFootprint(card: Card): Readonly<{ width: number; height: number }> {
  return card.size ? { ...card.size } : defaultCardFootprint(card.kind)
}

export function canJoinGroup(card: Card): boolean {
  return card.kind !== 'group' && card.kind !== 'title'
}

export type GroupReconciliation = 'affected' | 'legacy-affected' | 'all'

type GroupReconciliationScope = Readonly<{
  before: readonly Card[]
  targets: ReadonlySet<string>
  legacy?: boolean
}>

export function groupReconciliationScope(
  reconciliation: GroupReconciliation,
  before: readonly Card[],
  targets: ReadonlySet<string>,
): GroupReconciliationScope | undefined {
  if (reconciliation === 'all') return undefined
  return { before, targets, legacy: reconciliation === 'legacy-affected' }
}

export function reconcileGroupMembership(
  cards: readonly Card[],
  scope?: GroupReconciliationScope,
): Card[] {
  const groupAtCenter = groupLookup(cards)
  const previousGroupAtCenter = scope && cards.some(card => card.kind === 'group' && scope.targets.has(card.id))
    ? groupLookup(scope.before)
    : undefined
  const targetGroups = scope && !scope.legacy
    ? new Map(cards.flatMap((card) => (
        card.kind === 'group' && scope.targets.has(card.id) ? [[card.id, card] as const] : []
      )))
    : undefined
  const beforeById = previousGroupAtCenter && new Map(scope!.before.map((card) => [card.id, card] as const))
  const staysInItsGroup = (card: Card, nextGroupId: string | undefined) => {
    const { position } = beforeById?.get(card.id) ?? card
    const carriedByItsGroup = card.position.x !== position.x || card.position.y !== position.y
    if (carriedByItsGroup) return true
    const itsTargetGroup = targetGroups?.get(card.groupId ?? '')
    const itsGroupBefore = itsTargetGroup && beforeById?.get(itsTargetGroup.id)
    if (itsTargetGroup && itsGroupBefore
      && groupCoversCenter(itsGroupBefore, card)
      && !groupCoversCenter(itsTargetGroup, card)) return false
    return previousGroupAtCenter?.(card) === nextGroupId
      || (targetGroups !== undefined && !itsTargetGroup && !targetGroups.has(nextGroupId ?? ''))
  }
  return cards.map((card) => {
    const stationary = scope && !scope.targets.has(card.id)
    if (stationary && !previousGroupAtCenter) return card
    const nextGroupId = canJoinGroup(card) ? groupAtCenter(card) : undefined
    if (card.groupId === nextGroupId) return card
    if (stationary && canJoinGroup(card) && staysInItsGroup(card, nextGroupId)) return card
    if (nextGroupId !== undefined) return { ...card, groupId: nextGroupId }
    const { groupId: _groupId, ...ungrouped } = card
    return ungrouped
  })
}

export function planCardFrameArrangement(
  cards: readonly Card[],
  frames: readonly CardFrameArrangement[],
  reconciliation: GroupReconciliation = 'affected',
): CardFrameArrangementResult {
  if (!validFrameSet(frames)) return { ok: false, reason: 'invalid' }

  const cardsById = new Map(cards.map((card) => [card.id, card] as const))
  for (const frame of frames) {
    if (!cardsById.has(frame.cardId)) {
      return { ok: false, reason: 'card-not-found', cardId: frame.cardId }
    }
  }

  const framesById = new Map(frames.map((frame) => [frame.cardId, frame] as const))
  const framedCards = cards.map((card) => {
    const frame = framesById.get(card.id)
    if (!frame) return card
    const samePosition = card.position.x === frame.position.x
      && card.position.y === frame.position.y
    const sameSize = frame.size === undefined
      || (card.size?.width === frame.size.width && card.size?.height === frame.size.height)
    if (samePosition && sameSize) return card
    return {
      ...card,
      position: { ...frame.position },
      ...(frame.size === undefined ? {} : { size: { ...frame.size } }),
    }
  })

  const scope = groupReconciliationScope(reconciliation, cards, new Set(framesById.keys()))
  return { ok: true, cards: reconcileGroupMembership(framedCards, scope) }
}

export function planCardLayerOrder(
  cards: readonly Card[],
  cardIds: readonly string[],
  direction: CardLayerDirection,
): Card[] {
  const selectedIds = new Set(cardIds)
  const selectedClasses = new Set(
    cards
      .filter((card) => selectedIds.has(card.id))
      .map(cardLayerClass),
  )
  if (selectedClasses.size === 0) return cards.slice()

  const plannedLayers = new Map<string, number>()
  for (const layerClass of selectedClasses) {
    const ordered = cards
      .map((card, boardOrder) => ({ card, boardOrder }))
      .filter(({ card }) => cardLayerClass(card) === layerClass)
      .sort((left, right) => (
        storedLayer(left.card, left.boardOrder) - storedLayer(right.card, right.boardOrder)
        || left.boardOrder - right.boardOrder
      ))
      .map(({ card }) => card)
    const selected = ordered.filter((card) => selectedIds.has(card.id))
    const rest = ordered.filter((card) => !selectedIds.has(card.id))
    const nextOrder = direction === 'front'
      ? [...rest, ...selected]
      : [...selected, ...rest]
    nextOrder.forEach((card, index) => plannedLayers.set(card.id, index))
  }

  return cards.map((card) => {
    const zIndex = plannedLayers.get(card.id)
    if (zIndex === undefined || card.zIndex === zIndex) return card
    return { ...card, zIndex }
  })
}

export function planGroupMembership(
  cards: readonly Card[],
  cardId: string,
  groupId: string | null,
  reconciliation: GroupReconciliation = 'affected',
): GroupMembershipPlanResult {
  if (!nonEmptyString(cardId)
    || (groupId !== null && !nonEmptyString(groupId))) {
    return { ok: false, reason: 'invalid' }
  }

  const card = cards.find((candidate) => candidate.id === cardId)
  if (!card) return { ok: false, reason: 'card-not-found', cardId }
  if (!canJoinGroup(card)) return { ok: false, reason: 'invalid' }

  if (groupId === null) {
    return {
      ok: true,
      cards: cards.map((candidate) => {
        if (candidate.id !== cardId || candidate.groupId === undefined) return candidate
        const { groupId: _groupId, ...ungrouped } = candidate
        return ungrouped
      }),
    }
  }

  const group = cards.find((candidate) => candidate.id === groupId)
  if (!group) return { ok: false, reason: 'group-not-found', groupId }
  if (group.kind !== 'group') return { ok: false, reason: 'invalid' }

  const existingMembers = cards.filter((candidate) => (
    candidate.id !== cardId
    && candidate.groupId === groupId
    && canJoinGroup(candidate)
  ))
  const frame = enclosingGroupFrame([...existingMembers, card])
  const framedCards = cards.map((candidate) => {
    if (candidate.id === cardId) return { ...candidate, groupId }
    if (candidate.id === groupId) {
      return {
        ...candidate,
        position: frame.position,
        size: frame.size,
      }
    }
    return candidate
  })
  const scope = groupReconciliationScope(reconciliation, cards, new Set([cardId, groupId]))
  const reconciled = reconcileGroupMembership(framedCards, scope)
  return {
    ok: true,
    cards: reconciliation === 'affected'
      ? keepInGroup(reconciled, [...existingMembers, card], groupId)
      : reconciled,
  }
}

export function keepInGroup(
  cards: readonly Card[],
  members: readonly Card[],
  groupId: string,
): Card[] {
  const memberIds = new Set(members.map((member) => member.id))
  return cards.map((card) => (
    memberIds.has(card.id) && card.groupId !== groupId ? { ...card, groupId } : card
  ))
}

function groupCoversCenter(group: Card, card: Card): boolean {
  return groupLookup([group])(card) === group.id
}

function groupLookup(cards: readonly Card[]) {
  const groups: GroupBounds[] = []
  let rowHeight: number = GROUP_CARD_FOOTPRINT.height
  for (let boardOrder = 0; boardOrder < cards.length; boardOrder++) {
    const card = cards[boardOrder]
    if (card.kind !== 'group') continue
    const { width, height } = card.size ?? GROUP_CARD_FOOTPRINT
    if (height > rowHeight) rowHeight = height
    groups.push({
      id: card.id,
      x1: card.position.x,
      y1: card.position.y,
      x2: card.position.x + width,
      y2: card.position.y + height,
      area: width * height,
      boardOrder,
    })
  }
  if (!groups.length) return () => undefined
  groups.sort((left, right) => left.area - right.area || left.boardOrder - right.boardOrder)

  rowHeight *= 2
  const rows = new Map<number, GroupBounds[]>()
  const add = (row: number, group: GroupBounds) => {
    const bucket = rows.get(row)
    if (bucket) bucket.push(group)
    else rows.set(row, [group])
  }
  for (const group of groups) {
    const first = Math.floor(group.y1 / rowHeight)
    const last = Math.floor(group.y2 / rowHeight)
    add(first, group)
    if (last !== first) add(last, group)
  }
  return (card: Card) => {
    const size = card.size ?? ORDINARY_CARD_FOOTPRINT
    const y = card.position.y + size.height / 2
    const candidates = rows.get(Math.floor(y / rowHeight))
    if (!candidates) return undefined
    const x = card.position.x + size.width / 2
    for (const group of candidates) {
      if (x >= group.x1 && x <= group.x2 && y >= group.y1 && y <= group.y2) return group.id
    }
    return undefined
  }
}

function enclosingGroupFrame(cards: readonly Card[]): Readonly<{
  position: Card['position']
  size: NonNullable<Card['size']>
}> {
  const minX = Math.min(...cards.map((card) => card.position.x))
  const minY = Math.min(...cards.map((card) => card.position.y))
  const maxX = Math.max(...cards.map((card) => card.position.x + cardFootprint(card).width))
  const maxY = Math.max(...cards.map((card) => card.position.y + cardFootprint(card).height))
  return {
    position: {
      x: minX - GROUP_FRAME_LAYOUT.horizontalPadding,
      y: minY - GROUP_FRAME_LAYOUT.topPadding,
    },
    size: {
      width: Math.max(
        GROUP_FRAME_LAYOUT.minimumWidth,
        maxX - minX + GROUP_FRAME_LAYOUT.horizontalPadding * 2,
      ),
      height: Math.max(
        GROUP_FRAME_LAYOUT.minimumHeight,
        maxY - minY + GROUP_FRAME_LAYOUT.topPadding + GROUP_FRAME_LAYOUT.bottomPadding,
      ),
    },
  }
}

function validFrameSet(frames: readonly CardFrameArrangement[]): boolean {
  if (!Array.isArray(frames)
    || frames.length === 0
    || frames.length > CARD_FRAME_ARRANGEMENT_LIMITS.maxCards) {
    return false
  }
  const cardIds = new Set<string>()
  for (const frame of frames) {
    if (!frame
      || typeof frame.cardId !== 'string'
      || frame.cardId.length === 0
      || cardIds.has(frame.cardId)
      || !boundedCoordinate(frame.position?.x)
      || !boundedCoordinate(frame.position?.y)
      || (frame.size !== undefined
        && (!frame.size
          || !boundedDimension(frame.size.width)
          || !boundedDimension(frame.size.height)))) {
      return false
    }
    cardIds.add(frame.cardId)
  }
  return true
}

function boundedCoordinate(candidate: number): boolean {
  return Number.isFinite(candidate)
    && Math.abs(candidate) <= CARD_FRAME_ARRANGEMENT_LIMITS.maxAbsoluteCoordinate
}

function boundedDimension(candidate: number): boolean {
  return Number.isFinite(candidate)
    && candidate > 0
    && candidate <= CARD_FRAME_ARRANGEMENT_LIMITS.maxDimension
}

function nonEmptyString(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && candidate.length > 0
}

export function storedLayer(card: Card, fallback: number): number {
  return typeof card.zIndex === 'number' && Number.isFinite(card.zIndex)
    ? card.zIndex
    : fallback
}

function cardLayerClass(card: Card): 'group' | 'ordinary' {
  return card.kind === 'group' ? 'group' : 'ordinary'
}
