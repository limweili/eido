import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { MessageBoxOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { profileServiceFailure } from '../src/persistence/profileServiceContract'
import type { startInstalledUpdater } from './installedUpdater'
import type { createInstalledProfileMainSession } from './installedProfileMainSession'
import type { createInstalledProfileSessionFactory } from './installedProfileSession'

type OpenOptions = Parameters<ReturnType<typeof createInstalledProfileSessionFactory>['openActive']>[0]

const eido = vi.hoisted(() => ({
  steps: [] as string[],
  closing: [] as string[],
  stuck: false,
  shown: undefined as MessageBoxOptions | undefined,
  press: '',
  packaged: true,
  root: '',
  app: undefined as unknown as EventEmitter,
  window: undefined as unknown as EventEmitter & { webContents: EventEmitter; close(): void },
  whileShown: (): void | Promise<void> => {},
  failToStart: undefined as undefined | (() => unknown),
  failToStop: false,
  failToStopTools: false,
  failureShown: undefined as boolean | undefined,
  ipc: undefined as unknown as EventEmitter,
  host: undefined as unknown as OpenOptions,
  session: undefined as unknown as Parameters<typeof createInstalledProfileMainSession>[0],
  updater: undefined as unknown as Parameters<typeof startInstalledUpdater>[0],
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const nothing = () => {}
  class Window extends EventEmitter {
    gone = false
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: 'eido://app/', processId: 1, routingId: 1 },
      session: { enableNetworkEmulation: nothing },
      isDestroyed: () => this.gone,
      send: (channel: string, message: string | Record<string, unknown>) => {
        const { webContents } = this
        if (typeof message === 'string') {
          eido.closing.push('Conversations')
          if (eido.stuck) return
          eido.ipc.emit(channel, { sender: webContents, senderFrame: webContents.mainFrame }, message)
          return
        }
        const { version, kind, token, phase } = message
        if (phase) eido.closing.push('window held')
        if (kind !== 'checkpoint-request') return
        eido.ipc.emit(channel, { sender: webContents, senderFrame: webContents.mainFrame }, {
          version, kind: 'checkpoint-ack', token, ok: false, failureShown: eido.failureShown,
        })
      },
      setWindowOpenHandler: nothing,
      getURL: () => 'eido://app/',
    })
    constructor() {
      super()
      eido.window = this
    }
    isDestroyed = () => this.gone
    destroy() {
      this.gone = true
      eido.steps.push('window closed')
      this.emit('closed')
    }
    show() {}
    loadURL = async () => {}
    close() { this.emit('close', { preventDefault: nothing }) }
  }
  eido.app = Object.assign(new EventEmitter(), {
    commandLine: { appendSwitch: nothing },
    getPath: () => eido.root,
    setPath: nothing,
    isReady: () => false,
    whenReady: async () => {},
    getAppPath: () => eido.root,
    getName: () => 'Eido',
    getVersion: () => '1.0.0',
    requestSingleInstanceLock: () => true,
    relaunch: () => { eido.steps.push('open again') },
    exit: (code: number) => { eido.steps.push(`exit ${code}`) },
    quit: () => { eido.steps.push('quit') },
  })
  Object.defineProperty(eido.app, 'isPackaged', { get: () => eido.packaged })
  eido.ipc = Object.assign(new EventEmitter(), { handle: nothing, removeHandler: nothing })
  const electron: Record<string | symbol, unknown> = {
    app: eido.app,
    BrowserWindow: Window,
    autoUpdater: new EventEmitter(),
    dialog: {
      async showMessageBox(options: MessageBoxOptions) {
        eido.steps.push('message')
        eido.shown = options
        await eido.whileShown()
        return { response: options.buttons!.indexOf(eido.press), checkboxChecked: false }
      },
    },
    ipcMain: eido.ipc,
    Menu: { buildFromTemplate: nothing, setApplicationMenu: nothing },
    protocol: { registerSchemesAsPrivileged: nothing, handle: nothing },
    session: {
      defaultSession: {
        setPermissionCheckHandler: nothing,
        setPermissionRequestHandler: nothing,
        setSpellCheckerEnabled: nothing,
        webRequest: { onBeforeRequest: nothing },
      },
      fromPartition: () => ({
        on: nothing,
        enableNetworkEmulation: nothing,
        setProxy: async () => {},
        setPermissionCheckHandler: nothing,
        setPermissionRequestHandler: nothing,
        protocol: { handle: nothing },
        webRequest: { onBeforeRequest: nothing },
      }),
    },
  }
  return new Proxy(electron, {
    has: () => true,
    get: (target, name) => name in target ? target[name] : name === 'then' ? undefined : {},
  })
})

