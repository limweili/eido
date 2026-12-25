import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { png, scene, until } from '../lib/ai-runs.mjs'
import { agy, chooseAi, claude, codex, localAis, sent, setupReady } from '../lib/ai-runs-local.mjs'
import { addFolder, attachFiles, pressStop, quietSettings, setupRow, skillList, steadyIds, trail, typeSlowly } from '../lib/ai-gaps.mjs'

const area = 'ai-runs'
const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text) }
const windows = (text) => text.replaceAll('\n', '\r\n')
const windowsTool = (name) => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name)

export default [{
  id: 'ai-local-signed-out-words', area,
  async run(world, record) {
    const signedOut = { status: { err: 'Not logged in\n', code: 1 }, login: { code: 0 } }
    const local = localAis(world, { answers: { codex: signedOut, agy: { status: { err: 'Please sign in first\n', code: 1 }, version: { out: '1.6.1\n' }, models: { out: '' } }, claude: { status: { out: 'loggedIn: false', code: 1 } } } })
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    const dialog = await s.openSettings('Ask AI')
    record('first', await quietSettings(s, dialog))
    const words = {
      'on-the-other-stream-with-windows-lines': { codex: { status: { err: 'WARNING: old file\r\nNot logged in\r\n', code: 1 } }, agy: { status: { err: 'flag provided but not defined: -status\n', code: 1 } }, claude: { status: { out: { loggedIn: true }, code: 1 } } },
      'on-both-streams': { codex: { status: { out: 'Checking\n', err: 'not logged in', code: 1 } }, agy: { status: { out: 'Unknown command\n', code: 1 } }, claude: { status: { out: { loggedIn: 'yes' } } } },
      'other-words': { codex: { status: { err: 'You are not logged in here\n', code: 1 } }, agy: { status: { out: 'strange', code: 2 } }, claude: { status: { out: { loggedIn: false }, code: 0 } } },
      'other-code': { codex: { status: { err: 'Not logged in\n', code: 2 } }, agy: { status: { out: 'Signed in as someone', code: 0 } }, claude: { status: { out: [], code: 0 } } },
      'too-many-words': { codex: { status: { err: `Not logged in\n${'x'.repeat(40_000)}\n`, code: 1 } }, agy: { status: { out: 'y'.repeat(40_000), code: 1 } }, claude: { status: { out: { loggedIn: true, words: 'z'.repeat(40_000) } } } },
      'all-well': { codex: { status: { err: 'Logged in with a plan\n' } }, agy: { status: { err: 'fine\n' } }, claude: { status: { out: { loggedIn: true }, err: 'a warning\n' } } },
    }
    for (const [name, answers] of Object.entries(words)) {
      local.answers(answers)
      await dialog.getByRole('button', { name: 'Check again', exact: true }).click()
      record(name, await quietSettings(s, dialog))
    }
    await s.closeSettings()
    await chooseAi(s, ask, 'Codex')
    local.answers({ codex: signedOut })
    await world.close()
    await s.open()
    await s.ask(ask, 'Send me to setup')
    await world.settle()
    record('card-run', { seen: await s.seen(ask), runs: local.runs().length })
    await setupReady(s).catch(() => undefined)
    record('card-setup', await s.seen(ask))
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-install', area,
  async run(world, record) {
    const local = localAis(world, { install: ['claude'], answers: { codex: { status: { err: 'Not logged in\n', code: 1 }, login: { code: 0 }, models: { data: [] } } } })
    const s = await scene(world)
    await s.open()
    const winget = path.join(world.environment.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'winget.exe')
    if (!winget.startsWith(world.home) || existsSync(winget)) throw new Error('The installer is not isolated')
    mkdirSync(path.dirname(winget), { recursive: true })
    const dialog = await s.openSettings('Ask AI')
    record('first', await quietSettings(s, dialog))
    const questions = () => world.desktop().filter(({ call }) => call === 'showMessageBox')
    const install = async (name, tool, answer = 1) => {
      if (tool) copyFileSync(windowsTool(tool), winget)
      world.answerDialog({ response: answer, checkboxChecked: false })
      const asked = questions().length
      const retry = setupRow(dialog, 'Codex').getByRole('button', { name: 'Retry', exact: true })
      if (await retry.count()) { await retry.click(); await quietSettings(s, dialog) }
      await setupRow(dialog, 'Codex').getByRole('button', { name: 'Install', exact: true }).click()
      await until(() => questions().length > asked, 'the install question')
      record(name, { rows: await quietSettings(s, dialog), question: questions().at(-1), temporary: await local.leftovers() })
    }
    await install('no-installer-on-this-computer')
    await install('installer-fails', 'whoami.exe')
    await install('installed-but-not-found', 'attrib.exe')
    local.install('codex')
    await dialog.getByRole('button', { name: 'Check again', exact: true }).click()
    record('found-afterwards', await quietSettings(s, dialog))
    const row = setupRow(dialog, 'Codex')
    await row.getByRole('button', { name: 'Sign in', exact: true }).click()
    await world.settle()
    record('signed-in-but-still-out', await quietSettings(s, dialog))
    local.answers({ codex: { status: { err: 'Logged in\n' }, models: { data: [] } } })
    await row.getByRole('button', { name: /^(Sign in|Retry)$/ }).first().click()
    record('signed-in', await quietSettings(s, dialog))
    await s.closeSettings()
    await s.finish()
  },
}, {
  id: 'ai-local-skill-endings', area,
  async run(world, record) {
    localAis(world)
    const home = (...parts) => world.at('user', ...parts)
    const work = (...parts) => world.at('files', 'work', ...parts)
    const file = (place, name, text) => write(path.join(place, name, 'SKILL.md'), text)
    for (const [folder, mark] of [[home('.claude', 'skills'), 'c'], [home('.agents', 'skills'), 'a'], [work('.claude', 'skills'), 'cw'], [work('.agents', 'skills'), 'aw']]) {
      file(folder, `${mark}-windows`, windows(`---\nname: ${mark}-windows\ndescription: Saved on Windows\n---\nDo it.\n`))
      file(folder, `${mark}-unix`, `---\nname: ${mark}-unix\ndescription: Saved on Linux\n---\nDo it.\n`)
    }
    const skills = home('.claude', 'skills')
    file(skills, 'windows-folded', windows('---\nname: windows-folded\ndescription: >\n  Two lines\n\n  and a third\nlicense: free\n---\nBody'))
    file(skills, 'windows-quoted', windows('---\nname: "windows-quoted"\ndescription: \'It\'\'s here\'\n---'))
    file(skills, 'mixed', '---\r\nname: mixed\ndescription: Both endings\r\n---\nBody')
    file(skills, 'only-head', '---\nname: only-head\ndescription: Nothing after')
    file(skills, 'mark-first', '\ufeff---\nname: mark-first\ndescription: Starts with a mark\n---\n')
    file(skills, 'letters', windows('---\nname: letters\ndescription: Größe 東京 مرحبا\n---\n'))
    file(skills, 'bad-quotes', '---\nname: bad-quotes\ndescription: "Never closed\\"\n---\n')
    file(skills, 'empty-file', '')
    file(skills, 'empty-words', '---\nname: empty-words\ndescription:\n---\n')
    write(home('.claude', 'commands', 'win-ship.md'), windows('---\ndescription: Ship on Windows\n---\nShip it'))
    write(home('.claude', 'commands', 'plain-ship.md'), windows('Ship it'))
    write(work('.claude', 'commands', 'deep', 'win-test.md'), windows('---\ndescription: Test on Windows\n---\nTest it'))
    write(home('.claude', 'commands', 'bad name.md'), 'Never listed')
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ claude: { at: [0, 0], kind: 'askAi' }, agy: { at: [420, 0], kind: 'askAi' } })
    await chooseAi(s, c.claude, 'Claude Code')
    await chooseAi(s, c.agy, 'Antigravity')
    const list = async (id) => { await typeSlowly(s, id, '/'); const lines = await skillList(s); await s.page.keyboard.press('Escape'); return lines }
    record('claude', await list(c.claude))
    record('antigravity', await list(c.agy))
    await addFolder(world, s, 'work')
    record('claude-with-a-folder', await list(c.claude))
    record('antigravity-with-a-folder', await list(c.agy))
    for (const [name, words] of [['skill', '/c-windows'], ['command', '/win-ship']]) {
      const from = local.runs().length
      await typeSlowly(s, c.claude, words)
      await skillList(s)
      await s.box(c.claude).press('Enter')
      local.turn('claude', ...claude.says(`Did ${words}.`))
      await s.box(c.claude).press('Enter')
      await local.count(from + 1)
      await s.idle(c.claude)
      record(`used-${name}`, { seen: await s.seen(c.claude), runs: local.runs(from) })
      await s.dismiss()
    }
    await typeSlowly(s, c.claude, '/w')
    await skillList(s)
    const options = s.page.getByRole('listbox', { name: 'Installed skills' }).getByRole('option')
    const picked = () => options.evaluateAll((all) => all.filter((one) => one.getAttribute('aria-selected') === 'true').map((one) => one.innerText.split('\n')[0]))
    const moves = { none: await picked() }
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'ArrowDown', 'Home', 'ArrowUp']) { await s.page.keyboard.press(key); moves[`${Object.keys(moves).length}-${key}`] = await picked() }
    record('keys-in-the-list', { moves, words: await s.box(c.claude).inputValue() })
    await s.page.keyboard.press('Tab')
    record('taken-with-tab', { words: await s.box(c.claude).inputValue(), open: await options.count() })
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-many-skills', area,
  async run(world, record) {
    const skill = (folder, name, description, more = '') => write(path.join(folder, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n${more}---\nBody\n`)
    const skills = world.at('user', '.claude', 'skills')
    for (let index = 0; index < 230; index++) skill(skills, `skill-${String(index).padStart(3, '0')}`, `Number ${index}`)
    skill(world.at('user', '.agents', 'skills'), 'short-head', 'Fits', `license: ${'x'.repeat(15_000)}\n`)
    skill(world.at('user', '.agents', 'skills'), 'long-head', 'Does not fit', `license: ${'x'.repeat(17_000)}\n`)
    skill(world.at('user', '.agents', 'skills'), 'long-words', 'word '.repeat(600))
    write(path.join(world.at('user', '.agents', 'skills'), 'long-body', 'SKILL.md'), `---\nname: long-body\ndescription: A long body\n---\n${'Größe '.repeat(20_000)}`)
    const deep = world.at('user', '.claude', 'commands')
    for (let index = 0; index < 1100; index++) mkdirSync(path.join(deep, `folder-${String(index).padStart(4, '0')}`), { recursive: true })
    write(path.join(deep, 'zz-last.md'), 'Last')
    localAis(world)
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ claude: { at: [0, 0], kind: 'askAi' }, agy: { at: [420, 0], kind: 'askAi' } })
    await chooseAi(s, c.claude, 'Claude Code')
    await chooseAi(s, c.agy, 'Antigravity')
    for (const [name, words] of [['claude', '/'], ['claude', '/skill-22'], ['claude', '/zz'], ['agy', '/'], ['agy', '/long']]) {
      await typeSlowly(s, c[name], words)
      await world.settle()
      const list = s.page.getByRole('listbox', { name: 'Installed skills' })
      record(`${name} ${words}`, await list.count() ? await skillList(s).catch(() => []) : 'no list')
    }
    await s.finish()
  },
}, {
  id: 'ai-local-long-work', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Claude Code')
    for (const [name, minutes] of [['under-a-minute', 0.5], ['a-minute', 1], ['minutes', 2.25], ['hours', 125]]) {
      local.turn('claude', claude.replay(), claude.start, claude.tool('Read', { file_path: 'a.txt' }), { gate: name }, claude.start, claude.text(`Done after ${name}.`), claude.done(`Done after ${name}.`))
      await s.ask(ask, `Work for ${name}`)
      await local.reached(name)
      await world.advance(minutes)
      await s.page.waitForTimeout(1200)
      const during = (await s.text(ask)).filter((line) => !/^\d+m? ?\d*s$/.test(line))
      local.release(name)
      await s.idle(ask)
      record(name, { during: during.slice(0, -4), after: (await s.text(ask)).slice(-5).map((line) => line.replace(/\b(\d+)s$/, '<seconds>')) })
    }
    await s.finish()
  },
}, {
  id: 'ai-local-codex-steps', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Codex')
    await addFolder(world, s, 'work')
    const at = (...parts) => world.at('files', 'work', ...parts)
    const turn = async (name, ...steps) => {
      const from = local.runs().length
      local.turn('codex', ...steps)
      await sent(s, local, ask, name)
      record(name, { seen: await s.seen(ask), trail: /^(Every kind|A step that|Messages without)/.test(name) ? await trail(s, ask) : 'not opened', runs: local.runs(from) })
      await s.dismiss()
    }
    const did = (item, id = item.type) => codex.item('item/started', { item: { id, ...item } })
    const command = (id, action) => did({ type: 'commandExecution', command: 'wrapped', commandActions: action }, id)
    await turn('Every kind of step', codex.item('turn/started', { turn: { id: 'turn-1' } }), codex.item('turn/plan/updated', { plan: [] }),
      command('c1', [{ type: 'read', path: at('notes.txt') }]), command('c2', [{ type: 'read', path: 'C:\\elsewhere\\private.txt' }]), command('c3', [{ type: 'listFiles', path: at('sub') }]), command('c4', [{ type: 'search', path: at('src'), query: 'boats' }]), command('c5', [{ type: 'search', query: 'tides' }]),
      command('c6', [{ type: 'read', path: 'a' }, { type: 'read', path: 'b' }]), command('c7', 'not a list'), did({ type: 'fileChange', changes: [{ path: at('one.md') }] }, 'f1'), did({ type: 'fileChange', changes: [{ path: at('one.md') }, { path: at('two.md') }] }, 'f2'), did({ type: 'fileChange' }, 'f3'),
      did({ type: 'imageView', path: at('dot.png') }), did({ type: 'mcpToolCall', server: 'tides', tool: 'read_table' }), did({ type: 'mcpToolCall', tool: 7 }, 'm2'), did({ type: 'dynamicToolCall', tool: 'count' }), did({ type: 'collabAgentToolCall' }), did({ type: 'imageGeneration' }),
      did({ type: 'webSearch', query: 'harbour' }, 'w1'), did({ type: 'webSearch', action: { type: 'search', query: 'fog' } }, 'w2'), did({ type: 'webSearch', action: { type: 'openPage', url: 'https://example.com/page/?key=hidden' } }, 'w3'), did({ type: 'webSearch', results: [{ url: 'https://example.com/other' }] }, 'w4'), did({ type: 'webSearch' }, 'w5'),
      did({ type: 'contextCompaction' }), codex.item('thread/compacted', {}), did({ type: 'reasoning' }), did({ type: 'something-new' }), { send: { method: 'item/started', params: { threadId: 'another-thread', turnId: 'turn-1', item: { type: 'imageGeneration', id: 'x' } } } }, ...codex.says('All steps are shown.'))
    const asks = [['applyPatchApproval', {}], ['execCommandApproval', {}], ['item/permissions/requestApproval', {}], ['item/tool/requestUserInput', {}], ['mcpServer/elicitation/request', {}], ['item/tool/call', {}], ['account/something', {}]]
    await turn('Every kind of question', ...asks.flatMap(([method, params], index) => [{ send: { id: 800 + index, method, params } }, { next: true }]), { send: { id: 'words', method: 'applyPatchApproval', params: {} } }, { next: true }, ...codex.says('No question was allowed.'))
    const plain = (id, text) => codex.item('item/started', { item: { type: 'agentMessage', id, text } })
    const finished = (id, text, phase) => codex.item('item/completed', { item: { type: 'agentMessage', id, text, ...(phase === undefined ? {} : { phase }) } })
    await turn('Messages without a kind', plain('p1', ''), codex.text('First I look.', 'p1'), finished('p1', 'First I look.', null), plain('p2', ''), codex.text('Then I an', 'p2'), codex.text('swer.', 'p2'), finished('p2', 'Then I answer.', null), codex.done())
    await turn('A kind that comes late', plain('p1', ''), codex.text('Looking around.', 'p1'), finished('p1', 'Looking around.', 'commentary'), plain('p2', ''), codex.text('The ', 'p2'), finished('p2', 'The answer.', 'final_answer'), codex.done())
    await turn('Only at the end', codex.item('turn/completed', { turn: { id: 'turn-1', status: 'completed', items: [{ type: 'agentMessage', id: 'l1', text: 'I looked.', phase: 'commentary' }, { type: 'reasoning', id: 'l2' }, { type: 'agentMessage', id: 'l3', text: 'Said at the end.', phase: 'final_answer' }] } }))
    await turn('Two answers', codex.begin('a1'), codex.text('One part.', 'a1'), finished('a1', 'One part.', 'final_answer'), codex.begin('a2'), codex.text('Another part.', 'a2'), finished('a2', 'Another part.', 'final_answer'), codex.done())
    await turn('Letters in many languages', codex.begin(), ...[...'Größe 東京 مرحبا 👩‍👩‍👧 é'].map((letter) => codex.text(letter)), codex.done())
    for (const [name, ...steps] of [
      ['A kind that changes', codex.begin('k1', 'commentary'), codex.text('x', 'k1'), finished('k1', 'x', 'final_answer'), codex.done()],
      ['Words that change', codex.begin('k1'), codex.text('One thing', 'k1'), finished('k1', 'Another thing', 'final_answer'), codex.done()],
      ['An unknown kind', codex.begin('k1', 'poem'), codex.done()],
      ['Words for nothing', codex.text('x', 'never-started'), codex.done()], ['Words that are not words', codex.begin(), codex.item('item/agentMessage/delta', { itemId: 'i1', delta: 5 }), codex.done()],
      ['No answer', codex.done()], ['Not an object', { raw: '[]\n' }, codex.done()], ['Another turn ends', codex.item('turn/completed', { turn: { id: 'turn-2', status: 'completed' } }), ...codex.says('This one counts.')],
    ]) await turn(name, ...steps)
    await turn('Many messages', ...Array.from({ length: 260 }, (_, index) => [codex.begin(`n${index}`, 'commentary'), codex.text(`Note ${index}.`, `n${index}`)]).flat(), ...codex.says('Too many.'))
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-codex-refusals', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Codex')
    const reply = (id, value) => ({ send: { id, ...value } })
    const refuse = async (name, ...before) => {
      local.refuseTurn('codex', ...before)
      const from = local.runs().length
      await sent(s, local, ask, name)
      record(name, { seen: await s.seen(ask), runs: local.runs(from), folders: await local.sessionFolders() })
      await s.dismiss()
    }
    await refuse('The chat is refused', { next: true }, reply('{{id2}}', { error: { code: -1, message: 'No' } }))
    await refuse('The chat has no id', { next: true }, reply('{{id2}}', { result: { thread: { id: '' } } }))
    await refuse('The chat id is not words', { next: true }, reply('{{id2}}', { result: { thread: { id: 7 } } }))
    await refuse('The reply is empty', { next: true }, reply('{{id2}}', { result: null }))
    await refuse('The turn has no id', { next: true }, reply('{{id2}}', { result: { thread: { id: 't1' } } }), { next: true }, reply('{{id2}}', { result: { turn: {} } }))
    await refuse('The turn starts before its reply', { next: true }, reply('{{id2}}', { result: { thread: { id: 't1' } } }), { next: true }, { send: { method: 'turn/started', params: { threadId: 't1', turn: { id: 'early' } } } }, reply('{{id2}}', { result: { turn: { id: 'early' } } }),
      { send: { method: 'item/started', params: { threadId: 't1', turnId: 'early', item: { type: 'agentMessage', id: 'i1', text: '', phase: 'final_answer' } } } }, { send: { method: 'item/agentMessage/delta', params: { threadId: 't1', turnId: 'early', itemId: 'i1', delta: 'Early.' } } }, { send: { method: 'turn/completed', params: { threadId: 't1', turn: { id: 'early', status: 'completed' } } } })
    local.turn('codex', ...codex.says('Fine.'))
    await sent(s, local, ask, 'Fine now?')
    record('fine', await s.seen(ask))
    await refuse('Another chat comes back', { next: true }, reply('{{id2}}', { result: { thread: { id: 'someone-else' } } }))
    record('left-behind', await local.leftovers())
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-claude-steps', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Claude Code')
    await addFolder(world, s, 'work')
    const at = (...parts) => world.at('files', 'work', ...parts)
    const turn = async (name, ...steps) => {
      const from = local.runs().length
      local.turn('claude', ...steps)
      await sent(s, local, ask, name)
      record(name, { seen: await s.seen(ask), trail: /^(Every kind|A step that|Messages without)/.test(name) ? await trail(s, ask) : 'not opened', runs: local.runs(from) })
      await s.dismiss()
    }
    const event = (value) => ({ send: value })
    const block = (content_block) => event({ type: 'stream_event', event: { type: 'content_block_start', content_block } })
    const tools = [['Read', { file_path: at('notes.txt') }], ['Read', { file_path: 'C:\\elsewhere\\private.txt' }], ['Read', { file_path: 'sub/inner.txt' }], ['Edit', { file_path: at('one.md') }], ['MultiEdit', { file_path: at('two.md') }], ['Write', { file_path: at('sub', 'new.md') }], ['Write', {}], ['Grep', { pattern: 'boats' }], ['Glob', { pattern: '**/*.md' }], ['WebFetch', { url: 'not a page' }], ['WebFetch', { url: 'ftp://example.com/x' }],
      ['Task', { description: 'Look for tides' }], ['Skill', { skill: 'tidy' }], ['Bash', { command: 'dir\nsecond line' }], ['Bash', { command: 5 }], ['mcp__tides__read_table', {}], ['TodoWrite', { todos: [] }], [undefined, {}], ['Compact', {}], ['Read', { file_path: 'C:/elsewhere/\u0007bad' }], ['Read', { file_path: '../outside.txt' }], ['Read', { file_path: '.' }], ['NotebookEdit', 'words']]
    await turn('Every kind of step', claude.replay(), claude.start, ...tools.map(([name, input], index) => claude.tool(name, input, `t${index}`)),
      block({ type: 'tool_use', id: 'b1', name: 'Bash', input: {} }), claude.tool('Bash', { command: 'dir /b' }, 'b1'), block({ type: 'tool_use', id: 'b2', name: 'ToolSearch', input: {} }), block({ type: 'text', text: '' }), block({ type: 'tool_use', name: 'Read', input: {} }),
      event({ type: 'tool_progress', tool_name: 'Bash', tool_use_id: 'b1' }), event({ type: 'tool_progress', tool_name: 'ToolSearch' }), event({ type: 'tool_progress', tool_name: 'Grep' }), event({ type: 'system', subtype: 'compact_boundary' }), event({ type: 'system', subtype: 'init' }),
      event({ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }, { type: 'tool_use', id: 'l1', name: 'Read', input: { file_path: at('late.txt') } }] } }), event({ type: 'assistant', message: { content: 'words' } }), event({ type: 'assistant' }), claude.tool('ToolSearch', {}, 'q1'),
      event({ type: 'assistant', parent_tool_use_id: 'b1', message: { content: [{ type: 'tool_use', id: 'inner', name: 'Read', input: { file_path: at('hidden.txt') } }] } }), event({ type: 'stream_event', parent_tool_use_id: 'b1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Never shown' } } }),
      { raw: '\n   \n' }, { raw: '7\n' }, claude.start, event({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 9 } } }), event({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hm' } } }), claude.text('All steps are shown.'), claude.done('All steps are shown.'))
    await turn('Many steps', claude.replay(), claude.start, ...Array.from({ length: 300 }, (_, index) => claude.tool('Read', { file_path: at(`file-${index}.txt`) }, `m${index}`)), claude.start, claude.text('Three hundred.'), claude.done('Three hundred.'))
    await turn('A step that is told again', claude.replay(), claude.start, claude.tool('Read', { file_path: at('a.txt') }, 'same'), claude.tool('Read', { file_path: at('b.txt') }, 'same'), claude.tool('Read', { file_path: at('b.txt') }, 'same'), claude.tool('Read', {}, 'same'), claude.start, claude.text('Told.'), claude.done('Told.'))
    await turn('Letters in many languages', claude.replay(), claude.start, ...['Gr', 'ö', 'ß', 'e 東', '京 مر', 'حبا 👩‍👩', '‍👧'].map(claude.text), claude.done('Größe 東京 مرحبا 👩‍👩‍👧'))
    await turn('Words in half letters', { split: `${JSON.stringify(claude.replay().send)}\n${JSON.stringify(claude.start.send)}\n${JSON.stringify(claude.text('Größe 東京 👩‍👩‍👧').send)}\r\n${JSON.stringify(claude.done('Größe 東京 👩‍👩‍👧').send)}` }, { exit: 0 })
    await turn('No chat id at the end', claude.replay(), claude.start, claude.text('No id.'), { send: { type: 'result', subtype: 'success', is_error: false, result: 'No id.' } })
    await turn('The answer only at the end', claude.replay(), claude.done('Only at the end.'))
    await turn('Another ending', claude.replay(), claude.start, claude.text('Half'), claude.done('Half', { subtype: 'error_max_turns' }))
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-antigravity-steps', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask, old } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' }, old: { at: [420, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Antigravity')
    await addFolder(world, s, 'work')
    const at = (...parts) => world.at('files', 'work', ...parts)
    const turn = async (name, id, ...steps) => {
      const from = local.runs().length
      local.turn('agy', ...steps)
      await sent(s, local, id, name)
      record(name, { seen: await s.seen(id), trail: /^(Every kind|Words after|An older version (with steps|in two))/.test(name) ? await trail(s, id) : 'not opened', runs: local.runs(from) })
      await s.dismiss()
    }
    const tool = (id, kind, title, rawInput) => agy.update({ sessionUpdate: 'tool_call', toolCallId: id, kind, title, rawInput })
    await turn('Every kind of step', ask, tool('t1', 'read', 'Read notes', { path: at('notes.txt') }), tool('t2', 'edit', 'Edit one', { TargetFile: at('one.md') }), tool('t3', 'search', 'Look for boats', { query: 'boats' }), tool('t4', 'search', 'Look for tides'), tool('t5', 'fetch', 'Open a page'), tool('t6', 'think'), tool(undefined, 'other', 'No id'), tool('t8', 'execute', 'Run'), tool('t9', 'read', 'C:\\elsewhere\\x.txt', { path: 'C:\\elsewhere\\x.txt' }),
      agy.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }), agy.update({ sessionUpdate: 'plan', entries: [] }), agy.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'x' } }), agy.update({ sessionUpdate: 'agent_message_chunk', messageId: 'm0', content: { type: 'text', text: '' } }),
      { send: { jsonrpc: '2.0', id: 'q1', method: 'fs/read_text_file', params: {} } }, { send: { jsonrpc: '2.0', id: 78, method: 'terminal/create', params: {} } }, { send: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'someone-else', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Never shown' } } } } }, ...agy.says('All steps are shown.'))
    await turn('Words after the count', ask, agy.text('First '), agy.update({ sessionUpdate: 'usage_update', used: 5 }), agy.text('words.', 'm1'), agy.done())
    await turn('The count comes last', ask, agy.text('Kept '), agy.text('words.'), agy.update({ sessionUpdate: 'usage_update', used: 5 }), agy.done())
    await turn('No message names', ask, agy.text('One ', undefined), agy.text('two.', undefined), agy.done())
    await turn('Another ending', ask, agy.text('Half'), agy.done('max_tokens'))
    await turn('An error reply', ask, agy.text('Half'), { send: { jsonrpc: '2.0', id: '{{id}}', error: { code: 1, message: 'No' } } })
    await turn('No words', ask, agy.done())
    await turn('An older reply shape', ask, { send: { id: 1, result: {} } })
    const steer = async (name, first, after, ...second) => {
      const from = local.runs().length
      local.turn('agy', ...first, { gate: name }, ...after)
      if (second.length) local.turn('agy', ...second)
      await s.ask(ask, name)
      await local.reached(name)
      await s.box(ask).fill(`Also this, ${name}`)
      await s.card(ask).getByRole('button', { name: 'Send', exact: true }).press('Enter')
      await world.settle()
      local.release(name)
      await s.idle(ask)
      await world.settle()
      record(name, { seen: await s.seen(ask), runs: local.runs(from) })
      await s.dismiss()
    }
    await steer('refused-words', [agy.text('Working on it.')], [agy.text(' Still the first.'), agy.done()], { send: { jsonrpc: '2.0', id: '{{id}}', error: { code: 1, message: 'Busy' } } })
    await steer('words-with-no-name', [agy.text('Working on it.', undefined)], [agy.done()], agy.text('The second answer.', 'm9'), agy.done())
    await steer('refused-while-busy', [agy.text('Working on it.')], [{ next: true }, { send: { jsonrpc: '2.0', id: '{{id2}}', error: { code: -32602, message: 'Busy' } } }, agy.text(' Still the first.'), agy.done()])
    local.answers({ agy: { status: {}, version: { out: '1.6.0\n' }, models: { out: '' } } })
    await chooseAi(s, old, 'Antigravity')
    const step = (type, index, more) => ({ send: { event: 'step_update', step_update: { step_type: type, step_index: index, ...more } } })
    const end = (response, more = {}) => ({ send: { event: 'result', result: { status: 'SUCCESS', response, conversation_id: 'agy-conversation', ...more } } })
    await turn('An older version with steps', old, step('tool', 1, { tool_info: { name: 'view_file', parameters: { AbsolutePath: at('notes.txt') } } }), step('tool', 2, { tool_info: { name: 'run_command', input: { CommandLine: 'dir' } } }), step('tool', 3, { tool_info: { name: 'grep_search', arguments: { Query: 'boats' } } }), step('tool', 4, {}), step('checkpoint', 5), step('conversation_summary', 6), step('something', 7),
      step('agent_response', 8, { text_delta: 'All steps ' }), step('agent_response', 8, { text_delta: 'are shown.' }), end('All steps are shown.'))
    await turn('An older version in two answers', old, step('agent_response', 1, { text_delta: 'First I look. ' }), step('tool', 2, { tool_info: { name: 'list_dir' } }), step('agent_response', 3, { text_delta: 'Then I answer.' }), end('First I look. Then I answer.'))
    await turn('An older version that disagrees', old, step('agent_response', 1, { text_delta: 'First. ' }), step('agent_response', 2, { text_delta: 'Second.' }), end('Something else.'))
    await turn('An older version with messages', old, { send: { type: 'message', role: 'user', content: 'Never shown' } }, { send: { type: 'message', role: 'assistant', content: 'Said ' } }, { send: { type: 'message', message: { role: 'model', content: [{ text: 'in ' }, 'parts', { image: 1 }] } } }, { send: { type: 'message', role: 'assistant', text: { text: '.' } } }, { send: { type: 'message', role: 'assistant' } }, end('Said in parts.'))
    await turn('An older version with a list', old, end([{ text: 'A list ' }, 'of parts']))
    await turn('An older version without words', old, end(undefined))
    await turn('An older version without an id', old, step('agent_response', 1, { text_delta: 'No id.' }), end('No id.', { conversation_id: undefined }))
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-files-and-effort', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ claude: { at: [0, 0], kind: 'askAi' }, codex: { at: [420, 0], kind: 'askAi' } })
    await chooseAi(s, c.claude, 'Claude Code')
    await chooseAi(s, c.codex, 'Codex')
    const dot = png(20, 90, 200)
    const files = [['日本語.png', 'image/png', dot], ['dot.png', 'image/png', dot], ['same.png', 'image/png', dot], ['a b&c%d.png', 'image/png', png(200, 20, 20)], ['--.txt', 'text/plain', Buffer.from('Words\r\nand more')], ['notes.md', 'text/markdown', Buffer.from('# Notes')], ['a paper.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n%%EOF\n')], [`${'long'.repeat(60)}.txt`, 'text/plain', Buffer.from('A long name')]]
    for (const [name, id] of Object.entries(c)) {
      await attachFiles(s, id, files.slice(0, 4))
      await attachFiles(s, id, files.slice(4))
      await world.settle()
      record(`${name}-attached`, await s.text(id))
      local.turn(name, ...(name === 'claude' ? claude : codex).says('Read them.'))
      const from = local.runs().length
      await sent(s, local, id, 'Read the files')
      record(`${name}-files`, { seen: await s.seen(id), runs: local.runs(from) })
      await s.dismiss()
      local.turn(name, ...(name === 'claude' ? claude : codex).says('Again.'))
      await attachFiles(s, id, [files[1]])
      await world.settle()
      await sent(s, local, id, 'The same picture again')
      record(`${name}-same-file-again`, { seen: await s.seen(id), runs: local.runs(from + 1) })
      await s.dismiss()
    }
    const settings = await s.openSettings('Ask AI')
    await settings.getByText('Models & reasoning', { exact: true }).click()
    const groups = await settings.getByRole('radiogroup').evaluateAll((all) => all.map((group) => [group.getAttribute('aria-label'), [...group.querySelectorAll('[role="radio"]')].map((one) => one.innerText.trim())]))
    record('choices', groups)
    await s.closeSettings()
    for (const [name, id, label] of [['claude', c.claude, 'Claude Code'], ['codex', c.codex, 'Codex']]) {
      await s.show(id)
      const levels = async () => {
        await s.card(id).getByRole('combobox', { name: 'Model' }).press('Enter')
        const group = s.page.getByRole('radiogroup', { name: 'Reasoning' })
        await group.waitFor()
        return group
      }
      const names = await (await levels()).getByRole('radio').allInnerTexts()
      await s.page.keyboard.press('Escape')
      record(`${name}-levels`, { label, names })
      for (const level of names) {
        await (await levels()).getByRole('radio', { name: level, exact: true }).click()
        await s.page.keyboard.press('Escape')
        await s.page.getByRole('radiogroup', { name: 'Reasoning' }).waitFor({ state: 'detached' })
        const from = local.runs().length
        local.turn(name, ...(name === 'claude' ? claude : codex).says(`At ${level}.`))
        await sent(s, local, id, `Think ${level}`)
        record(`${name}-${level}`, local.runs(from).map(({ log }) => [log[0].args, log.filter(({ input }) => input?.params?.effort).map(({ input }) => input.params.effort)]))
      }
    }
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-many-chats', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ first: { at: [0, 0], kind: 'askAi' }, second: { at: [420, 0], kind: 'askAi' } })
    await chooseAi(s, c.first, 'Claude Code')
    await chooseAi(s, c.second, 'Claude Code')
    const turn = async (name, id = c.first) => {
      const from = local.runs().length
      local.turn('claude', ...claude.says(`Answer to ${name}.`))
      await sent(s, local, id, name)
      const kept = local.sessions()
      return { text: (await s.text(id)).slice(-4), resumed: local.runs(from).map(({ log }) => log[0].args.includes('--resume')), kept: kept.references?.length, oldest: kept.references?.map(({ threadId }) => threadId).filter((name) => /^old-/.test(name)).slice(0, 2), folders: await local.sessionFolders() }
    }
    record('first', await turn('one'))
    const file = path.join(world.root, 'ai-sessions', 'references.json')
    const good = readFileSync(file, 'utf8')
    const made = JSON.parse(good)
    const now = Date.UTC(2026, 0, 5, 9)
    const digits = (value, size) => value.toString(16).padStart(size, '0')
    const older = (count, more = {}) => Array.from({ length: count }, (_, index) => {
      const workspace = `session-00000000-0000-4000-8000-${digits(index + 1, 12)}`
      mkdirSync(path.join(world.root, 'ai-sessions', workspace), { recursive: true })
      return { ...made.references[0], key: digits(index + 1, 64), envelope: digits(index + 1, 64), checkpoint: digits(index + 1, 64), threadId: `old-${index}`, workspace, usedAt: now - (count - index) * 60_000, ...more }
    })
    const restart = async (name, text) => {
      await world.close()
      writeFileSync(file, text)
      await s.open()
      return { [name]: await turn(name), then: await turn(`${name}, other Card`, c.second) }
    }
    record('a-full-list', await restart('full', JSON.stringify({ ...made, references: [...older(127), ...made.references] })))
    record('one-more-than-the-limit', await restart('over', JSON.stringify({ ...made, references: [...older(128), ...made.references] })))
    record('odd-entries', await restart('odd', JSON.stringify({ ...made, references: [null, 'words', { ...made.references[0], threadId: '' }, { ...made.references[0], extra: 1 }, { ...older(1)[0], workspace: '../outside' }, { ...older(2)[1], usedAt: 'x' }, ...older(1), ...made.references] })))
    record('later-version', await restart('later', JSON.stringify({ ...made, version: 2 })))
    record('not-json', await restart('broken', '{"version":1,'))
    record('very-large', await restart('large', `${good}${' '.repeat(600_000)}`))
    await world.advance(31 * 24 * 60)
    record('a-month-later', { first: await turn('month'), other: await turn('month, other Card', c.second) })
    await world.close()
    rmSync(path.join(world.root, 'ai-sessions'), { recursive: true, force: true })
    await s.open()
    record('folder-gone', await turn('gone'))
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-file-kinds', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Claude Code')
    await addFolder(world, s, 'work')
    const files = {
      'red.png': png(200, 20, 20), 'photo.jpg': await s.page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 24; canvas.getContext('2d').fillRect(0, 0, 12, 24); return canvas.toDataURL('image/jpeg').split(',')[1] }).then((words) => Buffer.from(words, 'base64')), 'moving.gif': Buffer.from('R0lGODlhAgACAIAAAP8AAAAAACH5BAAAAAAALAAAAAACAAIAAAIDRAIFADs=', 'base64'),
      'not-a-photo.jpg': Buffer.from('words'), 'not-moving.gif': Buffer.from('GIF80a'), 'cut.png': png(1, 2, 3).subarray(0, 20), 'empty.md': '', 'windows.txt': 'One\r\nTwo\r\n', 'letters.md': '# Größe 東京 مرحبا', 'bad-letters.txt': Buffer.from([0x61, 0xff, 0xfe, 0x62]), 'zeros.txt': Buffer.from([0x61, 0, 0x62]),
      'large.txt': 'x'.repeat(1024 * 1024 + 1), 'fits.txt': 'y'.repeat(200_000), 'large.png': Buffer.concat([png(9, 9, 9), Buffer.alloc(8 * 1024 * 1024)]), 'data.csv': 'a,b\r\n1,"two, three"\r\n', 'data.json': '{"a":1}', 'code.ts': 'export const one = 1\n', 'drawing.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>', 'paper.pdf': Buffer.from('%PDF-1.4\n%%EOF'), 'thing.xyz': 'words', 'page.html': '<title>Page</title><h1>Hello</h1>', 'UPPER.MD': '# Upper', 'no-ending': 'words',
    }
    for (const [name, content] of Object.entries(files)) writeFileSync(world.at('files', 'work', name), content)
    const names = Object.keys(files)
    local.turn('claude', ...claude.says(`Here are the files.\n\n${[...names, 'missing.md'].map((name) => `- [${name}](${name})`).join('\n')}`))
    await sent(s, local, ask, 'Show me every file')
    record('linked', await s.text(ask))
    for (const name of [...names, 'missing.md']) {
      await s.show(ask)
      await s.card(ask).getByText(name, { exact: true }).first().press('Enter')
      await world.settle()
      const dialog = s.page.getByRole('dialog').last()
      record(name, await dialog.count() ? { words: (await s.linesOf(dialog)).map((line) => line.slice(0, 300)), pictures: await dialog.locator('img').evaluateAll((all) => all.map((image) => [image.naturalWidth, image.naturalHeight, image.src.slice(0, 22)])) } : 'nothing opened')
      await s.dismiss()
    }
    await s.finish()
  },
}, {
  id: 'ai-local-folder-goes-away', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Claude Code')
    await addFolder(world, s, 'work')
    const work = world.at('files', 'work')
    local.turn('claude', claude.replay(), claude.start, { file: ['page.html', '<title>Page</title><h1>Page</h1>'] }, { file: ['notes.md', '# Notes\r\n\r\nGröße 東京'] }, claude.tool('Write', { file_path: path.join(work, 'page.html') }), claude.start, claude.text('Saved [page.html](page.html), [notes.md](notes.md) and [away](missing.md).'), claude.done('Saved [page.html](page.html), [notes.md](notes.md) and [away](missing.md).'))
    await sent(s, local, ask, 'Make two files')
    record('made', await s.seen(ask))
    const preview = async (name) => {
      await s.show(ask)
      await s.card(ask).getByRole('link', { name }).or(s.card(ask).getByRole('button', { name })).first().click()
      await world.settle()
      const dialogs = s.page.getByRole('dialog')
      const shown = { dialogs: await dialogs.count() ? await s.linesOf(dialogs.last()) : [], alerts: await s.page.getByRole('alert').allInnerTexts() }
      await s.dismiss()
      return shown
    }
    for (const name of ['page.html', 'notes.md', 'away']) record(`preview-${name}`, await preview(name))
    const gone = async (name, change) => {
      await change()
      const from = local.runs().length
      await s.ask(ask, name)
      await world.settle()
      await s.idle(ask)
      record(name, { seen: await s.seen(ask), runs: local.runs(from), header: await s.linesOf(s.page.locator('header').first()), preview: await preview('notes.md') })
      await s.dismiss()
    }
    await gone('The folder is moved', () => renameSync(work, world.at('files', 'moved')))
    await gone('Another folder is there', () => mkdirSync(work))
    await gone('A file is there', () => { rmSync(work, { recursive: true }); writeFileSync(work, 'words') })
    rmSync(work)
    renameSync(world.at('files', 'moved'), work)
    local.turn('claude', ...claude.says('Back again.'))
    await sent(s, local, ask, 'The folder is back')
    record('back', { seen: await s.seen(ask), runs: local.runs(1) })
    await world.close()
    rmSync(work, { recursive: true })
    await s.open()
    await s.show(ask)
    record('started-without-the-folder', { header: await s.linesOf(s.page.locator('header').first()), text: await s.text(ask) })
    await gone('Still gone', () => undefined)
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-stop-early', area,
  async run(world, record) {
    const local = localAis(world, { answers: { claude: { status: { out: { loggedIn: true } } } } })
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseAi(s, ask, 'Codex')
    for (const [name, ...before] of [['before-the-first-reply', { gate: 'before-the-first-reply' }, { hang: true }]]) {
      local.refuseTurn('codex', ...before)
      await s.ask(ask, name)
      await local.reached(name)
      await pressStop(s, ask)
      await s.idle(ask)
      record(name, { seen: await s.seen(ask), runs: local.runs(), folders: await local.sessionFolders() })
      await s.dismiss()
    }
    local.turn('codex', ...codex.says('After the stop.'))
    await sent(s, local, ask, 'Go on')
    record('after', { seen: await s.seen(ask), left: await local.leftovers() })
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}]
