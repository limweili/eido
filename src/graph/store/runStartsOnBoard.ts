import { getActorId, stampIntentEvents, type BoardCommitState } from '../commitFunnel'
import { newId } from '../../shared/ids'
import type { IntentLogEventDraft, SavedBoard } from '../types'
import { settingsWithResolvedBoardAiSettings } from './aiSettings'
import type { BackgroundWrites } from './backgroundWrites'
import { closedBoard, packagedProfilePersistence, requirePackagedIntentActorId } from './profileSession'
import { versionChosenBeforeRun } from './runSettlement'
import type { GetGraph, Settings } from './types'

export type PlannedRun<Started> = Readonly<{
  started: Started
  chosenVersionBefore?: string
  events: IntentLogEventDraft[]
  apply: (board: BoardCommitState) => void
}>

export function createRunStartsOnBoard(
  get: GetGraph,
  { mutateTargetIdeaBoard, monotonicIsoTimestamp }: BackgroundWrites,
) {
  const writeToClosedBoard = (
    board: SavedBoard,
    ideaId: string,
    { apply, events }: Pick<PlannedRun<unknown>, 'apply' | 'events'>,
  ): void => {
    apply(board as BoardCommitState)
    const intentLog = board.intentLog ?? []
    board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
    board.intentLog = [...intentLog, ...stampIntentEvents(events, {
      commitId: newId('commit'),
      actorId: packagedProfilePersistence() ? requirePackagedIntentActorId() : getActorId(),
      clientTxnId: newId('txn'),
      at: board.updatedAt,
      ideaId,
      retainedEvents: intentLog,
    })]
  }

  const startRunOnBoard = async <Started extends Readonly<{ runId: string }>>(
    ideaId: string,
    mayStart: () => boolean,
    startOnOpenBoard: () => Started,
    planOnClosedBoard: (board: SavedBoard, settings: Settings) => PlannedRun<Started>,
  ): Promise<Started | undefined> => {
    let started: Started | undefined
    try {
      await mutateTargetIdeaBoard(
        ideaId,
        () => { if (mayStart()) started = startOnOpenBoard() },
        (editable) => {
          const board = closedBoard(ideaId)
          if (!board || !mayStart()) return null
          const planned = planOnClosedBoard(
            board, settingsWithResolvedBoardAiSettings(get().settings, board.aiSettings),
          )
          editable.runs = structuredClone(board.runs)
          editable.outputs = structuredClone(board.outputs)
          writeToClosedBoard(editable, ideaId, planned)
          started = planned.started
          if (planned.chosenVersionBefore) versionChosenBeforeRun.set(started.runId, planned.chosenVersionBefore)
          return editable
        },
        true,
      )
    } catch (error) {
      if (started === undefined) throw error
    }
    return started
  }

  return { startRunOnBoard }
}

export type RunStartsOnBoard = ReturnType<typeof createRunStartsOnBoard>
