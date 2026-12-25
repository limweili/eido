import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import https from 'node:https'
import { until } from './world.mjs'

const HOSTS = ['openrouter.ai', 'api.linkup.so']
export const OPENROUTER_KEY = 'sk-or-v1-judge-fake'
export const LINKUP_KEY = 'judge-fake-linkup'

function der(tag, ...parts) {
  const body = Buffer.concat(parts)
  const size = body.length
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 255]
  return Buffer.concat([Buffer.from([tag, ...length]), body])
}

function selfSigned() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const algorithm = der(0x30, der(0x06, Buffer.from('2a8648ce3d040302', 'hex')))
  const name = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from('eido judge')))))
  const validity = der(0x30, der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('490101000000Z')))
  const names = der(0x30, der(0x06, Buffer.from('551d11', 'hex')), der(0x04, der(0x30, ...HOSTS.map((host) => der(0x82, Buffer.from(host))))))
  const body = der(0x30, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, Buffer.from([1])), algorithm, name, validity, name,
    publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, der(0x30, names)))
  const certificate = der(0x30, body, algorithm, der(0x03, Buffer.from([0]), sign('sha256', body, privateKey)))
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64')}\n-----END CERTIFICATE-----\n`,
  }
}

const frame = (value) => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`
const delta = (content) => frame({ choices: [{ delta: { content } }] })
const USAGE = frame({ choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 2 } })
const DONE = frame('[DONE]')

export const hold = (gate) => ({ hold: gate })
export const cut = { cut: true }
export const say = (...parts) => ({ stream: [...parts.map((part) => (typeof part === 'string' ? delta(part) : part)), USAGE, DONE] })
export const raw = (...parts) => ({ stream: parts })
export const callTools = (...calls) => ({
  stream: [frame({ choices: [{ delta: { tool_calls: calls.map((call, index) => ({ index, id: call.id ?? `call_${index}_${call.name}`, type: 'function', function: { name: call.name, arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args) } })) } }] }), USAGE, DONE],
})
export const fail = (status, body = '', headers = {}) => ({ status, body, headers })
export const json = (value, status = 200, headers = {}) => ({ status, body: JSON.stringify(value), headers: { 'content-type': 'application/json', ...headers } })
export const deltaFrame = delta
export const eventFrame = frame

export async function startProvider() {
  const requests = []
  const scripts = []
  const gates = new Map()
  const gate = (name) => {
    if (!gates.has(name)) {
      const entry = { reached: false, open: false }
      entry.wait = new Promise((done) => { entry.release = () => { entry.open = true; done() } })
      gates.set(name, entry)
    }
    return gates.get(name)
  }
  const server = https.createServer(selfSigned(), async (request, response) => {
    const chunks = []
    try { for await (const chunk of request) chunks.push(chunk) } catch { return }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, http-referer, x-title', 'access-control-allow-methods': 'GET, POST' })
      return void response.end()
    }
    const bytes = Buffer.concat(chunks)
    const entry = { method: request.method, url: `https://${request.headers.host}${request.url}`, headers: headersOf(request.headers) }
    if (bytes.length) {
      entry.body = parse(bytes.toString('utf8'))
      entry.bytes = createHash('sha256').update(bytes).digest('hex')
    }
    entry.closedEarly = false
    requests.push(entry)
    response.on('close', () => { if (!response.writableFinished && !entry.cut) entry.closedEarly = true })
    const index = scripts.findIndex(({ match }) => match(entry))
    if (index === -1) { entry.unscripted = true; entry.cut = true; return void request.socket.destroy() }
    const { script, repeat } = scripts[index]
    if (!repeat) scripts.splice(index, 1)
    await play(typeof script === 'function' ? script(entry) : script, entry, request, response)
  })
  async function play(script, entry, request, response) {
    response.on('error', () => undefined)
    const pass = async (name) => { const at = gate(name); at.request = entry; at.reached = true; await at.wait }
    if (script.before) await pass(script.before)
    if (script.reset) { entry.cut = true; return void request.socket.destroy() }
    response.writeHead(script.status ?? 200, { 'access-control-allow-origin': '*', 'content-type': script.stream ? 'text/event-stream' : 'text/plain', ...script.headers })
    for (const part of script.stream ?? [script.body ?? '']) {
      if (response.destroyed) return
      if (part.hold) { await pass(part.hold); continue }
      if (part.cut) { entry.cut = true; await new Promise((done) => setTimeout(done, 60)); return void request.socket.destroy() }
      if (part.length) await new Promise((done) => response.write(part, () => done()))
    }
    if (!response.destroyed) response.end()
  }
  server.on('clientError', (_error, socket) => socket.destroy())
  server.on('connection', (socket) => socket.unref())
  server.keepAliveTimeout = 120_000
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  server.unref()
  const { port } = server.address()
  const chat = (match = () => true) => (entry) => entry.url.endsWith('/chat/completions') && match(entry.body, entry)
  return {
    requests,
    chats: () => requests.filter(({ url }) => url.endsWith('/chat/completions')),
    chat(...list) { for (const script of list) scripts.push({ match: chat(), script }) },
    chatFor(match, script, repeat = false) { scripts.unshift({ match: chat(match), script, repeat }) },
    chatAlways(script) { scripts.push({ match: chat(), script, repeat: true }) },
    linkup(where, ...list) { for (const script of list) scripts.push({ match: ({ method, url }) => `${method} ${url.replace('https://api.linkup.so/v1', '')}` === where, script }) },
    models(script, repeat = true) { scripts.unshift({ match: ({ url }) => /\/api\/v1\/models(\?|$)/.test(url), script, repeat }) },
    clear() { scripts.length = 0 },
    waiting: () => scripts.filter(({ repeat }) => !repeat).length,
    reached: (name) => until(() => gate(name).reached, `the reply to reach "${name}"`),
    release: (name) => gate(name).release(),
    async releaseAbandoned(name) {
      for (let attempt = 0; attempt < 250 && !gate(name).request?.closedEarly; attempt++) await new Promise((done) => setTimeout(done, 20))
      gate(name).release()
    },
    async count(size) { await until(() => this.chats().length >= size, `${size} AI requests, saw ${this.chats().length}`) },
    take() { return requests.splice(0) },
    args: [`--host-resolver-rules=${HOSTS.map((host) => `MAP ${host} 127.0.0.1:${port}`).join(', ')}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, '--ignore-certificate-errors'],
    async stop() {
      for (const entry of gates.values()) entry.release()
      server.closeAllConnections()
      await new Promise((done) => server.close(done))
    },
  }
}

export async function throughServer(page) {
  await page.route(/^https:\/\/(openrouter\.ai|api\.linkup\.so)\//, (route) => route.continue())
}

function headersOf(headers) {
  const kept = {}
  for (const [name, value] of Object.entries(headers).sort()) {
    if (/^(host|connection|user-agent|sec-|origin|accept|content-length|pragma|cache-control|priority)/.test(name)) continue
    kept[name] = value.replaceAll(OPENROUTER_KEY, '<openrouter key>').replaceAll(LINKUP_KEY, '<linkup key>')
  }
  return kept
}
function parse(text) { try { return JSON.parse(text) } catch { return text } }
