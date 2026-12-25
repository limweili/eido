import { cardAt, clearSelection, closedState, dock, importBoard, openBoard, parkPointer, tracker, undo } from '../lib/board.mjs'
import { big, changeOutside, closeSheet, compose, face, lookAt, matrix, mixer, modAt, openSheet, order, select, sheetSteps, slider, spokenMods, still, take, walkHistory, wording } from '../lib/mods-gaps.mjs'

const area = 'board'
const row = (mods) => mods.map((mod, index) => modAt(`m${index}`, (index % 4) * 340, Math.floor(index / 4) * 420, mod))
const focus = (page) => page.evaluate(() => {
  const at = document.activeElement
  return [at?.getAttribute('aria-label') ?? at?.tagName, at?.selectionStart ?? null, at?.selectionEnd ?? null]
})

export default [{
  id: 'mods-edit-edges', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    await importBoard(world, page, 'Edges', { cards: row([
      spokenMods.sliderSmooth, spokenMods.orderTurned, spokenMods.mixerRising, matrix('LEVELS', 5, ['none', 'x', '', 'strong', ''], ['R1', 'R2'], ['C1', 'C2'], [[4, 3], [2, 1]]),
      order('RANKS', [2, 0, 1, 3], [['ONE', 'one first'], ['TWO'], ['THREE'], ['FOUR']]),
    ]) })
    await save()
    const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key) }
    const name = (title, nth = 0) => cardAt(page, title).locator('.mod-face').getByRole('textbox').nth(nth)

    await clearSelection(page)
    await name('SLIDER').click({ force: true })
    record('a name clicked on a card at rest', { face: await face(page, 'SLIDER'), focus: await focus(page) })
    await page.keyboard.type('zz')
    record('typed after that click', await face(page, 'SLIDER'))
    await save('after the click')

    await take(page, 'ORDER')
    await page.evaluate(() => { window.judgeDouble = []; document.addEventListener('dblclick', ({ target }) => window.judgeDouble.push(target.getAttribute('role') ?? target.tagName), true) })
    await name('ORDER').dblclick()
    record('two clicks on a priority name', { focus: await focus(page), reached: await page.evaluate(() => window.judgeDouble), face: await face(page, 'ORDER') })
    await save('after two clicks')

    const tool = (label) => dock(page, label).evaluate((button) => button.click())
    for (const title of ['SLIDER', 'ORDER']) {
      await take(page, title)
      if (title === 'ORDER') { await cardAt(page, title).getByRole('listitem').first().focus(); await press('F2') }
      else await name(title).focus()
      await page.keyboard.type('half')
      await tool('Move')
      record(`${title}: tool changed while a name is typed`, { face: await face(page, title), focus: await focus(page) })
      await tool('Select')
      record(`${title}: tool changed back`, await face(page, title))
      await save(`${title} after the tool`)
    }
    {
      const sheet = await openSheet(page, 'SLIDER')
      const step = sheetSteps(page, record, 'SLIDER')
      await step('title half typed', async () => { await sheet.getByRole('textbox', { name: / title$/ }).first().click(); await page.keyboard.type('half') })
      await tool('Move')
      record('SLIDER: sheet after the tool changed', await still(() => lookAt(page)))
      await tool('Select')
      record('SLIDER: sheet after the tool changed back', await still(() => lookAt(page)))
      await save('SLIDER sheet after the tool')
      if (await page.getByRole('dialog', { name: 'Mod settings' }).count()) await closeSheet(page)
    }
    {
      const sheet = await openSheet(page, 'SLIDER')
      const step = sheetSteps(page, record, 'SLIDER')
      const guide = sheet.locator('button').filter({ hasText: /AI guide/i }).first()
      const words = () => page.locator('.e-tooltip').evaluateAll((all) => all.filter((tip) => tip.dataset.state !== 'exiting').map((tip) => tip.textContent))
      for (const turn of ['closed', 'open']) {
        await parkPointer(page)
        await still(words)
        await guide.hover()
        await page.waitForFunction(() => [...document.querySelectorAll('.e-tooltip')].some((tip) => tip.dataset.state !== 'exiting'))
        record(`guide words ${turn}`, await words())
        await guide.click()
        await step(`guide pressed while ${turn}`)
      }
      const title = sheet.getByRole('textbox', { name: / title$/ }).first()
      await title.click()
      await compose(page, 'にほ')
      await step('composing a title')
      await press('Escape')
      await step('Escape while composing')
      if (await page.getByRole('dialog', { name: 'Mod settings' }).count()) {
        await page.keyboard.insertText('日本')
        await step('composed after all')
        await press('Escape')
      }
      record('SLIDER: sheet at the end', await still(() => lookAt(page)))
      if (await page.getByRole('dialog', { name: 'Mod settings' }).count()) await closeSheet(page)
      await save('composed title')
    }
    {
      const sheet = await openSheet(page, 'LEVELS')
      const step = sheetSteps(page, record, 'LEVELS')
      const fewer = sheet.getByRole('button', { name: 'Fewer levels' })
      for (const turn of [1, 2, 3]) await step(`fewer ${turn}`, () => fewer.click())
      for (const turn of [1, 2, 3]) await step(`more ${turn}`, () => sheet.getByRole('button', { name: 'More levels' }).click())
      await closeSheet(page)
      await save('LEVELS saved')
    }
    {
      const sheet = await openSheet(page, 'RANKS')
      const step = sheetSteps(page, record, 'RANKS')
      const turned = (mod) => { mod.state.items.reverse(); mod.state.perm = mod.state.perm.map((index) => 3 - index).reverse() }
      const titles = sheet.getByRole('textbox', { name: / title$/ })
      for (const nth of [0, 3]) {
        await titles.nth(nth).click()
        await press('Home', 'Shift+ArrowRight', 'Shift+ArrowRight')
        await changeOutside(world, `turned-${nth}`, 'RANKS', turned)
        await step(`turned while title ${nth} has focus`)
        record(`focus after turn ${nth}`, await focus(page))
      }
      const prompts = sheet.getByRole('textbox', { name: / phrase$/ })
      for (const nth of [0, 3]) {
        await prompts.nth(nth).click()
        await press('Home', 'ArrowRight', 'ArrowRight')
        await changeOutside(world, `turned-words-${nth}`, 'RANKS', turned)
        await step(`turned while prompt ${nth} has focus`)
        record(`focus after words ${nth}`, await focus(page))
      }
      await closeSheet(page)
      await save('RANKS saved')
    }
    await undo(page)
    await save('undone')
    await walkHistory(page, record, 'edges')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'mods-wording-edges', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    await importBoard(world, page, 'Words', { cards: row([
      slider('SLIDER', 0, [], [['WARMTH', 62], ['PACE', 35, 'Keep the pace at {value}, never over {value}.'], ['PLAIN', 10, 'Keep the pace steady {value}.']]), mixer('MIXER', [['CALM', 60, 'calm at {value}, please.'], ['LOUD', 40, 'loud']]),
      select('SELECT', 0, [['FOUNDER', 'Write for a founder.'], ['CLIENT']]),
    ]) })
    await save()
    await openSheet(page, 'SLIDER')
    const step = wording(page, record, 'SLIDER', 'Pace prompt')
    const { keys, fresh, editor } = step
    const pill = (nth) => editor.locator('.mod-token').nth(nth)
    const drag = async (from, to) => {
      const start = await from()
      const end = await to()
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(end.x, end.y, { steps: 8 })
      await page.mouse.up()
    }
    const middle = (nth, across = 0.5) => async () => { const box = await pill(nth).boundingBox(); return { x: box.x + box.width * across, y: box.y + box.height / 2 } }
    const start = (gap) => async () => { const box = await editor.boundingBox(); return { x: box.x + gap, y: box.y + 10 } }
    await step('typed at the end', async () => { await editor.click(); await keys('End'); await page.keyboard.type(' ok') })
    await step('value moved to the start', () => drag(middle(0), start(12)))
    await step('more typed', () => page.keyboard.type('yes'))
    for (const turn of [1, 2, 3, 4, 5]) await step(`undo ${turn}`, () => keys('Control+z'))
    for (const turn of [1, 2, 3, 4, 5]) await step(`redo ${turn}`, () => keys('Control+Shift+z'))
    await step('first value on the second', () => drag(middle(0), middle(1, 0.8)))
    await step('second value on the first', () => drag(middle(1), middle(0, 0.2)))
    await step('value on itself', () => drag(middle(0, 0.3), middle(0, 0.7)))
    await step('chosen words dragged', async () => { await editor.click(); await keys('Control+a'); const box = await editor.boundingBox(); await drag(start(20), async () => ({ x: box.x + box.width - 20, y: box.y + box.height - 8 })) })
    await step('value about to go', async () => { await fresh('from {value} on'); await keys('End', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'Backspace') })
    await step('caret moved by a click', async () => { await editor.click({ position: { x: 14, y: 10 } }) })
    await step('value about to go again', async () => { await keys('End', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'Backspace') })
    await step('caret moved by assistance', () => editor.evaluate((node) => document.getSelection().collapse(node.firstChild, 1)))
    await step('typed word by word', async () => { await fresh('a'); for (const word of [' bee', ' sea', ' dee']) { await page.keyboard.type(word); await keys('ArrowLeft', 'ArrowRight') } await keys('Backspace', 'Backspace') })
    for (const turn of [1, 2, 3, 4, 5, 6]) await step(`words undone ${turn}`, () => keys('Control+z'))
    for (const turn of [1, 2, 3, 4, 5, 6]) await step(`words redone ${turn}`, () => keys('Control+y'))
    await step('all kept', () => keys('Enter'))
    await save('Pace saved')

    const plain = wording(page, record, 'SLIDER', 'Plain prompt')
    await plain('caret in a word', async () => { await plain.editor.click(); await keys('Home', ...Array(11).fill('ArrowRight')) })
    await changeOutside(world, 'middle', 'SLIDER', (mod) => { mod.state.items[2].frame = 'Keep the tempo very steady {value}.' })
    await plain('the word changed outside')
    await plain('composing', async () => { await compose(page, 'に') })
    await changeOutside(world, 'composed', 'SLIDER', (mod) => { mod.state.items[2].frame = 'Other words {value}.' })
    await plain('words changed outside while composing')
    await plain('undo pressed by assistance while composing', () => dock(page, 'Undo').evaluate((button) => button.click()))
    await plain('composition ended', () => page.keyboard.insertText('日'))
    await plain('composing again', async () => { await plain.editor.click(); await compose(page, 'ほ') })
    await plain('Escape while composing', () => plain.keys('Escape'))
    await plain('another tool while composing', () => dock(page, 'Move').evaluate((button) => button.click()))
    await plain('late words', () => page.keyboard.insertText('遅'))
    await plain('first tool back', () => dock(page, 'Select').evaluate((button) => button.click()))
    await plain('composing once more', async () => { await plain.editor.click(); await compose(page, 'ま') })
    await plain('left while composing', () => page.getByRole('dialog', { name: 'Mod settings' }).getByRole('textbox', { name: 'Pace title' }).focus())
    await save('Plain saved')
    if (await page.getByRole('dialog', { name: 'Mod settings' }).count()) await closeSheet(page)
    await openSheet(page, 'SELECT')
    for (const label of ['Founder prompt', 'Client prompt']) {
      const empty = wording(page, record, 'SELECT', label)
      await empty('all words deleted', async () => { await empty.editor.click(); await empty.keys('Control+a', 'Delete') })
      record(`${label} hint`, await empty.editor.evaluate((node) => [node.getAttribute('aria-placeholder'), node.dataset.empty ?? 'has words']))
      await empty('left empty', () => empty.keys('Enter'))
      record(`${label} hint after`, await empty.editor.evaluate((node) => [node.getAttribute('aria-placeholder'), node.dataset.empty ?? 'has words']))
    }
    await closeSheet(page)
    await save('SELECT saved')
    await walkHistory(page, record, 'words')
    await world.close()
    record('closed', closedState(world))
  },
}]
