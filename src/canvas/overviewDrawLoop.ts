export const QUIET_FRAMES_BEFORE_SLEEP = 10

export type OverviewDrawLoop = {
  wake(): void
  dispose(): void
}

export function createOverviewDrawLoop({
  canvas,
  isDirty,
  markDirty,
  draw,
}: {
  canvas: HTMLCanvasElement
  isDirty: () => boolean
  markDirty: () => void
  draw: () => void
}): OverviewDrawLoop {
  const root = canvas.closest('.react-flow')
  let viewportElement: HTMLElement | null = null
  let lastTransform: string | null = null
  let scheduledFrame: number | null = null
  let quietFrames = 0
  let disposed = false
  let pixelRatioQuery: MediaQueryList | null = null

  const wake = () => {
    quietFrames = 0
    if (disposed || scheduledFrame !== null) return
    scheduledFrame = requestAnimationFrame(runFrame)
  }

  const runFrame = () => {
    scheduledFrame = null
    if (disposed) return
    const transform = viewportElement?.style.transform ?? ''
    const changed = isDirty() || transform !== lastTransform
    if (changed) {
      lastTransform = transform
      draw()
    }
    quietFrames = changed ? 0 : quietFrames + 1
    if (scheduledFrame === null && quietFrames < QUIET_FRAMES_BEFORE_SLEEP) {
      scheduledFrame = requestAnimationFrame(runFrame)
    }
  }

  const transformObserver = new MutationObserver(wake)
  const structureObserver = new MutationObserver(() => {
    const previousElement = viewportElement
    trackViewportElement()
    if (viewportElement !== previousElement) {
      lastTransform = null
      wake()
    }
  })

  const trackViewportElement = () => {
    if (!root) return
    const nextElement = root.querySelector<HTMLElement>('.react-flow__viewport')
    if (nextElement && nextElement === viewportElement) return
    viewportElement = nextElement
    transformObserver.disconnect()
    structureObserver.disconnect()
    if (!viewportElement) {
      structureObserver.observe(root, { childList: true, subtree: true })
      return
    }
    transformObserver.observe(viewportElement, { attributes: true, attributeFilter: ['style'] })
    for (let parent = viewportElement.parentElement; parent; parent = parent.parentElement) {
      structureObserver.observe(parent, { childList: true })
      if (parent === root) break
    }
  }

  const watchPixelRatio = () => {
    pixelRatioQuery?.removeEventListener('change', onPixelRatioChange)
    pixelRatioQuery = window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`) ?? null
    pixelRatioQuery?.addEventListener('change', onPixelRatioChange)
  }
  const onPixelRatioChange = () => {
    watchPixelRatio()
    markDirty()
  }

  trackViewportElement()
  watchPixelRatio()
  runFrame()

  return {
    wake,
    dispose() {
      disposed = true
      transformObserver.disconnect()
      structureObserver.disconnect()
      pixelRatioQuery?.removeEventListener('change', onPixelRatioChange)
      if (scheduledFrame !== null) cancelAnimationFrame(scheduledFrame)
      scheduledFrame = null
    },
  }
}
