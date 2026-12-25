import { useCallback, useId, type ComponentProps } from 'react'
import { modChromeWords } from '../../shared/words'
import { Button, Popover, Tooltip } from '../../ui/primitives'
import type { Mod } from '../model'
import { normalizeTreatmentOverride, readModContext } from '../prompt'
import { modIdentityStyle } from './identityWell'

export const modContextWords = {
  aiContext: 'AI context',
  editPrompts: 'Edit prompts',
  aiGuide: 'AI guide',
  custom: 'Custom',
  edit: 'Edit guide',
  editGuide: 'Edit AI guide',
  editPromptsTip: 'Open Mod settings',
  editGuideTip: 'Edit AI guide',
} as const

export type ModContextPopoverProps = Readonly<{
  mod: Mod
  open: boolean
  onOpenChange: (open: boolean) => void
  onEditPrompts?: () => void
  onEditTreatment?: () => void
  side?: 'top' | 'bottom'
  maxHeight?: number
  sideOffset?: number
  collisionPadding?: number
  trigger: ComponentProps<typeof Popover>['trigger']
}>

export function ModContextPopover({
  mod,
  open,
  onOpenChange,
  onEditPrompts,
  onEditTreatment,
  side,
  maxHeight,
  sideOffset,
  collisionPadding,
  trigger,
}: ModContextPopoverProps) {
  const context = readModContext(mod)
  const custom = normalizeTreatmentOverride(mod, mod.treatOverride ?? '') !== null
  const { style } = modIdentityStyle(mod.accent)
  const noteLabelId = `mod-context-note-${useId().replace(/:/g, '')}`
  const focusOnMount = useCallback((node: HTMLDivElement | null) => {
    const target = node?.querySelector<HTMLElement>('[data-mod-context-focus]')
    target?.focus({ preventScroll: true })
  }, [])

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      dismissOnTab={false}
      ariaHasPopup="dialog"
      side={side}
      sideOffset={sideOffset ?? 8}
      collisionPadding={collisionPadding ?? 12}
      trigger={trigger}
    >
      <div
        ref={focusOnMount}
        className="mod-context-popover"
        role="dialog"
        aria-label={modChromeWords.context}
        style={{
          ...style,
          ...(maxHeight === undefined ? {} : { maxHeight }),
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className="mod-context-popover__head">
          <div
            className="mod-context-popover__heading t-micro"
            role="heading"
            aria-level={2}
            tabIndex={-1}
            data-mod-context-focus={onEditPrompts ? undefined : ''}
          >
            {modContextWords.aiContext}
          </div>
          {onEditPrompts && (
            <Tooltip content={modContextWords.editPromptsTip}>
              <Button
                className="mod-context-popover__edit"
                data-mod-context-focus=""
                variant="ghost"
                size="inline"
                onClick={onEditPrompts}
              >
                {modContextWords.editPrompts}
              </Button>
            </Tooltip>
          )}
        </div>
        <ul className="mod-context-popover__sentences">
          {context.sentences.map((sentence, index) => (
            <li
              key={`${index}:${sentence.text}`}
              className={`mod-context-popover__sentence${sentence.mute ? ' is-muted' : ''}`}
              dangerouslySetInnerHTML={{ __html: sentence.html }}
            />
          ))}
        </ul>
        <section className="mod-context-popover__note" aria-labelledby={noteLabelId}>
          <div className="mod-context-popover__note-head">
            <span id={noteLabelId} className="mod-context-popover__note-label t-micro">
              {modContextWords.aiGuide}
            </span>
            {custom && (
              <span className="mod-context-popover__badge">{modContextWords.custom}</span>
            )}
            {onEditTreatment && (
              <Tooltip content={modContextWords.editGuideTip}>
                <Button
                  className="mod-context-popover__edit"
                  variant="ghost"
                  size="inline"
                  aria-label={modContextWords.editGuide}
                  onClick={onEditTreatment}
                >
                  {modContextWords.edit}
                </Button>
              </Tooltip>
            )}
          </div>
          <p className="mod-context-popover__treatment">{context.treatment}</p>
        </section>
      </div>
    </Popover>
  )
}
