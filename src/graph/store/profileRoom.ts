import { PROFILE_ROOM_BYTES, profileRoomUsed } from '../../persistence/profileRoom'
import type { SavedBoard } from '../types'
import { packagedProfilePersistence } from './profileSession'
import type { GetGraph, SetGraph } from './types'

export type ProfileRoomNotice = Readonly<{ id: number; kind: 'nearly-full' | 'full' }>

export type ProfileRoomActions = {
  admitNewContent: (bytes: number) => boolean
  warnWhenNearlyFull: () => void
}

export function createProfileRoom(set: SetGraph, get: GetGraph) {
  const savedBoards = (): Readonly<Record<string, SavedBoard>> => {
    const persistence = packagedProfilePersistence()
    return typeof persistence?.getCachedBoards === 'function' ? persistence.getCachedBoards() : {}
  }

  const openBoardRoomUsed = () => {
    const { cards, connections, outputs, runs, highlights, highlightTags, compactionSummaries, intentLog } = get()
    return [cards, connections, outputs, runs, highlights, highlightTags, compactionSummaries, intentLog]
      .reduce((used, records) => used + profileRoomUsed(records), 0)
  }

  const boardRoomUsed = (ideaId: string) => ideaId === get().currentIdeaId
    ? openBoardRoomUsed()
    : profileRoomUsed(savedBoards()[ideaId])

  const allRoomUsed = () => Object.keys(savedBoards())
    .filter((ideaId) => ideaId !== get().currentIdeaId)
    .reduce((used, ideaId) => used + boardRoomUsed(ideaId), openBoardRoomUsed())

  const tellProfileRoom = (kind: ProfileRoomNotice['kind']) => {
    set((state) => ({ profileRoomNotice: { id: (state.profileRoomNotice?.id ?? 0) + 1, kind } }))
  }

  const admit = (bytes: number, limit: number): boolean => {
    if (!packagedProfilePersistence() || bytes <= 0) return true
    const used = allRoomUsed() + bytes
    if (used > limit) {
      tellProfileRoom('full')
      return false
    }
    if (used >= PROFILE_ROOM_BYTES.warning) tellProfileRoom('nearly-full')
    return true
  }

  return {
    boardRoomUsed,
    tellProfileRoom,
    warnWhenNearlyFull: () => {
      if (get().profileRoomNotice || !packagedProfilePersistence()) return
      if (allRoomUsed() >= PROFILE_ROOM_BYTES.warning) tellProfileRoom('nearly-full')
    },
    profileIsFull: () => allRoomUsed() >= PROFILE_ROOM_BYTES.newFiles,
    admitNewContent: (bytes: number) => admit(bytes, PROFILE_ROOM_BYTES.newFiles),
    admitUndo: (bytes: number) => admit(bytes, PROFILE_ROOM_BYTES.undo),
  }
}

export type ProfileRoomChecks = ReturnType<typeof createProfileRoom>
