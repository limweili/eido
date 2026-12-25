import { cardAt, clearSelection, history, outside, pick, readRows, redo, undo, until } from './board.mjs'

const slug = (text) => text.toLowerCase().replace(/\W+/g, '-')
const partsOf = (kind, title, items, more) => items.map(([label, ...rest]) => ({ id: `${kind}-${slug(title)}-${slug(label)}`, label, ...more(...rest) }))
const plain = (kind, title, state, treatOverride = null) => ({ kind, title, accent: '#b45309', treatOverride, state })
export const modAt = (id, x, y, mod, more = {}) => ({ id, kind: 'mod', blocks: [], position: { x, y }, modV2: mod, ...more })

const valued = (v, frame = '') => ({ v, frame })
const framed = (frame = '') => ({ frame })
export const mixer = (title, items, { frame = '', treat } = {}) => plain('mixer', title, { frame, items: partsOf('mixer', title, items, valued) }, treat)
export const slider = (title, steps, stops, items, { kind = 'slider', treat } = {}) => plain(kind, title, { steps, stops, items: partsOf(kind, title, items, valued) }, treat)
export const count = (title, mode, steps, items, treat) => plain('count', title, { mode, steps, items: partsOf('count', title, items, (n, frame = '') => ({ n, frame })) }, treat)
export const switches = (title, items, treat) => plain('switch', title, { items: partsOf('switch', title, items, (on, frame = '') => ({ on, frame })) }, treat)
export const filter = (title, steps, stops, lanes, treat) => plain('filter', title, { steps, stops, lanes: partsOf('filter', title, lanes, (mode, lo, hi, frame = '') => ({ mode, lo, hi, frame })) }, treat)
export const pad = (title, x, y, v, treat) => {
  const [across, up] = partsOf('pad', title, [x, y], (lo, hi, steps = 0, frame = '') => ({ lo, hi, steps, frame }))
  return plain('pad', title, { axes: { x: across, y: up }, v }, treat)
}
export const select = (title, picked, options, treat) => plain('select', title, { picked, options: partsOf('select', title, options, framed) }, treat)
export const order = (title, perm, items, { frame = '', treat } = {}) => plain('order', title, { frame, perm, items: partsOf('order', title, items, framed) }, treat)
export const radar = (title, steps, axes, treat) => plain('radar', title, { steps, axes: partsOf('radar', title, axes, (v, frame) => ({ v, ...(frame === undefined ? {} : { frame }) })) }, treat)
export const matrix = (title, steps, stepNames, rows, cols, cells, treat) => {
  const named = (axis, labels) => partsOf(`matrix-${axis}`, title, labels.map((label) => [label]), () => ({}))
  return plain('matrix', title, { steps, stepNames, rows: named('row', rows), cols: named('col', cols), cells }, treat)
}

