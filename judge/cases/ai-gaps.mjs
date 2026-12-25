import { createHash } from 'node:crypto'
import { solidPng } from '../lib/screens.mjs'
import { drawn, noisy } from '../lib/board-web.mjs'
import { closedState, endState, fitView, importBoard, note, openBoard, readRows, until } from '../lib/board.mjs'
import { rawSite } from '../lib/ai-gaps.mjs'

const area = 'ai-runs'
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 16)
const meta = (name, value) => `<meta property="${name}" content="${value}">`
const page = (head, body = '', headers = {}) => ({ headers, body: `<!doctype html><html><head>${head}</head><body>${body}</body></html>` })
const pictured = (name) => page(`<title>${name}</title>${meta('og:image', `/${name}.bin`)}<link rel="icon" href="/none.png">`)
const iconed = (name) => page(`<title>${name}</title><link rel="icon" href="/${name}.bin">`)
const typed = (type, body, headers = {}) => ({ headers: { 'content-type': type, ...headers }, body })
const LARGE = '<p>words of the page</p>'.repeat(60_000)

const ico = (width, height, { type = 1, count = 1, size = 40, reserved = 0 } = {}) => {
  const bytes = Buffer.alloc(size)
  bytes.writeUInt16LE(reserved, 0)
  bytes.writeUInt16LE(type, 2)
  bytes.writeUInt16LE(count, 4)
  bytes[6] = width
  bytes[7] = height
  return bytes
}
const segment = (marker, body, size = body.length + 2) => Buffer.concat([Buffer.from([0xff, marker, size >> 8, size & 255]), body])
const frame = (width, height) => Buffer.from([8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1])
const jpeg = (...parts) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts])
const withChunk = (bytes, type) => Buffer.concat([bytes.subarray(0, 33), Buffer.from([0, 0, 0, 0]), Buffer.from(type), Buffer.from([0, 0, 0, 0]), bytes.subarray(33)])

const previews = (world, names) => Object.fromEntries([...readRows(world)].filter(([key, { payload }]) => key.startsWith('card ') && names.includes(payload.title)).map(([, { payload }]) => {
  return [payload.title, payload.linkPreview ?? {}]
}).sort(([left], [right]) => (left < right ? -1 : 1)))

async function boardOfLinks(world, window, name, links) {
  const names = links.map(([title]) => title)
  await importBoard(world, window, name, { cards: links.map(([title, url], index) => note(`${name.toLowerCase()}-${index}`, title, `See ${url}`, (index % 6) * 280, Math.floor(index / 6) * 300, { size: { width: 260, height: 280 }, linkPreview: { url, status: 'loading' } })) })
  await fitView(window)
  await until(() => Object.values(previews(world, names)).every(({ status }) => status !== 'loading'), 'previews to finish', 40_000)
  await world.settle()
  const shown = await window.locator('.link-preview-card').evaluateAll((cards) => cards.map((card) => [card.innerText.split('\n').filter(Boolean).join(' | '), card.href ?? '', ...[...card.querySelectorAll('img')].map((image) => [image.className, image.naturalWidth, image.naturalHeight, image.src])]))
  return { saved: previews(world, names), shown: shown.map(([words, link, ...images]) => [words, link, ...images.map(([name, width, height, source]) => [name, width, height, source.slice(0, source.indexOf(',')), hash(source)])]).sort(([, left], [, right]) => (left < right ? -1 : 1)) }
}

