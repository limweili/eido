import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { UpdateSurface } from '../../electron/updateBridgeContract'
import { useGraph } from '../graph/store'
import { restartHold, unsentTextOutOfView, unsentTexts, type RestartHold } from '../shared/unsentWork'
import {
  updateDownloadedLabel,
  updateNotInstalledLabel,
  updateOfferedLabel,
  updateStageWords,
  updateWords,
} from '../shared/updateWords'
import { useOverlayContract } from '../ui/overlays'
import { Button, StateWord, TextArea } from '../ui/primitives'
import { UPDATE_NOTICE_METRICS } from '../ui/tokens'
import { holdInputForUpdate, setInputHeld } from './updateInputHold'

type Shown<Kind extends UpdateSurface['kind']> = Extract<UpdateSurface, { kind: Kind }>

const NOTICE_STYLE = {
  '--e-update-notice-width': `${UPDATE_NOTICE_METRICS.width}px`,
} as CSSProperties
const RESTART_CHECK_INTERVAL_MS = 1_000

export function UpdateSurfaces() {
  const [surface, setSurface] = useState<UpdateSurface>({ kind: 'none' })
  const [unsentAtHalt, setUnsentAtHalt] = useState<string>()
  const hydrated = useGraph((state) => state.hydrated)
  const restartChosen = useRef(false)
  const wait = useRestartWhenClear(surface.kind === 'ready' ? surface : undefined, restartChosen)
  useEffect(() => window.eidoUpdates?.watch((next) => {
    if (next.kind === 'halted') {
      const unsent = unsentTexts().join('\n\n')
      setUnsentAtHalt((kept) => kept ?? unsent)
    }
    if (next.kind !== 'ready' && next.kind !== 'working') restartChosen.current = false
    holdInputForUpdate(next)
    setSurface(next)
  }), [])

  if (surface.kind === 'halted') return <UpdateHalt halt={surface} unsentText={unsentAtHalt} />
  if (!hydrated || surface.kind === 'none') return null
  if (surface.kind === 'ready') {
    return wait
      ? <UpdateWaiting wait={wait} onRestart={() => restartNow(restartChosen)} />
      : <UpdateWorking work={{ kind: 'working', version: surface.version, stage: 'checking' }} />
  }
  if (surface.kind === 'working') return <UpdateWorking work={surface} />
  return <UpdateChoice surface={surface} />
}

function answer(action: 'install' | 'later' | 'ask-again' | 'download' | 'dismiss'): void {
  window.eidoUpdates?.respond(action).catch((error: unknown) => {
    console.error('EIDO_UPDATE_ANSWER_NOT_DELIVERED:', error)
  })
}

type RestartWait = Readonly<{ hold: RestartHold; outOfView?: string }>

