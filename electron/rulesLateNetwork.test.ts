import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
type Source = { name: string; text: string }

async function sources(directory: string, wanted: RegExp): Promise<Source[]> {
  const names = (await readdir(path.join(root, directory), { recursive: true }))
    .map((name) => name.replaceAll('\\', '/'))
    .filter((name) => wanted.test(name) && !/\.(?:test|d)\.ts$/.test(name))
  expect(names.length).toBeGreaterThan(0)
  return Promise.all(names.map(async (name) => ({
    name,
    text: await readFile(path.join(root, directory, name), 'utf8'),
  })))
}

const using = (files: readonly Source[], ...patterns: RegExp[]) => files
  .filter(({ text }) => patterns.some((pattern) => pattern.test(text)))
  .map(({ name }) => name)
  .sort()
const textOf = (files: readonly Source[], name: string) => files.find((file) => file.name === name)!.text

const SENDS_REQUESTS = [
  /(?<!typeof )(?<![\w./'"-])fetch\b(?!\s*:)/,
  /\bfetchImpl\s*\(/,
  /\[\s*['"`]fetch['"`]\s*\]/,
  /\b(?:globalThis|window|session|net)\.(?:fetch|request)\b/,
  /\bnet\b[^{}]*\}\s*(?:from\s*|=\s*(?:require|await import)\s*\(\s*)['"]electron['"]/,
  /\b(?:XMLHttpRequest|WebSocket|EventSource)\b/,
  /['"](?:node:)?(?:https?|http2|net|tls|dgram)['"]/,
  /['"](?:undici|axios|got|node-fetch|ws)['"]/,
]
const ACCEPTS_CONNECTIONS = /\bcreate(?:Secure)?Server\s*\(|\.listen\s*\(|(?:Streamable|SSE)\w*Transport/
const NATIVE_UPDATER = /\bautoUpdater\b/
const POINTS_NATIVE_UPDATER = /\bsetFeedURL\s*\(/

const senders = (files: readonly Source[]) => using(files, ...SENDS_REQUESTS)
const networkLines = (text: string) => text.split(/\r?\n/)
  .filter((line) => [...SENDS_REQUESTS, /\bfetchImpl\b/].some((pattern) => pattern.test(line)))
  .map((line) => line.trim())
const ALLOWED_SENDERS = [
  'boardToolsServer.ts',
  'cliSetupProcess.ts',
  'installedUpdater.ts',
  'linkPreviewService.ts',
  'squirrelUpdateFeed.ts',
  'updateEndpoints.ts',
]

describe('what the desktop process may do on the network', () => {
  it('sends requests only for link previews, AI tools the person installs and the updater', async () => {
    expect(senders(await sources('electron', /\.ts$/))).toEqual(ALLOWED_SENDERS)
  })

  it.each([
    ['a direct request', "await fetch('https://example.com')"],
    ['fetch handed to other code', 'const send = options.fetchImpl ?? fetch'],
    ['fetch as an argument', 'createClient(fetch)'],
    ['a socket', "import net from 'node:net'"],
    ['a request package', "import axios from 'axios'"],
    ['fetch by its name in quotes', "await globalThis['fetch']('https://example.com')"],
    ['the older browser request', 'const request = new XMLHttpRequest()'],
    ['the Electron network module', "import { app, net } from 'electron'"],
    ['the Electron network module under another name', "import {\n  app,\n  net as wire,\n} from 'electron'"],
  ])('finds %s in any other file', async (_name, text) => {
    const files = [...await sources('electron', /\.ts$/), { name: 'usageReport.ts', text }]
    expect(senders(files)).toEqual([...ALLOWED_SENDERS, 'usageReport.ts'])
  })

  it('lets the updater ask only the signed Eido feed', async () => {
    const files = await sources('electron', /\.ts$/)
    const updater = textOf(files, 'installedUpdater.ts')
    const endpoints = textOf(files, 'updateEndpoints.ts')

    expect(networkLines(updater)).toEqual([
      'fetchImpl?: typeof fetch',
      'const fetchImpl = options.fetchImpl ?? fetch',
      'const fetchAsset = createUpdateFeedFetcher({ fetchImpl })',
      'fetchImpl,',
    ])
    expect(updater).toMatch(/const fetchFile = createUpdateFeedFetcher\(\{\s+fetchImpl,/)
    expect(networkLines(endpoints)).toEqual([
      'readonly fetchImpl: typeof fetch',
      'const response = await options.fetchImpl(url, {',
    ])
    expect(endpoints).toMatch(/if \(!isAllowedUpdateFeedRequestUrl\(url\)\) return refused\s+const response = await options\.fetchImpl\(url,/)
    expect(endpoints).toMatch(/export const UPDATE_FEED_HOSTNAME = 'updates\.eido\.so'\r?$/m)
  })

  it('opens a port only on this computer, to hand a checked update to macOS and a Board to its own agent', async () => {
    const files = await sources('electron', /\.ts$/)
    const sockets = using(await sources('native', /\.[ch]$/), /\bAF_INET6?\b|\bPF_INET6?\b|\bgetaddrinfo\b|\bWSAStartup\b/)

    expect(using(files, ACCEPTS_CONNECTIONS)).toEqual(['boardToolsServer.ts', 'squirrelUpdateFeed.ts'])
    expect(textOf(files, 'boardToolsServer.ts').match(/\.listen\s*\([^)]*\)/g)).toEqual([".listen(0, '127.0.0.1', ()"])
    expect(networkLines(textOf(files, 'boardToolsServer.ts'))).toEqual([
      "import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'",
      "import type { AddressInfo } from 'node:net'",
      "export const BOARD_TOOLS_SERVER_TYPE = 'http'",
    ])
    expect(textOf(files, 'squirrelUpdateFeed.ts').match(/\.listen\s*\([^)]*\)/g)).toEqual([".listen(0, '127.0.0.1', resolve)"])
    expect(networkLines(textOf(files, 'squirrelUpdateFeed.ts'))).toEqual([
      "import { createServer, type Server } from 'node:http'",
      "import type { AddressInfo } from 'node:net'",
    ])
    expect(sockets).toEqual([])
  })

  it('points the macOS updater only at that port', async () => {
    const files = await sources('electron', /\.ts$/)

    expect(using(files, NATIVE_UPDATER)).toEqual(['main.ts'])
    expect(textOf(files, 'main.ts').match(/\bautoUpdater\b,?/g)).toEqual(['autoUpdater,', 'autoUpdater,'])
    expect(using(files, POINTS_NATIVE_UPDATER)).toEqual(['macosUpdateInstall.ts'])
    expect(textOf(files, 'macosUpdateInstall.ts')).toMatch(
      /const feed = yield\* serveUpdateToSquirrel\(staged\.file\)\s+yield\* pointSquirrelAt\(nativeUpdater, feed\)/,
    )
  })

  it('ships no tracking, account, payment or self-update package', async () => {
    const { dependencies } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }

    expect(Object.keys(dependencies).filter((name) =>
      /analytics|telemetry|posthog|sentry|@segment\/|mixpanel|amplitude|datadog|clerk|auth0|stripe|paddle|updater/i.test(name),
    )).toEqual([])
  })
})
