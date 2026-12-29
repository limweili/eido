import { AlertTriangle, Check, Globe } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useGraph } from '../graph/store'
import { useSteadySaveState } from './useSteadySaveState'
import { boardWindowCountLabel, filesMissingFromExportMessage, words } from '../shared/words'
import { Button, useExitPresence, useFloatingPortalDestination } from '../ui/primitives'
import { useFloatingLayer, type FloatingDismissReason } from '../ui/primitives/floating'

export type PlatformKind = 'mac' | 'windows' | 'other'

export function detectPlatform(): PlatformKind {
  if (typeof navigator === 'undefined') return 'other'
  const raw =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    navigator.userAgent ||
    ''
  if (/mac|darwin|iphone|ipad/i.test(raw)) return 'mac'
  if (/win/i.test(raw)) return 'windows'
  return 'other'
}

export function platformShortcut(key: string, platform: PlatformKind = detectPlatform()): string {
  return platform === 'mac' ? `⌘${key}` : `Ctrl+${key}`
}

export function formatShortSaveTime(value: string | undefined): string {
  if (!value) return words.saveStatusJustOpened
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return words.saveStatusJustOpened
  const startOfDay = (of: Date) => new Date(of.getFullYear(), of.getMonth(), of.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86_400_000)
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (dayDiff === 0) return `${words.today}, ${time}`
  if (dayDiff === 1) return `${words.yesterday}, ${time}`
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function SaveStatusPopover({
  open,
  triggerRef,
  onClose,
}: {
  open: boolean
  triggerRef: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const id = `e-save-popover-${useId().replace(/:/g, '')}`
  const layerRef = useRef<HTMLDivElement | null>(null)
  const retryButtonRef = useRef<HTMLButtonElement | null>(null)
  const backupButtonRef = useRef<HTMLButtonElement | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [eidoWasBusy, setEidoWasBusy] = useState(false)

  const saveState = useGraph((s) => s.saveState)
  const shownSaveState = useSteadySaveState()
  const lastSavedAt = useGraph((s) => s.lastSavedAt)
  const storageStatus = useGraph((s) => s.storageStatus)
  const persistenceKind = useGraph((s) => s.persistenceKind)
  const ideas = useGraph((s) => s.ideas)
  const currentIdeaId = useGraph((s) => s.currentIdeaId)
  const liveCardsCount = useGraph((s) => s.cards.length)
  const ideaVisualPreviews = useGraph((s) => s.ideaVisualPreviews)
  const retrySave = useGraph((s) => s.retrySave)
  const exportFullBackup = useGraph((s) => s.exportFullBackup)
  const exportIdea = useGraph((s) => s.exportIdea)
  const filesMissingFromExport = useGraph((s) => s.filesMissingFromExport)

  useEffect(() => {
    if (!open) setEidoWasBusy(false)
  }, [open])

  const presence = useExitPresence(open)
  const portalDestination = useFloatingPortalDestination()
  const platform = detectPlatform()

  const dismiss = (reason: FloatingDismissReason) => {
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
    if (layerRef.current?.contains(document.activeElement)) return
    const target =
      saveState === 'failed'
        ? retryButtonRef.current ?? backupButtonRef.current ?? layerRef.current
        : backupButtonRef.current ?? layerRef.current
    target?.focus()
  }, [open, presence.mounted, presence.state, saveState])

  useEffect(() => {
    if (!open) {
      setRetrying(false)
    }
  }, [open])

  useEffect(() => {
    if (open && saveState === 'saved' && retrying) {
      setRetrying(false)
      if (!layerRef.current?.contains(document.activeElement)) {
        backupButtonRef.current?.focus()
      }
    }
  }, [open, retrying, saveState])

  const isBrowser = storageStatus?.backend === 'browser'
  const currentIdea = ideas.find((idea) => idea.id === currentIdeaId)
  const totalCards = ideas.reduce((sum, idea) => {
    if (idea.id === currentIdeaId) return sum + liveCardsCount
    return sum + (ideaVisualPreviews?.[idea.id]?.cardCount ?? 0)
  }, 0)

  const locationText = isBrowser
    ? words.saveStatusLocationBrowser
    : platform === 'mac'
      ? words.saveStatusLocationMac
      : platform === 'windows'
        ? words.saveStatusLocationPc
        : words.saveStatusLocationComputer

  const healthyCopy = isBrowser
    ? storageStatus?.warning || words.browserStorageWarning
    : platform === 'mac'
      ? words.saveStatusHealthyMac
      : platform === 'windows'
        ? words.saveStatusHealthyPc
        : words.saveStatusHealthyComputer

  const showRetryButton = saveState === 'failed' || retrying
  const countLabel =
    shownSaveState === 'failed' || shownSaveState === 'saving'
      ? words.saveStatusInWindowLabel
      : words.saveStatusBoardsLabel

  const handleRetry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      await retrySave()
    } finally {
      setRetrying(false)
    }
  }

  const handleBackup = async () => {
    setEidoWasBusy(false)
    const done = persistenceKind === 'packaged-profile'
      ? await exportFullBackup()
      : await exportIdea(currentIdeaId)
    setEidoWasBusy(done === 'busy')
  }

  if (!presence.mounted || !portalDestination) return null

  return createPortal(
    <div
      ref={layerRef}
      id={id}
      role="dialog"
      aria-label={words.saveStatusLabel}
      tabIndex={-1}
      className="e-popover save-status-popover"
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
              maxHeight: position.maxHeight,
            }
          : undefined
      }
    >
      <div
        className={[
          'save-status-popover__head',
          shownSaveState === 'failed' && 'save-status-popover__head--failed',
          shownSaveState !== 'failed' && isBrowser && 'save-status-popover__head--browser',
          shownSaveState === 'saved' && !isBrowser && 'save-status-popover__head--ok',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {shownSaveState === 'failed' ? (
          <>
            <AlertTriangle aria-hidden="true" focusable="false" />
            <span className="t-title">{words.saveStatusFailedTitle}</span>
          </>
        ) : shownSaveState === 'saving' ? (
          <>
            <span className="t-title">{words.saving}</span>
            <span className="save-state__pulse" aria-hidden="true" />
          </>
        ) : isBrowser ? (
          <>
            <Globe aria-hidden="true" focusable="false" />
            <span className="t-title">{words.savedBrowser}</span>
          </>
        ) : (
          <>
            <Check aria-hidden="true" focusable="false" />
            <span className="t-title">{words.saved}</span>
          </>
        )}
      </div>

      <p className="save-status-popover__detail t-hint">
        {shownSaveState === 'failed'
          ? words.saveStatusFailedHint
          : shownSaveState === 'saving'
            ? words.saveStatusSaving
            : healthyCopy}
      </p>

      <dl className="save-status-popover__facts">
        <div className="save-status-popover__fact">
          <dt className="t-value">{words.saveStatusLocationLabel}</dt>
          <dd className="t-value">{locationText}</dd>
        </div>
        <div className="save-status-popover__fact">
          <dt className="t-value">{words.saveStatusLastSavedLabel}</dt>
          <dd className="t-value">{formatShortSaveTime(lastSavedAt ?? currentIdea?.updatedAt)}</dd>
        </div>
        <div className="save-status-popover__fact">
          <dt className="t-value">{countLabel}</dt>
          <dd className="t-value">{boardWindowCountLabel(ideas.length, totalCards)}</dd>
        </div>
      </dl>

      {filesMissingFromExport > 0 && (
        <p className="save-status-popover__detail t-hint" role="alert">
          {filesMissingFromExportMessage(filesMissingFromExport)}
        </p>
      )}

      {eidoWasBusy && (
        <p className="save-status-popover__detail t-hint" role="alert">
          {words.otherActionRuns}
        </p>
      )}

      <div className="save-status-popover__actions">
        {showRetryButton && (
          <Button
            ref={retryButtonRef}
            variant="primary"
            size="compact"
            disabled={retrying || saveState === 'saving'}
            onClick={() => void handleRetry()}
          >
            {saveState === 'saving' ? words.saving : words.retrySaveAction}
          </Button>
        )}
        <Button
          ref={backupButtonRef}
          variant="quiet"
          size="compact"
          onClick={() => void handleBackup()}
        >
          {persistenceKind === 'packaged-profile' ? words.backupAllShort : words.exportBoard}
        </Button>
      </div>
    </div>,
    portalDestination,
  )
}
