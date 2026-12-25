import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Button } from '../primitives'
import { words } from '../../shared/words'
import { ModalShell } from './ModalShell'

export type ConfirmDialogOptions = Readonly<{
  title: string
  message: string
  confirmLabel: string
  cancelLabel?: string
  tone?: 'primary' | 'danger'
}>

export type DialogService = Readonly<{
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>
}>

export type DialogRequest = Readonly<{
  id: number
  options: ConfirmDialogOptions
  returnFocus: HTMLElement | null
  resolve: (value: boolean) => void
}>

export const DialogContext = createContext<DialogService | null>(null)

export function useDialogs(): DialogService {
  const dialogs = useContext(DialogContext)
  if (!dialogs) throw new Error('useDialogs must be used inside OverlayProvider')
  return dialogs
}

function activeElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null
}

type DeferredSettlement<Value> =
  | Readonly<{ pending: false }>
  | Readonly<{ pending: true; value: Value }>

function useDialogExit<Value>(complete: (value: Value) => void) {
  const [open, setOpen] = useState(true)
  const settlementRef = useRef<DeferredSettlement<Value>>({ pending: false })
  const completeRef = useRef(complete)
  completeRef.current = complete

  const requestClose = useCallback((value: Value) => {
    if (settlementRef.current.pending) return
    settlementRef.current = { pending: true, value }
    setOpen(false)
  }, [])

  const completeExit = useCallback(() => {
    const settlement = settlementRef.current
    if (!settlement.pending) return
    settlementRef.current = { pending: false }
    completeRef.current(settlement.value)
  }, [])

  return { open, requestClose, completeExit } as const
}

export function useDialogQueue() {
  const [active, setActiveState] = useState<DialogRequest | null>(null)
  const activeRef = useRef<DialogRequest | null>(null)
  const pendingRef = useRef<DialogRequest[]>([])
  const trainReturnFocusRef = useRef<HTMLElement | null>(null)
  const nextIdRef = useRef(1)

  const setActive = useCallback((request: DialogRequest | null) => {
    activeRef.current = request
    setActiveState(request)
  }, [])

  const returnFocusForRequest = () => {
    if (!activeRef.current && pendingRef.current.length === 0) {
      trainReturnFocusRef.current = activeElement()
    }
    return trainReturnFocusRef.current
  }

  const confirm = useCallback((options: ConfirmDialogOptions) => {
    return new Promise<boolean>((resolve) => {
      const request: DialogRequest = {
        id: nextIdRef.current++,
        options,
        returnFocus: returnFocusForRequest(),
        resolve,
      }
      if (activeRef.current) pendingRef.current.push(request)
      else setActive(request)
    })
  }, [setActive])

  const settle = useCallback((requestId: number, value: boolean) => {
    const current = activeRef.current
    if (!current || current.id !== requestId) return
    current.resolve(value)

    const next = pendingRef.current.shift() ?? null
    setActive(next)
    if (!next) trainReturnFocusRef.current = null
  }, [setActive])

  const cancelAll = useCallback((updateState: boolean) => {
    const requests = [
      ...(activeRef.current ? [activeRef.current] : []),
      ...pendingRef.current,
    ]
    activeRef.current = null
    pendingRef.current = []
    trainReturnFocusRef.current = null
    for (const request of requests) request.resolve(false)
    if (updateState) setActiveState(null)
  }, [])

  const service = useMemo<DialogService>(() => ({ confirm }), [confirm])
  return { active, cancelAll, service, settle } as const
}

export function DialogPresenter({
  request,
  settle,
}: {
  request: DialogRequest
  settle: (requestId: number, value: boolean) => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(request.returnFocus)
  const options = request.options
  const exit = useDialogExit<boolean>(value => settle(request.id, value))
  return (
    <ModalShell
      open={exit.open}
      title={options.title}
      dismissOnBackdrop={false}
      initialFocusRef={cancelRef}
      returnFocusRef={returnFocusRef}
      onDismiss={() => exit.requestClose(false)}
      onExitComplete={exit.completeExit}
      footer={
        <>
          <Button ref={cancelRef} variant="ghost" onClick={() => exit.requestClose(false)}>
            {options.cancelLabel ?? words.cancel}
          </Button>
          <Button
            variant={options.tone === 'danger' ? 'danger-confirm' : 'primary'}
            onClick={() => exit.requestClose(true)}
          >
            {options.confirmLabel}
          </Button>
        </>
      }
    >
      <p className="e-dialog-message t-prose-s">{options.message}</p>
    </ModalShell>
  )
}

export function DialogContextProvider({
  service,
  children,
}: {
  service: DialogService
  children: ReactNode
}) {
  return <DialogContext.Provider value={service}>{children}</DialogContext.Provider>
}
