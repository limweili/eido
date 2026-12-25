import { mod } from '../lib/screens.mjs'
import {
  boards, card, cardAt, clearSelection, closeBoards, closedState, dock, drag, fitView, history, importBoard, note, openBoard, openWire, pick, picked,
  readRows, shot, stillCamera, topbar, tracker, undo, wire,
} from '../lib/board.mjs'

const area = 'board'

const exactCameraOf = (page) => page.locator('.react-flow__viewport').evaluate((element) => { const { a, e, f } = new DOMMatrix(getComputedStyle(element).transform); return [a, e, f] })

export default [{
  id: 'board-thousand-cards', area,
  async run(world, record) {
    const page = await openBoard(world)
    page.setDefaultTimeout(30_000)
    const save = tracker(world, record)
    const cards = Array.from({ length: 1000 }, (_, index) => note(`c${index}`, `Card ${index + 1}`, `Words ${index + 1}`, (index % 40) * 300, Math.floor(index / 40) * 200))
    await importBoard(world, page, 'Large', { cards, connections: Array.from({ length: 200 }, (_, index) => wire(`w${index}`, `c${index * 4}`, `c${index * 4 + 1}`)) })
    await save()
    const saved = () => JSON.stringify([...readRows(world)])
    const before = saved()
    const overview = async () => {
      const out = page.getByRole('button', { name: 'Zoom Out' })
      while (await out.isEnabled()) await out.click()
      const [zoom, x, y] = await exactCameraOf(page)
      await page.mouse.move(640, 400)
      await page.mouse.wheel(x + 6000 * zoom - 640, y + 2500 * zoom - 380)
      await stillCamera(page)
    }
    await fitView(page)
    record('overview-screen', await shot(world))
    const place = async (x, y) => { const [zoom, left0, top0] = await exactCameraOf(page); const { left, top } = await page.locator('.react-flow').first().evaluate((element) => { const box = element.getBoundingClientRect(); return { left: box.left, top: box.top } }); return { x: left + left0 + x * zoom, y: top + top0 + y * zoom } }
    record('overview-view', await stillCamera(page))
    for (let step = 0; step < 5; step++) await page.getByRole('button', { name: 'Zoom In' }).click()
    record('closer-view', await stillCamera(page))
    await page.evaluate(() => document.activeElement?.blur())
    await page.keyboard.down('Space')
    await page.waitForTimeout(300)
    await drag(page, { x: 640, y: 400 }, { x: 700, y: 440 })
    await page.keyboard.up('Space')
    await shot(world)
    record('panned-view', await stillCamera(page))
    await page.mouse.move(640, 400)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -200)
    await page.keyboard.up('Control')
    await shot(world)
    record('zoomed-view', await stillCamera(page))
    await overview()
    for (const time of [1, 2, 3]) { await fitView(page); record(`fit-again-${time}`, await stillCamera(page)) }
    await overview()
    record('nothing-saved', saved() === before)
    const at = await place(6130, 2280)
    await page.mouse.click(at.x, at.y)
    await page.waitForTimeout(200)
    record('picked', await page.locator('.react-flow__node.selected').count() ? await picked(page) : 'none shown')
    await drag(page, at, { x: at.x + 20, y: at.y + 10 })
    await save('moved-from-overview')
    await undo(page)
    await save('moved-back')
    await clearSelection(page)
    await overview()
    const [from, to] = [await place(-250, -150), await place(1100, 740)]
    await drag(page, from, to)
    await page.waitForTimeout(300)
    record('marquee-screen', await shot(world))
    await page.keyboard.press('Delete')
    await page.waitForTimeout(500)
    const confirm = page.getByRole('dialog').getByRole('button', { name: /^Delete/ })
    record('asks-before-delete', await confirm.count())
    if (await confirm.count()) await confirm.first().click()
    await save('deleted-from-overview')
    let steps = 0
    while ((await history(page)).undo && steps < 60) { await undo(page); steps++ }
    record('undo-steps', steps)
    await save('all-back')
    await clearSelection(page)
    await overview()
    const target = await place(6130, 2280)
    await page.mouse.dblclick(target.x, target.y)
    await shot(world)
    record('flown-to-view', await stillCamera(page))
    record('flown-to-cards', await page.locator('.react-flow__node').evaluateAll((nodes) => nodes.filter((node) => { const { left, top, right, bottom } = node.getBoundingClientRect(); return right > 0 && bottom > 0 && left < innerWidth && top < innerHeight }).map((node) => node.getAttribute('aria-label')).sort()))
    record('flown-to-picked', await picked(page))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-looking-saves-nothing', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record, { countSaves: true })
    await importBoard(world, page, 'Looked at', {
      cards: [
        note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 300, 0), card('askAi', 'a1', 'Asker', 620, 0, { size: { width: 380, height: 300 } }), mod('slider', 1060, 0),
        { id: 'g1', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: '', position: { x: 0, y: 220 }, size: { width: 420, height: 280 } }, note('n3', 'Inside', 'Inside body', 40, 290, { groupId: 'g1' }),
      ],
      connections: [wire('w1', 'n2', 'a1')],
    })
    await save('start')
    for (const title of ['Alpha', 'Beta', 'Asker', 'SLIDER', 'Pile', 'Inside']) await pick(page, title)
    await page.keyboard.press('Control+a')
    await clearSelection(page)
    await save('picking')
    await boards(page)
    await closeBoards(page)
    await save('board-list')
    for (const name of ['Search', 'Highlights', 'Playback']) { await topbar(page).getByRole('button', { name }).click(); await page.waitForTimeout(250); await page.keyboard.press('Escape'); await page.waitForTimeout(250); const close = page.getByRole('button', { name: 'Close', exact: true }); if (await close.count()) await close.first().click(); await save(name) }
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await topbar(page).getByRole('button', { name: 'Settings', exact: true }).click()
    for (const name of ['Ask AI', 'Other apps', 'Board', 'Diagnostics', 'General']) await settings.getByRole('navigation').getByRole('button', { name, exact: true }).click()
    for (const theme of ['Dark', 'Light', 'System']) await settings.getByRole('radio', { name: theme }).click()
    await settings.getByRole('button', { name: 'Done', exact: true }).click()
    await save('settings-and-theme')
    for (const [title, button] of [['Asker', 'Context'], ['SLIDER', 'Mod context'], ['SLIDER', 'Mod settings'], ['SLIDER', 'Mod colour'], ['Alpha', 'Card colour'], ['Pile', 'Details']]) {
      await clearSelection(page)
      await pick(page, title)
      await cardAt(page, title).getByRole('button', { name: button, exact: true }).press('Enter')
      await page.waitForTimeout(250)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
      await page.keyboard.press('Escape')
      await save(`${title}-${button}`)
    }
    await clearSelection(page)
    await openWire(page, 0)
    await page.keyboard.press('Escape')
    await dock(page, 'Add Mod').click()
    await page.keyboard.press('Escape')
    await save('wire-and-library')
    await fitView(page)
    await page.mouse.move(640, 640)
    await page.mouse.wheel(0, 200)
    await page.waitForTimeout(9000)
    await save('idle')
    record('history', await history(page))
    await save('end')
    await world.close()
    record('closed', world.dump())
    await openBoard(world)
    await world.page.waitForTimeout(3000)
    await save('reopened')
    await world.close()
    record('closed-again', world.dump())
  },
}]
