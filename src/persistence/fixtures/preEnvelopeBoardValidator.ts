const PRE_ENVELOPE_LIVE_PROVIDER_IDS = ['openrouter', 'claude-code', 'codex', 'antigravity'] as const
const PRE_ENVELOPE_PERSISTED_PROVIDER_IDS: readonly string[] = [
  ...PRE_ENVELOPE_LIVE_PROVIDER_IDS,
  'gemini',
]

export const PRE_ENVELOPE_BOARD_KEYS = [
  'version',
  'cards',
  'connections',
  'outputs',
  'runs',
  'highlights',
  'highlightTags',
  'intentLog',
  'visualDecayEnabled',
  'aiSettings',
  'compactionSummaries',
  'updatedAt',
] as const

export const PRE_ENVELOPE_IDEA_KEYS = [
  'id',
  'name',
  'createdAt',
  'updatedAt',
  'lastOpenedAt',
] as const

export const PRE_ENVELOPE_BOARD_SETTINGS_KEYS = [
  'model',
  'models',
  'provider',
  'providerModels',
  'reasoningEffort',
  'systemPrompt',
  'chainConfirmThreshold',
  'compactionMode',
] as const

export class PreEnvelopeBoardValidationError extends Error {}

export function validatePreEnvelopeBoard(board: unknown, path: string): void {
  if (!isPlainRecord(board) || !hasOnlyKeys(board, PRE_ENVELOPE_BOARD_KEYS)
    || board.version !== 1 || !canonicalTimestamp(board.updatedAt)
    || !Array.isArray(board.cards) || !Array.isArray(board.connections)
    || !Array.isArray(board.outputs) || !Array.isArray(board.runs)
    || (board.intentLog !== undefined && !Array.isArray(board.intentLog))
    || (board.highlights !== undefined && !Array.isArray(board.highlights))
    || (board.highlightTags !== undefined && !Array.isArray(board.highlightTags))
    || (board.compactionSummaries !== undefined && !Array.isArray(board.compactionSummaries))) {
    fail(`${path} is not a current SavedBoard`)
  }
  if (board.visualDecayEnabled !== undefined) fail(`${path}.visualDecayEnabled is retired`)
  if (board.aiSettings !== undefined) validatePreEnvelopeBoardSettings(board.aiSettings, `${path}.aiSettings`)
}

export function validatePreEnvelopeIdea(idea: unknown, path: string): void {
  if (!isPlainRecord(idea) || !hasExactKeys(idea, PRE_ENVELOPE_IDEA_KEYS)
    || !nonEmptyString(idea.id) || typeof idea.name !== 'string'
    || !canonicalTimestamp(idea.createdAt) || !canonicalTimestamp(idea.updatedAt)
    || !canonicalTimestamp(idea.lastOpenedAt)) fail(`${path} is not a current Idea`)
}

export function validatePreEnvelopeBoardSettings(value: unknown, path: string): void {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, PRE_ENVELOPE_BOARD_SETTINGS_KEYS)
    || !nonEmptyString(value.model) || !isStringArray(value.models)
    || (value.provider !== undefined
      && (typeof value.provider !== 'string'
        || !PRE_ENVELOPE_PERSISTED_PROVIDER_IDS.includes(value.provider)))
    || (value.providerModels !== undefined && !validPreEnvelopeProviderModelSettingsMap(value.providerModels))
    || typeof value.reasoningEffort !== 'string'
    || !['xhigh', 'high', 'medium', 'low', 'minimal', 'none'].includes(value.reasoningEffort)
    || (value.systemPrompt !== undefined && typeof value.systemPrompt !== 'string')
    || (value.chainConfirmThreshold !== undefined && !nonNegativeSafeInteger(value.chainConfirmThreshold))
    || (value.compactionMode !== undefined
      && (typeof value.compactionMode !== 'string'
        || !['never', 'when-needed', 'eager'].includes(value.compactionMode)))) {
    fail(`${path} is not current Board settings`)
  }
}

function validPreEnvelopeProviderModelSettingsMap(value: unknown): boolean {
  if (!hasOnlyKeys(value, PRE_ENVELOPE_PERSISTED_PROVIDER_IDS)) return false
  if (!PRE_ENVELOPE_LIVE_PROVIDER_IDS.every((provider) => provider in (value as object))) return false
  return Object.values(value as Record<string, unknown>).every((selection) => {
    return hasExactKeys(selection, ['model', 'models'])
      && nonEmptyString((selection as Record<string, unknown>).model)
      && isStringArray((selection as Record<string, unknown>).models)
      && ((selection as Record<string, unknown>).models as string[])
        .includes((selection as Record<string, unknown>).model as string)
  })
}

function fail(message: string): never {
  throw new PreEnvelopeBoardValidationError(message)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasOnlyKeys(value: unknown, allowed: readonly string[]): boolean {
  if (!isPlainRecord(value)) return false
  const allowedSet = new Set(allowed)
  return Object.keys(value).every((key) => allowedSet.has(key))
}

function hasExactKeys(value: unknown, expected: readonly string[]): boolean {
  return isPlainRecord(value)
    && Object.keys(value).sort().join(',') === [...expected].sort().join(',')
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => nonEmptyString(entry))
}

function nonNegativeSafeInteger(value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) >= 0 && !Object.is(value, -0)
}

function canonicalTimestamp(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const milliseconds = Date.parse(value)
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value
}
