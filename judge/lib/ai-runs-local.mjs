import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { until } from './world.mjs'

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ai-runs-fake.cjs')
const READY = {
  claude: { status: { out: { loggedIn: true } }, models: { out: { type: 'control_response', response: { response: { models: [{ value: 'sonnet', displayName: 'Sonnet' }, { value: 'opus', displayName: 'Opus' }], commands: [{ name: 'review', description: 'Review the work' }] } } } } },
  codex: { status: { out: 'Logged in\n' }, models: { data: [{ id: 'gpt-fast', displayName: 'GPT Fast' }, { id: 'gpt-hidden', displayName: 'Hidden', hidden: true }] }, skills: [{ name: 'tidy', description: 'Tidy the text', enabled: true, path: 'C:\\skills\\tidy' }] },
  agy: { status: {}, version: { out: '1.6.1\n' }, models: { out: 'gemini-pro\tGemini Pro\ngemini-flash\tGemini Flash\n' } },
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g

export function localAis(world, { install = ['claude', 'codex', 'agy'], answers = {} } = {}) {
  const at = (...parts) => world.at('files', 'local-ai', ...parts)
  for (const folder of ['runs', 'order', 'pids', 'gates', 'reached', 'turns/claude', 'turns/codex', 'turns/agy']) mkdirSync(at(folder), { recursive: true })
  copyFileSync(FAKE, world.at('fake.cjs'))
  let turns = 0
  let current = { ...READY, ...answers }
  const read = (file) => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
  const local = {
    install(...names) { for (const name of names) writeFileSync(world.at('bin', `${name}.cmd`), `@"${process.execPath}" "${world.at('fake.cjs')}" ${name} %*\r\n`) },
    answers(changes) {
      current = { ...current, ...changes }
      writeFileSync(at('answers.json'), JSON.stringify(current))
    },
    turn(name, ...steps) { writeFileSync(at('turns', name, `${String(++turns).padStart(3, '0')}.json`), JSON.stringify({ steps })) },
    refuseTurn(name, ...before) { writeFileSync(at('turns', name, `${String(++turns).padStart(3, '0')}.json`), JSON.stringify({ before })) },
    reached: (gate) => until(() => existsSync(at('reached', gate)), `the local AI to reach ${gate}`),
    release(gate) { writeFileSync(at('gates', gate), '') },
    runs(from = 0) {
      return readdirSync(at('runs')).sort((left, right) => left.localeCompare(right, 'en', { numeric: true })).slice(from).map((name) => ({ name, log: JSON.parse(JSON.stringify(read(path.join(at('runs'), name, 'log.jsonl'))).replace(UUID, '<uuid>').replaceAll(path.basename(world.home), '<world>').replace(/(eido-ai-)\w{6}(?!\w)/g, '$1<random>')) }))
    },
    count: (number) => until(() => readdirSync(at('runs')).length >= number, `${number} local AI runs`),
    probes: () => [...new Set(read(at('probes.jsonl')).map((entry) => JSON.stringify(entry)))].sort().map((entry) => JSON.parse(entry)),
    signIns: () => read(at('probes.jsonl')).filter(({ args }) => args.at(-1) === 'login').length,
    sessions() {
      const file = path.join(world.root, 'ai-sessions', 'references.json')
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(UUID, '<uuid>')) : 'none'
    },
    async sessionFolders() {
      const home = path.join(world.root, 'ai-sessions')
      const look = () => {
        const folders = existsSync(home) ? readdirSync(home).filter((name) => name.startsWith('session-')) : []
        const file = path.join(home, 'references.json')
        const kept = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).references.map(({ workspace }) => workspace) : []
        return { kept: folders.filter((name) => kept.includes(name)).length, unlisted: folders.filter((name) => !kept.includes(name)).length, listed: kept.length }
      }
      await until(() => look().unlisted === 0, 'the old session folders to go', 5_000).catch(() => undefined)
      return look()
    },
    async leftovers() {
      const count = () => readdirSync(world.at('tmp')).filter((name) => /^eido-(ai|cli)-/.test(name)).length
      await until(() => count() === 0, 'the temporary folders to go', 10_000).catch(() => undefined)
      return count()
    },
    alive(name) {
      return JSON.parse(readFileSync(at('pids', name), 'utf8')).map((pid) => { try { process.kill(pid, 0); return true } catch { return false } })
    },
    end(name) { for (const pid of JSON.parse(readFileSync(at('pids', name), 'utf8'))) try { process.kill(pid) } catch (error) { if (error.code !== 'ESRCH') throw error } },
    started: (name) => until(() => existsSync(at('pids', name)), `${name} to start its child`),
  }
  local.answers({})
  local.install(...install)
  return local
}

