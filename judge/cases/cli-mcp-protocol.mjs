import { readFileSync, existsSync } from 'node:fs'
import { MODS, batchOf, call, importHarbour, openApp, openTerminal, plainCli, view } from '../lib/cli-mcp.mjs'
import { installClient, installFakes, plan, said, startSession } from '../lib/cli-mcp-client.mjs'
import { until } from '../lib/world.mjs'

const hello = (version) => ({ jsonrpc: '2.0', id: 'hello', method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'judge', version: '1' } } })
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' }
const byId = (list) => [...list].map(said).sort((a, b) => String(a.id).localeCompare(String(b.id), 'en', { numeric: true }))

const commandsFor = (h) => {
  const on = (cardId) => ({ cardId })
  const wire = h.records.find(({ kind }) => kind === 'connection').recordId
  const mod = (id, spec) => ({ kind: spec.kind, title: spec.title, accent: '#b45309', treatOverride: null, state: { ...spec.state, items: spec.state.items.map((item, index) => ({ id: `${id}-${index}`, ...item })) } })
  const { idea: ideaId } = h
  return {
    'card.create': { ideaId, kind: 'note', body: 'From MCP', position: { x: 0, y: 2000 } }, 'card.update-content': { ideaId, cardId: h.note, body: 'MCP text' }, 'connection.create': { ideaId, from: on(h.note), to: on(h.talk), strength: 'weak' }, 'connection.update-meaning': { ideaId, connectionId: wire, strength: 'weak' }, 'connection.delete': { ideaId, connectionId: wire },
    'mod-template.create': { templateId: 'template-mcp', mod: mod('t', MODS.slider) }, 'mod-instance.stamp': { ideaId, templateId: 'template-mcp', expectedTemplateVersion: 1, position: { x: 900, y: 2000 } }, 'mod-template.update': { templateId: 'template-mcp', expectedTemplateVersion: 1, mod: { ...mod('t', MODS.slider), title: 'UPDATED' } }, 'mod-template.delete': { templateId: 'template-mcp', expectedTemplateVersion: 2 },
    'idea.create': { name: 'From MCP' }, 'ask.set-model': { ideaId, card: on(h.ask), model: 'openai/gpt-5.6-luna' }, 'card.set-identity': { ideaId, card: on(h.note), identity: { preset: 'sky', fill: 'body' } }, 'cards.arrange': { ideaId, frames: [{ card: on(h.note), position: { x: 20, y: 20 } }] }, 'cards.reorder-layer': { ideaId, cards: [on(h.note)], direction: 'front' }, 'group.membership.set': { ideaId, card: on(h.member), group: null },
    'output.choose-version': { ideaId, outputId: h.output, versionId: h.versions[0] }, 'output.set-accepted': { ideaId, outputId: h.output, versionId: h.versions[2], accepted: true }, 'mod-instance.create': { ideaId, position: { x: 1800, y: 2000 }, mod: mod('i', MODS.switch) }, 'mod-instance.configure': (made) => ({ ideaId, cardId: made, mod: { ...mod('i', MODS.switch), title: 'CONFIGURED' } }), 'mod-instance.delete': (made) => ({ ideaId, cardId: made }), 'card.delete': { ideaId, cardId: h.picture }, 'idea.activate': (_, idea) => ({ ideaId: idea }),
  }
}

const TOOLS = (h) => ({
  'profile.status': [{}, { extra: 1 }], 'profile.capabilities': [{}, { extra: 1 }], 'idea.list': [{}, { limit: 0 }], 'graph.query': [{ ownerIds: [`board:${h.idea}`], limit: 2 }, {}], 'record.get': [{ recordId: h.note }, {}], 'mod-template.list': [{ limit: 2 }, { limit: 'many' }],
  'agent.capabilities': [{}, { extra: 1 }], 'graph.neighbors': [{ ideaId: h.idea, card: h.ask }, { ideaId: h.idea }], 'graph.bounds': [{ ideaId: h.idea }, { cards: [] }], 'changes.list': [{ limit: 3 }, { since: -1 }], 'result.inspect': [{ ideaId: h.idea, resultCardId: h.result }, { ideaId: h.idea, resultCardId: h.note }], 'command.batch': [undefined, {}],
})

