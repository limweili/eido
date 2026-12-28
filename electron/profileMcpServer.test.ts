import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { describe, expect, it, vi } from 'vitest'
import { createInstalledProfileAgentCapabilities } from '../src/persistence/profileAgentCommandInstallation'
import {
  createProfileGatewaySession,
  createProfileGatewayFailureResponse,
  executeProfileGatewayRequest,
  INSTALLED_PROFILE_AGENT_CAPABILITY_DISCOVERY,
  type ProfileGatewayRequest,
  type ProfileGatewaySession,
  type ProfileGatewaySessionService,
} from '../src/persistence/profileAgentGateway'
import { PROFILE_CONTRACT_VERSIONS, profileServiceFailure } from '../src/persistence/profileServiceContract'
import { classifyProfileLiveGatewayServed } from './profileLiveGatewayTransport'
import { createProfileMcpLiveBridge } from './profileMcpLiveBridge'
import {
  createProfileMcpServer,
  invokeProfileMcpOperation,
  PROFILE_MCP_LIMITS,
} from './profileMcpServer'

describe('installed Profile MCP server', () => {
  it('offers Antigravity names without dots, because it hides every other tool', async () => {
    const service = createUnusedService()
    const server = createProfileMcpServer({
      createRequestId: () => 'mcp-request-antigravity',
      openService: async () => ({ ok: true as const, value: service }),
    })
    const client = new Client({ name: 'antigravity-client', version: 'v1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      const names = (await client.listTools()).tools.map(({ name }) => name)
      expect(names).toContain('profile_status')
      expect(names.every(name => /^[a-zA-Z0-9_-]+$/.test(name))).toBe(true)
      const answer = async (name: string) => (await client.callTool({ name, arguments: {} })).structuredContent
      expect(await answer('agent_capabilities')).toMatchObject({ ok: true })
      expect(await answer('agent.capabilities')).toMatchObject({ ok: true })
    } finally {
      await client.close()
      await server.close()
    }
  })

  it('initializes with tools only and discovers the exact static Gateway operations', async () => {
    const openService = vi.fn(async () => ({
      ok: true as const,
      value: createUnusedService(),
    }))
    const gateway = createProfileGatewaySession({ openService })
    const server = createProfileMcpServer({
      gateway,
      createRequestId: () => 'mcp-request-unused',
    })
    const client = new Client({ name: 'eido-profile-mcp-test', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    await server.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      expect(client.getServerCapabilities()).toEqual({ tools: {} })
      const listed = await client.listTools()
      const names = listed.tools.map((tool) => tool.name)
      expect(names).toEqual([
        'profile.status',
        'profile.capabilities',
        'idea.list',
        'graph.query',
        'record.get',
        'mod-template.list',
        'command.batch',
        'agent.capabilities',
        'graph.neighbors',
        'graph.bounds',
        'changes.list',
        'result.inspect',
      ])
      for (const tool of listed.tools) {
        const descriptor = gateway.describe().operations.find(({ name }) => name === tool.name)!
        expect(tool.inputSchema).toEqual(descriptor.schema.input)
        expect(tool.description).toMatch(/^[^\u2014]{1,80}$/)
        expect(tool.outputSchema).toBeUndefined()
        expect(tool.annotations).toEqual({
          readOnlyHint: !descriptor.mutating,
          destructiveHint: descriptor.mutating,
          idempotentHint: true,
          openWorldHint: false,
        })
      }
      for (const name of ['run.submit', 'run.status', 'run.read']) {
        expect(names).not.toContain(name)
        await expect(client.callTool({ name, arguments: {} }))
          .rejects.toMatchObject({ code: ErrorCode.InvalidParams })
      }
      expect(openService).not.toHaveBeenCalled()
    } finally {
      await client.close()
      await server.close()
      await gateway.close()
    }
  })

  it('maps Gateway outcomes to bounded text plus structured content with trusted correlation', async () => {
    const status = {
      profileId: 'profile-mcp',
      revision: 4,
      versions: PROFILE_CONTRACT_VERSIONS,
      state: 'ready' as const,
      owner: { mode: 'mutable' as const, route: 'exclusive-headless-owner' as const },
      dirty: 'clean' as const,
      compatibility: {
        read: 'supported' as const,
        write: 'supported' as const,
        source: 'friends-alpha' as const,
      },
    } as const
    const close = vi.fn(async () => undefined)
    const openService = vi.fn(async () => ({
      ok: true as const,
      value: Object.freeze({
        ...createUnusedService(),
        status: vi.fn(async () => ({ ok: true as const, value: status })),
        close,
      }),
    }))
    const gateway = createProfileGatewaySession({ openService })
    const createRequestId = vi.fn()
      .mockReturnValueOnce('mcp-generated-1')
      .mockReturnValueOnce('mcp-generated-2')
    const server = createProfileMcpServer({ gateway, createRequestId })
    const client = new Client({ name: 'eido-profile-mcp-test', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    await server.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      const inspected = await client.callTool({ name: 'profile.status', arguments: {} })
      const expected = {
        version: 1,
        requestId: 'mcp-generated-1',
        ok: true,
        result: status,
      }
      expect(inspected).toEqual({
        content: [{ type: 'text', text: JSON.stringify(expected) }],
        structuredContent: expected,
      })

      const denied = await client.callTool({
        name: 'profile.status',
        arguments: { requestId: 'caller-cannot-spoof' },
      })
      expect(denied).toMatchObject({
        isError: true,
        structuredContent: {
          version: 1,
          requestId: 'mcp-generated-2',
          ok: false,
          error: { code: 'invalid' },
        },
      })
      expect(createRequestId).toHaveBeenCalledTimes(2)

      await expect(client.callTool({ name: 'board.snapshot', arguments: {} }))
        .rejects.toBeInstanceOf(McpError)
      expect(createRequestId).toHaveBeenCalledTimes(2)

      await expect(client.request({
        method: 'tools/call',
        params: { name: 17 },
      } as never, CallToolResultSchema)).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
      })
    } finally {
      await client.close()
      await gateway.close()
      await server.close()
    }
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('does not acquire Profile authority when cancellation wins before Gateway admission', async () => {
    const openService = vi.fn(async () => ({
      ok: true as const,
      value: createUnusedService(),
    }))
    const gateway = createProfileGatewaySession({ openService })
    const cancellation = new AbortController()
    cancellation.abort()

    await expect(invokeProfileMcpOperation({
      gateway,
      createRequestId: () => 'mcp-cancelled-before-admission',
      name: 'profile.status',
      params: {},
      signal: cancellation.signal,
    })).rejects.toMatchObject({ code: ErrorCode.ConnectionClosed })
    expect(openService).not.toHaveBeenCalled()
    await gateway.close()
  })

  it('replaces an oversized Gateway response instead of truncating protocol content', async () => {
    const described = createProfileGatewaySession({
      openService: async () => ({ ok: true, value: createUnusedService() }),
    }).describe()
    const invoke: ProfileGatewaySession['invoke'] = vi.fn(async (candidate) => ({
      version: 1,
      requestId: (candidate as { requestId: string }).requestId,
      ok: true,
      result: {
        profileId: 'x'.repeat(PROFILE_MCP_LIMITS.maxGatewayResponseBytes),
        revision: 4,
        versions: PROFILE_CONTRACT_VERSIONS,
        state: 'ready',
        owner: { mode: 'mutable', route: 'exclusive-headless-owner' },
        dirty: 'clean',
        compatibility: {
          read: 'supported',
          write: 'supported',
          source: 'friends-alpha',
        },
      },
    } as const))
    const gateway: ProfileGatewaySession = Object.freeze({
      describe: () => described,
      describeAgentCli: () => described,
      invoke,
      close: vi.fn(async () => undefined),
    })

    const result = await invokeProfileMcpOperation({
      gateway,
      createRequestId: () => 'mcp-oversized-result',
      name: 'profile.status',
      params: {},
      signal: new AbortController().signal,
    })

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        requestId: 'mcp-oversized-result',
        ok: false,
        error: { code: 'internal' },
      },
    })
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8'))
      .toBeLessThanOrEqual(PROFILE_MCP_LIMITS.maxToolResultBytes)
  })
})

