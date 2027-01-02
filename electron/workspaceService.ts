import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readFile, rename, rm, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import { Data, Effect, Option, Semaphore } from 'effect'
import type { LocalHarnessId } from '../src/brain/aiProviderTypes'
import { callsFailingAs, runRejectingUntagged } from '../src/shared/promiseBoundary'
import { BOARD_FILES_ID, WORKSPACE_ID, validWorkspaceBoardId, type BoardFolders, type FolderRefusal, type WorkspaceDescription, type WorkspaceFileReference, type WorkspaceOpenMode, type WorkspacePreview, type WorkspaceRoots, type WorkspaceSkill } from './workspaceBridgeContract'
import { discoverWorkspaceSkills } from './workspaceSkillCatalog'
import { NetworkSilent, lstat, networkComputer, realpath, stat } from './networkFiles'
import { resolveWorkspaceAssetPath, resolveWorkspacePreviewPath, sameWorkspacePath } from './workspacePaths'
import type { ReportAsset, ReportPageSource } from './reportPageAssets'

const DISK_LOOKUP_MS = 3_000
const MAX_TEXT_BYTES = 1024 * 1024
const MAX_BINARY_BYTES = 8 * 1024 * 1024
type Binding = WorkspaceDescription & Readonly<{ path: string; device: string; inode: string; birthtime: string }>
type FolderAccess = Pick<Binding, 'path' | 'device' | 'inode' | 'readOnly'>
type DiskEntry = Pick<Binding, 'device' | 'inode'>
type DiskFolder = DiskEntry & Pick<Binding, 'path'>
type FolderChange = (folders: readonly Binding[]) => readonly Binding[] | WorkspaceFolderRefused
type BoardBinding = Readonly<{ ideaId: string; workspaceId: string; folders: readonly Binding[] }>

class WorkspaceFolderRevoked extends Data.TaggedError('WorkspaceFolderRevoked') {
  override readonly message = 'Choose the workspace folder again'
}

class WorkspaceBoardUnavailable extends Data.TaggedError('WorkspaceBoardUnavailable') {
  override readonly message = 'Workspace Board is unavailable'
}

class WorkspaceFolderUnavailable extends Data.TaggedError('WorkspaceFolderUnavailable') {
  override readonly message = 'Workspace folder is unavailable'
}

class WorkspaceFolderProtected extends Data.TaggedError('WorkspaceFolderProtected') {
  override readonly message = 'Choose a project folder outside Eido app data, rather than your home folder or an entire drive.'
}

class WorkspaceFolderUnchecked extends Data.TaggedError('WorkspaceFolderUnchecked') {
  override readonly message = 'Eido could not compare this folder with your home folder and its own data'
}

class WorkspaceFolderRefused extends Data.TaggedError('WorkspaceFolderRefused')<{ reason: FolderRefusal }> {}

class WorkspaceFilesFailed extends Data.TaggedError('WorkspaceFilesFailed')<{ cause: unknown }> {}

class WorkspaceHostFailed extends Data.TaggedError('WorkspaceHostFailed')<{ cause: unknown }> {}

type WorkspaceFailure =
  | WorkspaceFolderRevoked
  | WorkspaceBoardUnavailable
  | WorkspaceFolderUnavailable
  | WorkspaceFolderProtected
  | WorkspaceFolderUnchecked
  | WorkspaceFolderRefused
  | WorkspaceFilesFailed
  | WorkspaceHostFailed

const files = callsFailingAs(WorkspaceFilesFailed)

const host = <A>(work: () => A | Promise<A>) => Effect.tryPromise({
  try: async () => work(),
  catch: (cause) => new WorkspaceHostFailed({ cause }),
})

export type WorkspaceService = Readonly<{
  describe(id: string): Promise<WorkspaceDescription | null>
  resolveWorkspaceRoots(id: string | undefined, ideaId: string): Promise<WorkspaceRoots>
  boardFolders(ideaId: string): Promise<BoardFolders>
  forgetBoardFolders(ideaId: string): Promise<BoardFolders>
  addBoardFolder(ideaId: string, readOnly?: boolean): Promise<BoardFolders>
  removeBoardFolder(ideaId: string, folderId: string): Promise<BoardFolders>
  setBoardFolderAccess(ideaId: string, folderId: string, readOnly: boolean): Promise<BoardFolders>
  preview(id: string, file: string, folderId: string): Promise<WorkspacePreview | null>
  boardFilesDirectory(ideaId: string): Promise<string | undefined>
  previewBoardFile(ideaId: string, file: string): Promise<WorkspacePreview | null>
  showPage(content: string): Promise<string | null>
  locate(ideaId: string, target: string): Promise<WorkspaceFileReference | null>
  openFile(ideaId: string, file: WorkspaceFileReference, mode: WorkspaceOpenMode): Promise<boolean>
  skills(provider: LocalHarnessId, id?: string): Promise<readonly WorkspaceSkill[]>
  close(): void
}>

