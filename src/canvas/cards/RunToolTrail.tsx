import { memo, useCallback, useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { dragBlockingClass } from '../cardInteraction'
import { runToolPresentation } from './runToolVocabulary'
import type { RunToolStep } from '../../graph/types'
import { toolTrailMoreLabel, toolTrailSummaryLabel } from '../../shared/words'

export const TOOL_TRAIL_FIRST_STEPS = 5

export const RunToolTrail = memo(function RunToolTrail({
  steps,
  running,
  selected,
}: {
  steps: readonly RunToolStep[]
  running: boolean
  selected: boolean
}) {
  const [open, setOpen] = useState(running)
  const [drawn, setDrawn] = useState(running)
  const [showAll, setShowAll] = useState(running)
  const [opening, setOpening] = useState(0)

  useEffect(() => {
    setOpen(running)
    if (running) {
      setDrawn(true)
      setShowAll(true)
    }
  }, [running])

  const onToggle = useCallback((event: { currentTarget: HTMLDetailsElement }) => {
    const nowOpen = event.currentTarget.open
    setOpen(nowOpen)
    if (nowOpen) {
      setDrawn(true)
      if (!running) {
        setShowAll(false)
        setOpening((count) => count + 1)
      }
    }
  }, [running])

  const shown = showAll ? steps : steps.slice(0, TOOL_TRAIL_FIRST_STEPS)
  const remainder = steps.length - shown.length

  const lookups = steps.filter((step) => runToolPresentation(step).lookup).length
  const counted = lookups > 0 ? lookups : steps.length

  return (
    <details
      className={`tool-trail ${dragBlockingClass(selected)}`}
      open={open}
      onToggle={onToggle}
      onClick={(event) => event.stopPropagation()}
    >
      <summary
        className="tool-trail__summary"
        onPointerDown={() => setDrawn(true)}
        onFocus={() => setDrawn(true)}
      >
        <ChevronDown className="tool-trail__chevron" size={12} aria-hidden="true" />
        {toolTrailSummaryLabel(counted, running, lookups)}
      </summary>
      {drawn && (
        <ToolSteps
          key={opening}
          steps={shown}
          remainder={remainder}
          onShowAll={() => setShowAll(true)}
        />
      )}
    </details>
  )
})

function ToolSteps({
  steps,
  remainder,
  onShowAll,
}: {
  steps: readonly RunToolStep[]
  remainder: number
  onShowAll: () => void
}) {
  return (
    <ol className="tool-trail__steps">
      {steps.map((step, index) => (
        <ToolStepRow step={step} key={`${step.kind}:${step.detail}:${index}`} />
      ))}
      {remainder > 0 && (
        <li className="tool-trail__step tool-trail__step--rest">
          <button type="button" className="tool-trail__more" onClick={onShowAll}>
            {toolTrailMoreLabel(remainder)}
          </button>
        </li>
      )}
    </ol>
  )
}

function ToolStepRow({ step }: { step: RunToolStep }) {
  const [open, setOpen] = useState(false)
  const [drawn, setDrawn] = useState(false)
  const { Icon, label, href, body } = runToolPresentation(step)
  const destination = href(step)
  const text = label(step)
  const passage = body(step)

  return (
    <li className="tool-trail__step">
      {passage === null ? (
        <div className="tool-trail__step-line">
          <Icon size={12} aria-hidden="true" />
          {destination ? (
            <a
              className="tool-trail__what tool-trail__link"
              href={destination}
              target="_blank"
              rel="noreferrer"
              onClick={openAway}
            >
              {text}
            </a>
          ) : (
            <span className="tool-trail__what">{text}</span>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="tool-trail__step-line tool-trail__step-line--pressable"
          aria-expanded={open}
          onPointerDown={() => setDrawn(true)}
          onFocus={() => setDrawn(true)}
          onClick={() => {
            setDrawn(true)
            setOpen((wasOpen) => !wasOpen)
          }}
        >
          <Icon size={12} aria-hidden="true" />
          <span className="tool-trail__what">{text}</span>
          <span className="tool-trail__reveal" aria-hidden="true">
            <ChevronDown size={12} />
          </span>
        </button>
      )}
      {drawn && passage !== null && (
        <div className="tool-trail__step-drawer" data-open={open || undefined}>
          <div className="tool-trail__step-body">
            {destination ? (
              <a
                className="tool-trail__step-passage tool-trail__link"
                href={destination}
                target="_blank"
                rel="noreferrer"
                onClick={openAway}
              >
                {passage}
              </a>
            ) : (
              <p className="tool-trail__step-passage">{passage}</p>
            )}
          </div>
        </div>
      )}
    </li>
  )
}

function openAway(event: { currentTarget: HTMLAnchorElement; preventDefault: () => void }): void {
  event.preventDefault()
  window.open(event.currentTarget.href, '_blank', 'noopener,noreferrer')
}
