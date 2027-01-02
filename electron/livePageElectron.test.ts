import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

type Found = { error?: string; frames: string[]; hovered: { guarded: string[]; open: string[] }; asked: string[]; kept: unknown[]; framed: { asked: string[]; swapped: string }; visited: string[]; reread: string[]; missing: string; pickers: string[]; stored: number[] }

const FAIL_WITHOUT_A_WINDOW = `process.on('uncaughtException', error => { process.stderr.write(String(error?.stack)); process.exit(1) });`

describe.skipIf(process.platform === 'linux')('a live page in Electron itself', () => {
  let folder = ''
  let found: Found
  let network = ''

  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'eido-live-page-'))
    await build({
      configFile: false,
      logLevel: 'error',
      build: {
        outDir: folder,
        minify: false,
        lib: { entry: path.join(import.meta.dirname, 'fixtures', 'livePageProof.ts'), formats: ['cjs'], fileName: () => 'proof.cjs' },
        rollupOptions: { external: id => id === 'electron' || id.startsWith('node:'), output: { banner: FAIL_WITHOUT_A_WINDOW } },
      },
    })
    const { NODE_OPTIONS: _options, ELECTRON_RUN_AS_NODE: _asNode, ...env } = process.env
    const electron = createRequire(import.meta.url)('electron') as string
    await promisify(execFile)(electron, [path.join(folder, 'proof.cjs')], { env: { ...env, EIDO_PROOF_FOLDER: folder }, timeout: 90_000 })
    found = JSON.parse(await readFile(path.join(folder, 'result.json'), 'utf8'))
    network = await readFile(path.join(folder, 'network.json'), 'utf8')
  }, 240_000)

  afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

  const lookedUp = (group: string) => [...new Set(Array.from(network.matchAll(new RegExp(`${group}-(\\w+)\\.localhost`, 'g')), ([, name]) => name))].sort()
  const names = (group: string) => found.frames.map(frame => `${group}-${frame}.localhost`).sort()

  it('looks up no name from a link under the mouse, in any kind of frame', () => {
    expect(found.error).toBeUndefined()
    expect([...found.hovered.guarded].sort()).toEqual(names('guarded'))
    expect(lookedUp('guarded')).toEqual([])
  })

  it('would look up those names without the limit, so the check above can fail', () => {
    expect([...found.hovered.open].sort()).toEqual(names('open'))
    expect(lookedUp('open')).toEqual([...found.frames].sort())
  })

  it('asks about a web address from a link, a script or a form, and keeps the page', () => {
    expect(found.asked).toEqual(['https://link.localhost/', 'https://button.localhost/', 'https://form.localhost/?'])
    expect(found.kept).toEqual(['yes', 'yes', 'yes'])
  })

  it('asks about a web address from a button inside a frame, but not when the page itself changes an embedded frame', () => {
    expect(found.framed).toEqual({ asked: ['https://inside.localhost/'], swapped: 'Swapped' })
  })

  it('goes back and forward between its own files, and stays put on an address that is not one, with what was typed', () => {
    expect(found.visited).toEqual(['one.html kept', 'two.html#part ', 'one.html kept', 'two.html#part ', 'gone.html ', 'two.html#part ', 'two.html#part ', 'one.html kept'])
  })

  it('shows what a page, its style and its script say now when it is loaded again', () => {
    expect(found.reread).toEqual(['Two again', 'rgb(2, 2, 2)', 'new'])
  })

  it('stops, and is not blank, when it goes to a file that is gone since', () => {
    expect(found.missing).toBe('stopped')
  })

  it('has no way to ask for a file or folder on this computer from a script', () => {
    expect(found.pickers).toEqual(['undefined', 'undefined', 'undefined'])
  })

  it('finds nothing that it stored before it was closed', () => {
    expect(found.stored).toEqual([0, 0])
  })
})
