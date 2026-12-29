import type { Card, FollowUpMessage } from '../graph/types'
import { clearSetting, defineSetting, hasSetting, isSettingsEnvelope, readSetting, withCardEnvelope, writeSetting } from '../persistence/settingsEnvelope'

type NamesByQuestionTime = Readonly<Record<string, unknown>>

const FOLLOW_UP_IMAGES_NOT_SENT_SETTING = defineSetting<NamesByQuestionTime | undefined>({
  key: 'followUpImagesNotSent',
  fallback: undefined,
  accepts: isSettingsEnvelope,
})

export function followUpImagesNotSent(
  result: Pick<Card, 'meta'> | undefined,
  question: Pick<FollowUpMessage, 'createdAt'>,
): readonly string[] | undefined {
  const names = readSetting(result, FOLLOW_UP_IMAGES_NOT_SENT_SETTING)?.[question.createdAt]
  return Array.isArray(names) && names.length > 0 && names.every((name) => typeof name === 'string') ? names : undefined
}

export function withFollowUpImagesNotSent(
  result: Card,
  question: Pick<FollowUpMessage, 'createdAt'>,
  names: readonly string[],
): Card {
  return withCardEnvelope(result, writeSetting(result, FOLLOW_UP_IMAGES_NOT_SENT_SETTING, {
    ...readSetting(result, FOLLOW_UP_IMAGES_NOT_SENT_SETTING),
    [question.createdAt]: [...names],
  }))
}

export function withoutFollowUpImagesNotSent(card: Card): Card {
  return hasSetting(card, FOLLOW_UP_IMAGES_NOT_SENT_SETTING)
    ? withCardEnvelope(card, clearSetting(card, FOLLOW_UP_IMAGES_NOT_SENT_SETTING)) : card
}
