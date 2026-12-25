import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createProfileGatewayFailureResponse,
  executeProfileGatewayRequest,
  type ProfileGatewayRequest,
  type ProfileGatewayService,
} from '../src/persistence/profileAgentGateway'
import { profileServiceFailure } from '../src/persistence/profileServiceContract'
import { runEidoCli, type EidoCliOptions } from './eidoCli'
import { createProductionProfileSeed } from './profileUtilityHost'
import { acquireSqliteProfileOwner } from './sqliteProfileOwnerCoordinator'

const board = {
  title: 'Research',
  autoChain: true,
  columns: Array.from({ length: 5 }, (_, c) => ({
    title: `Column ${c}`, identity: 'mint',
    groups: [{
      title: 'Evidence', identity: 'blue',
      cards: Array.from({ length: 5 }, (_, i) => ({
        id: `${c}-${i}`, heading: 'Question', body: `Detail ${i}`,
      })),
    }],
  })),
  connections: [{ from: '0-0', to: '0-1', strength: 'weak', polarity: 'pushesAgainst', reason: 'Review' }],
}

const safety = ['--expected-revision', '0']
async function run(
  args: string[],
  input: unknown,
  invoke: EidoCliOptions['invoke'] = vi.fn(),
) {
  let stdout = ''
  let stderr = ''
  const code = await runEidoCli({
    argv: ['map', ...args],
    createRequestId: () => 'map-test',
    stdin: (async function* () { yield typeof input === 'string' ? input : JSON.stringify(input) })(),
    stdout: { write: value => { stdout += value } },
    stderr: { write: value => { stderr += value } },
    describeGateway: () => { throw new Error('Unexpected discovery') },
    runRaw: async () => { throw new Error('Unexpected raw invocation') },
    invoke,
  })
  return { code, stdout, stderr, output: JSON.parse(stdout) }
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-map-'))
  const owner = acquireSqliteProfileOwner({
    databasePath: path.join(root, 'test.sqlite'), seed: createProductionProfileSeed(),
    agentActor: { client: 'eido-cli', sessionId: 'synthetic-map' },
  })
  if (!owner.ok) throw new Error(owner.code)
  const store = owner.value
  const service: ProfileGatewayService = {
    status: store.status, query: store.query, capabilities: store.capabilities,
    agentCardSetBounds: store.agentCardSetBounds,
    applyAgentCommandBatch: request => store.applyAgentCommandBatch(request, 'cli'),
  }
  const requests: ProfileGatewayRequest[] = []
  const invoke = async (request: ProfileGatewayRequest) => {
    requests.push(request)
    return {
      response: await executeProfileGatewayRequest(service, request),
      servedBy: 'live' as const, live: { state: 'served' as const },
    }
  }
  return { root, store, requests, invoke }
}

