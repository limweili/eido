import { isDeepStrictEqual } from 'node:util'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { deflateSync } from 'node:zlib'
import { until } from './world.mjs'

const AT = '2026-01-04T08:00:00.000Z'
const TOOLTIP_MS = 750
const LATER = '2026-01-04T09:30:00.000Z'

export function solidPng(width, height, [red, green, blue]) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let value = n
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    return value >>> 0
  })
  const crc = (bytes) => (bytes.reduce((value, byte) => table[(value ^ byte) & 255] ^ (value >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: width }, () => Buffer.from([red, green, blue])))])
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

export function picture(id, name, colour, width = 320, height = 200) {
  const bytes = solidPng(width, height, colour)
  return { id, kind: 'image', name, mimeType: 'image/png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, size: bytes.length, createdAt: AT, width, height }
}

const block = (id, text) => [{ id: `blk-${id}`, text }]
export const note = (id, x, y, text, more = {}) => ({ id, kind: 'note', blocks: block(id, text), position: { x, y }, size: { width: 280, height: 200 }, ...more })
export const wire = (id, from, to, more = {}) => ({ id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...more })

const item = (id, label, v) => ({ id, label, v, frame: '' })
export const modStates = {
  mixer: { frame: '', items: [item('mx1', 'CLARITY', 50), item('mx2', 'DEPTH', 32), item('mx3', 'BREVITY', 18)] },
  filter: { steps: 4, stops: ['a sentence', 'a paragraph', 'a section', 'a page', 'an essay'], lanes: [{ id: 'fl1', label: 'LENGTH', mode: 'no-more-than', lo: 0, hi: 50, frame: '' }] },
  slider: { steps: 0, stops: [], items: [item('sl1', 'WARMTH', 62), item('sl2', 'FORMALITY', 35)] },
  dial: { steps: 0, stops: [], items: [item('dl1', 'DETAIL', 40), item('dl2', 'HUMOR', 20)] },
  count: { mode: 'number', steps: 4, items: [{ id: 'ct1', label: 'WORKED EXAMPLES', n: 2, frame: '' }] },
  switch: { items: [{ id: 'sw1', label: 'CITE SOURCES', on: true, frame: '' }, { id: 'sw2', label: 'ALLOW JARGON', on: false, frame: '' }] },
  pad: { axes: { x: { id: 'pd1', label: 'WARMTH', lo: 'COOL', hi: 'WARM', steps: 0, frame: '' }, y: { id: 'pd2', label: 'DEPTH', lo: 'BRIEF', hi: 'THOROUGH', steps: 0, frame: '' } }, v: { x: 62, y: 38 } },
  select: { picked: 0, options: [{ id: 'se1', label: 'FOUNDER', frame: '' }, { id: 'se2', label: 'TEAMMATE', frame: '' }, { id: 'se3', label: 'CLIENT', frame: '' }] },
  order: { items: [{ id: 'or1', label: 'CLARITY', frame: '' }, { id: 'or2', label: 'DEPTH', frame: '' }, { id: 'or3', label: 'BREVITY', frame: '' }], perm: [0, 1, 2], frame: '' },
  radar: { steps: 0, axes: [{ id: 'rd1', label: 'WARMTH', v: 70 }, { id: 'rd2', label: 'DETAIL', v: 50 }, { id: 'rd3', label: 'PACE', v: 40 }] },
  matrix: { steps: 3, stepNames: ['none', 'lightly', 'strongly'], rows: [{ id: 'mr1', label: 'WARMTH' }, { id: 'mr2', label: 'DETAIL' }], cols: [{ id: 'mc1', label: 'INTRO' }, { id: 'mc2', label: 'CLOSE' }], cells: [[2, 0], [0, 1]] },
}
export const modKinds = Object.keys(modStates)
export const mod = (kind, x, y) => ({
  id: `mod-${kind}`, kind: 'mod', blocks: [], position: { x, y },
  modV2: { kind, title: kind.toUpperCase(), accent: '#b45309', state: modStates[kind], treatOverride: null },
})

export const boardFile = (id, name, board) => ({
  version: 1, exportedAt: AT,
  idea: { id: `idea-${id}`, name, createdAt: AT, updatedAt: AT, lastOpenedAt: AT },
  board: { version: 1, cards: [], connections: [], outputs: [], runs: [], updatedAt: AT, ...board },
})

export const run = (id, version, more = {}) => ({
  id, startedAt: AT, finishedAt: LATER, askAiCardId: 'ask', model: 'openai/gpt-5', usedCardIds: ['plan', 'risk'], usedConnectionIds: ['w-plan', 'w-risk'],
  modIds: [], appliedMods: [], compiledInstruction: 'Summarise the plan.\n\nUse the risk note.', producedVersionId: version, status: 'done', ...more,
})

export function mixedBoard() {
  const markdown = ['# Launch plan', '', 'Ship the **desktop** app and tell the *early* group.', '', '- first task', '- second task', '', '1. one', '2. two', '', '> A quoted line', '', '```js', 'const ready = true', '```', '', '[Example](https://example.com/page)'].join('\n')
  return boardFile('mixed', 'Mixed board', {
    cards: [
      note('plan', 0, 0, markdown, { title: 'Plan', size: { width: 320, height: 420 } }),
      note('risk', 380, 0, 'Checkout fails on slow networks.', { title: 'Risk', headerColor: '#0284c7', headerFill: 'half' }),
      note('photo', 380, 240, 'Two pictures', { title: 'Pictures', size: { width: 300, height: 340 }, assets: [picture('as-red', 'red.png', [220, 60, 50]), picture('as-blue', 'blue.png', [40, 90, 210], 200, 320)] }),
      note('linked', 0, 460, 'https://example.com/page', { title: 'Link', size: { width: 320, height: 260 }, linkPreview: { url: 'https://example.com/page', status: 'ready', title: 'Example page', description: 'A saved description of the page.', siteName: 'Example' } }),
      { id: 'heading', kind: 'title', blocks: block('heading', 'Research area'), position: { x: 0, y: -160 }, size: { width: 420, height: 110 } },
      {
        id: 'ask', kind: 'askAi', title: 'Decision', model: 'openai/gpt-5', blocks: block('ask', 'Ship on Friday or Monday?'), position: { x: 760, y: 0 }, size: { width: 480, height: 560 },
        meta: { askV3: { standaloneParticipants: [], activeVersionId: 'av1', versions: [{ id: 'av1', number: 1, createdAt: AT, messages: [
          { id: 'am1', role: 'user', text: 'Ship on Friday or Monday?', createdAt: AT },
          { id: 'am2', role: 'assistant', text: 'Ship on **Monday**. The checkout fault needs a fix first.', createdAt: AT, model: 'openai/gpt-5' },
        ] }] } },
      },
      { id: 'answer', kind: 'result', title: 'Summary', blocks: [], position: { x: 1300, y: 0 }, size: { width: 420, height: 460 } },
      { id: 'empty-answer', kind: 'result', blocks: [], position: { x: 1300, y: 520 }, size: { width: 360, height: 220 } },
      { id: 'talk', kind: 'conversation', blocks: block('talk', 'Should we ship on Friday?'), position: { x: 1780, y: 0 }, size: { width: 360, height: 340 }, conversationStyle: 'debate', conversationTurns: 2 },
      { id: 'transcript', kind: 'result', blocks: [], position: { x: 2200, y: 0 }, size: { width: 420, height: 480 } },
      { id: 'cluster', kind: 'group', title: 'Evidence', blocks: [], compressionPrompt: 'Keep the numbers.', position: { x: -760, y: 0 }, size: { width: 680, height: 320 } },
      note('fact-one', -720, 70, 'Desktop passes 99.4% of checks.', { groupId: 'cluster' }),
      note('fact-two', -410, 70, 'Twelve bugs are open.', { groupId: 'cluster' }),
      ...modKinds.map((kind, index) => mod(kind, (index % 4) * 340 - 60, 860 + Math.floor(index / 4) * 340)),
    ],
    connections: [
      wire('w-plan', 'plan', 'ask'), wire('w-risk', 'risk', 'ask', { polarity: 'pushesAgainst', strength: 'weak', reason: 'It delays the launch' }),
      wire('w-group', 'cluster', 'ask', { meta: { groupMode: 'full' } }), wire('w-answer', 'ask', 'answer'), wire('w-talk', 'talk', 'transcript'),
      wire('w-mod', 'mod-slider', 'ask', { role: 'modifies' }),
    ],
    outputs: [
      { id: 'out-answer', resultCardId: 'answer', chosenVersionId: 'v2', versions: [
        { id: 'v1', number: 1, text: 'First draft answer.', createdAt: AT, fromRunId: 'run-1' },
        { id: 'v2', number: 2, text: '## Ship Monday\n\nThe checkout fault affects **22%** of people.\n\n| Day | Risk |\n| --- | --- |\n| Friday | High |\n| Monday | Low |', createdAt: LATER, fromRunId: 'run-2', accepted: true, followUpThread: { messages: [
          { id: 'fu1', role: 'user', text: 'Why not Friday?', createdAt: LATER, status: 'complete' },
          { id: 'fu2', role: 'assistant', text: 'Because the fault is still open.', createdAt: LATER, status: 'complete', model: 'openai/gpt-5' },
        ] } },
      ] },
      { id: 'out-talk', resultCardId: 'transcript', chosenVersionId: 'tv1', versions: [{ id: 'tv1', number: 1, text: '', createdAt: AT, fromRunId: 'run-3', transcript: [
        { id: 'tm1', speakerKind: 'participant', speakerName: 'Growth', participantCardId: 'ask', text: 'Friday keeps the partners happy.', turnNumber: 1 },
        { id: 'tm2', speakerKind: 'user', speakerName: 'You', text: 'What about support?' },
        { id: 'tm3', speakerKind: 'participant', speakerName: 'Quality', participantCardId: 'ask', text: 'Monday has full support.', turnNumber: 1 },
      ] }] },
    ],
    runs: [run('run-1', 'v1'), run('run-2', 'v2'), run('run-3', 'tv1', { kind: 'conversation' })],
    highlightTags: [{ id: 'tag-a', name: 'Important', color: 'yellow', createdAt: AT }],
    highlights: [{ id: 'hl-a', cardId: 'risk', tagId: 'tag-a', text: 'slow networks', occurrence: 0, createdAt: AT }],
  })
}

export const button = (scope, name, options) => scope.getByRole('button', { name, exact: true, ...options })
export const nodeOf = (page, id) => page.locator(`.react-flow__node[data-id$="${id}"]`)

export async function openBoards(page) {
  await page.keyboard.press('Control+k')
  const panel = page.getByRole('dialog', { name: 'Boards' })
  await panel.waitFor()
  await animationsDone(page)
  await nextFrames(page)
  return panel
}

export async function importBoard(world, file) {
  const page = world.page
  const place = world.at('files', `${file.idea.id}.json`)
  writeFileSync(place, JSON.stringify(file))
  world.answerDialog({ canceled: false, filePaths: [place] })
  const panel = await openBoards(page)
  await button(panel, 'More board actions').click()
  await page.getByRole('menuitem', { name: 'Import board' }).click()
  await button(topbar(page), file.idea.name).waitFor()
  if (await panel.isVisible()) await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
}

export const roles = (world, scope) => (scope ?? world.page.locator('body')).ariaSnapshot()
export const both = { dark: true }
export const card = (page, name) => page.getByRole('group', { name })
export const topbar = (page) => page.locator('header').first()
export const canvasTools = (page) => page.getByRole('toolbar', { name: 'Canvas tools' })
export const cardTools = (page) => page.getByRole('toolbar', { name: 'Selected card actions' })
export const viewport = (page) => page.locator('.react-flow__viewport').evaluate((element) => { const { a, e, f } = new DOMMatrix(getComputedStyle(element).transform); return { zoom: a, x: e, y: f } })
export async function stillView(page) {
  let last = ''
  let same = 0
  await until(async () => {
    const now = JSON.stringify(await viewport(page))
    same = now === last ? same + 1 : 0
    last = now
    return same >= 8
  }, 'the view to stop moving')
}
export async function fit(page) {
  await stillView(page)
  await button(page, 'Fit View').click()
  await stillView(page)
}
export const focused = (page) => page.evaluate(() => {
  const element = document.activeElement
  if (!element || element === document.body) return 'page'
  return `${element.getAttribute('role') ?? element.tagName.toLowerCase()} ${element.getAttribute('aria-label') ?? element.textContent.trim().slice(0, 60)}`
})

export async function placeOf(page, x, y) {
  const view = await viewport(page)
  const frame = await page.locator('.react-flow').first().boundingBox()
  return { x: frame.x + view.x + x * view.zoom, y: frame.y + view.y + y * view.zoom }
}

const wheel = (page, event) => page.locator('.react-flow').first().evaluate((element, change) => {
  const target = document.elementFromPoint(change.clientX, change.clientY) ?? element
  target.dispatchEvent(new WheelEvent('wheel', { ...change, bubbles: true, cancelable: true }))
}, event)

async function moveView(page, reached, change) {
  let before = await viewport(page)
  const end = performance.now() + 20_000
  for (let still = 0; still < 4 && !reached(before);) {
    if (performance.now() > end) throw new Error('The view never came to rest')
    await wheel(page, change(before))
    await nextFrames(page)
    const after = await viewport(page)
    still = JSON.stringify(after) === JSON.stringify(before) ? still + 1 : 0
    before = after
  }
  return before
}

export async function zoomTo(page, zoom, at = { x: 640, y: 420 }) {
  await page.mouse.move(at.x, at.y)
  const view = await moveView(page, (now) => Math.abs(now.zoom / zoom - 1) < 1e-9, (now) => ({ clientX: at.x, clientY: at.y, ctrlKey: true, deltaY: -Math.log2(zoom / now.zoom) / 0.002 }))
  return view.zoom
}

export async function centreOn(page, x, y, at = { x: 640, y: 420 }) {
  const frame = await page.locator('.react-flow').first().boundingBox()
  const left = (view) => ({ x: frame.x + view.x + x * view.zoom - at.x, y: frame.y + view.y + y * view.zoom - at.y })
  const clientX = Math.min(900, await page.evaluate(() => innerWidth) - 40)
  const near = (view, room) => Math.abs(left(view).x) < room && Math.abs(left(view).y) < room
  await until(async () => near(await moveView(page, (view) => near(view, 1e-6), (view) => ({ clientX, clientY: 740, deltaX: left(view).x * 2, deltaY: left(view).y * 2 })), 0.5), 'the view to reach its place')
  await boardRests(page)
  await paintAgain(page)
}

async function paintAgain(page) {
  for (const colorScheme of ['dark', 'light']) { await page.emulateMedia({ colorScheme }); await nextFrames(page) }
  await animationsDone(page)
}

export const boardRests = (page) => page.locator('.react-flow').first().evaluate((board) => new Promise((done, fail) => {
  const quiet = () => { watch.disconnect(); clearTimeout(limit); done() }
  let pause = setTimeout(quiet, 300)
  const watch = new MutationObserver(() => { clearTimeout(pause); pause = setTimeout(quiet, 300) })
  const limit = setTimeout(() => { watch.disconnect(); clearTimeout(pause); fail(new Error('The Board did not come to rest')) }, 15_000)
  watch.observe(board, { subtree: true, childList: true, attributes: true })
}))

export async function selectText(page, scope, text) {
  const box = await scope.evaluate((element, words) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.data.indexOf(words)
      if (start === -1) continue
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + words.length)
      const { left, right, top, bottom } = range.getBoundingClientRect()
      return { left, right, y: (top + bottom) / 2 }
    }
    throw new Error(`No text "${words}" to select`)
  }, text)
  await drag(page, { x: box.left + 1, y: box.y }, { x: box.right - 0.5, y: box.y })
}

