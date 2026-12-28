import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { WorkspaceRoots } from './workspaceBridgeContract'
import { createWorkspaceService } from './workspaceService'

let root: string

beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'eido-folder-removal-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('gives no AI run a folder that the person is removing at that moment', async () => {
  const project = path.join(root, 'chosen-project')
  await mkdir(project)
  let runStarted: Promise<WorkspaceRoots | 'refused'> | undefined
  let startRun: (() => void) | undefined
  const folders = createWorkspaceService({
    root: path.join(root, 'device-cache'),
    homeDirectory: path.join(root, 'home'),
    chooseDirectory: async () => project,
    beforeFolderChange: () => startRun?.(),
  })
  const chosen = await folders.addBoardFolder('board')
  await expect(folders.resolveWorkspaceRoots(chosen.workspaceId, 'board')).resolves.toEqual({ editable: [await realpath(project)], readOnly: [] })

  startRun = () => {
    runStarted = folders.resolveWorkspaceRoots(chosen.workspaceId, 'board').catch(() => 'refused' as const)
  }
  await expect(folders.removeBoardFolder('board', chosen.folders[0].id)).resolves.toEqual({ folders: [] })

  expect(await runStarted).toBe('refused')
  folders.close()
})
