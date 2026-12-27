import { chosenVersion, isCutOffVersion, isWithheldVersion } from '../graph/graphHelpers'
import type { Card, CardAsset, Output, SavedBoard } from '../graph/types'
import { isUnavailableAsset, unreadableCard, unreadableConnectionsInto } from '../graph/unreadable'

type NamedAsset = Pick<CardAsset, 'kind' | 'name' | 'dataUrl'>

function unavailableAssetsLine(assets: readonly NamedAsset[]): string {
  const missing = assets.filter(isUnavailableAsset)
  if (!missing.length) return ''
  const names = missing.map((asset) => `${asset.kind === 'image' ? 'picture' : 'file'} "${asset.name}"`)
  return `(Left out because ${missing.length === 1 ? 'it is' : 'they are'} no longer available: ${names.join(', ')}.)`
}

export function leftOutLine(card: Pick<Card, 'kind' | 'meta' | 'assets'>): string {
  const unreadable = unreadableCard(card)
  if (!unreadable) return unavailableAssetsLine(card.assets ?? [])
  const unsupported = unreadable.reason === 'unsupported'
  return card.kind === 'group'
    ? `(Left out: this group's own details ${unsupported
        ? 'are no longer supported in this version of Eido' : 'are damaged'}. The cards in it are included.)`
    : `(Left out: this card${unsupported
        ? ' is no longer supported in this version of Eido' : "'s saved data is damaged"}, so its content is not included.)`
}

export function withheldOutputLine(output: Output | undefined): string {
  return isWithheldVersion(output, chosenVersion(output))
    ? '(Left out: the AI stopped before it finished the text of this card, so that text is not included.)'
    : ''
}

export function incompleteOutputLine(output: Output | undefined): string {
  return withheldOutputLine(output) || (isCutOffVersion(chosenVersion(output))
    ? '(The text of this card is incomplete: the AI stopped before it finished.)'
    : '')
}

export function leftOutConnectionsLine(board: Pick<SavedBoard, 'settings'>, cardIds: Iterable<string>): string {
  const count = [...new Set(cardIds)].reduce((sum, id) => sum + unreadableConnectionsInto(board.settings, id), 0)
  if (!count) return ''
  return count === 1
    ? '(Left out: 1 connection could not be read, so the card it connected is not included.)'
    : `(Left out: ${count} connections could not be read, so the cards they connected are not included.)`
}

export function withLeftOut(text: string, leftOut: string | undefined): string {
  return [text, leftOut].filter(Boolean).join('\n')
}

export function sendableAssets(card: Pick<Card, 'meta' | 'assets'>): CardAsset[] {
  if (unreadableCard(card)) return []
  const assets = card.assets ?? []
  return assets.some(isUnavailableAsset) ? assets.filter((asset) => !isUnavailableAsset(asset)) : assets
}

export function withoutUnavailableAssets<T extends NamedAsset>(
  text: string,
  assets: readonly T[] | undefined,
): { text: string; assets: readonly T[] | undefined } {
  if (!assets?.some(isUnavailableAsset)) return { text, assets }
  return {
    text: `${text}\n\n${unavailableAssetsLine(assets)}`,
    assets: assets.filter((asset) => !isUnavailableAsset(asset)),
  }
}
