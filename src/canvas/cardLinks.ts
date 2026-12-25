import { parseCardDeepLink } from '../shared/deepLinks'

export const CARD_LINK_EVENT = 'eido:card-link'

export type CardLinkEventDetail = { href: string }

type CardTextClick = {
  target: EventTarget | null
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  preventDefault: () => void
  stopPropagation: () => void
}

function sameAppOrigin(href: string): boolean {
  try {
    return new URL(href).origin === window.location.origin
  } catch {
    return false
  }
}

function goesAway(href: string): boolean {
  try {
    const { protocol } = new URL(href)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function followCardTextLink(event: CardTextClick): boolean {
  if (!(event.target instanceof Element)) return false
  const link = event.target.closest('a[href]')
  if (!(link instanceof HTMLAnchorElement)) return false
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return true

  const href = link.href
  if (sameAppOrigin(href) && parseCardDeepLink(href)) {
    event.preventDefault()
    event.stopPropagation()
    window.dispatchEvent(new CustomEvent<CardLinkEventDetail>(CARD_LINK_EVENT, { detail: { href } }))
    return true
  }

  if (goesAway(href)) {
    event.preventDefault()
    window.open(href, '_blank', 'noopener,noreferrer')
  }
  return true
}
