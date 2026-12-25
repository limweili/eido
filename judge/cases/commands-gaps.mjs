import { AGENT, MODS, batchOf, call, created, envelope, openApp, openTerminal, plainCli, view, writeInput } from '../lib/cli-mcp.mjs'
import { said, startSession } from '../lib/cli-mcp-client.mjs'
import { cutInside, many, splitCli } from '../lib/commands-gaps.mjs'

const proof = (world) => `--eido-profile-proof-root=${world.root}`
const read = async (world, args) => JSON.parse((await world.cli(args)).stdout).result

async function identity(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const both = { EIDO_AGENT_CLIENT: 'env-agent', EIDO_AGENT_SESSION_ID: 'env-session' }
  const flags = { client: ['--agent-client', 'flag-agent'], session: ['--agent-session', 'flag-session'] }
  const ways = {
    'flags over environment': [both, [...flags.client, ...flags.session]],
    'client flag only': [both, flags.client],
    'session flag only': [both, flags.session],
    'environment only': [both, []],
    'client in environment, session as flag': [{ EIDO_AGENT_CLIENT: 'env-agent' }, flags.session],
    'session in environment, client as flag': [{ EIDO_AGENT_SESSION_ID: 'env-session' }, flags.client],
    'client in environment only': [{ EIDO_AGENT_CLIENT: 'env-agent' }, []],
    'blank environment, flags': [{ EIDO_AGENT_CLIENT: '', EIDO_AGENT_SESSION_ID: ' ' }, [...flags.client, ...flags.session]],
    'blank environment only': [{ EIDO_AGENT_CLIENT: ' ', EIDO_AGENT_SESSION_ID: '' }, []],
    'too long environment': [{ EIDO_AGENT_CLIENT: 'e'.repeat(129), EIDO_AGENT_SESSION_ID: 'env-session' }, []],
    'nothing given': [{}, []],
    'lower case names': [{ eido_agent_client: 'low-agent', eido_agent_session_id: 'low-session' }, []],
  }
  const actors = async (name) => {
    const { items } = await read(world, ['changes', 'list', '--limit', '1'])
    record(name, items.map(({ actor, label, summary }) => ({ actor, label, summary })))
  }
  const route = async (where) => {
    await terminal.status(`${where}, status`)
    for (const [index, [way, [environment, options]]] of Object.entries(ways).entries()) {
      if (!world.page) await world.advance()
      const body = `${where}, ${way}`
      const result = await plainCli(world, ['card', 'create', '--idea', idea, '--kind', 'note', '--x', String(index * 400), '--y', where === 'open' ? '0' : '2000', '--body', body, '--expected-revision', String(terminal.revision), '--apply', proof(world), ...options], { environment })
      record(body, view(world, result))
      const reply = JSON.parse(result.stdout)
      if (!reply.ok) continue
      terminal.revision = reply.result.revision
      await actors(`${body}, saved change`)
      const card = created(reply.result)
      record(`${body}, saved card`, (await read(world, ['record', 'get', card])).items[0])
    }
    const batch = JSON.stringify(envelope('command.batch', batchOf(terminal.revision, `identity-${where}`, [['card.create', { ideaId: idea, kind: 'note', body: `${where} batch`, position: { x: 0, y: 4000 } }]])))
    const sent = await plainCli(world, ['batch', proof(world), ...flags.client, ...flags.session], { environment: both, input: batch })
    record(`${where}, batch`, view(world, sent))
    terminal.revision = JSON.parse(sent.stdout).result.revision
    await actors(`${where}, batch, saved change`)
    const map = writeInput(world, `identity-${where}.json`, JSON.stringify({ columns: [{ title: `${where} map`, ungroupedCards: [{ id: 'a', heading: 'A' }] }] }))
    const mapped = await plainCli(world, ['map', `@${map}`, '--idea', idea, '--expected-revision', String(terminal.revision), '--apply', proof(world), ...flags.client, ...flags.session], { environment: both })
    record(`${where}, map`, view(world, mapped))
    terminal.revision = JSON.parse(mapped.stdout).result.finalRevision
    await actors(`${where}, map, saved change`)
  }
  await route('open')
  await world.close()
  await route('closed')
  record('profile', world.dump())
}

