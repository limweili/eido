import type { App, WebContents } from 'electron'

const DRAW_ALL_TEXT = '.cli-preview__text--long > span { content-visibility: visible !important; }'

export function drawAllTextForScreenReaders(
  app: Pick<App, 'on'> & Partial<Pick<App, 'isAccessibilitySupportEnabled'>>,
  page: Pick<WebContents, 'insertCSS' | 'isDestroyed' | 'on'>,
): void {
  const draw = () => {
    if (page.isDestroyed() || !app.isAccessibilitySupportEnabled?.()) return
    page.insertCSS(DRAW_ALL_TEXT).catch(() => undefined)
  }
  page.on('dom-ready', draw)
  app.on('accessibility-support-changed', draw)
}
