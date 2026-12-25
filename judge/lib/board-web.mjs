import { createServer } from 'node:http'

const PLACE = '93.184.216.34'

export async function website(world, pages, hosts = ['example.com']) {
  const asked = []
  let gate = Promise.resolve()
  let release = () => undefined
  const server = createServer(async (request, response) => {
    asked.push(`${request.method} ${request.headers.host}${request.url}`)
    await gate
    const answer = pages[request.url] ?? { status: 404, body: 'Missing' }
    response.writeHead(answer.status ?? 200, { 'content-type': 'text/html; charset=utf-8', ...answer.headers })
    response.end(answer.body ?? '')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  for (const host of hosts) world.nameHost(host, { resolve4: [PLACE] })
  world.routeHost(`${PLACE}:80`, server.address().port)
  return {
    asked: () => [...asked].sort(),
    hold() { gate = new Promise((done) => { release = done }) },
    release: () => release(),
    close: () => { server.closeAllConnections(); return new Promise((done) => server.close(done)) },
  }
}

export const webPage = (title, description, more = '') => ({ body: `<html><head><title>${title}</title><meta name="description" content="${description}"><meta property="og:site_name" content="Judge site">${more}</head><body><p>${title}</p></body></html>` })

export async function drawn(page, type, { width = 64, height = 48, clear = false } = {}) {
  const url = await page.evaluate(([kind, wide, high, open]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: wide, height: high })
    const draw = canvas.getContext('2d')
    if (!open) { draw.fillStyle = '#dfeaf2'; draw.fillRect(0, 0, wide, high) }
    draw.fillStyle = '#c0392b'
    draw.fillRect(wide / 4, high / 4, wide / 2, high / 2)
    return canvas.toDataURL(kind)
  }, [type, width, height, clear])
  return Buffer.from(url.split(',')[1], 'base64')
}

export async function noisy(page, type, { width = 1400, height = 1000, clear = false } = {}) {
  const url = await page.evaluate(([kind, wide, high, open]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: wide, height: high })
    const draw = canvas.getContext('2d')
    const field = draw.createImageData(wide, high)
    let seed = 7
    for (let at = 0; at < field.data.length; at++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      field.data[at] = at % 4 === 3 ? (open && (at >> 2) % wide < wide / 10 ? 0 : 255) : seed >>> 24
    }
    draw.putImageData(field, 0, 0)
    return canvas.toDataURL(kind, 0.98)
  }, [type, width, height, clear])
  return Buffer.from(url.split(',')[1], 'base64')
}

export const GIF = Buffer.from('R0lGODlhAgACAIAAAP8AAAAA/yH5BAAAAAAALAAAAAACAAIAAAIDRAIFADs=', 'base64')
export const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')

export async function drop(page, target, files) {
  const data = await page.evaluateHandle((items) => {
    const transfer = new DataTransfer()
    for (const { type, name, base64 } of items) transfer.items.add(new File([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))], name, { type }))
    return transfer
  }, files)
  const used = await target.evaluate((element, dataTransfer) => {
    const { left, top, width, height } = element.getBoundingClientRect()
    const place = { bubbles: true, cancelable: true, clientX: left + width / 2, clientY: top + height / 2, dataTransfer }
    return ['dragenter', 'dragover', 'drop'].map((type) => !element.dispatchEvent(new DragEvent(type, place)))
  }, data)
  await data.dispose()
  return used
}
