import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AGENT, batchOf, created, envelope, importHarbour, locatorFile, openApp, openTerminal, plainCli, profileFiles, view, waitLonger, watchEnd, writeInput } from '../lib/cli-mcp.mjs'
import { until } from '../lib/world.mjs'

const place = ['--x', '0', '--y', '0']
const database = (world) => path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite')
const pause = (time) => new Promise((done) => setTimeout(done, time))

const small = { autoChain: true, columns: [{ title: 'A', groups: [{ title: 'G', cards: [{ id: 'n1', heading: 'One', body: 'x' }, { id: 'n2', heading: 'Two' }] }] }] }
const rich = {
  title: 'Plan for 計画', columns: [
    { title: 'Now', identity: 'mint', autoChain: true, groups: [{ title: 'Must', identity: 'coral', cards: [{ id: 'a', heading: 'Café', body: 'Line one\n\nLine two', identity: 'sky' }, { id: 'b', heading: 'Second' }] }, { title: 'Empty', cards: [] }], ungroupedCards: [{ id: 'c', heading: 'Loose', body: 'w'.repeat(900) }] },
    { title: 'Later', ungroupedCards: [{ id: 'd', heading: 'Fourth', identity: 'charcoal' }] },
  ], connections: [{ from: 'a', to: 'd', strength: 'weak', polarity: 'pushesAgainst', reason: 'It costs time' }, { from: 'd', to: 'c' }],
}
const large = { title: 'Large', autoChain: true, columns: Array.from({ length: 4 }, (_, column) => ({ title: `Column ${column}`, identity: 'blue', groups: [{ title: `Group ${column}`, cards: Array.from({ length: 18 }, (_, row) => ({ id: `c${column}-${row}`, heading: `Card ${column} ${row}` })) }] })) }
const one = (more) => ({ columns: [{ title: 'A', ungroupedCards: [{ id: 'a', heading: 'A' }, { id: 'b', heading: 'B' }] }], title: 'T', ...more })
const BAD_MAPS = {
  'not json': '{', 'a list': [], 'no columns': { title: 'T' }, 'empty columns': { title: 'T', columns: [] }, 'unknown key': one({ colour: 'red' }), 'no title': { columns: one().columns }, 'column without title': { title: 'T', columns: [{ ungroupedCards: [] }] },
  'duplicate id': { title: 'T', columns: [{ title: 'A', ungroupedCards: [{ id: 'a', heading: 'A' }, { id: 'a', heading: 'B' }] }] }, 'card without heading': { title: 'T', columns: [{ title: 'A', ungroupedCards: [{ id: 'a' }] }] }, 'unknown identity': { title: 'T', columns: [{ title: 'A', identity: 'pink' }] },
  'unknown end': one({ connections: [{ from: 'a', to: 'z' }] }), 'self link': one({ connections: [{ from: 'a', to: 'a' }] }), 'duplicate link': one({ connections: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }] }), 'bad strength': one({ connections: [{ from: 'a', to: 'b', strength: 'huge' }] }), 'bad chain': one({ autoChain: 'yes' }), 'text too long': { title: 'T', columns: [{ title: 'A', ungroupedCards: [{ id: 'a', heading: 'h', body: 'b'.repeat(128 * 1024) }] }] },
}

async function map(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const source = (name, content) => `@${writeInput(world, `${name}.json`, JSON.stringify(content))}`
  for (const [name, content] of Object.entries(BAD_MAPS)) await terminal.change(`bad map: ${name}`, ['map', '-'], { mode: '--dry-run', input: typeof content === 'string' ? content : JSON.stringify(content) })
  const first = ['map', source('small', small), '--new-idea', 'Mapped']
  const base = terminal.revision
  await terminal.tryThenApply('small map', [...first, '--json'])
  const after = terminal.revision
  await terminal.change('small map again', [...first, '--json'], { revision: base })
  await terminal.change('small map with a stale revision', ['map', source('small', small), '--new-idea', 'Other'], { revision: base })
  terminal.revision = after
  await terminal.tryThenApply('map onto the open Board', ['map', source('rich', rich), '--idea', idea])
  await terminal.change('map beside existing cards', ['map', '-', '--idea', idea, '--pretty'], { input: JSON.stringify(small) })
  await terminal.change('map onto a Board, stale', ['map', source('small', small), '--idea', idea], { revision: base })
  await terminal.change('map onto unknown Idea', ['map', source('small', small), '--idea', 'nobody'])
  await terminal.change('large map from its own title', ['map', source('large', large)])
  await terminal.read('ideas after', ['idea', 'list'])
  record('board', await world.screen())
  await world.close()
  await terminal.status('status closed')
  await terminal.tryThenApply('closed, map', ['map', source('rich', rich), '--new-idea', 'Closed map'])
  record('profile', world.dump())
}

