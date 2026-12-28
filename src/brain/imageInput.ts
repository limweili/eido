import type { AiProvider } from './aiProviderTypes'
import type { AskPrompt } from './askV3Prompt'
import { getOpenRouterCatalogSnapshot } from './openRouterCatalog'

export function imagesNotSent<T extends { kind: string }>(assets: readonly T[], provider: AiProvider, model: string): T[] {
  const images = assets.filter((asset) => asset.kind === 'image')
  if (!images.length || provider !== 'openrouter') return []
  return getOpenRouterCatalogSnapshot().byId.get(model)?.supportsVision === false ? images : []
}

export function withoutImagesNotSent(prompt: AskPrompt, provider: AiProvider, model: string): AskPrompt {
  const notSent = new Set(imagesNotSent(prompt.assets, provider, model))
  if (!notSent.size) return prompt
  const names = [...notSent].map((asset) => `"${asset.name}"`).join(', ')
  return {
    instruction: `${prompt.instruction}\n\n(Not sent because this model cannot read pictures: ${names}.)`,
    assets: prompt.assets.filter((asset) => !notSent.has(asset)),
  }
}
