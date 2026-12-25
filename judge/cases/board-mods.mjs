import { mod, modKinds } from '../lib/screens.mjs'
import {
  box, card, cardAt, clearSelection, closedState, dock, fitView, history, importBoard, middle, note, openBoard, parkPointer, pick, picked, redo, shot,
  tracker, undo,
} from '../lib/board.mjs'

const area = 'board'
const grid = (kinds) => ({ cards: kinds.map((kind, index) => mod(kind, (index % 4) * 320, Math.floor(index / 4) * 380)) })
const values = (at) => at.locator('[role="slider"], [role="switch"], [role="radio"], [role="listitem"], button, input').evaluateAll((items) => items.filter((item) => !/^(Resize|Mod colour|Mod title|Mod context|Mod settings)/.test(item.getAttribute('aria-label') ?? '')).map((item) => [
  item.getAttribute('aria-label') ?? item.textContent, /^Increase/.test(item.getAttribute('aria-label')) ? item.parentElement.textContent : null, item.getAttribute('aria-valuenow'), item.getAttribute('aria-valuetext'), item.getAttribute('aria-checked'), item.disabled ? 'off' : 'on',
].filter((part) => part !== null).join(' | ')))
const clearUndo = async (page, record, name, at) => {
  const seen = []
  while ((await history(page)).undo) { await undo(page); await page.waitForTimeout(80); seen.push(await values(at)) }
  record(`${name}-undone`, seen)
}

async function useFace(page, at, kind, record) {
  const seen = []
  const see = async (what) => { await page.waitForTimeout(60); seen.push([what, await values(at)]) }
  const sliders = at.getByRole('slider')
  if (await sliders.count()) {
    const first = sliders.first()
    const { x, y, width, height } = await box(first)
    const start = { x: x + width / 2, y: y + height / 2 }
    const pull = async (dx, dy) => {
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + dx, start.y + dy, { steps: 5 })
    }
    await pull(18, -18)
    await page.mouse.up()
    await see('dragged')
    await pull(-22, 14)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await see('window left')
    await page.mouse.up()
    await see('let go')
    await parkPointer(page)
    await sliders.last().focus()
    for (const key of ['ArrowRight', 'ArrowUp', 'Shift+ArrowRight', 'ArrowLeft', 'ArrowDown', 'PageUp', 'PageDown', 'End', 'Home', 'ArrowRight']) { await page.keyboard.press(key); await see(key) }
  }
  if (kind === 'filter') {
    for (let index = 0; index < 4; index++) { await at.getByRole('button', { name: /filter mode$/ }).click(); await see('mode') }
    await at.getByRole('slider').first().focus()
    await page.keyboard.press('ArrowRight')
    await see('ArrowRight')
  }
  if (kind === 'count') {
    const step = async (name) => { const button = at.getByRole('button', { name }); if (await button.isEnabled()) await button.click(); await see(String(name)) }
    for (const name of [/^Increase/, /^Increase/, /^Decrease/]) await step(name)
    for (let index = 0; index < 4; index++) { await at.getByRole('button', { name: /^Count mode/ }).click(); await see('mode'); await step(/^Increase/); await step(/^Decrease/) }
  }
  if (kind === 'switch') {
    await at.getByRole('switch').first().click()
    await see('click')
    for (const key of [' ', 'Enter']) { await at.getByRole('switch').last().press(key); await see(key) }
  }
  if (kind === 'select') {
    await at.getByRole('radio').nth(1).click()
    await see('click')
    await at.getByRole('radio').nth(1).focus()
    for (const key of ['ArrowRight', 'ArrowLeft', 'End', 'Home', 'ArrowLeft', ' ', 'Enter']) { await page.keyboard.press(key); await see(key) }
  }
  if (kind === 'order') {
    const items = at.getByRole('listitem')
    const [from, to] = [await middle(items.nth(0)), await box(items.nth(2))]
    await page.mouse.move(from.x + 30, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 30, to.y + to.height * 0.8, { steps: 8 })
    await page.mouse.up()
    await see('dragged')
    await items.nth(0).focus()
    for (const key of ['ArrowDown', 'ArrowUp', 'End', 'Home', 'Alt+ArrowDown']) { await page.keyboard.press(key); await see(key) }
  }
  if (kind === 'matrix') {
    const cell = at.getByRole('button', { name: /^WARMTH on INTRO/ })
    for (let index = 0; index < 3; index++) { await cell.click(); await see('click') }
    await cell.focus()
    for (const key of ['ArrowRight', 'ArrowLeft', 'End', 'Home', ' ', 'Enter']) { await page.keyboard.press(key); await see(key) }
  }
  record(`${kind}-used`, seen)
}

