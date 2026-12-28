import { useRef, type PointerEvent } from 'react'

export type PaneResizeHandleProps = Readonly<{
  label: string
  className: string
  width: number
  minimum: number
  maximum: number
  step: number
  onResize: (width: number) => void
  onReset: () => void
  onResizeEnd?: () => void
}>

type ResizeSession = Readonly<{ pointerId: number; startX: number; startWidth: number }>

export function PaneResizeHandle({
  label, className, width, minimum, maximum, step, onResize, onReset, onResizeEnd,
}: PaneResizeHandleProps) {
  const session = useRef<ResizeSession | null>(null)
  const resize = (next: number) => onResize(Math.min(Math.max(next, minimum), maximum))
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (session.current?.pointerId !== event.pointerId) return
    session.current = null
    delete event.currentTarget.dataset.resizing
    onResizeEnd?.()
  }
  return (
    <div
      className={className}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        session.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width }
        event.currentTarget.dataset.resizing = ''
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const active = session.current
        if (active?.pointerId === event.pointerId) resize(active.startWidth + active.startX - event.clientX)
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') resize(width + step)
        else if (event.key === 'ArrowRight') resize(width - step)
        else if (event.key === 'End') resize(maximum)
        else if (event.key === 'Home') onReset()
        else return
        event.preventDefault()
        event.stopPropagation()
        onResizeEnd?.()
      }}
      onDoubleClick={() => {
        onReset()
        onResizeEnd?.()
      }}
    />
  )
}
