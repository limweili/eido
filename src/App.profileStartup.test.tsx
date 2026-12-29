// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProfileStartupSurface } from './App'
import { BoardsPopover } from './canvas/BoardsPopover'
import { useGraph } from './graph/store'
import { PROFILE_CONTRACT_VERSIONS } from './persistence/profileServiceContract'
import { filesMissingFromExportMessage, words } from './shared/words'
import { OverlayProvider } from './ui/overlays'

afterEach(cleanup)

describe('installed Profile startup surfaces', () => {
  it('shows an explicit loading surface instead of a blank canvas', () => {
    render(<ProfileStartupSurface state="loading" />)

    expect(screen.getByRole('status')).toHaveTextContent(words.profileLoadingTitle)
    expect(screen.getByRole('heading', { level: 2, name: words.profileLoadingTitle })).toBeInTheDocument()
    expect(screen.getByText(words.profileLoadingHint)).toBeInTheDocument()
  })

  it('shows a fail-closed startup surface', () => {
    render(<ProfileStartupSurface state="failed" />)

    expect(screen.getByRole('alert')).toHaveTextContent(words.profileUnavailableTitle)
    expect(screen.getByText(words.profileUnavailableHint)).toBeInTheDocument()
  })

  it.each([
    ['deleted', true, words.boardDeletedForRoomTitle, words.boardDeletedForRoomHint],
    ['not deleted', false, words.boardNotDeletedForRoomTitle, words.boardNotDeletedForRoomHint],
  ])('deletes a Board only after a yes when a change had no room: %s', async (_name, works, title, hint) => {
    const user = userEvent.setup()
    const at = '2026-07-19T02:30:00.000Z'
    const boardsToDeleteForRoom = () => [['photos', 12, 40, false], ['plan', 1, 0, true]].map(([id, cardCount, size, lastOpen]) => ({
      id: id as string, name: 'Untitled idea', updatedAt: at,
      cardCount: cardCount as number, roomUsed: (size as number) * 1024 * 1024, lastOpen: lastOpen as boolean,
    }))
    let finish = (_deleted: boolean) => {}
    const deleteBoardAfterRefusedSave = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    let finishBackup = (_result: { missingFiles: number }) => {}
    const backUpAfterRefusedSave = vi.fn<() => Promise<{ missingFiles: number } | 'cancelled' | 'failed'>>()
      .mockResolvedValueOnce('failed')
      .mockResolvedValueOnce('cancelled')
      .mockResolvedValueOnce({ missingFiles: 0 })
      .mockResolvedValueOnce({ missingFiles: 2 })
      .mockReturnValueOnce(new Promise((resolve) => { finishBackup = resolve }))
    const before = useGraph.getState()
    useGraph.setState({ profileStartupErrorKind: 'too-large', boardsToDeleteForRoom, deleteBoardAfterRefusedSave, backUpAfterRefusedSave })
    render(<OverlayProvider><ProfileStartupSurface state="failed" /></OverlayProvider>)
    const answer = async (name: string) => {
      await user.click(screen.getByRole('button', { name: /^Delete Untitled idea, .* 12 cards · about 40 MB$/ }))
      const question = await screen.findByRole('dialog')
      expect(question).toHaveTextContent('Delete "Untitled idea"?')
      expect(question).toHaveTextContent('12 cards · about 40 MB.')
      expect(question).toHaveTextContent(words.boardDeleteForRoomConsequence)
      await user.click(within(question).getByRole('button', { name }))
    }

    expect(screen.getByRole('alert')).toHaveTextContent(words.profileChangeTooLargeTitle)
    expect(screen.getByRole('alert')).toHaveTextContent(words.profileChangeTooLargeHint)
    for (const said of [
      words.backupForRoomFailed, '', words.backupForRoomSaved,
      `${words.backupForRoomSaved} ${filesMissingFromExportMessage(2)}`,
    ]) {
      await user.click(screen.getByRole('button', { name: words.backupAllBoards }))
      expect(screen.getByRole('status').textContent).toBe(said)
    }
    await user.click(screen.getByRole('button', { name: words.backupAllBoards }))
    expect(screen.getByText(words.backupForRoomRunning)).toBeInTheDocument()
    for (const button of screen.getAllByRole('button', { name: /^Delete / })) expect(button).toBeDisabled()
    await act(async () => finishBackup({ missingFiles: 0 }))
    await answer(words.cancel)
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull())
    expect(deleteBoardAfterRefusedSave).not.toHaveBeenCalled()

    await answer(words.deleteIdea)
    expect(await screen.findByText(words.deletingBoardForRoom)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /1 card · less than 1 MB · last open$/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: words.backupAllBoards })).toBeDisabled()
    await act(async () => finish(works))
    expect(screen.getByRole('alert')).toHaveTextContent(title)
    expect(screen.getByRole('alert')).toHaveTextContent(hint)
    expect(screen.getByRole('alert')).toHaveTextContent('Your last change was not saved.')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(deleteBoardAfterRefusedSave.mock.calls).toEqual([['photos']])
    useGraph.setState({
      profileStartupErrorKind: null, boardsToDeleteForRoom: before.boardsToDeleteForRoom,
      deleteBoardAfterRefusedSave: before.deleteBoardAfterRefusedSave,
      backUpAfterRefusedSave: before.backUpAfterRefusedSave,
    })
  })

  it('offers only verified recovery candidates and invokes the constrained restore action', async () => {
    const restoreProfileRecovery = vi.fn(async () => {})
    useGraph.setState({
      profileStartupError: null,
      profileStartupErrorKind: null,
      restoringRecoveryCandidateId: null,
      startingFreshProfile: false,
      restoreProfileRecovery,
      recoveryCandidates: [
        {
          id: 'verified-candidate',
          recordVersion: PROFILE_CONTRACT_VERSIONS.record,
          revision: 8,
          verified: true,
          createdAt: '2026-07-19T02:30:00.000Z',
        },
        {
          id: 'unverified-candidate',
          recordVersion: PROFILE_CONTRACT_VERSIONS.record,
          revision: 7,
          verified: false,
          createdAt: '2026-07-18T02:30:00.000Z',
        },
      ],
    })
    const user = userEvent.setup()

    render(<ProfileStartupSurface state="recovery-required" />)

    expect(screen.getByRole('heading', { level: 2, name: words.profileRecoveryTitle })).toBeInTheDocument()
    const restore = screen.getByRole('button', { name: /^Restore .*\d/ })
    expect(screen.getAllByRole('button')).toHaveLength(3)
    expect(restore).toHaveTextContent(/^Restore$/)
    expect(document.querySelector('.idea-row-date')).toHaveClass('t-value')
    await user.click(restore)
    expect(restoreProfileRecovery).toHaveBeenCalledWith('verified-candidate')
  })

  it('always offers start fresh, with and without verified candidates', async () => {
    const startFreshProfile = vi.fn(async () => {})
    useGraph.setState({
      profileStartupError: null,
      profileStartupErrorKind: null,
      restoringRecoveryCandidateId: null,
      startingFreshProfile: false,
      startFreshProfile,
      recoveryCandidates: [],
    })
    const user = userEvent.setup()

    const surface = render(<ProfileStartupSurface state="recovery-required" />)

    expect(screen.getByText(words.profileRecoveryEmpty)).toBeInTheDocument()
    expect(screen.getByText(words.startFreshProfileHint)).toBeInTheDocument()
    const startFresh = screen.getByRole('button', { name: words.startFreshProfile })
    expect(screen.getAllByRole('button')).toHaveLength(2)
    await user.click(startFresh)
    expect(startFreshProfile).toHaveBeenCalledTimes(1)

    surface.unmount()
    useGraph.setState({
      recoveryCandidates: [{
        id: 'verified-candidate',
        recordVersion: PROFILE_CONTRACT_VERSIONS.record,
        revision: 8,
        verified: true,
        createdAt: '2026-07-19T02:30:00.000Z',
      }],
    })
    render(<ProfileStartupSurface state="recovery-required" />)
    expect(screen.getByRole('button', { name: words.startFreshProfile })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^Restore .*\d/ })).toBeEnabled()
  })

  it('renders recovery admission as the shared running state word', () => {
    useGraph.setState({
      profileStartupError: null,
      profileStartupErrorKind: null,
      restoringRecoveryCandidateId: 'verified-candidate',
      startingFreshProfile: false,
      recoveryCandidates: [{
        id: 'verified-candidate',
        recordVersion: PROFILE_CONTRACT_VERSIONS.record,
        revision: 8,
        verified: true,
        createdAt: '2026-07-19T02:30:00.000Z',
      }],
    })

    render(<ProfileStartupSurface state="recovery-required" />)

    const restoring = screen.getByText(words.restoringProfile)
    expect(restoring).toHaveClass('e-state-word--running')
    expect(restoring).toHaveTextContent(/^Restoring$/)
    expect(restoring.querySelector('.e-state-word__pulse')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Restore .*\d/ })).toBeNull()
    expect(screen.getByRole('button', { name: words.startFreshProfile })).toBeDisabled()
    expect(screen.getByRole('button', { name: words.restoreFromBackup })).toBeDisabled()
  })

  it('restores a backup file from the repair screen and holds the other choices meanwhile', async () => {
    let finish!: (restored: boolean) => void
    const restoreFullBackupFromNative = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    useGraph.setState({
      profileStartupError: null,
      profileStartupErrorKind: null,
      restoringRecoveryCandidateId: null,
      startingFreshProfile: false,
      restoreFullBackupFromNative,
      recoveryCandidates: [],
    })
    const user = userEvent.setup()
    render(<ProfileStartupSurface state="recovery-required" />)

    await user.click(screen.getByRole('button', { name: words.restoreFromBackup }))
    expect(restoreFullBackupFromNative).toHaveBeenCalledTimes(1)
    expect(screen.getByText(words.restoringProfile)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: words.startFreshProfile })).toBeDisabled()

    await act(async () => {
      useGraph.setState({ profileStartupError: 'synthetic', profileStartupErrorKind: 'restore-backup' })
      finish(false)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(words.restoreBackupFailed)
    expect(screen.getByRole('button', { name: words.restoreFromBackup })).toBeEnabled()
    expect(screen.getByRole('button', { name: words.startFreshProfile })).toBeEnabled()
  })

  it('renders start-fresh admission as the shared running state word', () => {
    useGraph.setState({
      profileStartupError: null,
      profileStartupErrorKind: null,
      restoringRecoveryCandidateId: null,
      startingFreshProfile: true,
      recoveryCandidates: [],
    })

    render(<ProfileStartupSurface state="recovery-required" />)

    const starting = screen.getByText(words.startingFreshProfile)
    expect(starting).toHaveClass('e-state-word--running')
    expect(starting.querySelector('.e-state-word__pulse')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: words.startFreshProfile })).toBeNull()
  })

  it('keeps recovery failures local to the recovery-only surface', () => {
    useGraph.setState({
      recoveryCandidates: [],
      restoringRecoveryCandidateId: null,
      startingFreshProfile: false,
      profileStartupError: 'synthetic recovery failure',
      profileStartupErrorKind: 'restore',
    })

    render(<ProfileStartupSurface state="recovery-required" />)

    expect(screen.getByRole('alert')).toHaveTextContent(words.profileRecoveryFailed)
    expect(screen.queryByText('synthetic recovery failure')).toBeNull()
  })

  it('shows calm start-fresh copy when starting fresh fails', () => {
    useGraph.setState({
      recoveryCandidates: [],
      restoringRecoveryCandidateId: null,
      startingFreshProfile: false,
      profileStartupError: 'synthetic start-fresh failure',
      profileStartupErrorKind: 'start-fresh',
    })

    render(<ProfileStartupSurface state="recovery-required" />)

    expect(screen.getByRole('alert')).toHaveTextContent(words.profileStartFreshFailed)
    expect(screen.queryByText('synthetic start-fresh failure')).toBeNull()
    expect(screen.getByRole('button', { name: words.startFreshProfile })).toBeEnabled()
  })
})

