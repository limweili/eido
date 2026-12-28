import { memo, type CSSProperties } from 'react'
import '../styles/128-cli-preview.css'

export type TextPlace = Readonly<{ piece: number; offset: number; end: boolean }>

function isPlain(text: string): boolean {
  return /^[\t\n\r -~]*$/.test(text)
    && !text.split('\n').some(line => line.length > 1_000 && line.split(/[\t\r]/).length > 1_000)
}

export function isSlowToDraw(text: string): boolean {
  const special = text.replace(/[\0-~]+/g, '')
  const complex = special.replace(/[^\u0300-\u036f\u0590-\u1dff\u200b-\u200f\u202a-\u202e\u2066-\u2069\ua4d0-\uabff\ud800-\udbff\ufb00-\ufdff\ufe70-\ufefe]+/g, '')
  return special.length > 100_000 || complex.length > 20_000 || new Set(special).size > 2_500 || text.split(/[\t\r\n]/).length > 200_000
}

export function textPieces(text: string): string[] {
  return text.match(isPlain(text)
    ? /[^]{0,1999}\n|[^\n]+\n?/g
    : /[^]{0,1999}\n|[^]{1,2000}$|[^]{0,1999}\s(?:\r?\n)?|[^]{1,2000}(?:\r?\n)?/gu) ?? []
}

function estimatedSize(piece: string): CSSProperties {
  const lines = Math.max(piece.split('\n').length - 1, Math.ceil(piece.length / 30))
  return { containIntrinsicBlockSize: `auto ${lines}lh` }
}

export const CliPreviewText = memo(function CliPreviewText({ text, code }: { text: string; code: boolean }) {
  const long = isSlowToDraw(text)
  return <pre className={'cli-preview__text t-prose-s' + (code ? ' cli-preview__text--code' : '') + (long ? ' cli-preview__text--long' : '')}>
    {textPieces(text).map((piece, index) => <span key={index} style={long ? estimatedSize(piece) : undefined}>{piece}</span>)}
  </pre>
})

const longPieces = (body: HTMLElement) => [...body.querySelectorAll<HTMLElement>('.cli-preview__text--long > span')]
const distance = (body: HTMLElement, piece: HTMLElement) => body.getBoundingClientRect().top - piece.getBoundingClientRect().top

export function textPlace(body: HTMLElement): TextPlace | undefined {
  const pieces = longPieces(body)
  if (!pieces.length) return undefined
  const after = pieces.findIndex(piece => distance(body, piece) < 0)
  const piece = Math.max(0, (after < 0 ? pieces.length : after) - 1)
  return { piece, offset: distance(body, pieces[piece]), end: body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2 }
}

export function drawSelectedText(body: HTMLElement): void {
  const selection = document.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined
  const selected: HTMLElement[] = []
  for (const piece of longPieces(body)) {
    if (range?.intersectsNode(piece)) selected.push(piece)
    else piece.style.contentVisibility = ''
  }
  for (const piece of [selected[0], selected[selected.length - 1]]) piece?.style.setProperty('content-visibility', 'visible')
}

export function showTextPlace(body: HTMLElement, { piece, offset }: TextPlace): void {
  const target = longPieces(body)[piece]
  if (!target) return
  target.style.contentVisibility = 'visible'
  body.scrollTop += offset - distance(body, target)
}
