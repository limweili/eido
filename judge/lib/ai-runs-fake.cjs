'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const readline = require('node:readline')

fs.appendFileSync(path.join(__dirname, 'state', 'pids'), `${process.pid}\n`)
const [name, ...args] = process.argv.slice(2)
const place = path.join(__dirname, 'files', 'local-ai')
const at = (...parts) => path.join(place, ...parts)
const answers = JSON.parse(fs.readFileSync(at('answers.json'), 'utf8'))[name] ?? {}
const command = args.join(' ')
const probes = {
  claude: { 'auth status --json': 'status', 'auth login': 'login' },
  codex: { 'login status': 'status', login: 'login' },
  agy: { 'login --status': 'status', '--version': 'version', models: 'models', login: 'login' },
}
const probe = probes[name][command] ?? (name === 'claude' && command.includes('--no-session-persistence --input-format') ? 'models' : undefined)

function answer(kind) {
  fs.appendFileSync(at('probes.jsonl'), `${JSON.stringify({ name, args })}\n`)
  const { out = '', err = '', code = 0, hang } = answers[kind] ?? {}
  if (hang && kind === 'login') fs.writeFileSync(at('pids', 'login'), JSON.stringify([process.pid]))
  if (hang) return void setInterval(() => undefined, 1000)
  if (err) fs.writeSync(2, err)
  process.stdout.write(typeof out === 'string' ? out : `${JSON.stringify(out)}\n`, () => { if (kind !== 'models' || name === 'agy') process.exit(code) })
}

function run() {
  let label
  const early = []
  const log = (entry) => {
    if (label) fs.appendFileSync(at('runs', label, 'log.jsonl'), `${JSON.stringify(entry)}\n`)
    else early.push(entry)
  }
  const claim = () => {
    let number = 1
    for (;; number++) try { fs.mkdirSync(at('order', String(number))); break } catch (error) { if (error.code !== 'EEXIST') throw error }
    label = `${number}-${name}`
    fs.mkdirSync(at('runs', label))
    known.thread = `${name}-thread-${fs.readdirSync(at('runs')).filter((run) => run.endsWith(`-${name}`)).length}`
    for (const entry of early.splice(0)) log(entry)
  }
  log({ args, cwd: process.cwd(), environment: Object.keys(process.env).map((key) => key.toUpperCase()).sort() })
  const known = {}
  let asksForModels = false
  if (name !== 'codex') claim()
  const lines = []
  let wake
  const write = (value) => process.stdout.write(`${JSON.stringify(value).replace(/"\{\{(id2?)\}\}"/g, (_, key) => known[key]).replace(/\{\{(\w+)\}\}/g, (_, key) => known[key] ?? '')}\n`)
  const next = async (matches = () => true) => {
    for (;;) {
      const index = lines.findIndex(matches)
      if (index >= 0) return lines.splice(index, 1)[0]
      await new Promise((resolve) => { wake = resolve })
    }
  }
  const input = readline.createInterface({ input: process.stdin })
  input.on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { message = { text: line } }
    if (!label && !asksForModels) {
      if (name === 'codex' && message.method === 'initialize' && !message.params.clientInfo.title) {
        asksForModels = true
        fs.appendFileSync(at('probes.jsonl'), `${JSON.stringify({ name, args, asks: 'models' })}\n`)
      } else claim()
    }
    log({ input: message })
    lines.push(message)
    wake?.()
  })
  input.on('close', () => { log({ input: 'closed' }); lines.push({ closed: true }); wake?.() })
  const turn = () => {
    const files = fs.readdirSync(at('turns', name)).filter((file) => file.endsWith('.json')).sort()
    if (!files.length) return { steps: [] }
    fs.renameSync(at('turns', name, files[0]), at('turns', name, `${files[0]}.used`))
    return JSON.parse(fs.readFileSync(at('turns', name, `${files[0]}.used`), 'utf8'))
  }
  const play = async (steps) => {
    for (const step of steps) {
      if (step.send) write(step.send)
      if (step.split !== undefined) for (const byte of Buffer.from(step.split)) await new Promise((resolve) => process.stdout.write(Buffer.from([byte]), resolve))
      if (step.raw !== undefined) await new Promise((resolve) => process.stdout.write(step.raw, resolve))
      if (step.repeat) await new Promise((resolve) => process.stdout.write(`${JSON.stringify(step.send ?? step.of).replace('{{much}}', 'x'.repeat(step.repeat))}\n`, resolve))
      if (step.stderr) process.stderr.write(step.stderr)
      if (step.file) { fs.mkdirSync(path.dirname(path.resolve(step.file[0])), { recursive: true }); fs.writeFileSync(path.resolve(step.file[0]), step.file[1]) }
      if (step.child) {
        const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)', __dirname], { stdio: 'ignore', windowsHide: true })
        fs.appendFileSync(path.join(__dirname, 'state', 'pids'), `${child.pid}\n`)
        fs.writeFileSync(at('pids', label), JSON.stringify([process.pid, child.pid]))
      }
      if (step.next) {
        const message = await next((item) => !item.closed)
        known.uuid2 = message.uuid
        known.id2 = message.id
      }
      if (step.gate) {
        fs.writeFileSync(at('reached', step.gate), '')
        while (!fs.existsSync(at('gates', step.gate))) await new Promise((resolve) => setTimeout(resolve, 20))
      }
      if (step.exit !== undefined) return void process.stdout.write('', () => process.exit(step.exit))
      if (step.hang) return void setInterval(() => undefined, 1000)
    }
  }
  const claude = async () => {
    const first = await next()
    known.uuid = first.uuid
    await play(turn().steps)
  }
  const codex = async () => {
    const reply = async (method, result) => {
      const message = await next((item) => item.method === method || item.method === 'thread/resume' || item.method === 'model/list')
      if (message.method === 'thread/resume') known.thread = message.params.threadId
      if (message.method === 'model/list') return write({ id: message.id, result: answers.models ?? { data: [] } })
      write({ id: message.id, result: typeof result === 'function' ? result() : result })
    }
    await reply('initialize', {})
    await next((item) => item.method === 'initialized')
    const opening = await next((item) => ['skills/list', 'thread/start', 'thread/resume', 'model/list'].includes(item.method))
    lines.unshift(opening)
    if (opening.method === 'model/list') return reply('model/list')
    if (opening.method === 'skills/list') {
      const message = await next()
      write({ id: message.id, result: { data: message.params.cwds.map((cwd) => ({ cwd, skills: answers.skills ?? [] })) } })
    }
    const script = turn()
    if (script.before) return play(script.before)
    await reply('thread/start', () => ({ thread: { id: known.thread } }))
    await reply('turn/start', { turn: { id: 'turn-1' } })
    await play(script.steps)
  }
  const antigravity = async () => {
    if (!args.includes('acp')) {
      await next()
      return play(turn().steps)
    }
    for (;;) {
      const message = await next((item) => item.method || item.closed)
      if (message.closed) return
      if (message.method === 'initialize') write({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentInfo: { name: 'agy', version: '1.6.1' }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
      else if (message.method === 'session/new') write({ jsonrpc: '2.0', id: message.id, result: { sessionId: known.thread } })
      else if (message.method === 'session/resume') { known.thread = message.params.sessionId; write({ jsonrpc: '2.0', id: message.id, result: {} }) }
      else if (message.method === 'session/prompt') { known.id = message.id; await play(turn().steps) }
      else if (message.id) write({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
  ;({ claude, codex, agy: antigravity })[name]()
}

if (probe) answer(probe)
else run()
