import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { run } from './world.mjs'

export const AGENT = ['--agent-client', 'judge', '--agent-session', 'session-1']
export const link = (idea, card) => `eido://app/?idea=${encodeURIComponent(idea)}&card=${encodeURIComponent(card)}`
const digest = (value) => createHash('sha256').update(value).digest('hex')
const parse = (text) => { try { return JSON.parse(text) } catch { return undefined } }

export function view(world, result) {
  const stdout = world.scrub(result.stdout.replaceAll(world.home.replaceAll('\\', '\\\\\\\\'), '<home>'))
  const json = parse(stdout)
  return { code: result.code, stderr: result.stderr, ...(json === undefined ? { stdout } : { json, stdoutDigest: digest(stdout) }) }
}

const patient = new WeakSet()

export function waitLonger(world) {
  if (patient.has(world)) return
  patient.add(world)
  writeFileSync(world.at('state', 'timers.json'), JSON.stringify({ 5000: 60_000, 30_000: 170_000 }))
  const { cli } = world
  world.cli = (args, options) => cli(args, { timeout: 180_000, ...options })
}

export async function openApp(world, options = {}) {
  waitLonger(world)
  const page = await world.open({ ...options, args: ['--disable-gpu', '--disable-partial-raster', '--disable-checker-imaging', '--disable-low-res-tiling'] })
  await page.getByRole('toolbar', { name: 'Canvas tools' }).waitFor()
  return page
}

const pause = (time) => new Promise((done) => setTimeout(done, time))

export function watchEnd(world) {
  const child = world.electron.process()
  const ended = new Promise((done) => child.once('exit', (code) => done(`ended with ${code}`)))
  return async () => {
    const outcome = await Promise.race([ended, pause(60_000).then(() => 'still open')])
    await Promise.race([world.kill().catch(() => undefined), pause(3000)])
    return outcome
  }
}

function passTime(world) {
  const file = world.at('state', 'clock')
  writeFileSync(file, String(Number(readFileSync(file, 'utf8')) + 100))
}

export function openTerminal(world, record) {
  const terminal = {
    revision: 0,
    async read(name, args, options) {
      const result = await world.cli(args, options)
      record(name, view(world, result))
      const reply = parse(result.stdout)
      if (Number.isSafeInteger(reply?.result?.revision)) terminal.revision = reply.result.revision
      return reply
    },
    refusal: (name, args, reason) => terminal.eventually(name, args, (reply) => !reply.ok && reply.error.code === reason, (reply) => !reply.ok),
    async eventually(name, args, wanted, allowed = () => true) {
      let starts
      for (let attempt = 1; attempt <= 12; attempt++) {
        const result = await world.cli(args)
        starts ??= new Map(readdirSync(world.at('state')).filter((file) => file.startsWith('starts-')).map((file) => [file, readFileSync(world.at('state', file))]))
        const reply = parse(result.stdout)
        if (!reply || !allowed(reply)) throw new Error(`${name} gave a wrong answer: ${result.stdout}${result.stderr}`)
        if (!wanted(reply) && attempt < 12) continue
        for (const [file, content] of starts) writeFileSync(world.at('state', file), content)
        const { stdoutDigest, ...seen } = view(world, result)
        delete seen.json.requestId
        record(name, seen)
        return
      }
    },
    async status(name) { return (await terminal.read(name, ['status'])).result },
    async change(name, args, { mode = '--apply', revision = terminal.revision, agent = AGENT, ...options } = {}) {
      if (!world.page) passTime(world)
      const result = await world.cli([...args, '--expected-revision', String(revision), mode, ...agent], options)
      record(name, view(world, result))
      const reply = parse(result.stdout)
      if (reply?.ok && mode === '--apply') terminal.revision = reply.result.finalRevision ?? reply.result.revision
      return reply
    },
    async tryThenApply(name, args, options) {
      await terminal.change(`${name}, dry run`, args, { ...options, mode: '--dry-run' })
      return terminal.change(name, args, options)
    },
    async must(name, args, options) {
      const reply = await terminal.change(name, args, options)
      if (!reply?.ok) throw new Error(`${name} failed: ${JSON.stringify(reply)}`)
      return reply.result
    },
  }
  return terminal
}

