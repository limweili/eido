import { writeFileSync } from 'node:fs'
import { callTools, deltaFrame, hold, json, say, seedKeys } from '../lib/ai-runs.mjs'
import { chooseReach, goTo, openBoards } from '../lib/ai-runs-waits.mjs'
import { select } from '../lib/ai-runs-rooms.mjs'
import { claude, localAis } from '../lib/ai-runs-local.mjs'
import { STAMP, appendToBody, boardFile, boards, card, clearSelection, closeBoards, dock, dragCard, fitView, idOf, ideaNames, middle, note, openBoard, pick, redo, shot, stillCamera, tileMenu, topbar, tracker, tray, undo, wire } from '../lib/board.mjs'
import { drawn } from '../lib/board-web.mjs'
import { picture } from '../lib/screens.mjs'
import { ask, asking, away, boardOf, change, conversationRun, finish, group, keyed, named, rowsOf, talk, until } from '../lib/boards-gaps.mjs'

const area = 'board'
const both = { seedRoot: seedKeys('openrouter', 'linkup') }
const thenTool = (words, ...calls) => ({ stream: [deltaFrame(words), ...callTools(...calls).stream] })

async function atOnce(page, ...targets) {
  const elements = await Promise.all(targets.map((target) => target.elementHandle()))
  await page.evaluate((list) => { for (const element of list) element.click() }, elements)
}