async function largeBoard(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  let turn = 0
  const board = async (name, spots) => {
    const { result } = await terminal.change(`${name}, new Board`, ['idea', 'create', name])
    const idea = result.commandResults[0].ideaId
    const cards = []
    for (let from = 0; from < spots.length; from += 64) {
      const reply = await world.cli(['batch', ...AGENT], { input: JSON.stringify(envelope('command.batch', batchOf(terminal.revision, `large-${turn++}`, spots.slice(from, from + 64).map(([x, y], index) => ['card.create', { ideaId: idea, kind: 'note', body: `Note ${from + index}`, position: { x, y } }])))) })
      const answer = JSON.parse(reply.stdout)
      if (!answer.ok) throw new Error(`${name} was not made: ${reply.stdout}`)
      terminal.revision = answer.result.revision
      cards.push(...answer.result.commandResults.map(({ cardId }) => cardId))
    }
    return { idea, cards }
  }
  const row = await board('Row of 150', many(150, (index) => [index * 400, 0]))
  const shapes = {
    'Empty': [], 'One': [[-500, 700]],
    'Exactly 100': many(100, (index) => [index * 400, 0]),
    'One over 100': [...many(100, (index) => [index * 400, 0]), [-9000, -9000]],
    'Scattered 230': many(230, (index) => [((index * 7919) % 101 - 50) * 400, ((index * 104_729) % 97 - 48) * 300]),
    'Tall 130, last first': many(130, (index) => [0, (130 - index) * 300 - 20_000]),
  }
  const boards = { 'Row of 150': row }
  for (const [name, spots] of Object.entries(shapes)) boards[name] = await board(name, spots)
  const map = writeInput(world, 'large.json', JSON.stringify({ columns: [{ title: 'New', groups: [{ title: 'Kept apart', cards: [{ id: 'a', heading: 'A' }, { id: 'b', heading: 'B' }] }] }], connections: [{ from: 'a', to: 'b' }] }))
  const look = async (where) => {
    for (const [name, { idea, cards }] of Object.entries(boards)) {
      await terminal.read(`${where}, bounds of ${name}`, ['graph', 'bounds', '--idea', idea])
      if (cards.length > 1) await terminal.read(`${where}, bounds of the ends of ${name}`, ['graph', 'bounds', cards[0], cards.at(-1), '--idea', idea])
      await terminal.change(`${where}, map preview on ${name}`, ['map', `@${map}`, '--idea', idea], { mode: '--dry-run' })
    }
    await terminal.read(`${where}, bounds of an unknown Board`, ['graph', 'bounds', '--idea', 'idea-unknown'])
    await terminal.read(`${where}, bounds in a batch envelope`, ['batch', ...AGENT], { input: JSON.stringify(envelope('graph.bounds', { ideaId: row.idea })) })
  }
  await look('open')
  await terminal.change('open, map on Scattered 230', ['map', `@${map}`, '--idea', boards['Scattered 230'].idea])
  await terminal.read('open, bounds after the map', ['graph', 'bounds', '--idea', boards['Scattered 230'].idea])
  await world.close()
  await terminal.status('closed, status')
  await look('closed')
  await terminal.change('closed, map on Row of 150', ['map', `@${map}`, '--idea', row.idea])
  await terminal.read('closed, bounds after the map', ['graph', 'bounds', '--idea', row.idea])
  record('profile', world.dump())
}

