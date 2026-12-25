import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { core } from './core.mjs'
import { differences } from './lib/compare.mjs'
import { createReach } from './lib/reach.mjs'
import { createWorld } from './lib/world.mjs'

const { values: options } = parseArgs({ options: {
  old: { type: 'string' }, new: { type: 'string' }, case: { type: 'string', multiple: true }, area: { type: 'string' }, core: { type: 'boolean' },
  jobs: { type: 'string', default: '3' }, reach: { type: 'string' }, recorded: { type: 'string' }, out: { type: 'string', default: path.join(import.meta.dirname, '..', '.local', 'judge') },
} })
if (!options.old || !options.new) throw new Error('Usage: node judge/run.mjs --old <released app folder> --new <built app folder> [--case id] [--area name] [--core] [--jobs n] [--reach folder] [--recorded folder of an earlier run]')
const targets = { old: path.resolve(options.old), new: path.resolve(options.new) }
for (const target of Object.values(targets)) for (const need of ['dist/index.html', 'dist-electron/main.cjs', 'package.json']) {
  if (!existsSync(path.join(target, need))) throw new Error(`${target} has no ${need}`)
}

const folder = path.join(import.meta.dirname, 'cases')
const modules = await Promise.all(readdirSync(folder).filter((name) => name.endsWith('.mjs')).sort().map((name) => import(pathToFileURL(path.join(folder, name)))))
const all = modules.flatMap((module) => module.default)
const ids = new Set()
for (const { id } of all) { if (ids.has(id)) throw new Error(`Two cases are named ${id}`); ids.add(id) }
if (options.core) options.case = [...(options.case ?? []), ...core]
for (const id of options.case ?? []) if (!ids.has(id)) throw new Error(`No case is named ${id}`)
const chosen = all.filter((item) => (!options.case || options.case.includes(item.id)) && (!options.area || item.area === options.area))
if (!chosen.length) throw new Error('No case was chosen')
const approvedFile = path.join(import.meta.dirname, 'approved.json')
const approved = existsSync(approvedFile) ? JSON.parse(readFileSync(approvedFile, 'utf8')) : []

const reach = options.reach && createReach(targets.new, path.resolve(options.reach))

async function observe(item, side) {
  const world = await createWorld({ target: targets[side], released: targets.old, helperFrom: targets.old, seedRoot: item.seedRoot, reach: side === 'new' ? reach : undefined })
  const seen = {}
  const record = (name, value) => {
    if (Object.hasOwn(seen, name)) throw new Error(`${item.id} recorded ${name} twice`)
    seen[name] = Buffer.isBuffer(value) ? value : world.scrub(structuredClone(value))
  }
  try {
    await item.run(world, record)
    return { seen }
  } catch (error) {
    const screen = await world.page?.screenshot().catch(() => undefined)
    return { seen, error: world.scrub(String(error?.stack ?? error)), screen }
  } finally { await world.dispose() }
}

function recorded(item) {
  const from = options.recorded && path.join(options.recorded, item.id)
  if (!from || !existsSync(path.join(from, 'old.json'))) return undefined
  const { error, ...seen } = JSON.parse(readFileSync(path.join(from, 'old.json'), 'utf8'))
  if (error) return undefined
  for (const name of readdirSync(from)) if (name.endsWith('.old.png')) seen[name.slice(0, -'.old.png'.length)] = readFileSync(path.join(from, name))
  return { seen }
}

const asSaved = (seen) => Object.fromEntries(Object.entries(seen).filter(([, value]) => value !== undefined).map(([name, value]) => [name, Buffer.isBuffer(value) ? value : JSON.parse(JSON.stringify(value))]))

function save(item, side, result) {
  const to = path.join(options.out, item.id)
  mkdirSync(to, { recursive: true })
  const data = {}
  for (const [name, value] of Object.entries(result.seen)) {
    if (Buffer.isBuffer(value)) { writeFileSync(path.join(to, `${name}.${side}.png`), value) } else data[name] = value
  }
  if (result.screen) writeFileSync(path.join(to, `failure.${side}.png`), result.screen)
  writeFileSync(path.join(to, `${side}.json`), `${JSON.stringify({ ...data, ...(result.error ? { error: result.error } : {}) }, null, 1)}\n`)
}

process.on('unhandledRejection', (error) => { if (error?.message !== 'Process failed to launch!') throw error })

const used = new Set()
const results = []
const queue = [...chosen]
await Promise.all(Array.from({ length: Math.max(1, Number(options.jobs)) }, async () => {
  for (let item = queue.shift(); item; item = queue.shift()) {
    const began = performance.now()
    const [before, after] = await Promise.all([recorded(item) ?? observe(item, 'old'), observe(item, 'new')])
    save(item, 'old', before); save(item, 'new', after)
    const problems = []
    if (before.error) problems.push({ at: '(old app failed)', old: before.error })
    if (after.error) problems.push({ at: '(new app failed)', new: after.error })
    if (!Object.keys(before.seen).length) problems.push({ at: '(nothing was recorded)' })
    for (const difference of differences(asSaved(before.seen), asSaved(after.seen))) {
      const index = approved.findIndex((entry) => entry.case === item.id && entry.at === difference.at && entry.old === difference.old && entry.new === difference.new)
      if (index === -1) problems.push(difference); else used.add(index)
    }
    results.push({ id: item.id, area: item.area, same: !problems.length, seconds: Number(((performance.now() - began) / 1000).toFixed(1)), problems })
    console.log(`${problems.length ? 'DIFFERENT' : 'same     '} ${item.id} (${results.at(-1).seconds}s)`)
    for (const problem of problems.slice(0, 12)) console.log(`    ${JSON.stringify(problem).slice(0, 700)}`)
    if (problems.length > 12) console.log(`    and ${problems.length - 12} more`)
  }
}))
const unused = approved.filter((entry, index) => chosen.some(({ id }) => id === entry.case) && !used.has(index))
for (const entry of unused) console.log(`UNUSED approval: ${entry.case} ${entry.at}`)
mkdirSync(options.out, { recursive: true })
writeFileSync(path.join(options.out, 'results.json'), `${JSON.stringify(results.sort((a, b) => a.id.localeCompare(b.id)), null, 1)}\n`)
reach?.write()
const bad = results.filter(({ same }) => !same).length
console.log(`${results.length - bad} of ${results.length} cases match`)
process.exitCode = bad || unused.length ? 1 : 0
