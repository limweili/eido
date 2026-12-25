import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { AGENT, call, envelope, importHarbour, locatorFile, openApp, openTerminal, waitLonger, watchEnd } from '../lib/cli-mcp.mjs'
import { said, startSession } from '../lib/cli-mcp-client.mjs'
import { frame, installScriptedHelper, liveHelpers, readLocator, talkToApp } from '../lib/commands-gaps-live.mjs'
import { until } from '../lib/world.mjs'

const reply = (more) => JSON.stringify({ version: 1, requestId: '%R', ok: true, result: { a: 1 }, ...more })
const greeting = (more) => JSON.stringify({ version: 1, kind: 'ready', generation: '%G', ...more })

async function brokenAnswers(world, record) {
  await openApp(world)
  const timers = world.at('state', 'timers.json')
  writeFileSync(timers, JSON.stringify({ ...JSON.parse(readFileSync(timers, 'utf8')), 25: 4_000 }))
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const helper = await installScriptedHelper(world)
  const locator = locatorFile(world)
  const saved = world.at('files', 'locator-copy')
  copyFileSync(locator, saved)
  const early = {
    'half a frame head': ['raw', Buffer.from([0, 0]), 0], 'half a frame': ['raw', Buffer.from([0, 0, 0, 9, 123]), 9], 'a frame that is too large': ['raw', Buffer.from([0x7f, 0xff, 0xff, 0xf0]), 'stay'], 'a control sign': ['raw', Buffer.alloc(4), 'stay'],
    'a greeting that is not JSON': ['frame', 'hello', 'stay'], 'a greeting that is not text': ['bytes', Buffer.from([0xff, 0xfe, 0xfd]), 'stay'], 'a greeting of another app': ['frame', greeting({ generation: '00000000-0000-4000-8000-000000000000' }), 'stay'], 'a greeting of the future': ['frame', greeting({ version: 2 }), 'stay'], 'a greeting with more': ['frame', greeting({ more: 1 }), 'stay'],
    'a refusal': ['frame', JSON.stringify({ version: 1, kind: 'denied', generation: '%G', reason: 'token-rejected' }), 'stay'], 'a refusal for another reason': ['frame', JSON.stringify({ version: 1, kind: 'denied', generation: '%G', reason: 'busy' }), 'stay'], 'a long greeting': ['frame', greeting({ more: 'x'.repeat(20_000) }), 'stay'],
  }
  const late = {
    'half an answer': ['raw', Buffer.from([0, 0, 0, 9, 123]), 0], 'half an answer, endpoint gone': ['raw', Buffer.from([0, 0]), 20], 'half an answer, other user': ['raw', Buffer.from([0, 0]), 21], 'half an answer, call failed': ['raw', Buffer.from([0, 0]), 22], 'half an answer, bad frame': ['raw', Buffer.from([0, 0]), 23], 'half an answer, broke': ['raw', Buffer.from([0, 0]), 9],
    'an answer that is too large': ['raw', Buffer.from([0x7f, 0xff, 0xff, 0xf0]), 'stay'], 'an answer that is not JSON': ['frame', 'hello', 'stay'], 'an answer to another request': ['frame', reply({ requestId: 'other' }), 'stay'], 'an answer of the future': ['frame', reply({ version: 2 }), 'stay'], 'an answer with more': ['frame', reply({ more: 1 }), 'stay'],
    'an answer without a result': ['frame', reply({ result: 1 }), 'stay'], 'an answer without an error': ['frame', JSON.stringify({ version: 1, requestId: '%R', ok: false, error: 1 }), 'stay'], 'an answer that is a list': ['frame', '[]', 'stay'], 'an answer to the question but empty': ['frame', reply({ result: {} }), 'stay'],
    'an error of an unknown kind': ['frame', JSON.stringify({ version: 1, requestId: '%R', ok: false, error: { code: 'weather', message: 'Rain', retryable: true } }), 'stay'],
  }
  const requests = {
    read: [['idea', 'list']], write: [['idea', 'create', 'Never', '--expected-revision', String(terminal.revision), '--apply', ...AGENT]], run: [['run', h.ask, '--idea', h.idea, ...AGENT]], 'run status': [['run', 'status', 'run-1', ...AGENT]],
    batch: [['batch', ...AGENT], JSON.stringify(envelope('profile.status'))], 'batch run': [['batch', ...AGENT], JSON.stringify(envelope('run.submit', { ideaId: h.idea, targetCardId: h.ask, variationCount: 1 }))],
  }
  helper.use(true)
  for (const [when, list, names] of [['early', early, ['read', 'run']], ['late', late, ['read', 'write', 'run', 'run status', 'batch', 'batch run']]]) {
    for (const [name, [kind, body, end]] of Object.entries(list)) {
      for (const request of names) {
        helper.plan([name, when, kind, body, end], [name, when, kind, body, end])
        const [args, input] = requests[request]
        await terminal.read(`${name}, ${request}`, args, input ? { input } : undefined)
        record(`${name}, ${request}, tries`, helper.calls().length)
      }
    }
  }
  for (const [name, kind] of [['the app went away', 'lose'], ['the address was damaged', 'spoil']]) {
    for (const request of ['read', 'run', 'batch run']) {
      helper.plan([name, 'early', kind, locator, 0])
      const [args, input] = requests[request]
      await terminal.read(`${name} between two tries, ${request}`, args, input ? { input } : undefined)
      copyFileSync(saved, locator)
    }
  }
  const session = startSession(world)
  await session.ask({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'judge', version: '1' } } })
  for (const name of ['half an answer', 'an answer to another request', 'an error of an unknown kind', 'an answer with more']) {
    const [kind, body, end] = late[name]
    for (const [operation, args] of [['profile.status', {}], ['run.submit', { ideaId: h.idea, targetCardId: h.ask, variationCount: 1 }]]) {
      helper.plan([name, 'late', kind, body, end])
      record(`MCP, ${name}, ${operation}`, said(await session.ask(call(`${name} ${operation}`, operation, args))))
    }
  }
  record('MCP, end', await session.end())
  helper.use(false)
  await terminal.status('status at the end')
  await terminal.read('ideas at the end', ['idea', 'list'])
  await world.close()
  record('profile', world.dump())
}