export const created = (result) => result.commandResults.find(({ cardId }) => cardId)?.cardId

export async function pool(items, size, work) {
  const queue = [...items]
  await Promise.all(Array.from({ length: size }, async () => { while (queue.length) await work(queue.shift()) }))
}

export function plainCli(world, args, { environment = {}, input } = {}) {
  return run(process.execPath, [world.at('host', 'resources', 'app', 'dist-electron', 'eido-cli-sea.cjs'), ...args], {
    env: { ...world.environment, EIDO_JUDGE_ROLE: 'cli', EIDO_JUDGE_EXEC_PATH: world.at('host', 'resources', 'bin', 'eido.exe'), ...environment }, input, cwd: world.home,
  })
}

export function writeInput(world, name, content) {
  const file = world.at('files', name)
  writeFileSync(file, content)
  return file
}

export function profileFiles(world) {
  const root = path.join(world.root, 'profiles', 'default')
  return Object.fromEntries(readdirSync(root).filter((name) => name.endsWith('.sqlite') && statSync(path.join(root, name)).isFile()).sort().map((name) => [name, digest(readFileSync(path.join(root, name)))]))
}

const part = (label, extra) => ({ label, ...extra })
const spec = (kind, identity, state, treatment = null) => ({ version: 1, kind, title: `${kind.toUpperCase()} MOD`, identity, treatment, state })
export const MODS = {
  mixer: spec('mixer', 'coral', { frame: 'Blend {value}.', items: [part('FACT', { v: 60, frame: '' }), part('STORY', { v: 40, frame: 'Tell it.' })] }),
  filter: spec('filter', 'red', { steps: 2, stops: ['low', 'mid', 'high'], lanes: [part('RISK', { mode: 'between', lo: 0, hi: 100, frame: '' }), part('COST', { mode: 'no-more-than', lo: 0, hi: 50, frame: 'Keep cost {value}.' })] }),
  slider: spec('slider', 'amber', { steps: 0, stops: [], items: [part('DETAIL', { v: 50, frame: 'Use {value} detail.' })] }, 'Read each value as a wish.'),
  dial: spec('dial', 'orange', { steps: 2, stops: ['light', 'balanced', 'deep'], items: [part('DEPTH', { v: 100, frame: '' })] }),
  count: spec('count', 'mint', { mode: 'ratio', steps: 4, items: [part('EXAMPLES', { n: 3, frame: 'Give {value} examples.' })] }),
  switch: spec('switch', 'green', { items: [part('SKEPTICAL', { on: true, frame: 'Challenge.' }), part('CITE', { on: false, frame: 'Cite.' })] }),
  pad: spec('pad', 'sky', { steps: 0, axes: { x: part('NOVELTY', { lo: 'OLD', hi: 'NEW', frame: '' }), y: part('RIGOR', { lo: 'LOOSE', hi: 'STRICT', frame: 'Rigor {value}.' }) }, v: { x: 25, y: 75 } }),
  select: spec('select', 'blue', { picked: 1, options: [part('NOVICE', { frame: 'Explain.' }), part('EXPERT', { frame: '' })] }),
  order: spec('order', 'orchid', { frame: '', perm: [2, 0, 1], items: [part('SPEED', { frame: '' }), part('COST', { frame: '' }), part('CARE', { frame: 'Be kind.' })] }),
  radar: spec('radar', 'purple', { steps: 0, axes: [part('WIT', { v: 10, frame: null }), part('WARMTH', { v: 50, frame: 'Be warm.' }), part('BREVITY', { v: 90, frame: null })] }),
  matrix: spec('matrix', 'slate', { steps: 3, stepNames: ['no', 'some', 'yes'], rows: [part('A'), part('B')], cols: [part('C'), part('D')], cells: [[0, 1], [2, 0]] }),
}
export const BAD_MODS = {
  mixer: { ...MODS.mixer, state: { ...MODS.mixer.state, items: [part('FACT', { v: 60, frame: '' }), part('STORY', { v: 41, frame: '' })] } },
  filter: { ...MODS.filter, state: { ...MODS.filter.state, lanes: [part('RISK', { mode: 'at-least', lo: 10, hi: 90, frame: '' })] } },
  slider: { ...MODS.slider, state: { ...MODS.slider.state, items: [part('DETAIL', { v: 101, frame: '' })] } },
  dial: { ...MODS.dial, state: { ...MODS.dial.state, stops: ['one'] } },
  count: { ...MODS.count, state: { ...MODS.count.state, items: [part('EXAMPLES', { n: 5, frame: '' })] } },
  switch: { ...MODS.switch, state: { items: [part('SKEPTICAL', { on: 'yes', frame: '' })] } },
  pad: { ...MODS.pad, state: { ...MODS.pad.state, v: { x: -1, y: 0 } } },
  select: { ...MODS.select, state: { ...MODS.select.state, picked: 2 } },
  order: { ...MODS.order, state: { ...MODS.order.state, perm: [0, 0, 1] } },
  radar: { ...MODS.radar, state: { ...MODS.radar.state, steps: 1 } },
  matrix: { ...MODS.matrix, state: { ...MODS.matrix.state, cells: [[0, 1], [2, 3]] } },
}

