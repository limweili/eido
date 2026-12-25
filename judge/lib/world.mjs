import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron } from '@playwright/test'
import { dumpProfile } from './dump.mjs'
import { electronPath, stageApp, stageHeadlessHost } from './stage.mjs'

export const START = Date.UTC(2026, 0, 5, 9, 0, 0)
const MINUTE = 60_000
const QUIET_MS = 1_200

export async function createWorld({ target, released, helperFrom, seedRoot, firstStart = 0, reach }) {
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'eido-judge-')))
  const at = (...parts) => path.join(home, ...parts)
  for (const name of ['state', 'tmp', 'user', 'user/AppData/Roaming', 'user/AppData/Local', 'bin', 'files']) mkdirSync(at(name), { recursive: true })
  const root = at('tmp', 'eido-profile-proof-judge')
  mkdirSync(root)
  if (seedRoot) await seedRoot(root)
  const app = stageApp(target, home, { state: at('state'), helperFrom })
  let clock = START
  let launches = firstStart
  if (firstStart) writeFileSync(at('state', 'first-start'), String(firstStart))
  if (reach) writeFileSync(at('state', 'reach'), path.join(import.meta.dirname, 'reach.cjs'))
  let hostExecutable
  let running
  const network = []
  const replies = []
  const writeClock = () => writeFileSync(at('state', 'clock'), String(clock))
  writeClock()

  const system = process.env.SystemRoot ?? 'C:\\Windows'
  const environment = {
    SystemRoot: system, windir: system, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
    NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS, PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE,
    PATH: [at('bin'), path.join(system, 'System32'), system].join(path.delimiter),
    TEMP: at('tmp'), TMP: at('tmp'), TMPDIR: at('tmp'),
    USERPROFILE: at('user'), HOME: at('user'), APPDATA: at('user', 'AppData', 'Roaming'), LOCALAPPDATA: at('user', 'AppData', 'Local'),
    TZ: 'UTC', LANG: 'en_US.UTF-8',
  }
  const database = path.join(root, 'profiles', 'default', 'eido-profile.sqlite')
  const proofRoot = `--eido-profile-proof-root=${root}`

  const world = {
    root, home, at, network, environment,
    get page() { return running?.page },
    get electron() { return running?.electron },
    reply(match, response) { replies.push({ match, response }) },
    async settle() {
      let last
      let quietSince = 0
      await until(async () => {
        const text = await running.page.locator('header').first().innerText().catch(() => '')
        const seen = `${text}|${headRevision(database)}`
        if (seen !== last || /saving/i.test(text)) { last = seen; quietSince = performance.now() }
        return performance.now() - quietSince > QUIET_MS
      }, 'saving to finish')
    },
    async advance(minutes = 1) {
      if (running) await world.settle()
      clock += minutes * MINUTE
      writeClock()
      await running?.page.evaluate((value) => window.__eidoJudgeSetNow(value), clock)
      await new Promise((done) => setTimeout(done, 10))
    },
    async open({ width = 1280, height = 800, args = [], waitFor = 'text=SEARCH', mode = '--eido-profile-synthetic-proof' } = {}) {
      if (running) throw new Error('The app is already open')
      launches++
      writeFileSync(path.join(app, 'dist', 'judge-state.js'), `window.__eidoJudgeState=${JSON.stringify({ now: clock, seed: launches * 1_000_003 })}`)
      const electron = await _electron.launch({
        executablePath: electronPath,
        args: [
          '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--force-device-scale-factor=1', '--force-color-profile=srgb', '--lang=en-US',
          '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion',
          app, proofRoot, ...[mode].flat(), ...args,
        ],
        env: { ...environment, EIDO_JUDGE_ROLE: '' }, cwd: home, timeout: 45_000,
      })
      const failures = []
      await electron.context().route(/^https?:\/\//, (route) => answer(route, network, replies, failures))
      const page = await electron.firstWindow()
      page.on('pageerror', (error) => failures.push(`page error: ${error.message}`))
      await electron.evaluate(({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height)
      }, { width, height })
      const paths = await electron.evaluate(({ app: running }) => ['home', 'appData', 'userData', 'temp'].map((name) => running.getPath(name)))
      for (const place of paths) if (path.relative(home, realpathSync.native(place)).startsWith('..')) throw new Error(`The app can reach ${place}, outside its test folder`)
      const session = await electron.context().newCDPSession(page)
      await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
      await page.setViewportSize({ width, height })
      const messages = []
      page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) messages.push({ type: message.type(), text: message.text() }) })
      running = { electron, page, failures, console: messages }
      if (waitFor) {
        await page.waitForSelector(waitFor, { timeout: 30_000 })
        await until(() => existsSync(path.join(root, 'profiles', 'default', 'agent-gateway.json')), 'the live gateway to start')
      }
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      return page
    },
    async screen() {
      await running.page.evaluate(() => document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))))
      let last = await capture(running.page)
      for (let attempt = 0; attempt < 12; attempt++) {
        await new Promise((done) => setTimeout(done, 120))
        const next = await capture(running.page)
        if (next.equals(last)) return next
        last = next
      }
      throw new Error('The screen never became still')
    },
    async close() {
      const open = running
      if (open) await world.settle()
      running = undefined
      if (!open) return
      if (reach) await lastReach(open.electron)
      const child = open.electron.process()
      const gone = child.exitCode === null ? new Promise((done) => child.once('exit', done)) : undefined
      await open.electron.close()
      await gone
      if (open.failures.length) throw new Error(open.failures.join('\n'))
    },
    async closeNow(how = 'window', limit = 30_000) {
      const open = running
      running = undefined
      if (reach) await lastReach(open.electron)
      const child = open.electron.process()
      const gone = child.exitCode === null ? new Promise((done) => child.once('exit', done)) : undefined
      await open.electron.evaluate(({ app: electronApp, BrowserWindow }, way) => {
        setImmediate(() => { if (way === 'window') BrowserWindow.getAllWindows()[0]?.close(); else electronApp.quit() })
      }, how).catch(() => undefined)
      const timer = setTimeout(() => child.kill(), limit)
      await gone
      clearTimeout(timer)
      return { code: child.exitCode, console: open.console, failures: open.failures }
    },
    clipboard: () => running.page.evaluate(() => window.__eidoJudgeClipboard.read()),
    setClipboard: (...entries) => running.page.evaluate((value) => window.__eidoJudgeClipboard.write(value), entries),
    nameHost(host, answers) { merge(at('state', 'dns.json'), { [host]: answers }) },
    routeHost(place, port) { merge(at('state', 'routes.json'), { [place]: port }) },
    get console() { return running?.console },
    async kill() {
      const open = running
      running = undefined
      if (!open) return
      if (reach) await lastReach(open.electron)
      const child = open.electron.process()
      const gone = new Promise((done) => child.once('exit', done))
      await run(path.join(system, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { env: environment })
      await gone
    },
    useApp(which) {
      if (running) throw new Error('Close the app before changing it')
      rmSync(app, { recursive: true, force: true, maxRetries: 10 })
      stageApp({ released, tested: target }[which], home, { state: at('state'), helperFrom })
    },
    shortenTimer(from, to) { writeFileSync(at('state', 'timers.json'), JSON.stringify({ [from]: to })) },
    async start(args, { timeout = 20_000 } = {}) {
      return run(electronPath, ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', app, ...args], { env: { ...environment, EIDO_JUDGE_ROLE: 'extra' }, cwd: home, timeout })
    },
    async headless(args, { input = '' } = {}) {
      if (!['--eido-profile-json', '--eido-cli'].includes(args[0])) throw new Error('Only the modes without a window may start here')
      hostExecutable ??= stageHeadlessHost(home)
      return run(at('host', 'Eido.exe'), args, { env: { ...environment, EIDO_JUDGE_ROLE: 'extra' }, input, cwd: at('host') })
    },
    async cli(args, { input = '', timeout = 40_000 } = {}) {
      hostExecutable ??= stageHeadlessHost(home)
      return run(process.execPath, [path.join(app, 'dist-electron', 'eido-cli-sea.cjs'), ...args, proofRoot], {
        env: { ...environment, EIDO_JUDGE_ROLE: 'cli', EIDO_JUDGE_EXEC_PATH: hostExecutable }, input, timeout, cwd: home,
      })
    },
    async mcp(messages, options) {
      const result = await world.cli(['mcp'], { ...options, input: messages.map((message) => `${typeof message === 'string' ? message : JSON.stringify(message)}\n`).join('') })
      return { ...result, stdout: result.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)) }
    },
    answerDialog(...answers) { writeFileSync(at('state', 'dialogs.json'), JSON.stringify(answers)) },
    desktop: () => lines(at('state', 'desktop.jsonl')),
    nodeNetwork: () => lines(at('state', 'node-network.jsonl')),
    dump: () => dumpProfile(root),
    scrub: (value) => scrub(value, home),
    async dispose() {
      if (running) await world.kill().catch(() => undefined)
      await stopLeftovers(at('state', 'pids'), home, environment)
      reach?.collect(at('state'))
      for (let attempt = 1; ; attempt++) {
        try { rmSync(home, { recursive: true, force: true }); return } catch (error) {
          if (attempt === 240) throw error
          await new Promise((done) => setTimeout(done, 250))
        }
      }
    },
  }
  return world
}

