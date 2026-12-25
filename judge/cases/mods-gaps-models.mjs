import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cardAt, importBoard, note, wire } from '../lib/board.mjs'
import { json, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { openDisclosure } from '../lib/ai-runs-settings.mjs'

const area = 'board'
const keys = seedKeys('openrouter', 'linkup')
const model = (id, name) => ({
  id, name, created: Date.UTC(2025, 0, 1) / 1000, context_length: 128000, architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  supported_parameters: ['tools', 'reasoning'], pricing: { prompt: '0.000001', completion: '0.000004' },
})
const CATALOG = [model('openai/gpt-5.6-luna', 'OpenAI: GPT 5.6 Luna'), model('judge/first', 'Judge: First'), model('judge/second', 'Judge: Second'), model('judge/東京', 'Judge: 東京')]

export default [{
  id: 'mods-model-choices', area, seedRoot: keys,
  async run(world, record) {
    const s = await scene(world)
    s.provider.models(json({ data: CATALOG }))
    await s.open()
    await importBoard(world, s.page, 'Models', {
      cards: [note('n1', 'Voice', 'Voice', 0, 0), note('n2', 'Second', 'Second', 0, 300), { id: 'a1', kind: 'askAi', blocks: [], title: 'Asker', position: { x: 500, y: 0 }, size: { width: 760, height: 360 }, meta: { askV3: { standaloneParticipants: [{ id: 'extra', model: 'judge/first' }, { id: 'other', model: 'judge/first' }], activeVersionId: 'v1', versions: [{ id: 'v1', number: 1, turnIds: [] }], turns: [] } } }],
      connections: [wire('w1', 'n1', 'a1', { meta: { aiParticipant: { provider: 'openrouter', model: 'judge/first' } } })],
    })
    const kept = async () => {
      const { 'eido-v3-openrouter-catalog': skipped, ...rest } = await s.storage()
      return rest
    }
    let dialog = await s.openSettings('Ask AI')
    const models = async () => { if (!await dialog.getByRole('radiogroup', { name: 'AI provider' }).isVisible().catch(() => false)) await openDisclosure(dialog, 'Models & reasoning') }
    const shown = async (name) => record(name, { lines: await s.linesOf(dialog), picked: await dialog.locator('input[type=radio]:checked').evaluateAll((all) => all.map((item) => item.closest('label')?.innerText)) })
    await openDisclosure(dialog, 'Web Search')
    for (const link of await dialog.locator('.settings-signup-link').all()) if (await link.isVisible()) await link.click()
    await until(() => world.desktop().some(({ call }) => call === 'openExternal'), 'the signup page to be asked for')
    record('signup', world.desktop().filter(({ call }) => call === 'openExternal'))
    await models()
    const choose = (name) => dialog.getByRole('radio', { name, exact: true }).first().click({ force: true })
    for (const provider of ['Claude Code', 'OpenAI Codex', 'Google Antigravity']) {
      await choose(provider)
      await until(async () => await dialog.getByText('Getting the latest models').count() === 0, 'the CLI to answer')
      await shown(`${provider}: first look`)
      const field = dialog.getByRole('textbox', { name: / model$/ })
      const add = dialog.getByRole('button', { name: 'Add', exact: true })
      for (const [text, how] of [['   ', 'none'], ['"judge-own"', 'Enter'], ['judge-own', 'Add'], ['  modèle 東京  ', 'Add'], ["'short'", 'Enter']]) {
        await field.fill(text)
        if (how === 'Enter') await field.press('Enter')
        if (how === 'Add') await add.click()
        await shown(`${provider}: ${text.trim() || 'blank'} by ${how}`)
      }
      await dialog.locator('.model-row', { hasText: 'judge-own' }).getByRole('radio').click({ force: true })
      await shown(`${provider}: own model picked`)
      await dialog.getByRole('button', { name: 'Remove judge-own' }).click()
      await shown(`${provider}: picked model removed`)
      await dialog.getByRole('button', { name: 'Remove short' }).click()
      await shown(`${provider}: other model removed`)
    }
    await choose('OpenRouter')
    const whole = dialog.locator('.e-model-browser--settings')
    await whole.waitFor()
    const rows = () => whole.locator('.e-model-row').evaluateAll((all) => all.map((row) => [row.querySelector('.e-model-row__option').title, 'selected' in row.dataset, row.querySelector('.e-model-row__pin')?.getAttribute('aria-pressed') ?? '', row.querySelector('.e-model-row__pin')?.getAttribute('aria-label') ?? '']))
    const tab = async (name) => { const it = whole.getByRole('tab', { name, exact: true }); if (await it.count()) await it.click() }
    await tab('All')
    record('OpenRouter: list', await rows())
    const search = whole.getByLabel('Search OpenRouter models')
    const steps = [['judge/second', 'pin'], ['judge/first', 'pin'], ['judge/first', 'option'], ['judge/first', 'pin'], ['openai/gpt-5.6-luna', 'pin'], ['google/gemini-3.7-flash', 'pin'], ['judge/second', 'pin'], ['judge/first', 'option']]
    for (const [turn, [id, part]] of steps.entries()) {
      await search.fill(id.split('/')[1])
      const it = whole.locator('.e-model-row').filter({ has: s.page.locator(`[title^="${id}"]`) }).first()
      const target = it.locator(`.e-model-row__${part}`)
      const usable = await target.count() > 0 && await target.isEnabled()
      record(`OpenRouter: step ${turn} can be used`, usable)
      if (usable) await target.click()
      record(`OpenRouter: step ${turn} ${id} ${part}`, await rows())
      await search.fill('')
      record(`OpenRouter: list after step ${turn}`, await rows())
    }
    await s.closeSettings()
    record('kept', await kept())
    record('saved', s.saved())
    dialog = await s.openSettings('Ask AI')
    await models()
    await shown('second look')
    await s.closeSettings()

    const asker = cardAt(s.page, 'Asker')
    const tabs = s.page.getByRole('radiogroup', { name: 'Provider' })
    const pick = async (name, option) => {
      await asker.getByRole('combobox', { name }).first().press('Enter')
      await tabs.waitFor()
      const choice = s.page.getByRole('option', { name: option }).first()
      await choice.waitFor()
      record(`${option} list for ${name}`, await s.page.getByRole('option').allInnerTexts())
      await choice.click()
      if (await tabs.count()) await s.page.keyboard.press('Escape')
      await until(async () => await tabs.count() === 0, 'the model list to close')
      await world.settle()
      record(`${option} for ${name}`, s.saved())
    }
    await asker.getByRole('combobox').first().waitFor()
    record('model choices', await asker.getByRole('combobox').evaluateAll((all) => all.map((item) => item.getAttribute('aria-label'))))
    await pick(/^Model for Voice/, 'Second')
    await pick(/^Model for First/, 'Second')
    await pick('Model', 'First')
    record('kept at the end', await kept())
    await s.finish()
  },
}, {
  id: 'mods-model-locked-key', area, seedRoot: keys,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    await world.close()
    const place = path.join(world.root, 'credentials', 'linkup-api-key.v2.json')
    const damaged = readFileSync(place, 'utf8').replace(/[A-Za-z0-9+/]{40}(?=[A-Za-z0-9+/=]{0,8}")/, 'A'.repeat(40))
    record('damaged', damaged !== readFileSync(place, 'utf8'))
    writeFileSync(place, damaged)
    await s.open()
    const dialog = await s.openSettings('Ask AI')
    await openDisclosure(dialog, 'Web Search')
    await world.settle()
    record('locked', await s.linesOf(dialog))
    await s.closeSettings()
    record('left as it was', existsSync(place) && readFileSync(place, 'utf8') === damaged)
    await s.finish()
  },
}]
