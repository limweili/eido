import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createProfileGatewayFailureResponse,
  type ProfileGatewayRequest,
  type ProfileGatewaySessionOptions,
  type ProfileGatewaySessionService,
} from '../src/persistence/profileAgentGateway'
import { PROFILE_CONTRACT_VERSIONS, profileServiceFailure } from '../src/persistence/profileServiceContract'
import { resolveProfileInstallation } from './profileInstallation'
import { createProfileLiveGatewayClient } from './profileLiveGatewayClient'
import { startProfileLiveGatewayServer } from './profileLiveGatewayServer'
import {
  classifyProfileLiveGatewayAbsent,
  classifyProfileLiveGatewayServed,
  classifyProfileLiveGatewayUnavailable,
} from './profileLiveGatewayTransport'
import { createProfileMcpLiveBridge } from './profileMcpLiveBridge'
import { createProductionProfileSeed } from './profileUtilityHost'
import { acquireSqliteProfileOwner } from './sqliteProfileOwnerCoordinator'

const identity = { client: 'eido-mcp', sessionId: 'session-1' }
const request: ProfileGatewayRequest = {
  version: 1, requestId: 'request-1', operation: 'profile.status', params: {},
}
const absent = classifyProfileLiveGatewayAbsent('locator-not-found')

function status(route: 'active-owner' | 'exclusive-headless-owner') {
  return {
    profileId: 'synthetic',
    revision: 4,
    versions: PROFILE_CONTRACT_VERSIONS,
    state: 'ready',
    owner: { mode: 'mutable', route },
    dirty: 'clean',
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  } as const
}

function localService() {
  return {
    status: vi.fn(async () => ({ ok: true as const, value: status('exclusive-headless-owner') })),
    capabilities: vi.fn(),
    query: vi.fn(),
    close: vi.fn<ProfileGatewaySessionService['close']>(async () => undefined),
  } satisfies ProfileGatewaySessionService
}

