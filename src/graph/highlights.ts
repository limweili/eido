import { newId } from '../shared/ids'
import { findHighlightSigns, unescapeMarkdownPunctuation } from '../shared/markdown'
import { countMatchesBefore } from '../shared/textMatch'
import type { Card, Highlight, HighlightTag, SavedBoard } from './types'

export type HighlightPaletteColor = {
  id: string
  bg: string
  swatch: string
}

export const HIGHLIGHT_PALETTE: readonly HighlightPaletteColor[] = [
  { id: 'yellow', bg: 'var(--e-hl-yellow)', swatch: 'var(--e-hl-yellow-dot)' },
  { id: 'green', bg: 'var(--e-hl-green)', swatch: 'var(--e-hl-green-dot)' },
  { id: 'blue', bg: 'var(--e-hl-blue)', swatch: 'var(--e-hl-blue-dot)' },
  { id: 'pink', bg: 'var(--e-hl-pink)', swatch: 'var(--e-hl-pink-dot)' },
  { id: 'orange', bg: 'var(--e-hl-orange)', swatch: 'var(--e-hl-orange-dot)' },
  { id: 'purple', bg: 'var(--e-hl-purple)', swatch: 'var(--e-hl-purple-dot)' },
  { id: 'teal', bg: 'var(--e-hl-teal)', swatch: 'var(--e-hl-teal-dot)' },
  { id: 'red', bg: 'var(--e-hl-red)', swatch: 'var(--e-hl-red-dot)' },
  { id: 'brown', bg: 'var(--e-hl-brown)', swatch: 'var(--e-hl-brown-dot)' },
  { id: 'gray', bg: 'var(--e-hl-gray)', swatch: 'var(--e-hl-gray-dot)' },
]

export const DEFAULT_HIGHLIGHT_TAG_NAME = 'Important'

export function paletteColor(colorId: string): HighlightPaletteColor {
  return HIGHLIGHT_PALETTE.find((color) => color.id === colorId) ?? HIGHLIGHT_PALETTE[0]
}

export function nextTagColor(tags: HighlightTag[]): string {
  const usage = new Map(HIGHLIGHT_PALETTE.map((color) => [color.id, 0]))
  for (const tag of tags) {
    if (usage.has(tag.color)) usage.set(tag.color, (usage.get(tag.color) ?? 0) + 1)
  }
  let best = HIGHLIGHT_PALETTE[0].id
  let bestCount = Number.POSITIVE_INFINITY
  for (const color of HIGHLIGHT_PALETTE) {
    const count = usage.get(color.id) ?? 0
    if (count < bestCount) {
      best = color.id
      bestCount = count
    }
  }
  return best
}

export function makeHighlightTag(name: string, tags: HighlightTag[]): HighlightTag {
  return {
    id: newId('tag'),
    name: name.trim() || DEFAULT_HIGHLIGHT_TAG_NAME,
    color: nextTagColor(tags),
    createdAt: new Date().toISOString(),
  }
}

export function findTagByName(tags: HighlightTag[], name: string): HighlightTag | undefined {
  const wanted = name.trim().toLowerCase()
  return wanted ? tags.find((tag) => tag.name.trim().toLowerCase() === wanted) : undefined
}

function withoutHighlightSigns(text: string, signs: number[]): string {
  return [0, ...signs.map((sign) => sign + 2)].map((from, index) => text.slice(from, signs[index])).join('')
}

function isLegacyMarkedNote(card: Card): boolean {
  return card.kind === 'note' && card.blocks.some((block) => findHighlightSigns(block.text).length > 0)
}

type LegacyMigrationResult = {
  cards: Card[]
  highlights: Highlight[]
  highlightTags: HighlightTag[]
}

export function migrateLegacyHighlights(board: SavedBoard): LegacyMigrationResult {
  const highlights = board.highlights ?? []
  const highlightTags = board.highlightTags ?? []
  if (!board.cards.some(isLegacyMarkedNote)) return { cards: board.cards, highlights, highlightTags }

  const tags = [...highlightTags]
  let defaultTag = findTagByName(tags, DEFAULT_HIGHLIGHT_TAG_NAME) ?? tags[0]
  if (!defaultTag) {
    defaultTag = makeHighlightTag(DEFAULT_HIGHLIGHT_TAG_NAME, tags)
    tags.push(defaultTag)
  }

  const migrated: Highlight[] = []
  const cards = board.cards.map((card) => {
    if (!isLegacyMarkedNote(card)) return card

    const marked = card.blocks.map(({ text }) => {
      const pairs = findHighlightSigns(text)
      const signs = pairs.flat().sort((left, right) => left - right)
      return { pairs, signs, withoutSigns: withoutHighlightSigns(text, signs) }
    })
    const cardText = marked.map(({ withoutSigns }) => withoutSigns).join('\n')
    let blockStart = 0
    marked.forEach(({ pairs, signs, withoutSigns }) => {
      const placeOf = (sign: number) => blockStart + sign - 2 * signs.indexOf(sign)
      for (const [open, close] of pairs) {
        const start = placeOf(open)
        const text = unescapeMarkdownPunctuation(cardText.slice(start, placeOf(close)))
        const textBefore = unescapeMarkdownPunctuation(cardText.slice(0, start))
        migrated.push({
          id: newId('hl'),
          cardId: card.id,
          tagId: defaultTag.id,
          text,
          occurrence: countMatchesBefore(unescapeMarkdownPunctuation(cardText), text, textBefore.length),
          createdAt: new Date().toISOString(),
        })
      }
      blockStart += withoutSigns.length + 1
    })
    const blocks = card.blocks.map((block, index) => ({ ...block, text: marked[index].withoutSigns }))

    return { ...card, blocks }
  })

  return { cards, highlights: [...highlights, ...migrated], highlightTags: tags }
}
