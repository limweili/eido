import { begin, boardFile, boardRests, both, card, drag, finish, fit, nextFrames, note, picture, placeOf, savedRows, until, viewport, wire, zoomTo } from '../lib/screens.mjs'
import { head, view } from '../lib/screens-gaps.mjs'

const area = 'screens'
const title = (id, x, y, text) => ({ id, kind: 'title', blocks: [{ id: `b-${id}`, text }], position: { x, y }, size: { width: 420, height: 120 } })
const shapes = (world) => Object.fromEntries(savedRows(world, 'card').map(({ saved }) => [saved.title ?? saved.kind, { position: saved.position, size: saved.size }]))
const chosen = (page) => page.locator('.react-flow__node.selected').evaluateAll((all) => all.map((one) => one.dataset.id.split('-').at(-1)).sort())
const facts = (page) => page.locator('.board-overview-layer canvas, canvas.board-overview-layer, canvas[data-rendered-card-count]').first().evaluate(({ dataset }) => Object.fromEntries(['representation', 'renderedCardCount', 'renderedConnectionCount', 'renderedConnectionBadgeCount', 'omittedConnectionBadgeCount', 'resizeAnchorCount', 'paintedLabelCount', 'reactCardCount'].map((key) => [key, dataset[key]])))

export default [{
  id: 'screens-far-actions', area,
  async run(world, record) {
    const file = boardFile('web', 'From afar', {
      cards: [
        note('one', 0, 0, 'One', { title: 'One', size: { width: 600, height: 400 } }), note('two', 1200, 0, 'Two', { title: 'Two', size: { width: 600, height: 400 } }), note('three', 2400, 0, 'Three', { title: 'Three', size: { width: 600, height: 400 } }),
        note('four', 0, 900, 'Four', { title: 'Four', size: { width: 600, height: 400 } }), note('five', 1200, 900, 'Five', { title: 'Five', size: { width: 600, height: 400 } }), title('head', 2400, 900, 'A heading that is far away'),
      ],
      connections: [wire('w-1', 'one', 'two'), wire('w-2', 'two', 'three', { polarity: 'pushesAgainst' }), wire('w-3', 'four', 'five', { role: 'modifies' }), wire('w-4', 'one', 'five', { strength: 'weak' })],
    })
    const { page, snap, press, step } = await begin(world, record, { board: file, dark: true })
    await page.locator('[data-rendered-card-count]').first().waitFor({ state: 'attached' })
    const click = async (x, y, options) => { const place = await placeOf(page, x, y); await page.mouse.click(place.x, place.y, options); await nextFrames(page) }
    const dialog = page.getByRole('dialog')
    const tools = page.getByRole('toolbar', { name: 'Selected card actions' })
    const changed = async (name, before) => {
      await until(() => JSON.stringify(shapes(world)) !== before, `${name} to be saved`)
      await world.settle()
      record(name, shapes(world))
    }
    for (const zoom of [0.27, 0.13]) {
      const at = (name) => `far-${zoom}-${name}`
      await fit(page)
      await zoomTo(page, zoom)
      await boardRests(page)
      await page.mouse.move(2, 200)
      await snap(at('rest'))
      record(at('facts'), await facts(page))
      await click(900, 200)
      await dialog.waitFor()
      await snap(at('badge-pressed'), both)
      await press('Escape')
      await until(async () => !await dialog.count(), 'the badge to close')
      if (zoom === 0.27) {
        await click(1070, 200)
        await until(async () => await dialog.count() === 1, 'the line to open where it was pressed')
        await snap(at('line-pressed'))
        await press('Escape')
        await until(async () => !await dialog.count(), 'the line to close')
      }
      await step(at('title-hover'), async () => { const place = await placeOf(page, 2500, 950); await page.mouse.move(place.x, place.y) }, both)
      if (zoom !== 0.27) continue
      await step(at('title-pressed'), async () => { await click(2500, 950); await tools.waitFor() })
      await press('Escape')
      await until(async () => (await facts(page)).resizeAnchorCount === '0' && !await tools.count(), 'the title to be let go')
      await step(at('card-pressed'), async () => { await click(300, 200); await tools.getByRole('button', { name: 'Copy card link' }).waitFor() })
      await page.keyboard.down('Shift')
      await click(1500, 200)
      await click(300, 1100)
      await page.keyboard.up('Shift')
      await snap(at('three-chosen'))
      record(at('three-chosen-ids'), await chosen(page))
      let before = JSON.stringify(shapes(world))
      await drag(page, await placeOf(page, 1500, 250), await placeOf(page, 1600, 400), 12)
      await changed(at('three-moved'), before)
      await snap(at('three-moved-seen'))
      before = JSON.stringify(shapes(world))
      await press('Control+z')
      await changed(at('three-back'), before)
      await press('Escape')
      const first = JSON.stringify(shapes(world).One)
      await click(300, 200)
      await until(async () => (await facts(page)).resizeAnchorCount === '4', 'the corners to show')
      for (const [corner, from, to] of [['last', [600, 400], [780, 560]], ['first', [0, 0], [-160, -120]], ['small', [780, 560], [60, 40]]]) {
        before = JSON.stringify(shapes(world))
        await drag(page, await placeOf(page, ...from), await placeOf(page, ...to), 10)
        await changed(at(`corner-${corner}`), before)
        await snap(at(`corner-${corner}-seen`))
      }
      before = JSON.stringify(shapes(world))
      await press('Control+z')
      await until(() => JSON.stringify(shapes(world)) !== before, 'the size to come back')
      await world.settle()
      record(at('one-undo-is-enough'), JSON.stringify(shapes(world).One.size) === '{"height":681,"width":940}')
      for (let more = 0; more < 60 && JSON.stringify(shapes(world).One) !== first; more++) {
        before = JSON.stringify(shapes(world))
        await press('Control+z')
        await until(() => JSON.stringify(shapes(world)) !== before, 'the next step back')
      }
      record(at('sizes-back'), shapes(world))
      await press('Escape')
      await view(page, 300, 200, 1)
      await until(async () => Math.round((await card(page, /^Note: One/).boundingBox())?.width ?? 0) === 600, 'the Card to show its size again')
      await snap(at('size-back-near'))
      await fit(page)
      await zoomTo(page, zoom)
      await boardRests(page)
      const [from, to] = [await placeOf(page, -150, -200), await placeOf(page, 1900, 480)]
      await page.keyboard.down('Shift')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 })
      await page.mouse.move(to.x, to.y, { steps: 6 })
      await page.mouse.up()
      await page.keyboard.up('Shift')
      await boardRests(page)
      record(at('box-chosen'), await chosen(page))
      await snap(at('box-chosen-seen'))
      await press('Escape')
    }
    await fit(page)
    await zoomTo(page, 0.42)
    await boardRests(page)
    const count = (number) => until(async () => (await chosen(page)).length === number, `${number} chosen Cards`)
    await card(page, /^Note: Three/).click({ ...head, delay: 120 })
    await count(1)
    await page.keyboard.down('Shift')
    await card(page, /^Note: Two/).click({ ...head, delay: 120 })
    await count(2)
    await card(page, /^Note: Five/).click({ ...head, delay: 120 })
    await count(3)
    await page.keyboard.up('Shift')
    record('near-chosen', await chosen(page))
    await snap('near-chosen-seen')
    await view(page, 1500, 200, 1)
    await page.keyboard.down('Shift')
    await card(page, /^Note: Two/).click({ ...head, delay: 120 })
    await count(2)
    await page.keyboard.up('Shift')
    await world.settle()
    record('near-one-less', await chosen(page))
    await press('Escape')
    await fit(page)
    await zoomTo(page, 0.42)
    await boardRests(page)
    await card(page, /^Note: Three/).getByText('Three', { exact: true }).last().dblclick()
    await page.keyboard.type('Typed ')
    await card(page, /^Note: Two/).click(head)
    await snap('left-the-editor')
    await finish(world, record)
  },
}, {
  id: 'screens-heavy-board', area,
  async run(world, record) {
    const long = (word, count) => Array.from({ length: count }, (_, index) => `${word}${index % 97}`).join(' ')
    const cards = [note('huge', 0, 0, long('huge', 26_000), { title: 'Huge note' })]
    for (let index = 1; index < 16; index++) cards.push(note(`n${index}`, (index % 4) * 340, Math.floor(index / 4) * 260, index === 5 ? `${'Unbroken'.repeat(30)} tail` : index === 6 ? '' : long(`part${index}-`, 9_000), { title: `Note ${index}`, assets: index === 7 ? [picture('p', 'photo.png', [200, 60, 40])] : [] }))
    cards.push(title('head', 0, 1060, 'A heading below the notes'), { id: 'box', kind: 'group', title: 'Box', blocks: [], position: { x: 1400, y: 0 }, size: { width: 420, height: 380 } })
    const connections = Array.from({ length: 60 }, (_, index) => wire(`w-${index}`, `n${1 + index % 15}`, `n${1 + (index * 7 + 3 + Math.floor(index / 15)) % 15}`)).filter(({ from, to }, index, all) => from.cardId !== to.cardId && all.findIndex((one) => one.from.cardId === from.cardId && one.to.cardId === to.cardId) === index)
    const { page, snap, press } = await begin(world, record, { board: boardFile('web', 'Heavy', { cards, connections }), dark: true })
    await page.locator('[data-rendered-card-count]').first().waitFor({ state: 'attached' })
    for (const zoom of [0.6, 0.34, 0.27, 0.05]) {
      await fit(page)
      await zoomTo(page, zoom)
      await boardRests(page)
      await page.mouse.move(2, 200)
      await world.settle()
      await snap(`zoom-${zoom}`, zoom === 0.6 ? both : {})
      record(`zoom-${zoom}-facts`, await facts(page))
    }
    await fit(page)
    await zoomTo(page, 0.6)
    await boardRests(page)
    const huge = await placeOf(page, 100, 90)
    await page.mouse.click(huge.x, huge.y)
    await world.settle()
    await snap('huge-chosen')
    const corner = await placeOf(page, 280, 200)
    const before = JSON.stringify(shapes(world))
    await drag(page, corner, { x: corner.x + 40, y: corner.y + 30 }, 8)
    await until(() => JSON.stringify(shapes(world)) !== before, 'the size to be saved')
    record('huge-resized', shapes(world)['Huge note'])
    await press('Escape')
    await zoomTo(page, 0.34)
    record('last-view', Number((await viewport(page)).zoom.toFixed(3)))
    await world.settle()
    await snap('huge-between')
    await finish(world, record)
  },
}]
