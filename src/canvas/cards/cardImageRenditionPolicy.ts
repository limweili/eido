import type { CardAsset } from '../../graph/types'
import { isUnavailableAsset } from '../../graph/unreadable'

const PASSIVE_CARD_DEMAND = { purpose: 'passive-card', width: 240, height: 180 } as const
const CARD_THUMBNAIL_DEMAND = { purpose: 'card-thumbnail', width: 144, height: 108 } as const

export function cardImageRenditionPlan(assets: readonly CardAsset[]) {
  const images = assets.filter((asset) => asset.kind === 'image')
  const available = images.filter((asset) => !isUnavailableAsset(asset))
  const compact = images.length > 4
  return {
    images,
    available,
    previewImages: compact ? available.slice(0, 4) : available,
    passiveDemand: compact ? CARD_THUMBNAIL_DEMAND : PASSIVE_CARD_DEMAND,
  }
}
