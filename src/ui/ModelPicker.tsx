import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { isLocalHarness, type AiProvider, type LocalHarnessId } from '../brain/aiProviderTypes'
import { cliModelChoices, cliModelLabel, loadCliModels, useCliModels } from '../brain/cliModels'
import {
  catalogDisplayName,
  ensureOpenRouterCatalogFresh,
  useOpenRouterCatalog,
} from '../brain/openRouterCatalog'
import type { ReasoningEffort } from '../graph/types'
import { words } from '../shared/words'
import { OpenRouterModelList } from './OpenRouterModelList'
import { useFloatingLayer, type FloatingDismissReason } from './primitives/floating'
import { useFloatingPortalDestination } from './primitives/FloatingPortalScope'
import { Button } from './primitives/controls'
import { focusQuietly } from './primitives/focus'
import { useExitPresence } from './primitives/presence'
import { Segmented } from './primitives/Segmented'
import { Tooltip } from './primitives/Tooltip'
import { reasoningOptionsFor, selectedReasoningOption } from './reasoningOptions'

export type ModelPickerProps = Readonly<{
  provider: AiProvider
  value: string
  savedModels: readonly string[]
  pinnedModels?: readonly string[]
  onTogglePin?: (model: string) => void
  reasoningEffort?: ReasoningEffort
  onReasoningEffortChange?: (effort: ReasoningEffort) => void
  onValueChange: (model: string) => void
  ariaLabel: string
  emptyLabel: string
  variant?: 'field' | 'compact' | 'ghost'
  className?: string
  disabled?: boolean
  triggerContent?: ReactNode
  triggerTitle?: string
  triggerDescription?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  externalAnchorRef?: RefObject<HTMLElement | null>
  hideTrigger?: boolean
  providerControls?: ReactNode
  providerSetup?: { label: string; onConnect: () => void }
}>

type NativeListProps = Pick<ModelPickerProps, 'value' | 'savedModels' | 'ariaLabel' | 'onValueChange' | 'disabled'> & {
  provider: LocalHarnessId
  listboxId: string
  open: boolean
}

function NativeModelList({ provider, value, savedModels, ariaLabel, onValueChange, disabled, listboxId, open }: NativeListProps) {
  const list = useRef<HTMLDivElement>(null)
  const live = useCliModels()[provider]
  const options = cliModelChoices(provider, value, savedModels, live?.models ?? [])
  const [focused, focus] = useState<string>()
  const wanted = focused ?? value
  const active = Math.max(0, options.findIndex(option => option.value === wanted))

  useEffect(() => { if (open) void loadCliModels(provider) }, [open, provider])
  useEffect(() => {
    if (open && !document.activeElement?.closest('.e-model-picker__providers')) {
      const option = list.current?.querySelector<HTMLElement>('[tabindex="0"]')
      if (option) focusQuietly(option, true)
    }
  }, [open])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = event.key === 'ArrowDown' ? (active + 1) % options.length
      : event.key === 'ArrowUp' ? (active + options.length - 1) % options.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : undefined
    if (next === undefined) return
    event.preventDefault()
    event.stopPropagation()
    list.current?.querySelectorAll<HTMLElement>('[role="option"]')[next]?.focus()
  }

  return <>
    <div ref={list} className="e-model-picker__list" id={listboxId}
      role="listbox" aria-label={ariaLabel} aria-busy={live?.loading || undefined} onKeyDown={onKeyDown}>
      {options.map(({ value: slug, label }, index) => (
        <Button key={slug} variant="ghost" role="option" disabled={disabled}
          className="e-picker__option" aria-selected={slug === value} tabIndex={index === active ? 0 : -1}
          onFocus={() => focus(slug)} onClick={() => onValueChange(slug)}>
          <span className="e-picker__option-label">{label}</span>
          {slug === value && <span className="e-picker__check" aria-hidden="true">✓</span>}
        </Button>
      ))}
    </div>
    {live?.loading && !live.models.length && <p className="e-model-picker__status t-hint" role="status">{words.cliModelsLoading}</p>}
  </>
}

function ReasoningControl({ provider, value, savedModels, reasoningEffort, onReasoningEffortChange, onValueChange, disabled }: ModelPickerProps) {
  const live = useCliModels().antigravity
  const variants = provider === 'antigravity'
    ? cliModelChoices(provider, value, savedModels, live?.models ?? []).find(option => option.value === value)?.variants ?? [] : undefined
  if (variants && !variants.length) return <div className="e-model-picker__reasoning">
    <span className="e-model-picker__reasoning-label">{words.reasoningModelOwnedAntigravity}</span>
  </div>
  if (!variants && !(reasoningEffort && onReasoningEffortChange)) return null
  return (
    <div className="e-model-picker__reasoning">
      <span className="e-model-picker__reasoning-label">{words.reasoningEffort}</span>
      {variants ? (
        <Segmented className="e-model-picker__reasoning-control" ariaLabel={words.reasoningEffort}
          value={value} disabled={disabled} onValueChange={onValueChange}
          options={variants.map(id => ({ value: id, label: id.endsWith('-xhigh') ? words.reasoningVeryHigh
            : id.endsWith('-high') ? words.reasoningHigh : id.endsWith('-low') ? words.reasoningLow : words.reasoningMedium }))} />
      ) : reasoningEffort && onReasoningEffortChange && (
        <Segmented className="e-model-picker__reasoning-control" ariaLabel={words.reasoningEffort}
          value={selectedReasoningOption(provider, reasoningEffort, value)}
          options={reasoningOptionsFor(provider, value, provider === 'openrouter')}
          onValueChange={next => onReasoningEffortChange(
            next === selectedReasoningOption(provider, reasoningEffort, value) ? reasoningEffort : next,
          )}
          disabled={disabled}
        />
      )}
    </div>
  )
}