const AT = '2026-01-04T08:00:00.000Z'
const LATER = '2026-01-04T08:05:00.000Z'
const card = (kind, id, x, y, text, more = {}) => ({ id, kind, blocks: [{ id: `block-${id}`, text }], position: { x, y }, size: { width: 260, height: 180 }, ...more })
const wire = (id, from, to, more = {}) => ({ id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...more })
const runOf = (id, version) => ({ id, startedAt: AT, finishedAt: LATER, askAiCardId: 'ask', model: 'synthetic/model', usedCardIds: ['note'], usedConnectionIds: ['wire-note'], modIds: [], appliedMods: [], compiledInstruction: 'Read the note.', producedVersionId: version, status: 'done', kind: 'ask' })
const version = (number, text, more = {}) => ({ id: `version-${number}`, number, text, createdAt: LATER, fromRunId: `run-${number}`, ...more })
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

export const harbour = {
  version: 1, exportedAt: AT, idea: { id: 'idea-harbour', name: 'Harbour', createdAt: AT, updatedAt: AT, lastOpenedAt: AT },
  board: {
    version: 1, updatedAt: AT,
    cards: [
      card('note', 'note', 0, 0, 'Harbour opens in spring.', { title: 'Ferry' }),
      card('note', 'picture', 0, 300, 'With a picture', { assets: [{ id: 'asset-1', kind: 'image', name: 'dot.png', mimeType: 'image/png', dataUrl: pixel, size: Buffer.from(pixel.split(',')[1], 'base64').length, width: 1, height: 1, createdAt: AT }] }),
      card('askAi', 'ask', 400, 0, 'What first?', { model: 'synthetic/model' }),
      card('result', 'result', 800, 0, ''),
      card('result', 'empty-result', 800, 300, ''),
      card('conversation', 'talk', 400, 400, 'Crane or berth', { conversationStyle: 'critique', conversationTurns: 2 }),
      card('title', 'title', 0, -200, 'Harbour', { size: { width: 340, height: 70 } }),
      card('group', 'group', -900, 0, 'Facts', { size: { width: 700, height: 400 }, compressionPrompt: 'Keep dates.' }),
      card('note', 'member', -860, 80, 'Inside', { groupId: 'group' }),
      { id: 'mod', kind: 'mod', blocks: [], position: { x: 1200, y: 0 }, modV2: { kind: 'slider', title: 'SLIDER', accent: '#b45309', treatOverride: null, state: { steps: 0, stops: [], items: [{ id: 'slider-0', label: 'WARMTH', v: 50, frame: '' }] } } },
    ],
    connections: [wire('wire-note', 'note', 'ask', { reason: 'The date matters' }), wire('wire-voice', 'picture', 'ask', { meta: { aiParticipant: { model: 'synthetic/model' } } }), wire('wire-result', 'ask', 'result'), wire('wire-group', 'group', 'talk', { meta: { groupMode: 'full' } }), wire('wire-mod', 'mod', 'ask', { role: 'modifies' })],
    outputs: [{ id: 'output', resultCardId: 'result', chosenVersionId: 'version-2', versions: [
      version(1, 'Build the berths first.'), version(2, 'Build the quay wall.', { accepted: true, followUpThread: { messages: [
        { id: 'follow-1', role: 'user', text: 'Why?', createdAt: LATER, status: 'complete' }, { id: 'follow-2', role: 'assistant', text: 'It holds.', createdAt: LATER, status: 'complete' },
      ] } }), version(3, 'Build the crane.'),
    ] }],
    runs: [runOf('run-1', 'version-1'), runOf('run-2', 'version-2'), runOf('run-3', 'version-3')],
    highlightTags: [{ id: 'tag', name: 'Dates', color: 'yellow', createdAt: AT }],
    highlights: [{ id: 'mark-note', cardId: 'note', tagId: 'tag', text: 'spring', occurrence: 0, createdAt: AT }, { id: 'mark-picture', cardId: 'picture', tagId: 'tag', text: 'picture', occurrence: 0, createdAt: AT }],
  },
}

