import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { claude, keepConsolesHidden, localAis } from '../lib/ai-runs-local.mjs'
import { begin, boardFile, both, button, canvasTools, card, finish, importBoard, note, openApp, openBoards, openSettings, poke, restingFocus, savedRows, solidPng, toolsFor, topbar, until, wire, writeIn, fit, followSystem } from '../lib/screens.mjs'

const area = 'screens'

export default [{
  id: 'screens-typed-while-written', area,
  async run(world, record) {
    const { page, press } = await begin(world, record, { board: boardFile('race', 'Race board', { cards: [note('one', 0, 0, 'First words', { title: 'First' }), note('two', 340, 0, 'Second words', { title: 'Second' })] }) })
    const rows = (kind) => savedRows(world, kind)
    const ideaId = rows('idea').find(({ saved }) => saved.name === 'Race board').id
    const cardId = rows('card').find(({ saved }) => saved.title === 'Second').id
    const field = card(page, /^Note: First/).first().getByRole('textbox', { name: 'Note body' })
    const send = async (turn, body) => {
      const expectedRevision = JSON.parse((await world.cli(['status'])).stdout).result.revision
      return world.cli(['batch'], { input: JSON.stringify({ version: 1, requestId: `race-${turn}`, operation: 'command.batch', params: { version: 1, schemaVersion: 1, expectedRevision, idempotencyKey: `race-key-${turn}`, dryRun: false, commands: [{ id: `race-${turn}`, name: 'card.update-content', version: 1, payload: { ideaId, cardId, body } }] } }) })
    }
    await world.settle()
    await writeIn(page, field, '')
    const typing = page.keyboard.type(' that go on and on while another app keeps writing to this very same Board, until the very last word', { delay: 80 })
    let ended = false
    typing.then(() => { ended = true })
    let written = 0
    for (let turn = 0; turn < 20 && written < 2 && !ended; turn++) if ((await send(turn, `Changed ${written + 1}`)).code === 0) written++
    await typing
    await world.settle()
    if (written < 2) await send('last', 'Changed 2')
    await until(async () => /Changed 2/.test(await card(page, /^Note: Second/).first().innerText()), 'the outside words')
    record('typed', await field.innerText())
    await world.settle()
    record('kept', rows('block').map(({ saved }) => saved.text).sort())
    await press('Escape')
    await world.close()
    record('kept-after-close', rows('block').map(({ saved }) => saved.text).sort())
  },
}, {
  id: 'screens-outside-edits', area,
  async run(world, record) {
    const { page, snap, press } = await begin(world, record, { board: boardFile('shared', 'Shared board', { cards: [note('one', 0, 0, 'First words', { title: 'First' }), note('two', 340, 0, 'Second words', { title: 'Second' }), note('three', 680, 0, 'Third words', { title: 'Third' })], connections: [wire('w', 'one', 'two')] }) })
    const ids = () => Object.fromEntries(savedRows(world, 'card').map(({ id, saved }) => [saved.title, id]))
    const idea = savedRows(world, 'idea').find(({ saved }) => saved.name === 'Shared board').id
    let count = 0
    const said = (reply) => JSON.parse(reply.stdout || '{}')
    const change = async (name, commands) => {
      await world.settle()
      count++
      const { revision } = said(await world.cli(['status'])).result
      const reply = await world.cli(['batch'], { input: JSON.stringify({ version: 1, requestId: `outside-${count}`, operation: 'command.batch', params: { version: 1, schemaVersion: 1, expectedRevision: revision, idempotencyKey: `outside-key-${count}`, dryRun: false, commands: commands.map(([kind, payload], index) => ({ id: `c${count}-${index}`, name: kind, version: 1, payload: kind === 'idea.create' ? payload : { ideaId: idea, ...payload } })) } }) })
      record(`${name}-reply`, { code: reply.code, ok: said(reply).ok, problem: said(reply).error?.code ?? '' })
      await world.settle()
      await new Promise((done) => setTimeout(done, 2_500))
      await snap(name)
    }
    const field = card(page, /^Note: First/).first().getByRole('textbox', { name: 'Note body' })
    await writeIn(page, field, ' being typed')
    await change('added-while-typing', [['card.create', { kind: 'note', body: 'Outside words', position: { x: 0, y: 260 } }]])
    record('typing-focus', await restingFocus(world))
    await page.keyboard.type(' and more')
    await world.settle()
    record('typed-text', await field.innerText())
    await change('other-card-edited', [['card.update-content', { cardId: ids().Second, body: 'Changed from outside' }]])
    record('still-typing', [await field.innerText(), await restingFocus(world)])
    await change('typed-card-edited', [['card.update-content', { cardId: ids().First, body: 'Replaced from outside' }]])
    record('typed-card', await field.innerText())
    await press('Escape')
    await change('deleted', [['card.delete', { cardId: ids().Third }]])
    await change('new-board', [['idea.create', { name: 'Outside board' }]])
    await press('Control+k')
    await page.getByRole('dialog', { name: 'Boards' }).waitFor()
    await snap('boards')
    await press('Escape')
    record('undo', await button(canvasTools(page), 'Undo').isEnabled())
    await finish(world, record)
  },
}, {
  id: 'screens-overlays', area,
  async run(world, record) {
    const { page, snap, press } = await begin(world, record, { dark: true, board: boardFile('layers', 'Layers', { cards: [note('one', 0, 0, 'First words', { title: 'First' }), note('two', 340, 0, 'Second words', { title: 'Second' }), { id: 'pile', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: '', position: { x: 0, y: 260 }, size: { width: 300, height: 220 } }], connections: [wire('w', 'one', 'two')] }) })
    const cards = () => card(page, /^(Note|Ask AI|Title|Mod|Group)/).count()
    const overlays = {
      boards: [() => press('Control+k'), 'dialog'],
      settings: [() => openSettings(page), 'dialog'],
      'save-status': [() => topbar(page).locator('.save-state').click(), 'dialog'],
      mods: [() => button(canvasTools(page), 'Add Mod').click(), 'menu'],
      connection: [() => button(page, 'Connection').first().click(), 'dialog'],
      group: [async () => { await card(page, /^Group/).click({ position: { x: 130, y: 14 } }); await press('Delete') }, 'dialog'],
    }
    for (const [name, [open, role]] of Object.entries(overlays)) {
      await open()
      const layer = page.getByRole(role).last()
      await layer.waitFor()
      await snap(name, both)
      const path = [await restingFocus(world)]
      for (let index = 0; index < 5; index++) { await press('Tab'); path.push(await restingFocus(world)) }
      if (await layer.count()) { await press('Shift+Tab'); path.push(await restingFocus(world)) }
      record(`${name}-tab-path`, path)
      if (name !== 'boards' && await layer.count()) {
        await page.evaluate(() => document.activeElement?.blur())
        const before = await cards()
        await press('n', 't')
        record(`${name}-board-keys`, await cards() - before)
      }
      for (let index = 0; index < 3 && await page.getByRole(role).count(); index++) await press('Escape')
      record(`${name}-closed`, [await page.getByRole(role).count(), await restingFocus(world)])
    }
    await press('Control+k')
    await page.getByRole('dialog', { name: 'Boards' }).getByRole('button', { name: /^Board actions "Main/ }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('dialog', { name: /^Delete "/ }).waitFor()
    await snap('stacked', both)
    await press('Escape')
    record('stacked-first-escape', [await page.getByRole('dialog').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? one.innerText.split('\n')[0])), await restingFocus(world)])
    await press('Escape')
    record('stacked-second-escape', [await page.getByRole('dialog').count(), await restingFocus(world)])
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await openSettings(page)
    await page.mouse.click(60, 400)
    record('backdrop-closes', await settings.waitFor({ state: 'hidden' }).then(() => true))
    record('motion', await page.evaluate(() => document.documentElement.dataset.reducedMotion ?? ''))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openSettings(page)
    record('still-motion', await page.evaluate(() => [document.documentElement.dataset.reducedMotion ?? '', matchMedia('(prefers-reduced-motion: reduce)').matches]))
    await snap('still-settings')
    await press('Escape')
    await until(async () => !await page.getByRole('dialog').count(), 'the dialog to close')
    await finish(world, record)
  },
}, {
  id: 'screens-outside-net', area,
  async run(world, record) {
    const { page } = await begin(world, record, {})
    await page.waitForTimeout(500)
    const before = world.network.length
    const tries = [['GET', 'https://openrouter.ai/api/v1/key'], ['POST', 'https://openrouter.ai/api/v1/models'], ['GET', 'https://openrouter.ai/api/v1/chat/completions'], ['GET', 'http://openrouter.ai/api/v1/models'], ['GET', 'https://openrouter.ai:8443/api/v1/models'], ['POST', 'https://api.linkup.so/v1/other'], ['GET', 'https://example.com/'], ['GET', 'https://openrouter.ai/api/v1/models'], ['POST', 'https://openrouter.ai/api/v1/chat/completions'], ['POST', 'https://api.linkup.so/v1/search'], ['POST', 'https://api.linkup.so/v1/fetch'], ['POST', 'https://api.linkup.so/v1/research']]
    const outcomes = {}
    for (const [method, url] of tries) {
      world.reply((request) => request.url === url && request.method === method, { status: 200, headers: { 'access-control-allow-origin': '*' }, body: 'reached' })
      const from = world.network.length
      const result = await page.evaluate(([way, place]) => fetch(place, { method: way }).then((reply) => reply.text(), (error) => error.name), [method, url])
      outcomes[`${method} ${url}`] = [result, world.network.length - from]
    }
    record('outcomes', outcomes)
    record('first-requests', before)
    await finish(world, record)
  },
}, {
  id: 'screens-ai-files', area,
  async run(world, record) {
    const local = localAis(world, { install: [] })
    const page = await openApp(world)
    await keepConsolesHidden(world.electron)
    local.install('claude')
    await followSystem(page)
    const { snap, step, press } = toolsFor(world, record)
    await importBoard(world, boardFile('files', 'AI files', { cards: [{ id: 'ask', kind: 'askAi', title: 'Maker', blocks: [{ id: 'b', text: '' }], position: { x: 0, y: 0 }, size: { width: 440, height: 560 } }] }))
    const it = card(page, /^Ask AI/).first()
    await it.getByRole('textbox', { name: 'Ask AI' }).fill('Make the files')
    await button(it, 'Send').click()
    const files = { 'notes.md': '# Notes\n\n- one\n- **two**\n', 'tool.js': 'const ready = true\nconsole.log(ready)\n', 'page.html': '<!doctype html><title>Report</title><h1>Report</h1><p>Plain words.</p>', 'drawing.html': '<canvas id=c></canvas><script>document.getElementById("c").getContext("2d").fillRect(0,0,9,9)</script>', 'empty.txt': '', 'paper.pdf': '%PDF-1.4\n%%EOF', 'wrong.png': 'not a picture' }
    const names = Object.keys(files)
    const placed = Object.entries({ secrets: 'secrets.txt', credentials: 'credentials.json', token: 'token.txt', identity: 'id_rsa', environment: '.env', repository: '.git/config', device: 'CON.txt', stream: 'notes.md:stream', junction: 'joined/inside.md', above: '../outside.md', elsewhere: 'C:/Windows/win.ini', absent: 'absent.md', spaced: 'two%20words.md', limit: 'limit.txt', over: 'over.txt', nul: 'binary.txt', broken: 'latin.txt', picture: 'over.png', late: 'late.html', reach: 'reach.html', plain: 'plain.html', loop: 'loop.html' })
    const words = `Saved ${[...names.map((name) => [name, name]), ...placed].map(([label, target]) => `[${label}](${target})`).join(', ')}.`
    local.turn('claude', claude.replay(), claude.start, claude.text('Working. '), claude.tool('Read', { file_path: 'facts.txt' }), { gate: 'half' }, ...names.flatMap((name, index) => [{ file: [name, files[name]] }, claude.tool('Write', { file_path: name }, `w-${index}`)]), claude.start, claude.text(words), claude.done(words))
    await page.getByRole('button', { name: 'Send with Claude Code' }).click()
    await local.reached('half')
    await button(it, 'Stop').waitFor()
    record('working', (await it.ariaSnapshot()).split('\n').map((line) => line.replace(/\d+ ?s\b/g, '<time>')))
    local.release('half')
    await button(it, 'Stop').waitFor({ state: 'hidden', timeout: 30_000 })
    await world.settle()
    await snap('done', both)
    await step('trail', () => it.getByRole('button', { name: /^Worked for/ }).click())
    const pane = () => page.getByRole('dialog').last()
    const open = (name) => poke(it.getByRole('link', { name }).or(it.getByRole('button', { name: new RegExp(name.replace('.', '\\.')) })).first())
    for (const name of names) {
      await open(name)
      await pane().waitFor()
      await until(async () => !/Opening/.test(await pane().innerText()), `${name} to open`)
      await snap(`file-${name}`, ['notes.md', 'page.html', 'wrong.png'].includes(name) ? both : undefined)
    }
    const folders = path.join(world.root, 'ai-files')
    const own = readdirSync(folders).find((name) => existsSync(path.join(folders, name, 'notes.md')))
    const put = (name, content) => writeFileSync(path.join(folders, own, name), content)
    const joined = world.at('files', 'joined')
    for (const folder of [joined, path.join(folders, own, '.git')]) mkdirSync(folder)
    symlinkSync(joined, path.join(folders, own, 'joined'), 'junction')
    for (const name of ['secrets.txt', 'credentials.json', 'token.txt', 'id_rsa', '.env', '.git/config', 'joined/inside.md', '../outside.md', 'notes.md:stream']) put(name, 'Never show these words')
    put('two words.md', 'Words in a file with a space')
    put('over.png', Buffer.concat([solidPng(8, 8, [30, 150, 80]), Buffer.alloc(8 * 1024 * 1024)]))
    put('late.html', '<!doctype html><title>Late</title><h1>Late</h1><canvas id=c width=200 height=100></canvas><script>setTimeout(() => { const pen = document.getElementById("c").getContext("2d"); pen.fillStyle = "#16a34a"; pen.fillRect(0, 0, 200, 100); document.body.append("Drawn late") }, 1000)</script>')
    put('reach.html', '<!doctype html><title>Reach</title><h1>Reach</h1><img src="https://a.test/i.png"><iframe src="https://a.test/frame"></iframe><script>const say = (text) => { const line = document.createElement("p"); line.textContent = text; document.body.append(line) }; say("popup " + window.open("https://a.test/pop")); try { localStorage.x = 1; say("stored") } catch { say("not stored") } fetch("https://a.test/x").then(() => say("fetched"), () => say("not fetched")); const link = document.createElement("a"); link.href = "data:text/plain,x"; link.download = "x.txt"; link.click()</script>')
    put('plain.html', '<!doctype html><meta http-equiv="refresh" content="0;url=https://a.test/leave"><title>Plain</title><h1 onclick="this.remove()">Plain</h1><form action="https://a.test/send"><input name=a><button>Send</button></form><img src="https://a.test/i.png"><details><summary>More</summary>Hidden words</details>')
    put('limit.txt', 'Sixty four letters in each line keep this long file easy to read\n'.slice(1).repeat(16_384))
    put('over.txt', `${'Sixty four letters in each line keep this long file easy to read\n'.slice(1).repeat(16_384)}.`)
    put('binary.txt', Buffer.from([79, 75, 0, 79, 75]))
    put('latin.txt', Buffer.from([79, 75, 255, 79, 75]))
    put('loop.html', '<!doctype html><title>Loop</title><h1>Loop</h1><script>while (true);</script>')
    record('limit-bytes', statSync(path.join(folders, own, 'limit.txt')).size)
    for (const [name] of placed) {
      const linked = await it.getByRole('link', { name, exact: true }).count()
      record(`placed-${name}-linked`, linked)
      if (!linked) continue
      await open(name)
      const opened = await pane().waitFor({ timeout: 3_000 }).then(() => true, () => false)
      if (!opened) { record(`placed-${name}`, 'nothing opens'); continue }
      await until(async () => !/Opening/.test(await pane().innerText()), `${name} to open`, 20_000)
      const text = await pane().innerText()
      record(`placed-${name}`, { length: text.length, says: text.slice(0, 300), shows: text.includes('Never show these words'), page: (await pane().locator('iframe').evaluateAll((all) => all.map((one) => one.srcdoc))).map((page) => page.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, '<drawing>')) })
      if (['late', 'plain', 'spaced'].includes(name)) await snap(`placed-${name}-look`)
      await press('Escape')
      await until(async () => !await page.getByRole('dialog').count(), 'the file to close')
    }
    await open('page.html')
    await step('code', () => button(pane(), 'View code').click())
    await step('copied', () => button(pane(), 'Copy').click())
    record('clipboard', await world.clipboard())
    await button(pane(), 'Show in folder').click()
    await until(() => world.desktop().some(({ call }) => call === 'showItemInFolder'), 'the folder to be asked for')
    await button(pane(), 'Open in browser').click()
    await until(() => world.desktop().some(({ call }) => call === 'openExternal'), 'the browser to be asked for')
    await world.settle()
    record('asked-of-the-computer', world.desktop().filter(({ call }) => call !== 'show').map(({ call }) => call))
    await press('Escape')
    record('closed', [await page.getByRole('dialog').count(), await restingFocus(world)])
    await page.setViewportSize({ width: 900, height: 800 })
    await fit(page)
    await open('notes.md')
    await step('sheet', () => pane().waitFor(), both)
    await page.mouse.click(5, 400)
    record('sheet-outside-click', await page.getByRole('dialog').count())
    await press('Escape')
    await page.setViewportSize({ width: 1280, height: 800 })
    mkdirSync(path.join(folders, 'another-board'))
    writeFileSync(path.join(folders, 'another-board', 'kept.md'), 'Kept')
    const left = () => readdirSync(folders).map((name) => name === own ? 'own' : name).sort()
    record('files-before-delete', left())
    record('windows', await world.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    record('never-shown-is-not-saved', !JSON.stringify(savedRows(world, 'card', 'block', 'output', 'output-version', 'run', 'transcript-message')).includes('Never show these words'))
    await importBoard(world, boardFile('other', 'Other', { cards: [note('o1', 0, 0, 'Stays open', { title: 'Other' })] }))
    await openBoards(page)
    const boards = page.getByRole('dialog', { name: 'Boards' })
    const remove = async () => {
      await boards.getByRole('button', { name: 'Board actions "AI files"' }).click()
      await page.getByRole('menuitem', { name: 'Delete' }).click()
      await button(page.getByRole('dialog', { name: /^Delete "/ }), 'Delete').click()
    }
    await remove()
    await button(boards, 'Undo').click()
    await world.settle()
    record('files-after-undo', left())
    if (!await boards.isVisible()) await openBoards(page)
    await remove()
    await page.getByText('Deleted "AI files".').waitFor()
    await press('Escape')
    await until(() => !savedRows(world, 'idea').some(({ saved }) => saved.name === 'AI files'), 'the Board to be deleted')
    await world.settle()
    await until(() => !left().includes('own'), 'the files to go', 5_000).catch(() => undefined)
    record('files-after-delete', left())
    await finish(world, record)
  },
}]