export default [{
  id: 'ai-page-previews', area,
  async run(world, record) {
    const head = (name) => `<title>${name} plain</title>${meta('og:title', `${name} title`)}${meta('og:description', `${name} words`)}${meta('og:image', '/small.png')}`
    const pages = {
      '/small.png': typed('image/png', solidPng(120, 63, [30, 60, 200])),
      '/big-with-length': page(head('Big with length'), LARGE),
      '/just-over': { body: `<html><head>${head('Just over')}</head><body>`.padEnd(1_000_001, 'x') },
      '/exactly': { body: `<html><head>${head('Exactly')}</head><body>`.padEnd(1_000_000, 'x') },
      '/big-in-chunks': (_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.write(`<html><head>${head('Big in chunks')}</head><body>`); response.end(LARGE) },
      '/cut-in-a-letter': { body: Buffer.concat([Buffer.from(`<html><head>${head('Größe 東京')}</head><body>`), Buffer.from('é'.repeat(600_000))]) },
      '/small-with-length': page(head('Small')),
      '/broken-off': (_request, response) => { response.writeHead(200, { 'content-type': 'text/html', 'content-length': 5000 }); response.write(`<html><head>${head('Broken off')}</head>`, () => response.destroy()) },
      '/no-type': (_request, response) => { response.writeHead(200); response.end(`<title>No type</title>`) },
      '/xhtml': typed('application/xhtml+xml', '<html><head><title>X page</title></head></html>'),
      '/pdf': typed('application/pdf', '%PDF-1.4'),
      '/capital-type': typed('TEXT/HTML;Charset=UTF-8', '<title>Capital type</title>'),
      '/empty': page(''),
      '/only-a-name': page(meta('og:site_name', 'Only a name')),
      '/refused': { status: 403, body: '<title>Never read</title>' },
      '/moved-without-a-place': { status: 302, body: '<title>Never read</title>' },
      '/moved-to-nonsense': { status: 302, headers: { location: 'http://' } },
      '/odd-letters': page('<title>A&#0;B&#99999999999999999999;C&#55;D&hellip;E&nbsp;F&copy;G</title>'),
      '/letter-that-is-not-one': page('<title>A&#x110000;B</title>'),
      '/large-by-its-length': page(`<title>Large by its length</title>${meta('og:image', '/huge.png')}`), '/huge.png': typed('image/png', Buffer.concat([solidPng(600, 315, [9, 90, 90]), Buffer.alloc(512_001)])),
    }
    const site = await rawSite(world, pages)
    try {
      const window = await openBoard(world)
      record('pages', await boardOfLinks(world, window, 'Pages', Object.keys(pages).filter((name) => !name.endsWith('.png')).map((name) => [name.slice(1), `http://example.com${name}`])))
      record('asked', site.asked())
      await world.close()
      record('closed', endState(world))
    } finally { await site.close() }
  },
}, {
  id: 'ai-page-pictures', area,
  async run(world, record) {
    const pages = {}
    const site = await rawSite(world, pages)
    try {
      const window = await openBoard(world)
      const [photo, large, icon] = [await drawn(window, 'image/jpeg', { width: 320, height: 200 }), await noisy(window, 'image/jpeg', { width: 700, height: 500 }), solidPng(32, 32, [250, 200, 20])]
      const pictures = {
        photo: typed('image/jpeg', photo), 'large-photo': typed('image/jpeg', large),
        'photo-with-notes': typed('image/jpeg', Buffer.concat([photo.subarray(0, 2), Buffer.from([0xff, 0xff]), segment(0xe1, Buffer.alloc(40)).subarray(1), Buffer.from([0xff, 0x01]), photo.subarray(2)])),
        'photo-too-wide': typed('image/jpeg', jpeg(segment(0xc0, frame(2401, 20)))), 'photo-progressive': typed('image/jpeg', jpeg(segment(0xc4, Buffer.alloc(3)), segment(0xc2, frame(80, 60)))),
        'photo-without-size': typed('image/jpeg', jpeg(segment(0xc0, frame(0, 20)))), 'photo-cut': typed('image/jpeg', jpeg(segment(0xe0, Buffer.alloc(4), 400))), 'photo-short-frame': typed('image/jpeg', jpeg(segment(0xc0, Buffer.alloc(3)))),
        'photo-ends': typed('image/jpeg', jpeg(Buffer.from([0xff, 0xd9, 0, 0, 0]))), 'photo-only-notes': typed('image/jpeg', jpeg(segment(0xe0, Buffer.alloc(4)))), 'not-a-photo': typed('image/jpeg', 'words, not a picture'),
        'moving-picture': typed('image/png', withChunk(solidPng(40, 40, [1, 90, 1]), 'acTL')), 'cut-picture': typed('image/png', solidPng(40, 40, [1, 90, 1]).subarray(0, 50)), 'other-kind': typed('image/webp', 'RIFF0000WEBP'),
        'no-kind': (_request, response) => { response.writeHead(200); response.end(solidPng(40, 40, [1, 90, 1])) },
      }
      const icons = {
        'icon-small': typed('image/x-icon', ico(16, 16)), 'icon-full-size': typed('image/vnd.microsoft.icon', ico(0, 0)), 'icon-cursor': typed('image/x-icon', ico(16, 16, { type: 2 })), 'icon-none-inside': typed('image/x-icon', ico(16, 16, { count: 0 })),
        'icon-too-short': typed('image/x-icon', ico(16, 16, { size: 21 })), 'icon-marked': typed('image/x-icon', ico(16, 16, { reserved: 1 })), 'icon-photo': typed('image/jpeg', photo),
      }
      for (const [name, answer] of Object.entries(pictures)) Object.assign(pages, { [`/${name}`]: pictured(name), [`/${name}.bin`]: answer })
      for (const [name, answer] of Object.entries(icons)) Object.assign(pages, { [`/${name}`]: iconed(name), [`/${name}.bin`]: answer })
      Object.assign(pages, { '/standard-icon': page('<title>Standard icon</title>'), '/favicon.ico': typed('image/png', icon) })
      const links = (names) => names.map((name) => [name, `http://example.com/${name}`])
      record('pictures', await boardOfLinks(world, window, 'Pictures', links(Object.keys(pictures))))
      record('icons', await boardOfLinks(world, window, 'Icons', links([...Object.keys(icons), 'standard-icon'])))
      record('asked', site.asked())
      await world.close()
      record('closed', endState(world))
    } finally { await site.close() }
  },
}, {
  id: 'ai-page-addresses', area,
  async run(world, record) {
    const site = await rawSite(world, { '/': page('<title>Reached</title>') }, ['one.example.com', 'both.example.com'])
    world.nameHost('both.example.com', { resolve4: ['93.184.216.34'], resolve6: ['2606:2800:21f:cb07::1'] })
    world.nameHost('newer.example.com', { resolve6: ['2606:2800:21f:cb07::1'] })
    world.nameHost('broken.example.com', { resolve4: ['93.184.216.999'] })
    world.nameHost('nobody.example.com', { resolve4: [] })
    try {
      const window = await openBoard(world)
      const places = ['one.example.com', 'both.example.com', 'newer.example.com', 'broken.example.com', 'nobody.example.com', 'unknown.example.com', '192.0.0.9', '192.88.99.1', '198.18.0.1', '198.19.0.1', '198.51.100.4', '203.0.113.9', '255.255.255.255', '192.1.0.1', '198.51.101.4', '203.0.114.9', '100.128.0.1', '172.32.0.1',
        '[2606:4700::1111]', '[2001:db8::1]', '[2001::1]', '[2002::1]', '[64:ff9b::808:808]', '[fe80::1]', '[ff02::1]', '[::]', '[::ffff:8.8.8.8]']
      record('places', await boardOfLinks(world, window, 'Places', places.slice(0, 18).map((place) => [place, `http://${place}/`])))
      record('newer-places', await boardOfLinks(world, window, 'Newer', places.slice(18).map((place) => [place, `http://${place}/`])))
      record('asked', site.asked())
      record('looked-up', [...new Set(world.nodeNetwork().map((entry) => JSON.stringify(entry)))].sort())
      await world.close()
      record('closed', closedState(world).rows)
    } finally { await site.close() }
  },
}]
