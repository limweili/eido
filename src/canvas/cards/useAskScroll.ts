import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

export function useAskScroll(stage: RefObject<HTMLDivElement | null>, versionId: string | undefined, running: boolean, last: object | undefined) {
  const [away, setAway] = useState(false)
  const following = useRef(true)
  const wasRunning = useRef(false)
  const top = useRef(0)
  const measure = useCallback(() => {
    const el = stage.current
    if (!el) return
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop
    const movedUp = el.scrollTop < top.current - 1
    top.current = el.scrollTop
    if (gap <= 2) following.current = true
    else if (movedUp || !wasRunning.current) following.current = false
    setAway(gap > 2 && !following.current && el.clientHeight > 36)
  }, [stage])

  const jump = useCallback(() => {
    const el = stage.current
    if (!el) return
    following.current = true
    el.scrollTop = el.scrollHeight
    top.current = el.scrollTop
    setAway(false)
  }, [stage])

  useLayoutEffect(() => {
    const streaming = running || wasRunning.current
    wasRunning.current = running
    if (streaming && following.current) jump()
    else measure()
  }, [versionId, running, last, jump, measure])

  const hasMessages = !!last
  useLayoutEffect(() => {
    const el = stage.current
    if (!el || !hasMessages || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (wasRunning.current && following.current) jump()
      else measure()
    })
    observer.observe(el)
    const thread = el.querySelector('.ask-thread')
    if (thread) observer.observe(thread)
    return () => observer.disconnect()
  }, [stage, hasMessages, jump, measure])
  return { away, measure, jump }
}
