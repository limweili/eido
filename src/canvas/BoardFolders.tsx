import { forwardRef, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef } from 'react'
import { ChevronDown, Folder, FolderPlus, TriangleAlert, X } from 'lucide-react'
import { Button, IconButton, Popover, Tooltip } from '../ui/primitives'
import { subscribeWorkingFolders, workingInFolder } from '../brain/cliWork'
import { changeBoardFolders, useBoardFolderControl } from './useBoardFolders'
import './BoardFolders.css'

const FolderTrigger = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof Button> & { hint: string }>(
  function FolderTrigger({ hint, ...props }, ref) {
    return <Tooltip content={hint}><Button ref={ref} {...props} /></Tooltip>
  },
)

export function BoardFolderButton({ hidden = false }: { hidden?: boolean }) {
  const state = useBoardFolderControl()
  const [expanded, setExpanded] = useState(false)
  const active = useSyncExternalStore(subscribeWorkingFolders,
    () => state?.workspaceId ? workingInFolder(state.workspaceId) : 0, () => 0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const restore = useRef<'trigger' | 'add' | undefined>(undefined)
  const list = useRef<HTMLDivElement>(null)
  const count = state?.folders.length ?? 0
  const previousCount = useRef(count)
  useLayoutEffect(() => {
    if (list.current && count > previousCount.current) list.current.scrollTop = list.current.scrollHeight
    previousCount.current = count
  }, [count])

  useLayoutEffect(() => {
    if (state?.status === 'changing' || !restore.current) return
    const target = restore.current === 'trigger' ? triggerRef.current : addRef.current
    restore.current = undefined
    if (document.activeElement === document.body) target?.focus({ preventScroll: true })
  }, [state])
  if (hidden || !state?.ideaId) return null
  const { ideaId, folders, status } = state
  const main = folders[0]
  const busy = status === 'changing' || status === 'loading'
  const missing = folders.some(f => f.unavailable)
  const failed = status === 'error'
  const add = () => {
    restore.current = main ? 'add' : 'trigger'
    void changeBoardFolders(ideaId, { kind: 'add' })
  }
  const hint = failed ? 'Couldn’t open that folder. Try again.' : !main
    ? 'Let agents work in a folder on this computer' : missing ? 'A folder is unavailable' : main.name
  const Icon = failed || missing ? TriangleAlert : main ? Folder : FolderPlus
  const trigger = (
    <FolderTrigger ref={triggerRef} size="compact" variant="ghost" disabled={busy && !main} hint={hint}
      className="board-folders-trigger" aria-label={main ? 'Board folders' : 'Add folder'}
      aria-description={hint} data-warning={failed || missing || undefined} onClick={!main ? add : undefined}>
      <Icon size={15} aria-hidden="true" />
      <span className="board-folders-name">{main?.name ?? 'Add folder'}</span>
      {folders.length > 1 && <span className="board-folders-count">+{folders.length - 1}</span>}
      {main && <ChevronDown size={12} aria-hidden="true" />}
    </FolderTrigger>
  )
  if (!main) return trigger
  return <Popover preferredWidth={300} side="bottom" ariaHasPopup="dialog" open={expanded}
    onOpenChange={setExpanded} dismissOnTab={false} trigger={trigger}>
    <div className="board-folders" role="dialog" aria-label="Board folders">
      <div className="board-folders-heading t-title">Board folders</div>
      <div className="board-folders-list" ref={list}>
        {folders.map((folder, index) => (
          <div key={folder.id} className="board-folders-row">
            {folder.unavailable ? <TriangleAlert size={15} aria-hidden="true" /> : <Folder size={15} aria-hidden="true" />}
            <Tooltip content={folder.name}>
              <span className="board-folders-name">{folder.name}</span>
            </Tooltip>
            {(folder.unavailable || (index === 0 && folders.length > 1)) &&
              <span className="t-hint">{folder.unavailable ? 'Missing' : 'Main'}</span>}
            <IconButton size="compact" variant="ghost" icon={<X size={14} />} label={'Remove ' + folder.name}
              tooltip="Remove from Board" disabled={busy || active > 0}
              onClick={() => {
                restore.current = folders.length === 1 ? 'trigger' : 'add'
                if (folders.length === 1) setExpanded(false)
                void changeBoardFolders(ideaId, { kind: 'remove', id: folder.id })
              }} />
          </div>
        ))}
      </div>
      <Button ref={addRef} className="board-folders-add" size="compact" variant="ghost" disabled={busy || active > 0} onClick={add}>
        <FolderPlus size={15} aria-hidden="true" />Add folder
      </Button>
      <div className="t-hint" role="status">
        {failed ? 'Couldn’t change folders. Try again.' : active ? 'Finish active work to change folders.'
          : missing ? 'Reconnect the drive or choose the missing folder again.' : 'Agents can read and edit files here.'}
      </div>
    </div>
  </Popover>
}