export function ModelPicker(props: ModelPickerProps) {
  const {
    provider, providerControls, providerSetup, value, savedModels, pinnedModels = savedModels, onValueChange,
    ariaLabel, emptyLabel, variant = 'field', className, disabled = false, triggerContent, triggerTitle,
    open: controlledOpen, onOpenChange, externalAnchorRef, hideTrigger = false,
  } = props
  const reactId = useId().replace(/:/g, '')
  const listboxId = `e-model-picker-${reactId}-listbox`
  const optionIdPrefix = `e-model-picker-${reactId}-option`

  const catalog = useOpenRouterCatalog()
  const cliModels = useCliModels()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const anchorRef = externalAnchorRef ?? triggerRef
  const layerRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const needsSetup = Boolean(providerSetup)
  const [openCount, setOpenCount] = useState(0)

  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [controlledOpen, onOpenChange],
  )

  const presence = useExitPresence(open)
  const portalDestination = useFloatingPortalDestination()

  const dismiss = useCallback((reason: FloatingDismissReason) => {
    setOpen(false)
    const focusTarget = externalAnchorRef?.current ?? triggerRef.current
    if (reason === 'escape' && focusTarget?.isConnected) {
      focusQuietly(focusTarget)
    }
  }, [externalAnchorRef, setOpen])

  const position = useFloatingLayer({
    open: open && presence.mounted,
    triggerRef: anchorRef,
    layerRef,
    onDismiss: dismiss,
    dismissOnTab: false,
  })

  const openPicker = () => {
    if (disabled || open) return
    setOpen(true)
  }

  const closePicker = () => {
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    setOpenCount((count) => count + 1)
    if (needsSetup) {
      layerRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
      return
    }
    if (provider !== 'openrouter') return
    void ensureOpenRouterCatalogFresh()
    const frame = window.requestAnimationFrame(() => {
      if (!document.activeElement?.closest('.e-model-picker__providers')) {
        searchRef.current?.focus({ preventScroll: true })
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open, provider, needsSetup])

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      if (!open) openPicker()
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      closePicker()
    }
  }

  const triggerLabel = !value ? emptyLabel : provider === 'openrouter' ? catalogDisplayName(value, catalog.byId) : cliModelLabel(provider, value, cliModels)
  const triggerClasses = ['e-picker', `e-picker--${variant}`, className].filter(Boolean).join(' ')
  const maxLayerHeight = position ? Math.min(580, Math.max(320, position.maxHeight)) : 580
  const select = (slug: string) => {
    if (slug !== value) onValueChange(slug)
    closePicker()
    const target = anchorRef.current
    if (target?.isConnected) focusQuietly(target)
  }

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      className={triggerClasses}
      role="combobox"
      aria-label={ariaLabel}
      aria-description={props.triggerDescription}
      aria-haspopup={needsSetup ? 'dialog' : 'listbox'}
      aria-expanded={open}
      aria-controls={listboxId}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation()
        if (open) closePicker()
        else openPicker()
      }}
      onKeyDown={onTriggerKeyDown}
    >
      {triggerContent ?? (
        <span className={`e-picker__value${value ? '' : ' e-picker__value--placeholder'}`}>
          {triggerLabel}
        </span>
      )}
      <ChevronDown className="e-picker__chevron" aria-hidden="true" />
    </button>
  )

  return (
    <>
      {!hideTrigger && (triggerTitle ? <Tooltip content={triggerTitle}>{trigger}</Tooltip> : trigger)}

      {presence.mounted && portalDestination && createPortal(
        <div
          ref={layerRef}
          className="e-model-picker__popover"
          aria-hidden={presence.state === 'exiting' || undefined}
          {...(presence.state === 'exiting' ? { inert: true } : {})}
          data-state={presence.state}
          data-side={position?.side ?? 'bottom'}
          onTransitionEnd={presence.onTransitionEnd}
          style={
            position && providerControls
              ? { left: position.left, top: position.top, width: Math.min(400, position.maxWidth), height: Math.min(440, maxLayerHeight) }
              : position
              ? {
                  left: position.left,
                  top: position.top,
                  minWidth: Math.min(Math.max(position.minWidth, 380), position.maxWidth),
                  maxWidth: Math.min(400, position.maxWidth),
                  maxHeight: maxLayerHeight,
                }
              : undefined
          }
        >
          {providerControls}
          {providerSetup ? (
            <div role="dialog" aria-label={providerSetup.label} className="e-model-picker__empty" id={listboxId}>
              <Button disabled={disabled} onClick={() => {
                closePicker()
                providerSetup.onConnect()
              }}>{providerSetup.label}</Button>
            </div>
          ) : provider === 'openrouter' ? (
            <OpenRouterModelList
              mode="popover"
              value={value}
              savedModels={savedModels}
              pinnedModels={pinnedModels}
              onSelect={select}
              onTogglePin={props.onTogglePin}
              onDismissEscape={() => dismiss('escape')}
              ariaLabel={ariaLabel}
              listboxId={listboxId}
              optionIdPrefix={optionIdPrefix}
              searchInputRef={searchRef}
              disabled={disabled}
              resetKey={openCount}
              afterFooter={<ReasoningControl {...props} />}
            />
          ) : isLocalHarness(provider) && (
            <>
              <NativeModelList key={provider + openCount}
                provider={provider} value={value} savedModels={savedModels}
                ariaLabel={ariaLabel} listboxId={listboxId} open={open} disabled={disabled}
                onValueChange={select}
              />
              <ReasoningControl {...props} />
            </>
          )}
        </div>,
        portalDestination,
      )}
    </>
  )
}
