import { cardAt, clearSelection, closedState, dock, fitView, history, importBoard, note, openBoard, outside, parkPointer, tracker, undo, until, wire } from '../lib/board.mjs'
import { big, closeSheet, face, grab, lookAt, matrix, mixer, modAt, openSheet, order, savedMod, sheetSteps, slider, spokenMods, still, switches, take, walkHistory } from '../lib/mods-gaps.mjs'

const area = 'board'
const at = (mods) => mods.map((mod, index) => modAt(`m${index}`, (index % 4) * 340, Math.floor(index / 4) * 400, mod))

export default [{
  id: 'mods-face-undone-while-held', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    const stops = slider('DIAL STOPS', 4, ['', '', '', '', ''], [['ONE', 25], ['TWO', 75]], { kind: 'dial' })
    await importBoard(world, page, 'Undone', { cards: at([spokenMods.sliderSmooth, spokenMods.dial, spokenMods.filterThree, spokenMods.mixerRising, spokenMods.padNamed, spokenMods.selectOwn, spokenMods.orderTurned, spokenMods.radar, stops]) })
    await save()
    const plans = [
      ['SLIDER', 'slider', { x: 50, y: 0 }, 0.6], ['DIAL', 'slider', { x: 20, y: -30 }], ['FILTER', 'slider', { x: 60, y: 0 }], ['MIXER', 'slider', { x: 0, y: 25 }],
      ['PAD', 'group', { x: -30, y: 20 }], ['SELECT', 'radio', { x: 4, y: 0 }], ['ORDER', 'listitem', { x: 0, y: 45 }, 0.1], ['RADAR', 'slider', { x: 0, y: 25 }],
    ]
    for (const [title, role, by, across] of plans) {
      await openSheet(page, title)
      const step = sheetSteps(page, record, title)
      const card = cardAt(page, title)
      const grip = card.locator('.mod-face').getByRole(role).first()
      await step('renamed first', async (sheet) => { await sheet.getByRole('textbox', { name: / title$/ }).first().fill('First'); await page.keyboard.press('Enter') })
      await grab(page, grip, by, across)
      await step('held with the sheet open')
      await page.keyboard.press('Control+z')
      await step('undone while held')
      await step('let go', () => page.mouse.up())
      await grab(page, grip, by, across)
      await step('dragged with the sheet open', () => page.mouse.up())
      record(`${title}: history`, await history(page))
      await step('a name edit escaped with the sheet open', async () => {
        const name = card.locator('.mod-face').getByRole('textbox').first()
        if (!await name.count() || await name.getAttribute('contenteditable') === 'false') return
        await name.focus()
        await page.keyboard.insertText('dropped')
        await page.keyboard.press('Escape')
      })
      if (await page.getByRole('dialog', { name: 'Mod settings' }).count()) await closeSheet(page)
      await save(`${title} saved`)
    }
    for (const [title, label] of [['DIAL', 'Remove HUMOR'], ['SLIDER', 'Remove PACE:'], ['ORDER', 'Remove DEPTH'], ['SELECT', 'Remove CLIENT'], ['RADAR', 'Remove PACE'], ['FILTER', 'Remove RANGE']]) {
      const card = await take(page, title)
      const remove = card.getByRole('button', { name: label })
      if (!await remove.count()) { record(`${title}: nothing to remove`, await face(page, title)); continue }
      await remove.hover({ force: true })
      await remove.click({ force: true })
      record(`${title}: removed by the pointer`, await face(page, title))
    }
    await parkPointer(page)
    const card = await take(page, 'DIAL STOPS')
    const dial = card.getByRole('slider').first()
    for (const key of ['ArrowRight', 'PageUp', 'ArrowDown', 'End', 'ArrowUp', 'Home', 'PageDown']) { await dial.press(key); record(`DIAL STOPS: ${key}`, await face(page, 'DIAL STOPS')) }
    await save('others saved')
    await openSheet(page, 'RADAR')
    await grab(page, cardAt(page, 'RADAR').getByRole('slider').first(), { x: 0, y: 25 })
    const { ideaId, cardId } = savedMod(world, 'RADAR')
    record('deleted while held', await outside(world, 'gone', [['mod-instance.delete', { ideaId, cardId }]]))
    await page.mouse.up()
    record('cards left', await still(() => page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))))
    record('sheet after the delete', await still(() => lookAt(page)))
    await undo(page)
    await save('after undo')
    await walkHistory(page, record, 'undone')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'mods-face-corners', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    const long = switches('LONG', ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX'].map((label) => [label, true]))
    const thin = mixer('THIN', [['ONE', 90], ['TWO', 4], ['THREE', 3], ['FOUR', 2], ['FIVE', 1]])
    await importBoard(world, page, 'Corners', { cards: [
      modAt('long', 0, 0, long, { size: { width: 260, height: 160 } }), modAt('thin', 340, 0, thin, { size: { width: 260, height: 120 } }), modAt('all', 680, 0, mixer('ALL', [['FULL', 100], ['EMPTY', 0], ['NOTHING', 0]])),
      modAt('grid', 1020, 0, spokenMods.matrixNamed), modAt('order', 0, 500, spokenMods.orderTurned), modAt('pad', 340, 500, spokenMods.padNamed), modAt('stops', 680, 500, spokenMods.sliderStops),
      note('n1', 'Voice', 'Voice', 1400, 500), { id: 'a1', kind: 'askAi', blocks: [], title: 'Asker', position: { x: 1000, y: 500 }, size: { width: 380, height: 300 } },
    ], connections: [wire('w1', 'n1', 'a1', { meta: { aiParticipant: { provider: 'openrouter', model: 'openai/gpt-5' } } })] })
    await save()
    const roots = (title) => cardAt(page, title).locator('.mod-face').evaluate((node) => {
      const root = [...document.querySelectorAll('*')].find((item) => item.contains(node) && item.scrollHeight > item.clientHeight + 4 && getComputedStyle(item).overflowY !== 'visible' && item.closest('.react-flow__node'))
      return root ? { top: Math.round(root.scrollTop), marks: { ...root.dataset } } : 'no scroll'
    })
    {
      const card = await take(page, 'LONG')
      record('LONG: at the top', await still(() => roots('LONG')))
      await card.getByRole('switch').nth(2).hover()
      await page.mouse.wheel(0, 60)
      record('LONG: in the middle', await still(() => roots('LONG')))
      await page.mouse.wheel(0, 2000)
      record('LONG: at the end', await still(() => roots('LONG')))
      await page.mouse.wheel(0, -2000)
      record('LONG: back at the top', await still(() => roots('LONG')))
      await card.getByRole('button', { name: /^Add /, exact: false }).filter({ hasNotText: 'x' }).first().click()
      await until(async () => (await card.getByRole('switch').count()) === 7, 'the new switch')
      record('LONG: a switch added', { ...await still(() => roots('LONG')), face: await face(page, 'LONG') })
      await save('LONG saved')
    }
    const bands = async (title) => ({ face: await face(page, title), thin: await cardAt(page, title).locator('.is-thin').count() })
    record('THIN', await bands('THIN'))
    {
      const card = await take(page, 'ALL')
      await card.getByRole('button', { name: 'Remove FULL' }).click({ force: true })
      record('ALL: the only share removed', await bands('ALL'))
      await save('ALL saved')
    }
    const tips = () => page.locator('.e-tooltip').evaluateAll((all) => all.filter((tip) => tip.dataset.state !== 'exiting').map((tip) => tip.textContent))
    const tip = async (name, locator) => {
      await parkPointer(page)
      await until(async () => (await tips()).length === 0, 'old words to go')
      await locator.hover()
      await until(async () => (await tips()).length > 0, `the words of ${name}`)
      record(`tip ${name}`, await tips())
    }
    {
      const card = await take(page, 'MATRIX')
      await tip('strong cell', card.getByRole('button', { name: /^WARMTH on INTRO/ }))
      await tip('empty cell', card.getByRole('button', { name: /^DETAIL on INTRO/ }))
      await tip('column cross', card.getByRole('button', { name: 'Remove INTRO column' }))
      await page.mouse.wheel(0, 1)
      await parkPointer(page)
      const cell = card.getByRole('button', { name: /^WARMTH on CLOSE/ })
      await page.keyboard.press('Shift')
      await cell.focus()
      await until(async () => (await tips()).length > 0, 'the words of a cell in focus')
      record('tip by focus', await tips())
      await cell.hover()
      await page.waitForTimeout(900)
      record('tip by focus and pointer', await tips())
      await cell.press('Enter')
      record('tip after a press', await tips())
      record('MATRIX', await face(page, 'MATRIX'))
      await save('MATRIX saved')
    }
    for (const [title, words] of [['ORDER', 'Edit AI guide'], ['PAD', 'Edit prompts'], ['PAD', 'Edit AI guide'], ['SLIDER STOPS', 'Edit prompts']]) {
      const card = await take(page, title)
      await card.getByRole('button', { name: 'Mod context' }).click()
      await page.getByRole('button', { name: words }).click()
      await page.getByRole('dialog', { name: 'Mod settings' }).waitFor()
      const step = sheetSteps(page, record, title)
      await step(words)
      await closeSheet(page)
    }
    {
      const sheet = await openSheet(page, 'SLIDER STOPS')
      const step = sheetSteps(page, record, 'SLIDER STOPS')
      await step('fewest stops with focus', async () => { for (let turn = 0; turn < 4; turn++) await page.keyboard.press('Tab'); await sheet.getByRole('button', { name: 'Fewer stops' }).focus(); for (let turn = 0; turn < 6; turn++) await page.keyboard.press('Enter') })
      await step('most stops with focus', async () => { await sheet.getByRole('button', { name: 'More stops' }).focus(); for (let turn = 0; turn < 12; turn++) await page.keyboard.press('Enter') })
      await closeSheet(page)
      await save('SLIDER STOPS saved')
    }
    {
      await take(page, 'PAD')
      await page.setViewportSize({ width: 620, height: 430 })
      await clearSelection(page)
      await fitView(page)
      const card = cardAt(page, 'PAD')
      const camera = () => page.locator('.react-flow__viewport').evaluate((node) => { const { a, e, f } = new DOMMatrix(getComputedStyle(node).transform); return [Math.round(a * 100) / 100, Math.round(e / 4), Math.round(f / 4)] })
      record('small window', await still(camera))
      const zoomIn = page.getByRole('button', { name: 'Zoom in' })
      for (let turn = 0; turn < 12 && (await card.boundingBox()).width < 470; turn++) { const { width } = await card.boundingBox(); await zoomIn.click(); await until(async () => (await card.boundingBox()).width !== width, 'the zoom'); await still(camera) }
      const spot = await card.boundingBox()
      await page.keyboard.down('Space')
      await page.mouse.move(300, 200)
      await page.mouse.down()
      await page.mouse.move(300 + 60 - spot.x, 200 + 60 - spot.y, { steps: 5 })
      await page.mouse.up()
      await page.keyboard.up('Space')
      record('card fills the window', await still(camera))
      await card.locator('.mod-face').evaluate((node) => node.closest('.react-flow__node').focus())
      await page.keyboard.press('Enter')
      await card.getByRole('button', { name: 'Mod settings' }).press('Enter')
      await page.getByRole('dialog', { name: 'Mod settings' }).waitFor()
      record('camera makes room', await still(camera))
      await page.setViewportSize({ width: 560, height: 400 })
      record('camera in a smaller window', await still(camera))
      await closeSheet(page)
      await page.setViewportSize(big)
      await fitView(page)
    }
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'mods-library-and-models', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    await importBoard(world, page, 'Library', { cards: [note('n1', 'Voice', 'Voice', 0, 0), { id: 'a1', kind: 'askAi', blocks: [], title: 'Asker', position: { x: 500, y: 0 }, size: { width: 380, height: 300 } }], connections: [wire('w1', 'n1', 'a1', { meta: { aiParticipant: { provider: 'openrouter', model: 'openai/gpt-5' } } })] })
    await save()
    record('own Mods made', await outside(world, 'own', [
      ['mod-template.create', { templateId: 'own-matrix', mod: matrix('OWN GRID', 2, ['', ''], ['R'], ['C'], [[1]]) }], ['mod-template.create', { templateId: 'own-order', mod: order('Own <rank>', [1, 0], [['A'], ['B']]) }],
    ]))
    const library = page.getByRole('menu', { name: 'Mod library' })
    await dock(page, 'Add Mod').click()
    await library.waitFor()
    const at = () => page.evaluate(() => [document.activeElement.textContent.trim().slice(0, 60), document.querySelector('.mod-library-preview')?.innerText.split('\n').slice(0, 4) ?? 'no preview'])
    await library.getByRole('menuitem').first().focus()
    for (const [turn, key] of ['ArrowRight', 'ArrowLeft', 'ArrowLeft', 'End', 'ArrowUp', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'Home'].entries()) {
      await page.keyboard.press(key)
      record(`library ${turn} ${key}`, await still(at))
    }
    await library.getByRole('menuitem', { name: /OWN GRID/ }).click()
    await save('own Mod placed')
    await clearSelection(page)
    record('models', await cardAt(page, 'Asker').getByRole('combobox').evaluateAll((all) => all.map((item) => [item.getAttribute('aria-label'), item.innerText])))
    await take(page, 'Asker').catch(() => undefined)
    const model = () => cardAt(page, 'Asker').getByRole('combobox', { name: /^Model for/ }).first()
    const tabs = page.getByRole('radiogroup', { name: 'Provider' })
    await model().press('Enter')
    await tabs.waitFor()
    for (const name of ['Claude', 'OpenRouter']) {
      await tabs.getByRole('radio', { name: new RegExp(name) }).click()
      record(`list ${name}`, await still(async () => (await tabs.locator('xpath=ancestor::*[contains(@class, "e-popover") or contains(@class, "e-model-picker")][last()]').innerText()).split('\n')))
      const connect = page.getByRole('button', { name: /^Connect (Claude|OpenRouter)/ })
      if (!await connect.count()) continue
      await connect.first().click()
      await page.getByRole('dialog').last().waitFor()
      record(`setup ${name}`, await still(async () => (await page.getByRole('dialog').last().innerText()).split('\n')))
      await page.keyboard.press('Escape')
      await until(async () => await page.getByRole('dialog').count() === 0, 'the setup to close')
      if (!await tabs.count()) { await model().press('Enter'); await tabs.waitFor() }
    }
    const choice = page.getByRole('option').first()
    record('option', (await choice.count()) ? await choice.innerText() : 'none')
    if (await choice.count()) { await choice.click(); await save('model chosen') }
    await page.keyboard.press('Escape')
    await world.close()
    record('closed', closedState(world))
  },
}]