describe('eido map', () => {
  it.each([
    [[], /--expected-revision/],
    [['--expected-revision', '-1', '--apply'], /--expected-revision/],
    [safety, /--dry-run.*--apply/],
    [[...safety, '--apply', '--dry-run'], /--dry-run.*--apply/],
    [[...safety, '--apply', '--idea', 'a', '--new-idea', 'b'], /--idea.*--new-idea/],
    [[...safety, '--apply', '--new-idea', ' '], /--new-idea/],
    [[...safety, '--apply', '--oops'], /--oops/],
  ] as const)('names invalid flags before invoking the Gateway (case %$)', async (flags, pattern) => {
    const send = vi.fn()
    const result = await run(['-', ...flags], board, send)
    expect(result.code).toBe(2)
    expect(result.output.error.message).toMatch(pattern)
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['{', /valid JSON/],
    [{ columns: [] }, /at least one/],
    [{ ...board, title: '   ' }, /title/],
    [{ columns: board.columns }, /title/],
    [{ ...board, connections: [{ from: '0-0', to: 'missing' }] }, /declared/],
  ] as const)('rejects malformed input locally (case %$)', async (input, pattern) => {
    const send = vi.fn()
    expect((await run(['-', ...safety, '--apply'], input, send)).output.error.message).toMatch(pattern)
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps missing map paths out of both usage diagnostics', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'eido-map-'))
    try {
      const send = vi.fn()
      const file = path.join(root, 'caller-private-name.json')
      const result = await run([`@${file}`, ...safety, '--apply'], '', send)
      expect(result.code).toBe(2)
      expect(result.output.error.message).toMatch(/map input.*could not be read/i)
      expect(result.stdout + result.stderr).not.toContain(root)
      expect(result.stdout + result.stderr).not.toContain(path.basename(file))
      expect(send).not.toHaveBeenCalled()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.runIf(process.platform !== 'win32')('rejects a symlink to a valid map before invoking the Gateway', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'eido-map-'))
    try {
      const send = vi.fn()
      const file = path.join(root, 'target.json')
      const link = path.join(root, 'link.json')
      writeFileSync(file, JSON.stringify(board))
      symlinkSync(file, link)
      const result = await run([`@${link}`, ...safety, '--dry-run'], '', send)
      expect(result.code).toBe(2)
      expect(result.output.error.message).toMatch(/regular file|symlink/i)
      expect(result.stdout + result.stderr).not.toContain(root)
      expect(send).not.toHaveBeenCalled()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('previews a file, applies 25 cards in three batches, replays and appends to the existing Idea', async () => {
    const { root, store, requests, invoke } = fixture()
    try {
      const file = path.join(root, 'map.json')
      writeFileSync(file, JSON.stringify(board))
      const preview = await run([`@${file}`, ...safety, '--dry-run', '--pretty'], '', invoke)
      expect(preview.output).toMatchObject({
        ok: true, result: {
          counts: { columns: 5, groups: 5, cards: 25, connections: 20, batches: 3, commands: 87 },
          preview: { revision: 0, dryRun: true, commandResults: [{ name: 'idea.create' }] },
        },
      })
      expect(preview.stdout).toContain('\n  "')
      expect(requests).toHaveLength(1)
      expect(await store.status()).toMatchObject({ value: { revision: 0 } })
      requests.length = 0
      const args = ['-', ...safety, '--apply', '--json']
      const applied = await run(args, board, invoke)
      expect(applied.output, applied.stdout).toMatchObject({
        ok: true, result: { finalRevision: 3, batchCount: 3, counts: preview.output.result.counts },
      })
      const { ideaId, idMap } = applied.output.result
      expect(new Set(Object.values(idMap)).size).toBe(25)
      expect(requests.map(r => r.params.expectedRevision)).toEqual([0, 1, 2])
      expect(requests.map(r => (r.params.commands as unknown[]).length)).toEqual([1, 35, 51])
      expect(new Set(requests.map(r => r.params.idempotencyKey)).size).toBe(3)
      const commands = requests.flatMap(r => r.params.commands as Array<{ id: string }>)
      expect(new Set(commands.map(c => c.id)).size).toBe(87)
      expect(JSON.stringify(requests[2])).not.toContain('createdByCommandId')
      const snapshot = await store.snapshot()
      if (!snapshot.ok) throw new Error(snapshot.code)
      const saved = snapshot.value.boards[ideaId]!
      expect(saved.cards).toHaveLength(35)
      const group = saved.cards.find(card => card.kind === 'group')!
      expect(applied.output.result.layout.nodes[1]).toMatchObject({ kind: 'group', cardId: group.id })
      expect(group).toMatchObject({ title: 'Evidence', size: { width: 380, height: 1300 }, headerColor: '#3568c6' })
      expect(saved.cards.filter(c => c.groupId === group.id)).toHaveLength(5)
      expect(saved.cards.find(c => c.id === idMap['0-0'])).toMatchObject({
        kind: 'note', blocks: [{ text: 'Question\n\nDetail 0' }],
        size: { width: 300, height: 150 }, headerColor: '#65b563', groupId: group.id,
      })
      expect(saved.cards[0]).toMatchObject({ kind: 'title', size: { width: 340, height: 70 } })
      expect(saved.connections).toHaveLength(20)
      expect(saved.connections[0]).toMatchObject({
        from: { cardId: idMap['0-0'] }, to: { cardId: idMap['0-1'] },
        strength: 'weak', polarity: 'pushesAgainst', reason: 'Review',
      })
      expect((await run(args, board, invoke)).output.result).toMatchObject({ ideaId, idMap, finalRevision: 3 })

      const more = { columns: [{ title: 'Next', ungroupedCards: [{ id: '__proto__', heading: 'Review' }] }] }
      const append = ['-', '--idea', ideaId, '--expected-revision', '3']
      const dry = await run([...append, '--dry-run'], more, invoke)
      expect(dry.output.result.preview).toMatchObject({ revision: 3, dryRun: true })
      expect(dry.output.result.layout.nodes[0].x).toBeGreaterThanOrEqual(3900)
      const added = await run([...append, '--apply'], more, invoke)
      expect(added.output.result.finalRevision).toBe(5)
      expect(Object.hasOwn(added.output.result.idMap, '__proto__')).toBe(true)
      expect((await run([...append, '--dry-run'], more, invoke)).output.error.code).toBe('conflict')
    } finally {
      await store.close()
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  it('splits oversized create batches before previewing and leaves the fixture untouched', async () => {
    const { root, store, requests, invoke } = fixture()
    try {
      const cards = ['a', 'b'].map(id => ({ id, heading: id, body: 'x'.repeat(130_800) }))
      const large = { title: 'Large', columns: [{ title: 'Column', ungroupedCards: cards }] }
      const result = await run(['-', ...safety, '--dry-run'], large, invoke)
      expect(result.output).toMatchObject({
        ok: true, result: { counts: { batches: 4, cards: 2, commands: 5 } },
      })
      expect(requests).toHaveLength(1)
      expect(await store.status()).toMatchObject({ value: { revision: 0 } })
    } finally {
      await store.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('uses the origin on an empty existing Idea and resolves its aggregate bounds afterwards', async () => {
    const { root, store, requests, invoke } = fixture()
    try {
      const start = await invoke({
        version: 1, requestId: 'empty', operation: 'command.batch',
        params: {
          version: 1, schemaVersion: 1, expectedRevision: 0, idempotencyKey: 'empty', dryRun: false,
          commands: [{ version: 1, name: 'idea.create', id: 'create', payload: { name: 'Empty' } }],
        },
      })
      if (!start.response.ok || !('commandResults' in start.response.result)) throw new Error('Fixture failed')
      const created = start.response.result.commandResults[0]
      if (created?.name !== 'idea.create') throw new Error('Missing Idea')
      const { ideaId } = created
      requests.length = 0
      const result = await run(['-', '--idea', ideaId, '--expected-revision', '1', '--apply'],
        { columns: [{ title: 'Header' }] }, invoke)
      expect(result.output).toMatchObject({
        ok: true, result: { ideaId, finalRevision: 3, layout: { nodes: [{ x: 20, y: -160 }] } },
      })
      expect(requests.map(r => r.operation)).toEqual(['graph.bounds', 'command.batch', 'command.batch'])
      expect((await invoke(requests[0]!)).response).toMatchObject({
        ok: true, result: { ideaId, cardCount: 1, bounds: { x: 20, y: -160, width: 340, height: 70 } },
      })
    } finally {
      await store.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resolves cross-batch links and membership for a Group spanning the command limit', async () => {
    const { root, store, requests, invoke } = fixture()
    try {
      const cards = Array.from({ length: 65 }, (_, i) => ({ id: String(i), heading: 'Note' }))
      const large = { columns: [{
        title: 'All', autoChain: true, identity: 'mint', groups: [{ title: 'Work', cards }],
      }] }
      const result = await run(['-', '--new-idea', 'Large', ...safety, '--apply'], large, invoke)
      expect(result.output, result.stdout).toMatchObject({
        ok: true, result: { finalRevision: 6, counts: { cards: 65, connections: 64, commands: 200 } },
      })
      const { ideaId, idMap } = result.output.result
      expect(requests.map(r => r.params.expectedRevision)).toEqual([0, 1, 2, 3, 4, 5])
      expect(requests.map(r => (r.params.commands as unknown[]).length)).toEqual([1, 63, 63, 4, 64, 5])
      const snapshot = await store.snapshot()
      if (!snapshot.ok) throw new Error(snapshot.code)
      const saved = snapshot.value.boards[ideaId]!
      const group = saved.cards.find(card => card.kind === 'group')!
      expect(saved.cards.filter(c => c.groupId === group.id)).toHaveLength(65)
      expect(saved.connections[60]).toMatchObject({ from: { cardId: idMap['60'] }, to: { cardId: idMap['61'] } })
      expect(saved.connections[63]).toMatchObject({ from: { cardId: idMap['63'] }, to: { cardId: idMap['64'] } })
    } finally {
      await store.close()
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  it('reports partial progress on conflict and stops before submitting dependent commands', async () => {
    const { root, store, invoke } = fixture()
    try {
      const send = vi.fn(async (request: ProfileGatewayRequest) => {
        if (request.params.expectedRevision === 1) return {
          response: createProfileGatewayFailureResponse(request.requestId, profileServiceFailure('conflict', { currentRevision: 2 })),
          servedBy: 'live' as const, live: { state: 'served' as const },
        }
        return invoke(request)
      })
      const result = await run(['-', ...safety, '--apply'], board, send)
      expect(result.code).toBe(4)
      expect(result.output).toMatchObject({
        ok: false, error: { code: 'conflict', currentRevision: 2 },
        cli: { map: { ideaId: expect.any(String), completedBatches: 1, lastConfirmedRevision: 1, idMap: {} } },
      })
      expect(send).toHaveBeenCalledTimes(2)
    } finally {
      await store.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
