import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import type { CardAsset, SavedBoard } from '../src/graph/types'
import { useProfile020 } from './fixtures/profile020'

const { filesFrom020, open } = useProfile020()

function pdf(name: string, megabytes: number): CardAsset {
  const bytes = randomBytes(megabytes * 1_000_000)
  bytes.write('%PDF-1.4\n', 0, 'latin1')
  return {
    id: name,
    kind: 'file',
    name: `${name}.pdf`,
    mimeType: 'application/pdf',
    dataUrl: `data:application/pdf;base64,${bytes.toString('base64')}`,
    size: bytes.byteLength,
    createdAt: '2026-07-19T00:00:00.000Z',
  }
}

const withFile = (asset: CardAsset) => (saved: SavedBoard): SavedBoard => ({
  ...saved,
  cards: [...saved.cards, {
    id: `card-${asset.id}`,
    kind: 'note' as const,
    position: { x: 0, y: 4_000 },
    blocks: [{ id: `block-${asset.id}`, text: asset.name, kind: 'line' as const }],
    assets: [asset],
  }],
})

it('opens, saves and opens again with 55 MB PDFs on two Boards', { timeout: 240_000 }, async () => {
  const root = filesFrom020()
  const eido = await open(root)
  const [first, second] = (await eido.hydrate()).ideas.map(({ id }) => id)
  const [one, two] = [pdf('one', 55), pdf('two', 55)]
  await eido.saveBoard(withFile(one), first)
  await eido.saveBoard(withFile(two), second)
  await eido.close()

  const again = await open(root)
  await again.saveBoard((saved) => ({
    ...saved,
    cards: saved.cards.map((card) => card.id === 'card-one' ? { ...card, title: 'typed later' } : card),
  }), first)
  const { boards } = await again.hydrate()
  const saved = (ideaId: string, id: string) => boards[ideaId]!.cards.find((card) => card.id === id)
  expect(saved(first!, 'card-one')?.title).toBe('typed later')
  expect(saved(first!, 'card-one')?.assets?.[0]?.dataUrl === one.dataUrl).toBe(true)
  expect(saved(second!, 'card-two')?.assets?.[0]?.dataUrl === two.dataUrl).toBe(true)
})