export function createWorkspaceService(options: Readonly<{
  root?: string
  filesRoot?: string
  chooseDirectory(readOnly: boolean): Promise<string | null>
  confirmEditing?(folder: string): Promise<boolean>
  beforeFolderChange?(ideaId: string, deleting: boolean): void | Promise<unknown>
  openFile?(file: string, mode: WorkspaceOpenMode): void | Promise<void>
  showPage?(html: string, source?: ReportPageSource): Promise<string>
  homeDirectory?: string
  protectedDirectories?: readonly string[]
  diskLookupMs?: number
}>): WorkspaceService {
  const { diskLookupMs = DISK_LOOKUP_MS } = options
  const boards = new Map<string, BoardBinding>()
  const sets = new Map<string, BoardBinding>()
  const changes = Semaphore.makeUnsafe(1)
  let chooser: { ideaId: string; canceled: boolean } | undefined
  let closed = false
  const boardManifest = options.root && path.join(options.root, 'boards.json')

  const load = Effect.runSync(Effect.cached(Effect.map(readManifest(boardManifest), (stored) => {
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return
    const record = stored as Record<string, unknown>
    if (record.version !== 1 || !Array.isArray(record.boards) || Object.keys(record).sort().join(',') !== 'boards,version') return
    for (const candidate of record.boards) {
      if (!validBoardBinding(candidate) || boards.has(candidate.ideaId) || sets.has(candidate.workspaceId)) continue
      boards.set(candidate.ideaId, candidate)
      sets.set(candidate.workspaceId, candidate)
    }
  })))

  const save = Effect.fnUntraced(function* (value: unknown) {
    if (!options.root || !boardManifest) return
    const root = options.root
    const json = JSON.stringify(value)
    const temporary = path.join(root, `.boards-${randomUUID()}.tmp`)
    yield* files(() => mkdir(root, { recursive: true, mode: 0o700 }))
    yield* Effect.acquireUseRelease(
      files(() => open(temporary, 'wx', 0o600)),
      (handle) => Effect.andThen(files(() => handle.writeFile(json)), files(() => handle.sync())),
      (handle) => files(() => handle.close()),
    ).pipe(
      Effect.andThen(files(() => rename(temporary, boardManifest))),
      Effect.ensuring(Effect.ignore(files(() => rm(temporary, { force: true })))),
    )
  })

  const resolveBinding = Effect.fnUntraced(function* (binding: Binding) {
    const current = yield* inspectFolder(binding.path)
    if (!current || !sameWorkspacePath(current.path, binding.path) || current.device !== binding.device
      || current.inode !== binding.inode || current.birthtime !== binding.birthtime) {
      return yield* new WorkspaceFolderRevoked()
    }
    yield* assertAllowedFolder(current)
    return binding.path
  })

  const resolveSetRoots = Effect.fnUntraced(function* (id: string, ideaId?: string) {
    if (closed || !WORKSPACE_ID.test(id)) return yield* new WorkspaceFolderRevoked()
    yield* load
    const selected = sets.get(id)
    if (!selected || (ideaId !== undefined && selected.ideaId !== ideaId)) return yield* new WorkspaceFolderRevoked()
    const roots = yield* Effect.all({
      editable: Effect.forEach(selected.folders.filter((folder) => !folder.readOnly), resolveBinding, { concurrency: 'unbounded' }),
      readOnly: Effect.forEach(selected.folders.filter((folder) => folder.readOnly), resolveBinding, { concurrency: 'unbounded' }),
    }, { concurrency: 'unbounded' })
    if (closed || sets.get(id) !== selected) return yield* new WorkspaceFolderRevoked()
    return roots
  })

  const resolveWorkspaceRoots = Effect.fnUntraced(function* (id: string | undefined, ideaId: string) {
    if (!validWorkspaceBoardId(ideaId)) return yield* new WorkspaceBoardUnavailable()
    yield* changes.withPermit(Effect.void)
    if (id !== undefined) return yield* resolveSetRoots(id, ideaId)
    yield* load
    if (closed || boards.has(ideaId)) return yield* new WorkspaceFolderRevoked()
    return { editable: [], readOnly: [] }
  })

  function boardFilesPath(ideaId: string): string | undefined {
    if (closed || !options.filesRoot || !validWorkspaceBoardId(ideaId)) return undefined
    return path.join(options.filesRoot, `board-${createHash('sha256').update(ideaId).digest('hex').slice(0, 12)}`)
  }

  const shown = Effect.fnUntraced(function* (preview: WorkspacePreview | null, root: string, file: string, ideaId: string) {
    const { showPage } = options
    const page = resolveWorkspacePreviewPath(root, file)
    if (preview?.kind !== 'html' || !page || !showPage) return preview
    yield* load
    const allowed = boards.get(ideaId)
    const current = () => {
      const now = boards.get(ideaId)
      return !closed && (now === allowed || (!!now && (allowed?.folders ?? []).every((folder) => now.folders.includes(folder))))
    }
    const roots = [root, ...(yield* boardRoots(ideaId)).map((entry) => entry.root)]
    const read = async (asset: string, limit: number) => current()
      ? runRejectingUntagged(Effect.orElseSucceed(readAsset(roots, asset, limit), () => null)) : null
    const address = yield* Effect.orElseSucceed(host(() => showPage(preview.content, { path: page.absolute, read })), () => undefined)
    return address && current() ? { ...preview, address } : preview
  })

  const existingBoardFiles = Effect.fnUntraced(function* (ideaId: string) {
    const directory = boardFilesPath(ideaId)
    if (!directory) return undefined
    const info = yield* Effect.orElseSucceed(files(() => lstat(directory)), () => undefined)
    return info?.isDirectory() ? yield* files(() => realpath(directory)) : undefined
  })

  const boardRoots = Effect.fnUntraced(function* (ideaId: string) {
    yield* load
    const found = yield* Effect.forEach(boards.get(ideaId)?.folders ?? [], (binding) => Effect.match(resolveBinding(binding), {
      onSuccess: (root) => [{ id: binding.id, root }],
      onFailure: () => [],
    }), { concurrency: 'unbounded' })
    const roots = found.flat()
    const own = yield* existingBoardFiles(ideaId)
    if (own) roots.push({ id: BOARD_FILES_ID, root: own })
    return roots
  })

  const boardFolders = Effect.fnUntraced(function* (ideaId: string): Effect.fn.Return<BoardFolders, WorkspaceFailure> {
    if (closed || !validWorkspaceBoardId(ideaId)) return yield* new WorkspaceBoardUnavailable()
    yield* load
    const selected = boards.get(ideaId)
    if (!selected) return { folders: [] }
    const folders = yield* Effect.forEach(selected.folders, (binding) => Effect.match(resolveBinding(binding), {
      onSuccess: () => describeFolder(binding),
      onFailure: (failure) => ({ ...describeFolder(binding), unavailable: true as const, ...unanswered(failure) }),
    }), { concurrency: 'unbounded' })
    if (boards.get(ideaId) !== selected) return yield* boardFolders(ideaId)
    return { workspaceId: selected.workspaceId, folders }
  })

  const changeBoard = Effect.fnUntraced(function* (
    ideaId: string,
    change: FolderChange,
    deleting = false,
  ): Effect.fn.Return<{ stopped: Promise<unknown> | void | undefined; current: BoardFolders }, WorkspaceFailure | WorkspaceFolderRefused> {
    if (closed || !validWorkspaceBoardId(ideaId)) return yield* new WorkspaceBoardUnavailable()
    yield* changes.withPermit(load)
    const checked = boards.get(ideaId)
    const existing = checked?.folders ?? []
    const proposed = change(existing)
    const refused = proposed instanceof WorkspaceFolderRefused ? undefined
      : yield* refusalOnDisk(proposed.filter(folder => !existing.includes(folder)), proposed, diskLookupMs)
    const stopping = yield* changes.withPermit(Effect.gen(function* () {
      if (closed) return yield* new WorkspaceBoardUnavailable()
      const previous = boards.get(ideaId)
      if (previous !== checked) return undefined
      const before = previous?.folders ?? []
      const folders = change(before)
      if (folders instanceof WorkspaceFolderRefused) return yield* folders
      if (folders === before && !deleting) return { stopped: undefined }
      if (refused && folders !== before) return yield* new WorkspaceFolderRefused({ reason: refused })
      const stopping = yield* Effect.try({
        try: () => ({ stopped: options.beforeFolderChange?.(ideaId, deleting) }),
        catch: (cause) => new WorkspaceHostFailed({ cause }),
      })
      if (folders === before) return stopping
      const next: BoardBinding | undefined = folders.length ? { ideaId, workspaceId: randomUUID(), folders } : undefined
      const saved = new Map(boards)
      if (next) saved.set(ideaId, next)
      else saved.delete(ideaId)
      yield* save({ version: 1, boards: [...saved.values()] })
      if (previous) sets.delete(previous.workspaceId)
      if (next) { boards.set(ideaId, next); sets.set(next.workspaceId, next) }
      else boards.delete(ideaId)
      return stopping
    }))
    if (!stopping) return yield* changeBoard(ideaId, change, deleting)
    return { ...stopping, current: yield* boardFolders(ideaId) }
  })

  const forgetBoardFolders = Effect.fnUntraced(function* (ideaId: string) {
    if (chooser?.ideaId === ideaId) chooser.canceled = true
    const { stopped, current } = yield* changeBoard(ideaId, (folders) => folders.length ? [] : folders, true)
    const directory = boardFilesPath(ideaId)
    yield* host(() => stopped)
    if (directory) yield* Effect.ignore(files(() => rm(directory, { recursive: true, force: true })))
    return current
  })

  const pickFolder = Effect.fnUntraced(function* (readOnly: boolean): Effect.fn.Return<Binding | null, WorkspaceFailure> {
    const selected = yield* host(() => options.chooseDirectory(readOnly))
    if (closed || !selected) return null
    const folder = yield* inspectFolder(selected)
    if (closed) return null
    if (!folder) return yield* new WorkspaceFolderRefused({ reason: 'unusable' })
    yield* assertAllowedFolder(folder)
    const name = path.basename(folder.path)
    if (!name || name.length > 255 || /[\\/\0\r\n]/.test(name)) return yield* new WorkspaceFolderRefused({ reason: 'unusable' })
    return { ...folder, id: randomUUID(), name, ...(readOnly ? { readOnly: true as const } : {}) }
  })

  const changeAfterAsking = Effect.fnUntraced(function* (
    ideaId: string, ask: Effect.Effect<FolderChange | undefined, WorkspaceFailure>,
  ) {
    if (closed || !validWorkspaceBoardId(ideaId)) return yield* new WorkspaceBoardUnavailable()
    if (chooser) return yield* boardFolders(ideaId)
    const choosing = { ideaId, canceled: false }
    chooser = choosing
    const added = yield* Effect.gen(function* () {
      const change = yield* ask
      if (!change || choosing.canceled) return undefined
      return yield* changeBoard(ideaId, folders => choosing.canceled ? folders : change(folders))
    }).pipe(
      Effect.catchTags({
        WorkspaceFolderRefused: ({ reason }) => Effect.succeed(reason),
        WorkspaceFolderProtected: () => Effect.succeed('protected' as const),
        WorkspaceFolderUnchecked: () => Effect.succeed('unchecked' as const),
        WorkspaceFilesFailed: (failure) => isSilent(failure) ? Effect.succeed('silent' as const) : Effect.fail(failure),
      }),
      Effect.ensuring(Effect.sync(() => { chooser = undefined })),
    )
    if (typeof added === 'string') return { ...(yield* boardFolders(ideaId)), refused: added }
    return added ? added.current : yield* boardFolders(ideaId)
  })

  const addBoardFolder = (ideaId: string, readOnly: boolean) => changeAfterAsking(ideaId, Effect.map(
    pickFolder(readOnly), (folder) => folder ? (folders) => withFolder(folders, folder) : undefined,
  ))

  const setBoardFolderAccess = (ideaId: string, folderId: string, readOnly: boolean) => changeAfterAsking(ideaId, Effect.gen(function* () {
    yield* load
    const before = boards.get(ideaId)?.folders ?? []
    const folder = before.find(existing => existing.id === folderId)
    if (!folder || Boolean(folder.readOnly) === readOnly) return undefined
    const { readOnly: _access, ...editable } = folder
    const change: FolderChange = (folders) => folders.includes(folder)
      ? withFolder(folders, readOnly ? { ...editable, readOnly } : editable) : folders
    if (readOnly) return change
    const refusal = change(before)
    if (refusal instanceof WorkspaceFolderRefused) return yield* refusal
    const directory = yield* resolveBinding(folder)
    return (yield* host(() => options.confirmEditing?.(directory) ?? false)) ? change : undefined
  }))

  const removeBoardFolder = Effect.fnUntraced(function* (ideaId: string, folderId: string) {
    if (!WORKSPACE_ID.test(folderId)) return yield* new WorkspaceFolderUnavailable()
    const { current } = yield* changeBoard(ideaId, folders => folders.some(folder => folder.id === folderId)
      ? folders.filter(folder => folder.id !== folderId) : folders)
    return current
  })

  const describe = Effect.fnUntraced(function* (id: string) {
    yield* resolveSetRoots(id)
    const binding = sets.get(id)?.folders[0]
    return binding ? { ...describeFolder(binding), id } : null
  })

  const preview = Effect.fnUntraced(function* (id: string, file: string, folderId: string) {
    yield* load
    const selected = sets.get(id)
    const folder = selected?.folders.find(binding => binding.id === folderId)
    if (closed || !selected || !folder) return null
    const root = yield* resolveBinding(folder)
    if (closed || sets.get(id) !== selected) return null
    const result = yield* shown(yield* previewFile(root, file), root, file, selected.ideaId)
    return !closed && sets.get(id) === selected ? result : null
  })

  const boardFilesDirectory = Effect.fnUntraced(function* (ideaId: string) {
    const directory = boardFilesPath(ideaId)
    if (!directory) return undefined
    yield* files(() => mkdir(directory, { recursive: true, mode: 0o700 }))
    return yield* existingBoardFiles(ideaId)
  })

  const previewBoardFile = Effect.fnUntraced(function* (ideaId: string, file: string) {
    const root = yield* existingBoardFiles(ideaId)
    return root ? yield* shown(yield* previewFile(root, file), root, file, ideaId) : null
  })

  const locate = Effect.fnUntraced(function* (ideaId: string, target: string) {
    const file = linkedFile(target)
    if (closed || !file || !validWorkspaceBoardId(ideaId)) return null
    const roots = yield* boardRoots(ideaId)
    const requested = path.isAbsolute(file) ? yield* files(() => realpath(file)) : file
    for (const { id, root } of roots) {
      const match = resolveWorkspacePreviewPath(root, requested)
      if (!match) continue
      const info = yield* Effect.orElseSucceed(files(() => lstat(match.absolute)), () => undefined)
      if (info?.isFile()) return { folderId: id, path: match.parts.join('/') }
    }
    return null
  })

  const openFile = Effect.fnUntraced(function* (ideaId: string, file: WorkspaceFileReference, mode: WorkspaceOpenMode) {
    const openInHost = options.openFile
    if (closed || !openInHost || !validWorkspaceBoardId(ideaId)) return false
    yield* load
    const selected = boards.get(ideaId)
    const folder = selected?.folders.find(binding => binding.id === file.folderId)
    const root = file.folderId === BOARD_FILES_ID ? yield* existingBoardFiles(ideaId) : folder && (yield* resolveBinding(folder))
    const resolved = root && (yield* containedFile(root, file.path))
    if (!resolved || (mode === 'browser' && previewFormat(path.extname(resolved).toLowerCase())?.kind !== 'html')) return false
    if (closed || boards.get(ideaId) !== selected) return false
    yield* host(() => openInHost(resolved, mode))
    return true
  })

  const listSkills = Effect.fnUntraced(function* (provider: LocalHarnessId, id?: string) {
    yield* load
    const { editable } = id ? yield* resolveSetRoots(id) : { editable: [] }
    const roots = editable.length ? editable : [undefined]
    const selected = id ? sets.get(id) : undefined
    const skills = new Map<string, WorkspaceSkill>()
    for (const root of roots) {
      for (const skill of yield* files(() => discoverWorkspaceSkills(provider, root, options.homeDirectory))) {
        if (!skills.has(skill.name) && skills.size < 200) skills.set(skill.name, skill)
      }
    }
    return !closed && (!id || sets.get(id) === selected)
      ? [...skills.values()].sort((left, right) => left.name.localeCompare(right.name)) : []
  })

  const assertAllowedFolder = Effect.fnUntraced(function* (folder: Omit<Binding, 'id' | 'name'>) {
    const locate = (place: string) => networkComputer(place) && !networkComputer(folder.path)
      ? Effect.succeed(path.resolve(place)) : Effect.mapError(canonicalLocation(place), () => new WorkspaceFolderUnchecked())
    const home = yield* locate(options.homeDirectory ?? os.homedir())
    const protectedPaths = yield* Effect.forEach(
      [...(options.protectedDirectories ?? []), ...(options.root ? [options.root] : [])],
      locate, { concurrency: 'unbounded' },
    )
    if (isProtectedWorkspacePath(folder.path, home, protectedPaths)) return yield* new WorkspaceFolderProtected()
    const parent = yield* files(() => stat(path.dirname(folder.path), { bigint: true })).pipe(
      Effect.mapError(failure => isSilent(failure) ? failure : new WorkspaceFolderUnchecked()),
    )
    if (String(parent.dev) !== folder.device) return yield* new WorkspaceFolderProtected()
    yield* refuseProtectedOnDisk(folder, home, protectedPaths, diskLookupMs)
  })

  return Object.freeze({
    boardFolders: (ideaId) => runRejectingUntagged(boardFolders(ideaId)),
    forgetBoardFolders: (ideaId) => runRejectingUntagged(forgetBoardFolders(ideaId)),
    addBoardFolder: (ideaId, readOnly = false) => runRejectingUntagged(addBoardFolder(ideaId, readOnly)),
    removeBoardFolder: (ideaId, folderId) => runRejectingUntagged(removeBoardFolder(ideaId, folderId)),
    setBoardFolderAccess: (ideaId, folderId, readOnly) => runRejectingUntagged(setBoardFolderAccess(ideaId, folderId, readOnly)),
    describe: (id) => runRejectingUntagged(Effect.orElseSucceed(describe(id), () => null)),
    resolveWorkspaceRoots: (id, ideaId) => runRejectingUntagged(resolveWorkspaceRoots(id, ideaId)),
    preview: (id, file, folderId) => runRejectingUntagged(Effect.orElseSucceed(preview(id, file, folderId), () => null)),
    boardFilesDirectory: (ideaId) => runRejectingUntagged(boardFilesDirectory(ideaId)),
    showPage: async (content) => closed ? null : await options.showPage?.(content).catch(() => null) ?? null,
    previewBoardFile: (ideaId, file) => runRejectingUntagged(Effect.orElseSucceed(previewBoardFile(ideaId, file), () => null)),
    locate: (ideaId, target) => runRejectingUntagged(Effect.orElseSucceed(locate(ideaId, target), () => null)),
    openFile: (ideaId, file, mode) => runRejectingUntagged(Effect.orElseSucceed(openFile(ideaId, file, mode), () => false)),
    skills: (provider, id) => runRejectingUntagged(Effect.orElseSucceed(listSkills(provider, id), () => [])),
    close() { closed = true },
  })
}

