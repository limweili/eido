import { newId } from '../../shared/ids'
import {
  DEFAULT_HIGHLIGHT_TAG_NAME,
  HIGHLIGHT_PALETTE,
  findTagByName,
  makeHighlightTag,
} from '../highlights'
import type { Highlight } from '../types'
import { cardSize } from '../cardPlacement'
import type { SetGraph, GetGraph } from './types'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'

export type HighlightActions = {
  createHighlightTag: (name: string) => string
  setActiveHighlightTag: (id: string) => void
  renameHighlightTag: (id: string, name: string) => void
  setHighlightTagColor: (id: string, color: string) => void
  addHighlight: (input: { cardId: string; text: string; occurrence: number }) => string | null
  removeHighlight: (id: string) => void
  deleteHighlightTag: (id: string) => void
  setHighlightsPanelOpen: (open: boolean) => void
  createNoteFromHighlight: (highlightId: string) => string | null
}

export function createHighlightActions(
  set: SetGraph,
  get: GetGraph,
  { profileMutationAdmitted, writeBoardState }: BoardSaving & BoardCommits,
): HighlightActions {
  return {
    createHighlightTag: (name) => {
      if (!profileMutationAdmitted()) return ''
      const existing = findTagByName(get().highlightTags, name)
      if (existing) {
        set({ activeHighlightTagId: existing.id })
        return existing.id
      }
      const tag = makeHighlightTag(name, get().highlightTags)
      writeBoardState((draft) => {
        draft.highlightTags.push(tag)
      })
      set({ activeHighlightTagId: tag.id })
      return tag.id
    },

    setActiveHighlightTag: (id) => {
      if (!get().highlightTags.some((tag) => tag.id === id)) return
      set({ activeHighlightTagId: id })
    },

    renameHighlightTag: (id, name) => {
      const trimmed = name.trim()
      if (!trimmed || !get().highlightTags.some((tag) => tag.id === id)) return
      const clash = findTagByName(get().highlightTags, trimmed)
      if (clash && clash.id !== id) return
      writeBoardState((draft) => {
        draft.highlightTags = draft.highlightTags.map((tag) => (tag.id === id ? { ...tag, name: trimmed } : tag))
      })
    },

    setHighlightTagColor: (id, color) => {
      if (!HIGHLIGHT_PALETTE.some((candidate) => candidate.id === color)) return
      if (!get().highlightTags.some((tag) => tag.id === id)) return
      writeBoardState((draft) => {
        draft.highlightTags = draft.highlightTags.map((tag) => (tag.id === id ? { ...tag, color } : tag))
      })
    },

    addHighlight: ({ cardId, text, occurrence }) => {
      if (!profileMutationAdmitted()) return null
      if (!text.trim()) return null
      if (!get().cards.some((card) => card.id === cardId)) return null

      let tagId = get().activeHighlightTagId
      if (!tagId || !get().highlightTags.some((tag) => tag.id === tagId)) {
        tagId = get().highlightTags[0]?.id ?? get().createHighlightTag(DEFAULT_HIGHLIGHT_TAG_NAME)
        set({ activeHighlightTagId: tagId })
      }

      const twin = get().highlights.find(
        (h) => h.cardId === cardId && h.text === text && h.occurrence === occurrence,
      )
      if (twin) {
        if (twin.tagId !== tagId) {
          writeBoardState((draft) => {
            draft.highlights = draft.highlights.map((h) => (h.id === twin.id ? { ...h, tagId: tagId! } : h))
          })
        }
        return twin.id
      }

      const highlight: Highlight = {
        id: newId('hl'),
        cardId,
        tagId,
        text,
        occurrence,
        createdAt: new Date().toISOString(),
      }
      writeBoardState((draft) => {
        draft.highlights.push(highlight)
      })
      return highlight.id
    },

    removeHighlight: (id) => {
      if (!get().highlights.some((h) => h.id === id)) return
      writeBoardState((draft) => {
        draft.highlights = draft.highlights.filter((h) => h.id !== id)
      })
    },

    deleteHighlightTag: (id) => {
      if (!profileMutationAdmitted()) return
      if (!get().highlightTags.some((tag) => tag.id === id)) return
      writeBoardState((draft) => {
        draft.highlightTags = draft.highlightTags.filter((tag) => tag.id !== id)
        draft.highlights = draft.highlights.filter((h) => h.tagId !== id)
      })
      if (get().activeHighlightTagId === id) {
        set({ activeHighlightTagId: get().highlightTags[0]?.id ?? null })
      }
    },

    setHighlightsPanelOpen: (highlightsPanelOpen) => set({ highlightsPanelOpen }),

    createNoteFromHighlight: (highlightId) => {
      if (!profileMutationAdmitted()) return null
      const highlight = get().highlights.find((h) => h.id === highlightId)
      const source = highlight && get().cards.find((c) => c.id === highlight.cardId)
      if (!highlight || !source) return null

      const noteId = get().addCard('note', {
        x: source.position.x + cardSize(source).width + 60,
        y: source.position.y,
      })
      if (!noteId) return null
      get().setCardText(noteId, highlight.text)
      get().addConnection(source.id, noteId)
      return noteId
    },
  }
}
