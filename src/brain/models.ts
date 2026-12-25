const MODEL_NAME_ACRONYMS = new Set(['gpt', 'ai', 'llm'])

export const DEFAULT_MODEL = 'openai/gpt-5.6-luna'
export const MAX_OPENROUTER_SLUG_LENGTH = 160

export const DEFAULT_MODEL_SLUGS = [
  DEFAULT_MODEL,
  'google/gemini-3.7-flash',
]

export function cleanModelSlug(value: string): string {
  return value.trim().replace(/^["'`‘’“”]+|["'`‘’“”]+$/g, '').trim()
}

export function isOpenRouterSlug(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MAX_OPENROUTER_SLUG_LENGTH
    && /^~?[a-zA-Z0-9][a-zA-Z0-9._:-]*\/[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(value)
}

export function modelLabel(slug: string | undefined): string {
  if (!slug) return modelLabel(DEFAULT_MODEL)
  const separator = slug.indexOf('/')
  if (separator < 0) return localModelLabel(slug)
  const parts = slug.slice(separator + 1).split('-').filter(Boolean)
  if (parts.length === 0) return slug
  return parts.map(titleCaseModelWord).join(' ')
}

function localModelLabel(slug: string): string {
  if (/[\d.]/.test(slug)) return slug
  return slug.split('-').map(titleCaseModelWord).join('-')
}

function titleCaseModelWord(word: string): string {
  const lower = word.toLowerCase()
  if (MODEL_NAME_ACRONYMS.has(lower)) return lower.toUpperCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}
