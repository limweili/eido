import type { UpdateStage, UpdateSurface } from '../../electron/updateBridgeContract'

const HELD_INPUT = [
  'keydown', 'keypress', 'beforeinput', 'paste', 'cut',
  'pointerdown', 'pointermove', 'mousedown', 'mousemove', 'touchstart', 'touchmove',
  'click', 'dblclick', 'contextmenu', 'wheel', 'dragstart', 'dragover', 'drop',
] as const
const HOLDING_STAGES: readonly UpdateStage[] = ['saving', 'still-preparing', 'restarting']

const TYPING_PAUSE_MS = 1_000

let held = false
let endedEdit: HTMLElement | undefined
let typingPause: number | undefined

export function holdInputForUpdate(surface: UpdateSurface): void {
  if (surface.kind === 'halted'
    || (surface.kind === 'working' && HOLDING_STAGES.includes(surface.stage))) setInputHeld(true)
  else if (surface.kind !== 'working' && surface.kind !== 'ready') setInputHeld(false)
}

export function setInputHeld(hold: boolean): void {
  if (hold === held) return
  held = hold
  for (const type of HELD_INPUT) {
    if (hold) window.addEventListener(type, refuseInput, { capture: true, passive: false })
    else window.removeEventListener(type, refuseInput, true)
  }
  if (hold) endOpenEdit()
  else returnToEndedEdit()
}

function endOpenEdit(): void {
  letKeysReachBoard()
  const { activeElement } = document
  if (!(activeElement instanceof HTMLElement) || activeElement === document.body) return
  endedEdit = activeElement
  activeElement.blur()
}

function returnToEndedEdit(): void {
  if (!endedEdit) return
  if (document.activeElement === document.body) endedEdit.focus()
  endedEdit = undefined
  window.addEventListener('keydown', keepKeyFromBoard, true)
  window.addEventListener('pointerdown', letKeysReachBoard, true)
  waitForTypingPause()
}

function keepKeyFromBoard(event: KeyboardEvent): void {
  if (document.activeElement !== document.body) return
  event.preventDefault()
  event.stopImmediatePropagation()
  waitForTypingPause()
}

function waitForTypingPause(): void {
  window.clearTimeout(typingPause)
  typingPause = window.setTimeout(letKeysReachBoard, TYPING_PAUSE_MS)
}

function letKeysReachBoard(): void {
  window.clearTimeout(typingPause)
  window.removeEventListener('keydown', keepKeyFromBoard, true)
  window.removeEventListener('pointerdown', letKeysReachBoard, true)
}

function refuseInput(event: Event): void {
  if (event.target instanceof Element && event.target.closest('.update-halt')) return
  event.preventDefault()
  event.stopImmediatePropagation()
}