const head = (world) => {
  const profile = new DatabaseSync(database(world), { readOnly: true })
  try { return profile.prepare('SELECT max(revision) AS head FROM profile_revisions').get().head } finally { profile.close() }
}

async function stoppedMap(world, record) {
  await openApp(world)
  await world.close()
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const base = terminal.revision
  const args = ['map', '-', '--new-idea', 'Stopped', '--expected-revision', String(base), '--apply', ...AGENT]
  const input = JSON.stringify(large)
  const pids = () => readFileSync(world.at('state', 'pids'), 'utf8').split('\n').filter(Boolean).map(Number)
  const before = pids().length
  const stopped = world.cli(args, { input })
  await until(() => pids().length > before, 'the map to start')
  const [writer] = pids().slice(before)
  await until(() => { try { return head(world) > base } catch { return false } }, 'the first batch')
  process.kill(writer)
  await stopped
  await pause(3000)
  await terminal.status('status after the stop')
  record('batches kept', terminal.revision - base)
  await terminal.change('another change', ['idea', 'create', 'In between'])
  await terminal.read('map again after another change', args, { input })
  await terminal.status('status after the refused retry')
  await terminal.read('ideas', ['idea', 'list'])
  await terminal.read('changes', ['changes', 'list'])
  const second = [...args.slice(0, 2), '--new-idea', 'Second', '--expected-revision', String(terminal.revision), '--apply', ...AGENT]
  const secondBase = terminal.revision
  const secondBefore = pids().length
  const secondStopped = world.cli(second, { input })
  await until(() => pids().length > secondBefore, 'the second map to start')
  const [secondWriter] = pids().slice(secondBefore)
  await until(() => { try { return head(world) > secondBase } catch { return false } }, 'the first batch of the second map')
  process.kill(secondWriter)
  await secondStopped
  await pause(3000)
  await terminal.read('second map finished by a plain retry', second, { input })
  await terminal.read('ideas at the end', ['idea', 'list'])
  await openApp(world)
  record('board', await world.screen())
  await world.close()
}

function sixteen(h) {
  const { idea } = h
  const on = (cardId) => ({ cardId })
  return [
    ['card.create', { ideaId: idea, kind: 'note', body: 'Batch note', position: { x: 0, y: 2000 } }], ['card.update-content', { ideaId: idea, cardId: h.note, body: 'Batch text' }], ['card.set-identity', { ideaId: idea, card: on(h.note), identity: { preset: 'mint', fill: 'soft' } }],
    ['ask.set-model', { ideaId: idea, card: on(h.ask), model: 'openai/gpt-5.6-luna' }], ['connection.create', { ideaId: idea, from: on(h.note), to: on(h.talk), strength: 'weak', reason: 'Batch' }], ['connection.update-meaning', { ideaId: idea, connectionId: h.records.find(({ kind }) => kind === 'connection').recordId, reason: null, strength: 'weak' }],
    ['connection.delete', { ideaId: idea, connectionId: h.records.findLast(({ kind }) => kind === 'connection').recordId }], ['cards.arrange', { ideaId: idea, frames: [{ card: on(h.note), position: { x: 10, y: 10 } }] }], ['cards.reorder-layer', { ideaId: idea, cards: [on(h.note)], direction: 'front' }],
    ['group.membership.set', { ideaId: idea, card: on(h.member), group: null }], ['output.choose-version', { ideaId: idea, outputId: h.output, versionId: h.versions[0] }], ['output.set-accepted', { ideaId: idea, outputId: h.output, versionId: h.versions[2], accepted: true }],
    ['idea.create', { name: 'Batch Idea' }], ['card.delete', { ideaId: idea, cardId: h.picture }],
  ]
}

