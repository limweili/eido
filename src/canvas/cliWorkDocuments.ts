export type CliWorkDocument = Readonly<{
  kind: 'text' | 'markdown' | 'html' | 'image' | 'pdf'
  content: string
  name: string
  address?: string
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

const WEB_REFERENCE = /<(?:script|link|img|iframe|video|audio|source)\b[^>]{0,500}?\s(?:src|href)\s{0,9}=\s{0,9}["']?(?:https?:)?\/\/|\bfetch\(\s{0,9}["'`]https?:|@import\s{1,9}(?:url\()?["']?(?:https?:)?\/\/|\bfrom\s{0,9}["']https?:|\bimport\(\s{0,9}["'`]https?:|\burl\(\s{0,9}["']?(?:https?:)?\/\/|\bnew\s{1,9}WebSocket\(/i

export function pageNeedsInternet({ kind, content }: CliWorkDocument): boolean {
  return kind === 'html' && WEB_REFERENCE.test(content)
}
