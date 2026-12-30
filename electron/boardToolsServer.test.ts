import { request as httpRequest } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HarnessPermissionQuestion } from './aiHarnessPermissions'
import { createBoardToolsServer, type BoardTools } from './boardToolsServer'
import type { SavedBoard } from '../src/graph/types'
import { openSyntheticTwoBoardProfile } from './fixtures/twoBoardProfile'

type Answer = Readonly<{ ok: boolean; result?: any; error?: { code: string; message: string } }>

const cleanups: Array<() => unknown> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function openBoard(answer: boolean | ((signal: AbortSignal) => Promise<boolean>) = true, change?: (main: SavedBoard) => SavedBoard) {
  const profile = openSyntheticTwoBoardProfile(change)
  cleanups.push(profile.close)
  const server = createBoardToolsServer({ openService: () => ({ ok: true, value: profile.service }), keepAliveMs: 20 })
  cleanups.push(server.close)
  const asked: HarnessPermissionQuestion[] = []
  const tools = (await server.open({
    ideaId: 'idea-main', client: 'codex',
    ask: async (question, signal) => {
      asked.push(question)
      return typeof answer === 'boolean' ? answer : answer(signal!)
    },
  }))!
  return { profile, server, tools, asked }
}

async function connect(tools: BoardTools) {
  const client = new Client({ name: 'synthetic-agent', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(tools.url), {
    requestInit: { headers: { Authorization: `Bearer ${tools.key}` } },
  }))
  cleanups.push(() => client.close())
  const call = async (name: string, args: Record<string, unknown>): Promise<Answer> => {
    const result = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }> }
    return JSON.parse(result.content[0]!.text) as Answer
  }
  const change = async (key: string, ...commands: Array<{ name: string; payload: unknown }>) => {
    const status = await call('profile_status', {})
    return call('command_batch', {
      version: 1, schemaVersion: 1, expectedRevision: status.result.revision, idempotencyKey: key, dryRun: false,
      commands: commands.map((command, index) => ({ version: 1, id: `command-${index}`, ...command })),
    })
  }
  return { client, call, change }
}

const createCard = (ideaId: string) => ({ name: 'card.create', payload: { ideaId, kind: 'note', position: { x: 0, y: 400 }, body: 'Added by the agent' } })
const deleteCard = (ideaId: string, cardId: string) => ({ name: 'card.delete', payload: { ideaId, cardId } })

function statusFor(tools: BoardTools, headers: Record<string, string>, method = 'POST'): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(tools.url, { method, headers }, response => { response.resume(); resolve(response.statusCode) })
    request.on('error', reject)
    request.end()
  })
}

