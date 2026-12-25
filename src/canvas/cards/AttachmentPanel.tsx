import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useWheelGate } from '../cardInteraction'
import type { AttachmentPanelKind } from '../../graph/attachmentPanelGrowth'

export type { AttachmentPanelKind }
export type AttachmentItemKind = 'image' | 'preview'

const TILE_LOOK_AHEAD = '0px 100%'

type TileResidency = {
  observe: (tile: HTMLElement, onNear: (near: boolean) => void) => () => void
}

const AttachmentTrackContext = createContext<TileResidency | null>(null)

function tileIsNear(tile: HTMLElement): boolean {
  const track = tile.parentElement
  if (!track) return true
  const view = track.getBoundingClientRect()
  if (view.width <= 0) return true
  const box = tile.getBoundingClientRect()
  return box.right >= view.left - view.width && box.left <= view.right + view.width
}

function useTileResidency(): TileResidency | null {
  const observer = useRef<IntersectionObserver | null>(null)
  const residency = useMemo<TileResidency | null>(() => {
    if (typeof IntersectionObserver === 'undefined') return null
    const listeners = new Map<Element, (near: boolean) => void>()
    return {
      observe(tile, onNear) {
        if (!observer.current) {
          const root = tile.parentElement
          if (!root) return () => {}
          observer.current = new IntersectionObserver(
            (entries) => {
              for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting)
            },
            { root, rootMargin: TILE_LOOK_AHEAD },
          )
        }
        listeners.set(tile, onNear)
        observer.current.observe(tile)
        return () => {
          listeners.delete(tile)
          observer.current?.unobserve(tile)
        }
      },
    }
  }, [])
  useEffect(() => () => {
    observer.current?.disconnect()
    observer.current = null
  }, [])
  return residency
}

export function AttachmentPanel({
  kind,
  label,
  scrollable,
  overlay,
  children,
}: Readonly<{
  kind: AttachmentPanelKind
  label: string
  scrollable: boolean
  overlay?: ReactNode
  children: ReactNode
}>) {
  const trackGate = useWheelGate<HTMLUListElement>(scrollable)
  const residency = useTileResidency()
  return (
    <section className={`card-attachment-panel card-attachment-panel--${kind}`} aria-label={label}>
      <ul
        ref={trackGate}
        className="card-attachment-track"
        onDragStart={(event) => event.preventDefault()}
      >
        <AttachmentTrackContext.Provider value={residency}>
          {children}
        </AttachmentTrackContext.Provider>
      </ul>
      {overlay}
    </section>
  )
}

export function AttachmentPanelItem({
  kind,
  active,
  onActivate,
  children,
}: Readonly<{
  kind: AttachmentItemKind
  active: boolean
  onActivate?: () => void
  children: ReactNode
}>) {
  const residency = useContext(AttachmentTrackContext)
  const tile = useRef<HTMLLIElement | null>(null)
  const [near, setNear] = useState(residency === null)

  useLayoutEffect(() => {
    if (!residency || !tile.current) return
    setNear(tileIsNear(tile.current))
  }, [residency])

  useEffect(() => {
    if (!residency || !tile.current) return
    return residency.observe(tile.current, setNear)
  }, [residency])

  return (
    <li
      ref={tile}
      className={`card-attachment-item card-attachment-item--${kind} ${active ? 'is-active' : ''}`}
      aria-current={active ? 'true' : undefined}
      onPointerDownCapture={onActivate}
      onFocusCapture={onActivate}
    >
      {near ? children : null}
    </li>
  )
}
