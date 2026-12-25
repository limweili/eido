import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { begin, boardFile, button, card, finish, note, openApp, savedRows, toolsFor, writeIn, reopen, until } from '../lib/screens.mjs'

const area = 'screens'
const unused = (file) => { try { renameSync(file, `${file}.check`); renameSync(`${file}.check`, file); return true } catch { return false } }
const letGo = (world) => {
  const saved = path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite')
  return until(() => !existsSync(path.join(world.root, 'lockfile')) && [saved, `${saved}.owner.sqlite`].every(unused), 'the ended app to let go of its files', 40_000)
}

const windowState = (world) => world.electron.evaluate(({ app, BrowserWindow, Menu }) => {
  const window = BrowserWindow.getAllWindows()[0]
  const items = (menu) => menu?.items.map((item) => ({ label: item.label, role: item.role, keys: item.accelerator, type: item.type, visible: item.visible, enabled: item.enabled, items: items(item.submenu) }))
  const { contextIsolation, nodeIntegration, sandbox, webSecurity, webviewTag, allowRunningInsecureContent, experimentalFeatures } = window.webContents.getLastWebPreferences()
  return {
    windows: BrowserWindow.getAllWindows().length, content: window.getContentSize(), smallest: window.getMinimumSize(), visible: window.isVisible(), minimised: window.isMinimized(),
    address: window.webContents.getURL(), title: window.getTitle(), spelling: window.webContents.session.isSpellCheckerEnabled(), packaged: app.isPackaged,
    safety: { contextIsolation, nodeIntegration, sandbox, webSecurity, webviewTag, allowRunningInsecureContent, experimentalFeatures }, menu: items(Menu.getApplicationMenu()),
  }
})

const pageState = (page) => page.evaluate(() => ({
  node: [typeof require, typeof process, typeof module], title: document.title, language: document.documentElement.lang, theme: document.documentElement.dataset.theme, still: document.documentElement.dataset.reducedMotion,
  bridges: Object.fromEntries(Object.keys(window).filter((name) => /^eido/.test(name)).sort().map((name) => [name, typeof window[name] === 'object' ? Object.keys(window[name]).sort() : typeof window[name]])),
}))

const tryAll = (page) => page.evaluate(async () => {
  const seen = {}
  const attempt = async (name, act) => { try { seen[name] = await act() } catch (error) { seen[name] = `${error.name}: ${error.message}` } }
  for (const address of ['https://a.test/x', 'http://b.test/', 'file:///C:/x', 'javascript:1', 'https://user:pw@a.test/', 'mailto:a@b.test', 'eido://app/', 'about:blank']) await attempt(`open ${address}`, () => String(window.open(address)))
  for (const name of ['notifications', 'geolocation', 'clipboard-read', 'clipboard-write', 'camera', 'microphone', 'midi', 'persistent-storage']) await attempt(`permission ${name}`, async () => (await navigator.permissions.query({ name })).state)
  await attempt('ask notifications', () => Notification.requestPermission())
  await attempt('ask microphone', () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'granted'))
  await attempt('ask location', () => new Promise((done) => navigator.geolocation.getCurrentPosition(() => done('granted'), (error) => done(`refused ${error.code}`))))
  const answer = async (address, options) => { const reply = await fetch(address, options); return { status: reply.status, headers: Object.fromEntries(reply.headers) } }
  for (const address of ['/', '/index.html', '/nope.js', '/..%2f..%2fpackage.json', '/%00', '/assets/', '/?a=1', 'eido://evil/', 'file:///C:/Windows/win.ini', 'http://127.0.0.1:9/', 'https://example.com/', 'https://openrouter.ai/api/v1/key', 'https://openrouter.ai.evil.test/api/v1/models']) await attempt(`get ${address}`, () => answer(address))
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) await attempt(`${method} /`, () => answer('/', { method }))
  await attempt('models by POST', () => answer('https://openrouter.ai/api/v1/models', { method: 'POST' }))
  await attempt('inline script', () => { const script = document.createElement('script'); script.textContent = 'window.__ranInline = true'; document.head.append(script); return String(window.__ranInline) })
  await attempt('eval', () => String(globalThis.eval('1 + 1')))
  await attempt('outside script', () => new Promise((done) => { const script = document.createElement('script'); script.src = 'https://a.test/x.js'; script.onload = () => done('ran'); script.onerror = () => done('refused'); document.head.append(script) }))
  await attempt('outside picture', () => new Promise((done) => { const image = new Image(); image.onload = () => done('shown'); image.onerror = () => done('refused'); image.src = 'https://a.test/x.png' }))
  await attempt('webview', () => { const view = document.createElement('webview'); view.src = 'https://a.test/'; document.body.append(view); const found = { loads: typeof view.loadURL, width: view.offsetWidth }; view.remove(); return found })
  return seen
})