const AT = '2026-07-22T00:00:00.000Z'
const withPast = (main: SavedBoard): SavedBoard => {
  const sourceContext = { version: 1 as const, sources: [{ cardId: 'gone', kind: 'note' as const, label: 'GONE', hash: 'h' }] }
  const place = { position: { x: 0, y: 800 }, blocks: [] }
  return {
    ...main,
    cards: [
      ...main.cards,
      { ...place, id: 'result', kind: 'result' },
      { ...place, id: 'group', kind: 'group', title: 'Research' },
      { ...place, id: 'ask', kind: 'askAi', meta: { aiProvider: 'codex', askV3: {
        names: [{ name: 'GONE', owner: 'gone', card: true }],
        standaloneParticipants: [{ id: 'seat', model: 'seat-model' }],
        answerVersions: [{ id: 'a1', number: 1, text: 'Card answer', prompt: 'My question', model: 'm', createdAt: AT, sourceContext }],
        versions: [{ id: 'r1', number: 1, messages: [
          { id: 'm1', role: 'user', text: 'Chat question', createdAt: AT, attachmentNames: ['plan.pdf'], replyTo: { id: 'm0', range: [0, 4] } },
          { id: 'm2', role: 'speaker', noteId: 'gone', noteTitle: 'GONE', text: 'Chat reply', createdAt: AT, delivery: { checkpoint: 'GONE' } },
        ] }],
      } } },
      { ...place, id: 'linked', kind: 'note', meta: { linkPreviewAttemptedUrls: ['https://GONE.example'], linkPreviewDismissedUrls: ['https://GONE.example'], later: 'GONE', linkPreviewExtras: [{ url: 'https://second.example/', status: 'fallback' }] },
        linkPreview: { url: 'https://first.example/', status: 'fallback' } },
      ...Array.from({ length: 40 }, (_, index) => ({ ...place, id: `more-${index}`, kind: 'result' as const })),
    ],
    connections: [
      { id: 'was-avoid', from: { cardId: 'main-1' }, to: { cardId: 'ask' }, strength: 'strong', polarity: 'helps', role: 'feeds', reason: 'GONE' },
      { id: 'avoid', from: { cardId: 'main-2' }, to: { cardId: 'ask' }, strength: 'strong', polarity: 'pushesAgainst', role: 'feeds', reason: 'Too costly' },
    ],
    outputs: [
      ...Array.from({ length: 40 }, (_, index) => ({ id: `out-${index}`, resultCardId: `more-${index}`, versions: [{ id: `ver-${index}`, number: 1, text: `Answer ${index}.`, createdAt: AT, fromRunId: 'old' }] })),
      { id: 'answers', resultCardId: 'result', chosenVersionId: 'v1', versions: [{
        id: 'v1', number: 1, text: 'Current answer', createdAt: AT, fromRunId: 'run', sourceContext,
        followUpThread: { messages: [{ id: 'f1', role: 'user', text: 'What does it cost?', createdAt: AT, status: 'complete',
          inputs: [{ sourceId: 'gone', title: 'GONE', text: 'GONE', fingerprint: 'h' }] }] },
      }] },
      { id: 'summaries', resultCardId: 'group', chosenVersionId: 's1', versions: [{ id: 's1', number: 1, text: 'Summary with GONE', createdAt: AT, fromRunId: 'old', sourceContext }] },
    ],
    runs: [{ id: 'run', startedAt: AT, askAiCardId: 'ask', model: 'm', usedCardIds: [], usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'Sent GONE', producedVersionId: 'v1', status: 'done' }],
    compactionSummaries: [{ cardId: 'main-1', fingerprint: 'h', summary: 'GONE', model: 'm', createdAt: AT }],
    highlightTags: [{ id: 'tag', name: 'Key', color: 'yellow', createdAt: AT }],
    highlights: [{ id: 'mark', cardId: 'main-1', tagId: 'tag', text: 'GONE', occurrence: 0, createdAt: AT }],
  }
}

