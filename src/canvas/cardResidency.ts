export const PASSIVE_CARD_PRELOAD_MARGIN_PX = 900
export const PASSIVE_CARD_RETENTION_MARGIN_PX = 1_350
export const PASSIVE_CARD_LOOK_AHEAD_PX = 900
export const PASSIVE_CARD_LOOK_AHEAD_MARGIN_PX = 450
export const PASSIVE_CARD_LIMIT = 540
export const PASSIVE_CARD_TEXT_WEIGHT_LIMIT = 600_000
export const OVERSIZE_PASSIVE_CARD_TEXT_WEIGHT_THRESHOLD = 100_000
export const OVERSIZE_PASSIVE_CARD_LIMIT = 10

export type ResidencyViewport = { x: number; y: number; zoom: number }

export function residencyViewportMoving(
  viewport?: ResidencyViewport,
  previousViewport?: ResidencyViewport | null,
): boolean {
  return Boolean(
    viewport && previousViewport &&
      (viewport.x !== previousViewport.x || viewport.y !== previousViewport.y || viewport.zoom !== previousViewport.zoom),
  )
}

export function residencyLookAheadViewport(
  viewport: ResidencyViewport,
  previousViewport?: ResidencyViewport | null,
): ResidencyViewport {
  if (!previousViewport) return viewport
  const dx = viewport.x - previousViewport.x
  const dy = viewport.y - previousViewport.y
  const distance = Math.hypot(dx, dy)
  if (distance === 0) return viewport
  return {
    x: viewport.x + (dx / distance) * PASSIVE_CARD_LOOK_AHEAD_PX,
    y: viewport.y + (dy / distance) * PASSIVE_CARD_LOOK_AHEAD_PX,
    zoom: viewport.zoom,
  }
}

type CardTier = readonly string[] | (() => readonly string[])

function resolveTier(tier: CardTier) {
  return typeof tier === 'function' ? tier() : tier
}

export function planPassiveCardResidency({
  visibleCardIds,
  preloadCardIds,
  lookAheadCardIds = [],
  cardWeightById,
  viewport,
  previousViewport,
  previousPassiveCardIds,
  retentionCardIds = preloadCardIds,
  passiveCardLimit = PASSIVE_CARD_LIMIT,
  passiveCardTextWeightLimit = PASSIVE_CARD_TEXT_WEIGHT_LIMIT,
}: {
  visibleCardIds: readonly string[]
  preloadCardIds: CardTier
  lookAheadCardIds?: readonly string[]
  cardWeightById: ReadonlyMap<string, number>
  viewport?: ResidencyViewport
  previousViewport?: ResidencyViewport | null
  previousPassiveCardIds?: ReadonlySet<string>
  retentionCardIds?: CardTier
  passiveCardLimit?: number
  passiveCardTextWeightLimit?: number
}): {
  passiveCardIds: ReadonlySet<string>
  admittedTextWeight: number
  oversizePassiveCardIds: ReadonlySet<string>
  oversizePassiveTextWeight: number
} {
  const passiveCardIds = new Set<string>()
  const oversizePassiveCardIds = new Set<string>()
  const consideredCardIds = new Set<string>()
  let admittedTextWeight = 0
  let oversizePassiveTextWeight = 0
  const plan = () => ({
    passiveCardIds,
    admittedTextWeight,
    oversizePassiveCardIds,
    oversizePassiveTextWeight,
  })
  const consider = (cardId: string, allowOversize: boolean): boolean => {
    if (consideredCardIds.has(cardId)) return true
    consideredCardIds.add(cardId)
    if (passiveCardIds.size >= passiveCardLimit) return false
    const recordedWeight = cardWeightById.get(cardId) ?? 0
    if (!Number.isFinite(recordedWeight)) return true
    const cardWeight = Math.max(0, recordedWeight)
    if (cardWeight > OVERSIZE_PASSIVE_CARD_TEXT_WEIGHT_THRESHOLD) {
      if (allowOversize && oversizePassiveCardIds.size < OVERSIZE_PASSIVE_CARD_LIMIT) {
        passiveCardIds.add(cardId)
        oversizePassiveCardIds.add(cardId)
        oversizePassiveTextWeight += cardWeight
      }
      return true
    }
    if (admittedTextWeight + cardWeight > passiveCardTextWeightLimit) return true
    passiveCardIds.add(cardId)
    admittedTextWeight += cardWeight
    return true
  }
  const admitTier = (cardIds: readonly string[], allowOversize = false): boolean => {
    if (previousPassiveCardIds?.size) {
      for (const cardId of cardIds) {
        if (previousPassiveCardIds.has(cardId) && !consider(cardId, allowOversize)) return false
      }
    }
    for (const cardId of cardIds) {
      if (!previousPassiveCardIds?.has(cardId) && !consider(cardId, allowOversize)) return false
    }
    return passiveCardIds.size < passiveCardLimit
  }
  if (!admitTier(visibleCardIds, true)) return plan()
  const viewportMoving = residencyViewportMoving(viewport, previousViewport)
  if (viewportMoving && !admitTier(lookAheadCardIds)) return plan()
  const preloaded = resolveTier(preloadCardIds)
  if (!admitTier(preloaded)) return plan()
  if (previousPassiveCardIds?.size) {
    const retained = new Set(retentionCardIds === preloadCardIds ? preloaded : resolveTier(retentionCardIds))
    if (!admitTier([...previousPassiveCardIds].filter((cardId) => retained.has(cardId)))) return plan()
  }
  return plan()
}
