import { begin, boardFile, both, button, canvasTools, card, cardTools, finish, focused, modKinds, note, savedRows, viewport, wire } from '../lib/screens.mjs'

const area = 'screens'
const chooseRoom = (page) => card(page, /^Ask AI: Room/).first().click({ position: { x: 130, y: 14 } })
const pair = boardFile('pair', 'Pair', {
  cards: [
    note('one', 0, 0, 'First words', { title: 'First' }), note('two', 340, 0, 'Second words', { title: 'Second', headerColor: '#0284c7', headerFill: 'half' }),
    note('far', 720, 0, 'Third words', { title: 'Third' }), { id: 'pile', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: '', position: { x: 0, y: 360 }, size: { width: 420, height: 260 } },
  ],
  connections: [wire('w-pair', 'one', 'far')],
})

export default [{
  id: 'screens-copied-room', area,
  async run(world, record) {
    const at = '2026-01-04T08:00:00.000Z'
    const said = { id: 'm2', role: 'speaker', text: 'Keep it small.', createdAt: at, participantId: 'wire:w-voice', noteId: 'voice', model: 'openai/gpt-5', provider: 'openrouter' }
    const board = boardFile('room', 'Room board', {
      cards: [note('voice', 0, 0, 'You are careful.', { title: 'Voice' }), { id: 'room', kind: 'askAi', title: 'Room', blocks: [{ id: 'b-room', text: '' }], position: { x: 360, y: 0 }, size: { width: 440, height: 420 }, meta: { askV3: { standaloneParticipants: [], activeVersionId: 'v1', versions: [{ id: 'v1', number: 1, createdAt: at, messages: [{ id: 'm1', role: 'user', text: 'How big?', createdAt: at }, said], sourceContext: { version: 1, sources: [{ cardId: 'voice', label: 'Voice', kind: 'note', hash: 'older' }] } }] } } }],
      connections: [wire('w-voice', 'voice', 'room', { meta: { aiParticipant: { provider: 'openrouter', model: 'openai/gpt-5' } } })],
    })
    const { page, step, press } = await begin(world, record, { board })
    const rows = async (name) => { await world.advance(); record(name, savedRows(world, 'card', 'connection')) }
    await rows('imported')
    await chooseRoom(page)
    await step('duplicated', () => button(cardTools(page), 'Duplicate + connections').click())
    await rows('duplicated-rows')
    await press('Control+z', 'Escape')
    await press('Control+a', 'Control+c')
    await page.mouse.move(640, 700)
    await step('pasted', () => press('Control+v'), { hover: true })
    await rows('pasted-rows')
    await finish(world, record)
  },
}, {
  id: 'screens-card-tray', area,
  async run(world, record) {
    const { page, snap, step, press, at, hit } = await begin(world, record, { board: pair, dark: true })
    const tools = cardTools(page)
    const choose = (name) => at(name).first().click({ position: { x: 110, y: 14 } })
    await step('note', () => choose(/^Note: First/), both)
    await button(tools, 'Copy card link').click()
    record('link-says', await button(tools, 'Card link copied').waitFor().then(() => 'Card link copied'))
    await step('link', () => button(tools, 'Copy card link').waitFor())
    record('link-copied', await world.clipboard())
    await step('bigger', () => button(tools, 'Bigger text').click())
    const size = tools.getByRole('spinbutton', { name: 'Text' })
    for (const key of ['End', 'ArrowUp', 'ArrowDown', 'Home', 'ArrowLeft', 'ArrowRight', 'PageUp']) { await size.press(key); record(`size-${key}`, await size.innerText()) }
    await size.press('ArrowRight')
    await size.press('ArrowRight')
    record('size-kept', await size.innerText())
    await snap('sized')
    await step('front', () => button(tools, 'Bring forward').click())
    await step('back', () => button(tools, 'Send back').click())
    await step('group-menu', () => button(tools, 'No group').click(), both)
    await step('grouped', () => page.getByRole('menuitemradio', { name: 'Pile' }).click())
    await step('group-menu-again', () => tools.getByRole('button', { name: /^Group/ }).click())
    await step('ungrouped', () => page.getByRole('menuitemradio', { name: 'No group' }).click())
    await step('duplicate', () => button(tools, 'Duplicate').click())
    await choose(/^Note: First/)
    await step('duplicate-connected', () => button(tools, 'Duplicate + connections').click())
    await step('delete', () => button(tools, 'Delete').click())
    await step('undo', () => press('Control+z'))
    await step('two-notes', async () => { await choose(/^Note: Second/); await at(/^Note: Third/).first().click({ position: { x: 110, y: 14 }, modifiers: ['Shift'] }) }, both)
    await step('group-two', () => hit('Group', page))
    await step('undo-group', () => press('Control+z'))
    await step('room-notes', async () => { await press('Escape'); await choose(/^Note: Second/); await at(/^Note: Third/).first().click({ position: { x: 110, y: 14 }, modifiers: ['Shift'] }) })
    await step('room', () => hit('AI room', page))
    await step('pile', () => choose(/^Group: Pile/))
    await step('delete-group', () => button(tools, 'Delete group').click(), both)
    await step('keep-group', () => page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click())
    await choose(/^Group: Pile/)
    await button(tools, 'Delete group').click()
    await step('group-gone', () => page.getByRole('dialog').getByRole('button', { name: 'Delete group' }).click())
    await finish(world, record)
  },
}, {
  id: 'screens-dock', area,
  async run(world, record) {
    const { page, snap, step, press, at, hit } = await begin(world, record, { dark: true })
    const dock = canvasTools(page)
    const pressed = () => dock.getByRole('button').evaluateAll((all) => all.map((one) => `${one.getAttribute('aria-label')} ${one.getAttribute('aria-pressed') ?? ''} ${one.disabled ? 'off' : 'on'}`))
    for (const key of ['h', 'Escape', 'v']) { await press(key); record(`tool-${key}`, await pressed()) }
    await hit('Move', dock)
    record('tool-move', await pressed())
    await hit('Select', dock)
    await page.keyboard.down('Space')
    record('space-held', await pressed())
    await page.keyboard.up('Space')
    record('space-let-go', await pressed())
    await page.keyboard.down('Space')
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    record('space-window-left', await pressed())
    await page.keyboard.up('Space')
    for (const label of ['Select', 'Move', 'Highlighter', 'Add note', 'Ask AI', 'Add Mod', 'Title', 'Undo', 'Redo']) {
      await button(dock, label).hover({ force: true })
      await page.waitForTimeout(700)
      record(`tip-${label.replace(' ', '-')}`, await page.getByRole('tooltip').allInnerTexts())
    }
    await page.mouse.move(1, 1)
    await step('note-by-key', () => press('n'))
    await press('Escape')
    await step('ask-by-key', () => press('a'), both)
    await press('Escape')
    await step('title-by-key', () => press('t'))
    await press('Escape')
    await step('mods-by-key', () => press('m'))
    record('mods-focus', await focused(page))
    await press('ArrowDown', 'ArrowDown')
    await snap('mods-arrow', both)
    record('mods-arrow-focus', await focused(page))
    await press('End')
    record('mods-end-focus', await focused(page))
    await press('Escape')
    record('mods-closed-focus', [await page.getByRole('menu').count(), await focused(page)])
    const menu = page.getByRole('menu', { name: 'Mod library' })
    await hit('Add Mod', dock)
    record('mod-names', await menu.getByRole('menuitem').allInnerTexts())
    for (const [index, kind] of modKinds.entries()) {
      await menu.getByRole('menuitem').nth(index).hover()
      await snap(`mod-${kind}-preview`, { hover: true, scope: menu })
    }
    await step('mod-slider-added', () => menu.getByRole('menuitem').nth(2).click())
    await hit('Add Mod', dock)
    await step('mod-matrix-added', () => menu.getByRole('menuitem').nth(10).click())
    await hit('Add Mod', dock)
    await menu.waitFor()
    await page.mouse.click(1100, 300)
    record('mods-outside-click', await page.getByRole('menu').count())
    await step('undo', () => hit('Undo', dock))
    await step('undo-key', () => press('Control+z'))
    await step('redo', () => hit('Redo', dock))
    await step('redo-key', () => press('Control+Shift+z'))
    const body = at(/^Note/).first().getByRole('textbox', { name: 'Note body' })
    await body.click()
    await page.waitForFunction(() => document.activeElement?.isContentEditable)
    await page.keyboard.type('van hat mat')
    record('keys-while-typing', [await pressed(), await body.innerText(), await card(page, /^(Note|Mod|Title|Ask AI)/).count()])
    await press('Escape')
    await hit('Settings', page.locator('header'))
    await page.getByRole('dialog').waitFor()
    await press('n', 'a', 'h')
    record('keys-under-settings', [await pressed(), await card(page, /^(Note|Mod|Title|Ask AI)/).count()])
    await press('Escape')
    record('viewport', await viewport(page))
    await finish(world, record)
  },
}]
