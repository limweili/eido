import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { ProfileGatewaySessionService } from '../src/persistence/profileAgentGateway'
import type { ProfileServiceResult } from '../src/persistence/profileServiceContract'
import type { AskHarnessPermission } from './aiHarnessPermissions'
import { BOARD_RUN_OPERATIONS, createBoardRunMemory, createBoardRunService, describeBoardTool } from './boardRunService'
import { createProfileMcpServer, PROFILE_MCP_LIMITS } from './profileMcpServer'

export const BOARD_TOOLS_SERVER_NAME = 'eido_board'
export const BOARD_TOOLS_SERVER_TYPE = 'http'
const KEEP_ALIVE_MS = 20_000

export type BoardTools = Readonly<{ url: string; key: string; close(): Promise<void> }>
export type OpenBoardTools = (run: Readonly<{
  ideaId: string
  client: string
  ask: AskHarnessPermission
}>) => Promise<BoardTools | undefined>

type BoardToolsRun = Readonly<{ respond(request: IncomingMessage, response: ServerResponse): Promise<void> }>

export function createBoardToolsServer({ openService, keepAliveMs = KEEP_ALIVE_MS }: Readonly<{
  openService(identity: Readonly<{ client: string; sessionId: string }>): ProfileServiceResult<ProfileGatewaySessionService>
  keepAliveMs?: number
}>) {
  const runs = new Map<string, BoardToolsRun>()
  let listening: Promise<Server> | undefined
  let closed = false

  function listen(): Promise<Server> {
    listening ??= new Promise<Server>((resolve, reject) => {
      const server = createServer((request, response) => {
        const { port } = server.address() as AddressInfo
        const key = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.authorization ?? '')?.[1]
        const run = key === undefined ? undefined : runs.get(key)
        if (!run || request.headers.origin !== undefined || request.headers.host !== `127.0.0.1:${port}`) {
          return void response.writeHead(403).end()
        }
        if (request.method !== 'POST') return void response.writeHead(405, { allow: 'POST' }).end()
        run.respond(request, response).catch(() => {
          if (!response.headersSent) response.writeHead(400)
          response.end()
        })
      })
      server.requestTimeout = 0
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve(server))
      server.unref()
    }).catch((error: unknown) => {
      listening = undefined
      throw error
    })
    return listening
  }

  const open: OpenBoardTools = async ({ ideaId, client, ask }) => {
    if (closed) return undefined
    const server = await listen()
    if (closed) return undefined
    const opened = openService(Object.freeze({ client, sessionId: `card-${randomUUID()}` }))
    if (!opened.ok) return undefined
    const base = opened.value
    const key = randomBytes(32).toString('hex')
    const memory = createBoardRunMemory()
    const ending = new AbortController()

    runs.set(key, {
      async respond(request, response) {
        const body = await readBody(request)
        const gone = new AbortController()
        const service = createBoardRunService(base, {
          ideaId,
          memory,
          ask: question => ask(question, AbortSignal.any([gone.signal, ending.signal])),
        })
        const mcp = createProfileMcpServer({
          createRequestId: randomUUID,
          operations: BOARD_RUN_OPERATIONS,
          plainToolNames: true,
          describeTool: describeBoardTool,
          openService: async () => ({ ok: true, value: service }),
        })
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
        const keepAlive = setInterval(() => {
          if (response.headersSent && !response.writableEnded) response.write(': waiting\n\n')
        }, keepAliveMs)
        const end = () => {
          clearInterval(keepAlive)
          gone.abort()
          void mcp.close()
        }
        response.once('close', end)
        ending.signal.addEventListener('abort', () => response.destroy(), { signal: gone.signal })
        await mcp.connect(transport)
        await transport.handleRequest(request, response, body)
      },
    })
    let closing: Promise<void> | undefined
    return Object.freeze({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
      key,
      close() {
        runs.delete(key)
        ending.abort()
        memory.knownText.forget()
        closing ??= base.close()
        return closing
      },
    })
  }

  return Object.freeze({
    open,
    async close() {
      closed = true
      runs.clear()
      const server = await listening?.catch(() => undefined)
      server?.close()
      server?.closeAllConnections()
    },
  })
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.byteLength
    if (size > PROFILE_MCP_LIMITS.maxInputLineBytes) throw new Error('Board tools request is too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
