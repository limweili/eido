import { hold, say, until } from '../lib/ai-runs.mjs'
import { boards, goTo, openBoards } from '../lib/ai-runs-waits.mjs'
import { dock, fitView, note, openBoard, shot, tracker, wire } from '../lib/board.mjs'
import { ask, asking, away, boardOf, change, finish, ideaOf, keyed, look, named, rowsOf } from '../lib/boards-gaps.mjs'

const area = 'board'

export default [{
  id: 'boards-old-device-settings', area, ...keyed,
  async run(world, record) {
    const { s } = await asking(world, record)
    const lists = {
      openrouter: { model: 'openai/gpt-5', models: ['openai/gpt-5', 'openai/gpt-5.6-luna'] }, 'claude-code': { model: 'opus', models: ['sonnet', 'opus', 'haiku'] },
      codex: { model: 'default', models: ['default'] }, antigravity: { model: 'pro', models: ['auto', 'pro', 'flash'] },
    }
    const old = (provider, more = {}) => ({ provider, model: lists[provider].model, models: lists[provider].models, providerModels: lists, ...more })
    const plans = {
      'claude lists': old('claude-code', { reasoningEffort: 'extreme', harnesses: { 'claude-code': { command: '   ' }, codex: { command: ' codex-dev ' }, antigravity: { command: 7, paused: true } } }),
      'unknown provider': { provider: 'other', model: 'x', models: 'x', harnesses: [] }, 'cut short': '{"model":',
    }
    for (const [name, value] of Object.entries(plans)) {
      await s.page.evaluate((text) => localStorage.setItem('eido-v3-settings', text), typeof value === 'string' ? value : JSON.stringify(value))
      await world.settle()
      await world.close()
      await s.open()
      const page = s.page
      await openBoards(s)
      await boards(s).getByRole('button', { name: 'New', exact: true }).click()
      await until(async () => (await boards(s).count()) === 0 || await page.getByRole('textbox', { name: /name/i }).count() > 0, 'the new Board')
      if (await boards(s).count()) await page.keyboard.press('Escape')
      await dock(page, 'Add Ask AI').or(dock(page, 'Ask AI')).first().click()
      await world.settle()
      const card = page.locator('.react-flow__node').first()
      await card.waitFor()
      const picker = card.getByRole('combobox', { name: 'Model' })
      const shown = await picker.innerText()
      const dialog = await s.openSettings('Ask AI')
      await dialog.getByText('Models & reasoning', { exact: true }).click()
      record(`${name}-effort`, await dialog.getByRole('radiogroup', { name: 'Reasoning' }).ariaSnapshot().catch((error) => error.message.split('\n')[0]))
      record(name, { card: shown, settings: await s.linesOf(dialog), kept: (await s.storage())['eido-v3-settings'] ?? null, saved: rowsOf(world, 'board-settings') })
      await s.closeSettings()
    }
    const settings = {
      'Claude board': old('claude-code', { reasoningEffort: 'minimal' }), 'Agy board': old('antigravity', { reasoningEffort: 'xhigh' }), 'Codex board': old('codex', { reasoningEffort: 'none' }),
      'Old chat board': { model: 'openai/gpt-5', models: ['openai/gpt-5'], reasoningEffort: 'xhigh', systemPrompt: 'Answer in one line.\r\nBe kind.', chainConfirmThreshold: 5, compactionMode: 'off' },
      'Odd board': old('openrouter', { reasoningEffort: 'extreme', chainConfirmThreshold: -1, compactionMode: 'sometimes', systemPrompt: '   ' }),
    }
    for (const [name, aiSettings] of Object.entries(settings)) {
      await boardOf(world, s.page, name, { cards: [ask('a1', 'Asker', 0, 0)], connections: [], aiSettings })
      await world.settle()
      const shown = await s.page.locator('.react-flow__node').first().getByRole('combobox', { name: 'Model' }).innerText()
      const dialog = await s.openSettings('Ask AI')
      await dialog.getByText('Models & reasoning', { exact: true }).click()
      const seen = await dialog.ariaSnapshot()
      await s.closeSettings()
      const board = await s.openSettings('Board')
      record(name, { card: shown, settings: seen, board: await board.ariaSnapshot(), saved: rowsOf(world, 'board-settings').length, screen: await shot(world) })
      await s.closeSettings()
    }
    await finish(world, record)
    await s.provider.stop()
  },
}, {
  id: 'boards-model-list-changes', area, ...keyed,
  async run(world, record) {
    const { s, save } = await asking(world, record)
    await save('start')
    const open = async () => {
      const dialog = await s.openSettings('Ask AI')
      const list = dialog.locator('.e-model-browser--settings')
      if (!await list.isVisible().catch(() => false)) await dialog.getByText('Models & reasoning', { exact: true }).click()
      await list.waitFor()
      return { dialog, list, search: list.getByLabel('Search OpenRouter models') }
    }
    const note = async (name) => {
      const { list } = await open()
      record(name, { models: await list.getByRole('radio').evaluateAll((items) => items.map((item) => [item.getAttribute('aria-label'), item.getAttribute('aria-checked')])), stars: await list.getByRole('button', { name: /star/i }).evaluateAll((items) => items.map((item) => [item.getAttribute('aria-label'), item.disabled])), kept: (await s.storage())['eido-v3-settings'] ?? null })
      await s.closeSettings()
      await save(`${name}-saved`)
    }
    await note('first')
    for (const slug of ['judge/alpha', 'judge/beta']) {
      const { list, search } = await open()
      await search.fill(slug)
      const star = list.getByRole('button', { name: `Star ${slug}`, exact: true })
      await star.waitFor()
      await star.click()
      await s.closeSettings()
      await note(`${slug} pressed`)
    }
    for (const step of ['one', 'two', 'three']) {
      const { list } = await open()
      const star = list.getByRole('button', { name: /^Remove star/ }).and(s.page.locator(':enabled'))
      const offered = await star.count()
      record(`can-remove-${step}`, offered)
      if (step === 'one') await list.getByRole('radio').first().click()
      if (offered) await star.first().click()
      await s.closeSettings()
      await note(`removed-${step}`)
    }
    await finish(world, record)
    await s.provider.stop()
  },
}, {
  id: 'boards-near-placement', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await boardOf(world, page, 'Crowded', {
      cards: [note('n1', 'Anchor', 'Here', 0, 0), note('n2', 'Friend', 'There', 320, 0), note('n3', 'Far', 'Alone', 999_800, 999_800), note('n4', 'Low', 'Alone', -999_900, -999_900)], connections: [wire('w1', 'n1', 'n2')],
    })
    await save('start')
    const ideaId = ideaOf(world, 'Crowded')
    const id = named(world, ideaId)
    const near = async (name, kind, ...titles) => record(name, [await change(world, ideaId, ['card', 'create', '--kind', kind, '--body', name, ...titles.flatMap((title) => ['--near', id(title) ?? title])]), rowsOf(world, 'card').filter(({ createdBy }) => createdBy?.kind === 'agent').map(({ kind: made, position }) => [made, position])])
    for (let step = 1; step <= 11; step++) await near(`note ${step}`, 'note', 'Anchor')
    for (const kind of ['askAi', 'title']) await near(`beside two ${kind}`, kind, 'Anchor', 'Friend')
    await near('at the corner', 'note', 'Far')
    await near('at the corner again', 'askAi', 'Far')
    await near('at the other corner', 'note', 'Low')
    await near('at both corners', 'note', 'Far', 'Low')
    await near('nowhere', 'note', 'card-missing')
    for (const [name, words] of Object.entries({
      'limit 0': ['graph', 'neighbors', id('Anchor'), '--limit', '0'], 'limit 1000': ['graph', 'neighbors', id('Anchor'), '--limit', '1000'], 'few bytes': ['graph', 'neighbors', id('Anchor'), '--byte-limit', '1'], 'missing card': ['graph', 'neighbors', 'card-missing'],
      'one neighbor': ['graph', 'neighbors', id('Anchor'), '--limit', '1'], 'bounds of one': ['graph', 'bounds', id('Anchor')], 'bounds of two': ['graph', 'bounds', id('Anchor'), id('Friend'), id('Anchor')], 'bounds of all': ['graph', 'bounds'], 'bounds missing': ['graph', 'bounds', id('Anchor'), 'card-missing'],
    })) record(name, await look(world, [...words, '--idea', ideaId]))
    await save('placed')
    await fitView(page)
    record('screen', await shot(world))
    await finish(world, record)
  },
}, {
  id: 'boards-quick-switching', area, ...keyed,
  async run(world, record) {
    const { s, start, back } = await away(world, record)
    const c = await s.cards({ ask: { at: [0, 0], kind: 'askAi', body: 'Plan the morning' }, other: { at: [0, 500], kind: 'askAi', body: 'Plan the evening' } })
    const pieces = Array.from({ length: 12 }, (_, index) => `part ${index + 1}, `)
    s.provider.chat(say(...pieces.flatMap((piece, index) => [piece, hold(`gate-${index}`)]), 'and the end.'))
    await start(c.ask)
    for (let index = 0; index < pieces.length; index++) {
      await s.provider.reached(`gate-${index}`)
      const leaving = goTo(s, index % 2 ? 'Main Idea' : 'Second Board')
      s.provider.release(`gate-${index}`)
      await leaving
    }
    await s.delegated(1)
    const result = await s.result()
    record('all-words', await back(result))
    record('saved-words', Object.values(s.saved()['output-version']).map(({ payload }) => payload.text))
    record('runs', s.runs().map(({ kind, status }) => [kind, status]))
    record('boards', rowsOf(world, 'idea').map(({ name }) => name).sort())
    await s.finish()
  },
}]
