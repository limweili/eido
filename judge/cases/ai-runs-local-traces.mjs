import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { png, scene, until } from '../lib/ai-runs.mjs'
import { agy, chooseAi, claude, codex, localAis, sent } from '../lib/ai-runs-local.mjs'
import { boards, goTo, openBoards } from '../lib/ai-runs-waits.mjs'

const area = 'ai-runs'
const DAY = 86_400_000
const COMMANDS = [
  'curl -H "Authorization: Bearer judgefake123456" https://example.com/a',
  'set API_KEY=judgefakevalue && run',
  'deploy --token judgefaketoken --region north',
  'git clone https://person:judgefakepass@example.com/repo.git',
  'echo sk-judgefake12345678 ghp_judgefake12345678',
  'connect password: "judge fake words" now',
  'first line\nsecond line with judgefakehidden',
  `echo ${'long '.repeat(140)}`,
]
const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean)
const boardFiles = (world) => {
  const home = path.join(world.root, 'ai-files')
  return existsSync(home) ? readdirSync(home).map((name) => readdirSync(path.join(home, name)).sort()).sort() : []
}
const trail = async (s, id) => {
  const button = s.card(id).getByRole('button', { name: /^Worked for/ }).last()
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click()
  await button.and(s.page.locator('[aria-expanded="true"]')).waitFor()
  return s.text(id)
}