export async function importHarbour(world, document = harbour) {
  const { page } = world
  const file = writeInput(world, 'harbour.json', JSON.stringify(document))
  world.answerDialog({ canceled: false, filePaths: [file] })
  await page.keyboard.press('Control+k')
  const panel = page.getByRole('dialog', { name: 'Boards' })
  await panel.waitFor()
  await panel.getByRole('button', { name: 'More board actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Import board' }).click()
  await page.locator('header').first().getByRole('button', { name: 'Harbour', exact: true }).waitFor()
  if (await panel.isVisible()) await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await world.settle()
  const idea = JSON.parse((await world.cli(['idea', 'list'])).stdout).result.items.find(({ payload }) => payload.name === 'Harbour').recordId
  const records = await everyRecord(world, idea)
  const named = (kind, test) => records.find((item) => item.kind === kind && test(item.payload))?.recordId
  const holding = (text) => records.find((item) => item.kind === 'block' && item.payload.text === text)?.parentId
  const result = records.find(({ kind }) => kind === 'output').payload.resultCardId
  return {
    idea, records,
    note: holding('Harbour opens in spring.'), picture: holding('With a picture'), ask: holding('What first?'), talk: holding('Crane or berth'), title: holding('Harbour'),
    group: named('card', ({ kind }) => kind === 'group'), member: holding('Inside'), mod: named('card', ({ kind }) => kind === 'mod'),
    result, empty: named('card', ({ kind, id }) => kind === 'result' && id !== result), output: named('output', () => true),
    versions: records.filter(({ kind }) => kind === 'output-version').sort((a, b) => a.payload.number - b.payload.number).map(({ recordId }) => recordId),
  }
}

async function everyRecord(world, idea) {
  const items = []
  for (let cursor; ;) {
    const { result } = JSON.parse((await world.cli(['graph', 'query', '--idea', idea, '--limit', '200', ...(cursor ? ['--cursor', cursor] : [])])).stdout)
    items.push(...result.items)
    cursor = result.nextCursor
    if (!cursor) return items
  }
}

export async function withoutRoute(world, args, options) {
  const reply = parse(world.scrub((await world.cli(args, options)).stdout))
  delete reply?.requestId
  delete reply?.cli
  if (reply?.result?.owner) delete reply.result.owner
  return reply
}

export const locatorFile = (world) => path.join(world.root, 'profiles', 'default', 'agent-gateway.json')
export const envelope = (operation, params = {}, more = {}) => ({ version: 1, requestId: `request-${operation}`, operation, params, ...more })
export const batchOf = (revision, key, commands, more = {}) => ({ version: 1, schemaVersion: 1, expectedRevision: revision, idempotencyKey: key, dryRun: false, commands: commands.map(([name, payload], index) => ({ version: 1, id: `${key}-${index}`, name, payload })), ...more })
export const call = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
