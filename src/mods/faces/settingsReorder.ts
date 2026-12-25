import type { Mod } from '../model'
import {
  browserAnimationFrames,
  mountPointerGesture,
  type AnimationFrameScheduler,
} from './pointerGesture'
import { attachModTooltip, hideModTooltip } from './domTooltip'
import { createModGlyphSvg } from './icons'
import { historyDirection } from './settingsHistory'

export type ListKind = 'parts' | 'rows' | 'cols'

export function visualIds(mod: Mod, list: ListKind): string[] {
  if (list === 'rows') return mod.kind === 'matrix' ? mod.state.rows.map(({ id }) => id) : []
  if (list === 'cols') return mod.kind === 'matrix' ? mod.state.cols.map(({ id }) => id) : []
  switch (mod.kind) {
    case 'slider':
    case 'dial':
    case 'count':
    case 'switch':
    case 'mixer':
      return mod.state.items.map(({ id }) => id)
    case 'filter':
      return mod.state.lanes.map(({ id }) => id)
    case 'radar':
      return mod.state.axes.map(({ id }) => id)
    case 'select':
      return mod.state.options.map(({ id }) => id)
    case 'order':
      return mod.state.perm.map((index) => mod.state.items[index]?.id ?? '')
    case 'pad':
      return [mod.state.axes.x.id, mod.state.axes.y.id]
    case 'matrix':
      return []
  }
}

function move<T>(values: T[], from: number, to: number): void {
  const [entry] = values.splice(from, 1)
  values.splice(to, 0, entry as T)
}

export function moveModPart(mod: Mod, list: ListKind, id: string, to: number): boolean {
  if ((list === 'parts') === (mod.kind === 'matrix')) return false
  const ids = visualIds(mod, list)
  if (ids.length < 2) return false
  if (!Number.isInteger(to) || to < 0 || to >= ids.length) return false
  const from = ids.indexOf(id)
  if (from < 0 || ids.lastIndexOf(id) !== from || from === to) return false

  switch (mod.kind) {
    case 'slider':
    case 'dial':
      move(mod.state.items, from, to)
      return true
    case 'count':
      move(mod.state.items, from, to)
      return true
    case 'switch':
      move(mod.state.items, from, to)
      return true
    case 'mixer':
      move(mod.state.items, from, to)
      return true
    case 'filter':
      move(mod.state.lanes, from, to)
      return true
    case 'radar':
      move(mod.state.axes, from, to)
      return true
    case 'select': {
      const pickedId = mod.state.options[mod.state.picked]?.id
      if (pickedId === undefined) return false
      move(mod.state.options, from, to)
      mod.state.picked = mod.state.options.findIndex((option) => option.id === pickedId)
      return true
    }
    case 'order':
      move(mod.state.perm, from, to)
      return true
    case 'pad': {
      const { axes, v } = mod.state
      const x = axes.x
      axes.x = axes.y
      axes.y = x
      const vx = v.x
      v.x = v.y
      v.y = vx
      return true
    }
    case 'matrix':
      if (list === 'rows') {
        move(mod.state.rows, from, to)
        move(mod.state.cells, from, to)
      } else {
        move(mod.state.cols, from, to)
        for (const row of mod.state.cells) move(row, from, to)
      }
      return true
  }
}

export type SettingsGripOptions = Readonly<{
  list: ListKind
  currentId: () => string
  name: () => string
  ids: () => readonly string[]
  rows: () => readonly HTMLElement[]
  listElement: () => HTMLElement | null
  scroller: () => HTMLElement | null
  interactive: () => boolean
  canStart: () => boolean
  settle: () => void
  submit: (id: string, to: number) => boolean
  onLiftChange: (active: boolean) => void
  describedBy: string
  scheduler?: AnimationFrameScheduler
}>

export type SettingsGrip = Readonly<{
  element: HTMLButtonElement
  update: () => void
  cancel: () => boolean
  dispose: () => void
}>

type GripSession = {
  pointerId: number
  id: string
  from: number
  to: number
  frozen: readonly string[]
  rows: readonly HTMLElement[]
  rects: readonly Pick<DOMRect, 'top' | 'bottom' | 'height'>[]
  listTop: number
  startY: number
  lastY: number
  startScrollTop: number
  height: number
  lifted: boolean
  marker: HTMLElement | null
  scrollHandle: number | null
  outsideRelease: ((event: PointerEvent) => void) | null
}

