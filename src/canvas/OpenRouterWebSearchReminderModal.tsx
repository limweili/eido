import { useEffect, useRef, useState, type RefObject } from 'react'
import { words } from '../shared/words'
import { Button } from '../ui/primitives'
import { ModalShell } from '../ui/overlays'

type OpenRouterWebSearchReminderModalProps = Readonly<{
  open: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  confirmLabel?: string
  onConfirm: (neverRemind: boolean) => void
  onOpenSettings: () => void
  onClose: () => void
  onExited?: () => void
}>

export function OpenRouterWebSearchReminderModal({
  open,
  returnFocusRef,
  confirmLabel = words.openRouterWebSearchContinue,
  onConfirm,
  onOpenSettings,
  onClose,
  onExited,
}: OpenRouterWebSearchReminderModalProps) {
  const [neverRemind, setNeverRemind] = useState(false)
  const pendingOpenSettingsRef = useRef(false)

  useEffect(() => {
    if (open) {
      setNeverRemind(false)
      pendingOpenSettingsRef.current = false
    }
  }, [open])

  const handleClose = () => {
    pendingOpenSettingsRef.current = false
    onClose()
  }

  const handleOpenSettings = () => {
    pendingOpenSettingsRef.current = true
    onClose()
  }

  const handleConfirm = () => {
    pendingOpenSettingsRef.current = false
    onConfirm(neverRemind)
    onClose()
  }

  return (
    <ModalShell
      open={open}
      title={words.openRouterWebSearchTitle}
      className="web-search-reminder-modal"
      dismissOnBackdrop
      returnFocusRef={returnFocusRef}
      onDismiss={handleClose}
      onExitComplete={() => {
        const shouldOpenSettings = pendingOpenSettingsRef.current
        pendingOpenSettingsRef.current = false
        onExited?.()
        if (shouldOpenSettings) onOpenSettings()
      }}
      footer={
        <>
          <Button
            variant="ghost"
            className="web-search-reminder__settings-btn"
            onClick={handleOpenSettings}
          >
            {words.openRouterWebSearchOpenSettings}
          </Button>
          <Button onClick={handleClose}>
            {words.cancel}
          </Button>
          <Button variant="primary" onClick={handleConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="web-search-reminder">
        <p className="e-dialog-message t-prose-s">{words.openRouterWebSearchBody}</p>
        <p className="e-dialog-message t-prose-s">{words.openRouterWebSearchAdvice}</p>
        <label className="web-search-reminder__checkbox t-prose-s">
          <input
            type="checkbox"
            checked={neverRemind}
            onChange={(event) => setNeverRemind(event.currentTarget.checked)}
          />
          <span>{words.openRouterWebSearchNeverRemind}</span>
        </label>
      </div>
    </ModalShell>
  )
}
