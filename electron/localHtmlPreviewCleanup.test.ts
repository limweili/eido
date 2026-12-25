import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createElectronLocalHtmlPageCapturer } from './localHtmlPageCapturer'
import { createLocalHtmlPreviewService, type LocalHtmlPageCapture } from './localHtmlPreviewService'

type CaptureWindow = ReturnType<
  NonNullable<NonNullable<Parameters<typeof createElectronLocalHtmlPageCapturer>[0]>['createWindow']>
>
type RequestPolicy = Parameters<
  CaptureWindow['webContents']['session']['webRequest']['onBeforeRequest']
>[1]

function windowWith(steps: Partial<Pick<CaptureWindow, 'loadFile'>> & {
  capturePage?: CaptureWindow['webContents']['capturePage']
}) {
  const destroy = vi.fn()
  const policy: { decide?: RequestPolicy } = {}
  const window: CaptureWindow = {
    webContents: {
      session: {
        enableNetworkEmulation: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        webRequest: { onBeforeRequest: (_filter, listener) => { policy.decide = listener } },
      },
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      capturePage: steps.capturePage ?? (async () => ({
        getSize: () => ({ width: 1200, height: 675 }),
        toJPEG: () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      })),
      getTitle: () => ' Report ',
    },
    loadFile: steps.loadFile ?? (async () => undefined),
    isDestroyed: () => destroy.mock.calls.length > 0,
    destroy,
  }
  return { window, destroy, policy }
}

const capturedPage: LocalHtmlPageCapture = {
  bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
  width: 1200,
  height: 675,
}

function serviceWith(capture: () => Promise<LocalHtmlPageCapture>) {
  return createLocalHtmlPreviewService({
    sources: {
      recognize: async () => null,
      resolve: async (id) => ({
        source: { id, name: 'page.html' },
        path: `/synthetic/${id}.html`,
        size: 1,
        modifiedAtMs: 1,
      }),
      close: () => undefined,
    },
    capture,
    openPath: async () => { throw new Error('no app for this file') },
  })
}

describe('local HTML preview clean-up', () => {
  it('closes the hidden window after a capture', async () => {
    const { window, destroy } = windowWith({})
    const capture = createElectronLocalHtmlPageCapturer({ createWindow: () => window })
    await expect(capture('/synthetic/page.html')).resolves.toEqual({ ...capturedPage, title: 'Report' })
    expect(destroy).toHaveBeenCalledOnce()
  })

  it('closes the hidden window at the deadline and takes no picture', async () => {
    let finishLoading!: () => void
    const capturePage = vi.fn()
    const { window, destroy } = windowWith({
      loadFile: () => new Promise<void>((resolve) => { finishLoading = resolve }),
      capturePage,
    })
    const capture = createElectronLocalHtmlPageCapturer({ createWindow: () => window, deadlineMs: 10 })
    await expect(capture('/synthetic/page.html')).rejects.toMatchObject({
      _tag: 'LocalHtmlCaptureTimedOut',
      message: 'Local HTML preview capture timed out',
    })
    expect(destroy).toHaveBeenCalledOnce()
    finishLoading()
    await Promise.resolve()
    expect(capturePage).not.toHaveBeenCalled()
  })

  it('closes the hidden window when the page does not load', async () => {
    const { window, destroy } = windowWith({
      loadFile: async () => { throw new Error('ERR_FILE_NOT_FOUND') },
    })
    const capture = createElectronLocalHtmlPageCapturer({ createWindow: () => window })
    await expect(capture('/synthetic/page.html')).rejects.toMatchObject({ _tag: 'LocalHtmlPageNotRendered' })
    expect(destroy).toHaveBeenCalledOnce()
  })

  it('answers every request of the page and allows only files beside it', async () => {
    const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'eido-local-capture-')))
    writeFileSync(path.join(root, 'style.css'), 'body {}')
    const { window, policy } = windowWith({})
    await createElectronLocalHtmlPageCapturer({ createWindow: () => window })(path.join(root, 'page.html'))
    const isCancelled = (url: string) => new Promise<boolean>((resolve) => {
      policy.decide!({ url }, ({ cancel }) => resolve(cancel))
    })
    await expect(isCancelled(pathToFileURL(path.join(root, 'style.css')).href)).resolves.toBe(false)
    await expect(isCancelled('data:text/css,body')).resolves.toBe(false)
    await expect(isCancelled(pathToFileURL(path.join(root, 'missing.css')).href)).resolves.toBe(true)
    await expect(isCancelled(pathToFileURL(process.execPath).href)).resolves.toBe(true)
    await expect(isCancelled('https://tracker.example/pixel')).resolves.toBe(true)
    await expect(isCancelled('not a url')).resolves.toBe(true)
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses waiting loads at once on close and drops captures that still run', async () => {
    const finish: Array<(capture: LocalHtmlPageCapture) => void> = []
    const service = serviceWith(() => new Promise((resolve) => { finish.push(resolve) }))
    const loads = ['a', 'b', 'c'].map((id) => service.load(id))
    await vi.waitFor(() => expect(finish).toHaveLength(2))
    service.close()
    await expect(loads[2]).rejects.toThrow('Local HTML preview service is closed')
    await expect(service.load('d')).rejects.toThrow('Local HTML preview service is closed')
    finish.forEach((settle) => settle(capturedPage))
    await expect(loads[0]).rejects.toThrow('Local HTML preview capture was superseded')
    await expect(loads[1]).rejects.toThrow('Local HTML preview capture was superseded')
  })

  it('gives both callers the failure of a shared capture and captures again afterwards', async () => {
    const capture = vi.fn<() => Promise<LocalHtmlPageCapture>>()
      .mockRejectedValueOnce(new Error('window gone'))
      .mockResolvedValue(capturedPage)
    const service = serviceWith(capture)
    const outcomes = await Promise.allSettled([service.load('a', true), service.load('a')])
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected'])
    expect(capture).toHaveBeenCalledOnce()
    await expect(service.load('a')).resolves.toMatchObject({ size: 4 })
    await expect(service.open('a')).resolves.toBe(false)
  })
})
