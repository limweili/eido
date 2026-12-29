import type { AiProvider } from './aiProviderTypes'
import { quotedNames } from './modScope'
import { getOpenRouterCatalogSnapshot } from './openRouterCatalog'

const MODEL_LIST_TRUSTED_MS = 30 * 24 * 60 * 60 * 1000

export function readsNoImages(provider: AiProvider, model: string): boolean {
  if (provider !== 'openrouter') return false
  const { byId, fetchedAt } = getOpenRouterCatalogSnapshot()
  const age = Date.now() - fetchedAt
  return byId.get(model)?.supportsVision === false && age >= 0 && age < MODEL_LIST_TRUSTED_MS
}

export function imagesNotSent<T extends { kind: string }>(
  assets: readonly T[], provider: AiProvider, model: string,
): T[] {
  const images = assets.filter((asset) => asset.kind === 'image')
  return images.length && readsNoImages(provider, model) ? images : []
}

const NOT_SENT = '\n\n(Not sent because this model cannot read pictures: '

type Outgoing<T> = Readonly<{ instruction: string; assets: T[] }>

export function withoutImagesNotSent<T extends { kind: string; name: string }>(
  prompt: Outgoing<T>, provider: AiProvider, model: string,
): Outgoing<T> {
  return withoutImages(prompt, imagesNotSent(prompt.assets, provider, model))
}

export function withoutImages<T extends { name: string }>(prompt: Outgoing<T>, images: readonly T[]): Outgoing<T> {
  const notSent = new Set(images)
  if (!notSent.size) return prompt
  return {
    instruction: `${prompt.instruction}${NOT_SENT}${quotedNames([...notSent].map((asset) => asset.name))}.)`,
    assets: prompt.assets.filter((asset) => !notSent.has(asset)),
  }
}

export function saysImagesNotSent(instruction: string, images: readonly { kind: string; name: string }[]): boolean {
  const start = instruction.endsWith('.)') ? instruction.lastIndexOf(NOT_SENT) : -1
  if (start < 0) return false
  const names = instruction.slice(start + NOT_SENT.length)
  return images.some((asset) => asset.kind === 'image' && names.includes(quotedNames([asset.name])))
}
