import { memo, type CSSProperties } from 'react'
import '../styles/128-cli-preview.css'

export type TextPlace = Readonly<{ piece: number; offset: number; end: boolean; top: number; height: number }>

function isPlain(text: string): boolean {
  return /^[\t\n\r -~]*$/.test(text)
    && !text.split('\n').some(line => line.length > 1_000 && line.split(/[\t\r]/).length > 1_000)
}

const NOT_COMPLEX = /[^\u0300-\u036f\u0590-\u1dff\u200b-\u200f\u202a-\u202e\u2066-\u2069\ua4d0-\uabff\ud800-\udbff\ufb00-\ufdff\ufe70-\ufefe]+/g
const FAST_WITH_ALL_SCRIPTS = String.raw`\u0080-\u024f\u0300-\u036f\u1e00-\u1eff\u200c\u200d\u2010-\u2027\u2030-\u205e\ufe0f`
const FAST_SCRIPTS = Object.values({
  greek: String.raw`\u0370-\u03ff\u1f00-\u1fff`,
  cyrillic: String.raw`\u0400-\u052f`,
  armenian: String.raw`\u0530-\u058f`,
  hebrew: String.raw`\u0590-\u05ff`,
  arabic: String.raw`\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufefe`,
  devanagari: String.raw`\u0900-\u097f`,
  bengali: String.raw`\u0980-\u09ff`,
  gurmukhi: String.raw`\u0a00-\u0a7f`,
  gujarati: String.raw`\u0a80-\u0aff`,
  odia: String.raw`\u0b00-\u0b7f`,
  tamil: String.raw`\u0b80-\u0bff`,
  telugu: String.raw`\u0c00-\u0c7f`,
  kannada: String.raw`\u0c80-\u0cff`,
  malayalam: String.raw`\u0d00-\u0d7f`,
  sinhala: String.raw`\u0d80-\u0dff`,
  thai: String.raw`\u0e00-\u0e7f`,
  lao: String.raw`\u0e80-\u0eff`,
  tibetan: String.raw`\u0f00-\u0fff`,
  burmese: String.raw`\u1000-\u109f`,
  georgian: String.raw`\u10a0-\u10ff`,
  ethiopic: String.raw`\u1200-\u137f`,
  khmer: String.raw`\u1780-\u17ff`,
  chineseAndJapanese: String.raw`\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef`,
  korean: String.raw`\uac00-\ud7a3`,
  emojiAndSymbols: String.raw`\u20a0-\u20bf\u2100-\u23ff\u2500-\u27bf\u{1f1e6}-\u{1f64f}\u{1f680}-\u{1f6ff}\u{1f900}-\u{1f9ff}`,
})
const FAST = new RegExp(`(?:(?!\\p{Unassigned})[${FAST_WITH_ALL_SCRIPTS}${FAST_SCRIPTS.join('')}])+`, 'gu')
const FAST_SCRIPT_RUNS = new RegExp(FAST_SCRIPTS.map(script => `[${script}]+`).join('|'), 'gu')

function isMeasuredAsFast(text: string, special: string): boolean {
  return special.length <= 200_000
    && special.replace(FAST, '').length <= 1_000
    && (text.match(FAST_SCRIPT_RUNS) ?? []).length <= 75_000
    && (text.match(/[^\t\n\r ]{100,}/g) ?? []).join('').replace(NOT_COMPLEX, '').length <= 20_000
}

export function isSlowToDraw(text: string): boolean {
  const special = text.replace(/[\0-~]+/g, '')
  return new Set(special).size > 2_500
    || text.split(/[\t\r\n]/).length > 200_000
    || ((special.length > 100_000 || special.replace(NOT_COMPLEX, '').length > 20_000) && !isMeasuredAsFast(text, special))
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
  return { piece, offset: distance(body, pieces[piece]), end: body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2, top: body.scrollTop, height: body.scrollHeight }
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

export function returnToPlace(body: HTMLElement, place: TextPlace): TextPlace | undefined {
  if (place.end) body.scrollTop = body.scrollHeight
  else showTextPlace(body, place)
  return textPlace(body)
}

export function placeAfterScroll(body: HTMLElement, place: TextPlace | undefined): TextPlace | undefined {
  if (!place || place.height === body.scrollHeight) return textPlace(body)
  const moved = body.scrollTop - Math.min(place.top, body.scrollHeight - body.clientHeight)
  if (Math.abs(moved) > body.clientHeight / 2) return textPlace(body)
  returnToPlace(body, place)
  body.scrollTop += moved
  return textPlace(body)
}
