import { expect, it, onTestFinished, vi } from 'vitest'
import * as aiAccess from '../src/brain/aiAccess'
import { createAgentRunExecutor } from '../src/brain/agentRunExecutor'
import { planAgentRunAdmission } from '../src/brain/agentRunSession'
import { resolveConversation } from '../src/brain/conversationCompiler'
import { stopAllConversations } from '../src/brain/conversationRunner'
import { InterruptedAnswerError } from '../src/brain/openRouter'
import { runCard } from '../src/brain/runEngine'
import {
  AGENT_RUN_BOARD_DELETED_MESSAGE,
  AGENT_RUN_NOT_SAVED_MESSAGE,
  AGENT_RUN_PLAN_CHANGED_MESSAGE,
  AGENT_RUN_REMOVED_MESSAGE,
  createAgentRunExecutionAdapter,
} from '../src/desktop/agentRunExecutionAdapter'
import { useGraph } from '../src/graph/store'
import {
  captureCurrentProfileRendererCommitState,
  profileRendererCheckpointPersistence,
} from '../src/graph/store/profileCapture'
import { waitForActiveProfileTransition } from '../src/graph/store/profileTransitions'
import type { Connection } from '../src/graph/types'
import { restart, save, store, useLiveEido } from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

type Stream = (instruction: string, options: { signal?: AbortSignal; onChunk: (text: string) => void }) => Promise<string>

function addCards(...kinds: readonly ('askAi' | 'conversation')[]) {
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic-key', model: 'synthetic-model', models: ['synthetic-model'] },
  }))
  const ids = kinds.map((kind, index) => {
    const id = store().addCard(kind, { x: index * 500, y: 500 })
    store().setCardTitle(id, `Card ${index + 1}`)
    store().setCardText(id, `Synthetic question ${index + 1}`)
    return id
  })
  useGraph.setState({
    connections: ids.slice(1).map((id, index) => ({
      id: `feeds-${index}`, from: { cardId: ids[index]! }, to: { cardId: id },
      strength: 'strong', polarity: 'helps', role: 'feeds',
    } satisfies Connection)),
  })
  return ids
}

function heldAnswers(heldAt: number) {
  const signals: AbortSignal[] = []
  let interrupt!: () => void
  let hold!: () => void
  const held = new Promise<void>((resolve) => { hold = resolve })
  const stream: Stream = async (_instruction, { signal, onChunk }) => {
    const answer = signals.push(signal!)
    onChunk(`Answer ${answer}`)
    if (answer < heldAt) return `Answer ${answer}`
    return new Promise((_resolve, reject) => {
      interrupt = () => reject(new InterruptedAnswerError('connection-lost', `Answer ${answer}`))
      signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      hold()
    })
  }
  return { stream, held, interrupt: () => interrupt(), requests: () => signals.length, stopped: () => signals.at(-1)!.aborted }
}

function agentRuns(targetCardId: string, stream: Stream, variationCount?: number) {
  const board = store().snapshot()
  const admission = planAgentRunAdmission(board, {
    ideaId: 'first', targetCardId, ...(variationCount ? { mode: 'variations' as const, variationCount } : {}),
  })
  if (!admission.ok) throw new Error('The agent run was not admitted')
  const execute = createAgentRunExecutionAdapter({
    runner: createAgentRunExecutor({
      readLiveBoard: () => ({ ideaId: store().currentIdeaId, board: store().snapshot() }),
      isLive: () => true,
      askStream: stream,
      conversationStream: stream,
    }),
    flush: save,
  })
  const actor = { kind: 'agent' as const, client: 'codex', sessionId: 'synthetic-session' }
  return { execute, ended: execute({ runId: 'agent-run', ideaId: 'first', targetCardId, actor, admission }) }
}

async function closeEido(stopTools: () => void, endAgentRuns: () => Promise<void> = async () => undefined) {
  await stopAllConversations()
  stopTools()
  await profileRendererCheckpointPersistence().runSerializedCheckpoint!(captureCurrentProfileRendererCommitState, async () => {
    await stopAllConversations()
    await endAgentRuns()
    await waitForActiveProfileTransition()
    await store().flushBackgroundIdeaWrites()
  })
}

const answersOnBoard = () => store().outputs.map(({ versions }) => {
  const version = versions.at(-1)!
  return version.transcript?.map(({ text }) => text).join() ?? version.text
})

