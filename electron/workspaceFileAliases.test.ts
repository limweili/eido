import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReportPageSource } from './reportPageAssets'
import { createWorkspaceService } from './workspaceService'

const beforeOpen = vi.hoisted(() => ({ run: undefined as (() => Promise<void>) | undefined }))

vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, open: async (...call: Parameters<typeof real.open>) => { await beforeOpen.run?.(); return real.open(...call) } }
})

let root: string
let folder: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'eido-alias-test-')))
  folder = path.join(root, 'project')
  await mkdir(folder)
})

afterEach(async () => {
  beforeOpen.run = undefined
  await rm(root, { recursive: true, force: true })
})

function shortName(file: string): string | undefined {
  if (process.platform !== 'win32') return undefined
  const name = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${file}") do @echo %~snxI`], {
    encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true,
  }).stdout.trim()
  return name.includes('~') ? name : undefined
}

async function drawPage(use: (source: ReportPageSource) => Promise<void>) {
  const openFile = vi.fn(async () => {})
  const service = createWorkspaceService({
    root: path.join(root, 'state'), filesRoot: path.join(root, 'files'), homeDirectory: path.join(root, 'home'),
    chooseDirectory: async () => folder, openFile,
    renderPage: async (_html, source) => { await use(source!); return '<p>Drawn</p>' },
  })
  await writeFile(path.join(folder, 'page.html'), '<script></script>')
  const { workspaceId, folders } = await service.addBoardFolder('board')
  const result = await service.preview(workspaceId!, 'page.html', folders[0].id)
  return { service, folderId: folders[0].id, openFile, result }
}

describe('other names for a blocked file', () => {
  it.runIf(process.platform === 'win32')('refuses the short names Windows gives secret and hidden files', async context => {
    await mkdir(path.join(folder, '.git'))
    for (const file of ['credentials.js', 'credentials.html', '.environment.css', '.git/hidden.css', 'long ordinary name.css']) {
      await writeFile(path.join(folder, file), 'made up')
    }
    const names = ['credentials.js', '.environment.css', '.git'].map(file => shortName(path.join(folder, file)))
    const page = shortName(path.join(folder, 'credentials.html'))
    if (!page || names.some(name => !name)) return context.skip()
    const [secret, hidden, hiddenFolder] = names as string[]
    const seen: unknown[] = []
    const { service, folderId, openFile } = await drawPage(async source => {
      for (const name of [secret, hidden, path.join(hiddenFolder, 'hidden.css'), 'long ordinary name.css']) {
        seen.push((await source.read(path.join(folder, name), 100))?.bytes.toString() ?? null)
      }
    })
    expect(seen).toEqual([null, null, null, 'made up'])
    await expect(service.openFile('board', { folderId, path: page }, 'browser')).resolves.toBe(false)
    expect(openFile).not.toHaveBeenCalled()
  })

  it('refuses a file when its folder is swapped for a link just before it is opened', async () => {
    const outside = path.join(root, 'outside')
    for (const place of [outside, path.join(folder, 'art')]) {
      await mkdir(place)
      await writeFile(path.join(place, 'logo.png'), path.basename(place))
    }
    const seen: unknown[] = []
    await drawPage(async source => {
      const read = async () => (await source.read(path.join(folder, 'art', 'logo.png'), 100))?.bytes.toString() ?? null
      seen.push(await read())
      beforeOpen.run = async () => {
        beforeOpen.run = undefined
        await rename(path.join(folder, 'art'), path.join(root, 'moved'))
        await symlink(outside, path.join(folder, 'art'), 'junction')
      }
      seen.push(await read())
    })
    expect(seen).toEqual(['art', null])
  })
})

describe('what a page may still read while it is drawn', () => {
  it('keeps to the size it was given', async () => {
    const sizes: unknown[] = []
    await writeFile(path.join(folder, 'logo.png'), '12345')
    await drawPage(async source => {
      for (const limit of [5, 4]) sizes.push((await source.read(path.join(folder, 'logo.png'), limit))?.bytes.length ?? null)
    })
    expect(sizes).toEqual([5, null])
  })

  it('may read a folder the Board can only read, until that folder is switched, and never makes it editable', async () => {
    const reads: (string | null)[] = []
    const reference = path.join(root, 'reference')
    await mkdir(reference)
    await writeFile(path.join(reference, 'logo.png'), 'reference')
    let choice = folder
    const switchTo: { readOnly?: boolean } = {}
    const service = createWorkspaceService({
      root: path.join(root, 'state'), filesRoot: path.join(root, 'files'), homeDirectory: path.join(root, 'home'),
      chooseDirectory: async () => choice, confirmEditing: async () => true,
      renderPage: async (_html, source) => {
        expect(Object.keys(source!).sort()).toEqual(['path', 'read'])
        const read = async () => reads.push((await source!.read(path.join(reference, 'logo.png'), 100))?.bytes.toString() ?? null)
        await read()
        if (switchTo.readOnly !== undefined) await service.setBoardFolderAccess('board', readOnlyId, switchTo.readOnly)
        await read()
        return '<p>Drawn</p>'
      },
    })
    await service.addBoardFolder('board')
    choice = reference
    const { workspaceId, folders } = await service.addBoardFolder('board', true)
    const readOnlyId = folders.find(entry => entry.readOnly)!.id
    await writeFile(path.join((await service.boardFilesDirectory('board'))!, 'page.html'), '<script></script>')
    await writeFile(path.join(reference, 'page.html'), '<script></script>')
    await expect(service.previewBoardFile('board', 'page.html')).resolves.toHaveProperty('rendered')
    await expect(service.preview(workspaceId!, 'page.html', readOnlyId)).resolves.toHaveProperty('rendered')
    expect(reads.splice(0)).toEqual(['reference', 'reference', 'reference', 'reference'])
    await expect(service.resolveWorkspaceRoots(workspaceId, 'board')).resolves.toEqual({ editable: [folder], readOnly: [reference] })

    switchTo.readOnly = false
    await expect(service.previewBoardFile('board', 'page.html')).resolves.not.toHaveProperty('rendered')
    expect(reads).toEqual(['reference', null])
  })

  it('stops reading and drops the drawing once a folder is taken off the Board', async () => {
    const reads: boolean[] = []
    const service = createWorkspaceService({
      root: path.join(root, 'state'), filesRoot: path.join(root, 'files'), homeDirectory: path.join(root, 'home'),
      chooseDirectory: async () => folder,
      renderPage: async (_html, source) => {
        const read = async () => reads.push(await source!.read(path.join(folder, 'logo.png'), 100) !== null)
        await read()
        await service.forgetBoardFolders('board')
        await read()
        return '<p>Drawn</p>'
      },
    })
    await writeFile(path.join(folder, 'logo.png'), 'x')
    await service.addBoardFolder('board')
    await writeFile(path.join((await service.boardFilesDirectory('board'))!, 'page.html'), '<script></script>')
    await expect(service.previewBoardFile('board', 'page.html')).resolves.not.toHaveProperty('rendered')
    expect(reads).toEqual([true, false])
  })
})
