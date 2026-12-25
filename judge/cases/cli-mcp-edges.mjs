import { existsSync, mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { AGENT, MODS, batchOf, call, created, envelope, openApp, openTerminal, plainCli, view } from '../lib/cli-mcp.mjs'
import { installLossyHelper, said, startSession } from '../lib/cli-mcp-client.mjs'
import { dumpProfile } from '../lib/dump.mjs'
import { until } from '../lib/world.mjs'

const place = ['--x', '0', '--y', '0']
const many = (count, make) => Array.from({ length: count }, (_, index) => make(index))
const padded = (value, size) => { const text = JSON.stringify(value); return text + ' '.repeat(size - Buffer.byteLength(text)) }
const databaseIn = (root) => path.join(root, 'profiles', 'default', 'eido-profile.sqlite')

async function limits(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const scope = ['--idea', idea]
  const note = ['card', 'create', ...scope, '--kind', 'note']
  const send = (name, body) => terminal.read(name, ['batch', ...AGENT], { input: typeof body === 'string' ? body : JSON.stringify(body) })
  const cards = []
  for (const [turn, count] of [64, 40].entries()) {
    const reply = await send(`make ${count}`, envelope('command.batch', batchOf(terminal.revision, `make-${turn}`, many(count, (index) => ['card.create', { ideaId: idea, kind: 'note', body: `Note ${turn}-${index}`, position: { x: index * 300, y: turn * 300 } }]))))
    cards.push(...reply.result.commandResults.map(({ cardId }) => cardId))
  }
  await terminal.change('farthest place', [...note, '--x', '1000000', '--y', '-1000000', '--body', 'Far away'])
  await terminal.change('longest key and ids', [...note, ...place, '--body', 'Long ids', '--idempotency-key', 'k'.repeat(256), '--command-id', 'c'.repeat(512), '--request-id', 'r'.repeat(256)])
  await terminal.change('longest agent name', [...note, ...place, '--body', 'Long name'], { agent: ['--agent-client', 'a'.repeat(128), '--agent-session', 's'.repeat(128)] })
  await terminal.change('longest text in bytes', [...note, ...place, '--body', '-'], { input: 'é'.repeat(64 * 1024) })
  await terminal.change('text one byte too long', [...note, ...place, '--body', '-'], { input: `${'é'.repeat(64 * 1024)}x` })
  const connect = (name, to, reason) => terminal.change(name, ['connection', 'create', cards[0], cards[to], ...scope, '--reason', '-'], { input: reason })
  await connect('longest reason', 1, 'é'.repeat(4096))
  await connect('reason one byte too long', 2, `${'é'.repeat(4096)}x`)
  await connect('reason with outer spaces', 3, '  It has spaces around it \t')
  await connect('reason of spaces', 4, '   ')
  const frames = (count) => many(count, (index) => ({ card: cards[index], x: index * 310, y: 4000 }))
  await terminal.change('arrange 100', ['card', 'arrange', ...scope, '--frames', '-'], { input: JSON.stringify(frames(100)) })
  await terminal.change('largest frames input', ['card', 'arrange', ...scope, '--frames', '-'], { input: padded([{ card: cards[0], x: 7, y: 7 }], 256 * 1024) })
  await terminal.change('largest spec', ['mod', 'create', ...scope, '--x', '0', '--y', '900', '--spec', '-'], { input: padded(MODS.pad, 256 * 1024) })
  await terminal.change('largest map', ['map', '-', '--new-idea', 'Largest map'], { mode: '--dry-run', input: padded({ columns: [{ title: 'A' }] }, 256 * 1024) })
  await terminal.change('layer 100', ['card', 'layer', 'back', ...cards.slice(0, 100), ...scope])
  await terminal.change('layer 101', ['card', 'layer', 'front', ...cards.slice(0, 101), ...scope])
  await terminal.change('near 64', [...note, ...cards.slice(0, 64).flatMap((card) => ['--near', card]), '--body', 'Near many'])
  await terminal.change('near 65', [...note, ...cards.slice(0, 65).flatMap((card) => ['--near', card]), '--body', 'Near too many'])
  const group = created((await terminal.change('group', ['card', 'create', ...scope, '--kind', 'group', '--x', '0', '--y', '9000', '--group-title', 'Many', '--compression-prompt', ''])).result)
  await terminal.change('group add 64', ['group', 'add', group, ...cards.slice(0, 64), ...scope])
  const query = ['graph', 'query', ...scope]
  await terminal.read('16 records', ['graph', 'query', ...cards.slice(0, 16).flatMap((card) => ['--record', card])])
  await terminal.read('16 projections', [...query, '--limit', '2', ...['kind', ...many(15, (index) => `p${index}`)].flatMap((field) => ['--projection', field])])
  await terminal.read('200 records', [...query, '--limit', '200', '--projection', 'kind'])
  await terminal.read('bounds of 100', ['graph', 'bounds', ...cards.slice(0, 100), ...scope])
  await terminal.read('bounds of 101', ['graph', 'bounds', ...cards.slice(0, 101), ...scope])
  for (const [option, values] of [['--limit', [100, 101]], ['--byte-limit', [255, 256, 131_072, 131_073]]]) {
    for (const value of values) await terminal.read(`neighbors ${option} ${value}`, ['graph', 'neighbors', cards[0], ...scope, option, String(value)])
  }
  await terminal.read('200 changes', ['changes', 'list', '--limit', '200'])
  await terminal.read('201 changes', ['changes', 'list', '--limit', '201'])
  await send('largest input', padded(envelope('profile.status'), 512 * 1024))
  await terminal.status('status before the largest request')
  for (const [name, extra] of [['request one byte too large', 1], ['largest request', 0]]) {
    const body = batchOf(terminal.revision, name.replaceAll(' ', '-'), many(3, (index) => ['card.create', { ideaId: idea, kind: 'note', body: '', position: { x: index * 300, y: -2000 } }]))
    let left = 256 * 1024 + extra - Buffer.byteLength(JSON.stringify(body))
    for (const command of body.commands) { const size = Math.min(left, 100_000); command.payload.body = 'z'.repeat(size); left -= size }
    await send(name, envelope('command.batch', body))
  }
  const session = startSession(world)
  for (const [name, size] of [['longest line', 512 * 1024], ['line one byte too long', 512 * 1024 + 1]]) {
    const before = session.replies.length
    session.send(`${padded(call(name, 'profile.status'), size - 1)}\n`)
    await session.when(() => session.replies.length > before, name)
    record(name, session.replies.slice(before).map(said))
  }
  record('end', await session.end())
  await world.close()
  await terminal.status('status closed')
  await terminal.change('closed, farthest place', [...note, '--x', '-1000000', '--y', '1000000', '--body', 'Far away, closed'])
  await terminal.change('closed, layer 100', ['card', 'layer', 'front', ...cards.slice(0, 100), ...scope])

  const profile = new DatabaseSync(databaseIn(world.root), { readOnly: true })
  const usedBy = (table) => profile.prepare(`SELECT idempotency_key AS key FROM ${table} WHERE idempotency_key IS NOT NULL ORDER BY rowid`).all().map(({ key }) => key)
  const used = { window: usedBy('profile_gui_projection_events')[0], 'life cycle': usedBy('profile_lifecycle_events')[0], agent: usedBy('profile_agent_command_events')[0] }
  profile.close()
  record('kinds of used key', Object.entries(used).map(([name, key]) => [name, typeof key]))
  for (const [name, key] of Object.entries(used)) if (key) await terminal.change(`key used by ${name}`, [...note, ...place, '--body', 'Borrowed key', '--idempotency-key', key])
  record('profile', world.dump())
}

async function lostConnection(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const helper = await installLossyHelper(world)
  const note = (text) => ['card', 'create', '--idea', idea, '--kind', 'note', ...place, '--body', text]
  const texts = async () => JSON.parse((await world.cli(['graph', 'query', '--idea', idea, '--kind', 'block'])).stdout).result.items.map(({ payload }) => payload.text).sort()
  const attempts = {
    'endpoint gone': ['exit 20'], 'other user refused': ['exit 21'], 'call failed once': ['exit 22', 'pass'], 'call failed twice': ['exit 22', 'exit 22'], 'bad frame': ['exit 23'], 'helper left once': ['exit 0', 'pass'], 'helper left twice': ['exit 0', 'exit 0'], 'helper broke': ['exit 9'],
    'cut before the request arrived': ['cut'], 'answer lost': ['drop'], 'no greeting': ['silent'], 'no answer': ['hold'],
  }
  for (const [name, plan] of Object.entries(attempts)) {
    helper.plan(plan)
    helper.hurry(['silent', 'hold'].includes(plan[0]))
    const base = terminal.revision
    await terminal.change(name, note(name))
    helper.hurry(false)
    record(`${name}, calls`, helper.calls())
    await terminal.status(`${name}, status`)
    record(`${name}, saved`, await texts())
    await terminal.change(`${name}, sent again`, note(name), { revision: base })
    record(`${name}, saved after sending again`, await texts())
    await terminal.status(`${name}, status after sending again`)
  }
  for (const [name, plan] of Object.entries({ 'read, answer lost': ['drop'], 'read, call failed once': ['exit 22', 'pass'] })) {
    helper.plan(plan)
    await terminal.read(name, ['idea', 'list'])
    record(`${name}, calls`, helper.calls())
  }
  for (const [name, plan] of Object.entries({ 'batch, answer lost': ['drop'], 'batch, endpoint gone': ['exit 20'] })) {
    helper.plan(plan)
    const body = JSON.stringify(envelope('command.batch', batchOf(terminal.revision, name.replaceAll(' ', '-'), [['card.create', { ideaId: idea, kind: 'note', body: name, position: { x: 0, y: 0 } }]])))
    await terminal.read(name, ['batch', ...AGENT], { input: body })
    record(`${name}, calls`, helper.calls())
    await terminal.status(`${name}, status`)
  }
  const session = startSession(world)
  await session.ask(call('warm', 'profile.status'))
  helper.calls()
  helper.plan(['drop'])
  const body = batchOf(terminal.revision, 'mcp-lost', [['card.create', { ideaId: idea, kind: 'note', body: 'MCP answer lost', position: { x: 0, y: 0 } }]])
  record('MCP, answer lost', said(await session.ask(call('lost', 'command.batch', body))))
  record('MCP, calls', helper.calls())
  record('MCP, sent again', said(await session.ask(call('again', 'command.batch', body))))
  record('MCP, end', await session.end())
  helper.remove()
  await terminal.status('status at the end')
  record('texts at the end', await texts())
  await world.close()
  record('profile', world.dump())
}

async function typingDuringWrites(world, record) {
  const page = await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await page.getByRole('button', { name: 'Add note' }).first().click()
  await page.getByRole('textbox', { name: 'Note body' }).click()
  const editor = page.locator('[contenteditable="true"]').first()
  await editor.waitFor()
  await until(() => editor.evaluate((element) => element.contains(document.activeElement)), 'the Note to take the keys')
  const helper = await installLossyHelper(world)
  const words = []
  const quiet = async () => {
    let last
    await until(async () => { const { revision } = JSON.parse((await world.cli(['status'])).stdout).result; const same = revision === last; last = revision; return same }, 'typed text to be saved')
    return last
  }
  let made = 0
  const refusals = new Set()
  for (let attempt = 0; made < 8 && attempt < 40; attempt++) {
    const revision = await quiet()
    const titles = many(20, (index) => ['card.create', { ideaId: idea, kind: 'title', body: `Title ${made}-${index}`, position: { x: 600 + index * 400, y: made * 200 } }])
    helper.plan(['tell'])
    const write = world.cli(['batch', ...AGENT], { input: JSON.stringify(envelope('command.batch', batchOf(revision, `typing-${attempt}`, titles))) })
    await helper.sent()
    await delay((attempt % 10) * 15)
    for (let index = 0; index < 4; index++) {
      const word = `w${attempt}-${index}.`
      words.push(word)
      await page.keyboard.type(`${word} `, { delay: 8 })
    }
    const reply = JSON.parse((await write).stdout)
    if (reply.ok) made++
    else refusals.add(reply.error.code)
  }
  helper.remove()
  record('a write got through while typing', made > 0)
  record('refusals other than conflict', [...refusals].filter((code) => code !== 'conflict'))
  await world.settle()
  const saved = async () => JSON.parse((await world.cli(['graph', 'query', '--idea', idea, '--kind', 'block', '--limit', '200'])).stdout).result.items.map(({ payload }) => payload.text)
  const check = async (name) => {
    const texts = await saved()
    const typed = texts.find((text) => !text.startsWith('Title '))
    if (!typed) throw new Error('The Note was not read')
    record(`${name}, words missing`, words.filter((word) => !typed.includes(word)))
    record(`${name}, every title of the writes that got through`, texts.filter((text) => text.startsWith('Title ')).length === made * 20)
    return typed
  }
  await check('open')
  await world.close()
  await check('closed')
}

async function writeWhileClosing(world, record) {
  await openApp(world)
  const helper = await installLossyHelper(world)
  const read = async (args) => JSON.parse((await world.cli(args)).stdout).result
  const idea = (await read(['idea', 'list'])).items[0].recordId
  const texts = async () => (await read(['graph', 'query', '--idea', idea, '--kind', 'block'])).items.map(({ payload }) => payload.text)
  let saves = 0
  for (const [round, wait] of [0, 0, 30, 30, 90, 90, 250, 250].entries()) {
    const typed = round % 2 ? `typed${round}` : ''
    const name = `Round ${round}`
    if (typed) {
      await world.page.getByRole('button', { name: 'Add note' }).first().click()
      const added = world.page.getByRole('textbox', { name: 'Note body' })
      if (await added.count()) await added.last().click()
      await until(() => world.page.evaluate(() => document.activeElement?.isContentEditable), 'the Note to take the keys')
      await world.page.keyboard.type('Note')
      await world.settle()
    }
    const { revision } = await read(['status'])
    helper.plan(['tell'])
    const write = world.cli(['card', 'create', '--idea', idea, '--kind', 'title', '--x', '900', '--y', String(round * 200), '--body', name, '--expected-revision', String(revision), '--apply', ...AGENT])
    await helper.sent()
    if (typed) await world.page.keyboard.type(` ${typed}`)
    await delay(wait)
    const { code } = await world.closeNow()
    const reply = JSON.parse((await write).stdout)
    const saved = await texts()
    const kept = saved.includes(name)
    if (kept) saves++
    const unknown = reply.cli?.live?.admission === 'unknown'
    record(name, { appCode: code, answerIsTrue: reply.ok ? kept : unknown || !kept, titles: saved.filter((text) => text === name).length <= 1, typedKept: !typed || saved.some((text) => text.includes(typed)) })
    await openApp(world)
    record(`${name}, on the Board`, (await world.page.getByText(name, { exact: true }).count() > 0) === kept)
  }
  if (!saves) throw new Error('No write got through')
  helper.remove()
  await world.close()
}

async function productFolder(world, record) {
  const root = path.join(world.environment.APPDATA, 'Eido')
  if (path.relative(world.home, root).startsWith('..')) throw new Error('The product folder is outside the test folder')
  await openApp(world)
  await world.close()
  await openTerminal(world, record).read('test folder', ['status'])
  const go = async (name, args, input) => { const result = await plainCli(world, [...args, ...(args[0] === 'mcp' ? [] : AGENT.filter(() => args.includes('--apply')))], { input }); record(name, view(world, result)); return JSON.parse(result.stdout.split('\n')[0]) }
  const nothing = await go('empty product folder', ['status'])
  if (nothing.ok) throw new Error('The CLI found a Profile outside this test')
  mkdirSync(root, { recursive: true })
  renameSync(path.join(world.root, 'profiles'), path.join(root, 'profiles'))
  const { revision } = (await go('status', ['status'])).result
  const idea = (await go('ideas', ['idea', 'list'])).result.items[0].recordId
  await go('write', ['card', 'create', '--idea', idea, '--kind', 'note', ...place, '--body', 'In the product folder', '--expected-revision', String(revision), '--apply'])
  record('MCP', view(world, await plainCli(world, ['mcp', ...AGENT], { input: `${JSON.stringify(call(1, 'graph.query', { ownerIds: [`board:${idea}`] }))}\n` })))
  record('test folder stays empty', !existsSync(databaseIn(world.root)))
  record('profile', dumpProfile(root))
}

export default [
  { id: 'cli-limits', area: 'cli-mcp', run: limits },
  { id: 'cli-lost-connection', area: 'cli-mcp', run: lostConnection },
  { id: 'cli-typing-during-writes', area: 'cli-mcp', run: typingDuringWrites },
  { id: 'cli-write-while-closing', area: 'cli-mcp', run: writeWhileClosing },
  { id: 'cli-product-folder', area: 'cli-mcp', run: productFolder },
]
