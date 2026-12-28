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
  rechecks?: number
}
const RECHECK_AFTER_MS = [3_000, 5_000, 10_000, 15_000]
const useFolders = create<Snapshot>(() => ({ ...empty, ideaId: null, status: 'ready' }))

type Operation = { kind: 'load' } | { kind: 'recheck'; opened?: boolean } | { kind: 'add'; readOnly?: boolean } | { kind: 'remove'; id: string }
  | { kind: 'access'; id: string; readOnly: boolean }
let latest = 0
export async function changeBoardFolders(ideaId: string, action: Operation) {
  const bridge = window.eidoWorkspaces
  if (!bridge
    || isProfileReviewExecution() || ideaId !== useGraph.getState().currentIdeaId) return
  const previous = useFolders.getState()
  const recheck = action.kind === 'recheck'
  if (previous.ideaId === ideaId && (previous.status === 'changing' || (recheck && previous.status === 'loading'))) return
  const request = ++latest
  const before: BoardFolders & { status?: Snapshot['status'] } = previous.ideaId === ideaId ? previous : empty
  const rechecks = recheck && !action.opened ? (previous.rechecks ?? 0) + 1 : 0
  const loading = action.kind === 'load' || recheck
  if (!recheck) useFolders.setState({ ...before, ideaId, status: loading ? 'loading' : 'changing' }, true)
  try {
    const next = action.kind === 'add' ? await duringFileOperation(() => action.readOnly
      ? bridge.addReadOnlyBoardFolder(ideaId) : bridge.addBoardFolder(ideaId))
      : action.kind === 'access' ? await duringFileOperation(() => bridge.setBoardFolderAccess(ideaId, action.id, action.readOnly))
      : action.kind === 'remove' ? await bridge.removeBoardFolder(ideaId, action.id)
        : await bridge.boardFolders(ideaId)
    if (request !== latest) {
      if (!loading) await changeBoardFolders(ideaId, { kind: 'load' })
      return
    }
    const missing = next.folders.some(folder => folder.unavailable)
    const cause = before.refused === 'unchecked' || before.refused === 'silent' ? before.refused : undefined
    const outdated = cause && before.folders.some(folder => folder[cause]) && !next.folders.some(folder => folder[cause])
    const failed = recheck && before.status === 'error' && next.folders.some(folder => folder.silent)
    useFolders.setState({
      ...next, ...(loading && before.refused && !outdated && (recheck || !missing) ? { refused: before.refused } : {}), ideaId, status: failed ? 'error' : 'ready', rechecks,
    }, true)
  } catch {
    if (request === latest) useFolders.setState({ ...before, ideaId, rechecks, status: recheck ? before.status : 'error' }, true)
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
  const silent = state.ideaId === ideaId && (state.status === 'ready' || state.status === 'error') && state.folders.some(folder => folder.silent)
  const wait = silent ? RECHECK_AFTER_MS[state.rechecks ?? 0] : undefined
  useEffect(() => {
    if (!ideaId || !supported || wait === undefined) return
    const timer = setTimeout(() => void changeBoardFolders(ideaId, { kind: 'recheck' }), wait)
    return () => clearTimeout(timer)
  }, [ideaId, supported, wait, state])
  return supported && state.ideaId === ideaId ? state : undefined
}