export const SETTINGS_GRIP_TOOLTIP = 'Reorder'

const LIFT_THRESHOLD_PX = 4
const AUTOSCROLL_EDGE_PX = 24
const AUTOSCROLL_MAX_PX = 12

let liftedList: object | null = null

function prefixFor(list: ListKind): string {
  if (list === 'rows') return 'Move row'
  if (list === 'cols') return 'Move column'
  return 'Move'
}

export function mountSettingsGrip(options: SettingsGripOptions): SettingsGrip {
  const scheduler = options.scheduler ?? browserAnimationFrames
  const grip = document.createElement('button')
  grip.type = 'button'
  grip.className = 'mod-grip'
  grip.append(createModGlyphSvg('gripVertical'))
  grip.setAttribute('aria-roledescription', 'reorder handle')
  grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
  grip.setAttribute('aria-describedby', options.describedBy)
  const token = {}
  let session: GripSession | null = null
  let disposed = false
  const dropTooltip = () => hideModTooltip(true)
  grip.addEventListener('pointerdown', dropTooltip)
  const disposeTooltip = attachModTooltip(grip, () => (session ? '' : SETTINGS_GRIP_TOOLTIP))

  const update = () => {
    const ids = options.ids()
    const id = options.currentId()
    const index = ids.indexOf(id)
    const position = index < 0 ? '' : `, ${index + 1} of ${ids.length}`
    grip.setAttribute('aria-label', `${prefixFor(options.list)} ${options.name()}${position}`)
    grip.disabled = !options.interactive() || ids.length < 2
  }

  const clearVisuals = (active: GripSession) => {
    if (active.scrollHandle !== null) scheduler.cancel(active.scrollHandle)
    active.scrollHandle = null
    if (active.outsideRelease) window.removeEventListener('pointerup', active.outsideRelease, true)
    active.outsideRelease = null
    for (const row of active.rows) {
      row.style.removeProperty('transform')
      delete row.dataset.lifted
      delete row.dataset.shifting
    }
    active.marker?.remove()
    active.marker = null
    if (session === active) session = null
    if (liftedList === token) liftedList = null
    if (active.lifted) options.onLiftChange(false)
  }

  const layout = (active: GripSession) => {
    const scroller = options.scroller()
    const scrolled = (scroller?.scrollTop ?? 0) - active.startScrollTop
    const dy = active.lastY - active.startY + scrolled
    const own = active.rects[active.from]!
    const center = own.top + active.height / 2 + dy
    let above = 0
    active.rects.forEach((rect, index) => {
      if (index !== active.from && rect.top + rect.height / 2 < center) above += 1
    })
    const to = Math.max(0, Math.min(active.rows.length - 1, above))
    active.to = to
    active.rows.forEach((row, index) => {
      if (index === active.from) {
        row.style.transform = `translateY(${dy}px)`
        return
      }
      let shift = 0
      if (index > active.from && index <= to) shift = -active.height
      else if (index >= to && index < active.from) shift = active.height
      if (shift) row.style.transform = `translateY(${shift}px)`
      else row.style.removeProperty('transform')
    })
    if (!active.marker) return
    const target = active.rects[to]!
    const markerY = to === active.from
      ? own.top
      : to < active.from ? target.top : target.bottom - active.height
    active.marker.style.top = `${markerY - active.listTop}px`
    active.marker.hidden = to === active.from
  }

  const autoscroll = () => {
    const active = session
    if (!active || !active.lifted) return
    active.scrollHandle = null
    const scroller = options.scroller()
    if (scroller) {
      const bounds = scroller.getBoundingClientRect()
      const topGap = active.lastY - bounds.top
      const bottomGap = bounds.bottom - active.lastY
      let delta = 0
      if (topGap < AUTOSCROLL_EDGE_PX) {
        delta = -AUTOSCROLL_MAX_PX * Math.min(1, (AUTOSCROLL_EDGE_PX - Math.max(0, topGap)) / AUTOSCROLL_EDGE_PX)
      } else if (bottomGap < AUTOSCROLL_EDGE_PX) {
        delta = AUTOSCROLL_MAX_PX * Math.min(1, (AUTOSCROLL_EDGE_PX - Math.max(0, bottomGap)) / AUTOSCROLL_EDGE_PX)
      }
      const room = delta < 0
        ? scroller.scrollTop
        : scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
      const step = Math.sign(delta) * Math.min(Math.abs(delta), Math.max(0, room))
      if (step) scroller.scrollTop += step
    }
    layout(active)
    active.scrollHandle = scheduler.request(autoscroll)
  }

  const lift = (active: GripSession) => {
    active.lifted = true
    liftedList = token
    options.onLiftChange(true)
    const row = active.rows[active.from]
    if (row) row.dataset.lifted = 'true'
    active.rows.forEach((candidate, index) => {
      if (index !== active.from) candidate.dataset.shifting = 'true'
    })
    const list = options.listElement()
    const host = list?.parentElement
    if (host) {
      const marker = document.createElement('div')
      marker.className = 'mod-reorder-marker'
      marker.setAttribute('aria-hidden', 'true')
      marker.hidden = true
      host.append(marker)
      active.marker = marker
    }
    active.scrollHandle = scheduler.request(autoscroll)
  }

  const sameIds = (left: readonly string[], right: readonly string[]) => (
    left.length === right.length && left.every((id, index) => right[index] === id)
  )

  const pointer = mountPointerGesture(grip, {
    scheduler,
    isEnabled: () => !disposed
      && options.interactive()
      && options.ids().length >= 2
      && liftedList === null
      && options.canStart(),
    start: (event) => {
      if (event.button !== 0) return null
      options.settle()
      if (disposed || !options.interactive()) return null
      grip.focus({ preventScroll: true })
      const ids = [...options.ids()]
      const id = options.currentId()
      const from = ids.indexOf(id)
      const rows = [...options.rows()]
      if (from < 0 || rows.length !== ids.length) return null
      const rects = rows.map((row) => {
        const rect = row.getBoundingClientRect()
        return { top: rect.top, bottom: rect.bottom, height: rect.height }
      })
      const scroller = options.scroller()
      const host = options.listElement()?.parentElement
      const active: GripSession = {
        pointerId: event.pointerId,
        id,
        from,
        to: from,
        frozen: ids,
        rows,
        rects,
        listTop: host?.getBoundingClientRect().top ?? 0,
        startY: event.clientY,
        lastY: event.clientY,
        startScrollTop: scroller?.scrollTop ?? 0,
        height: rects[from]?.height ?? 0,
        lifted: false,
        marker: null,
        scrollHandle: null,
        outsideRelease: null,
      }
      active.outsideRelease = (release: PointerEvent) => {
        if (release.pointerId !== active.pointerId || release.target === grip) return
        if (session === active) pointer.cancel('lost-pointer-capture')
      }
      window.addEventListener('pointerup', active.outsideRelease, true)
      session = active
      return active
    },
    frame: (active, event) => {
      if (session !== active) return
      active.lastY = event.clientY
      if (!active.lifted) {
        if (Math.abs(event.clientY - active.startY) < LIFT_THRESHOLD_PX) return
        lift(active)
      }
      layout(active)
    },
    complete: (active, event) => {
      const lifted = active.lifted
      const to = active.to
      const scroller = options.scroller()
      const bounds = scroller?.getBoundingClientRect()
      const outside = bounds !== undefined && bounds.height > 0 && (
        event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom
      )
      clearVisuals(active)
      if (!lifted || outside || disposed) return
      const latest = options.ids()
      if (!sameIds(active.frozen, latest)) return
      const from = latest.indexOf(active.id)
      if (from < 0 || to === from) return
      options.submit(active.id, to)
    },
    cancel: (active) => {
      clearVisuals(active)
    },
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (historyDirection(event)) return
    event.stopPropagation()
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    hideModTooltip(true)
    if (disposed || session || !options.interactive()) return
    options.settle()
    const ids = options.ids()
    const id = options.currentId()
    const from = ids.indexOf(id)
    if (from < 0) return
    const to = event.key === 'ArrowUp' ? from - 1 : from + 1
    if (to < 0 || to >= ids.length) return
    options.submit(id, to)
  }
  grip.addEventListener('keydown', onKeyDown)
  update()

  return {
    element: grip,
    update,
    cancel() {
      const active = session
      if (!active) return false
      pointer.cancel('disabled')
      if (session === active) clearVisuals(active)
      return true
    },
    dispose() {
      if (disposed) return
      disposed = true
      disposeTooltip()
      grip.removeEventListener('pointerdown', dropTooltip)
      pointer.dispose()
      if (session) clearVisuals(session)
      grip.removeEventListener('keydown', onKeyDown)
      grip.remove()
    },
  }
}
