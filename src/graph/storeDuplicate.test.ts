import { appendFollowUpMessage } from './fixtures/appendFollowUpMessage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isFollowUpRunning,
  runFollowUp,
  type FollowUpStream,
} from '../brain/followUpRunner'
import { createSourceContextSnapshot } from '../brain/sourceContext'
import { researchJobOf } from '../brain/researchJobMeta'
import { resetStorageBackendForTests } from './save'
import { sanitizeDuplicateExecutionState } from './duplicateBoardSanitize'
import { settleBoardSnapshotForDuplicate, useGraph } from './store'
import type { FollowUpMessage, IdeaSummary, RunRecord, SavedBoard } from './types'

const idea: IdeaSummary = {
  id: 'idea-main',
  name: 'Eido Main Idea',
  createdAt: '2026-06-16T00:00:00.000Z',
  updatedAt: '2026-06-16T00:00:00.000Z',
  lastOpenedAt: '2026-06-16T00:00:00.000Z',
}

const copyIdea: IdeaSummary = {
  id: 'idea-copy',
  name: 'Eido Main Idea copy',
  createdAt: '2026-06-17T00:00:00.000Z',
  updatedAt: '2026-06-17T00:00:00.000Z',
  lastOpenedAt: '2026-06-17T00:00:00.000Z',
}

const otherIdea: IdeaSummary = {
  id: 'idea-other',
  name: 'A different Idea',
  createdAt: '2026-06-18T00:00:00.000Z',
  updatedAt: '2026-06-18T00:00:00.000Z',
  lastOpenedAt: '2026-06-18T00:00:00.000Z',
}

function followUp(
  id: string,
  role: FollowUpMessage['role'],
  text: string,
  status: FollowUpMessage['status'],
): FollowUpMessage {
  return { id, role, text, createdAt: '2026-06-16T00:00:00.000Z', status }
}

function sourceRun(): RunRecord {
  return {
    id: 'run-1',
    startedAt: '2026-06-16T00:00:00.000Z',
    askAiCardId: 'ask-1',
    model: 'stored/model',
    usedCardIds: [],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: 'Plan the launch.',
    producedVersionId: 'version-1',
    status: 'done',
  }
}

function settledBoard(): SavedBoard {
  return {
    version: 1,
    cards: [
      {
        id: 'result-1',
        kind: 'result',
        blocks: [{ id: 'result-1-block', text: '' }],
        position: { x: 0, y: 0 },
      },
    ],
    connections: [],
    outputs: [
      {
        id: 'output-1',
        resultCardId: 'result-1',
        chosenVersionId: 'version-1',
        versions: [
          {
            id: 'version-1',
            number: 1,
            text: 'Ship on Friday.',
            createdAt: '2026-06-16T00:00:00.000Z',
            fromRunId: 'run-1',
            followUpThread: {
              messages: [followUp('fu-1', 'user', 'Why Friday?', 'complete')],
            },
          },
        ],
      },
    ],
    runs: [sourceRun()],
    updatedAt: '2026-06-16T00:00:00.000Z',
  }
}

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

type CreatedIdea = { name: string; board: SavedBoard }