async function batch(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const first = (await terminal.read('ideas', ['idea', 'list'])).result.items.find(({ recordId }) => recordId !== h.idea).recordId
  const send = (name, body, raw = false) => terminal.read(name, ['batch', ...AGENT], { input: raw ? body : JSON.stringify(body) })
  const commands = (name, list, more, outer) => send(name, envelope('command.batch', batchOf(terminal.revision, name.replaceAll(' ', '-'), list, more), { requestId: name, ...outer }))
  const note = (x) => ['card.create', { ideaId: h.idea, kind: 'note', body: `Note ${x}`, position: { x: x * 300, y: 3000 } }]
  for (const [operation, params] of Object.entries({
    'profile.status': {}, 'profile.capabilities': {}, 'agent.capabilities': {}, 'idea.list': {}, 'graph.query': { ownerIds: [`board:${h.idea}`], limit: 2 }, 'record.get': { recordId: h.note }, 'mod-template.list': {}, 'graph.neighbors': { ideaId: h.idea, card: h.ask }, 'graph.bounds': { ideaId: h.idea }, 'changes.list': {}, 'result.inspect': { ideaId: h.idea, resultCardId: h.result },
    'run.status': { runId: 'agent-run_nobody' }, 'run.read': { runId: 'agent-run_nobody' }, 'run.submit': { ideaId: h.idea, targetCardId: h.note },
  })) await send(`operation ${operation}`, envelope(operation, params))
  for (const [index, item] of sixteen(h).entries()) await commands(`command ${index} ${item[0]}`, [item])
  await commands('two Ideas in one', [note(1), ['card.create', { ideaId: 'idea-other', kind: 'note', body: 'x', position: { x: 0, y: 0 } }]])
  await commands('middle fails', [note(2), ['card.delete', { ideaId: h.idea, cardId: 'nobody' }], note(3)])
  await commands('sixty four', Array.from({ length: 64 }, (_, index) => note(index)))
  await commands('sixty five', Array.from({ length: 65 }, (_, index) => note(index)))
  await commands('nothing', [])
  const linked = batchOf(terminal.revision, 'linked', [note(1), note(2)])
  linked.commands.push({ version: 1, id: 'linked-wire', name: 'connection.create', payload: { ideaId: h.idea, from: { createdByCommandId: 'linked-0' }, to: { createdByCommandId: 'linked-1' } } })
  await send('linked by command', envelope('command.batch', linked))
  await terminal.status('status after linked')
  const twice = batchOf(terminal.revision, 'twice', [note(1), note(2)])
  twice.commands[1].id = twice.commands[0].id
  await send('same command id twice', envelope('command.batch', twice))
  await commands('unknown command', [['card.explode', {}]])
  await commands('missing payload key', [['card.create', { ideaId: h.idea, kind: 'note' }]])
  await commands('extra payload key', [['card.update-content', { ideaId: h.idea, cardId: h.note, body: 'a', shout: true }]])
  await commands('extra key', [note(1)], { extra: 1 })
  await commands('batch version 2', [note(1)], { version: 2 })
  await commands('schema version 2', [note(1)], { schemaVersion: 2 })
  const future = batchOf(terminal.revision, 'future', [note(1)])
  future.commands[0].version = 2
  await send('command version 2', envelope('command.batch', future))
  await commands('stale', [note(1)], { expectedRevision: 0 })
  await send('unknown operation', envelope('profile.erase'))
  await send('envelope version 2', { ...envelope('profile.status'), version: 2 })
  await send('envelope extra key', { ...envelope('profile.status'), extra: 1 })
  await send('no params', { version: 1, requestId: 'r', operation: 'profile.status' })
  await send('list', [])
  await send('long request id', envelope('profile.status', {}, { requestId: 'r'.repeat(257) }))
  await send('broken json', '{"version":1,', true)
  await send('empty', '', true)
  await send('two lines', `${JSON.stringify(envelope('profile.status'))}\n${JSON.stringify(envelope('profile.status'))}\n`, true)
  await send('invalid UTF-8', Buffer.from([0x7b, 0xff, 0x7d]), true)
  let deep = 'x'
  for (let level = 0; level < 33; level++) deep = [deep]
  await commands('too deep', [['idea.create', { name: 'x', deep }]])
  await commands('too many nodes', [['card.update-content', { ideaId: h.idea, cardId: h.note, body: 'a', list: Array(10_001).fill(0) }]])
  await commands('longest text', [['card.update-content', { ideaId: h.idea, cardId: h.note, body: 'z'.repeat(128 * 1024) }]])
  await commands('text too long', [['card.update-content', { ideaId: h.idea, cardId: h.note, body: 'z'.repeat(128 * 1024 + 1) }]])
  await commands('request too large', [1, 2, 3].map((x) => ['card.create', { ideaId: h.idea, kind: 'note', body: 'z'.repeat(90 * 1024), position: { x, y: 0 } }]))
  await send('input too large', `${JSON.stringify(envelope('profile.status'))}${' '.repeat(512 * 1024)}`, true)
  await commands('activate', [['idea.activate', { ideaId: first }]])
  await terminal.status('status at the end')
  await world.close()
  await terminal.status('status closed')
  await commands('closed, create', [note(9)])
  await commands('closed, middle fails', [note(2), ['card.delete', { ideaId: h.idea, cardId: 'nobody' }]])
  await commands('closed, unknown command', [['card.explode', {}]])
  await commands('closed, batch version 2', [note(1)], { version: 2 })
  await send('closed, unknown operation', envelope('profile.erase'))
  await send('closed, run', envelope('run.submit', { ideaId: h.idea, targetCardId: h.note }))
  await send('closed, broken json', '{"version":1,', true)
  record('profile', world.dump())
}

