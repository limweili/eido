import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProfileRendererPersistence } from '../graph/profileRendererPersistence'
import { emptyBoard } from '../graph/save'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../graph/store'
import type { Card, IdeaSummary, SavedBoard } from '../graph/types'

const AT = '2026-07-19T00:00:00.000Z'
const originalDelete = useGraph.getState().deleteIdea

function idea(id: string): IdeaSummary {
  return { id, name: id, createdAt: AT, updatedAt: AT, lastOpenedAt: AT }
}

const open = idea('open')
const first = idea('first')
const second = idea('second')

beforeEach(() => {
  resetGraphPersistenceForTests()
  useGraph.setState({ cards: [], connections: [], ideas: [open, first, second], currentIdeaId: open.id, pendingIdeaDelete: null })
})

afterEach(() => {
  useGraph.getState().undoStagedIdeaDelete()
  useGraph.setState({ deleteIdea: originalDelete })
  resetGraphPersistenceForTests()
  vi.unstubAllGlobals()
})

it('never offers an Undo that cannot work when the open Board is deleted', async () => {
  const deleted: string[] = []
  useGraph.setState({ deleteIdea: async (id) => { deleted.push(id) } })

  await useGraph.getState().stageIdeaDelete(open.id)

  expect(deleted).toEqual([open.id])
  expect(useGraph.getState().pendingIdeaDelete).toBeNull()
})

it('finishes the first Board delete when a second one starts to wait', async () => {
  const deleted: string[] = []
  useGraph.setState({ deleteIdea: async (id) => { deleted.push(id) } })

  await useGraph.getState().stageIdeaDelete(first.id)
  await useGraph.getState().stageIdeaDelete(second.id)

  expect(deleted).toEqual([first.id])
  expect(useGraph.getState().pendingIdeaDelete?.id).toBe(second.id)
})

it('takes back folder access only after the Board is really deleted, even when that fails', async () => {
  const steps: string[] = []
  const hydration = {
    idea: open, board: emptyBoard(), ideas: [open, second], userModTemplates: [], modOrigins: {},
    intentActorId: '00000000-0000-4000-8000-000000000001',
  }
  const persistence = {
    connectStateSink: () => undefined,
    schedule: () => 1,
    flush: async () => ({ generation: 1, nativeGeneration: 1, revision: 2 }),
    getCachedBoards: () => ({ [open.id]: hydration.board }),
    waitForProfileOperation: () => undefined,
    deleteIdea: async (id: string) => {
      steps.push(`deleted ${id}`)
      return hydration
    },
  } as unknown as ProfileRendererPersistence
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  vi.stubGlobal('window', { eidoWorkspaces: { forgetBoardFolders: async (id: string) => {
    steps.push(`forgot folders of ${id}`)
    throw new Error('folder list is busy')
  } } })

  await useGraph.getState().deleteIdea(first.id)

  expect(steps).toEqual([`deleted ${first.id}`, `forgot folders of ${first.id}`])
  expect(useGraph.getState().saveState).toBe('saved')
  expect(useGraph.getState().ideas.map(({ id }) => id)).toEqual([open.id, second.id])
})

it('does not count drawing a Card made by a command line tool as an edit by the person', () => {
  const made = (id: string, kind: 'user' | 'agent'): Card => ({
    id, kind: 'note', blocks: [{ id: `${id}-block`, text: id }], position: { x: 0, y: 0 },
    lastModifiedBy: { kind, client: 'synthetic', sessionId: '00000000-0000-4000-8000-000000000001' },
  } as Card)
  useGraph.setState({ cards: [made('by-tool', 'agent'), made('by-person', 'user')] })
  const [byTool] = useGraph.getState().cards

  useGraph.getState().adoptRenderedCardSizes([
    { id: 'by-tool', size: { width: 260, height: 180 } },
    { id: 'by-person', size: { width: 260, height: 180 } },
  ])

  expect(useGraph.getState().cards[0]).toBe(byTool)
  expect(useGraph.getState().cards[1]!.size).toEqual({ width: 260, height: 180 })
})

it('keeps the paid research job of a closed Board when the end of an older job arrives late', async () => {
  const saved: SavedBoard = { ...emptyBoard(), cards: [{
    id: 'ask', kind: 'askAi', blocks: [], position: { x: 0, y: 0 },
    meta: { researchJob: { id: 'new-job', submittedAt: AT } },
  }] }
  const results: (SavedBoard | null)[] = []
  const persistence = {
    connectStateSink: () => undefined,
    updateIdeaBoard: async (_id: string, change: (board: SavedBoard) => SavedBoard | null) => {
      results.push(change(structuredClone(saved)))
      return null
    },
  } as unknown as ProfileRendererPersistence
  configureGraphPersistence({ kind: 'packaged-profile', persistence })

  useGraph.getState().clearCardResearchJob('ask', 'old-job', first.id)
  await vi.waitFor(() => expect(results).toHaveLength(1))
  useGraph.getState().clearCardResearchJob('ask', 'new-job', first.id)
  await vi.waitFor(() => expect(results).toHaveLength(2))

  expect(results[0]).toBeNull()
  expect(results[1]!.cards[0]).not.toHaveProperty('meta')
})
