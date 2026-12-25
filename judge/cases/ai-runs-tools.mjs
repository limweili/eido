import { scene } from '../lib/ai-runs.mjs'
import { claude, codex, localAis } from '../lib/ai-runs-local.mjs'
import { openPicker, pickModel } from '../lib/ai-runs-settings.mjs'

const area = 'ai-runs'
const many = Array.from({ length: 130 }, (_, index) => ({ value: `model-${index + 1}`, displayName: `Model ${index + 1}` }))
const claudeModels = (models) => ({ out: { type: 'control_response', response: { response: { models, commands: [] } } } })

export default [{
  id: 'ai-local-model-list-edges', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await s.show(c.ask)
    await s.card(c.ask).getByRole('button', { name: 'Choose AI' }).press('Enter')
    const dialog = s.page.getByRole('dialog', { name: 'Choose an AI' })
    await dialog.getByRole('button', { name: 'Use Claude Code' }).click()
    await dialog.waitFor({ state: 'detached' })
    const direct = (provider) => s.page.evaluate((name) => window.eidoCliSetup.models(name), provider)
    const ask = async (name, provider, answers) => {
      local.answers(answers)
      record(name, await direct(provider))
    }
    await ask('hidden-and-shown', 'codex', { codex: { status: { out: 'Logged in\n' }, models: { data: [{ id: 'gpt-hidden', displayName: 'Hidden', hidden: true }, { id: 'gpt-shown', displayName: 'Shown', hidden: false }, { id: 'gpt-fast', displayName: 'GPT Fast' }, { id: 'gpt-fast', displayName: 'Same id again' }] } } })
    await ask('strange-entries', 'claude-code', { claude: { status: { out: { loggedIn: true } }, models: claudeModels([{ value: 'two words', displayName: 'Bad id' }, { value: '--flag', displayName: 'Looks like a flag' }, { value: 'x'.repeat(129), displayName: 'Too long' }, { value: 7, displayName: 'A number' }, null, { value: 'no-name' }, { value: 'long-name', displayName: 'n'.repeat(120) }, { value: 'odd-name', displayName: 'Tab\there \u0007 \u202Ebell' }, { value: 'good', displayName: 'Good' }]) } })
    await ask('too-many', 'claude-code', { claude: { status: { out: { loggedIn: true } }, models: claudeModels(many) } })
    await ask('too-large', 'claude-code', { claude: { status: { out: { loggedIn: true } }, models: claudeModels([{ value: 'good', displayName: 'y'.repeat(1_100_000) }]) } })
    await ask('failed-with-a-list', 'antigravity', { agy: { status: {}, version: { out: '1.6.1\n' }, models: { out: 'gemini-pro\tGemini Pro\n', code: 1 } } })
    await ask('not-a-list', 'antigravity', { agy: { status: {}, version: { out: '1.6.1\n' }, models: { out: 'Please sign in first\na\tb\tc\n gemini-pro \tGemini Pro\n' } } })
    local.answers({ claude: { status: { out: { loggedIn: true } }, models: claudeModels(many) }, codex: { status: { out: 'Logged in\n' }, models: { data: [{ id: 'gpt-shown', displayName: 'Shown' }, { id: 'gpt-hidden', displayName: 'Hidden', hidden: true }] } } })
    await world.close()
    await s.open()
    const tabs = await openPicker(s, c.ask)
    const options = s.page.getByRole('listbox', { name: 'Model' })
    await tabs.getByRole('radio', { name: 'Claude Code' }).click()
    await options.getByText('Model 100', { exact: true }).waitFor({ state: 'attached' })
    record('list-in-the-app', await s.linesOf(options))
    await tabs.getByRole('radio', { name: 'Codex' }).click()
    await options.getByText('Shown', { exact: true }).waitFor({ state: 'attached' })
    record('codex-in-the-app', await s.linesOf(options))
    await s.page.keyboard.press('Escape')
    await tabs.waitFor({ state: 'detached' })
    await pickModel(s, c.ask, 'Claude Code', 'Model 100')
    local.turn('claude', ...claude.says('From the last one.'))
    await s.ask(c.ask, 'Which one are you?')
    await local.count(1)
    await s.idle(c.ask)
    record('last-listed-model', { seen: await s.seen(c.ask), runs: local.runs() })
    await pickModel(s, c.ask, 'Codex', 'Shown')
    local.turn('codex', ...codex.says('From the shown one.'))
    await s.ask(c.ask, 'And you?')
    await local.count(2)
    await s.idle(c.ask)
    record('shown-codex-model', { seen: await s.seen(c.ask), runs: local.runs(1) })
    record('left-behind', await local.leftovers())
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-setup-orders', area,
  async run(world, record) {
    const signedOut = { status: { out: { loggedIn: false }, code: 1 }, login: { hang: true } }
    const local = localAis(world, { install: ['claude'], answers: { claude: signedOut } })
    const s = await scene(world)
    await s.open()
    const call = (provider, action) => s.page.evaluate(([name, what]) => window.eidoCliSetup.request(name, what), [provider, action])
    record('install-when-installed', { result: await call('claude-code', 'install'), questions: world.desktop().filter(({ call: name }) => name === 'showMessageBox').length })
    const first = call('claude-code', 'login')
    await local.started('login')
    const second = call('claude-code', 'login')
    record('another-action-meanwhile', await call('claude-code', 'install'))
    record('sign-ins-started', local.signIns())
    await s.page.evaluate(() => window.eidoCliSetup.request('claude-code', 'cancel'))
    record('both-sign-ins-end', await Promise.all([first, second]))
    local.end('login')
    local.answers({ claude: { status: { out: { loggedIn: true } } } })
    record('sign-in-when-signed-in', { result: await call('claude-code', 'login'), signIns: local.signIns() })
    record('sign-in-when-missing', await call('codex', 'login'))
    record('unknown-requests', await s.page.evaluate(async () => {
      const answers = []
      for (const [provider, action] of [['someone-else', 'status'], ['codex', 'remove']]) answers.push(await window.eidoCliSetup.request(provider, action).then((value) => value, (error) => error.message))
      return answers
    }))
    record('left-behind', await local.leftovers())
    await s.finish()
  },
}]
