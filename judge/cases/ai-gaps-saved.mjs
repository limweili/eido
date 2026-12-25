import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fail, json, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { keyFiles, typeKeys } from '../lib/ai-runs-settings.mjs'
import { waitText } from '../lib/ai-runs-rooms.mjs'
import { clearSelection, STAMP, cardAt, fitView, importBoard, note, openBoard, paste, pick, readRows, spots, text, zoomOut } from '../lib/board.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const FAKE = 'sk-or-v1-judge-fake'
const long = (name, count = 1200) => Array.from({ length: count }, (_, index) => `${name} sentence ${index} says that part ${index * 7} moves.`).join(' ')
const last = (page) => page.locator('.react-flow__node').last()
const settled = (world) => until(() => !JSON.stringify([...readRows(world)].filter(([name]) => name.startsWith('card '))).includes('"status":"loading"'), 'previews to finish', 60_000)
const model = (id, context_length, more = {}) => ({ id, name: id, context_length, ...more })

const OLD = 'openrouter-api-key.v1.json'
const KEPT = 'openrouter-api-key.v2.json'
const good = JSON.stringify({ version: 1, apiKey: FAKE })

async function keyRoom(world) {
  const folder = path.join(world.root, 'credentials')
  const s = await scene(world)
  await s.open()
  const look = async () => {
    const dialog = await s.openSettings('Ask AI')
    const lines = await s.linesOf(dialog)
    await s.closeSettings()
    return lines.slice(lines.indexOf('Chats'), lines.indexOf('Models & reasoning'))
  }
  const place = async (files) => {
    await world.close()
    rmSync(folder, { recursive: true, force: true })
    mkdirSync(folder)
    for (const [name, value] of Object.entries(files)) writeFileSync(path.join(folder, name), value)
    await s.open()
  }
  return { s, folder, look, place }
}

