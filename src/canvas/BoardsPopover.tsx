import {
  Archive,
  Check,
  Copy,
  Download,
  History,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { serializeIdeaExport } from '../graph/ideaExport'
import { deriveIdeaVisualPreview, useGraph } from '../graph/store'
import type { IdeaExport, IdeaSummary, SavedBoard } from '../graph/types'
import {
  boardCreateFromSearchLabel,
  ideaCardCountLabel,
  ideaDeletedLabel,
  words,
  filesMissingFromExportMessage,
} from '../shared/words'
import { useDialogs } from '../ui/overlays'
import {
  Button,
  FloatingPortalScope,
  IconButton,
  Menu,
  MenuItem,
  Popover,
  useExitPresence,
  useFloatingPortalDestination,
} from '../ui/primitives'
import { useFloatingLayer, type FloatingDismissReason } from '../ui/primitives/floating'
import { BoardMiniPreview } from './BoardMiniPreview'
import { EarlierCopiesDialog } from './EarlierCopies'
import { detectPlatform, platformShortcut } from './SaveStatusPopover'

type SortMode = 'recent' | 'name'

function safeFileName(name: string): string {
  return name.trim().replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '') || 'eido-idea'
}

function isSavedBoard(value: unknown): value is SavedBoard {
  if (!value || typeof value !== 'object') return false
  const board = value as Partial<SavedBoard>
  return (
    board.version === 1 &&
    Array.isArray(board.cards) &&
    Array.isArray(board.connections) &&
    Array.isArray(board.outputs) &&
    Array.isArray(board.runs) &&
    typeof board.updatedAt === 'string'
  )
}

export function formatCondensedDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const startOfDay = (of: Date) => new Date(of.getFullYear(), of.getMonth(), of.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86_400_000)
  if (dayDiff === 0) return words.today
  if (dayDiff === 1) return words.yesterday
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

