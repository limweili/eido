import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { AGENT, MODS, batchOf, created, envelope, openApp, view } from './cli-mcp.mjs'
import { until } from './world.mjs'

export const on = (cardId) => ({ cardId })
export const made = (place) => ({ createdByCommandId: `#${place}` })
export const many = (count, make) => Array.from({ length: count }, (_, index) => make(index))

const LISTS = { filter: ['lanes'], select: ['options'], radar: ['axes'], matrix: ['rows', 'cols'] }
export function modDocument(kind, prefix, changes = {}) {
  const { title, state } = MODS[kind]
  const copy = structuredClone(state)
  const name = ({ frame, ...part }, index) => ({ id: `${prefix}-${index}`, ...part, ...(frame == null ? {} : { frame }) })
  if (kind === 'pad') {
    const { steps } = copy
    delete copy.steps
    copy.axes = { x: { ...name(copy.axes.x, 0), steps }, y: { ...name(copy.axes.y, 1), steps } }
  } else {
    let index = 0
    for (const list of LISTS[kind] ?? ['items']) copy[list] = copy[list].map((part) => name(part, index++))
  }
  return { kind, title, accent: '#b45309', treatOverride: null, state: copy, ...changes }
}

async function appEnd(world) {
  const child = world.electron.process()
  const gone = () => child.exitCode !== null || child.signalCode !== null
  await until(gone, 'the app to stop', 30_000).catch(() => undefined)
  const outcome = gone() ? `ended with ${child.exitCode}` : 'still open'
  await Promise.race([world.kill().catch(() => undefined), delay(3_000)])
  return outcome
}

export function openBatches(world, record, terminal, ideaId) {
  let turn = 0
  const send = async (name, commands, { agent = AGENT, dryRun = false, ...more } = {}) => {
    if (!world.page) await world.advance()
    const key = `batch-${turn++}`
    const body = batchOf(terminal.revision, key, JSON.parse(JSON.stringify(commands).replaceAll('"createdByCommandId":"#', `"createdByCommandId":"${key}-`)), { dryRun, ...more })
    const result = await world.cli(['batch', ...agent], { input: JSON.stringify(envelope('command.batch', body)) })
    record(name, view(world, result))
    const reply = JSON.parse(result.stdout)
    if (reply.ok && !dryRun) terminal.revision = reply.result.revision
    if (world.page && reply.error?.code === 'corrupt-or-recovery-required') {
      record(`${name}, app`, await appEnd(world))
      await openApp(world)
      await terminal.status(`${name}, opened again`)
    }
    return reply
  }
  const inside = (name, commands, options) => send(name, commands.map(([command, payload]) => [command, { ideaId, ...payload }]), options)
  return {
    send, inside,
    async cards(name, ...list) {
      const reply = await inside(name, list.map(([kind, x, y, more = {}]) => ['card.create', { kind, position: { x, y }, ...more }]))
      if (!reply.ok) throw new Error(`${name} failed: ${JSON.stringify(reply)}`)
      return reply.result.commandResults.map(({ cardId }) => cardId)
    },
  }
}
export { created, openApp }

export async function splitCli(world, args, pieces, { environment = {}, wait = 250 } = {}) {
  const child = spawn(process.execPath, [world.at('host', 'resources', 'app', 'dist-electron', 'eido-cli-sea.cjs'), ...args, `--eido-profile-proof-root=${world.root}`], {
    env: { ...world.environment, EIDO_JUDGE_ROLE: 'cli', EIDO_JUDGE_EXEC_PATH: world.at('host', 'resources', 'bin', 'eido.exe'), ...environment }, cwd: world.home, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const out = [[], []]
  child.stdout.on('data', (chunk) => out[0].push(chunk))
  child.stderr.on('data', (chunk) => out[1].push(chunk))
  child.stdin.on('error', () => undefined)
  const ended = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
  for (const piece of pieces) {
    await new Promise((resolve) => child.stdin.write(piece, () => resolve()))
    await delay(wait)
  }
  child.stdin.end()
  const code = await ended
  return { code, stdout: Buffer.concat(out[0]).toString(), stderr: Buffer.concat(out[1]).toString() }
}

export function cutInside(text, letter) {
  const bytes = Buffer.from(text)
  const at = bytes.indexOf(Buffer.from(letter)) + 1
  if (!at || Buffer.byteLength(letter) < 2) throw new Error('Nothing to cut')
  return [bytes.subarray(0, at), bytes.subarray(at)]
}
