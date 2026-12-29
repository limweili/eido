import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import { projectBoardAt } from '../src/graph/timeline'
import type { Card, SavedBoard } from '../src/graph/types'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import type { InstalledProfileBridge, RendererProfileProjection } from './profileBridgeContract'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'

const AT = '2026-07-19T00:00:00.000Z'
const PROFILE_ID = 'profile-removed-result'
const TAG = { id: 'tag-key', name: 'Key', color: 'yellow', createdAt: AT }

let root: string
let owner: SqliteProfileOwnerCoordinator
let generation = 0

const store = () => useGraph.getState()

function cardOf(id: string, kind: Card['kind'], x: number): Card {
  return { id, kind, position: { x, y: 0 }, blocks: [{ id: `${id}-block`, text: `Synthetic ${id}` }] }
}

function boardOf(name: string): SavedBoard {
  return {
    version: 1,
    cards: [cardOf(`${name}-ask`, 'askAi', 0), cardOf(`${name}-note`, 'note', 900)],
    connections: [],
    outputs: [],
    runs: [],
    highlightTags: [{ ...TAG, id: `${name}-${TAG.id}` }],
    intentLog: [],
    updatedAt: AT,
  }
}

function emptyProfile(): ProfileSnapshot {
  const names = ['first', 'second']
  return {
    profileId: PROFILE_ID,
    revision: 1,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: 'first',
    ideas: names.map((name) => ({ id: name, name, createdAt: AT, updatedAt: AT, lastOpenedAt: AT })),
    boards: Object.fromEntries(names.map((name) => [name, boardOf(name)])),
    modTemplates: [],
    modInstances: [],
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  } as ProfileSnapshot
}

async function savedProfile(): Promise<ProfileSnapshot> {
  const snapshot = await owner.snapshot()
  if (!snapshot.ok) throw new Error(snapshot.message)
  return snapshot.value
}

const savedBoard = async (name: string) => (await savedProfile()).boards[name]!

function bridgeTo(profileOwner: SqliteProfileOwnerCoordinator): InstalledProfileBridge {
  let revision = 1
  return {
    hydrate: async () => {
      const snapshot = await savedProfile()
      revision = snapshot.revision
      return {
        ok: true,
        value: { intentActorId: 'actor-owner', snapshot, acknowledgement: { epoch: `epoch-${revision}`, revision } },
      }
    },
    ackHydration: async (epoch: string, acknowledged: number) => (
      { ok: true, value: { acknowledged: true, epoch, revision: acknowledged } }
    ),
    commitGuiProjection: async (projection: RendererProfileProjection) => {
      generation += 1
      const committed = await profileOwner.commitGuiProjection({
        generation,
        expectedRevision: revision,
        clientTxnId: `txn-${generation}`,
        idempotencyKey: `key-${generation}`,
        committedAt: new Date().toISOString(),
        context: { trustedActorId: 'actor-owner', ordinaryNewIdeas: [] },
        projection: { ...structuredClone(projection), profileId: PROFILE_ID, profileSettings: [] },
      })
      if (!committed.ok) return committed
      revision = committed.value.revision
      return { ok: true, value: { generation, revision, durable: true, dirty: false } }
    },
    flush: async () => ({ ok: true, value: { generation, revision } }),
  } as unknown as InstalledProfileBridge
}

let persistence: ReturnType<typeof createProfileRendererPersistence>

async function openProfile() {
  resetGraphPersistenceForTests()
  persistence = createProfileRendererPersistence(bridgeTo(owner))
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()
  expect(store().profileStartupState).toBe('ready')
}

beforeEach(async () => {
  resetGraphPersistenceForTests()
  root = mkdtempSync(path.join(tmpdir(), 'eido-removed-result-'))
  const acquired = acquireSqliteProfileOwner({
    databasePath: path.join(root, 'profile.sqlite'),
    seed: emptyProfile(),
    automaticRecoveryPoints: false,
  })
  if (!acquired.ok) throw new Error(acquired.message)
  owner = acquired.value
  await openProfile()
})