async function typeIn(page) {
  const body = page.getByRole('textbox', { name: 'Note body' })
  await body.click()
  const editor = page.locator('[contenteditable="true"]').first()
  await editor.waitFor()
  await until(() => editor.evaluate((element) => element.contains(document.activeElement)), 'the Note to take the keys')
}

async function liveEdits(world, record) {
  const page = await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  const scope = ['--idea', idea]
  const texts = async (name) => {
    await world.advance()
    await terminal.status(`${name}, status`)
    record(`${name}, saved`, (await terminal.read(`${name}, blocks`, ['graph', 'query', ...scope, '--kind', 'block'])).result.items.map(({ payload }) => payload.text))
    record(`${name}, shown`, await world.screen())
  }
  await page.getByRole('button', { name: 'Add note' }).first().click()
  await typeIn(page)
  await page.keyboard.type('Typed by hand')
  await texts('typed')
  const card = (await terminal.read('cards', ['graph', 'query', ...scope, '--kind', 'card'])).result.items[0].recordId
  await terminal.status('status before the same card')
  await page.keyboard.type(', still typing')
  await terminal.change('edit during typing', ['card', 'update', card, ...scope, '--body', 'Written by the CLI'])
  await page.keyboard.type(' and more')
  await texts('typed over a refused edit')
  await terminal.change('edit the open card', ['card', 'update', card, ...scope, '--body', 'Written by the CLI'])
  await page.keyboard.type(' plus my words')
  await texts('typed after an accepted edit')
  await terminal.change('move the open card', ['card', 'arrange', ...scope, '--frames', JSON.stringify([{ card, x: 600, y: 300 }])])
  await page.keyboard.type(' and again')
  await texts('typed after a move')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await texts('left the card')
  const added = created((await terminal.change('create while open', ['card', 'create', ...scope, '--kind', 'note', '--x', '100', '--y', '100', '--body', 'LIVE NOTE'])).result)
  record('live note is on the Board', await page.getByText('LIVE NOTE').count())
  await texts('created')
  await page.keyboard.press('Control+z')
  await texts('undone')
  await page.keyboard.press('Control+Shift+z')
  await texts('redone')
  await terminal.read('added card', ['record', 'get', added])
  await terminal.change('delete a card while open', ['card', 'delete', card, ...scope])
  await texts('deleted')
  await page.keyboard.press('Control+z')
  await texts('delete undone')
  await terminal.change('change after undo', ['card', 'create', ...scope, '--kind', 'title', '--x', '0', '--y', '-300', '--body', 'After undo'])
  await terminal.read('changes', ['changes', 'list'])
  await world.close()
  await terminal.status('status closed')
  await openApp(world)
  await texts('opened again')
  await terminal.status('status before the race')
  const racers = await Promise.all(['Left', 'Right'].map((name) => world.cli(['card', 'create', ...scope, '--kind', 'note', ...place, '--body', name, '--expected-revision', String(terminal.revision), '--apply'])))
  record('race, codes', racers.map(({ code }) => code).sort())
  record('race, notes made', (await world.cli(['graph', 'query', ...scope, '--kind', 'block'])).stdout.match(/"text":"(Left|Right)"/g).length)
  await world.close()
}

