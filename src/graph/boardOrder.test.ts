import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetGraphPersistenceForTests, useGraph } from './store'
import { enqueueStoreCatalogOp } from './store/catalogQueue'
import { withPendingBoardReplacement } from './store/profileTransitions'
import { boardOperationLocks, shared } from './store/sharedState'

describe('Board order', () => {
  beforeEach(() => resetGraphPersistenceForTests())
  afterEach(() => {
    vi.useRealTimers()
    resetGraphPersistenceForTests()
  })

  it('runs the next Board change after a Board change fails', async () => {
    const cause = new Error('disk full')
    const failed = enqueueStoreCatalogOp(async () => { throw cause })
    const next = enqueueStoreCatalogOp(async () => 'next')

    await expect(failed).rejects.toBe(cause)
    expect(await next).toBe('next')
    expect(shared.storeCatalogOpDepth).toBe(0)
  })

  it('ends a cancelled run that lost its turn to a Board change in the same turn as v0.3.0', async () => {
    const at = { blocks: [], position: { x: 0, y: 0 } }
    useGraph.setState({ cards: [{ id: 'group', kind: 'group', ...at }], outputs: [], runs: [], currentIdeaId: 'board-a' })
    const { runId } = useGraph.getState().beginGroupDigestRun('group', {
      text: 'Compress', model: 'model', usedCardIds: ['group'], usedConnectionIds: [], digestKey: 'key',
    })
    let freeBoard!: () => void
    boardOperationLocks.set('board-a', new Promise((resolve) => { freeBoard = resolve }))
    const canceled = useGraph.getState().cancelRun(runId)
    let changeBoard!: () => void
    const change = withPendingBoardReplacement(() => new Promise<void>((resolve) => { changeBoard = resolve }))
    boardOperationLocks.delete('board-a')
    freeBoard()
    await new Promise((resolve) => { setTimeout(resolve) })
    expect(useGraph.getState().runs[0].status).toBe('running')

    let ended = false
    void canceled.then(() => { ended = true })
    changeBoard()
    let turns = 0
    for (; !ended && turns < 50; turns += 1) await Promise.resolve()

    expect(useGraph.getState().runs[0].status).toBe('canceled')
    expect(turns).toBe(7)
    await change
  })

  it('names the reason when a key cannot be stored', async () => {
    shared.configuredPersistenceSelection = { kind: 'packaged-profile' } as never

    const failure = await useGraph.getState().setApiKey('synthetic').catch((error: unknown) => error)

    expect(failure).toMatchObject({ message: 'Installed Keychain bridge is unavailable' })
  })

  it('stops the undo window timer when a staged delete is undone', async () => {
    vi.useFakeTimers()
    useGraph.setState({
      ideas: [{ id: 'board-b', name: 'board-b', createdAt: '', updatedAt: '', lastOpenedAt: '' }],
      currentIdeaId: 'board-a',
      pendingIdeaDelete: null,
    })
    await useGraph.getState().stageIdeaDelete('board-b')
    expect(vi.getTimerCount()).toBe(1)

    useGraph.getState().undoStagedIdeaDelete()

    expect(vi.getTimerCount()).toBe(0)
    expect(useGraph.getState().pendingIdeaDelete).toBeNull()
  })
})
