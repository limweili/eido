import {
  appendToBody, card, cardAt, clearSelection, closedState, dock, editBody, fitView, history, importBoard, note, openBoard, parkPointer, pick, picked,
  shot, tracker, tray,
} from '../lib/board.mjs'

const area = 'board'

export default [{
  id: 'board-create-cards', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await save('start')
    await page.getByRole('button', { name: /start|note/i }).filter({ hasText: /./ }).first().click()
    await save('from-empty-board')
    await clearSelection(page)
    for (const key of ['n', 'a', 'm', 't']) {
      await parkPointer(page)
      await page.keyboard.press(key)
      await save(`key-${key}`)
      record(`key-${key}-picked`, await picked(page))
      await clearSelection(page)
    }
    for (const name of ['Add note', 'Ask AI', 'Title']) {
      await dock(page, name).click()
      await save(`dock-${name.toLowerCase().replace(/\W+/g, '-')}`)
      record(`dock-${name}-picked`, await picked(page))
      await clearSelection(page)
    }
    await dock(page, 'Add Mod').click()
    record('mod-library', await page.getByRole('menu', { name: 'Mod library' }).ariaSnapshot())
    await page.keyboard.press('Escape')
    await dock(page, 'Add note').click()
    await clearSelection(page)
    await save('before-typing')
    await page.locator('header').getByRole('button', { name: 'Search' }).click()
    await page.getByRole('textbox', { name: 'Search this Board' }).or(page.getByRole('searchbox', { name: 'Search this Board' })).first().click()
    for (const key of ['n', 'a', 'm', 't']) await page.keyboard.press(key)
    await save('keys-in-a-field')
    await page.keyboard.press('Escape')
    await page.locator('header').getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('dialog').first().waitFor()
    await page.locator('body').evaluate(() => document.activeElement?.blur())
    for (const key of ['n', 'a', 'm', 't']) await page.keyboard.press(key)
    await save('keys-in-a-dialog')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').first().waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Fit View' }).click()
    await parkPointer(page)
    record('screen', await shot(world))
    await world.close()
    record('profile', closedState(world))
  },
}, {
  id: 'board-edit-text', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Text', {
      cards: [
        note('n1', 'Alpha', '', 0, 0, { size: { width: 420, height: 420 } }), note('n2', 'Beta', 'Keep me', 460, 0), note('n3', 'Gamma', 'Third', 460, 200),
        note('n4', 'Delta', 'Fourth', 760, 0), card('title', 't1', undefined, 760, 220, { blocks: [{ id: 'bt', text: 'Old label' }], size: { width: 320, height: 82 } }),
      ],
    })
    await save()
    await editBody(page, 'Alpha')
    for (const line of ['# Heading one', '- first point', 'second point']) { await page.keyboard.type(line); await page.keyboard.press('Enter') }
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('Unicode \u{1F680} caf\u00e9 \u6f22\u5b57 e\u0301')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd')
    await page.keyboard.press('Enter')
    await page.keyboard.type('**bold** and `code`')
    await clearSelection(page)
    await save('body-typed')
    record('body-screen', await shot(world))
    record('body-history', await history(page))
    await appendToBody(page, 'Alpha')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('```js')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('const a = 1')
    await clearSelection(page)
    await save('code-typed')
    await editBody(page, 'Beta')
    await clearSelection(page)
    await save('body-not-changed')
    await appendToBody(page, 'Beta', ' long text that repeats.'.repeat(3000))
    await clearSelection(page)
    await save('long-body')
    for (const [title, next, key] of [['Beta', 'Beta by enter', 'Enter'], ['Gamma', 'Gamma by escape', 'Escape'], ['Delta', 'Delta by blur', '']]) {
      await pick(page, title)
      await cardAt(page, title).getByRole('button', { name: 'Note title' }).click()
      const field = page.getByRole('textbox', { name: 'Note title' })
      await field.waitFor()
      await page.keyboard.press('Control+a')
      await page.keyboard.insertText(next)
      if (key) await page.keyboard.press(key)
      else await page.mouse.click(640, 700)
      await field.waitFor({ state: 'detached' })
      await clearSelection(page)
      await save(`title-${key || 'blur'}`)
    }
    await pick(page, 'Beta by enter')
    await cardAt(page, 'Beta by enter').getByRole('button', { name: 'Note title' }).click()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Enter')
    await clearSelection(page)
    await save('title-cleared')
    await cardAt(page, 'Old label').getByRole('textbox').click()
    await page.keyboard.press('Control+a')
    await page.keyboard.insertText('New label \u6f22')
    await page.mouse.click(640, 700)
    await clearSelection(page)
    await save('title-card')
    record('text-history', await history(page))
    record('text-screen', await shot(world))
    await appendToBody(page, 'Gamma by escape', ' typed just before closing')
    await world.closeNow()
    record('closed-at-once', closedState(world))
    await openBoard(world)
    await save('after-restart')
    await fitView(world.page)
    record('restart-screen', await shot(world))
    await world.close()
  },
}, {
  id: 'board-card-looks', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Looks', {
      cards: [
        note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 300, 0), card('askAi', 'a1', 'Asker', 600, 0, { size: { width: 380, height: 300 }, meta: { futureKey: { keep: [1, 2] } } }),
        note('n3', 'Gamma', 'Gamma body', 60, 60),
      ],
    })
    await save()
    await pick(page, 'Beta')
    await cardAt(page, 'Beta').getByRole('button', { name: 'Card colour' }).click()
    record('colour-picker', await page.locator('.card-color-popover').ariaSnapshot())
    for (const name of ['Blue', 'Body fill', 'Coral', 'Pattern fill', 'Soft fill', 'Amber']) {
      await page.locator('.card-color-popover').getByRole('radio', { name }).or(page.locator('.card-color-popover').getByRole('button', { name })).first().click()
      await save(`colour-${name.toLowerCase().replace(' ', '-')}`)
    }
    record('colour-screen', await shot(world))
    record('colour-history', await history(page))
    await page.locator('.card-color-popover').getByRole('radio', { name: 'No fill' }).or(page.locator('.card-color-popover').getByRole('button', { name: 'No fill' })).first().click()
    await save('colour-cleared')
    await page.keyboard.press('Escape')
    await clearSelection(page)
    await pick(page, 'Beta')
    await tray(page, 'Bigger text').click()
    await save('text-bigger')
    const size = page.getByRole('spinbutton', { name: 'Text' })
    for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End']) {
      await size.focus()
      await page.keyboard.press(key)
      await save(`text-${key}`)
      record(`text-${key}-limits`, [await tray(page, 'Smaller text').isEnabled(), await tray(page, 'Bigger text').isEnabled(), await size.textContent()])
    }
    while (await tray(page, 'Smaller text').isEnabled()) await tray(page, 'Smaller text').click()
    await save('text-smallest')
    await tray(page, 'Bigger text').click()
    await save('text-default-again')
    record('size-history', await history(page))
    await clearSelection(page)
    await pick(page, 'Alpha')
    await tray(page, 'Bring forward').click()
    await save('alpha-forward')
    await tray(page, 'Bring forward').click()
    await save('alpha-forward-again')
    await tray(page, 'Send back').click()
    await save('alpha-back')
    await clearSelection(page)
    await pick(page, 'Gamma')
    await tray(page, 'Send back').click()
    await save('gamma-back')
    await clearSelection(page)
    record('layer-screen', await shot(world))
    record('layer-history', await history(page))
    await world.close()
    record('closed', closedState(world))
    await openBoard(world)
    await save('after-restart')
    await fitView(world.page)
    record('restart-screen', await shot(world))
    await world.close()
  },
}]
