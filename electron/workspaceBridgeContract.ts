import type { LocalHarnessId } from '../src/brain/aiProviderTypes'

export const WORKSPACE_BRIDGE_CHANNEL = 'eido:workspaces:v1' as const
export const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const BOARD_FILES_ID = '00000000-0000-4000-8000-000000000000' as const
const MAX_PAGE_LENGTH = 1024 * 1024
const PAGE_ADDRESS = /^report:\/\/page-[0-9a-f]{32}\//
export type WorkspaceDescription = Readonly<{ id: string; name: string; readOnly?: true }>
const FOLDER_REFUSALS = ['overlap', 'other-drive', 'network', 'hidden-share', 'protected', 'unchecked', 'silent', 'unusable'] as const
export type FolderRefusal = typeof FOLDER_REFUSALS[number]
export type BoardFolders = Readonly<{
  workspaceId?: string
  folders: readonly (WorkspaceDescription & { unavailable?: boolean; silent?: true; unchecked?: true })[]
  refused?: FolderRefusal
}>
export type WorkspaceRoots = Readonly<{ editable: readonly string[]; readOnly: readonly string[] }>
export type WorkspacePreview = Readonly<{
  kind: 'text' | 'markdown' | 'html' | 'image' | 'pdf'
  content: string
  name: string
  address?: string
}>
export type WorkspaceFileReference = Readonly<{ folderId: string; path: string }>
export type WorkspaceOpenMode = 'browser' | 'folder'
export type WorkspaceSkill = Readonly<{ name: string; description: string }>
export type WorkspaceRequest =
  | Readonly<{ version: 1; operation: 'describe'; id: string }>
  | Readonly<{ version: 1; operation: 'preview'; id: string; path: string; folderId: string }>
  | Readonly<{ version: 1; operation: 'previewBoardFile'; ideaId: string; path: string }>
  | Readonly<{ version: 1; operation: 'showPage'; content: string }>
  | Readonly<{ version: 1; operation: 'locate'; ideaId: string; target: string }>
  | Readonly<{ version: 1; operation: 'openFile'; ideaId: string; folderId: string; path: string; mode: WorkspaceOpenMode }>
  | Readonly<{ version: 1; operation: 'skills'; provider: LocalHarnessId; workspaceId?: string }>
  | Readonly<{ version: 1; operation: 'boardFolders' | 'addBoardFolder' | 'addReadOnlyBoardFolder' | 'forgetBoardFolders'; ideaId: string }>
  | Readonly<{ version: 1; operation: 'removeBoardFolder'; ideaId: string; folderId: string }>
  | Readonly<{ version: 1; operation: 'setBoardFolderAccess'; ideaId: string; folderId: string; readOnly: boolean }>

export type InstalledWorkspacesBridge = Readonly<{
  describe(id: string): Promise<WorkspaceDescription | null>
  preview(id: string, path: string, folderId: string): Promise<WorkspacePreview | null>
  previewBoardFile(ideaId: string, path: string): Promise<WorkspacePreview | null>
  showPage(content: string): Promise<string | null>
  locate(ideaId: string, target: string): Promise<WorkspaceFileReference | null>
  openFile(ideaId: string, file: WorkspaceFileReference, mode: WorkspaceOpenMode): Promise<boolean>
  skills(provider: LocalHarnessId, workspaceId?: string): Promise<readonly WorkspaceSkill[]>
  boardFolders(ideaId: string): Promise<BoardFolders>
  forgetBoardFolders(ideaId: string): Promise<BoardFolders>
  addBoardFolder(ideaId: string): Promise<BoardFolders>
  addReadOnlyBoardFolder(ideaId: string): Promise<BoardFolders>
  removeBoardFolder(ideaId: string, folderId: string): Promise<BoardFolders>
  setBoardFolderAccess(ideaId: string, folderId: string, readOnly: boolean): Promise<BoardFolders>
}>

