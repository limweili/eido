import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startInstalledUpdater, type InstalledUpdater } from './installedUpdater'
import type { MacosUpdateProfile } from './macosUpdateInstall'
import {
  UPDATE_BRIDGE_CHANNEL,
  type UpdateAction,
  type UpdateSurface,
  type UpdateSurfaceMessage,
} from './updateBridgeContract'
import type { RendererBridgeEvent } from './security'
import { UPDATE_ATTEMPT_FILE_NAME, UPDATE_FRESHNESS_FILE_NAME } from './updateDeviceState'
import { UPDATE_FEED_TIMEOUT_MS } from './updateEndpoints'
import { UpdateInstallerNotStarted } from './updateInstall'

const ORIGIN = 'https://updates.eido.so/'
const INSTALLER = 'Eido-Setup-1.0.0.exe'
const ARCHIVE = 'Eido-1.0.0-arm64.zip'
const installerBytes = Buffer.alloc(300_000, 'installer')
const archiveBytes = Buffer.alloc(300_000, 'archive')
const signer = generateKeyPairSync('ed25519')
const stranger = generateKeyPairSync('ed25519')
const publicKeyHex = signer.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex')
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

type Reply = Uint8Array | 'hang' | 'cut'
let root: string
let server: Server
let replies: Map<string, Reply>
let requests: string[]
let updater: InstalledUpdater | undefined
let world: ReturnType<typeof createWorld>

function publish(changes: Record<string, unknown> = {}, key: KeyObject = signer.privateKey): void {
  const manifest = Buffer.from(JSON.stringify({
    schemaVersion: 2,
    version: '1.0.0',
    sourceSha: 'a'.repeat(40),
    publishedAt: '2026-01-02T00:00:00Z',
    downloadPageUrl: 'https://eido.so/download',
    platforms: {
      'win32-x64': { artifactName: INSTALLER, sha256: sha256(installerBytes) },
      'darwin-arm64': {
        artifactName: 'Eido-1.0.0-arm64.dmg',
        sha256: 'b'.repeat(64),
        updateArtifact: {
          artifactName: ARCHIVE,
          sha256: sha256(archiveBytes),
          sha512: createHash('sha512').update(archiveBytes).digest('base64'),
          bytes: archiveBytes.byteLength,
        },
      },
    },
    ...changes,
  }))
  replies.set('eido-update.json', manifest)
  replies.set('eido-update.json.sha256', Buffer.from(`${sha256(manifest)}  eido-update.json\n`))
  replies.set('eido-update.json.sig', Buffer.from(`${sign(null, manifest, key).toString('base64')}\n`))
}

function createWorld() {
  const events: string[] = []
  const surfaces: UpdateSurface[] = []
  const frame = { url: 'eido://app/' }
  const contents = {
    mainFrame: frame,
    isDestroyed: () => false,
    send(_channel: string, message: UpdateSurfaceMessage) { surfaces.push(message.surface) },
  }
  let route: ((event: RendererBridgeEvent, ...args: unknown[]) => unknown) | undefined
  const native = Object.assign(new EventEmitter(), {
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(() => { events.push('quit-and-install') }),
  })
  const board = { text: 'saved text', unsaved: 'text typed just now' }
  const drain = async () => {
    events.push('save-started')
    await new Promise((resolve) => setTimeout(resolve, 20))
    board.text = board.unsaved
    events.push('saved')
    return { state: 'flushed' as const, generation: 1, revision: 1 }
  }
  const checkpoint = { generation: 1, nativeGeneration: 1, revision: 1 }
  const macosProfile: MacosUpdateProfile = {
    host: () => ({
      pauseAgentAdmission: async () => () => { events.push('agents-resumed') },
      flushForUpdate: async () => ({ state: 'flushed', generation: 1, revision: 1 }),
      shutdownForMacosUpdate: drain,
    }),
    holdRendererChanges: async () => ({
      checkpoint,
      complete: async () => {},
      cancel: async () => {},
      sealForTerminalDrain: async () => checkpoint,
    }),
    stopAgentWork: async () => { events.push('agents-stopped') },
  }
  const state = { quitStarted: false }
  return {
    events,
    surfaces,
    native,
    board,
    state,
    frame,
    contents,
    last: () => surfaces.at(-1),
    ask: (action: UpdateAction, event: RendererBridgeEvent = { sender: contents, senderFrame: frame }) =>
      route?.(event, action) as UpdateSurfaceMessage,
    options: {
      ipc: {
        handle(channel: string, listener: typeof route) {
          expect(channel).toBe(UPDATE_BRIDGE_CHANNEL)
          route = listener
        },
        removeHandler() { route = undefined },
      },
      contents,
      processPlatform: 'win32',
      currentVersion: '0.3.0',
      userDataRoot: root,
      quitStarted: () => state.quitStarted,
      requestQuit: () => { events.push('ordinary-quit') },
      commitQuit: () => { events.push('quit-committed') },
      exitForInstaller() {
        events.push('exit')
        updater!.stop()
      },
      saveAndCloseProfile: vi.fn(drain),
      macosProfile,
      nativeUpdater: native,
      openDownloadPage: (url: string) => { events.push(`open ${url}`) },
      tellInstallFailed: vi.fn(() => false),
      tellNativeInstallUncertain: vi.fn(),
      restartAfterFailure: () => { events.push('restart') },
      fetchImpl: ((url: string, init: RequestInit) => {
        expect(url.startsWith(ORIGIN)).toBe(true)
        const { port } = server.address() as AddressInfo
        return fetch(url.replace(ORIGIN, `http://127.0.0.1:${port}/`), init)
      }) as typeof fetch,
      publicKeyHex,
      startInstaller: (file: string) => Effect.sync(() => {
        events.push(`installer ${sha256(readFileSync(file)) === sha256(installerBytes)}`)
      }),
      initialCheckDelayMs: 0,
    },
  }
}