it.each([
  { what: 'one answer', kinds: ['askAi'] as const, heldAt: 1, saved: ['Answer 1'], runs: ['canceled'], stoppedFirst: false },
  {
    what: 'the second answer of a Chain', kinds: ['askAi', 'askAi', 'askAi'] as const, heldAt: 2,
    saved: ['Answer 1', 'Answer 2'], runs: ['done', 'canceled'], stoppedFirst: false,
  },
  {
    what: 'a Conversation', kinds: ['askAi', 'conversation'] as const, heldAt: 1,
    saved: ['Answer 1'], runs: ['canceled'], stoppedFirst: true,
  },
])('ends an agent run during $what when Eido closes, and keeps the text so far', async ({ kinds, heldAt, saved, runs, stoppedFirst }) => {
  const answers = heldAnswers(heldAt)
  const { execute, ended } = agentRuns(addCards(...kinds).at(-1)!, answers.stream)
  await answers.held

  await closeEido(
    () => { expect(answers.stopped()).toBe(stoppedFirst) },
    () => { execute.cancelActive(); return execute.drain() },
  )
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(answers.stopped()).toBe(true)
  await restart()

  expect(refusedSaves).toEqual([])
  expect(answers.requests()).toBe(heldAt)
  expect(answersOnBoard()).toEqual(saved)
  expect(store().runs.map(({ status }) => status)).toEqual(runs)
})

it('ends a Conversation and a Board action that was asked for just before Eido closes', async () => {
  const answers = heldAnswers(1)
  const { execute, ended } = agentRuns(addCards('askAi', 'conversation').at(-1)!, answers.stream)
  await answers.held
  void store().renameIdea('second', 'Renamed')
  void store().deleteIdea('first')

  await closeEido(
    () => undefined,
    () => { execute.cancelActive(); return execute.drain() },
  )
  await ended
  await restart()

  expect(answers.stopped()).toBe(true)
  expect(store().ideas.map(({ id, name }) => [id, name])).toEqual([['second', 'Renamed']])
  expect(refusedSaves).toEqual([])
})

it('keeps the text so far of an answer whose AI tool ends when Eido closes', async () => {
  const [ask] = addCards('askAi')
  const answers = heldAnswers(1)
  const ended = runCard(ask!, { stream: answers.stream })
  await answers.held

  await closeEido(() => {
    expect(answers.stopped()).toBe(false)
    answers.interrupt()
  })
  await ended
  await restart()

  expect(refusedSaves).toEqual([])
  expect(answers.requests()).toBe(1)
  expect(answersOnBoard()).toEqual(['Answer 1'])
  expect(store().runs.map(({ status }) => status)).toEqual(['failed'])
})

it.each(['first', 'last'])('goes on with the Conversation of an agent when the person leaves during its %s answer, and tells the agent the true end', async (leaveDuring) => {
  const target = addCards('askAi', 'conversation').at(-1)!
  const planned = resolveConversation(store().snapshot(), target).settings.turnsPerParticipant
  const leaveAt = leaveDuring === 'first' ? 1 : planned
  let requests = 0
  const { ended } = agentRuns(target, async (_instruction, { onChunk }) => {
    const answer = requests += 1
    onChunk(`Start ${answer}`)
    if (answer === leaveAt) {
      await store().loadIdea('second')
      expect(store().currentIdeaId).toBe('second')
    }
    onChunk(` end ${answer}`)
    return ''
  })

  const outcome = await ended
  expect(outcome).toMatchObject({ status: 'done' })
  expect(outcome.error).toBeUndefined()
  expect(outcome.artifacts.map(({ kind }) => kind)).toEqual(['run-record', 'output-version'])
  expect(requests).toBe(planned)
  await save()
  await restart()
  await store().loadIdea('first')
  expect(store().runs.map(({ id, status }) => ({ id, status }))).toEqual([{ id: outcome.artifacts[0]!.recordId, status: 'done' }])
  expect(store().outputs[0]!.versions[0]!.transcript).toHaveLength(planned)
})

it('makes all three variations of an agent when the person leaves during the first one', async () => {
  const target = addCards('askAi', 'conversation').at(-1)!
  const planned = resolveConversation(store().snapshot(), target).settings.turnsPerParticipant
  let requests = 0
  const { ended } = agentRuns(target, async (_instruction, { onChunk }) => {
    requests += 1
    if (requests === 1) await store().loadIdea('second')
    onChunk(`Answer ${requests}`)
    return ''
  }, 3)

  const outcome = await ended
  expect(outcome).toMatchObject({ status: 'done' })
  expect(outcome.executedStepIds).toHaveLength(3)
  expect(outcome.artifacts.filter(({ kind }) => kind === 'output-version')).toHaveLength(3)
  expect(requests).toBe(planned * 3)
  expect(store()).toMatchObject({ currentIdeaId: 'second', runs: [], outputs: [] })
  await save()
  await restart()
  await store().loadIdea('first')
  expect(store().runs.map(({ id, status }) => ({ id, status }))).toEqual(
    outcome.artifacts.filter(({ kind }) => kind === 'run-record').map(({ recordId }) => ({ id: recordId, status: 'done' })),
  )
})

