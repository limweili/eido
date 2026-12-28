import type { AiProvider } from './aiProviderTypes'
import { quotedNames } from './modScope'
import { getOpenRouterCatalogSnapshot } from './openRouterCatalog'

export function imagesNotSent<T extends { kind: string }>(assets: readonly T[], provider: AiProvider, model: string): T[] {
  const images = assets.filter((asset) => asset.kind === 'image')
  if (!images.length || provider !== 'openrouter') return []
  return getOpenRouterCatalogSnapshot().byId.get(model)?.supportsVision === false ? images : []
}

type Outgoing<T> = Readonly<{ instruction: string; assets: T[] }>

export function withoutImagesNotSent<T extends { kind: string; name: string }>(
  prompt: Outgoing<T>, provider: AiProvider, model: string,
): Outgoing<T> {
  const notSent = new Set(imagesNotSent(prompt.assets, provider, model))
  if (!notSent.size) return prompt
  return {
    instruction: `${prompt.instruction}\n\n(Not sent because this model cannot read pictures: ${quotedNames([...notSent].map((asset) => asset.name))}.)`,
    assets: prompt.assets.filter((asset) => !notSent.has(asset)),
  }
}