const start = (changes: Partial<Parameters<typeof startInstalledUpdater>[0]> = {}) => {
  updater = startInstalledUpdater({ ...world.options, ...changes })
  return updater!
}
const FIRST_WAIT_LIMIT_MS = UPDATE_FEED_TIMEOUT_MS + 5_000
const WAIT_LIMIT_AFTER_A_HANG_MS = 1_000
let waitLimitMs = FIRST_WAIT_LIMIT_MS
const until = async (check: () => void) => {
  try {
    await vi.waitFor(check, { timeout: waitLimitMs, interval: 5 })
  } catch (error) {
    waitLimitMs = WAIT_LIMIT_AFTER_A_HANG_MS
    throw error
  }
}
const untilShown = (kind: UpdateSurface['kind']) => until(() => {
  expect(world.last(), JSON.stringify(world.last())).toMatchObject({ kind })
})
const logText = () => readFileSync(path.join(root, 'eido-update.log'), 'utf8')
const untilLogged = (text: string) => until(() => expect(logText()).toContain(text))
const stagedFolders = () => readdirSync(root).filter((name) => name.startsWith('pending-update'))
const writeState = (name: string, value: unknown) => writeFileSync(path.join(root, name), JSON.stringify(value))

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  root = mkdtempSync(path.join(os.tmpdir(), 'eido-updater-test-'))
  replies = new Map<string, Reply>([[INSTALLER, installerBytes], [ARCHIVE, archiveBytes]])
  requests = []
  server = createServer((request, response) => {
    const name = request.url!.slice(1)
    requests.push(name)
    const reply = replies.get(name)
    if (reply === undefined) return void response.writeHead(404).end()
    if (typeof reply !== 'string') {
      return void response.writeHead(200, { 'content-length': reply.byteLength }).end(reply)
    }
    response.writeHead(200, { 'content-length': installerBytes.byteLength })
    response.write(installerBytes.subarray(0, 1_000), () => {
      if (reply === 'cut') response.destroy()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  world = createWorld()
  publish()
})

afterEach(async () => {
  updater?.stop()
  updater = undefined
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

describe('checking the feed', () => {
  it('offers a newer signed version and downloads nothing before the person agrees', async () => {
    start()
    await untilShown('offer')
    expect(world.last()).toEqual({ kind: 'offer', version: '1.0.0' })
    expect(requests.sort()).toEqual(['eido-update.json', 'eido-update.json.sha256', 'eido-update.json.sig'])
  })

  it.each([
    ['the same version', {}, '1.0.0'],
    ['an older version', {}, '1.0.1'],
  ])('says nothing about %s', async (_case, changes, currentVersion) => {
    publish(changes)
    start({ currentVersion })
    await until(() => expect(existsSync(path.join(root, UPDATE_FRESHNESS_FILE_NAME))).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(world.surfaces).toEqual([])
    if (currentVersion === '1.0.1') expect(logText()).toContain('version-downgrade')
  })

  it('refuses a manifest signed with another key', async () => {
    publish({}, stranger.privateKey)
    start()
    await untilLogged('signature-mismatch')
    expect(world.surfaces).toEqual([])
  })

  it('refuses a genuine manifest that is older than one already accepted', async () => {
    writeState(UPDATE_FRESHNESS_FILE_NAME, { schemaVersion: 1, lastAcceptedPublishedAt: '2026-01-03T00:00:00Z' })
    start()
    await untilLogged('manifest-stale')
    expect(world.surfaces).toEqual([])
  })

  it('stays silent with no network', async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError('fetch failed') })
    start({ fetchImpl })
    await until(() => expect(fetchImpl).toHaveBeenCalledTimes(3))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(world.surfaces).toEqual([])
    expect(world.options.saveAndCloseProfile).not.toHaveBeenCalled()
  })

  it('waits three days after Remind me later', async () => {
    start()
    await untilShown('offer')
    world.ask('later')
    expect(world.last()).toEqual({ kind: 'none' })
    updater!.stop()
    world = createWorld()
    requests = []
    start()
    await until(() => expect(requests).toHaveLength(3))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(world.surfaces).toEqual([])
  })

  const laterFeed = { publishedAt: '2026-01-04T00:00:00Z' }
  it.each([
    ['goes back to the running version', { version: '0.3.0' }],
    ['goes back to an older version', { version: '0.2.0' }],
    ['blocks the offered version', { blockedVersions: ['1.0.0'] }],
  ])('takes the offer back when the feed %s', async (_case, changes) => {
    start({ recheckIntervalMs: 5 })
    await untilShown('offer')
    publish({ ...laterFeed, ...changes })
    await untilShown('none')
    world.ask('install')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(world.events).toEqual([])
    expect(requests).not.toContain(INSTALLER)
  })

  it('offers a version again when it returns to the feed', async () => {
    start({ recheckIntervalMs: 5 })
    await untilShown('offer')
    publish({ ...laterFeed, version: '0.3.0' })
    await untilShown('none')
    publish({ publishedAt: '2026-01-05T00:00:00Z' })
    await untilShown('offer')
  })

  it('takes the offer back when only a version that the person put off is left', async () => {
    writeState('eido-update-consent.json', { schemaVersion: 1, deferredVersion: '0.9.0', deferredAtMs: Date.now() })
    start({ recheckIntervalMs: 5 })
    await untilShown('offer')
    publish({ ...laterFeed, version: '0.9.0' })
    await untilShown('none')
  })

  it.each([
    ['is signed with another key', () => publish({ ...laterFeed, version: '0.3.0' }, stranger.privateKey)],
    ['cannot be reached', () => replies.clear()],
  ])('keeps the offer when the feed %s', async (_case, change) => {
    start({ recheckIntervalMs: 5 })
    await untilShown('offer')
    change()
    requests = []
    await until(() => expect(requests.length).toBeGreaterThan(9))
    expect(world.surfaces).toEqual([{ kind: 'offer', version: '1.0.0' }])
  })

  it('saves the Boards and halts a recalled version, and still lets the person quit', async () => {
    publish({ blockedVersions: ['0.3.0'] })
    let shownBeforeSave: UpdateSurface | undefined
    start({
      saveAndCloseProfile() {
        shownBeforeSave = world.last()
        return world.options.saveAndCloseProfile()
      },
    })
    await until(() => expect(world.last()).toMatchObject({ kind: 'halted', saved: true }))
    expect(shownBeforeSave).toEqual({ kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: 'saving' })
    expect(world.last()).toEqual({ kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: true })
    expect(world.board.text).toBe('text typed just now')
    expect(updater!.deferQuit()).toBe(false)
    world.ask('install')
    world.ask('download')
    expect(world.events).toEqual(['save-started', 'saved', 'open https://eido.so/download'])
  })

  it('answers only the trusted window', async () => {
    start()
    await untilShown('offer')
    expect(() => world.ask('install', { sender: world.contents, senderFrame: { url: 'https://example.com/' } }))
      .toThrow('denied')
    expect(() => world.ask('install', { sender: {}, senderFrame: world.frame })).toThrow('denied')
    expect(world.last()?.kind).toBe('offer')
  })
})

describe('installing on Windows', () => {
  const install = async (changes: Parameters<typeof start>[0] = {}) => {
    start(changes)
    await untilShown('offer')
    world.ask('install')
  }

  it('saves the text typed just now before the installer starts, and starts only the verified file', async () => {
    await install()
    await until(() => expect(world.events).toContain('exit'))
    expect(world.events).toEqual(['save-started', 'saved', 'installer true', 'exit'])
    expect(world.board.text).toBe('text typed just now')
    expect(world.surfaces.flatMap((surface) => surface.kind === 'working' ? [surface.stage] : []))
      .toEqual(expect.arrayContaining(['starting', 'downloading', 'checking', 'saving', 'restarting']))
    expect(JSON.parse(readFileSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME), 'utf8')))
      .toMatchObject({ version: '1.0.0', stage: 'handoff_started' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(stagedFolders()).toHaveLength(1)
  })

  it('says that it is saving before the save begins', async () => {
    let shownBeforeSave: UpdateSurface | undefined
    await install({
      saveAndCloseProfile() {
        shownBeforeSave = world.last()
        return world.options.saveAndCloseProfile()
      },
    })
    await until(() => expect(world.events).toContain('exit'))
    expect(shownBeforeSave).toEqual({ kind: 'working', version: '1.0.0', stage: 'saving' })
  })

  describe('when the feed changed after the offer', () => {
    const later = { publishedAt: '2026-01-04T00:00:00Z' }
    const pressAfter = async (change: () => void) => {
      start()
      await untilShown('offer')
      change()
      world.ask('install')
    }

    it.each([
      ['went back to an earlier version', { version: '0.3.0' }],
      ['went back and blocks the offered version', { version: '0.3.0', blockedVersions: ['1.0.0'] }],
      ['blocks the offered version', { blockedVersions: ['1.0.0'] }],
    ])('downloads nothing and closes the card when it %s', async (_case, changes) => {
      await pressAfter(() => publish({ ...later, ...changes }))
      await untilShown('none')
      expect(requests).not.toContain(INSTALLER)
      expect(world.events).toEqual([])
      expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
    })

    it('offers the pressed version again when it returns to the feed', async () => {
      start({ recheckIntervalMs: 5 })
      await untilShown('offer')
      publish({ ...later, version: '0.3.0' })
      world.ask('install')
      await untilShown('none')
      publish({ publishedAt: '2026-01-05T00:00:00Z' })
      await untilShown('offer')
      expect(world.surfaces.map(({ kind }) => kind)).toEqual(['offer', 'working', 'none', 'offer'])
    })

    it('asks again when it now has another version', async () => {
      await pressAfter(() => publish({ ...later, version: '1.0.1' }))
      await until(() => expect(world.last()).toEqual({ kind: 'offer', version: '1.0.1' }))
      expect(requests).not.toContain(INSTALLER)
      world.ask('install')
      await until(() => expect(world.events).toContain('exit'))
      expect(JSON.parse(readFileSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME), 'utf8')).version).toBe('1.0.1')
    })

    it('installs the corrected file of the same version', async () => {
      const corrected = Buffer.alloc(200_000, 'corrected')
      const started: string[] = []
      start({ startInstaller: (file) => Effect.sync(() => { started.push(sha256(readFileSync(file))) }) })
      await untilShown('offer')
      replies.set('Eido-Setup-1.0.0-b.exe', corrected)
      publish({
        ...later,
        platforms: {
          'win32-x64': { artifactName: 'Eido-Setup-1.0.0-b.exe', sha256: sha256(corrected) },
          'darwin-arm64': { artifactName: 'Eido-1.0.0-arm64.dmg', sha256: 'b'.repeat(64) },
        },
      })
      world.ask('install')
      await until(() => expect(world.events).toContain('exit'))
      expect(started).toEqual([sha256(corrected)])
    })

    it('halts when it recalls the running version', async () => {
      await pressAfter(() => publish({ ...later, blockedVersions: ['0.3.0'] }))
      await until(() => expect(world.last()).toMatchObject({ kind: 'halted', saved: true }))
      expect(requests).not.toContain(INSTALLER)
      expect(world.events).toEqual(['save-started', 'saved'])
    })

    it.each([
      ['cannot be reached', () => { for (const name of [...replies.keys()].filter((key) => key.includes('json'))) replies.delete(name) }],
      ['is signed with another key', () => publish(later, stranger.privateKey)],
      ['is older than one already accepted', () => publish({ publishedAt: '2026-01-01T00:00:00Z' })],
    ])('installs nothing and says so when it %s', async (_case, change) => {
      await pressAfter(change)
      await untilShown('failed')
      expect(world.last()).toEqual({ kind: 'failed', version: '1.0.0', rejected: false })
      expect(requests).not.toContain(INSTALLER)
      expect(world.events).toEqual([])
      await untilLogged('UpdateNotConfirmed')
    })

    it('leaves a close that began during the check alone', async () => {
      const fetchImpl = world.options.fetchImpl
      let pressed = false
      start({
        fetchImpl: (async (url: string, init: RequestInit) => {
          const response = await fetchImpl(url, init)
          if (pressed) world.state.quitStarted = true
          return response
        }) as typeof fetch,
      })
      await untilShown('offer')
      publish({ ...later, blockedVersions: ['0.3.0'] })
      pressed = true
      world.ask('install')
      await untilLogged('UpdateQuitAlreadyStarted')
      expect(requests).not.toContain(INSTALLER)
      expect(world.events).toEqual([])
    })
  })

  it('refuses a changed file, saves nothing and leaves nothing behind', async () => {
    replies.set(INSTALLER, Buffer.concat([installerBytes.subarray(1), Buffer.from('x')]))
    await install()
    await untilShown('failed')
    expect(world.last()).toEqual({ kind: 'failed', version: '1.0.0', rejected: true })
    expect(world.events).toEqual([])
    expect(stagedFolders()).toEqual([])
    expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
    world.ask('download')
    expect(world.events).toEqual(['open https://eido.so/download'])
    expect(world.last()).toEqual({ kind: 'none' })
  })

  it('gives up on a cut download without touching the Boards', async () => {
    replies.set(INSTALLER, 'cut')
    await install()
    await untilShown('failed')
    expect(world.last()).toEqual({ kind: 'failed', version: '1.0.0', rejected: false })
    expect(world.events).toEqual([])
    expect(stagedFolders()).toEqual([])
  })

  it('stops the download when Eido closes and starts no installer', async () => {
    replies.set(INSTALLER, 'hang')
    let aborted = false
    await install({
      fetchImpl: ((url: string, init: RequestInit) => {
        if (url.endsWith(INSTALLER)) init.signal!.addEventListener('abort', () => { aborted = true })
        return world.options.fetchImpl(url, init)
      }) as typeof fetch,
    })
    await until(() => expect(requests).toContain(INSTALLER))
    expect(updater!.deferQuit()).toBe(false)
    updater!.stop()
    await until(() => expect(aborted).toBe(true))
    expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
    expect(world.events).toEqual([])
  })

  it('begins no new check while an update is running', async () => {
    replies.set(INSTALLER, 'hang')
    await install({ recheckIntervalMs: 5 })
    await until(() => expect(requests).toContain(INSTALLER))
    requests = []
    publish({ blockedVersions: ['0.3.0'], publishedAt: '2026-01-04T00:00:00Z' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(requests).toEqual([])
    expect(world.last()?.kind).toBe('working')
    expect(world.options.saveAndCloseProfile).not.toHaveBeenCalled()
  })

  it('leaves the quit to an ordinary close that started first', async () => {
    start()
    await untilShown('offer')
    const fetchImpl = world.options.fetchImpl
    updater!.stop()
    start({
      fetchImpl: (async (url: string, init: RequestInit) => {
        const response = await fetchImpl(url, init)
        if (url.endsWith(INSTALLER)) world.state.quitStarted = true
        return response
      }) as typeof fetch,
    })
    await until(() => expect(world.ask('read').surface.kind).toBe('offer'))
    world.ask('install')
    await untilLogged('UpdateQuitAlreadyStarted')
    expect(world.events).toEqual([])
    expect(stagedFolders()).toEqual([])
  })

  it('holds an ordinary close while the update is saving', async () => {
    await install()
    await until(() => expect(world.events).toContain('save-started'))
    expect(updater!.deferQuit()).toBe(true)
    await until(() => expect(world.events).toContain('exit'))
    expect(world.events).not.toContain('ordinary-quit')
  })

  it.each([
    ['is not confirmed', async () => ({ state: 'recovery-only' as const, revision: 1 })],
    ['fails', async () => { throw new Error('disk full') }],
  ])('never starts the installer when the save %s', async (_case, saveAndCloseProfile) => {
    await install({ saveAndCloseProfile: saveAndCloseProfile as never })
    await until(() => expect(world.events).toContain('restart'))
    expect(world.events).toEqual(['restart'])
    expect(world.options.tellInstallFailed).toHaveBeenCalledWith('1.0.0')
    expect(stagedFolders()).toEqual([])
  })

  it('tells the person and restarts when the installer cannot start', async () => {
    world.options.tellInstallFailed.mockReturnValue(true)
    await install({ startInstaller: () => Effect.fail(new UpdateInstallerNotStarted({ cause: 'blocked' })) })
    await until(() => expect(world.events).toContain('restart'))
    expect(world.events).toEqual(['save-started', 'saved', 'open https://eido.so/download', 'restart'])
  })

  it('reports a real installer file that Windows cannot start', async () => {
    const { startWindowsInstaller } = await import('./windowsUpdateInstaller')
    const outcome = await Effect.runPromise(Effect.flip(startWindowsInstaller(path.join(root, 'missing.exe'))))
    expect(outcome).toBeInstanceOf(UpdateInstallerNotStarted)
  })
})

describe('the next launch', () => {
  const attempt = { version: '1.0.0', stage: 'handoff_started', downloadPageUrl: 'https://eido.so/download' }

  it.each(['1.0.0', '1.0.1'])('says nothing when %s is now running', (currentVersion) => {
    writeState(UPDATE_ATTEMPT_FILE_NAME, attempt)
    start({ currentVersion })
    expect(world.surfaces).toEqual([])
    expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
  })

  it('never opens an address that a changed state file names', () => {
    writeState(UPDATE_ATTEMPT_FILE_NAME, { ...attempt, downloadPageUrl: 'https://example.com/eido.exe' })
    start()
    expect(world.surfaces).toEqual([])
    world.ask('download')
    expect(world.events).toEqual([])
  })

  it('explains an update that did not happen and then offers it again', async () => {
    writeState(UPDATE_ATTEMPT_FILE_NAME, attempt)
    start()
    expect(world.ask('read').surface).toEqual({ kind: 'failed', version: '1.0.0', rejected: false })
    await until(() => expect(existsSync(path.join(root, UPDATE_FRESHNESS_FILE_NAME))).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(world.last()?.kind).toBe('failed')
    world.ask('dismiss')
    expect(world.last()).toEqual({ kind: 'offer', version: '1.0.0' })
    expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
  })
})

describe('installing on macOS', () => {
  const squirrel = (download?: (feed: { url: string; headers: Record<string, string> }) => Promise<void>) => {
    let feed!: { url: string; headers: Record<string, string> }
    world.native.setFeedURL.mockImplementation((given: typeof feed) => { feed = given })
    world.native.checkForUpdates.mockImplementation(() => {
      world.events.push('squirrel-check')
      void (async () => {
        if (download) return download(feed)
        const { url } = await (await fetch(feed.url, { headers: feed.headers })).json() as { url: string }
        const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer())
        world.events.push(`squirrel-file ${sha256(bytes) === sha256(archiveBytes)}`)
        world.native.emit('update-downloaded')
      })()
    })
  }
  const install = async (changes: Parameters<typeof start>[0] = {}) => {
    start({ processPlatform: 'darwin', ...changes })
    await untilShown('offer')
    world.ask('install')
  }

  it('saves first, gives Squirrel the verified file, and lets the native quit commit', async () => {
    squirrel()
    await install()
    await until(() => expect(world.events).toContain('quit-and-install'))
    expect(world.events).toEqual([
      'agents-stopped', 'save-started', 'saved', 'squirrel-check', 'squirrel-file true', 'quit-and-install',
    ])
    expect(world.board.text).toBe('text typed just now')
    world.native.emit('before-quit-for-update')
    expect(world.events.at(-1)).toBe('quit-committed')
  })

  it('begins no check after macOS has taken over the update', async () => {
    squirrel()
    await install({ recheckIntervalMs: 5 })
    await until(() => expect(world.events).toContain('quit-and-install'))
    publish({ blockedVersions: ['0.3.0'], publishedAt: '2026-01-04T00:00:00Z' })
    requests = []
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(requests).toEqual([])
    expect(world.last()).toMatchObject({ kind: 'working', stage: 'restarting' })
  })

  it('serves the file only with the secret address and password', async () => {
    let checked = false
    squirrel(async (feed) => {
      expect(new URL(feed.url).hostname).toBe('127.0.0.1')
      expect((await fetch(feed.url)).status).toBe(401)
      expect((await fetch(`${feed.url}/${ARCHIVE}`, { headers: feed.headers })).status).toBe(404)
      checked = true
    })
    await install()
    await until(() => expect(checked).toBe(true))
  })

  it('refuses a changed archive before Squirrel hears of it', async () => {
    replies.set(ARCHIVE, Buffer.alloc(archiveBytes.byteLength, 'other'))
    await install()
    await untilShown('failed')
    expect(world.last()).toMatchObject({ rejected: true })
    expect(world.native.setFeedURL).not.toHaveBeenCalled()
    expect(world.events).toEqual([])
  })

  it('keeps Eido working when macOS refuses the updater before anything closes', async () => {
    world.native.setFeedURL.mockImplementation(() => { world.native.emit('error', new Error('not signed')) })
    await install()
    await untilShown('failed')
    expect(world.events).toEqual([])
    expect(updater!.deferQuit()).toBe(false)
    expect(updater!.mustStayOpen()).toBe(false)
  })

  it('never reaches Squirrel when the last change was not saved', async () => {
    squirrel()
    await install({
      macosProfile: {
        ...world.options.macosProfile,
        host: () => ({
          ...world.options.macosProfile.host(),
          shutdownForMacosUpdate: async () => ({ state: 'flushed', generation: 1, revision: 0 }),
        }),
      },
    })
    await until(() => expect(world.events).toContain('restart'))
    expect(world.events).not.toContain('squirrel-check')
  })

  it('keeps the process open once Squirrel may be installing', async () => {
    squirrel(async () => { world.native.emit('error', new Error('uncertain')) })
    await install()
    await until(() => expect(world.last()).toMatchObject({ kind: 'working', stage: 'still-preparing' }))
    expect(updater!.mustStayOpen()).toBe(true)
    expect(updater!.deferQuit()).toBe(true)
    expect(world.events).not.toContain('restart')
  })
})

describe('waiting until the window lets Eido restart', () => {
  const laterFeed = { publishedAt: '2026-01-04T00:00:00Z' }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 60))
  const untilReady = async (changes: Parameters<typeof start>[0] = {}) => {
    start({ windowDecidesRestart: true, ...changes })
    await untilShown('offer')
    world.ask('install')
    await untilShown('ready')
  }
  const untilNothingStaged = () => until(() => expect(stagedFolders()).toEqual([]))

  it('saves nothing before the window answers, and then goes on at once', async () => {
    await untilReady()
    await pause()
    expect(world.last()).toEqual({ kind: 'ready', version: '1.0.0' })
    expect(world.events).toEqual([])
    expect(updater!.deferQuit()).toBe(false)
    world.ask('restart')
    expect(world.last()).toEqual({ kind: 'working', version: '1.0.0', stage: 'saving' })
    await until(() => expect(world.events).toContain('exit'))
    expect(world.events).toEqual(['save-started', 'saved', 'installer true', 'exit'])
  })

  it('still asks the window when the feed goes away during the download', async () => {
    start({ windowDecidesRestart: true, fetchImpl: (async (url: string, init: RequestInit) => {
      const response = await world.options.fetchImpl(url, init)
      if (url.endsWith(INSTALLER)) replies.delete('eido-update.json')
      return response
    }) as typeof fetch })
    await untilShown('offer')
    world.ask('install')
    await untilShown('ready')
  })

  it('waits in the same way on macOS', async () => {
    await untilReady({ processPlatform: 'darwin' })
    await pause()
    expect(world.events).toEqual([])
    world.ask('restart')
    await until(() => expect(world.events).toContain('saved'))
  })

  it('refuses a restart that nobody waits for', async () => {
    start({ windowDecidesRestart: true })
    await untilShown('offer')
    world.ask('restart')
    expect(world.last()?.kind).toBe('offer')
    world.ask('install')
    world.ask('restart')
    await untilShown('ready')
    await pause()
    expect(world.events).toEqual([])
  })

  it('drops the update when the person closes Eido during the wait', async () => {
    await untilReady()
    expect(stagedFolders()).toHaveLength(1)
    updater!.stop()
    await untilNothingStaged()
    expect(world.last()?.kind).toBe('ready')
    expect(world.events).toEqual([])
    expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
  })

  it('does not wait when an ordinary close already runs', async () => {
    const downloaded = () => world.surfaces.some((shown) => shown.kind === 'working' && shown.stage === 'checking')
    start({ windowDecidesRestart: true, quitStarted: downloaded })
    await untilShown('offer')
    world.ask('install')
    await untilLogged('UpdateQuitAlreadyStarted')
    expect(world.surfaces.map(({ kind }) => kind)).not.toContain('ready')
    expect(world.events).toEqual([])
  })

  it('halts a recalled version during the wait', async () => {
    await untilReady({ recheckIntervalMs: 5 })
    publish({ ...laterFeed, blockedVersions: ['0.3.0'] })
    await until(() => expect(world.last()).toMatchObject({ kind: 'halted', saved: true }))
    await untilNothingStaged()
    world.ask('restart')
    await pause()
    expect(world.events).toEqual(['save-started', 'saved'])
    expect(world.last()?.kind).toBe('halted')
  })

  it.each<[string, Record<string, unknown>, UpdateSurface]>([
    ['takes the version back', { version: '0.3.0' }, { kind: 'none' }],
    ['has another version', { version: '1.0.1' }, { kind: 'offer', version: '1.0.1' }],
  ])('drops the update when the feed %s during the wait', async (_case, changes, shown) => {
    await untilReady({ recheckIntervalMs: 5 })
    publish({ ...laterFeed, ...changes })
    await until(() => expect(world.last()).toEqual(shown))
    await untilNothingStaged()
    world.ask('restart')
    await pause()
    expect(world.events).toEqual([])
    expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
  })

  it.each([
    ['still has the version', () => {}],
    ['cannot be reached', () => replies.clear()],
  ])('keeps waiting while the feed %s', async (_case, change) => {
    await untilReady({ recheckIntervalMs: 5 })
    const shown = world.surfaces.length
    change()
    requests = []
    await until(() => expect(requests.length).toBeGreaterThan(9))
    expect(world.surfaces).toHaveLength(shown)
    world.ask('restart')
    await until(() => expect(world.events).toContain('exit'))
  })

  it('says nothing about a failed update when Eido was killed during the wait', async () => {
    await untilReady()
    world = createWorld()
    start()
    await untilShown('offer')
    expect(world.surfaces).toEqual([{ kind: 'offer', version: '1.0.0' }])
  })

  it('records the update again when the save begins', async () => {
    let recorded: unknown
    await untilReady({
      saveAndCloseProfile() {
        recorded = JSON.parse(readFileSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME), 'utf8'))
        return world.options.saveAndCloseProfile()
      },
    })
    expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
    world.ask('restart')
    await until(() => expect(world.events).toContain('exit'))
    expect(recorded).toMatchObject({ version: '1.0.0', stage: 'verified' })
  })

  describe('and the wait took time', () => {
    let msLater = 0
    let clockSetBack = 0
    beforeEach(() => {
      msLater = 0
      clockSetBack = 0
      const [wall, steady] = [Date.now, performance.now.bind(performance)]
      vi.spyOn(Date, 'now').mockImplementation(() => wall() + (clockSetBack ? -clockSetBack : msLater))
      vi.spyOn(performance, 'now').mockImplementation(() => steady() + (clockSetBack ? msLater : 0))
    })
    const minutes = (count: number) => count * 60_000
    const restartAfter = async (ms: number, change: () => void, changes?: Parameters<typeof start>[0]) => {
      await untilReady(changes)
      world.surfaces.length = 0
      change()
      msLater = ms
      requests = []
      world.ask('restart')
    }
    const corrected = Buffer.alloc(200_000, 'corrected')
    const otherFile = { 'win32-x64': { artifactName: 'Eido-Setup-1.0.0-b.exe', sha256: sha256(corrected) } }

    it.each<[string, Record<string, unknown>, UpdateSurface]>([
      ['blocks this version', { blockedVersions: ['1.0.0'] }, { kind: 'none' }],
      ['went back to an earlier version', { version: '0.3.0' }, { kind: 'none' }],
      ['has a newer version', { version: '1.0.1' }, { kind: 'offer', version: '1.0.1' }],
      ['has another file for this version', { platforms: {
        ...otherFile, 'darwin-arm64': { artifactName: 'Eido-1.0.0-arm64.dmg', sha256: 'b'.repeat(64) },
      } }, { kind: 'offer', version: '1.0.0' }],
    ])('reads the feed again and drops the update when it %s', async (_case, changes, shown) => {
      await restartAfter(5_000, () => publish({ ...laterFeed, ...changes }))
      await until(() => expect(world.last()).toEqual(shown))
      await untilNothingStaged()
      world.ask('restart')
      await pause()
      expect(world.events).toEqual([])
      expect(world.surfaces.map(({ kind }) => kind)).toEqual(['working', shown.kind])
      expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
    })

    it('offers another file of this version when a check finds it during the wait', async () => {
      await untilReady({ recheckIntervalMs: 5 })
      replies.set('Eido-Setup-1.0.0-b.exe', corrected)
      publish({ ...laterFeed, platforms: {
        ...otherFile, 'darwin-arm64': { artifactName: 'Eido-1.0.0-arm64.dmg', sha256: 'b'.repeat(64) },
      } })
      await untilShown('offer')
      await untilNothingStaged()
    })

    it('halts when the feed now recalls the running version', async () => {
      await restartAfter(5_000, () => publish({ ...laterFeed, blockedVersions: ['0.3.0'] }))
      await until(() => expect(world.last()).toMatchObject({ kind: 'halted', saved: true }))
      await untilNothingStaged()
      expect(world.events).toEqual(['save-started', 'saved'])
    })

    it('reads the feed again after a long download before it asks the window', async () => {
      const fetchImpl = (async (url: string, init: RequestInit) => {
        const response = await world.options.fetchImpl(url, init)
        if (url.endsWith(INSTALLER)) {
          msLater = 5_000
          requests = []
        }
        return response
      }) as typeof fetch
      await untilReady({ fetchImpl })
      expect(requests).toHaveLength(3)
      expect(world.surfaces.filter(({ kind }) => kind === 'ready')).toHaveLength(1)
      world.ask('restart')
      expect(world.last()).toEqual({ kind: 'working', version: '1.0.0', stage: 'saving' })
      await until(() => expect(world.events).toContain('exit'))
    })

    it.each([
      ['at once when the feed was read just now', 0, ['ready'], 0],
      ['after it read the feed again', 5_000, ['working', 'ready'], 3],
    ])('asks the window again %s, and saves nothing before that', async (_case, ms, shown, reads) => {
      await untilReady()
      world.surfaces.length = 0
      requests = []
      msLater = ms
      world.ask('ask-again')
      await untilShown('ready')
      await pause()
      expect(world.surfaces.map(({ kind }) => kind)).toEqual(shown)
      expect(requests).toHaveLength(reads)
      expect(world.events).toEqual([])
      world.ask('restart')
      await until(() => expect(world.events).toContain('exit'))
    })

    it('asks the window once more after the check, so text typed during the check stays', async () => {
      await restartAfter(minutes(60), () => {})
      await untilShown('ready')
      expect(requests).toHaveLength(3)
      await pause()
      expect(world.surfaces.map(({ kind }) => kind)).toEqual(['working', 'ready'])
      expect(world.events).toEqual([])
      world.ask('restart')
      await until(() => expect(world.events).toContain('exit'))
      expect(world.events).toEqual(['save-started', 'saved', 'installer true', 'exit'])
    })

    it('still installs without the feed when the last good read is not older than 10 minutes', async () => {
      await restartAfter(minutes(9), () => replies.clear())
      await untilShown('ready')
      world.ask('restart')
      await until(() => expect(world.events).toContain('exit'))
    })

    it.each([
      ['cannot be reached and the last good read is old', minutes(11), () => replies.clear()],
      ['cannot be reached and the clock went back', minutes(11), () => { replies.clear(); clockSetBack = minutes(60) }],
      ['is signed with another key', 5_000, () => publish(laterFeed, stranger.privateKey)],
    ])('drops the update without a failure when the feed %s, and offers it at the next check', async (_case, ms, change) => {
      await restartAfter(ms, change, { recheckIntervalMs: 500 })
      await untilShown('none')
      await untilNothingStaged()
      await pause()
      expect(world.events).toEqual([])
      publish(laterFeed)
      await untilShown('offer')
      expect(world.surfaces.map(({ kind }) => kind)).toEqual(['working', 'none', 'offer'])
    })

    const answerRestartLate = async () => {
      await untilShown('ready')
      msLater += 2_600
      world.ask('restart')
    }

    it('lets go of the update without a failure when the window always answers late, and offers it at the next check', async () => {
      await untilReady({ recheckIntervalMs: 500 })
      const shownBefore = world.surfaces.length
      for (let round = 0; round < 3; round += 1) await answerRestartLate()
      await untilShown('none')
      expect(world.surfaces.slice(shownBefore).map(({ kind }) => kind)).toEqual(['working', 'ready', 'working', 'ready', 'none'])
      await untilNothingStaged()
      expect(world.events).toEqual([])
      expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
      await untilShown('offer')
    })

    it('counts late answers only while the person cannot type', async () => {
      await untilReady()
      for (let round = 0; round < 2; round += 1) await answerRestartLate()
      await untilShown('ready')
      world.ask('ask-again')
      for (let round = 0; round < 2; round += 1) await answerRestartLate()
      await untilShown('ready')
      world.ask('restart')
      await until(() => expect(world.events).toContain('exit'))
    })

    it('leaves a close that began during the check alone', async () => {
      const fetchImpl = (async (url: string, init: RequestInit) => {
        const response = await world.options.fetchImpl(url, init)
        if (msLater) world.state.quitStarted = true
        return response
      }) as typeof fetch
      await restartAfter(5_000, () => publish({ ...laterFeed, blockedVersions: ['0.3.0'] }), { fetchImpl })
      await untilLogged('UpdateQuitAlreadyStarted')
      await untilNothingStaged()
      expect(world.events).toEqual([])
      expect(world.last()).toEqual({ kind: 'working', version: '1.0.0', stage: 'checking' })
    })

    it('leaves nothing behind when the person closes Eido during the check', async () => {
      let hang = false
      const fetchImpl = ((url: string, init: RequestInit) => hang
        ? new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('stopped'))))
        : world.options.fetchImpl(url, init)) as typeof fetch
      await restartAfter(5_000, () => { hang = true }, { fetchImpl })
      expect(world.last()).toEqual({ kind: 'working', version: '1.0.0', stage: 'checking' })
      updater!.stop()
      await untilNothingStaged()
      expect(world.events).toEqual([])
    })
  })
})