vi.mock('./installedProfileSession', async (original) => ({
  ...await original<object>(),
  createInstalledProfileSessionFactory: () => ({
    async openActive(options: OpenOptions) {
      eido.host = options
      if (eido.failToStart) throw await eido.failToStart()
      return {
        startup: { state: 'ready' },
        recoveryRequired: () => false,
        async terminate() {
          eido.steps.push('Profile closed')
          if (eido.failToStop) throw new Error('Synthetic stop failure')
        },
        shutdown: async () => { throw new Error('Synthetic save failure') },
        openAgentService: () => undefined,
      }
    },
  }),
}))
vi.mock('./installedProfileMainSession', async (original) => {
  const real = await original<{ createInstalledProfileMainSession: typeof createInstalledProfileMainSession }>()
  return {
    ...real,
    createInstalledProfileMainSession(options: typeof eido.session) {
      eido.session = options
      const session = real.createInstalledProfileMainSession(options)
      if (eido.failureShown === undefined) return session
      return {
        ...session,
        async shutdown() {
          await options.requestCheckpoint()
          throw new Error('Synthetic save success')
        },
      }
    },
  }
})
vi.mock('./boardToolsServer', () => ({
  createBoardToolsServer: () => ({
    open: () => undefined,
    async close() {
      eido.closing.push('AI tools')
      if (eido.failToStopTools) throw new Error('Synthetic AI tool failure')
    },
  }),
}))
vi.mock('./profileLiveGatewayServer', () => ({
  startProfileLiveGatewayServer: async () => ({ close: async () => {}, terminate: async () => {} }),
}))
vi.mock('./officialInstalledApp', () => ({ isOfficialInstalledApp: () => true }))
vi.mock('./installedUpdater', () => ({
  startInstalledUpdater(options: typeof eido.updater) {
    eido.updater = options
    return { deferQuit: () => false, mustStayOpen: () => false, stop: () => undefined }
  },
}))

const argv = process.argv

beforeEach(() => {
  Object.assign(eido, {
    steps: [],
    closing: [],
    stuck: false,
    shown: undefined,
    press: 'Close',
    packaged: true,
    root: mkdtempSync(path.join(tmpdir(), 'eido-profile-proof-')),
    whileShown: () => {},
    failToStart: undefined,
    failToStop: false,
    failToStopTools: false,
    failureShown: undefined,
    updater: undefined,
  })
  Object.assign(process, { resourcesPath: eido.root })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  process.argv = argv
  vi.restoreAllMocks()
  rmSync(eido.root, { recursive: true, force: true })
})

async function startAndOpenBoards() {
  await start()
  eido.session.onRendererAuthorityAdopted!()
}

async function start(...options: string[]) {
  vi.resetModules()
  process.argv = ['Eido.exe', ...options]
  await import('./main')
  if (eido.failToStart) return
  await vi.waitFor(() => expect(eido.updater).toBeDefined())
}

const loseTheProfile = () => eido.host.onTerminalLoss!({ error: new Error('Synthetic loss'), phase: 'ready' } as never)
const ended = () => vi.waitFor(() => expect(eido.steps.at(-1)).toMatch(/^exit/))

