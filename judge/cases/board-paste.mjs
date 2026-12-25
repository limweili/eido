import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { picture, solidPng } from '../lib/screens.mjs'
import { GIF, PDF, drawn, drop, webPage, website } from '../lib/board-web.mjs'
import {
  STAMP, appendToBody, boards, card, cardAt, clearSelection, closedState, editBody, emptySpot, endState, file, fitView, history, importBoard, note,
  openBoard, paste, pick, picked, readRows, shot, spots, text, tracker, undo, until, wholePage, zoomOut,
} from '../lib/board.mjs'

const area = 'board'
const last = (page) => page.locator('.react-flow__node').last()
const settled = (world) => until(() => !JSON.stringify([...readRows(world)].filter(([key]) => key.startsWith('card '))).includes('"status":"loading"'), 'previews to finish', 30_000)
const quiet = (site) => {
  let last = -1
  let since = performance.now()
  return until(() => {
    const now = site.asked().length
    if (now !== last) { last = now; since = performance.now() }
    return performance.now() - since > 1200
  }, 'the website to be left alone')
}

export default [{
  id: 'board-paste-text', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Pasting', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 0, 400)] })
    await save()
    await emptySpot(page, 300, 300)
    await paste(world, text('One plain line'))
    await save('one-line')
    record('one-line-picked', await picked(page))
    await emptySpot(page, 900, 300)
    await paste(world, text('# Heading\n\n- first\n- second\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nconst one = 1\n```\n\nEnd with **bold** & <b>tags</b>\r\nand a windows line'))
    await save('markdown')
    await clearSelection(page)
    record('markdown-screen', await shot(world))
    await emptySpot(page, 900, 300)
    await paste(world, text('   \n\t '))
    await save('only-spaces')
    await paste(world, text('Read https://judge.invalid/page before Friday'))
    await save('prose-with-link')
    await page.mouse.move(640, 20)
    await paste(world, text('Pointer on the top bar'))
    await save('pointer-outside')
    await paste(world, { type: 'text/html', value: '<p>Rich <b>text</b></p>' }, text('Rich text'))
    await save('rich')
    await paste(world, { type: 'text/html', value: '<p>Only rich</p>' })
    await save('only-html')
    await fitView(page)
    await appendToBody(page, 'Alpha')
    await paste(world, text(' and pasted\n\n- into editor'))
    await save('into-editor')
    await clearSelection(page)
    await pick(page, 'Beta')
    await cardAt(page, 'Beta').getByRole('button', { name: 'Note title' }).click()
    await cardAt(page, 'Beta').getByRole('textbox', { name: 'Note title' }).waitFor()
    await paste(world, text(' two\nlines'))
    await page.keyboard.press('Enter')
    await save('into-title')
    record('screen', await shot(world))
    let step = 0
    while ((await history(page)).undo) { await undo(page); await save(`undo-${++step}`) }
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-paste-files', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Files', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 0, 700)] })
    await save()
    await emptySpot(page, 1000, 420)
    const put = async (name, ...entries) => {
      await paste(world, ...entries)
      await save(name)
      record(`${name}-said`, await page.getByRole('status').or(page.getByRole('alert')).allInnerTexts())
    }
    await put('png-clear', file('image/png', 'clear.png', await drawn(page, 'image/png', { clear: true })))
    await put('png-solid', file('image/png', 'solid.png', await drawn(page, 'image/png')))
    await put('jpeg', file('image/jpeg', 'photo.jpg', await drawn(page, 'image/jpeg')))
    await put('webp', file('image/webp', 'photo.webp', await drawn(page, 'image/webp')))
    await put('gif', file('image/gif', 'tiny.gif', GIF))
    await put('large', file('image/png', 'large.png', await drawn(page, 'image/png', { width: 3000, height: 1500 })))
    await put('large-clear', file('image/png', 'large-clear.png', await drawn(page, 'image/png', { width: 1600, height: 2400, clear: true })))
    await put('broken', file('image/png', 'broken.png', Buffer.from('not a picture')))
    await put('pdf', file('application/pdf', 'paper.pdf', PDF))
    await put('several', file('image/png', 'one.png', solidPng(20, 20, [1, 90, 1])), file('image/png', 'two.png', solidPng(20, 30, [90, 1, 1])), file('application/pdf', 'three.pdf', PDF))
    await put('unsupported', file('application/zip', 'things.zip', Buffer.from('PK')))
    await put('svg', file('image/svg+xml', 'shape.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>')))
    await put('text-and-picture', text('Words beside a picture'), file('image/png', 'both.png', solidPng(24, 24, [5, 5, 200])))
    await clearSelection(page)
    await fitView(page)
    record('screen', await shot(world))
    await cardAt(page, 'Alpha').getByRole('textbox', { name: 'Note body' }).focus()
    await put('on-note', file('image/png', 'on-note.png', solidPng(30, 20, [200, 120, 1])))
    await editBody(page, 'Alpha')
    await put('in-editor', file('image/png', 'in-editor.png', solidPng(30, 20, [120, 1, 200])), file('application/pdf', 'in-editor.pdf', PDF))
    await clearSelection(page)
    record('on-note-screen', await shot(world))
    for (let index = 1; index <= 3; index++) { await undo(page); await save(`undo-${index}`) }
    record('history', await history(page))
    await world.close()
    record('closed', closedState(world))
    await openBoard(world)
    await fitView(world.page)
    record('reopened-screen', await shot(world))
    await world.close()
    record('closed-again', closedState(world))
  },
}, {
  id: 'board-pictures', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Pictures', {
      cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, {
        size: { width: 320, height: 360 },
        assets: [picture('a1', 'red.png', [220, 60, 50]), picture('a2', 'green.png', [40, 160, 70], 200, 320), picture('a3', 'blue.png', [40, 90, 210]), { id: 'a4', kind: 'file', name: 'paper.pdf', mimeType: 'application/pdf', dataUrl: `data:application/pdf;base64,${PDF.toString('base64')}`, size: PDF.length, createdAt: STAMP }],
      }), note('n2', 'Beta', 'Beta body', 420, 0)],
    })
    await save()
    const alpha = cardAt(page, 'Alpha')
    record('card', await alpha.ariaSnapshot())
    await alpha.getByRole('button', { name: 'green.png', exact: true }).click()
    const viewer = page.getByRole('dialog', { name: 'Images' })
    await viewer.waitFor()
    record('viewer', await viewer.ariaSnapshot())
    record('viewer-screen', await shot(world))
    for (const [index, name] of ['Next', 'Next', 'Previous'].entries()) {
      await viewer.getByRole('button', { name, exact: true }).click()
      record(`viewer-${index}-${name.toLowerCase()}`, await viewer.getByRole('figure').ariaSnapshot())
    }
    await save('only-looked')
    await viewer.getByRole('button', { name: 'Remove', exact: true }).click()
    record('remove-asked', await wholePage(page))
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
    if (await cancel.count()) {
      await cancel.click()
      await save('remove-cancelled')
      await viewer.getByRole('button', { name: 'Remove', exact: true }).click()
      await viewer.getByRole('button', { name: 'Confirm remove', exact: true }).click()
    }
    await save('removed-in-viewer')
    await page.keyboard.press('Escape')
    await clearSelection(page)
    await alpha.getByRole('region', { name: 'Attached images' }).getByRole('button', { name: 'Remove asset' }).first().press('Enter')
    await save('removed-on-card')
    await alpha.getByText('paper.pdf').click()
    await save('pdf-clicked')
    await alpha.getByRole('button', { name: 'Remove asset' }).first().press('Enter')
    await save('pdf-removed')
    await clearSelection(page)
    record('removed-screen', await shot(world))
    record('history', await history(page))
    let step = 0
    while ((await history(page)).undo) { await undo(page); await save(`undo-${++step}`) }
    await world.close()
    record('closed', closedState(world))
    await openBoard(world)
    await fitView(world.page)
    record('reopened-screen', await shot(world))
    await world.close()
    record('closed-again', closedState(world))
  },
}, {
  id: 'board-drop-files', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Drops', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), card('askAi', 'a1', 'Asker', 420, 0, { size: { width: 380, height: 320 } })] })
    await save()
    const png = (name) => file('image/png', name, solidPng(24, 16, [200, 60, 1]))
    const where = page.url()
    record('canvas', await drop(page, page.locator('.react-flow__pane'), [png('canvas.png'), file('application/pdf', 'canvas.pdf', PDF)]))
    await save('on-canvas')
    record('note', await drop(page, cardAt(page, 'Alpha').getByRole('textbox', { name: 'Note body' }), [png('note.png')]))
    await save('on-note')
    record('stayed', page.url() === where)
    const composer = page.locator('.ask-composer')
    const said = async (name) => record(name, await composer.ariaSnapshot())
    record('composer', await drop(page, composer, [png('ask.png'), file('application/pdf', 'ask.pdf', PDF)]))
    await save('on-composer')
    await said('composer-with-files')
    record('composer-screen', await shot(world))
    await drop(page, composer, [file('application/zip', 'things.zip', Buffer.from('PK'))])
    await save('wrong-type')
    await said('composer-wrong-type')
    await drop(page, composer, [file('application/pdf', 'huge.pdf', Buffer.concat([PDF, Buffer.alloc(9_000_000, 32)]))])
    await save('too-large')
    await said('composer-too-large')
    await drop(page, composer, Array.from({ length: 12 }, (_, index) => png(`many-${index}.png`)))
    await save('too-many')
    await said('composer-too-many')
    record('limits-screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
    await openBoard(world)
    await fitView(world.page)
    record('reopened-screen', await shot(world))
    await world.close()
  },
}, {
  id: 'board-paste-then-switch', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Second', { cards: [note('x1', 'Elsewhere', 'Other body', 0, 0)] })
    await importBoard(world, page, 'First', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
    await save()
    const large = file('image/png', 'slow.png', await drawn(page, 'image/png', { width: 9000, height: 7000 }))
    await world.setClipboard(large)
    await boards(page)
    const open = page.getByRole('button', { name: 'Open "Second"', exact: true })
    await open.waitFor()
    await page.evaluate(() => { document.activeElement.blur() })
    await open.evaluate((element) => window.addEventListener('paste', () => setTimeout(() => element.click()), { once: true, capture: true }))
    await page.keyboard.press('Control+v')
    await page.locator('header .idea-pill', { hasText: 'Second' }).waitFor()
    await page.waitForTimeout(3000)
    await save('switched')
    record('cards', await page.locator('.react-flow__node').count())
    record('screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-paste-links', area,
  async run(world, record) {
    const site = await website(world, {
      '/ready': webPage('Ready page', 'A page that loads'),
      '/moved': { status: 302, headers: { location: '/ready' } },
      '/loop': { status: 302, headers: { location: '/loop' } },
      '/inside': { status: 302, headers: { location: 'http://127.0.0.1/secret' } },
      '/plain': { headers: { 'content-type': 'text/plain' }, body: 'words' },
      '/picture': webPage('Page with picture', 'Has a picture', '<meta property="og:image" content="/shot.png"><link rel="icon" href="/icon.png">'),
      '/shot.png': { headers: { 'content-type': 'image/png' }, body: solidPng(600, 315, [20, 120, 160]) },
      '/icon.png': { headers: { 'content-type': 'image/png' }, body: solidPng(32, 32, [160, 20, 60]) },
    })
    try {
      const page = await openBoard(world)
      const save = tracker(world, record)
      await importBoard(world, page, 'Links', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
      await save()
      const put = async (name, value) => {
        await emptySpot(page, 1000, 420)
        site.hold()
        await paste(world, text(value))
        await world.settle()
        site.release()
        await settled(world)
        await page.waitForTimeout(300)
        await save(name)
        record(`${name}-card`, await last(page).ariaSnapshot())
      }
      await put('ready', 'http://example.com/ready')
      record('ready-screen', await shot(world))
      await put('moved', 'http://example.com/moved')
      await put('loop', 'http://example.com/loop')
      await put('to-private', 'http://example.com/inside')
      await put('not-html', 'http://example.com/plain')
      await put('picture', 'http://example.com/picture')
      record('picture-screen', await shot(world))
      await put('missing', 'http://example.com/none')
      await put('secure', 'https://example.com/ready')
      await put('no-scheme', 'example.com')
      await put('file-name', 'readme.md')
      await put('with-login', 'http://user:secret@example.com/ready')
      await put('too-long', `http://example.com/${'a'.repeat(2100)}`)
      await put('loopback', 'http://127.0.0.1/')
      await put('private', 'http://192.168.0.1/')
      await put('other-port', 'http://example.com:8080/ready')
      await put('unknown-host', 'http://judge.invalid/')
      await put('two-links', 'http://example.com/ready http://example.com/moved')
      await put('spaces-around', '  http://example.com/ready\n')
      await quiet(site)
      record('asked', site.asked())
      record('refused', [...new Set(world.nodeNetwork().map((entry) => JSON.stringify(entry)))].sort())
      await undo(page)
      await save('undo')
      await world.close()
      record('closed', closedState(world))
      await openBoard(world)
      await quiet(site)
      record('asked-after-restart', site.asked().filter((line) => !line.endsWith('/favicon.ico')))
      await fitView(world.page)
      record('reopened-screen', await shot(world))
      await world.close()
      record('closed-again', closedState(world))
    } finally { await site.close() }
  },
}, {
  id: 'board-type-links', area,
  async run(world, record) {
    const site = await website(world, Object.fromEntries(['one', 'two', 'three', 'four', 'five', 'six'].map((name) => [`/${name}`, webPage(`Page ${name}`, `About ${name}`)])))
    try {
      const page = await openBoard(world)
      const save = tracker(world, record)
      await importBoard(world, page, 'Typed', { cards: [note('n1', 'Alpha', 'Start', 0, 0, { size: { width: 360, height: 560 } }), note('n2', 'Beta', 'Beta body', 500, 0, { size: { width: 360, height: 560 } })] })
      await save()
      site.hold()
      const link = (name) => `http://example.com/${name}`
      const settle = async (name) => {
        await page.waitForTimeout(800)
        await world.settle()
        site.release()
        await quiet(site)
        await world.settle()
        site.hold()
        await save(name)
        record(`${name}-card`, await cardAt(page, 'Alpha').ariaSnapshot())
      }
      await appendToBody(page, 'Alpha', ` ${link('one')} `)
      await settle('one')
      await appendToBody(page, 'Alpha', ` ${link('two')} ${link('three')} ${link('one')} ${link('four')} ${link('five')} `)
      await settle('five')
      await clearSelection(page)
      record('five-screen', await shot(world))
      const previews = cardAt(page, 'Alpha').getByRole('region', { name: 'Attached previews' })
      await previews.getByRole('button', { name: 'Remove preview' }).first().press('Enter')
      await settle('removed')
      await clearSelection(page)
      await appendToBody(page, 'Alpha', ' more words ')
      await settle('edited-again')
      await clearSelection(page)
      record('history', await history(page))
      if ((await history(page)).undo) { await undo(page); await settle('undo') }
      await appendToBody(page, 'Beta', ' http://example.com/gone and http://example.com/six ')
      await settle('failed')
      record('failed-beta-card', await cardAt(page, 'Beta').ariaSnapshot())
      await clearSelection(page)
      const retry = cardAt(page, 'Beta').getByRole('button', { name: 'Retry preview' })
      record('can-retry', await retry.count())
      if (await retry.count()) { await retry.first().press('Enter'); await settle('retried') }
      await quiet(site)
      record('asked', site.asked())
      await world.close()
      record('closed', closedState(world))
      const again = await openBoard(world)
      await save('reopened')
      await appendToBody(again, 'Alpha', ' after restart')
      await again.waitForTimeout(800)
      await save('edited-after-restart')
      site.release()
      await quiet(site)
      record('asked-after-restart', site.asked().filter((line) => !line.endsWith('/favicon.ico')))
      await fitView(world.page)
      record('reopened-screen', await shot(world))
      await world.close()
      record('closed-again', closedState(world))
    } finally { await site.close() }
  },
}, {
  id: 'board-local-pages', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Local', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
    await save()
    const folder = world.at('files', 'my pages')
    mkdirSync(folder, { recursive: true })
    const place = (name, title) => {
      const at = world.at('files', 'my pages', name)
      writeFileSync(at, `<!doctype html><title>${title}</title><body style="background:#cde"><h1>${title}</h1><img hidden src="http://judge.invalid/pixel.png"><script>document.title = 'Script ran'; document.body.textContent = 'Script ran'</script></body>`)
      utimesSync(at, new Date(STAMP), new Date(STAMP))
      return at
    }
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
    const first = place('first.html', 'First page')
    await put('plain-path', first)
    record('plain-path-screen', await shot(world))
    await put('quoted-path', `"${place('second page.htm', 'Second page')}"`)
    await put('file-address', pathToFileURL(place('third.html', 'Third page')).href)
    await put('missing-file', world.at('files', 'my pages', 'nowhere.html'))
    await put('network-path', '\\\\judge.invalid\\share\\page.html')
    await put('relative-path', 'my pages\\first.html')
    await put('not-html', 'C:\\\\missing\\\\notes.txt')
    await fitView(page)
    record('all-screen', await shot(world))
    writeFileSync(first, '<title>First page, new</title><body style="background:#fdc"><h1>Changed</h1></body>')
    utimesSync(first, new Date('2026-01-04T09:00:00.000Z'), new Date('2026-01-04T09:00:00.000Z'))
    const card = cardAt(page, 'first.html')
    await pick(page, 'first.html')
    const refresh = async () => {
      const button = card.getByRole('button', { name: 'Refresh preview' })
      await button.press('Enter')
      await page.waitForTimeout(500)
      await until(async () => await button.getAttribute('aria-busy') !== 'true', 'the refresh to finish')
      await settled(world)
    }
    await refresh()
    await card.getByText('First page, new').first().waitFor()
    await save('refreshed')
    record('refreshed-card', await card.ariaSnapshot())
    record('refreshed-screen', await shot(world))
    await card.getByRole('button', { name: /^Open local HTML file/ }).press('Enter')
    await page.waitForTimeout(500)
    record('opened', world.desktop().filter(({ call }) => !/Dialog/.test(call)))
    rmSync(first)
    await refresh()
    await save('refresh-missing')
    record('refresh-missing-card', await card.ariaSnapshot())
    await card.getByRole('button', { name: 'Remove preview' }).press('Enter')
    await save('removed')
    await undo(page)
    await save('removed-undo')
    record('refused', [...new Set(world.nodeNetwork().map((entry) => JSON.stringify(entry)))].sort())
    await world.close()
    record('closed', endState(world))
    record('local-sources', Object.entries(world.dump().databases).filter(([name]) => name.includes('local-html')))
    await openBoard(world)
    await fitView(world.page)
    record('reopened-screen', await shot(world))
    await world.close()
    record('closed-again', endState(world))
  },
}]