function stubDiskBackend(board: SavedBoard) {
  const created: CreatedIdea[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'

    if (url === '/api/eido/status') {
      return json({ ok: true, dataFile: '/tmp/eido-v3-ideas.json', ideaCount: 1, hasUserContent: true })
    }
    if (url === '/api/eido/ideas/idea-main' && method === 'GET') {
      return json({ idea, board })
    }
    if (url === '/api/eido/ideas/idea-other' && method === 'GET') {
      return json({ idea: otherIdea, board: { ...settledBoard(), outputs: [], runs: [] } })
    }
    if (url === '/api/eido/ideas' && method === 'GET') {
      return json({ ideas: [idea, otherIdea, ...created.map(() => copyIdea)] })
    }
    if (url === '/api/eido/ideas' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as CreatedIdea
      created.push(body)
      return json({ idea: copyIdea, board: body.board })
    }

    throw new Error(`Unhandled request: ${method} ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return created
}

function currentFollowUps(): FollowUpMessage[] {
  const version = useGraph.getState().outputs[0]?.versions[0]
  return version?.followUpThread?.messages ?? []
}

function lastOf(messages: FollowUpMessage[]): FollowUpMessage | undefined {
  return messages[messages.length - 1]
}

describe('duplicating a board while a follow-up streams', () => {
  beforeEach(() => {
    resetStorageBackendForTests()
    vi.stubGlobal('indexedDB', {
      open: vi.fn(() => {
        throw new Error('IndexedDB should not be needed when disk storage is available')
      }),
    })
    useGraph.setState({
      cards: [],
      connections: [],
      outputs: [],
      runs: [],
      intentLog: [],
      currentIdeaId: null,
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      saveState: 'saved',
      hydrated: false,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    resetStorageBackendForTests()
  })

  it('settles the copy while leaving the live board streaming untouched', async () => {
    const created = stubDiskBackend(settledBoard())

    await useGraph.getState().loadIdea('idea-main')
    appendFollowUpMessage('version-1', followUp('fu-live', 'assistant', 'The demo is', 'streaming'))

    const liveOutputs = useGraph.getState().outputs
    const liveMessage = currentFollowUps().find((m) => m.id === 'fu-live')

    await useGraph.getState().duplicateCurrentIdea('Eido Main Idea copy')

    expect(created).toHaveLength(1)
    const persisted = created[0].board.outputs[0].versions[0].followUpThread?.messages ?? []
    expect(persisted.some((m) => m.status === 'streaming')).toBe(false)
    expect(persisted.find((m) => m.id === 'fu-live')).toMatchObject({
      status: 'stopped',
      text: 'The demo is',
    })

    expect(useGraph.getState().currentIdeaId).toBe('idea-copy')
    expect(currentFollowUps().some((m) => m.status === 'streaming')).toBe(false)

    expect(liveMessage?.status).toBe('streaming')
    expect(
      liveOutputs[0].versions[0].followUpThread?.messages.find((m) => m.id === 'fu-live')?.status,
    ).toBe('streaming')
  })

  it('aborts a live follow-up stream before snapshotting, so stopped is truthful and final', async () => {
    const created = stubDiskBackend(settledBoard())

    await useGraph.getState().loadIdea('idea-main')
    useGraph.setState({ settings: { ...useGraph.getState().settings, apiKey: 'test-key' } })

    let streamAborted = false
    let announceStreamStarted: (() => void) | undefined
    const streamStarted = new Promise<void>((resolve) => {
      announceStreamStarted = resolve
    })
    const stream: FollowUpStream = (_instruction, opts) =>
      new Promise((_resolve, reject) => {
        opts.onChunk('The demo is')
        announceStreamStarted?.()
        opts.signal?.addEventListener('abort', () => {
          streamAborted = true
          reject(new DOMException('The stream was aborted', 'AbortError'))
        })
      })
    const running = runFollowUp('version-1', 'When is the demo?', { stream })
    await streamStarted
    expect(isFollowUpRunning('version-1')).toBe(true)

    await useGraph.getState().duplicateCurrentIdea('Eido Main Idea copy')

    expect(streamAborted).toBe(true)
    await expect(running).resolves.toMatchObject({ ok: true, status: 'stopped' })
    expect(isFollowUpRunning('version-1')).toBe(false)

    expect(useGraph.getState().currentIdeaId).toBe('idea-copy')
    const persisted = created[0].board.outputs[0].versions[0].followUpThread?.messages ?? []
    expect(persisted.some((m) => m.status === 'streaming')).toBe(false)
    expect(lastOf(persisted)).toMatchObject({ status: 'stopped', text: 'The demo is' })
    expect(lastOf(currentFollowUps())).toMatchObject({ status: 'stopped', text: 'The demo is' })

    const settledText = lastOf(currentFollowUps())?.text
    const fingerprint = createSourceContextSnapshot(useGraph.getState().snapshot(), [
      { cardId: 'result-1' },
    ])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(lastOf(currentFollowUps())).toMatchObject({ status: 'stopped', text: settledText })
    expect(
      createSourceContextSnapshot(useGraph.getState().snapshot(), [{ cardId: 'result-1' }]),
    ).toEqual(fingerprint)
  })

  it('cancels an admission-pending follow-up before the copy can inherit it', async () => {
    const created = stubDiskBackend(settledBoard())

    await useGraph.getState().loadIdea('idea-main')
    useGraph.setState({ settings: { ...useGraph.getState().settings, apiKey: 'test-key' } })
    const stream: FollowUpStream = vi.fn(async () => 'must not start')

    const running = runFollowUp('version-1', 'When is the demo?', { stream })
    expect(isFollowUpRunning('version-1')).toBe(true)
    const competing = runFollowUp('version-1', 'Can a second reply steal the lifecycle?', { stream })
    expect(isFollowUpRunning('version-1')).toBe(true)

    await useGraph.getState().duplicateCurrentIdea('Eido Main Idea copy')

    await expect(competing).resolves.toMatchObject({ ok: false, reason: 'failed' })
    await expect(running).resolves.toEqual({ ok: true, status: 'cancelled-before-start' })
    expect(stream).not.toHaveBeenCalled()
    expect(isFollowUpRunning('version-1')).toBe(false)
    expect(created).toHaveLength(1)
    const persisted = created[0].board.outputs[0].versions[0].followUpThread?.messages ?? []
    expect(persisted).toEqual([followUp('fu-1', 'user', 'Why Friday?', 'complete')])
  })

  it('cancels pending BYOK work when another Board starts loading', async () => {
    stubDiskBackend(settledBoard())

    await useGraph.getState().loadIdea('idea-main')
    useGraph.setState({ settings: { ...useGraph.getState().settings, apiKey: 'test-key' } })
    const stream: FollowUpStream = vi.fn(async () => 'must not start')

    const running = runFollowUp('version-1', 'When is the demo?', { stream })
    await useGraph.getState().loadIdea('idea-other')

    await expect(running).resolves.toEqual({ ok: true, status: 'cancelled-before-start' })
    expect(stream).not.toHaveBeenCalled()
    expect(useGraph.getState().currentIdeaId).toBe('idea-other')
  })

  it('aborts a live BYOK stream when another Board starts loading', async () => {
    stubDiskBackend(settledBoard())

    await useGraph.getState().loadIdea('idea-main')
    useGraph.setState({ settings: { ...useGraph.getState().settings, apiKey: 'test-key' } })
    let streamSignal: AbortSignal | undefined
    let announceStarted: (() => void) | undefined
    let finishWithoutAbort: (() => void) | undefined
    const started = new Promise<void>((resolve) => { announceStarted = resolve })
    const stream: FollowUpStream = (_instruction, options) => new Promise((resolve, reject) => {
      streamSignal = options.signal
      announceStarted?.()
      finishWithoutAbort = () => resolve('late reply')
      options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })

    const running = runFollowUp('version-1', 'When is the demo?', { stream })
    await started
    await useGraph.getState().loadIdea('idea-other')
    const wasAborted = streamSignal?.aborted === true
    if (!wasAborted) finishWithoutAbort?.()
    await running

    expect(wasAborted).toBe(true)
    expect(useGraph.getState().currentIdeaId).toBe('idea-other')
  })

  it('aborts a live BYOK stream when its Result is deleted', async () => {
    stubDiskBackend(settledBoard())
    await useGraph.getState().loadIdea('idea-main')
    useGraph.setState({ settings: { ...useGraph.getState().settings, apiKey: 'test-key' } })
    let streamSignal: AbortSignal | undefined
    let announceStarted: (() => void) | undefined
    let finishWithoutAbort: (() => void) | undefined
    const started = new Promise<void>((resolve) => { announceStarted = resolve })
    const stream: FollowUpStream = (_instruction, options) => new Promise((resolve, reject) => {
      streamSignal = options.signal
      announceStarted?.()
      finishWithoutAbort = () => resolve('late reply')
      options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })

    const running = runFollowUp('version-1', 'When is the demo?', { stream })
    await started
    useGraph.getState().deleteCard('result-1')
    const wasAborted = streamSignal?.aborted === true
    if (!wasAborted) finishWithoutAbort?.()
    await running

    expect(wasAborted).toBe(true)
  })

  it('makes no stop or settle calls when nothing is streaming', async () => {
    stubDiskBackend(settledBoard())

    await useGraph.getState().loadIdea('idea-main')
    const finishSpy = vi.spyOn(useGraph.getState(), 'finishFollowUpMessage')

    await useGraph.getState().duplicateCurrentIdea('Eido Main Idea copy')

    expect(finishSpy).not.toHaveBeenCalled()
    expect(useGraph.getState().currentIdeaId).toBe('idea-copy')
  })

  it('lets a writer the abort seam cannot see land in the copy and self-heal to complete', async () => {
    stubDiskBackend(settledBoard())

    await useGraph.getState().loadIdea('idea-main')
    appendFollowUpMessage('version-1', followUp('fu-live', 'assistant', 'The demo is', 'streaming'))

    await useGraph.getState().duplicateCurrentIdea('Eido Main Idea copy')

    useGraph.getState().appendFollowUpChunk('version-1', 'fu-live', ' ready and shipping.')
    useGraph.getState().finishFollowUpMessage('version-1', 'fu-live', 'complete')

    expect(currentFollowUps().find((m) => m.id === 'fu-live')).toMatchObject({
      status: 'complete',
      text: 'The demo is ready and shipping.',
    })
  })

  it('duplicates without settle churn when nothing is streaming', async () => {
    const created = stubDiskBackend(settledBoard())

    await useGraph.getState().loadIdea('idea-main')
    await useGraph.getState().duplicateCurrentIdea('Eido Main Idea copy')

    expect(created).toHaveLength(1)
    const persisted = created[0].board.outputs[0].versions[0].followUpThread?.messages ?? []
    expect(persisted).toHaveLength(1)
    expect(persisted[0]).toMatchObject({ id: 'fu-1', status: 'complete' })
  })
})

describe('settleBoardSnapshotForDuplicate', () => {
  it('returns the same board reference when nothing is streaming', () => {
    const board = settledBoard()
    expect(settleBoardSnapshotForDuplicate(board)).toBe(board)
  })

  it('settles streaming replies to stopped without mutating the input board', () => {
    const board = settledBoard()
    const thread = board.outputs[0].versions[0].followUpThread
    thread?.messages.push(followUp('fu-live', 'assistant', 'Half a thought', 'streaming'))

    const settled = settleBoardSnapshotForDuplicate(board)

    expect(settled).not.toBe(board)
    const settledMessages = settled.outputs[0].versions[0].followUpThread?.messages ?? []
    expect(settledMessages.find((m) => m.id === 'fu-live')).toMatchObject({
      status: 'stopped',
      text: 'Half a thought',
    })
    expect(thread?.messages.find((m) => m.id === 'fu-live')?.status).toBe('streaming')
  })

  it('strips standing Research job handles and settles running Runs on the duplicate only', () => {
    const board: SavedBoard = {
      ...settledBoard(),
      cards: [
        ...settledBoard().cards,
        {
          id: 'ask-1',
          kind: 'askAi',
          agentic: true,
          meta: {
            reachMode: 'research',
            researchDepth: 'L',
            researchJob: { id: 'job-live-1', submittedAt: '2026-08-01T00:00:00.000Z' },
          },
          blocks: [{ id: 'ask-1-b', text: 'Investigate.' }],
          position: { x: 0, y: 0 },
        },
      ],
      runs: [
        {
          ...sourceRun(),
          id: 'run-live',
          status: 'running',
          producedVersionId: 'version-1',
        },
      ],
    }

    const sanitized = sanitizeDuplicateExecutionState(board, '2026-08-01T00:05:00.000Z')

    expect(sanitized).not.toBe(board)
    expect(researchJobOf(sanitized.cards.find((c) => c.id === 'ask-1'))).toBeNull()
    expect(sanitized.cards.find((c) => c.id === 'ask-1')?.meta).toEqual({
      reachMode: 'research',
      researchDepth: 'L',
    })
    expect(sanitized.runs[0]).toMatchObject({
      id: 'run-live',
      status: 'canceled',
      finishedAt: '2026-08-01T00:05:00.000Z',
    })
    expect(sanitized.outputs[0]?.versions[0]).toMatchObject({
      id: 'version-1',
      provisional: true,
      provisionalReason: 'canceled',
    })

    expect(researchJobOf(board.cards.find((c) => c.id === 'ask-1'))?.id).toBe('job-live-1')
    expect(board.runs[0]?.status).toBe('running')
    expect(board.outputs[0]?.versions[0]?.provisional).toBeUndefined()
  })
})
