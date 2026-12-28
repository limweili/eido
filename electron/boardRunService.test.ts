import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ProfileGatewaySessionService } from '../src/persistence/profileAgentGateway'
import type { ProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandPlan'
import type { NormalizedProfileQuery } from '../src/persistence/profileServiceContract'
import { createBoardRunMemory, createBoardRunService } from './boardRunService'
import { createBoardToolsServer } from './boardToolsServer'

const reached = vi.fn(async () => ({ ok: true as const, value: { items: [] } }))

function board(ask = vi.fn(async () => true)) {
  reached.mockClear()
  const base = {
    status: async () => ({ ok: true, value: { revision: 1 } }), query: reached, inspectResult: reached, agentCardNeighbors: reached, agentCardSetBounds: reached, applyAgentCommandBatch: reached,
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

  it('does not let hidden records fill the pages of an open query', async () => {
    const { service } = board()
    await service.query(query({ ownerIds: ['board:own'] }))
    const [asked] = reached.mock.calls[0] as unknown as [NormalizedProfileQuery]
    expect(asked.recordKinds).toContain('card')
    expect(asked.recordKinds).not.toContain('intent-event')
  })

  it('says that a Card is damaged without showing what was kept of it', async () => {
    const { base } = board()
    const item = (kind: string, payload: object) => ({ kind, recordId: kind, parentId: 'board:own', payload })
    const damaged = { unreadable: { reason: 'damaged', records: [{ recordId: 7, payload: 'KEPT' }] } }
    const service = createBoardRunService({ ...base, query: async () => ({ ok: true, value: { items: [item('card', { meta: damaged }), item('board', { version: 1, settings: damaged })] } }) } as unknown as ProfileGatewaySessionService,
      { ideaId: 'own', memory: createBoardRunMemory(), ask: async () => true })
    const page = await service.query(query({ ownerIds: ['board:own'] }))
    expect(page).toMatchObject({ ok: true, value: { items: [{ payload: { meta: { unreadable: { reason: 'damaged' } } } }, { payload: { version: 1 } }] } })
    expect(JSON.stringify(page)).not.toContain('KEPT')
  })

  const answering = (respond: (request: NormalizedProfileQuery) => unknown) => createBoardRunService(
    { ...board().base, query: async (request: NormalizedProfileQuery) => respond(request) } as unknown as ProfileGatewaySessionService,
    { ideaId: 'own', memory: createBoardRunMemory(), ask: async () => true },
  )
  const items = (...found: ReadonlyArray<{ kind: string; parentId?: string; payload: unknown }>) => ({
    ok: true, value: { items: found.map(item => ({ recordId: item.kind, parentId: 'board:own', ...item })) },
  })

  it('keeps a kind of record that it does not know hidden', async () => {
    const page = await answering(() => items({ kind: 'note-history', payload: { text: 'KEPT' } }, { kind: 'card', payload: { title: 'Shown' } })).query(query({ ownerIds: ['board:own'] }))
    expect(JSON.stringify(page)).toContain('Shown')
    expect(JSON.stringify(page)).not.toMatch(/KEPT|note-history/)
  })

  it('shows no saved settings of a Card that it cannot read as settings', async () => {
    const page = await answering(() => items({ kind: 'card', payload: { title: 'Shown', meta: ['KEPT'] } })).query(query({ ownerIds: ['board:own'] }))
    expect(JSON.stringify(page)).toContain('Shown')
    expect(JSON.stringify(page)).not.toContain('KEPT')
  })

  it.each([
    ['output', { ok: false, code: 'busy' }, 'busy'],
    ['card', { ok: false, code: 'busy' }, 'busy'],
    ['output', { ok: true, value: { items: [], truncated: true } }, 'internal'],
  ])('fails when it cannot look up the %s of an answer, and does not show the answer as empty', async (unreadable, failure, code) => {
    const service = answering(({ recordKinds }) => {
      if (recordKinds?.length === 1 && recordKinds[0] === unreadable) return failure
      if (recordKinds?.[0] === 'output') return items({ kind: 'output', payload: { resultCardId: 'result' } })
      return items({ kind: 'output-version', parentId: 'output', payload: { text: 'Answer' } })
    })
    expect(await service.query(query({ recordKinds: ['output-version'] }))).toMatchObject({ ok: false, code })
  })

  it.each([
    ['the Connection', async () => ({ ok: false, code: 'busy' }), async () => ({ ok: true, value: { revision: 1 } })],
    ['the version of the Board', async () => items({ kind: 'connection', payload: { polarity: 'helps', reason: 'OLD' } }), async () => ({ ok: false, code: 'busy' })],
  ])('sets no Avoid when it cannot read %s', async (_what, readConnection, status) => {
    const { base } = board()
    const service = createBoardRunService({ ...base, query: readConnection, status } as unknown as ProfileGatewaySessionService,
      { ideaId: 'own', memory: createBoardRunMemory(), ask: async () => true })
    const avoid = { version: 1, schemaVersion: 1, expectedRevision: 1, idempotencyKey: 'k', dryRun: false,
      commands: [{ version: 1, id: 'c', name: 'connection.update-meaning', payload: { ideaId: 'own', connectionId: 'one', polarity: 'pushesAgainst' } }] }
    expect(await service.applyAgentCommandBatch!(avoid as unknown as ProfileAgentCommandRequest)).toMatchObject({ ok: false, code: 'busy' })
    expect(reached).not.toHaveBeenCalled()
  })

  it('sets no Avoid for a version of the Board that does not exist yet', async () => {
    const { base } = board()
    const service = createBoardRunService({
      ...base, query: async () => items({ kind: 'connection', payload: { polarity: 'helps' } }), status: async () => ({ ok: true, value: { revision: 1 } }),
    } as unknown as ProfileGatewaySessionService, { ideaId: 'own', memory: createBoardRunMemory(), ask: async () => true })
    const early = { version: 1, schemaVersion: 1, expectedRevision: 2, idempotencyKey: 'k', dryRun: false,
      commands: [{ version: 1, id: 'c', name: 'connection.update-meaning', payload: { ideaId: 'own', connectionId: 'one', polarity: 'pushesAgainst' } }] }
    expect(await service.applyAgentCommandBatch!(early as unknown as ProfileAgentCommandRequest)).toMatchObject({ ok: false, code: 'conflict' })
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

  function deleting({ status = board().base.status as () => Promise<unknown>, truncated = '', applied = vi.fn(async () => ({ ok: true })) } = {}) {
    const ask = vi.fn(async (_question: { detail?: string }) => true)
    const attached: Array<{ kind: string; recordId: string; parentId: string | null; payload: object }> = []
    const asRequested = (payload: object, projection: readonly string[] = []) => Object.fromEntries(Object.entries(payload).filter(([name]) => projection.includes(name)))
    const query = async ({ recordKinds, projection }: NormalizedProfileQuery) => ({ ok: true, value: {
      items: recordKinds?.[0] === 'card' ? [{ recordId: 'one', payload: { title: 'A'.repeat(80) } }] : attached.filter(({ kind }) => recordKinds?.some(wanted => wanted === kind)).map(item => ({ ...item, payload: asRequested(item.payload, projection) })), truncated: recordKinds?.[0] === truncated,
    } })
    const service = createBoardRunService({ ...board().base, status, query, applyAgentCommandBatch: applied } as unknown as ProfileGatewaySessionService,
      { ideaId: 'own', memory: createBoardRunMemory(), ask })
    const remove = (expectedRevision = 1, cards = 1) => service.applyAgentCommandBatch!({ version: 1, schemaVersion: 1, expectedRevision, idempotencyKey: 'k', dryRun: false,
      commands: Array.from({ length: cards }, (_, index) => ({ version: 1, id: `c${index}`, name: 'card.delete', payload: { ideaId: 'own', cardId: `card-${index}` } })) } as unknown as ProfileAgentCommandRequest)
    return { ask, applied, attached, remove }
  }

  it('does not delete or ask when it cannot read the version of the Board', async () => {
    const { ask, applied, remove } = deleting({ status: async () => ({ ok: false, code: 'busy' }) })
    expect(await remove()).toMatchObject({ ok: false, code: 'busy' })
    expect(ask).not.toHaveBeenCalled()
    expect(applied).not.toHaveBeenCalled()
  })

  it('refuses a delete that names a later version of the Board than the one it asks about', async () => {
    const { ask, applied, remove } = deleting()
    expect(await remove(2)).toMatchObject({ ok: false, code: 'conflict', currentRevision: 1 })
    expect(ask).not.toHaveBeenCalled()
    expect(applied).not.toHaveBeenCalled()
  })

  it.each([
    ['keeps a yes when the delete did not happen', false, '', 1],
    ['forgets a yes after the delete', true, '', 2],
    ['asks every time about a Card that it cannot read in full', false, 'block', 2],
    ['asks every time when it cannot read all that goes with a Card', false, 'connection', 2],
  ])('%s', async (_name, ok, truncated, questions) => {
    const { ask, remove } = deleting({ truncated, applied: vi.fn(async () => ({ ok })) })
    await remove()
    await remove()
    expect(ask).toHaveBeenCalledTimes(questions)
  })

  it.each([
    ['a Connection', { kind: 'connection', payload: { from: { cardId: 'card-0' }, to: { cardId: 'other' } } }, 2],
    ['a highlight', { kind: 'highlight', payload: { cardId: 'card-0' } }, 2],
    ['a result', { kind: 'output', payload: { resultCardId: 'card-0' } }, 2],
    ['a new version of its result', { kind: 'output-version', parentId: 'result', payload: {} }, 2],
    ['a message about its result', { kind: 'follow-up-message', parentId: 'version', payload: {} }, 2],
    ['an answer about its result', { kind: 'transcript-message', parentId: 'version', payload: {} }, 2],
    ['a Connection between other Cards', { kind: 'connection', payload: { from: { cardId: 'other' }, to: { cardId: 'another' } } }, 1],
  ])('counts what would go with an approved Card: %s', async (_name, added, questions) => {
    const { ask, attached, remove } = deleting({ applied: vi.fn(async () => ({ ok: false })) })
    attached.push({ kind: 'output-version', recordId: 'version', parentId: 'result', payload: {} }, { kind: 'output', recordId: 'result', parentId: 'board:own', payload: { resultCardId: 'card-0' } })
    await remove()
    attached.unshift({ recordId: 'added', parentId: 'board:own', ...added })
    await remove()
    expect(ask).toHaveBeenCalledTimes(questions)
  })

  it('tells the agent to use smaller batches when the list is too long to show', async () => {
    const { ask, applied, remove } = deleting()
    expect(await remove(1, 300)).toMatchObject({ ok: false, retryable: true, message: expect.stringContaining('smaller batches') })
    expect(ask).not.toHaveBeenCalled()
    expect(applied).not.toHaveBeenCalled()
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
