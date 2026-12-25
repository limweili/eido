import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LINKUP_KEY, OPENROUTER_KEY, fail, json, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { filesHolding, keyFiles, openPicker, typeKeys } from '../lib/ai-runs-settings.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const OTHER_KEY = 'sk-or-v1-judge-other'
const model = (id, more = {}) => ({
  id, name: id, created: Date.UTC(2025, 0, 1) / 1000, context_length: 128000, architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  supported_parameters: ['tools', 'reasoning'], pricing: { prompt: '0.000001', completion: '0.000004' }, ...more,
})
const CATALOG = [
  model('openai/gpt-5.6-luna', { name: 'OpenAI: GPT 5.6 Luna' }), model('google/gemini-3.7-flash', { name: 'Google: Gemini 3.7 Flash', context_length: 1_000_000 }),
  model('judge/second-place'), model('judge/no-tools', { supported_parameters: ['temperature'] }), model('judge/free-one:free', { pricing: { prompt: '0', completion: '0' } }),
  model('judge/brand-new', { created: Date.UTC(2026, 0, 2) / 1000 }), model('judge/slow:batch'), model('judge/safe:tee'), model('~judge/latest'), model('openrouter/auto'),
  model('judge/pictures', { architecture: { input_modalities: ['text'], output_modalities: ['text', 'image'] } }), model('judge/expired', { expiration_date: '2025-12-01' }),
  model('judge/with-a-fee', { pricing: { prompt: '0.000001', completion: '0.000001', request: '0.01' } }), model('judge/llama-guard-3'), model('judge/no-context', { context_length: 0 }),
  model('judge/second-place', { name: 'A copy' }), { id: 'not a slug' }, null,
]
const paused = (s) => s.page.evaluate(() => JSON.parse(localStorage.getItem('eido-v3-openrouter-catalog') ?? 'null'))

