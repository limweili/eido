import { roomParticipants, type DebateParticipant } from './askMode'
import type { BoardAiSettings, Card, RunRecord, SavedBoard, ReasoningEffort } from '../graph/types'
import { nearestReasoningEffort, REASONING_EFFORTS } from '../graph/types'
import { boardAiSettingsOf } from '../graph/boardAiSettings'
import { defineSetting, readSetting } from '../persistence/settingsEnvelope'
import { isProfileReviewExecution, resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { defaultModelsForProvider, isAiProvider, providerOf, type AiProvider } from './aiProviderTypes'

export const CARD_AI_PROVIDER_SETTING = defineSetting<AiProvider | undefined>({
  key: 'aiProvider',
  fallback: undefined,
  accepts: isAiProvider,
})

export const CARD_CLI_REASONING_SETTING = defineSetting<ReasoningEffort | undefined>({
  key: 'cliReasoningEffort',
  fallback: undefined,
  accepts: (value) => REASONING_EFFORTS.includes(value as ReasoningEffort),
})

export const CARD_CLI_WORKSPACE_SETTING = defineSetting<string | undefined>({
  key: 'cliWorkspaceId',
  fallback: undefined,
  accepts: (value) => typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
})

type AiCard = Pick<Card, 'meta' | 'model'>

export function cardAiProvider(
  card: Pick<Card, 'meta'> | undefined,
  settings: Readonly<{ provider?: AiProvider }>,
): AiProvider {
  return isProfileReviewExecution()
    ? 'openrouter'
    : readSetting(card, CARD_AI_PROVIDER_SETTING) ?? settings.provider ?? 'openrouter'
}

export function resolveCardAiSettings<Settings extends BoardAiSettings>(
  card: AiCard | undefined,
  settings: Settings,
): Settings & { provider: AiProvider } {
  const provider = cardAiProvider(card, settings)
  const catalog = provider === (settings.provider ?? 'openrouter')
    ? { model: settings.model, models: settings.models }
    : settings.providerModels?.[provider]
  const models = catalog?.models ?? defaultModelsForProvider(provider)
  const model = resolveProfileReviewModel(card?.model || catalog?.model || models[0] || '')
  return {
    ...settings,
    provider,
    model,
    models: [...models],
    reasoningEffort: nearestReasoningEffort(
      provider,
      readSetting(card, CARD_CLI_REASONING_SETTING) ?? settings.reasoningEffort,
      model,
    ),
  }
}

export function followUpModel(
  run: Pick<RunRecord, 'provider' | 'model'>,
  card: AiCard | undefined,
  settings: BoardAiSettings,
): string {
  const { provider, model } = resolveCardAiSettings(card, settings)
  return resolveProfileReviewModel((providerOf(run) === provider && !card?.model ? run.model : model) || model)
}

export function cardAiSettingsForBoard(board: Pick<SavedBoard, 'aiSettings'>, card?: AiCard): BoardAiSettings & { provider: AiProvider } {
  return resolveCardAiSettings(card, boardAiSettingsOf(board) ?? { model: '', models: [], reasoningEffort: 'medium' })
}

export function askAiSettingsForBoard(board: SavedBoard, card?: Card) {
  const primary = cardAiSettingsForBoard(board, card)
  if (card?.kind !== 'askAi') return primary
  const speakers = roomParticipants(board, card, undefined, primary.model)
  return speakers.length === 1 ? resolveRoomAiSettings(card, primary, speakers[0]) : primary
}

export function roomAiProvider(
  card: Pick<Card, 'meta'> | undefined,
  settings: Readonly<{ provider?: AiProvider }>,
  speaker?: DebateParticipant,
): AiProvider {
  return speaker && speaker.id !== 'default' && isAiProvider(speaker.provider) && !isProfileReviewExecution()
    ? speaker.provider : cardAiProvider(card, settings)
}

export function resolveRoomAiSettings<Settings extends BoardAiSettings>(
  card: AiCard | undefined,
  settings: Settings,
  speaker?: DebateParticipant,
): Settings & { provider: AiProvider } {
  const ask = resolveCardAiSettings(card, settings)
  if (!speaker || speaker.id === 'default' || isProfileReviewExecution()) return ask
  const provider = roomAiProvider(card, settings, speaker)
  const model = speaker.model
  const catalog = provider === (settings.provider ?? 'openrouter')
    ? settings.models : settings.providerModels?.[provider]?.models
  const effort = CARD_CLI_REASONING_SETTING.accepts(speaker.reasoningEffort)
    ? speaker.reasoningEffort : undefined
  return {
    ...settings,
    provider,
    model,
    models: [...(catalog ?? defaultModelsForProvider(provider))],
    reasoningEffort: nearestReasoningEffort(provider,
      effort ?? (provider === ask.provider ? ask.reasoningEffort : settings.reasoningEffort), model),
  }
}
