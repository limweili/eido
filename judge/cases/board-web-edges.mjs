import { createHash } from 'node:crypto'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { solidPng } from '../lib/screens.mjs'
import { webPage, website } from '../lib/board-web.mjs'
import {
  STAMP, appendToBody, cardAt, clearSelection, closedState, endState, fitView, idOf, importBoard, note, openBoard, outside, paste, pick, readRows, shot, spots, text, tracker,
  tray, undo, until, zoomOut,
} from '../lib/board.mjs'

const area = 'board'
const png = (width, height, colour, extra = 0) => ({ headers: { 'content-type': 'image/png' }, body: Buffer.concat([solidPng(width, height, colour), Buffer.alloc(extra, 7)]) })
const gone = (location, status = 302) => ({ status, headers: { location } })
const html = (head, body = '') => ({ body: `<!doctype html><html><head>${head}</head><body>${body}</body></html>` })
const meta = (name, value) => `<meta property="${name}" content="${value}">`
const last = (page) => page.locator('.react-flow__node').last()
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 16)
const loading = (world) => [...readRows(world)].filter(([key, row]) => key.startsWith('card ') && JSON.stringify(row).includes('"status":"loading"')).length
const settled = (world, wait = 30_000) => until(() => loading(world) === 0, 'previews to finish', wait)
const RACED = ['beside.html preview.jpg', 'above.html preview.jpg']
const withoutRacedPictures = (value) => JSON.parse(JSON.stringify(value, (key, part) => (RACED.includes(part?.name) && part.sha256 ? { ...part, sha256: 'see board-local-page-pictures', size: 0 } : part)))
const media = async (scope) => (await scope.locator('img').evaluateAll((all) => all.map((one) => [one.className, one.naturalWidth, one.naturalHeight, one.src]))).map(([name, width, height, src]) => [name, width, height, hash(src)])

const DETAILS = {
  '/tags': html(`<title>Plain title</title>${meta('og:title', 'Open title')}${meta('twitter:title', 'Bird title')}${meta('description', 'Plain words')}${meta('og:description', 'Open words')}${meta('twitter:description', 'Bird words')}${meta('og:site_name', 'Tag site')}`),
  '/bird': html(`<title>Plain title</title><meta name="twitter:title" content="Bird title"><meta name="twitter:description" content="Bird words"><meta name="twitter:image" content="/wide.png">`),
  '/entities': html('<title>Tom &amp; Jerry&#39;s &#x201C;best&#x201D; &lt;b&gt; &unknown;\n   caf&eacute;</title><meta content=\'Single "quoted" words\' name=description>'),
  '/no-title': html('', '<p>Nothing said</p>'),
  '/long': html(`<title>${'Long title '.repeat(60)}</title><meta name="description" content="${'Long words '.repeat(200)}">`),
  '/late': html(`<title>Early title</title><!--${'x'.repeat(1_000_100)}--><meta name="description" content="Too far down">`),
  '/hop1': gone('/hop2'), '/hop2': gone('/hop3', 301), '/hop3': gone('/hop4', 307), '/hop4': gone('/landed', 308), '/hop0': gone('/hop1'),
  '/landed': html('<title>Landed</title>'),
  '/to-ten': gone('http://10.0.0.5/secret'), '/to-link-local': gone('http://169.254.169.254/latest'), '/to-port': gone('http://example.com:8080/landed'), '/to-file': gone('file:///C:/secret.html'),
  '/large-picture': html(`<title>Large picture</title>${meta('og:image', '/large.png')}`), '/large.png': png(600, 315, [9, 90, 90], 512_001),
  '/near-picture': html(`<title>Near picture</title>${meta('og:image', '/near.png')}`), '/near.png': png(600, 315, [90, 9, 90], 400_000),
  '/wide-picture': html(`<title>Wide picture</title>${meta('og:image', '/wide.png')}`), '/wide.png': png(2401, 20, [90, 90, 9]),
  '/secure-picture': html(`<title>Two pictures</title>${meta('og:image', '/near.png')}${meta('og:image:secure_url', '/small.png')}`), '/small.png': png(120, 63, [30, 60, 200]),
  '/private-picture': html(`<title>Private picture</title>${meta('og:image', 'http://127.0.0.1/shot.png')}`),
  '/icons': html('<title>Icons</title><link rel="icon" sizes="64x64" href="/icon-64.png"><link rel="shortcut icon" sizes="16x16" href="/icon-16.png"><link rel="apple-touch-icon" href="/icon-any.png">'),
  '/icon-64.png': png(64, 64, [1, 1, 200]), '/icon-16.png': png(16, 16, [200, 1, 1]), '/icon-any.png': png(180, 180, [1, 200, 1]),
  '/icon-broken': html('<title>Broken icon</title><link rel="icon" href="/none.png">'),
  '/icon-large': html('<title>Large icon</title><link rel="icon" href="/huge-icon.png">'), '/huge-icon.png': png(48, 48, [120, 1, 120], 96_001),
  '/favicon.ico': png(32, 32, [250, 200, 20]),
}

