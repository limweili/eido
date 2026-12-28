import { useEffect } from 'react'
import { create } from 'zustand'
import type { BoardFolders } from '../../electron/workspaceBridgeContract'
import { useGraph } from '../graph/store'
import { isProfileReviewExecution } from '../shared/profileReviewPolicy'
import { duringFileOperation } from '../shared/unsentWork'

const empty: BoardFolders = { folders: [] }
type Snapshot = BoardFolders & {
  ideaId: string | null
  status: 'ready' | 'loading' | 'changing' | 'error'
}
const useFolders = create<Snapshot>(() => ({ ...empty, ideaId: null, status: 'ready' }))

type Operation = { kind: 'load' } | { kind: 'add'; readOnly?: boolean } | { kind: 'remove'; id: string }
  | { kind: 'access'; id: string; readOnly: boolean }
let latest = 0
export async function changeBoardFolders(ideaId: string, action: Operation) {
  const bridge = window.eidoWorkspaces
  if (!bridge
    || isProfileReviewExecution() || ideaId !== useGraph.getState().currentIdeaId) return
  const previous = useFolders.getState()
  if (previous.ideaId === ideaId && previous.status === 'changing') return
  const request = ++latest
  const before = previous.ideaId === ideaId ? previous : empty
  useFolders.setState({ ...before, ideaId, status: action.kind === 'load' ? 'loading' : 'changing' }, true)
  try {
    const next = action.kind === 'add' ? await duringFileOperation(() => action.readOnly
      ? bridge.addReadOnlyBoardFolder(ideaId) : bridge.addBoardFolder(ideaId))
      : action.kind === 'access' ? await duringFileOperation(() => bridge.setBoardFolderAccess(ideaId, action.id, action.readOnly))
      : action.kind === 'remove' ? await bridge.removeBoardFolder(ideaId, action.id)
        : await bridge.boardFolders(ideaId)
    if (request !== latest) {
      if (action.kind !== 'load') await changeBoardFolders(ideaId, { kind: 'load' })
      return
    }
    const missing = next.folders.some(folder => folder.unavailable)
    useFolders.setState({
      ...next, ...(action.kind === 'load' && before.refused && !missing ? { refused: before.refused } : {}), ideaId, status: 'ready',
    }, true)
  } catch {
    if (request === latest) useFolders.setState({ ...before, ideaId, status: 'error' }, true)
  }
}

export function useBoardFolders(): BoardFolders {
  const ideaId = useGraph(s => s.currentIdeaId)
  const current = useFolders()
  return ideaId && current.ideaId === ideaId ? current : empty
}

export function useBoardFolderControl() {
  const ideaId = useGraph(s => s.currentIdeaId)
  const state = useFolders()
  const supported = !!(ideaId && window.eidoWorkspaces && !isProfileReviewExecution())
  useEffect(() => {
    if (!ideaId || !supported) return
    const refresh = () => void changeBoardFolders(ideaId, { kind: 'load' })
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      ++latest
      useFolders.setState({ ...empty, ideaId: null, status: 'ready' }, true)
    }
  }, [ideaId, supported])
  return supported && state.ideaId === ideaId ? state : undefined
}
