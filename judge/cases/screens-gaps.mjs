import { rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { claude, keepConsolesHidden, localAis } from '../lib/ai-runs-local.mjs'
import { begin, boardFile, both, button, card, doneSettings, finish, followSystem, importBoard, note, openApp, openSettings, pasteText, reopen, savedRows, solidPng, stillView, toolsFor, until, zoomTo } from '../lib/screens.mjs'
import { catchDownloads, finishSteady, inSteadyOrder, keepSettings, kept, lines, ownFiles, pictures, steadyNames } from '../lib/screens-gaps.mjs'

const area = 'screens'
const dialogOf = (page) => page.getByRole('dialog', { name: 'Settings' })
const chart = (id, colour, width = 120, height = 60) => `const c${id} = document.getElementById("${id}").getContext("2d"); c${id}.fillStyle = "${colour}"; c${id}.fillRect(0, 0, ${width}, ${height});`

export default [{
  id: 'screens-first-theme-keeps-settings', area,
  async run(world, record) {
    let { page, step } = await begin(world, record)
    record('at-first', await kept(page))
    await openSettings(page, 'Diagnostics')
    const recording = () => dialogOf(page).getByRole('switch', { name: 'Record run requests' })
    const counting = () => dialogOf(page).getByRole('switch', { name: 'Show counters' })
    await recording().click()
    await counting().click()
    record('before-a-theme', await kept(page))
    await button(dialogOf(page).getByRole('navigation'), 'General').click()
    await dialogOf(page).getByRole('radio', { name: 'Dark' }).click()
    record('first-theme', await kept(page))
    await button(dialogOf(page).getByRole('navigation'), 'Diagnostics').click()
    record('switches', [await recording().getAttribute('aria-checked'), await counting().getAttribute('aria-checked')])
    await doneSettings(page)
    await world.advance()
    await world.close()
    page = await reopen(world)
    ;({ step } = toolsFor(world, record))
    record('after-restart', await kept(page))
    await openSettings(page, 'Diagnostics')
    record('switches-after-restart', [await recording().getAttribute('aria-checked'), await counting().getAttribute('aria-checked')])
    await button(dialogOf(page).getByRole('navigation'), 'General').click()
    await dialogOf(page).getByRole('radio', { name: 'Light' }).click()
    await doneSettings(page)
    record('second-theme', await kept(page))
    const odd = {
      broken: '{"theme":"dark","wireRecord":tr', list: '[1,2]', word: '"dark"', nothing: 'null', number: '7', empty: '',
      'odd-values': { theme: 'purple', rendererCounters: 'yes', wireRecord: 1, recommendedModels: 'none', extra: { kept: true } },
      'other-only': { extra: { kept: true }, wireRecord: true },
      'old-models': { theme: 'light', providerModels: { openrouter: { models: ['judge/one', 'judge/two', 'judge/one', 'not a slug', 7] } } },
      'old-models-too-few': { theme: 'light', providerModels: { openrouter: { models: ['judge/one', 'nothing'] } } },
      'old-models-wrong': { providerModels: { openrouter: ['judge/one', 'judge/two'] } },
      'old-provider-list': { providerModels: ['judge/one'] },
    }
    for (const [name, value] of Object.entries(odd)) {
      await keepSettings(page, value)
      await page.reload()
      await page.locator('header').first().waitFor()
      await page.waitForSelector('text=SEARCH')
      const opened = { theme: await page.evaluate(() => document.documentElement.dataset.theme ?? ''), kept: await kept(page) }
      await openSettings(page, 'Diagnostics')
      opened.switches = [await recording().getAttribute('aria-checked'), await counting().getAttribute('aria-checked')]
      await (name === 'broken' ? recording() : name === 'list' ? counting() : recording()).click()
      opened.afterSwitch = await kept(page)
      await keepSettings(page, value)
      await button(dialogOf(page).getByRole('navigation'), 'General').click()
      await dialogOf(page).getByRole('radio', { name: 'Dark' }).click()
      opened.afterTheme = await kept(page)
      await button(dialogOf(page).getByRole('navigation'), 'Ask AI').click()
      await world.settle()
      await dialogOf(page).locator('summary').filter({ hasText: 'Models & reasoning' }).first().click()
      opened.models = await dialogOf(page).locator('details').filter({ hasText: 'Models & reasoning' }).first().innerText()
      await doneSettings(page)
      record(`saved-${name}`, opened)
    }
    await finish(world, record)
  },
}, {
  id: 'screens-local-page-same-size', area,
  async run(world, record) {
    const { page, snap, press } = await begin(world, record, { board: boardFile('pages', 'Pages', { cards: [note('one', 0, 0, 'Start', { title: 'Start' })] }) })
    const file = world.at('files', 'page.html')
    const write = (word, colour, minute) => {
      writeFileSync(file, `<!doctype html><title>${word} title</title><body style="margin:0;background:${colour}"><h1 style="font-size:120px">${word}</h1></body>`)
      utimesSync(file, new Date(Date.UTC(2026, 0, 4, 8, minute)), new Date(Date.UTC(2026, 0, 4, 8, minute)))
    }
    const previews = () => inSteadyOrder(savedRows(world, 'card')).map(({ saved }) => saved).filter(({ title }) => title !== 'Start')
    let spot = 0
    const put = async (name) => {
      await press('Escape')
      await zoomTo(page, 0.4)
      await stillView(page)
      await page.mouse.click(1150, 130 + spot++ * 130)
      await world.settle()
      await stillView(page)
      await pasteText(world, file)
      await until(() => previews().length === spot && !JSON.stringify(previews()).includes('"status":"loading"'), 'the preview')
      const pasted = page.locator('.react-flow__node.selected', { hasText: 'page.html' })
      await until(async () => await pasted.count() === 1, 'the new Card to be chosen')
      await world.settle()
      await button(page, 'Fit View').click()
      await stillView(page)
      const note = page.getByRole('group', { name: /^Note/ }).last()
      record(`${name}-card`, await lines(note))
      record(`${name}-saved`, steadyNames()(previews()))
      record(`${name}-pictures`, await note.locator('img').evaluateAll((all) => all.map((one) => one.src.slice(0, 60) + one.src.length)))
      await press('Escape')
      await until(async () => !await page.locator('.react-flow__node.selected').count(), 'the Card to be let go')
      await snap(name)
    }
    write('AAAA', '#ffcccc', 1)
    await put('first')
    write('BBBB', '#ccffcc', 2)
    await put('same-size')
    await put('unchanged')
    write('CCCC', '#ccccff', 2)
    await put('same-size-same-time')
    record('local-pages', Object.entries((await world.close(), world.dump()).databases).filter(([name]) => name.includes('local-html')))
    await finishSteady(world, record)
  },
}, {
  id: 'screens-drawn-reports', area,
  async run(world, record) {
    const local = localAis(world, { install: [] })
    const page = await openApp(world)
    await keepConsolesHidden(world.electron)
    const downloads = await catchDownloads(world)
    local.install('claude')
    await followSystem(page)
    const { snap, step, press } = toolsFor(world, record)
    await importBoard(world, boardFile('reports', 'Reports', { cards: [{ id: 'ask', kind: 'askAi', title: 'Maker', blocks: [{ id: 'b', text: '' }], position: { x: 0, y: 0 }, size: { width: 440, height: 560 } }] }))
    const it = card(page, /^Ask AI/).first()
    const canvas = (id, more = '') => `<canvas id=${id} width=120 height=60 ${more}></canvas>`
    const files = {
      'two.html': `<!doctype html><title>Two</title>${canvas('a')}${canvas('b')}<script>${chart('a', '#d22')}${chart('b', '#2a2')}</script>`,
      'three.html': `<!doctype html><title>Three</title>${canvas('a', 'aria-label="Sales" class="wide"')}<p>Between</p>${canvas('b', 'style="border:4px solid #000;width:60px"')}<div>${canvas('c')}Fallback</div><script>${chart('a', '#d22')}${chart('b', '#2a2')}${chart('c', '#22d')}</script>`,
      'five.html': `<!doctype html><title>Five</title>${'abcde'.split('').map((id) => canvas(id)).join('')}<script>${['#111', '#f80', '#08f', '#a0a', '#0aa'].map((colour, index) => chart('abcde'[index], colour)).join('')}</script>`,
      'none.html': '<!doctype html><title>None</title><p>No drawing</p><script>document.body.append("Added")</script>',
      'photo.png': solidPng(900, 700, [30, 150, 80]).toString('latin1'),
      'long.md': `# Long\n\n${Array.from({ length: 120 }, (_, index) => `Line ${index + 1}`).join('\n\n')}`,
      'CON.txt': 'Reserved name',
    }
    const names = Object.keys(files)
    const words = 'Made some files.'
    local.turn('claude', claude.replay(), claude.start, claude.text('Working. '),
      ...['one.txt', 'one.txt', 'one.txt', 'two.txt', 'three.txt', 'four.txt', 'five.txt', 'six.txt', 'seven.txt', 'eight.txt'].map((name, index) => claude.tool('Read', { file_path: name }, `r-${index}`)), { gate: 'steps' },
      ...names.filter((name) => name !== 'photo.png' && name !== 'CON.txt').flatMap((name, index) => [{ file: [name, files[name]] }, claude.tool('Write', { file_path: name }, `w-${index}`)]),
      claude.tool('Write', { file_path: 'photo.png' }, 'w-photo'), { file: ['photo.png', 'x'] }, { gate: 'photo' }, claude.start, claude.text(words), claude.done(words))
    await it.getByRole('textbox', { name: 'Ask AI' }).fill('Make the reports')
    await button(it, 'Send').click()
    await page.getByRole('button', { name: 'Send with Claude Code' }).click()
    await local.reached('steps')
    await it.getByRole('button', { name: /reading|working/i }).first().click()
    const steps = async () => (await it.getByRole('region', { name: 'Work details' }).innerText()).split('\n')
    await until(async () => (await steps()).some((line) => line.includes('eight.txt')), 'the steps')
    record('steps-while-working', await steps())
    await it.getByRole('button', { name: /^Show \d+ earlier/ }).click()
    record('steps-all', await steps())
    local.release('steps')
    await local.reached('photo')
    writeFileSync(path.join(ownFiles(world, 'two.html'), 'photo.png'), solidPng(900, 700, [30, 150, 80]))
    local.release('photo')
    await button(it, 'Stop').waitFor({ state: 'hidden', timeout: 30_000 })
    await world.settle()
    await snap('done', both)
    const results = it.getByRole('group', { name: 'Results' })
    record('results', (await results.innerText()).split('\n'))
    const pane = () => page.getByRole('dialog').last()
    const opened = async (name) => {
      await pane().waitFor()
      await until(async () => !/Opening/.test(await pane().innerText()) && await pane().getAttribute('aria-label') === name, `${name} to open`)
    }
    await results.getByRole('button', { name: /^\+\d+ more/ }).click()
    await until(async () => await pane().getByRole('tab').count() > 2 && !/Opening/.test(await pane().innerText()), 'the third file')
    await snap('more')
    const tabs = pane().getByRole('tab')
    const labels = await tabs.allInnerTexts()
    record('tabs', labels)
    const chosen = async () => { await until(async () => !/Opening/.test(await pane().innerText()), 'the file'); return [await pane().getAttribute('aria-label'), await pane().getByRole('tab', { selected: true }).innerText(), await page.evaluate(() => document.activeElement?.textContent)] }
    await pane().getByRole('tab', { selected: true }).focus()
    for (const [index, key] of ['Home', 'ArrowLeft', 'ArrowRight', 'ArrowRight', 'End', 'End', 'ArrowRight', 'ArrowUp'].entries()) { await press(key); record(`tab-key-${index}-${key}`, await chosen()) }
    for (const name of labels) {
      await pane().getByRole('tab', { name, exact: true }).click()
      await opened(name)
      const source = (await pane().locator('iframe').evaluateAll((all) => all.map((one) => one.srcdoc))).join('')
      record(`page-${name}`, { pictures: pictures(source), source: source.replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g, '<drawing>') })
      await snap(`file-${name}`)
    }
    const body = () => pane().getByLabel('File contents')
    const place = () => body().evaluate((node) => [node.scrollLeft, node.scrollTop, node.scrollWidth, node.scrollHeight])
    await pane().getByRole('tab', { name: 'photo.png' }).click()
    await opened('photo.png')
    for (const [index, name] of ['Zoom in', 'Zoom in', 'Zoom out', 'Zoom in', 'Zoom in', 'Zoom in', 'Zoom in', 'Zoom in'].entries()) { await button(pane(), name).click(); record(`zoom-${index}`, await place()); if (!await button(pane(), 'Zoom in').isEnabled()) break }
    await snap('zoomed')
    await body().evaluate((node) => { node.scrollLeft = 200; node.scrollTop = 300 })
    await pane().getByRole('tab', { name: 'long.md' }).click()
    await opened('long.md')
    await body().evaluate((node) => { node.scrollTop = 900 })
    await button(pane(), 'View text').click()
    await body().evaluate((node) => { node.scrollTop = 400 })
    record('source-place', await place())
    await button(pane(), 'Back to preview').click()
    record('preview-place', await place())
    await pane().getByRole('tab', { name: 'photo.png' }).click()
    await opened('photo.png')
    await until(async () => (await place())[1] > 0, 'the picture to return to its place')
    record('picture-place', await place())
    await button(pane(), 'Fit').click()
    record('picture-fit', await place())
    let saves = 0
    for (const name of labels) {
      await pane().getByRole('tab', { name, exact: true }).click()
      await opened(name)
      await button(pane(), 'Save').click()
      await downloads.after(++saves)
    }
    record('saved-files', await downloads.after(saves))
    await snap('after-save')
    await pane().getByRole('tab', { name: 'none.html' }).click()
    await opened('none.html')
    rmSync(path.join(ownFiles(world, 'two.html'), 'none.html'))
    await step('open-missing', () => button(pane(), 'Open in browser').click().then(() => pane().getByRole('alert').waitFor()))
    await pane().getByRole('tab', { name: 'two.html' }).click()
    await opened('two.html')
    await pane().getByRole('tab', { name: 'none.html' }).click()
    await opened('none.html')
    await snap('missing')
    writeFileSync(path.join(ownFiles(world, 'two.html'), 'none.html'), '<title>Back</title><p>Back again</p>')
    await step('tried-again', () => pane().getByRole('button', { name: /again/i }).click().then(() => opened('none.html')))
    await page.mouse.click(700, 60)
    await until(async () => !await page.getByRole('dialog').count(), 'the pane to close')
    await results.getByRole('button').first().click()
    await opened(labels[0])
    await page.locator('.react-flow__pane').click({ position: { x: 30, y: 400 } })
    record('outside-closes', await page.getByRole('dialog').count())
    await finish(world, record)
  },
}]