export default [{
  id: 'screens-quit-keeps-words', area,
  async run(world, record) {
    let { page, snap, hit } = await begin(world, record)
    const words = (name) => page.getByRole('textbox', { name: 'Note body' }).filter({ hasText: name })
    await hit('Add note')
    await writeIn(page, page.getByRole('textbox', { name: 'Note body' }), 'Kept when the window closes')
    const byWindow = await world.closeNow('window', 120_000)
    record('close-window', { code: byWindow.code, failures: byWindow.failures, cards: savedRows(world, 'card', 'block').map(({ saved }) => saved) })
    page = await reopen(world)
    ;({ snap } = toolsFor(world, record))
    await snap('after-window-close')
    await writeIn(page, words('Kept'), ' and when the app quits')
    const byQuit = await world.closeNow('quit', 120_000)
    record('quit', { code: byQuit.code, failures: byQuit.failures, cards: savedRows(world, 'card', 'block').map(({ saved }) => saved) })
    page = await reopen(world)
    ;({ snap } = toolsFor(world, record))
    await writeIn(page, words('app quits'), ' and after a crash')
    await words('after a crash').waitFor()
    await world.settle()
    await world.kill()
    await letGo(world)
    record('killed', savedRows(world, 'card', 'block').map(({ saved }) => saved))
    page = await reopen(world)
    ;({ snap } = toolsFor(world, record))
    await snap('after-kill')
    record('recovery-shown', await page.getByText('Your Ideas need repair.').count())
    await writeIn(page, words('after a crash'), ' and behind a busy page')
    await page.evaluate(() => { setTimeout(() => { const end = performance.now() + 3_000; while (performance.now() < end); }, 0) })
    const whileBusy = await world.closeNow('window', 120_000)
    record('closed-while-busy', { code: whileBusy.code, failures: whileBusy.failures, cards: savedRows(world, 'card', 'block').map(({ saved }) => saved) })
    page = await reopen(world)
    await world.settle()
    const child = world.electron.process()
    await world.electron.evaluate(({ BrowserWindow }) => { setImmediate(() => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer()) })
    record('page-crash-ends-the-app', await until(() => child.exitCode !== null, 'the app to end', 45_000).then(() => true, () => false))
    await world.closeNow('window').catch(() => undefined)
    record('page-crash-code', child.exitCode)
    await letGo(world)
    record('page-crash-cards', savedRows(world, 'card', 'block').map(({ saved }) => saved))
    page = await reopen(world)
    ;({ snap } = toolsFor(world, record))
    await snap('after-page-crash')
    await finish(world, record)
  },
}, {
  id: 'screens-second-launch', area,
  async run(world, record) {
    const { page, snap } = await begin(world, record, { board: boardFile('one', 'Only board', { cards: [note('a', 0, 0, 'Stay as you are.', { title: 'Steady' })] }) })
    const root = `--eido-profile-proof-root=${world.root}`
    const mode = '--eido-profile-synthetic-proof'
    const outcome = ({ code, stderr }) => ({ code, says: stderr.split(/\r?\n/).filter((line) => /EIDO_|^Error:|^Eido/.test(line)) })
    await world.settle()
    await world.electron.evaluate(({ BrowserWindow }) => new Promise((done) => { const window = BrowserWindow.getAllWindows()[0]; window.once('minimize', done); window.minimize() }))
    record('minimised', (await windowState(world)).minimised)
    record('second', outcome(await world.start([root, mode])))
    record('restored', (await windowState(world)).minimised)
    record('second-with-link', outcome(await world.start([root, mode, 'eido://app/?card=anything'])))
    record('second-with-secret', outcome(await world.start([root, mode, 'eido://app/?token=x'])))
    await page.setViewportSize({ width: 1280, height: 800 })
    await snap('unchanged')
    await world.advance()
    await world.close()
    for (const folder of [world.at('files', 'eido-profile-proof-x'), world.at('tmp', 'other')]) mkdirSync(folder)
    const refused = {
      'mode twice': [root, mode, mode], 'no mode': [root], 'root outside temp': [`--eido-profile-proof-root=${world.at('files', 'eido-profile-proof-x')}`, mode], 'wrong root name': [`--eido-profile-proof-root=${world.at('tmp', 'other')}`, mode],
      'root twice': [root, root, mode], secret: [root, mode, 'eido://app/?token=x'], 'other host': [root, mode, 'eido://evil/'], 'two links': [root, mode, 'eido://app/?idea=a', 'eido://app/?idea=b'],
      'secret option': [root, mode, '--access-token=x'], 'web address': [root, mode, 'https://a.com'], 'broken escape': [root, mode, 'eido://app/?idea=%zz'], bearer: [root, mode, 'eido://app/#bearer x'],
    }
    const before = JSON.stringify(world.dump())
    const launches = Object.entries(refused)
    while (launches.length) for (const [name, result] of await Promise.all(launches.splice(0, 4).map(async ([name, args]) => [name, outcome(await world.start(args))]))) record(`refused-${name.replaceAll(' ', '-')}`, result)
    record('refusals-left-the-profile-alone', before === JSON.stringify(world.dump()))
    await reopen(world, { args: ['eido://app/?idea=a&card=b'] })
    await toolsFor(world, record).snap('accepted-link')
    await finish(world, record)
  },
}, {
  id: 'screens-window-safety', area,
  async run(world, record) {
    const { page, snap } = await begin(world, record)
    await snap('empty')
    await world.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800))
    await until(async () => isDeepStrictEqual((await windowState(world)).content, [1280, 800]), 'the window to take its size')
    record('window', await windowState(world))
    record('page', await pageState(page))
    record('attempts', await tryAll(page))
    for (const address of ['https://a.test/leave', 'file:///C:/Windows/win.ini', 'eido://evil/', 'data:text/html,hi']) {
      await page.evaluate((to) => { location.href = to }, address)
      await page.evaluate(() => new Promise((done) => setTimeout(done, 150)))
      record(`stayed-${address.split(':')[0]}-${address.length}`, page.url())
    }
    record('still-here', await world.screen())
    await finish(world, record)
    await openApp(world, { width: 900, height: 600 })
    record('second-start', await windowState(world))
    await world.close()
  },
}, {
  id: 'screens-widths', area,
  async run(world, record) {
    const board = boardFile('widths', 'A board with a fairly long name to squeeze', { cards: [note('a', 0, 0, 'First words', { title: 'First' }), note('b', 340, 0, 'Second words', { title: 'Second' })] })
    const { page, snap, step, press } = await begin(world, record, { board, dark: true })
    for (const width of [1280, 961, 960, 801, 800, 721, 720, 681, 680, 601, 600, 560, 520, 420, 360]) {
      await page.setViewportSize({ width, height: 800 })
      await snap(`wide-${width}`, { dark: [960, 720, 360].includes(width) })
      const more = button(page.locator('header'), 'More actions')
      if (![800, 720, 600, 360].includes(width) || !await more.count()) continue
      await step(`wide-${width}-more`, () => more.click())
      await press('Escape')
    }
    await page.setViewportSize({ width: 360, height: 360 })
    await snap('small')
    await step('small-settings', () => button(page.locator('header'), 'Settings').click(), { dark: true })
    await press('Escape')
    await page.setViewportSize({ width: 900, height: 360 })
    await snap('low')
    await step('low-boards', () => press('Control+k'))
    await press('Escape')
    record('cards', await card(page, /^Note/).count())
    await finish(world, record)
  },
}, {
  id: 'screens-save-blocked', area,
  async run(world, record) {
    let { page, snap, press } = await begin(world, record, { dark: true, board: boardFile('kept', 'Kept board', { cards: [note('a', 0, 0, 'Saved words', { title: 'First' })] }) })
    await world.settle()
    const place = path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite')
    const brief = new DatabaseSync(place, { timeout: 5_000 })
    const body = () => card(page, /^Note: /).first().getByRole('textbox', { name: 'Note body' })
    const said = () => savedRows(world, 'block').some(({ saved }) => saved.text === 'Saved words between short locks')
    try {
      await writeIn(page, body(), ' between short locks')
      await press('Escape', 'Escape')
      for (let turn = 0; turn < 60 && !said(); turn++) {
        brief.exec('BEGIN IMMEDIATE')
        await new Promise((done) => setTimeout(done, 250))
        brief.exec('ROLLBACK')
        await new Promise((done) => setTimeout(done, 150))
      }
    } finally { brief.close() }
    record('saved-between-short-locks', said())
    await snap('short-locks')
    const lock = new DatabaseSync(place)
    lock.exec('BEGIN IMMEDIATE')
    try {
      await writeIn(page, body(), ' and while blocked')
      await press('Escape', 'Escape')
      await page.getByRole('heading', { name: "Eido couldn't open your Ideas." }).waitFor({ timeout: 30_000 })
      await snap('blocked', { dark: true })
    } finally { lock.exec('ROLLBACK'); lock.close() }
    await page.waitForTimeout(1_500)
    record('returns-by-itself', await page.locator('header').count())
    record('closed', (await world.closeNow('window', 120_000)).code)
    page = await reopen(world)
    ;({ snap, press } = toolsFor(world, record))
    await snap('opened-again')
    record('cards', savedRows(world, 'card', 'block').map(({ saved }) => saved.title ?? saved.text ?? saved.kind))
    await finish(world, record)
  },
}]