describe('MCP live gateway routing', () => {
  it('sends the original envelope and trusted identity to the live client only', async () => {
    const response = { version: 1, requestId: request.requestId, ok: true, result: status('active-owner') } as const
    const invoke = vi.fn(async () => classifyProfileLiveGatewayServed(response))
    const openService = vi.fn()
    const gateway = createProfileMcpLiveBridge({ liveClient: { invoke }, identity, openService })
    await expect(gateway.invoke(request)).resolves.toBe(response)
    expect(invoke).toHaveBeenCalledExactlyOnceWith(request, identity)
    expect(openService).not.toHaveBeenCalled()
    await gateway.close()
  })

  it.each(['not-found', 'invalid', 'conflict', 'capability-denied', 'busy', 'internal'] as const)(
    'returns live %s without a second attempt',
    async (code) => {
      const response = createProfileGatewayFailureResponse(
        request.requestId, profileServiceFailure(code, { currentRevision: 4 }),
      )
      const invokeHeadless = vi.fn()
      const gateway = createProfileMcpLiveBridge({
        liveClient: { invoke: async () => classifyProfileLiveGatewayServed(response) },
        identity,
        invokeHeadless,
      })
      await expect(gateway.invoke(request)).resolves.toBe(response)
      expect(invokeHeadless).not.toHaveBeenCalled()
      await gateway.close()
    },
  )

  it.each([
    classifyProfileLiveGatewayUnavailable('token-rejected', 'none'),
    classifyProfileLiveGatewayUnavailable('locator-rejected', 'none'),
    classifyProfileLiveGatewayUnavailable('peer-rejected', 'none'),
    classifyProfileLiveGatewayUnavailable('protocol-failure', 'admitted'),
    classifyProfileLiveGatewayUnavailable('disconnected', 'unknown'),
    classifyProfileLiveGatewayUnavailable('transport-failure', 'none'),
    undefined,
  ])('never retries a write on rejection or uncertain delivery (%j)', async (outcome) => {
    const invokeHeadless = vi.fn()
    const gateway = createProfileMcpLiveBridge({
      liveClient: {
        async invoke() {
          if (!outcome) throw new Error('transport details')
          return outcome
        },
      },
      identity,
      invokeHeadless,
    })
    await expect(gateway.invoke({ ...request, operation: 'command.batch' })).resolves.toEqual(
      createProfileGatewayFailureResponse(request.requestId, profileServiceFailure('internal')),
    )
    expect(invokeHeadless).not.toHaveBeenCalled()
    await gateway.close()
  })

  it.each(['locator-not-found', 'endpoint-not-found'] as const)(
    'invokes the configured headless handler on %s',
    async (reason) => {
      const response = createProfileGatewayFailureResponse(request.requestId, profileServiceFailure('not-found'))
      const invokeHeadless = vi.fn(async () => response)
      const gateway = createProfileMcpLiveBridge({
        liveClient: { invoke: async () => classifyProfileLiveGatewayAbsent(reason) },
        identity,
        invokeHeadless,
      })
      await expect(gateway.invoke(request)).resolves.toBe(response)
      expect(invokeHeadless).toHaveBeenCalledExactlyOnceWith(request, identity)
      await gateway.close()
    },
  )

  it('releases idle authority and rechecks the app after each startup and shutdown', async () => {
    const service = localService()
    const openService = vi.fn(async () => ({ ok: true as const, value: service }))
    const invoke = vi.fn()
      .mockResolvedValueOnce(absent)
      .mockResolvedValueOnce(classifyProfileLiveGatewayServed({
        version: 1, requestId: 'request-2', ok: true, result: status('active-owner'),
      }))
      .mockResolvedValueOnce(absent)
    const gateway = createProfileMcpLiveBridge({ liveClient: { invoke }, identity, openService })
    const local = { ok: true, result: status('exclusive-headless-owner') }
    await expect(gateway.invoke(request)).resolves.toMatchObject(local)
    expect(service.close).toHaveBeenCalledTimes(1)
    await expect(gateway.invoke({ ...request, requestId: 'request-2' })).resolves.toMatchObject({
      result: status('active-owner'),
    })
    expect(openService).toHaveBeenCalledTimes(1)
    await expect(gateway.invoke({ ...request, requestId: 'request-3' })).resolves.toMatchObject(local)
    await gateway.close()
    expect(service.close).toHaveBeenCalledTimes(2)
    expect(invoke).toHaveBeenCalledTimes(3)
  })

  it('drains the queue in order, joins close and refuses new work', async () => {
    const service = localService()
    let release!: () => void
    const closing = new Promise<void>((resolve) => { release = resolve })
    service.close.mockImplementationOnce(() => closing)
    const openService = vi.fn(async () => ({ ok: true as const, value: service }))
    const invoke = vi.fn(async () => absent)
    const gateway = createProfileMcpLiveBridge({ liveClient: { invoke }, identity, openService })
    const first = gateway.invoke(request)
    const second = gateway.invoke({ ...request, requestId: 'request-2' })
    const closed = gateway.close()
    expect(gateway.close()).toBe(closed)
    await vi.waitFor(() => expect(service.close).toHaveBeenCalledTimes(1))
    expect(invoke).toHaveBeenCalledTimes(1)
    await expect(gateway.invoke(request)).resolves.toMatchObject({ ok: false, error: { code: 'busy' } })
    release()
    await closed
    await expect(first).resolves.toMatchObject({ ok: true })
    await expect(second).resolves.toMatchObject({ ok: true, requestId: 'request-2' })
    expect(service.close).toHaveBeenCalledTimes(2)
    expect(openService).toHaveBeenCalledTimes(2)
  })

  it('keeps a known result when the Profile does not close cleanly and serves the next call', async () => {
    const service = localService()
    service.close.mockRejectedValueOnce(new Error('private close failure'))
    const openService = vi.fn(async () => ({ ok: true as const, value: service }))
    const gateway = createProfileMcpLiveBridge({
      liveClient: { invoke: async () => absent }, identity, openService,
    })
    await expect(gateway.invoke(request)).resolves.toMatchObject({
      ok: true, requestId: request.requestId, result: status('exclusive-headless-owner'),
    })
    await expect(gateway.invoke({ ...request, requestId: 'request-2' })).resolves.toMatchObject({
      ok: true, requestId: 'request-2',
    })
    expect(service.close).toHaveBeenCalledTimes(2)
    await gateway.close()
  })

  it('does not retain busy, failed or malformed requests across calls', async () => {
    const service = localService()
    service.status.mockRejectedValueOnce(new Error('private service failure'))
    const openService = vi.fn<ProfileGatewaySessionOptions['openService']>(async () => ({ ok: true, value: service }))
      .mockResolvedValueOnce(profileServiceFailure('busy'))
    const gateway = createProfileMcpLiveBridge({
      liveClient: { invoke: async () => absent }, identity, openService,
    })
    await expect(gateway.invoke({ ...request, params: { path: 'forbidden' } }))
      .resolves.toMatchObject({ error: { code: 'invalid' } })
    expect(openService).not.toHaveBeenCalled()
    await expect(gateway.invoke(request)).resolves.toMatchObject({ error: { code: 'busy' } })
    await expect(gateway.invoke(request)).resolves.toMatchObject({ error: { code: 'internal' } })
    await expect(gateway.invoke(request)).resolves.toMatchObject({ ok: true })
    expect(service.close).toHaveBeenCalledTimes(2)
    await gateway.close()
  })

  it('previews, commits and replays one SQLite write, releasing ownership between calls', async () => {
    const root = await mkdtemp(join(tmpdir(), 'eido-mcp-sqlite-'))
    const databasePath = join(root, 'synthetic.sqlite')
    const seed = createProductionProfileSeed()
    const gateway = createProfileMcpLiveBridge({
      identity,
      liveClient: { invoke: async () => absent },
      async openService() {
        const opened = acquireSqliteProfileOwner({ databasePath, route: 'exclusive-headless-owner' })
        if (!opened.ok) return opened
        const owner = opened.value
        return {
          ok: true,
          value: {
            status: () => owner.status(),
            capabilities: () => owner.capabilities(),
            query: query => owner.query(query),
            changes: query => owner.changes(query),
            applyAgentCommandBatch: batch => owner.applyAgentCommandBatch(batch, 'mcp', identity),
            close: () => owner.close(),
          },
        }
      },
    })
    const apply: ProfileGatewayRequest = {
      ...request,
      operation: 'command.batch',
      params: {
        version: 1, schemaVersion: 1, expectedRevision: 0, idempotencyKey: 'sqlite-write', dryRun: false,
        commands: [{ id: 'create', version: 1, name: 'idea.create', payload: { name: 'Synthetic' } }],
      },
    }
    try {
      const initial = acquireSqliteProfileOwner({ databasePath, seed })
      if (!initial.ok) throw new Error(initial.code)
      await initial.value.close()
      const preview = { ...apply, params: { ...apply.params, dryRun: true } }
      await expect(gateway.invoke(preview)).resolves.toMatchObject({
        ok: true, result: { dryRun: true, revision: 0, proposedRevision: 1 },
      })
      const [committed, replayed, history] = await Promise.all([
        gateway.invoke(apply),
        gateway.invoke({ ...apply, requestId: 'retry' }),
        gateway.invoke({ ...request, operation: 'changes.list', params: { since: 0 } }),
      ])
      expect(committed).toMatchObject({ ok: true, result: { revision: 1, replayed: false } })
      expect(replayed).toMatchObject({ ok: true, result: { revision: 1, replayed: true } })
      expect(history).toMatchObject({ ok: true, result: { revision: 1, since: 0 } })
      const desktop = acquireSqliteProfileOwner({ databasePath, route: 'active-owner' })
      if (!desktop.ok) throw new Error(desktop.code)
      await desktop.value.close()
    } finally {
      await gateway.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  const helperPath = process.env.EIDO_PROFILE_LIVE_GATEWAY_TEST_HELPER
  it.runIf(helperPath && ['darwin', 'win32'].includes(process.platform))(
    'discovers a real disposable socket and returns to headless after it closes',
    async () => {
      const platform = process.platform as 'darwin' | 'win32'
      const root = await mkdtemp(join(platform === 'darwin' ? '/tmp' : tmpdir(), 'eido-mcp-'))
      const installation = resolveProfileInstallation({ appData: root, proofRoot: root })
      const options = { installation, platform, helperPath: helperPath! }
      const local = localService()
      const openService = vi.fn(async () => ({ ok: true as const, value: local }))
      const gateway = createProfileMcpLiveBridge({
        liveClient: createProfileLiveGatewayClient(options), identity, openService,
      })
      try {
        await expect(gateway.invoke(request)).resolves.toMatchObject({ result: status('exclusive-headless-owner') })
        const server = await startProfileLiveGatewayServer({
          ...options,
          openService: () => ({
            ok: true,
            value: { ...localService(), status: async () => ({ ok: true, value: status('active-owner') }) },
          }),
        })
        try {
          await expect(gateway.invoke(request)).resolves.toMatchObject({ result: status('active-owner') })
          await expect(gateway.invoke({ ...request, params: { unexpected: true } }))
            .resolves.toMatchObject({ error: { code: 'invalid' } })
          expect(openService).toHaveBeenCalledTimes(1)
        } finally {
          await server.close()
        }
        await expect(gateway.invoke(request)).resolves.toMatchObject({ result: status('exclusive-headless-owner') })
        expect(local.close).toHaveBeenCalledTimes(2)
      } finally {
        await gateway.close()
        await rm(root, { recursive: true, force: true })
      }
    },
    30_000,
  )
})
