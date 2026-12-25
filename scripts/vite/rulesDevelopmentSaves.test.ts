import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Connect } from 'vite'
import { eidoStoragePlugin } from './storagePlugin'
import type { SavedBoard } from '../../src/graph/types'

let directory: string
let handler: Connect.NextHandleFunction

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'eido-development-saves-'))
  vi.stubEnv('EIDO_DATA_FILE', path.join(directory, 'ideas.json'))
  const configure = eidoStoragePlugin().configureServer as (server: unknown) => void
  configure({ middlewares: { use: (next: Connect.NextHandleFunction) => { handler = next } } })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

function send<T>(method: string, route: string, body?: unknown): Promise<T> {
  const request = Object.assign(
    Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]),
    { url: `/api/eido${route}`, method, headers: {} },
  ) as unknown as IncomingMessage
  return new Promise((resolve, reject) => {
    const response = {
      statusCode: 200,
      setHeader() {},
      end(text: string) {
        if (this.statusCode === 200) resolve(JSON.parse(text) as T)
        else reject(new Error(`${this.statusCode} ${text}`))
      },
    }
    void handler(request, response as unknown as ServerResponse, reject)
  })
}

const boardWith = (text: string): SavedBoard => ({
  version: 1,
  cards: [{ id: 'note', kind: 'note', blocks: [{ id: 'block', text }], position: { x: 0, y: 0 } }],
  connections: [],
  outputs: [],
  runs: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const create = async (name: string) => (
  await send<{ idea: { id: string } }>('POST', '/ideas', { name, board: boardWith('First') })
).idea.id
const save = (id: string, text: string) => send('PUT', `/ideas/${id}/board`, { board: boardWith(text) })
const open = async (id: string) => (
  await send<{ board: SavedBoard }>('GET', `/ideas/${id}/board`)
).board

it('keeps every Board when several are saved at the same moment', async () => {
  const ids = [await create('One'), await create('Two'), await create('Three')]
  await Promise.all(ids.map((id) => save(id, `Saved ${id}`)))
  const boards = await Promise.all(ids.map(open))
  expect(boards.map((board) => board.cards[0].blocks[0].text)).toEqual(ids.map((id) => `Saved ${id}`))
})

it('gives two saves in the same millisecond different revisions, so a stale save is noticed', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-02-01T00:00:00.000Z') })
  const id = await create('One')
  await save(id, 'Second')
  const second = (await open(id)).updatedAt
  await save(id, 'Third')
  expect((await open(id)).updatedAt > second).toBe(true)
})
