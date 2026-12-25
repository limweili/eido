import { rmSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { AGENT, MODS, batchOf, call, envelope, importHarbour, openApp, openTerminal, waitLonger, link, writeInput } from '../lib/cli-mcp.mjs'
import { said, startSession } from '../lib/cli-mcp-client.mjs'
import { many, on, openBatches } from '../lib/commands-gaps.mjs'
import { agentRequests, startFromAgent } from '../lib/commands-gaps-old.mjs'
import { run } from '../lib/world.mjs'

const HELPER = `using System;
using System.IO;
using System.Threading;
static class SpoiledHelper {
  static int Main() {
    string mode = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "spoiled-mode.txt"));
    if (mode == "leave") return 3;
    if (mode == "chatter") Console.Error.Write(new string('x', 200000));
    if (mode == "ready then leave") { Console.Error.Write("ready\\n"); Console.Error.Flush(); Thread.Sleep(1500); return 3; }
    Thread.Sleep(Timeout.Infinite);
    return 0;
  }
}`

async function noConnection(world, record) {
  waitLonger(world)
  const timers = JSON.parse(readFileSync(world.at('state', 'timers.json'), 'utf8'))
  await openApp(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  await world.close()
  const folder = world.at('host', 'resources', 'app', 'dist-electron')
  const helper = path.join(folder, 'eido-profile-live-gateway-helper.exe')
  const good = readFileSync(helper)
  const source = world.at('files', 'spoiled.cs')
  writeFileSync(source, HELPER)
  const spoiled = world.at('files', 'spoiled.exe')
  const built = await run(path.join(world.environment.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', `/out:${spoiled}`, source], { env: world.environment, cwd: world.home })
  if (built.code) throw new Error(`The spoiled helper did not build: ${built.stdout}`)
  writeFileSync(world.at('state', 'timers.json'), JSON.stringify({ ...timers, 5_000: 4_000 }))
  for (const mode of ['missing', 'leave', 'chatter', 'silent']) {
    if (mode === 'missing') rmSync(helper)
    else {
      writeFileSync(helper, readFileSync(spoiled))
      writeFileSync(path.join(folder, 'spoiled-mode.txt'), mode)
    }
    const page = await world.open({ waitFor: '', args: ['--disable-gpu', '--disable-partial-raster', '--disable-checker-imaging', '--disable-low-res-tiling'] })
    await page.getByRole('toolbar', { name: 'Canvas tools' }).waitFor()
    await world.settle()
    record(`${mode}, before the note`, await world.screen())
    await page.getByRole('button', { name: 'Add note' }).first().click()
    await page.getByRole('textbox', { name: 'Note body' }).first().waitFor()
    await world.settle()
    await page.keyboard.insertText(`Typed without a helper, ${mode}`)
    await world.settle()
    await terminal.read(`${mode}, status`, ['status'])
    await terminal.read(`${mode}, write`, ['idea', 'create', 'Never', '--expected-revision', '0', '--apply', ...AGENT])
    record(`${mode}, what is on screen`, (await page.locator('body').innerText()).split('\n').filter(Boolean))
    await world.close()
    await terminal.status(`${mode}, closed`)
  }
  writeFileSync(helper, good)
  writeFileSync(world.at('state', 'timers.json'), JSON.stringify(timers))
  await openApp(world)
  await terminal.status('helper is back')
  record('board', await world.screen())
  await world.close()
  record('profile', world.dump())
}

async function longMaps(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const card = (id, more = {}) => ({ id, heading: `Heading ${id}`, body: 'Body', ...more })
  const map = (title, cards, more = {}) => ({ title, columns: [{ title: 'Column', ungroupedCards: cards }], ...more })
  const full = (letters) => {
    const cards = (size) => map('Heavy', many(9, (index) => card(`h${index}`, { body: letters.repeat(size) })))
    const spare = 262_100 - Buffer.byteLength(JSON.stringify(cards(0)))
    return cards(Math.floor(spare / 9 / Buffer.byteLength(letters)))
  }
  const maps = {
    'text over one request': full('ab '),
    'text over one request, other letters': full('港口'),
    'one text over the text limit': map('Too long', [card('one', { body: 'x'.repeat(140_000) })]),
    'input over the limit': map('Far too long', [card('one', { body: 'x'.repeat(300_000) })]),
    'wrong polarity': map('Polarity', [card('a'), card('b')], { connections: [{ from: 'a', to: 'b', polarity: 'likes' }] }),
    'wrong strength': map('Strength', [card('a'), card('b')], { connections: [{ from: 'a', to: 'b', strength: 'huge' }] }),
    'every kind of line': map('Lines', [card('a'), card('b'), card('c')], { connections: [{ from: 'a', to: 'b', polarity: 'pushesAgainst', strength: 'weak', reason: ' No ' }, { from: 'b', to: 'c', reason: '  ' }, { from: 'c', to: 'a', polarity: 'helps' }] }),
  }
  const drive = async (where) => {
    for (const [name, document] of Object.entries(maps)) {
      const file = writeInput(world, 'map.json', JSON.stringify(document))
      await terminal.change(`${where}, ${name}, dry run`, ['map', `@${file}`, '--new-idea', name], { mode: '--dry-run' })
      await terminal.change(`${where}, ${name}`, ['map', '-', '--new-idea', name], { input: JSON.stringify(document) })
    }
    const file = writeInput(world, 'map.json', JSON.stringify(maps['every kind of line']))
    await terminal.change(`${where}, an old revision`, ['map', `@${file}`, '--idea', 'nobody'])
    const far = (await terminal.must(`${where}, a far Board`, ['idea', 'create', `Far ${where}`])).commandResults[0].ideaId
    await terminal.change(`${where}, a map on an empty Board`, ['map', `@${file}`, '--idea', far])
    await terminal.change(`${where}, a map beside the first`, ['map', `@${file}`, '--idea', far])
    await terminal.must(`${where}, a Card at the edge`, ['card', 'create', '--idea', far, '--kind', 'note', '--x', '1000000', '--y', '0', '--body', 'Edge'])
    await terminal.change(`${where}, a map past the edge, dry run`, ['map', `@${file}`, '--idea', far], { mode: '--dry-run' })
    await terminal.change(`${where}, a map past the edge`, ['map', `@${file}`, '--idea', far])
    await terminal.read(`${where}, far bounds`, ['graph', 'bounds', '--idea', far])
    await terminal.read(`${where}, ideas`, ['idea', 'list', '--limit', '100'])
  }
  await drive('open')
  await world.close()
  await terminal.status('closed')
  await drive('closed')
  record('profile', world.dump())
}

async function runRequests(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const requests = {
    'read, too many bytes': ['run.read', { runId: 'run-1', byteLimit: 10_000_000 }], 'read, one byte': ['run.read', { runId: 'run-1', byteLimit: 1 }], 'read, two bytes': ['run.read', { runId: 'run-1', byteLimit: 2 }], 'read, too many': ['run.read', { runId: 'run-1', limit: 10_000 }], 'read, empty cursor': ['run.read', { runId: 'run-1', cursor: '' }], 'read, long cursor': ['run.read', { runId: 'run-1', cursor: 'c'.repeat(9000) }], 'read, no id': ['run.read', {}],
    'read, long id': ['run.read', { runId: 'r'.repeat(5000) }], 'read, an id with a space': ['run.read', { runId: 'run 1' }], 'read, an id with a line end': ['run.read', { runId: 'run\n1' }], 'status, long id': ['run.status', { runId: 'r'.repeat(5000) }], 'status, an id with a line end': ['run.status', { runId: 'run\n1' }], 'status, more': ['run.status', { runId: 'run-1', more: 1 }], 'status, a list': ['run.status', []],
    'submit, nothing': ['run.submit', {}], 'submit, an empty card': ['run.submit', { ideaId: h.idea, targetCardId: '' }], 'submit, an id with a line end': ['run.submit', { ideaId: h.idea, targetCardId: 'a\nb' }], 'submit, long id': ['run.submit', { ideaId: h.idea, targetCardId: 'c'.repeat(5000) }], 'submit, half a run': ['run.submit', { ideaId: h.idea, targetCardId: h.ask, variationCount: 1.5 }], 'submit, nine runs': ['run.submit', { ideaId: h.idea, targetCardId: h.ask, variationCount: 9 }], 'submit, an unknown model': ['run.submit', { ideaId: h.idea, targetCardId: h.ask, model: 'no slash' }], 'submit, a model with a line end': ['run.submit', { ideaId: h.idea, targetCardId: h.ask, model: 'a/b\nc' }], 'submit, more': ['run.submit', { ideaId: h.idea, targetCardId: h.ask, more: 1 }],
    'bounds of no Cards': ['graph.bounds', { ideaId: h.idea, cards: [] }], 'bounds of a word': ['graph.bounds', { ideaId: h.idea, cards: 'all' }], 'bounds of 101 Cards': ['graph.bounds', { ideaId: h.idea, cards: many(101, (index) => `card-${index}`) }], 'neighbors of nothing': ['graph.neighbors', { ideaId: h.idea }], 'neighbors, page of none': ['graph.neighbors', { ideaId: h.idea, card: h.ask, limit: 0 }], 'result, a wrong cursor': ['result.inspect', { ideaId: h.idea, resultCardId: h.result, cursor: 'x' }],
  }
  const long = 'c'.repeat(600)
  const broken = {
    'pad without axes': { ...MODS.pad, state: { ...MODS.pad.state, axes: undefined } }, 'pad with one axis': { ...MODS.pad, state: { ...MODS.pad.state, axes: { x: MODS.pad.state.axes.x } } }, 'slider with words': { ...MODS.slider, state: { ...MODS.slider.state, items: ['a', 'b'] } }, 'slider without items': { ...MODS.slider, state: { steps: 0 } },
    'matrix without columns': { ...MODS.matrix, state: { ...MODS.matrix.state, cols: undefined } }, 'no state': { ...MODS.slider, state: null }, 'no kind': { ...MODS.slider, kind: 7 }, 'a list': [MODS.slider], 'an unknown kind': { ...MODS.slider, kind: 'lever' },
  }
  const odd = async (where) => {
    for (const operation of ['profile.status', 'profile.capabilities', 'agent.capabilities']) await terminal.read(`${where}, ${operation} as a request`, ['batch', ...AGENT], { input: JSON.stringify(envelope(operation)) })
    for (const [name, args] of Object.entries({
      'a link with a long Card': ['graph', 'neighbors', link(h.idea, long)], 'a link with a long Board': ['graph', 'neighbors', link(long, h.ask)], 'a long Card': ['graph', 'neighbors', long, '--idea', h.idea], 'the Board before the Card': ['graph', 'neighbors', '--idea', h.idea, h.ask], 'a good link': ['graph', 'neighbors', link(h.idea, h.ask)],
    })) await terminal.read(`${where}, ${name}`, args)
    await terminal.status(`${where}, before Mods`)
    for (const [name, spec] of Object.entries(broken)) {
      const file = writeInput(world, 'mod.json', JSON.stringify(spec))
      await terminal.change(`${where}, new Mod, ${name}`, ['mod', 'create', '--idea', h.idea, '--x', '0', '--y', '9000', '--spec', `@${file}`])
      await terminal.change(`${where}, change a Mod, ${name}`, ['mod', 'configure', h.mod, '--idea', h.idea, '--spec', `@${file}`])
    }
  }
  const session = startSession(world)
  record('MCP, a run is not offered', await session.ask(call('run', 'run.submit', { ideaId: h.idea, targetCardId: h.ask })))
  const drive = async (where) => {
    for (const [name, [operation, params]] of Object.entries(requests)) {
      await terminal.read(`${where}, ${name}`, ['batch', ...AGENT], { input: JSON.stringify(envelope(operation, params)) })
      if (operation.startsWith('run.')) continue
      const reply = said(await session.ask(call(`${where} ${name}`, operation, params)))
      delete reply.result?.answer?.requestId
      record(`${where}, MCP, ${name}`, reply)
    }
  }
  await drive('open')
  await odd('open')
  await world.close()
  await drive('closed')
  await odd('closed')
  record('MCP, end', await session.end())
  const group = h.group
  await terminal.status('closed, status')
  const far = many(3, (index) => ['card.create', { ideaId: h.idea, kind: 'note', body: `Corner ${index}`, position: { x: index === 1 ? 1_000_000 : -1_000_000, y: index === 2 ? 1_000_000 : -1_000_000 } }])
  const made = await terminal.read('closed, Cards in the corners', ['batch', ...AGENT], { input: JSON.stringify(envelope('command.batch', batchOf(terminal.revision, 'corners', far))) })
  for (const [index, { cardId }] of made.result.commandResults.entries()) {
    for (const kind of ['group', 'conversation']) await terminal.change(`closed, ${kind} near corner ${index}`, ['card', 'create', '--idea', h.idea, '--kind', kind, '--near', cardId])
  }
  await terminal.change('closed, near the edge of a group', ['card', 'create', '--idea', h.idea, '--kind', 'note', '--near', group, '--body', 'Near the group'])
  record('profile', world.dump())
}

const oldAgent = (openFirst) => async (world, record) => {
  const { idea, first, second, third, talk, requests } = agentRequests('0.1.23')
  const terminal = openTerminal(world, record)
  const { send, inside, cards } = openBatches(world, record, terminal, idea)
  const look = async (name) => {
    await terminal.status(`${name}, status`)
    await terminal.read(`${name}, Boards`, ['idea', 'list'])
    await terminal.read(`${name}, records`, ['graph', 'query', '--idea', idea, '--limit', '200'])
    await terminal.read(`${name}, history`, ['changes', 'list', '--limit', '200'])
    await terminal.read(`${name}, neighbors`, ['graph', 'neighbors', first, '--idea', idea])
  }
  const again = async (name) => {
    for (const [old, input] of requests) await terminal.read(`${name}, ${old} once more`, ['batch', ...AGENT], { input: JSON.stringify(input) })
    const [, input] = requests.find(([old]) => old === 'first to second')
    await terminal.read(`${name}, an old key with other work`, ['batch', ...AGENT], { input: JSON.stringify({ ...input, params: { ...input.params, commands: [{ ...input.params.commands[0], payload: { ...input.params.commands[0].payload, strength: 'weak' } }] } }) })
  }
  const more = async (name, y) => {
    await terminal.status(`${name}, before more work`)
    const [question] = await cards(`${name}, a new question`, ['askAi', 3000, y, { body: `New ${name}` }])
    const line = (from, to) => ['connection.create', { from: on(from), to: on(to), strength: 'strong', polarity: 'helps' }]
    await inside(`${name}, old question to new`, [line(first, question)])
    await inside(`${name}, new question to old`, [line(question, third)])
    await inside(`${name}, old questions again`, [line(first, second)])
    await inside(`${name}, old talk`, [line(third, talk)])
    await send(`${name}, a new Board`, [['idea.create', { name: `Board ${name}` }]])
  }
  if (openFirst) {
    const page = await openApp(world)
    await look('open')
    await again('open')
    await page.keyboard.press('Control+k')
    await page.getByRole('dialog', { name: 'Boards' }).getByText('Old agent work').first().click()
    await page.locator('header').first().getByRole('button', { name: 'Old agent work', exact: true }).waitFor()
    await page.getByRole('dialog', { name: 'Boards' }).waitFor({ state: 'hidden' })
    await world.settle()
    record('open, old Board', await world.screen())
    await more('open', 6000)
    await world.close()
  }
  await look('closed')
  await again('closed')
  await more('closed', 8000)
  record('closed, profile', world.dump())
  await openApp(world)
  await look('opened again')
  await world.close()
  record('profile', world.dump())
}

async function oldLastLine(world, record) {
  const { idea, first } = agentRequests('0.1.23')
  const terminal = openTerminal(world, record)
  const look = async (name) => {
    await terminal.read(`${name}, status`, ['status'])
    await terminal.read(`${name}, records`, ['graph', 'query', '--idea', idea, '--limit', '200'])
    await terminal.read(`${name}, a write`, ['card', 'update', first, '--idea', idea, '--body', name, '--expected-revision', '18', '--apply', ...AGENT])
  }
  await look('closed')
  const page = await world.open({ waitFor: '' })
  await page.getByRole('toolbar', { name: 'Canvas tools' }).or(page.getByRole('heading')).first().waitFor()
  await world.settle()
  record('open', await world.screen())
  record('open, text', (await page.locator('body').innerText()).split('\n').filter(Boolean))
  await look('open')
  await world.close()
  await look('closed again')
  record('profile', world.dump())
}

export default [
  { id: 'commands-old-agent-last-line', area: 'cli-mcp', seedRoot: startFromAgent('0.1.23', 'line'), run: oldLastLine },
  { id: 'commands-old-agent-open', area: 'cli-mcp', seedRoot: startFromAgent('0.1.23'), run: oldAgent(true) },
  { id: 'commands-old-agent-closed', area: 'cli-mcp', seedRoot: startFromAgent('0.1.23'), run: oldAgent(false) },
  { id: 'commands-no-connection', area: 'cli-mcp', run: noConnection },
  { id: 'commands-long-maps', area: 'cli-mcp', run: longMaps },
  { id: 'commands-run-requests', area: 'cli-mcp', run: runRequests },
]
