import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const network = vi.hoisted(() => ({ root: '', offline: new Set<string>(), held: [] as (() => void)[], most: 0, reading: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  const local = async (target: unknown) => {
    const [, computer, rest] = /^\\\\([^\\]+)\\share\\?(.*)$/.exec(String(target)) ?? []
    if (!computer) return String(target)
    if (network.offline.has(computer)) {
      await new Promise<void>(resolve => {
        network.held.push(resolve)
        network.most = Math.max(network.most, network.held.length)
      })
    }
    return `${network.root}\\${rest}`
  }
  const read = async <A>(target: string, work: (place: string) => Promise<A>) => {
    const place = await local(target)
    network.reading++
    try { return await work(place) } finally { network.reading-- }
  }
  return {
    ...actual,
    realpath: async (target: string) => {
      const found = await read(target, place => actual.realpath(place))
      return target.startsWith('\\\\') ? target : found
    },
    stat: (target: string, options?: Parameters<typeof actual.stat>[1]) => read(target, place => actual.stat(place, options)),
    lstat: (target: string) => read(target, place => actual.lstat(place)),
  }
})

describe.runIf(process.platform === 'win32')('Board folders on computers that do not answer', () => {
  let root: string
  let createWorkspaceService: typeof import('./workspaceService').createWorkspaceService
  beforeEach(async () => {
    vi.resetModules()
    ;({ createWorkspaceService } = await import('./workspaceService'))
    root = network.root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'eido-offline-')))
    network.most = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(async () => {
    network.offline.clear()
    release()
    vi.useRealTimers()
    await rm(root, { recursive: true, force: true })
  })
  const release = () => { for (const answer of network.held.splice(0)) answer() }
  const turns = async (count: number) => { for (let turn = 0; turn < count; turn++) await new Promise(resolve => setImmediate(resolve)) }
  async function giveUpWaiting(calls: number) {
    for (let quiet = 0; quiet < 20; quiet++) {
      await turns(1)
      if (network.reading || network.held.length < calls) quiet = 0
    }
    await vi.advanceTimersByTimeAsync(3_000)
  }

  async function open(boards: Record<string, readonly string[]>, chosen?: string) {
    const saved: { ideaId: string; workspaceId: string; folders: Record<string, string>[] }[] = []
    for (const [ideaId, places] of Object.entries(boards)) {
      const folders = []
      for (const [index, place] of places.entries()) {
        const name = `${ideaId}-${index}`
        await mkdir(path.join(root, name))
        const info = await stat(path.join(root, name), { bigint: true })
        folders.push({
          id: randomUUID(), name, path: place ? `\\\\${place}\\share\\${name}` : path.join(root, name),
          device: String(info.dev), inode: String(info.ino), birthtime: String(info.birthtimeNs),
        })
      }
      saved.push({ ideaId, workspaceId: randomUUID(), folders })
    }
    await mkdir(path.join(root, 'cache'))
    await writeFile(path.join(root, 'cache', 'boards.json'), JSON.stringify({ version: 1, boards: saved }))
    const instance = createWorkspaceService({
      root: path.join(root, 'cache'), homeDirectory: path.join(root, 'home'), chooseDirectory: async () => chosen ? path.join(root, chosen) : null,
    })
    return { instance, workspace: (ideaId: string) => saved.find(board => board.ideaId === ideaId)!.workspaceId }
  }

  it('shows them as unavailable after a short wait, and leaves other Boards and file work alone', async () => {
    const { instance, workspace } = await open({ away: ['one', 'two', 'three', 'four'], local: [''] })
    for (const name of ['one', 'two', 'three', 'four']) network.offline.add(name)
    const menu = instance.boardFolders('away')
    while (network.held.length < 2) await turns(1)
    await expect(instance.resolveWorkspaceRoots(workspace('local'), 'local')).resolves.toMatchObject({ editable: [path.join(root, 'local-0')] })
    await giveUpWaiting(2)
    expect((await menu).folders.map(folder => folder.unavailable)).toEqual([true, true, true, true])
    expect(network.most).toBe(2)
  })

  it('never confirms one for an agent, even if the right answer comes later', async () => {
    const { instance, workspace } = await open({ away: ['nas', ''] })
    network.offline.add('nas')
    const run = instance.resolveWorkspaceRoots(workspace('away'), 'away').then(() => 'confirmed', error => String(error.message))
    await giveUpWaiting(1)
    expect(await run).toBe('Choose the workspace folder again')
    await expect(instance.resolveWorkspaceRoots(workspace('away'), 'away')).rejects.toThrow('Choose')
    network.offline.clear()
    release()
    while ((await instance.boardFolders('away')).folders.some(folder => folder.unavailable)) await turns(1)
    expect(await run).toBe('Choose the workspace folder again')
    await expect(instance.resolveWorkspaceRoots(workspace('away'), 'away')).resolves.toMatchObject({ editable: [{}, {}] })
  })

  it('marks only the folders on the silent computer, and still adds a folder', async () => {
    const { instance } = await open({ away: ['nas', 'nas', 'working', ''] }, 'extra')
    await mkdir(path.join(root, 'extra'))
    network.offline.add('nas')
    const added = instance.addBoardFolder('away')
    await giveUpWaiting(1)
    expect((await added).folders.map(folder => folder.unavailable ?? folder.name)).toEqual([true, true, 'away-2', 'away-3', 'extra'])
    expect(JSON.parse(await readFile(path.join(root, 'cache', 'boards.json'), 'utf8')).boards[0].folders).toHaveLength(5)
    expect(network.most).toBe(1)
  })

  it('leaves a Board on a working network folder alone while other computers are silent', async () => {
    const { instance, workspace } = await open({ away: ['one', 'two', 'three'], shared: ['nas'] })
    await instance.boardFolders('shared')
    for (const name of ['one', 'two', 'three']) network.offline.add(name)
    const menu = instance.boardFolders('away')
    while (network.held.length < 2) await turns(1)
    await expect(instance.resolveWorkspaceRoots(workspace('shared'), 'shared')).resolves.toMatchObject({ editable: ['\\\\nas\\share\\shared-0'] })
    await giveUpWaiting(2)
    await expect(instance.resolveWorkspaceRoots(workspace('shared'), 'shared')).resolves.toMatchObject({ readOnly: [] })
    await menu
  })

  it.each(['realpath', 'stat', 'lstat'] as const)('stops waiting for %s on a silent computer', async (call) => {
    const calls = await import('./networkFiles')
    network.offline.add('nas')
    const answer = calls[call]('\\\\nas\\share\\work', { bigint: true }).then(() => 'answered', error => error instanceof calls.NetworkSilent)
    await giveUpWaiting(1)
    expect(await answer).toBe(true)
  })

  it('finds a file in a working folder after one short wait, not one for each silent computer', async () => {
    const { instance } = await open({ away: ['one', 'two', 'three', ''] })
    await writeFile(path.join(root, 'away-3', 'notes.md'), 'made up')
    for (const name of ['one', 'two', 'three']) network.offline.add(name)
    const found = instance.locate('away', 'notes.md')
    await giveUpWaiting(2)
    await expect(found).resolves.toMatchObject({ path: 'notes.md' })
  })

  it('does not guess where a protected folder is when its computer is silent', async () => {
    const { instance, workspace } = await open({ local: [''] })
    instance.close()
    const guarded = createWorkspaceService({
      root: path.join(root, 'cache'), homeDirectory: path.join(root, 'home'), protectedDirectories: ['\\\\nas\\share\\private'], chooseDirectory: async () => null,
    })
    network.offline.add('nas')
    const run = guarded.resolveWorkspaceRoots(workspace('local'), 'local').then(() => 'confirmed', () => 'refused')
    await giveUpWaiting(1)
    expect(await run).toBe('refused')
  })
})
