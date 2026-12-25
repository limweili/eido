// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CardAsset } from '../graph/types'
import { useAskDraft } from '../canvas/cards/AskDraft'
import { assetsFromFiles } from '../shared/clipboardAssets'

vi.mock('../shared/clipboardAssets', async original => ({
  ...await original<typeof import('../shared/clipboardAssets')>(),
  assetsFromFiles: vi.fn(),
}))

const picture: CardAsset = {
  id: 'picture',
  kind: 'image',
  name: 'private.png',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,aGVsbG8=',
  size: 5,
  createdAt: '2026-01-01T00:00:00.000Z',
}
let finishReading: (assets: CardAsset[]) => void

beforeEach(() => {
  vi.mocked(assetsFromFiles).mockReturnValue(new Promise(resolve => { finishReading = resolve }))
})

afterEach(cleanup)

function startAdding() {
  const hook = renderHook(({ board, card }) => useAskDraft(board, card), {
    initialProps: { board: 'board-a', card: 'ask-a' },
  })
  let added!: Promise<void>
  act(() => { added = hook.result.current.addFiles([new File(['hello'], 'private.png', { type: 'image/png' })]) })
  const finish = () => act(async () => {
    finishReading([picture])
    await added
  })
  return { ...hook, finish }
}

it('adds the picture to the message it was chosen for', async () => {
  const { result, finish } = startAdding()
  await finish()
  expect(result.current.draft.attachments.map(file => file.name)).toEqual(['private.png'])
})

it.each([
  ['another Card', { board: 'board-a', card: 'ask-b' }],
  ['another Board', { board: 'board-b', card: 'ask-a' }],
])('never moves a picture that is still loading into a message on %s', async (_name, next) => {
  const { result, rerender, finish } = startAdding()
  rerender(next)
  await finish()
  expect(result.current.draft.attachments).toEqual([])
})

it('never adds a picture that is still loading after the message was cleared', async () => {
  const { result, finish } = startAdding()
  act(() => result.current.clear())
  await finish()
  expect(result.current.draft.attachments).toEqual([])
})

it.each([
  ['another Card', { board: 'board-a', card: 'ask-b' }],
  ['another Board', { board: 'board-b', card: 'ask-a' }],
])('never gives back an unsent message to %s', (_name, next) => {
  const { result, rerender } = renderHook(({ board, card }) => useAskDraft(board, card), {
    initialProps: { board: 'board-a', card: 'ask-a' },
  })
  act(() => result.current.setText('Private question'))
  let giveBack!: () => void
  act(() => { giveBack = result.current.take() })
  rerender(next)
  act(() => giveBack())
  expect(result.current.draft.text).toBe('')
})
