import { request as httpRequest } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HarnessPermissionQuestion } from './aiHarnessPermissions'
import { createBoardToolsServer, type BoardTools } from './boardToolsServer'
import { openSyntheticTwoBoardProfile } from './fixtures/twoBoardProfile'

type Answer = Readonly<{ ok: boolean; result?: any; error?: { code: string; message: string } }>

const cleanups: Array<() => unknown> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function openBoard(answer: boolean | ((signal: AbortSignal) => Promise<boolean>) = true) {
  const profile = openSyntheticTwoBoardProfile()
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

describe('Board tools server', () => {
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
    expect(names).toHaveLength(10)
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
    const { change } = await connect(tools)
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