export function BoardsPopover({
  open,
  triggerRef,
  onClose,
}: {
  open: boolean
  triggerRef: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const dialogs = useDialogs()
  const id = `e-boards-popover-${useId().replace(/:/g, '')}`
  const layerRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const ideas = useGraph((s) => s.ideas)
  const currentIdeaId = useGraph((s) => s.currentIdeaId)
  const liveCards = useGraph((s) => s.cards)
  const liveConnections = useGraph((s) => s.connections)
  const ideaVisualPreviews = useGraph((s) => s.ideaVisualPreviews)
  const persistenceKind = useGraph((s) => s.persistenceKind)
  const pendingIdeaDelete = useGraph((s) => s.pendingIdeaDelete)
  const roomNotice = useGraph((s) => s.profileRoomNotice)
  const snapshot = useGraph((s) => s.snapshot)

  const loadIdea = useGraph((s) => s.loadIdea)
  const createIdea = useGraph((s) => s.createIdea)
  const renameIdea = useGraph((s) => s.renameIdea)
  const renameCurrentIdea = useGraph((s) => s.renameCurrentIdea)
  const duplicateIdea = useGraph((s) => s.duplicateIdea)
  const duplicateCurrentIdea = useGraph((s) => s.duplicateCurrentIdea)
  const deleteIdea = useGraph((s) => s.deleteIdea)
  const stageIdeaDelete = useGraph((s) => s.stageIdeaDelete)
  const undoStagedIdeaDelete = useGraph((s) => s.undoStagedIdeaDelete)
  const commitStagedIdeaDelete = useGraph((s) => s.commitStagedIdeaDelete)
  const exportIdea = useGraph((s) => s.exportIdea)
  const exportFullBackup = useGraph((s) => s.exportFullBackup)
  const importIdea = useGraph((s) => s.importIdea)
  const importIdeaFromNative = useGraph((s) => s.importIdeaFromNative)
  const restoreFullBackupFromNative = useGraph((s) => s.restoreFullBackupFromNative)

  const [searchQuery, setSearchQuery] = useState('')
  const [sortMode, setSortMode] = useState<SortMode>('recent')
  const [creating, setCreating] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [earlierCopiesOpen, setEarlierCopiesOpen] = useState(false)

  const openMenuIdRef = useRef<string | null>(null)
  openMenuIdRef.current = openMenuId
  const renamingIdRef = useRef<string | null>(null)
  renamingIdRef.current = renamingId
  const searchQueryRef = useRef('')
  searchQueryRef.current = searchQuery

  const presence = useExitPresence(open)
  const portalDestination = useFloatingPortalDestination()
  const platform = detectPlatform()

  const liveBoardPreview = useMemo(
    () => deriveIdeaVisualPreview({ cards: liveCards, connections: liveConnections }),
    [liveCards, liveConnections],
  )

  const visibleIdeas = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const filtered = ideas.filter((idea) => {
      if (idea.id === pendingIdeaDelete?.id) return false
      if (!q) return true
      return idea.name.toLowerCase().includes(q)
    })
    if (sortMode === 'name') {
      return [...filtered].sort((a, b) => a.name.localeCompare(b.name))
    }
    return [...filtered].sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    )
  }, [ideas, pendingIdeaDelete?.id, searchQuery, sortMode])

  const resetTransientState = useCallback(() => {
    setSearchQuery('')
    setCreating(false)
    setRenamingId(null)
    setRenameDraft('')
    setOpenMenuId(null)
    setActionError('')
    void commitStagedIdeaDelete()
  }, [commitStagedIdeaDelete])

  const prevOpenRef = useRef(open)
  useEffect(() => {
    if (prevOpenRef.current && !open) {
      resetTransientState()
    }
    prevOpenRef.current = open
  }, [open, resetTransientState])

  const dismiss = (reason: FloatingDismissReason) => {
    if (reason === 'escape') {
      if (openMenuIdRef.current) {
        setOpenMenuId(null)
        return
      }
      if (renamingIdRef.current) {
        setRenamingId(null)
        setRenameDraft('')
        return
      }
      if (searchQueryRef.current) {
        setSearchQuery('')
        searchInputRef.current?.focus()
        return
      }
    }
    onClose()
    if (reason === 'escape' && triggerRef.current?.isConnected) {
      triggerRef.current.focus()
    }
  }

  const position = useFloatingLayer({
    open: open && presence.mounted,
    triggerRef,
    layerRef,
    onDismiss: dismiss,
    dismissOnTab: false,
  })

  useLayoutEffect(() => {
    if (!open || !presence.mounted || presence.state === 'exiting') return
    if (renamingId) return
    if (layerRef.current?.contains(document.activeElement)) return
    searchInputRef.current?.focus()
  }, [open, presence.mounted, presence.state, renamingId])

  useEffect(() => {
    if (!renamingId) return
    const frame = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [renamingId])

  const startInlineRename = (idea: IdeaSummary) => {
    setOpenMenuId(null)
    setRenamingId(idea.id)
    setRenameDraft(idea.name)
  }

  const commitInlineRename = async (idea: IdeaSummary) => {
    const next = renameDraft.trim()
    setRenamingId(null)
    setRenameDraft('')
    if (!next || next === idea.name) return
    if (typeof renameIdea === 'function') {
      await renameIdea(idea.id, next)
    } else if (idea.id === currentIdeaId) {
      await renameCurrentIdea(next)
    }
  }

  const handleCreate = async (initialName?: string) => {
    if (creating) return
    setCreating(true)
    setOpenMenuId(null)
    setActionError('')
    const requestedName = initialName?.trim() || 'Untitled board'
    const previousIdeaId = currentIdeaId
    try {
      const createdId = await createIdea(requestedName)
      if (!createdId) return
      setSearchQuery('')
      if (!initialName?.trim() && createdId !== previousIdeaId) {
        setRenamingId(createdId)
        setRenameDraft(requestedName)
      }
    } finally {
      setCreating(false)
    }
  }

  const handleOpenBoard = async (ideaId: string) => {
    setOpenMenuId(null)
    if (ideaId !== currentIdeaId) {
      await loadIdea(ideaId)
    }
    onClose()
  }

  const handleDuplicate = async (idea: IdeaSummary) => {
    setOpenMenuId(null)
    const copyName = `${idea.name} copy`
    if (typeof duplicateIdea === 'function') {
      await duplicateIdea(idea.id, copyName)
    } else if (idea.id === currentIdeaId) {
      await duplicateCurrentIdea(copyName)
    }
  }

  const reportMissingFiles = () => {
    const missing = useGraph.getState().filesMissingFromExport
    if (missing > 0) setActionError(filesMissingFromExportMessage(missing))
  }

  const handleExportBoard = async (idea: IdeaSummary) => {
    setOpenMenuId(null)
    if (typeof exportIdea === 'function') {
      setActionError('')
      if (await exportIdea(idea.id) === 'busy') setActionError(words.otherActionRuns)
      else reportMissingFiles()
      return
    }
    if (idea.id === currentIdeaId) {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([serializeIdeaExport(idea, snapshot())], { type: 'application/json' }),
      )
      link.download = `${safeFileName(idea.name)}.eido-idea.json`
      link.click()
      URL.revokeObjectURL(link.href)
    }
  }

  const handleBackupAll = async () => {
    setOpenMenuId(null)
    if (typeof exportFullBackup === 'function') {
      setActionError('')
      if (await exportFullBackup() === 'busy') setActionError(words.otherActionRuns)
      else reportMissingFiles()
      return
    }
    const current = ideas.find((idea) => idea.id === currentIdeaId)
    if (current) await handleExportBoard(current)
  }

  const handleImport = async () => {
    setOpenMenuId(null)
    setActionError('')
    if (persistenceKind === 'packaged-profile') {
      try {
        const done = await importIdeaFromNative()
        if (done === 'busy') setActionError(words.otherActionRuns)
        else if (!done && useGraph.getState().nativeTransferError === 'import') {
          setActionError(words.ideaImportFailed)
        }
      } catch {
        setActionError(words.ideaImportFailed)
      }
    } else {
      fileInputRef.current?.click()
    }
  }

  const handleBrowserFileImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setActionError('')
    try {
      const raw = JSON.parse(await file.text()) as Partial<IdeaExport> | SavedBoard
      const board = isSavedBoard(raw) ? raw : isSavedBoard(raw.board) ? raw.board : null
      if (!board) throw new Error('Invalid board file')
      const importedName =
        !isSavedBoard(raw) && raw.idea?.name
          ? raw.idea.name
          : file.name.replace(/\.eido-idea\.json$/i, '')
      await importIdea(importedName, board)
    } catch {
      setActionError(words.ideaImportFailed)
    }
  }

  const handleRestoreBackup = async () => {
    setOpenMenuId(null)
    setActionError('')
    const confirmed = await dialogs.confirm({
      title: words.restoreBackupTitle,
      message: words.restoreBackupConsequence,
      confirmLabel: words.restoreBackupConfirm,
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      const done = await restoreFullBackupFromNative()
      if (done === 'busy') setActionError(words.otherActionRuns)
      else if (!done && useGraph.getState().nativeTransferError === 'restore') {
        setActionError(words.restoreBackupFailed)
      }
    } catch {
      setActionError(words.restoreBackupFailed)
    }
  }

  const mayDeleteBoards = ideas.length > 1 || roomNotice !== null

  const handleDelete = async (idea: IdeaSummary) => {
    setOpenMenuId(null)
    if (!mayDeleteBoards) return
    const confirmed = await dialogs.confirm({
      title: `${words.deleteIdea} "${idea.name}"?`,
      message: words.ideaDeleteConsequence,
      confirmLabel: words.deleteIdea,
      tone: 'danger',
    })
    if (!confirmed) return
    if (idea.id === currentIdeaId) {
      await deleteIdea(idea.id)
    } else {
      await stageIdeaDelete(idea.id)
    }
  }

  const earlierCopies = earlierCopiesOpen && (
    <EarlierCopiesDialog onClose={() => setEarlierCopiesOpen(false)} />
  )
  if (!presence.mounted || !portalDestination) return earlierCopies

  return <>{earlierCopies}{createPortal(
    <div
      ref={layerRef}
      id={id}
      role="dialog"
      aria-label={words.ideas}
      className="e-popover boards-popover"
      aria-hidden={presence.state === 'exiting' || undefined}
      {...(presence.state === 'exiting' ? { inert: true } : {})}
      data-state={presence.state}
      data-side={position?.side ?? 'bottom'}
      onTransitionEnd={presence.onTransitionEnd}
      style={
        position
          ? {
              left: position.left,
              top: position.top,
              maxWidth: position.maxWidth,
              maxHeight: Math.min(620, position.maxHeight),
            }
          : undefined
      }
    >
      <FloatingPortalScope className="boards-popover__floating-layer">
        <div className="boards-popover__frame">
          <div className="boards-popover__head">
            <div className="boards-popover__search-wrap">
              <Search className="boards-popover__search-icon" aria-hidden="true" focusable="false" />
              <input
                ref={searchInputRef}
                type="text"
                className="boards-popover__search"
                placeholder={words.boardFindPlaceholder}
                aria-label={words.boardFindLabel}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && searchQuery) {
                    event.preventDefault()
                    event.stopPropagation()
                    setSearchQuery('')
                  } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    if (visibleIdeas.length > 0) {
                      void handleOpenBoard(visibleIdeas[0]!.id)
                    } else if (searchQuery.trim()) {
                      void handleCreate(searchQuery.trim())
                    }
                  }
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="boards-popover__clear"
                  aria-label={words.boardFindClear}
                  onClick={() => {
                    setSearchQuery('')
                    searchInputRef.current?.focus()
                  }}
                >
                  <X aria-hidden="true" focusable="false" />
                </button>
              ) : (
                <span className="boards-popover__kbd t-micro" aria-hidden="true">
                  {platformShortcut('K', platform)}
                </span>
              )}
            </div>

            <Button
              variant="primary"
              size="field-mate"
              className="boards-popover__new-btn"
              disabled={creating}
              onClick={() => void handleCreate()}
            >
              <Plus aria-hidden="true" focusable="false" />
              <span>{creating ? words.creatingIdea : words.newBoard}</span>
            </Button>

            <Popover
              open={openMenuId === 'collection'}
              onOpenChange={(next) => setOpenMenuId(next ? 'collection' : null)}
              trigger={
                <IconButton
                  variant="ghost"
                  size="field-mate"
                  className="boards-popover__more-btn"
                  label={words.boardCollectionActions}
                  tooltip={words.boardCollectionActions}
                  icon={<MoreHorizontal aria-hidden="true" focusable="false" />}
                />
              }
            >
              <Menu ariaLabel={words.boardCollectionActions} className="boards-menu">
                <MenuItem onClick={() => void handleImport()}>
                  <Upload aria-hidden="true" focusable="false" />
                  <span>{words.importBoard}</span>
                </MenuItem>
                {persistenceKind === 'packaged-profile' && (
                  <>
                    <MenuItem onClick={() => void handleBackupAll()}>
                      <Archive aria-hidden="true" focusable="false" />
                      <span>{words.backupAllBoards}</span>
                    </MenuItem>
                    <MenuItem onClick={() => void handleRestoreBackup()}>
                      <RotateCcw aria-hidden="true" focusable="false" />
                      <span>{words.restoreFromBackup}</span>
                    </MenuItem>
                    <MenuItem
                      onClick={() => {
                        setOpenMenuId(null)
                        setActionError('')
                        setEarlierCopiesOpen(true)
                      }}
                    >
                      <History aria-hidden="true" focusable="false" />
                      <span>{words.restoreEarlierCopy}</span>
                    </MenuItem>
                  </>
                )}
                <div className="boards-menu__divider" role="separator" />
                <MenuItem
                  onClick={() => {
                    setSortMode('recent')
                    setOpenMenuId(null)
                  }}
                >
                  <span className="boards-menu__check" aria-hidden="true">
                    {sortMode === 'recent' ? (
                      <Check aria-hidden="true" focusable="false" />
                    ) : null}
                  </span>
                  <span>{words.boardSortRecent}</span>
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    setSortMode('name')
                    setOpenMenuId(null)
                  }}
                >
                  <span className="boards-menu__check" aria-hidden="true">
                    {sortMode === 'name' ? (
                      <Check aria-hidden="true" focusable="false" />
                    ) : null}
                  </span>
                  <span>{words.boardSortName}</span>
                </MenuItem>
              </Menu>
            </Popover>
          </div>

          <div className="boards-popover__body">
            {visibleIdeas.length === 0 ? (
              <div className="boards-popover__empty">
                <p className="t-ui">{words.boardFindEmpty}</p>
                {searchQuery.trim() && (
                  <Button
                    variant="primary"
                    size="compact"
                    className="boards-popover__empty-create"
                    onClick={() => void handleCreate(searchQuery.trim())}
                  >
                    <Plus aria-hidden="true" focusable="false" />
                    <span>{boardCreateFromSearchLabel(searchQuery.trim())}</span>
                  </Button>
                )}
              </div>
            ) : (
              <ul className="boards-grid" role="list">
                {visibleIdeas.map((idea) => {
                  const isCurrent = idea.id === currentIdeaId
                  const isRenaming = renamingId === idea.id
                  const isMenuOpen = openMenuId === idea.id
                  const preview =
                    isCurrent && liveBoardPreview.cards.length > 0
                      ? liveBoardPreview
                      : ideaVisualPreviews?.[idea.id] ?? (isCurrent ? liveBoardPreview : undefined)
                  const count = preview?.cardCount ?? (isCurrent ? liveCards.length : undefined)
                  const when = formatCondensedDate(idea.updatedAt)
                  const countText = count !== undefined ? ideaCardCountLabel(count) : ''

                  return (
                    <li
                      key={idea.id}
                      className={[
                        'board-tile',
                        isCurrent && 'is-current',
                        isMenuOpen && 'is-menu-open',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <button
                        type="button"
                        className="board-tile__preview-btn"
                        aria-label={`${words.loadIdea} "${idea.name}"`}
                        aria-current={isCurrent ? 'true' : undefined}
                        onClick={() => void handleOpenBoard(idea.id)}
                      >
                        <BoardMiniPreview preview={preview} />
                      </button>

                      <div className="board-tile__foot">
                        {isRenaming ? (
                          <input
                            ref={renameInputRef}
                            type="text"
                            className="board-tile__rename-input"
                            aria-label={words.ideaName}
                            value={renameDraft}
                            onChange={(event) => setRenameDraft(event.target.value)}
                            onBlur={() => void commitInlineRename(idea)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                event.preventDefault()
                                event.currentTarget.blur()
                              } else if (event.key === 'Escape') {
                                event.preventDefault()
                                event.stopPropagation()
                                setRenamingId(null)
                                setRenameDraft('')
                              }
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="board-tile__label-btn"
                            title={isCurrent ? words.renameIdea : undefined}
                            onClick={() => {
                              if (isCurrent) {
                                startInlineRename(idea)
                              } else {
                                void handleOpenBoard(idea.id)
                              }
                            }}
                            onDoubleClick={(event) => {
                              event.stopPropagation()
                              startInlineRename(idea)
                            }}
                          >
                            <span className="board-tile__title-line">
                              <span className="board-tile__name t-ui">{idea.name}</span>
                            </span>
                            {(when || countText) && (
                              <span className="board-tile__meta t-value">
                                <span className="board-tile__date">{when}</span>
                                <span className="board-tile__count">{countText}</span>
                              </span>
                            )}
                          </button>
                        )}
                      </div>

                      {!isRenaming && (
                        <div className="board-tile__more">
                          <Popover
                            open={isMenuOpen}
                            onOpenChange={(next) => setOpenMenuId(next ? idea.id : null)}
                            trigger={
                              <IconButton
                                variant="ghost"
                                size="compact"
                                className="board-tile__more-btn"
                                label={`${words.boardRowActions} "${idea.name}"`}
                                tooltip={words.boardRowActions}
                                icon={<MoreHorizontal aria-hidden="true" focusable="false" />}
                              />
                            }
                          >
                            <Menu
                              ariaLabel={`${words.boardRowActions} "${idea.name}"`}
                              className="boards-menu"
                            >
                              <MenuItem onClick={() => startInlineRename(idea)}>
                                <Pencil aria-hidden="true" focusable="false" />
                                <span>{words.renameIdea}</span>
                              </MenuItem>
                              <MenuItem onClick={() => void handleDuplicate(idea)}>
                                <Copy aria-hidden="true" focusable="false" />
                                <span>{words.duplicateIdea}</span>
                              </MenuItem>
                              <MenuItem onClick={() => void handleExportBoard(idea)}>
                                <Download aria-hidden="true" focusable="false" />
                                <span>{words.exportBoard}</span>
                              </MenuItem>
                              {mayDeleteBoards && (
                                <>
                                  <div className="boards-menu__divider" role="separator" />
                                  <MenuItem danger onClick={() => void handleDelete(idea)}>
                                    <Trash2 aria-hidden="true" focusable="false" />
                                    <span>{words.deleteIdea}</span>
                                  </MenuItem>
                                </>
                              )}
                            </Menu>
                          </Popover>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {actionError && (
            <p className="boards-popover__error t-hint" role="alert" aria-live="assertive">
              {actionError}
            </p>
          )}

          {pendingIdeaDelete && (
            <div className="boards-popover__undo" role="status" aria-live="polite">
              <span className="boards-popover__undo-text t-ui">
                {ideaDeletedLabel(pendingIdeaDelete.name)}
              </span>
              <Button variant="ghost" size="compact" onClick={undoStagedIdeaDelete}>
                {words.undo}
              </Button>
            </div>
          )}

          {persistenceKind === 'browser-development' && (
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => void handleBrowserFileImport(event)}
            />
          )}
        </div>
      </FloatingPortalScope>
    </div>,
    portalDestination,
  )}</>
}
