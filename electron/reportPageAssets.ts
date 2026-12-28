import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const MAX_READ_BYTES = 64 * 1024 * 1024
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_PARALLEL_READS = 8
const MAX_SERVED_BYTES = 64 * 1024 * 1024
const MAX_FILES = 2_000
const MAX_SHEET_LENGTH = 2 * 1024 * 1024
const MAX_STYLES_LENGTH = 4 * 1024 * 1024
const MAX_IMPORT_DEPTH = 5
const REFERENCES_PER_TURN = 500
const LOCAL_ASSET = /^(?:report:\/\/page-\d+|file:\/\/)(?=\/)/i

export type ReportAsset = Readonly<{ mime: string; bytes: Buffer }>

export type ReportPageSource = Readonly<{
  path: string
  read(file: string, limit: number): Promise<ReportAsset | null>
}>

export type ReportPageRequests = Readonly<{
  size: number
  images: readonly string[]
  css: readonly Readonly<{ text?: string; url?: string }>[]
  scripts: readonly string[]
}>

export type ReportPageAnswers = Readonly<{
  data: readonly string[]
  images: readonly number[]
  css: readonly (string | null)[]
  scripts: readonly boolean[]
}>

type CssReference = Readonly<{ start: number; end: number; reference: string; condition?: string }>

export function reportPageAddress(origin: string, file: string): string {
  const { host, pathname } = pathToFileURL(file)
  return origin + (host && '//' + host) + pathname
}

function assetFile(url: string): string | undefined {
  if (!LOCAL_ASSET.test(url)) return undefined
  try {
    const { pathname } = new URL(url)
    return path.resolve(fileURLToPath((pathname.startsWith('//') ? 'file:' : 'file://') + pathname))
  } catch { return undefined }
}

