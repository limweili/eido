import type { AiProvider } from './aiProviderTypes'
import { quotedNames } from './modScope'
import { getOpenRouterCatalogSnapshot } from './openRouterCatalog'

const MODEL_LIST_TRUSTED_MS = 30 * 24 * 60 * 60 * 1000

export function readsNoImages(provider: AiProvider, model: string, at = Date.now()): boolean {
  if (provider !== 'openrouter') return false
  const { byId, fetchedAt } = getOpenRouterCatalogSnapshot()
  return byId.get(model)?.supportsVision === false && at - fetchedAt < MODEL_LIST_TRUSTED_MS
}

export function imagesNotSent<T extends { kind: string }>(
  assets: readonly T[], provider: AiProvider, model: string, at?: number,
): T[] {
  const images = assets.filter((asset) => asset.kind === 'image')
  return images.length && readsNoImages(provider, model, at) ? images : []
}

const NOT_SENT = '\n\n(Not sent because this model cannot read pictures: '

type Outgoing<T> = Readonly<{ instruction: string; assets: T[] }>

export function withoutImagesNotSent<T extends { kind: string; name: string }>(
  prompt: Outgoing<T>, provider: AiProvider, model: string,
): Outgoing<T> {
  const notSent = new Set(imagesNotSent(prompt.assets, provider, model))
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