function linkedFile(target: string): string | undefined {
  try {
    if (!/^file:/i.test(target) && /^[a-z][a-z0-9+.-]+:(?!\d)/i.test(target)) return undefined
    const file = /^file:/i.test(target) ? fileURLToPath(target.replace(/[?#].*$/, ''))
      : decodeURIComponent(target).replace(/#L?\d.*$/i, '').replace(/(\.[a-z0-9]+)(?::\d+){1,2}$/i, '$1').replace(/^\.\//, '')
    return /^[\\/]{2}/.test(file) ? undefined : file
  } catch { return undefined }
}

const readManifest = Effect.fnUntraced(function* (file: string | undefined) {
  if (!file) return undefined
  const info = yield* files(() => lstat(file))
  if (!info.isFile() || info.isSymbolicLink()) return undefined
  return yield* files(async (): Promise<unknown> => JSON.parse(await readFile(file, 'utf8')))
}, Effect.orElseSucceed(() => undefined))

function describeFolder({ id, name, readOnly }: Binding): BoardFolders['folders'][number] {
  return { id, name, ...(readOnly ? { readOnly } : {}) }
}

function withFolder(folders: readonly Binding[], folder: Binding): readonly Binding[] | WorkspaceFolderRefused {
  if (folders.some(existing => sameBinding(existing, folder) && existing.readOnly === folder.readOnly)) return folders
  const reason = folderRefusal(folder, folders.filter(existing => !sameWorkspacePath(existing.path, folder.path)))
  if (reason) return new WorkspaceFolderRefused({ reason })
  const old = folders.findIndex(existing => sameWorkspacePath(existing.path, folder.path))
  const next = old < 0 ? [...folders, folder] : folders.map((existing, index) => index === old ? folder : existing)
  return [...next.filter(existing => !existing.readOnly), ...next.filter(existing => existing.readOnly)]
}

function sameBinding(left: Binding, right: Binding): boolean {
  return sameWorkspacePath(left.path, right.path) && left.device === right.device
    && left.inode === right.inode && left.birthtime === right.birthtime
}

function validBoardBinding(value: unknown): value is BoardBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const folders = record.folders
  return Object.keys(record).sort().join(',') === 'folders,ideaId,workspaceId'
    && validWorkspaceBoardId(record.ideaId) && typeof record.workspaceId === 'string' && WORKSPACE_ID.test(record.workspaceId)
    && Array.isArray(folders) && folders.length > 0 && folders.every(validBinding)
    && new Set(folders.map(folder => folder.id)).size === folders.length
    && folders.every((folder, index) => !folders.slice(0, index).some(other => sameWorkspacePath(folder.path, other.path))
      && !folderRefusal(folder, folders.slice(0, index)))
}

function containsPath(directory: string, candidate: string, platform: NodeJS.Platform = process.platform): boolean {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const relative = paths.relative(directory, candidate)
  return !relative || (relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative))
}

export function folderRefusal(
  folder: FolderAccess, others: readonly FolderAccess[], platform: NodeJS.Platform = process.platform,
): FolderRefusal | undefined {
  if (folder.readOnly && platform === 'win32' && folder.path.startsWith('\\\\')) return 'network'
  const opposite = others.filter(other => other.readOnly !== folder.readOnly)
  const overlaps = (left: string, right: string) => containsPath(left, right, platform) || containsPath(right, left, platform)
  if (opposite.some(other => overlaps(other.path, folder.path)
    || (other.device === folder.device && other.inode === folder.inode))) return 'overlap'
  const withoutDrive = (directory: string) => directory.replace(/^[a-z]:/i, '')
  if (platform === 'win32' && opposite.some(other => overlaps(withoutDrive(other.path), withoutDrive(folder.path)))) return 'other-drive'
  return undefined
}

const isNetworkPath = (directory: string) => directory.startsWith('\\\\')

export function mayShareDisk(left: Pick<Binding, 'path' | 'device'>, right: Pick<Binding, 'path' | 'device'>): boolean {
  return left.device === right.device && isNetworkPath(left.path) !== isNetworkPath(right.path)
}

export function diskRefusal(left: readonly DiskEntry[], right: readonly DiskEntry[]): FolderRefusal | undefined {
  if (left.some(entry => sameEntry(entry, right[0]!)) || right.some(entry => sameEntry(entry, left[0]!))) return 'overlap'
  const highest = (lineage: readonly DiskEntry[]) => lineage.filter(entry => entry.device === lineage[0]!.device).at(-1)!
  return sameEntry(highest(left), highest(right)) ? undefined : 'hidden-share'
}

const sameEntry = (one: DiskEntry, other: DiskEntry) => one.device === other.device && one.inode === other.inode

function withParents(directory: string): string[] {
  const parent = path.dirname(directory)
  return parent === directory ? [directory] : [directory, ...withParents(parent)]
}

const entryOnDisk = (target: string): Effect.Effect<DiskEntry | null | undefined> => files(() => stat(target, { bigint: true })).pipe(
  Effect.map((info) => ({ device: String(info.dev), inode: String(info.ino) })),
  Effect.catch(({ cause }) => Effect.succeed((cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' ? null : undefined)),
)

const entriesOnDisk = Effect.fnUntraced(function* (directory: string, lookupMs: number): Effect.fn.Return<(DiskEntry | null)[] | undefined> {
  const entries: (DiskEntry | null)[] = []
  for (const target of withParents(directory)) {
    const entry = isNetworkPath(target)
      ? Option.getOrUndefined(yield* Effect.timeoutOption(entryOnDisk(target), lookupMs)) : yield* entryOnDisk(target)
    if (entry === undefined) return undefined
    entries.push(entry)
  }
  return entries
})

const lineageOnDisk = Effect.fnUntraced(function* (folder: DiskFolder, lookupMs: number): Effect.fn.Return<DiskEntry[] | undefined> {
  const entries = yield* entriesOnDisk(folder.path, lookupMs)
  const lineage = entries?.filter(entry => entry !== null)
  return lineage && lineage.length === entries?.length && sameEntry(lineage[0]!, folder) ? lineage : undefined
})

const refusalOnDisk = Effect.fnUntraced(function* (added: readonly Binding[], folders: readonly Binding[], lookupMs: number) {
  for (const folder of added) {
    for (const opposite of folders.filter(other => other.readOnly !== folder.readOnly && mayShareDisk(folder, other))) {
      const [left, right] = [yield* lineageOnDisk(folder, lookupMs), yield* lineageOnDisk(opposite, lookupMs)]
      const refused = left && right ? diskRefusal(left, right) : 'hidden-share'
      if (refused) return refused
    }
  }
  return undefined
})

const refuseProtectedOnDisk = Effect.fnUntraced(function* (
  folder: DiskFolder, home: string, protectedDirectories: readonly string[], lookupMs: number,
) {
  if (!isNetworkPath(folder.path)) return
  const local = [...new Set([home, ...protectedDirectories])].filter(directory => !isNetworkPath(directory))
  const places = [...new Set(local.flatMap(withParents))]
  const answers = yield* Effect.forEach(places, entryOnDisk, { concurrency: 'unbounded' })
  if (answers.includes(undefined)) return yield* new WorkspaceFolderUnchecked()
  const found = new Map(places.map((place, index) => [place, answers[index]]))
  const nearby = local.filter(directory => withParents(directory).some(place => found.get(place)?.device === folder.device))
  if (!nearby.length) return
  const contains = (directory: string) => withParents(directory).some((place) => {
    const entry = found.get(place)
    return entry && sameEntry(entry, folder)
  })
  if (nearby.some(contains)) return yield* new WorkspaceFolderProtected()
  const lineage = yield* lineageOnDisk(folder, lookupMs)
  if (!lineage) return yield* new WorkspaceFolderUnchecked()
  const isInside = (directory: string) => {
    const own = found.get(directory)
    return own && protectedDirectories.includes(directory) && lineage.some(entry => sameEntry(entry, own))
  }
  if (nearby.some(isInside)) return yield* new WorkspaceFolderProtected()
})

export function isProtectedWorkspacePath(
  folder: string, home: string, protectedDirectories: readonly string[], platform: NodeJS.Platform = process.platform,
): boolean {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const contains = (directory: string, candidate: string) => containsPath(directory, candidate, platform)
  return sameWorkspacePath(folder, paths.parse(folder).root, platform) || contains(folder, home)
    || protectedDirectories.some(directory => contains(folder, directory) || contains(directory, folder))
}

const isSilent = (failure: WorkspaceFailure) => failure._tag === 'WorkspaceFilesFailed' && failure.cause instanceof NetworkSilent

function unanswered(failure: WorkspaceFailure): Pick<BoardFolders['folders'][number], 'silent' | 'unchecked'> {
  if (failure._tag === 'WorkspaceFolderUnchecked') return { silent: true, unchecked: true }
  return isSilent(failure) ? { silent: true } : {}
}

const canonicalLocation = (candidate: string): Effect.Effect<string, WorkspaceFilesFailed> => files(() => realpath(candidate)).pipe(
  Effect.catch((failure) => {
    if (isSilent(failure)) return Effect.fail(failure)
    const parent = path.dirname(candidate)
    return parent === candidate
      ? Effect.succeed(path.resolve(candidate))
      : Effect.map(canonicalLocation(parent), (location) => path.join(location, path.basename(candidate)))
  }),
)

const inspectFolder = Effect.fnUntraced(function* (candidate: string) {
  if (!path.isAbsolute(candidate) || candidate.includes('\0')) return null
  const canonical = yield* files(() => realpath(candidate))
  const info = yield* files(() => stat(canonical, { bigint: true }))
  if (!info.isDirectory()) return null
  return { path: canonical, device: String(info.dev), inode: String(info.ino), birthtime: String(info.birthtimeNs) }
}, Effect.catch((failure) => isSilent(failure) ? Effect.fail(failure) : Effect.succeed(null)))

function validBinding(value: unknown): value is Binding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return Object.keys(record).sort().join(',') === ['birthtime', 'device', 'id', 'inode', 'name', 'path', ...(record.readOnly === undefined ? [] : ['readOnly'])].join(',')
    && (record.readOnly === undefined || record.readOnly === true)
    && typeof record.id === 'string' && WORKSPACE_ID.test(record.id)
    && typeof record.path === 'string' && path.isAbsolute(record.path) && !record.path.includes('\0')
    && typeof record.name === 'string' && record.name.length > 0 && record.name.length <= 255
    && !/[\\/\0\r\n]/.test(record.name)
    && typeof record.device === 'string' && /^\d+$/.test(record.device)
    && typeof record.inode === 'string' && /^\d+$/.test(record.inode)
    && typeof record.birthtime === 'string' && /^\d+$/.test(record.birthtime)
}

const containedFile = Effect.fnUntraced(function* (root: string, requested: string) {
  const resolved = resolveWorkspacePreviewPath(root, requested)
  return resolved && (yield* ordinaryFile(root, resolved.absolute))
})

const ordinaryFile = Effect.fnUntraced(function* (root: string, absolute: string) {
  const parts = path.relative(root, absolute).split(path.sep)
  let candidate = root
  for (const [index, part] of parts.entries()) {
    candidate = path.join(candidate, part)
    const info = yield* files(() => lstat(candidate))
    if (!(index < parts.length - 1 ? info.isDirectory() : info.isFile())) return null
  }
  return sameWorkspacePath(yield* files(() => realpath(absolute)), absolute) ? absolute : null
})

const statesCharset = (page: Buffer) => /<meta\b[^>]*\bcharset\s*=/i.test(page.toString('latin1', 0, 1_024))

const readAsset = Effect.fnUntraced(function* (roots: readonly string[], requested: string, limit: number): Effect.fn.Return<ReportAsset | null, WorkspaceFilesFailed> {
  const mime = ASSET_MIMES[path.extname(requested).toLowerCase()]
  if (!mime) return null
  for (const root of roots) {
    const resolved = resolveWorkspaceAssetPath(root, requested)
    const absolute = resolved && (yield* Effect.orElseSucceed(ordinaryFile(root, resolved), () => null))
    if (!absolute) continue
    const bytes = yield* Effect.acquireUseRelease(
      files(() => open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))),
      (handle) => readOrdinaryFile(handle, absolute, Math.min(limit, MAX_BINARY_BYTES)),
      (handle) => files(() => handle.close()),
    )
    return bytes && { mime: mime === 'text/html' && isUtf8(bytes) && !statesCharset(bytes) ? mime + '; charset=utf-8' : mime, bytes }
  }
  return null
})

const previewFile = Effect.fnUntraced(function* (root: string, requested: string) {
  const absolute = yield* containedFile(root, requested)
  const format = absolute && previewFormat(path.extname(absolute).toLowerCase())
  if (!absolute || !format) return null
  return yield* Effect.acquireUseRelease(
    files(() => open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))),
    (handle) => readPreview(handle, absolute, format),
    (handle) => files(() => handle.close()),
  )
})

