import { useCallback, useInsertionEffect, useRef } from 'react'

export function useLatestHandler<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
): (...args: Args) => Result {
  const latestHandlerRef = useRef(handler)
  useInsertionEffect(() => {
    latestHandlerRef.current = handler
  })
  return useCallback((...args: Args) => latestHandlerRef.current(...args), [])
}
