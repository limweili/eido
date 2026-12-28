import { forwardRef, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef } from 'react'
import { BookOpen, ChevronDown, Folder, FolderPlus, TriangleAlert, X } from 'lucide-react'
import { Button, IconButton, Popover, Toggle, Tooltip } from '../ui/primitives'
import type { BoardFolders, FolderRefusal } from '../../electron/workspaceBridgeContract'
import { subscribeWorkingFolders, workingInFolder } from '../brain/cliWork'
import { changeBoardFolders, useBoardFolderControl } from './useBoardFolders'
import './BoardFolders.css'

const FolderTrigger = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof Button> & { hint: string }>(
  function FolderTrigger({ hint, ...props }, ref) {
    return <Tooltip content={hint}><Button ref={ref} {...props} /></Tooltip>
  },
)

const REFUSALS: Record<FolderRefusal, string> = {
  overlap: 'A read-only folder can’t be inside an editable folder, or contain one.',
  'other-drive': 'A read-only folder can’t have the same path as an editable folder on another drive.',
  'hidden-share': 'Eido can’t tell if a network folder overlaps a read-only folder. Remove any missing folder first, or choose the folder by its path on this computer.',
  network: 'AI tools can’t read a network folder as read-only. Copy it to this computer first.',
  protected: 'Choose a project folder, not your home folder, a whole drive or share, or Eido’s own data.',
  unchecked: 'Eido couldn’t compare this folder with your home folder and its own data, so nothing changed. Check that you can open the folders that contain it. If your home folder or Eido’s data is on a network computer, check that it is on. If the folder is on this computer, choose it by its path here.',
  silent: 'Eido couldn’t reach that folder, so nothing changed. Check that its computer or drive is on and connected, and that the folder is still shared.',
  unusable: 'Eido couldn’t use that folder, so nothing changed. Check that it still exists and that you can open it, or choose another one.',
}

function folderStatus({ unchecked, silent, unavailable, readOnly }: BoardFolders['folders'][number]): string {
  if (unchecked) return 'Not checked'
  if (silent) return 'Not reachable'
  if (unavailable) return 'Missing'
  return readOnly ? 'Read only' : 'Can edit'
}

function folderAccess(editable: number, readOnly: number): string {
  if (!editable && !readOnly) return 'Choose what agents on this Board can use.'
  if (!readOnly) return 'Agents can read and edit files here.'
  if (!editable) return 'Agents can read files here, but not change them.'
  return 'Agents can edit your folders, but only read the ones marked read only.'
}

