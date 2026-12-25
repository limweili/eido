import { expect, it, vi } from 'vitest'
import { useProfile020 } from './fixtures/profile020'

const { filesFrom020, open } = useProfile020()

it('closes and opens again with everything in it when the automatic copy cannot be made', async () => {
  const root = filesFrom020()
  let full = false
  const attempted = vi.fn()
  const eido = await open(root, {
    afterGenerationFilesFlushed: () => {
      attempted()
      if (full) throw new Error('synthetic full disk')
    },
  })
  await eido.saveBoard((board) => ({ ...board, cards: board.cards.slice(0, -1) }))
  const saved = await eido.hydrate()
  full = true
  await eido.close()

  expect(attempted).toHaveBeenCalled()
  const again = await open(root)
  expect(again.state).toBe('ready')
  expect((await again.hydrate()).boards).toEqual(saved.boards)
})