describe('a check that began before Update now and ends while Eido is busy', () => {
  const laterFeed = { publishedAt: '2026-01-04T00:00:00Z' }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 60))
  let endCheck: () => void
  let checkFails: boolean
  let ownReads: 'answered' | 'never answered' | 'cut'
  let msLater: number

  const startWithOpenCheck = async (found: Record<string, unknown>, changes: Parameters<typeof start>[0] = {}) => {
    ownReads = 'answered'
    checkFails = false
    msLater = 0
    const wall = Date.now
    vi.spyOn(Date, 'now').mockImplementation(() => wall() + msLater)
    let nextCheckStaysOpen = false
    let checkIsOpen = false
    let checkAnswers = 0
    const checkMayEnd = new Promise<void>((resolve) => { endCheck = resolve })
    const fetchImpl = (async (url: string, init: RequestInit) => {
      if (!url.includes('.json')) return world.options.fetchImpl(url, init)
      if (nextCheckStaysOpen && url.endsWith('/eido-update.json')) {
        nextCheckStaysOpen = false
        checkIsOpen = true
        publish({ ...laterFeed, ...found })
      }
      if (checkIsOpen && checkAnswers < 3) {
        const response = await world.options.fetchImpl(url, init)
        const body = await response.arrayBuffer()
        checkAnswers += 1
        await checkMayEnd
        if (checkFails) throw new TypeError('fetch failed')
        return new Response(body)
      }
      if (ownReads === 'cut') throw new TypeError('fetch failed')
      if (ownReads === 'never answered') return new Promise<Response>(() => {})
      return world.options.fetchImpl(url, init)
    }) as typeof fetch
    start({ windowDecidesRestart: true, recheckIntervalMs: 100, fetchImpl, ...changes })
    await untilShown('offer')
    nextCheckStaysOpen = true
    await until(() => expect(checkAnswers).toBe(3))
    publish()
  }
  const installUntilReady = async () => {
    world.ask('install')
    await untilShown('ready')
  }
  const lastReadAfter = (answer: 'restart' | 'ask-again') => async () => {
    await installUntilReady()
    ownReads = 'never answered'
    msLater = 5_000
    world.ask(answer)
    expect(world.last()).toEqual({ kind: 'working', version: '1.0.0', stage: 'checking' })
  }
  const untilCheckAccepted = async () => {
    await until(() => expect(readFileSync(path.join(root, UPDATE_FRESHNESS_FILE_NAME), 'utf8')).toContain(laterFeed.publishedAt))
    await pause()
  }

  const corrected = { platforms: {
    'win32-x64': { artifactName: 'Eido-Setup-1.0.0-b.exe', sha256: 'c'.repeat(64) },
    'darwin-arm64': {
      artifactName: 'Eido-1.0.0-arm64.dmg',
      sha256: 'b'.repeat(64),
      updateArtifact: {
        artifactName: 'Eido-1.0.0-b-arm64.zip',
        sha256: 'c'.repeat(64),
        sha512: createHash('sha512').update('corrected').digest('base64'),
        bytes: 9,
      },
    },
  } }
  const answers: [string, Record<string, unknown>, UpdateSurface][] = [
    ['blocks this version', { blockedVersions: ['1.0.0'] }, { kind: 'none' }],
    ['takes the version back', { version: '0.3.0' }, { kind: 'none' }],
    ['has a newer version', { version: '1.0.1' }, { kind: 'offer', version: '1.0.1' }],
    ['has another file for this version', corrected, { kind: 'offer', version: '1.0.0' }],
    ['recalls the running version', { blockedVersions: ['0.3.0'] },
      { kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: true }],
  ]

  describe.each<[string, () => Promise<unknown>]>([
    ['the first read after Update now', async () => {
      ownReads = 'never answered'
      world.ask('install')
    }],
    ['the download', async () => {
      replies.set(INSTALLER, 'hang')
      world.ask('install')
      await until(() => expect(requests).toContain(INSTALLER))
    }],
    ['the wait', installUntilReady],
    ['the last read after the text is gone', lastReadAfter('ask-again')],
    ['the last read after Restart now', lastReadAfter('restart')],
  ])('during %s', (_moment, reachMoment) => {
    it.each(answers)('drops the update at once and says so when the feed %s', async (_case, found, shown) => {
      await startWithOpenCheck(found)
      await reachMoment()
      endCheck()
      await until(() => expect(world.last()).toEqual(shown))
      ownReads = 'cut'
      world.ask('restart')
      await until(() => expect(stagedFolders()).toEqual([]))
      await pause()
      expect(world.last()).toEqual(shown)
      expect(world.surfaces.map(({ kind }) => kind)).not.toContain('failed')
      expect(world.events).toEqual(shown.kind === 'halted' ? ['save-started', 'saved'] : [])
      expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
    })
  })

  it('lets the person start the newer version at once', async () => {
    await startWithOpenCheck({ version: '1.0.1' })
    await installUntilReady()
    publish({ ...laterFeed, version: '1.0.1' })
    const send = world.contents.send
    world.contents.send = (channel, message) => {
      send(channel, message)
      if (message.surface.kind === 'offer') world.ask('install')
    }
    endCheck()
    await until(() => expect(world.last()).toEqual({ kind: 'ready', version: '1.0.1' }))
    world.ask('restart')
    await until(() => expect(world.events).toContain('exit'))
  })

  it('still stops the newer version after the dropped update has ended', async () => {
    await startWithOpenCheck({ version: '1.0.1' })
    await installUntilReady()
    publish({ ...laterFeed, version: '1.0.1' })
    endCheck()
    await until(() => expect(world.last()).toEqual({ kind: 'offer', version: '1.0.1' }))
    world.ask('install')
    await until(() => expect(world.last()).toEqual({ kind: 'ready', version: '1.0.1' }))
    await until(() => expect(stagedFolders()).toHaveLength(1))
    await pause()
    publish({ publishedAt: '2026-01-05T00:00:00Z', version: '1.0.1', blockedVersions: ['1.0.1'] })
    await untilShown('none')
    world.ask('restart')
    await until(() => expect(stagedFolders()).toEqual([]))
    await pause()
    expect(world.events).toEqual([])
  })

  it('drops the corrected file when the feed offers the earlier file again', async () => {
    const correctedBytes = Buffer.alloc(200_000, 'corrected')
    replies.set('Eido-Setup-1.0.0-b.exe', correctedBytes)
    await startWithOpenCheck({})
    publish({ platforms: {
      ...corrected.platforms,
      'win32-x64': { artifactName: 'Eido-Setup-1.0.0-b.exe', sha256: sha256(correctedBytes) },
    } })
    await installUntilReady()
    expect(requests).toContain('Eido-Setup-1.0.0-b.exe')
    endCheck()
    await untilShown('offer')
    world.ask('restart')
    await until(() => expect(stagedFolders()).toEqual([]))
    await pause()
    expect(world.events).toEqual([])
  })

  it('keeps the recall on screen and saves once when the check offers a newer version', async () => {
    await startWithOpenCheck({ version: '1.0.1' })
    publish({ blockedVersions: ['0.3.0'] })
    world.ask('install')
    const recalled = { kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: true }
    await until(() => expect(world.last()).toEqual(recalled))
    endCheck()
    await untilCheckAccepted()
    expect(world.last()).toEqual(recalled)
    expect(world.events).toEqual(['save-started', 'saved'])
  })

  describe.each(['win32', 'darwin'])('during the save on %s', (processPlatform) => {
    const checkEndsBeforeSave = async () => {
      endCheck()
      await untilCheckAccepted()
    }
    const checkEndsAfterSave = async () => void setTimeout(endCheck, 200)
    const saveWhileCheckEnds = async (found: Record<string, unknown>, checkEnds = checkEndsBeforeSave) => {
      const endCheckFirst = <Result>(save: () => Promise<Result>) => async () => {
        await checkEnds()
        return save()
      }
      const { macosProfile, saveAndCloseProfile } = world.options
      const host = macosProfile.host()
      await startWithOpenCheck(found, {
        processPlatform,
        saveAndCloseProfile: endCheckFirst(saveAndCloseProfile),
        macosProfile: { ...macosProfile, host: () => ({
          ...host,
          pauseAgentAdmission: endCheckFirst(host.pauseAgentAdmission),
        }) },
      })
      await installUntilReady()
      world.ask('restart')
    }
    const installEvents = ['installer true', 'squirrel-check']

    it.each(answers.flatMap(([name, found]) => [
      [name, 'the save', found, checkEndsBeforeSave] as const,
      [name, 'the install step', found, checkEndsAfterSave] as const,
    ]))('installs nothing and starts Eido again when the feed %s before %s', async (_case, _moment, found, checkEnds) => {
      await saveWhileCheckEnds(found, checkEnds)
      await until(() => expect(world.events).toContain('restart'))
      await pause()
      expect(world.board.text).toBe('text typed just now')
      expect(world.events.filter((event) => installEvents.includes(event))).toEqual([])
      expect(world.options.tellInstallFailed).not.toHaveBeenCalled()
      expect(stagedFolders()).toEqual([])
      expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
    })

    it.each([
      ['still offers this version and file', checkEndsBeforeSave],
      ['cannot be read', async () => {
        await checkEndsAfterSave()
        checkFails = true
      }],
    ])('goes on when the feed %s', async (_case, checkEnds) => {
      world.native.checkForUpdates.mockImplementation(() => { world.events.push('squirrel-check') })
      await saveWhileCheckEnds({}, checkEnds)
      await until(() => expect(world.events.some((event) => installEvents.includes(event))).toBe(true))
      expect(world.events).not.toContain('restart')
    })
  })

  const refuseOnMacos = async (found: Record<string, unknown>, beforeRefusal = () => {}) => {
    const { macosProfile } = world.options
    await startWithOpenCheck(found, {
      processPlatform: 'darwin',
      macosProfile: { ...macosProfile, host: () => ({
        ...macosProfile.host(),
        async pauseAgentAdmission() {
          endCheck()
          await untilCheckAccepted()
          beforeRefusal()
          throw new Error('refused')
        },
      }) },
    })
    await installUntilReady()
    world.ask('restart')
  }

  it('leaves a close alone when macOS refuses the updater and the feed recalls the running version', async () => {
    await refuseOnMacos({ blockedVersions: ['0.3.0'] }, () => { world.state.quitStarted = true })
    await untilLogged('UpdateInstallRefused')
    await pause()
    expect(world.surfaces.map(({ kind }) => kind)).not.toContain('halted')
    expect(world.events).toEqual([])
  })

  it.each(answers)('shows what the feed says when macOS refuses the updater and the feed %s', async (_case, found, shown) => {
    await refuseOnMacos(found)
    await until(() => expect(world.last()).toEqual(shown))
    expect(world.surfaces.map(({ kind }) => kind)).not.toContain('failed')
    expect(world.events).toEqual(shown.kind === 'halted' ? ['save-started', 'saved'] : [])
    expect(existsSync(path.join(root, UPDATE_ATTEMPT_FILE_NAME))).toBe(false)
    await until(() => expect(stagedFolders()).toEqual([]))
  })

  it.each([
    ['counts as a good read when it offers the same version and file', {}, 9, 'ready'],
    ['no longer counts after 10 minutes', {}, 11, 'none'],
  ])('%s', async (_case, found, minutesAfterCheck, shown) => {
    await startWithOpenCheck(found)
    await installUntilReady()
    msLater = 20 * 60_000
    endCheck()
    await untilCheckAccepted()
    expect(world.last()?.kind).toBe('ready')
    ownReads = 'cut'
    msLater += minutesAfterCheck * 60_000
    world.ask('restart')
    expect(world.last()?.kind).toBe('working')
    await untilShown(shown as UpdateSurface['kind'])
    expect(world.events).toEqual([])
  })
})
