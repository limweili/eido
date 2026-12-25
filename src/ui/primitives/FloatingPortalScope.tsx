import {
  createContext,
  useContext,
  useState,
  type ReactNode,
} from 'react'

const FloatingPortalDestinationContext = createContext<HTMLElement | null | undefined>(
  undefined,
)

export function FloatingPortalScope({
  className,
  children,
}: {
  className: string
  children: ReactNode
}) {
  const [destination, setDestination] = useState<HTMLDivElement | null>(null)
  return (
    <FloatingPortalDestinationContext.Provider value={destination}>
      {children}
      <div
        ref={setDestination}
        className={className}
        data-eido-floating-destination=""
      />
    </FloatingPortalDestinationContext.Provider>
  )
}

export function useFloatingPortalDestination(): HTMLElement | null {
  const scopedDestination = useContext(FloatingPortalDestinationContext)
  if (scopedDestination !== undefined) return scopedDestination
  return typeof document === 'undefined' ? null : document.body
}