function resolveUrl(reference: string, base: string): string | undefined {
  if (!reference || /^\s*(?:data:|#)/i.test(reference)) return undefined
  try { return new URL(reference.trim(), base).href } catch { return undefined }
}

function skipSpace(text: string, start: number): number {
  let index = start
  while (index < text.length && /\s/.test(text[index])) index += 1
  return index
}

function stringEnd(text: string, start: number): number {
  let index = start + 1
  while (index < text.length && text[index] !== text[start] && text[index] !== '\n') index += text[index] === '\\' ? 2 : 1
  return Math.min(index, text.length)
}

function readUrl(text: string, start: number): { end: number; reference?: string } {
  const from = skipSpace(text, start)
  if (text[from] === '"' || text[from] === "'") {
    const close = stringEnd(text, from)
    const end = skipSpace(text, close + 1)
    return text[end] === ')' ? { end: end + 1, reference: text.slice(from + 1, close) } : { end }
  }
  const close = text.indexOf(')', from)
  return close < 0 ? { end: text.length } : { end: close + 1, reference: text.slice(from, close).trim() }
}

function passMark(text: string, mark: RegExpExecArray): number | undefined {
  const after = mark.index + mark[0].length
  if (mark[0][0] === '\\') return after
  if (mark[0] === '"' || mark[0] === "'") return stringEnd(text, mark.index) + 1
  if (mark[0] !== '/*') return undefined
  const close = text.indexOf('*/', after)
  return close < 0 ? text.length : close + 2
}

function importEnd(text: string, start: number): number {
  const marks = /\\[\s\S]|["']|\/\*|;/g
  marks.lastIndex = start
  for (let mark = marks.exec(text); mark; mark = marks.exec(text)) {
    const next = passMark(text, mark)
    if (next === undefined) return mark.index
    marks.lastIndex = next
  }
  return text.length
}

function allowsImport(text: string, imported: boolean): boolean {
  const layersDropped = imported ? text : text.replace(/@layer\b[^{};@]*;/gi, '')
  return layersDropped.replace(/@charset\b|<!--|-->|[\s;]/gi, '') === ''
}

export function* cssReferences(text: string): Generator<CssReference> {
  const marks = /\\[\s\S]|["']|\/\*|@import\b|\burl\(/gi
  let head: number | undefined = 0
  let imported = false
  for (let mark = marks.exec(text); mark; mark = marks.exec(text)) {
    const after = mark.index + mark[0].length
    const passed = passMark(text, mark)
    if (head !== undefined && !allowsImport(text.slice(head, mark.index), imported)) head = undefined
    if (passed !== undefined) {
      marks.lastIndex = passed
      if (head !== undefined) head = passed
    } else if (mark[0].toLowerCase() === 'url(') {
      const { end, reference } = readUrl(text, after)
      marks.lastIndex = end
      head = undefined
      if (reference) yield { start: mark.index, end, reference }
    } else {
      const from = skipSpace(text, after)
      const quoted = text[from] === '"' || text[from] === "'"
      const close = quoted ? stringEnd(text, from) : from
      const target = quoted ? { end: close + 1, reference: text.slice(from + 1, close) }
        : text.slice(from, from + 4).toLowerCase() === 'url(' ? readUrl(text, from + 4) : { end: from }
      const stop = importEnd(text, target.end)
      marks.lastIndex = stop
      if (head === undefined) continue
      head = stop
      imported = true
      if (target.reference) yield {
        start: mark.index, end: Math.min(stop + 1, text.length), reference: target.reference,
        condition: withoutComments(text.slice(target.end, stop)).trim(),
      }
    }
  }
}

export function closeSheet(sheet: string): string {
  let escapes = 0
  while (escapes < sheet.length && sheet[sheet.length - 1 - escapes] === '\\') escapes += 1
  const text = escapes % 2 ? sheet + '\ufffd' : sheet
  const marks = /\\[\s\S]|["']|\/\*|\burl\(|[{}()[\];]/gi
  const pairs: Readonly<Record<string, string>> = { '{': '}', '(': ')', '[': ']' }
  const open: string[] = []
  const parts: string[] = []
  let written = 0
  let statement = statementStart(text, 0)
  let ending = ''
  for (let mark = marks.exec(text); mark; mark = marks.exec(text)) {
    const passed = passMark(text, mark)
    if (passed !== undefined) {
      marks.lastIndex = passed
      if (mark[0] === '/*' && (passed < mark.index + 4 || text.slice(passed - 2, passed) !== '*/')) ending = '*/'
      if (passed > text.length && mark[0].length === 1) ending = mark[0]
    } else if (mark[0].toLowerCase() === 'url(') {
      const { end } = readUrl(text, mark.index + 4)
      marks.lastIndex = end
      if (end > text.length) ending = text[skipSpace(text, mark.index + 4)] + ')'
      else if (text[end - 1] !== ')') open.push(')')
    } else if (pairs[mark[0]]) open.push(pairs[mark[0]])
    else if (open[open.length - 1] === mark[0]) {
      open.pop()
      if (mark[0] === '}' && !open.length) statement = statementStart(text, mark.index + 1)
    } else if (mark[0] === ';' && !open.length && text[statement] === '@') {
      statement = statementStart(text, mark.index + 1)
    } else if (mark[0] === '}' && !open.length) {
      parts.push(text.slice(written, mark.index), '!')
      written = mark.index + 1
    }
  }
  const finish = statement >= text.length || open[0] === '}' ? '' : text[statement] === '@' ? ';' : '{}'
  return [...parts, text.slice(written), ending, open.reverse().join(''), finish].join('')
}

function withPlainLines(text: string): string {
  return text.replace(/\r\n?|\f/g, '\n')
}

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ')
}

function statementStart(text: string, start: number): number {
  let index = skipSpace(text, start)
  while (index < text.length) {
    if (text.startsWith('/*', index)) {
      const close = text.indexOf('*/', index + 2)
      index = close < 0 ? text.length : close + 2
    } else if (text.startsWith('<!--', index)) index += 4
    else if (text.startsWith('-->', index)) index += 3
    else return index
    index = skipSpace(text, index)
  }
  return index
}

function placeImport(rules: string, condition: string): string | undefined {
  const [, layer, name, media] = /^(layer\b(?:\(([^()]*)\))?)?\s*([\s\S]*)$/i.exec(condition)!
  if (/^supports\b|[{};]/i.test(media)) return undefined
  const shown = media ? `@media ${media}{${rules}}` : rules
  return layer ? `@layer ${name ?? ''}{${shown}}` : shown
}

export function isReportPageRequests(value: unknown): value is ReportPageRequests {
  if (value === null || typeof value !== 'object') return false
  const { size, images, css, scripts } = value as Record<string, unknown>
  const texts = (list: unknown) => Array.isArray(list) && list.every(item => typeof item === 'string')
  return typeof size === 'number' && texts(images) && texts(scripts) && Array.isArray(css)
    && css.every(item => typeof item?.text === 'string' || typeof item?.url === 'string')
}

export function createReportPageAssets(address: string, source: ReportPageSource | undefined, limit: number) {
  const reads = new Map<string, Promise<ReportAsset | null>>()
  const waiting: (() => void)[] = []
  let active = 0
  let unread = MAX_READ_BYTES
  let unserved = MAX_SERVED_BYTES
  let room = 0
  let stylesLeft = MAX_STYLES_LENGTH
  let references = 0
  let closed = false

  const startReads = () => {
    while (waiting.length && (!active || (active < MAX_PARALLEL_READS && unread >= MAX_FILE_BYTES))) waiting.shift()!()
  }

  const readFile = (from: ReportPageSource, file: string) => new Promise<ReportAsset | null>(resolve => {
    waiting.push(() => {
      const reserved = closed ? 0 : Math.min(unread, MAX_FILE_BYTES)
      active += 1
      unread -= reserved
      const reading = reserved ? from.read(file, reserved).catch(() => null) : Promise.resolve(null)
      void reading.then(found => {
        const asset = found && found.bytes.length <= reserved ? found : null
        active -= 1
        unread += reserved - (asset?.bytes.length ?? 0)
        resolve(asset)
        startReads()
      })
    })
    startReads()
  })

  const read = (url: string): Promise<ReportAsset | null> => {
    const file = source && !closed ? assetFile(url) : undefined
    if (!source || !file) return Promise.resolve(null)
    const known = reads.get(file)
    if (known) return known
    if (reads.size >= MAX_FILES) return Promise.resolve(null)
    const asset = readFile(source, file)
    reads.set(file, asset)
    return asset
  }

  const serve = async (url: string): Promise<ReportAsset | null> => {
    const asset = await read(url)
    if (closed || !asset || asset.bytes.length > unserved) return null
    unserved -= asset.bytes.length
    return asset
  }

  const claim = (length: number): boolean => {
    if (length > room) return false
    room -= length
    return true
  }

  const takeTurn = async () => {
    references += 1
    if (references % REFERENCES_PER_TURN === 0) await new Promise(resolve => setImmediate(resolve))
    if (closed) throw new Error('The page was closed')
  }

  const claimSheet = async (length: number): Promise<boolean> => {
    if (length > Math.min(MAX_SHEET_LENGTH, stylesLeft)) return false
    stylesLeft -= length
    await new Promise(resolve => setImmediate(resolve))
    return true
  }

  const encode = (mime: string, bytes: Buffer, fragment = ''): string | undefined => {
    const prefix = `data:${mime};base64,`
    return claim(prefix.length + Math.ceil(bytes.length / 3) * 4 + fragment.length)
      ? prefix + bytes.toString('base64') + fragment : undefined
  }

  const importedSheet = async (url: string, condition: string, depth: number): Promise<string | undefined> => {
    const rules = depth < MAX_IMPORT_DEPTH ? await sheet(url, depth + 1) : undefined
    return rules === undefined ? undefined : placeImport(rules, condition)
  }

  const dataUrl = async (url: string, kind: RegExp): Promise<string | undefined> => {
    const asset = await read(url)
    if (!asset || !kind.test(asset.mime)) return undefined
    return encode(asset.mime, asset.bytes, new URL(url).hash)
  }

  const sheet = async (url: string, depth: number): Promise<string | undefined> => {
    const asset = await read(url)
    if (asset?.mime !== 'text/css' || !claim(asset.bytes.length)) return undefined
    if (!await claimSheet(asset.bytes.length)) return undefined
    const text = withPlainLines(asset.bytes.toString('utf8').replace(/^\ufeff/, ''))
    return inline(depth ? closeSheet(text) : text, url, depth)
  }

  const inline = async (text: string, base: string, depth = 0): Promise<string> => {
    const parts: string[] = []
    let written = 0
    for (const { start, end, reference, condition } of cssReferences(text)) {
      await takeTurn()
      const url = resolveUrl(reference, base)
      if (!url) continue
      const data = condition === undefined ? await dataUrl(url, /^(?:image|font)\//) : undefined
      const replacement = condition === undefined ? data && `url("${data}")` : await importedSheet(url, condition, depth)
      if (replacement === undefined) continue
      parts.push(text.slice(written, start), replacement)
      written = end
    }
    return [...parts, text.slice(written)].join('')
  }

  const answer = async (wanted: ReportPageRequests): Promise<ReportPageAnswers> => {
    room = limit - wanted.size
    const css: (string | null)[] = []
    for (const { text, url } of wanted.css) {
      await takeTurn()
      const filled = url !== undefined ? await sheet(url, 0)
        : text && await claimSheet(text.length) ? await inline(withPlainLines(text), address) : undefined
      css.push(filled?.replace(/<\/style/gi, '<\\/style') ?? null)
    }
    for (const url of [...wanted.images, ...wanted.scripts]) void read(url)
    const data: string[] = []
    const known = new Map<string, number>()
    const images: number[] = []
    for (const url of wanted.images) {
      await takeTurn()
      const index = known.get(url)
      if (index !== undefined) { images.push(claim(data[index].length) ? index : -1); continue }
      const image = await dataUrl(url, /^image\//)
      if (image === undefined) { images.push(-1); continue }
      known.set(url, data.length)
      images.push(data.push(image) - 1)
    }
    const scripts: boolean[] = []
    for (const url of wanted.scripts) {
      await takeTurn()
      scripts.push(await read(url) !== null)
    }
    return { data, images, css, scripts }
  }

  return { serve, answer, close: () => { closed = true } }
}