function createUnusedService(): ProfileGatewaySessionService {
  const unused = () => Promise.reject(new Error('Static discovery opened Profile authority'))
  return Object.freeze({
    status: unused,
    capabilities: unused,
    query: unused,
    applyAgentCommandBatch: unused,
    close: vi.fn(async () => undefined),
  })
}

const head = { profileId: 'synthetic', revision: 4 }
const status = {
  ...head,
  versions: PROFILE_CONTRACT_VERSIONS,
  state: 'ready',
  owner: { mode: 'mutable', route: 'exclusive-headless-owner' },
  dirty: 'clean',
  compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
} as const
const capabilities = createInstalledProfileAgentCapabilities('sqlite')
const item = {
  recordId: 'card-1', kind: 'card', ownerId: 'idea-1', parentId: null,
  ordinal: 0, recordVersion: 1, payload: { text: 'Thought' },
} as const
const page = { ...head, items: [item], truncated: false }
const empty = { ...head, items: [], truncated: false }
const ideaId = 'idea-1'
const card = { cardId: 'card-1', deepLink: 'eido://app/?idea=idea-1&card=card-1' }
const neighbors = { ...empty, ideaId, card }
const bounds = {
  ...head,
  ideaId,
  cards: [{ ...card, kind: 'note', position: { x: 1, y: 2 }, size: { width: 3, height: 4 } }],
  bounds: { x: 1, y: 2, width: 3, height: 4 },
} as const
const changes = { ...empty, since: 2 }
const inspection = { ...empty, ideaId, resultCardId: 'result-1' }
const batch = {
  version: 1, schemaVersion: 1, expectedRevision: 4, idempotencyKey: 'mcp-create', dryRun: true,
  commands: [{ version: 1, id: 'create', name: 'idea.create', payload: { name: 'Draft' } }],
}
const receipt = {
  kind: 'agent-command-batch', version: 5, previousRevision: 4, revision: 4, proposedRevision: 5,
  commitId: null, dryRun: true, replayed: false, intentEventIds: [], profileAgentEventIds: [],
  effects: { inserted: 2, updated: 0, deleted: 0, intentEvents: 0, profileAgentEvents: 1 },
  commandResults: [{
    commandId: 'create', name: 'idea.create', ideaId: 'draft', boardId: 'board:draft', ideaName: 'Draft',
  }],
} as const

