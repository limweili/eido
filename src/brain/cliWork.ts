import type { AiHarnessActivity, AiHarnessPermission } from '../../electron/aiHarnessBridgeContract'
import { BOARD_FILES_ID, type WorkspaceOpenMode, type WorkspacePreview } from '../../electron/workspaceBridgeContract'

export const CLI_WORK_LIMITS = { runs: 64, entries: 80, label: 1200, path: 2048 } as const

export type CliWorkEntry = AiHarnessActivity & Readonly<{
  id: number
}>

export type CliWorkFileReference = Readonly<{ folderId: string; path: string }>
type ReportedFile = Readonly<{ rootIndex: number; path: string }>

export type CliWorkSnapshot = Readonly<{
  provider: string
  workspaceId?: string
  status: 'running' | 'done' | 'stopped' | 'failed' | 'still-running'
  startedAt: number
  finishedAt?: number
  entries: readonly CliWorkEntry[]
  files: readonly ReportedFile[]
  permissions: readonly AiHarnessPermission[]
  total: number
  omitted: number
}>

type AnswerPermission = (permissionId: string, allow: boolean) => void

const runs = new Map<string, { token: symbol; snapshot: CliWorkSnapshot; answer?: AnswerPermission }>()
const listeners = new Map<string, Set<() => void>>()

const workspaceListeners = new Set<() => void>()

export function subscribeWorkingFolders(listener: () => void): () => void {
  workspaceListeners.add(listener)
  return () => { workspaceListeners.delete(listener) }
}

export function workingInFolder(workspaceId: string): number {
  let count = 0
  for (const { snapshot } of runs.values()) {
    if (snapshot.workspaceId === workspaceId && snapshot.status === 'running') count++
  }
  return count
}

const finished = new Set<string>()

function notify(key: string): void {
  listeners.get(key)?.forEach(listener => listener())
}

export function getCliWork(key: string): CliWorkSnapshot | undefined {
  return runs.get(key)?.snapshot
}

export function subscribeCliWork(key: string, listener: () => void): () => void {
  let subscriptions = listeners.get(key)
  if (!subscriptions) {
    subscriptions = new Set()
    listeners.set(key, subscriptions)
  }
  subscriptions.add(listener)
  return () => {
    subscriptions.delete(listener)
    if (!subscriptions.size) listeners.delete(key)
  }
}

export function answerCliWork(key: string, permissionId: string, allow: boolean): void {
  const run = runs.get(key)
  if (run?.snapshot.permissions.some(({ id }) => id === permissionId)) run.answer?.(permissionId, allow)
}

export function startCliWork(key: string, provider: string, workspaceId?: string): {
  activity: (activity: AiHarnessActivity) => void
  permissions: (permissions: readonly AiHarnessPermission[], answer: AnswerPermission) => void
  finish: (status: Exclude<CliWorkSnapshot['status'], 'running'>, stillRunning?: boolean) => void
} {
  const token = Symbol(key)
  const previousFolder = runs.get(key)?.snapshot.workspaceId
  finished.delete(key)
  runs.delete(key)
  runs.set(key, {
    token,
    snapshot: { provider, workspaceId, status: 'running', startedAt: Date.now(), entries: [], files: [], permissions: [], total: 0, omitted: 0 },
  })
  if (workspaceId || previousFolder) workspaceListeners.forEach(listener => listener())
  notify(key)

  return {
    activity(activity) {
      const run = runs.get(key)
      if (run?.token !== token || run.snapshot.status !== 'running') return
      const label = activity.label.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, CLI_WORK_LIMITS.label)
      if (!label) return
      const before = run.snapshot
      const entries = [...before.entries]
      const known = activity.step === undefined ? -1 : entries.findIndex(entry => entry.step === activity.step)
      const path = activity.path?.slice(0, CLI_WORK_LIMITS.path) ?? entries[known]?.path
      const rootIndex = activity.rootIndex ?? entries[known]?.rootIndex ?? 0
      const detail = activity.detail ?? entries[known]?.detail
      const entry = { kind: activity.kind, label, path, rootIndex, detail, step: activity.step }
      if (known >= 0) entries[known] = { ...entry, id: entries[known].id }
      else entries.push({ ...entry, id: before.total + 1 })
      const omitted = before.omitted + (entries.length > CLI_WORK_LIMITS.entries ? 1 : 0)
      if (entries.length > CLI_WORK_LIMITS.entries) entries.shift()
      const files = safeCliWorkPath(path) && Number.isSafeInteger(rootIndex) && rootIndex >= 0
        && cliWorkWritesFile(activity) && !before.files.some(file => file.path === path && file.rootIndex === rootIndex)
        ? [...before.files, { path, rootIndex }].slice(-CLI_WORK_LIMITS.entries) : before.files
      run.snapshot = { ...before, entries, files, total: before.total + (known < 0 ? 1 : 0), omitted }
      notify(key)
    },
    permissions(permissions, answer) {
      const run = runs.get(key)
      if (run?.token !== token || run.snapshot.status !== 'running') return
      run.answer = answer
      run.snapshot = { ...run.snapshot, permissions }
      notify(key)
    },
    finish(status, stillRunning = false) {
      const run = runs.get(key)
      if (run?.token !== token || run.snapshot.status !== 'running') return
      const entries = status === 'done' && run.snapshot.entries[run.snapshot.entries.length - 1]?.kind === 'progress'
        ? run.snapshot.entries.slice(0, -1) : run.snapshot.entries
      run.snapshot = { ...run.snapshot, entries, permissions: [], status: stillRunning ? 'still-running' : status, finishedAt: Date.now() }
      notify(key)
      if (workspaceId) workspaceListeners.forEach(listener => listener())
      finished.add(key)
      if (finished.size > CLI_WORK_LIMITS.runs) {
        const oldest = finished.values().next().value!
        finished.delete(oldest)
        runs.delete(oldest)
        notify(oldest)
      }
    },
  }
}