const readOrdinaryFile = Effect.fnUntraced(function* (
  handle: FileHandle, absolute: string, limit: number,
): Effect.fn.Return<Buffer | null, WorkspaceFilesFailed> {
  const info = yield* files(() => handle.stat())
  if (!info.isFile() || info.size > limit) return null
  const bytes = Buffer.alloc(info.size + 1)
  let length = 0
  while (length < bytes.length) {
    const read = yield* files(() => handle.read(bytes, length, bytes.length - length, length))
    if (!read.bytesRead) break
    length += read.bytesRead
  }
  if (length > info.size || !sameWorkspacePath(yield* files(() => realpath(absolute)), absolute)) return null
  return bytes.subarray(0, length)
})

const readPreview = Effect.fnUntraced(function* (
  handle: FileHandle, absolute: string, format: PreviewFormat,
): Effect.fn.Return<WorkspacePreview | null, WorkspaceFilesFailed> {
  const binary = format.kind === 'image' || format.kind === 'pdf'
  const content = yield* readOrdinaryFile(handle, absolute, binary ? MAX_BINARY_BYTES : MAX_TEXT_BYTES)
  if (!content) return null
  const name = path.basename(absolute)
  if (binary) {
    if (!hasMagic(content, format.mime)) return null
    return { kind: format.kind, content: `data:${format.mime};base64,${content.toString('base64')}`, name }
  }
  if (content.includes(0)) return null
  const text = yield* Effect.try({
    try: () => new TextDecoder('utf-8', { fatal: true }).decode(content),
    catch: (cause) => new WorkspaceFilesFailed({ cause }),
  })
  return { kind: format.kind, content: text, name }
})

