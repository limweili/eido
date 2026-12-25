import { box, cardAt, clearSelection, closedState, importBoard, note, openBoard, outside, parkPointer, tracker, undo } from '../lib/board.mjs'
import {
  big, changeOutside, count, face, filter, matrix, mixer, modAt, order, savedMod, select, slider, spokenMods, switches, take, walkHistory,
} from '../lib/mods-gaps.mjs'

const area = 'board'
const kinds = ['sliderStops', 'dial', 'countRatio', 'switches', 'filterThree', 'mixerRising', 'orderTurned', 'radar', 'matrixNamed']
const grid = (names, columns = 4) => names.map((name, index) => modAt(`m${index}`, (index % columns) * 340, Math.floor(index / columns) * 400, typeof name === 'string' ? spokenMods[name] : name))

async function rename(page, field, text, key) {
  await field.focus()
  await field.press('Control+a')
  if (text) await page.keyboard.insertText(text)
  else await page.keyboard.press('Delete')
  if (key) await page.keyboard.press(key)
}

const held = async (page, from, by, { modifiers = [] } = {}) => {
  for (const key of modifiers) await page.keyboard.down(key)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 5 })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}
const spot = async (locator, across = 0.5, down = 0.5) => { const { x, y, width, height } = await box(locator); return { x: x + width * across, y: y + height * down } }

const grips = {
  sliderStops: [(at) => spot(at.getByRole('slider').first(), 0.25), { x: 60, y: 0 }],
  dial: [(at) => spot(at.getByRole('slider').first()), { x: 20, y: -30 }],
  filterThree: [(at) => spot(at.getByRole('slider').nth(1), 0.27), { x: 60, y: 0 }],
  mixerRising: [(at) => spot(at.getByRole('slider').first()), { x: 0, y: 25 }],
  padNamed: [(at) => spot(at.getByRole('group').first()), { x: -30, y: 20 }],
  selectOwn: [(at) => spot(at.getByRole('radio').first()), { x: 5, y: 0 }],
  orderTurned: [(at) => spot(at.getByRole('listitem').first(), 0.1), { x: 0, y: 45 }],
  radar: [(at) => spot(at.getByRole('slider').first()), { x: 0, y: 25 }],
}

