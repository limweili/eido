import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { select } from './ai-runs-rooms.mjs'
import { until } from './world.mjs'

const PLACE = '93.184.216.34'

export async function rawSite(world, pages, hosts = ['example.com']) {
  const asked = []
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.headers.host}${request.url}`)
    response.on('error', () => undefined)
    const answer = pages[request.url] ?? { status: 404, headers: { 'content-type': 'text/plain' }, body: 'Missing' }
    if (typeof answer === 'function') return void answer(request, response)
    const body = Buffer.from(answer.body ?? '')
    response.writeHead(answer.status ?? 200, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length, ...answer.headers })
    response.end(body)
  })
  server.on('clientError', (_error, socket) => socket.destroy())
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  for (const host of hosts) world.nameHost(host, { resolve4: [PLACE] })
  world.routeHost(`${PLACE}:80`, server.address().port)
  return {
    asked: () => [...asked].sort(),
    close: () => { server.closeAllConnections(); return new Promise((done) => server.close(done)) },
  }
}

export async function quietSettings(s, dialog) {
  let last
  await until(async () => { const now = await dialog.innerText(); const same = now === last && !/Checking|Continue in your|Installing|Stopping|Getting the latest/.test(now); last = now; await s.page.waitForTimeout(250); return same }, 'the AI list to rest', 40_000)
  return s.linesOf(dialog)
}

export const setupRow = (dialog, name) => dialog.locator('div, li, section').filter({ has: dialog.page().getByText(name, { exact: true }) }).filter({ has: dialog.page().getByRole('button') }).last()

export async function skillList(s) {
  const list = s.page.getByRole('listbox', { name: 'Installed skills' })
  await list.getByRole('option').first().waitFor()
  let last
  await until(async () => { const now = await list.innerText(); const same = now === last; last = now; await s.page.waitForTimeout(150); return same }, 'the skill list to rest')
  return s.linesOf(list)
}

export async function typeSlowly(s, id, text) {
  await s.show(id)
  await s.box(id).fill('')
  await s.box(id).pressSequentially(text)
}

export async function addFolder(world, s, name) {
  mkdirSync(world.at('files', name), { recursive: true })
  world.answerDialog({ canceled: false, filePaths: [world.at('files', name)] })
  await s.page.getByRole('button', { name: 'Add folder' }).click()
  await until(async () => (await s.page.locator('header').first().innerText()).includes(name), 'the folder')
}

export async function trail(s, id) {
  const button = s.card(id).getByRole('button', { name: /^Worked for/ }).last()
  await button.waitFor({ timeout: 2000 })
  if (await button.getAttribute('aria-expanded') !== 'true') await button.press('Enter')
  await button.and(s.page.locator('[aria-expanded="true"]')).waitFor()
  return s.text(id)
}

export async function attachFiles(s, id, files) {
  await s.card(id).locator('input[type=file]').first().setInputFiles(files.map(([name, mimeType, buffer]) => ({ name, mimeType, buffer })))
  for (const [name, type] of files) if (/^image|pdf$/.test(type)) await s.card(id).getByRole('button', { name: `Remove ${name}`, exact: true }).first().waitFor({ timeout: 10_000 })
}

export async function pressStop(s, id) {
  await s.card(id).getByRole('button', { name: 'Stop', exact: true }).press('Enter')
}

export function resultOf(world, s, id) {
  const card = () => s.card(id)
  const box = () => card().getByPlaceholder('Ask a follow-up…')
  const press = async (name) => { await s.show(id); await card().getByRole('button', { name, exact: true }).click() }
  const counted = async (wait, act) => {
    const before = s.provider.chats().length
    await act()
    if (wait) await s.provider.count(before + 1)
  }
  return {
    id, press,
    get card() { return card() },
    get box() { return box() },
    vary: (wait = true) => counted(wait, () => press('Make variations')),
    follow: (text, wait = true) => counted(wait, async () => {
      await s.show(id)
      if (!await box().count()) await press('Follow up')
      await box().fill(text)
      await box().press('Enter')
    }),
    async idle(time = 40_000) {
      await until(async () => await card().getByRole('button', { name: /^(Stop|Stopping|Cancel)$/ }).count() === 0, 'the Result to finish', time)
      await world.settle()
    },
    async seen() {
      await s.show(id)
      const dialogs = s.page.getByRole('dialog')
      const words = await dialogs.count() ? await s.linesOf(dialogs.last()) : []
      if (!words.length) await select(s, id)
      return { sent: s.sent(), text: await s.text(id), dialogs: words }
    },
  }
}

export const smallWindow = (s, size, model = 'openai/gpt-5.6-luna') => s.page.evaluate(([now, tokens, name]) => localStorage.setItem('eido-v3-model-windows', JSON.stringify({ fetchedAt: now, attemptedAt: now, windows: { [name]: tokens }, corrections: {} })), [Date.UTC(2026, 0, 5, 9), size, model])

export async function sizedThen(s, gate) {
  await s.provider.reached(gate)
  await until(() => {
    const results = Object.values(s.saved().card).filter(({ payload }) => payload.kind === 'result')
    return results.length > 0 && results.every(({ payload }) => payload.size)
  }, 'the size of the new Result')
  s.provider.release(gate)
}

export async function nameCard(s, id, name) {
  await s.show(id)
  await select(s, id)
  const field = s.card(id).getByRole('textbox', { name: / title$/ })
  await until(async () => {
    if (await field.count()) return true
    await s.card(id).getByRole('button', { name: / title$/ }).click()
    await field.waitFor({ timeout: 1500 }).catch(() => undefined)
    return await field.count() > 0
  }, 'the title field')
  await field.fill(name)
  await s.page.keyboard.press('Enter')
}

export function steadyIds(saved, names = {}) {
  let text = JSON.stringify(saved)
  for (const [name, id] of Object.entries(names)) text = text.replaceAll(id, `card:${name}`)
  const wires = new Map()
  const walk = (value) => {
    if (!value || typeof value !== 'object') return
    if (typeof value.id === 'string' && value.id.startsWith('agent-connection-') && value.from?.cardId && value.to?.cardId) wires.set(value.id, `wire:${value.from.cardId}>${value.to.cardId}`)
    Object.values(value).forEach(walk)
  }
  walk(JSON.parse(text))
  for (const [id, name] of wires) text = text.replaceAll(id, name)
  const rows = (kind) => Object.entries(saved[kind] ?? {}).sort(([, left], [, right]) => (left.owner < right.owner ? -1 : left.owner > right.owner ? 1 : left.ordinal - right.ordinal))
  const cards = rows('card').filter(([id]) => id.startsWith('agent-card-')).map(([id]) => id)
  cards.forEach((id, index) => { text = text.replaceAll(id, `agent-card:${index}`) })
  for (const [id, { parent, ordinal }] of rows('block')) if (id.startsWith('agent-block-') && cards.includes(parent)) text = text.replaceAll(id, `agent-block:${cards.indexOf(parent)}:${ordinal}`)
  const folders = [...new Set([...text.matchAll(/"folderId":"([^"]+)"/g)].map(([, id]) => id))]
  folders.forEach((id, index) => { text = text.replaceAll(id, `folder:${index}`) })
  const steady = JSON.parse(text)
  for (const { payload } of Object.values(steady.card ?? {})) if (payload.kind === 'result' && payload.size) payload.size.height = 'grows with its words'
  return steady
}

export function onBoard(s, name) {
  const ideaId = Object.values(s.saved().idea).find(({ payload }) => payload.name === name).payload.id
  s.show = async (id) => {
    await s.page.evaluate(([idea, card]) => {
      history.pushState(null, '', `?idea=${encodeURIComponent(idea)}&card=${encodeURIComponent(card)}`)
      dispatchEvent(new PopStateEvent('popstate'))
    }, [ideaId, id])
    await s.card(id).waitFor()
    let last
    await until(async () => {
      const box = JSON.stringify(await s.card(id).boundingBox())
      const still = box === last
      last = box
      return still
    }, 'the Board to stop moving')
    return s.card(id)
  }
  return { ideaId, edit: (commands) => s.edit(commands.map(([command, payload]) => [command, { ideaId, ...payload }])) }
}
