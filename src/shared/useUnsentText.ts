import { useLayoutEffect, useRef } from 'react'
import { holdUnsavedChange, holdUnsentText } from './unsentWork'

export function useUnsentText(texts: readonly string[], outOfView?: string): void {
  const latest = useRef({ texts, outOfView })
  useLayoutEffect(() => { latest.current = { texts, outOfView } })
  useLayoutEffect(() => holdUnsentText(() => latest.current.texts, () => latest.current.outOfView), [])
}

export function useUnsavedChange(unsaved: boolean): void {
  const latest = useRef(unsaved)
  useLayoutEffect(() => { latest.current = unsaved })
  useLayoutEffect(() => holdUnsavedChange(() => latest.current), [])
}