const fiveStops = ['not at all', 'a little', 'partly', 'mostly', 'fully']
export const spokenMods = {
  mixerRising: mixer('MIXER', [['CLARITY', 20], ['DEPTH', 30], ['BREVITY', 50]]),
  mixerTies: mixer('Voice blend', [['WARM', 100 / 3], ['DRY', 100 / 3], ['BOLD', 100 / 3]], { frame: 'Blend {value}.' }),
  mixerPhrases: mixer('TONE?', [['CALM', 12.4, 'calm at {value}, please.'], ['LOUD', 47.3, 'loud'], ['ODD {value}', 40.3, '{value} odd and {value} again;']], { frame: 'Use <{value}> & nothing else', treat: 'Shares are strict.' }),
  mixerPair: mixer('', [['A & B', 0], ['C < D', 100]]),
  sliderSmooth: slider('SLIDER', 0, [], [['WARMTH', 62.6], ['WHO READS IT?', 35], ['PACE:', 0, 'Keep the pace at {value}, never over {value}.'], ['{value} FIRST', 100, 'No place for it']]),
  sliderStops: slider('SLIDER STOPS', 4, fiveStops, [['WARMTH', 25], ['FORMALITY', 100, 'Formality is {value}']]),
  sliderHalfNamed: slider('SLIDER HALF', 4, ['none', '', '', '', 'max'], [['CARE', 25], ['RISK', 0]]),
  dial: slider('DIAL', 0, [], [['DETAIL', 40.5], ['HUMOR', 99.4, '<b>{value}</b> humor']], { kind: 'dial', treat: 'Each value runs 0 to 100. 0 means not at all, 100 means as much as possible.' }),
  dialStops: slider('DIAL STOPS', 2, ['low', 'mid', 'high'], [['VOLUME', 50]], { kind: 'dial' }),
  countNumber: count('COUNT', 'number', 4, [['WORKED EXAMPLES', 2, 'Include {value} worked examples.'], ['COUNTERPOINTS', 0], ['QUOTES', 10, 'Raise {value} counterpoint(s).']]),
  countPercent: count('COUNT PERCENT', 'percent', 8, [['DATA', 3], ['STORIES', 8]]),
  countRatio: count('COUNT RATIO', 'ratio', 5, [['LISTS', 2, 'Lists: {value}'], ['TABLES', 0]]),
  switches: switches('SWITCH', [['CITE SOURCES', true, 'Cite sources for every claim.'], ['SUMMARY AT THE END', false], ['FOOTNOTES', true, 'Technical jargon is fine, the reader is an expert.'], ['STAY CALM!', true], ['NO JOKES', true, '  Never joke  ']]),
  filterThree: filter('FILTER', 4, ['a sentence', 'a paragraph', 'a section', 'a page', 'an essay'], [['LENGTH', 'no-more-than', 0, 50], ['DEPTH', 'at-least', 25, 100], ['RANGE', 'between', 25, 75, 'Stay {value}']]),
  filterSmooth: filter('FILTER SMOOTH', 0, [], [['SIZE', 'between', 12.6, 80.2, 'Keep the whole answer to {value}.'], ['CARE', 'at-least', 0, 100]]),
  padNamed: pad('PAD', ['WARMTH', 'COOL', 'WARM'], ['DEPTH', 'BRIEF', 'THOROUGH', 4, 'Depth sits {value}!'], { x: 62.4, y: 75 }),
  padBare: pad('PAD BARE', ['WIDTH', '', ''], ['HEIGHT', '', ''], { x: 0, y: 100 }),
  selectOwn: select('SELECT', 1, [['FOUNDER', 'Write for a founder: outcomes first, no hand-holding.'], ['TEAMMATE', 'Write for a teammate: shared context, skip the basics.'], ['CLIENT']]),
  selectStale: select('WHO IS IT FOR?', 0, [['Doctor', 'Write for a founder: outcomes first, no hand-holding.'], ['Nurse']]),
  selectBlankTitle: select('', 1, [['ONE'], ['TWO!']]),
  orderTurned: order('ORDER', [2, 0, 1], [['CLARITY'], ['DEPTH', 'Go deep.,'], ['BREVITY', 'Be brief.']]),
  orderBlank: order(' ', [1, 0], [['FIRST'], ['SECOND']]),
  orderFramed: order('ORDER FRAMED', [0, 1], [['ALPHA'], ['BETA']], { frame: 'Rank it {value} and repeat {value}' }),
  radar: radar('RADAR', 0, [['WARMTH', 70], ['DETAIL', 50.5, 'detail near {value}.'], ['PACE', 0, 'slow']]),
  radarStops: radar('  ', 4, [['A', 25], ['B', 75, ''], ['C', 100]], 'Read it as a shape.'),
  matrixNamed: matrix('MATRIX', 3, ['none', 'lightly', 'strongly'], ['WARMTH', 'DETAIL', 'EMPTY ROW'], ['INTRO', 'CLOSE'], [[2, 1], [0, 1], [0, 0]]),
  matrixBare: matrix('MATRIX BARE', 5, ['', '', '', '', ''], ['WIT', 'CARE'], ['ONE', 'TWO', 'THREE'], [[0, 1, 2], [3, 4, 0]]),
  matrixEmpty: matrix('MATRIX EMPTY', 2, ['off', 'on'], ['WIT', 'CARE'], ['ONE', 'TWO'], [[0, 0], [0, 0]]),
}