describe('when Eido has to close', () => {
  it('stops the Profile and the window before it shows the message', async () => {
    await startAndOpenBoards()
    loseTheProfile()
    await ended()

    expect(eido.steps).toEqual(['Profile closed', 'window closed', 'message', 'exit 1'])
    expect(eido.shown).toMatchObject({ message: 'Eido had to close', buttons: ['Open Eido again', 'Close'] })
    expect(eido.shown!.detail).toContain('Eido could not save safely')
    expect(eido.shown!.detail).toContain('Your Boards are kept up to the last save, but your last changes may be missing.')
    expect(eido.shown!.buttons![eido.shown!.cancelId!]).toBe('Close')
  })

  it('opens Eido again when the user asks for it', async () => {
    eido.press = 'Open Eido again'
    await startAndOpenBoards()
    loseTheProfile()
    await ended()

    expect(eido.steps.slice(-3)).toEqual(['message', 'open again', 'exit 1'])
  })

  it.each([
    ['from its icon', () => { eido.app.emit('second-instance', {}, ['Eido.exe']) }],
    ['for an update', () => { eido.updater.restartAfterFailure(new Error('Synthetic update failure')) }],
  ])('opens Eido again once when it is started %s while the message is open', async (_name, startAgain) => {
    eido.whileShown = () => {
      startAgain()
      return new Promise(() => {})
    }
    await startAndOpenBoards()
    loseTheProfile()
    await ended()

    expect(eido.steps.slice(-3)).toEqual(['message', 'open again', 'exit 1'])
    expect(eido.steps.filter((step) => step === 'open again')).toHaveLength(1)
  })

  it('shows the message when the Profile stopped but an AI tool did not', async () => {
    eido.failToStopTools = true
    await startAndOpenBoards()
    loseTheProfile()
    await ended()

    expect(eido.steps).toEqual(['Profile closed', 'window closed', 'message', 'exit 1'])
  })

  it('still ends when the message cannot be shown', async () => {
    eido.whileShown = () => { throw new Error('Synthetic message failure') }
    await startAndOpenBoards()
    loseTheProfile()
    await ended()

    expect(eido.steps).not.toContain('open again')
  })

  it.each([
    ['crashes', 'render-process-gone', [{ reason: 'crashed' }]],
    ['does not load', 'did-fail-load', [-2, 'Synthetic failure', 'eido://app/', true]],
  ])('says that the window stopped working when it %s', async (_name, event, details) => {
    await startAndOpenBoards()
    eido.window.webContents.emit(event, {}, ...details)
    await ended()

    expect(eido.shown!.detail).toContain('The Eido window stopped working.')
  })

  it('says that the window stopped working when it closed by itself', async () => {
    await startAndOpenBoards()
    eido.window.emit('closed')
    await ended()

    expect(eido.shown!.detail).toContain('The Eido window stopped working.')
  })

  it('says that it could not save safely when an agent edit cannot be undone', async () => {
    await startAndOpenBoards()
    eido.host.onRendererAgentMutationBarrierFailure!(new Error('Synthetic barrier failure'))
    await ended()

    expect(eido.shown!.detail).toContain('Eido could not save safely')
  })

  it('lets the computer shut down while the message is open', async () => {
    const preventDefault = vi.fn()
    eido.whileShown = () => { eido.app.emit('before-quit', { preventDefault }) }
    await startAndOpenBoards()
    loseTheProfile()
    await ended()

    expect(eido.shown).toBeDefined()
    expect(preventDefault).not.toHaveBeenCalled()
  })

  it.each([undefined, false])('says when it could not save as the user closed it, failure screen %s', async (failureShown) => {
    eido.failureShown = failureShown
    await startAndOpenBoards()
    eido.window.close()
    await ended()

    expect(eido.shown!.detail).toContain('Eido could not close normally.')
  })
})

