import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest'
import { createWorkspaceService } from './workspaceService'

const OFFLINE = '\\\\offline.invalid\\share'
const disk = vi.hoisted(() => ({ slow: '', failing: '', failure: 'EACCES', shareDevice: undefined as bigint | undefined, mounted: '', reached: () => {}, wait: Promise.resolve(), asked: [] as string[] }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  const refuseOffline = (target: unknown) => {
    disk.asked.push(String(target))
    if (String(target).startsWith('\\\\offline.invalid')) throw new Error('offline')
  }
  return {
    ...actual,
    realpath: async (...args: Parameters<typeof actual.realpath>) => {
      refuseOffline(args[0])
      return actual.realpath(...args)
    },
    stat: async (...args: Parameters<typeof actual.stat>) => {
      refuseOffline(args[0])
      if (args[0] === disk.failing) throw Object.assign(new Error('no answer'), { code: disk.failure })
      if (args[0] === disk.slow) {
        disk.slow = ''
        disk.reached()
        await disk.wait
      }
      const info = await actual.stat(...args)
      if (args[0] === disk.mounted) return Object.assign(info, { dev: BigInt(info.dev) + 1n })
      return disk.shareDevice && String(args[0]).startsWith('\\\\') ? Object.assign(info, { dev: disk.shareDevice }) : info
    },
  }
})