export default [{
  id: 'ai-key-files-old', area,
  async run(world, record) {
    const { s, look, place } = await keyRoom(world)
    record('no-folder', { shown: await look(), files: keyFiles(world.root) })
    const plans = {
      'empty-folder': {}, 'with-spaces': { [OLD]: `  ${good}\r\n` }, 'not-json': { [OLD]: '{"version":1,' }, 'other-version': { [OLD]: JSON.stringify({ version: 3, apiKey: FAKE }) }, 'more-fields': { [OLD]: JSON.stringify({ version: 1, apiKey: FAKE, more: 1 }) }, 'empty-key': { [OLD]: JSON.stringify({ version: 1, apiKey: '  ' }) },
      list: { [OLD]: '[]' }, 'with-a-mark': { [OLD]: `\ufeff${good}` }, 'not-text': { [OLD]: Buffer.from([0xff, 0xfe, 0x00, 0x7b]) }, 'too-large': { [OLD]: `${good}${' '.repeat(600_000)}` }, 'very-old-file': { 'openrouter-api-key.bin': Buffer.from([1, 2, 3]) }, 'retired-file': { 'search-api-key.v1.json': '{"version":1,"apiKey":"judge-retired"}', [OLD]: good },
    }
    for (const [name, files] of Object.entries(plans)) {
      await place(files)
      const shown = await look()
      await world.settle()
      record(name, { shown, files: keyFiles(world.root) })
    }
    await s.finish()
  },
}, {
  id: 'ai-key-files-new', area,
  async run(world, record) {
    const { s, folder, look, place } = await keyRoom(world)
    const plans = {
      'not-letters': { [KEPT]: JSON.stringify({ version: 2, protected: 'not base 64!' }) }, 'other-version': { [KEPT]: JSON.stringify({ version: 9, protected: 'AAAA' }) }, 'broken-with-a-good-old-one': { [KEPT]: 'words', [OLD]: good },
      'not-json': { [KEPT]: 'words' }, 'from-another-computer': { [KEPT]: JSON.stringify({ version: 2, protected: Buffer.from('v10 nothing real').toString('base64') }) }, 'half-written': { [OLD]: good, '.openrouter-api-key.v2.json.tmp': 'half' },
    }
    for (const [name, files] of Object.entries(plans)) {
      await place(files)
      const shown = await look()
      await world.settle()
      record(name, { shown, files: keyFiles(world.root) })
      if (['not-letters', 'other-version'].includes(name)) continue
      await typeKeys(s, { openrouter: FAKE })
      const words = await s.linesOf(s.page.getByRole('dialog', { name: 'Settings' }))
      await s.closeSettings()
      await world.settle()
      const saved = keyFiles(world.root)
      await world.close()
      await s.open()
      record(`${name}-new-key`, { words, files: saved, later: await look(), laterFiles: keyFiles(world.root) })
      await typeKeys(s, { openrouter: '' })
      await s.closeSettings()
      await world.settle()
      record(`${name}-removed`, { shown: await look(), files: keyFiles(world.root) })
    }
    const refused = async (name) => {
      await s.open()
      record(name, await look())
      await typeKeys(s, { openrouter: FAKE })
      await world.settle()
      record(`${name}-new-key`, await s.linesOf(s.page.getByRole('dialog', { name: 'Settings' })))
      await world.close()
    }
    await world.close()
    rmSync(folder, { recursive: true, force: true })
    writeFileSync(folder, 'a file')
    await refused('folder-is-a-file')
    record('file-untouched', readFileSync(folder, 'utf8'))
    rmSync(folder)
    mkdirSync(path.join(folder, KEPT), { recursive: true })
    await refused('file-is-a-folder')
    record('left', readdirSync(folder))
    await s.open()
    await s.finish()
  },
}, {
  id: 'ai-window-sizes-learned', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ big: { at: [0, 0], body: long('Tide', 1400) }, ask: { at: [420, 0], kind: 'askAi' } })
    await s.wire([c.big, c.ask])
    const luna = 'openai/gpt-5.6-luna'
    const windows = () => s.page.evaluate(() => JSON.parse(localStorage.getItem('eido-v3-model-windows')))
    const put = async (value) => { await s.page.evaluate((words) => { if (words === null) localStorage.removeItem('eido-v3-model-windows'); else localStorage.setItem('eido-v3-model-windows', words) }, value === null || typeof value === 'string' ? value : JSON.stringify(value)); await world.close(); await s.open() }
    const turn = async (name) => {
      s.provider.chatFor((body) => /Shorten the following/.test(JSON.stringify(body)), say('SHORT TIDES'), true)
      s.provider.chatAlways(say(`Read ${name}.`))
      await s.ask(c.ask, `Read ${name}`)
      await waitText(s, c.ask, `Read ${name}.`)
      await s.idle(c.ask)
      await world.settle()
      record(name, { sent: s.sent().map(({ body }) => [body.model, JSON.stringify(body.messages).length, /SHORT TIDES/.test(JSON.stringify(body)), /Shorten the following/.test(JSON.stringify(body))]), windows: await windows() })
      s.provider.clear()
      await s.dismiss()
    }
    const now = Date.UTC(2026, 0, 5, 9)
    const catalog = (...list) => s.provider.models(json({ data: list }))
    const saved = {
      'old-shape': { [luna]: 16_384, 'not a model': 9000, 'openai/gpt-5': 'x', 'openai/tiny': 5 },
      'not-json': '{"fetchedAt":', 'a-list': '[]', 'no-date': { windows: { [luna]: 16_384 } },
      'odd-corrections': { fetchedAt: now, attemptedAt: now, windows: { [luna]: 128_000 }, corrections: { [luna]: { tokens: 16_384.7, catalogTokens: 128_000 }, 'openai/a': null, 'openai/b': { tokens: 'x' }, 'openai/c': { tokens: 3 }, 'openai/d': { tokens: 9000 }, 'openai/e': { tokens: 9000, catalogTokens: 'x' } } },
      'corrections-are-words': { fetchedAt: now, attemptedAt: now, windows: { [luna]: 128_000 }, corrections: 'x' },
    }
    catalog()
    for (const [name, value] of Object.entries(saved)) { await put(value); await turn(name) }
    const correction = (tokens, catalogTokens) => ({ fetchedAt: 0, attemptedAt: 0, windows: { [luna]: 128_000 }, corrections: { [luna]: { tokens, catalogTokens }, 'openai/other': { tokens: 9000, catalogTokens: 1 } } })
    const learned = { 'published-the-same': [16_384, 128_000, 128_000], 'published-another': [16_384, 128_000, 200_000], 'published-smaller': [100_000, 90_000, 90_000], 'never-published': [16_384, 0, 128_000] }
    for (const [name, [tokens, before, published]] of Object.entries(learned)) {
      catalog(model(luna, published, { top_provider: { context_length: published } }), model('openai/half', 0), model('openai/top', 90_000, { top_provider: { context_length: 40_000 } }), null, 'words', { id: 5 }, model('no slash', 9000), model(luna, 5000))
      await put(correction(tokens, before))
      await turn(name)
    }
    catalog()
    await put({ fetchedAt: now, attemptedAt: now, windows: { [luna]: 128_000 }, corrections: {} })
    const refusals = { 'tells-the-limit': "This endpoint's maximum context length is 16384 tokens. However, you requested about 20000 tokens", 'tells-a-larger-limit': 'maximum context length is 900000 tokens', 'tells-no-number': 'prompt is too long', 'tells-with-commas': 'context window of 12,288 tokens exceeded' }
    for (const [name, message] of Object.entries(refusals)) {
      const refused = fail(400, JSON.stringify({ error: { message, code: 400 } }), { 'content-type': 'application/json' })
      s.provider.chatFor((body) => /Shorten the following/.test(JSON.stringify(body)), say('SHORT TIDES'), true)
      s.provider.chat(refused, say('After the refusal.'), say('More.'))
      await s.ask(c.ask, `Refuse and it ${name}`)
      await s.provider.count(1)
      await world.settle()
      await s.idle(c.ask)
      await world.settle()
      record(`refusal-${name}`, { text: (await s.text(c.ask)).slice(-8), count: s.sent().length, windows: await windows() })
      s.provider.clear()
      await s.dismiss()
      await turn(`after-${name}`)
    }
    s.provider.models({ reset: true })
    await put(null)
    await turn('no-list-on-the-line')
    s.provider.models(fail(500, 'x'))
    await put(null)
    await turn('list-refused')
    s.provider.models(json({ data: 'x' }))
    await put(null)
    await turn('list-is-not-a-list')
    await world.advance(24 * 60 + 5)
    catalog(model(luna, 64_000))
    await turn('a-day-later')
    await s.finish()
  },
}, {
  id: 'ai-many-local-pages', area,
  async run(world, record) {
    const page = await openBoard(world)
    await importBoard(world, page, 'Pages', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
    const folder = world.at('files', 'pages')
    mkdirSync(folder, { recursive: true })
    const stamp = (file, at = STAMP) => utimesSync(file, new Date(at), new Date(at))
    const place = (index, words = `Page ${index}`) => {
      const file = path.join(folder, `page-${String(index).padStart(2, '0')}.html`)
      writeFileSync(file, `<!doctype html><title>${words}</title><body style="background:#cde"><h1>${words}</h1></body>`)
      stamp(file)
      return file
    }
    const files = Array.from({ length: 24 }, (_, index) => place(index))
    const shown = async (own) => {
      const again = own.getByRole('button', { name: 'Refresh preview' })
      const rested = async () => { await again.waitFor({ timeout: 30_000 }); await until(async () => await again.getAttribute('aria-disabled') !== 'true', 'the preview to rest', 30_000) }
      await rested()
      for (let attempt = 0; attempt < 3 && await own.getByText('File unavailable').count(); attempt++) { await again.press('Enter'); await page.waitForTimeout(300); await rested() }
    }
    const add = async (file) => {
      const before = await page.locator('.react-flow__node').count()
      const own = last(page)
      for (let attempt = 0; attempt < 4; attempt++) {
        await paste(world, text(file))
        await until(async () => await page.locator('.react-flow__node').count() === before + 1 && (await own.innerText()).includes(path.basename(file)), 'the pasted page', 30_000)
        if (await own.getByRole('region', { name: 'Attached previews' }).waitFor({ timeout: 6000 }).then(() => true, () => false)) break
        await page.keyboard.press('Control+z')
        await until(async () => await page.locator('.react-flow__node').count() === before, 'the plain Note to go', 30_000)
      }
      await shown(own)
    }
    await zoomOut(page)
    const nextSpot = spots(page)
    for (const file of files.slice(0, 3)) { await nextSpot(); await add(file); await settled(world) }
    await clearSelection(page)
    record('three', await Promise.all(files.slice(0, 3).map((file) => cardAt(page, path.basename(file)).ariaSnapshot())))
    await nextSpot()
    await add(files[0])
    await settled(world)
    await clearSelection(page)
    record('same-page-again', await last(page).ariaSnapshot())
    await nextSpot()
    for (const file of files.slice(3)) await add(file)
    await settled(world)
    const nodes = () => page.locator('.react-flow__node').evaluateAll((all) => all.map((node) => node.innerText.replace(/\s+/g, ' ').trim()).sort())
    const refreshAll = async (count) => {
      const asked = await page.locator('.local-html-preview-frame .link-preview-retry').evaluateAll(async (all, most) => { for (const button of all.slice(0, most)) { button.click(); await new Promise((done) => setTimeout(done, 0)) } return Math.min(all.length, most) }, count)
      await page.waitForTimeout(300)
      await until(async () => await page.locator('.local-html-preview-frame .link-preview-retry').evaluateAll((all) => all.length > 0 && all.every((button) => button.getAttribute('aria-disabled') !== 'true')), 'all previews to rest', 60_000)
      await settled(world)
      return asked
    }
    const refreshedTen = await refreshAll(10)
    for (const file of files) await shown(cardAt(page, path.basename(file)))
    record('ten-refreshed-at-once', { asked: refreshedTen, shown: await nodes() })
    await fitView(page)
    record('many-at-once', await nodes())
    const first = cardAt(page, 'page-01.html')
    await pick(page, 'page-01.html')
    const refresh = first.getByRole('button', { name: 'Refresh preview' })
    const still = async () => { await page.waitForTimeout(500); await until(async () => await refresh.getAttribute('aria-busy') !== 'true', 'the refresh to finish'); await settled(world) }
    await refresh.press('Enter')
    await refresh.press('Enter').catch(() => undefined)
    await still()
    await shown(first)
    await settled(world)
    record('refreshed-twice', await first.ariaSnapshot())
    renameSync(files[1], `${files[1]}.away`)
    mkdirSync(files[1])
    await refresh.press('Enter')
    await still()
    record('page-is-a-folder', await first.ariaSnapshot())
    rmSync(files[1], { recursive: true })
    place(1, 'Größe 東京')
    await refresh.press('Enter')
    await still()
    await shown(first)
    await settled(world)
    record('page-is-back', await first.ariaSnapshot())
    record('refused', [...new Set(world.nodeNetwork().map((entry) => JSON.stringify(entry)))].sort())
    await world.close()
    await openBoard(world)
    await fitView(world.page)
    record('reopened', await world.page.locator('.react-flow__node').evaluateAll((all) => all.map((node) => node.innerText.replace(/\s+/g, ' ').trim()).sort()))
    await world.close()
    record('files-untouched', files.slice(2).every((file) => readFileSync(file, 'utf8').startsWith('<!doctype html>')))
  },
}]
