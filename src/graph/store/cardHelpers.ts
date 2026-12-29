import { withoutCardDeviceState } from '../../persistence/cardDeviceState'
import { withoutFollowUpImagesNotSent } from '../../brain/followUpImagesNotSent'
import { remapAskV3MetaCardIds, settleInterruptedAsk } from '../../brain/askMode'
import { newId } from '../../shared/ids'
import { firstWebUrlInText } from '../../shared/linkPreview'
import { remapModPartIdentities } from '../../mods'
import type { Card, LinkPreview, Anchor, Connection } from '../types'
import { contractFor } from '../contextContracts'
import {
  canJoinGroup,
  cardSize,
  maxLayer,
  orderedByLayer,
  reconcileGroupMembership,
  storedLayer,
} from '../cardPlacement'
import type { GraphState } from '../store'
import type { DuplicateCardsOptions } from './types'

export function noteBodyForPastedLink(url: string, text: string): string {
  const labelled = `[${text}](${url})`
  return firstWebUrlInText(labelled) === url ? labelled : text
}

export function sameLinkPreview(left: LinkPreview, right: LinkPreview): boolean {
  return left.url === right.url
    && left.status === right.status
    && left.title === right.title
    && left.description === right.description
    && left.siteName === right.siteName
}
const GROUP_PAD_X = 28
const GROUP_PAD_TOP = 46
const GROUP_PAD_BOTTOM = 30

export function enclosingGroupFrame(cards: Card[]) {
  const minX = Math.min(...cards.map((c) => c.position.x))
  const minY = Math.min(...cards.map((c) => c.position.y))
  const maxX = Math.max(...cards.map((c) => c.position.x + cardSize(c).width))
  const maxY = Math.max(...cards.map((c) => c.position.y + cardSize(c).height))
  return {
    position: { x: minX - GROUP_PAD_X, y: minY - GROUP_PAD_TOP },
    size: {
      width: Math.max(320, maxX - minX + GROUP_PAD_X * 2),
      height: Math.max(220, maxY - minY + GROUP_PAD_TOP + GROUP_PAD_BOTTOM),
    },
  }
}

export function cloneForLog<T>(value: T): T {
  const record = value as Record<string, unknown>
  let stripped = value
  if (value && typeof value === 'object' && 'askAiCardId' in record) {
    const { plan: _plan, toolSteps: _toolSteps, ...withoutAmplifiers } = record
    if ('plan' in record || 'toolSteps' in record) stripped = withoutAmplifiers as T
  }
  if (typeof structuredClone === 'function') return structuredClone(stripped)
  return JSON.parse(JSON.stringify(stripped)) as T
}

function canConnectCard(card: Card | undefined): card is Card {
  return Boolean(card && contractFor(card.kind).connectionDefaults.connectable)
}

export function appendPlacedCards(before: readonly Card[], added: readonly Card[]): Card[] {
  return reconcileGroupMembership([...before, ...added], {
    before,
    targets: new Set(added.map((card) => card.id)),
  })
}

export function groupMembershipChanges(before: Card[], after: Card[]) {
  let beforeGroups: Map<string, string | undefined> | undefined
  const changes: Record<string, { from?: string; to?: string }> = {}
  for (let i = 0; i < after.length; i++) {
    const card = after[i]
    if (before[i] === card || !canJoinGroup(card)) continue
    if (before[i] && before[i].id !== card.id) {
      beforeGroups ??= new Map(before.map((item) => [item.id, item.groupId]))
    }
    const from = beforeGroups ? beforeGroups.get(card.id) : before[i]?.groupId
    const to = card.groupId
    if (from !== to) {
      changes[card.id] = {
        ...(from === undefined ? {} : { from }),
        ...(to === undefined ? {} : { to }),
      }
    }
  }
  return Object.keys(changes).length > 0 ? changes : undefined
}

export function moveCardsInLayer(cards: Card[], ids: string[], direction: 'front' | 'back'): Card[] {
  const selectedIds = new Set(ids)
  const ordered = orderedByLayer(cards)
  const selected = ordered.filter((card) => selectedIds.has(card.id))
  if (selected.length === 0) return cards
  const rest = ordered.filter((card) => !selectedIds.has(card.id))
  const nextOrder = direction === 'front' ? [...rest, ...selected] : [...selected, ...rest]
  const layers = new Map(nextOrder.map((card, index) => [card.id, index]))
  return cards.map((card) => ({ ...card, zIndex: layers.get(card.id) ?? storedLayer(card, 0) }))
}

function cloneAnchor(anchor: Anchor, idMap: Map<string, string>, blockIdMap: Map<string, string>): Anchor {
  const cardId = idMap.get(anchor.cardId) ?? anchor.cardId
  return {
    cardId,
    ...(anchor.blockId ? { blockId: blockIdMap.get(anchor.blockId) ?? anchor.blockId } : {}),
  }
}

const DUPLICATE_OFFSET_STEP = { x: 40, y: 40 }
const DUPLICATE_OFFSET_TOLERANCE = 0.5
const DUPLICATE_OFFSET_MAX_STEPS = 1000