describe('stops the Conversations first', () => {
  it('when the user closes Eido', async () => {
    await startAndOpenBoards()
    eido.window.close()
    await ended()

    expect(eido.closing.slice(0, 2)).toEqual(['Conversations', 'AI tools'])
  })

  it('when Eido closes for an update', async () => {
    await startAndOpenBoards()
    await eido.updater.saveAndCloseProfile().catch(() => undefined)

    expect(eido.closing.slice(0, 2)).toEqual(['Conversations', 'AI tools'])
    eido.window.close()
    await ended()
  })

  it('when Eido closes for an update on a Mac', async () => {
    await startAndOpenBoards()
    void eido.updater.macosProfile.holdRendererChanges().catch(() => undefined)

    await vi.waitFor(() => expect(eido.closing).toEqual(['Conversations', 'window held']))
    eido.window.close()
    await ended()
  })

  it('and still closes when the window does not answer', async () => {
    eido.stuck = true
    await startAndOpenBoards()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      eido.window.close()
      await vi.advanceTimersByTimeAsync(2_900)
      expect(eido.closing).toEqual(['Conversations'])
      await vi.advanceTimersByTimeAsync(200)
    } finally {
      vi.useRealTimers()
    }
    await ended()

    expect(eido.closing.slice(0, 2)).toEqual(['Conversations', 'AI tools'])
  })

  it('but asks nothing of a window that never opened the Boards', async () => {
    await start()
    eido.window.close()
    await vi.waitFor(() => expect(eido.closing).toContain('AI tools'))

    expect(eido.closing).not.toContain('Conversations')
  })
})

describe('when Eido cannot start', () => {
  it.each([
    ['unsupported-future-version', 'Download the newest Eido from eido.so', ['Close']],
    ['busy', 'Close it, then open Eido again.', ['Open Eido again', 'Close']],
    ['internal', 'ask for help at github.com/limweili/eido/issues', ['Open Eido again', 'Close']],
  ] as const)('says what to do after %s', async (code, advice, buttons) => {
    eido.failToStart = async () => {
      const { ProfileUtilityClientError } = await import('./profileUtilityClient')
      return new ProfileUtilityClientError('fatal', 'Synthetic', profileServiceFailure(code))
    }
    await start()
    await ended()

    expect(eido.shown!.detail).toContain(advice)
    expect(eido.shown!.buttons).toEqual(buttons)
  })

  it.each([
    ['the Profile is lost', () => loseTheProfile()],
    ['the window crashes', () => { eido.window.webContents.emit('render-process-gone', {}, { reason: 'crashed' }) }],
  ])('does not speak of lost changes when %s before the Boards are open', async (_name, fail) => {
    await start()
    fail()
    await ended()

    expect(eido.shown!.detail).toContain('Eido could not start.')
  })
})

describe('Eido closes without a message', () => {
  const expectNoMessage = async () => {
    await ended()
    expect(eido.steps).not.toContain('message')
  }

  it('when the user closes it before the Boards are open', async () => {
    await start()
    eido.window.close()
    await expectNoMessage()
  })

  it('when the user closes it because its failure screen said so', async () => {
    eido.failureShown = true
    await startAndOpenBoards()
    eido.window.close()
    await expectNoMessage()
    expect(eido.steps).toContain('Profile closed')
  })

  it('when the update restarts it', async () => {
    await start()
    eido.updater.restartAfterFailure(new Error('Synthetic update failure'))
    await expectNoMessage()
    expect(eido.steps.filter((step) => step === 'open again')).toHaveLength(1)
  })

  it('when the update restarts it just after the Profile was lost', async () => {
    await start()
    loseTheProfile()
    eido.updater.restartAfterFailure(new Error('Synthetic update failure'))
    await expectNoMessage()
    expect(eido.steps.filter((step) => step === 'open again')).toHaveLength(1)
  })

  it('when the Profile did not stop', async () => {
    eido.failToStop = true
    await start()
    loseTheProfile()
    await expectNoMessage()
  })

  it('when it is a test run of the packaged app', async () => {
    eido.failToStart = () => new Error('Synthetic start failure')
    await start(`--eido-profile-proof-root=${eido.root}`, '--eido-profile-proof-phase=stamp')
    await expectNoMessage()
  })

  it('when it is a development run', async () => {
    eido.packaged = false
    eido.failToStart = () => new Error('Synthetic start failure')
    await start()
    await expectNoMessage()
  })
})
