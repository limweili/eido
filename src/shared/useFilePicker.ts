import { useEffect, useRef } from 'react'
import { duringFileOperation } from './unsentWork'

export function useFilePicker() {
  const input = useRef<HTMLInputElement>(null)
  const closed = useRef<() => void>(undefined)
  useEffect(() => () => closed.current?.(), [])
  const open = () => {
    const picker = input.current
    if (!picker) return
    closed.current?.()
    void duringFileOperation(() => new Promise<void>((resolve) => {
      closed.current = resolve
      picker.addEventListener('change', () => resolve(), { once: true })
      picker.addEventListener('cancel', () => resolve(), { once: true })
      picker.click()
    }))
  }
  return { input, open }
}
