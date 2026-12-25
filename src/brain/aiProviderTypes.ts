export type AiProvider = 'openrouter' | 'claude-code' | 'codex' | 'antigravity'

export type LocalHarnessId = Exclude<AiProvider, 'openrouter'>

export type LocalHarnessSettings = Readonly<{
  command: string
  paused?: true
}>

export type LocalHarnessSettingsMap = Readonly<Record<LocalHarnessId, LocalHarnessSettings>>

export type ProviderModelSettings = Readonly<{
  model: string
  models: readonly string[]
}>

export type ProviderModelSettingsMap = Readonly<Record<AiProvider, ProviderModelSettings>>

export const AI_PROVIDERS: readonly AiProvider[] = [
  'openrouter',
  'claude-code',
  'codex',
  'antigravity',
]

const RETIRED_AI_PROVIDERS: Readonly<Record<string, AiProvider>> = {
  gemini: 'antigravity',
}

export const DEFAULT_LOCAL_HARNESS_SETTINGS: LocalHarnessSettingsMap = {
  'claude-code': { command: 'claude' },
  codex: { command: 'codex' },
  antigravity: { command: 'agy' },
}

export const DEFAULT_HARNESS_MODELS: Readonly<Record<LocalHarnessId, readonly string[]>> = {
  'claude-code': ['default', 'fable', 'opus', 'sonnet', 'haiku'],
  codex: ['default', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'],
  antigravity: ['default'],
}

export function isAiProvider(value: unknown): value is AiProvider {
  return AI_PROVIDERS.includes(value as AiProvider)
}

export function replacementForRetiredProvider(value: unknown): AiProvider | null {
  return typeof value === 'string' ? RETIRED_AI_PROVIDERS[value] ?? null : null
}

export function isLocalHarness(value: AiProvider): value is LocalHarnessId {
  return value !== 'openrouter'
}

export function defaultModelsForProvider(provider: AiProvider): string[] {
  return provider === 'openrouter'
    ? []
    : [...DEFAULT_HARNESS_MODELS[provider]]
}

export function providerOf(record: Readonly<{ provider?: AiProvider }>): AiProvider {
  return record.provider ?? 'openrouter'
}

export function providerIdentity(provider: AiProvider): { provider?: AiProvider } {
  return provider === 'openrouter' ? {} : { provider }
}