export const sheetOf = (page) => page.getByRole('dialog', { name: 'Mod settings' })
export async function openSheet(page, title) {
  await clearSelection(page)
  await pick(page, title)
  await cardAt(page, title).getByRole('button', { name: 'Mod settings' }).click()
  await sheetOf(page).waitFor()
  return sheetOf(page)
}
export async function closeSheet(page) {
  await page.keyboard.press('Escape')
  await until(async () => await sheetOf(page).count() === 0, 'the sheet to close')
}

export const faceValues = (at) => at.locator('.mod-face').evaluate((face) => [...face.querySelectorAll('[role], button, .mod-val, .bd-share, [data-mod-part-id]')].map((item) => [
  item.getAttribute('role'), item.getAttribute('aria-label') ?? item.innerText, ...['aria-valuenow', 'aria-valuetext', 'aria-checked', 'aria-disabled'].map((name) => item.getAttribute(name)), item.disabled ? 'off' : null,
].filter((value) => value !== null).join(' | ')))

export const lookAt = (page) => page.evaluate(() => {
  const sheet = document.querySelector('[role="dialog"][aria-label="Mod settings"]')
  if (!sheet) return 'closed'
  const seen = (item) => item.checkVisibility({ visibilityProperty: true })
  const focus = document.activeElement
  const read = (item) => {
    const label = item.getAttribute('aria-label') ?? item.innerText.trim()
    const text = item.matches('input, textarea') ? item.value : item.isContentEditable || item.getAttribute('role') === 'textbox' ? item.innerText : null
    const marks = [...item.attributes].filter(({ name }) => /^aria-(checked|disabled|expanded|invalid|pressed|description)$|^data-(state|muted|empty|armed|automatic)$/.test(name)).map(({ name, value }) => `${name}=${value}`)
    return [item.getAttribute('role') ?? item.tagName.toLowerCase(), label, ...(text === null ? [] : [text]), ...marks, ...(item.disabled ? ['off'] : []), ...(item.placeholder ? [`hint ${item.placeholder}`] : [])].join(' | ')
  }
  const controls = [...sheet.querySelectorAll('button, input, textarea, [role="textbox"], [role="radio"], [role="status"], [role="alert"], [role="group"] > span')].filter(seen).map(read)
  return { focus: sheet.contains(focus) ? read(focus) : focus === document.body ? 'page' : focus.getAttribute('aria-label') ?? focus.tagName, controls, text: sheet.innerText.split('\n').map((line) => line.trim()).filter(Boolean) }
})

export async function still(read) {
  let seen
  let last
  await until(async () => {
    seen = await read()
    const text = JSON.stringify(seen)
    const same = text === last
    last = text
    if (!same) await new Promise((done) => setTimeout(done, 90))
    return same
  }, 'the screen to stop changing')
  return seen
}

export function sheetSteps(page, record, title) {
  const sheet = sheetOf(page)
  const step = async (name, action) => {
    await action?.(sheet)
    record(`${title}: ${name}`, await still(async () => ({ sheet: await lookAt(page), face: await faceValues(cardAt(page, step.title)) })))
  }
  step.title = title
  step.write = async (label, text, key = 'Enter') => {
    const field = sheet.getByRole('textbox', { name: label, exact: true })
    await field.fill(text)
    if (key) await page.keyboard.press(key)
  }
  step.prompt = async (label, text, key = 'Enter') => {
    const field = sheet.getByRole('textbox', { name: label, exact: true })
    await field.click()
    await field.press('Control+a')
    if (text) await page.keyboard.insertText(text)
    else await page.keyboard.press('Delete')
    if (key) await page.keyboard.press(key)
  }
  step.press = async (label, ...keys) => {
    const button = sheet.getByRole('button', { name: label, exact: typeof label === 'string' })
    for (const key of keys.length ? keys : ['Enter']) await button.press(key)
  }
  return step
}

const onlyMods = (page) => page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => node.querySelector('.mod-face')?.parentElement?.innerText ?? ''))
export async function walkHistory(page, record, name) {
  for (const [way, step] of [['undo', undo], ['redo', redo]]) {
    const seen = []
    while ((await history(page))[way]) {
      await step(page)
      seen.push(await still(() => onlyMods(page)))
    }
    record(`${name}: ${way}`, seen)
  }
}

