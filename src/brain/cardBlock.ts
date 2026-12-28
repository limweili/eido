import type { CompiledInstruction, ContextEntry } from './compiler'

export type CardStrength = 'light' | 'strong' | 'avoid'

export type CardSections = Pick<CompiledInstruction['sections'], 'buildOn' | 'influences' | 'alreadyExplored' | 'leftOut'>

export const CARDS_HEADING = '## CARDS'

const attributeText = (value: string) => value.replace(/\s+/g, ' ').trim()
  .replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const cardBody = (value: string) => value.trim().replace(/<(?=\s*\/?\s*card\b)/gi, '&lt;')

export function renderCard(
  entry: Pick<ContextEntry, 'label' | 'text'> & Partial<Pick<ContextEntry, 'assets' | 'reason'>>,
  strength?: CardStrength,
): string {
  const title = attributeText(entry.label)
  const reason = strength === 'avoid' ? attributeText(entry.reason ?? '') : ''
  const open = [
    '<card',
    title ? ` title="${title}"` : '',
    strength ? ` strength="${strength}"` : '',
    reason ? ` reason="${reason}"` : '',
    '>',
  ].join('')
  const attached = (entry.assets ?? []).map((asset) => `[${asset.kind}: ${asset.name}]`).join(' ')
  return [open, cardBody(entry.text), cardBody(attached), '</card>'].filter(Boolean).join('\n')
}

export function renderCardsBlock(sections: CardSections, heading = CARDS_HEADING): string {
  const cards = [
    ...sections.influences.map((entry) => renderCard(entry, 'light')),
    ...sections.buildOn.map((entry) => renderCard(entry, 'strong')),
    ...sections.alreadyExplored.map((entry) => renderCard(entry, 'avoid')),
    sections.leftOut ?? '',
  ].filter(Boolean)
  return cards.length ? `${heading}\n${cards.join('\n\n')}` : ''
}
