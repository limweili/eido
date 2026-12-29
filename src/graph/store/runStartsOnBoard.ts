import type { BoardCommitState } from '../commitFunnel'
import type { IntentLogEventDraft, SavedBoard } from '../types'
import { settingsWithResolvedBoardAiSettings } from './aiSettings'
import type { BackgroundWrites } from './backgroundWrites'
import { latestTimeOnBoard, withEventsOnClosedBoard } from './closedBoardHistory'
import { closedBoard } from './profileSession'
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
          planned.apply(editable as BoardCommitState)
          started = planned.started
          if (planned.chosenVersionBefore) versionChosenBeforeRun.set(started.runId, planned.chosenVersionBefore)
          return withEventsOnClosedBoard(
            editable, planned.events, monotonicIsoTimestamp(latestTimeOnBoard(editable)), ideaId,
          )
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
