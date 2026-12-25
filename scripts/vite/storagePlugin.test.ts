import { promises as fs } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Connect } from 'vite'
import { resetStorageBackendForTests, updateExistingIdeaBoard } from '../../src/graph/save'
import type { IdeaSummary, SavedBoard } from '../../src/graph/types'
import { eidoStoragePlugin } from './storagePlugin'

function captureStorageMiddleware(): Connect.NextHandleFunction {
  const plugin = eidoStoragePlugin()
  let middleware: Connect.NextHandleFunction | undefined
  const configureServer = typeof plugin.configureServer === 'function'
    ? plugin.configureServer
    : plugin.configureServer?.handler
  if (!configureServer) throw new Error('Storage plugin did not expose configureServer')
  configureServer.call({} as never, {
    middlewares: {
      use: (fn: Connect.NextHandleFunction) => {
        middleware = fn
      },
    },
  } as never)
  if (!middleware) throw new Error('Storage middleware was not registered')
  return middleware
}

async function callConnectMiddleware(
  handler: Connect.NextHandleFunction,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const bodyText = typeof init?.body === 'string' ? init.body : ''
  const req = Readable.from(bodyText ? [Buffer.from(bodyText, 'utf8')] : []) as unknown as IncomingMessage
  req.url = url
  req.method = init?.method ?? 'GET'
  req.headers = {}

  let statusCode = 200
  const headers: Record<string, string> = {}
  const chunks: Buffer[] = []

  await new Promise<void>((resolve, reject) => {
    const res = {
      get statusCode() {
        return statusCode
      },
      set statusCode(code: number) {
        statusCode = code
      },
      setHeader(name: string, value: string | number | readonly string[]) {
        headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value)
      },
      end(chunk?: string | Uint8Array) {
        if (chunk !== undefined) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        }
        resolve()
      },
    } as unknown as ServerResponse

    Promise.resolve(
      handler(req, res, (err?: unknown) => {
        if (err) reject(err)
        else resolve()
      }),
    ).catch(reject)
  })

  return new Response(Buffer.concat(chunks), { status: statusCode, headers })
}

describe('eidoStoragePlugin board CAS concurrency guard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetStorageBackendForTests()
  })

  it('returns HTTP 409 on stale expectedUpdatedAt and retries via updateExistingIdeaBoard so concurrent edits and background updates both survive', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'eido-disk-cas-'))
    const dataFile = path.join(tmpDir, 'ideas.json')
    const previousDataFile = process.env.EIDO_DATA_FILE
    process.env.EIDO_DATA_FILE = dataFile

    const initialBoard: SavedBoard = {
      version: 1,
      cards: [
        {
          id: 'note-1',
          kind: 'note',
          blocks: [{ id: 'b-1', text: 'Initial note' }],
          position: { x: 0, y: 0 },
        },
      ],
      connections: [],
      outputs: [],
      runs: [],
      updatedAt: '2026-06-16T00:00:00.000Z',
    }

    try {
      const handler = captureStorageMiddleware()
      const invokePlugin = (url: string, init?: RequestInit) =>
        callConnectMiddleware(handler, url, init)

      const createdRes = await invokePlugin('/api/eido/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Concurrent Idea', board: initialBoard }),
      })
      expect(createdRes.status).toBe(200)
      const created = (await createdRes.json()) as { idea: IdeaSummary; board: SavedBoard }

      let injectedConcurrentEdit = false
      let seenConflict409 = false
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        const res = await invokePlugin(url, init)

        if (
          !injectedConcurrentEdit
          && method === 'GET'
          && url === `/api/eido/ideas/${encodeURIComponent(created.idea.id)}/board`
        ) {
          injectedConcurrentEdit = true
          const snapshot = (await res.clone().json()) as { board: SavedBoard }
          const concurrentlyEdited: SavedBoard = {
            ...snapshot.board,
            cards: [
              ...snapshot.board.cards,
              {
                id: 'note-concurrent',
                kind: 'note',
                blocks: [{ id: 'nc-b', text: 'Concurrent foreground edit' }],
                position: { x: 200, y: 0 },
              },
            ],
          }
          const concurrentPut = await invokePlugin(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ board: concurrentlyEdited }),
          })
          expect(concurrentPut.status).toBe(200)
        }

        if (method === 'PUT' && res.status === 409) {
          seenConflict409 = true
        }
        return res
      }))

      resetStorageBackendForTests()
      const updatedSummary = await updateExistingIdeaBoard(created.idea.id, (current) => ({
        ...current,
        cards: [
          ...current.cards,
          {
            id: 'note-background',
            kind: 'note',
            blocks: [{ id: 'nb-b', text: 'Background job update' }],
            position: { x: 400, y: 0 },
          },
        ],
      }))

      expect(seenConflict409).toBe(true)
      expect(updatedSummary?.id).toBe(created.idea.id)

      const finalRes = await invokePlugin(
        `/api/eido/ideas/${encodeURIComponent(created.idea.id)}/board`,
        { method: 'GET' },
      )
      const finalPayload = (await finalRes.json()) as { board: SavedBoard }
      const cardIds = finalPayload.board.cards.map((c) => c.id)
      expect(cardIds).toContain('note-1')
      expect(cardIds).toContain('note-concurrent')
      expect(cardIds).toContain('note-background')
    } finally {
      if (previousDataFile === undefined) delete process.env.EIDO_DATA_FILE
      else process.env.EIDO_DATA_FILE = previousDataFile
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
