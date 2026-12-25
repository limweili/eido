import { readFileSync } from 'node:fs'
import { raw, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { eventFrame } from '../lib/ai-runs-server.mjs'
import { addAi, addCardAi, select } from '../lib/ai-runs-rooms.mjs'
import { card, cardAt, importBoard, note, wire } from '../lib/board.mjs'
import { exportBoard } from '../lib/storage.mjs'
import { nameCard, resultOf, smallWindow, steadyIds } from '../lib/ai-gaps.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')

export default [{
  id: 'ai-faces-under-the-pointer', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { page } = s
    const c = await s.cards({ judge: { at: [0, 0], body: 'Be strict.' }, coach: { at: [0, 300], body: 'Be kind.' }, room: { at: [420, 0], kind: 'askAi' } })
    await nameCard(s, c.judge, 'Critic')
    await nameCard(s, c.coach, 'Coach')
    await s.wire([c.judge, c.room], [c.coach, c.room])
    await addCardAi(s, c.room, 'Critic')
    await addCardAi(s, c.room, 'Coach')
    await s.show(c.room)
    const lit = async () => (await page.locator('.react-flow__node:has(.card.debate-paired)').evaluateAll((all) => all.map((node) => node.innerText.replace(/\s+/g, ' ').trim()))).sort()
    const over = async (scope, name, words) => {
      await scope.getByRole('button', { name, exact: true }).hover()
      await until(async () => (await lit()).join().includes(words), `${words} to light up`, 5000).catch(() => undefined)
      return lit()
    }
    const away = async () => { await page.mouse.move(640, 60); await world.settle(); return lit() }
    record('before', await lit())
    record('critic', await over(s.card(c.room), 'Critic', 'Be strict.'))
    record('critic-left', await away())
    await addAi(s, c.room, 0)
    await addAi(s, c.room, 1)
    const more = s.card(c.room).getByRole('button', { name: 'More AIs' })
    record('more', await more.count())
    if (await more.count()) {
      await more.press('Enter')
      const list = page.getByRole('dialog', { name: 'AIs' })
      await list.waitFor()
      record('list', await list.ariaSnapshot())
      for (const [index, face] of (await list.locator('.ask-face-trigger').all()).entries()) {
        await face.hover()
        await world.settle()
        record(`in-the-list-${index}`, await lit())
      }
      await page.keyboard.press('Escape')
      await list.waitFor({ state: 'detached' })
      record('list-closed', await away())
    }
    await s.finish()
  },
}, {
  id: 'ai-old-provider-names', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const lists = { openrouter: { model: 'openai/gpt-5', models: ['openai/gpt-5'] }, gemini: { model: 'gemini-pro', models: ['gemini-pro', 'gemini-flash'] } }
    const gemini = { provider: 'gemini', model: 'gemini-pro', models: ['gemini-pro', 'gemini-flash'], providerModels: lists, reasoningEffort: 'high' }
    const ask = (id, title, x, settings, model) => card('askAi', id, title, x, 0, { size: { width: 380, height: 300 }, blocks: [{ id: `block-${id}`, text: '' }], meta: settings, ...(model ? { model } : {}) })
    const workspace = '11111111-2222-4333-8444-555555555555'
    const look = async (name) => {
      const models = {}
      for (const title of ['Plain', 'Gemini', 'Folder', 'Claude']) models[title] = await cardAt(s.page, title).getByRole('combobox', { name: 'Model' }).innerText()
      const dialog = await s.openSettings('Ask AI')
      await dialog.getByText('Models & reasoning', { exact: true }).click()
      const settings = await dialog.ariaSnapshot()
      await s.closeSettings()
      record(name, { models, settings })
    }
    await importBoard(world, s.page, 'Old names', {
      cards: [note('n1', 'Fact', 'Boats leave at six.', 0, 500), ask('a1', 'Plain', 0, {}), ask('a2', 'Gemini', 450, { aiProvider: 'gemini' }, 'gemini-pro'), ask('a3', 'Folder', 900, { cliWorkspaceId: workspace, cliReasoningEffort: 'high' }), ask('a4', 'Claude', 1350, { aiProvider: 'claude-code', cliWorkspaceId: workspace, cliReasoningEffort: 'extreme' }, 'opus')],
      connections: [wire('w1', 'n1', 'a3')], aiSettings: gemini,
    })
    await look('imported')
    await world.settle()
    record('saved', steadyIds(s.saved()))
    const file = world.at('files', 'out.json')
    await exportBoard(world, s.page, 'Old names', file)
    record('exported', { keepsFolder: readFileSync(file, 'utf8').includes(workspace), text: readFileSync(file, 'utf8').includes('gemini') })
    await world.close()
    await s.open()
    await look('reopened')
    s.provider.chatAlways(say('An answer.'))
    await s.page.evaluate((text) => localStorage.setItem('eido-v3-settings', text), JSON.stringify(gemini))
    await world.settle()
    await world.close()
    await s.open()
    await look('old-device-settings')
    record('kept', await s.page.evaluate(() => localStorage.getItem('eido-v3-settings')))
    await s.finish()
  },
}, {
  id: 'ai-learned-token-count', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { source } = await s.cards({ source: { at: [0, 0], kind: 'askAi', body: 'Plan the morning' } })
    s.provider.chat(say('The plan.'))
    await s.eido('run', source, '--idea', s.ideaId, '--agent-client', 'judge', '--agent-session', 'session-one')
    await s.delegated(1)
    await smallWindow(s, 16_384)
    const long = (name, count) => Array.from({ length: count }, (_, index) => `${name} sentence ${index} says that part ${index * 7} moves.`).join(' ')
    for (const [counted, share] of [['more-than-guessed', 1.6], ['less-than-guessed', 0.6], ['not-believable', 9]]) {
      await world.close()
      await s.open()
      const id = await s.result()
      await s.show(id)
      const thread = resultOf(world, s, id)
      s.provider.chat(say('Another plan.'))
      await thread.vary()
      await thread.idle()
      s.sent()
      let size = 1500
      for (let turn = 1; turn <= 5; turn++) {
        const words = `Turn ${turn} ${counted}: ${long('Ask', 260)}`
        const reply = long(`Reply ${turn}`, 180)
        size += words.length
        s.provider.clear()
        s.provider.chatFor((body) => body.reasoning?.effort === 'low', say(`Note at turn ${turn}.`))
        s.provider.chat(raw(eventFrame({ choices: [{ delta: { content: reply } }] }), eventFrame({ choices: [{ delta: {} }], usage: { prompt_tokens: Math.round(size / 4 * share), completion_tokens: 20 } }), eventFrame('[DONE]')))
        size += reply.length
        await thread.follow(words)
        await thread.idle()
        await world.settle()
        const sent = s.sent()
        await select(s, id)
        record(`${counted}-${turn}`, { shortened: sent.length > 1, sent, text: await s.text(id) })
      }
      s.provider.clear()
    }
    await s.finish()
  },
}]
