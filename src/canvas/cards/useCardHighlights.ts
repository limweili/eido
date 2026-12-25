import { useLayoutEffect, useMemo, type RefObject } from 'react'
import { paletteColor } from '../../graph/highlights'
import { useGraph } from '../../graph/store'
import { words } from '../../shared/words'
import {
  createEraseButton,
  paintHighlights,
  paintedHighlightIdAt,
  selectionWithin,
  type PaintableHighlight,
} from '../highlightPainter'

export function useCardHighlights(
  cardId: string,
  ref: RefObject<HTMLElement | null>,
  renderedKey: unknown,
) {
  const allHighlights = useGraph((s) => s.highlights)
  const tags = useGraph((s) => s.highlightTags)
  const highlighting = useGraph((s) => s.activeTool === 'highlight')
  const addHighlight = useGraph((s) => s.addHighlight)
  const removeHighlight = useGraph((s) => s.removeHighlight)

  const paintable = useMemo<PaintableHighlight[]>(() => {
    const tagById = new Map(tags.map((tag) => [tag.id, tag]))
    return allHighlights
      .filter((highlight) => highlight.cardId === cardId)
      .map((highlight) => ({
        id: highlight.id,
        text: highlight.text,
        occurrence: highlight.occurrence,
        background: paletteColor(tagById.get(highlight.tagId)?.color ?? '').bg,
      }))
  }, [allHighlights, cardId, tags])

  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    paintHighlights(root, paintable)
  }, [paintable, ref, renderedKey])

  useLayoutEffect(() => {
    if (!highlighting) return
    const root = ref.current
    if (!root) return

    const erase = createEraseButton(root, words.highlightRemove, removeHighlight)

    let endDrag: (() => void) | null = null
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      endDrag?.()
      root.classList.add('highlight-drag-origin')
      document.body.classList.add('highlight-drag')

      const end = () => {
        endDrag = null
        root.classList.remove('highlight-drag-origin')
        document.body.classList.remove('highlight-drag')
        window.removeEventListener('pointerup', onRelease)
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointercancel', end)
        window.removeEventListener('blur', end)
      }
      const onRelease = () => {
        end()
        window.setTimeout(() => {
          const found = ref.current ? selectionWithin(ref.current) : null
          if (!found) return
          addHighlight({ cardId, ...found })
          window.getSelection()?.removeAllRanges()
        }, 0)
      }
      const onMove = (event: PointerEvent) => {
        if ((event.buttons & 1) === 0) onRelease()
      }

      window.addEventListener('pointerup', onRelease)
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointercancel', end)
      window.addEventListener('blur', end)
      endDrag = end
    }

    const onMouseOver = (event: MouseEvent) => {
      if (erase.contains(event.target)) {
        erase.cancelHide()
        return
      }
      const highlightId = paintedHighlightIdAt(event.target)
      if (highlightId) erase.showFor(highlightId)
      else erase.scheduleHide()
    }
    const onMouseLeave = () => erase.scheduleHide()

    root.addEventListener('pointerdown', onPointerDown)
    root.addEventListener('mouseover', onMouseOver)
    root.addEventListener('mouseleave', onMouseLeave)
    return () => {
      endDrag?.()
      root.removeEventListener('pointerdown', onPointerDown)
      root.removeEventListener('mouseover', onMouseOver)
      root.removeEventListener('mouseleave', onMouseLeave)
      erase.destroy()
    }
  }, [addHighlight, cardId, highlighting, ref, removeHighlight])
}