function useRestartWhenClear(
  ready: Shown<'ready'> | undefined,
  restartChosen: RefObject<boolean>,
): RestartWait | undefined {
  const [wait, setWait] = useState<RestartWait>()
  useEffect(() => {
    const showHold = (hold: RestartHold | undefined) =>
      setWait(hold && { hold, outOfView: unsentTextOutOfView() })
    if (!ready) return showHold(undefined)
    let held = restartUnlessHeld(restartChosen)
    showHold(held)
    if (!held) return
    const timer = window.setInterval(() => {
      const before = held
      held = heldNow(restartChosen)
      if (held) showHold(held)
      else if (!before) answer('ask-again')
    }, RESTART_CHECK_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [ready, restartChosen])
  return wait
}

function heldNow(restartChosen: RefObject<boolean>): RestartHold | undefined {
  const hold = restartHold()
  return hold === 'text' && restartChosen.current ? undefined : hold
}

function restartUnlessHeld(restartChosen: RefObject<boolean>): RestartHold | undefined {
  if (!heldNow(restartChosen)) setInputHeld(true)
  const held = heldNow(restartChosen)
  if (held) setInputHeld(false)
  else restart(restartChosen)
  return held
}

function restartNow(restartChosen: RefObject<boolean>): void {
  if (restartHold() === 'file') return
  restartChosen.current = true
  restart(restartChosen)
}

function restart(restartChosen: RefObject<boolean>): void {
  setInputHeld(true)
  window.eidoUpdates?.respond('restart').catch((error: unknown) => {
    restartChosen.current = false
    setInputHeld(false)
    console.error('EIDO_UPDATE_ANSWER_NOT_DELIVERED:', error)
  })
}

function UpdateWaiting({ wait, onRestart }: { wait: RestartWait; onRestart: () => void }) {
  return (
    <aside
      className="update-notice"
      role="status"
      aria-label={updateWords.workingLabel}
      style={NOTICE_STYLE}
    >
      <p className="update-notice__line t-title">{updateWords.readyTitle}</p>
      <p className="update-notice__line t-hint">
        {wait.hold === 'file' ? updateWords.waitsForFile : updateWords.waitsForText}
        {wait.hold === 'text' && wait.outOfView && ` ${wait.outOfView}`}
      </p>
      {wait.hold === 'text' && (
        <div className="update-notice__actions">
          <Button variant="primary" onClick={onRestart}>
            {updateWords.restartNow}
          </Button>
        </div>
      )}
    </aside>
  )
}

function UpdateChoice({ surface }: { surface: Shown<'offer'> | Shown<'failed'> }) {
  const failed = surface.kind === 'failed'
  return (
    <aside
      className="update-notice"
      role="status"
      aria-label={failed ? updateWords.failedLabel : updateWords.offerLabel}
      style={NOTICE_STYLE}
    >
      <p className="update-notice__line t-title">
        {failed ? updateWords.failedTitle : updateWords.offerTitle}
      </p>
      <p className="update-notice__line t-hint">
        {failed
          ? `${updateNotInstalledLabel(surface.version)} ${surface.rejected
            ? updateWords.failedRejectedHint
            : updateWords.failedHint}`
          : `${updateOfferedLabel(surface.version)} ${updateWords.offerHint}`}
      </p>
      <div className="update-notice__actions">
        <button
          type="button"
          className="update-notice__later t-ui e-borderless-focus"
          onClick={() => answer(failed ? 'dismiss' : 'later')}
        >
          {failed ? updateWords.failedDismiss : updateWords.later}
        </button>
        <Button variant="primary" onClick={() => answer(failed ? 'download' : 'install')}>
          {failed ? updateWords.download : updateWords.install}
        </Button>
      </div>
    </aside>
  )
}

function UpdateWorking({ work }: { work: Shown<'working'> }) {
  return (
    <aside
      className="update-notice"
      role="status"
      aria-label={updateWords.workingLabel}
      style={NOTICE_STYLE}
    >
      <p className="update-notice__line t-title">{updateWords.workingTitle}</p>
      <div className="update-notice__state">
        <StateWord tone="running">{updateStageWords[work.stage]}</StateWord>
        {work.receivedBytes !== undefined && (
          <span className="update-notice__size t-value">
            {updateDownloadedLabel(work.receivedBytes, work.totalBytes)}
          </span>
        )}
      </div>
    </aside>
  )
}

function UpdateHalt({ halt, unsentText }: { halt: Shown<'halted'>; unsentText?: string }) {
  const actionRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const hintId = useId()
  const unsentId = useId()

  useEffect(() => {
    const keepKeysFromBoard = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') event.stopPropagation()
    }
    window.addEventListener('keydown', keepKeysFromBoard, true)
    window.addEventListener('keyup', keepKeysFromBoard, true)
    return () => {
      window.removeEventListener('keydown', keepKeysFromBoard, true)
      window.removeEventListener('keyup', keepKeysFromBoard, true)
    }
  }, [])

  const contract = useOverlayContract({
    dismissOnEscape: false,
    dismissOnBackdrop: false,
    initialFocusRef: actionRef,
    onDismiss: () => undefined,
  })
  if (!contract.overlayRoot) return null

  const recalled = halt.reason === 'recalled'
  const work = halt.saved === 'saving'
    ? updateWords.workSaving
    : halt.saved ? updateWords.workSaved : updateWords.workMaybeNotSaved
  const next = !recalled
    ? updateWords.unsupportedNext
    : halt.hasNewerVersion ? updateWords.recalledNext : updateWords.recalledNextWithoutNewer
  return createPortal(
    <section
      ref={(element) => {
        contract.scopeRef.current = element
        contract.surfaceRef.current = element
      }}
      className="update-halt"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={hintId}
      tabIndex={-1}
    >
      <div className="update-halt__content">
        <h2 id={titleId} className="t-display update-halt__title">
          {recalled ? updateWords.recalledTitle : updateWords.unsupportedTitle}
        </h2>
        <p id={hintId} className="t-hint update-halt__hint">
          {recalled ? updateWords.recalledReason : updateWords.unsupportedReason}{' '}
          {work}{' '}
          {next}
        </p>
        {unsentText && (
          <div className="update-halt__unsent">
            <label htmlFor={unsentId} className="t-hint">{updateWords.unsentTextLabel}</label>
            <TextArea id={unsentId} readOnly rows={6} value={unsentText} />
          </div>
        )}
        <Button ref={actionRef} variant="primary" onClick={() => answer('download')}>
          {updateWords.download}
        </Button>
      </div>
    </section>,
    contract.overlayRoot,
  )
}