async function tools(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const session = startSession(world)
  record('hello', await session.ask(hello('2025-06-18')))
  session.send(ready)
  record('tools', await session.ask({ jsonrpc: '2.0', id: 'tools', method: 'tools/list' }))
  for (const [name, [good, bad]] of Object.entries(TOOLS(h))) {
    if (good) record(`open, ${name}`, said(await session.ask(call(`good ${name}`, name, good))))
    record(`open, ${name}, bad input`, said(await session.ask(call(`bad ${name}`, name, bad))))
  }
  let revision = (await session.ask(call('status', 'profile.status'))).result.structuredContent.result.revision
  let made
  let idea
  const batch = async (name, body) => { const reply = said(await session.ask(call(name, 'command.batch', body))); record(name, reply); return reply.result?.answer ?? reply }
  const all = commandsFor(h)
  for (const [name, given] of Object.entries(all)) {
    if (name === 'mod-template.update' || name === 'mod-template.delete') await world.advance()
    const body = batchOf(revision, `mcp-${name}`, [[name, typeof given === 'function' ? given(made, idea) : given]])
    if (['card.create', 'card.delete'].includes(name)) await batch(`dry run ${name}`, { ...body, dryRun: true })
    const reply = await batch(`apply ${name}`, body)
    if (!reply.ok) continue
    revision = reply.result.revision
    const [result] = reply.result.commandResults
    if (name === 'mod-instance.create') made = result.cardId
    if (name === 'idea.create') idea = result.ideaId
    if (name === 'card.create') {
      await batch('replay', body)
      await batch('same key, other content', { ...body, commands: [{ ...body.commands[0], payload: { ...body.commands[0].payload, body: 'Different' } }] })
      await batch('stale revision', { ...body, idempotencyKey: 'stale' })
    }
  }
  record('end', await session.end())
  record('other Board', await world.screen())

  const moving = startSession(world, [])
  record('moving, open', said(await moving.ask(call('m1', 'profile.status'))))
  await world.close()
  record('moving, closed', said(await moving.ask(call('m2', 'profile.status'))))
  const status = moving.replies.at(-1).result.structuredContent.result
  record('moving, write while closed', said(await moving.ask(call('m3', 'command.batch', batchOf(status.revision, 'moved', [['card.update-content', { ideaId: h.idea, cardId: h.note, body: 'Written while closed' }]])))))
  await openApp(world)
  record('moving, open again', said(await moving.ask(call('m4', 'profile.status'))))
  record('moving, reads its write', said(await moving.ask(call('m5', 'graph.query', { parentIds: [h.note] }))))
  record('moving, end', await moving.end())
  await world.close()

  const closed = startSession(world)
  for (const name of ['graph.query', 'result.inspect', 'changes.list', 'graph.bounds', 'agent.capabilities']) record(`closed, ${name}`, said(await closed.ask(call(`closed ${name}`, name, TOOLS(h)[name][0]))))
  record('closed, bad input', said(await closed.ask(call('closed bad', 'graph.query', {}))))
  record('closed, end', await closed.end())
  record('profile', world.dump())
}

async function protocol(world, record) {
  await world.cli(['--version'])
  for (const flag of ['--help', '-h']) record(`mcp ${flag}`, view(world, await plainCli(world, ['mcp', flag])))
  record('nothing sent', view(world, await world.cli(['mcp'])))
  await openApp(world)
  for (const version of ['2025-06-18', '2024-11-05', '1999-01-01']) {
    const session = startSession(world)
    record(`hello ${version}`, await session.ask(hello(version)))
    record(`end ${version}`, await session.end())
  }
  const session = startSession(world)
  record('tools before hello', (await session.ask({ jsonrpc: '2.0', id: 'early', method: 'tools/list' })).result.tools.map(({ name }) => name))
  await session.ask(hello('2025-06-18'))
  session.send(ready)
  for (const [name, message] of Object.entries({ ping: { method: 'ping' }, resources: { method: 'resources/list' }, prompts: { method: 'prompts/list' }, 'unknown method': { method: 'nope' } })) record(name, await session.ask({ jsonrpc: '2.0', id: name, ...message }))
  for (const tool of ['nope', 'run.submit', 'run.status']) record(`tool ${tool}`, await session.ask(call(`tool ${tool}`, tool)))
  record('call without a name', await session.ask({ jsonrpc: '2.0', id: 'unnamed', method: 'tools/call', params: {} }))
  const broken = { 'broken json': '{"jsonrpc":\n', 'a list': '[]\n', 'no jsonrpc': '{"id":1,"method":"ping"}\n', 'invalid UTF-8': Buffer.from([0x7b, 0xff, 0x7d, 0x0a]), 'too long': `${JSON.stringify(call('long', 'profile.status', { pad: 'x'.repeat(512 * 1024) }))}\n`, 'empty line': '\n' }
  for (const [name, message] of Object.entries(broken)) {
    const before = session.replies.length
    session.send(message)
    await session.when(() => session.replies.length > before, name)
    record(name, session.replies.slice(before))
  }
  record('still usable', said(await session.ask(call('usable', 'idea.list'))))
  record('end', await session.end())
  await world.close()
  record('network', world.network)
}

