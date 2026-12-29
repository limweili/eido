import { afterEach, expect, it } from 'vitest'
import type { IntentLogEvent, OutputVersion, RunRecord, SavedBoard } from '../types'
import { forgetRunsLeftRunning, rememberRunsLeftRunning, withRunsLeftRunningEnded } from './endedRuns'

const AT = '2026-07-19T00:00:00.000Z'
const LATER = '2026-07-20T00:00:00.000Z'

const run: RunRecord = {
  id: 'run', startedAt: AT, askAiCardId: 'ask', model: 'made-up-model', status: 'running', producedVersionId: 'version',
  usedCardIds: [], usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: '',
}

const boardOf = (left: RunRecord, type: 'run.completed' | 'run.failed' | 'run.canceled', end: Partial<RunRecord>): SavedBoard => ({
  version: 1, cards: [], connections: [], runs: [left], updatedAt: LATER,
  outputs: [{
    id: 'output', resultCardId: 'result', chosenVersionId: 'version',
    versions: [{ id: 'version', number: 1, text: 'Half', createdAt: AT, fromRunId: 'run' }],
  }],
  intentLog: [{ id: 'event', at: LATER, type, runId: 'run', data: { run: { ...left, ...end } } } as unknown as IntentLogEvent],
})

function repaired(board: SavedBoard) {
  rememberRunsLeftRunning([board])
  const { runs, outputs } = withRunsLeftRunningEnded(board)
  return { run: runs[0], version: outputs[0]!.versions[0] }
}

afterEach(forgetRunsLeftRunning)

it('takes the time of the recorded end when the end itself has no time', () => {
  expect(repaired(boardOf(run, 'run.completed', { status: 'done' })).run).toMatchObject({ status: 'done', finishedAt: LATER })
})

it('takes the time of the last save for a run without a recorded end, at every start', () => {
  const left = { ...boardOf(run, 'run.completed', {}), intentLog: [] }

  expect(repaired(left).run).toMatchObject({ status: 'failed', errorMessage: 'errEidoClosed', finishedAt: LATER })
})

it('chooses no answer where none was chosen', () => {
  const left = { ...boardOf(run, 'run.completed', {}), intentLog: [] }
  const { chosenVersionId: _chosen, ...output } = left.outputs[0]!
  const whole = { id: 'whole', number: 2, text: 'Whole', createdAt: AT, fromRunId: 'whole-run' }
  const board = { ...left, outputs: [{ ...output, versions: [...output.versions, whole] }] }
  rememberRunsLeftRunning([board])

  expect(withRunsLeftRunningEnded(board).outputs[0]).not.toHaveProperty('chosenVersionId')
})

it.each([
  ['a stopped Conversation', { ...run, kind: 'conversation' }, 'run.canceled', 'errConnectionLost'],
  ['a Conversation without a recorded reason', { ...run, kind: 'conversation' }, 'run.failed', undefined],
  ['a failed answer', run, 'run.failed', 'errConnectionLost'],
] as const)('gives no reason in the text of %s', (_name, left, type, errorMessage) => {
  const { version } = repaired(boardOf(left, type, { finishedAt: AT, errorMessage }))

  expect(version).toMatchObject({ text: 'Half', provisional: true })
  expect(version).not.toHaveProperty('provisionalMessage')
})

it.each([
  ['the person kept', { accepted: true }, true],
  ['has follow-up messages', { followUpThread: { messages: [{ id: 'question', role: 'user', text: 'Why?', createdAt: AT, status: 'complete' }] } }, true],
  ['nobody used', {}, false],
  ['has an empty follow-up thread', { followUpThread: { messages: [] } }, false],
] as const)('removes a cut-off answer without text only when nothing hangs on it: one that %s', (_name, extra, stays) => {
  const left = { ...boardOf(run, 'run.completed', {}), intentLog: [] }
  const empty = { ...left.outputs[0]!.versions[0]!, text: ' ', ...extra } as OutputVersion
  const board = { ...left, outputs: [{ ...left.outputs[0]!, versions: [empty] }] }

  expect(repaired(board).version).toEqual(stays ? { ...empty, provisional: true, provisionalReason: 'failed' } : undefined)
})
