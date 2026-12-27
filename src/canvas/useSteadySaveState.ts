import { useEffect, useState } from 'react'
import { useGraph } from '../graph/store'

export const SAVED_LABEL_DELAY_MS = 300

export function useSteadySaveState() {
  const [shown, setShown] = useState(() => useGraph.getState().saveState)

  useEffect(() => {
    let current = shown
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (next: typeof current) => {
      clearTimeout(timer)
      if (current === 'saving' && next === 'saved') {
        timer = setTimeout(() => {
          current = next
          setShown(next)
        }, SAVED_LABEL_DELAY_MS)
        return
      }
      current = next
      setShown(next)
    }
    show(useGraph.getState().saveState)
    const unsubscribe = useGraph.subscribe((state, previous) => {
      if (state.saveState !== previous.saveState) show(state.saveState)
    })
    return () => {
      clearTimeout(timer)
      unsubscribe()
    }
  }, [])

  return shown
}
