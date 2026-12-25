import type { Card } from '../graph/types'
import { defineSetting, isSettingsEnvelope, readSetting } from '../persistence/settingsEnvelope'

export const RESEARCH_JOB_META_KEY = 'researchJob'

export type ResearchJobRef = Readonly<{
  id: string
  submittedAt: string
}>

export const RESEARCH_JOB_SETTING = defineSetting<ResearchJobRef | null>({
  key: RESEARCH_JOB_META_KEY,
  fallback: null,
  accepts: (value) => isSettingsEnvelope(value)
    && typeof value.id === 'string'
    && value.id.trim() !== ''
    && typeof value.submittedAt === 'string',
})

export function researchJobOf(card: Pick<Card, 'meta'> | undefined): ResearchJobRef | null {
  const value = readSetting(card, RESEARCH_JOB_SETTING)
  return value === null ? null : { id: value.id, submittedAt: value.submittedAt }
}