async function order(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const { revision } = terminal
  const write = (id, key, text, at = revision) => call(id, 'command.batch', batchOf(at, key, [['card.create', { ideaId: idea, kind: 'note', body: text, position: { x: 0, y: 0 } }]]))
  const read = (id) => call(id, 'graph.query', { ownerIds: [`board:${idea}`], kinds: ['block'] })
  const texts = (list) => byId(list).map((reply) => reply.result?.answer?.result?.items?.map(({ payload }) => payload.text) ?? reply)
  const first = startSession(world)
  first.send(write(1, 'one', 'One'), read(2), write(3, 'two', 'Two'), write(4, 'three', 'Three', revision + 1), read(5))
  await first.when(() => first.replies.length === 5, 'five answers')
  record('order of answers', first.replies.map(({ id }) => id))
  record('open, one after another', texts(first.replies))
  record('open, end', await first.end())

  const second = startSession(world)
  second.send(write(1, 'four', 'Four', revision + 2), write(2, 'five', 'Five', revision + 3), { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2, reason: 'judge' } }, read(3))
  await second.when(() => second.replies.some(({ id }) => id === 3), 'the read')
  record('open, cancelled', texts(second.replies))
  record('open, cancelled, end', await second.end())
  await world.close()

  const now = (await terminal.status('status closed')).revision
  const third = startSession(world)
  third.send(write(1, 'six', 'Six', now), write(2, 'seven', 'Seven', now), read(3), '{"jsonrpc":"2.0","id":4')
  record('closed, end with calls waiting', await third.end())
  record('closed, answers', texts(third.replies.filter(({ id }) => id !== undefined)))
  record('closed, cut line', third.replies.filter(({ id }) => id === undefined))

  for (const signal of ['SIGTERM', 'SIGINT']) {
    const before = (await terminal.status(`status before ${signal}`)).revision
    const stopped = startSession(world)
    await stopped.ask(call('warm', 'profile.status'))
    stopped.send(write('late', `late-${signal}`, `Late ${signal}`, before))
    stopped.child.kill(signal)
    const { code, signal: by } = await stopped.ended
    record(`${signal}, end`, { code, by })
    await new Promise((done) => setTimeout(done, 3000))
    const after = JSON.parse((await world.cli(['graph', 'query', '--idea', idea, '--kind', 'block'])).stdout).result
    record(`${signal}, write is whole or absent`, (after.revision > before) === JSON.stringify(after.items).includes(`Late ${signal}`))
  }
  await openApp(world)
  record('board opens', await world.page.getByText('Six').count())
  await world.close()
}