export function safeCliWorkPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= 512
    && !/[\\:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(path)
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..')
}

export function validCliWorkFileReferences(value: unknown): CliWorkFileReference[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, CLI_WORK_LIMITS.entries).filter((file): file is CliWorkFileReference =>
    file && typeof file === 'object' && typeof file.folderId === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(file.folderId)
    && safeCliWorkPath(file.path)).map(({ folderId, path }) => ({ folderId, path }))
}

export async function captureCliWorkFiles(key: string, ideaId: string | null): Promise<CliWorkFileReference[]> {
  const work = getCliWork(key)
  if (!ideaId || !work?.files.length || typeof window === 'undefined') return []
  if (!work.workspaceId) return validCliWorkFileReferences(work.files.map(({ path }) => ({ folderId: BOARD_FILES_ID, path })))
  try {
    const current = await window.eidoWorkspaces?.boardFolders?.(ideaId)
    if (!current?.workspaceId || current.workspaceId !== work.workspaceId) return []
    const editable = current.folders.filter(folder => !folder.readOnly)
    const roots = editable.length ? editable : [{ id: BOARD_FILES_ID, unavailable: false }]
    return validCliWorkFileReferences(work.files.flatMap(file => {
      const folder = roots[file.rootIndex]
      return folder && !folder.unavailable ? [{ folderId: folder.id, path: file.path }] : []
    }))
  } catch { return [] }
}

export async function previewCliWorkFile(ideaId: string | null | undefined, reference: CliWorkFileReference): Promise<WorkspacePreview | null> {
  if (!ideaId || !validCliWorkFileReferences([reference]).length || typeof window === 'undefined') return null
  const bridge = window.eidoWorkspaces
  if (reference.folderId === BOARD_FILES_ID) return await bridge?.previewBoardFile(ideaId, reference.path) ?? null
  const current = await bridge?.boardFolders?.(ideaId)
  if (!bridge || !current?.workspaceId || !current.folders.some(folder => folder.id === reference.folderId && !folder.unavailable)) return null
  return bridge.preview(current.workspaceId, reference.path, reference.folderId)
}

export async function openCliWorkFile(ideaId: string | null | undefined, reference: CliWorkFileReference, mode: WorkspaceOpenMode): Promise<boolean> {
  return !!ideaId && await window.eidoWorkspaces?.openFile(ideaId, reference, mode).catch(() => false) === true
}

export async function locateCliWorkFile(ideaId: string | null | undefined, target: string): Promise<CliWorkFileReference | null> {
  if (!ideaId || typeof window === 'undefined') return null
  const [reference] = validCliWorkFileReferences([await window.eidoWorkspaces?.locate(ideaId, target)])
  return reference ?? null
}

export type CliWorkActivity = 'read' | 'write' | 'edit' | 'search-files' | 'search-web' | 'read-web'
  | 'command' | 'tool' | 'skill' | 'delegate' | 'compaction' | 'plan' | 'progress'

export function cliWorkActivity(entry: AiHarnessActivity): CliWorkActivity {
  switch (entry.kind) {
    case 'file': return /^(writing|write|wrote|creating|created)\b/i.test(entry.label) ? 'write' : 'read'
    case 'edit': return 'edit'
    case 'search': return /reading|fetch/i.test(entry.label) ? 'read-web' : /web/i.test(entry.label) ? 'search-web' : 'search-files'
    case 'tool': return /delegat/i.test(entry.label) ? 'delegate' : /skill/i.test(entry.label) ? 'skill' : 'tool'
    case 'progress': return /plan/i.test(entry.label) ? 'plan' : 'progress'
    default: return entry.kind
  }
}

export function cliWorkWritesFile(entry: AiHarnessActivity): boolean {
  return entry.kind === 'edit' || cliWorkActivity(entry) === 'write'
}

const activityCopy: Record<CliWorkActivity, readonly [string, string]> = {
  read: ['Reading a file', 'Read a file'], write: ['Writing a file', 'Wrote a file'], edit: ['Editing a file', 'Edited a file'],
  'search-files': ['Searching files', 'Searched files'], 'search-web': ['Searching the web', 'Searched the web'],
  'read-web': ['Reading', 'Read'], command: ['Running', 'Ran'],
  tool: ['Using', 'Used'], skill: ['Using the skill', 'Used the skill'],
  delegate: ['Asking a helper', 'Asked a helper'],
  compaction: ['Compacting conversation', 'Compacted conversation'], plan: ['Updating plan', 'Updated plan'],
  progress: ['Working', 'Worked'],
}
const unnamed: Partial<Record<CliWorkActivity, string>> = { 'read-web': ' a web page', command: ' a command', tool: ' a tool' }

export function cliWorkStep(entry: AiHarnessActivity, live = false): { action: string; subject?: string } {
  const activity = cliWorkActivity(entry)
  const action = activityCopy[activity][live ? 0 : 1]
  if (entry.path && (activity === 'read' || activity === 'write' || activity === 'edit')) {
    return { action: action.replace(' a file', ''), subject: entry.path.split(/[\\/]/).pop() }
  }
  return entry.detail && /[\p{L}\p{N}]/u.test(entry.detail) ? { action, subject: entry.detail }
    : { action: action + (unnamed[activity] ?? '') }
}

export function cliWorkActivityLabel(entry: AiHarnessActivity, live = false): string {
  const { action, subject } = cliWorkStep(entry, live)
  return entry.path && subject ? action + ' ' + subject : action
}

export function cliWorkDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
}
