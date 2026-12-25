import { cardLabel } from '../graph/graphHelpers'
import type { Card } from '../graph/types'
import { unreadableCard } from '../graph/unreadable'
import { cardKindLabels, words } from '../shared/words'

type AccessibilityNameCacheEntry = {
  modTitle: string | undefined
  cardTitle: string | undefined
  plain: string
  selected: string
}

const accessibilityNameCache = new WeakMap<Card['blocks'], Map<Card['kind'], AccessibilityNameCacheEntry>>()

export function cardAccessibilityName(card: Card, selected = false): string {
  const byKind = accessibilityNameCache.get(card.blocks) ?? new Map<Card['kind'], AccessibilityNameCacheEntry>()
  accessibilityNameCache.set(card.blocks, byKind)
  const modTitle = card.kind === 'mod' ? card.modV2?.title : undefined
  const cardTitle = card.title
  const cached = byKind.get(card.kind)
  if (cached && cached.modTitle === modTitle && cached.cardTitle === cardTitle) {
    return selected ? cached.selected : cached.plain
  }

  const kind = unreadableCard(card) ? words.unreadableCard : cardKindLabels[card.kind]
  const label = cardLabel(card)
  const name = kind === label ? kind : `${kind}: ${label}`
  const entry = {
    modTitle,
    cardTitle,
    plain: name,
    selected: `${name}, ${words.selected}`,
  }
  byKind.set(card.kind, entry)
  return selected ? entry.selected : entry.plain
}

function mountedCardNode(boardRoot: Element, cardId: string): HTMLElement | null {
  const candidates = boardRoot.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')
  for (const candidate of candidates) {
    if (
      candidate.getAttribute('data-id') === cardId &&
      candidate.closest('.board-flow') === boardRoot
    ) return candidate
  }
  return null
}

export function focusMountedCard(boardRoot: Element, cardId: string): boolean {
  const node = mountedCardNode(boardRoot, cardId)
  if (!node || !node.isConnected || node.tabIndex < 0 || node.getAttribute('aria-hidden') === 'true') {
    return false
  }

  node.focus({ preventScroll: true })
  const activeElement = node.ownerDocument.activeElement
  return activeElement === node || (activeElement instanceof Element && node.contains(activeElement))
}

export function focusCardWhenMounted(
  boardRoot: Element,
  cardId: string,
  onFocused: () => void = () => undefined,
): () => void {
  if (focusMountedCard(boardRoot, cardId)) {
    onFocused()
    return () => undefined
  }

  const MutationObserverType = boardRoot.ownerDocument.defaultView?.MutationObserver
  if (!MutationObserverType) return () => undefined
  const focusOrigin = boardRoot.ownerDocument.activeElement

  const observer = new MutationObserverType(() => {
    const activeElement = boardRoot.ownerDocument.activeElement
    const originStillOwnsTheRequest = activeElement === focusOrigin
    const originUnmountedWithoutReplacement =
      focusOrigin instanceof Element &&
      !focusOrigin.isConnected &&
      (activeElement === boardRoot.ownerDocument.body || activeElement === boardRoot.ownerDocument.documentElement)
    if (!originStillOwnsTheRequest && !originUnmountedWithoutReplacement) {
      observer.disconnect()
      return
    }
    if (!focusMountedCard(boardRoot, cardId)) return
    observer.disconnect()
    onFocused()
  })
  observer.observe(boardRoot, {
    attributes: true,
    attributeFilter: ['aria-hidden', 'tabindex'],
    childList: true,
    subtree: true,
  })
  return () => observer.disconnect()
}

export function recoverOrphanedBoardFocus(boardRoot: Element | null): boolean {
  if (!(boardRoot instanceof HTMLElement) || !boardRoot.isConnected) return false
  const document = boardRoot.ownerDocument
  const activeElement = document.activeElement
  if (
    activeElement &&
    activeElement !== document.body &&
    activeElement !== document.documentElement &&
    activeElement.isConnected
  ) return false

  boardRoot.focus({ preventScroll: true })
  return document.activeElement === boardRoot
}
