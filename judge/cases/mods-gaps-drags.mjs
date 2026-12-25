import { cardAt, clearSelection, closedState, fitView, history, importBoard, openBoard, tracker, until } from '../lib/board.mjs'
import {
  big, changeOutside, closeSheet, compose, grab, modAt, openSheet, sheetSteps, spokenMods, still, switches, take, walkHistory,
} from '../lib/mods-gaps.mjs'

const area = 'board'
const grip = (sheet, name, axis = '') => sheet.getByRole('button', { name: new RegExp(`^Move ${axis}${name}, `) })
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('[role="dialog"][aria-label="Mod settings"] [role="list"] > *, [role="dialog"][aria-label="Mod settings"] .mod-reorder-marker')].map((row) => [
  row.querySelector('input')?.value ?? row.className, ...Object.entries(row.dataset).map((pair) => pair.join('=')), row.style.transform ? 'shifted' : '', row.hidden ? 'hidden' : '',
].filter(Boolean).join(' | ')))
const turnAround = (gear) => gear.evaluate(async (button) => {
  const frames = async () => { for (let turn = 0; turn < 2; turn++) await new Promise((done) => requestAnimationFrame(done)) }
  button.click()
  await frames()
  button.click()
  await frames()
})
const height = async (page) => (await page.getByRole('dialog', { name: 'Mod settings' }).getByRole('listitem').first().boundingBox()).height

