import { useMemo, useState } from 'react'
import { useGraph } from '../graph/store'
import { boardForRoomDetails, filesMissingFromExportMessage, words } from '../shared/words'
import { useDialogs } from '../ui/overlays'
import { Button, StateWord } from '../ui/primitives'
import { formatCondensedDate } from './BoardsPopover'

const messages = {
  refused: { title: words.profileChangeTooLargeTitle, hint: words.profileChangeTooLargeHint },
  deleted: { title: words.boardDeletedForRoomTitle, hint: words.boardDeletedForRoomHint },
  failed: { title: words.boardNotDeletedForRoomTitle, hint: words.boardNotDeletedForRoomHint },
}

export function MakeRoom() {
  const listBoards = useGraph((store) => store.boardsToDeleteForRoom)
  const boards = useMemo(() => listBoards().map(({ idea, cardCount, roomUsed, lastOpen }) => ({
    id: idea.id,
    name: idea.name,
    details: boardForRoomDetails(formatCondensedDate(idea.updatedAt), cardCount, roomUsed, lastOpen),
  })), [listBoards])
  const deleteBoard = useGraph((store) => store.deleteBoardAfterRefusedSave)
  const backUp = useGraph((store) => store.backUpAfterRefusedSave)
  const dialogs = useDialogs()
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [backingUp, setBackingUp] = useState(false)
  const [backupResult, setBackupResult] = useState('')
  const [state, setState] = useState<keyof typeof messages>('refused')
  const { title, hint } = messages[state]
  const busy = deletingId !== null || backingUp

  const saveBackup = async () => {
    setBackupResult('')
    setBackingUp(true)
    const result = await backUp()
    setBackingUp(false)
    if (result === 'cancelled') return
    if (result === 'failed') setBackupResult(words.backupForRoomFailed)
    else if (result.missingFiles > 0) {
      setBackupResult(`${words.backupForRoomSaved} ${filesMissingFromExportMessage(result.missingFiles)}`)
    } else setBackupResult(words.backupForRoomSaved)
  }

  const confirmDelete = async (board: typeof boards[number]) => {
    const confirmed = await dialogs.confirm({
      title: `${words.deleteIdea} "${board.name}"?`,
      message: `${board.details}. ${words.boardDeleteForRoomConsequence}`,
      confirmLabel: words.deleteIdea,
      tone: 'danger',
    })
    if (!confirmed) return
    setDeletingId(board.id)
    setState(await deleteBoard(board.id) ? 'deleted' : 'failed')
  }

  return (
    <main className="app">
      <div className="board-wrap">
        <section className="empty empty--recovery">
          <div className="make-room-message" role="alert">
            <h2 className="t-display">{title}</h2>
            <p className="t-hint">{hint}</p>
          </div>
          {state === 'refused' && boards.length > 0 && (
            <div className="make-room-boards">
              {backingUp ? (
                <StateWord tone="running">{words.backupForRoomRunning}</StateWord>
              ) : (
                <Button disabled={busy} onClick={() => void saveBackup()}>{words.backupAllBoards}</Button>
              )}
              <p className="t-hint" role="status">{backupResult}</p>
              {boards.map((board) => (
                <div key={board.id} className="idea-row">
                  <span className="make-room-board">
                    <span className="make-room-name t-ui" title={board.name}>{board.name}</span>
                    <span className="t-value">{board.details}</span>
                  </span>
                  {deletingId === board.id ? (
                    <StateWord tone="running">{words.deletingBoardForRoom}</StateWord>
                  ) : (
                    <Button
                      aria-label={`${words.deleteIdea} ${board.name}, ${board.details}`}
                      disabled={busy}
                      onClick={() => void confirmDelete(board)}
                    >
                      {words.deleteIdea}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  )
}
