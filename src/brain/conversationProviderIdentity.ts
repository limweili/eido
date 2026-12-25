import type { Card } from '../graph/types'
import { defineSetting, isSettingsEnvelope, readSetting, withCardEnvelope, writeSetting } from '../persistence/settingsEnvelope'
import { isAiProvider, type AiProvider } from './aiProviderTypes'

type VersionProviders = Readonly<Record<string, unknown>>

const CONVERSATION_PROVIDERS = defineSetting<VersionProviders | undefined>({
  key: 'conversationProviders',
  fallback: undefined,
  accepts: isSettingsEnvelope,
})

export function conversationProviders(
  result: Pick<Card, 'meta'> | undefined,
  versionNumber: number,
): readonly AiProvider[] | undefined | null {
  const providers = readSetting(result, CONVERSATION_PROVIDERS)?.[String(versionNumber)]
  if (providers === undefined) return undefined
  return Array.isArray(providers) && providers.every(isAiProvider) ? providers : null
}

export function withConversationProviders(
  result: Card,
  versionNumber: number,
  providers: readonly AiProvider[],
): Card {
  return withCardEnvelope(result, writeSetting(result, CONVERSATION_PROVIDERS, {
    ...readSetting(result, CONVERSATION_PROVIDERS),
    [String(versionNumber)]: [...providers],
  }))
}