export function BoardFolderButton({ hidden = false }: { hidden?: boolean }) {
  const state = useBoardFolderControl()
  const [expanded, setExpanded] = useState(false)
  const active = useSyncExternalStore(subscribeWorkingFolders,
    () => state?.workspaceId ? workingInFolder(state.workspaceId) : 0, () => 0)
  const addRef = useRef<HTMLButtonElement>(null)
  const addReadOnlyRef = useRef<HTMLButtonElement>(null)
  const restore = useRef<'add' | 'add-read-only' | { folder: string } | undefined>(undefined)
  const list = useRef<HTMLDivElement>(null)
  const count = state?.folders.length ?? 0
  const previousCount = useRef(count)
  useLayoutEffect(() => {
    if (list.current && count > previousCount.current) list.current.scrollTop = list.current.scrollHeight
    previousCount.current = count
  }, [count])

  useLayoutEffect(() => {
    if (state?.status === 'changing' || !restore.current) return
    const wanted = restore.current
    const target = wanted === 'add' ? addRef.current : wanted === 'add-read-only' ? addReadOnlyRef.current
      : Array.from(list.current?.querySelectorAll<HTMLElement>('[data-folder]') ?? [])
        .find(row => row.dataset.folder === wanted.folder)?.querySelector<HTMLElement>('[role="switch"]')
    restore.current = undefined
    if (document.activeElement === document.body) target?.focus({ preventScroll: true })
  }, [state])
  if (hidden || !state?.ideaId) return null
  const { ideaId, folders, status } = state
  const main = folders[0]
  const busy = status === 'changing' || status === 'loading'
  const missing = folders.some(f => f.unavailable && !f.silent)
  const silent = folders.some(f => f.silent)
  const unreachable = folders.some(f => f.silent && !f.unchecked)
  const failed = status === 'error'
  const editable = folders.filter(f => !f.readOnly).length
  const readOnly = folders.length - editable
  const add = (readOnly = false) => {
    restore.current = readOnly ? 'add-read-only' : 'add'
    void changeBoardFolders(ideaId, { kind: 'add', readOnly })
  }
  const hint = failed ? 'Couldn’t open that folder. Try again.' : !main
    ? 'Let agents read or edit a folder on this computer' : missing ? 'A folder is unavailable' : unreachable ? 'A folder is not reachable right now'
    : silent ? 'Eido couldn’t check a folder' : main.name
  const Icon = failed || missing || silent ? TriangleAlert : !main ? FolderPlus : main.readOnly ? BookOpen : Folder
  const trigger = (
    <FolderTrigger size="compact" variant="ghost" hint={hint}
      className="board-folders-trigger" aria-label="Board folders"
      aria-description={hint} data-warning={failed || missing || silent || undefined}>
      <Icon size={15} aria-hidden="true" />
      <span className="board-folders-name">{main?.name ?? 'Folders'}</span>
      {folders.length > 1 && <span className="board-folders-count">+{folders.length - 1}</span>}
      <ChevronDown size={12} aria-hidden="true" />
    </FolderTrigger>
  )
  return <Popover preferredWidth={360} side="bottom" ariaHasPopup="dialog" open={expanded}
    onOpenChange={open => {
      setExpanded(open)
      if (open && silent) void changeBoardFolders(ideaId, { kind: 'recheck', opened: true })
    }} dismissOnTab={false} trigger={trigger}>
    <div className="board-folders" role="dialog" aria-label="Board folders">
      <div className="board-folders-heading t-title">Board folders</div>
      {main && <div className="board-folders-list" ref={list}>
        {folders.map((folder, index) => (
          <div key={folder.id} data-folder={folder.id} className="board-folders-row">
            {folder.unavailable ? <TriangleAlert size={15} aria-hidden="true" />
              : folder.readOnly ? <BookOpen size={15} aria-hidden="true" /> : <Folder size={15} aria-hidden="true" />}
            <Tooltip content={folder.name}>
              <span className="board-folders-name">{folder.name}</span>
            </Tooltip>
            {index === 0 && editable > 1 && !folder.unavailable && <span className="t-hint">Main</span>}
            <span className="t-hint">{folderStatus(folder)}</span>
            <Toggle label={'Let agents edit ' + folder.name} checked={!folder.readOnly}
              disabled={busy || active > 0 || folder.unavailable}
              onCheckedChange={(canEdit) => {
                restore.current = { folder: folder.id }
                void changeBoardFolders(ideaId, { kind: 'access', id: folder.id, readOnly: !canEdit })
              }} />
            <IconButton size="compact" variant="ghost" icon={<X size={14} />} label={'Remove ' + folder.name}
              tooltip="Remove from Board" disabled={busy || active > 0}
              onClick={() => {
                restore.current = 'add'
                void changeBoardFolders(ideaId, { kind: 'remove', id: folder.id })
              }} />
          </div>
        ))}
      </div>}
      <Button ref={addRef} className="board-folders-add" size="compact" variant="ghost" disabled={busy || active > 0} onClick={() => add()}>
        <FolderPlus size={15} aria-hidden="true" />Add folder
      </Button>
      <Button ref={addReadOnlyRef} className="board-folders-add" size="compact" variant="ghost" disabled={busy || active > 0} onClick={() => add(true)}>
        <BookOpen size={15} aria-hidden="true" />Add read-only folder
      </Button>
      <div className="t-hint" role="status">
        {failed ? 'Couldn’t change folders. Try again.' : active ? 'Finish active work to change folders.'
          : state.refused ? REFUSALS[state.refused]
          : missing ? 'Reconnect the drive or choose the missing folder again.'
          : unreachable ? 'Check that the computer or drive is on and connected, and that the folder is still shared.'
          : silent ? 'Eido couldn’t compare a folder with your home folder and its own data, so agents can’t use it. Check that you can open the folders that contain it. If your home folder or Eido’s data is on a network computer, check that it is on.'
          : folderAccess(editable, readOnly)}
      </div>
    </div>
  </Popover>
}
