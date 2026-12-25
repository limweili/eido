import { answers, begin, boardFile, both, button, card, chat, finish, focused, note, run, solidPng, until } from '../lib/screens.mjs'
import { AT, head, lines, seedKeys, view } from '../lib/screens-gaps.mjs'

const area = 'screens'
const LONG = Array.from({ length: 40 }, (_, index) => `Point ${index + 1} of a long question.`).join(' ')
const turn = (id, role, text, more = {}) => ({ id, role, text, createdAt: AT, ...more })
const lately = (id, text, participantId, model, more = {}) => turn(id, 'assistant', text, { participantId, model, provider: 'openrouter', ...more })
const thread = (messages) => ({ activeVersionId: 'v1', versions: [{ id: 'v1', number: 1, createdAt: AT, messages, sourceContext: { version: 1, sources: [] } }] })
const paste = (field, files, text = '') => field.evaluate((element, [list, words]) => {
  const transfer = new DataTransfer()
  if (words) transfer.setData('text/plain', words)
  for (const [name, type, data] of list) transfer.items.add(new File([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], name, { type }))
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer })
  element.dispatchEvent(event)
  return event.defaultPrevented
}, [files.map(([name, type, bytes]) => [name, type, Buffer.from(bytes).toString('base64')]), text])

export default [{
  id: 'screens-ask-composer', area, seedRoot: seedKeys('openrouter'),
  async run(world, record) {
    const [luna, five] = ['openai/gpt-5.6-luna', 'openai/gpt-5']
    const seats = ['Second', 'Third', 'Fourth', 'Fifth'].map((_, index) => ({ id: `seat-${index}`, model: index % 2 ? five : luna, provider: 'openrouter' }))
    const talk = [turn('q1', 'user', 'First question for all'), lately('a1', 'First **answer** with a point', 'default', five, { replyTo: { id: 'q1' } }), lately('a2', 'Second answer', 'seat-0', luna, { replyTo: { id: 'q1' } })]
    for (let index = 0; index < 8; index++) talk.push(turn(`m${index}`, 'user', `Later question ${index}`), lately(`n${index}`, `Later answer ${index}. ${'More words. '.repeat(20)}`, 'default', five, { replyTo: { id: `m${index}` } }))
    talk.push(turn('late', 'user', 'Back to the first answer', { replyTo: { id: 'a1' } }), lately('last', 'About the first again', 'seat-1', five, { replyTo: { id: 'a1' } }))
    const board = boardFile('web', 'Typing', {
      cards: [
        note('fact', 0, 0, 'A fact to drop', { title: 'Fact' }), note('empty', 0, 260, '', { title: 'Empty' }),
        { id: 'Report', kind: 'result', title: 'Report', blocks: [], position: { x: 380, y: 0 }, size: { width: 380, height: 460 } },
        { id: 'Room', kind: 'askAi', title: 'Room', model: five, blocks: [{ id: 'b-room', text: '' }], position: { x: 800, y: 0 }, size: { width: 420, height: 460 }, meta: { askV3: { standaloneParticipants: seats, ...thread(talk) } } },
        { id: 'Solo', kind: 'askAi', title: 'Solo', model: five, blocks: [{ id: 'b-solo', text: '' }], position: { x: 1260, y: 0 }, size: { width: 420, height: 460 }, meta: { askV3: thread([turn('p1', 'user', LONG), turn('p2', 'assistant', 'A short answer.', { model: five, provider: 'openrouter' })]) } },
      ], connections: [],
      outputs: [{ id: 'out', resultCardId: 'Report', chosenVersionId: 'r1', versions: [{ id: 'r1', number: 1, text: 'The report', createdAt: AT, fromRunId: 'run-r1' }] }], runs: [run('run-r1', 'r1', { askAiCardId: 'none', usedCardIds: [], usedConnectionIds: [] })],
    })
    const { page, snap, step, press } = await begin(world, record, { board, dark: true, width: 1800, height: 800 })
    await view(page, 640, 260, 1)
    const at = (name) => card(page, new RegExp(`^(Ask AI|Result|Note): ${name}(,|$)`)).first()
    const [room, solo, report] = [at('Room'), at('Solo'), at('Report')]
    await view(page, 840, 230, 1)
    const field = (it) => it.getByRole('textbox', { name: 'Ask AI' })
    const rests = async (count) => { await until(() => world.network.filter(chat).length >= count, `${count} requests`); await until(async () => !await page.getByRole('button', { name: 'Stop', exact: true }).count(), 'the answers to end', 30_000); await world.settle() }
    await snap('opened', both)
    record('opened-room', await lines(room))
    record('opened-solo', await lines(solo))
    await step('prompt-opened', () => solo.getByRole('button', { name: /expand|show|more/i }).first().click())
    await step('prompt-closed', () => solo.getByText('Point 1 of a long', { exact: false }).first().click())
    await room.click(head)
    const stage = room.locator('.ask-thread').first().locator('..')
    const place = () => stage.evaluate((element) => [Math.round(element.scrollTop), Math.round(element.scrollHeight - element.clientHeight)])
    record('room-place', await place())
    const line = room.locator('button.ask-reply-line').first()
    record('reply-lines', await room.locator('button.ask-reply-line').allInnerTexts())
    await line.scrollIntoViewIfNeeded()
    await step('reply-line-pressed', () => line.click())
    record('reply-line-went', [await place(), await focused(page)])
    const latest = button(room, 'Jump to latest')
    if (await latest.count()) await step('latest', () => latest.click())
    record('latest-place', [await place(), await focused(page)])
    const more = button(room, 'More AIs')
    if (await more.count()) {
      await step('roster', () => more.click(), both)
      const names = page.getByRole('dialog', { name: 'AIs' })
      await step('roster-picked', () => names.locator('.ask-face-trigger').first().click())
      record('roster-draft', await field(room).inputValue())
    }
    const faces = room.locator('.ask-face-trigger')
    for (const start of ['', 'Hello', 'Hello @', 'Hello @g', '@all']) {
      await field(room).fill(start)
      await press('Escape')
      await faces.first().click()
      const once = await field(room).inputValue()
      await faces.first().click()
      record(`face-pressed-after-${start || 'nothing'}`, [once, await field(room).inputValue(), await focused(page)])
    }
    await field(room).fill('')
    await field(solo).click()
    const typed = async (name, start, ...keys) => {
      await field(solo).fill(start)
      const seen = []
      for (const key of keys) { if (key.length > 1 && /^(Shift|Arrow|Home|End|Control)/.test(key)) await press(key); else await page.keyboard.type(key); seen.push(await field(solo).inputValue()) }
      await world.settle()
      record(`list-${name}`, [...seen, await field(solo).evaluate((element) => [element.selectionStart, element.selectionEnd])])
    }
    await typed('numbers', '1. one', 'Shift+Enter', 'two', 'Shift+Enter', 'Shift+Enter', 'after')
    await typed('brackets', '  9) nine', 'Shift+Enter', 'ten')
    await typed('bullets', '- a', 'Shift+Enter', 'b', 'Shift+Enter', 'Shift+Enter')
    await typed('stars', 'Intro\n* a', 'Shift+Enter', 'b')
    await typed('middle', '1. onetwo', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'Shift+Enter')
    await typed('plain', 'plain', 'Shift+Enter', 'next')
    await field(solo).fill('')
    const png = solidPng(24, 16, [200, 60, 40])
    const files = async (name) => { await world.settle(); record(name, await lines(solo.locator('.ask-composer-dock'))) }
    record('paste-stopped-1', await paste(field(solo), [['one.png', 'image/png', png]]))
    await files('pasted-picture')
    record('paste-stopped-2', await paste(field(solo), [['cells.png', 'image/png', png]], 'A1 B1'))
    await files('pasted-cells')
    record('paste-stopped-3', await paste(field(solo), [['two.png', 'image/png', png]], 'two.png'))
    await files('pasted-named-file')
    record('paste-stopped-4', await paste(field(solo), [['notes.txt', 'text/plain', Buffer.from('words')]]))
    await files('pasted-text-file')
    record('paste-stopped-5', await paste(field(solo), [['broken.png', 'image/png', Buffer.from('no picture')], ['empty.png', 'image/png', Buffer.alloc(0)]]))
    await files('pasted-broken')
    record('paste-stopped-6', await paste(field(solo), Array.from({ length: 31 }, (_, index) => [`many-${index}.png`, 'image/png', png])))
    await files('pasted-many')
    await snap('files-in-the-draft', both)
    await page.evaluate(() => { window.judgePicked = 0; HTMLInputElement.prototype.click = function () { window.judgePicked++ } })
    await button(solo, 'Add files or AI').click()
    await page.getByRole('menuitem', { name: 'Attach images or PDFs' }).click()
    record('file-window-asked', await page.evaluate(() => window.judgePicked))
    await solo.locator('input[type=file]').first().setInputFiles([{ name: 'paper.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF') }])
    await files('picked-pdf')
    world.reply(chat, answers('Seen the files.'))
    await field(solo).fill('What is in these?')
    await press('Enter')
    await rests(1)
    await snap('files-sent')
    await files('files-gone')
    const drop = async (name, source, onto) => {
      const middle = async (scope) => { const box = await scope.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } }
      const [from, to] = [await middle(at(source).locator('.react-flow__handle.source').last()), await middle(onto)]
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 12 })
      await page.mouse.up()
      await world.settle()
      record(name, await lines(report))
      await snap(`${name}-seen`)
    }
    await press('Escape', 'Escape')
    await drop('dropped-on-reply', 'Fact', report.locator('[data-reply-target="true"]'))
    await report.click(head)
    const follow = report.getByRole('textbox', { name: /follow-up/ })
    await drop('dropped-twice', 'Fact', follow)
    await drop('dropped-empty', 'Empty', follow)
    world.reply(chat, answers('With the fact.'))
    await follow.fill('Use the fact')
    await follow.press('Enter')
    await rests(2)
    await snap('reply-sent')
    record('reply-sent-lines', await lines(report))
    await field(room).fill('@all To everyone')
    for (let index = 0; index < 4; index++) world.reply(chat, answers('The same from all.'))
    await press('Escape')
    await field(room).press('Enter')
    await rests(6)
    record('room-asked', await lines(room))
    record('asked', world.network.filter(chat).map(({ body }) => JSON.stringify(body)).sort())
    await finish(world, record)
  },
}]