export default [{
  id: 'mods-face-names', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    await importBoard(world, page, 'Names', { cards: grid(kinds) })
    await save()
    for (const name of kinds) {
      const { title } = spokenMods[name]
      const at = await take(page, title)
      const field = at.locator('.mod-face').getByRole('textbox').first()
      const see = async (what) => record(`${title}: ${what}`, { face: await face(page, title), focus: await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName) })
      if (name === 'orderTurned') {
        const token = at.getByRole('listitem').first()
        const edit = async (text, key) => { await page.keyboard.press('Control+a'); if (text) await page.keyboard.insertText(text); else await page.keyboard.press('Delete'); if (key) await page.keyboard.press(key) }
        await token.focus()
        await token.press('F2')
        await edit('First word', 'Enter')
        await see('F2 then Enter')
        await token.press('Enter')
        await edit('Dropped', 'Escape')
        await see('Enter then Escape')
        await token.press('F2')
        await edit('', 'Enter')
        await see('blank')
        await token.getByRole('textbox').dblclick()
        await see('double click')
        await token.press('F2')
        await edit('Second word')
        await token.getByRole('textbox').click()
        await at.getByRole('button', { name: 'Mod context' }).focus()
        await see('left')
        await token.press('F2')
        await edit('Typed while')
        await changeOutside(world, `order-${name}`, title, (mod) => { mod.state.items[0].label = 'OUTSIDE' })
        await see('changed outside while typing')
        await page.keyboard.press('Enter')
        await see('typing kept after the change')
        await token.press('F2')
        await edit('Never kept')
        await changeOutside(world, `order-more-${name}`, title, (mod) => { mod.state.items.push({ id: 'or-new', label: 'NEW', frame: '' }); mod.state.perm.push(3) })
        await see('a part added while typing')
        await save(`${title} saved`)
        continue
      }
      await rename(page, field, 'new & name', 'Enter')
      await see('renamed')
      await rename(page, field, 'dropped', 'Escape')
      await see('escaped')
      await rename(page, field, '', 'Enter')
      await see('blank')
      await rename(page, field, 'new & name', 'Enter')
      await see('same words')
      await field.click()
      await see('clicked')
      await rename(page, field, 'left by focus')
      await at.getByRole('button', { name: 'Mod context' }).focus()
      await see('left')
      if (name === 'matrixNamed') {
        await rename(page, at.locator('.mod-face').getByRole('textbox', { name: 'Matrix row name' }).last(), 'row name', 'Enter')
        await see('row renamed')
      }
      if (['sliderStops', 'filterThree', 'matrixNamed'].includes(name)) {
        await rename(page, field, 'typing')
        await changeOutside(world, `label-${name}`, title, (mod) => { mod.treatOverride = 'From outside' })
        await see('changed outside while typing')
        await page.keyboard.press('Enter')
        await see('typing kept after the change')
        await rename(page, field, 'never kept')
        await changeOutside(world, `part-${name}`, title, (mod) => {
          if (mod.kind === 'matrix') { mod.state.rows.pop(); mod.state.cells.pop() } else (mod.state.items ?? mod.state.lanes).pop()
        })
        await see('a part gone while typing')
      }
      await save(`${title} saved`)
    }
    await clearSelection(page)
    await walkHistory(page, record, 'names')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'mods-face-held-drags', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    const names = Object.keys(grips)
    await importBoard(world, page, 'Held', { cards: [...grid(names), note('n1', 'Beside', 'Beside', 1040, 800)] })
    await save()
    const ends = {
      'the pointer is lost': () => page.locator('.react-flow__node.selected .mod-face').evaluate((node) => {
        const held = [node, ...node.querySelectorAll('*')].find((item) => item.hasPointerCapture(1))
        held.releasePointerCapture(1)
      }),
      'the system takes the pointer': () => page.locator('.react-flow__node.selected .mod-face').evaluate((node) => {
        const held = [node, ...node.querySelectorAll('*')].find((item) => item.hasPointerCapture(1))
        held.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true, cancelable: true }))
      }),
      'the window is hidden': () => page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
        document.dispatchEvent(new Event('visibilitychange'))
        delete document.visibilityState
      }),
    }
    for (const name of names) {
      const { title } = spokenMods[name]
      const [from, by] = grips[name]
      const at = await take(page, title)
      const hold = async () => { await held(page, await from(at), by) }
      const see = async (what) => record(`${title}: ${what}`, await face(page, title))
      const wayOut = Object.entries(ends)[names.indexOf(name) % 3]
      await hold()
      await see('held')
      await wayOut[1]()
      await see(wayOut[0])
      await page.mouse.up()
      await see(`let go after ${wayOut[0]}`)
      await hold()
      await changeOutside(world, `held-${name}`, title, (mod) => { mod.treatOverride = `Outside ${name}`; if (mod.state.items?.[1]?.v === 100) mod.state.items[1].v = 0 })
      await see('changed outside while held')
      await page.mouse.move(700, 1200, { steps: 3 })
      await page.mouse.up()
      await see('let go after the outside change')
      await take(page, title)
      await hold()
      await page.mouse.up()
      await see('dragged')
      await save(`${title} saved`)
    }
    const title = spokenMods.dial.title
    await take(page, title)
    await held(page, await grips.dial[0](cardAt(page, title)), grips.dial[1])
    const { ideaId, cardId } = savedMod(world, title)
    record('deleted while held', await outside(world, 'gone', [['mod-instance.delete', { ideaId, cardId }]]))
    await page.mouse.up()
    await save('after the delete')
    record('cards', await page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))))
    await undo(page)
    await save('after undo')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'mods-face-limits', area,
  async run(world, record) {
    const page = await openBoard(world, big)
    const save = tracker(world, record)
    const cards = [
      filter('BANDS', 0, [], [['LOW', 'between', 20, 60], ['TOP', 'at-least', 40, 100], ['MOST', 'no-more-than', 0, 70]]),
      filter('STEPPED', 4, ['', '', '', '', ''], [['LOW', 'between', 25, 75], ['TOP', 'at-least', 100, 100], ['NONE', 'no-more-than', 0, 0]]),
      mixer('ALL IN ONE', [['FULL', 100], ['EMPTY', 0], ['NOTHING', 0]]),
      count('COUNTS', 'number', 4, [['A', 0], ['B', 10], ['C', 9]]),
      slider('LAST', 0, [], [['ONE', 50], ['TWO', 0]]),
      switches('SWITCHES', [['ONE', true], ['TWO', false]]),
      order('RANKS', [0, 1, 2], [['ONE'], ['TWO'], ['THREE']]),
      select('PICKS', 2, [['ONE'], ['TWO'], ['THREE'], ['FOUR'], ['FIVE']]),
    ]
    await importBoard(world, page, 'Limits', { cards: [...grid(cards), modAt('wide', 0, 800, matrix('NARROW', 3, ['', '', ''], ['R1', 'R2'], ['C1', 'C2', 'C3'], [[0, 1, 2], [2, 1, 0]]), { size: { width: 260, height: 260 } }), modAt('roomy', 420, 800, matrix('ROOMY', 3, ['', '', ''], ['R1', 'R2'], ['C1', 'C2', 'C3'], [[0, 1, 2], [2, 1, 0]]), { size: { width: 420, height: 260 } })] })
    await save()
    const on = async (title) => {
      const at = await take(page, title)
      return { at, see: async (what) => record(`${title}: ${what}`, await face(page, title)) }
    }
    for (const title of ['BANDS', 'STEPPED']) {
      const { at, see: look } = await on(title)
      const see = async (what) => { await look(what); if (await at.getByRole('slider').first().getAttribute('aria-disabled') === 'true') await take(page, title) }
      for (const [index, what] of [[0, 'first'], [1, 'second'], [2, 'third']]) for (const turn of [1, 2, 3]) {
        await at.getByRole('button', { name: /^Change / }).nth(index).press('Enter')
        await see(`${what} mode ${turn}`)
      }
      const band = at.getByRole('slider').first()
      for (const [what, across, by] of [['low end dragged', 0.21, 20], ['low end past the high end', 0.3, 160], ['band dragged', 0.6, 30], ['band dragged past the end', 0.6, 160], ['high end dragged back', 0.97, -60]]) {
        await held(page, await spot(band, across), { x: by, y: 0 })
        await page.mouse.up()
        await see(what)
      }
      for (const keys of [['Shift+ArrowRight'], ['Shift+ArrowLeft', 'Shift+ArrowLeft'], ['Alt+ArrowLeft'], ['Alt+ArrowRight'], ['Shift+End'], ['Shift+Home'], ['Alt+Home'], ['Alt+End'], ['Home'], ['End'], ['ArrowLeft']]) {
        await band.focus()
        for (const key of keys) await band.press(key)
        await see(`band ${keys.join(' ')} ${keys.length}`)
      }
      for (const [index, what] of [[1, 'at least'], [2, 'no more than']]) {
        const lane = at.getByRole('slider').nth(index)
        for (const key of ['Home', 'End', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) { await lane.focus(); await lane.press(key); await see(`${what} ${key}`) }
        await held(page, await spot(lane, 0.5), { x: 40, y: 0 })
        await page.mouse.up()
        await see(`${what} dragged`)
      }
      await save(`${title} saved`)
    }
    {
      const { at, see } = await on('ALL IN ONE')
      await at.getByRole('slider').first().focus()
      await page.keyboard.press('End')
      await see('no room to give')
      await parkPointer(page)
      await at.getByRole('button', { name: 'Remove FULL' }).click()
      await see('the only share removed')
      await save('ALL IN ONE saved')
    }
    {
      const { at, see } = await on('COUNTS')
      for (const [turn, label] of ['Decrease A', 'Increase B', 'Increase C', 'Increase C'].entries()) { await at.getByRole('button', { name: label }).click({ force: true }); await see(`${turn} ${label}`) }
      for (const turn of [1, 2, 3]) { await at.getByRole('button', { name: /^Count mode/ }).click(); await see(`mode ${turn}`) }
      await save('COUNTS saved')
    }
    for (const [title, label] of [['LAST', 'Remove TWO'], ['SWITCHES', 'Remove ONE'], ['RANKS', 'Remove TWO'], ['PICKS', 'Remove THREE']]) {
      const { at, see } = await on(title)
      const remove = at.getByRole('button', { name: label })
      await remove.focus()
      await page.keyboard.press('Enter')
      await see('removed with a key')
      record(`${title}: tips left`, await page.locator('.e-tooltip').evaluateAll((tips) => tips.filter((tip) => tip.dataset.state !== 'exiting').map((tip) => tip.textContent)))
      await save(`${title} saved`)
    }
    for (const title of ['NARROW', 'ROOMY']) {
      const { at, see } = await on(title)
      const size = async () => { const { width } = await box(at); return Math.round(width) }
      const widths = [await size()]
      for (const turn of [1, 2, 3]) {
        await at.getByRole('button', { name: 'Add a matrix column' }).press('Enter')
        await see(`column ${turn}`)
        widths.push(await size())
      }
      record(`${title}: widths`, widths)
      await save(`${title} saved`)
      await undo(page)
      record(`${title}: width after undo`, await size())
    }
    await walkHistory(page, record, 'limits')
    await world.close()
    record('closed', closedState(world))
  },
}]
