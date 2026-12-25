import {
  box, card, cardAt, clearSelection, closedState, dock, drag, dragCard, editBody, fitView, history, importBoard, marquee, middle, note, openBoard,
  pick, picked, redo, shot, tracker, tray, undo,
} from '../lib/board.mjs'

const area = 'board'
const handle = (page, title, corner) => cardAt(page, title).getByRole('button', { name: `Resize card from ${corner}` })

async function resize(page, title, corner, dx, dy) {
  const from = await middle(handle(page, title, corner))
  await drag(page, from, { x: from.x + dx, y: from.y + dy })
}

const four = () => [note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 320, 0), note('n3', 'Gamma', 'Gamma body', 0, 240), note('n4', 'Delta', 'Delta body', 640, 240)]

export default [{
  id: 'board-move-cards', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Moves', { cards: four() })
    await save()
    await dragCard(page, 'Alpha', 3, 2)
    await save('below-threshold')
    record('below-threshold-history', await history(page))
    await dragCard(page, 'Alpha', 60, 90)
    await save('moved-once')
    await clearSelection(page)
    const [first, last] = [await box(cardAt(page, 'Alpha')), await box(cardAt(page, 'Gamma'))]
    await marquee(page, { x: first.x - 40, y: first.y - 30 }, { x: (await box(cardAt(page, 'Beta'))).x + 60, y: last.y + 60 })
    record('marquee-picked', await picked(page))
    record('marquee-screen', await shot(world))
    await dragCard(page, 'Beta', 50, -70)
    await save('moved-three')
    record('moved-three-picked', await picked(page))
    await pick(page, 'Beta', 'Shift')
    record('shift-picked', await picked(page))
    await pick(page, 'Delta', 'Control')
    record('control-picked', await picked(page))
    await dragCard(page, 'Delta', -40, 30)
    await save('moved-changed-set')
    await clearSelection(page)
    record('moved-screen', await shot(world))
    record('moved-history', await history(page))
    for (const name of ['undo-1', 'undo-2', 'undo-3']) { await undo(page); await save(name) }
    record('undone-history', await history(page))
    for (const name of ['redo-1', 'redo-2', 'redo-3']) { await redo(page); await save(name) }
    record('redone-history', await history(page))
    await dragCard(page, 'Gamma', 80, 40, { hold: true })
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await save('drag-blurred')
    await page.mouse.up()
    await save('drag-after-blur')
    await clearSelection(page)
    await dragCard(page, 'Gamma', 30, 30, { hold: true })
    await page.evaluate(() => document.elementFromPoint(640, 400).dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 })))
    await page.mouse.up()
    await save('drag-cancelled')
    record('drag-history', await history(page))
    await dock(page, 'Move').click()
    await dragCard(page, 'Delta', 40, 40)
    await save('drag-in-move-mode')
    await dock(page, 'Select').click()
    await world.close()
    record('closed', closedState(world))
    await openBoard(world)
    record('restart-history', await history(world.page))
    await save('restarted')
    await world.page.keyboard.press('Control+z')
    await save('undo-after-restart')
    await fitView(world.page)
    record('restart-screen', await shot(world))
    await world.close()
  },
}, {
  id: 'board-resize-cards', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Sizes', {
      cards: [
        note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta has no size yet. '.repeat(20), 420, 0, { size: undefined }),
        card('group', 'g1', 'Pair', -40, 260, { size: { width: 640, height: 280 }, compressionPrompt: 'Short' }), note('n3', 'Gamma', 'Inside', 0, 320, { groupId: 'g1' }),
        card('title', 't1', undefined, 760, 300, { blocks: [{ id: 'bt', text: 'Banner' }], size: { width: 320, height: 82 } }),
      ],
    })
    await save('opened')
    await pick(page, 'Alpha')
    for (const [corner, dx, dy] of [['top left', -40, -30], ['top right', 30, 20], ['bottom left', 20, 40], ['bottom right', 50, 60], ['bottom right', -600, -600]]) {
      await resize(page, 'Alpha', corner, dx, dy)
      await save(`drag-${corner.replace(' ', '-')}${dx < -500 ? '-too-small' : ''}`)
    }
    for (const [corner, key] of [['bottom right', 'ArrowRight'], ['bottom right', 'Shift+ArrowDown'], ['top left', 'ArrowLeft'], ['top left', 'ArrowDown']]) {
      await handle(page, 'Alpha', corner).focus()
      await page.keyboard.press(key)
      await save(`key-${corner.replace(' ', '-')}-${key}`)
    }
    record('resized-screen', await shot(world))
    for (let index = 1; index <= 4; index++) { await undo(page); await save(`undo-${index}`) }
    for (let index = 1; index <= 2; index++) { await redo(page); await save(`redo-${index}`) }
    await clearSelection(page)
    await pick(page, 'Beta')
    await resize(page, 'Beta', 'bottom right', 30, 20)
    await save('unsized-card')
    await clearSelection(page)
    await pick(page, 'Pair')
    await resize(page, 'Pair', 'top left', -30, -20)
    await save('group-top-left')
    await resize(page, 'Pair', 'bottom right', -90, 40)
    await save('group-bottom-right')
    await undo(page)
    await save('group-undo')
    await clearSelection(page)
    const before = await history(page)
    const banner = await box(cardAt(page, 'Banner'))
    await page.mouse.click(banner.x + 6, banner.y + banner.height / 2)
    await page.locator('.title-card-resize-handle').first().waitFor()
    const grips = page.locator('.title-card-resize-handle')
    const corner = await grips.evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 })).sort((a, b) => b.x + b.y - a.x - a.y)[0])
    await drag(page, corner, { x: corner.x - 40, y: corner.y + 30 }, { steps: 2 })
    await save('title-resized')
    record('title-history', [before, await history(page)])
    record('title-screen', await shot(world))
    await undo(page)
    await save('title-undo-once')
    await clearSelection(page)
    await pick(page, 'Alpha')
    const at = await middle(handle(page, 'Alpha', 'bottom right'))
    await drag(page, at, { x: at.x + 44, y: at.y + 22 }, { hold: true })
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await save('resize-blurred')
    await page.mouse.up()
    await save('resize-after-blur')
    const again = await middle(handle(page, 'Alpha', 'bottom right'))
    await drag(page, again, { x: again.x + 15, y: again.y + 25 }, { hold: true })
    await handle(page, 'Alpha', 'bottom right').evaluate((element) => element.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, cancelable: true, pointerId: 1 })))
    await save('resize-cancelled')
    await page.mouse.up()
    await save('resize-after-cancel')
    record('history', await history(page))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-undo-steps', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Undo', { cards: four() })
    await save()
    await dragCard(page, 'Alpha', 40, 60)
    await save('move')
    await pick(page, 'Beta')
    await tray(page, 'Duplicate').click()
    await save('duplicate')
    await clearSelection(page)
    await pick(page, 'Delta')
    await page.keyboard.press('Delete')
    await save('delete')
    await editBody(page, 'Gamma')
    await page.keyboard.insertText('Typed ')
    await page.keyboard.press('Control+z')
    record('undo-in-editor', await cardAt(page, 'Gamma').textContent())
    await page.keyboard.insertText('Kept ')
    await clearSelection(page)
    await save('text-typed')
    await pick(page, 'Gamma')
    await cardAt(page, 'Gamma').getByRole('button', { name: 'Card colour' }).click()
    await page.locator('.card-color-popover').getByRole('radio', { name: 'Blue' }).click()
    await page.keyboard.press('Escape')
    await clearSelection(page)
    await save('colour')
    await pick(page, 'Gamma')
    await tray(page, 'Send back').click()
    await tray(page, 'Bigger text').click()
    await clearSelection(page)
    await save('layer-and-size')
    await page.keyboard.press('Control+z')
    await save('undo-key')
    await undo(page)
    await save('undo-button')
    await page.keyboard.press('Meta+z')
    await save('undo-meta')
    record('undone', await history(page))
    record('undone-screen', await shot(world))
    await page.keyboard.press('Control+Shift+z')
    await save('redo-shift')
    await page.keyboard.press('Control+y')
    await save('redo-y')
    await redo(page)
    await save('redo-button')
    record('redone', await history(page))
    await page.keyboard.press('Control+z')
    await save('undo-again')
    await page.locator('header').getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('dialog').first().waitFor()
    await page.keyboard.press('Control+z')
    await save('undo-in-dialog')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').first().waitFor({ state: 'detached' })
    await page.keyboard.press('Control+Alt+z')
    await save('undo-with-alt')
    await dragCard(page, 'Beta', -30, 50)
    await save('new-edit')
    record('redo-cleared', await history(page))
    await clearSelection(page)
    await pick(page, 'Alpha')
    const corner = cardAt(page, 'Alpha').getByRole('button', { name: 'Resize card from bottom right' })
    for (let index = 0; index < 105; index++) { await corner.focus(); await page.keyboard.press(index % 2 ? 'Shift+ArrowRight' : 'ArrowDown') }
    await save('many-edits')
    let steps = 0
    while (await dock(page, 'Undo').isEnabled() && steps < 200) { await undo(page); steps++ }
    record('undo-limit', steps)
    await save('undone-to-the-limit')
    steps = 0
    while (await dock(page, 'Redo').isEnabled() && steps < 200) { await redo(page); steps++ }
    record('redo-limit', steps)
    await save('redone-to-the-end')
    await world.close()
    record('closed', closedState(world))
  },
}]
