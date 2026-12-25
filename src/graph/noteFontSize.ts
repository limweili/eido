import { defineSetting, hasSetting, readSetting } from '../persistence/settingsEnvelope'
import type { SettingsEnvelopeCarrier } from '../persistence/settingsEnvelope'
import {
  NOTE_FONT_STEP_DEFAULT,
  normalizeNoteFontStep,
} from '../ui/tokens'

export type NoteFontSize = 1 | 2 | 3 | 4 | 5 | 6

export type LegacyNoteFontSize = 'small' | 'medium' | 'large'

export type StoredNoteFontSize = NoteFontSize | LegacyNoteFontSize

export const DEFAULT_NOTE_FONT_SIZE: NoteFontSize = NOTE_FONT_STEP_DEFAULT

export const NOTE_FONT_SIZE_META_KEY = 'noteFontSize'

export const NOTE_FONT_SIZE_SETTING = defineSetting<StoredNoteFontSize>({
  key: NOTE_FONT_SIZE_META_KEY,
  fallback: DEFAULT_NOTE_FONT_SIZE,
  accepts: (value) => normalizeNoteFontStep(value) !== undefined,
})

export type NoteFontSizeCarrier = SettingsEnvelopeCarrier & { fontSize?: unknown }

export function isNoteFontSize(value: unknown): value is NoteFontSize {
  return normalizeNoteFontStep(value) === value
}

export function noteFontSizeOf(card: NoteFontSizeCarrier | undefined): NoteFontSize {
  const stored = hasSetting(card, NOTE_FONT_SIZE_SETTING)
    ? readSetting(card, NOTE_FONT_SIZE_SETTING)
    : typeof card?.fontSize === 'string' ? card.fontSize : undefined
  return normalizeNoteFontStep(stored) as NoteFontSize | undefined ?? DEFAULT_NOTE_FONT_SIZE
}

export function hasLegacyNoteFontSize(card: NoteFontSizeCarrier | undefined): boolean {
  return card !== undefined && card.fontSize !== undefined
}