const ASSET_MIMES: Readonly<Record<string, string>> = {
  '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
}

type PreviewFormat = Readonly<{ kind: WorkspacePreview['kind']; mime: string }>

function previewFormat(extension: string): PreviewFormat | null {
  const imageMimes: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
  if (imageMimes[extension]) return { kind: 'image', mime: imageMimes[extension] }
  if (extension === '.pdf') return { kind: 'pdf', mime: 'application/pdf' }
  if (extension === '.md' || extension === '.markdown') return { kind: 'markdown', mime: 'text/plain' }
  if (extension === '.html' || extension === '.htm') return { kind: 'html', mime: 'text/html' }
  if (['.txt', '.log', '.csv', '.tsv', '.json', '.yaml', '.yml', '.toml', '.xml', '.js', '.jsx', '.ts', '.tsx', '.css', '.scss', '.py', '.rs', '.go', '.java', '.c', '.h', '.cpp', '.swift', '.kt', '.sh', '.sql', '.diff', '.patch'].includes(extension)) return { kind: 'text', mime: 'text/plain' }
  return null
}

function hasMagic(bytes: Buffer, mime: string): boolean {
  if (mime === 'application/pdf') return bytes.subarray(0, 5).toString() === '%PDF-'
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (mime === 'image/gif') return /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())
  return bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
}