describe('Board tools server', () => {
  it('reads what is on the Board now, and nothing that was deleted or sent to an AI', async () => {
    const { tools } = await openBoard(true, withPast)
    const { call } = await connect(tools)
    const read = async (args: Record<string, unknown>) => call('graph_query', { limit: 200, byteLimit: 262_144, ...args })
    const board = await read({ ownerIds: ['board:idea-main'] })
    const answers = await read({ recordKinds: ['output-version', 'follow-up-message'] })
    const result = await call('result_inspect', { ideaId: 'idea-main', resultCardId: 'result', limit: 50, byteLimit: 65_536 })
    for (const page of [board, answers, result]) {
      expect(page.ok).toBe(true)
      expect(JSON.stringify(page)).toContain('Current answer')
      expect(JSON.stringify(page)).toContain('What does it cost?')
      expect(JSON.stringify(page)).not.toContain('GONE')
    }
    expect(JSON.stringify(board)).toContain('Plan the launch')
    for (const shown of ['Card answer', 'My question', 'Chat question', 'Chat reply', 'plan.pdf', 'seat-model', '"range":[0,4]', 'https://second.example/', 'Too costly', '"aiProvider":"codex"']) {
      expect(JSON.stringify(board)).toContain(shown)
    }
    expect(answers.result.items.filter(({ payload }: { payload: { text?: string } }) => payload.text?.startsWith('Answer '))).toHaveLength(40)
    for (const recordId of ['run', 's1', 'mark', 'f1', 'v1', 'ask', 'linked']) {
      expect(JSON.stringify(await call('record_get', { recordId }))).not.toContain('GONE')
    }
    for (const reasons of [
      await read({ recordKinds: ['connection'], projection: ['reason'] }),
      await call('graph_neighbors', { ideaId: 'idea-main', card: 'ask' }),
    ]) {
      expect(JSON.stringify(reasons)).toContain('Too costly')
      expect(JSON.stringify(reasons)).not.toContain('GONE')
    }
    expect(await call('record_get', { recordId: 'run' })).toMatchObject({ ok: false, error: { code: 'not-found' } })
    for (const kind of ['run', 'intent-event', 'compaction-summary', 'highlight', 'profile-agent-event']) {
      expect(await read({ recordKinds: ['card', kind] })).toMatchObject({ ok: false, error: { message: expect.stringContaining('on the Board now') } })
    }
  })

  it('leaves out Connection reasons when a full list of fields does not ask which ones are Avoid', async () => {
    const { tools } = await openBoard(true, withPast)
    const { call } = await connect(tools)
    const fields = (amount: number) => ['reason', ...Array.from({ length: amount - 1 }, (_, index) => `field${index}`)]
    const read = (amount: number) => call('graph_query', { recordKinds: ['connection'], limit: 50, byteLimit: 65_536, projection: fields(amount) })
    expect(JSON.stringify(await read(15))).toContain('Too costly')
    const full = await read(16)
    expect(full.ok).toBe(true)
    expect(JSON.stringify(full)).not.toMatch(/Too costly|GONE/)
  })

  it('does not bring an old reason back when an agent sets Avoid', async () => {
    const { tools } = await openBoard(true, withPast)
    const { call, change } = await connect(tools)
    const avoid = (connectionId: string, more: object = {}) => ({ name: 'connection.update-meaning', payload: { ideaId: 'idea-main', connectionId, polarity: 'pushesAgainst', ...more } })
    const read = async () => JSON.stringify(await call('graph_query', { recordKinds: ['connection'], limit: 50, byteLimit: 65_536 }))
    const refused = await change('silent', avoid('was-avoid'))
    expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining('null to remove the old one') } })
    expect(JSON.stringify(refused)).not.toContain('GONE')
    expect(await read()).toContain('"polarity":"helps"')
    expect(await change('again', avoid('avoid', { strength: 'weak' }))).toMatchObject({ ok: true })
    expect(await change('reasoned', avoid('was-avoid', { reason: null }), avoid('was-avoid', { strength: 'weak' }))).toMatchObject({ ok: true })
    expect(await read()).not.toMatch(/GONE|"polarity":"helps"/)
    expect(await read()).toContain('Too costly')
  })

  it('lets an agent change the strength of a Connection that has an old reason', async () => {
    const { tools } = await openBoard(true, withPast)
    const { call, change } = await connect(tools)
    const weaker = { name: 'connection.update-meaning', payload: { ideaId: 'idea-main', connectionId: 'was-avoid', strength: 'weak' } }
    expect(await change('weaker', weaker)).toMatchObject({ ok: true })
    const read = JSON.stringify(await call('graph_query', { recordKinds: ['connection'], limit: 50, byteLimit: 65_536 }))
    expect(read).toContain('"strength":"weak"')
    expect(read).not.toContain('GONE')
  })

  it('names only the Connections that have an old reason', async () => {
    const { tools } = await openBoard(true, (main) => {
      const past = withPast(main)
      const [old] = past.connections
      const { reason: _reason, ...clean } = old!
      return { ...past, connections: [...past.connections, { ...old!, id: 'also-old', from: { cardId: 'main-2' } }, { ...clean, id: 'clean', from: { cardId: 'linked' } }] }
    })
    const { change } = await connect(tools)
    const avoid = (connectionId: string) => ({ name: 'connection.update-meaning', payload: { ideaId: 'idea-main', connectionId, polarity: 'pushesAgainst' } })
    const refused = await change('many', avoid('clean'), avoid('was-avoid'), avoid('avoid'), avoid('also-old'))
    expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining('Avoid before: was-avoid, also-old. For each') } })
  })

  it('says which kinds it can answer', async () => {
    const { tools } = await openBoard()
    const { call } = await connect(tools)
    const refused = await call('graph_query', { recordKinds: ['highlight'], limit: 50, byteLimit: 65_536 })
    expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining('idea and mod-template each need a query of their own') } })
  })

  it('answers a late repeat of an Avoid change with its first answer, and refuses an old one', async () => {
    const { tools } = await openBoard(true, withPast)
    const { call, change } = await connect(tools)
    const meaning = (payload: object) => ({ name: 'connection.update-meaning', payload: { ideaId: 'idea-main', connectionId: 'was-avoid', ...payload } })
    const avoid = meaning({ polarity: 'pushesAgainst' })
    const send = (key: string, expectedRevision: number, dryRun = false) => call('command_batch', {
      version: 1, schemaVersion: 1, expectedRevision, idempotencyKey: key, dryRun, commands: [{ version: 1, id: 'command-0', ...avoid }],
    })
    const revision = async () => (await call('profile_status', {})).result.revision
    expect(await send('dry', await revision(), true)).toMatchObject({ ok: false, error: { message: expect.stringContaining('null to remove the old one') } })
    expect(await change('clean', meaning({ reason: null }))).toMatchObject({ ok: true })
    const sentAt = await revision()
    const first = await send('avoid', sentAt)
    expect(first).toMatchObject({ ok: true })
    expect(await change('reason', meaning({ reason: 'LATER' }))).toMatchObject({ ok: true })
    expect(await change('strong', meaning({ polarity: 'helps' }))).toMatchObject({ ok: true })
    expect(await send('avoid', sentAt)).toMatchObject({ ok: true })
    expect(await send('other', sentAt)).toMatchObject({ ok: false, error: { code: 'conflict' } })
    expect(await send('later', await revision() + 1)).toMatchObject({ ok: false })
    expect(JSON.stringify(await call('graph_query', { recordKinds: ['connection'], limit: 50, byteLimit: 65_536 }))).not.toContain('LATER')
  })

  it.each(['idea', 'mod-template'])('says that %s needs a query of its own', async (kind) => {
    const { tools } = await openBoard()
    const { call } = await connect(tools)
    const query = (recordKinds: string[]) => call('graph_query', { recordKinds, limit: 50, byteLimit: 65_536 })
    expect(await query(['card', kind])).toMatchObject({ ok: false, error: { message: expect.stringContaining('query of its own') } })
    expect(await query([kind])).toMatchObject({ ok: true })
  })

  it('offers only what it can answer', async () => {
    const { tools } = await openBoard()
    const { client } = await connect(tools)
    const offered = (await client.listTools()).tools
    const kinds = (offered.find(({ name }) => name === 'graph_query')!.inputSchema.properties as any).recordKinds.items.enum
    expect(kinds).toEqual(expect.arrayContaining(['card', 'output-version', 'idea', 'mod-template']))
    expect(kinds).toHaveLength(13)
    expect(JSON.stringify(offered)).not.toMatch(/provenance|intent-event|compaction-summary|"highlight"/i)
  })

  it('does not show a Card after it was deleted', async () => {
    const { tools } = await openBoard()
    const { call, change } = await connect(tools)
    expect(await change('delete', deleteCard('idea-main', 'main-1'))).toMatchObject({ ok: true })
    const left = JSON.stringify(await call('graph_query', { ownerIds: ['board:idea-main'], limit: 200, byteLimit: 262_144 }))
    expect(left).toContain('Write the budget')
    expect(left).not.toContain('Plan the launch')
  })

  it('lets an agent add a Card to its own Board without asking', async () => {
    const { profile, tools, asked } = await openBoard()
    const { change } = await connect(tools)
    expect(await change('add', createCard('idea-main'))).toMatchObject({ ok: true })
    expect(await profile.cards('idea-main')).toHaveLength(3)
    expect(asked).toEqual([])
  })

  it('refuses to change another Board, even inside a batch that also changes its own', async () => {
    const { profile, tools } = await openBoard()
    const { change } = await connect(tools)
    expect(await change('other', createCard('idea-other'))).toMatchObject({ ok: false, error: { code: 'capability-denied' } })
    expect(await change('both', createCard('idea-main'), createCard('idea-other'))).toMatchObject({ ok: false })
    expect(await change('switch', { name: 'idea.activate', payload: { ideaId: 'idea-main' } })).toMatchObject({ ok: false })
    expect(await change('new', { name: 'idea.create', payload: { name: 'Another Board' } })).toMatchObject({ ok: false })
    expect(await profile.cards('idea-other')).toEqual(['other-1'])
    expect(await profile.cards('idea-main')).toHaveLength(2)
  })

  it('reads its own Board and never shows another one', async () => {
    const { tools } = await openBoard()
    const { call, client } = await connect(tools)
    const listed = await call('idea_list', { limit: 50, byteLimit: 65_536 })
    expect(JSON.stringify(listed)).toContain('Synthetic main')
    expect(JSON.stringify(listed)).not.toContain('Synthetic other')
    const query = { projection: ['id', 'text'], limit: 50, byteLimit: 65_536 }
    const open = await call('graph_query', { recordKinds: ['card', 'block'], ...query })
    expect(JSON.stringify(open)).toContain('Plan the launch')
    expect(JSON.stringify(open)).not.toContain('Secret plan')
    for (const filter of [{ ownerIds: ['board:idea-other'] }, { recordIds: ['other-1'] }, { parentIds: ['other-1'] }]) {
      expect(JSON.stringify(await call('graph_query', { recordKinds: ['card', 'block'], ...filter, ...query }))).not.toContain('Secret plan')
    }
    expect(JSON.stringify(await call('record_get', { recordKind: 'block', recordId: 'other-block-1', projection: ['text'] }))).not.toContain('Secret plan')
    const names = (await client.listTools()).tools.map(({ name }) => name)
    expect(names).toHaveLength(9)
    expect(names.every(name => /^[a-zA-Z0-9_-]+$/.test(name))).toBe(true)
    expect(names).not.toContain('changes_list')
    await expect(call('changes_list', { sinceRevision: 0, limit: 1 })).rejects.toThrow('Unknown Eido Profile tool')
  })

  it('names the Card and waits for approval before a delete', async () => {
    let allow: (allowed: boolean) => void = () => undefined
    const { profile, tools, asked } = await openBoard(() => new Promise(resolve => { allow = resolve }))
    const { change } = await connect(tools)
    const deleting = change('delete', deleteCard('idea-main', 'main-1'))
    await vi.waitFor(() => expect(asked).toEqual([{ title: 'Delete 1 Card', detail: 'Plan the launch\n\nThis also deletes the Connections, results and highlights of this Card.' }]))
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(await profile.cards('idea-main')).toEqual(['main-1', 'main-2'])
    allow(true)
    expect(await deleting).toMatchObject({ ok: true })
    expect(await profile.cards('idea-main')).toEqual(['main-2'])
  })

  it('says so when it cannot read the name of what would be deleted', async () => {
    const { tools, asked } = await openBoard(false)
    const { change } = await connect(tools)
    await change('delete', deleteCard('idea-main', 'other-1'), { name: 'connection.delete', payload: { ideaId: 'idea-main', connectionId: 'missing' } })
    expect(asked).toEqual([{
      title: 'Delete 1 Card and 1 Connection',
      detail: 'A Card Eido could not read\nA Connection Eido could not read\n\nThis also deletes the Connections, results and highlights of this Card.',
    }])
  })

  it('keeps the Card and tells the agent when the person says no', async () => {
    const { profile, tools } = await openBoard(false)
    const { change } = await connect(tools)
    const refused = await change('delete', deleteCard('idea-main', 'main-1'), createCard('idea-main'))
    expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining('did not allow this delete') } })
    expect(await profile.cards('idea-main')).toEqual(['main-1', 'main-2'])
  })

  it('does not ask twice when an approved delete meets a changed Board, and asks again after it is done', async () => {
    const { profile, tools, asked } = await openBoard()
    const { call, change } = await connect(tools)
    const stale = await call('command_batch', { version: 1, schemaVersion: 1, expectedRevision: 1, idempotencyKey: 'stale', dryRun: false,
      commands: [{ version: 1, id: 'command-0', ...deleteCard('idea-main', 'main-1') }] })
    expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } })
    expect(await change('retry', deleteCard('idea-main', 'main-1'))).toMatchObject({ ok: true })
    expect(asked).toHaveLength(1)
    await change('again', deleteCard('idea-main', 'main-1'))
    expect(asked).toHaveLength(2)
    expect(await profile.cards('idea-main')).toEqual(['main-2'])
  })

  it('names every Card that one answer would delete', async () => {
    const { profile, tools, asked } = await openBoard(false)
    const { change } = await connect(tools)
    await change('scratch', ...Array.from({ length: 11 }, () => createCard('idea-main')))
    const ids = await profile.cards('idea-main')
    await change('delete', ...ids.filter(id => !id.startsWith('main-')).map(id => deleteCard('idea-main', id)), deleteCard('idea-main', 'main-1'), deleteCard('idea-main', 'main-2'))
    expect(asked).toHaveLength(1)
    expect(asked[0]!.title).toBe('Delete 13 Cards')
    expect(asked[0]!.detail!.split('\n')).toEqual([
      ...Array.from({ length: 11 }, () => 'Added by the agent'), 'Plan the launch', 'Write the budget', '',
      'This also deletes the Connections, results and highlights of these Cards.',
    ])
  })

  it('asks again when an approved Card changed before it was deleted', async () => {
    const { profile, tools, asked } = await openBoard()
    const { call, change } = await connect(tools)
    await call('command_batch', { version: 1, schemaVersion: 1, expectedRevision: 1, idempotencyKey: 'stale', dryRun: false,
      commands: [{ version: 1, id: 'command-0', ...deleteCard('idea-main', 'main-1') }] })
    const status = await profile.service.status()
    if (!status.ok) throw new Error('Synthetic Profile is not ready')
    const rewritten = await profile.service.applyAgentCommandBatch!({ version: 1, schemaVersion: 1, expectedRevision: status.value.revision, idempotencyKey: 'person', dryRun: false,
      commands: [{ version: 1, id: 'person', name: 'card.update-content', payload: { ideaId: 'idea-main', cardId: 'main-1', body: 'My new text' } }] })
    expect(rewritten.ok).toBe(true)
    await change('retry', deleteCard('idea-main', 'main-1'))
    expect(asked.map(({ detail }) => detail!.split('\n')[0])).toEqual(['Plan the launch', 'Plan the launch (now: My new text)'])
  })

  it('keeps a Card that the person rewrites while the question waits', async () => {
    let rewrite = async () => undefined as unknown
    const { profile, tools, asked } = await openBoard(async () => { await rewrite(); return true })
    const { call } = await connect(tools)
    const status = await profile.service.status()
    if (!status.ok) throw new Error('Synthetic Profile is not ready')
    const { revision } = status.value
    rewrite = () => profile.service.applyAgentCommandBatch!({ version: 1, schemaVersion: 1, expectedRevision: revision, idempotencyKey: 'person', dryRun: false,
      commands: [{ version: 1, id: 'person', name: 'card.update-content', payload: { ideaId: 'idea-main', cardId: 'main-1', body: 'My new text' } }] })
    const remove = (expectedRevision: number) => call('command_batch', { version: 1, schemaVersion: 1, expectedRevision, idempotencyKey: `delete-${expectedRevision}`, dryRun: false,
      commands: [{ version: 1, id: 'command-0', ...deleteCard('idea-main', 'main-1') }] })
    expect(await remove(revision + 1)).toMatchObject({ ok: false, error: { code: 'conflict' } })
    expect(asked).toHaveLength(0)
    expect(await remove(revision)).toMatchObject({ ok: false, error: { code: 'conflict' } })
    expect(asked).toHaveLength(1)
    expect(await profile.cards('idea-main')).toEqual(['main-1', 'main-2'])
  })

  it('asks again when an approved Card has a new Connection', async () => {
    const { profile, tools, asked } = await openBoard()
    const { call, change } = await connect(tools)
    const early = await call('command_batch', { version: 1, schemaVersion: 1, expectedRevision: 1, idempotencyKey: 'early', dryRun: false,
      commands: [{ version: 1, id: 'command-0', ...deleteCard('idea-main', 'main-1') }] })
    expect(early).toMatchObject({ ok: false, error: { code: 'conflict' } })
    const status = await profile.service.status()
    if (!status.ok) throw new Error('Synthetic Profile is not ready')
    const linked = await profile.service.applyAgentCommandBatch!({ version: 1, schemaVersion: 1, expectedRevision: status.value.revision, idempotencyKey: 'person', dryRun: false,
      commands: [{ version: 1, id: 'person', name: 'connection.create', payload: { ideaId: 'idea-main', from: { cardId: 'main-2' }, to: { cardId: 'main-1' }, strength: 'strong', polarity: 'helps' } }] })
    expect(linked.ok).toBe(true)
    await change('retry', deleteCard('idea-main', 'main-1'))
    expect(asked).toHaveLength(2)
  })

  it('shows the name a Card had before the agent renamed it', async () => {
    const { tools, asked } = await openBoard(false)
    const { call, change } = await connect(tools)
    await call('graph_query', { recordKinds: ['block'], limit: 50, byteLimit: 65_536 })
    for (const body of ['Scratch', 'Rubbish']) {
      expect(await change(body, { name: 'card.update-content', payload: { ideaId: 'idea-main', cardId: 'main-1', body } })).toMatchObject({ ok: true })
    }
    await change('delete', deleteCard('idea-main', 'main-1'))
    expect(asked[0]!.detail!.split('\n')[0]).toBe('Plan the launch (now: Rubbish)')
  })

  it('refuses a request that is too large', async () => {
    const { tools } = await openBoard()
    const send = (size: number) => fetch(tools.url, {
      method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: { pad: 'x'.repeat(size) } }),
      headers: { authorization: `Bearer ${tools.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    }).then(response => response.status)
    expect(await send(500 * 1024)).toBe(202)
    expect(await send(513 * 1024)).toBe(400)
  })

  it('withdraws the question and deletes nothing when the run ends first', async () => {
    let signal: AbortSignal | undefined
    const { profile, tools, asked } = await openBoard(given => {
      signal = given
      return new Promise(resolve => given.addEventListener('abort', () => resolve(false), { once: true }))
    })
    const { change, client } = await connect(tools)
    const deleting = change('delete', deleteCard('idea-main', 'main-1')).catch(() => 'closed')
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    await tools.close()
    expect(signal!.aborted).toBe(true)
    await client.close()
    expect(await deleting).toBe('closed')
    expect(await profile.cards('idea-main')).toEqual(['main-1', 'main-2'])
    expect(await statusFor(tools, { authorization: `Bearer ${tools.key}` })).toBe(403)
  })

  it('answers only a local caller that holds the key of a current run', async () => {
    const { tools } = await openBoard()
    expect(new URL(tools.url).hostname).toBe('127.0.0.1')
    const authorization = `Bearer ${tools.key}`
    expect(await statusFor(tools, { authorization }, 'GET')).toBe(405)
    expect(await statusFor(tools, {})).toBe(403)
    expect(await statusFor(tools, { authorization: `Bearer ${'0'.repeat(64)}` })).toBe(403)
    expect(await statusFor(tools, { authorization, origin: 'https://example.com' }, 'GET')).toBe(403)
    expect(await statusFor(tools, { authorization, host: 'example.com' }, 'GET')).toBe(403)
  })
})
