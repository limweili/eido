import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ProfileGatewaySessionService } from '../src/persistence/profileAgentGateway'
import type { ProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandPlan'
import type { NormalizedProfileQuery } from '../src/persistence/profileServiceContract'
import { createBoardRunMemory, createBoardRunService } from './boardRunService'
import { createBoardToolsServer } from './boardToolsServer'

const reached = vi.fn(async () => ({ ok: true as const, value: {} }))

function board(ask = vi.fn(async () => true)) {
  reached.mockClear()
  const base = {
    query: reached, inspectResult: reached, agentCardNeighbors: reached, agentCardSetBounds: reached, applyAgentCommandBatch: reached,
  } as unknown as ProfileGatewaySessionService
  return { ask, base, service: createBoardRunService(base, { ideaId: 'own', memory: createBoardRunMemory(), ask }) }
}

const query = (filter: Partial<NormalizedProfileQuery>) => ({ limit: 10, byteLimit: 65_536, projection: ['id'], ...filter }) as NormalizedProfileQuery

describe('Board limit for one run', () => {
  it.each(['inspectResult', 'agentCardNeighbors', 'agentCardSetBounds'] as const)('keeps %s on its own Board', async (operation) => {
    const { service } = board()
    const call = service[operation] as unknown as (request: { ideaId: string }) => Promise<{ ok: boolean }>
    expect((await call({ ideaId: 'other' })).ok).toBe(false)
    expect(reached).not.toHaveBeenCalled()
    expect((await call({ ideaId: 'own' })).ok).toBe(true)
  })

  it('refuses a query for another Board instead of answering with its own', async () => {
    const { service } = board()
    expect((await service.query(query({ ownerIds: ['board:other'] }))).ok).toBe(false)
    expect((await service.query(query({ recordKinds: ['idea'], recordIds: ['other'] }))).ok).toBe(false)
    expect(reached).not.toHaveBeenCalled()
  })

  it('cannot change which Board the person is looking at', async () => {
    const { service } = board()
    const activate = { version: 1, schemaVersion: 1, expectedRevision: 1, idempotencyKey: 'k', dryRun: false,
      commands: [{ version: 1, id: 'c', name: 'idea.activate', payload: { ideaId: 'own' } }] } as unknown as ProfileAgentCommandRequest
    expect((await service.applyAgentCommandBatch!(activate)).ok).toBe(false)
    expect(reached).not.toHaveBeenCalled()
  })

  it.each([
    ['mod-instance.delete', { ideaId: 'own', cardId: 'one' }, 1],
    ['output.delete', { ideaId: 'own', outputId: 'one' }, 0],
  ])('does not run %s before the person says yes', async (name, payload, questions) => {
    const ask = vi.fn(async () => false)
    const { base } = board()
    const service = createBoardRunService({ ...base, query: async () => ({ ok: true, value: { items: [] } }) } as unknown as ProfileGatewaySessionService,
      { ideaId: 'own', memory: createBoardRunMemory(), ask })
    const request = { version: 1, schemaVersion: 1, expectedRevision: 1, idempotencyKey: 'k', dryRun: false, commands: [{ version: 1, id: 'c', name, payload }] }
    expect((await service.applyAgentCommandBatch!(request as unknown as ProfileAgentCommandRequest)).ok).toBe(false)
    expect(ask).toHaveBeenCalledTimes(questions)
    expect(reached).not.toHaveBeenCalled()
  })

  it('withdraws the delete question when the agent hangs up', async () => {
    let signal: AbortSignal | undefined
    const { base } = board()
    const server = createBoardToolsServer({ openService: () => ({ ok: true, value: { ...base, query: async () => ({ ok: true, value: { items: [] } }), close: async () => undefined } as unknown as ProfileGatewaySessionService }) })
    onTestFinished(() => server.close())
    const tools = (await server.open({ ideaId: 'own', client: 'codex', ask: (_question, given) => { signal = given; return new Promise(() => undefined) } }))!
    const hangUp = new AbortController()
    const sent = fetch(tools.url, {
      method: 'POST', signal: hangUp.signal,
      headers: { authorization: `Bearer ${tools.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'command_batch', arguments: {
        version: 1, schemaVersion: 1, expectedRevision: 1, idempotencyKey: 'k', dryRun: false,
        commands: [{ version: 1, id: 'c', name: 'card.delete', payload: { ideaId: 'own', cardId: 'one' } }],
      } } }),
    }).then(response => response.text()).catch(() => 'hung up')
    await vi.waitFor(() => expect(signal).toBeDefined())
    expect(signal!.aborted).toBe(false)
    hangUp.abort()
    await vi.waitFor(() => expect(signal!.aborted).toBe(true))
    await sent
    expect(reached).not.toHaveBeenCalled()
  })
})
