import { attachModTooltip } from './domTooltip'
import { createModGlyphSvg } from './icons'

function setText(element: HTMLElement, text: string) {
  if (element.textContent !== text) element.textContent = text
}

export type ModPopoverStepperState = Readonly<{
  value: number
  enabled: boolean
}>

export type MountModPopoverStepperOptions = ModPopoverStepperState & Readonly<{
  id: string
  label: string
  min: number
  max: number
  off: boolean
  offLabel: string
  formatValue?: (value: number) => string
  stepLabels?: Readonly<{ minus: string; plus: string }>
  onChange: (value: number) => void
}>

export type MountedModPopoverStepper = Readonly<{
  element: HTMLElement
  minus: HTMLButtonElement
  plus: HTMLButtonElement
  update: (state: ModPopoverStepperState) => void
  dispose: () => void
}>

export function mountModPopoverStepper(
  parent: HTMLElement,
  options: MountModPopoverStepperOptions,
): MountedModPopoverStepper {
  const control = document.createElement('div')
  control.className = 'e-stepper'
  control.id = options.id
  control.setAttribute('role', 'group')
  control.setAttribute('aria-label', options.label)
  const minus = document.createElement('button')
  minus.type = 'button'
  minus.id = `${options.id}-minus`
  minus.append(createModGlyphSvg('minus'))
  minus.setAttribute('aria-label', options.stepLabels?.minus ?? `Fewer ${options.label.toLowerCase()}`)
  const readout = document.createElement('span')
  readout.className = 'val t-micro'
  readout.setAttribute('aria-live', 'polite')
  const plus = document.createElement('button')
  plus.type = 'button'
  plus.id = `${options.id}-plus`
  plus.append(createModGlyphSvg('plus'))
  plus.setAttribute('aria-label', options.stepLabels?.plus ?? `More ${options.label.toLowerCase()}`)
  control.append(minus, readout, plus)
  parent.append(control)

  let state: ModPopoverStepperState = options
  const update = (next: ModPopoverStepperState) => {
    state = next
    const display = options.off && next.value < options.min
      ? options.offLabel
      : (options.formatValue?.(next.value) ?? String(next.value))
    setText(readout, display)
    minus.disabled = !next.enabled
      || (options.off ? next.value < options.min : next.value <= options.min)
    plus.disabled = !next.enabled || next.value >= options.max
  }
  minus.addEventListener('click', () => {
    if (!state.enabled || minus.disabled) return
    const { value } = state
    const next = value <= options.min ? (options.off ? 0 : options.min) : value - 1
    if (next !== value) options.onChange(next)
  })
  plus.addEventListener('click', () => {
    if (!state.enabled || plus.disabled) return
    const { value } = state
    const next = value < options.min ? options.min : Math.min(options.max, value + 1)
    if (next !== value) options.onChange(next)
  })
  const stopPointer = (event: PointerEvent) => event.stopPropagation()
  const stopKey = (event: KeyboardEvent) => event.stopPropagation()
  control.addEventListener('pointerdown', stopPointer)
  control.addEventListener('keydown', stopKey)
  const tooltips = [minus, plus].map((key) => attachModTooltip(key, () => key.getAttribute('aria-label') ?? ''))
  update(options)
  return {
    element: control,
    minus,
    plus,
    update,
    dispose() {
      for (const dispose of tooltips) dispose()
      tooltips.length = 0
      control.removeEventListener('pointerdown', stopPointer)
      control.removeEventListener('keydown', stopKey)
      control.remove()
    },
  }
}
