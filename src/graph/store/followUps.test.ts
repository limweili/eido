import { afterEach, expect, it, vi } from 'vitest'
import { resetStorageBackendForTests } from '../save'
import { useGraph } from '../store'
import type { SavedBoard } from '../types'

afterEach(() => {
  vi.unstubAllGlobals()
  resetStorageBackendForTests()
})

it('keeps a finished reply finished when a late stop reaches a Board that is no longer open', async () => {
  const now = '2026-01-01T00:00:00.000Z'
  const saved: SavedBoard = {
    version: 1,
    cards: [],
    connections: [],
    outputs: [{
      id: 'output',
      resultCardId: 'result',
      chosenVersionId: 'version',
      versions: [{
        id: 'version',
        number: 1,
        text: 'Answer',
        createdAt: now,
        fromRunId: 'run',
        followUpThread: {
          messages: [
            { id: 'question', role: 'user', text: 'More?', createdAt: now, status: 'complete' },
            { id: 'reply', role: 'assistant', text: 'All of it.', createdAt: now, status: 'complete' },
          ],
        },
      }],
    }],
    runs: [],
    updatedAt: now,
  }
  const closed = { id: 'closed', name: 'Closed', createdAt: now, updatedAt: now, lastOpenedAt: now }
  const writes: string[] = []
  resetStorageBackendForTests()
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/eido/status') return Response.json({ ok: true, dataFile: 'synthetic.json', ideaCount: 2 })
    if (url !== '/api/eido/ideas/closed/board') throw new Error(`Unexpected request ${url}`)
    if (init?.method !== 'PUT') return Response.json({ board: saved })
    writes.push(String(init.body))
    return Response.json({ idea: closed })
  }))
  useGraph.setState({
    hydrated: true,
    currentIdeaId: 'open',
    ideas: [closed],
    outputs: [],
    runs: [],
  })

  await useGraph.getState().stopFollowUpMessageDurably('version', 'reply', 'closed')

  expect(writes).toEqual([])
})