export const big = { width: 1500, height: 1250 }
export async function take(page, title) {
  await clearSelection(page)
  await pick(page, title)
  const card = cardAt(page, title)
  await until(async () => await card.locator('.mod-face').evaluate((face) => !face.closest('[inert]')), `${title} to take part`)
  return card
}

export function savedMod(world, title) {
  for (const [key, { parent, payload }] of readRows(world)) {
    if (key.startsWith('mod-instance ') && payload.mod?.title === title) return { ideaId: key.split(' ')[1].replace(/^board:/, ''), cardId: parent, mod: payload.mod }
  }
  throw new Error(`No saved Mod is named ${title}`)
}
export async function changeOutside(world, name, title, change) {
  await world.settle()
  const { ideaId, cardId, mod } = savedMod(world, title)
  change(mod)
  const reply = await outside(world, name, [['mod-instance.configure', { ideaId, cardId, mod }]])
  if (!reply.ok) throw new Error(`${name} was refused: ${JSON.stringify(reply)}`)
}
export const face = (page, title) => still(() => faceValues(cardAt(page, title)))

export async function holdPicker(world) {
  await world.electron.evaluate(({ dialog }) => {
    globalThis.modsPicker = { open: dialog.showOpenDialog }
    dialog.showOpenDialog = () => new Promise((done) => { globalThis.modsPicker.close = () => done({ canceled: true, filePaths: [] }) })
  })
  return async () => {
    await until(async () => await world.electron.evaluate(() => Boolean(globalThis.modsPicker.close)), 'the file picker')
    await world.electron.evaluate(({ dialog }) => { globalThis.modsPicker.close(); dialog.showOpenDialog = globalThis.modsPicker.open; delete globalThis.modsPicker })
  }
}
const composers = new WeakMap()
export async function compose(page, text) {
  if (!composers.has(page)) composers.set(page, await page.context().newCDPSession(page))
  await composers.get(page).send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
}
export async function grab(page, locator, by, across = 0.5) {
  const { x, y, width, height } = await locator.boundingBox()
  const at = { x: x + width * across, y: y + height / 2 }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + by.x, at.y + by.y, { steps: 6 })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  return at
}

export function wording(page, record, title, label) {
  const editor = page.getByRole('dialog', { name: 'Mod settings' }).getByRole('textbox', { name: label, exact: true })
  const look = () => editor.evaluate((prose) => {
    const line = prose.parentElement
    const selection = document.getSelection()
    const place = (node, offset) => {
      if (!node || !prose.contains(node)) return null
      const range = document.createRange()
      range.setStart(prose, 0)
      range.setEnd(node, offset)
      return range.toString().length
    }
    const marks = (node) => Object.entries(node.dataset).map((pair) => pair.join('=')).join(' ')
    const restore = line.querySelector('.mod-restore')
    const marker = line.querySelector('.mod-live-drop-caret')
    return {
      words: [...prose.childNodes].map((node) => (node.nodeType === 3 ? node.data : `[${node.textContent}${node.dataset?.armed ? ' armed' : ''}${node.dataset?.dragging ? ' dragged' : ''}]`)).join('|'),
      caret: [place(selection.anchorNode, selection.anchorOffset), place(selection.focusNode, selection.focusOffset)], marks: marks(prose), line: marks(line),
      restore: restore.hidden ? 'none' : `${restore.getAttribute('aria-label')} | ${line.querySelector(`[id="${restore.getAttribute('aria-describedby')}"]`)?.textContent}`,
      said: line.querySelector('.mod-live-status').textContent, focus: document.activeElement === prose ? 'words' : document.activeElement === restore ? 'restore' : 'elsewhere',
      ...(marker.hidden ? {} : { marker: true }),
    }
  })
  const step = async (name, action) => {
    await action?.(editor)
    record(`${title} ${label}: ${name}`, await still(look))
  }
  step.keys = async (...keys) => { for (const key of keys) await page.keyboard.press(key) }
  step.fresh = async (words) => { await editor.click(); await step.keys('Control+a'); await page.keyboard.insertText(words) }
  step.editor = editor
  return step
}