describe('comparing folders on the disk', () => {
  let root: string
  let answer: () => void
  let reached: Promise<void>
  let picked: string
  const boardsFile = () => path.join(root, 'device-cache', 'boards.json')
  const open = (diskLookupMs?: number) => createWorkspaceService({ root: path.join(root, 'device-cache'), homeDirectory: path.join(root, 'home'), chooseDirectory: async () => picked, diskLookupMs })
  const shared = (directory: string) => `\\\\localhost\\${directory.replace(':', '$')}`
  const pick = async (...parts: string[]) => {
    picked = path.join(root, ...parts)
    await mkdir(picked, { recursive: true })
  }
  async function needsShare(context: TestContext) {
    if (process.platform !== 'win32') context.skip()
    const reachable = Boolean(await stat(shared(root)).catch(() => undefined))
    if (process.env.CI) expect(reachable).toBe(true)
    if (!reachable) context.skip()
  }
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'eido-disk-lookup-')))
    disk.wait = new Promise(resolve => { answer = resolve })
    reached = new Promise(resolve => { disk.reached = resolve })
  })
  afterEach(async () => {
    vi.useRealTimers()
    disk.slow = disk.failing = disk.mounted = ''
    disk.failure = 'EACCES'
    disk.shareDevice = undefined
    answer()
    await rm(root, { recursive: true, force: true })
  })

  async function addWhileShareIsSilent(diskLookupMs = 600_000) {
    const before = open(600_000)
    await pick('nearby')
    const other = await before.addBoardFolder('board-b')
    await pick('silent', 'work')
    picked = shared(picked)
    await before.addBoardFolder('board-a')
    before.close()
    const instance = open(diskLookupMs)
    await pick('reference')
    disk.slow = shared(path.join(root, 'silent'))
    const adding = instance.addBoardFolder('board-a', true)
    await Promise.race([reached, adding])
    return { instance, other, adding }
  }

  it('keeps other Boards working during the wait', async (context) => {
    await needsShare(context)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { instance, other, adding } = await addWhileShareIsSilent()
    await expect(instance.resolveWorkspaceRoots(other.workspaceId, 'board-b')).resolves.toMatchObject({ readOnly: [] })
    await expect(instance.removeBoardFolder('board-b', other.folders[0]!.id)).resolves.toEqual({ folders: [] })
    answer()
    await expect(adding).resolves.toMatchObject({ folders: [{ name: 'work' }, { name: 'reference', readOnly: true }] })
  })

  it('refuses the folder when the share does not answer in time', async (context) => {
    await needsShare(context)
    const { adding } = await addWhileShareIsSilent(50)
    await expect(adding).resolves.toMatchObject({ refused: 'hidden-share', folders: [{ name: 'work' }] })
  })

  it('waits for a slow answer about a folder on this computer instead of refusing the share', async (context) => {
    await needsShare(context)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const instance = open()
    await pick('slow', 'reference')
    await instance.addBoardFolder('board-a', true)
    await pick('work')
    picked = shared(picked)
    disk.slow = path.join(root, 'slow')
    const adding = instance.addBoardFolder('board-a')
    await reached
    await vi.advanceTimersByTimeAsync(600_000)
    answer()
    const added = await adding
    expect(added.refused).toBeUndefined()
    expect(added.folders).toMatchObject([{ name: 'work' }, { name: 'reference' }])
  })

  it('adds nothing to a Board that is deleted during the wait', async (context) => {
    await needsShare(context)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { instance, adding } = await addWhileShareIsSilent()
    await instance.forgetBoardFolders('board-a')
    answer()
    await expect(adding).resolves.toEqual({ folders: [] })
    await expect(instance.boardFolders('board-a')).resolves.toEqual({ folders: [] })
  })

  it('saves nothing after Eido closes during the wait', async (context) => {
    await needsShare(context)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { instance, adding } = await addWhileShareIsSilent()
    const before = await readFile(boardsFile(), 'utf8')
    instance.close()
    answer()
    await expect(adding).rejects.toThrow()
    await expect(readFile(boardsFile(), 'utf8')).resolves.toBe(before)
  })

  it('accepts the folder if the one it overlaps is removed during the wait', async (context) => {
    await needsShare(context)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const instance = open()
    await pick('group', 'inside')
    const { folders } = await instance.addBoardFolder('board-a', true)
    picked = shared(path.join(root, 'group'))
    disk.slow = path.join(root, 'group')
    const adding = instance.addBoardFolder('board-a')
    await reached
    await instance.removeBoardFolder('board-a', folders[0]!.id)
    answer()
    const added = await adding
    expect(added.refused).toBeUndefined()
    expect(added.folders).toMatchObject([{ name: 'group' }])
  })

  it('refuses a folder when a parent of the share beside it cannot be read', async (context) => {
    await needsShare(context)
    const instance = open()
    await pick('reference', 'middle', 'work')
    picked = shared(picked)
    await instance.addBoardFolder('board-a')
    await pick('reference')
    disk.failing = shared(picked)
    await expect(instance.addBoardFolder('board-a', true)).resolves.toMatchObject({ refused: 'hidden-share', folders: [{ name: 'work', unavailable: true }] })
  })

  it('refuses a share while the other folder is not where it was, because it can come back around it', async (context) => {
    await needsShare(context)
    const instance = open()
    await pick('reference')
    await instance.addBoardFolder('board-a', true)
    await rename(picked, path.join(root, 'moved'))
    await pick('reference', 'work')
    picked = shared(picked)
    await expect(instance.addBoardFolder('board-a')).resolves.toMatchObject({ refused: 'hidden-share', folders: [{ name: 'reference', unavailable: true }] })
  })

  describe('home and Eido data folders', () => {
    const guarded = (homeDirectory = path.join(root, 'users', 'ada'), diskLookupMs?: number) => createWorkspaceService({
      diskLookupMs,
      root: path.join(root, 'users', 'ada', 'data', 'boards'), homeDirectory,
      protectedDirectories: [path.join(root, 'users', 'ada', 'data'), path.join(root, 'users', 'ada', 'not-made-yet')],
      chooseDirectory: async () => picked,
    })
    beforeEach(async () => { await mkdir(path.join(root, 'users', 'ada', 'data', 'profiles'), { recursive: true }) })

    it.for(['users', 'users/ada', 'users/ada/data', 'users/ada/data/profiles'])('refuses them through a share as it does by their own path (%s)', async (directory, context) => {
      await needsShare(context)
      const instance = guarded()
      await pick(...directory.split('/'))
      await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ folders: [], refused: 'protected' })
      picked = shared(picked)
      await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ folders: [], refused: 'protected' })
      await expect(instance.addBoardFolder('board-a', true)).resolves.toEqual({ folders: [], refused: 'protected' })
      await expect(instance.boardFolders('board-a')).resolves.toEqual({ folders: [] })
    })

    it('still accepts a project inside the home folder through a share', async (context) => {
      await needsShare(context)
      const instance = guarded()
      await pick('users', 'ada', 'project')
      picked = shared(picked)
      const board = await instance.addBoardFolder('board-a')
      expect(board.folders).toMatchObject([{ name: 'project' }])
      await expect(instance.resolveWorkspaceRoots(board.workspaceId, 'board-a')).resolves.toMatchObject({ editable: [expect.stringContaining('project')] })
    })

    it.for(['EACCES', 'ENOENT'])('refuses a share when it cannot tell where the share leads (%s)', async (failure, context) => {
      await needsShare(context)
      const instance = guarded()
      disk.failure = failure
      await pick('users', 'ada', 'data', 'profiles', 'work')
      picked = shared(picked)
      disk.failing = shared(path.join(root, 'users', 'ada', 'data'))
      await expect(instance.addBoardFolder('board-a')).resolves.toMatchObject({ refused: 'unchecked', folders: [] })
    })

    it('names a folder that contains Eido data as protected, even if it cannot tell where the share leads', async (context) => {
      await needsShare(context)
      const instance = guarded(path.join(root, 'users', 'ada', 'data', 'home'))
      await pick('users', 'ada')
      picked = shared(picked)
      disk.failing = shared(path.dirname(root))
      await expect(instance.addBoardFolder('board-a')).resolves.toMatchObject({ refused: 'protected' })
    })

    it('calls a folder not reachable when its own computer stops answering during the check', async (context) => {
      await needsShare(context)
      const instance = guarded()
      await pick('users', 'ada', 'project')
      picked = shared(picked)
      await instance.addBoardFolder('board-a')
      disk.failure = 'UNKNOWN'
      disk.failing = path.dirname(picked)
      const { folders } = await instance.boardFolders('board-a')
      expect(folders.map(({ silent, unchecked }) => [silent, unchecked])).toEqual([[true, undefined]])
    })

    it('refuses the top of a drive that is mounted in a folder', async () => {
      const instance = guarded()
      await pick('users', 'ada', 'project')
      disk.mounted = picked
      await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ folders: [], refused: 'protected' })
    })

    it('says that it could not check a folder whose parent cannot be read, unless its path is enough to refuse it', async () => {
      const instance = guarded()
      await pick('users', 'ada')
      disk.failing = path.dirname(picked)
      await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ folders: [], refused: 'protected' })
      await pick('users', 'ada', 'project')
      disk.failing = path.dirname(picked)
      await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ folders: [], refused: 'unchecked' })
    })

    it('says that a saved folder was not checked, and lets agents use it again after a check', async (context) => {
      await needsShare(context)
      const instance = guarded()
      await pick('users', 'ada', 'project')
      picked = shared(picked)
      const board = await instance.addBoardFolder('board-a')
      disk.failing = path.join(root, 'users', 'ada', 'data')
      await expect(instance.boardFolders('board-a')).resolves.toMatchObject({ folders: [{ unavailable: true, silent: true, unchecked: true }] })
      await expect(instance.resolveWorkspaceRoots(board.workspaceId, 'board-a')).rejects.toThrow('could not compare this folder')
      await expect(instance.setBoardFolderAccess('board-a', board.folders[0]!.id, true)).resolves.toMatchObject({ refused: 'network' })
      disk.failing = ''
      await expect(instance.boardFolders('board-a')).resolves.toEqual(board)
    })

    it('refuses a share when it cannot read where the data folder is', async (context) => {
      await needsShare(context)
      const instance = guarded()
      await pick('users', 'ada', 'project')
      picked = shared(picked)
      disk.failing = path.join(root, 'users', 'ada', 'data')
      await expect(instance.addBoardFolder('board-a')).resolves.toMatchObject({ refused: 'unchecked', folders: [] })
    })

    it('accepts a project in a home folder that is itself on a network share, even if the parent of that home is closed', async (context) => {
      await needsShare(context)
      const instance = guarded(shared(path.join(root, 'users', 'ada')))
      await pick('users', 'ada', 'work', 'project')
      picked = shared(picked)
      disk.shareDevice = 42n
      disk.failing = shared(path.join(root, 'users'))
      await expect(instance.addBoardFolder('board-a')).resolves.toMatchObject({ folders: [{ name: 'project' }] })
    })

    it('does not look further than the folder when it is on another computer, or at the disk at all for a local one', async (context) => {
      await needsShare(context)
      const instance = guarded()
      await pick('users', 'ada', 'work', 'project')
      disk.asked = []
      await instance.addBoardFolder('board-a')
      expect(disk.asked).not.toContain(path.dirname(root))
      picked = shared(picked)
      disk.shareDevice = 42n
      await instance.addBoardFolder('board-b')
      expect(disk.asked).toContain(picked)
      expect(disk.asked).not.toContain(shared(path.join(root, 'users', 'ada')))
    })

    it('waits for a slow answer about the home folder instead of refusing a project', async (context) => {
      await needsShare(context)
      const instance = guarded(undefined, 50)
      await pick('users', 'ada', 'project')
      picked = shared(picked)
      disk.shareDevice = 42n
      disk.slow = path.join(root, 'users', 'ada')
      const adding = instance.addBoardFolder('board-a')
      await reached
      await new Promise(resolve => setTimeout(resolve, 200))
      answer()
      await expect(adding).resolves.toMatchObject({ folders: [{ name: 'project' }] })
    })

    it('stops an agent from using a saved Board that already has one', async (context) => {
      await needsShare(context)
      const instance = guarded()
      await pick('users', 'ada', 'project')
      const board = await instance.addBoardFolder('board-a')
      instance.close()
      const file = path.join(root, 'users', 'ada', 'data', 'boards', 'boards.json')
      const saved = JSON.parse(await readFile(file, 'utf8'))
      const target = shared(path.join(root, 'users', 'ada', 'data'))
      const info = await stat(target, { bigint: true })
      Object.assign(saved.boards[0].folders[0], { path: target, device: String(info.dev), inode: String(info.ino), birthtime: String(info.birthtimeNs) })
      await writeFile(file, JSON.stringify(saved))
      const reopened = guarded()
      await expect(reopened.resolveWorkspaceRoots(board.workspaceId, 'board-a')).rejects.toThrow('outside Eido app data')
      await expect(reopened.boardFolders('board-a')).resolves.toMatchObject({ folders: [{ unavailable: true }] })
    })
  })

  it.runIf(process.platform === 'win32')('never looks for the parents of a folder on another disk, so an offline drive costs nothing', async () => {
    const instance = open()
    await pick('work')
    await instance.addBoardFolder('board-a')
    instance.close()
    const saved = JSON.parse(await readFile(boardsFile(), 'utf8'))
    Object.assign(saved.boards[0].folders[0], { path: `${OFFLINE}\\team\\work`, device: '42' })
    await writeFile(boardsFile(), JSON.stringify(saved))
    const reopened = open()
    await pick('reference')
    disk.asked = []
    await expect(reopened.addBoardFolder('board-a', true)).resolves.toMatchObject({ folders: [{ name: 'work', unavailable: true }, { name: 'reference', readOnly: true }] })
    expect(new Set(disk.asked.filter(target => target.startsWith(OFFLINE)))).toEqual(new Set([`${OFFLINE}\\team\\work`]))
  })
})
