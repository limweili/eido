import { useState } from 'react'
import { useGraph } from '../graph/store'
import type { IdeaSummary } from '../graph/types'
import { words } from '../shared/words'
import { useDialogs } from '../ui/overlays'
import { Button, StateWord } from '../ui/primitives'

const messages = {
  refused: { title: words.profileChangeTooLargeTitle, hint: words.profileChangeTooLargeHint },
  deleted: { title: words.boardDeletedForRoomTitle, hint: words.boardDeletedForRoomHint },
  failed: { title: words.boardNotDeletedForRoomTitle, hint: words.boardNotDeletedForRoomHint },
}

export function MakeRoom() {
  const boards = useGraph((store) => store.ideas)
  const deleteBoard = useGraph((store) => store.deleteBoardAfterRefusedSave)
  const dialogs = useDialogs()
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [state, setState] = useState<keyof typeof messages>('refused')
  const { title, hint } = messages[state]

  const confirmDelete = async (board: IdeaSummary) => {
    const confirmed = await dialogs.confirm({
      title: `${words.deleteIdea} "${board.name}"?`,
      message: words.ideaDeleteConsequence,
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
              {boards.map((board) => (
                <div key={board.id} className="idea-row">
                  <span className="make-room-name t-value">{board.name}</span>
                  {deletingId === board.id ? (
                    <StateWord tone="running">{words.deletingBoardForRoom}</StateWord>
                  ) : (
                    <Button
                      aria-label={`${words.deleteIdea} ${board.name}`}
                      disabled={deletingId !== null}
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
