// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { BoardFolders } from '../../electron/workspaceBridgeContract'
import { useGraph } from '../graph/store'
import { resolveBoardWorkspaceId } from '../brain/boardFolders'
import { startCliWork } from '../brain/cliWork'
import { restartHold } from '../shared/unsentWork'
import { BoardFolderButton } from './BoardFolders'
import { useBoardFolders } from './useBoardFolders'

const original = Object.getOwnPropertyDescriptor(window, 'eidoWorkspaces')
const first: BoardFolders = { folders: [{ id: 'studio', name: 'Studio' }], workspaceId: 'first-set' }
const second: BoardFolders = { folders: [{ id: 'shop', name: 'Workshop' }], workspaceId: 'second-set' }
const reference: BoardFolders = { folders: [{ id: 'notes', name: 'Notes', readOnly: true }], workspaceId: 'reference-set' }
const empty: BoardFolders = { folders: [] }
const boardFolders = vi.fn(async (_id: string): Promise<BoardFolders> => empty)
const addBoardFolder = vi.fn(async (_id: string): Promise<BoardFolders> => first)
const addReadOnlyBoardFolder = vi.fn(async (_id: string): Promise<BoardFolders> => reference)
const setBoardFolderAccess = vi.fn(async (_id: string, _folder: string, _readOnly: boolean): Promise<BoardFolders> => empty)
const removeBoardFolder = vi.fn(async (): Promise<BoardFolders> => empty)
function Consumer() {
  return <output>{useBoardFolders().workspaceId}</output>
}
beforeEach(() => {
  useGraph.setState({ currentIdeaId: 'a' })
  Object.defineProperty(window, 'eidoWorkspaces', {
    configurable: true, value: { boardFolders, addBoardFolder, addReadOnlyBoardFolder, removeBoardFolder, setBoardFolderAccess },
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
    fireEvent.click(await screen.findByRole('button', { name: 'Board folders' }))
    const add = await screen.findByRole('button', { name: 'Add folder' })
    await waitFor(() => expect(add).toBeEnabled())
    fireEvent.click(add)
    expect(addBoardFolder).toHaveBeenCalledExactlyOnceWith('a')
    expect(add).toBeDisabled()
    boardFolders.mockResolvedValueOnce(second)
    act(() => useGraph.setState({ currentIdeaId: 'b' }))
    expect((await screen.findAllByText('Workshop'))[0]).toBeVisible()
    await act(async () => choose(first))
    expect(screen.queryByText('Studio')).toBeNull()
    expect(screen.getAllByText('Workshop')[0]).toBeVisible()
  })

  it('offers read-only access as its own choice and marks the folder', async () => {
    render(<BoardFolderButton />)
    fireEvent.click(await screen.findByRole('button', { name: 'Board folders' }))
    const add = await screen.findByRole('button', { name: 'Add read-only folder' })
    await waitFor(() => expect(add).toBeEnabled())
    fireEvent.click(add)
    expect(await screen.findByText('Read only')).toBeVisible()
    expect(addReadOnlyBoardFolder).toHaveBeenCalledExactlyOnceWith('a')
    expect(addBoardFolder).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Agents can read files here, but not change them.')
  })

  it('switches a folder between edit and read-only access, and shows only the access it was given', async () => {
    boardFolders.mockResolvedValueOnce(first)
    setBoardFolderAccess.mockResolvedValueOnce({ ...first, folders: [{ ...first.folders[0]!, readOnly: true }] })
    render(<BoardFolderButton />)
    fireEvent.click(await screen.findByRole('button', { name: 'Board folders' }))
    const access = await screen.findByRole('switch', { name: 'Let agents edit Studio' })
    expect(access).toBeChecked()
    expect(screen.getByText('Can edit')).toBeVisible()
    fireEvent.click(access)
    expect(await screen.findByText('Read only')).toBeVisible()
    expect(setBoardFolderAccess).toHaveBeenLastCalledWith('a', 'studio', true)
    let answer!: (set: BoardFolders) => void
    setBoardFolderAccess.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    fireEvent.click(screen.getByRole('switch', { name: 'Let agents edit Studio' }))
    expect(setBoardFolderAccess).toHaveBeenLastCalledWith('a', 'studio', false)
    expect(screen.getByRole('switch', { name: 'Let agents edit Studio' })).toBeDisabled()
    expect(screen.getByText('Read only')).toBeVisible()
    await act(async () => answer(first))
    expect(screen.getByText('Can edit')).toBeVisible()
    expect(screen.getByRole('switch', { name: 'Let agents edit Studio' })).toBeChecked()
  })

  it('holds a restart while the user is asked, and shows the new access also after leaving the Board', async () => {
    boardFolders.mockResolvedValueOnce(reference)
    render(<BoardFolderButton />)
    fireEvent.click(await screen.findByRole('button', { name: 'Board folders' }))
    let answer!: (set: BoardFolders) => void
    setBoardFolderAccess.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    fireEvent.click(await screen.findByRole('switch', { name: 'Let agents edit Notes' }))
    expect(restartHold()).toBe('file')
    boardFolders.mockResolvedValueOnce(second).mockResolvedValueOnce(reference)
    act(() => useGraph.setState({ currentIdeaId: 'b' }))
    expect(await screen.findByRole('switch', { name: 'Let agents edit Workshop' })).toBeVisible()
    act(() => useGraph.setState({ currentIdeaId: 'a' }))
    expect(await screen.findByRole('switch', { name: 'Let agents edit Notes' })).not.toBeChecked()
    const granted = { workspaceId: 'granted', folders: [{ id: 'notes', name: 'Notes' }] }
    boardFolders.mockResolvedValueOnce(granted)
    await act(async () => answer(granted))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Let agents edit Notes' })).toBeChecked())
    expect(restartHold()).toBeUndefined()
  })

  it('locks the switch of a missing folder and of a Board whose agents work', async () => {
    boardFolders.mockResolvedValueOnce({ ...reference, folders: [...first.folders, { ...reference.folders[0]!, unavailable: true }] })
    render(<BoardFolderButton />)
    fireEvent.click(await screen.findByRole('button', { name: 'Board folders' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Let agents edit Studio' })).toBeEnabled())
    expect(screen.getByRole('switch', { name: 'Let agents edit Notes' })).toBeDisabled()
    let work!: ReturnType<typeof startCliWork>
    act(() => { work = startCliWork('locks-switch', 'codex', 'reference-set') })
    expect(screen.getByRole('switch', { name: 'Let agents edit Studio' })).toBeDisabled()
    act(() => work.finish('done'))
  })

  it('says why an overlapping folder was refused and keeps the folders it had', async () => {
    boardFolders.mockResolvedValueOnce(first)
    addReadOnlyBoardFolder.mockResolvedValueOnce({ ...first, refused: 'overlap' })
    render(<BoardFolderButton />)
    expect(await screen.findByText('Studio')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Board folders' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add read-only folder' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('can’t be inside an editable folder'))
    expect(screen.getByRole('button', { name: 'Remove Studio' })).toBeVisible()
    expect(screen.queryByText('Read only')).toBeNull()
    boardFolders.mockResolvedValueOnce(first)
    fireEvent.focus(window)
    await waitFor(() => expect(boardFolders).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('can’t be inside an editable folder'))
    boardFolders.mockResolvedValueOnce({ ...first, folders: [{ ...first.folders[0]!, unavailable: true }] })
    fireEvent.focus(window)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Reconnect the drive'))
  })

  it.each([['protected', 'not your home folder'], ['unchecked', 'If your home folder or Eido’s data is on a network computer'], ['silent', 'Eido couldn’t reach that folder'], ['unusable', 'Check that it still exists']] as const)('says why a folder was refused as %s instead of only that it failed', async (refused, reason) => {
    addBoardFolder.mockResolvedValueOnce({ ...empty, refused })
    render(<BoardFolderButton />)
    fireEvent.click(await screen.findByRole('button', { name: 'Board folders' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(reason))
    expect(screen.getByRole('status')).not.toHaveTextContent('Couldn’t change folders')
  })

  describe('with a folder that is not reachable', () => {
    const silent: BoardFolders = { ...first, folders: [{ ...first.folders[0]!, unavailable: true, silent: true }] }
    const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      boardFolders.mockResolvedValue(silent)
    })
    afterEach(() => { vi.useRealTimers() })
    async function openMenu() {
      render(<BoardFolderButton />)
      const button = await screen.findByRole('button', { name: 'Board folders' })
      await waitFor(() => expect(button).toHaveAccessibleDescription('A folder is not reachable right now'))
      fireEvent.click(button)
      expect(await screen.findByText('Not reachable')).toBeVisible()
      return button
    }

    it('says so, and checks again by itself a few times without locking the menu', async () => {
      const button = await openMenu()
      expect(screen.queryByText('Missing')).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent('Check that the computer or drive')
      expect(boardFolders).toHaveBeenCalledTimes(2)
      let answer!: (set: BoardFolders) => void
      boardFolders.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
      await later(5_000)
      expect(boardFolders).toHaveBeenCalledTimes(3)
      expect(screen.getByRole('button', { name: 'Remove Studio' })).toBeEnabled()
      await act(async () => answer(silent))
      await later(600_000)
      expect(boardFolders).toHaveBeenCalledTimes(6)
      fireEvent.click(button)
      expect(boardFolders).toHaveBeenCalledTimes(6)
      boardFolders.mockResolvedValue(first)
      fireEvent.click(button)
      expect(await screen.findByText('Can edit')).toBeVisible()
      await later(600_000)
      expect(boardFolders).toHaveBeenCalledTimes(7)
    })

    it('does not blame the folder when only the check against the home folder failed', async () => {
      boardFolders.mockResolvedValue({ ...silent, folders: [{ ...silent.folders[0]!, unchecked: true }] })
      render(<BoardFolderButton />)
      const button = await screen.findByRole('button', { name: 'Board folders' })
      await waitFor(() => expect(button).toHaveAccessibleDescription('Eido couldn’t check a folder'))
      fireEvent.click(button)
      expect(await screen.findByText('Not checked')).toBeVisible()
      expect(screen.queryByText('Not reachable')).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent('If your home folder or Eido’s data is on a network computer')
      boardFolders.mockResolvedValue(first)
      await later(5_000)
      expect(screen.getByText('Can edit')).toBeVisible()
    })

    it.each(['unchecked', 'silent'] as const)('drops the reason that a folder was %s once no other folder has that problem', async (refused) => {
      await openMenu()
      const affected = { ...silent, folders: [{ ...silent.folders[0]!, [refused]: true as const }] }
      boardFolders.mockResolvedValue(affected)
      addBoardFolder.mockResolvedValueOnce({ ...affected, refused })
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('so nothing changed'))
      await later(3_000)
      expect(screen.getByRole('status')).toHaveTextContent('so nothing changed')
      boardFolders.mockResolvedValue(first)
      await later(5_000)
      expect(screen.getByRole('status')).toHaveTextContent('Agents can read and edit files here.')
    })

    it('keeps the reason of a protected folder when a folder that was not checked comes back', async () => {
      await openMenu()
      addBoardFolder.mockResolvedValueOnce({ ...silent, folders: [{ ...silent.folders[0]!, unchecked: true }], refused: 'protected' })
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('not your home folder'))
      boardFolders.mockResolvedValue(first)
      await later(3_000)
      expect(screen.getByText('Can edit')).toBeVisible()
      expect(screen.getByRole('status')).toHaveTextContent('not your home folder')
    })

    it('keeps that reason when only a folder that was not reachable comes back', async () => {
      await openMenu()
      addBoardFolder.mockResolvedValueOnce({ ...silent, refused: 'unchecked' })
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('so nothing changed'))
      boardFolders.mockResolvedValue(first)
      await later(3_000)
      expect(screen.getByText('Can edit')).toBeVisible()
      expect(screen.getByRole('status')).toHaveTextContent('so nothing changed')
    })

    it('starts no check while a folder change runs', async () => {
      const button = await openMenu()
      let choose!: (set: BoardFolders) => void
      addBoardFolder.mockImplementationOnce(() => new Promise(resolve => { choose = resolve }))
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))
      const before = boardFolders.mock.calls.length
      fireEvent.click(button)
      fireEvent.click(button)
      await later(600_000)
      expect(boardFolders).toHaveBeenCalledTimes(before)
      await act(async () => choose({ ...silent, folders: [...silent.folders, ...second.folders] }))
      expect(screen.getByRole('button', { name: 'Remove Workshop' })).toBeEnabled()
    })

    it('does not say that a change failed when only an automatic check failed', async () => {
      await openMenu()
      boardFolders.mockRejectedValueOnce(new Error('late'))
      const before = boardFolders.mock.calls.length
      await later(3_000)
      expect(boardFolders).toHaveBeenCalledTimes(before + 1)
      expect(screen.getByRole('status')).toHaveTextContent('Check that the computer or drive')
    })

    it('stays usable when the menu opens during a load that then fails', async () => {
      const button = await openMenu()
      fireEvent.click(button)
      let fail!: (reason: Error) => void
      boardFolders.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
      fireEvent.focus(window)
      const before = boardFolders.mock.calls.length
      fireEvent.click(button)
      expect(boardFolders).toHaveBeenCalledTimes(before)
      await act(async () => fail(new Error('late')))
      expect(screen.getByRole('button', { name: 'Remove Studio' })).toBeEnabled()
    })

    it('starts a new round of checks when the window gets focus', async () => {
      await openMenu()
      await later(600_000)
      const before = boardFolders.mock.calls.length
      fireEvent.focus(window)
      await later(600_000)
      expect(boardFolders).toHaveBeenCalledTimes(before + 5)
    })

    it('starts a new round of checks each time the menu opens', async () => {
      const button = await openMenu()
      await later(600_000)
      for (let opened = 0; opened < 4; opened++) {
        fireEvent.click(button)
        fireEvent.click(button)
        await later(0)
      }
      const before = boardFolders.mock.calls.length
      await later(600_000)
      expect(boardFolders).toHaveBeenCalledTimes(before + 4)
    })

    it('keeps checking when the menu opens during an automatic check', async () => {
      const button = await openMenu()
      fireEvent.click(button)
      boardFolders.mockImplementationOnce(() => new Promise(() => {}))
      await later(3_000)
      fireEvent.click(button)
      await later(0)
      const before = boardFolders.mock.calls.length
      await later(600_000)
      expect(boardFolders).toHaveBeenCalledTimes(before + 4)
    })

    it('keeps the reason of a refused folder while it checks again', async () => {
      await openMenu()
      addReadOnlyBoardFolder.mockResolvedValueOnce({ ...silent, refused: 'network' })
      fireEvent.click(screen.getByRole('button', { name: 'Add read-only folder' }))
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('can’t read a network folder'))
      const before = boardFolders.mock.calls.length
      await later(600_000)
      expect(boardFolders).toHaveBeenCalledTimes(before + 4)
      expect(screen.getByRole('status')).toHaveTextContent('can’t read a network folder')
    })

    it('keeps checking after a failed change, and says it failed until the folder is back', async () => {
      await openMenu()
      addBoardFolder.mockRejectedValueOnce(new Error('silent'))
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Couldn’t change folders'))
      await later(3_000)
      expect(screen.getByRole('status')).toHaveTextContent('Couldn’t change folders')
      boardFolders.mockRejectedValueOnce(new Error('late'))
      await later(5_000)
      expect(screen.getByRole('status')).toHaveTextContent('Couldn’t change folders')
      boardFolders.mockResolvedValue(first)
      await later(10_000)
      expect(screen.getByText('Can edit')).toBeVisible()
      expect(screen.getByRole('status')).toHaveTextContent('Agents can read and edit files here.')
    })
  })

  it('does not check again by itself for a folder that is gone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onTestFinished(() => { vi.useRealTimers() })
    boardFolders.mockResolvedValue({ ...first, folders: [{ ...first.folders[0]!, unavailable: true }] })
    render(<BoardFolderButton />)
    fireEvent.click(await screen.findByRole('button', { name: 'Board folders' }))
    expect(await screen.findByText('Missing')).toBeVisible()
    await act(() => vi.advanceTimersByTimeAsync(600_000))
    expect(boardFolders).toHaveBeenCalledTimes(1)
  })

  it('keeps a folder added while a check runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onTestFinished(() => { vi.useRealTimers() })
    const silent: BoardFolders = { ...first, folders: [{ ...first.folders[0]!, unavailable: true, silent: true }] }
    boardFolders.mockResolvedValueOnce(silent)
    render(<BoardFolderButton />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Board folders' })).toHaveAccessibleDescription('A folder is not reachable right now'))
    boardFolders.mockResolvedValueOnce(silent)
    fireEvent.click(screen.getByRole('button', { name: 'Board folders' }))
    expect(await screen.findByText('Not reachable')).toBeVisible()
    let answer!: (set: BoardFolders) => void
    boardFolders.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    addBoardFolder.mockResolvedValueOnce({ workspaceId: 'both', folders: [...first.folders, ...second.folders] })
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))
    expect((await screen.findAllByText('Workshop'))[0]).toBeVisible()
    await act(async () => answer(silent))
    expect(screen.getAllByText('Workshop')[0]).toBeVisible()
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
