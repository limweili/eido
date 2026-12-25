// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardFolders } from '../../electron/workspaceBridgeContract'
import { useGraph } from '../graph/store'
import { resolveBoardWorkspaceId } from '../brain/boardFolders'
import { BoardFolderButton } from './BoardFolders'
import { useBoardFolders } from './useBoardFolders'

const original = Object.getOwnPropertyDescriptor(window, 'eidoWorkspaces')
const first: BoardFolders = { folders: [{ id: 'studio', name: 'Studio' }], workspaceId: 'first-set' }
const second: BoardFolders = { folders: [{ id: 'shop', name: 'Workshop' }], workspaceId: 'second-set' }
const empty: BoardFolders = { folders: [] }
const boardFolders = vi.fn(async (_id: string): Promise<BoardFolders> => empty)
const addBoardFolder = vi.fn(async (_id: string): Promise<BoardFolders> => first)
const removeBoardFolder = vi.fn(async (): Promise<BoardFolders> => empty)
function Consumer() {
  return <output>{useBoardFolders().workspaceId}</output>
}
beforeEach(() => {
  useGraph.setState({ currentIdeaId: 'a' })
  Object.defineProperty(window, 'eidoWorkspaces', {
    configurable: true, value: { boardFolders, addBoardFolder, removeBoardFolder },
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  if (original) Object.defineProperty(window, 'eidoWorkspaces', original)
  else Reflect.deleteProperty(window, 'eidoWorkspaces')
})
describe('Board folder access', () => {
  it('shares one header read across Asks and rechecks the native mapping at dispatch', async () => {
    boardFolders.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    render(<><BoardFolderButton /><Consumer /><Consumer /></>)
    expect(await screen.findAllByText('first-set')).toHaveLength(2)
    expect(boardFolders).toHaveBeenCalledExactlyOnceWith('a')
    expect(await resolveBoardWorkspaceId('a')).toBe('second-set')
    expect(addBoardFolder).not.toHaveBeenCalled()
  })

  it('keeps a late native selection on its original Board', async () => {
    let choose!: (set: BoardFolders) => void
    addBoardFolder.mockImplementationOnce(() => new Promise(resolve => { choose = resolve }))
    render(<BoardFolderButton />)
    const add = await screen.findByRole('button', { name: 'Add folder' })
    await waitFor(() => expect(add).toBeEnabled())
    fireEvent.click(add)
    expect(addBoardFolder).toHaveBeenCalledExactlyOnceWith('a')
    expect(add).toBeDisabled()
    boardFolders.mockResolvedValueOnce(second)
    act(() => useGraph.setState({ currentIdeaId: 'b' }))
    expect(await screen.findByText('Workshop')).toBeVisible()
    await act(async () => choose(first))
    expect(screen.queryByText('Studio')).toBeNull()
    expect(screen.getByText('Workshop')).toBeVisible()
  })

  it('keeps the Board scope during playback and notices a missing drive on return', async () => {
    boardFolders.mockResolvedValueOnce(first).mockResolvedValueOnce({
      ...first, folders: [{ ...first.folders[0], unavailable: true }],
    })
    const view = render(<><BoardFolderButton /><Consumer /></>)
    expect(await screen.findByText('first-set')).toBeVisible()
    view.rerender(<><BoardFolderButton hidden /><Consumer /></>)
    expect(screen.getByText('first-set')).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(<><BoardFolderButton /><Consumer /></>)
    fireEvent.focus(window)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Board folders' }))
      .toHaveAccessibleDescription('A folder is unavailable'))
  })

  it('never silently falls back when one of the selected folders disappears', async () => {
    boardFolders.mockResolvedValueOnce({ ...first, folders: [{ ...first.folders[0], unavailable: true }] })
    await expect(resolveBoardWorkspaceId('a')).rejects.toThrow()
    expect(await resolveBoardWorkspaceId(null)).toBeUndefined()
    expect(boardFolders).toHaveBeenCalledTimes(1)
  })
})
