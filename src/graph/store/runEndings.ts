import {
  applyRingPatches,
  captureCommitPatches,
  isPatchUndoEntry,
  type BoardCommitState,
  type PatchUndoEntry,
  type UndoEntry,
} from '../commitFunnel'
import { settleInterruptedAsk } from '../../brain/askMode'
import { versionOfEndedRun } from '../endRuns'
import type { Card, Output, OutputVersion, RunRecord } from '../types'
import { replayStepOnLiveBoard } from './stepReplay'

type UndoStacks = { undoStack: UndoEntry[]; redoStack: UndoEntry[] }

const STARTED_COLLECTIONS = ['cards', 'connections', 'outputs', 'runs'] as const

const versionsOf = (board: BoardCommitState) => board.outputs.flatMap(({ versions }) => versions)

const messagesOf = (outputs: readonly Output[]) => (
  outputs.flatMap(({ versions }) => versions.flatMap(({ followUpThread }) => followUpThread?.messages ?? []))
)

const idsOf = (items: readonly { id: string }[]) => new Set(items.map(({ id }) => id))

const running = (runs: readonly RunRecord[]) => runs.filter(({ status }) => status === 'running')

const streaming = (outputs: readonly Output[]) => messagesOf(outputs).filter(({ status }) => status === 'streaming')

function removedBetween<T extends { id: string }>(before: readonly T[], after: readonly T[]): T[] {
  const kept = idsOf(after)
  return before.filter(({ id }) => !kept.has(id))
}

function startWithItsEnding(start: PatchUndoEntry, before: BoardCommitState, next: BoardCommitState): PatchUndoEntry {
  const { forwardPatches, inversePatches } = captureCommitPatches(before, (draft) => {
    for (const collection of STARTED_COLLECTIONS) {
      if (before[collection] !== next[collection]) Object.assign(draft, { [collection]: next[collection] })
    }
  })
  return { ...start, forwardPatches, inversePatches }
}

export function undoStacksAfterEnding(
  { undoStack, redoStack }: UndoStacks,
  base: BoardCommitState,
  next: BoardCommitState,
): UndoStacks | null {
  const versions = removedBetween(versionsOf(base), versionsOf(next))
  const unsent = versions.length ? [] : removedBetween(messagesOf(base.outputs), messagesOf(next.outputs))
  if (!versions.length && !unsent.length) return { undoStack, redoStack }
  const start = undoStack[undoStack.length - 1]
  if (!start || !isPatchUndoEntry(start) || versions.some(({ text }) => text.trim())) return null
  const before = applyRingPatches(base, replayStepOnLiveBoard(base, start, 'undo').patches)
  const older = undoStack.slice(0, -1)
  const startedThem = (items: readonly { id: string }[], left: readonly { id: string }[]) => (
    removedBetween(items, left).length === items.length
  )
  if (unsent.length) return startedThem(unsent, messagesOf(before.outputs)) ? { undoStack: older, redoStack } : null
  return startedThem(versions, versionsOf(before))
    ? { undoStack: [...older, startWithItsEnding(start, before, next)], redoStack: [] }
    : null
}

const ROUND_FIELDS = ['text', 'transcript', 'provisional', 'provisionalReason', 'provisionalMessage'] as const

const isRunningRun = (value: unknown): value is RunRecord => (value as RunRecord | undefined)?.status === 'running'

export function withRoundOnLiveBoard(board: BoardCommitState, step: PatchUndoEntry): PatchUndoEntry {
  if (!step.forwardPatches.some(({ value }) => isRunningRun(value))) return step
  const liveRuns = new Map(board.runs.map((run) => [run.id, run]))
  const liveVersions = new Map(versionsOf(board).map((version) => [version.id, version]))
  const withLiveValue = (value: unknown): unknown => {
    if (isRunningRun(value)) {
      const live = liveRuns.get(value.id)
      return live ? { ...value, conversation: live.conversation, errorMessage: live.errorMessage } : value
    }
    const version = value as OutputVersion | undefined
    const live = version && liveVersions.get(version.id)
    return live ? { ...version, ...Object.fromEntries(ROUND_FIELDS.map((field) => [field, live[field]])) } : value
  }
  return {
    ...step,
    forwardPatches: step.forwardPatches.map((patch) => ({ ...patch, value: withLiveValue(patch.value) })),
  }
}

function stoppedRun(run: RunRecord): RunRecord {
  return { ...run, status: 'canceled', finishedAt: new Date().toISOString() }
}

function revivedIds(before: () => readonly { id: string }[], after: readonly { id: string }[]): Set<string> {
  return after.length ? idsOf(removedBetween(after, before())) : new Set()
}

function changedOutputs(base: BoardCommitState, next: BoardCommitState): Output[] {
  if (base.outputs === next.outputs) return []
  const unchanged = new Set(base.outputs)
  return next.outputs.filter((output) => !unchanged.has(output))
}

function cardsWithoutRevivedAnswers(base: BoardCommitState, next: BoardCommitState): Card[] {
  if (base.cards === next.cards) return next.cards
  const live = new Map(base.cards.map((card) => [card.id, card]))
  const cards = next.cards.map((card) => live.get(card.id) === card ? card : settleInterruptedAsk(card, live.get(card.id)))
  return cards.some((card, index) => card !== next.cards[index]) ? cards : next.cards
}

export function withoutRevivedAnswers(base: BoardCommitState, replayed: BoardCommitState): BoardCommitState {
  const cards = cardsWithoutRevivedAnswers(base, replayed)
  const next = cards === replayed.cards ? replayed : { ...replayed, cards }
  const revivedRuns = base.runs === next.runs
    ? new Set<string>()
    : revivedIds(() => running(base.runs), running(next.runs))
  const changed = changedOutputs(base, next)
  const revivedMessages = revivedIds(() => streaming(base.outputs), streaming(changed))
  const runs = revivedRuns.size
    ? next.runs.map((run) => revivedRuns.has(run.id) ? stoppedRun(run) : run)
    : next.runs
  const returned = changed.length
    ? idsOf(removedBetween(changed.flatMap(({ versions }) => versions), versionsOf(base)))
    : new Set<string>()
  const endedRuns = new Map(runs
    .filter(({ id, status, producedVersionId }) => revivedRuns.has(id) || (
      (status === 'canceled' || status === 'failed') && producedVersionId !== undefined && returned.has(producedVersionId)
    ))
    .map((run) => [run.producedVersionId, run]))
  if (!endedRuns.size && !revivedMessages.size) return next
  const stopVersion = (version: OutputVersion): OutputVersion => {
    const { followUpThread } = version
    const run = endedRuns.get(version.id)
    const stopped = run ? versionOfEndedRun(version, run) : version
    if (!followUpThread?.messages.some(({ id }) => revivedMessages.has(id))) return stopped
    return {
      ...stopped,
      followUpThread: {
        ...followUpThread,
        messages: followUpThread.messages.map((message) => (
          revivedMessages.has(message.id) ? { ...message, status: 'stopped' } : message
        )),
      },
    }
  }
  return {
    ...next,
    runs,
    outputs: next.outputs.map((output) => {
      const versions = output.versions.map(stopVersion)
      return versions.some((version, index) => version !== output.versions[index]) ? { ...output, versions } : output
    }),
  }
}