const stream = (event) => ({ send: { type: 'stream_event', event } })
export const claude = {
  start: stream({ type: 'message_start' }),
  text: (text) => stream({ type: 'content_block_delta', delta: { type: 'text_delta', text } }),
  tool: (name, input, id = 'tool-1') => ({ send: { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } } }),
  replay: (key = 'uuid') => ({ send: { type: 'user', isReplay: true, uuid: `{{${key}}}` } }),
  done: (text, more = {}) => ({ send: { type: 'result', subtype: 'success', is_error: false, result: text, session_id: 'claude-session', ...more } }),
  says: (text) => [claude.replay(), claude.start, claude.text(text.slice(0, 4)), claude.text(text.slice(4)), claude.done(text)],
}

const item = (method, params) => ({ send: { method, params: { threadId: '{{thread}}', turnId: 'turn-1', ...params } } })
export const codex = {
  item,
  begin: (id = 'i1', phase = 'final_answer') => item('item/started', { item: { type: 'agentMessage', id, text: '', phase } }),
  text: (delta, itemId = 'i1') => item('item/agentMessage/delta', { itemId, delta }),
  done: (status = 'completed') => item('turn/completed', { turn: { id: 'turn-1', status } }),
  says: (text) => [codex.begin(), codex.text(text), codex.done()],
}

const update = (value) => ({ send: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: '{{thread}}', update: value } } })
export const agy = {
  update,
  text: (text, messageId = 'm1') => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }),
  done: (stopReason = 'end_turn') => ({ send: { jsonrpc: '2.0', id: '{{id}}', result: { stopReason } } }),
  says: (text) => [agy.text(text), agy.done()],
  once: (text, status = 'SUCCESS') => [{ send: { event: 'step_update', step_update: { step_type: 'agent_response', step_index: 1, text_delta: text } } }, { send: { event: 'result', result: { status, response: text, conversation_id: 'agy-conversation' } } }],
}

export async function keepConsolesHidden(electron) {
  await electron.evaluate(() => {
    const processes = process.getBuiltinModule('node:child_process')
    if (globalThis.judgeSpawns) return
    globalThis.judgeSpawns = []
    const spawn = processes.spawn
    processes.spawn = (command, args, options) => {
      globalThis.judgeSpawns.push(Boolean(options?.windowsHide))
      return spawn.call(processes, command, args, { ...options, windowsHide: true })
    }
    const execFile = processes.execFile
    processes.execFile = Object.assign(function (command, args, options, done) {
      if (command !== 'taskkill') return Reflect.apply(execFile, processes, arguments)
      if (globalThis.judgeLateTaskkill) return setTimeout(() => done(new Error('taskkill took too long')), options.timeout)
      return execFile.call(processes, command, args, { ...options, timeout: 30_000 }, done)
    }, execFile)
  })
}

export async function chooseAi(s, id, name) {
  await s.show(id)
  await s.card(id).getByRole('button', { name: 'Choose AI' }).click()
  const dialog = await setupReady(s)
  await dialog.getByRole('button', { name: `Use ${name}` }).click()
  await dialog.waitFor({ state: 'detached' })
}

export async function setupReady(s) {
  const dialog = s.page.getByRole('dialog', { name: 'Choose an AI' })
  await dialog.waitFor()
  await until(async () => !/Checking/.test(await dialog.innerText()), 'the sign-in checks')
  return dialog
}

export async function sent(s, local, id, text) {
  const before = local.runs().length
  await s.ask(id, text)
  await local.count(before + 1)
  await s.idle(id)
}
