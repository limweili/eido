import type { CleanedCliPage } from './cleanCliPage'
import { cliPreviewHtml, cliPreviewNeedsBrowser, type CliWorkDocument } from './cliWorkDocuments'

window.addEventListener('message', ({ data: page, ports }: MessageEvent<CliWorkDocument>) => {
  const result: CleanedCliPage = { html: cliPreviewHtml(page.rendered ?? page.content), needsBrowser: cliPreviewNeedsBrowser(page) }
  ports[0].postMessage(result)
}, { once: true })