async function brokenCallers(world, record) {
  const page = await openApp(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const { generation, token } = readLocator(world)
  const hello = (more) => frame({ version: 1, kind: 'hello', generation, token, client: 'judge', sessionId: 'caller', ...more })
  const status = frame(envelope('profile.status'))
  const talks = {
    'a good caller': [hello(), status], 'two questions': [hello(), status, frame(envelope('ideas.list'))],
    'a wrong token': [hello({ token: token.replace(/^./, (first) => (first === 'A' ? 'B' : 'A')) })], 'an old app': [hello({ generation: '00000000-0000-4000-8000-000000000000' })],
    'no token': [hello({ token: undefined })], 'a future hello': [hello({ version: 2 })], 'no name': [hello({ client: '' })], 'a name with a line end': [hello({ client: 'a\nb' })], 'a long name': [hello({ client: 'n'.repeat(5000) })], 'a hello that is not JSON': [frame('hello')], 'a hello that is not text': [frame(Buffer.from([0xff, 0xfe]))], 'a long hello': [hello({ more: 'x'.repeat(20_000) })],
    'a question that is not JSON': [hello(), frame('status')], 'a question that is not text': [hello(), frame(Buffer.from([0xc3, 0x28]))], 'a question that is a list': [hello(), frame([])], 'a question of the future': [hello(), frame({ ...envelope('profile.status'), version: 2 })], 'an unknown question': [hello(), frame(envelope('card.fly'))],
    'half a hello': [hello().subarray(0, 40)], 'a second hello': [hello(), hello()],
  }
  for (const [name, pieces] of Object.entries(talks)) {
    record(name, await talkToApp(world, pieces, name === 'half a hello' ? 3_000 : undefined))
    record(`${name}, then the app answers`, (await talkToApp(world, [hello(), status])).frames.at(-1)?.ok)
  }
  await terminal.read('ideas', ['idea', 'list'])
  const owned = await liveHelpers(world)
  for (const pid of owned) process.kill(pid)
  await terminal.eventually('connection helper stopped, status', ['status'], (answer) => answer.ok === false || answer.result?.revision)
  await page.getByRole('button', { name: 'Add note' }).first().click()
  await world.settle()
  record('the app goes on', await page.getByRole('textbox', { name: 'Note body' }).count())
  await terminal.read('connection helper stopped, ideas', ['idea', 'list'])
  await terminal.read('connection helper stopped, run', ['run', 'status', 'run-1', ...AGENT])
  await terminal.read('connection helper stopped, write', ['idea', 'create', 'Never', '--expected-revision', String(terminal.revision), '--apply', ...AGENT])
  await world.close()
  await terminal.status('closed')
  await openApp(world)
  await terminal.read('opened again', ['idea', 'list'])
  await world.close()
  record('profile', world.dump())
}

async function slowWindow(world, record) {
  waitLonger(world)
  writeFileSync(world.at('state', 'timers.json'), JSON.stringify({ 5_000: 60_000, 10_000: 3_000, 30_000: 170_000 }))
  const page = await openApp(world)
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const question = async (name, x) => (await terminal.must(name, ['card', 'create', '--idea', h.idea, '--kind', 'askAi', '--x', String(x), '--y', '-1500', '--body', name])).commandResults[0].cardId
  const [first, second] = [await question('first question', 0), await question('second question', 600)]
  const started = await terminal.read('run without a key', ['run', first, '--idea', h.idea, ...AGENT])
  const runId = started.result?.runId ?? 'run-1'
  await world.settle()
  await terminal.status('status after the run')
  const freeze = async () => {
    const busy = page.evaluate(() => { window.judgeFrozen = true; setTimeout(() => { const end = performance.timeOrigin + performance.now() + 9_000; while (performance.timeOrigin + performance.now() < end); window.judgeFrozen = false }, 0) })
    await busy
    return async () => { await until(() => page.evaluate(() => !window.judgeFrozen), 'the window to answer again') }
  }
  for (const [name, args] of Object.entries({ 'run status': ['run', 'status', runId], 'run read': ['run', 'read', runId], run: ['run', second, '--idea', h.idea] })) {
    const thaw = await freeze()
    await terminal.read(`frozen window, ${name}`, [...args, ...AGENT])
    await thaw()
    await world.settle()
    await terminal.read(`awake again, ${name}`, name === 'run' ? ['graph', 'query', '--idea', h.idea, '--kind', 'card', '--limit', '100'] : [...args, ...AGENT])
  }
  await terminal.status('awake again')
  await page.reload()
  await page.waitForSelector('text=SEARCH')
  await world.settle()
  await terminal.status('after a reload, status')
  await terminal.read('after a reload, run status', ['run', 'status', 'run-1', ...AGENT])
  await terminal.read('after a reload, write', ['idea', 'create', 'After reload', '--expected-revision', String(terminal.revision), '--apply', ...AGENT])
  await world.close()
  record('profile', world.dump())
}

async function slowStart(world, record) {
  await openApp(world)
  await world.close()
  const terminal = openTerminal(world, record)
  await terminal.status('healthy')
  const app = world.at('host', 'resources', 'app', 'dist-electron', 'main.cjs')
  const main = readFileSync(app)
  const timers = readFileSync(world.at('state', 'timers.json'))
  writeFileSync(world.at('state', 'timers.json'), JSON.stringify({ ...JSON.parse(timers), 30_000: 3_000 }))
  for (const [name, code] of Object.entries({
    'the app never answers': 'setInterval(() => undefined, 1000)', 'the app answers too much': "process.stdout.write('x'.repeat(3 * 1024 * 1024)); setInterval(() => undefined, 1000)",
    'the app answers with a wrong code': `process.stdout.write(${JSON.stringify(`${JSON.stringify({ version: 1, requestId: null, ok: false, error: { code: 'busy', message: 'x', retryable: true } })}\n`)}, () => process.exit(0))`,
    'the app failed to start': `process.stdout.write(${JSON.stringify(`${JSON.stringify({ version: 1, requestId: null, ok: false, error: { code: 'internal', message: 'x', retryable: false } })}\n`)}, () => process.exit(8))`,
  })) {
    writeFileSync(app, code)
    await terminal.read(name, ['status'])
    await terminal.read(`${name}, batch`, ['batch', ...AGENT], { input: JSON.stringify(envelope('profile.status')) })
    record(`${name}, MCP`, (await world.mcp([call('one', 'profile.status')])).stdout.map(said))
  }
  writeFileSync(app, main)
  writeFileSync(world.at('state', 'timers.json'), timers)
  await terminal.status('healthy again')
}

async function storageLost(world, record) {
  const terminal = openTerminal(world, record)
  await openApp(world)
  await terminal.status('open')
  await world.settle()
  const pids = await world.electron.evaluate(({ app }) => app.getAppMetrics().filter(({ serviceName }) => /node/i.test(serviceName ?? '')).map(({ pid }) => pid))
  record('storage processes', pids.length)
  const end = watchEnd(world)
  process.kill(pids[0])
  record('storage process killed, app', await end())
  record('storage process killed, desktop', world.scrub(world.desktop()))
  await terminal.status('closed after the kill')
  const revision = terminal.revision
  const file = world.at('host', 'resources', 'app', 'dist-electron', 'profile-utility.cjs')
  const good = readFileSync(file)
  const timers = readFileSync(world.at('state', 'timers.json'))
  const wrap = (body) => `const port = process.parentPort; const on = port.on.bind(port); let seen = 0; port.on = (name, work) => on(name, (event) => { const text = JSON.stringify(event.data ?? null); seen++; ${body} work(event) }); port.once = port.on;\n${good}`
  const write = (at) => ['idea', 'create', 'Never', '--expected-revision', String(at), '--apply', ...AGENT]
  for (const [name, code] of Object.entries({
    'storage stops at once': 'process.exit(3)', 'storage never gets ready': 'setInterval(() => undefined, 1000)', 'storage talks junk': "process.parentPort.postMessage('junk'); setInterval(() => undefined, 1000)", 'storage answers before it is ready': "process.parentPort.postMessage({ version: 1, kind: 'response', requestId: 'x', operation: 'status', ok: true, value: {} }); setInterval(() => undefined, 1000)",
    'storage dies on a change': wrap('if (/idea\\.create/.test(text)) { process.exit(9); return }'), 'storage dies on a read': wrap("if (/\"operation\":\"query\"/.test(text)) { process.exit(9); return }"), 'storage dies when it should close': wrap("if (/\"operation\":\"close\"/.test(text)) { process.exit(9); return }"),
  })) {
    writeFileSync(file, code)
    writeFileSync(world.at('state', 'timers.json'), JSON.stringify({ ...JSON.parse(timers), 15_000: 4_000 }))
    await terminal.read(`${name}, ideas`, ['idea', 'list'])
    await terminal.read(`${name}, write`, write(revision))
    writeFileSync(file, good)
    writeFileSync(world.at('state', 'timers.json'), timers)
    await terminal.status(`${name}, healthy again`)
    record(`${name}, saved`, terminal.revision - revision)
  }
  await openApp(world)
  await terminal.read('opened again', ['idea', 'list'])
  await world.close()
  record('profile', world.dump())
}

async function mcpPieces(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  await world.cli(['--version'])
  const session = startSession(world)
  const wait = async (name, count, ...pieces) => {
    const before = session.replies.length
    for (const piece of pieces) {
      session.send(piece)
      await new Promise((done) => setTimeout(done, 60))
    }
    await session.when(() => session.replies.length >= before + count, name)
    record(name, session.replies.slice(before).map(said))
  }
  const line = (id) => `${JSON.stringify(call(id, 'profile.status'))}\n`
  await wait('good', 1, line('good'))
  await wait('one long line in many pieces', 2, 'x'.repeat(400_000), 'y'.repeat(400_000), 'z'.repeat(400_000), `\n${line('after the long line')}`)
  await wait('a long line that ends in the next piece', 2, 'x'.repeat(600_000), `tail\n${line('after the tail')}`)
  await wait('Windows line ends', 2, line('crlf one').replace('\n', '\r\n'), line('crlf two').replace('\n', '\r\n'))
  await wait('empty lines', 3, '\n\n', line('after empty lines'))
  await wait('a letter cut in two', 1, Buffer.from('{"jsonrpc":"2.0","id":"\u00e9').subarray(0, -1), Buffer.concat([Buffer.from([0xa9]), Buffer.from('","method":"ping"}\n')]))
  await wait('not text', 1, Buffer.concat([Buffer.from('{"jsonrpc":"2.0","id":"bad'), Buffer.from([0xff]), Buffer.from('","method":"ping"}\n')]))
  await wait('three in one piece', 3, line('a') + line('b') + line('c'))
  session.send('{"jsonrpc":"2.0","id":"never ended","method":"ping"}')
  record('end in the middle of a line', await session.end())
  record('replies after the end', session.replies.length)
  const second = startSession(world)
  await second.ask(call('warm', 'profile.status'))
  second.child.stdout.destroy()
  second.send(call('nobody listens', 'profile.status'))
  const { code, signal, stderr } = await second.ended
  record('nobody reads the answers', { code, signal, stderr })
  await terminal.status('status at the end')
  await world.close()
}

export default [
  { id: 'commands-broken-answers', area: 'cli-mcp', run: brokenAnswers },
  { id: 'commands-broken-callers', area: 'cli-mcp', run: brokenCallers },
  { id: 'commands-slow-window', area: 'cli-mcp', run: slowWindow },
  { id: 'commands-slow-start', area: 'cli-mcp', run: slowStart },
  { id: 'commands-storage-lost', area: 'cli-mcp', run: storageLost },
  { id: 'commands-mcp-pieces', area: 'cli-mcp', run: mcpPieces },
]
