import { fail, json, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { openPicker } from '../lib/ai-runs-settings.mjs'
import { steadyIds } from '../lib/ai-gaps.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const day = (count) => Math.floor(Date.UTC(2026, 0, 5) / 1000) - count * 86_400
const text = { input_modalities: ['text'], output_modalities: ['text'] }
const model = (id, more = {}) => ({ id, name: id, created: day(300), context_length: 128_000, architecture: text, supported_parameters: ['tools', 'reasoning'], pricing: { prompt: '0.000001', completion: '0.000004' }, ...more })
const scored = (score) => ({ benchmarks: { artificial_analysis: { intelligence_index: score } } })
const price = (prompt, completion, more = {}) => ({ pricing: { prompt, completion, ...more } })
const crowd = (count) => Array.from({ length: count }, (_, index) => model(`crowd/m-${String(index + 1).padStart(3, '0')}`, { name: `Crowd: M ${index + 1}` }))
const FIRST = [model('judge/first', { name: 'Judge: First' }), model('judge/second', { name: 'Judge: Second (free)', ...price('0', '0') })]

const RANKED = [
  model('alpha/flag', { name: 'Alpha: Flag', ...scored(70), ...price('0.00001', '0.00003') }),
  model('alpha/daily', { name: 'Alpha: Daily', ...scored(55), ...price('0.0000055', '0.00001') }),
  model('alpha/nearly', { name: 'Alpha: Nearly', ...scored(60), ...price('0.0000056', '0.00001') }),
  model('beta/flag', { name: 'Beta: Flag', ...scored(68), ...price('0.000004', '0.00002') }),
  model('beta/weak-daily', { name: 'Beta: Weak daily', ...scored(49), ...price('0.000001', '0.00001') }),
  model('gamma/equal-b', { name: 'Gamma: Equal B', ...scored(50), created: day(100) }), model('delta/equal-a', { name: 'Delta: Equal A', ...scored(50), created: day(100) }),
  model('epsilon/unscored', { benchmarks: { artificial_analysis: { intelligence_index: 'high' } } }), model('zeta/no-numbers', { benchmarks: { artificial_analysis: null } }), model('eta/other-marks', { benchmarks: { design: 4 } }),
  ...Array.from({ length: 10 }, (_, index) => model(`lab${index}/fresh`, { name: `Lab ${index}: Fresh`, ...scored(40 - index), created: day(index + 1) })),
  model('theta/fresh-pro', { created: day(3) }), model('iota/tomorrow', { created: day(-0.5) }), model('kappa/next-week', { created: day(-7) }), model('lambda/weeks', { created: day(20.5), ...scored(20) }), model('mu/month', { created: day(28), ...scored(20) }),
]
const SHAPES = [
  model('price/cents', price('0.00000000125', '0.000002')), model('price/round', price('0.000003', '0.000015')), model('price/part', price('0.00000125', '0.0000101')), model('price/prompt-only', price('0.000002', 'free of charge')), model('price/unknown', price('-1', '-1')),
  model('price/as-numbers', price(0.000002, 0.000004)), model('price/below-zero', price(-0.000002, -0)), model('price/too-small', price('1e-999', '1e-999')), model('price/power', price('2e-6', '+4E-6')), model('price/words', price('', ' ')), model('price/none', { pricing: null }),
  model('free/plain:free', { name: 'Free: Plain (free)', ...price('0', '0.000', { image: '0', web_search: null }) }), model('free/as-numbers', price(0, 0)), model('free/with-search', price('0', '0', { web_search: '0.004' })), model('free/smart', { ...price('0', '0'), ...scored(44) }), model('free/smarter', { ...price('0', '0'), ...scored(45) }), model('free/also-smart', { ...price('0', '0'), ...scored(44) }),
  model('fee/picture', price('0.000001', '0.000002', { image_output: '0.00003' })), model('fee/sound', price('0.000001', '0.000002', { audio_output: 0.00003 })), model('fee/odd', price('0.000001', '0.000002', { request: 'some' })),
  model('size/two', { context_length: 200_000, top_provider: { context_length: 64_000.9 } }), model('size/top-only', { context_length: null, top_provider: { context_length: 32_000 } }), model('size/small', { context_length: 4_096 }), model('size/million', { context_length: 1_048_576 }), model('size/half-million', { context_length: 1_500_000 }), model('size/none', { context_length: 'many', top_provider: null }),
  model('ends/chat', { endpoints: ['/api/v1/chat/completions', 7] }), model('ends/pictures', { endpoints: ['/api/v1/chat/completions', '/api/v1/images/generations'] }), model('ends/elsewhere', { endpoints: ['/api/v1/embeddings'] }),
  model('kind/router', { architecture: { ...text, tokenizer: 'Router' } }), model('kind/none', { architecture: null }), model('kind/pictures-in', { architecture: { input_modalities: ['image'], output_modalities: ['text'] } }), model('kind/reads-pictures', { architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }), model('kind/no-input-list', { architecture: { output_modalities: ['text'] } }),
  model('works/no-list', { supported_parameters: null }), model('works/empty-list', { supported_parameters: [] }), model('works/older-word', { supported_parameters: ['include_reasoning'] }),
  model('time/none', { created: 'yesterday' }), model('time/part', { created: 1_700_000_000.75 }), model('time/ends-later', { expiration_date: '2027-01-01' }), model('time/ends-oddly', { expiration_date: 'soon' }), model('time/ended', { expiration_date: '2026-01-04' }),
  model('name/none', { name: '' }), model('name/number', { name: 12 }), model('name/only-prefix', { name: 'Maker: ' }), model(' name/spaces ', { name: '  Spaces:   Inside  ' }), model('name/letters', { name: '東京: モデル é' }),
  model('utility/text-embedding-3'), model('utility/shield-guard'), { id: 7 }, 'words', [], undefined,
]

const rows = (list) => list.locator('.e-model-row').evaluateAll((all) => all.map((row) => {
  const choice = row.querySelector('.e-model-row__option')
  const star = row.querySelector('.e-model-row__pin')
  return [choice.title, choice.innerText.replaceAll('\n', ' | '), ['selected', 'active'].filter((name) => name in row.dataset).join(' '), choice.getAttribute('aria-checked') ?? choice.getAttribute('aria-selected') ?? choice.getAttribute('aria-pressed') ?? '', choice.tabIndex, star ? `${star.getAttribute('aria-label')}${star.disabled ? ' (off)' : ''}` : '']
}))
const about = async (list) => ({ rows: await rows(list), text: (await list.innerText()).split('\n').map((line) => line.trim()).filter(Boolean).filter((line) => !/^\$|^Free$/.test(line)).slice(0, 40), more: await list.locator('.e-model-picker__more').allInnerTexts() })
const modelRequests = (s) => s.provider.take().filter(({ url }) => url.includes('/models')).map(({ method, url, headers }) => [method, url, headers])
const stored = async (s) => JSON.parse((await s.storage())['eido-v3-openrouter-catalog'] ?? 'null')
const focusOf = (page) => page.evaluate(() => [document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName, document.activeElement?.value ?? '', document.activeElement?.getAttribute('aria-activedescendant')?.split('-').at(-1) ?? ''])

async function picker(s, id) {
  await openPicker(s, id)
  const list = s.page.getByRole('listbox', { name: 'Model' })
  const whole = list.locator('xpath=..')
  return { list, whole, search: whole.getByLabel('Search OpenRouter models'), tab: (name) => whole.getByRole('tab', { name, exact: true }).click(),
    foot: async () => (await whole.locator('.e-model-picker__foot').allInnerTexts()).join('|').replaceAll('\n', ' '),
    close: async () => { await s.page.keyboard.press('Escape'); await until(async () => await list.count() === 0, 'the model list to close') } }
}
async function library(s) {
  const dialog = await s.openSettings('Ask AI')
  const whole = dialog.locator('.e-model-browser--settings')
  if (!await whole.isVisible().catch(() => false)) await dialog.getByText('Models & reasoning', { exact: true }).click()
  await whole.waitFor()
  return { dialog, whole, list: whole.locator('.e-model-browser__list'), search: whole.getByLabel('Search OpenRouter models'), tab: (name) => whole.getByRole('tab', { name, exact: true }).click(),
    foot: async () => (await whole.locator('.e-model-browser__foot').innerText()).replaceAll('\n', ' ') }
}
const filled = (s, count) => until(async () => (await stored(s))?.models.length === count, `${count} models to be kept`)

export default [{
  id: 'ai-model-refresh', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models(fail(500, 'boom'))
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    s.provider.take()
    let view = await picker(s, ask)
    await until(async () => /Retry/.test(await view.foot()), 'the failed load')
    record('failed-load', { asked: modelRequests(s), foot: await view.foot(), list: await about(view.list) })
    await view.close()
    view = await picker(s, ask)
    await world.settle()
    record('opened-again-at-once', { asked: modelRequests(s), foot: await view.foot() })
    s.provider.models({ ...json({ data: FIRST }), before: 'first' })
    await view.whole.getByRole('button', { name: 'Retry' }).click()
    await s.provider.reached('first')
    record('loading', { foot: await view.foot(), list: await about(view.list), asked: modelRequests(s) })
    s.provider.release('first')
    await filled(s, 2)
    await world.settle()
    record('loaded-by-retry', { foot: await view.foot(), list: await about(view.list), kept: await stored(s) })
    await view.close()
    const settings = await library(s)
    record('settings', { foot: await settings.foot(), asked: modelRequests(s), list: await about(settings.list) })
    s.provider.models(json({ data: [...FIRST, ...crowd(3)] }))
    await settings.whole.getByRole('button', { name: 'Refresh library' }).click()
    await filled(s, 5)
    await world.settle()
    record('refreshed', { foot: await settings.foot(), asked: modelRequests(s), list: await about(settings.list), kept: await stored(s) })
    s.provider.models({ ...json({ data: FIRST }), before: 'second' })
    await settings.whole.getByRole('button', { name: 'Refresh library' }).click()
    await s.provider.reached('second')
    record('refreshing', { foot: await settings.foot(), list: await about(settings.list) })
    s.provider.release('second')
    await filled(s, 2)
    s.provider.models(fail(503, 'later'))
    s.provider.take()
    await settings.whole.getByRole('button', { name: 'Refresh library' }).click()
    await until(async () => /Refresh failed/.test(await settings.foot()), 'the failed refresh')
    record('refresh-failed', { foot: await settings.foot(), asked: modelRequests(s), kept: (await stored(s)).models.length })
    s.provider.models(json({ data: crowd(4) }))
    await settings.whole.getByRole('button', { name: 'Retry' }).click()
    await filled(s, 4)
    await world.settle()
    record('retried', { foot: await settings.foot(), asked: modelRequests(s), list: await about(settings.list) })
    await s.closeSettings()
    record('storage', await s.storage())
    await s.finish()
  },
}, {
  id: 'ai-model-first-load', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models({ reset: true })
    await s.open()
    s.provider.take()
    let settings = await library(s)
    await until(async () => /Offline/.test(await settings.foot()), 'the offline words')
    record('offline', { foot: await settings.foot(), list: await about(settings.list), attempted: (await stored(s)).attemptedAt })
    await settings.search.fill('judge/typed-offline')
    record('typed-offline', await about(settings.list))
    await settings.search.press('Enter')
    record('kept-offline', { list: await about(settings.list), typed: await settings.search.inputValue() })
    s.provider.take()
    await settings.whole.getByRole('button', { name: 'Retry' }).click()
    await until(() => s.provider.requests.some(({ url }) => url.includes('/models')), 'the second try')
    await until(async () => /Offline/.test(await settings.foot()), 'the offline words again')
    record('still-offline', { foot: await settings.foot() })
    await s.closeSettings()
    await world.close()
    await s.open()
    s.provider.models(json({ data: FIRST }))
    s.provider.take()
    settings = await library(s)
    await world.settle()
    record('started-again-soon-after', { foot: await settings.foot(), asked: modelRequests(s).length, list: await about(settings.list) })
    await settings.whole.getByRole('button', { name: 'Load library' }).click()
    await filled(s, 2)
    await world.settle()
    record('online', { foot: await settings.foot(), asked: modelRequests(s), list: await about(settings.list) })
    await s.closeSettings()
    record('storage', await s.storage())
    await s.finish()
  },
}, {
  id: 'ai-model-shapes', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models(json({ data: RANKED }))
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    const everything = async (name) => {
      const view = await picker(s, ask)
      for (const tab of ['Recommended', 'New', 'Free']) { await view.tab(tab); record(`${name}-${tab}`, await about(view.list)) }
      await view.tab('Recommended')
      for (const words of ['lab', 'fresh lab3', 'alpha flag', 'new', 'free', 'new free', 'zzz']) { await view.search.fill(words); record(`${name}-search-${words}`, await about(view.list)) }
      await view.close()
      const settings = await library(s)
      await settings.tab('All')
      const more = settings.whole.locator('.e-model-picker__more')
      if (await more.count()) await more.click()
      record(`${name}-all`, { foot: await settings.foot(), list: (await rows(settings.list)).map(([title, words]) => [title, words]) })
      await s.closeSettings()
    }
    await picker(s, ask).then(async (view) => { await filled(s, RANKED.length); await view.close() })
    await everything('ranked')
    record('ranked-kept', await stored(s))
    s.provider.models(json({ data: SHAPES }))
    const settings = await library(s)
    await settings.whole.getByRole('button', { name: 'Refresh library' }).click()
    await until(async () => (await stored(s)).models.some(({ id }) => id === 'price/cents'), 'the odd models')
    await world.settle()
    await s.closeSettings()
    await everything('odd')
    record('odd-kept', await stored(s))
    s.provider.chat(say('Sizes are read.'))
    await s.asked(ask, 'Hello')
    await until(async () => JSON.parse((await s.storage())['eido-v3-model-windows'] ?? '{}').fetchedAt > 0, 'the model sizes')
    record('sizes', JSON.parse((await s.storage())['eido-v3-model-windows']))
    await s.finish()
  },
}, {
  id: 'ai-model-keys', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models(json({ data: [...FIRST, ...crowd(70), model('Crowd/M-Capital'), model('extra/crowd/m-001'), model('other/crowd-m-1')] }))
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    let view = await picker(s, ask)
    await until(async () => (await stored(s))?.models.length > 70, 'the models')
    await world.settle()
    const press = async (...keys) => { for (const name of keys) { await s.page.keyboard.press(name); record(`picker-${++steps}-${name}`, { focus: await focusOf(s.page), active: (await rows(view.list)).filter((row) => row[2].includes('active')) }) } }
    let steps = 0
    await until(async () => (await focusOf(s.page))[0] === 'Search OpenRouter models', 'the search field to take the keys')
    await press('ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'ArrowDown', 'ArrowUp', 'Home', 'ArrowUp')
    await view.search.fill('crowd')
    record('many-matches', await about(view.list))
    await view.whole.locator('.e-model-picker__more').click()
    record('all-matches', { count: (await rows(view.list)).length, focus: await focusOf(s.page), more: await view.whole.locator('.e-model-picker__more').count() })
    await press('End', 'Home')
    await view.whole.getByRole('button', { name: 'Clear search' }).click()
    record('cleared', { focus: await focusOf(s.page), list: await about(view.list) })
    for (const words of ['crowd/m-001', 'CROWD/M-CAPITAL', 'judge/not-there', ' judge/second ', 'openrouter/judge/first', 'https://openrouter.ai/judge/first', 'not a slug']) {
      await view.search.fill(words)
      record(`typed-${words}`, await about(view.list))
    }
    for (const name of ['New', 'Free']) {
      await view.tab(name)
      for (const words of ['judge', 'nothing']) { await view.search.fill(words); record(`${name}-${words}`, await about(view.list)) }
    }
    await s.page.keyboard.press('Escape')
    await until(async () => await view.list.count() === 0, 'the list to close')
    record('escape-while-searching', { focus: await focusOf(s.page), open: await view.list.count() })
    view = await picker(s, ask)
    record('opened-again', { typed: await view.search.inputValue(), list: await about(view.list) })
    await view.search.evaluate((field) => { for (const name of ['ArrowDown', 'Enter']) field.dispatchEvent(new KeyboardEvent('keydown', { key: name, isComposing: true, bubbles: true, cancelable: true })) })
    record('while-composing', { open: await view.list.count(), focus: await focusOf(s.page) })
    await view.search.fill('judge/typed-by-hand')
    await s.page.keyboard.press('Enter')
    await until(async () => await view.list.count() === 0, 'the list to close')
    record('typed-choice', { card: await s.text(ask), focus: await focusOf(s.page), storage: await s.storage() })
    s.provider.chat(say('By hand.'))
    await s.asked(ask, 'Who?')
    record('typed-choice-used', await s.seen(ask))
    view = await picker(s, ask)
    record('in-use-without-a-star', await about(view.list))
    const star = view.list.getByRole('button', { name: /^Star judge\/typed-by-hand|^Star Typed/ }).first()
    if (await star.count()) await star.click()
    record('starred', await about(view.list))
    for (let left = 0; left < 12; left++) {
      const off = view.list.getByRole('button', { name: /^Remove star/ }).and(s.page.locator(':enabled')).first()
      if (!await off.count()) break
      await off.click()
      await s.page.waitForTimeout(60)
    }
    record('stars-removed', await about(view.list))
    await view.close()
    record('storage', await s.storage())
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-model-settings-keys', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models(json({ data: [...FIRST, ...crowd(40)] }))
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    let settings = await library(s)
    await settings.search.focus()
    await filled(s, 42)
    await world.settle()
    record('opened', await about(settings.list))
    let steps = 0
    const press = async (...keys) => { for (const name of keys) { await s.page.keyboard.press(name); await s.page.waitForTimeout(60); record(`${++steps}-${name}`, { focus: await focusOf(s.page), chosen: (await rows(settings.list)).filter((row) => row[2].includes('selected')) }) } }
    await settings.list.locator('[role="radio"][tabindex="0"]').focus()
    await press('ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowLeft', 'End', 'Home', 'Home', 'Enter')
    for (const name of ['New', 'Free', 'All']) { await settings.tab(name); record(`tab-${name}`, await about(settings.list)) }
    await settings.list.getByRole('radio', { name: 'M 5', exact: true }).click()
    record('chosen-from-all', await about(settings.list))
    await settings.tab('Recommended')
    record('chosen-stays-in-view', await about(settings.list))
    await settings.tab('All')
    await settings.whole.locator('.e-model-picker__more').click()
    record('all-shown', { count: (await rows(settings.list)).length, more: await settings.whole.locator('.e-model-picker__more').count() })
    await settings.search.fill('crowd')
    record('search', await about(settings.list))
    await settings.whole.locator('.e-model-picker__more').click()
    record('search-all', (await rows(settings.list)).length)
    await settings.list.getByRole('radio', { name: 'M 30', exact: true }).click()
    record('chosen-from-search', { typed: await settings.search.inputValue(), list: await about(settings.list) })
    await settings.search.fill('judge/by-hand')
    record('custom', await about(settings.list))
    await settings.list.getByRole('button', { name: /^Star judge\/by-hand/ }).click()
    record('custom-starred', { typed: await settings.search.inputValue(), list: await about(settings.list) })
    await settings.search.fill('judge/by-hand')
    await settings.search.press('Enter')
    record('custom-chosen', { typed: await settings.search.inputValue(), list: await about(settings.list) })
    await settings.search.fill('words')
    await settings.search.press('Enter')
    record('words-do-nothing', { typed: await settings.search.inputValue(), list: await about(settings.list) })
    await settings.search.press('Escape')
    await settings.dialog.waitFor({ state: 'detached' })
    record('escape-closes-settings', await s.storage())
    settings = await library(s)
    record('opened-again', await about(settings.list))
    await settings.search.fill('x')
    await settings.whole.getByRole('button', { name: 'Clear search' }).click()
    record('clear-button', { typed: await settings.search.inputValue(), focus: await focusOf(s.page) })
    await settings.list.getByRole('button', { name: /^Remove star/ }).first().click()
    record('star-removed', await about(settings.list))
    await s.closeSettings()
    record('storage', await s.storage())
    record('card', await s.text(ask))
    await world.close()
    await s.open()
    settings = await library(s)
    record('after-a-restart', { list: await about(settings.list), storage: await s.storage() })
    await s.finish()
  },
}, {
  id: 'ai-model-cache-shapes', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models({ reset: true })
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    const entry = (id, more = {}) => ({ id, name: id, vendor: id.split('/')[0], created: day(5), contextLength: 100_000, promptPerMillion: 1, completionPerMillion: 2, supportsTools: true, supportsReasoning: true, supportsVision: false, isFree: false, isVariant: false, weeklyRank: 3, intelligenceIndex: 12, ...more })
    const now = Date.UTC(2026, 0, 5, 9)
    const caches = {
      'good': { version: 1, fetchedAt: now, attemptedAt: now, models: [entry('judge/late', { weeklyRank: 9 }), entry('judge/early', { weeklyRank: 1 }), entry('judge/same-b', { created: day(9) }), entry('judge/same-a', { created: day(9) })] },
      'holes': { version: 1, fetchedAt: now, models: [entry('judge/holes', { vendor: 4, created: 'x', contextLength: -5.5, promptPerMillion: null, completionPerMillion: 'x', weeklyRank: 0, intelligenceIndex: 'x' }), { id: 'judge/only-a-name', name: 'Only a name' }, { id: 'judge/no-name' }, { id: 'not a slug', name: 'x' }, null, 'words', entry('judge/said-free', { isFree: true }), entry('judge/free', { isFree: true, promptPerMillion: 0, completionPerMillion: 0 })] },
      'no-times': { version: 1, fetchedAt: 'today', models: 'none' }, 'later-version': { version: 99, fetchedAt: now, attemptedAt: now, models: [entry('judge/later')] }, 'words': 'words', 'nothing': null,
    }
    for (const [name, value] of Object.entries(caches)) {
      await s.page.evaluate((words) => localStorage.setItem('eido-v3-openrouter-catalog', words), value === 'words' ? '{"version":1,' : JSON.stringify(value))
      await world.close()
      s.provider.take()
      await s.open()
      const view = await picker(s, ask)
      await world.settle()
      await until(async () => !/Loading/.test(await view.whole.innerText()), 'the list to rest')
      const shown = {}
      for (const tab of ['Recommended', 'New', 'Free']) { await view.tab(tab); shown[tab] = await about(view.list) }
      record(name, { asked: modelRequests(s).length > 0, foot: await view.foot(), shown, kept: await stored(s) })
      await view.close()
    }
    await s.finish()
  },
}, {
  id: 'ai-model-sizes-kept', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models(fail(500))
    await s.open()
    const { ask, long } = await s.cards({ long: { at: [0, 0], body: 'A sentence that fills the page. '.repeat(1600) }, ask: { at: [420, 0], kind: 'askAi' } })
    await s.wire([long, ask])
    const now = Date.UTC(2026, 0, 5, 9)
    const shapes = {
      'oldest-shape': { 'openai/gpt-5.6-luna': 9_000, 'judge/second': 5_000, 'not a slug': 90_000, 'judge/third': 'x' },
      'lower-by-refusal': { fetchedAt: now, windows: { 'openai/gpt-5.6-luna': 200_000 }, corrections: { 'openai/gpt-5.6-luna': { tokens: 9_100.7, catalogTokens: 200_000 }, 'judge/x': { tokens: 100, catalogTokens: 5 }, 'judge/y': { tokens: 'x' }, 'judge/z': null, 'judge/w': { tokens: 50_000 } } },
      'words': 'words', 'list': [],
    }
    for (const [name, value] of Object.entries(shapes)) {
      await s.page.evaluate((words) => localStorage.setItem('eido-v3-model-windows', words), value === 'words' ? '{"fetchedAt":' : JSON.stringify(value))
      await world.close()
      s.provider.take()
      await s.open()
      s.provider.chatAlways(say(`Answer for ${name}.`))
      await s.asked(ask, `Read it, ${name}`)
      record(name, { seen: await s.seen(ask), sizes: JSON.parse((await s.storage())['eido-v3-model-windows']) })
      await s.dismiss()
      s.provider.clear()
      s.provider.models(fail(500))
    }
    await s.page.evaluate((words) => localStorage.setItem('eido-v3-model-windows', words), JSON.stringify(shapes['lower-by-refusal']))
    await world.close()
    await s.open()
    for (const [name, size] of [['same-size', 200_000], ['new-size', 90_000], ['gone', 0]]) {
      s.provider.models(json({ data: size ? [model('openai/gpt-5.6-luna', { context_length: size })] : [model('judge/second')] }))
      const settings = await library(s)
      await settings.whole.getByRole('button', { name: /^(Refresh library|Load library|Retry)$/ }).click()
      await until(async () => (await stored(s))?.models.some(({ id, contextLength }) => id === (size ? 'openai/gpt-5.6-luna' : 'judge/second') && contextLength === (size || 128_000)), 'the published size')
      await world.settle()
      record(name, JSON.parse((await s.storage())['eido-v3-model-windows']))
      await s.closeSettings()
      await world.advance(25 * 60)
      s.provider.chatAlways(say('Sized.'))
      await s.asked(ask, `Again, ${name}`)
      await world.settle()
      record(`${name}-used`, { seen: await s.seen(ask), sizes: JSON.parse((await s.storage())['eido-v3-model-windows']) })
      await s.dismiss()
      s.provider.clear()
    }
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}]
