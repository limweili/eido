import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOARD_FILES_ID } from './workspaceBridgeContract'
import type { ReportPageSource } from './reportPageAssets'
import { createWorkspaceService, diskRefusal, folderRefusal, isProtectedWorkspacePath, mayShareDisk } from './workspaceService'

describe('native workspace binding and preview', () => {
  let root: string
  let workspace: string
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'eido-workspace-test-'))
    workspace = path.join(root, 'chosen-project')
    await mkdir(workspace)
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })
  function service() {
    return createWorkspaceService({ root: path.join(root, 'device-cache'), chooseDirectory: async () => workspace, homeDirectory: path.join(root, 'home') })
  }

  const shared = (directory: string) => `\\\\localhost\\${directory.replace(':', '$')}`
  async function sharesThisComputer() {
    const reachable = Boolean(await stat(shared(await realpath(root))).catch(() => undefined))
    if (process.env.CI) expect(reachable).toBe(true)
    return reachable
  }

  it('grants only picker-selected folders, persists opaque identity and reopens it', async () => {
    const first = service()
    await expect(first.resolveWorkspaceRoots('unknown', 'board-a')).rejects.toThrow('Choose')
    const selected = await first.addBoardFolder('board-a')
    expect(selected).toEqual({ workspaceId: expect.any(String), folders: [{ id: expect.any(String), name: 'chosen-project' }] })
    expect(JSON.stringify(selected)).not.toContain(root)
    first.close()
    const reopened = service()
    await expect(reopened.boardFolders('board-a')).resolves.toEqual(selected)
    await expect(reopened.resolveWorkspaceRoots(selected.workspaceId!, 'board-a')).resolves.toEqual({ editable: [await realpath(workspace)], readOnly: [] })
    expect(await readFile(path.join(root, 'device-cache', 'boards.json'), 'utf8')).toContain(selected.workspaceId!)
    reopened.close()
  })

  it('revokes a missing or replaced folder rather than silently accepting a path match', async () => {
    const instance = service()
    const selected = await instance.addBoardFolder('board-a')
    await rename(workspace, `${workspace}-old`)
    await mkdir(workspace)
    await expect(instance.describe(selected.workspaceId!)).resolves.toBeNull()
    await expect(instance.resolveWorkspaceRoots(selected.workspaceId!, 'board-a')).rejects.toThrow('Choose')
  })

  it('hands out no folder when Eido closes while the folder is still being checked', async () => {
    const instance = service()
    const selected = await instance.addBoardFolder('board-a')
    const pending = instance.resolveWorkspaceRoots(selected.workspaceId!, 'board-a')
    instance.close()
    await expect(pending).rejects.toThrow('Choose')
  })

  it('checks active work at commit and leaves the selected set intact when a change is refused', async () => {
    let busy = false
    const current = createWorkspaceService({
      root: path.join(root, 'device-cache'), homeDirectory: path.join(root, 'home'),
      chooseDirectory: async () => workspace,
      beforeFolderChange(ideaId, deleting) {
        if (busy && ideaId === 'a' && !deleting) throw new Error('Busy')
      },
    })
    const selected = await current.addBoardFolder('a')
    busy = true
    await expect(current.removeBoardFolder('a', selected.folders[0].id)).rejects.toThrow('Busy')
    expect(await current.boardFolders('a')).toEqual(selected)
    const other = await current.addBoardFolder('b')
    expect(other.folders).toHaveLength(1)
    await expect(current.forgetBoardFolders('a')).resolves.toEqual({ folders: [] })
    current.close()
  })

  it('forgets only the deleted Board and invalidates an outstanding picker for it', async () => {
    const initial = service()
    const removed = await initial.addBoardFolder('a')
    const kept = await initial.addBoardFolder('b')
    initial.close()
    let choose!: (folder: string) => void
    const current = createWorkspaceService({
      root: path.join(root, 'device-cache'), homeDirectory: path.join(root, 'home'),
      chooseDirectory: () => new Promise(resolve => { choose = resolve }),
    })
    const pending = current.addBoardFolder('a')
    await current.forgetBoardFolders('a')
    choose(workspace)
    await expect(pending).resolves.toEqual({ folders: [] })
    await expect(current.resolveWorkspaceRoots(removed.workspaceId, 'a')).rejects.toThrow()
    current.close()
    const reopened = service()
    await expect(reopened.boardFolders('a')).resolves.toEqual({ folders: [] })
    await expect(reopened.boardFolders('b')).resolves.toEqual(kept)
  })

  it('ignores legacy per-Card manifests and rejects individual folder IDs everywhere', async () => {
    const first = service()
    const selected = await first.addBoardFolder('board-a')
    const saved = JSON.parse(await readFile(path.join(root, 'device-cache', 'boards.json'), 'utf8'))
    const folder = saved.boards[0].folders[0]
    expect('choose' in first).toBe(false)
    await expect(first.describe(folder.id)).resolves.toBeNull()
    await expect(first.preview(folder.id, 'report.md', folder.id)).resolves.toBeNull()
    await expect(first.skills('codex', folder.id)).resolves.toEqual([])
    first.close()
    await writeFile(path.join(root, 'device-cache', 'bindings.json'), JSON.stringify([folder]))
    await rm(path.join(root, 'device-cache', 'boards.json'))
    const reopened = service()
    await expect(reopened.boardFolders('board-a')).resolves.toEqual({ folders: [] })
    await expect(reopened.resolveWorkspaceRoots(folder.id, 'board-a')).rejects.toThrow('Choose')
    await expect(reopened.resolveWorkspaceRoots(folder.id, 'board-a')).rejects.toThrow('Choose')
    await expect(reopened.describe(selected.workspaceId!)).resolves.toBeNull()
    await expect(reopened.describe(folder.id)).resolves.toBeNull()
    await expect(reopened.preview(folder.id, 'report.md', folder.id)).resolves.toBeNull()
    await expect(reopened.skills('codex', folder.id)).resolves.toEqual([])
  })

  it('keeps ordered Board folders local, rotates authority, and restores them after restart', async () => {
    const instance = service()
    await expect(instance.resolveWorkspaceRoots(undefined, 'board-a')).resolves.toEqual({ editable: [], readOnly: [] })
    await expect(instance.boardFolders('board-a')).resolves.toEqual({ folders: [] })
    const first = await instance.addBoardFolder('board-a')
    expect(first.folders).toEqual([{ id: expect.any(String), name: 'chosen-project' }])
    expect(first.workspaceId).not.toBe(first.folders[0].id)
    await expect(instance.resolveWorkspaceRoots(first.workspaceId!, 'board-b')).rejects.toThrow('Choose')
    await expect(instance.resolveWorkspaceRoots(undefined, 'board-a')).rejects.toThrow('Choose')
    await expect(instance.resolveWorkspaceRoots(undefined, 'board-b')).resolves.toEqual({ editable: [], readOnly: [] })
    await expect(instance.resolveWorkspaceRoots(first.workspaceId!, 'board-a')).resolves.toEqual({ editable: [await realpath(workspace)], readOnly: [] })
    await expect(instance.addBoardFolder('board-a')).resolves.toEqual(first)
    const primary = workspace
    workspace = path.join(root, 'second project')
    await mkdir(workspace)
    const second = await instance.addBoardFolder('board-a')
    expect(second.workspaceId).not.toBe(first.workspaceId)
    expect(second.folders.map(folder => folder.name)).toEqual(['chosen-project', 'second project'])
    await expect(instance.resolveWorkspaceRoots(first.workspaceId!, 'board-a')).rejects.toThrow('Choose')
    await expect(instance.resolveWorkspaceRoots(second.workspaceId!, 'board-a')).resolves.toEqual({ editable: [await realpath(primary), await realpath(workspace)], readOnly: [] })
    await expect(instance.boardFolders('copied-board')).resolves.toEqual({ folders: [] })
    const other = await instance.addBoardFolder('board-b')
    expect(other.workspaceId).not.toBe(second.workspaceId)
    instance.close()
    const reopened = service()
    await expect(reopened.boardFolders('board-a')).resolves.toEqual(second)
    await expect(reopened.boardFolders('board-b')).resolves.toEqual(other)
    const removed = await reopened.removeBoardFolder('board-a', first.folders[0].id)
    expect(removed.folders).toEqual([second.folders[1]])
    expect(removed.workspaceId).not.toBe(second.workspaceId)
    await expect(reopened.resolveWorkspaceRoots(second.workspaceId!, 'board-a')).rejects.toThrow('Choose')
    await expect(reopened.resolveWorkspaceRoots(removed.workspaceId!, 'board-a')).resolves.toEqual({ editable: [await realpath(workspace)], readOnly: [] })
    await expect(reopened.boardFolders('board-b')).resolves.toEqual(other)
    await expect(reopened.removeBoardFolder('board-a', removed.folders[0].id)).resolves.toEqual({ folders: [] })
    await expect(reopened.resolveWorkspaceRoots(removed.workspaceId!, 'board-a')).rejects.toThrow('Choose')
  })

  it('keeps read-only folders apart from editable ones, after them, and across a restart', async () => {
    const asked: boolean[] = []
    const open = () => createWorkspaceService({ root: path.join(root, 'device-cache'), homeDirectory: path.join(root, 'home'),
      chooseDirectory: async (readOnly) => { asked.push(readOnly); return workspace } })
    const instance = open()
    const reference = workspace
    await mkdir(path.join(reference, '.agents', 'skills', 'reference-skill'), { recursive: true })
    await writeFile(path.join(reference, '.agents', 'skills', 'reference-skill', 'SKILL.md'), '---\nname: reference-skill\ndescription: Not for agents\n---\n')
    await writeFile(path.join(reference, 'notes.md'), '# Notes')
    const alone = await instance.addBoardFolder('board-a', true)
    expect(alone.folders).toEqual([{ id: expect.any(String), name: 'chosen-project', readOnly: true }])
    await expect(instance.resolveWorkspaceRoots(alone.workspaceId, 'board-a')).resolves.toEqual({ editable: [], readOnly: [await realpath(reference)] })
    await expect(instance.skills('codex', alone.workspaceId)).resolves.toEqual([])
    await expect(instance.preview(alone.workspaceId!, 'notes.md', alone.folders[0].id)).resolves.toMatchObject({ content: '# Notes' })
    workspace = path.join(root, 'work')
    await mkdir(workspace)
    const both = await instance.addBoardFolder('board-a')
    expect(both.folders).toEqual([{ id: expect.any(String), name: 'work' }, alone.folders[0]])
    expect(asked).toEqual([true, false])
    instance.close()
    const reopened = open()
    await expect(reopened.boardFolders('board-a')).resolves.toEqual(both)
    await expect(reopened.resolveWorkspaceRoots(both.workspaceId, 'board-a')).resolves.toEqual({ editable: [await realpath(workspace)], readOnly: [await realpath(reference)] })
    reopened.close()
  })

  it('changes access only when the folder is chosen again, and revokes the earlier grant', async () => {
    const instance = service()
    const editable = await instance.addBoardFolder('board-a')
    const readOnly = await instance.addBoardFolder('board-a', true)
    expect(readOnly.folders).toEqual([{ id: expect.any(String), name: 'chosen-project', readOnly: true }])
    await expect(instance.resolveWorkspaceRoots(editable.workspaceId, 'board-a')).rejects.toThrow('Choose')
    await expect(instance.resolveWorkspaceRoots(readOnly.workspaceId, 'board-a')).resolves.toEqual({ editable: [], readOnly: [await realpath(workspace)] })
    await expect(instance.addBoardFolder('board-a', true)).resolves.toEqual(readOnly)
  })

  it.each([[false, true], [true, false]])('refuses a folder inside one with different access (outer read-only: %s, inner read-only: %s)', async (outer, inner) => {
    const instance = service()
    const parent = workspace
    const child = path.join(parent, 'inside')
    await mkdir(child)
    const first = await instance.addBoardFolder('board-a', outer)
    workspace = child
    await expect(instance.addBoardFolder('board-a', inner)).resolves.toEqual({ ...first, refused: 'overlap' })
    const second = await instance.addBoardFolder('board-b', inner)
    workspace = parent
    await expect(instance.addBoardFolder('board-b', outer)).resolves.toEqual({ ...second, refused: 'overlap' })
    await expect(instance.boardFolders('board-a')).resolves.toEqual(first)
    workspace = child
    await expect(instance.addBoardFolder('board-a', outer)).resolves.toMatchObject({ folders: [{ name: 'chosen-project' }, { name: 'inside' }] })
  })

  it.each([
    ['win32', 'C:\\Projects\\Site', 'D:\\Projects\\Site', 'other-drive'],
    ['win32', 'C:\\Projects\\Site', 'd:\\projects', 'other-drive'],
    ['win32', 'C:\\Projects\\Site', 'D:\\Projects\\Site old', undefined],
    ['win32', 'C:\\Projects\\Site', 'C:\\Projects', 'overlap'],
    ['win32', 'C:\\Projects\\Site', '\\\\nas\\share\\notes', 'network'],
    ['darwin', '/Projects/Site', '/Volumes/Backup/Projects/Site', undefined],
    ['darwin', '/Projects/Site', '/Projects/Site/docs', 'overlap'],
  ] as const)('on %s, with %s editable, answers a read-only %s with %s', (platform, editable, reference, answer) => {
    const folder = (at: string, inode: string, readOnly?: true) => ({ path: at, device: '1', inode, ...(readOnly ? { readOnly } : {}) })
    const work = folder(editable, '1')
    expect(folderRefusal(folder(reference, '2', true), [work], platform)).toBe(answer)
    if (answer !== 'network') expect(folderRefusal(work, [folder(reference, '2', true)], platform)).toBe(answer)
    expect(folderRefusal(folder(reference, '2'), [work], platform)).toBeUndefined()
    expect(folderRefusal(folder('/elsewhere', '1', true), [work], platform)).toBe('overlap')
  })

  it.runIf(process.platform === 'win32').for([true, false])('refuses an editable folder that reaches a read-only one through a network share of this computer (read-only inside: %s)', async (inside, context) => {
    const instance = service()
    const parent = await realpath(workspace)
    const child = path.join(parent, 'inside')
    await mkdir(child)
    if (!await sharesThisComputer()) return context.skip()
    workspace = inside ? child : parent
    const first = await instance.addBoardFolder('board-a', true)
    workspace = shared(inside ? parent : child)
    await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ ...first, refused: 'overlap' })
    workspace = shared(path.join(root, 'elsewhere'))
    await mkdir(workspace)
    await expect(instance.addBoardFolder('board-a')).resolves.toMatchObject({ folders: [{ name: 'elsewhere' }, { id: first.folders[0]!.id }] })
  })

  it.each([
    ['the same folder', ['5', '1'], ['5', '1'], 'overlap'],
    ['a share of a parent folder', ['7', '5', '1'], ['5'], 'overlap'],
    ['a share that starts inside', ['5', '1'], ['7'], 'hidden-share'],
    ['a separate folder in a share of the whole drive', ['5', '1'], ['9', '1'], undefined],
  ])('finds overlaps by what is on the disk: %s', (_name, reference, work, answer) => {
    const lineage = (ids: string[]) => ids.map(inode => ({ device: '1', inode }))
    expect(diskRefusal(lineage(reference), lineage(work))).toBe(answer)
    expect(diskRefusal(lineage(work), lineage(reference))).toBe(answer)
  })

  it('does not take the same number on another disk for the same folder', () => {
    expect(diskRefusal([{ device: '1', inode: '5' }, { device: '1', inode: '1' }], [{ device: '1', inode: '9' }, { device: '2', inode: '5' }, { device: '1', inode: '1' }])).toBeUndefined()
  })

  it('compares a share with a folder on a mounted volume by the top of that volume', () => {
    const mounted = [{ device: '2', inode: '5' }, { device: '2', inode: '1' }, { device: '1', inode: '1' }]
    expect(diskRefusal(mounted, [{ device: '2', inode: '9' }, { device: '2', inode: '1' }])).toBeUndefined()
  })

  it.each([
    ['C:\\docs', '1', '\\\\pc\\c\\work', '1', true],
    ['C:\\docs', '1', '\\\\nas\\work', '2', false],
    ['C:\\docs', '1', 'C:\\work', '1', false],
  ] as const)('looks at the disk only for a share on the same disk (%s on %s, %s on %s)', (left, leftDevice, right, rightDevice, answer) => {
    const [one, other] = [{ path: left, device: leftDevice }, { path: right, device: rightDevice }]
    expect(mayShareDisk(one, other)).toBe(answer)
    expect(mayShareDisk(other, one)).toBe(answer)
  })

  it.runIf(process.platform === 'win32')('refuses to switch a folder to read-only while a share of its parent is editable, whichever folder it is', async (context) => {
    if (!await sharesThisComputer()) return context.skip()
    const instance = service()
    const parent = await realpath(workspace)
    for (const name of ['first', 'group/second']) await mkdir(path.join(parent, name), { recursive: true })
    workspace = shared(path.join(parent, 'first'))
    await instance.addBoardFolder('board-a')
    workspace = shared(path.join(parent, 'group'))
    await instance.addBoardFolder('board-a')
    workspace = path.join(parent, 'group', 'second')
    const board = await instance.addBoardFolder('board-a')
    expect(board.folders).toHaveLength(3)
    await expect(instance.setBoardFolderAccess('board-a', board.folders[2]!.id, true)).resolves.toEqual({ ...board, refused: 'overlap' })
  })

  it.runIf(process.platform === 'win32')('still removes a folder from a saved Board that already has an overlap', async (context) => {
    const parent = await realpath(workspace)
    if (!await sharesThisComputer()) return context.skip()
    const info = await stat(shared(parent), { bigint: true })
    const open = () => createWorkspaceService({ root: path.join(root, 'device-cache'), homeDirectory: path.join(root, 'home'), chooseDirectory: async () => workspace })
    const instance = open()
    for (const [name, readOnly] of [['chosen-project/inside', true], ['other', false], ['spare', false]] as const) {
      workspace = path.join(root, name)
      await mkdir(workspace)
      await instance.addBoardFolder('board-a', readOnly)
    }
    instance.close()
    const file = path.join(root, 'device-cache', 'boards.json')
    const saved = JSON.parse(await readFile(file, 'utf8'))
    const other = saved.boards[0].folders.find((folder: SavedFolder) => folder.name === 'other')
    Object.assign(other, { path: shared(parent), device: String(info.dev), inode: String(info.ino), birthtime: String(info.birthtimeNs) })
    await writeFile(file, JSON.stringify(saved))
    const reopened = open()
    const spare = (await reopened.boardFolders('board-a')).folders.find(folder => folder.name === 'spare')!
    await expect(reopened.removeBoardFolder('board-a', spare.id)).resolves.toMatchObject({ folders: [{ name: 'other' }, { name: 'inside', readOnly: true }] })
    reopened.close()
  })

  type SavedFolder = Record<string, unknown>
  it.each([
    ['an unknown access value', (folder: SavedFolder) => ({ ...folder, readOnly: 'yes' })],
    ['a read-only folder inside an editable one', (_folder: SavedFolder, inside: SavedFolder) => inside],
  ])('grants nothing from saved folders with %s', async (_name, change) => {
    const instance = service()
    await instance.addBoardFolder('board-a')
    workspace = path.join(root, 'reference')
    await mkdir(workspace)
    const { workspaceId } = await instance.addBoardFolder('board-a', true)
    workspace = path.join(root, 'chosen-project', 'inside')
    await mkdir(workspace)
    await instance.addBoardFolder('board-b', true)
    instance.close()
    const file = path.join(root, 'device-cache', 'boards.json')
    const saved = JSON.parse(await readFile(file, 'utf8'))
    const [a, b] = ['board-a', 'board-b'].map(id => saved.boards.find((board: { ideaId: string }) => board.ideaId === id))
    a.folders[1] = change(a.folders[1], b.folders[0])
    await writeFile(file, JSON.stringify(saved))
    await expect(service().resolveWorkspaceRoots(workspaceId, 'board-a')).rejects.toThrow('Choose')
  })

  it('says whether the first folder can be edited, and revokes a read-only folder that was replaced', async () => {
    const instance = service()
    const { workspaceId } = await instance.addBoardFolder('board-a', true)
    await expect(instance.describe(workspaceId!)).resolves.toEqual({ id: workspaceId, name: 'chosen-project', readOnly: true })
    await rename(workspace, `${workspace}-old`)
    await mkdir(workspace)
    await expect(instance.resolveWorkspaceRoots(workspaceId, 'board-a')).rejects.toThrow('Choose')
  })

  describe('switching a folder between edit and read-only access', () => {
    const open = (confirmEditing?: (folder: string) => Promise<boolean>, beforeFolderChange?: () => void) => createWorkspaceService({
      root: path.join(root, 'device-cache'), homeDirectory: path.join(root, 'home'),
      chooseDirectory: async () => workspace, confirmEditing, beforeFolderChange,
    })

    it('removes edit access at once, and gives it back only after the user confirms', async () => {
      const confirmEditing = vi.fn(async () => false)
      const instance = open(confirmEditing)
      const editable = await instance.addBoardFolder('board-a')
      const id = editable.folders[0]!.id
      const readOnly = await instance.setBoardFolderAccess('board-a', id, true)
      expect(readOnly.folders).toEqual([{ id, name: 'chosen-project', readOnly: true }])
      expect(confirmEditing).not.toHaveBeenCalled()
      await expect(instance.resolveWorkspaceRoots(editable.workspaceId, 'board-a')).rejects.toThrow('Choose')
      await expect(instance.setBoardFolderAccess('board-a', id, false)).resolves.toEqual(readOnly)
      expect(confirmEditing).toHaveBeenCalledExactlyOnceWith(await realpath(workspace))
      confirmEditing.mockResolvedValue(true)
      const again = await instance.setBoardFolderAccess('board-a', id, false)
      expect(again.folders).toEqual(editable.folders)
      await expect(instance.resolveWorkspaceRoots(readOnly.workspaceId, 'board-a')).rejects.toThrow('Choose')
      await expect(instance.setBoardFolderAccess('board-a', id, false)).resolves.toEqual(again)
      expect(confirmEditing).toHaveBeenCalledTimes(2)
      instance.close()
      const reopened = open()
      await expect(reopened.boardFolders('board-a')).resolves.toEqual(again)
      const locked = await reopened.setBoardFolderAccess('board-a', id, true)
      await expect(reopened.setBoardFolderAccess('board-a', id, false)).resolves.toEqual(locked)
    })

    it('makes the next editable folder the main one', async () => {
      const instance = open()
      const first = (await instance.addBoardFolder('board-a')).folders[0]!
      workspace = path.join(root, 'second')
      await mkdir(workspace)
      await instance.addBoardFolder('board-a')
      const changed = await instance.setBoardFolderAccess('board-a', first.id, true)
      expect(changed.folders).toMatchObject([{ name: 'second' }, { name: 'chosen-project', readOnly: true }])
      await expect(instance.setBoardFolderAccess('board-b', first.id, true)).resolves.toEqual({ folders: [] })
    })

    it('refuses a switch that would overlap, without asking', async () => {
      const confirmEditing = vi.fn(async () => true)
      const instance = open(confirmEditing)
      const parent = (await instance.addBoardFolder('board-a', true)).folders[0]!
      workspace = path.join(workspace, 'inside')
      await mkdir(workspace)
      const both = await instance.addBoardFolder('board-a', true)
      await expect(instance.setBoardFolderAccess('board-a', parent.id, false)).resolves.toEqual({ ...both, refused: 'overlap' })
      expect(confirmEditing).not.toHaveBeenCalled()
    })

    it('grants nothing if the folder is replaced, or the Board loses it, before the user confirms', async () => {
      const answers: (() => void)[] = []
      const instance = open(() => new Promise(resolve => { answers.push(() => resolve(true)) }))
      const { folders: [folder] } = await instance.addBoardFolder('board-a', true)
      const late = instance.setBoardFolderAccess('board-a', folder!.id, false)
      await vi.waitFor(() => expect(answers).toHaveLength(1))
      await instance.removeBoardFolder('board-a', folder!.id)
      answers[0]!()
      await expect(late).resolves.toEqual({ folders: [] })
      const { folders: [added] } = await instance.addBoardFolder('board-a', true)
      const forgotten = instance.setBoardFolderAccess('board-a', added!.id, false)
      await vi.waitFor(() => expect(answers).toHaveLength(2))
      await instance.forgetBoardFolders('board-a')
      answers[1]!()
      await expect(forgotten).resolves.toEqual({ folders: [] })
      const { folders: [last] } = await instance.addBoardFolder('board-a', true)
      await rename(workspace, `${workspace}-old`)
      await mkdir(workspace)
      await expect(instance.setBoardFolderAccess('board-a', last!.id, false)).rejects.toThrow('Choose')
      expect(answers).toHaveLength(2)
    })

    it.each(['remove first', 'switch first'])('never skips the question when the overlap is removed at the same time (%s)', async (order) => {
      const confirmEditing = vi.fn(async () => false)
      const instance = open(confirmEditing)
      const parent = (await instance.addBoardFolder('board-a', true)).folders[0]!
      workspace = path.join(workspace, 'inside')
      await mkdir(workspace)
      const inside = (await instance.addBoardFolder('board-a', true)).folders.find(folder => folder.id !== parent.id)!
      const remove = () => instance.removeBoardFolder('board-a', inside.id)
      const change = () => instance.setBoardFolderAccess('board-a', parent.id, false)
      await Promise.all((order === 'remove first' ? [remove, change] : [change, remove]).map(start => start()))
      await expect(instance.boardFolders('board-a')).resolves.toMatchObject({ folders: [{ id: parent.id, readOnly: true }] })
    })

    it('adds no other folder while the user is asked, so the answer covers the folders they saw', async () => {
      const overlapping = vi.fn()
      const instance = open(async () => { await overlapping(); return true })
      const parent = (await instance.addBoardFolder('board-a', true)).folders[0]!
      overlapping.mockImplementation(async () => {
        workspace = path.join(workspace, 'inside')
        await mkdir(workspace)
        await instance.addBoardFolder('board-a', true)
      })
      const changed = await instance.setBoardFolderAccess('board-a', parent.id, false)
      expect(overlapping).toHaveBeenCalledOnce()
      expect(changed.folders).toEqual([{ id: parent.id, name: 'chosen-project' }])
    })

    it('grants nothing if another folder takes its place while the user is asked', async () => {
      const instance = open(async () => {
        await rename(workspace, `${workspace}-old`)
        await mkdir(workspace)
        return true
      })
      const { folders: [folder] } = await instance.addBoardFolder('board-a', true)
      const changed = await instance.setBoardFolderAccess('board-a', folder!.id, false)
      expect(changed.folders).toMatchObject([{ id: folder!.id, unavailable: true }])
      await expect(instance.resolveWorkspaceRoots(changed.workspaceId, 'board-a')).rejects.toThrow('Choose')
    })

    it('keeps the access while agents work', async () => {
      let busy = false
      const instance = open(async () => true, () => { if (busy) throw new Error('Busy') })
      const before = await instance.addBoardFolder('board-a', true)
      busy = true
      await expect(instance.setBoardFolderAccess('board-a', before.folders[0]!.id, false)).rejects.toThrow()
      await expect(instance.boardFolders('board-a')).resolves.toEqual(before)
    })
  })

  it('keeps cancellation and missing-folder removal safe without redirecting to replacements', async () => {
    let selection: string | null = workspace
    const instance = createWorkspaceService({ root: path.join(root, 'device-cache'), chooseDirectory: async () => selection,
      homeDirectory: path.join(root, 'home') })
    const first = await instance.addBoardFolder('board-a')
    selection = null
    await expect(instance.addBoardFolder('board-a')).resolves.toEqual(first)
    await rename(workspace, `${workspace}-old`)
    await mkdir(workspace)
    await expect(instance.boardFolders('board-a')).resolves.toEqual({
      workspaceId: first.workspaceId, folders: [{ ...first.folders[0], unavailable: true }],
    })
    await expect(instance.resolveWorkspaceRoots(first.workspaceId!, 'board-a')).rejects.toThrow('Choose')
    await expect(instance.describe(first.workspaceId!)).resolves.toBeNull()
    await expect(instance.removeBoardFolder('board-a', first.folders[0].id)).resolves.toEqual({ folders: [] })
  })

  it('previews explicit extra-root outputs but never searches extra folders for a relative filename', async () => {
    const instance = service()
    const primary = workspace
    await instance.addBoardFolder('board-a')
    workspace = path.join(root, 'extra')
    await mkdir(workspace)
    await writeFile(path.join(workspace, 'extra.md'), '# Extra output')
    await writeFile(path.join(workspace, 'report.md'), '# Extra report')
    await writeFile(path.join(primary, 'report.md'), '# Primary report')
    await mkdir(path.join(workspace, '.agents', 'skills', 'extra-skill'), { recursive: true })
    await writeFile(path.join(workspace, '.agents', 'skills', 'extra-skill', 'SKILL.md'), '---\nname: extra-skill\ndescription: Extra skill\n---\nPrivate instruction')
    const selected = await instance.addBoardFolder('board-a')
    await expect(instance.describe(selected.workspaceId!)).resolves.toEqual({ id: selected.workspaceId, name: 'chosen-project' })
    await expect(instance.preview(selected.workspaceId!, 'extra.md', selected.folders[0].id)).resolves.toBeNull()
    await expect(instance.preview(selected.workspaceId!, 'report.md', selected.folders[0].id)).resolves.toMatchObject({ content: '# Primary report' })
    await expect(instance.preview(selected.workspaceId!, 'report.md', selected.folders[1].id)).resolves.toMatchObject({ content: '# Extra report' })
    await expect(instance.preview(selected.workspaceId!, path.join(await realpath(primary), 'report.md'), selected.folders[1].id)).resolves.toBeNull()
    await expect(instance.preview(selected.workspaceId!, path.join(await realpath(workspace), 'extra.md'), selected.folders[1].id)).resolves.toMatchObject({ content: '# Extra output' })
    await expect(instance.preview(selected.workspaceId!, '../extra/extra.md', selected.folders[0].id)).resolves.toBeNull()
    await expect(instance.skills('codex', selected.workspaceId!)).resolves.toEqual([{ name: 'extra-skill', description: 'Extra skill' }])
    const next = await instance.removeBoardFolder('board-a', selected.folders[1].id)
    await expect(instance.preview(next.workspaceId!, path.join(workspace, 'extra.md'), selected.folders[1].id)).resolves.toBeNull()
    await expect(instance.preview(selected.workspaceId!, 'report.md', selected.folders[0].id)).resolves.toBeNull()
  })

  it('keeps deliverables bound to their folder when the next folder becomes cwd', async () => {
    const instance = service()
    await writeFile(path.join(workspace, 'report.md'), '# Original')
    const first = await instance.addBoardFolder('board-a')
    workspace = path.join(root, 'next project')
    await mkdir(workspace)
    await writeFile(path.join(workspace, 'report.md'), '# Different')
    const both = await instance.addBoardFolder('board-a')
    const promoted = await instance.removeBoardFolder('board-a', first.folders[0].id)
    await expect(instance.preview(promoted.workspaceId!, 'report.md', first.folders[0].id)).resolves.toBeNull()
    await expect(instance.preview(promoted.workspaceId!, 'report.md', both.folders[1].id)).resolves.toMatchObject({ content: '# Different' })
    await expect(instance.preview(both.workspaceId!, 'report.md', both.folders[1].id)).resolves.toBeNull()
  })

  it('deduplicates Board folder aliases and explicitly renews a replaced directory', async () => {
    const instance = service()
    const original = workspace
    const first = await instance.addBoardFolder('board-a')
    workspace = path.join(root, 'alias')
    await symlink(original, workspace, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(instance.addBoardFolder('board-a')).resolves.toEqual(first)
    workspace = original
    await rename(workspace, `${workspace}-old`)
    await mkdir(workspace)
    const renewed = await instance.addBoardFolder('board-a')
    expect(renewed.folders).toHaveLength(1)
    expect(renewed.folders[0].id).not.toBe(first.folders[0].id)
    expect(renewed.workspaceId).not.toBe(first.workspaceId)
    await expect(instance.resolveWorkspaceRoots(first.workspaceId!, 'board-a')).rejects.toThrow('Choose')
    await expect(instance.resolveWorkspaceRoots(renewed.workspaceId!, 'board-a')).resolves.toEqual({ editable: [await realpath(workspace)], readOnly: [] })
  })

  it('refuses home, home ancestors, volume roots and all Eido app-data overlaps', async () => {
    const home = path.join(root, 'home')
    const appData = path.join(root, 'app-data', 'Eido')
    const inside = path.join(appData, 'profiles')
    await mkdir(home)
    await mkdir(inside, { recursive: true })
    for (const selected of [home, root, path.parse(root).root, appData, inside, path.dirname(appData)]) {
      const instance = createWorkspaceService({
        chooseDirectory: async () => selected,
        homeDirectory: home,
        protectedDirectories: [appData],
      })
      await expect(instance.addBoardFolder('board-a')).resolves.toMatchObject({ refused: 'protected' })
    }
  })

  it('revalidates older bindings against current home and protected application directories', async () => {
    const first = service()
    const selected = await first.addBoardFolder('board-a')
    first.close()
    for (const boundaries of [
      { homeDirectory: workspace },
      { homeDirectory: path.join(workspace, 'future-home') },
      { protectedDirectories: [workspace] },
      { protectedDirectories: [root] },
      { protectedDirectories: [path.join(workspace, 'future-app-data')] },
    ]) {
      const reopened = createWorkspaceService({
        root: path.join(root, 'device-cache'), chooseDirectory: async () => workspace,
        homeDirectory: path.join(root, 'home'), ...boundaries,
      })
      await expect(reopened.resolveWorkspaceRoots(selected.workspaceId!, 'board-a')).rejects.toThrow('Choose a project folder')
      await expect(reopened.describe(selected.workspaceId!)).resolves.toBeNull()
      reopened.close()
    }
  })

  it('keeps independent Board grants usable beyond 128 Boards', async () => {
    const manifest = path.join(root, 'device-cache', 'boards.json')
    const initial = service()
    const first = await initial.addBoardFolder('board-a')
    initial.close()
    const saved = JSON.parse(await readFile(manifest, 'utf8'))
    const [{ folders: [folder] }] = saved.boards
    const others = Array.from({ length: 127 }, (_, index) => ({
      ideaId: `board-${index}`, workspaceId: randomUUID(), folders: [{ ...folder, id: randomUUID() }],
    }))
    await writeFile(manifest, JSON.stringify({ ...saved, boards: [...saved.boards, ...others] }))

    const instance = service()
    const last = await instance.addBoardFolder('board-127')
    await expect(instance.boardFolders('board-a')).resolves.toEqual(first)
    instance.close()
    const reopened = service()
    await expect(reopened.boardFolders('board-a')).resolves.toEqual(first)
    await expect(reopened.boardFolders('board-127')).resolves.toEqual(last)
    expect(JSON.parse(await readFile(manifest, 'utf8')).boards).toHaveLength(129)
  })

  it('reuses canonical folder identity when the picker selects an alias', async () => {
    const instance = service()
    const original = workspace
    const first = await instance.addBoardFolder('board-a')
    workspace = path.join(root, 'project-alias')
    await symlink(original, workspace, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(instance.addBoardFolder('board-a')).resolves.toEqual(first)
    expect(JSON.parse(await readFile(path.join(root, 'device-cache', 'boards.json'), 'utf8')).boards).toHaveLength(1)
    await expect(instance.resolveWorkspaceRoots(first.workspaceId!, 'board-a')).resolves.toEqual({ editable: [await realpath(original)], readOnly: [] })
  })

  it('canonicalizes picker and protected-directory aliases before checking the boundary', async () => {
    const home = path.join(root, 'home')
    const appData = path.join(root, 'app-data')
    const inside = path.join(appData, 'profiles')
    const homeAlias = path.join(root, 'home-alias')
    const appDataAlias = path.join(root, 'app-data-alias')
    await mkdir(home)
    await mkdir(inside, { recursive: true })
    await symlink(home, homeAlias, process.platform === 'win32' ? 'junction' : 'dir')
    await symlink(appData, appDataAlias, process.platform === 'win32' ? 'junction' : 'dir')
    for (const selected of [homeAlias, appDataAlias, inside]) {
      const instance = createWorkspaceService({
        chooseDirectory: async () => selected, homeDirectory: home,
        protectedDirectories: [appDataAlias],
      })
      await expect(instance.addBoardFolder('board-a')).resolves.toMatchObject({ refused: 'protected' })
    }
  })

  it('says so when the chosen folder cannot be used, and keeps the folders it had', async () => {
    let selection = workspace
    const instance = createWorkspaceService({ chooseDirectory: async () => selection, homeDirectory: path.join(root, 'home') })
    const first = await instance.addBoardFolder('board-a')
    await writeFile(path.join(root, 'notes.md'), 'made up')
    const unusual = path.join(root, 'back\\slash')
    if (process.platform !== 'win32') await mkdir(unusual)
    for (selection of [path.join(root, 'gone'), path.join(root, 'notes.md'), ...(process.platform === 'win32' ? [] : [unusual])]) {
      await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ ...first, refused: 'unusable' })
    }
    await expect(instance.boardFolders('board-a')).resolves.toEqual(first)
  })

  it('does not turn a canceled or closed picker into authority', async () => {
    let finish: (value: string | null) => void = () => undefined
    const picker = vi.fn(() => new Promise<string | null>((resolve) => { finish = resolve }))
    const instance = createWorkspaceService({ chooseDirectory: picker })
    const choosing = instance.addBoardFolder('board-a')
    await expect(instance.addBoardFolder('board-a')).resolves.toEqual({ folders: [] })
    expect(picker).toHaveBeenCalledTimes(1)
    instance.close()
    finish(workspace)
    await expect(choosing).rejects.toThrow('unavailable')
    const canceled = createWorkspaceService({ chooseDirectory: async () => null })
    await expect(canceled.addBoardFolder('board-a')).resolves.toEqual({ folders: [] })
  })

  it('previews only explicitly requested bounded project content', async () => {
    const instance = service()
    const selected = await instance.addBoardFolder('board-a')
    await writeFile(path.join(workspace, 'notes.md'), '# Synthetic note')
    await writeFile(path.join(workspace, 'page.html'), '<h1>Local page</h1>')
    await writeFile(path.join(workspace, 'code.ts'), 'export const value = 1')
    await expect(instance.preview(selected.workspaceId!, 'notes.md', selected.folders[0].id)).resolves.toEqual({ kind: 'markdown', content: '# Synthetic note', name: 'notes.md' })
    await expect(instance.preview(selected.workspaceId!, path.join(await realpath(workspace), 'page.html'), selected.folders[0].id)).resolves.toEqual({ kind: 'html', content: '<h1>Local page</h1>', name: 'page.html' })
    await expect(instance.preview(selected.workspaceId!, 'code.ts', selected.folders[0].id)).resolves.toMatchObject({ kind: 'text' })
  })

  describe('private Board files', () => {
    const files = () => createWorkspaceService({
      root: path.join(root, 'device-cache'), filesRoot: path.join(root, 'ai-files'),
      chooseDirectory: async () => workspace, homeDirectory: path.join(root, 'home'),
    })

    it('keeps each Board apart and removes only the deleted Board’s files', async () => {
      const current = files()
      const a = (await current.boardFilesDirectory('../../a'))!
      const b = (await current.boardFilesDirectory('b'))!
      expect(path.dirname(a)).toBe(await realpath(path.join(root, 'ai-files')))
      expect(a).not.toBe(b)
      if (process.platform !== 'win32') expect((await stat(a)).mode & 0o777).toBe(0o700)
      await writeFile(path.join(a, 'report.html'), '<h1>A</h1>')
      await writeFile(path.join(b, 'report.html'), '<h1>B</h1>')
      await expect(current.previewBoardFile('../../a', 'report.html')).resolves.toMatchObject({ name: 'report.html', content: '<h1>A</h1>' })
      await expect(current.previewBoardFile('never-used', 'report.html')).resolves.toBeNull()
      await current.forgetBoardFolders('../../a')
      await expect(current.previewBoardFile('../../a', 'report.html')).resolves.toBeNull()
      await expect(current.previewBoardFile('b', 'report.html')).resolves.toMatchObject({ content: '<h1>B</h1>' })
    })

    it('opens every page live, and shows its code only when that fails', async () => {
      const address = 'report://page'
      const showPage = vi.fn(async (_html: string) => address)
      const current = createWorkspaceService({
        root: path.join(root, 'device-cache'), filesRoot: path.join(root, 'ai-files'), showPage,
        chooseDirectory: async () => workspace, homeDirectory: path.join(root, 'home'),
      })
      const own = (await current.boardFilesDirectory('a'))!
      const content = '<h1>A</h1><script>draw()</script>'
      await writeFile(path.join(own, 'chart.html'), content)
      await writeFile(path.join(own, 'notes.md'), 'Use <script> here')
      const page = { kind: 'html', name: 'chart.html', content }
      await expect(current.previewBoardFile('a', 'chart.html')).resolves.toEqual({ ...page, address })
      await expect(current.previewBoardFile('a', 'notes.md')).resolves.not.toHaveProperty('address')
      expect(showPage.mock.calls.map(([html]) => html)).toEqual([content])
      showPage.mockRejectedValueOnce(Error('closed'))
      await expect(current.previewBoardFile('a', 'chart.html')).resolves.toEqual(page)

      await expect(current.showPage('<p>Answer</p>')).resolves.toBe(address)
      expect(showPage.mock.lastCall).toEqual(['<p>Answer</p>'])
      showPage.mockRejectedValueOnce(Error('closed'))
      await expect(current.showPage('<p>Answer</p>')).resolves.toBeNull()
      showPage.mockClear()
      current.close()
      await expect(current.showPage('<p>Answer</p>')).resolves.toBeNull()
      expect(showPage).not.toHaveBeenCalled()
    })

    it('gives a page only the files in this Board’s folders', async () => {
      const seen: Record<string, string | null> = {}
      const outside = path.join(await realpath(root), 'outside.png')
      const linked = await realpath(workspace)
      const showPage = vi.fn(async (_html: string, source?: ReportPageSource) => {
        const folder = path.dirname(source!.path)
        for (const file of [
          path.join(folder, 'logo.png'), path.join(folder, 'tokens.css'), path.join(folder, 'next.html'), path.join(folder, 'stated.html'), path.join(folder, 'script.html'), path.join(folder, 'old.html'), path.join(linked, 'app.js'),
          path.join(folder, 'gone.png'), path.join(folder, 'notes.md'), path.join(folder, '.hidden.png'),
          path.join(folder, 'credentials.js'), path.join(folder, 'folder.png'), path.join(folder, 'large.png'), outside,
        ]) {
          const asset = await source!.read(file, Infinity)
          seen[path.basename(file)] = asset && asset.mime + ' ' + asset.bytes.toString()
        }
        return 'report://page'
      })
      const current = createWorkspaceService({
        root: path.join(root, 'device-cache'), filesRoot: path.join(root, 'ai-files'), showPage,
        chooseDirectory: async () => workspace, homeDirectory: path.join(root, 'home'),
      })
      await current.addBoardFolder('a')
      const own = (await current.boardFilesDirectory('a'))!
      await writeFile(path.join(own, 'page.html'), '<img src="logo.png">')
      for (const file of ['logo.png', 'tokens.css', 'next.html', '.hidden.png', 'credentials.js', 'notes.md']) await writeFile(path.join(own, file), file)
      await writeFile(path.join(own, 'stated.html'), '<meta charset="utf-16">')
      await writeFile(path.join(own, 'script.html'), '<script charset="utf-8"></script>')
      await writeFile(path.join(own, 'old.html'), Buffer.from([0xe9, 0x21]))
      await writeFile(path.join(own, 'large.png'), Buffer.alloc(8 * 1024 * 1024 + 1))
      await mkdir(path.join(own, 'folder.png'))
      await writeFile(path.join(workspace, 'app.js'), 'app.js')
      await writeFile(outside, 'outside')
      await expect(current.previewBoardFile('a', 'page.html')).resolves.toMatchObject({ address: 'report://page' })
      expect(seen).toEqual({
        'logo.png': 'image/png logo.png', 'tokens.css': 'text/css tokens.css', 'next.html': 'text/html; charset=utf-8 next.html',
        'script.html': 'text/html; charset=utf-8 <script charset="utf-8"></script>',
        'stated.html': 'text/html <meta charset="utf-16">', 'old.html': 'text/html \ufffd!', 'app.js': 'text/javascript app.js',
        'gone.png': null, 'notes.md': null, '.hidden.png': null, 'credentials.js': null, 'folder.png': null, 'large.png': null, 'outside.png': null,
      })
    })

    it('finds linked files only inside this Board’s own folders', async () => {
      const current = files()
      const own = (await current.boardFilesDirectory('a'))!
      const other = (await current.boardFilesDirectory('b'))!
      const chosen = await current.addBoardFolder('a')
      await writeFile(path.join(own, 'my report.html'), 'ok')
      await writeFile(path.join(own, '.env'), 'secret')
      await writeFile(path.join(other, 'other.md'), 'other')
      await writeFile(path.join(root, 'outside.md'), 'outside')
      await writeFile(path.join(workspace, 'plan.md'), '# Plan')
      const own_ = { folderId: BOARD_FILES_ID, path: 'my report.html' }
      for (const target of ['my report.html', './my%20report.html', path.join(own, 'my report.html'), pathToFileURL(path.join(own, 'my report.html')).href]) {
        await expect(current.locate('a', target)).resolves.toEqual(own_)
      }
      await expect(current.locate('a', 'plan.md:12')).resolves.toEqual({ folderId: chosen.folders[0]!.id, path: 'plan.md' })
      if (process.platform !== 'win32') await symlink(path.join(root, 'outside.md'), path.join(own, 'link.md'))
      for (const target of ['../outside.md', path.join(root, 'outside.md'), path.join(other, 'other.md'), 'other.md', '.env', 'link.md', 'missing.md', 'https://example.org/plan.md', '%E0%A4%A',
        '/' + path.join(own, 'my report.html'), 'file:////' + path.join(own, 'my report.html').slice(1).replaceAll(' ', '%20'), '\\\\host\\share\\a.md', 'file://host/share/a.md']) {
        await expect(current.locate('a', target), target).resolves.toBeNull()
      }
      for (const target of ['../outside.md', path.join(root, 'outside.md'), '.env', 'link.md']) {
        await expect(current.previewBoardFile('a', target), target).resolves.toBeNull()
      }
    })

    it('opens only an ordinary file inside this Board’s own folders, and only pages in a browser', async () => {
      const openFile = vi.fn()
      const current = createWorkspaceService({
        root: path.join(root, 'device-cache'), filesRoot: path.join(root, 'ai-files'), openFile,
        chooseDirectory: async () => workspace, homeDirectory: path.join(root, 'home'),
      })
      const own = (await current.boardFilesDirectory('a'))!
      const chosen = (await current.addBoardFolder('a')).folders[0]!.id
      await mkdir(path.join(own, 'folder.html'))
      for (const file of ['report.html', 'OLD.HTM', 'run.command', 'link.webloc', 'notes.md', '.env']) await writeFile(path.join(own, file), 'ok')
      await writeFile(path.join(workspace, 'plan.html'), 'ok')
      await writeFile(path.join(root, 'outside.html'), 'outside')
      if (process.platform !== 'win32') await symlink(path.join(root, 'outside.html'), path.join(own, 'link.html'))
      await symlink(root, path.join(own, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
      const open = (file: string, mode: 'browser' | 'folder', folderId: string = BOARD_FILES_ID, board = 'a') =>
        current.openFile(board, { folderId, path: file }, mode)

      await expect(open('report.html', 'browser')).resolves.toBe(true)
      await expect(open('OLD.HTM', 'browser')).resolves.toBe(true)
      await expect(open('run.command', 'folder')).resolves.toBe(true)
      await expect(open('plan.html', 'folder', chosen)).resolves.toBe(true)
      await expect(open('plan.html', 'browser', chosen)).resolves.toBe(true)
      const plan = path.join(await realpath(workspace), 'plan.html')
      expect(openFile.mock.calls).toEqual([
        [path.join(own, 'report.html'), 'browser'], [path.join(own, 'OLD.HTM'), 'browser'],
        [path.join(own, 'run.command'), 'folder'], [plan, 'folder'], [plan, 'browser'],
      ])

      openFile.mockClear()
      for (const file of ['run.command', 'link.webloc', 'notes.md']) await expect(open(file, 'browser'), file).resolves.toBe(false)
      for (const file of ['../outside.html', path.join(root, 'outside.html'), 'link.html', 'escape/outside.html', 'folder.html', '.env', 'missing.html']) {
        for (const mode of ['browser', 'folder'] as const) await expect(open(file, mode), file).resolves.toBe(false)
      }
      await expect(open('plan.html', 'folder', chosen, 'b')).resolves.toBe(false)
      await current.removeBoardFolder('a', chosen)
      await expect(open('plan.html', 'folder', chosen)).resolves.toBe(false)
      expect(openFile).not.toHaveBeenCalled()
      openFile.mockRejectedValueOnce(new Error('No browser'))
      await expect(open('report.html', 'browser')).resolves.toBe(false)
      current.close()
      await expect(open('report.html', 'folder')).resolves.toBe(false)
    })

    it('waits for cancelled work before deleting its files', async () => {
      let finish!: () => void
      const current = createWorkspaceService({ filesRoot: path.join(root, 'ai-files'), chooseDirectory: async () => null,
        beforeFolderChange: () => new Promise<void>(resolve => { finish = resolve }) })
      const own = (await current.boardFilesDirectory('a'))!
      const deleting = current.forgetBoardFolders('a')
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      await expect(current.resolveWorkspaceRoots(undefined, 'a')).resolves.toEqual({ editable: [], readOnly: [] })
      await writeFile(path.join(own, 'late.md'), 'late')
      finish()
      await deleting
      await expect(stat(own)).rejects.toThrow()
    })

    it('refuses a private folder that was replaced by a link', async () => {
      if (process.platform === 'win32') return
      const current = files()
      const own = (await current.boardFilesDirectory('a'))!
      await rm(own, { recursive: true })
      await symlink(workspace, own)
      await writeFile(path.join(workspace, 'plan.md'), '# Plan')
      await expect(current.boardFilesDirectory('a')).resolves.toBeUndefined()
      await expect(current.previewBoardFile('a', 'plan.md')).resolves.toBeNull()
      await expect(current.locate('a', 'plan.md')).resolves.toBeNull()
    })
  })

  it('denies traversal, private names, symlinks, binary text and oversized files', async () => {
    const instance = service()
    const selected = await instance.addBoardFolder('board-a')
    await writeFile(path.join(root, 'outside.txt'), 'Outside')
    await writeFile(path.join(workspace, '.env'), 'Secret')
    await writeFile(path.join(workspace, 'credentials.json'), '{}')
    await writeFile(path.join(workspace, 'binary.txt'), Buffer.from([0, 1, 2]))
    await writeFile(path.join(workspace, 'huge.txt'), 'a'.repeat(1024 * 1024 + 1))
    if (process.platform !== 'win32') await symlink(path.join(root, 'outside.txt'), path.join(workspace, 'link.txt'))
    await symlink(root, path.join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    for (const file of ['../outside.txt', path.join(root, 'outside.txt'), '.env', 'credentials.json', 'binary.txt', 'huge.txt', 'link.txt', 'escape/outside.txt']) {
      await expect(instance.preview(selected.workspaceId!, file, selected.folders[0].id)).resolves.toBeNull()
    }
  })

  it('returns raster images and PDFs as typed data URLs and rejects fake formats', async () => {
    const instance = service()
    const selected = await instance.addBoardFolder('board-a')
    await writeFile(path.join(workspace, 'image.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]))
    await writeFile(path.join(workspace, 'file.pdf'), '%PDF-1.7\nSynthetic')
    await writeFile(path.join(workspace, 'fake.png'), '<script>not an image</script>')
    await writeFile(path.join(workspace, 'unsafe.svg'), '<svg/>')
    await expect(instance.preview(selected.workspaceId!, 'image.png', selected.folders[0].id)).resolves.toMatchObject({ kind: 'image', content: expect.stringMatching(/^data:image\/png;base64,/) })
    await expect(instance.preview(selected.workspaceId!, 'file.pdf', selected.folders[0].id)).resolves.toMatchObject({ kind: 'pdf', content: expect.stringMatching(/^data:application\/pdf;base64,/) })
    await expect(instance.preview(selected.workspaceId!, 'fake.png', selected.folders[0].id)).resolves.toBeNull()
    await expect(instance.preview(selected.workspaceId!, 'unsafe.svg', selected.folders[0].id)).resolves.toBeNull()
  })

  it('does not discover workspace skills for an unbound imported ID', async () => {
    await mkdir(path.join(workspace, '.agents', 'skills', 'sample'), { recursive: true })
    await writeFile(path.join(workspace, '.agents', 'skills', 'sample', 'SKILL.md'), '---\nname: sample\ndescription: Example\n---\nInstructions')
    const instance = service()
    await expect(instance.skills('codex', '00000000-0000-4000-8000-000000000000')).resolves.toEqual([])
    const selected = await instance.addBoardFolder('board-a')
    await expect(instance.skills('codex', selected.workspaceId!)).resolves.toEqual([{ name: 'sample', description: 'Example' }])
  })

  it.runIf(process.platform === 'win32')('previews Windows CLI paths with mixed separators and case', async () => {
    const instance = service()
    const selected = await instance.addBoardFolder('board-a')
    await mkdir(path.join(workspace, 'Generated Files'))
    await writeFile(path.join(workspace, 'Generated Files', 'Report.md'), '# Windows preview')
    const file = path.join(await realpath(workspace), 'Generated Files', 'Report.md')
    await expect(instance.preview(selected.workspaceId!, file.toUpperCase().replace(/\\/g, '/'), selected.folders[0].id)).resolves.toMatchObject({ kind: 'markdown', content: '# Windows preview' })
  })
})

describe('protected workspace path portability', () => {
  const home = 'C:\\Users\\Friend'
  const appData = 'C:\\Users\\Friend\\AppData\\Roaming\\Eido'
  it.each([
    'C:\\', 'D:\\', 'c:/users', 'c:/users/FRIEND',
    'c:/users/Friend/AppData', 'C:\\Users\\Friend\\AppData\\Roaming\\EIDO',
    'c:/users/friend/appdata/roaming/eido/profiles', '\\\\server\\share',
    '\\\\?\\C:\\',
  ])('refuses a Windows drive, share, home or application-data boundary: %s', (folder) => {
    expect(isProtectedWorkspacePath(folder, home, [appData], 'win32')).toBe(true)
  })

  it.each([
    'C:\\Users\\Friend\\Projects\\My Project', 'D:\\Projects\\Another',
    'C:\\Users\\Friend\\AppData\\Roaming\\Eido-other', 'C:\\Users\\Friend-other',
    '\\\\server\\share\\Project',
  ])('allows a Windows project folder without granting adjacent paths: %s', (folder) => {
    expect(isProtectedWorkspacePath(folder, home, [appData], 'win32')).toBe(false)
  })

  it('uses case-insensitive containment for protected network shares', () => {
    const protectedPath = '\\\\Server\\Share\\Eido'
    expect(isProtectedWorkspacePath('\\\\server\\share\\EIDO\\profiles', home, [protectedPath], 'win32')).toBe(true)
    expect(isProtectedWorkspacePath('\\\\SERVER\\SHARE', home, [protectedPath], 'win32')).toBe(true)
    expect(isProtectedWorkspacePath('\\\\Server\\Other\\Eido', home, [protectedPath], 'win32')).toBe(false)
  })
})