export default [{
  id: 'board-web-details', area,
  async run(world, record) {
    const pages = { ...DETAILS }
    const site = await website(world, pages, ['example.com', 'www.example.org', 'mixed.example.net', 'inner.example.net', 'six.example.net'])
    world.nameHost('mixed.example.net', { resolve4: ['93.184.216.34', '10.0.0.8'] })
    world.nameHost('inner.example.net', { resolve4: ['192.168.4.4'] })
    world.nameHost('six.example.net', { resolve4: ['93.184.216.34'], resolve6: ['fd00::12'] })
    try {
      const page = await openBoard(world)
      const save = tracker(world, record)
      await importBoard(world, page, 'Web', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
      await save()
      await zoomOut(page, 2)
      const nextSpot = spots(page, { columns: 4, wide: 250, high: 60, top: 100 })
      const put = async (name, value) => {
        await nextSpot()
        await paste(world, text(value))
        await world.settle()
        await settled(world)
        await page.waitForTimeout(300)
        await save(name)
        record(`${name}-card`, [await last(page).ariaSnapshot(), await media(last(page))])
      }
      for (const name of ['tags', 'bird', 'entities', 'no-title', 'long', 'late', 'hop1', 'hop0', 'to-ten', 'to-link-local', 'to-port', 'to-file', 'large-picture', 'near-picture', 'wide-picture', 'secure-picture', 'private-picture', 'icons', 'icon-broken', 'icon-large']) await put(name, `http://example.com/${name}`)
      await put('www-name', 'http://www.example.org/landed')
      for (const host of ['mixed', 'inner', 'six']) await put(`${host}-address`, `http://${host}.example.net/landed`)
      for (const place of ['10.0.0.1', '172.16.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '[::1]', '[fd00::1]', '[::ffff:127.0.0.1]']) await put(`at-${place}`, `http://${place}/landed`)
      record('asked', site.asked())
      record('refused', [...new Set(world.nodeNetwork().map((entry) => JSON.stringify(entry)))].sort())
      await clearSelection(page)
      await fitView(page)
      record('screen', await shot(world))
      await world.close()
      record('closed', closedState(world))
      for (const name of Object.keys(pages)) delete pages[name]
      await openBoard(world)
      await fitView(world.page)
      await world.page.waitForTimeout(1500)
      await save('website-down')
      record('website-down-text', await world.page.locator('.link-preview-card').allInnerTexts())
      const first = world.page.getByRole('group').filter({ hasText: 'Open title' }).first()
      await first.getByRole('button', { name: 'Refresh preview' }).first().press('Enter')
      await world.page.waitForTimeout(1500)
      await save('refresh-while-down')
      record('refresh-while-down-card', await first.ariaSnapshot())
      await world.close()
      record('closed-again', closedState(world))
    } finally { await site.close() }
  },
}, {
  id: 'board-web-limits', area,
  async run(world, record) {
    const names = Array.from({ length: 26 }, (_, index) => `p${String(index + 1).padStart(2, '0')}`)
    const site = await website(world, { ...Object.fromEntries(names.map((name) => [`/${name}`, webPage(`Page ${name}`, `About ${name}`)])), '/stall': webPage('Stalled', 'Never seen') })
    try {
      const page = await openBoard(world)
      const save = tracker(world, record)
      site.hold()
      await importBoard(world, page, 'Many links', { cards: names.map((name, index) => note(`n${name}`, `Note ${name}`, `See http://example.com/${name}`, (index % 7) * 270, Math.floor(index / 7) * 260, { size: { width: 250, height: 240 }, linkPreview: { url: `http://example.com/${name}`, status: 'loading' } })).concat(note('quiet', 'Quiet', 'Nothing yet', 1620, 780, { size: { width: 250, height: 240 } })) })
      await fitView(page)
      await until(() => site.asked().length >= 8, 'eight pages to be asked for')
      await page.waitForTimeout(1200)
      record('asked-at-once', site.asked().length)
      site.release()
      await settled(world)
      await save('answered')
      record('states', save.of('card').map((saved) => [saved.title, JSON.stringify(saved).match(/"status":"(\w+)"/)?.[1] ?? 'none']).sort())
      record('screen', await shot(world))
      site.hold()
      await appendToBody(page, 'Quiet', ' http://example.com/stall ')
      await clearSelection(page)
      const asked = performance.now()
      await until(() => site.asked().some((line) => line.endsWith('/stall')), 'the slow page to be asked for')
      await until(() => loading(world) > 0, 'the slow page to be saved as loading')
      await settled(world, 15_000)
      record('gave-up-after-seconds', Math.round((performance.now() - asked) / 4000) * 4)
      await save('stalled')
      record('stalled-card', await cardAt(page, 'Quiet').ariaSnapshot())
      site.release()
      await world.close()
      record('closed', closedState(world))
    } finally { await site.close() }
  },
}, {
  id: 'board-removed-links', area,
  async run(world, record) {
    const names = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
    const site = await website(world, Object.fromEntries(names.map((name) => [`/${name}`, webPage(`Page ${name}`, `About ${name}`)])))
    try {
      const page = await openBoard(world)
      const save = tracker(world, record)
      await importBoard(world, page, 'Removed', { cards: [note('n1', 'Alpha', 'Plain words', 0, 0, { size: { width: 520, height: 420 } })] })
      await save()
      const previews = cardAt(page, 'Alpha').getByRole('region', { name: 'Attached previews' })
      const shown = () => previews.locator('.link-preview-card').evaluateAll((all) => all.map((one) => one.href))
      const ideaId = [...readRows(world)].find(([key, { payload }]) => key.startsWith('idea ') && payload.name === 'Removed')[1].payload.id
      const cardId = idOf(save, 'Alpha')
      let turn = 0
      const write = async (name) => {
        site.hold()
        const { ok } = await outside(world, `link-${++turn}`, [['card.update-content', { ideaId, cardId, body: `Read http://example.com/${name} today` }]])
        if (!ok) throw new Error('The link was not written')
        await cardAt(page, 'Alpha').getByRole('link', { name: `http://example.com/${name}` }).first().waitFor()
        await world.settle()
        site.release()
        await settled(world)
      }
      for (const name of names) {
        await write(name)
        await until(async () => (await shown()).length === 1, `the preview of ${name}`)
        await previews.getByRole('button', { name: 'Remove preview' }).first().press('Enter')
        await save(`${name}-removed`)
      }
      for (const name of ['two', 'five', 'nine', 'one']) {
        await write(name)
        await save(`${name}-again`)
        record(`${name}-again-shown`, await shown())
      }
      await world.close()
      record('closed', closedState(world))
    } finally { await site.close() }
  },
}, {
  id: 'board-local-page-pictures', area,
  async run(world, record) {
    const page = await openBoard(world)
    await importBoard(world, page, 'Pages', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
    mkdirSync(world.at('files', 'site', 'in'), { recursive: true })
    const keep = (words, ...place) => { const at = world.at('files', 'site', ...place); writeFileSync(at, words); utimesSync(at, new Date(STAMP), new Date(STAMP)); return at }
    keep(solidPng(300, 200, [20, 140, 60]), 'in', 'beside.png')
    keep(solidPng(300, 200, [200, 30, 30]), 'above.png')
    const body = (title, more) => `<!doctype html><title>${title}</title><body style="margin:0;background:#eef">${more}</body>`
    await zoomOut(page)
    const nextSpot = spots(page)
    const picture = (name) => {
      const rows = [...readRows(world)]
      const shown = rows.map(([key, { payload }]) => (key.startsWith('card ') ? payload.localHtmlPreview : undefined)).find((preview) => preview?.name === name)
      const kept = rows.find(([key, { payload }]) => key.startsWith('logical-asset ') && payload.id === shown?.assetId)?.[1].payload
      return kept && { sha256: kept.sha256, size: kept.size, width: kept.width, height: kept.height }
    }
    const put = async (name, more) => {
      await nextSpot()
      await paste(world, text(keep(body(name, more), 'in', `${name}.html`)))
      await until(() => picture(`${name}.html`), 'the page picture', 30_000)
      await settled(world)
      await world.settle()
    }
    await put('plain', '')
    const plain = picture('plain.html')
    record('plain', plain)
    for (const [name, more] of [['beside', '<img decoding="sync" src="beside.png">'], ['above', '<img decoding="sync" src="../above.png">']]) {
      await put(name, more)
      for (let turn = 0; turn < 12 && picture(`${name}.html`)?.sha256 === plain.sha256; turn++) {
        await cardAt(page, `${name}.html`).getByRole('button', { name: 'Refresh preview' }).press('Enter')
        await page.waitForTimeout(1500)
        await settled(world)
        await world.settle()
      }
      record(name, picture(`${name}.html`))
    }
    await world.close()
  },
}, {
  id: 'board-local-page-edges', area,
  async run(world, keepResult) {
    const record = (name, value) => keepResult(name, withoutRacedPictures(value))
    let page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Pages', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
    await save()
    mkdirSync(world.at('files', 'site', 'in'), { recursive: true })
    const keep = (words, ...place) => { const at = world.at('files', 'site', ...place); writeFileSync(at, words); utimesSync(at, new Date(STAMP), new Date(STAMP)); return at }
    keep(solidPng(300, 200, [20, 140, 60]), 'in', 'beside.png')
    keep(solidPng(300, 200, [200, 30, 30]), 'above.png')
    const body = (title, more) => `<!doctype html><title>${title}</title><body style="margin:0;background:#eef">${more}</body>`
    await zoomOut(page)
    const nextSpot = spots(page)
    const put = async (name, value) => {
      await nextSpot()
      await paste(world, text(value))
      await settled(world)
      await page.waitForTimeout(300)
      await save(name)
      record(`${name}-card`, await last(page).ariaSnapshot())
    }
    await put('beside', keep(body('Beside', '<img decoding="sync" src="beside.png">'), 'in', 'beside.html'))
    await put('above', keep(body('Above', '<img decoding="sync" src="../above.png">'), 'in', 'above.html'))
    await put('long-title', keep(body('Very long title '.repeat(40), '<h1>Long</h1>'), 'in', 'long.html'))
    await put('tall', keep(body('Tall', '<div style="height:20000px;background:linear-gradient(red,blue)">Tall</div>'), 'in', 'tall.html'))
    await put('empty', keep('', 'in', 'empty.html'))
    const coded = pathToFileURL(keep(body('Coded', '<h1>Coded</h1>'), 'in', 'two words & 100%.html')).href
    record('coded-address', coded.split('/').at(-1))
    await put('coded', coded)
    await put('coded-space', pathToFileURL(keep(body('Spaced', '<h1>Spaced</h1>'), 'in', 'two words.html')).href)
    await fitView(page)
    record('screen', await shot(world))
    await put('two-lines', `${world.at('files', 'site', 'in', 'beside.html')}\n${world.at('files', 'site', 'in', 'tall.html')}`)
    await undo(page)
    await save('two-lines-undone')
    const beside = cardAt(page, 'beside.html')
    await clearSelection(page)
    await pick(page, 'beside.html')
    await tray(page, 'Duplicate').click()
    await save('copied')
    await clearSelection(page)
    const refresh = beside.getByRole('button', { name: 'Refresh preview' })
    await refresh.press('Enter')
    await refresh.press('Enter')
    await page.waitForTimeout(1500)
    await settled(world)
    await save('refreshed-twice')
    await beside.getByRole('button', { name: 'Remove preview' }).press('Enter')
    await save('one-removed')
    record('one-removed-screen', await shot(world))
    await undo(page)
    await save('one-back')
    await world.close()
    record('closed', endState(world))
    world.shortenTimer(8000, 1)
    page = await openBoard(world)
    await fitView(page)
    const again = cardAt(page, 'tall.html').getByRole('button', { name: 'Refresh preview' })
    await again.press('Enter')
    await page.waitForTimeout(1500)
    await settled(world)
    await save('too-slow')
    record('too-slow-card', await cardAt(page, 'tall.html').ariaSnapshot())
    await world.close()
    record('closed-again', endState(world))
  },
}]