it('runs all variations of an agent when the person leaves before the first answer', async () => {
  const target = addCards('askAi', 'conversation').at(-1)!
  const { resolveEngineAiAccess } = aiAccess
  const access = vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementationOnce(async (...asked) => {
    await store().loadIdea('second')
    return resolveEngineAiAccess(...asked)
  })
  onTestFinished(() => access.mockRestore())
  let requests = 0
  const { ended } = agentRuns(target, async (_instruction, { onChunk }) => {
    requests += 1
    onChunk(`Answer ${requests}`)
    return ''
  }, 3)

  const outcome = await ended
  expect(outcome).toMatchObject({ status: 'done' })
  expect(outcome.executedStepIds).toHaveLength(3)
  expect(requests).toBeGreaterThanOrEqual(3)
  expect(store()).toMatchObject({ currentIdeaId: 'second', runs: [], outputs: [] })
})

it.each([
  ['conversation', 'Card'], ['conversation', 'Result'], ['askAi', 'Card'], ['askAi', 'Result'],
] as const)('tells an agent that the user removed the %s %s, not to submit it again', async (kind, removed) => {
  const target = kind === 'askAi' ? addCards('askAi').at(-1)! : addCards('askAi', 'conversation').at(-1)!
  let requests = 0
  const { ended } = agentRuns(target, async (_instruction, { onChunk }) => {
    requests += 1
    onChunk('Answer')
    store().deleteCard(removed === 'Card' ? target : store().cards.find((card) => card.kind === 'result')!.id)
    return ''
  }, 3)

  expect(await ended).toMatchObject({ status: 'failed', error: AGENT_RUN_REMOVED_MESSAGE })
  expect(requests).toBe(1)
})

it('tells an agent that the Card was removed before its run began', async () => {
  const target = addCards('askAi').at(-1)!
  let requests = 0
  const { execute, ended } = agentRuns(target, async () => { requests += 1; return '' })
  store().deleteCard(target)
  expect(execute).toBeTypeOf('function')
  expect(await ended).toMatchObject({ status: 'failed', error: AGENT_RUN_REMOVED_MESSAGE })
  expect(requests).toBe(0)
})

it('tells an agent to submit it again when the user changed a Card', async () => {
  const [speaker, target] = addCards('askAi', 'conversation')
  const { ended } = agentRuns(target!, async (_instruction, { onChunk }) => {
    onChunk('Answer')
    store().setCardText(speaker!, 'A changed synthetic question')
    return ''
  })
  expect(await ended).toMatchObject({ status: 'failed', error: AGENT_RUN_PLAN_CHANGED_MESSAGE })
})

it.each(['an answer', 'a Conversation', 'a Group summary'])('does not say that the user removed the Result when %s failed without text', async (what) => {
  const target = what === 'a Conversation' ? addCards('askAi', 'conversation').at(-1)! : addCards('askAi').at(-1)!
  if (what === 'a Group summary') {
    const group = store().addCard('group', { x: 900, y: 500 })
    store().setCardTitle(group, 'Facts')
    const fact = store().addCard('note', { x: 900, y: 520 })
    store().setCardText(fact, 'SYNTHETIC-FACT')
    useGraph.setState(({ cards, connections }) => ({
      cards: cards.map((card) => card.id === fact ? { ...card, groupId: group } : card),
      connections: [...connections, {
        id: 'facts', from: { cardId: group }, to: { cardId: target }, strength: 'strong', polarity: 'helps', role: 'feeds',
        meta: { groupMode: 'compress' },
      } satisfies Connection],
    }))
  }
  const { ended } = agentRuns(target, async () => { throw new Error('Synthetic failure') })
  const { status, error } = await ended
  expect(status).toBe('failed')
  expect(error).not.toBe(AGENT_RUN_REMOVED_MESSAGE)
})

it('tells an agent that the Board of its Conversation was deleted', async () => {
  const target = addCards('askAi', 'conversation').at(-1)!
  const { ended } = agentRuns(target, async (_instruction, { onChunk }) => {
    onChunk('Answer')
    await store().loadIdea('second')
    await store().deleteIdea('first')
    return ''
  })

  expect(await ended).toMatchObject({ status: 'failed', artifacts: [], error: AGENT_RUN_BOARD_DELETED_MESSAGE })
})

it('tells an agent that its Conversation stopped because the Board could not be saved', async () => {
  const target = addCards('askAi', 'conversation').at(-1)!
  const { saveConversationProgress } = store()
  onTestFinished(() => useGraph.setState({ saveConversationProgress }))
  let requests = 0
  const { ended } = agentRuns(target, async (_instruction, { onChunk }) => {
    requests += 1
    onChunk('Answer')
    useGraph.setState({ saveConversationProgress: () => Promise.reject(new Error('Synthetic save failure')) })
    await store().loadIdea('second')
    return ''
  })

  const outcome = await ended
  expect(outcome).toMatchObject({ status: 'failed', error: AGENT_RUN_NOT_SAVED_MESSAGE })
  expect(outcome.artifacts.map(({ kind }) => kind)).toEqual(['run-record', 'output-version'])
  expect(requests).toBe(1)
})
