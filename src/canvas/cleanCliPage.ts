import { CLI_PAGE_CLEANER_PATH } from '../shared/cliPageCleanerPath'
import type { CleanedCliPage, CliWorkDocument } from './cliWorkDocuments'
import '../styles/128-cli-preview.css'

export const CLI_PAGE_DEADLINE_MS = 5_000

export function cleanCliPage(page: CliWorkDocument, done: (result: CleanedCliPage | null) => void): () => void {
  const script = new URL(CLI_PAGE_CLEANER_PATH, window.location.href).href
  const frame = document.createElement('iframe')
  const { port1: reply, port2: answer } = new MessageChannel()
  const stop = () => {
    window.clearTimeout(timer)
    reply.close()
    frame.remove()
  }
  const finish = (result: CleanedCliPage | null) => {
    stop()
    done(result)
  }
  let timer = window.setTimeout(finish, CLI_PAGE_DEADLINE_MS, null)
  reply.onmessage = ({ data }) => finish(typeof data?.html === 'string' ? { html: data.html, needsBrowser: data.needsBrowser === true } : null)
  frame.className = 'cli-page-cleaner'
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${script}"><script src="${script}"></script>`
  frame.addEventListener('load', () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(finish, CLI_PAGE_DEADLINE_MS, null)
    frame.contentWindow?.postMessage(page, '*', [answer])
  }, { once: true })
  document.body.append(frame)
  return stop
}
