import { MAX_RENDERED_PAGE } from '../../electron/workspaceBridgeContract'

export type CliWorkDocument = Readonly<{
  kind: 'text' | 'markdown' | 'html' | 'image' | 'pdf'
  content: string
  name: string
  rendered?: string
}>

export type CliWorkArtifact = CliWorkDocument & Readonly<{ id: number }>

export function cliWorkFileName(path: string): string {
  return path.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim() || 'File'
}

export function cliWorkAnswerName(text: string): string {
  const heading = /^#{1,6}\s+(.+)$/m.exec(text)?.[1].replace(/[*_`#]/g, '').trim()
  return heading?.slice(0, 120) || 'Answer'
}

export function cliWorkArtifacts(text: string): CliWorkArtifact[] {
  const artifacts: CliWorkArtifact[] = []
  const opening = /^```([^\n`]*)\n/gm
  const closing = /^```\s*$/gm
  const source = text.slice(0, 512_000)
  let match: RegExpExecArray | null
  while (artifacts.length < 8 && (match = opening.exec(source))) {
    const start = closing.lastIndex = opening.lastIndex
    const end = closing.exec(source)
    if (!end) break
    opening.lastIndex = closing.lastIndex
    const content = source.slice(start, end.index)
    const language = match[1].trim().toLowerCase().split(/\s+/)[0]
    if (!content.trim()) continue
    const kind = language === 'html' ? 'html' : /^(md|markdown)$/.test(language) ? 'markdown' : 'text'
    const number = artifacts.length + 1
    artifacts.push({
      id: number,
      kind,
      content,
      name: kind === 'html' ? `Page ${number}` : kind === 'markdown' ? cliWorkAnswerName(content) : `Code ${number}`,
    })
  }
  return artifacts
}

export function isCliPreviewImage(value: string): boolean {
  return /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[a-z\d+/=\s]+$/i.test(value)
}

function isCliPreviewPdf(content: string): boolean {
  return /^data:application\/pdf;base64,[a-z\d+/=\s]+$/i.test(content)
}

export type CliPreviewState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; document: CliWorkDocument }

export function cliPreviewState(loading: boolean, document?: CliWorkDocument): CliPreviewState {
  if (loading) return { kind: 'loading' }
  if (!document || (document.kind === 'image' && !isCliPreviewImage(document.content))
    || (document.kind === 'pdf' && !isCliPreviewPdf(document.content))) return { kind: 'unavailable' }
  return { kind: 'ready', document }
}

export function cliWorkDownloadName(artifact: CliWorkDocument): string {
  const extension = artifact.kind === 'markdown' ? 'md' : artifact.kind === 'html' ? 'html'
    : artifact.kind === 'pdf' ? 'pdf' : artifact.kind === 'image'
      ? /^data:image\/([^;]+)/.exec(artifact.content)?.[1] ?? 'png' : 'txt'
  let name = cliWorkFileName(artifact.name).replace(/[<>:"|?*\u0000-\u001f\u007f]/g, '-').trim().replace(/[. ]+$/, '').slice(0, 180) || 'Answer'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `Eido ${name}`
  return /\.[a-z\d]{1,12}$/i.test(name) ? name : `${name}.${extension}`
}

export function saveCliWorkDocument(artifact: CliWorkDocument): void {
  const binary = artifact.kind === 'image' || artifact.kind === 'pdf'
  if (cliPreviewState(false, artifact).kind !== 'ready') {
    throw new Error('Unsupported document')
  }
  const type = artifact.kind === 'html' ? 'text/html' : artifact.kind === 'markdown' ? 'text/markdown' : 'text/plain'
  const href = binary ? artifact.content : URL.createObjectURL(new Blob([artifact.content], { type: `${type};charset=utf-8` }))
  const link = document.createElement('a')
  link.href = href
  link.download = cliWorkDownloadName(artifact)
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    if (!binary) window.setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
}

export function cliPreviewNeedsBrowser({ kind, content, rendered }: CliWorkDocument): boolean {
  if (kind !== 'html') return false
  const page = new DOMParser().parseFromString(rendered ?? content, 'text/html')
  const pictures = [...page.querySelectorAll('img[src]')].map(image => image.getAttribute('src'))
  const drawings = [...page.querySelectorAll('svg image')].map(image => image.getAttribute('href') ?? image.getAttribute('xlink:href'))
  return page.querySelector(rendered ? 'script[src]' : 'script') !== null
    || [...pictures, ...drawings].some(source => source && !DATA_IMAGE.test(source))
}

const DATA_IMAGE = /^data:image\/[a-z\d.+-]+[;,]/i
const SVG = 'http://www.w3.org/2000/svg'
const SVG_REFERENCES = /^(?:use|linearGradient|radialGradient|pattern|textPath)$/
const MAX_COPIED_SHAPES = 20_000

function limitCopiedShapes(document: Document): void {
  let left = MAX_COPIED_SHAPES
  for (const use of document.querySelectorAll('use')) {
    const reference = use.getAttribute('href') ?? use.getAttribute('xlink:href')
    const target = left > 0 && reference && /^#[^%\s\u0000-\u001f\u007f]+$/.test(reference) ? document.getElementById(reference.slice(1)) : null
    if (target) left -= target.getElementsByTagName('*').length + 1
    if (target && left >= 0 && target.localName !== 'use' && !target.querySelector('use')) continue
    use.removeAttribute('href')
    use.removeAttribute('xlink:href')
  }
}

export function cliPreviewHtml(content: string): string {
  const document = new DOMParser().parseFromString(content, 'text/html')
  document.querySelectorAll('script,meta,base,link,iframe,frame,frameset,object,embed,portal,template,animate,set,animateTransform,animateMotion').forEach(element => element.remove())
  document.querySelectorAll('*').forEach(element => {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase()
      if (/^(?:xlink:)?href$/.test(name) && element.namespaceURI === SVG
        && (element.localName === 'image' ? DATA_IMAGE.test(attribute.value) : SVG_REFERENCES.test(element.localName) && attribute.value.startsWith('#'))) continue
      if (name.startsWith('on') || /^(srcdoc|srcset|href|xlink:href|action|formaction|ping|poster|data|target|autofocus|tabindex|contenteditable|accesskey|controls|autoplay|popover|popovertarget|download|usemap|draggable)$/.test(name)) {
        element.removeAttribute(attribute.name)
      } else if (name === 'src' && !(element.tagName === 'IMG' && DATA_IMAGE.test(attribute.value))) {
        element.removeAttribute(attribute.name)
      }
    }
  })
  limitCopiedShapes(document)
  document.querySelectorAll('button,input,select,textarea,fieldset').forEach(element => element.setAttribute('disabled', ''))
  document.querySelectorAll('details').forEach(element => element.setAttribute('open', ''))
  const policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
  const csp = document.createElement('meta')
  csp.httpEquiv = 'Content-Security-Policy'
  csp.content = policy
  const referrer = document.createElement('meta')
  referrer.name = 'referrer'
  referrer.content = 'no-referrer'
  const style = document.createElement('style')
  style.textContent = 'html{color-scheme:light dark}body{font-family:system-ui,sans-serif;margin:24px;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}table{max-width:100%}summary,button,input,select,textarea{pointer-events:none}'
  document.head.prepend(csp, referrer, style)
  return `<!doctype html>${document.documentElement.outerHTML}`
}

export type CleanedCliPage = Readonly<{ html: string; needsBrowser: boolean }>

const MAX_CLEANED_PAGE = MAX_RENDERED_PAGE + 2 * 1024 * 1024

export function cleanedCliPage(page: CliWorkDocument): CleanedCliPage | null {
  try {
    const html = cliPreviewHtml(page.rendered ?? page.content)
    return html.length > MAX_CLEANED_PAGE ? null : { html, needsBrowser: cliPreviewNeedsBrowser(page) }
  } catch {
    return null
  }
}
