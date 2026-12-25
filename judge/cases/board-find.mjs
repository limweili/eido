import { mod } from '../lib/screens.mjs'
import {
  card, cardAt, clearSelection, closeBoards, closedState, connect, dock, dragCard, editBody, fitView, goToBoard, importBoard, note, onBoard,
  openBoard, outside, paste, pick, picked, readRows, shot, stillCamera, text, topbar, tracker, tray, undo,
} from '../lib/board.mjs'

const area = 'board'

export default [{
  id: 'board-search', area,
  async run(world, record) {
    let page = await openBoard(world)
    const save = tracker(world, record)
    const many = Array.from({ length: 30 }, (_, index) => note(`m${index}`, `Many ${index + 1}`, `The common word number ${index + 1}`, (index % 6) * 300, 700 + Math.floor(index / 6) * 200))
    await importBoard(world, page, 'Searched', {
      cards: [note('n1', 'Harbour plan', 'Ships leave at dawn', 0, 0), note('n2', 'Notes', 'The HARBOUR caf\u00e9 is open', 300, 0), note('n3', 'Other', 'Nothing here but na\u00efve words', 600, 0), mod('slider', 900, 0), ...many],
    })
    await save()
    const idea = [...readRows(world)].find(([key, { payload }]) => key.startsWith('idea ') && payload.name === 'Searched')[1].payload.id
    record('agent-note', await outside(world, 'search', [['card.create', { ideaId: idea, kind: 'note', body: 'Harbour words from an agent', position: { x: 1300, y: 0 } }]]))
    await cardAt(page, 'Harbour words from an agent').or(page.getByRole('group', { name: /Harbour words/ })).first().waitFor()
    await save('start')
    await page.keyboard.press('Control+f')
    const fieldOn = (view) => view.getByRole('searchbox', { name: 'Search this Board' }).or(view.getByRole('textbox', { name: 'Search this Board' })).first()
    const field = fieldOn(page)
    await field.waitFor()
    const list = page.getByRole('list', { name: 'Board search results' })
    const read = async (name) => {
      await page.waitForTimeout(500)
      const pages = page.getByRole('navigation', { name: 'Board search pages' })
      record(name, { results: await list.count() ? await list.getByRole('listitem').allInnerTexts() : [], labels: await list.count() ? await list.getByRole('button').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label'))) : [], pages: await pages.count() ? await pages.innerText() : '', view: await stillCamera(page) })
    }
    await read('empty')
    for (const words of ['harbour', 'HARBOUR', 'cafe', 'naive', 'warmth', 'harbour dawn', 'missing word', 'common word']) { await field.fill(words); await read(`find-${words}`) }
    record('many-screen', await shot(world))
    const next = page.getByRole('navigation', { name: 'Board search pages' }).getByRole('button').last()
    await next.click()
    await read('page-two')
    await field.fill('harbour')
    await read('before-filter')
    const creators = page.getByRole('radio').or(page.getByRole('combobox', { name: 'Created by' }))
    record('creators', await creators.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label') ?? item.textContent)))
    for (const name of ['AI-created', 'User-created', 'All']) {
      if (await page.getByRole('combobox', { name: 'Created by' }).count()) { await page.getByRole('combobox', { name: 'Created by' }).click(); await page.getByRole('option', { name, exact: true }).click() } else await page.getByRole('radio', { name, exact: true }).click()
      await read(`by-${name}`)
    }
    await list.getByRole('button').last().click()
    await read('opened')
    record('opened-picked', await picked(page))
    record('opened-screen', await shot(world))
    record('panel-after-opening', await field.count())
    if (!await field.count()) await page.keyboard.press('Control+f')
    await field.waitFor()
    const grip = page.getByRole('separator', { name: 'Resize Search panel' })
    await grip.focus()
    for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowRight', 'ArrowLeft']) await page.keyboard.press(key)
    record('panel-size', await grip.evaluate((element) => [element.getAttribute('aria-valuenow'), element.getAttribute('aria-valuemin'), element.getAttribute('aria-valuemax')]))
    await field.fill('harbour')
    await page.getByRole('button', { name: 'Clear search' }).click()
    await read('cleared')
    await field.fill('dawn')
    await field.press('Escape')
    await page.waitForTimeout(300)
    record('after-escape', [await field.count(), await field.count() ? await field.inputValue() : ''])
    if (await field.count()) await field.press('Escape')
    await save('end')
    await world.close()
    page = await openBoard(world)
    await page.keyboard.press('Control+f')
    await fieldOn(page).waitFor()
    record('panel-size-kept', await page.getByRole('separator', { name: 'Resize Search panel' }).getAttribute('aria-valuenow'))
    await save('restarted')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-playback', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Story', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 300, 0), note('n3', 'Gamma', 'Gamma body', 600, 0)] })
    await save()
    const panel = page.getByRole('group', { name: 'Playback' })
    const open = async () => { await topbar(page).getByRole('button', { name: 'Playback' }).click(); await panel.waitFor() }
    await open()
    record('empty', await panel.innerText())
    await page.keyboard.press('Escape')
    await dragCard(page, 'Alpha', 20, 160)
    await save('moved')
    await connect(page, 'Alpha', 'Beta')
    await save('joined')
    await editBody(page, 'Gamma')
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' more')
    await clearSelection(page)
    await save('typed')
    await pick(page, 'Gamma')
    await page.keyboard.press('Delete')
    await save('deleted')
    await dock(page, 'Add note').click()
    await save('added')
    await clearSelection(page)
    await fitView(page)
    const before = await stillCamera(page)
    const revision = JSON.stringify([...readRows(world)])
    await open()
    const place = panel.getByRole('progressbar')
    const scene = async (name) => {
      await page.waitForTimeout(700)
      const nodeFacts = (nodes) => nodes.map((node) => [(node.innerText || '').replace(/\s+/g, ' ').slice(0, 60), node.style.transform, node.className.replace(/react-flow__\S+/g, '').replace(/\s+/g, ' ').trim()]).sort()
      record(name, { at: await place.getAttribute('aria-label'), now: await place.getAttribute('aria-valuenow'), cards: await page.locator('.react-flow__node').evaluateAll(nodeFacts), wires: await page.locator('.react-flow__edge').count() })
    }
    await scene('opened')
    const total = Number(await place.getAttribute('aria-valuemax'))
    for (let index = total; index > 0; index--) await page.keyboard.press('ArrowLeft')
    await scene('at-start')
    record('start-screen', await shot(world))
    for (let index = 1; index <= total; index++) { await page.keyboard.press('ArrowRight'); await scene(`event-${index}`); record(`event-${index}-screen`, await shot(world)) }
    const bar = await panel.getByRole('slider').boundingBox()
    for (const part of [0, 0.5, 1]) {
      await page.mouse.click(bar.x + 1 + (bar.width - 2) * part, bar.y + bar.height / 2)
      await scene(`scrub-${part}`)
    }
    await panel.getByRole('combobox', { name: 'Playback speed' }).click()
    await page.getByRole('option', { name: '10\u00d7' }).click()
    await page.evaluate(() => document.activeElement?.blur())
    await page.keyboard.press('Space')
    await panel.getByRole('button', { name: 'Play', exact: true }).waitFor({ timeout: 60_000 })
    await scene('played')
    await page.keyboard.press('n')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Delete')
    await scene('keys-while-playing')
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    record('view-back', JSON.stringify(await stillCamera(page)) === JSON.stringify(before))
    await world.settle()
    record('nothing-saved', JSON.stringify([...readRows(world)]) === revision)
    await save('after')
    await undo(page)
    await save('undo-after')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-card-links', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Doomed', { cards: [note('d1', 'Lost', 'Lost body', 0, 0)] })
    await importBoard(world, page, 'Target', { cards: [note('t1', 'Goal', 'Goal body', 0, 0), note('t2', 'Far', 'Far body', 3000, 1800)] })
    await importBoard(world, page, 'Source', { cards: [note('s1', 'Start', 'Start body', 0, 0), note('s2', 'Away', 'Away body', 300, 0), note('s3', 'Gone', 'Gone body', 600, 0), note('s4', 'Links', 'Links:', 0, 260, { size: { width: 520, height: 300 } })] })
    await save()
    const copy = async (title) => {
      await clearSelection(page)
      await pick(page, title)
      await tray(page, 'Copy card link').click()
      await page.waitForTimeout(100)
      return (await world.clipboard())[0].value
    }
    const links = { same: await copy('Away'), gone: await copy('Gone') }
    record('source-links', links)
    await goToBoard(page, 'Target')
    links.other = await copy('Goal')
    await goToBoard(page, 'Doomed')
    links.lost = await copy('Lost')
    record('other-links', [links.other, links.lost])
    await goToBoard(page, 'Source')
    await pick(page, 'Gone')
    await page.keyboard.press('Delete')
    await save('card-gone')
    const panel = page.getByRole('dialog', { name: 'Boards' })
    await topbar(page).locator('.idea-pill').click()
    await panel.getByRole('button', { name: 'Board actions "Doomed"' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('dialog', { name: /^Delete "/ }).getByRole('button', { name: 'Delete', exact: true }).click()
    await closeBoards(page)
    await save('board-gone')
    await editBody(page, 'Links')
    await page.keyboard.press('Control+End')
    await paste(world, text(` [same](${links.same}) [gone](${links.gone}) [other](${links.other}) [lost](${links.lost}) [web](https://example.com/page?a=1)`))
    await clearSelection(page)
    await save('links-pasted')
    record('links-screen', await shot(world))
    const before = JSON.stringify([...readRows(world)])
    const link = (name) => cardAt(page, 'Links').getByRole('link', { name, exact: true }).first()
    const back = page.getByRole('button', { name: 'Back', exact: true })
    for (const [name, says] of [['same'], ['gone', "That card isn't in this Idea anymore."], ['lost', "Couldn't find that Idea."]]) {
      await link(name).click()
      if (says) { await page.getByText(says).waitFor(); record(`${name}-says`, says) }
      record(`${name}-view`, await stillCamera(page))
      record(`${name}-picked`, await picked(page))
      if (await back.count()) { await back.click(); record(`${name}-back`, await stillCamera(page)) }
    }
    await link('web').click()
    await link('web').click({ modifiers: ['Control'] })
    await page.waitForTimeout(300)
    record('sent-to-the-web-browser', world.desktop())
    record('still-the-app', [new URL(page.url()).protocol, world.electron.windows().length])
    await link('same').click({ modifiers: ['Control'] })
    record('same-with-control', await stillCamera(page))
    if (await back.count()) await back.click()
    await world.settle()
    record('nothing-saved', JSON.stringify([...readRows(world)]) === before)
    await stillCamera(page)
    await link('other').click()
    await onBoard(page, 'Target')
    await world.settle()
    await page.waitForTimeout(1500)
    record('other-view', await stillCamera(page))
    record('other-picked', await picked(page))
    await save('other-board-open')
    if (await back.count()) { await back.click(); await onBoard(page, 'Source'); await world.settle(); await page.waitForTimeout(1500); await fitView(page); record('other-back', [await topbar(page).locator('.idea-pill').innerText(), ...await stillCamera(page)]) }
    await save('end')
    await world.close()
    record('closed', closedState(world))
  },
}]