export default [{
  id: 'mods-settings-drags', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    const long = switches('LONG LIST', ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT'].map((label, index) => [label, index % 2 === 0]))
    const names = ['mixerRising', 'sliderStops', 'countNumber', 'padNamed', 'selectOwn', 'orderTurned', 'radar', 'matrixNamed', 'filterThree']
    await importBoard(world, page, 'Drags', { cards: [long, ...names.map((name) => spokenMods[name])].map((mod, index) => modAt(`m${index}`, (index % 4) * 340, Math.floor(index / 4) * 400, mod)) })
    await save()
    const plans = {
      LongList: ['LONG LIST', 'One', ''], mixerRising: ['MIXER', 'Clarity', ''], sliderStops: ['SLIDER STOPS', 'Warmth', ''], countNumber: ['COUNT', 'Worked examples', ''], padNamed: ['PAD', 'Warmth', ''], selectOwn: ['SELECT', 'Teammate', ''],
      orderTurned: ['ORDER', 'Brevity', ''], radar: ['RADAR', 'Warmth', ''], matrixNamed: ['MATRIX', 'Warmth', 'row '], filterThree: ['FILTER', 'Length', ''],
    }
    for (const [title, name, axis] of Object.values(plans)) {
      const sheet = await openSheet(page, title)
      const step = sheetSteps(page, record, title)
      const pitch = await height(page)
      await grab(page, grip(sheet, name, axis), { x: 0, y: pitch * 1.1 })
      record(`${title}: held`, await still(() => rows(page)))
      await step('dropped', () => page.mouse.up())
      if (title === 'MATRIX') {
        await grab(page, grip(sheet, 'Intro', 'column '), { x: 0, y: pitch * 1.1 })
        await step('column dropped', () => page.mouse.up())
      }
      if (title === 'LONG LIST') {
        await grab(page, grip(sheet, 'One'), { x: 0, y: 2 })
        record(`${title}: hardly moved`, await rows(page))
        await step('let go at once', () => page.mouse.up())
        await grab(page, grip(sheet, 'One'), { x: 0, y: pitch * 1.2 })
        await page.keyboard.press('Escape')
        record(`${title}: escaped`, await still(() => rows(page)))
        await step('let go after Escape', () => page.mouse.up())
        await grab(page, grip(sheet, 'One'), { x: 0, y: pitch * 1.2 })
        await page.keyboard.press('Control+z')
        await step('undone while held', () => page.mouse.up())
        await grab(page, grip(sheet, 'Two'), { x: 0, y: pitch * 1.2 })
        await changeOutside(world, 'held-list', title, (mod) => { mod.state.items.pop() })
        record(`${title}: a part gone while held`, await still(() => rows(page)))
        await step('let go after the change', () => page.mouse.up())
        await grab(page, grip(sheet, 'Two'), { x: -420, y: pitch * 1.2 })
        await step('let go outside', () => page.mouse.up())
        await step('typed then dragged', async () => {
          await sheet.getByRole('textbox', { name: 'Three title' }).fill('Typed first')
          await grab(page, grip(sheet, 'Typed first'), { x: 0, y: -pitch * 1.1 })
          await page.mouse.up()
        })
        await step('moves with other keys', () => step.press(/^Move Four, /, 'Shift+ArrowDown', 'Control+ArrowDown', 'Home', 'ArrowDown'))
        const scroller = () => page.evaluate(() => { const at = [...document.querySelectorAll('[role="dialog"][aria-label="Mod settings"], [role="dialog"][aria-label="Mod settings"] *')].concat(document.querySelector('.mod-settings-popover') ?? []).find((node) => node.scrollHeight > node.clientHeight + 4 && getComputedStyle(node).overflowY !== 'visible'); return at ? [Math.round(at.scrollTop), at.scrollHeight - at.clientHeight] : null })
        await page.setViewportSize({ width: 1500, height: 560 })
        await still(scroller)
        const box = await page.locator('.mod-settings-popover').first().boundingBox()
        const last = grip(sheet, 'Two')
        await last.scrollIntoViewIfNeeded()
        const from = await last.boundingBox()
        await page.mouse.move(from.x + 5, from.y + 8)
        await page.mouse.down()
        await page.mouse.move(from.x + 5, box.y + box.height - 6, { steps: 8 })
        await until(async () => { const at = await scroller(); return at && at[0] > 1200 }, 'the list to scroll past its end')
        await step('dropped at the end', () => page.mouse.up())
        const back = await grip(sheet, 'Two').boundingBox()
        await page.mouse.move(back.x + 5, back.y + 8)
        await page.mouse.down()
        await page.mouse.move(back.x + 5, box.y + 5, { steps: 8 })
        await until(async () => (await scroller())[0] === 0, 'the list to scroll up')
        await step('dropped at the start', () => page.mouse.up())
        await page.setViewportSize(big)
      }
      await closeSheet(page)
      await save(`${title} saved`)
    }
    await walkHistory(page, record, 'drags')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'mods-settings-outside', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    const names = ['sliderStops', 'matrixNamed', 'padNamed']
    await importBoard(world, page, 'Outside', { cards: names.map((name, index) => modAt(`m${index}`, (index % 4) * 340, Math.floor(index / 4) * 400, spokenMods[name])) })
    await save()
    let turn = 0
    const change = (title, how) => changeOutside(world, `outside-${turn++}`, title, how)
    {
      const title = 'SLIDER STOPS'
      const sheet = await openSheet(page, title)
      const step = sheetSteps(page, record, title)
      await step('typed, then a value changed', async () => { await step.write('Warmth title', 'Half typed', null); await change(title, (mod) => { mod.state.items[0].v = 75 }) })
      await step('typed, then its stop left', async () => { await step.write('Stop label at 100%', 'all of it', null); await change(title, (mod) => { mod.state.steps = 2; mod.state.stops = ['low', 'mid', 'high'] }) })
      await step('typed, then its part left', async () => { await step.write('Formality title', 'Gone soon', null); await change(title, (mod) => { mod.state.items.pop() }) })
      await step('part back', () => change(title, (mod) => { mod.state.items.push({ id: 'back', label: 'BACK', v: 50, frame: '' }) }))
      await step('undo while typing', async () => { await step.write('Back title', 'Then undone', null); await page.keyboard.press('Control+z') })
      await step('undo again', () => page.keyboard.press('Control+z'))
      await step('undo from a button', async () => { await step.write('Back title', 'Saved by undo', null); await sheet.getByRole('button', { name: 'More stops' }).press('Control+z') })
      await step('redo from a button', () => sheet.getByRole('button', { name: 'More stops' }).press('Control+Shift+z'))
      await step('undo from the card', async () => { await cardAt(page, title).getByRole('slider').first().press('ArrowRight'); await cardAt(page, title).getByRole('slider').first().press('Control+z') })
      await step('redo from the card', () => cardAt(page, title).getByRole('slider').first().press('Control+y'))
      record(`${title}: history`, await history(page))
      await step('face moved with a field in focus', async () => { await sheet.getByRole('textbox', { name: 'Saved by undo prompt' }).click(); await cardAt(page, title).getByRole('button', { name: 'Remove SAVED BY UNDO' }).click({ force: true }) })
      await step('typed then the board pressed', async () => { await step.write('Half typed title', 'Kept by the press', null); await page.mouse.click(1300, 1150) })
      await openSheet(page, title)
      await step('typed then escaped', async () => { await page.getByRole('dialog', { name: 'Mod settings' }).getByRole('textbox').first().fill('Never kept'); await page.keyboard.press('Escape') })
      await save(`${title} saved`)
    }
    {
      const title = 'MATRIX'
      const sheet = await openSheet(page, title)
      const step = sheetSteps(page, record, title)
      await step('typed, then its level left', async () => { await step.write('Level 2 name', 'gone', null); await change(title, (mod) => { mod.state.steps = 2; mod.state.stepNames = ['none', 'some']; mod.state.cells = mod.state.cells.map((row) => row.map((cell) => Math.min(cell, 1))) }) })
      await step('level names cleared outside', () => change(title, (mod) => { mod.state.steps = 5; mod.state.stepNames = ['none', '', '', '', ''] }))
      await step('a late level named', () => step.write('Level 3 name', 'rather'))
      await step('undone inside the sheet', () => sheet.getByRole('button', { name: 'More levels' }).press('Control+z'))
      await closeSheet(page)
      await save(`${title} saved`)
    }
    {
      const title = 'PAD'
      await openSheet(page, title)
      const step = sheetSteps(page, record, title)
      await step('end typed, then the point moved', async () => { await step.write('X low end', 'icy', null); await change(title, (mod) => { mod.state.v = { x: 10, y: 25 } }) })
      await step('kept with Enter', () => page.keyboard.press('Enter'))
      await step('end typed, then both ends changed', async () => { await step.write('Y high end', 'typed', null); await change(title, (mod) => { mod.state.axes.y.hi = 'OUTSIDE'; mod.state.axes.x.hi = 'BOTH' }) })
      await step('moved while an end is typed', async () => { await step.write('X high end', 'moves along', null); await step.press(/^Move Warmth, /, 'ArrowDown') })
      await closeSheet(page)
      await save(`${title} saved`)
    }
    await clearSelection(page)
    await walkHistory(page, record, 'outside')
    const { code, failures } = await world.closeNow()
    record('closed', { code, failures, state: closedState(world) })
  },
}, {
  id: 'mods-settings-reopened', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    await importBoard(world, page, 'Reopened', { cards: ['sliderStops', 'mixerRising', 'orderTurned'].map((name, index) => modAt(`m${index}`, index * 340, 0, spokenMods[name])) })
    await save()
    {
      const title = 'MIXER'
      const sheet = await openSheet(page, title)
      const step = sheetSteps(page, record, title)
      const field = sheet.getByRole('textbox', { name: 'Clarity title' })
      await step('composing a title', async () => { await field.click(); await page.keyboard.press('Control+a'); await compose(page, 'に') })
      await step('composing with Enter', async () => { await compose(page, 'にほ'); await page.keyboard.insertText('日本') })
      await step('composed title kept', () => page.keyboard.press('Enter'))
      await step('composing when a button is pressed', async () => { await sheet.getByRole('textbox', { name: 'Depth title' }).click(); await page.keyboard.press('Control+a'); await compose(page, 'ふか'); await grip(sheet, 'Brevity').press('ArrowUp') })
      await step('AI guide opened', () => step.press('AI guide'))
      const guide = sheet.getByRole('textbox', { name: 'AI guide' })
      await step('composing the guide', async () => { await guide.click(); await page.keyboard.press('Control+End'); await compose(page, ' ま') })
      await step('Escape while composing', () => page.keyboard.press('Escape'))
      await step('guide composed', async () => { await page.keyboard.insertText(' また'); await page.keyboard.press('Control+Enter') })
      await step('guide composed as the sheet closes', async () => { await guide.click(); await page.keyboard.press('Control+End'); await compose(page, ' おわり'); await page.mouse.click(1300, 1150) })
      await save(`${title} saved`)
    }
    {
      const title = 'ORDER'
      const at = await take(page, title)
      const gear = at.getByRole('button', { name: 'Mod settings' })
      const step = sheetSteps(page, record, title)
      await step('closed and opened at once', async () => {
        await gear.click()
        await page.getByRole('dialog', { name: 'Mod settings' }).waitFor()
        await turnAround(gear)
      })
      await step('typed, closed and opened at once', async () => {
        await step.write('Brevity title', 'Before the turn', null)
        await turnAround(gear)
      })
      await closeSheet(page)
      const left = await take(page, 'SLIDER STOPS')
      const where = async () => Object.fromEntries(await Promise.all([['card', left], ['sheet', page.getByRole('dialog', { name: 'Mod settings' })]].map(async ([name, item]) => [name, await item.boundingBox().then((box) => box && Object.values(box).map((side) => Math.round(side / 4)))])))
      const openLeft = async () => { await left.getByRole('button', { name: 'Mod settings' }).click(); await page.getByRole('dialog', { name: 'Mod settings' }).waitFor() }
      await openLeft()
      record('wide places', await still(where))
      await page.setViewportSize({ width: 600, height: 620 })
      record('narrow places', await still(where))
      await closeSheet(page)
      await openLeft()
      record('narrow places again', await still(where))
      await closeSheet(page)
      await page.setViewportSize(big)
      await fitView(page)
      await take(page, title)
      await step('moved to Context', async () => { await at.getByRole('button', { name: 'Mod context' }).click() })
      record('context', await still(async () => (await page.locator('.e-popover').last().innerText()).split('\n')))
      await clearSelection(page)
      await take(page, title)
      for (const [what, text, key] of [['kept', 'Ranking & <b>', 'Enter'], ['dropped', 'Nope', 'Escape'], ['blank', '', 'Enter']]) {
        await cardAt(page, what === 'kept' ? 'ORDER' : 'Ranking & <b>').locator('.mod-card-title').click()
        await page.keyboard.press('Control+a')
        if (text) await page.keyboard.insertText(text); else await page.keyboard.press('Delete')
        await page.keyboard.press('ArrowLeft')
        await page.keyboard.press(key)
        record(`title ${what}`, await still(() => page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))))
      }
      await save(`${title} saved`)
    }
    await clearSelection(page)
    await walkHistory(page, record, 'reopened')
    await world.close()
    record('closed', closedState(world))
  },
}]
