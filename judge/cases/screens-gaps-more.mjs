import { scene, until } from '../lib/ai-runs.mjs'
import { tileMenu } from '../lib/board.mjs'
import { chooseAi, claude, codex, localAis } from '../lib/ai-runs-local.mjs'
import { begin, boardFile, boardRests, button, card, finish, fit, focused, mixedBoard, nextFrames, note, openBoards, pasteText, placeOf, run as runOf, savedRows, solidPng, stillView, topbar, until as wait, wire, zoomTo } from '../lib/screens.mjs'
import { AT, head, view } from '../lib/screens-gaps.mjs'

const area = 'screens'

export default [{
  id: 'screens-far-wired-resize', area,
  async run(world, record) {
    const board = boardFile('wired', 'Wired', {
      cards: [note('west', 0, 300, 'West', { title: 'West', size: { width: 500, height: 400 } }), note('middle', 900, 300, 'Middle', { title: 'Middle', size: { width: 500, height: 400 } }), note('east', 1800, 300, 'East', { title: 'East', size: { width: 500, height: 400 } })],
      connections: [wire('w-1', 'west', 'middle'), wire('w-2', 'middle', 'east', { polarity: 'pushesAgainst' }), wire('w-3', 'west', 'east', { strength: 'weak' })],
    })
    const { page, press } = await begin(world, record, { board })
    const shape = () => savedRows(world, 'card').map(({ saved }) => saved).filter(({ title }) => title === 'Middle').map(({ position, size }) => ({ position, size }))[0]
    const first = JSON.stringify(shape())
    for (const zoom of [0.3, 0.42, 0.5]) {
      await view(page, 1150, 500, zoom)
      await boardRests(page)
      const middle = await placeOf(page, 1150, 330)
      await page.mouse.click(middle.x, middle.y)
      await wait(async () => await page.locator('.react-flow__node.selected').count() === 1, 'the Card to be chosen')
      await nextFrames(page)
      const from = await placeOf(page, 1400, 700)
      const to = await placeOf(page, 1560, 860)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 })
      await page.mouse.move(to.x, to.y, { steps: 5 })
      await nextFrames(page)
      record(`held-${zoom}`, await world.screen())
      await page.mouse.up()
      await wait(() => JSON.stringify(shape()) !== first, 'the new size to be saved')
      await world.settle()
      await page.mouse.move(5, 300)
      await boardRests(page)
      record(`sized-${zoom}`, shape())
      record(`sized-${zoom}-seen`, await world.screen())
      for (let more = 0; more < 30 && JSON.stringify(shape()) !== first; more++) { await press('Control+z'); await world.settle() }
      record(`back-${zoom}`, JSON.stringify(shape()) === first)
      await press('Escape')
    }
    await finish(world, record)
  },
}, {
  id: 'screens-local-room-context', area,
  async run(world, record) {
    const local = localAis(world, { install: ['claude', 'codex'] })
    const s = await scene(world, { width: 1300, height: 1000 })
    await s.open()
    const { page } = s
    const c = await s.cards({ facts: { at: [0, 0], body: 'The first facts.' }, more: { at: [0, 320], body: 'More facts.' }, third: { at: [0, 640], body: 'Third facts.' }, room: { at: [420, 0], kind: 'askAi' } })
    await s.wire([c.facts, c.room], [c.more, c.room], [c.third, c.room])
    const context = page.getByRole('dialog', { name: 'Context' })
    await chooseAi(s, c.room, 'Claude Code')
    const picker = page.locator('.e-model-picker__popover')
    const seat = s.card(c.room).getByRole('combobox', { name: /^Model/ })
    await seat.last().click()
    await picker.waitFor()
    await picker.getByRole('radio', { name: 'OpenRouter' }).click({ force: true })
    await world.settle()
    record('service-without-a-key', (await picker.innerText()).split('\n'))
    await picker.getByRole('dialog').getByRole('button').click()
    await page.getByRole('dialog').last().waitFor()
    await world.settle()
    record('asked-for-the-key', { words: (await page.getByRole('dialog').last().innerText()).split('\n'), focus: await focused(page), picker: await picker.count() })
    await s.dismiss()
    const peek = async (name) => {
      await s.show(c.room)
      await s.card(c.room).getByRole('button', { name: 'Context', exact: true }).evaluate((element) => element.click())
      await context.waitFor()
      await until(async () => !/Checking/.test(await context.innerText()), 'the context to be read')
      await world.settle()
      const read = async (part) => record(`${name}-${part}`, { words: (await context.innerText()).split('\n'), roles: (await context.ariaSnapshot()).split('\n') })
      await read('overview')
      const items = context.locator('.context-item__disclosure')
      for (let index = 0; index < await items.count(); index++) await items.nth(index).evaluate((element) => element.getAttribute('aria-expanded') === 'false' && element.click())
      await world.settle()
      await read('opened')
      await context.getByRole('radio', { name: 'Prompt' }).click({ force: true })
      await world.settle()
      await read('prompt')
      const speakers = context.locator('.room-speaker-tabs').getByRole('radio')
      for (let index = 0; index < await speakers.count(); index++) { await speakers.nth(index).click({ force: true }); await world.settle(); await read(`speaker-${index}`) }
      await page.keyboard.press('Escape')
      await context.waitFor({ state: 'detached' })
    }
    const ask = async (name, words, count) => {
      const before = local.runs().length
      await s.show(c.room)
      await s.box(c.room).fill(words)
      await s.box(c.room).press('Escape')
      await s.box(c.room).press('Enter')
      await local.count(before + count)
      await s.idle(c.room)
      await world.settle()
      record(name, { words: await s.text(c.room), runs: local.runs(before).length })
    }
    await s.box(c.room).fill('Alone at first')
    await peek('alone')
    local.turn('claude', ...claude.says('Claude is alone.'))
    await ask('alone-asked', 'Who is here?', 1)
    await peek('alone-answered')
    await s.card(c.room).getByRole('button', { name: 'Add files or AI' }).evaluate((element) => element.click())
    record('add-menu', await page.getByRole('menuitem').allInnerTexts())
    await page.getByRole('menuitem', { name: /^Claude/ }).first().click()
    await seat.last().click()
    await picker.waitFor()
    await picker.getByRole('radio', { name: 'Codex' }).click({ force: true })
    await picker.getByRole('option', { name: 'GPT Fast' }).click()
    await picker.waitFor({ state: 'detached' })
    await world.settle()
    record('seats', (await s.card(c.room).ariaSnapshot()).split('\n'))
    await s.box(c.room).fill('A first draft')
    await peek('new')
    local.turn('claude', ...claude.says('Claude has read it.'))
    await ask('claude-asked', '@Claude What do you see?', 1)
    await peek('one-answered')
    await s.edit([['card.update-content', { cardId: c.facts, body: 'The facts have changed.' }]])
    await world.settle()
    await peek('one-changed')
    local.turn('codex', ...codex.says('Codex has read it.'))
    await ask('codex-asked', '@Codex And you?', 1)
    await peek('both-answered')
    await s.edit([['card.update-content', { cardId: c.more, body: 'More has changed.' }], ['card.update-content', { cardId: c.third, body: 'Third has changed.' }]])
    await s.box(c.room).fill('@Claude Look again')
    await world.settle()
    await peek('draft-to-one')
    await s.box(c.room).fill('')
    await s.finish()
  },
}, {
  id: 'screens-last-corners', area,
  async run(world, record) {
    const file = mixedBoard()
    file.board.outputs[0].versions[1].sourceContext = { version: 1, sources: [['plan', 'Plan'], ['risk', 'Risk']].map(([cardId, label]) => ({ cardId, label, kind: 'note', hash: 'older' })) }
    const other = boardFile('other', 'Other board', { cards: [note('o1', 0, 0, 'Here now', { title: 'Here' })] })
    const { page, press, snap } = await begin(world, record, { boards: [other, file] })
    const summary = card(page, /^Result: Summary/)
    await view(page, 1510, 240)
    await summary.click(head)
    const changed = summary.getByRole('button', { name: /Source changed/ })
    await changed.click()
    const items = page.getByRole('dialog', { name: 'Source changed' }).getByRole('menuitem')
    record('changed-sources', await items.allInnerTexts())
    await items.first().click()
    await stillView(page)
    await world.settle()
    record('went-to-source', { chosen: await page.locator('.react-flow__node.selected').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label'))), focus: await focused(page), badge: await changed.count() })
    await press('Escape')
    const line = page.locator('.react-flow__edgelabel-renderer button').first()
    for (const turn of ['opened', 'closed', 'opened-again']) {
      await line.evaluate((element) => element.click())
      await world.settle()
      record(`line-${turn}`, await page.getByRole('dialog').allInnerTexts())
    }
    await press('Escape')
    await fit(page)
    await page.mouse.move(640, 700)
    const before = new Set(savedRows(world, 'card').map(({ id }) => id))
    const png = solidPng(40, 30, [20, 120, 90]).toString('base64')
    const paste = async (name, files) => {
      await page.evaluate((given) => {
        const transfer = new DataTransfer()
        for (const { type, data } of given) transfer.items.add(new File([Uint8Array.from(atob(data), (one) => one.charCodeAt(0))], '', { type }))
        document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
      }, files)
      await world.settle()
      record(name, { cards: savedRows(world, 'card').filter(({ id }) => !before.has(id)).length, files: savedRows(world, 'logical-asset').map(({ saved }) => [saved.name, saved.kind, saved.mimeType, saved.width, saved.height]) })
    }
    await paste('unnamed-pictures', [{ type: 'image/png', data: png }, { type: 'image/png', data: png }])
    await paste('unnamed-pdf', [{ type: 'application/pdf', data: Buffer.from('%PDF-1.4').toString('base64') }])
    await paste('large-files', [60_000, 1_600_000].map((size) => ({ type: 'application/pdf', data: Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(size, 32)]).toString('base64') })))
    record('sizes-shown', (await page.locator('.react-flow__node').allInnerTexts()).join('\n').split('\n').filter((line) => /\d (B|KB|MB)\b/.test(line)))
    await paste('unnamed-others', [{ type: 'text/plain', data: Buffer.from('words').toString('base64') }])
    await press('Escape')
    const ideas = Object.fromEntries(savedRows(world, 'idea').map(({ id, saved }) => [saved.name, id]))
    const here = savedRows(world, 'card').find(({ saved }) => saved.title === 'Here').id
    const name = Object.keys(ideas).find((one) => !['Other board', 'Main Idea'].includes(one))
    await pasteText(world, `[over there](eido://app/?idea=${ideas['Other board']}&card=${here})`)
    await press('Escape')
    await world.settle()
    await page.getByRole('link', { name: 'over there' }).first().evaluate((element) => element.click())
    await topbar(page).getByRole('button', { name: 'Other board' }).waitFor()
    await page.locator('.card-link-target').waitFor({ state: 'detached' })
    await stillView(page)
    record('back-offered', await button(page, 'Back').count())
    await openBoards(page)
    await tileMenu(page, name, 'Delete')
    await button(page.getByRole('dialog', { name: /^Delete "/ }), 'Delete').click()
    await wait(() => !savedRows(world, 'idea').some(({ saved }) => saved.name === name && !saved.deletedAt), 'the Board to be deleted')
    await press('Escape')
    await world.settle()
    record('back-after-the-delete', await button(page, 'Back').count())
    if (await button(page, 'Back').count()) {
      await button(page, 'Back').click()
      record('back-says', await page.getByText("Couldn't find that Idea.").waitFor().then(() => 'shown'))
      await snap('no-way-back')
    }
    await finish(world, record)
  },
}, {
  id: 'screens-heavy-pressed', area,
  async run(world, record) {
    const long = (word, count) => Array.from({ length: count }, (_, index) => `${word}${index % 97}`).join(' ')
    const spot = (index) => ({ x: (index % 4) * 460, y: Math.floor(index / 4) * 340 })
    const cards = Array.from({ length: 16 }, (_, index) => {
      const { x, y } = spot(index)
      const id = `c${index}`
      return index % 2 ? { id, kind: 'result', title: `Result ${index}`, blocks: [], position: { x, y }, size: { width: 420, height: 300 } } : note(id, x, y, long(`part${index}-`, 9_000), { title: `Note ${index}`, size: { width: 420, height: 300 } })
    })
    const outputs = cards.filter(({ kind }) => kind === 'result').map(({ id }) => ({ id: `o-${id}`, resultCardId: id, chosenVersionId: `v-${id}`, versions: [{ id: `v-${id}`, number: 1, text: long(`answer-${id}-`, 9_000), createdAt: AT, fromRunId: `r-${id}` }] }))
    const runs = outputs.map(({ versions: [one] }) => runOf(one.fromRunId, one.id))
    const { page, press } = await begin(world, record, { board: boardFile('web', 'Heavy answers', { cards, connections: [], outputs, runs }) })
    await fit(page)
    await zoomTo(page, 0.6)
    await boardRests(page)
    const state = () => page.locator('.react-flow__node').evaluateAll((all) => all.map((one) => [one.dataset.id.split('-').at(-1).slice(0, 2), one.classList.contains('selected'), /transition|loading/.test(one.className)]).filter(([, chosen, waiting]) => chosen || waiting).map(([, ...rest]) => rest))
    const pressed = async (index) => { const { x, y } = spot(index); const place = await placeOf(page, x + 200, y + 15); await page.mouse.click(place.x, place.y) }
    const seen = async (name) => {
      await world.settle()
      await wait(async () => (await state()).every(([, waiting]) => !waiting), 'the Card to be ready', 5_000).catch(() => undefined)
      record(name, { state: await state(), chosen: await page.locator('.react-flow__node.selected').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label'))) })
      record(`${name}-seen`, await world.screen())
    }
    for (const index of [4, 5, 9, 10, 6]) { await pressed(index); await seen(`pressed-${index}`) }
    for (const index of [5, 6, 9, 10]) await pressed(index)
    await seen('pressed-in-a-row')
    await pressed(9)
    await press('Escape')
    await seen('pressed-and-left')
    await finish(world, record)
  },
}]