function nextCascadeOffset(minX: number, minY: number, existingCards: Card[]) {
  let offset = { ...DUPLICATE_OFFSET_STEP }
  for (let step = 0; step < DUPLICATE_OFFSET_MAX_STEPS; step += 1) {
    const targetX = minX + offset.x
    const targetY = minY + offset.y
    const occupied = existingCards.some(
      (card) =>
        Math.abs(card.position.x - targetX) < DUPLICATE_OFFSET_TOLERANCE &&
        Math.abs(card.position.y - targetY) < DUPLICATE_OFFSET_TOLERANCE,
    )
    if (!occupied) return offset
    offset = { x: offset.x + DUPLICATE_OFFSET_STEP.x, y: offset.y + DUPLICATE_OFFSET_STEP.y }
  }
  return offset
}

export function cloneCardsFrom(
  sourceCards: Card[],
  sourceConnections: Connection[],
  state: Pick<GraphState, 'cards' | 'connections'>,
  options: DuplicateCardsOptions = {},
) {
  const cardsToClone = orderedByLayer(sourceCards)
  if (cardsToClone.length === 0) return { cards: [], connections: [], ids: [] }

  const idMap = new Map<string, string>()
  const blockIdMap = new Map<string, string>()
  for (const card of cardsToClone) {
    idMap.set(card.id, newId(card.kind))
    for (const block of card.blocks) {
      blockIdMap.set(block.id, newId('blk'))
    }
  }

  const connectableById = new Map<string, Card>([
    ...state.cards.map((card): [string, Card] => [card.id, card]),
    ...cardsToClone.map((card): [string, Card] => [idMap.get(card.id)!, card]),
  ])
  const existingConnectionKeys = new Set(
    state.connections.map((connection) => `${connection.from.cardId}->${connection.to.cardId}:${connection.role}`),
  )
  const clonedConnectionIds = new Map<string, string>()
  const connections = options.cloneConnections
    ? sourceConnections.flatMap((connection) => {
        const from = cloneAnchor(connection.from, idMap, blockIdMap)
        const to = cloneAnchor(connection.to, idMap, blockIdMap)
        if (from.cardId === to.cardId) return []
        if (!idMap.has(connection.from.cardId) && !idMap.has(connection.to.cardId)) return []
        if (!canConnectCard(connectableById.get(from.cardId)) || !canConnectCard(connectableById.get(to.cardId))) return []
        const key = `${from.cardId}->${to.cardId}:${connection.role}`
        if (existingConnectionKeys.has(key)) return []
        existingConnectionKeys.add(key)
        const id = newId('conn')
        clonedConnectionIds.set(connection.id, id)
        return [{ ...connection, id, from, to }]
      })
    : []

  const minX = Math.min(...cardsToClone.map((card) => card.position.x))
  const minY = Math.min(...cardsToClone.map((card) => card.position.y))
  const offset = options.position
    ? { x: options.position.x - minX, y: options.position.y - minY }
    : nextCascadeOffset(minX, minY, state.cards)
  const firstLayer = maxLayer(state.cards) + 1
  const cards = cardsToClone.map((card, index): Card => {
    const nextId = idMap.get(card.id)!
    const {
      assets: _assets,
      createdBy: _createdBy,
      groupId: _groupId,
      lastModifiedBy: _lastModifiedBy,
      modV2: _modV2,
      ...baseCard
    } = withoutFollowUpImagesNotSent(withoutCardDeviceState(settleInterruptedAsk(card)))
    const clonedModV2 = card.modV2
      ? remapModPartIdentities(
          card.modV2,
          ({ role }) => newId(`mod-${role}`),
        ).value
      : undefined
    const clonedGroupId = card.kind === 'title'
      ? undefined
      : card.groupId ? idMap.get(card.groupId) ?? card.groupId : undefined
    const assetIdMap = new Map(
      (card.assets ?? []).map((asset) => [asset.id, newId('asset')]),
    )
    const clonedLocalHtmlPreview = card.localHtmlPreview?.assetId
      ? {
          ...card.localHtmlPreview,
          assetId: assetIdMap.get(card.localHtmlPreview.assetId)!,
        }
      : card.localHtmlPreview
    const clonedMeta = baseCard.meta
      ? remapAskV3MetaCardIds(
          baseCard.meta,
          (noteId) => idMap.get(noteId) ?? noteId,
          (connectionId) => clonedConnectionIds.get(connectionId),
        )
      : undefined
    return {
      ...baseCard,
      ...(clonedMeta === undefined ? {} : { meta: clonedMeta }),
      id: nextId,
      blocks: card.blocks.map((block) => ({ ...block, id: blockIdMap.get(block.id)! })),
      ...(card.assets === undefined
        ? {}
        : { assets: card.assets.map((asset) => ({ ...asset, id: assetIdMap.get(asset.id)! })) }),
      ...(clonedLocalHtmlPreview === undefined
        ? {}
        : { localHtmlPreview: clonedLocalHtmlPreview }),
      ...(clonedModV2 === undefined ? {} : { modV2: clonedModV2 }),
      ...(clonedGroupId === undefined ? {} : { groupId: clonedGroupId }),
      position: { x: card.position.x + offset.x, y: card.position.y + offset.y },
      zIndex: firstLayer + index,
    }
  })

  return { cards, connections, ids: cards.map((card) => card.id) }
}