export const nextFrames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

export async function drag(page, from, to, steps = 8) {
  await page.mouse.move(from.x, from.y)
  await nextFrames(page)
  await page.mouse.down()
  await nextFrames(page)
  for (let step = 1; step <= steps; step++) {
    await page.mouse.move(from.x + (to.x - from.x) * step / steps, from.y + (to.y - from.y) * step / steps)
    await nextFrames(page)
  }
  await page.mouse.up()
  await nextFrames(page)
}

export function savedRows(world, ...kinds) {
  for (let attempt = 0; ; attempt++) {
    try { return readRows(world, kinds) } catch (error) { if (attempt === 40) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100) }
  }
}
function readRows(world, kinds) {
  const database = new DatabaseSync(path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite'), { readOnly: true })
  try {
    return database.prepare('SELECT kind, record_id, payload_json FROM profile_records ORDER BY kind, record_id').all()
      .filter((row) => kinds.includes(row.kind))
      .map((row) => ({ kind: row.kind, id: row.record_id, saved: readSaved(row.payload_json) }))
  } finally { database.close() }
}
function readSaved(value) {
  const text = typeof value === 'string' ? value : Buffer.from(value).toString('utf8')
  try { return JSON.parse(text.replace(/"eido-desktop-gui:\d+"/g, '"eido-desktop-gui:<save>"').replace(/"sourceId":"local-[0-9a-f-]+"/, '"sourceId":"local-<id>"')) } catch { return text }
}

export async function openSettings(page, category) {
  await button(topbar(page), 'Settings').click()
  const panel = page.getByRole('dialog', { name: 'Settings' })
  await panel.waitFor()
  if (category) await button(panel, category).click()
  return panel
}

export async function doneSettings(page) {
  const panel = page.getByRole('dialog', { name: 'Settings' })
  await button(panel, 'Done').click()
  await panel.waitFor({ state: 'hidden' })
}

export const openApp = (world, options = {}) => world.open({ ...options, args: ['--disable-gpu', '--disable-partial-raster', '--disable-checker-imaging', '--disable-low-res-tiling', ...options.args ?? []] })

export async function reopen(world, options) {
  const page = await openApp(world, options)
  await fit(page)
  await page.evaluate(() => document.activeElement?.blur())
  return page
}

function caretAtEnd() {
  const field = document.activeElement
  if (field.closest('[data-editor-ready]')?.dataset.editorReady === 'false') return false
  if (!field.isContentEditable) return field.selectionStart === field.value.length
  const { anchorNode, anchorOffset } = getSelection()
  if (!field.contains(anchorNode)) return false
  const rest = document.createRange()
  rest.setStart(anchorNode, anchorOffset)
  rest.setEnd(field, field.childNodes.length)
  return rest.toString() === ''
}

export const takesKeys = (page, name) => until(() => card(page, name).first().evaluate((element) => {
  const field = document.activeElement
  return field.isContentEditable && element.contains(field) && field.closest('[data-editor-ready]')?.dataset.editorReady !== 'false'
}), 'the Card to take keys')

export async function writeIn(page, field, text, { end = true } = {}) {
  await field.click()
  await until(() => page.evaluate(() => document.activeElement?.isContentEditable || /INPUT|TEXTAREA/.test(document.activeElement?.tagName)), 'the field to take keys')
  if (end) await until(async () => { await page.keyboard.press('Control+End'); await nextFrames(page); await nextFrames(page); return page.evaluate(caretAtEnd) }, 'the caret to reach the end')
  await page.keyboard.type(text)
}

export async function followSystem(page) {
  const panel = await openSettings(page)
  await panel.getByRole('radio', { name: 'System' }).click()
  await doneSettings(page)
  await until(async () => await focused(page) === 'button Settings', 'the Settings button to have focus again')
  await page.evaluate(() => document.activeElement.blur())
}

export async function begin(world, record, { board, boards = board ? [board] : [], width, height, dark = false } = {}) {
  const page = await openApp(world, { width, height })
  page.setDefaultTimeout(8_000)
  for (const file of boards) await importBoard(world, file)
  if (dark) {
    await followSystem(page)
  }
  await canvasTools(page).waitFor()
  return toolsFor(world, record)
}

const saveShown = (page) => page.waitForFunction(() => !/Saving/.test(document.querySelector('header')?.textContent ?? ''))
export const animationsDone = (page) => until(() => page.evaluate(() => document.getAnimations().every((one) => one.playState !== 'running' || one.effect.getComputedTiming().iterations === Infinity)), 'the animations to end')
async function placeAgain(page) {
  await animationsDone(page)
  await nextFrames(page)
  await page.evaluate(() => window.dispatchEvent(new Event('resize')))
  await nextFrames(page)
}
async function labelsShown(page) {
  await until(() => page.evaluate(() => ![...document.querySelectorAll('button, [role=tooltip]')].some((one) => /^(Copied|Card link copied)$/.test(one.getAttribute('aria-label') ?? one.textContent.trim()))), 'the copied notice to leave')
  if (await page.evaluate(() => document.activeElement?.tagName === 'BUTTON')) await page.evaluate((time) => new Promise((done) => setTimeout(done, time)), TOOLTIP_MS)
}
export const restingFocus = async (world) => { await world.screen(); return focused(world.page) }

export function toolsFor(world, record) {
  const page = world.page
  page.setDefaultTimeout(8_000)
  const snap = async (name, { scope, dark = false, hover = false, replace = false } = {}) => {
    if (!hover) await page.mouse.move(1, 1)
    const look = async () => ({ words: await (scope ?? page.locator('body')).ariaSnapshot(), focus: await focused(page), saving: await page.evaluate(() => /Saving/.test(document.querySelector('header')?.textContent ?? '')) })
    let picture
    let seen
    await until(async () => {
      await saveShown(page)
      await animationsDone(page)
      await paintAgain(page)
      const before = await look()
      if (!hover) await labelsShown(page)
      if (replace) await placeAgain(page)
      picture = await world.screen()
      seen = await look()
      return !before.saving && !/Checking…/.test(seen.words) && isDeepStrictEqual(before, seen)
    }, `the picture "${name}" to hold still`, 30_000)
    record(name, picture)
    record(`${name}-roles`, seen.words.split('\n'))
    if (!dark) return
    await page.emulateMedia({ colorScheme: 'dark' })
    const night = await world.screen()
    if (night.equals(picture)) throw new Error(`The dark picture "${name}" is the light one`)
    record(`${name}-dark`, night)
    await page.emulateMedia({ colorScheme: 'light' })
  }
  const step = async (name, act, options) => {
    try { await act() } catch (error) { throw new Error(`Step "${name}": ${error.message}`, { cause: error }) }
    await snap(name, options)
  }
  const press = (...keys) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve())
  return { page, snap, step, press, at: (name) => card(page, name), hit: (name, scope = page) => button(scope, name).first().click() }
}

