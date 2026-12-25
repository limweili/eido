import type { Selection, CanvasTool, SetGraph } from './types'

export type SelectionActions = {
  select: (selection: Selection) => void
  setSelectedCardIds: (ids: string[]) => void
  setActiveTool: (tool: CanvasTool) => void
  openConnectionEditor: (id: string) => void
  closeConnectionEditor: () => void
  clearConnectionPulse: (seq: number) => void
  clearConnectionFlip: (seq: number) => void
  requestCardFocus: (cardId: string) => void
}

export function createSelectionActions(set: SetGraph): SelectionActions {
  return {
    select: (selection) => set({ selection }),
    setSelectedCardIds: (selectedCardIds) => set({ selectedCardIds }),
    setActiveTool: (activeTool) => set({ activeTool }),
    openConnectionEditor: (connectionEditorId) => set({ connectionEditorId }),
    closeConnectionEditor: () => set({ connectionEditorId: null }),
    clearConnectionPulse: (seq) =>
      set((s) => (s.connectionPulse?.seq === seq ? { connectionPulse: null } : {})),
    clearConnectionFlip: (seq) =>
      set((s) => (s.connectionFlip?.seq === seq ? { connectionFlip: null } : {})),

    requestCardFocus: (cardId) => {
      set((s) => ({
        cardFocusRequest: { cardId, requestId: (s.cardFocusRequest?.requestId ?? 0) + 1 },
      }))
    },
  }
}
