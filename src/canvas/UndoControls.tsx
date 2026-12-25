import { useEffect } from 'react'
import { useGraph } from '../graph/store'
import { historyDirection, isEditableTarget, runBoardHistory } from '../mods/faces/settingsHistory'
import { isModalOverlayActive } from '../ui/overlays'

export function UndoControls() {
  const undo = useGraph((s) => s.undo)
  const redo = useGraph((s) => s.redo)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isModalOverlayActive(event.target)) return
      if (event.target instanceof Element && event.target.closest('.mod-settings-popover')) return
      if (isEditableTarget(event.target)) return
      const direction = historyDirection(event)
      if (!direction) return
      event.preventDefault()
      runBoardHistory(direction, { undo, redo })
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [redo, undo])

  return null
}