export default [{
  id: 'ai-local-secrets-in-the-trail', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ claude: { at: [0, 0], kind: 'askAi' }, codex: { at: [420, 0], kind: 'askAi' }, agy: { at: [840, 0], kind: 'askAi' } })
    await chooseAi(s, c.claude, 'Claude Code')
    local.turn('claude', claude.replay(), claude.start, claude.text('My key is sk-judgefake12345678 and I go on. '),
      ...COMMANDS.map((command, index) => claude.tool('Bash', { command }, `tool-${index}`)),
      claude.tool('WebFetch', { url: 'https://example.com/page/?key=judgefakequery' }, 'page'), claude.tool('WebSearch', { query: 'token=judgefakesearch harbour' }, 'search'),
      claude.start, claude.text('Done.'), { gate: 'claude' }, claude.done('Done.'))
    await s.ask(c.claude, 'Work with keys')
    await local.reached('claude')
    await world.settle()
    record('claude-working', (await s.text(c.claude)).filter((line) => !/^\d+ ?s$/.test(line)))
    local.release('claude')
    await s.idle(c.claude)
    record('claude', await trail(s, c.claude))
    await chooseAi(s, c.codex, 'Codex')
    local.turn('codex', codex.begin('c1', 'commentary'), codex.text('I use Bearer judgefake123456 here', 'c1'),
      ...COMMANDS.map((command, index) => codex.item('item/started', { item: { type: 'commandExecution', id: `e${index}`, command: 'wrapped', commandActions: [{ type: 'unknown', command }] } })),
      ...codex.says('Codex is done.'))
    await sent(s, local, c.codex, 'Work with keys')
    record('codex', await trail(s, c.codex))
    await chooseAi(s, c.agy, 'Antigravity')
    local.turn('agy', agy.text('Using password=judgefakewords first', 'm0'),
      ...COMMANDS.map((command, index) => agy.update({ sessionUpdate: 'tool_call', toolCallId: `t${index}`, kind: 'execute', title: 'Run', rawInput: { command } })),
      ...agy.says('Antigravity is done.'))
    await sent(s, local, c.agy, 'Work with keys')
    record('agy', await trail(s, c.agy))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-local-session-folders', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { note, ask } = await s.cards({ note: { at: [0, 0], body: 'Boats leave at six.' }, ask: { at: [420, 0], kind: 'askAi' } })
    await s.wire([note, ask])
    await chooseAi(s, ask, 'Claude Code')
    const turn = async (name, ...steps) => {
      local.turn('claude', ...steps)
      await sent(s, local, ask, name)
      record(name, { folders: await local.sessionFolders(), text: (await s.text(ask)).slice(-6), dialogs: (await s.seen(ask)).dialogs })
      await s.dismiss()
    }
    await turn('first', ...claude.says('Six.'))
    await turn('same session', ...claude.says('Still six.'))
    await s.edit([['card.update-content', { cardId: note, body: 'Boats leave at noon.' }]])
    await world.settle()
    await turn('new context', ...claude.says('Noon.'))
    await turn('failed', claude.start, claude.text('Half'), { exit: 1 })
    local.turn('claude', claude.replay(), claude.start, claude.text('Stop this.'), { gate: 'stop' }, { hang: true })
    await s.ask(ask, 'Stop me')
    await local.reached('stop')
    await s.stop(ask)
    await s.idle(ask)
    record('stopped', await local.sessionFolders())
    await turn('after the stop', ...claude.says('Going on.'))
    await world.close()
    const home = path.join(world.root, 'ai-sessions')
    const now = Date.UTC(2026, 0, 5, 9)
    for (const [name, age] of [['old', 31], ['nearly-old', 29], ['new', 1]]) {
      const folder = path.join(home, `session-00000000-0000-4000-8000-${{ old: '000000000001', 'nearly-old': '000000000002', new: '000000000003' }[name]}`)
      mkdirSync(folder)
      writeFileSync(path.join(folder, 'words.txt'), 'Left by an earlier version')
      utimesSync(folder, new Date(now - age * DAY), new Date(now - age * DAY))
    }
    mkdirSync(path.join(home, 'not-ours'))
    utimesSync(path.join(home, 'not-ours'), new Date(now - 90 * DAY), new Date(now - 90 * DAY))
    await s.open()
    await s.show(ask)
    local.turn('claude', ...claude.says('After the restart.'))
    await sent(s, local, ask, 'Once more')
    record('old folders', readdirSync(home).filter((name) => /^(session-0{8}-|not-ours)/.test(name)).sort())
    record('answered', await s.text(ask))
    await s.finish()
  },
}, {
  id: 'ai-local-board-deleted', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Claude Code')
    local.turn('claude', claude.replay(), claude.start, { file: ['kept.md', 'Words'] }, claude.tool('Write', { file_path: 'kept.md' }), claude.start, claude.text('Saved [kept.md](kept.md).'), claude.done('Saved [kept.md](kept.md).'))
    await sent(s, local, ask, 'Make a file')
    record('one-board', boardFiles(world))
    await world.settle()
    await openBoards(s)
    await boards(s).getByRole('button', { name: 'Board actions "Main Idea"' }).first().click()
    await s.page.getByRole('menuitem', { name: 'Duplicate' }).click()
    await until(() => Object.keys(s.saved().idea).length === 2, 'the copy to be saved')
    await world.settle()
    record('copied', boardFiles(world))
    if (await boards(s).isVisible()) await s.page.keyboard.press('Escape')
    await boards(s).waitFor({ state: 'hidden' })
    local.turn('claude', claude.replay(), claude.start, { file: ['late.md', 'Late words'] }, claude.text('Working.'), { child: true }, { hang: true })
    await goTo(s, 'Main Idea')
    await s.ask(ask, 'Work while I delete')
    await local.started('2-claude')
    await world.settle()
    record('working', { files: boardFiles(world), alive: local.alive('2-claude') })
    await openBoards(s)
    await boards(s).getByRole('button', { name: 'Board actions "Main Idea"' }).first().click()
    await s.page.getByRole('menuitem', { name: 'Delete' }).click()
    const question = s.page.getByRole('dialog', { name: /^Delete "/ })
    record('question', lines(await question.innerText()))
    await question.getByRole('button', { name: 'Delete', exact: true }).click()
    await until(() => Object.keys(s.saved().idea).length === 1, 'the Board to be deleted')
    await until(() => local.alive('2-claude').every((alive) => !alive), 'the local AI to end', 12_000).catch(() => undefined)
    await until(() => !boardFiles(world).length, 'the files to go', 5_000).catch(() => undefined)
    await world.settle()
    record('deleted', { files: boardFiles(world), alive: local.alive('2-claude') })
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-local-folder-change-while-working', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    for (const name of ['work', 'extra', 'third']) mkdirSync(world.at('files', name))
    const pick = (name) => world.answerDialog({ canceled: false, filePaths: [world.at('files', name)] })
    const header = s.page.locator('header')
    const panel = s.page.getByRole('dialog', { name: 'Board folders' })
    const access = () => JSON.parse(readFileSync(path.join(world.root, 'cli-workspaces', 'boards.json'), 'utf8')).boards.map(({ folders }) => folders.map(({ name }) => name))
    pick('work')
    await s.page.getByRole('button', { name: 'Add folder' }).click()
    await until(async () => /work/.test(await header.innerText()), 'the folder')
    await chooseAi(s, ask, 'Claude Code')
    local.turn('claude', claude.replay(), claude.start, claude.text('Working. '), { gate: 'work' }, claude.text('Done.'), claude.done('Working. Done.'))
    await s.ask(ask, 'Work in the folder')
    await local.reached('work')
    await header.getByRole('button', { name: 'Board folders' }).click()
    await panel.waitFor()
    const usable = async () => ({ add: await panel.getByRole('button', { name: 'Add folder' }).isEnabled(), remove: await panel.getByRole('button', { name: 'Remove work' }).isEnabled() })
    record('while-working', { panel: lines(await panel.innerText()), usable: await usable() })
    pick('extra')
    record('forced-while-working', { answers: await s.page.evaluate(async (idea) => {
      const folders = window.eidoWorkspaces
      const { id } = (await folders.boardFolders(idea)).folders[0]
      const told = (work) => work.then((left) => left.folders.map(({ name }) => name), (error) => error.message)
      return [await told(folders.addBoardFolder(idea)), await told(folders.removeBoardFolder(idea, id))]
    }, s.ideaId), access: access() })
    await s.dismiss()
    local.release('work')
    await s.idle(ask)
    record('answered', { seen: await s.seen(ask), runs: local.runs() })
    await header.getByRole('button', { name: 'Board folders' }).click()
    pick('third')
    await panel.getByRole('button', { name: 'Add folder' }).click()
    await panel.getByText('third').waitFor()
    record('add-afterwards', { panel: lines(await panel.innerText()), access: access() })
    await s.dismiss()
    local.turn('claude', ...claude.says('Two folders.'))
    await sent(s, local, ask, 'Which folders?')
    record('two-folders', local.runs(1))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-local-runs-without-a-chat', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await world.open({ args: s.provider.args }).then(() => world.close())
    await s.open()
    const settings = await s.openSettings('Ask AI')
    await settings.getByRole('button', { name: 'Set default', exact: true }).first().press('Enter')
    await world.settle()
    record('default-ai', await s.linesOf(settings))
    await s.closeSettings()
    const c = await s.cards({
      ask: { at: [900, 0], kind: 'askAi', body: 'What is in the Group?' }, group: { at: [0, 0], kind: 'group', groupTitle: 'Pictures' }, picture: { at: [40, 80], body: 'A blue dot' },
      ada: { at: [0, 900], kind: 'askAi', body: 'You are the harbour master.' }, ben: { at: [0, 1300], kind: 'askAi', body: 'You run the fleet.' },
      talk: { at: [420, 900], kind: 'conversation', topic: 'When should boats leave?', conversationStyle: 'debate', conversationTurns: 1 },
    })
    await s.pasteFile(c.picture, 'dot.png', 'image/png', png(20, 90, 200))
    await s.wire([c.group, c.ask, { groupMode: 'compress' }], [c.ada, c.talk], [c.ben, c.talk])
    const refused = await s.eido('run', c.ask, '--idea', s.ideaId, '--agent-client', 'judge', '--agent-session', 'session-one')
    record('an-agent-may-not-start-it', { refused, runs: local.runs().length })
    local.turn('claude', ...claude.says('Summary: a blue dot.'))
    local.turn('claude', ...claude.says('One blue dot.'))
    await s.ask(c.ask, 'What is in the Group?')
    await local.count(2)
    await s.idle(c.ask)
    record('group-summary', { seen: await s.seen(c.ask), runs: local.runs(), left: await local.leftovers(), folders: await local.sessionFolders() })
    for (const text of ['Harbour Master', 'Fleet Captain']) local.turn('claude', ...claude.says(text))
    local.turn('claude', { gate: 'first-turn' }, ...claude.says('Ada speaks.'))
    local.turn('claude', ...claude.says('Ben speaks.'))
    await s.show(c.talk)
    await s.card(c.talk).getByRole('button', { name: 'Start', exact: true }).click()
    await local.reached('first-turn')
    await until(() => Object.values(s.saved().card).some(({ payload }) => payload.kind === 'result' && payload.size), 'the size of the new Result')
    local.release('first-turn')
    await s.delegated(1)
    record('conversation', { runs: local.runs(2), left: await local.leftovers(), folders: await local.sessionFolders(), text: await s.text(c.talk) })
    await s.finish()
    record('saved', s.saved())
  },
}]