async function panel(world, record) {
  await world.cli(['--version'])
  installFakes(world)
  const page = await openApp(world, { height: 1000 })
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByRole('navigation').getByRole('button', { name: 'Other apps', exact: true }).click()
  const button = (name) => settings.getByRole('button', { name, exact: true })
  const idle = () => until(async () => await button('Refresh').isEnabled() && !/Checking setup|Connecting|Testing/.test(await settings.innerText()), 'the panel to finish')
  const words = async () => (await settings.innerText()).replace(/\b\d+ms\b/, '<time>ms')
  const show = async (name) => { await idle(); record(name, await words()) }
  const calls = () => { const file = world.at('files', 'client-calls.jsonl'); return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [] }
  let seen = 0
  const newCalls = () => { const list = calls().slice(seen); seen += list.length; return list.map((item) => world.scrub(item)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) }
  const choose = (name) => settings.getByRole('radio', { name, exact: true }).or(settings.getByRole('tab', { name, exact: true })).or(button(name)).first().click()
  const refresh = async (name) => { await button('Refresh').click(); await show(name); record(`${name}, calls`, newCalls()) }
  await show('nothing installed')
  record('nothing installed, picture', await world.screen())
  for (const name of ['Codex', 'Cursor', 'Other MCP', 'Claude Code']) { await choose(name); await show(`chosen ${name}`) }
  for (const [name, label] of [['Claude Code', 'Copy command'], ['Codex', 'Copy command'], ['Cursor', 'Copy JSON'], ['Other MCP', 'Copy JSON']]) {
    await choose(name)
    await settings.getByRole('button', { name: label }).first().click()
    await settings.getByRole('button', { name: 'Copied' }).first().waitFor()
    record(`copied for ${name}`, await world.clipboard())
    await settings.getByRole('button', { name: 'Copied' }).first().waitFor({ state: 'detached' })
  }
  await choose('Claude Code')
  await button('Test connection').click()
  await show('test without a command')

  installClient(world, 'eido')
  await refresh('command installed')
  await button('Test connection').click()
  await show('test with a command')
  installClient(world, 'claude')
  installClient(world, 'codex')
  await refresh('clients installed')
  record('clients installed, picture', await world.screen())
  const connect = async (client, name, state) => {
    plan(world, client === 'Codex' ? 'codex' : 'claude', state)
    await choose(client)
    await refresh(`${client}, ${name}`)
    await settings.getByRole('button', { name: new RegExp(`^(Connect ${client}|Reconnect)$`) }).click()
    await show(`${client}, ${name}, connected`)
    record(`${client}, ${name}, connected, calls`, newCalls())
  }
  const entry = (command, args = 'mcp', more = []) => ['eido:', '  Scope: User config', '  Status: Connected', '  Type: stdio', `  Command: ${command}`, `  Args: ${args}`, ...more].join('\n')
  const json = (more) => JSON.stringify({ name: 'eido', enabled: true, transport: { type: 'stdio', command: 'C:\\Old\\eido.exe', args: ['mcp'], env: null, env_vars: [], cwd: null }, ...more })
  await connect('Claude Code', 'not registered', {})
  await button('Test connection').click()
  await show('test after connecting')
  await connect('Claude Code', 'old path', { entry: entry('C:\\Old\\eido.exe') })
  await connect('Claude Code', 'project scope', { entry: entry('C:\\Old\\eido.exe').replace('User config', 'Project config') })
  await connect('Claude Code', 'other command', { entry: entry('C:\\tools\\other.exe') })
  await connect('Claude Code', 'other arguments', { entry: entry('eido', 'serve') })
  await connect('Claude Code', 'disabled', { entry: entry('eido').replace('Connected', 'Disabled') })
  await connect('Claude Code', 'own environment', { entry: entry('C:\\Old\\eido.exe', 'mcp', ['  Environment:', '    TOKEN=fake']) })
  await connect('Claude Code', 'web server', { entry: 'eido:\n  Scope: User config\n  Type: http\n  URL: https://example.com/mcp' })
  await connect('Claude Code', 'check fails', { getFails: true })
  await connect('Claude Code', 'remove fails', { entry: entry('C:\\Old\\eido.exe'), removeFails: true })
  await connect('Claude Code', 'add fails', { addFails: 1 })
  await connect('Claude Code', 'add fails, old one restored', { entry: entry('C:\\Old\\eido.exe'), addFails: 1 })
  await connect('Claude Code', 'add and restore fail', { entry: entry('C:\\Old\\eido.exe'), addFails: 2 })
  await connect('Claude Code', 'added but not running', { afterAdd: entry('eido').replace('Connected', 'Failed to connect') })
  await connect('Claude Code', 'check is slow', { slow: true })
  await connect('Codex', 'not registered', {})
  await connect('Codex', 'old path', { entry: json() })
  await connect('Codex', 'disabled', { entry: json({ enabled: false }) })
  await connect('Codex', 'own time limit', { entry: json({ startup_timeout_sec: 30 }) })
  await connect('Codex', 'add fails, old one restored', { entry: json(), addFails: 1 })
  await button('Done').click()
  await world.close()
  record('network', world.network)
  record('desktop', world.desktop())
}

export default [
  { id: 'mcp-tools', area: 'cli-mcp', run: tools },
  { id: 'mcp-protocol', area: 'cli-mcp', run: protocol },
  { id: 'mcp-order-and-stop', area: 'cli-mcp', run: order },
  { id: 'settings-cli-mcp-panel', area: 'cli-mcp', run: panel },
]
