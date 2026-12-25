import type { CanvasTool } from '../graph/store'

export type DockPopup = 'none' | 'modLibrary' | 'groupMenu'

export type DockToolState =
  | Readonly<{ kind: 'set'; tool: CanvasTool }>
  | Readonly<{ kind: 'spacePan'; resumeTo: CanvasTool }>

export type DockState = Readonly<{
  tool: DockToolState
  popup: DockPopup
}>

export type DockEvent =
  | Readonly<{ type: 'pickTool'; tool: CanvasTool }>
  | Readonly<{ type: 'toolSynced'; tool: CanvasTool }>
  | Readonly<{ type: 'spaceDown' }>
  | Readonly<{ type: 'spaceUp' }>
  | Readonly<{ type: 'windowBlur' }>
  | Readonly<{ type: 'togglePopup'; popup: Exclude<DockPopup, 'none'> }>
  | Readonly<{ type: 'closePopup'; popup?: Exclude<DockPopup, 'none'> }>
  | Readonly<{ type: 'selectionChanged' }>

export function initialDockState(tool: CanvasTool): DockState {
  return { tool: { kind: 'set', tool }, popup: 'none' }
}

export function effectiveTool(state: DockState): CanvasTool {
  return state.tool.kind === 'spacePan' ? 'pan' : state.tool.tool
}

export function chosenTool(state: DockState): CanvasTool {
  return state.tool.kind === 'spacePan' ? state.tool.resumeTo : state.tool.tool
}

export function highlighterTrayOpen(state: DockState): boolean {
  return effectiveTool(state) === 'highlight' && state.popup === 'none'
}

function chooseTool(tool: DockToolState, next: CanvasTool): DockToolState {
  return tool.kind === 'spacePan' ? { kind: 'spacePan', resumeTo: next } : { kind: 'set', tool: next }
}

export function dockTransition(state: DockState, event: DockEvent): DockState {
  switch (event.type) {
    case 'pickTool':
      return {
        tool: chooseTool(state.tool, event.tool),
        popup: event.tool === 'highlight' ? 'none' : state.popup,
      }
    case 'toolSynced':
      return effectiveTool(state) === event.tool
        ? state
        : { ...state, tool: chooseTool(state.tool, event.tool) }
    case 'spaceDown':
      return state.tool.kind === 'set'
        ? { ...state, tool: { kind: 'spacePan', resumeTo: state.tool.tool } }
        : state
    case 'spaceUp':
    case 'windowBlur':
      return state.tool.kind === 'spacePan'
        ? { ...state, tool: { kind: 'set', tool: state.tool.resumeTo } }
        : state
    case 'togglePopup':
      return { ...state, popup: state.popup === event.popup ? 'none' : event.popup }
    case 'closePopup':
      if (state.popup === 'none') return state
      if (event.popup && event.popup !== state.popup) return state
      return { ...state, popup: 'none' }
    case 'selectionChanged':
      return state.popup === 'groupMenu' ? { ...state, popup: 'none' } : state
    default: {
      const unreachable: never = event
      return unreachable
    }
  }
}
