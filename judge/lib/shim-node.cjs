'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const stateFile = path.join(__dirname, 'judge-state-path')
const state = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : undefined
if (state && !globalThis.__eidoJudge) {
  const role = path.basename(process.env.EIDO_JUDGE_ROLE || module.parent?.filename || process.argv[1] || 'node').replace(/\W+/g, '-')
  const startsFile = path.join(state, `starts-${role}`)
  fs.appendFileSync(startsFile, '.')
  const firstFile = path.join(state, 'first-start')
  const start = fs.statSync(startsFile).size + (fs.existsSync(firstFile) ? Number(fs.readFileSync(firstFile, 'utf8')) : 0)
  fs.appendFileSync(path.join(state, 'pids'), `${process.pid}\n`)
  const reachFile = path.join(state, 'reach')
  if (fs.existsSync(reachFile)) {
    const { flatten } = require(fs.readFileSync(reachFile, 'utf8'))
    const inspector = new (require('node:inspector').Session)()
    inspector.connect()
    inspector.post('Profiler.enable')
    inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
    const keep = ({ result = [] } = {}, shift) => {
      for (const { url, functions } of result) {
        const name = /[\\/](?:dist-electron|assets)[\\/]([\w.-]+\.c?js)$/.exec(url)?.[1]
        if (name && name !== 'judge-shim.cjs') fs.appendFileSync(path.join(state, `reached-${process.pid}`), `${JSON.stringify({ name, ranges: flatten(functions, shift) })}\n`)
      }
    }
    const take = () => inspector.post('Profiler.takePreciseCoverage', (_, taken) => keep(taken, "require('./judge-shim.cjs');".length))
    setInterval(take, 5_000).unref()
    process.on('exit', take)
    if (process.type === 'browser') {
      const pages = new Set()
      require('electron').app.on('web-contents-created', (_, page) => {
        try { page.debugger.attach('1.3') } catch { return }
        pages.add(page)
        page.once('destroyed', () => pages.delete(page))
        page.debugger.sendCommand('Profiler.enable').catch(() => undefined)
        page.debugger.sendCommand('Profiler.startPreciseCoverage', { callCount: true, detailed: true }).catch(() => undefined)
      })
      globalThis.__eidoJudgeReach = () => Promise.all([...pages].map((page) => page.debugger.sendCommand('Profiler.takePreciseCoverage').then((taken) => keep(taken, 0), () => undefined)))
      setInterval(globalThis.__eidoJudgeReach, 5_000).unref()
    }
  }
  let counter = 0
  const bytes = (size) => {
    const chunks = []
    for (let have = 0; have < size; have += 32) chunks.push(crypto.createHash('sha256').update(`${role}:${start}:${counter++}`).digest())
    return Buffer.concat(chunks).subarray(0, size)
  }
  const uuid = () => {
    const b = bytes(16)
    b[6] = (b[6] & 0x0f) | 0x40
    b[8] = (b[8] & 0x3f) | 0x80
    const h = b.toString('hex')
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
  }
  const fill = (view) => {
    const b = bytes(view.byteLength)
    new Uint8Array(view.buffer, view.byteOffset, view.byteLength).set(b)
    return view
  }
  crypto.randomUUID = uuid
  const realRandomBytes = crypto.randomBytes
  const mainProcess = process.type === 'browser'
  crypto.randomBytes = (size, done) => {
    const namesPipe = mainProcess && size === 16
    const b = namesPipe ? realRandomBytes(size) : Buffer.from(bytes(size))
    if (done) return void setImmediate(done, null, b)
    return b
  }
  crypto.randomFillSync = fill
  globalThis.crypto.randomUUID = uuid
  globalThis.crypto.getRandomValues = fill
  Math.random = () => bytes(4).readUInt32BE(0) / 2 ** 32

  const timersFile = path.join(state, 'timers.json')
  if (fs.existsSync(timersFile)) {
    const shorter = JSON.parse(fs.readFileSync(timersFile, 'utf8'))
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = (work, wait, ...args) => realSetTimeout(work, shorter[wait] ?? wait, ...args)
  }

  if (process.parentPort) {
    const realExit = process.exit.bind(process)
    const waitThen = globalThis.setTimeout
    process.exit = (code) => { if (code) waitThen(realExit, 500, code); else realExit(code) }
  }

  const RealDate = Date
  const clockFile = path.join(state, 'clock')
  let cached = 0
  let readAt = -Infinity
  const now = () => {
    const at = performance.now()
    if (at - readAt > 4) {
      cached = Number(fs.readFileSync(clockFile, 'utf8')) || cached
      readAt = at
    }
    return cached
  }
  class JudgeDate extends RealDate {
    constructor(...args) { super(...(args.length === 0 ? [now()] : args)) }
    static now() { return now() }
  }
  globalThis.Date = JudgeDate

  if (process.env.EIDO_JUDGE_EXEC_PATH) process.execPath = process.env.EIDO_JUDGE_EXEC_PATH

  const log = (entry) => fs.appendFileSync(path.join(state, 'node-network.jsonl'), `${JSON.stringify(entry)}\n`)
  const dns = require('node:dns')
  const local = (host) => host === 'localhost' || host === '127.0.0.1' || host === '::1'
  const lookup = dns.lookup
  dns.lookup = (host, options, done) => {
    if (local(host)) return lookup(host, options, done)
    log({ role, lookup: host })
    const callback = typeof options === 'function' ? options : done
    setImmediate(callback, Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: host }))
  }
  dns.promises.lookup = async (host) => {
    log({ role, lookup: host })
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: host })
  }
  if (mainProcess) {
    const { app, BrowserWindow, dialog, shell } = require('electron')
    const home = path.dirname(state)
    for (const [name, folder] of [['home', 'user'], ['appData', 'user/AppData/Roaming'], ['userData', 'user/AppData/Roaming/Eido'], ['temp', 'tmp']]) {
      const inside = path.join(home, folder)
      fs.mkdirSync(inside, { recursive: true })
      app.setPath(name, inside)
      if (path.relative(home, app.getPath(name)).startsWith('..')) throw new Error(`The judge could not isolate ${name}`)
    }
    const desktop = (entry) => fs.appendFileSync(path.join(state, 'desktop.jsonl'), `${JSON.stringify(entry)}\n`)
    const showInactive = BrowserWindow.prototype.showInactive
    BrowserWindow.prototype.show = function () {
      desktop({ call: 'show' })
      this.setSkipTaskbar(true)
      this.setPosition(-20000, 0)
      showInactive.call(this)
    }
    BrowserWindow.prototype.showInactive = BrowserWindow.prototype.show
    BrowserWindow.prototype.focus = function () { desktop({ call: 'focus' }) }
    shell.openExternal = async (url) => { desktop({ call: 'openExternal', url }) }
    shell.openPath = async (target) => { desktop({ call: 'openPath', target }); return '' }
    shell.showItemInFolder = (target) => { desktop({ call: 'showItemInFolder', target }) }
    const answers = path.join(state, 'dialogs.json')
    for (const name of ['showOpenDialog', 'showSaveDialog', 'showMessageBox']) {
      dialog[name] = async (...args) => {
        const { signal: _signal, ...options } = args.at(-1)
        desktop({ call: name, options })
        const queue = fs.existsSync(answers) ? JSON.parse(fs.readFileSync(answers, 'utf8')) : []
        const answer = queue.shift()
        fs.writeFileSync(answers, JSON.stringify(queue))
        if (answer) return answer
        return name === 'showMessageBox' ? { response: options.cancelId ?? 0, checkboxChecked: false } : { canceled: true, filePaths: [] }
      }
    }
    process.on('uncaughtException', (error) => {
      if (process.listenerCount('uncaughtException') > 2) return
      desktop({ call: 'crash', message: String(error?.message ?? error) })
      process.stderr.write(`${error?.stack ?? error}\n`)
      process.exit(1)
    })
    dialog.showErrorBox = (title, content) => { desktop({ call: 'showErrorBox', title, content }) }
  }
  const missing = (call, host) => Object.assign(new Error(`${call} ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: undefined, syscall: call, hostname: host })
  const records = { resolve: 'queryA', resolve4: 'queryA', resolve6: 'queryAaaa', resolveAny: 'queryAny', resolveCname: 'queryCname', resolveTxt: 'queryTxt', reverse: 'getHostByAddr' }
  const names = path.join(state, 'dns.json')
  const known = (name, host) => (fs.existsSync(names) ? JSON.parse(fs.readFileSync(names, 'utf8')) : {})[host]?.[name]
  for (const [name, call] of Object.entries(records)) {
    dns[name] = (host, ...rest) => {
      log({ role, [name]: host })
      const answer = known(name, host)
      setImmediate(rest.at(-1), answer ? null : missing(call, host), answer)
    }
    dns.promises[name] = async (host) => {
      log({ role, [name]: host })
      const answer = known(name, host)
      if (answer) return answer
      throw missing(call, host)
    }
  }
  const net = require('node:net')
  const routes = path.join(state, 'routes.json')
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    const [options] = Array.isArray(args[0]) ? args[0] : args
    const place = typeof options === 'object' && options ? options : typeof options === 'number' ? { port: options, host: typeof args[1] === 'string' ? args[1] : 'localhost' } : { path: options }
    if (place.path || local(place.host ?? 'localhost')) return connect.apply(this, args)
    log({ role, connect: `${place.host}:${place.port}` })
    const to = fs.existsSync(routes) ? JSON.parse(fs.readFileSync(routes, 'utf8'))[`${place.host}:${place.port}`] : undefined
    if (to) return connect.call(this, { port: to, host: '127.0.0.1' }, ...args.filter((item) => typeof item === 'function'))
    process.nextTick(() => this.destroy(Object.assign(new Error(`connect ECONNREFUSED ${place.host}:${place.port}`), { code: 'ECONNREFUSED', syscall: 'connect', address: place.host, port: place.port })))
    return this
  }
  globalThis.__eidoJudge = { role, start }
}