afterEach(async () => {
  resetGraphPersistenceForTests()
  await owner.close()
  rmSync(root, { recursive: true, force: true })
})

const beginRun = () => store().beginRun('first-ask', {
  text: 'Synthetic instruction',
  model: 'synthetic-model',
  usedCardIds: ['first-ask'],
  usedConnectionIds: [],
  modIds: [],
  appliedMods: [],
})

async function highlightStreamedResult() {
  const run = beginRun()
  expect(run.createdResultCard).toBe(true)
  store().appendVersionText(run.versionId, 'Streamed answer', 'first')
  const removed = store().addHighlight({ cardId: run.resultCardId, text: 'Streamed', occurrence: 0 })!
  const kept = store().addHighlight({ cardId: 'first-ask', text: 'Synthetic', occurrence: 0 })!
  await persistence.flush()
  const board = await savedBoard('first')
  expect(board.highlights?.map(({ id }) => id)).toEqual([removed, kept])
  return { ...run, removed, kept }
}

const failAndRemoveResult = (runId: string) => (
  store().failRun(runId, 'plan-changed', 'first', { cleanupEmptyResult: true })
)

async function expectLaterSaveToReachDisk(noteId: string) {
  store().setCardHeaderColor(noteId, '#aabbcc')
  await persistence.flush()
  const note = (await savedBoard(store().currentIdeaId!)).cards.find(({ id }) => id === noteId)
  expect(note?.headerColor).toBe('#aabbcc')
  expect(store().saveState).toBe('saved')
}

function expectResultGone(board: SavedBoard, run: { resultCardId: string; outputId: string; kept: string }) {
  expect(board.cards.map(({ id }) => id)).toEqual(['first-ask', 'first-note'])
  expect(board.outputs).toEqual([])
  expect(board.connections).toEqual([])
  expect(board.highlights?.map(({ id }) => id)).toEqual([run.kept])
}

describe('a failed Run that removes its highlighted Result Card', () => {
  it('saves a closed Board and every later edit', async () => {
    const run = await highlightStreamedResult()
    await store().loadIdea('second')

    await failAndRemoveResult(run.runId)

    const board = await savedBoard('first')
    expectResultGone(board, run)
    expect(board.runs.find(({ id }) => id === run.runId)?.status).toBe('failed')
    await expectLaterSaveToReachDisk('second-note')

    await store().loadIdea('first')
    expect(store().highlights.map(({ id }) => id)).toEqual([run.kept])
    await expectLaterSaveToReachDisk('first-note')
  })

  it('saves a closed Board that has no Highlights', async () => {
    const run = beginRun()
    await persistence.flush()
    await store().loadIdea('second')
    await persistence.flush()
    expect(await savedBoard('first')).not.toHaveProperty('highlights')
    await openProfile()
    expect(store().currentIdeaId).toBe('second')

    await failAndRemoveResult(run.runId)

    const board = await savedBoard('first')
    expect(board.cards.map(({ id }) => id)).toEqual(['first-ask', 'first-note'])
    expect(board.highlights ?? []).toEqual([])
    await expectLaterSaveToReachDisk('second-note')
  })

  it('saves the open Board and every later edit', async () => {
    const run = await highlightStreamedResult()

    await failAndRemoveResult(run.runId)
    await persistence.flush()

    expectResultGone(await savedBoard('first'), run)
    await expectLaterSaveToReachDisk('first-note')
  })

  it('brings the Highlight back with the Card on undo and removes both again on redo', async () => {
    const run = await highlightStreamedResult()
    await failAndRemoveResult(run.runId)

    store().undo()
    await persistence.flush()
    const undone = await savedBoard('first')
    expect(undone.cards.map(({ id }) => id)).toContain(run.resultCardId)
    expect(undone.outputs.map(({ id }) => id)).toEqual([run.outputId])
    expect(undone.highlights?.map(({ id }) => id)).toEqual([run.removed, run.kept])

    store().redo()
    await persistence.flush()
    expectResultGone(await savedBoard('first'), run)
  })

  it('removes a Highlight added between undo and redo', async () => {
    const run = beginRun()
    store().appendVersionText(run.versionId, 'Streamed answer', 'first')
    await failAndRemoveResult(run.runId)
    store().undo()
    store().addHighlight({ cardId: run.resultCardId, text: 'Streamed', occurrence: 0 })

    store().redo()
    await persistence.flush()

    expect((await savedBoard('first')).highlights ?? []).toEqual([])
    await expectLaterSaveToReachDisk('first-note')
  })

  it.each(['closed', 'open'])('leaves Playback of the %s Board without the Result Card, as deleteCard does', async (place) => {
    const run = await highlightStreamedResult()
    if (place === 'closed') await store().loadIdea('second')
    await failAndRemoveResult(run.runId)
    await persistence.flush()

    const board = await savedBoard('first')
    const deleted = board.intentLog?.find((event) => event.type === 'card.deleted')
    expect(deleted).toMatchObject({
      cardId: run.resultCardId,
      data: { card: { id: run.resultCardId }, connections: [{ to: { cardId: run.resultCardId } }], outputs: [{ id: run.outputId }] },
    })
    const playback = projectBoardAt(board, Date.now() + 60_000)
    const present = playback.cards.filter(({ id }) => !playback.ghostCardIds.has(id))
    expect(present.map(({ id }) => id)).toEqual(['first-ask', 'first-note'])
  })
})

