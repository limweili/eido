import { begin, boardFile, both, button, canvasTools, card, drag, finish, fit, focused, note, openBoards, picture, savedRows, topbar, until, wire, writeIn } from '../lib/screens.mjs'
import { writeFileSync } from 'node:fs'
import { head, lines, view } from '../lib/screens-gaps.mjs'

const area = 'screens'
const saved = (world, title, ...names) => { const found = savedRows(world, 'card').find((row) => row.saved.title === title)?.saved; return names.map((name) => found?.[name] ?? null) }

export default [{
  id: 'screens-small-controls-by-keys', area,
  async run(world, record) {
    const board = boardFile('web', 'Small controls', {
      cards: [
        note('one', 0, 0, 'First words', { title: 'One' }), note('two', 340, 0, 'Second words', { title: 'Two', headerColor: '#2563eb', headerFill: 'pattern', assets: [picture('p1', 'one.png', [200, 60, 40])] }), note('three', 680, 0, '', { title: 'Three', headerColor: '#b45309', assets: [picture('p2', 'two.png', [40, 90, 210]), picture('p3', 'three.png', [40, 160, 90])] }),
        { id: 'heading', kind: 'title', blocks: [{ id: 'b-h', text: 'A heading' }], position: { x: 0, y: 260 }, size: { width: 420, height: 80 } }, { id: 'blank', kind: 'title', blocks: [], position: { x: 460, y: 260 } }, { id: 'long', kind: 'title', blocks: [{ id: 'b-l', text: `Short ${'Unbreakable'.repeat(12)} end` }], position: { x: 0, y: 380 }, size: { width: 420, height: 160 } },
        { id: 'talk', kind: 'conversation', title: 'Talk', blocks: [{ id: 'b-t', text: 'Topic' }], position: { x: 1020, y: 0 }, size: { width: 320, height: 300 } },
        { id: 'mod', kind: 'mod', blocks: [], position: { x: 1020, y: 360 }, modV2: { kind: 'slider', title: 'TONE', accent: '#b45309', state: { steps: 0, stops: [], items: [{ id: 's1', label: 'WARMTH', v: 62, frame: '' }] }, treatOverride: null } },
      ], connections: [wire('w', 'one', 'two')],
    })
    const { page, snap, step, press, hit } = await begin(world, record, { board, dark: true, width: 1400, height: 900 })
    await view(page, 640, 300, 0.85)
    const one = card(page, /^Note: One/).first()
    const keys = async (name, ...list) => {
      const seen = []
      for (const key of list) { await press(key); seen.push([key, await focused(page)]) }
      record(name, seen)
    }
    const colours = async (name, scope, label) => {
      await scope.getByRole('button', { name: label }).click()
      const group = page.getByRole('radiogroup').last()
      await group.waitFor()
      await group.getByRole('radio').first().focus()
      await keys(`${name}-grid`, 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'End', 'ArrowRight', 'ArrowDown', 'Home', 'ArrowUp', 'x', 'End')
      const fills = page.getByRole('radiogroup').first()
      if (await page.getByRole('radiogroup').count() > 1) {
        await fills.getByRole('radio', { checked: true }).focus()
        await keys(`${name}-fills`, 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'End', 'Home', 'q', 'ArrowRight')
      }
      await snap(`${name}-chosen`, both)
      await press('Escape')
    }
    await one.click(head)
    await colours('card', one, 'Card colour')
    await world.advance()
    record('card-colour-saved', saved(world, 'One', 'headerColor', 'headerFill'))
    const mod = card(page, /^Mod/).first()
    await mod.click({ position: { x: 60, y: 10 } })
    const well = mod.getByRole('button', { name: /colour/i }).first()
    if (await well.count()) await colours('mod', mod, /colour/i)
    record('mod-saved', savedRows(world, 'card', 'mod-instance').filter(({ saved: row }) => /TONE/.test(JSON.stringify(row))).map(({ saved: row }) => row))
    const talk = card(page, /^Conversation/).first()
    await talk.click(head)
    const style = talk.getByRole('combobox').first()
    await style.focus()
    const choosing = async (name, control, ...list) => {
      const seen = []
      for (const key of list) {
        await press(key)
        const id = await control.getAttribute('aria-activedescendant')
        seen.push([key, await control.getAttribute('aria-expanded'), (await control.innerText()).trim(), id ? await page.locator(`[id="${id}"]`).innerText() : null])
      }
      record(name, seen)
    }
    await choosing('style-keys', style, 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'ArrowDown', 'Home', 'ArrowUp', 'Escape', 'Enter', 'ArrowDown', 'Enter', 'Home', 'Escape', 'End', ' ', 'ArrowUp', 'ArrowUp', 'Escape', 'b', 'Escape', 'Tab')
    await style.focus()
    await choosing('style-letters', style, 'd', 'e', 'x')
    await snap('style-list', both)
    await press('Escape')
    await style.focus()
    await choosing('style-turned', style, ' ', 'ArrowDown', ' ')
    await world.advance()
    record('style-saved', saved(world, 'Talk', 'conversationStyle', 'conversationTurns'))
    await fit(page)
    const pen = canvasTools(page).getByRole('button', { name: /^Highlight/ })
    for (const round of ['on', 'off', 'on-again']) { await pen.click(); await world.settle(); record(`highlighter-${round}`, [await pen.getAttribute('aria-pressed'), await pen.getAttribute('aria-label')]) }
    await press('v')
    record('highlighter-left', await pen.getAttribute('aria-pressed'))
    const tray = page.getByRole('group', { name: 'Playback' })
    await step('playback', () => hit('Playback', topbar(page)).then(() => tray.waitFor()), both)
    record('playback-cards', await lines(page.getByRole('application')))
    const speed = tray.getByRole('combobox', { name: 'Playback speed' })
    await speed.focus()
    await choosing('speed-keys', speed, 'ArrowUp', '1', 'Enter', '5', 'Enter', 'End', 'Enter')
    const place = tray.getByRole('progressbar')
    const end = await place.getAttribute('aria-valuemax')
    const play = tray.getByRole('button', { name: /^(Play|Pause)$/ })
    await tray.getByRole('slider').focus()
    await press('Home')
    record('playback-start', [await place.getAttribute('aria-valuenow'), await play.getAttribute('aria-label')])
    await play.click()
    await until(async () => await place.getAttribute('aria-valuenow') === end && await play.getAttribute('aria-label') === 'Play', 'the playback to reach its end', 30_000)
    await snap('playback-ended')
    await speed.focus()
    await press('Enter', 'Home', 'Enter')
    record('playback-slowest', await speed.innerText())
    await tray.getByRole('slider').focus()
    await press('Home')
    await play.click()
    await until(async () => await play.getAttribute('aria-label') === 'Pause', 'the playback to run')
    await play.click()
    await until(async () => await play.getAttribute('aria-label') === 'Play', 'the playback to stop')
    record('playback-stopped', Number(await place.getAttribute('aria-valuenow')) < Number(end))
    const strip = await tray.locator('.timeline-scrub').boundingBox()
    for (const [name, share] of [['strip-dragged', 0.5], ['strip-dragged-out', 1.4]]) {
      await drag(page, { x: strip.x + strip.width * 0.1, y: strip.y + 1 }, { x: strip.x + strip.width * share, y: strip.y + 1 }, 6)
      await world.settle()
      record(name, [await tray.getByRole('slider').inputValue(), await place.getAttribute('aria-valuenow')])
    }
    const bar = await tray.getByRole('slider').boundingBox()
    await step('playback-dragged', () => drag(page, { x: bar.x + bar.width * 0.2, y: bar.y + bar.height / 2 }, { x: bar.x + bar.width * 0.999, y: bar.y + bar.height / 2 }, 12))
    await hit('Exit playback', topbar(page))
    await tray.waitFor({ state: 'detached' })
    await page.setViewportSize({ width: 600, height: 800 })
    const more = button(topbar(page), 'More actions')
    await more.click()
    const menu = page.getByRole('menu', { name: 'More actions' })
    await menu.waitFor()
    await keys('narrow-menu-keys', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'ArrowDown', 'ArrowUp', 'Home', 'PageDown')
    const names = await menu.getByRole('menuitem').allInnerTexts()
    record('narrow-menu', names)
    for (const [index, name] of names.entries()) {
      if (!await menu.count()) await more.click()
      await step(`narrow-${index}`, () => menu.getByRole('menuitem').nth(index).click())
      record(`narrow-${index}-name`, name)
      if (await tray.count()) { await press('Escape'); await tray.waitFor({ state: 'detached' }) } else await press('Escape', 'Escape')
    }
    await finish(world, record)
  },
}, {
  id: 'screens-boards-list-keys', area,
  async run(world, record) {
    const boards = [boardFile('a', 'Alpha', { cards: [note('a', 0, 0, 'In alpha', { title: 'A' })] }), boardFile('b', 'Beta', { cards: [note('b', 0, 0, 'In beta', { title: 'B' })] })]
    const { page, snap, step, press } = await begin(world, record, { boards, dark: true })
    const dialog = await openBoards(page)
    const now = async (name) => { await world.settle(); record(name, { bar: await topbar(page).innerText(), rows: savedRows(world, 'idea').map(({ saved: row }) => [row.name, Boolean(row.deletedAt)]), open: await dialog.count(), focus: await focused(page) }) }
    const search = dialog.getByRole('textbox', { name: /Find|Search/ }).first()
    await step('searched', () => search.fill('alp'))
    await step('search-cleared', () => press('Escape'))
    record('search-after', await search.inputValue())
    await now('after-search')
    const rename = async (name, act) => {
      await dialog.getByText('Beta', { exact: true }).last().click()
      const field = dialog.locator('input:focus')
      await field.waitFor()
      await field.fill(name)
      await act()
      await until(async () => !await dialog.locator('input:focus').count() || await focused(page) !== 'textbox', 'the name to be done')
    }
    await rename('Never kept', () => press('Escape'))
    await now('rename-dropped')
    if (!await dialog.count()) await openBoards(page)
    await dialog.getByText('Alpha', { exact: true }).last().click()
    await until(async () => /Alpha/.test(await topbar(page).innerText()), 'the other Board to open')
    await now('name-pressed')
    if (!await dialog.count()) await openBoards(page)
    await dialog.getByText('Main Idea', { exact: true }).last().dblclick()
    await world.settle()
    await now('name-double-pressed')
    await snap('name-double-pressed-seen')
    await press('Escape', 'Escape')
    const broken = { 'not-json.json': '{ "eido": ', 'empty.json': '', 'other.json': '{"hello":"there"}', 'colour.json': JSON.stringify(boardFile('c', 'Refused', { cards: [note('c', 0, 0, 'Bad colour', { color: 'red' })] })) }
    for (const [name, text] of Object.entries(broken)) {
      const file = world.at('files', name)
      writeFileSync(file, text)
      if (!await dialog.count()) await openBoards(page)
      await world.answerDialog({ canceled: false, filePaths: [file] })
      await button(dialog, 'More board actions').click()
      await page.getByRole('menuitem', { name: 'Import board' }).click()
      await dialog.getByText(/Couldn.t import/).waitFor()
      await snap(`refused-${name}`, both)
      await now(`refused-${name}-after`)
      const retry = page.getByRole('button', { name: 'Retry' })
      if (await retry.count()) {
        await press('Escape')
        await until(async () => !await dialog.count(), 'the list to close')
        const status = topbar(page).getByText('Couldn\'t save').first()
        await step(`refused-${name}-details`, () => status.click(), both)
        if (name === 'empty.json') await page.getByRole('dialog', { name: 'Save status' }).getByRole('button', { name: 'Retry save' }).click()
        else { await press('Escape'); await retry.first().click() }
        await until(async () => !await retry.count(), 'the red word to go', 15_000).catch(() => undefined)
        await now(`refused-${name}-retried`)
      } else await press('Escape')
    }
    await button(canvasTools(page), 'Add note').click()
    await writeIn(page, card(page, /^Note/).last().getByRole('textbox', { name: 'Note body' }), 'Still saved')
    await press('Escape', 'Escape')
    await world.settle()
    record('still-saves', savedRows(world, 'block').map(({ saved: row }) => row.text))
    await snap('last')
    await finish(world, record)
  },
}]