export default [{
  id: 'ai-keys', area,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    let dialog = await typeKeys(s, { openrouter: OPENROUTER_KEY, linkup: LINKUP_KEY })
    record('typed', await s.linesOf(dialog))
    await s.closeSettings()
    record('saved-files', keyFiles(world.root))
    s.provider.chat(say('With the typed key.'))
    await s.asked(ask, 'Hello')
    record('used', await s.seen(ask))
    s.provider.linkup('POST /search', json({ results: [] }))
    await world.close()
    record('plain-key-in-files', filesHolding(world.home, OPENROUTER_KEY, LINKUP_KEY))
    await s.open()
    s.provider.chat(say('After a restart.'))
    await s.asked(ask, 'Hello again')
    record('after-a-restart', await s.seen(ask))
    dialog = await typeKeys(s, { openrouter: OTHER_KEY })
    await s.closeSettings()
    s.provider.chat(say('With the other key.'))
    await s.asked(ask, 'And now?')
    record('replaced', await s.seen(ask))
    dialog = await typeKeys(s, { openrouter: `sk-or-v1-${'x'.repeat(17 * 1024)}` })
    await dialog.getByRole('button', { name: 'Done', exact: true }).click()
    await dialog.getByRole('alert').waitFor()
    record('too-long', { text: await dialog.getByRole('alert').innerText(), files: keyFiles(world.root) })
    await s.page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    s.provider.chat(say('The good key stays.'))
    await s.asked(ask, 'Still working?')
    record('after-too-long', await s.seen(ask))
    await typeKeys(s, { openrouter: '', linkup: '' })
    await s.closeSettings()
    record('cleared', { files: keyFiles(world.root), text: await s.text(ask) })
    await world.close()
    await s.open()
    await s.show(ask)
    record('cleared-after-a-restart', { text: await s.text(ask), files: keyFiles(world.root) })
    record('storage', await s.storage())
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-keys-damaged', area, seedRoot: seedKeys('openrouter', 'linkup'),
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await world.close()
    const place = (name) => path.join(world.root, 'credentials', name)
    record('moved', keyFiles(world.root))
    const good = readFileSync(place('openrouter-api-key.v2.json'), 'utf8')
    for (const [name, text] of [['not-for-this-account', JSON.stringify({ version: 2, protected: Buffer.from('v10 not a real value').toString('base64') })], ['not-json', '{"version":2'], ['later-version', JSON.stringify({ ...JSON.parse(good), version: 3 })]]) {
      writeFileSync(place('openrouter-api-key.v2.json'), text)
      await s.open()
      await s.show(ask)
      const dialog = await s.openSettings('Ask AI')
      const check = dialog.getByRole('button', { name: 'Check key' })
      if (await check.count()) await check.press('Enter')
      record(name, { settings: await s.linesOf(dialog), card: await s.text(ask) })
      await s.closeSettings()
      await world.close()
      record(`${name}-file-kept`, readFileSync(place('openrouter-api-key.v2.json'), 'utf8') === text)
    }
    writeFileSync(place('openrouter-api-key.v2.json'), good)
    await s.open()
    s.provider.chat(say('The key works again.'))
    await s.asked(ask, 'Back?')
    record('good-file-back', await s.seen(ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-keys-from-older-versions', area,
  async seedRoot(root) {
    await seedKeys('openrouter', 'linkup')(root)
    writeFileSync(path.join(root, 'credentials', 'search-api-key.v1.json'), JSON.stringify({ version: 1, apiKey: 'judge-retired-search' }))
    writeFileSync(path.join(root, 'credentials', 'openrouter-api-key.bin'), Buffer.from('an older protected blob'))
  },
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    s.provider.chat(say('With the moved key.'))
    await s.asked(ask, 'Hello')
    record('moved', { seen: await s.seen(ask), files: keyFiles(world.root) })
    await typeKeys(s, { openrouter: '' })
    await s.closeSettings()
    await s.page.evaluate((apiKey) => {
      const settings = JSON.parse(localStorage.getItem('eido-v3-settings') ?? '{}')
      localStorage.setItem('eido-v3-settings', JSON.stringify({ ...settings, apiKey }))
    }, OTHER_KEY)
    await world.close()
    record('files-before', keyFiles(world.root))
    await s.open()
    await world.settle()
    s.provider.chat(say('With the key from page storage.'))
    await s.asked(ask, 'From page storage?')
    record('from-page-storage', { seen: await s.seen(ask), files: keyFiles(world.root), storage: await s.storage() })
    await s.finish()
    record('plain-key-in-files', filesHolding(world.root, OPENROUTER_KEY, LINKUP_KEY, 'judge-retired-search'))
    record('saved', s.saved())
  },
}, {
  id: 'ai-model-list', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    const asked = () => s.provider.take().filter(({ url }) => url.includes('/models'))
    s.provider.models(json({ data: CATALOG }), true)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    const list = async () => {
      const tabs = await openPicker(s, ask)
      const box = s.page.getByRole('listbox', { name: 'Model' })
      await until(async () => (await paused(s))?.models.length > 0 && !/Loading/.test(await box.locator('xpath=..').innerText()), 'the model list')
      return { tabs, box }
    }
    const closed = async () => { await s.page.keyboard.press('Escape'); await until(async () => await s.page.getByRole('listbox', { name: 'Model' }).count() === 0, 'the list to close') }
    let { box } = await list()
    const shown = {}
    for (const name of ['Recommended', 'New', 'Free']) {
      await s.page.getByRole('tab', { name, exact: true }).click()
      shown[name] = await s.linesOf(box)
    }
    record('tabs', shown)
    await s.page.getByRole('tab', { name: 'Recommended', exact: true }).click()
    for (const text of ['second', 'judge/not-listed', 'nothing like this']) {
      await s.page.getByLabel(/^Search/).first().fill(text)
      record(`search-${text}`, await s.linesOf(box))
    }
    await s.page.getByLabel(/^Search/).first().fill('second')
    await box.getByRole('button', { name: /^Star / }).first().click()
    await box.getByRole('option').first().click()
    if (await box.count()) await closed()
    record('chosen', { asked: asked(), text: await s.text(ask), cache: await paused(s) })
    s.provider.chat(say('From second place.'))
    await s.asked(ask, 'Who are you?')
    await until(async () => JSON.parse((await s.storage())['eido-v3-model-windows'] ?? '{}').fetchedAt > 0, 'the model sizes to be saved')
    record('used', await s.seen(ask))
    asked()
    for (const minutes of [239, 2, 20 * 60]) {
      await world.advance(minutes)
      await list()
      await world.settle()
      await closed()
      record(`after-${minutes}-more-minutes`, asked().length)
    }
    for (const [name, script] of [['refused', fail(500, 'boom')], ['bad-json', { status: 200, body: '{"data":[' }], ['empty', json({ data: [] })], ['not-a-list', json({ data: 'none' })]]) {
      s.provider.models(script)
      await world.advance(5 * 60)
      ;({ box } = await list())
      await world.settle()
      record(name, { asked: asked().length, text: await s.linesOf(box.locator('xpath=..')), kept: (await paused(s)).models.length })
      await closed()
    }
    s.provider.models({ ...json({ data: CATALOG.slice(0, 3) }), before: 'slow' })
    await world.advance(5 * 60)
    await openPicker(s, ask)
    await until(async () => (await s.page.getByRole('listbox', { name: 'Model' }).locator('xpath=..').innerText()).includes('Refresh failed'), 'the ten second limit', 20_000)
    record('too-slow', { asked: asked().map(({ closedEarly }) => closedEarly), kept: (await paused(s)).models.length })
    s.provider.release('slow')
    await closed()
    const settings = await s.openSettings('Ask AI')
    await settings.getByText('Models & reasoning', { exact: true }).click()
    record('settings', await s.linesOf(settings))
    await s.closeSettings()
    record('storage', await s.storage())
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-offline', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models({ reset: true })
    await s.open()
    const { note, ask } = await s.cards({ note: { at: [0, 0], body: 'Boats leave at six.' }, ask: { at: [420, 0], kind: 'askAi' } })
    await s.wire([note, ask])
    await s.applyTo(undefined, 'idea', 'create', 'Second Board')
    await openPicker(s, ask)
    await world.settle()
    record('model-list', await s.linesOf(s.page.getByRole('listbox', { name: 'Model' }).locator('xpath=..')))
    await s.page.keyboard.press('Escape')
    s.provider.chat({ reset: true })
    await s.asked(ask, 'Is anyone there?')
    record('no-network', await s.seen(ask))
    await s.dismiss()
    s.provider.models(json({ data: CATALOG }))
    s.provider.chat(say('Online again.'))
    await s.rerun(ask)
    record('online-again', await s.seen(ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-network-guard', area, seedRoot: seedKeys('openrouter', 'linkup'),
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    s.provider.chatAlways(say('ok'))
    for (const where of ['POST /search', 'POST /fetch', 'POST /research', 'GET /research/one']) s.provider.linkup(where, json({ ok: true }))
    const attempts = [['POST', 'https://openrouter.ai/api/v1/chat/completions'], ['GET', 'https://openrouter.ai/api/v1/models?sort=top-weekly'], ['POST', 'https://api.linkup.so/v1/search'], ['POST', 'https://api.linkup.so/v1/fetch'], ['POST', 'https://api.linkup.so/v1/research'], ['GET', 'https://api.linkup.so/v1/research/one'],
      ['GET', 'https://openrouter.ai/api/v1/chat/completions'], ['POST', 'https://openrouter.ai/api/v1/models'], ['GET', 'https://openrouter.ai/api/v1/key'], ['GET', 'https://openrouter.ai/'], ['GET', 'https://openrouter.ai.example.com/api/v1/models'], ['GET', 'http://openrouter.ai/api/v1/models'], ['GET', 'https://user:pass@openrouter.ai/api/v1/models'],
      ['GET', 'https://api.linkup.so/v1/credits'], ['DELETE', 'https://api.linkup.so/v1/research/one'], ['GET', 'https://api.linkup.so/v1/research/one/two'], ['GET', 'https://example.com/'], ['GET', 'http://127.0.0.1:9/'], ['GET', 'http://localhost:9/']]
    const results = await world.electron.evaluate(async ({ session }, list) => {
      const answers = []
      for (const [method, url] of list) {
        try { answers.push([method, url, (await session.defaultSession.fetch(url, { method, body: method === 'POST' ? '{}' : undefined })).status]) } catch (error) { answers.push([method, url, error.message]) }
      }
      return answers
    }, attempts)
    record('through-the-app-session', { results, arrived: s.provider.take().map(({ method, url }) => `${method} ${url}`) })
    s.provider.models({ status: 302, headers: { location: 'https://openrouter.ai/elsewhere' }, body: '' })
    record('redirect', { result: await world.electron.evaluate(({ session }) => session.defaultSession.fetch('https://openrouter.ai/api/v1/models').then(({ status }) => status, (error) => error.message)), arrived: s.provider.take().map(({ url }) => url) })
    record('from-the-page', await s.page.evaluate((list) => Promise.all(list.map(([method, url]) => fetch(url, { method }).then(({ status }) => status, (error) => error.message))), attempts.slice(6)))
    record('arrived-from-the-page', s.provider.take().map(({ method, url }) => `${method} ${url}`))
    record('page-policy', await s.page.evaluate(async (list) => {
      const blocked = []
      addEventListener('securitypolicyviolation', ({ blockedURI, effectiveDirective }) => blocked.push(`${effectiveDirective} ${blockedURI}`))
      await Promise.all(list.map((url) => fetch(url).catch(() => undefined)))
      await new Promise((done) => setTimeout(done, 50))
      return blocked.sort()
    }, ['https://example.com/', 'http://127.0.0.1:9/', 'wss://example.com/']))
    record('page-storage-has-no-key', await s.page.evaluate((keys) => keys.map((text) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(text) || document.documentElement.outerHTML.includes(text)), [OPENROUTER_KEY, LINKUP_KEY]))
    await s.finish()
  },
}]