async function stopLeftovers(file, home, environment) {
  if (!existsSync(file)) return
  const alive = [...new Set(readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number))].filter((pid) => {
    try { process.kill(pid, 0); return true } catch { return false }
  })
  if (!alive.length) return
  const query = `Get-CimInstance Win32_Process | Where-Object { @(${alive.join(',')}) -contains $_.ProcessId } | ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }`
  const { stdout } = await run(path.join(environment.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', query], { env: process.env })
  for (const line of stdout.split(/\r?\n/)) {
    const [pid, command = ''] = [line.slice(0, line.indexOf('|')), line.slice(line.indexOf('|') + 1)]
    if (command.includes(path.basename(home))) await run(path.join(environment.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', pid, '/T', '/F'], { env: environment }).catch(() => undefined)
  }
}

const lastReach = (electron) => Promise.race([electron.evaluate(() => globalThis.__eidoJudgeReach()).catch(() => undefined), new Promise((done) => setTimeout(done, 3_000))])

const capture = (page) => page.screenshot({ animations: 'disabled', caret: 'hide', scale: 'css' })

function headRevision(file) {
  try {
    const database = new DatabaseSync(file, { readOnly: true })
    try { return database.prepare('SELECT max(rowid) AS head FROM profile_revisions').get().head } finally { database.close() }
  } catch (error) { return `unreadable: ${error.message}` }
}

export async function until(check, what, timeout = 20_000) {
  const end = performance.now() + timeout
  while (!(await check())) {
    if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 25))
  }
}

async function answer(route, network, replies, failures) {
  const request = route.request()
  const entry = { method: request.method(), url: request.url(), headers: pick(request.headers()), body: parse(request.postData()) }
  if (entry.method !== 'OPTIONS') network.push(entry)
  const index = replies.findIndex(({ match }) => match(entry))
  if (index === -1) return route.abort('internetdisconnected')
  const { response } = replies[index]
  if (!response.repeat) replies.splice(index, 1)
  try {
    if (response.abort) return await route.abort(response.abort)
    if (response.delay) await new Promise((done) => setTimeout(done, response.delay))
    await route.fulfill({ status: response.status ?? 200, headers: { 'access-control-allow-origin': '*', ...response.headers }, body: response.body ?? '' })
  } catch (error) {
    if (!/closed|canceled|cancelled/i.test(String(error))) failures.push(`reply failed: ${error.message}`)
  }
}

const SECRET = /bearer\s+\S+/i
function pick(headers) {
  const kept = {}
  for (const [name, value] of Object.entries(headers).sort()) {
    if (/^(user-agent|sec-|referer|origin|accept-|content-length)/.test(name)) continue
    kept[name] = SECRET.test(value) ? value.replace(SECRET, 'Bearer <key>') : value
  }
  return kept
}
function parse(text) { try { return JSON.parse(text) } catch { return text } }

export function run(command, args, { env, input = '', timeout = 40_000, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const out = []; const err = []
    const timer = setTimeout(() => { child.kill(); reject(new Error(`Timed out: ${args.slice(1).join(' ')}\n${Buffer.concat(err)}`)) }, timeout)
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(input)
  })
}

export function scrub(value, home) {
  const forms = [home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')]
  const visit = (item) => {
    if (typeof item === 'string') return forms.reduce((text, form) => text.replaceAll(form, '<home>'), item)
    if (Array.isArray(item)) return item.map(visit)
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, inner]) => [visit(key), visit(inner)]))
    return item
  }
  return visit(value)
}

function merge(file, more) { writeFileSync(file, JSON.stringify({ ...(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}), ...more })) }

function lines(file) { return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [] }