export function assertWorkspaceRequest(value: unknown): WorkspaceRequest {
  if (!record(value) || value.version !== 1) return denied()
  switch (value.operation) {
    case 'boardFolders':
    case 'addBoardFolder':
    case 'addReadOnlyBoardFolder':
    case 'forgetBoardFolders':
      if (exact(value, ['version', 'operation', 'ideaId']) && validWorkspaceBoardId(value.ideaId)) return value as WorkspaceRequest
      break
    case 'removeBoardFolder':
      if (exact(value, ['version', 'operation', 'ideaId', 'folderId']) && validWorkspaceBoardId(value.ideaId)
        && validId(value.folderId)) return value as WorkspaceRequest
      break
    case 'setBoardFolderAccess':
      if (exact(value, ['version', 'operation', 'ideaId', 'folderId', 'readOnly']) && validWorkspaceBoardId(value.ideaId)
        && validId(value.folderId) && typeof value.readOnly === 'boolean') return value as WorkspaceRequest
      break
    case 'describe':
      if (exact(value, ['version', 'operation', 'id']) && validId(value.id)) return value as WorkspaceRequest
      break
    case 'preview':
      if (exact(value, ['version', 'operation', 'id', 'path', 'folderId']) && validId(value.id)
        && validId(value.folderId)
        && validPath(value.path)) return value as WorkspaceRequest
      break
    case 'previewBoardFile':
      if (exact(value, ['version', 'operation', 'ideaId', 'path']) && validWorkspaceBoardId(value.ideaId)
        && validPath(value.path)) return value as WorkspaceRequest
      break
    case 'showPage':
      if (exact(value, ['version', 'operation', 'content']) && typeof value.content === 'string'
        && value.content.length <= MAX_PAGE_LENGTH) return value as WorkspaceRequest
      break
    case 'locate':
      if (exact(value, ['version', 'operation', 'ideaId', 'target']) && validWorkspaceBoardId(value.ideaId)
        && validPath(value.target)) return value as WorkspaceRequest
      break
    case 'openFile':
      if (exact(value, ['version', 'operation', 'ideaId', 'folderId', 'path', 'mode']) && validWorkspaceBoardId(value.ideaId)
        && validId(value.folderId) && validPath(value.path)
        && (value.mode === 'browser' || value.mode === 'folder')) return value as WorkspaceRequest
      break
    case 'skills':
      if (exact(value, ['version', 'operation', 'provider', ...(value.workspaceId === undefined ? [] : ['workspaceId'])])
        && ['codex', 'claude-code', 'antigravity'].includes(value.provider as string)
        && (value.workspaceId === undefined || validId(value.workspaceId))) return value as WorkspaceRequest
  }
  return denied()
}

export function createInstalledWorkspacesBridge(
  invoke: (request: WorkspaceRequest) => Promise<unknown>,
): InstalledWorkspacesBridge {
  return Object.freeze({
    boardFolders: async (ideaId) => boardFolders(await invoke(assertWorkspaceRequest({ version: 1, operation: 'boardFolders', ideaId }))),
    forgetBoardFolders: async (ideaId) => boardFolders(await invoke(assertWorkspaceRequest({ version: 1, operation: 'forgetBoardFolders', ideaId }))),
    addBoardFolder: async (ideaId) => boardFolders(await invoke(assertWorkspaceRequest({ version: 1, operation: 'addBoardFolder', ideaId }))),
    addReadOnlyBoardFolder: async (ideaId) => boardFolders(await invoke(assertWorkspaceRequest({ version: 1, operation: 'addReadOnlyBoardFolder', ideaId }))),
    removeBoardFolder: async (ideaId, folderId) => boardFolders(await invoke(assertWorkspaceRequest({ version: 1, operation: 'removeBoardFolder', ideaId, folderId }))),
    setBoardFolderAccess: async (ideaId, folderId, readOnly) => boardFolders(await invoke(assertWorkspaceRequest({ version: 1, operation: 'setBoardFolderAccess', ideaId, folderId, readOnly }))),
    describe: async (id) => description(await invoke(assertWorkspaceRequest({ version: 1, operation: 'describe', id }))),
    preview: async (id, path, folderId) => filePreview(await invoke(assertWorkspaceRequest({ version: 1, operation: 'preview', id, path, folderId }))),
    previewBoardFile: async (ideaId, path) => filePreview(await invoke(assertWorkspaceRequest({ version: 1, operation: 'previewBoardFile', ideaId, path }))),
    showPage: async (content) => {
      const value = await invoke(assertWorkspaceRequest({ version: 1, operation: 'showPage', content }))
      return value === null || pageAddress(value) ? value : denied()
    },
    locate: async (ideaId, target) => {
      const value = await invoke(assertWorkspaceRequest({ version: 1, operation: 'locate', ideaId, target }))
      if (value === null) return null
      if (!record(value) || !exact(value, ['folderId', 'path']) || !validId(value.folderId) || !validPath(value.path)) return denied()
      return value as WorkspaceFileReference
    },
    openFile: async (ideaId, { folderId, path }, mode) => {
      const value = await invoke(assertWorkspaceRequest({ version: 1, operation: 'openFile', ideaId, folderId, path, mode }))
      return typeof value === 'boolean' ? value : denied()
    },
    skills: async (provider, workspaceId) => {
      const value = await invoke(assertWorkspaceRequest({
        version: 1, operation: 'skills', provider, ...(workspaceId ? { workspaceId } : {}),
      }))
      if (!Array.isArray(value) || value.length > 200
        || !value.every((entry) => record(entry) && exact(entry, ['name', 'description'])
          && typeof entry.name === 'string' && entry.name.length > 0 && entry.name.length <= 128
          && typeof entry.description === 'string' && entry.description.length <= 1024)) return denied()
      return value as WorkspaceSkill[]
    },
  })
}