const faces = (id, kinds) => ({
  id, area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    for (const kind of kinds) {
      await importBoard(world, page, `Face ${kind}`, { cards: [mod(kind, 0, 0), note(`far-${kind}`, 'Far', 'Far body', 700, 500)] })
      await save()
      const at = cardAt(page, kind.toUpperCase())
      await pick(page, kind.toUpperCase())
      await useFace(page, at, kind, record)
      await save(kind)
      await parkPointer(page)
      record(`${kind}-screen`, await shot(world))
      await clearUndo(page, record, kind, at)
      await save(`${kind}-start`)
    }
    await world.close()
    record('closed', closedState(world))
  },
})

export default [faces('board-mod-values', ['mixer', 'filter', 'slider', 'dial', 'count', 'switch']), faces('board-mod-values-more', ['pad', 'select', 'order', 'radar', 'matrix']), {
  id: 'board-mod-parts', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Parts', grid(['mixer', 'slider', 'dial', 'count', 'switch', 'select', 'order', 'filter']))
    await importBoard(world, page, 'Parts two', grid(['radar', 'matrix', 'pad']))
    await save()
    const grow = async (kind) => {
      await clearSelection(page)
      const title = kind.toUpperCase()
      const at = cardAt(page, title)
      await pick(page, title)
      const adds = at.getByRole('button', { name: /^Add (a|an) (?!Mod)/ })
      const names = await adds.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')))
      const grown = []
      for (const name of names) {
        const add = at.getByRole('button', { name, exact: true })
        for (let count = 0; count < 14 && await add.count() && await add.isEnabled(); count++) { await add.press('Enter'); await page.waitForTimeout(50); grown.push(name) }
      }
      record(`${kind}-grown`, [names, grown.length, await values(at)])
      await save(`${kind}-full`)
      record(`${kind}-full-screen`, await shot(world))
      const removed = []
      const removes = at.getByRole('button', { name: /^Remove / })
      for (let count = 0; count < 26; count++) {
        const names = await removes.evaluateAll((items) => items.filter((item) => !item.disabled).map((item) => item.getAttribute('aria-label')))
        if (!names.length) break
        const before = await removes.count()
        removed.push(names.at(-1))
        await at.getByRole('button', { name: names.at(-1), exact: true }).last().press('Enter')
        await page.waitForTimeout(50)
        if (await removes.count() === before) break
      }
      record(`${kind}-shrunk`, [removed, await values(at)])
      await save(`${kind}-least`)
      await undo(page)
      await save(`${kind}-undo`)
    }
    for (const kind of ['radar', 'matrix', 'pad']) await grow(kind)
    await page.keyboard.press('Control+k')
    await page.getByRole('button', { name: 'Open "Parts"', exact: true }).click()
    await page.locator('header .idea-pill', { hasText: /^Parts$/ }).waitFor()
    await page.keyboard.press('Escape')
    await fitView(page)
    await save()
    for (const kind of ['mixer', 'slider', 'dial', 'count', 'switch', 'select', 'order', 'filter']) await grow(kind)
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-add-mods', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Library', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), card('askAi', 'a1', 'Asker', 500, 0, { size: { width: 380, height: 300 } })] })
    await save()
    const library = page.getByRole('menu', { name: 'Mod library' })
    for (const kind of modKinds) {
      await dock(page, 'Add Mod').click()
      await library.getByRole('menuitem', { name: kind.toUpperCase(), exact: true }).click()
      await save(`free-${kind}`)
    }
    record('free-picked', await picked(page))
    await fitView(page)
    record('free-screen', await shot(world))
    for (let index = 1; index <= 3; index++) { await undo(page); await save(`free-undo-${index}`) }
    await clearSelection(page)
    await page.keyboard.press('m')
    await save('by-key')
    record('library-by-key', await library.count())
    if (!await library.count()) await dock(page, 'Add Mod').click()
    await library.waitFor()
    await page.waitForTimeout(150)
    const visited = []
    for (const key of ['ArrowDown', 'ArrowDown', 'End', 'ArrowUp', 'Home', 'ArrowRight']) { await page.keyboard.press(key); visited.push([key, await page.evaluate(() => document.activeElement.textContent.slice(0, 40))]) }
    record('library-keys', visited)
    await page.keyboard.press('Escape')
    record('library-closed', await library.count())
    await page.keyboard.press('Escape')
    await importBoard(world, page, 'Attached', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), card('askAi', 'a1', 'Asker', 500, 0, { size: { width: 380, height: 300 } })] })
    await save()
    const attach = async (title, kind, name) => {
      await clearSelection(page)
      await pick(page, title)
      await cardAt(page, title).getByRole('button', { name: 'Add Mod', exact: true }).press('Enter')
      await library.getByRole('menuitem', { name: kind, exact: true }).click()
      await save(name)
    }
    await attach('Asker', 'DIAL', 'on-ask')
    await attach('Asker', 'SWITCH', 'on-ask-second')
    await attach('Alpha', 'COUNT', 'on-note')
    await fitView(page)
    record('attached-screen', await shot(world))
    record('attached-picked', await picked(page))
    for (let index = 1; index <= 4; index++) { await undo(page); await save(`attach-undo-${index}`) }
    await redo(page)
    await save('attach-redo')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-mod-settings', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Settings', { cards: [{ ...mod('slider', 0, 0) }, note('n1', 'Alpha', 'Alpha body', 700, 0), mod('radar', 0, 400)] })
    await save()
    const at = (title = 'SLIDER') => cardAt(page, title)
    const sheet = page.getByRole('dialog', { name: 'Mod settings' })
    const open = async (title) => { await clearSelection(page); await pick(page, title ?? 'SLIDER'); await at(title).getByRole('button', { name: 'Mod settings' }).click(); await sheet.waitFor() }
    await pick(page, 'SLIDER')
    const rename = async (text, key) => {
      await at().getByRole('button', { name: 'Mod title' }).click()
      const field = at().getByRole('textbox', { name: 'Mod title' })
      await field.fill(text)
      await field.press(key)
    }
    await rename('Not kept', 'Escape')
    await save('title-escape')
    await rename('   ', 'Enter')
    await save('title-blank')
    await at().getByRole('button', { name: 'Mod colour' }).click()
    await page.getByRole('radio', { name: 'Set Mod colour Blue' }).click()
    await save('colour')
    await page.getByRole('radio', { name: 'Body fill' }).click()
    await save('fill')
    await page.keyboard.press('Escape')
    await clearSelection(page)
    record('coloured-screen', await shot(world))
    await undo(page)
    await save('colour-undo')
    record('history-after-colour', await history(page))
    await pick(page, 'SLIDER')
    await at().getByRole('button', { name: 'Mod context' }).click()
    const context = page.getByRole('dialog', { name: 'Mod context' })
    record('context', await context.ariaSnapshot())
    record('context-screen', await shot(world))
    await page.keyboard.press('Escape')
    await open()
    await sheet.getByRole('textbox', { name: 'Warmth title' }).fill('Kindness')
    await sheet.getByRole('textbox', { name: 'Formality prompt' }).fill('Write like a letter')
    await page.mouse.click(1200, 640)
    await save('closed-outside')
    record('sheet-after-outside', await sheet.count())
    await open()
    await sheet.getByRole('textbox', { name: 'Kindness title' }).fill('Never saved')
    await page.keyboard.press('Escape')
    await save('closed-by-escape')
    if (await sheet.count()) await page.keyboard.press('Escape')
    await open()
    await sheet.getByRole('textbox', { name: 'Kindness title' }).fill('Care')
    await at().getByRole('button', { name: 'Mod settings' }).click()
    await save('closed-by-toggle')
    record('sheet-after-toggle', await sheet.count())
    if (!await sheet.count()) await open()
    await sheet.getByRole('button', { name: 'More stops' }).click()
    await sheet.getByRole('button', { name: 'More stops' }).click()
    await save('stops')
    record('stops-sheet', await sheet.ariaSnapshot())
    const stop = sheet.getByRole('textbox', { name: /^Stop label/ }).first()
    if (await stop.count()) { await stop.fill('barely'); await stop.press('Tab') }
    await save('stop-named')
    const move = sheet.getByRole('button', { name: /^Move / })
    await move.first().focus()
    await page.keyboard.press('ArrowDown')
    await save('row-moved')
    await sheet.getByRole('button', { name: 'AI guide' }).click()
    const guide = sheet.getByRole('textbox', { name: 'AI guide' })
    await guide.click()
    await page.keyboard.press('Control+a')
    await page.keyboard.insertText('Use 0 for none.')
    await sheet.getByRole('textbox', { name: 'Formality title' }).focus()
    await save('guide')
    record('guide-screen', await shot(world))
    await sheet.getByRole('button', { name: 'Reset AI guide' }).press('Enter')
    await save('guide-reset')
    const reset = sheet.getByRole('button', { name: /^Reset Formality/ })
    record('can-reset-row', await reset.count())
    if (await reset.count()) { await reset.first().press('Enter'); await save('row-reset') }
    await sheet.getByRole('textbox', { name: 'Formality title' }).fill('Draft name')
    await page.keyboard.press('Control+z')
    await save('undo-with-draft')
    record('undo-with-draft-sheet', await sheet.ariaSnapshot())
    await page.keyboard.press('Control+y')
    await save('redo')
    await page.mouse.click(1200, 640)
    await clearSelection(page)
    await save('sheet-left')
    let step = 0
    while ((await history(page)).undo && step < 12) { await undo(page); await save(`undo-${++step}`) }
    await open('RADAR')
    record('radar-sheet', await sheet.ariaSnapshot())
    record('radar-screen', await shot(world))
    await page.keyboard.press('Escape')
    await world.close()
    record('closed', closedState(world))
  },
}]