export default [{
  id: 'boards-refused-import-then-retry', area,
  async run(world, record) {
    const page = await openBoard(world)
    page.setDefaultTimeout(30_000)
    const save = tracker(world, record)
    for (const name of ['Kept', 'Renamed', 'Copied', 'Deleted']) await boardOf(world, page, name, { cards: [note('n1', `${name} note`, `${name} words`, 0, 0)], connections: [] })
    await save('start')
    const broken = { cards: [note('n1', 'A', 'a', 0, 0), ask('a1', 'B', 400, 0)], connections: [wire('w1', 'n1', 'a1', { role: 'produces' })] }
    const refuse = async (name, content) => {
      const file = world.at('files', `${name}.json`)
      writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(boardFile(name, content)))
      world.answerDialog({ canceled: false, filePaths: [file] })
      const dialog = await boards(page)
      await page.getByRole('button', { name: 'More board actions' }).click()
      await page.getByRole('menuitem', { name: 'Import board' }).click()
      await dialog.getByText(/Couldn't import/).waitFor()
      record(`${name}-said`, [await dialog.getByText(/Couldn't import/).innerText(), await topbar(page).innerText()])
      await closeBoards(page)
    }
    const retry = page.getByRole('button', { name: 'Retry', exact: true })
    const status = async (name) => record(name, [await topbar(page).innerText(), await retry.count(), ideaNames(world)])
    await refuse('bad-wire', broken)
    await status('after-refusal')
    await retry.click()
    await save('retried')
    await status('after-retry')
    await refuse('not-json', '{"version":1,')
    await status('after-not-json')
    await refuse('bad-wire-again', broken)
    await appendToBody(page, 'Deleted note', ' and more')
    await save('typed-while-not-saved')
    await status('after-typing')
    await refuse('third', broken)
    await tileMenu(page, 'Renamed', 'Rename')
    const field = page.getByRole('dialog', { name: 'Boards' }).getByRole('textbox', { name: /name/i }).last()
    await field.fill('New name')
    await field.press('Enter')
    await until(() => ideaNames(world).includes('New name'), 'the new name')
    await save('renamed-while-not-saved')
    await closeBoards(page)
    await status('after-rename')
    await refuse('fourth', broken)
    await tileMenu(page, 'Copied', 'Duplicate')
    await until(() => ideaNames(world).includes('Copied copy'), 'the copy')
    await save('copied-while-not-saved')
    await closeBoards(page)
    await status('after-copy')
    await refuse('fifth', broken)
    await tileMenu(page, 'Kept', 'Delete')
    await page.getByRole('dialog', { name: /^Delete "/ }).getByRole('button', { name: 'Delete', exact: true }).click()
    await until(() => !ideaNames(world).includes('Kept'), 'the Board to go')
    await save('deleted-while-not-saved')
    await closeBoards(page)
    await status('after-delete')
    record('screen', await shot(world))
    await finish(world, record)
  },
}, {
  id: 'boards-two-clicks-at-once', area, ...keyed,
  async run(world, record) {
    const { s, start, saved } = await away(world, record)
    const page = s.page
    const c = await s.cards({ ask: { at: [0, 0], kind: 'askAi' }, plan: { at: [0, 500], kind: 'askAi', body: 'Plan the morning' } })
    const send = (id) => s.card(id).getByRole('button', { name: 'Send', exact: true })
    const tile = (name) => page.getByRole('dialog', { name: 'Boards' }).getByRole('button', { name: `Open "${name}"`, exact: true }).first()
    const quiet = async () => { await world.settle(); await until(() => s.runs().every(({ status }) => status !== 'running'), 'the runs to end', 40_000); await world.settle() }
    let shown = c.ask
    const pair = async (name, first, second, { script, gate } = {}) => {
      if (script) s.provider.chat(script)
      await atOnce(page, first, second)
      if (gate) await s.provider.releaseAbandoned(gate)
      await quiet()
      await page.keyboard.press('Escape')
      if (await page.locator('header .idea-pill').innerText() !== 'Main Idea') await goTo(s, 'Main Idea')
      await world.settle()
      saved(name)
      s.provider.clear()
      record(`${name}-seen`, [await s.text(shown), s.sent().length, await topbar(page).innerText()])
    }
    await s.box(c.ask).fill('One')
    await pair('send-and-add-a-note', send(c.ask), dock(page, 'Add note'), { script: say('Answer one.') })
    await s.show(c.ask)
    await s.box(c.ask).fill('Two')
    await openBoards(s)
    await pair('send-and-leave', send(c.ask), tile('Second Board'), { script: say('Answer two.') })
    await s.show(c.ask)
    await s.box(c.ask).fill('Three')
    s.provider.chat(say('Answer ', hold('three'), 'three.'))
    await send(c.ask).click()
    await s.provider.reached('three')
    await openBoards(s)
    await pair('stop-and-leave', s.card(c.ask).getByRole('button', { name: 'Stop', exact: true }), tile('Second Board'), { gate: 'three' })
    s.provider.chat(say('Boats at six.'))
    await start(c.plan)
    await until(() => s.runs().length > 0, 'the run', 40_000)
    await quiet()
    shown = await s.result()
    const result = s.card(shown)
    const vary = result.getByRole('button', { name: 'Make variations', exact: true })
    const box = result.getByPlaceholder('Ask a follow-up…')
    const ready = async (words) => { await s.show(shown); await select(s, shown); if (words) await box.fill(words) }
    const sendWords = result.getByRole('button', { name: 'Send', exact: true })
    await ready()
    await pair('vary-and-add-a-note', vary, dock(page, 'Add note'), { script: say('Boats at seven.') })
    await ready()
    await openBoards(s)
    await pair('vary-and-leave', vary, tile('Second Board'), { script: say('Boats at eight.') })
    await ready('Why so late?')
    await pair('follow-up-and-add-a-note', sendWords, dock(page, 'Add note'), { script: say('The tide.') })
    await ready('And later?')
    await openBoards(s)
    await pair('follow-up-and-leave', sendWords, tile('Second Board'), { script: say('The wind.') })
    await ready('And then?')
    s.provider.chat(say('The ', hold('then'), 'moon.'))
    await atOnce(page, sendWords)
    await s.provider.reached('then')
    await openBoards(s)
    await pair('stop-follow-up-and-leave', result.getByRole('button', { name: 'Stop', exact: true }), tile('Second Board'), { gate: 'then' })
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'boards-away-from-tools', area, ...both,
  async run(world, record) {
    const { s, start, saved, back, other } = await away(world, record)
    const c = await s.cards({ ask: { at: [0, 0], kind: 'askAi', body: 'When do tides turn?' } })
    const found = json({ results: [{ type: 'text', name: 'Tides', url: 'https://example.com/tides', content: 'They turn at six.' }] })
    let runs = 0
    const quiet = async () => { runs++; await until(() => s.runs().length >= runs && s.runs().every(({ status }) => status !== 'running'), 'the runs to end', 60_000); await world.settle() }
    s.provider.chat(say('They turn at five.'))
    await start(c.ask)
    await quiet()
    const result = await s.result()
    s.sent()
    const reach = async (name) => { await chooseReach(s, c.ask, name); await world.settle(); await s.show(result); await select(s, result) }
    const vary = () => s.card(result).getByRole('button', { name: 'Make variations', exact: true }).click()
    await reach('Web on')
    s.provider.linkup('POST /search', { ...found, before: 'search' }, found)
    s.provider.chat(thenTool('Let me look. ', { name: 'search_web', args: { query: 'tides', depth: 'fast' } }), thenTool('Looking again. ', { name: 'search_web', args: { query: 'moon', depth: 'fast' } }), say('They turn at six.'))
    await vary()
    await s.provider.reached('search')
    await world.settle()
    saved('searching')
    await other()
    s.provider.release('search')
    await quiet()
    saved('searched-away')
    record('searched-back', await back(result))
    record('searched-sent', s.sent())
    s.provider.clear()
    const research = async (job, ...polls) => {
      await reach('Research')
      s.provider.chat(callTools({ name: 'research', args: { query: job, mode: 'answer' } }))
      s.provider.linkup('POST /research', { ...json({ id: job }), before: `${job}-submit` })
      s.provider.linkup(`GET /research/${job}`, ...polls)
      await vary()
      await s.card(result).getByRole('button', { name: 'Run variation' }).click()
      await s.provider.reached(`${job}-submit`)
      await world.settle()
      await other()
      s.provider.release(`${job}-submit`)
    }
    const report = json({ status: 'completed', output: { answer: 'The full report.', sources: [{ name: 'Source A', url: 'https://example.com/a', snippet: 'About A' }] } })
    await research('deep', { ...report, before: 'deep-done' })
    s.provider.chat(say('Written from the report.'))
    await s.provider.reached('deep-done')
    await world.settle()
    saved('researching-away')
    s.provider.release('deep-done')
    await quiet()
    saved('researched-away')
    record('researched-back', await back(result))
    record('researched-sent', s.sent())
    s.provider.clear()
    await research('failing', json({ status: 'failed', error: 'No luck' }))
    await quiet()
    saved('failed-away')
    record('failed-back', [await back(result), await s.text(c.ask)])
    await s.dismiss()
    await s.finish()
  },
}, {
  id: 'boards-working-words', area, ...both,
  async run(world, record) {
    const local = localAis(world, { install: ['claude'] })
    const { s, page, save } = await asking(world, record)
    const mine = (id, title, x, y, more) => ask(id, title, x, y, { model: 'opus', meta: { aiProvider: 'claude-code' }, blocks: [{ id: `b-${id}`, text: `Speak for ${title}.` }], ...more })
    await boardOf(world, page, 'Working words', {
      cards: [mine('a1', 'Growth', 0, 0), mine('a2', 'Quality', 0, 340), talk('c1', 'Talk', 460, 0, { blocks: [{ id: 'b3', text: 'Friday or Monday?' }], conversationStyle: 'debate', conversationTurns: 1 })],
      connections: [wire('w1', 'a1', 'c1'), wire('w2', 'a2', 'c1')],
    })
    await save('start')
    const id = idOf(save, 'Talk')
    const working = (name, words, answer) => local.turn('claude', claude.replay(), claude.start, claude.text(words), claude.tool('Read', { file_path: 'C:\\plan.txt' }), { gate: name }, claude.start, claude.text(answer), claude.done(answer))
    s.provider.chatFor((body) => body.temperature === 0.3, say('Name'), true)
    working('first', 'I will read the plan. ', 'Friday it is.')
    working('second', 'Let me check. ', 'Monday is safer.')
    await s.card(id).getByRole('button', { name: 'Start', exact: true }).click()
    for (const name of ['first', 'second']) {
      await local.reached(name)
      await world.settle()
      await page.waitForTimeout(400)
      record(`${name}-before`, await page.locator('.react-flow__node').allInnerTexts())
      local.release(name)
    }
    await until(() => rowsOf(world, 'run').length > 0 && rowsOf(world, 'run').every(({ status }) => status !== 'running'), 'the talk', 60_000)
    await save('talked')
    await fitView(page)
    record('screen', await shot(world))
    await finish(world, record)
    await s.provider.stop()
  },
}, {
  id: 'boards-answer-places', area, ...both,
  async run(world, record) {
    const { s, page, save } = await asking(world, record)
    const speaker = (id, title, y) => ask(id, title, 0, y, { blocks: [{ id: `b-${id}`, text: `Speak for ${title}.` }] })
    const places = () => rowsOf(world, 'card').filter(({ kind }) => kind === 'result').map(({ position }) => position)
    await boardOf(world, page, 'Beside', { cards: [ask('a1', 'Asker', 0, 0), note('n1', 'Beside', 'In the way', 430, 0), note('n2', 'Below', 'Also here', 0, 340), note('n3', 'Above', 'And here', 0, -200)], connections: [] })
    await save('beside')
    const asker = idOf(save, 'Asker')
    await chooseReach(s, asker, 'Research')
    await s.box(asker).fill('Research tides')
    s.provider.chat(callTools({ name: 'research', args: { query: 'tides', mode: 'answer' } }))
    s.provider.linkup('POST /research', json({ id: 'tides' }))
    s.provider.linkup('GET /research/tides', { ...json({ status: 'pending' }), before: 'polled' })
    const send = s.card(asker).getByRole('button', { name: 'Send', exact: true })
    const depth = s.card(asker).getByRole('radio', { name: 'M', exact: true })
    const before = s.provider.chats().length
    await send.click()
    await until(async () => await depth.count() || s.provider.chats().length > before, 'the depth choice or the start')
    if (await depth.count() && s.provider.chats().length === before) await send.click()
    await s.provider.reached('polled')
    await world.settle()
    await world.close()
    s.provider.clear()
    s.provider.linkup('GET /research/tides', { ...json({ status: 'completed', output: { answer: 'The full report.', sources: [{ name: 'Source A', url: 'https://example.com/a', snippet: 'About A' }] } }), before: 'finished' })
    await s.open()
    s.page.setDefaultTimeout(30_000)
    const resume = s.card(asker).getByRole('button', { name: 'Resume' })
    await resume.waitFor()
    await fitView(s.page)
    await stillCamera(s.page)
    await resume.click()
    await s.provider.reached('finished')
    await until(() => rowsOf(world, 'card').some(({ kind, size }) => kind === 'result' && size), 'the size of the new Result')
    s.provider.release('finished')
    await until(() => rowsOf(world, 'run').length > 0 && rowsOf(world, 'run').every(({ status }) => status !== 'running'), 'the resumed research', 60_000)
    await save('resumed')
    record('resumed-place', places())
    await fitView(s.page)
    record('resumed-screen', await shot(world))
    const inside = await boardOf(world, s.page, 'Inside', {
      cards: [group('g1', 'Everything', -3200, -2600, 7600, 5600), speaker('a1', 'Growth', 0), speaker('a2', 'Quality', 340), talk('c1', 'Talk', 460, 0, { blocks: [{ id: 'b3', text: 'Friday or Monday?' }], conversationStyle: 'debate', conversationTurns: 1 })],
      connections: [wire('w1', 'a1', 'c1'), wire('w2', 'a2', 'c1')],
    })
    await save('inside')
    s.provider.chatFor((body) => body.temperature === 0.3, say('Name'), true)
    s.provider.chat(say(hold('sized'), 'Friday.'), say('Monday.'))
    const runs = rowsOf(world, 'run').length
    const talking = s.card(named(world, inside)('Talk'))
    const start = talking.getByRole('button', { name: 'Start', exact: true })
    await topbar(s.page).getByRole('button', { name: 'Search' }).click()
    await s.page.getByRole('search').getByRole('searchbox').fill('Friday or Monday')
    await s.page.getByRole('search').getByText('Talk', { exact: true }).first().click()
    await s.page.waitForTimeout(800)
    for (let press = 0; press < 12 && !await start.count(); press++) {
      const spot = await talking.count() ? await middle(talking) : { x: 758, y: 763 }
      await s.page.mouse.move(spot.x, spot.y)
      await s.page.keyboard.down('Control')
      await s.page.mouse.wheel(0, -200)
      await s.page.keyboard.up('Control')
      await s.page.waitForTimeout(400)
    }
    await atOnce(s.page, start)
    await s.provider.reached('sized')
    await until(() => rowsOf(world, 'card').filter(({ kind, size }) => kind === 'result' && size).length > 1, 'the size of the new Result')
    s.provider.release('sized')
    await until(() => rowsOf(world, 'run').length > runs && rowsOf(world, 'run').every(({ status }) => status !== 'running'), 'the talk', 60_000)
    await save('talked')
    record('talked-place', places())
    await finish(world, record)
    await s.provider.stop()
  },
}, {
  id: 'boards-find-talks-and-layers', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    const run = { id: 'run-1', askAiCardId: 'c1', kind: 'conversation', status: 'done', model: 'openai/gpt-5', provider: 'openrouter', startedAt: STAMP, finishedAt: STAMP, usedCardIds: [], usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: '', producedVersionId: 'v1', conversation: conversationRun('a1', 'a2') }
    await boardOf(world, page, 'Talks', {
      cards: [ask('a1', 'Growth', 0, 0), ask('a2', 'Quality', 0, 340), talk('c1', 'Talk', 460, 0), card('result', 'r1', 'Said', 920, 0, { size: { width: 380, height: 300 } })],
      connections: [wire('w1', 'a1', 'c1'), wire('w2', 'a2', 'c1'), wire('w3', 'c1', 'r1')], runs: [run],
      outputs: [{ id: 'o1', resultCardId: 'r1', chosenVersionId: 'v1', versions: [{ id: 'v1', number: 1, text: 'Friday.', createdAt: STAMP, fromRunId: 'run-1' }] }],
    })
    await topbar(page).getByRole('button', { name: 'Search' }).click()
    const panel = page.getByRole('search')
    const field = panel.getByRole('searchbox')
    for (const words of ['friday or monday', 'debate', 'gpt-5-mini', 'SPEAK FOR QUALITY', 'kurze sätze', 'plan for both', 'keep it brief', 'answer growth', 'friday growth', 'nowhere']) {
      await field.fill(words)
      await page.waitForTimeout(300)
      record(`find ${words}`, await panel.innerText())
    }
    await page.keyboard.press('Escape')
    await boardOf(world, page, 'Layers', { cards: ['One', 'Two', 'Three', 'Four'].map((title, index) => note(`n${index}`, title, `${title} words`, index * 60, index * 70, index < 3 ? { zIndex: 5 } : {})), connections: [] })
    await save('layers')
    const order = async (name) => { await save(name); record(`${name}-order`, rowsOf(world, 'card').filter(({ title }) => ['One', 'Two', 'Three', 'Four'].includes(title)).map(({ title, zIndex }) => [title, zIndex ?? null])) }
    for (const [index, [title, action]] of [['One', 'Bring forward'], ['Three', 'Send back'], ['Four', 'Bring forward'], ['Four', 'Send back']].entries()) {
      await clearSelection(page)
      await pick(page, title)
      await tray(page, action).click()
      await order(`${index + 1} ${title} ${action}`)
    }
    await clearSelection(page)
    record('screen', await shot(world))
    await finish(world, record)
  },
}, {
  id: 'boards-file-window-left-open', area, ...keyed,
  async run(world, record) {
    const { s, start, saved } = await away(world, record)
    const c = await s.cards({ slow: { at: [0, 0], kind: 'askAi', body: 'A slow question' }, second: { at: [0, 400], kind: 'askAi', body: 'Another question' }, third: { at: [0, 800], kind: 'askAi', body: 'A third question' } })
    await world.electron.evaluate(({ dialog }) => {
      for (const name of ['showOpenDialog', 'showSaveDialog']) {
        const show = dialog[name]
        dialog[name] = async (...words) => { await new Promise((go) => { globalThis.judgeFileWindow = go }); globalThis.judgeFileWindow = undefined; return show(...words) }
      }
    })
    const waiting = () => world.electron.evaluate(() => Boolean(globalThis.judgeFileWindow))
    const choose = () => world.electron.evaluate(() => globalThis.judgeFileWindow())
    const page = s.page
    const file = world.at('files', 'other.json')
    writeFileSync(file, JSON.stringify(boardFile('Brought in', { cards: [note('n1', 'New', 'New words', 0, 0)], connections: [] })))
    const round = async (name, id, answer, open) => {
      s.provider.chat(say(hold(name), `${name} answer.`))
      await start(id)
      await s.provider.reached(name)
      await world.settle()
      world.answerDialog(answer)
      await open()
      await until(waiting, 'the file window')
      s.provider.release(name)
      await page.waitForTimeout(1500)
      record(`${name}-open`, [await topbar(page).innerText(), await s.text(id)])
      const made = change(world, s.ideaId, ['card', 'create', '--kind', 'note', '--body', `Made during ${name}`, '--near', id])
      await page.waitForTimeout(3000)
      await choose()
      record(`${name}-made`, await made)
      await until(() => s.runs().every(({ status }) => status !== 'running'), 'the answer', 40_000)
      await world.settle()
      record(`${name}-boards`, [ideaNames(world), await topbar(page).innerText()])
      await closeBoards(page)
      if (await page.locator('header .idea-pill').innerText() !== 'Main Idea') await goTo(s, 'Main Idea')
      await world.settle()
      saved(`${name}-saved`)
      record(`${name}-seen`, [await s.text(id), await topbar(page).innerText()])
    }
    const bring = async () => { await boards(page); await page.getByRole('button', { name: 'More board actions' }).click(); await page.getByRole('menuitem', { name: 'Import board' }).click() }
    await round('closed', c.slow, { canceled: true, filePaths: [] }, bring)
    await round('brought', c.second, { canceled: false, filePaths: [file] }, bring)
    await round('sent out', c.third, { canceled: false, filePath: world.at('files', 'out.eido') }, () => tileMenu(page, 'Main Idea', 'Export board'))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'boards-old-room-new-ai', area, ...both,
  async run(world, record) {
    const { s, page, save } = await asking(world, record)
    const shown = await drawn(page, 'image/jpeg')
    const preview = { id: 'p1', kind: 'image', name: 'page.html preview.jpg', mimeType: 'image/jpeg', dataUrl: `data:image/jpeg;base64,${shown.toString('base64')}`, size: shown.length, createdAt: STAMP, width: 64, height: 48 }
    await boardOf(world, page, 'Old room', {
      cards: [
        note('n1', 'Alpha', 'Voice one', 0, 0, { size: { width: 260, height: 300 }, assets: [preview, picture('p2', 'red.png', [220, 60, 50])], localHtmlPreview: { sourceId: 'source-1', name: 'page.html', status: 'ready', title: 'A page', assetId: 'p1' } }),
        note('n2', 'Beta', 'Voice two', 0, 340),
        ask('a1', 'Room', 420, 0, { size: { width: 480, height: 420 }, meta: { askV3: { standaloneParticipants: [{ id: 'default', model: 'openai/gpt-5.6-luna' }, { id: 'extra', model: 'google/gemini-3.7-flash' }], versions: [] } } }),
      ],
      connections: [wire('w1', 'n1', 'a1', { meta: { aiParticipant: { model: 'openai/gpt-5.6-luna' } } }), wire('w2', 'n2', 'a1', { meta: { aiParticipant: { model: 'google/gemini-3.7-flash' }, contextOrder: 1 } })],
    })
    await save('start')
    const [alpha, room] = ['Alpha', 'Room'].map((title) => idOf(save, title))
    record('assets', await s.card(alpha).ariaSnapshot())
    for (const step of ['red', 'page']) {
      await select(s, alpha)
      const remove = s.card(alpha).getByRole('button', { name: /^Remove/ })
      record(`${step}-offered`, await remove.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label'))))
      await atOnce(page, step === 'red' ? remove.last() : remove.first())
      await save(`${step}-removed`)
    }
    record('assets-gone', await s.card(alpha).ariaSnapshot())
    await dragCard(page, 'Room', 40, 60)
    await save('moved')
    await s.card(room).getByRole('combobox', { name: 'Model', exact: true }).press('Enter')
    const tabs = page.getByRole('radiogroup', { name: 'Provider' })
    await tabs.waitFor()
    await tabs.getByRole('radio', { name: 'Codex' }).click()
    record('codex-models', await page.getByRole('option').allInnerTexts())
    await page.getByRole('option').first().click()
    await save('other-ai')
    await page.keyboard.press('Escape')
    record('room', await s.card(room).ariaSnapshot())
    await undo(page)
    await save('move-undone')
    await redo(page)
    await save('move-again')
    await finish(world, record)
    await s.provider.stop()
  },
}]
