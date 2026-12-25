import { beforeEach, expect, it } from 'vitest'
import { useGraph } from '../store'
import type { FollowUpMessage } from '../types'
import { shared } from './sharedState'

const message = (id: string): FollowUpMessage => ({
  id,
  role: 'user',
  text: 'More?',
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'complete',
})

const failureOf = (work: Promise<unknown>) => work.then(
  () => { throw new Error('expected a failure') },
  (error: unknown) => error,
)

const beginDigest = () => useGraph.getState().beginGroupDigestRun('group-1', {
  text: 'Compress',
  model: 'model',
  usedCardIds: ['group-1'],
  usedConnectionIds: [],
  digestKey: 'key',
})

beforeEach(() => {
  const at = { blocks: [], position: { x: 0, y: 0 } }
  useGraph.setState({
    cards: [{ id: 'group-1', kind: 'group', ...at }, { id: 'ask-1', kind: 'askAi', ...at }],
    connections: [],
    outputs: [],
    runs: [],
    intentLog: [],
    hydrated: false,
    currentIdeaId: null,
  })
})

it('names why a run could not be settled and keeps the message', async () => {
  const { finishRun, cancelRun } = useGraph.getState()

  const missing = await failureOf(finishRun('run-none', undefined, { finalText: 'Answer' }))
  expect(missing).toEqual(new Error('Persisted run run-none is missing on target Board'))

  const { runId } = beginDigest()
  const empty = await failureOf(finishRun(runId, undefined, { finalText: ' ' }))
  expect(empty).toEqual(new Error('Cannot settle group digest run as done with empty text'))

  await cancelRun(runId)
  const ended = await failureOf(finishRun(runId, undefined, { finalText: 'Answer' }))
  expect(ended).toEqual(new Error(`Persisted run ${runId} is not running on target Board`))
})

it('names why a paid research job could not be recorded', async () => {
  const { recordCardResearchJob } = useGraph.getState()

  expect(await failureOf(recordCardResearchJob('ask-none', 'job-1')))
    .toEqual(new Error('Ask AI card ask-none not found for research job acknowledgement'))
  await failureOf(recordCardResearchJob('ask-1', 'job-1'))
  const held = await failureOf(recordCardResearchJob('ask-1', 'job-2'))
  expect(held).toEqual(new Error(
    'Ask AI card ask-1 already holds standing research job job-1; refusing to overwrite with job-2',
  ))
})

it('names why a follow-up could not start', async () => {
  const begin = () => useGraph.getState().beginFollowUpTurn('version-none', message('u'), message('a'))

  expect(await failureOf(begin()))
    .toEqual(new Error('Destination Result version is unavailable for follow-up'))
  shared.pendingBoardReplacementCount = 1
  try {
    expect(await failureOf(begin())).toEqual(new Error('Board mutation admission is closed for follow-up'))
  } finally {
    shared.pendingBoardReplacementCount = 0
  }
})
