import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { animationsDone, centreOn, nextFrames, savedRows, until, zoomTo } from './screens.mjs'

export const AT = '2026-01-04T08:00:00.000Z'
export const head = { position: { x: 130, y: 14 } }
export const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 24)
export const lines = async (scope) => (await scope.ariaSnapshot()).split('\n')
export const view = async (page, x, y, zoom = 1) => { await zoomTo(page, zoom); await centreOn(page, x, y) }
export const kept = (page) => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort()))
export const keepSettings = (page, value) => page.evaluate((text) => localStorage.setItem('eido-v3-settings', text), typeof value === 'string' ? value : JSON.stringify(value))

export const seedKeys = (...names) => async (root) => {
  mkdirSync(path.join(root, 'credentials'), { recursive: true })
  for (const name of names) writeFileSync(path.join(root, 'credentials', `${name}-api-key.v1.json`), JSON.stringify({ version: 1, apiKey: { openrouter: 'sk-or-v1-judge-fake', linkup: 'judge-fake-linkup' }[name] }))
}

export async function catchDownloads(world) {
  const folder = world.at('files', 'downloads')
  mkdirSync(folder, { recursive: true })
  await world.electron.evaluate(({ session }, to) => {
    const { join } = process.getBuiltinModule('node:path')
    globalThis.judgeDownloads = []
    session.defaultSession.on('will-download', (_event, item) => {
      const entry = { name: item.getFilename(), type: item.getMimeType(), state: 'started' }
      globalThis.judgeDownloads.push(entry)
      item.setSavePath(join(to, `${globalThis.judgeDownloads.length}`))
      item.once('done', (_done, state) => { entry.state = state })
    })
  }, folder)
  return {
    async after(count) {
      const read = () => world.electron.evaluate(() => globalThis.judgeDownloads)
      await until(async () => { const seen = await read(); return seen.length >= count && seen.every(({ state }) => state !== 'started') }, `${count} saved files`)
      return (await read()).map((entry, index) => ({ ...entry, content: fingerprint(path.join(folder, String(index + 1))) }))
    },
  }
}

function fingerprint(file) {
  if (!existsSync(file)) return 'no file'
  const bytes = readFileSync(file)
  return bytes.length < 400 && !bytes.includes(0) ? bytes.toString('utf8') : { bytes: bytes.length, hash: hash(bytes) }
}

export const ownFiles = (world, name) => {
  const folders = path.join(world.root, 'ai-files')
  return path.join(folders, readdirSync(folders).find((folder) => existsSync(path.join(folders, folder, name))))
}

export const pictures = (source) => [...source.matchAll(/data:image\/[a-z]+;base64,([A-Za-z0-9+/=]+)/g)].map(([, data]) => ({ bytes: data.length, hash: hash(data) }))

const RANDOM_ID = /(?<![\w-])([a-z]+(?:-[a-z]+)*)_[\w-]{8}(?![\w-])/g

export function steadyNames() {
  const names = new Map()
  const counts = {}
  return (value) => JSON.parse(JSON.stringify(value).replace(RANDOM_ID, (id, kind) => {
    if (!names.has(id)) { counts[kind] = (counts[kind] ?? 0) + 1; names.set(id, `${kind}#${counts[kind]}`) }
    return names.get(id)
  }))
}

const withoutIds = (row) => JSON.stringify({ kind: row.kind, saved: row.saved }).replace(RANDOM_ID, '$1')
export const inSteadyOrder = (rows) => rows.map((row) => [withoutIds(row), row]).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([, row]) => row)

const RECORDS = ['idea', 'card', 'block', 'connection', 'logical-asset', 'output', 'output-version', 'run', 'highlight', 'highlight-tag', 'mod-instance', 'board-settings', 'transcript-message', 'follow-up-message', 'compaction-summary']

export async function finishSteady(world, record) {
  if (world.page) { await world.advance(); await world.close() }
  record('saved', steadyNames()(inSteadyOrder(savedRows(world, ...RECORDS))))
  record('desktop', world.desktop().filter(({ call }) => call !== 'crash'))
  record('crashes', world.desktop().filter(({ call }) => call === 'crash').map(({ message }) => message).sort())
  record('network', world.network.map((entry) => JSON.stringify(entry)).sort().map((entry) => JSON.parse(entry)))
}

export const scrollAll = (scope, top = 0) => scope.evaluate((element, place) => { for (const one of [element, ...element.querySelectorAll('*')]) if (one.scrollHeight > one.clientHeight && one.scrollTop !== place) one.scrollTop = place }, top)

const AGENT_ID = /agent-(card|block|connection)-[0-9a-f]{40}/g
export const steadyAgentRows = (rows) => {
  const names = new Map()
  const text = rows.map(([id, value]) => [id, typeof value === 'string' ? value : JSON.stringify(value)])
  const order = text.map(([id, value]) => [`${id} ${value}`.replace(AGENT_ID, '$1'), id, value]).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  const counts = {}
  const named = (value) => value.replace(AGENT_ID, (id, kind) => {
    if (!names.has(id)) { counts[kind] = (counts[kind] ?? 0) + 1; names.set(id, `${kind}#${counts[kind]}`) }
    return names.get(id)
  })
  return order.map(([, id, value]) => [named(id), named(value)])
}

export async function stillPicture(page, scope) {
  for (const colorScheme of ['dark', 'light']) { await page.emulateMedia({ colorScheme }); await nextFrames(page) }
  await animationsDone(page)
  let last = await scope.screenshot()
  await until(async () => { const next = await scope.screenshot(); const same = next.equals(last); last = next; return same }, 'the picture to be still')
  return last
}

export async function boardMarks(page) {
  await animationsDone(page)
  return page.evaluate(() => {
    const look = (element, names) => { const style = getComputedStyle(element); return Object.fromEntries(names.map((name) => [name, style[name]])) }
    const place = (element) => { const box = element.getBoundingClientRect(); return [box.x, box.y, box.width, box.height].map(Math.round) }
    const inOrder = (rows) => rows.map((row) => JSON.stringify(row)).sort()
    return {
      cards: inOrder([...document.querySelectorAll('.react-flow__node .card')].map((card) => ({ at: place(card), text: card.textContent.slice(0, 80), pins: [...card.querySelectorAll('.chain-step-pin')].map((pin) => pin.textContent), ...look(card, ['opacity', 'borderTopColor', 'borderTopStyle', 'boxShadow', 'zIndex']) }))),
      lines: inOrder([...document.querySelectorAll('.react-flow__edge')].flatMap((edge) => [...edge.querySelectorAll('path')].map((line) => ({ at: place(line), edge: getComputedStyle(edge).opacity, ...look(line, ['opacity', 'stroke', 'strokeWidth', 'strokeDasharray']) })))),
    }
  })
}