async function frozenWindow(world, record) {
  const page = await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const appEnd = watchEnd(world)
  const frozen = page.evaluate(() => { const end = performance.now() + 14_000; while (performance.now() < end); }).catch(() => undefined)
  const write = ['card', 'create', '--idea', idea, '--kind', 'note', ...place, '--body', 'Sent to a frozen window']
  await terminal.change('write to a frozen window', write)
  await frozen
  record('app after the write', await appEnd())
  await terminal.status('status closed')
  await terminal.read('notes', ['graph', 'query', '--idea', idea])
  await openApp(world)
  record('board', await world.screen())
  await world.close()
}

async function locator(world, record) {
  const terminal = openTerminal(world, record)
  const file = locatorFile(world)
  waitLonger(world)
  await terminal.refusal('no Profile', ['status'], 'not-found')
  await terminal.refusal('no Profile, ideas', ['idea', 'list'], 'not-found')
  record('no Profile was made', existsSync(path.join(world.root, 'profiles')))
  await openApp(world)
  await terminal.status('open')
  const first = JSON.parse(readFileSync(file, 'utf8'))
  record('locator shape', { keys: Object.keys(first), generation: /^[a-f0-9]{32}$/.test(first.generation), token: /^[a-f0-9]{64}$/.test(first.token), pipe: first.endpoint === `\\\\.\\pipe\\eido-agent-${first.generation}` })
  const text = readFileSync(file, 'utf8')
  const other = first.token.startsWith('0') ? `1${first.token.slice(1)}` : `0${first.token.slice(1)}`
  writeFileSync(file, JSON.stringify({ ...first, token: other }))
  await terminal.read('open, wrong token', ['status'])
  await terminal.read('open, wrong token, write', ['idea', 'create', 'No', '--expected-revision', '0', '--apply'])
  rmSync(file)
  await terminal.refusal('open, locator hidden', ['status'], 'busy')
  await terminal.refusal('open, locator hidden, write', ['idea', 'create', 'No', '--expected-revision', '0', '--apply'], 'busy')
  writeFileSync(file, text)
  const helper = world.at('host', 'resources', 'bin', 'eido-profile-live-gateway-helper.exe')
  renameSync(helper, `${helper}.away`)
  await terminal.read('open, helper missing', ['status'])
  renameSync(`${helper}.away`, helper)
  await terminal.status('open again')
  record('second app', (({ code, stderr }) => ({ code, says: stderr.split(/\r?\n/).filter((line) => line.startsWith('EIDO_')) }))(await world.start([`--eido-profile-proof-root=${world.root}`, '--eido-profile-synthetic-proof'])))
  await terminal.status('open after the second app')
  await world.close()
  record('locator after close', existsSync(file))
  await terminal.status('closed')
  const dead = { version: 1, generation: 'a'.repeat(32), endpoint: `\\\\.\\pipe\\eido-agent-${'a'.repeat(32)}`, token: 'b'.repeat(64) }
  const faults = { 'dead pipe': JSON.stringify(dead), junk: 'not json', empty: '', 'extra key': JSON.stringify({ ...dead, extra: 1 }), 'other pipe': JSON.stringify({ ...dead, endpoint: '\\\\.\\pipe\\other' }), 'version 2': JSON.stringify({ ...dead, version: 2 }), 'too large': JSON.stringify(dead) + ' '.repeat(4096) }
  for (const [name, content] of Object.entries(faults)) {
    writeFileSync(file, content)
    await terminal.read(`closed, ${name}`, ['status'])
  }
  rmSync(file)
  await terminal.status('closed, locator removed')
  await openApp(world)
  const second = JSON.parse(readFileSync(file, 'utf8'))
  record('new locator', { generation: second.generation !== first.generation, token: second.token !== first.token })
  await world.settle()
  const left = readFileSync(file, 'utf8')
  await world.kill()
  writeFileSync(file, left)
  await terminal.eventually('killed, locator left behind', ['status'], ({ ok }) => ok)
  await terminal.change('write after a kill', ['idea', 'create', 'After the kill'])
  await openApp(world)
  await until(() => existsSync(file) && readFileSync(file, 'utf8') !== left, 'the new locator')
  await terminal.status('open after a kill')
  await world.close()
  record('profile', world.dump())
}

