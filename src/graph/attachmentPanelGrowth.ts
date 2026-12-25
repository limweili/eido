import { defineSetting, readSetting, writeSetting, type SettingsEnvelope } from '../persistence/settingsEnvelope'
import { designTokensForTheme } from '../ui/tokens'

export type AttachmentPanelKind = 'images' | 'previews'

export const ATTACHMENT_PANEL_KINDS: readonly AttachmentPanelKind[] = Object.freeze([
  'images',
  'previews',
])

export const ATTACHMENT_PANELS_GROWN_SETTING = defineSetting<AttachmentPanelKind[]>({
  key: 'attachmentPanelsGrown',
  fallback: [],
  accepts: (value) => (
    Array.isArray(value)
    && value.every((entry): entry is AttachmentPanelKind => (
      ATTACHMENT_PANEL_KINDS.includes(entry as AttachmentPanelKind)
    ))
  ),
})

export const ATTACHMENT_PANEL_HEIGHT_MIN = Number.parseFloat(
  designTokensForTheme('light')['--e-attachment-panel-height-min'],
)

type GrowableCard = {
  meta?: SettingsEnvelope
  size?: { width: number; height: number }
}

export type AttachmentPanelGrowth = Readonly<{
  meta: SettingsEnvelope | undefined
  size?: { width: number; height: number }
}>

export function attachmentPanelGrowth(
  card: GrowableCard,
  present: readonly AttachmentPanelKind[],
  how: 'arrived' | 'already-there' = 'arrived',
): AttachmentPanelGrowth | null {
  const alreadyGrown = readSetting(card, ATTACHMENT_PANELS_GROWN_SETTING)
  const unpaid = ATTACHMENT_PANEL_KINDS.filter(
    (kind) => present.includes(kind) && !alreadyGrown.includes(kind),
  )
  if (!unpaid.length) return null

  const grown = ATTACHMENT_PANEL_KINDS.filter(
    (kind) => alreadyGrown.includes(kind) || unpaid.includes(kind),
  )
  const meta = writeSetting(card, ATTACHMENT_PANELS_GROWN_SETTING, grown)

  const height = card.size?.height
  if (how === 'already-there' || height === undefined || card.size === undefined) return { meta }

  return {
    meta,
    size: {
      width: card.size.width,
      height: height + unpaid.length * ATTACHMENT_PANEL_HEIGHT_MIN,
    },
  }
}
