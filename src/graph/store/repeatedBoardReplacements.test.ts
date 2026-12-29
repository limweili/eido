// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { researchJobOf } from '../../brain/researchJobMeta'
import type { ProfileRendererPersistence, ProfileRendererStateSink } from '../profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../store'
import type { SavedBoard } from '../types'
import { rememberRunsLeftRunning } from './endedRuns'
import { shared } from './sharedState'

const boardIsReplacing = vi.hoisted(() => vi.fn(() => false))

vi.mock('./profileTransitions', async (importOriginal) => ({
  ...await importOriginal<typeof import('./profileTransitions')>(),
  isActiveBoardReplacing: boardIsReplacing,
}))

const at = '2026-07-20T00:00:00.000Z'
const idea = { id: 'idea-main', name: 'Main', createdAt: at, updatedAt: at, lastOpenedAt: at }
const place = { blocks: [], position: { x: 0, y: 0 } }

const board: SavedBoard = {
  version: 1,
  cards: [{ id: 'ask-1', kind: 'askAi', ...place }, { id: 'result-1', kind: 'result', ...place }],
  connections: [],
  outputs: [{
    id: 'output-1',
    resultCardId: 'result-1',
    chosenVersionId: 'version-1',
    versions: [{
      id: 'version-1',
      number: 1,
      text: '',
      createdAt: at,
      fromRunId: 'run-1',
      followUpThread: {
        collapsed: false,
        messages: [{ id: 'reply-1', role: 'assistant', text: '', createdAt: at, status: 'streaming' }],
      },
    }],
  }],
  runs: [{
    id: 'run-1',
    kind: 'ask',
    startedAt: at,
    askAiCardId: 'ask-1',
    model: 'model',
    usedCardIds: ['ask-1'],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: 'Question',
    status: 'running',
    producedVersionId: 'version-1',
  }],
  intentLog: [],
  updatedAt: at,
}

const hydrate = vi.fn(async () => { throw new Error('Profile is busy') })
const flush = vi.fn(async () => ({ generation: 1, nativeGeneration: 1, revision: 2 }))

const writes = [
  {
    name: 'the end of an AI run',
    write: () => useGraph.getState().finishRun('run-1', idea.id, { finalText: 'Answer' }),
    isWritten: () => useGraph.getState().runs[0]?.status === 'done',
    checksBeforeTries: 1,
    gaveUp: 'Run run-1 settlement could not complete during repeated Board replacements',
  },
  {
    name: 'a paid research job',
    write: () => useGraph.getState().recordCardResearchJob('ask-1', 'job-1', idea.id),
    isWritten: () => researchJobOf(useGraph.getState().cards.find(({ id }) => id === 'ask-1'))?.id === 'job-1',
    checksBeforeTries: 1,
    gaveUp: 'Research job job-1 acknowledgement could not complete during repeated Board replacements',
  },
  {
    name: 'the stop of a follow-up',
    write: () => useGraph.getState().stopFollowUpMessageDurably('version-1', 'reply-1', idea.id),
    isWritten: () => (
      useGraph.getState().outputs[0]?.versions[0]?.followUpThread?.messages[0]?.status === 'stopped'
    ),
    checksBeforeTries: 0,
    gaveUp: 'Follow-up cleanup could not complete during repeated Board replacements',
  },
]

const replaceDuringChecks = (isReplacing: (check: number) => boolean) => {
  let check = 0
  boardIsReplacing.mockImplementation(() => {
    check += 1
    return isReplacing(check)
  })
}

beforeEach(() => {
  resetGraphPersistenceForTests()
  rememberRunsLeftRunning([])
  const persistence = {
    connectStateSink: (sink: ProfileRendererStateSink) => {
      sink.applyHydration({
        intentActorId: 'actor-1',
        idea,
        board: structuredClone(board),
        ideas: [idea],
        userModTemplates: [],
        modOrigins: {},
      })
      sink.admitHydration()
    },
    getCachedBoards: () => ({ [idea.id]: board }),
    schedule: () => 1,
    captureAuthoritativeMutationProgress: () => false,
    hydrate,
    flush,
  }
  configureGraphPersistence({
    kind: 'packaged-profile',
    persistence: persistence as unknown as ProfileRendererPersistence,
  })
  useGraph.setState({ outputs: structuredClone(board.outputs) })
})

afterEach(() => {
  boardIsReplacing.mockReset().mockReturnValue(false)
  vi.clearAllMocks()
  resetGraphPersistenceForTests()
})

describe.each(writes)('$name while Boards are replaced', ({
  write, isWritten, checksBeforeTries, gaveUp,
}) => {
  const checksInTries = (tries: number) => checksBeforeTries + tries * 2

  it('is saved when the eighth try is free', async () => {
    replaceDuringChecks((check) => check <= checksInTries(7))
    await write()
    expect(isWritten()).toBe(true)
    expect(flush).toHaveBeenCalled()
  })

  it('gives up when all eight tries are replaced', async () => {
    replaceDuringChecks((check) => check <= checksInTries(8))
    await expect(write()).rejects.toEqual(new Error(gaveUp))
    expect(isWritten()).toBe(false)
    expect(flush).not.toHaveBeenCalled()
  })

  it('is tried again when a replacement starts after the first check', async () => {
    replaceDuringChecks((check) => check === 2)
    await write()
    expect(isWritten()).toBe(true)
  })

  it('counts a try that a replacement overtook as one of the eight', async () => {
    replaceDuringChecks((check) => check > 1 && check <= 16)
    await expect(write()).rejects.toEqual(new Error(gaveUp))
    expect(isWritten()).toBe(false)
  })

  it('asks for the Profile once and is saved when that fails', async () => {
    shared.packagedCatalogReconcileRequired = true
    await write()
    expect(hydrate).toHaveBeenCalledTimes(1)
    expect(isWritten()).toBe(true)
  })
})