describe('installed Profile Idea actions', () => {
  it('routes single-board export, full backup, and import to native lifecycle pickers without mounting a browser file input', async () => {
    const exportIdea = vi.fn(async () => true)
    const exportFullBackup = vi.fn(async () => true)
    const importIdeaFromNative = vi.fn(async () => true)
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [{
        id: 'idea-native',
        name: 'Native Idea',
        createdAt: '2026-07-20T00:00:00.000Z',
        updatedAt: '2026-07-20T00:00:00.000Z',
        lastOpenedAt: '2026-07-20T00:00:00.000Z',
      }],
      currentIdeaId: 'idea-native',
      exportIdea,
      exportFullBackup,
      importIdeaFromNative,
    })
    const user = userEvent.setup()

    function NativeBoardsHarness() {
      const triggerRef = useRef<HTMLButtonElement | null>(null)
      return (
        <OverlayProvider>
          <button ref={triggerRef} type="button">Boards</button>
          <BoardsPopover open triggerRef={triggerRef} onClose={vi.fn()} />
        </OverlayProvider>
      )
    }

    render(<NativeBoardsHarness />)

    expect(document.querySelector('input[type="file"]')).toBeNull()

    const dialog = screen.getByRole('dialog', { name: words.ideas })
    await user.click(
      within(dialog).getByRole('button', { name: `${words.boardRowActions} "Native Idea"` }),
    )
    const tileMenu = await screen.findByRole('menu', {
      name: `${words.boardRowActions} "Native Idea"`,
    })
    await user.click(within(tileMenu).getByRole('menuitem', { name: words.exportBoard }))
    expect(exportIdea).toHaveBeenCalledWith('idea-native')

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    let collectionMenu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(collectionMenu).getByRole('menuitem', { name: words.backupAllBoards }))
    expect(exportFullBackup).toHaveBeenCalledTimes(1)

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    collectionMenu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(collectionMenu).getByRole('menuitem', { name: words.importBoard }))
    expect(importIdeaFromNative).toHaveBeenCalledTimes(1)
  })
})
