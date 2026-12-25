import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkspaceService } from './workspaceService'

describe('workspace folder changes that fail', () => {
  let root: string
  let workspace: string
  let cache: string
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'eido-workspace-cleanup-'))
    workspace = path.join(root, 'chosen-project')
    cache = path.join(root, 'device-cache')
    await mkdir(workspace)
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('leaves no temporary file or binding behind and accepts the next change', async () => {
    const manifest = path.join(cache, 'boards.json')
    await mkdir(manifest, { recursive: true })
    const service = createWorkspaceService({
      root: cache, chooseDirectory: async () => workspace, homeDirectory: path.join(root, 'home'),
    })
    await expect(service.addBoardFolder('board-a')).rejects.toHaveProperty('syscall', 'rename')
    expect(await readdir(cache)).toEqual(['boards.json'])
    await expect(service.boardFolders('board-a')).resolves.toEqual({ folders: [] })
    await rm(manifest, { recursive: true })
    await expect(service.addBoardFolder('board-a')).resolves.toMatchObject({ folders: [{ name: 'chosen-project' }] })
  })

  it('passes on the picker error unchanged and opens the picker again next time', async () => {
    const failure = new Error('synthetic picker failure')
    const picks = [() => Promise.reject(failure), async () => workspace]
    const service = createWorkspaceService({
      root: cache, chooseDirectory: () => picks.shift()!(), homeDirectory: path.join(root, 'home'),
    })
    await expect(service.addBoardFolder('board-a')).rejects.toBe(failure)
    await expect(service.addBoardFolder('board-a')).resolves.toMatchObject({ folders: [{ name: 'chosen-project' }] })
  })

  it('reports its own refusals as ordinary errors', async () => {
    const service = createWorkspaceService({ chooseDirectory: async () => null })
    await expect(service.removeBoardFolder('board-a', 'not-an-id').catch(String))
      .resolves.toBe('Error: Workspace folder is unavailable')
    service.close()
    await expect(service.boardFolders('board-a').catch(String))
      .resolves.toBe('Error: Workspace Board is unavailable')
  })
})
