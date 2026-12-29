import type { Card, FollowUpMessage } from '../graph/types'
import { clearSetting, defineSetting, hasSetting, isSettingsEnvelope, readSetting, withCardEnvelope, writeSetting } from '../persistence/settingsEnvelope'

type NamesByQuestion = Readonly<Record<string, unknown>>

const FOLLOW_UP_IMAGES_NOT_SENT_SETTING = defineSetting<NamesByQuestion | undefined>({
  key: 'followUpImagesNotSent',
  fallback: undefined,
  accepts: isSettingsEnvelope,
})

export function followUpImagesNotSent(
  result: Pick<Card, 'meta'> | undefined,
  question: Pick<FollowUpMessage, 'id'>,
): readonly string[] | undefined {
  const names = readSetting(result, FOLLOW_UP_IMAGES_NOT_SENT_SETTING)?.[question.id]
  return Array.isArray(names) && names.length > 0 && names.every((name) => typeof name === 'string') ? names : undefined
}

export function withFollowUpImagesNotSent(
  result: Card,
  question: Pick<FollowUpMessage, 'id'>,
  names: readonly string[],
): Card {
  const { [question.id]: _replaced, ...others } = readSetting(result, FOLLOW_UP_IMAGES_NOT_SENT_SETTING) ?? {}
  const saved = names.length > 0 ? { ...others, [question.id]: [...names] } : others
  return withCardEnvelope(result, writeSetting(
    result, FOLLOW_UP_IMAGES_NOT_SENT_SETTING, Object.keys(saved).length > 0 ? saved : undefined,
  ))
}

export function withRenamedQuestionImagesNotSent(
  target: Card,
  source: Card,
  questions: readonly Pick<FollowUpMessage, 'id'>[],
  rename: (questionId: string) => string,
): Card {
  const saved = questions.flatMap((question) => {
    const names = followUpImagesNotSent(source, question)
    return names ? [[rename(question.id), [...names]] as const] : []
  })
  return saved.length > 0
    ? withCardEnvelope(target, writeSetting(target, FOLLOW_UP_IMAGES_NOT_SENT_SETTING, Object.fromEntries(saved)))
    : target
}

export function withoutFollowUpImagesNotSent(card: Card): Card {
  return hasSetting(card, FOLLOW_UP_IMAGES_NOT_SENT_SETTING)
    ? withCardEnvelope(card, clearSetting(card, FOLLOW_UP_IMAGES_NOT_SENT_SETTING)) : card
}