async function faults(world, record) {
  await openApp(world)
  await world.close()
  const terminal = openTerminal(world, record)
  await terminal.status('healthy')
  const healthy = terminal.revision
  const write = ['idea', 'create', 'Never', '--expected-revision', String(healthy), '--apply', ...AGENT]
  const eido = world.at('host', 'Eido.exe')
  const app = world.at('host', 'resources', 'app', 'dist-electron', 'main.cjs')
  renameSync(eido, `${eido}.away`)
  await terminal.read('app missing', ['status'])
  renameSync(`${eido}.away`, eido)
  writeFileSync(world.at('host', 'Second.exe'), '')
  await terminal.read('two apps', ['status'])
  rmSync(world.at('host', 'Second.exe'))
  const main = readFileSync(app)
  for (const [name, code] of Object.entries({ 'app stops with 9': 'process.exit(9)', 'app says nothing': 'process.exit(0)', 'app says junk': "process.stdout.write('hello\\n', () => process.exit(0))", 'app answers another request': `process.stdout.write(${JSON.stringify(`${JSON.stringify({ version: 1, requestId: 'other', ok: true, result: {} })}\n`)}, () => process.exit(0))` })) {
    writeFileSync(app, code)
    await terminal.read(name, ['status'])
    await terminal.read(`${name}, batch`, ['batch'], { input: JSON.stringify(envelope('profile.status')) })
  }
  writeFileSync(app, main)
  const pids = () => readFileSync(world.at('state', 'pids'), 'utf8').split('\n').filter(Boolean).map(Number)
  const before = pids().length
  const doomed = world.cli(write)
  await until(() => pids().length > before + 1, 'the app to start')
  process.kill(pids()[before + 1])
  record('app killed while starting', view(world, await doomed))
  record('revision after the kill', JSON.parse((await world.cli(['status'])).stdout).result.revision - healthy)
  const root = `--eido-profile-proof-root=${world.root}`
  record('no AppData', view(world, await plainCli(world, ['status', root], { environment: { APPDATA: '' } })))
  record('relative AppData', view(world, await plainCli(world, ['status', root], { environment: { APPDATA: 'here' } })))
  record('root outside temp', view(world, await plainCli(world, ['status', `--eido-profile-proof-root=${world.at('files')}`])))
  record('root missing', view(world, await plainCli(world, ['status', `--eido-profile-proof-root=${world.at('tmp', 'eido-profile-proof-none')}`])))

  const good = readFileSync(database(world))
  const filesIn = () => readdirSync(world.root, { recursive: true }).map((name) => path.join(world.root, name)).filter((file) => statSync(file).isFile())
  const kept = new Map(filesIn().map((file) => [file, readFileSync(file)]))
  const restore = () => {
    for (const file of filesIn()) if (!kept.has(file)) rmSync(file, { force: true })
    for (const [file, content] of kept) if (!existsSync(file) || !readFileSync(file).equals(content)) writeFileSync(file, content)
  }
  const damage = async (name, reason) => {
    const hash = profileFiles(world)['eido-profile.sqlite']
    for (const [action, args] of [['status', ['status']], ['ideas', ['idea', 'list']], ['write', write]]) {
      if (reason) await terminal.refusal(`${name}, ${action}`, args, reason)
      else await terminal.read(`${name}, ${action}`, args)
    }
    record(`${name}, file`, { unchanged: hash === profileFiles(world)['eido-profile.sqlite'], size: statSync(database(world)).size })
    restore()
  }
  const change = (sql) => { const profile = new DatabaseSync(database(world)); try { profile.exec(sql) } finally { profile.close() } }
  writeFileSync(database(world), Buffer.concat([Buffer.alloc(4096, 7), good.subarray(4096)]))
  await damage('damaged header', 'corrupt-or-recovery-required')
  writeFileSync(database(world), good.subarray(0, Math.floor(good.length / 2)))
  await damage('half the file', 'corrupt-or-recovery-required')
  writeFileSync(database(world), '')
  await damage('empty file', 'corrupt-or-recovery-required')
  change('PRAGMA user_version = 99')
  await damage('future user version')
  change('UPDATE profile_meta SET schema_version = 99')
  await damage('future schema', 'unsupported-future-version')
  change("UPDATE profile_records SET payload_json = CAST('{\"broken\"' AS BLOB) WHERE rowid = 1")
  await damage('damaged record', 'corrupt-or-recovery-required')
  await terminal.status('healthy again')
  const folder = path.dirname(database(world))
  const copy = world.at('files', 'profile-copy')
  cpSync(folder, copy, { recursive: true })
  rmSync(folder, { recursive: true, maxRetries: 20, retryDelay: 100 })
  cpSync(copy, folder, { recursive: true })
  await terminal.read('Profile folder replaced by its own copy', ['status'])
}