const highlightNote = (text = 'Synthetic') => (
  store().addHighlight({ cardId: 'first-note', text, occurrence: 0 })!
)

const highlightIds = async () => (await savedBoard('first')).highlights?.map(({ id }) => id) ?? []

describe('Highlights when a Card comes back or goes away on undo and redo', () => {
  const removals = [
    ['a failed Run whose Result Card had no Highlight', async () => {
      const run = beginRun()
      store().appendVersionText(run.versionId, 'Streamed answer', 'first')
      const note = highlightNote()
      await failAndRemoveResult(run.runId)
      return { note, cardId: run.resultCardId, returning: [] as string[] }
    }],
    ['a failed Run whose Result Card had a Highlight', async () => {
      const run = beginRun()
      store().appendVersionText(run.versionId, 'Streamed answer', 'first')
      const removed = store().addHighlight({ cardId: run.resultCardId, text: 'Streamed', occurrence: 0 })!
      const note = highlightNote()
      await failAndRemoveResult(run.runId)
      return { note, cardId: run.resultCardId, returning: [removed] }
    }],
    ['a deleted Card that had a Highlight', async () => {
      const removed = store().addHighlight({ cardId: 'first-ask', text: 'Synthetic', occurrence: 0 })!
      const note = highlightNote()
      store().deleteCard('first-ask')
      return { note, cardId: 'first-ask', returning: [removed] }
    }],
  ] as const

  it.each(removals)('keeps saving after a Tag is deleted and %s is undone', async (_name, remove) => {
    const { cardId } = await remove()
    store().deleteHighlightTag('first-tag-key')

    store().undo()
    await persistence.flush()

    expect((await savedBoard('first')).cards.map(({ id }) => id)).toContain(cardId)
    expect(await highlightIds()).toEqual([])
    await expectLaterSaveToReachDisk('first-note')
  })

  it.each(removals)('keeps later Highlight changes on other Cards when %s is undone and redone', async (_name, remove) => {
    const { note, returning } = await remove()
    const added = highlightNote('first-note')
    store().removeHighlight(note)

    store().undo()
    await persistence.flush()
    expect(await highlightIds()).toEqual([...returning, added])

    const addedAfterUndo = highlightNote('note')
    store().redo()
    await persistence.flush()
    expect(await highlightIds()).toEqual([added, addedAfterUndo])
    await expectLaterSaveToReachDisk('first-note')
  })

  it('keeps the current Tag of a Highlight on another Card', async () => {
    const run = beginRun()
    store().appendVersionText(run.versionId, 'Streamed answer', 'first')
    store().addHighlight({ cardId: run.resultCardId, text: 'Streamed', occurrence: 0 })
    const note = highlightNote()
    await failAndRemoveResult(run.runId)
    const tagId = store().createHighlightTag('Later')
    expect(highlightNote()).toBe(note)

    store().undo()
    await persistence.flush()

    expect((await savedBoard('first')).highlights?.find(({ id }) => id === note)?.tagId).toBe(tagId)
  })

  it('removes the Highlight on a new Result Card when the start of the Run is undone', async () => {
    const run = beginRun()
    store().addHighlight({ cardId: run.resultCardId, text: 'Streamed', occurrence: 0 })
    const note = highlightNote()

    store().undo()
    await persistence.flush()

    expect(await highlightIds()).toEqual([note])
    await expectLaterSaveToReachDisk('first-note')
  })

  const creations = [
    ['a new Note', 1, async () => {
      const cardId = store().addCard('note', { x: 0, y: 900 })
      store().setCardText(cardId, 'Streamed text')
      return cardId
    }],
    ['a finished answer', 1, async () => {
      const run = beginRun()
      store().appendVersionText(run.versionId, 'Streamed answer', 'first')
      await store().finishRun(run.runId, 'first')
      return run.resultCardId
    }],
  ] as const

  const times = (count: number, replay: () => void) => {
    for (let step = 0; step < count; step += 1) replay()
  }

  it.each(creations)('brings the Highlight on %s back after Undo and Redo of its %i recorded steps', async (_name, steps, create) => {
    const before = highlightNote()
    const cardId = await create()
    const highlight = store().addHighlight({ cardId, text: 'Streamed', occurrence: 0 })!
    const after = highlightNote('note')

    for (let round = 0; round < 2; round += 1) {
      times(steps, store().undo)
      await persistence.flush()
      expect((await savedBoard('first')).cards.map(({ id }) => id)).not.toContain(cardId)
      expect(await highlightIds()).toEqual([before, after])

      times(steps, store().redo)
      await persistence.flush()
      expect((await savedBoard('first')).cards.map(({ id }) => id)).toContain(cardId)
      expect(await highlightIds()).toEqual([before, highlight, after])
    }
    await expectLaterSaveToReachDisk('first-note')
  })

  it.each(creations)('leaves out a Highlight on %s that was removed between two rounds of Undo and Redo of its %i recorded steps', async (_name, steps, create) => {
    const cardId = await create()
    const highlight = store().addHighlight({ cardId, text: 'Streamed', occurrence: 0 })!
    times(steps, store().undo)
    times(steps, store().redo)
    store().removeHighlight(highlight)

    times(steps, store().undo)
    times(steps, store().redo)
    await persistence.flush()

    expect((await savedBoard('first')).cards.map(({ id }) => id)).toContain(cardId)
    expect(await highlightIds()).toEqual([])
  })

  it.each(creations)('keeps saving when the Tag of a Highlight on %s is deleted before Redo of its %i recorded steps', async (_name, steps, create) => {
    const cardId = await create()
    store().addHighlight({ cardId, text: 'Streamed', occurrence: 0 })
    times(steps, store().undo)
    store().deleteHighlightTag('first-tag-key')

    times(steps, store().redo)
    await persistence.flush()

    expect((await savedBoard('first')).cards.map(({ id }) => id)).toContain(cardId)
    expect(await highlightIds()).toEqual([])
    await expectLaterSaveToReachDisk('first-note')
  })

  it('leaves the Highlight list untouched when undo removes no Highlight', () => {
    highlightNote()
    const highlights = store().highlights
    store().addCard('note', { x: 2000, y: 0 })

    store().undo()

    expect(store().highlights).toBe(highlights)
  })
})
