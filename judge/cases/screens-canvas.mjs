import { isDeepStrictEqual } from 'node:util'
import { utimesSync, writeFileSync } from 'node:fs'
import { begin, boardFile, boardRests, both, button, card, centreOn, drag, finish, focused, mixedBoard, modKinds, note, pasteText, placeOf, poke, roles, savedRows, solidPng, until, viewport, wire, zoomTo, fit, stillView, takesKeys, writeIn } from '../lib/screens.mjs'

const area = 'screens'
const scene = (page) => page.locator('.board-flow').first().evaluate((element) => Object.fromEntries([...element.attributes].filter(({ name }) => /^data-(?!testid)/.test(name)).map(({ name, value }) => [name, value])))
const repaint = async (world) => {
  for (const colorScheme of ['dark', 'light']) { await world.page.emulateMedia({ colorScheme }); await world.screen() }
}
const changedOnDisk = (read, before) => until(() => !isDeepStrictEqual(read(), before), 'the move to be saved')
const chosen = (page) => page.getByRole('group', { name: /, Selected$/ }).evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')).sort())
const rounded = async (page) => Object.fromEntries(Object.entries(await viewport(page)).map(([key, value]) => [key, Number(value.toFixed(3))]))

export default [{
  id: 'screens-copy-delete', area,
  async run(world, record) {
    const other = boardFile('other', 'Other board', { cards: [note('o1', 0, 0, 'Already here', { title: 'Here' })] })
    const board = boardFile('copy', 'Copy board', {
      cards: [note('one', 0, 0, 'First words', { title: 'First' }), note('two', 340, 0, 'Second words', { title: 'Second' }), { id: 'pile', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: '', position: { x: 0, y: 260 }, size: { width: 640, height: 300 } }, note('in', 40, 330, 'Inside words', { title: 'Inside', groupId: 'pile' })],
      connections: [wire('w-one', 'one', 'two', { polarity: 'pushesAgainst', reason: 'They disagree' })],
    })
    const { page, step, press, snap } = await begin(world, record, { boards: [other, board], dark: true })
    const choose = (name, options) => card(page, name).first().click({ position: { x: 120, y: 14 }, ...options })
    const saved = async (name) => { await world.advance(); record(`${name}-saved`, savedRows(world, 'card', 'block', 'connection').map(({ saved: row, ...rest }) => ({ ...rest, row }))) }
    await step('all', () => press('Control+a'), both)
    await press('Control+c')
    record('all-copied', await world.clipboard())
    await press('Escape')
    await choose(/^Note: First/)
    await choose(/^Note: Second/, { modifiers: ['Shift'] })
    record('chosen', await chosen(page))
    await press('Control+c')
    record('two-copied', await world.clipboard())
    await page.mouse.move(980, 420)
    await step('pasted', () => press('Control+v'), { hover: true })
    await saved('pasted')
    await step('undo-paste', () => press('Control+z'))
    await choose(/^Note: First/)
    await press('Control+c')
    await pasteText(world, 'Words from another app')
    await snap('outside-words-win')
    await saved('outside-words-win')
    await press('Control+z')
    await poke(button(page, 'Connection').first())
    await press('Escape')
    await choose(/^Note: First/)
    await step('deleted', () => press('Delete'))
    await saved('deleted')
    await step('undo-delete', () => press('Control+z'))
    await choose(/^Group: Pile/)
    await step('ask-group', () => press('Backspace'), both)
    await step('cancel-group', () => button(page.getByRole('dialog'), 'Cancel').click())
    await press('Escape')
    await choose(/^Group: Pile/)
    await press('Delete')
    await step('group-gone', () => button(page.getByRole('dialog'), 'Delete group').click())
    await saved('group-gone')
    await press('Escape')
    const from = await placeOf(page, -30, -30)
    const to = await placeOf(page, 640, 220)
    await page.keyboard.down('Shift')
    await drag(page, from, to)
    await page.keyboard.up('Shift')
    await snap('boxed')
    record('boxed-names', await chosen(page))
    await press('Control+c')
    await press('Control+k')
    await button(page.getByRole('dialog', { name: 'Boards' }), 'Open "Other board"').click()
    await button(page.locator('header'), 'Other board').waitFor()
    await world.settle()
    await snap('opened-elsewhere')
    await page.mouse.move(700, 500)
    await step('pasted-elsewhere', () => press('Control+v'), { hover: true })
    await saved('pasted-elsewhere')
    await finish(world, record)
  },
}, {
  id: 'screens-paste-kinds', area,
  async run(world, record) {
    world.shortenTimer(8_000, 60_000)
    const { page, step, snap, press } = await begin(world, record, { board: boardFile('paste', 'Paste board', { cards: [note('one', 0, 0, 'First words', { title: 'First' })] }) })
    const count = () => card(page, /^Note/).count()
    const paste = async (name, entry, at) => {
      const before = await count()
      await page.mouse.move(at.x, at.y)
      await world.setClipboard(entry)
      await press('Control+v')
      if (name !== 'unknown-file') await until(async () => await count() > before, `${name} to arrive`)
      await world.settle()
      await snap(name, { hover: true })
      await press('Escape')
      await fit(page)
      await world.screen()
    }
    const file = (type, name, bytes) => ({ type, name, base64: bytes.toString('base64') })
    await paste('plain', { type: 'text/plain', value: 'Two lines\nof plain words' }, { x: 900, y: 200 })
    await paste('markdown', { type: 'text/plain', value: '# Heading\n\n- one\n- **two**\n\n> quote' }, { x: 1000, y: 500 })
    await paste('web-address', { type: 'text/plain', value: 'https://shop.invalid/page' }, { x: 200, y: 600 })
    await paste('picture', file('image/png', 'green.png', solidPng(300, 180, [30, 150, 80])), { x: 1, y: 1 })
    await paste('large-picture', file('image/png', 'large.png', solidPng(2600, 1400, [120, 70, 190])), { x: 300, y: 200 })
    await paste('pdf', file('application/pdf', 'paper.pdf', Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF')), { x: 1100, y: 650 })
    await paste('unknown-file', file('application/zip', 'box.zip', Buffer.from('PK')), { x: 640, y: 420 })
    const html = world.at('files', 'page.html')
    writeFileSync(html, '<!doctype html><title>Local page</title><body style="background:#fde68a;font:24px sans-serif"><h1>Local words</h1>')
    utimesSync(html, 1767250000, 1767250000)
    await paste('local-page', { type: 'text/plain', value: html }, { x: 640, y: 420 })
    await page.mouse.move(640, 420)
    const body = card(page, /^Note: First/).getByRole('textbox', { name: 'Note body' })
    await writeIn(page, body, '')
    await step('inside-a-note', () => pasteText(world, ' and **pasted** words'))
    record('cards', await count())
    await finish(world, record)
  },
}, {
  id: 'screens-card-links', area,
  async run(world, record) {
    const target = boardFile('target', 'Target board', { cards: [note('t1', 0, 0, 'Reached', { title: 'Goal' }), note('t2', 3000, 1800, 'Far words', { title: 'Far' })] })
    const source = boardFile('source', 'Source board', { cards: [note('s1', 0, 0, 'Start here', { title: 'Start' }), note('s2', 2600, 1500, 'Same board', { title: 'Away' })] })
    const { page, step, press, snap, hit } = await begin(world, record, { boards: [target, source] })
    const link = async (name) => { await zoomTo(page, 1); await centreOn(page, 140, 100); await card(page, name).click({ position: { x: 110, y: 14 } }); await hit('Copy card link'); return (await world.clipboard())[0].value }
    const ids = Object.fromEntries(savedRows(world, 'card').map(({ id, saved }) => [saved.title, id]))
    const ideas = Object.fromEntries(savedRows(world, 'idea').map(({ id, saved }) => [saved.name, id]))
    const to = (idea, id, view = '') => `eido://app/?idea=${ideas[idea]}&card=${id}${view}`
    await page.mouse.move(640, 420)
    await pasteText(world, `[same](${to('Source board', ids.Away)}) [view](${to('Source board', ids.Away, '&x=-1400&y=-700&zoom=0.8')}) [other](${to('Target board', ids.Far)}) [gone](${to('Source board', 'card-none')}) [lost](eido://app/?idea=idea-none&card=x) [web](https://example.com/page) [ring](${to('Source board', ids.Start, '&x=60&y=30&zoom=0.4')}) [rung](${to('Source board', ids.Start, '&x=40&y=20&zoom=0.44')})`)
    await press('Escape')
    await fit(page)
    await world.settle()
    await snap('links')
    const go = (name) => stillView(page).then(() => page.getByRole('link', { name, exact: true }).first().evaluate((element) => element.click()))
    const back = () => button(page, 'Back')
    for (const name of ['same', 'view']) {
      await go(name)
      record(`to-${name}-marked`, await page.locator('.card-link-target').waitFor().then(() => 'marked'))
      await page.locator('.card-link-target').waitFor({ state: 'detached' })
      await stillView(page)
      record(`to-${name}-view`, await rounded(page))
      record(`to-${name}-focus`, await focused(page))
      record(`to-${name}-roles`, await roles(world))
      await step(`back-from-${name}`, () => back().click().then(() => stillView(page)).then(() => repaint(world)))
      record(`back-from-${name}-view`, await rounded(page))
    }
    let far = 0
    for (; far < 22; far++) { const zoom = far % 2 ? '0.4' : '0.44'; await poke(page.getByRole('link', { name: far % 2 ? 'ring' : 'rung', exact: true }).first()); await page.waitForFunction((want) => new URL(location.href).searchParams.get('zoom') === want && history.state.eidoNavStack.length, zoom); }
    await page.locator('.card-link-target').waitFor({ state: 'detached' })
    await stillView(page)
    let steps = 0
    await page.evaluate(() => { window.judgePops = 0; addEventListener('popstate', () => window.judgePops++) })
    for (; steps < 30 && await back().count(); steps++) { const [linked, pops] = await page.evaluate(() => [history.state?.eidoKind === 'deepLink', window.judgePops]); await poke(back()); if (linked) await page.waitForFunction((past) => window.judgePops > past, pops); await boardRests(page); await stillView(page) }
    await stillView(page)
    record('back-steps-kept', [far, steps])
    record('back-steps-end-on-a-left-view', [0.44, 0.404].includes((await rounded(page)).zoom))
    await fit(page)
    await go('gone')
    record('gone-says', await page.getByText("That card isn't in this Idea anymore.").waitFor().then(() => 'shown'))
    await snap('gone')
    await go('lost')
    record('lost-says', await page.getByText("Couldn't find that Idea.").waitFor().then(() => 'shown'))
    await go('web')
    await step('to-other', () => go('other').then(() => button(page.locator('header'), 'Target board').waitFor()).then(() => page.locator('.card-link-target').waitFor({ state: 'detached' })))
    record('to-other-view', await rounded(page))
    record('back-offered', await back().count())
    if (await back().count()) await step('back-to-board', () => back().click().then(() => button(page.locator('header'), 'Source board').waitFor()).then(() => stillView(page)).then(async () => record('back-lands-on-left-or-fitted-view', [0.404, 0.387].includes((await rounded(page)).zoom))).then(() => fit(page)))
    record('copied', await link(/^Note: Start/))
    await finish(world, record)
  },
}, {
  id: 'screens-connections', area,
  async run(world, record) {
    const board = boardFile('wires', 'Wires', {
      cards: [note('one', 0, 0, 'First words', { title: 'First' }), note('two', 0, 240, 'Second words', { title: 'Second' }), { id: 'ask', kind: 'askAi', title: 'Question', blocks: [{ id: 'b-ask', text: '' }], position: { x: 440, y: 0 }, size: { width: 400, height: 420 } }, { id: 'pile', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: '', position: { x: 0, y: 480 }, size: { width: 320, height: 200 } }, note('out', 900, 0, 'Third words', { title: 'Third' })],
      connections: [wire('w-pile', 'pile', 'ask', { meta: { groupMode: 'full' } })],
    })
    const { page, step, press, snap } = await begin(world, record, { board, dark: true })
    const port = async (name, side) => { const box = await card(page, name).first().locator(`.react-flow__handle.${side}`).first().boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } }
    const join = async (from, to) => drag(page, await port(from, 'source'), to instanceof RegExp ? await port(to, 'target') : to)
    const wires = async (name) => { await world.advance(); record(`${name}-saved`, savedRows(world, 'connection').map(({ saved }) => saved)) }
    const editor = page.getByRole('dialog', { name: 'Connection' })
    await step('joined', () => join(/^Note: First/, /^Ask AI/), both)
    await wires('joined')
    await press('Escape')
    await step('dropped-on-nothing', async () => join(/^Note: Second/, await placeOf(page, 380, 460)))
    await press('Escape')
    await step('onto-itself', () => join(/^Note: Second/, /^Note: Second/))
    await step('twice', () => join(/^Note: First/, /^Ask AI/))
    await press('Escape')
    await step('note-to-note', () => join(/^Note: Second/, /^Note: Third/))
    await press('Escape')
    await wires('attempts')
    await poke(page.getByRole('button', { name: 'Connection' }).nth(1))
    await snap('editor', both)
    await editor.getByRole('radio', { name: 'Light' }).click()
    await step('avoid', () => editor.getByRole('radio', { name: /Avoid/ }).click(), both)
    const reason = editor.getByRole('textbox', { name: 'Reason' })
    await reason.fill('It costs too much')
    await reason.press('Enter')
    await wires('reason-enter')
    await editor.getByRole('radio', { name: /Avoid/ }).press('ArrowLeft')
    record('arrow-focus', await focused(page))
    await snap('arrow')
    const kinds = await editor.getByRole('radio').allInnerTexts()
    record('choices', kinds)
    if (kinds.some((text) => /AI/.test(text))) { await step('as-ai', () => editor.getByRole('radio', { name: /AI/ }).click(), both); await wires('as-ai') }
    await press('Escape')
    record('closed-focus', [await editor.count(), await focused(page)])
    for (let index = 0; index < await page.getByRole('button', { name: 'Connection' }).count(); index++) {
      await poke(page.getByRole('button', { name: 'Connection' }).nth(index))
      await editor.waitFor()
      record(`editor-${index}`, (await editor.ariaSnapshot()).split('\n'))
      const always = editor.getByRole('radio', { name: 'Always' })
      if (await always.count()) { await step('group-always', () => always.click()); await wires('group-always') }
      await press('Escape')
      await editor.waitFor({ state: 'hidden' })
    }
    await poke(page.getByRole('button', { name: 'Connection' }).first())
    await step('removed', () => editor.getByRole('menuitem', { name: 'Remove connection' }).click())
    await wires('removed')
    await step('undo', () => press('Control+z'))
    await zoomTo(page, 0.14)
    await step('far-joined', () => join(/^Note: Second/, /^Ask AI/))
    await press('Escape')
    await wires('far-joined')
    await finish(world, record)
  },
}, {
  id: 'screens-zoom-bands', area,
  async run(world, record) {
    const file = mixedBoard()
    file.board.cards.push(note('distant', 26000, 9000, 'A very distant note', { title: 'Distant' }))
    const { page, press, snap } = await begin(world, record, { board: file, dark: true })
    record('opened-view', await rounded(page))
    await snap('opened')
    const previews = () => card(page, /^Note: Plan/).getByText('example.com/page', { exact: true }).last().waitFor({ state: 'attached' })
    for (const label of ['Zoom In', 'Zoom Out', 'Fit View']) { await button(page, label).click(); await world.screen(); record(label.replace(' ', '-'), await rounded(page)) }
    const home = async (zoom) => {
      const reached = await zoomTo(page, zoom)
      await centreOn(page, 700, 300)
      return Number(reached.toFixed(4))
    }
    for (const zoom of [4, 1, 0.34, 0.31, 0.27, 0.2, 0.15, 0.127, 0.05, 0.03]) {
      const name = `zoom-${zoom}`
      record(`${name}-reached`, await home(zoom))
      await page.mouse.move(1, 1)
      if (zoom >= 1) await previews()
      await repaint(world)
      record(name, await world.screen())
      record(`${name}-scene`, await scene(page))
      if (![1, 0.27, 0.127].includes(zoom)) continue
      await snap(`${name}-both`, both)
      const plan = await placeOf(page, 460, 60)
      await page.mouse.click(plan.x, plan.y)
      if (zoom === 1) await takesKeys(page, /^Note: Risk/)
      await world.screen()
      record(`${name}-click`, await chosen(page))
      const photo = await placeOf(page, 520, 260)
      await page.keyboard.down('Shift')
      await page.mouse.click(photo.x, photo.y)
      await page.keyboard.up('Shift')
      if (zoom === 1) await card(page, /^Note: Risk/).locator('mark').first().waitFor()
      await snap(`${name}-chosen`)
      record(`${name}-shift-click`, await chosen(page))
      await press('Escape')
      await until(async () => !(await chosen(page)).length, 'the selection to clear')
      await world.screen()
      const before = savedRows(world, 'card').find(({ saved }) => saved.title === 'Risk').saved.position
      const grip = await placeOf(page, 600, 14)
      await drag(page, grip, { x: grip.x + 30, y: grip.y + 20 })
      await changedOnDisk(() => savedRows(world, 'card').find(({ saved }) => saved.title === 'Risk').saved.position, before)
      await world.settle()
      const after = savedRows(world, 'card').find(({ saved }) => saved.title === 'Risk').saved.position
      record(`${name}-dragged`, [Number((after.x - before.x).toFixed(2)), Number((after.y - before.y).toFixed(2))])
      await press('Control+z', 'Escape')
    }
    await home(0.13)
    const heading = await placeOf(page, 460, 60)
    await page.mouse.dblclick(heading.x, heading.y)
    await world.screen()
    record('double-click-flies-to', await rounded(page))
    record('double-click-chose', await chosen(page))
    await button(page.getByRole('toolbar', { name: 'Canvas tools' }), 'Move').click()
    const start = await rounded(page)
    await drag(page, { x: 640, y: 640 }, { x: 540, y: 560 })
    await world.screen()
    const end = await rounded(page)
    record('move-tool', [Number((end.x - start.x).toFixed(1)), Number((end.y - start.y).toFixed(1))])
    record('kinds', modKinds.length)
    await finish(world, record)
  },
}, {
  id: 'screens-camera', area,
  async run(world, record) {
    const text = Array.from({ length: 60 }, (_, line) => `Line ${line}`).join('\n\n')
    const { page, snap, press } = await begin(world, record, { board: boardFile('camera', 'Camera board', { cards: [note('long', 0, 0, text, { title: 'Long' }), note('side', 340, 0, 'Short words', { title: 'Side' })] }) })
    record('fit', await rounded(page))
    const out = button(page, 'Zoom Out')
    for (let index = 0; index < 12 && await out.isEnabled(); index++) await out.click()
    await world.screen()
    record('floor', [await rounded(page), await out.isEnabled()])
    record('floor-by-wheel', Number((await zoomTo(page, 0.01)).toFixed(3)))
    await zoomTo(page, 1)
    await centreOn(page, 300, 100)
    const long = card(page, /^Note: Long/)
    const depth = () => long.evaluate((element) => Math.max(...[element, ...element.querySelectorAll('*')].map((one) => one.scrollTop)))
    const roll = async (name, y) => {
      const before = await rounded(page)
      await page.mouse.wheel(0, y)
      await world.screen()
      const after = await rounded(page)
      record(name, [after.x - before.x, after.y - before.y, await depth()].map((value) => Number(value.toFixed(1))))
    }
    const over = async () => { const box = await long.boundingBox(); await page.mouse.move(box.x + 100, box.y + 120) }
    await page.mouse.move(1100, 650)
    await roll('wheel-on-board', 120)
    await over()
    await roll('wheel-on-card', 120)
    await long.click({ position: { x: 130, y: 14 } })
    await over()
    await roll('wheel-on-chosen-card', 120)
    await snap('scrolled')
    await press('Escape')
    record('kept-after-escape', await depth())
    await finish(world, record)
  },
}]
