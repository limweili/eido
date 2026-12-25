import { boards, cardAt, closeBoards, closedState, dock, history, importBoard, openBoard, pick, tracker } from '../lib/board.mjs'
import { big, changeOutside, closeSheet, grab, holdPicker, lookAt, modAt, openSheet, sheetSteps, spokenMods, still, take, walkHistory } from '../lib/mods-gaps.mjs'

const area = 'board'

async function whilePicking(world, page, work) {
  const letGo = await holdPicker(world)
  await boards(page)
  await page.getByRole('button', { name: 'More board actions' }).click()
  await page.getByRole('menuitem', { name: 'Import board' }).click()
  await closeBoards(page)
  await work()
  await letGo()
  await page.evaluate(() => new Promise((done) => setTimeout(done, 50)))
  await still(() => page.locator('header').innerText())
}

export default [{
  id: 'mods-refused-saves', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    const names = ['sliderStops', 'mixerPhrases', 'matrixNamed', 'countPercent']
    await importBoard(world, page, 'Refused', { cards: names.map((name, index) => modAt(`m${index}`, index * 340, 0, spokenMods[name])) })
    await save()
    const sheet = page.getByRole('dialog', { name: 'Mod settings' })
    const press = (name) => sheet.getByRole('button', { name, exact: true }).click()
    const picked = (name, work) => whilePicking(world, page, work).then(() => save(name))
    let step
    const open = async (title) => { await openSheet(page, title); step = sheetSteps(page, record, title) }

    await picked('retried', async () => {
      await open('SLIDER STOPS')
      await step('refused title', () => step.write('Warmth title', 'Kept words'))
      await step('refused prompt', () => step.prompt('Formality prompt', 'Say {value} twice'))
      await step('refused again', () => press('Retry'))
      await step('Escape while refused', () => page.keyboard.press('Escape'))
      await step('undo while refused', () => sheet.getByRole('button', { name: 'More stops' }).press('Control+z'))
      await step('redo while refused', () => sheet.getByRole('button', { name: 'More stops' }).press('Control+y'))
      await step('undo from the dock while refused', () => dock(page, 'Undo').click({ force: true }))
      await step('the board pressed while refused', () => page.mouse.click(1300, 1150))
      await step('the gear pressed while refused', () => cardAt(page, step.title).getByRole('button', { name: 'Mod settings' }).click())
      await step('more stops refused', () => press('More stops'))
      await step('more stops refused twice', () => press('More stops'))
      await step('a move refused', () => step.press(/^Move Kept words, /, 'ArrowDown'))
      await step('a second move refused', () => step.press(/^Move Kept words, /, 'ArrowDown'))
      await step('a reset refused', () => step.press('Reset Formality prompt'))
      await step('a stop name refused', () => step.write('Stop label at 0%', 'nothing'))
      await step('a drag refused', async () => { await grab(page, sheet.getByRole('button', { name: /^Move Kept words, / }), { x: 0, y: 90 }); await page.mouse.up() })
      record('face refused', await still(async () => { await cardAt(page, step.title).getByRole('slider').first().press('ArrowLeft'); return lookAt(page) }))
    })
    await step('after the picker', undefined)
    await step('retried', () => press('Retry'))
    record('history after the retry', await history(page))
    await closeSheet(page)

    await picked('discarded', async () => {
      await open('TONE?')
      await step('refused phrase', () => step.prompt('Loud phrase', 'very loud {value}'))
      await step('refused by a press outside', async () => { await step.write('Calm title', 'Quiet', null); await page.mouse.click(1300, 1150) })
      await step('guide refused', async () => { await step.press('AI guide'); await sheet.getByRole('textbox', { name: 'AI guide' }).fill('Not saved'); await page.keyboard.press('Control+Enter') })
      await step('guide reset refused', () => press('Reset AI guide'))
      await step('overall reset refused', () => press('Reset overall prompt'))
      await step('discarded', () => press('Discard'))
      await step('refused after the discard', () => step.write('Calm title', 'Third try'))
      await step('discarded with keys', async () => { await page.keyboard.press('Escape'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter') })
      await step('typed back to the same words', async () => { await step.write('Loud title', 'Louder'); await step.write('Louder title', 'Loud') })
    })
    await step('after the discard', undefined)
    await closeSheet(page)

    await picked('saved by a later edit', async () => {
      await open('COUNT PERCENT')
      await step('refused title', () => step.write('Data title', 'Later'))
      await step('mode refused', () => sheet.getByRole('radio', { name: 'Ratio' }).click())
      await step('mode refused twice', () => sheet.getByRole('radio', { name: 'Number' }).click())
      await step('scale refused', () => step.press('Raise scale max'))
    })
    await step('scale saved by a new press', () => step.press('Raise scale max'))
    await step('title saved by Enter', () => step.write('Later title', 'Later still'))
    await step('the rest retried', async () => { const retry = sheet.getByRole('button', { name: 'Retry', exact: true }); if (await retry.isVisible()) await retry.click() })
    await closeSheet(page)

    await picked('gone meanwhile', async () => {
      await open('MATRIX')
      await step('refused row', () => step.write('Row Detail title', 'Precise'))
      await step('refused level', () => step.write('Level 1 name', 'some'))
      await step('fewer levels refused', () => press('Fewer levels'))
      await step('row move refused', () => step.press(/^Move row Empty row, /, 'ArrowUp'))
      await step('column move refused', () => step.press(/^Move column Close, /, 'ArrowUp'))
    })
    await step('a row and a column gone meanwhile', () => changeOutside(world, 'gone-meanwhile', 'MATRIX', (mod) => { mod.state.rows.pop(); mod.state.cells.pop(); mod.state.cols.pop(); mod.state.cells.forEach((row) => row.pop()) }))
    await step('retried without them', () => press('Retry'))
    await closeSheet(page)

    await picked('selection lost', async () => {
      await open('SLIDER STOPS')
      await step('refused before the selection is lost', () => step.write('Kept words title', 'Lost and found'))
      await page.evaluate(() => document.activeElement?.blur())
      await page.keyboard.press('h')
      await step('hand tool chosen', undefined)
      await page.keyboard.press('v')
      await step('select tool again', undefined)
      await pick(page, 'SLIDER STOPS')
      await step('card selected again', undefined)
    })
    await step('after the lost selection', async () => { const retry = sheet.getByRole('button', { name: 'Retry', exact: true }); if (await retry.isVisible()) await retry.click() })
    await page.keyboard.press('Escape')
    await take(page, 'SLIDER STOPS')
    await picked('another tool', async () => {
      await open('SLIDER STOPS')
      await step('refused before the tool', () => step.write('Formality title', 'Tool words'))
      await step('another tool while refused', () => dock(page, 'Move').evaluate((button) => button.click()))
      await step('gear pressed with another tool', () => cardAt(page, step.title).getByRole('button', { name: 'Mod settings' }).click({ force: true }))
      await step('the board pressed with another tool', () => page.mouse.click(1300, 1150))
      await step('Escape with another tool', () => page.keyboard.press('Escape'))
      await step('first tool back', () => dock(page, 'Select').evaluate((button) => button.click()))
      await pick(page, 'SLIDER STOPS')
      await step('card chosen again', undefined)
    })
    await step('kept after the wait', async () => { const retry = sheet.getByRole('button', { name: 'Retry', exact: true }); if (await retry.isVisible() && await retry.isEnabled()) await retry.click() })
    await save('kept after the wait')
    if (await sheet.count()) await closeSheet(page)
    await walkHistory(page, record, 'refused')
    await world.close()
    record('closed', closedState(world))
  },
}]
