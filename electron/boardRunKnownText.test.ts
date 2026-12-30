import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SavedBoard } from '../src/graph/types'
import { createSeedMod } from '../src/mods'
import { executeProfileGatewayRequest, type ProfileGatewaySessionService } from '../src/persistence/profileAgentGateway'
import type { ProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandPlan'
import type { NormalizedProfileQuery } from '../src/persistence/profileServiceContract'
import { createBoardRunMemory, createBoardRunService, type BoardRunMemory } from './boardRunService'
import { createBoardToolsServer } from './boardToolsServer'
import { openSyntheticTwoBoardProfile } from './fixtures/twoBoardProfile'

const memories = vi.hoisted((): BoardRunMemory[] => [])
vi.mock('./boardRunService', async (original) => {
  const actual = await original<typeof import('./boardRunService')>()
  return { ...actual, createBoardRunMemory: () => {
    const memory = actual.createBoardRunMemory()
    memories.push(memory)
    return memory
  } }
})

const cleanups: Array<() => unknown> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

type Command = Readonly<{ name: string; payload: object }>
const update = (cardId: string, fields: object): Command => ({ name: 'card.update-content', payload: { cardId, ...fields } })
const create = (kind: string, fields: object): Command => ({ name: 'card.create', payload: { kind, position: { x: 0, y: 900 }, ...fields } })
const meaning = (fields: object): Command => ({ name: 'connection.update-meaning', payload: { connectionId: 'avoid', ...fields } })

const manyCards = (main: SavedBoard): SavedBoard => ({
  ...main,
  cards: [
    ...main.cards,
    { id: 'group', kind: 'group', position: { x: 0, y: 2000 }, title: 'Research', compressionPrompt: 'Be short', blocks: [{ id: 'group-block', text: '' }] },
    { id: 'talk', kind: 'conversation', position: { x: 0, y: 4000 }, conversationStyle: 'debate', conversationTurns: 4, blocks: [{ id: 'talk-block', text: 'Which plan?' }] },
    { id: 'parts', kind: 'note', position: { x: 0, y: 6000 }, blocks: [{ id: 'part-1', text: 'One' }, { id: 'part-2', text: 'Two' }] },
  ],
  connections: [
    { id: 'avoid', from: { cardId: 'main-2' }, to: { cardId: 'main-1' }, strength: 'strong', polarity: 'pushesAgainst', role: 'feeds', reason: 'Too costly' },
    { id: 'hidden', from: { cardId: 'parts' }, to: { cardId: 'main-1' }, strength: 'strong', polarity: 'helps', role: 'feeds', reason: 'Old' },
  ],
})

function openRun(change: (main: SavedBoard) => SavedBoard = manyCards) {
  const profile = openSyntheticTwoBoardProfile(change)
  cleanups.push(profile.close)
  let sent = 0
  const revisionNow = async () => {
    const status = await profile.service.status()
    if (!status.ok) throw new Error(status.message)
    return status.value.revision
  }
  const request = (expectedRevision: number, commands: readonly Command[], more: object = {}) => ({
    version: 1, schemaVersion: 1, expectedRevision, idempotencyKey: `sent-${sent += 1}`, dryRun: false,
    commands: commands.map(({ name, payload }, index) => ({ version: 1, id: `command-${index}`, name, payload: name.startsWith('mod-template.') ? payload : { ideaId: 'idea-main', ...payload } })),
    ...more,
  }) as unknown as ProfileAgentCommandRequest
  const startRun = (base: Partial<ProfileGatewaySessionService> = {}) => createBoardRunService(
    { ...profile.service, ...base }, { ideaId: 'idea-main', memory: createBoardRunMemory(), ask: async () => true },
  )
  const agent = startRun()
  const all = (filter: object = {}) => (
    { recordKinds: ['block', 'card', 'connection', 'mod-instance'], limit: 200, byteLimit: 262_144, ...filter }) as NormalizedProfileQuery
  return {
    profile, agent, startRun, request, revisionNow, all,
    read: (filter?: object) => agent.query(all(filter)),
    write: async (...commands: Command[]) => agent.applyAgentCommandBatch!(request(await revisionNow(), commands)),
    async person(...commands: Command[]) {
      const applied = await profile.service.applyAgentCommandBatch!(request(await revisionNow(), commands))
      if (!applied.ok) throw new Error(applied.message)
      return applied.value
    },
    async saved(recordId: string) {
      const page = await profile.service.query({ recordIds: [recordId], limit: 1, byteLimit: 262_144 })
      return page.ok ? page.value.items[0]?.payload as Record<string, unknown> | undefined : undefined
    },
  }
}

const refused = (...names: string[]) => ({
  ok: false, code: 'conflict', retryable: true, currentRevision: expect.any(Number),
  message: expect.stringMatching(new RegExp(`The text of ${names.join(', ')} is not.*Read it again`)),
})

const lens = (title: string) => ({ ...createSeedMod('switch', { createId: (role, ordinal) => `${role}-${ordinal}` }), title })
const addLens: Command = { name: 'mod-instance.create', payload: { position: { x: 0, y: 8000 }, mod: lens('Lens') } }
const addTemplate: Command = { name: 'mod-template.create', payload: { templateId: 'template', mod: createSeedMod('slider', { createId: (role, ordinal) => `template-${role}-${ordinal}` }) } }
const stamp: Command = { name: 'mod-instance.stamp', payload: { templateId: 'template', expectedTemplateVersion: 1, position: { x: 0, y: 12_000 } } }
const configure = (cardId: string, mod: object): Command => ({ name: 'mod-instance.configure', payload: { cardId, mod } })
const color = (card: object, preset = 'coral'): Command => ({ name: 'card.set-identity', payload: { card, identity: { preset, fill: 'soft' } } })

type Reply = Awaited<ReturnType<NonNullable<ProfileGatewaySessionService['applyAgentCommandBatch']>>>
function cardOf(reply: Reply): string {
  if (!reply.ok) throw new Error(reply.message)
  return (reply.value.commandResults[0] as { cardId: string }).cardId
}
function namedReads(reply: Reply): Array<Record<string, unknown>> {
  if (reply.ok) throw new Error('The change was not refused')
  return reply.message.split('with exactly ').slice(1).map(part => JSON.parse(part.slice(0, part.lastIndexOf('}') + 1)))
}
async function doNamedReads(service: ProfileGatewaySessionService, reply: Reply) {
  let pages = 0
  let revision: number | undefined
  for (const named of namedReads(reply)) {
    let cursor: string | undefined
    do {
      const answer = await executeProfileGatewayRequest(service, {
        version: 1, requestId: 'read', operation: 'graph.query', params: { ...named, ...(cursor === undefined ? {} : { cursor }) },
      })
      if (!answer.ok) throw new Error(answer.error.message)
      const page = answer.result as { revision: number; nextCursor?: string }
      revision ??= page.revision
      cursor = page.nextCursor
      pages += 1
    } while (cursor !== undefined)
  }
  return { pages, revision: revision! }
}

describe('Text that a run knows', () => {
  it('refuses old text that comes with a fresh revision until the run reads the Card again', async () => {
    const { read, write, person, saved } = openRun()
    await read()
    await person(update('main-1', { body: 'Plan the launch in May' }))
    expect(await write(update('main-1', { body: 'Agent plan' }))).toMatchObject(refused('Card main-1'))
    expect(await write(update('main-1', { body: 'Agent plan' }))).toMatchObject(refused('Card main-1'))
    expect(await saved('main-block-1')).toMatchObject({ text: 'Plan the launch in May' })
    await read()
    expect(await write(update('main-1', { body: 'Agent plan in May' }))).toMatchObject({ ok: true })
  })

  it('lets the run write when the person changed only another Card', async () => {
    const { read, write, person } = openRun()
    await read()
    await person(update('main-2', { body: 'Another budget' }))
    expect(await write(update('main-1', { body: 'Agent plan' }))).toMatchObject({ ok: true })
  })

  it.each([
    ['a Note', update('main-1', { body: 'x' }), 'Card main-1'],
    ['one part of a Note', update('main-1', { blockId: 'main-block-1', text: 'x' }), 'Card main-1'],
    ['the name of a Group', update('group', { groupTitle: 'x' }), 'Card group'],
    ['the prompt of a Group', update('group', { compressionPrompt: 'x' }), 'Card group'],
    ['the topic of a Conversation', update('talk', { topic: 'x' }), 'Card talk'],
    ['the reason of an Avoid Connection', meaning({ reason: 'x' }), 'Connection avoid'],
  ])('refuses to replace %s that the run never read', async (_name, command, named) => {
    const { read, write } = openRun()
    expect(await write(command)).toMatchObject(refused(named))
    await read()
    expect(await write(command)).toMatchObject({ ok: true })
  })

  it.each([
    ['the Card without its text', { recordKinds: ['card'] }],
    ['the text field left out', { projection: ['id', 'title'] }],
    ['a page that ends before it', { recordKinds: ['block'], limit: 1 }],
    ['another part of it', { recordIds: ['part-2'] }],
  ])('does not count a partial read as the full text: %s', async (_name, filter) => {
    const { read, write } = openRun()
    expect(await read(filter)).toMatchObject({ ok: true })
    expect(await write(update('parts', { body: 'x' }))).toMatchObject(refused('Card parts'))
  })

  it('still knows a text after a later read that leaves the text out', async () => {
    const { read, write } = openRun()
    await read()
    await read({ projection: ['id'] })
    expect(await write(update('main-1', { body: 'x' }), meaning({ reason: 'x' }))).toMatchObject({ ok: true })
  })

  it('lets the run change a part that it read when it did not read the other part', async () => {
    const { read, write, saved } = openRun()
    await read({ recordIds: ['part-2'] })
    expect(await write(update('parts', { blockId: 'part-2', text: 'Changed' }))).toMatchObject({ ok: true })
    expect(await saved('part-1')).toMatchObject({ text: 'One' })
  })

  it('checks only the text that a change replaces', async () => {
    const { read, write, person, saved } = openRun()
    expect(await write(update('talk', { conversationTurns: 6 }))).toMatchObject({ ok: true })
    await read()
    await person(update('group', { groupTitle: 'New name' }))
    expect(await write(update('group', { compressionPrompt: 'Longer' }))).toMatchObject({ ok: true })
    expect(await write(update('group', { compressionPrompt: 'x', groupTitle: 'x' }))).toMatchObject(refused('Card group'))
    expect(await saved('group')).toMatchObject({ title: 'New name', compressionPrompt: 'Longer' })
  })

  it.each([
    ['a Note', create('note', { body: 'Agent text' }), { body: 'x' }],
    ['a Note without text', create('note', {}), { body: 'x' }],
    ['a Group', create('group', { groupTitle: 'Agent', compressionPrompt: 'Agent' }), { groupTitle: 'x', compressionPrompt: 'x' }],
    ['a Conversation', create('conversation', { topic: 'Agent', conversationStyle: 'debate', conversationTurns: 4 }), { topic: 'x' }],
  ])('knows %s that the run made, until the person changes it', async (_name, made, fields) => {
    const { write, person } = openRun()
    const added = await write(made)
    if (!added.ok) throw new Error(added.message)
    const { cardId } = added.value.commandResults[0] as { cardId: string }
    expect(await write(update(cardId, fields))).toMatchObject({ ok: true })
    await person(update(cardId, Object.fromEntries(Object.keys(fields).map(name => [name, 'Typed']))))
    expect(await write(update(cardId, fields))).toMatchObject(refused(`Card ${cardId}`))
  })

  it('knows what it wrote last when one change replaces a text twice', async () => {
    const { read, write } = openRun()
    await read()
    expect(await write(update('main-1', { body: 'First' }), update('main-1', { body: 'Second' }))).toMatchObject({ ok: true })
    expect(await write(update('main-1', { body: 'Third' }))).toMatchObject({ ok: true })
  })

  it('changes nothing when one of many texts is old, and names it', async () => {
    const { read, write, person, saved } = openRun()
    await read()
    await person(update('main-2', { body: 'Typed' }))
    expect(await write(update('main-1', { body: 'x' }), update('main-2', { body: 'x' }), create('note', { body: 'x' }))).toMatchObject(refused('Card main-2'))
    expect(await saved('main-block-1')).toMatchObject({ text: 'Plan the launch' })
  })

  it('checks every text when a change replaces more than one query can name', async () => {
    const extra = Array.from({ length: 20 }, (_, index) => `extra-${String(index).padStart(2, '0')}`)
    const { read, write, person } = openRun(main => ({ ...main, cards: [...main.cards, ...extra.map((id, index) => (
      { id, kind: 'note' as const, position: { x: index * 400, y: 900 }, blocks: [{ id: `${id}-block`, text: 'a'.repeat(30_000) }] }
    ))] }))
    for (const id of extra) await read({ recordKinds: ['block'], parentIds: [id] })
    await person(update('extra-19', { body: 'Typed' }))
    await person(update('extra-12', { body: 'Typed' }))
    expect(await write(...extra.map(id => update(id, { body: 'x' })))).toMatchObject(refused('Card extra-12', 'Card extra-19'))
  })

  it('answers a repeat of an accepted change with its first answer, also from a new run', async () => {
    const { read, agent, startRun, request, revisionNow, write, person, saved } = openRun()
    await read()
    const change = request(await revisionNow(), [update('main-1', { body: 'Agent plan' })])
    const first = await agent.applyAgentCommandBatch!(change)
    if (!first.ok) throw new Error(first.message)
    await person(update('main-1', { body: 'Typed' }))
    for (const run of [agent, startRun()]) {
      expect(await run.applyAgentCommandBatch!(change)).toMatchObject({ ok: true, value: { replayed: true, commitId: first.value.commitId } })
    }
    expect(await write(update('main-1', { body: 'Agent plan, longer' }))).toMatchObject(refused('Card main-1'))
    expect(await saved('main-block-1')).toMatchObject({ text: 'Typed' })
  })

  it('does not take a repeat for the last text that it read', async () => {
    const { read, agent, request, revisionNow, write, person } = openRun()
    await read()
    const change = request(await revisionNow(), [update('main-1', { body: 'Agent plan' })])
    await agent.applyAgentCommandBatch!(change)
    await person(update('main-1', { body: 'Typed' }))
    await read()
    await agent.applyAgentCommandBatch!(change)
    expect(await write(update('main-1', { body: 'Typed, and more' }))).toMatchObject({ ok: true })
  })

  it('starts a new run without the texts of the last run', async () => {
    const { read, startRun, request, revisionNow } = openRun()
    await read()
    expect(await startRun().applyAgentCommandBatch!(request(await revisionNow(), [update('main-1', { body: 'x' })]))).toMatchObject(refused('Card main-1'))
  })

  it('refuses a preview of old text, and does not take a preview for a change', async () => {
    const { read, agent, request, revisionNow, write } = openRun()
    const preview = async () => agent.applyAgentCommandBatch!(request(await revisionNow(), [update('main-1', { body: 'x' })], { dryRun: true }))
    expect(await preview()).toMatchObject(refused('Card main-1'))
    await read()
    expect(await preview()).toMatchObject({ ok: true })
    expect(await preview()).toMatchObject({ ok: true })
    expect(await write(update('main-1', { body: 'x' }))).toMatchObject({ ok: true })
  })

  it('keeps the newest text when an older read ends later', async () => {
    const { profile, startRun, request, revisionNow, all, person } = openRun()
    let release = () => undefined as void
    let holdNext = true
    const run = startRun({ query: async (asked) => {
      const page = await profile.service.query(asked)
      if (holdNext) {
        holdNext = false
        await new Promise<void>((resolve) => { release = resolve })
      }
      return page
    } })
    const late = run.query(all())
    await vi.waitFor(() => expect(holdNext).toBe(false))
    await person(update('main-1', { body: 'Typed' }))
    await run.query(all())
    release()
    await late
    expect(await run.applyAgentCommandBatch!(request(await revisionNow(), [update('main-1', { body: 'Typed, and more' })]))).toMatchObject({ ok: true })
  })

  it.each(['status', 'query', 'applyAgentCommandBatch'] as const)('writes over nothing that is typed just before its %s step ends', async (step) => {
    const { profile, startRun, request, revisionNow, all, person, saved } = openRun()
    let typing = false
    const typedBefore = <Asked, Answer>(name: string, invoke: (asked: Asked) => Promise<Answer>) => async (asked: Asked) => {
      const early = name === 'status' ? await invoke(asked) : undefined
      if (typing && name === step) {
        typing = false
        await person(update('main-1', { body: 'Typed' }))
      }
      return early ?? invoke(asked)
    }
    const run = startRun({
      status: () => typedBefore('status', profile.service.status)(undefined),
      query: typedBefore('query', profile.service.query),
      applyAgentCommandBatch: typedBefore('applyAgentCommandBatch', profile.service.applyAgentCommandBatch!),
    })
    await run.query(all())
    const change = request(await revisionNow(), [update('main-1', { body: 'Agent plan' })])
    typing = true
    const answer = await run.applyAgentCommandBatch!(change)
    expect(typing).toBe(false)
    expect(answer).toMatchObject({ ok: false, code: 'conflict', currentRevision: await revisionNow() })
    expect(await saved('main-block-1')).toMatchObject({ text: 'Typed' })
  })

  it('refuses a revision that does not exist yet, so that letters saved next cannot make it true', async () => {
    const { profile, startRun, request, revisionNow, person, saved } = openRun()
    const run = startRun({ applyAgentCommandBatch: async (asked) => {
      await person(update('main-1', { body: 'Typed' }))
      return profile.service.applyAgentCommandBatch!(asked)
    } })
    const early = request(await revisionNow() + 1, [update('main-1', { body: 'Agent plan' })])
    expect(await run.applyAgentCommandBatch!(early)).toMatchObject({ ok: false, code: 'conflict' })
    expect(await saved('main-block-1')).toMatchObject({ text: 'Plan the launch' })
  })

  it('does not write over the settings of a Mod that the person moved', async () => {
    const { write, person, read } = openRun()
    const mod = (title: string) => ({ ...createSeedMod('switch', { createId: (role, ordinal) => `${role}-${ordinal}` }), title })
    const added = await write({ name: 'mod-instance.create', payload: { position: { x: 0, y: 8000 }, mod: mod('Agent') } })
    if (!added.ok) throw new Error(added.message)
    const { cardId } = added.value.commandResults[0] as { cardId: string }
    const configure = (label: string) => ({ name: 'mod-instance.configure', payload: { cardId, mod: mod(label) } })
    expect(await write(configure('Agent 2'))).toMatchObject({ ok: true })
    expect(await write(configure('Agent 3'))).toMatchObject({ ok: true })
    await person(configure('Typed'))
    expect(await write(configure('Agent 4'))).toMatchObject(refused(`Card ${cardId}`))
    await read()
    expect(await write(configure('Agent 4'))).toMatchObject({ ok: true })
  })

  it('does not write over a reason that the person changed, and does not show a hidden one', async () => {
    const { agent, write, person, saved } = openRun()
    expect(await agent.agentCardNeighbors!({ ideaId: 'idea-main', card: 'main-1', limit: 10, byteLimit: 65_536 })).toMatchObject({ ok: true })
    await person(meaning({ reason: 'Typed' }))
    expect(await write(meaning({ reason: 'Agent' }))).toMatchObject(refused('Connection avoid'))
    expect(await saved('avoid')).toMatchObject({ reason: 'Typed' })
    expect(await write(meaning({ strength: 'weak' }))).toMatchObject({ ok: true })
    await agent.agentCardNeighbors!({ ideaId: 'idea-main', card: 'main-1', limit: 10, byteLimit: 65_536 })
    expect(await write(meaning({ reason: ' Agent ' }))).toMatchObject({ ok: true })
    expect(await write(meaning({ reason: 'Agent 2' }))).toMatchObject({ ok: true })
    expect(await write({ name: 'connection.update-meaning', payload: { connectionId: 'hidden', reason: 'New' } })).toMatchObject({ ok: true })
  })

  it('keeps a text that is too long for the run to read in full', async () => {
    const { write } = openRun(main => ({ ...main, cards: main.cards.map(card => (
      card.id === 'main-1' ? { ...card, blocks: [{ ...card.blocks[0]!, text: 'a'.repeat(300_000) }] } : card
    )) }))
    expect(await write(update('main-1', { body: 'x' }))).toMatchObject({ ok: false, code: 'capability-denied', message: expect.stringContaining('too long') })
  })

  it('gets a revision with every text that it reads', async () => {
    const { agent, all, revisionNow } = openRun()
    const revision = await revisionNow()
    for (const read of [
      agent.query(all()), agent.query(all({ recordKinds: undefined, recordIds: ['main-block-1'], limit: 1 })),
      agent.agentCardNeighbors!({ ideaId: 'idea-main', card: 'main-1', limit: 10, byteLimit: 65_536 }),
    ]) expect(await read).toMatchObject({ ok: true, value: { revision } })
  })

  it.each([
    ['the text of a Note', () => update('main-1', { body: 'x' }), { recordKinds: ['block'], parentIds: ['main-1'], projection: ['text'] }],
    ['a named part of a Note', () => update('parts', { blockId: 'part-2', text: 'x' }), { recordKinds: ['block'], parentIds: ['parts'], projection: ['text'] }],
    ['the topic of a Conversation', () => update('talk', { topic: 'x' }), { recordKinds: ['block'], parentIds: ['talk'], projection: ['text'] }],
    ['the name of a Group', () => update('group', { groupTitle: 'x' }), { recordKinds: ['card'], recordIds: ['group'], projection: ['title'] }],
    ['the prompt of a Group', () => update('group', { compressionPrompt: 'x' }), { recordKinds: ['card'], recordIds: ['group'], projection: ['compressionPrompt'] }],
    ['the reason of an Avoid Connection', () => meaning({ reason: 'x' }), { recordKinds: ['connection'], recordIds: ['avoid'], projection: ['polarity', 'reason'] }],
    ['the settings of a Mod', (mod: string) => configure(mod, lens('x')), { recordKinds: ['mod-instance'], projection: ['mod'] }],
  ])('names the read that helps for %s', async (_name, change, named) => {
    const { agent, request, person } = openRun()
    const mod = (await person(addLens)).commandResults[0] as { cardId: string }
    const send = (revision: number) => agent.applyAgentCommandBatch!(request(revision, [change(mod.cardId)]))
    const status = await agent.status()
    if (!status.ok) throw new Error(status.message)
    const first = await send(status.value.revision)
    expect(first).toMatchObject({ ok: false, code: 'conflict' })
    expect(namedReads(first)).toEqual([{ limit: 200, byteLimit: 262_144, ...named, ...(named.recordKinds[0] === 'mod-instance' ? { parentIds: [mod.cardId] } : {}) }])
    const { revision } = await doNamedReads(agent, first)
    expect(await send(revision)).toMatchObject({ ok: true })
  })

  it('names reads that help for many texts of different kinds at once', async () => {
    const extra = Array.from({ length: 20 }, (_, index) => `extra-${index}`)
    const { agent, write, request } = openRun((main) => {
      const board = manyCards(main)
      return { ...board, cards: [...board.cards, ...extra.map((id, index) => (
        { id, kind: 'note' as const, position: { x: index * 400, y: 900 }, blocks: [{ id: `${id}-block`, text: 'a'.repeat(30_000) }] }
      ))] }
    })
    const change = [...extra.map(id => update(id, { body: 'x' })), update('group', { groupTitle: 'x', compressionPrompt: 'x' }), meaning({ reason: 'x' })]
    const first = await write(...change)
    expect(namedReads(first).map(({ projection }) => projection)).toEqual([['text'], ['text'], ['compressionPrompt', 'title'], ['polarity', 'reason']])
    const { pages, revision } = await doNamedReads(agent, first)
    expect(pages).toBeGreaterThan(4)
    expect(await agent.applyAgentCommandBatch!(request(revision, change))).toMatchObject({ ok: true })
  })

  it('names only the texts that the run does not know', async () => {
    const { read, write, person } = openRun()
    await read()
    await person(update('main-2', { body: 'Typed' }))
    expect(namedReads(await write(update('main-1', { body: 'x' }), update('main-2', { body: 'x' })))).toMatchObject([{ parentIds: ['main-2'] }])
  })

  it('finds the first part of a Note by its place, in any order of the answer', async () => {
    const { profile, startRun, request, revisionNow, all } = openRun()
    const run = startRun({ query: async (asked) => {
      const page = await profile.service.query(asked)
      return page.ok ? { ok: true, value: { ...page.value, items: [...page.value.items].reverse() } } : page
    } })
    const write = async () => run.applyAgentCommandBatch!(request(await revisionNow(), [update('parts', { body: 'x' })]))
    await run.query(all({ recordIds: ['part-2'] }))
    expect(await write()).toMatchObject(refused('Card parts'))
    await run.query(all({ recordIds: ['part-1'] }))
    expect(await write()).toMatchObject({ ok: true })
  })

  it('takes the revision of its last change for the next change', async () => {
    const { read, agent, request, revisionNow } = openRun()
    await read()
    let revision = await revisionNow()
    for (const body of ['First', 'Second', 'Third']) {
      const changed = await agent.applyAgentCommandBatch!(request(revision, [update('main-1', { body })]))
      if (!changed.ok) throw new Error(changed.message)
      revision = changed.value.revision
    }
  })

  it.each([
    ['a Mod that it stamped', async (write: (...commands: Command[]) => Promise<Reply>) => cardOf(await write(stamp))],
    ['a Mod that it made and then colored', async (write: (...commands: Command[]) => Promise<Reply>) => {
      const cardId = cardOf(await write(addLens))
      return cardOf(await write(color({ cardId })))
    }],
  ])('knows %s, until the person changes it', async (_name, make) => {
    const { profile, write, person } = openRun()
    await person(addTemplate)
    const cardId = await make(write)
    const now = async () => {
      const page = await profile.service.query({ recordKinds: ['mod-instance'], parentIds: [cardId], limit: 1, byteLimit: 65_536 })
      if (!page.ok) throw new Error(page.message)
      return (page.value.items[0]!.payload as unknown as { mod: object }).mod
    }
    expect(await write(configure(cardId, { ...await now(), title: 'Agent' }))).toMatchObject({ ok: true })
    expect(await write(color({ cardId }, 'mint'))).toMatchObject({ ok: true })
    expect(await write(configure(cardId, { ...await now(), title: 'Agent 2' }))).toMatchObject({ ok: true })
    await person(configure(cardId, { ...await now(), title: 'Typed' }))
    expect(await write(color({ cardId }, 'sky'))).toMatchObject({ ok: true })
    expect(await write(configure(cardId, { ...await now(), title: 'Agent 3' }))).toMatchObject(refused(`Card ${cardId}`))
  })

  it.each([
    ['colored', (cardId: string) => color({ cardId })],
    ['stamped', () => stamp],
  ])('does not take what the person changed just after for a Mod that it %s', async (_name, change) => {
    const { profile, startRun, request, revisionNow, person } = openRun()
    await person(addTemplate)
    const run = startRun({ applyAgentCommandBatch: async (asked) => {
      const applied = await profile.service.applyAgentCommandBatch!(asked)
      if (asked.commands[0]!.name !== 'card.set-identity' && asked.commands[0]!.name !== 'mod-instance.stamp') return applied
      const cardId = cardOf(applied)
      const page = await profile.service.query({ recordKinds: ['mod-instance'], parentIds: [cardId], limit: 1, byteLimit: 65_536 })
      if (!page.ok) throw new Error(page.message)
      await person(configure(cardId, { ...(page.value.items[0]!.payload as unknown as { mod: object }).mod, title: 'Typed' }))
      return applied
    } })
    const send = async (command: Command) => run.applyAgentCommandBatch!(request(await revisionNow(), [command]))
    const cardId = cardOf(await send(change(cardOf(await send(addLens)))))
    expect(await send(configure(cardId, lens('Agent')))).toMatchObject(refused(`Card ${cardId}`))
  })

  it('still answers an accepted change when the read after it fails', async () => {
    const { profile, startRun, request, revisionNow, person } = openRun()
    await person(addTemplate)
    let accepted = false
    const run = startRun({
      query: async asked => accepted ? Promise.reject(new Error('gone')) : profile.service.query(asked),
      applyAgentCommandBatch: async (asked) => {
        const applied = await profile.service.applyAgentCommandBatch!(asked)
        accepted = true
        return applied
      },
    })
    expect(await run.applyAgentCommandBatch!(request(await revisionNow(), [stamp]))).toMatchObject({ ok: true })
  })

  it('leaves the answer about a Card that is not there to the Profile', async () => {
    const { write } = openRun()
    expect(await write(update('missing', { body: 'x' }))).toMatchObject({ ok: false, code: 'not-found' })
  })

  it('forgets every text when the run ends', async () => {
    const { profile, all } = openRun()
    const server = createBoardToolsServer({ openService: () => ({ ok: true, value: profile.service }) })
    cleanups.push(server.close)
    const tools = (await server.open({ ideaId: 'idea-main', client: 'codex', ask: async () => true }))!
    const answer = await fetch(tools.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${tools.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'graph_query', arguments: all() } }),
    })
    expect(await answer.text()).toContain('Plan the launch')
    const { knownText } = memories.at(-1)!
    const item = { kind: 'block' as const, recordId: 'main-block-1', payload: { text: 'Plan the launch' } }
    expect(knownText.isCurrent(item, 'text')).toBe(true)
    await tools.close()
    expect(knownText.isCurrent(item, 'text')).toBe(false)
  })
})