function syntheticService(): ProfileGatewaySessionService {
  return {
    status: async () => ({ ok: true, value: status }),
    capabilities: async () => ({ ok: true, value: capabilities }),
    query: async (query) => ({
      ok: true, value: query.recordIds?.includes(item.recordId) || query.creator === 'agent' ? page : empty,
    }),
    changes: async () => ({ ok: true, value: changes }),
    agentCardNeighbors: async () => ({ ok: true, value: neighbors }),
    agentCardSetBounds: async () => ({ ok: true, value: bounds }),
    inspectResult: async () => ({ ok: true, value: inspection }),
    applyAgentCommandBatch: async () => ({ ok: true, value: receipt }),
    close: vi.fn(async () => undefined),
  }
}

const tools = [
  ['profile.status', {}, { requestId: 'spoof' }, status],
  ['profile.capabilities', {}, { transport: 'cli' }, capabilities],
  ['idea.list', { limit: 1 }, { limit: 0 }, empty],
  ['graph.query', { creator: 'agent' }, {}, page],
  ['record.get', { recordId: item.recordId }, { recordId: '' }, page],
  ['mod-template.list', { projection: ['title'] }, { byteLimit: 1 }, empty],
  ['command.batch', batch, { ...batch, expectedRevision: -1 }, receipt],
  ['agent.capabilities', {}, { path: 'forbidden' }, INSTALLED_PROFILE_AGENT_CAPABILITY_DISCOVERY],
  ['graph.neighbors', { ideaId, card: card.deepLink }, { ideaId, card: 'card-1', limit: 0 }, neighbors],
  ['graph.bounds', { ideaId, cards: [card.cardId, card.deepLink] }, { ideaId, cards: [] }, bounds],
  ['changes.list', { since: 2 }, { since: -1 }, changes],
  ['result.inspect', { ideaId, resultCardId: 'result-1' }, { ideaId }, inspection],
] as const

describe.each(['session', 'openService', 'live'] as const)('MCP through %s', (route) => {
  it.each(tools)('maps success and rejects invalid arguments for %s', async (name, params, invalid, result) => {
    const service = syntheticService()
    const openService = vi.fn(async () => ({ ok: true as const, value: service }))
    const session = createProfileGatewaySession({ openService })
    const invoke = vi.fn(async (request: ProfileGatewayRequest) => (
      classifyProfileLiveGatewayServed(await executeProfileGatewayRequest(service, request))
    ))
    const gateway = createProfileMcpLiveBridge({
      identity: { client: 'eido-mcp', sessionId: 'session-1' }, liveClient: { invoke }, openService,
    })
    let id = 0
    const server = createProfileMcpServer({
      createRequestId: () => `request-${++id}`,
      ...(route === 'live' ? { gateway } : route === 'session' ? { session } : { openService }),
    })
    const client = new Client({ name: 'eido-test', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      const response = { version: 1, requestId: 'request-1', ok: true, result }
      const success = await client.callTool({ name, arguments: params })
      expect(success.structuredContent).toEqual(response)
      expect(success.content).toEqual([{ type: 'text', text: JSON.stringify(response) }])
      expect(success.isError).toBeUndefined()

      const denied = await client.callTool({ name, arguments: invalid })
      const error = createProfileGatewayFailureResponse('request-2', profileServiceFailure('invalid'))
      expect(denied).toEqual({
        isError: true,
        structuredContent: error,
        content: [{ type: 'text', text: JSON.stringify(error) }],
      })
      if (route === 'live') {
        expect(invoke).toHaveBeenCalledTimes(2)
        expect(invoke.mock.calls[0]?.[0]).toEqual({
          version: 1, requestId: 'request-1', operation: name, params,
        })
      }
      expect(openService).toHaveBeenCalledTimes(route === 'live' || name === 'agent.capabilities' ? 0 : 1)
    } finally {
      await client.close()
      await server.close()
      await session.close()
      await gateway.close()
    }
    expect(service.close).toHaveBeenCalledTimes(openService.mock.calls.length)
  })
})
