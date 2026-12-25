import { statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { until } from './world.mjs'

export const STAMP = '2026-01-04T08:00:00.000Z'
export { until }

const unlocked = (world) => [world.root, world.at('user', 'AppData', 'Roaming', 'Eido')].every((folder) => {
  try { statSync(path.join(folder, 'lockfile')); return false } catch (error) { return error.code === 'ENOENT' }
})

export async function openBoard(world, options) {
  await until(() => unlocked(world), 'the last app to let go of the Profile')
  const page = await world.open({ args: ['--disable-gpu', '--disable-partial-raster', '--num-raster-threads=1', '--disable-threaded-animation', '--disable-threaded-scrolling', '--disable-lcd-text'], ...options })
  page.setDefaultTimeout(10_000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return page
}

export function readRows(world) {
  for (let attempt = 1; ; attempt++) {
    try { return readRowsOnce(world) } catch (error) {
      if (attempt === 40 || !/disk I\/O|locked|busy/i.test(error.message)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}

function readRowsOnce(world) {
  const database = new DatabaseSync(path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite'), { readOnly: true })
  try {
    const rows = new Map()
    for (const row of database.prepare('SELECT record_id, kind, owner_id, parent_id, ordinal, payload_json FROM profile_records').all()) {
      rows.set(`${row.kind} ${row.owner_id} ${row.record_id}`, { parent: row.parent_id, ordinal: row.ordinal, payload: JSON.parse(Buffer.from(row.payload_json).toString('utf8')) })
    }
    return rows
  } finally { database.close() }
}

const withoutSaveCount = (value) => JSON.parse(JSON.stringify(value), (key, inner) => (key === 'sessionId' && typeof inner === 'string' ? inner.replace(/:\d+$/, '') : inner))
export const endState = (world) => Object.fromEntries([...withoutSaveCount([...readRows(world)])].sort(([left], [right]) => (left < right ? -1 : 1)))

const SAVE_COUNTED = ['profile_gui_projection_events', 'profile_gui_projection_record_changes', 'profile_meta', 'profile_records', 'profile_revisions', 'profile_recovery_state', 'profile_lifecycle_events']
const BACKUP = /\/generations\/revision-/

export function closedState(world) {
  const { files, databases } = world.dump()
  const records = (database) => JSON.stringify(database.tables.profile_records)
  const main = databases['profiles/default/eido-profile.sqlite']
  const backups = Object.entries(databases).filter(([name]) => BACKUP.test(name)).map(([, database]) => database)
  return {
    rows: endState(world),
    files: files.filter((name) => !BACKUP.test(name) && name !== 'profiles/default/agent-gateway.json'),
    backedUp: backups.some((database) => records(database) === records(main)),
    databases: Object.fromEntries(Object.entries(databases).filter(([name]) => !BACKUP.test(name)).map(([name, { pragmas, schema, tables }]) => [name, {
      pragmas, schema, tables: Object.fromEntries(Object.entries(tables).filter(([table]) => !SAVE_COUNTED.includes(table))),
    }])),
  }
}

export function tracker(world, record, { countSaves = false } = {}) {
  let before = new Map()
  let texts = new Map()
  const save = async (name) => {
    await world.page?.evaluate(() => new Promise((done) => setTimeout(done, 800)))
    await world.advance()
    const now = countSaves ? readRows(world) : new Map(withoutSaveCount([...readRows(world)]))
    const nowTexts = new Map([...now].map(([key, row]) => [key, JSON.stringify(row)]))
    const changed = Object.fromEntries([...now].filter(([key]) => texts.get(key) !== nowTexts.get(key)))
    const removed = [...before.keys()].filter((key) => !now.has(key))
    before = now; texts = nowTexts
    if (name) record(name, { changed, removed })
    return { changed, removed }
  }
  save.rows = () => before
  save.of = (kind) => [...before].filter(([key]) => key.startsWith(`${kind} `)).map(([, row]) => row.payload)
  return save
}

export const note = (id, title, text, x, y, more = {}) => ({ id, kind: 'note', title, blocks: [{ id: `block-${id}`, text }], position: { x, y }, size: { width: 260, height: 160 }, ...more })
export const card = (kind, id, title, x, y, more = {}) => ({ id, kind, title, blocks: [{ id: `block-${id}`, text: '' }], position: { x, y }, ...more })
export const wire = (id, from, to, more = {}) => ({ id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...more })
export const boardFile = (name, { cards = [], connections = [], outputs = [], runs = [], ...more }) => ({
  version: 1, exportedAt: STAMP,
  idea: { id: `idea-${name.toLowerCase().replace(/\W+/g, '-')}`, name, createdAt: STAMP, updatedAt: STAMP, lastOpenedAt: STAMP },
  board: { version: 1, cards, connections, outputs, runs, updatedAt: STAMP, ...more },
})

export async function boards(page) {
  if (!await page.getByRole('dialog', { name: 'Boards' }).count()) await page.locator('header .idea-pill').click()
  return page.getByRole('dialog', { name: 'Boards' })
}

export async function closeBoards(page) {
  const dialog = page.getByRole('dialog', { name: 'Boards' })
  for (let attempt = 0; attempt < 4 && await dialog.count(); attempt++) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
  }
}

export async function importBoard(world, page, name, content) {
  const file = world.at('files', `${name.replace(/\W+/g, '-')}.json`)
  writeFileSync(file, JSON.stringify(boardFile(name, content)))
  world.answerDialog({ canceled: false, filePaths: [file] })
  await boards(page)
  await page.getByRole('button', { name: 'More board actions' }).click()
  await page.getByRole('menuitem', { name: 'Import board' }).click()
  await page.locator('header .idea-pill', { hasText: name }).waitFor()
  await closeBoards(page)
  await world.settle()
}

export const cardAt = (page, title) => page.getByRole('group', { name: new RegExp(`: ${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`) }).first()
export const dock = (page, name) => page.getByRole('toolbar', { name: 'Canvas tools' }).getByRole('button', { name, exact: true })
export const tray = (page, name) => page.getByRole('toolbar', { name: 'Selected card actions' }).getByRole('button', { name, exact: true })

export async function clearSelection(page) {
  await page.keyboard.press('Escape')
  await page.waitForTimeout(60)
}

export async function parkPointer(page) { await page.mouse.move(640, 60) }

export async function box(locator) {
  await locator.waitFor()
  let last
  await until(async () => {
    const next = await locator.boundingBox()
    const still = last && next && ['x', 'y', 'width', 'height'].every((key) => last[key] === next[key])
    last = next
    if (!still) await new Promise((done) => setTimeout(done, 60))
    return still
  }, 'an item to stop moving')
  return last
}

export async function grip(page, title) {
  const { x, y, width } = await box(cardAt(page, title))
  return { x: x + width * 0.66, y: y + 5 }
}

export async function drag(page, from, to, { steps = 8, hold = false } = {}) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  if (!hold) await page.mouse.up()
}

export async function dragCard(page, title, dx, dy, options) {
  const from = await grip(page, title)
  await drag(page, from, { x: from.x + dx, y: from.y + dy }, options)
}

export async function pick(page, title, modifiers) {
  const at = await grip(page, title)
  await page.mouse.move(at.x, at.y)
  if (modifiers) await page.keyboard.down(modifiers)
  await page.mouse.down()
  await page.mouse.up()
  if (modifiers) await page.keyboard.up(modifiers)
  await page.waitForTimeout(60)
}

export const picked = (page) => page.locator('.react-flow__node.selected').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')).sort())
export const history = async (page) => ({ undo: await dock(page, 'Undo').isEnabled(), redo: await dock(page, 'Redo').isEnabled() })

export async function editBody(page, title) {
  const editor = cardAt(page, title).locator('.markdown-card-editor-transition[data-editor-ready="true"] [contenteditable="true"]').first()
  for (let attempt = 1; !await editor.count(); attempt++) {
    await box(cardAt(page, title))
    await cardAt(page, title).getByRole('textbox', { name: 'Note body' }).click()
    await editor.waitFor({ timeout: 3000 }).catch((error) => { if (attempt === 3) throw error })
  }
  await caretStill(page, editor)
  return editor
}

async function caretStill(page, editor) {
  let last
  let since = performance.now()
  await until(async () => {
    const now = await editor.evaluate((element) => {
      const { anchorNode, anchorOffset } = getSelection()
      return element.contains(document.activeElement) && element.contains(anchorNode) ? `${anchorNode.textContent}|${anchorOffset}` : null
    })
    if (now === null || now !== last) { last = now; since = performance.now() }
    return now !== null && performance.now() - since > 250
  }, 'the note editor to take the keys')
}

const selection = (editor, collapsed) => until(() => editor.evaluate((element, wanted) => {
  const { anchorNode, isCollapsed } = getSelection()
  return element.contains(anchorNode) && (isCollapsed === wanted || !element.innerText.trim())
}, collapsed), 'the text to be picked')

const typing = (page) => page.evaluate(() => (document.activeElement?.isContentEditable ? document.activeElement.innerText : null))

async function insert(page, text) {
  await page.keyboard.insertText(text)
  const last = text.trim().split('\n').at(-1).slice(-20)
  let now
  await until(async () => { now = await typing(page); return now === null || now.includes(last) }, 'the typed text to show')
  return now !== null
}

export async function appendToBody(page, title, text) {
  for (let attempt = 1; ; attempt++) {
    const editor = await editBody(page, title)
    await page.keyboard.press('Control+a')
    await selection(editor, false)
    await page.keyboard.press('ArrowRight')
    await selection(editor, true)
    await caretStill(page, editor)
    if (!text || await insert(page, text)) return
    if (attempt === 3) throw new Error('The note editor closed while typing')
  }
}

export async function replaceBody(page, title, text) {
  for (let attempt = 1; ; attempt++) {
    const editor = await editBody(page, title)
    await page.keyboard.press('Control+a')
    await selection(editor, false)
    await caretStill(page, editor)
    if (await insert(page, text)) return
    if (attempt === 3) throw new Error('The note editor closed while typing')
  }
}

export async function undo(page) { await dock(page, 'Undo').click() }
export async function redo(page) { await dock(page, 'Redo').click() }

export async function marquee(page, from, to) {
  await drag(page, from, to)
  await page.waitForTimeout(80)
}

export const middle = async (locator) => { const at = await box(locator); return { x: at.x + at.width / 2, y: at.y + at.height / 2 } }
export const port = (page, title, side = 'right') => cardAt(page, title).locator(`.react-flow__handle-${side}`)

export async function connect(page, from, to) {
  await drag(page, await middle(port(page, from)), typeof to === 'string' ? await middle(port(page, to, 'left')) : to)
  await page.mouse.move(640, 60)
}

export async function dragRow(page, from, to, { drop = true, key } = {}) {
  const [start, end] = [await middle(from), await box(to)]
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x, start.y + (end.y > start.y ? 12 : -12), { steps: 4 })
  await page.mouse.move(start.x, end.y + end.height * (end.y > start.y ? 0.8 : 0.2), { steps: 6 })
  const last = end.y + end.height * (end.y > start.y ? 0.8 : 0.2)
  for (const nudge of [1, 0, 1]) {
    await page.waitForTimeout(120)
    await page.mouse.move(start.x, last + nudge)
  }
  if (key) await page.keyboard.press(key)
  if (drop) await page.mouse.up()
  await page.waitForTimeout(400)
}

export const pills = (page) => page.getByRole('button', { name: 'Connection', exact: true })
export async function openWire(page, index) {
  await pills(page).nth(index).click()
  const editor = page.getByRole('dialog', { name: 'Connection' })
  await editor.waitFor()
  return editor
}
export async function openCardDialog(page, title, button) {
  await clearSelection(page)
  await pick(page, title)
  await cardAt(page, title).getByRole('button', { name: button, exact: true }).click()
  const dialog = page.getByRole('dialog').last()
  await dialog.waitFor()
  return dialog
}
export async function closeDialog(page) {
  const dialogs = page.getByRole('dialog')
  const open = await dialogs.count()
  await page.keyboard.press('Escape')
  await until(async () => await dialogs.count() < open, 'the dialog to close')
}

export const wholePage = async (page) => (await page.locator('body').ariaSnapshot()).split('\n').filter((line) => !/^\s*- tooltip/.test(line)).join('\n')

export const actions = async (page) => {
  const bar = page.getByRole('toolbar', { name: 'Selected card actions' })
  return await bar.count() ? bar.ariaSnapshot() : 'none'
}
export const groupMenu = (page) => page.getByRole('toolbar', { name: 'Selected card actions' }).getByRole('button', { name: /^(Group: .*|No group)$/ }).click()

export async function shot(world) {
  await parkPointer(world.page)
  await until(async () => await world.page.getByRole('tooltip').count() === 0, 'the tooltips to close', 3000).catch(() => {})
  await world.settle()
  await world.page.evaluate(async () => {
    if (document.activeElement?.matches('.react-flow__node')) document.activeElement.blur()
    const sheet = document.head.appendChild(document.createElement('style'))
    const still = '*, *::before, *::after { transition: none !important }'
    for (const rules of [`${still} *:not(:focus, :focus *) { visibility: hidden !important }`, still, null]) {
      if (rules) sheet.textContent = rules
      else sheet.remove()
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    }
  })
  return world.screen()
}

export async function pickWire(page, index, modifiers = []) {
  const at = await page.locator('.react-flow__edge path.react-flow__edge-path').nth(index).evaluate((line) => {
    const { x, y } = line.getPointAtLength(line.getTotalLength() * 0.2)
    const matrix = line.getScreenCTM()
    return { x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f }
  })
  for (const key of modifiers) await page.keyboard.down(key)
  await page.mouse.click(at.x, at.y)
  for (const key of modifiers) await page.keyboard.up(key)
  await page.waitForTimeout(60)
}

export const pickedWires = (page) => page.locator('.react-flow__edge.selected').count()

export async function fitView(page) {
  await page.getByRole('button', { name: 'Fit View' }).click()
  await page.waitForTimeout(400)
}

export async function emptySpot(page, x = 1200, y = 640) { await page.mouse.move(x, y, { steps: 3 }) }

export async function paste(world, ...entries) {
  if (entries.length) await world.setClipboard(...entries)
  await world.page.keyboard.press('Control+v')
}
export const text = (value) => ({ type: 'text/plain', value })
export const file = (type, name, bytes) => ({ type, name, base64: Buffer.from(bytes).toString('base64') })

export async function undoAll(page, save, name = 'undo') {
  let step = 0
  while (await history(page).then(({ undo: more }) => more)) { await undo(page); await save(`${name}-${++step}`) }
  return step
}
export async function redoAll(page, save, name = 'redo') {
  let step = 0
  while (await history(page).then(({ redo: more }) => more)) { await redo(page); await save(`${name}-${++step}`) }
  return step
}

export async function zoomOut(page, times = 3) {
  for (let index = 0; index < times; index++) await page.getByRole('button', { name: 'Zoom Out' }).click()
  await page.waitForTimeout(400)
}

export function spots(page, { columns = 4, wide = 280, high = 250, left = 240, top = 110 } = {}) {
  let next = 0
  return async () => {
    const [x, y] = [left + (next % columns) * wide, top + Math.floor(next / columns) * high]
    next++
    await emptySpot(page, x, y)
  }
}

export async function dragWords(page, scope, words, { until: last = words, nth = 0, back = false } = {}) {
  const place = await scope.evaluate((element, [first, final, skip]) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let started = false
    let left = skip
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      let from = 0
      while (!started) {
        const at = node.data.indexOf(first, from)
        if (at === -1) break
        if (left-- > 0) { from = at + 1; continue }
        range.setStart(node, at)
        started = true
        from = at
      }
      const end = started ? node.data.indexOf(final, from) : -1
      if (end === -1) continue
      range.setEnd(node, end + final.length)
      const boxes = [...range.getClientRects()].filter(({ width }) => width > 0)
      const [head, tail] = [boxes[0], boxes.at(-1)]
      return { x1: head.left + 1, y1: (head.top + head.bottom) / 2, x2: tail.right - 0.5, y2: (tail.top + tail.bottom) / 2 }
    }
    throw new Error(`No words "${first}"`)
  }, [words, last, nth])
  const ends = [{ x: place.x1, y: place.y1 }, { x: place.x2, y: place.y2 }]
  if (back) ends.reverse()
  await drag(page, ends[0], ends[1])
  await page.waitForTimeout(120)
  return place
}

export const topbar = (page) => page.locator('header').first()
export async function tileMenu(page, name, action) {
  const panel = await boards(page)
  await panel.getByRole('button', { name: `Board actions "${name}"`, exact: true }).click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}

export async function onBoard(page, name) {
  await topbar(page).getByRole('button', { name, exact: true }).waitFor()
}

export async function goToBoard(page, name) {
  const panel = await boards(page)
  await panel.getByRole('button', { name: `Open "${name}"`, exact: true }).click()
  await onBoard(page, name)
  await closeBoards(page)
}

export const ideaNames = (world) => [...readRows(world)].filter(([key]) => key.startsWith('idea ')).map(([, { payload }]) => payload.name).sort()
export const idOf = (save, title) => save.of('card').find((saved) => saved.title === title)?.id

export async function outside(world, name, commands, beforeSending) {
  if (world.page) await world.settle()
  const { revision } = JSON.parse((await world.cli(['status'])).stdout).result
  await beforeSending?.()
  const reply = await world.cli(['batch'], {
    input: JSON.stringify({
      version: 1, requestId: `board-${name}`, operation: 'command.batch',
      params: { version: 1, schemaVersion: 1, expectedRevision: revision, idempotencyKey: `board-${name}`, dryRun: false, commands: commands.map(([kind, payload], index) => ({ id: `c${index}`, name: kind, version: 1, payload })) },
    }),
  })
  const said = JSON.parse(reply.stdout || '{}')
  return { code: reply.code, ok: said.ok, problem: said.error?.code ?? '' }
}

export const camera = (page) => page.locator('.react-flow__viewport').evaluate((element) => { const { a, e, f } = new DOMMatrix(getComputedStyle(element).transform); return [a, e, f].map((value) => Math.round(value * 100) / 100) })
export const stillCamera = async (page) => {
  let last
  await until(async () => { const next = JSON.stringify(await camera(page)); const same = next === last; last = next; if (!same) await page.waitForTimeout(120); return same }, 'the view to stop')
  return JSON.parse(last)
}