async function direct(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  await world.close()
  const root = `--eido-profile-proof-root=${world.root}`
  const go = async (name, args, input) => { const result = await world.headless(args, { input }); record(name, view(world, { ...result, stderr: result.stderr.split(/\r?\n/).filter((line) => /^eido|^Eido|EIDO_/.test(line)).join('\n') })) }
  const json = (name, input, args = [root]) => go(`json: ${name}`, ['--eido-profile-json', ...args], input)
  await json('status', JSON.stringify(envelope('profile.status')))
  await json('query', JSON.stringify(envelope('graph.query', { ownerIds: [`board:${h.idea}`], limit: 3 })))
  await json('empty', '')
  await json('broken', '{')
  await json('too large', ' '.repeat(512 * 1024 + 1))
  await json('invalid UTF-8', Buffer.from([0x7b, 0xff, 0x7d]))
  await json('unknown operation', JSON.stringify(envelope('profile.erase')))
  await json('run', JSON.stringify(envelope('run.submit', { ideaId: h.idea, targetCardId: h.note })))
  await json('write', JSON.stringify(envelope('command.batch', batchOf(JSON.parse((await world.cli(['status'])).stdout).result.revision, 'direct', [['card.update-content', { ideaId: h.idea, cardId: h.note, body: 'Written directly' }]]))))
  await json('root outside temp', JSON.stringify(envelope('profile.status')), [`--eido-profile-proof-root=${world.at('files')}`])
  await json('root twice', JSON.stringify(envelope('profile.status')), [root, root])
  const cli = (name, ...args) => go(`cli: ${name}`, ['--eido-cli', ...args, root])
  await go('cli: version', ['--eido-cli', '--version'])
  await cli('status', 'status')
  await cli('status pretty', 'status', '--pretty')
  await cli('ideas', 'idea', 'list')
  await cli('describe', 'describe', 'graph.query')
  await cli('help', 'card', 'create', '--help')
  await cli('usage error', 'graph', 'query')
  await cli('bad identity', 'status', '--agent-client', '')
  await cli('batch', 'batch')
  await go('two modes', ['--eido-profile-json', '--eido-cli', root])
  record('desktop', world.desktop())
  record('profile', world.dump())
}

export default [
  { id: 'cli-map', area: 'cli-mcp', run: map },
  { id: 'cli-map-stopped', area: 'cli-mcp', run: stoppedMap },
  { id: 'cli-batch', area: 'cli-mcp', run: batch },
  { id: 'cli-live-edits', area: 'cli-mcp', run: liveEdits },
  { id: 'cli-window-frozen', area: 'cli-mcp', run: frozenWindow },
  { id: 'cli-locator', area: 'cli-mcp', run: locator },
  { id: 'cli-faults', area: 'cli-mcp', run: faults },
  { id: 'app-direct-modes', area: 'cli-mcp', run: direct },
]