const JAPANESE = '港は春に開きます。橋を直す。'
async function splitInput(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const scope = ['--idea', idea]
  const long = JAPANESE.repeat(2500)
  const note = created((await terminal.must('note', ['card', 'create', ...scope, '--kind', 'note', '--x', '0', '--y', '9000', '--body', 'Start'])))
  const ask = created((await terminal.must('ask', ['card', 'create', ...scope, '--kind', 'askAi', '--x', '600', '--y', '9000', '--body', 'Ask'])))
  const place = ['--x', '0', '--y', '0']
  const inputs = {
    'body': [['card', 'create', ...scope, '--kind', 'note', ...place, '--body', '-'], () => cutInside(JAPANESE, '春')],
    'body in single bytes': [['card', 'create', ...scope, '--kind', 'note', ...place, '--body', '-'], () => [...Buffer.from('港😀é')].map((byte) => Buffer.from([byte])), 60],
    'emoji body': [['card', 'create', ...scope, '--kind', 'note', ...place, '--body', '-'], () => cutInside('Ship 🚢 and family 👨‍👩‍👧.\r\nSecond line\r\n', '👩')],
    'long body': [['card', 'create', ...scope, '--kind', 'note', ...place, '--body', '-'], () => [Buffer.from(long)]],
    'update body': [['card', 'update', note, ...scope, '--body', '-'], () => cutInside(`更新 ${JAPANESE}`, '橋')],
    'topic': [['card', 'create', ...scope, '--kind', 'conversation', ...place, '--topic', '-'], () => cutInside(JAPANESE, '橋')],
    'group title': [['card', 'create', ...scope, '--kind', 'group', '--x', '3000', '--y', '3000', '--compression-prompt', 'x', '--group-title', '-'], () => cutInside('Größe der Häfen', 'ö')],
    'reason': [['connection', 'create', note, ask, ...scope, '--reason', '-'], () => cutInside('Потому что порт', 'п')],
    'spec': [['mod', 'create', ...scope, '--x', '5000', '--y', '0', '--spec', '-'], () => cutInside(JSON.stringify({ ...MODS.switch, title: '設定', treatment: 'Følg dem.' }), '定')],
    'frames': [['card', 'arrange', ...scope, '--frames', '-'], () => { const text = JSON.stringify([{ card: note, x: 40, y: 9040 }]); return [text.slice(0, 20), text.slice(20)] }],
    'map': [['map', '-', '--new-idea', '地図'], () => cutInside(JSON.stringify({ columns: [{ title: '港', ungroupedCards: [{ id: 'a', heading: JAPANESE }] }] }), '春')],
  }
  const run = async (name, args, pieces, wait) => {
    if (!world.page) await world.advance()
    const result = await splitCli(world, args, pieces, wait ? { wait } : {})
    record(name, view(world, result))
    const reply = JSON.parse(result.stdout)
    if (reply.ok) terminal.revision = reply.result.finalRevision ?? reply.result.revision
    return reply
  }
  const texts = async (name) => {
    const all = []
    for (let cursor; ;) {
      const page = await read(world, ['graph', 'query', ...scope, '--kind', 'block', '--limit', '200', '--byte-limit', '131072', ...(cursor ? ['--cursor', cursor] : [])])
      all.push(...page.items.map(({ payload }) => payload.text))
      cursor = page.nextCursor
      if (!cursor) break
    }
    record(name, { broken: all.filter((text) => text.includes('\ufffd')).length, texts: all.map((text) => (text.length > 200 ? { length: text.length, whole: text === long } : text)) })
  }
  const drive = async (where) => {
    for (const [name, [args, pieces, wait]] of Object.entries(inputs)) {
      const reply = await run(`${where}, ${name}`, [...args, '--expected-revision', String(terminal.revision), '--apply', '--idempotency-key', `${where}-${name}`, ...AGENT], pieces(), wait)
      if (name === 'reason' && reply.ok) await terminal.change(`${where}, remove the connection`, ['connection', 'delete', reply.result.commandResults[0].connectionIds[0], ...scope])
      if (name === 'update body') await terminal.change(`${where}, first text again`, ['card', 'update', note, ...scope, '--body', 'Start'])
      if (name === 'frames') await terminal.change(`${where}, first place again`, ['card', 'arrange', ...scope, '--frames', JSON.stringify([{ card: note, x: 0, y: 9000 }])])
    }
    const batch = JSON.stringify(envelope('command.batch', batchOf(terminal.revision, `split-${where}`, [['card.create', { ideaId: idea, kind: 'note', body: `Batch ${JAPANESE}`, position: { x: 0, y: 0 } }]])))
    await run(`${where}, batch`, ['batch', ...AGENT], cutInside(batch, '春'))
    await run(`${where}, bytes that are not text`, ['card', 'create', ...scope, '--kind', 'note', ...place, '--body', '-', '--expected-revision', String(terminal.revision), '--apply', '--idempotency-key', `${where}-raw`, ...AGENT], [Buffer.from([0x41, 0xe6]), Buffer.from([0x42, 0xff])])
    await run(`${where}, batch that is not text`, ['batch', ...AGENT], [Buffer.from(batch.replace('Batch', 'B\u00fe')).subarray(0, -40), Buffer.from([0xff, 0xfe])])
    await texts(`${where}, saved texts`)
  }
  await drive('open')
  const session = startSession(world)
  await session.ask({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'judge', version: '1' } } })
  session.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  const tools = (await session.ask({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools.map(({ name }) => name)
  record('MCP tools', tools)
  const message = `${JSON.stringify(call(3, 'command.batch', batchOf(terminal.revision, 'split-mcp', [['card.create', { ideaId: idea, kind: 'note', body: `MCP ${JAPANESE}`, position: { x: 0, y: 0 } }]])))}\n`
  const [head, tail] = cutInside(message, '橋')
  session.send(head)
  await new Promise((resolve) => setTimeout(resolve, 300))
  session.send(tail)
  await session.when(() => session.replies.some(({ id }) => id === 3), 'the split MCP write')
  record('MCP write in two pieces', said(session.replies.find(({ id }) => id === 3)))
  record('MCP end', await session.end())
  await texts('open, texts after MCP')
  await world.close()
  await terminal.status('closed, status')
  await drive('closed')
  record('profile', world.dump())
}

export default [
  { id: 'commands-agent-names', area: 'cli-mcp', run: identity },
  { id: 'commands-large-boards', area: 'cli-mcp', run: largeBoard },
  { id: 'commands-split-input', area: 'cli-mcp', run: splitInput },
]