const kept = ['idea', 'card', 'block', 'connection', 'logical-asset', 'output', 'output-version', 'run', 'highlight', 'highlight-tag', 'mod-instance', 'board-settings', 'transcript-message', 'follow-up-message', 'compaction-summary']

export async function finish(world, record) {
  if (world.page) { await world.advance(); await world.close() }
  record('saved', savedRows(world, ...kept).sort((a, b) => `${a.kind} ${a.id}`.localeCompare(`${b.kind} ${b.id}`)))
  record('desktop', world.desktop().filter(({ call }) => call !== 'crash'))
  record('crashes', world.desktop().filter(({ call }) => call === 'crash').map(({ message }) => message).sort())
  record('network', [...world.network].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
}

export const sse = (...parts) => `${parts.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('')}data: ${JSON.stringify({ choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`
export const answers = (...parts) => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse(...parts) })
export const chat = ({ method, url }) => method === 'POST' && url.endsWith('/chat/completions')

export { until }

export function changeSaved(world, change) {
  const database = new DatabaseSync(path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite'))
  try {
    for (const row of database.prepare('SELECT profile_id, record_id, kind, payload_json FROM profile_records').all()) {
      const saved = readSaved(row.payload_json)
      const next = change({ kind: row.kind, id: row.record_id, saved })
      if (next === undefined) continue
      const text = typeof next === 'string' ? next : JSON.stringify(next)
      database.prepare('UPDATE profile_records SET payload_json = ? WHERE profile_id = ? AND record_id = ? AND kind = ?').run(typeof row.payload_json === 'string' ? text : Buffer.from(text), row.profile_id, row.record_id, row.kind)
    }
  } finally { database.close() }
}

export const pasteText = async (world, text) => { await world.setClipboard({ type: 'text/plain', value: text }); await world.page.keyboard.press('Control+v') }

export const poke = (control) => control.evaluate((element) => element.click())