function filePreview(value: unknown): WorkspacePreview | null {
  if (value === null) return null
  if (!record(value) || !exact(value, ['kind', 'content', 'name', ...(value.address === undefined ? [] : ['address'])])
    || !['text', 'markdown', 'html', 'image', 'pdf'].includes(value.kind as string)
    || typeof value.content !== 'string' || value.content.length > 12 * 1024 * 1024
    || (value.address !== undefined && (value.kind !== 'html' || !pageAddress(value.address)))
    || !validName(value.name)) return denied()
  return value as WorkspacePreview
}

function boardFolders(value: unknown): BoardFolders {
  if (!record(value) || !exact(value, ['folders', ...['workspaceId', 'refused'].filter(key => value[key] !== undefined)])
    || (value.refused !== undefined && !FOLDER_REFUSALS.includes(value.refused as FolderRefusal))
    || (value.workspaceId !== undefined && !validId(value.workspaceId)) || !Array.isArray(value.folders)
    || value.folders.some(folder => !record(folder)
      || !exact(folder, ['id', 'name', ...['readOnly', 'unavailable', 'silent', 'unchecked'].filter(key => folder[key] !== undefined)])
      || (folder.readOnly !== undefined && folder.readOnly !== true)
      || !validId(folder.id) || !validName(folder.name)
      || (folder.unavailable !== undefined && typeof folder.unavailable !== 'boolean')
      || (folder.silent !== undefined && !(folder.silent === true && folder.unavailable))
      || (folder.unchecked !== undefined && !(folder.unchecked === true && folder.silent)))
    || new Set(value.folders.map(folder => folder.id)).size !== value.folders.length
    || (value.folders.length > 0) !== (value.workspaceId !== undefined)) return denied()
  return value as BoardFolders
}

export function validWorkspaceBoardId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\0\r\n]/.test(value)
}

function description(value: unknown): WorkspaceDescription | null {
  if (value === null) return null
  if (!record(value) || !exact(value, ['id', 'name', ...(value.readOnly === undefined ? [] : ['readOnly'])])
    || (value.readOnly !== undefined && value.readOnly !== true) || !validId(value.id) || !validName(value.name)) return denied()
  return value as WorkspaceDescription
}

function validId(value: unknown): value is string { return typeof value === 'string' && WORKSPACE_ID.test(value) }
function validPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\0\r\n]/.test(value)
}
function pageAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 16_384 && PAGE_ADDRESS.test(value)
}
function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 && !/[\\/\0\r\n]/.test(value)
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',')
}
function denied(): never { throw new Error('Workspace bridge request or response was denied') }
