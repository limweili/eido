// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from '@testing-library/react'
import { Suspense, startTransition, use, useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, describe, expect, it } from 'vitest'
import { useLatestHandler } from './useLatestHandler'

afterEach(cleanup)

describe('useLatestHandler', () => {
  it('keeps one identity and passes arguments and the result of the latest handler', () => {
    const { result, rerender } = renderHook(
      ({ factor }) => useLatestHandler((value: number) => value * factor),
      { initialProps: { factor: 2 } },
    )
    const first = result.current
    expect(first(5)).toBe(10)
    rerender({ factor: 3 })
    expect(result.current).toBe(first)
    expect(first(5)).toBe(15)
  })

  it('runs the new handler for an event a child sends from its layout effect in the same commit', () => {
    const seen: string[] = []
    function Child({ value, send }: { value: string; send: () => string }) {
      useLayoutEffect(() => {
        seen.push(`${value}:${send()}`)
      }, [send, value])
      return null
    }
    function Parent({ value }: { value: string }) {
      return <Child value={value} send={useLatestHandler(() => value)} />
    }
    const { rerender } = render(<Parent value="first" />)
    rerender(<Parent value="second" />)
    expect(seen).toEqual(['first:first', 'second:second'])
  })

  it('runs the new handler in the same tick as the change, before any later task', () => {
    let setValue!: (value: string) => void
    let send!: () => string
    function Owner() {
      const [value, set] = useState('first')
      setValue = set
      send = useLatestHandler(() => value)
      return null
    }
    render(<Owner />)
    act(() => {
      flushSync(() => setValue('second'))
      expect(send()).toBe('second')
      flushSync(() => setValue('third'))
      expect(send()).toBe('third')
    })
  })

  it('keeps the committed handler while a newer render is suspended', async () => {
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    let setValue!: (value: string) => void
    let send!: () => string
    const rendered: string[] = []
    function Gate({ value }: { value: string }) {
      if (value === 'second') use(pending)
      return null
    }
    function Owner() {
      const [value, set] = useState('first')
      setValue = set
      rendered.push(value)
      send = useLatestHandler(() => value)
      return <Gate value={value} />
    }
    render(<Suspense fallback={null}><Owner /></Suspense>)
    await act(async () => startTransition(() => setValue('second')))
    expect(rendered).toContain('second')
    expect(send()).toBe('first')
    await act(async () => release())
    expect(send()).toBe('second')
  })
})
