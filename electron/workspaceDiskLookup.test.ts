import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest'
import { createWorkspaceService } from './workspaceService'

const OFFLINE = '\\\\offline.invalid\\share'
const disk = vi.hoisted(() => ({ slow: '', failing: '', reached: () => {}, wait: Promise.resolve(), asked: [] as string[] }))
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
      if (args[0] === disk.failing) throw new Error('no answer')
      if (args[0] === disk.slow) {
        disk.slow = ''
        disk.reached()
        await disk.wait
      }
      return actual.stat(...args)
    },
  }
})

describe.runIf(process.platform === 'win32')('comparing folders with a network share', () => {
  let root: string
  let answer: () => void
  let reached: Promise<void>
  let picked: string
  const boardsFile = () => path.join(root, 'device-cache', 'boards.json')
  const open = () => createWorkspaceService({ root: path.join(root, 'device-cache'), homeDirectory: path.join(root, 'home'), chooseDirectory: async () => picked })
  const shared = (directory: string) => `\\\\localhost\\${directory.replace(':', '$')}`
  const pick = async (...parts: string[]) => {
    picked = path.join(root, ...parts)
    await mkdir(picked, { recursive: true })
  }
  async function needsShare(context: TestContext) {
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
    disk.slow = disk.failing = ''
    answer()
    await rm(root, { recursive: true, force: true })
  })

  async function addWhileShareIsSilent() {
    const instance = open()
    await pick('nearby')
    const other = await instance.addBoardFolder('board-b')
    await pick('silent', 'work')
    picked = shared(picked)
    await instance.addBoardFolder('board-a')
    await pick('reference')
    disk.slow = shared(path.join(root, 'silent'))
    const adding = instance.addBoardFolder('board-a', true)
    await reached
    return { instance, other, adding }
  }

  it('keeps other Boards working, and refuses the folder after a short wait', async (context) => {
    await needsShare(context)
    const { instance, other, adding } = await addWhileShareIsSilent()
    let answered = false
    void adding.then(() => { answered = true })
    await expect(instance.resolveWorkspaceRoots(other.workspaceId, 'board-b')).resolves.toMatchObject({ readOnly: [] })
    await expect(instance.removeBoardFolder('board-b', other.folders[0]!.id)).resolves.toEqual({ folders: [] })
    expect(answered).toBe(false)
    await expect(adding).resolves.toMatchObject({ refused: 'hidden-share', folders: [{ name: 'work' }] })
  })

  it('adds nothing to a Board that is deleted during the wait', async (context) => {
    await needsShare(context)
    const { instance, adding } = await addWhileShareIsSilent()
    await instance.forgetBoardFolders('board-a')
    answer()
    await expect(adding).resolves.toEqual({ folders: [] })
    await expect(instance.boardFolders('board-a')).resolves.toEqual({ folders: [] })
  })

  it('saves nothing after Eido closes during the wait', async (context) => {
    await needsShare(context)
    const { instance, adding } = await addWhileShareIsSilent()
    const before = await readFile(boardsFile(), 'utf8')
    instance.close()
    answer()
    await expect(adding).rejects.toThrow()
    await expect(readFile(boardsFile(), 'utf8')).resolves.toBe(before)
  })

  it('accepts the folder if the one it overlaps is removed during the wait', async (context) => {
    await needsShare(context)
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

  it('refuses a share when one of its parents cannot be read', async (context) => {
    await needsShare(context)
    const instance = open()
    await pick('reference')
    const before = await instance.addBoardFolder('board-a', true)
    await pick('reference', 'middle', 'work')
    picked = shared(picked)
    disk.failing = shared(path.join(root, 'reference'))
    await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ ...before, refused: 'hidden-share' })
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

  it('never looks for the parents of a folder on another disk, so an offline drive costs nothing', async () => {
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
