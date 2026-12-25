import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { AGENT, batchOf, created, envelope, openTerminal } from './cli-mcp.mjs'
import { made, on } from './commands-gaps.mjs'
import { listFiles } from './dump.mjs'
import { claimFile, databaseOf } from './storage.mjs'
import { pack } from './storage-profiles.mjs'
import { createWorld } from './world.mjs'

const fixtureOf = (version) => path.join(import.meta.dirname, '..', 'fixtures', `commands-agent-${version}.json.gz`)

const saved = (version) => JSON.parse(gunzipSync(readFileSync(fixtureOf(version))).toString('utf8'))
export const agentRequests = (version) => JSON.parse(Buffer.from(saved(version)['requests.json'], 'base64').toString('utf8'))

export const startFromAgent = (version, ending = 'note') => async (root) => {
  const files = saved(version)
  const folder = path.dirname(databaseOf(root))
  mkdirSync(folder, { recursive: true })
  for (const [name, bytes] of Object.entries(files).filter(([name]) => name.startsWith(`${ending}/`))) writeFileSync(path.join(folder, path.basename(name)), Buffer.from(bytes, 'base64'))
  claimFile(root)
}

async function agentWork(world, terminal, keep) {
  const requests = []
  const idea = (await terminal.must('board', ['idea', 'create', 'Old agent work'])).commandResults[0].ideaId
  const send = async (name, commands) => {
    const key = `old-${name.replaceAll(' ', '-')}`
    const inside = JSON.parse(JSON.stringify(commands).replaceAll('"createdByCommandId":"#', `"createdByCommandId":"${key}-`)).map(([command, payload]) => [command, { ideaId: idea, ...payload }])
    await world.advance()
    const input = envelope('command.batch', batchOf(terminal.revision, key, inside))
    const reply = await terminal.read(name, ['batch', ...AGENT], { input: JSON.stringify(input) })
    if (!reply.ok) throw new Error(`${name} was refused: ${JSON.stringify(reply.error)}`)
    requests.push([name, input])
    return reply
  }
  const card = async (name, kind, x, y, body) => created((await send(name, [['card.create', { kind, position: { x, y }, ...(body ? { body } : {}) }]])).result)
  const connect = (name, from, to, more = {}) => send(name, [['connection.create', { from: on(from), to: on(to), strength: 'strong', polarity: 'helps', ...more }]])
  const note = await card('note', 'note', 0, 0, 'Old note')
  const first = await card('first question', 'askAi', 400, 0, 'First?')
  const second = await card('second question', 'askAi', 1200, 0, 'Second?')
  const third = await card('third question', 'askAi', 1200, 500, 'Third?')
  const talk = await card('talk', 'conversation', 1200, 1000)
  const group = await card('group', 'group', -1200, 0)
  await connect('note to first', note, first, { reason: 'Old reason' })
  await connect('first to second', first, second)
  await connect('first to third', first, third, { strength: 'weak', polarity: 'pushesAgainst', reason: 'Again' })
  await connect('second to talk', second, talk)
  await send('note into group', [['group.membership.set', { card: on(note), group: on(group) }]])
  await send('rewrite', [['card.update-content', { cardId: note, body: 'Old note, rewritten' }]])
  await send('colour', [['card.set-identity', { card: on(note), identity: { preset: 'mint', fill: 'soft' } }]])
  await send('a chain in one go', [
    ['card.create', { kind: 'askAi', position: { x: 0, y: 3000 }, body: 'One?' }], ['card.create', { kind: 'askAi', position: { x: 800, y: 3000 }, body: 'Two?' }], ['card.create', { kind: 'askAi', position: { x: 1600, y: 3000 }, body: 'Three?' }],
    ['connection.create', { from: made(0), to: made(1), strength: 'strong', polarity: 'helps' }], ['connection.create', { from: made(1), to: made(2), strength: 'weak', polarity: 'helps', reason: 'Chain' }], ['connection.create', { from: made(0), to: made(2), strength: 'strong', polarity: 'helps' }],
  ])
  await send('two lines', [['connection.create', { from: on(third), to: on(second), strength: 'strong', polarity: 'helps' }], ['connection.create', { from: on(third), to: on(talk), strength: 'strong', polarity: 'helps' }]])
  await send('a new question to an old one', [['card.create', { kind: 'askAi', position: { x: 0, y: 4000 }, body: 'New?' }], ['connection.create', { from: made(0), to: on(first), strength: 'strong', polarity: 'helps' }]])
  keep('line')
  await send('note deleted', [['card.delete', { cardId: note }]])
  keep('note')
  return { idea, first, second, third, talk, group, requests }
}

export async function makeAgentProfile({ target, helperFrom }) {
  const world = await createWorld({ target, helperFrom, firstStart: 1000 })
  try {
    await world.open({ waitFor: '' })
    await world.page.getByRole('button', { name: 'Ask AI', exact: true }).last().waitFor()
    await world.settle()
    await world.close()
    const seen = {}
    const terminal = openTerminal(world, (name, value) => { seen[name] = value })
    await terminal.status('status')
    const folder = path.dirname(databaseOf(world.root))
    const files = {}
    const keep = (ending) => {
      for (const name of listFiles(folder).filter((name) => /^eido-profile\.sqlite(\.owner\.sqlite)?$/.test(name))) files[`${ending}/${name}`] = readFileSync(path.join(folder, name))
    }
    const work = await agentWork(world, terminal, keep)
    files['requests.json'] = Buffer.from(JSON.stringify(work))
    return { files, seen }
  } finally { await world.dispose() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { app: { type: 'string' }, helper: { type: 'string' }, version: { type: 'string' } } })
  if (!values.app || !values.helper || !values.version) throw new Error('Usage: node judge/lib/commands-gaps-old.mjs --app <released app folder> --helper <folder with the .exe helper> --version <x.y.z>')
  const { files, seen } = await makeAgentProfile({ target: path.resolve(values.app), helperFrom: path.resolve(values.helper) })
  writeFileSync(fixtureOf(values.version), pack(files))
  console.log(JSON.stringify(seen))
}
