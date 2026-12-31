function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function restoreEscapedMarkdownTransport(md: string): string {
  if (/[\r\n]/.test(md) || !md.includes('\\n')) return md
  if (!/(?:^|\\n) *(?:\\{2,}#{1,6} |\\+\*\*)/.test(md)) return md

  return md
    .replace(/\\n/g, '\n')
    .replace(/(?<!\\)\\+(?=[#*_`\[\]])/g, '')
}

function restoreEscapedListMarkers(md: string): string {
  if (!/\\[-*+.]\s/.test(md)) return md
  return rewriteMarkdownProse(md, (prose) => prose.replace(/^(\s*)(?:\\(?=[-*+]\s)|(\d+)\\(?=\.\s))/, '$1$2'))
}

export function normalizeMarkdownTransport(md: string): string {
  const restored = restoreEscapedMarkdownTransport(md)
  return restoreEscapedListMarkers(
    /&#(?:x[\da-f]+|\d+);/i.test(restored) ? decodeNumericCharacterReferences(restored) : restored,
  )
}

export function authoredBlankParagraphs(blankLines: number, betweenBlocks: boolean): number {
  return Math.max(0, Math.floor((blankLines - (betweenBlocks ? 1 : 0)) / 2))
}

const highlightSign = /(?<!=)==(?!=)/g

const sideOf = (letter = ' ') => (
  /\s/.test(letter) ? 'space' : /[\0\p{P}\p{S}]/u.test(letter) ? 'sign' : 'letter'
)

function pairHighlightSigns(text: string): [number, number][] {
  const openSigns: number[] = []
  const pairs: [number, number][] = []
  for (const { index } of text.matchAll(highlightSign)) {
    const before = sideOf(text[index - 1])
    const after = sideOf(text[index + 2])
    const closes = before === 'letter' || (before === 'sign' && after !== 'letter')
    const opens = after === 'letter' || (after === 'sign' && before !== 'letter')
    const start = closes ? openSigns.pop() : undefined
    if (start !== undefined) pairs.push([start, index])
    else if (opens) openSigns.push(index)
  }
  return pairs
}

function markHighlights(text: string): string {
  const tags = new Map(pairHighlightSigns(text).flatMap(([start, end]) => [[start, '<mark>'], [end, '</mark>']]))
  return text.replace(highlightSign, (sign, index: number) => tags.get(index) ?? sign)
}

export function findHighlightSigns(markdown: string): [number, number][] {
  if (!markdown.includes('==')) return []
  const hide = (source: string) => '\0'.repeat(source.length)
  const visible = rewriteMarkdownProse(markdown, (prose) => prose, hide)
    .replace(/(?<=\]\()(?:[^()\s]|\([^()\s]*\))+(?:[ \t]+"(?:[^"\\\n]|\\.)*")?(?=\))/g, hide)
    .replace(/https?:\/\/[^\s<\0]*[^\s<\0\\.,:;!?'")\]}]/g, hide)
    .replace(/\\[^\n]/g, hide)
  let lineStart = 0
  return visible.split('\n').flatMap((line) => {
    const start = lineStart
    lineStart += line.length + 1
    return pairHighlightSigns(line).map(([open, close]): [number, number] => [start + open, start + close])
  })
}

function formats(s: string): string {
  return markHighlights(s)
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/\*\*(?!\s)([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__(?!\s)([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)([^*\n]+)(?<!\s)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_])_(?!\s)([^_\n]+)(?<!\s)_/g, '$1<em>$2</em>')
}

const escapableMarkdownPunctuation = new Set(`!"#$%&'()*+,-./:;<=>?@[\\]^_\`{|}~`)

export function unescapeMarkdownPunctuation(text: string): string {
  return text.replace(/\\(.)/g, (source: string, punctuation: string) => (
    escapableMarkdownPunctuation.has(punctuation) ? punctuation : source
  ))
}

function anchor(href: string, text: string): string {
  return `<a href="${href}" target="_blank">${text}</a>`
}

const safeMarkdownSchemes = new Set(['http', 'https', 'mailto', 'tel', 'sms', 'eido'])
const markdownLinkPattern = /\[([^\]\n]+)(?:\]\(((?:[^()\s]|\([^()\s]*\))+)\))?/g

export const withoutAngleBrackets = (address: string) => address.replace(/^(?:<|&lt;)([^<>]+?)(?:>|&gt;)$/, '$1')

export function isSafeMarkdownHref(href: string): boolean {
  const trimmed = withoutAngleBrackets(unescapeMarkdownPunctuation(href.trim()))
  if (
    !trimmed ||
    /[\0-\x20\x7f]|&(?:amp;)?(?:#(?:x[\da-f]+|\d+)|colon|tab|newline);/i.test(trimmed)
  ) return false
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)?.[1].toLowerCase()
  return !scheme || safeMarkdownSchemes.has(scheme)
}

export function isDirectMarkdownHref(href: string): boolean {
  const trimmed = unescapeMarkdownPunctuation(href.trim())
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)?.[1].toLowerCase()
  return isSafeMarkdownHref(trimmed) && (
    (scheme !== undefined && safeMarkdownSchemes.has(scheme)) ||
    /^(?:\/|\.\/|\.\.\/|#)/.test(trimmed)
  )
}

const localFileHref = '#ai-file='
const localLinkPattern = /\[([^\]\n]+)(?:\]\((?:<([^<>\n]+)>|((?:[^()\n]|\([^()\n]*\))+))\))?/g
const readableFile = /\.(?:md|markdown|html?|txt|log|csv|tsv|json|ya?ml|toml|xml|jsx?|tsx?|s?css|py|rs|go|java|c|h|cpp|swift|kt|sh|sql|diff|patch|pdf|png|jpe?g|gif|webp)(?:#L?\d[\w-]*|(?::\d+){1,2})?$/i

export function linkLocalFiles(markdown: string): string {
  return rewriteMarkdownProse(markdown, prose => prose.replace(localLinkPattern,
    (source, text: string, angled: string | undefined, plain: string | undefined, offset: number, whole: string) => {
      const target = unescapeMarkdownPunctuation((angled ?? plain ?? '').trim())
      const drive = /^[a-z]:[\\/]/i.test(target)
      if (whole[offset - 1] === '!' || whole[offset - 1] === '\\' || target.startsWith('#')) return source
      const local = /^file:\/\//i.test(target)
        || (readableFile.test(target) && (drive || !/^(?:[a-z][a-z0-9+.-]*:(?!\d)|\/\/)/i.test(target)))
      if (!local) return source
      try {
        const encoded = encodeURIComponent(target).replace(/[()'*!~_]/g, c => '%' + c.charCodeAt(0).toString(16))
        return `[${text}](${localFileHref}${encoded})`
      } catch { return source }
    }))
}

export function localFileTarget(href: string): string | undefined {
  if (!href.startsWith(localFileHref)) return undefined
  try { return decodeURIComponent(href.slice(localFileHref.length)) } catch { return undefined }
}

function neutralizeUnsafeLinksInProse(markdown: string): string {
  return markdown.replace(
    markdownLinkPattern,
    (
      source: string,
      _text: string,
      href: string | undefined,
      offset: number,
      completeMarkdown: string,
    ) => {
      if (href === undefined || isSafeMarkdownHref(href)) return source
      let precedingBackslashes = 0
      for (let index = offset - 1; completeMarkdown[index] === '\\'; index -= 1) {
        precedingBackslashes += 1
      }
      return precedingBackslashes % 2 === 1 ? source : `\\${source}`
    },
  )
}

function replaceNulls(markdown: string): string {
  return markdown.replace(/\0/g, '\ufffd')
}

function replaceCodeSpans(line: string, replace: (source: string) => string): string {
  const runs = [...line.matchAll(/`+|[\r\u2028\u2029]/g)].map(({ 0: text, index }) => ({
    start: index,
    end: index + text.length,
    ticks: text.startsWith('`') ? text.length : 0,
    longestLater: 0,
  }))
  let longest = 0
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const { ticks } = runs[index]
    runs[index].longestLater = longest
    longest = ticks && Math.max(longest, ticks)
  }

  let result = ''
  let copied = 0
  for (let index = 0; index < runs.length; index += 1) {
    let run = runs[index]
    let start = run.start
    while (run.ticks && start < run.end) {
      const half = Math.floor((run.end - start) / 2)
      const size = Math.max(half, Math.min(run.end - start, run.longestLater))
      if (!size) break
      let end = start + size * 2
      if (size > half) {
        do run = runs[++index]
        while (run.ticks < size)
        end = run.start + size
      }
      result += line.slice(copied, start) + replace(line.slice(start, end))
      copied = start = end
    }
  }
  return result + line.slice(copied)
}

function withSpacesForTabs(line: string): string {
  let column = 0
  return line.replace(/[^\t]+|\t/g, (part) => {
    const text = part === '\t' ? ' '.repeat(4 - column % 4) : part
    column += text.length
    return text
  })
}

export function createCodeLineReader(): (line: string) => boolean {
  const quoteSign = / {0,3}> ?/y
  const listSign = / *(?:[-*+]|\d{1,9}[.)])(?: +|$)/y
  const listSignBelowText = / *(?:[-*+]|1[.)]) +/y
  const fenceSign = / *(`{3,}(?!`|.*`)|~{3,})/y
  const inQuote = 0
  let holders: number[] = []
  let fence = ''
  let isBelowText = false

  return (source) => {
    const line = withSpacesForTabs(source.trimEnd())
    let column = 0
    const textColumn = () => column + line.slice(column).search(/\S/)
    const reads = (sign: RegExp) => {
      sign.lastIndex = column
      const match = sign.exec(line)
      if (match) column = sign.lastIndex
      return match
    }

    let held = 0
    let text = textColumn()
    for (; held < holders.length; held += 1) {
      if (holders[held] === inQuote) {
        if (!reads(quoteSign)) break
        text = textColumn()
      } else if (text >= column) {
        if (text < column + holders[held]) break
        column += holders[held]
      }
    }
    if (held < holders.length) {
      isBelowText = false
      holders = holders.slice(0, held)
      fence = ''
    }
    if (column >= line.length) {
      isBelowText = false
      return Boolean(fence)
    }
    if (fence) {
      const run = /^(?:`{3,}|~{3,})$/.exec(line.slice(column).trim())?.[0]
      if (run?.startsWith(fence)) fence = ''
      return true
    }

    for (let start = column; ; start = column) {
      if (reads(quoteSign)) holders.push(inQuote)
      else if (reads(isBelowText ? listSignBelowText : listSign)) {
        holders.push(column - start + (column === line.length ? 1 : 0))
        isBelowText = false
      } else break
    }
    fence = reads(fenceSign)?.[1] ?? ''
    isBelowText = !fence && column < line.length && !/^ *(?:#{1,6}(?: |$)|(?:---|\*\*\*|___)$)/.test(line.slice(column))
    return Boolean(fence)
  }
}

export function rewriteMarkdownProse(
  markdown: string,
  rewrite: (prose: string) => string,
  rewriteCode: (code: string) => string = (code) => code,
): string {
  const isCodeLine = createCodeLineReader()

  return replaceNulls(markdown).split('\n').map((line) => {
    if (isCodeLine(line)) return rewriteCode(line)

    const codeSpans: string[] = []
    const prose = replaceCodeSpans(line, (source) => (
      `\u0000${codeSpans.push(source) - 1}\u0000`
    ))
    return rewrite(prose).replace(
      /\u0000(\d+)\u0000/g,
      (_, index: string) => rewriteCode(codeSpans[Number(index)]),
    )
  }).join('\n')
}

export function markdownProseOnly(markdown: string): string {
  return rewriteMarkdownProse(markdown, (prose) => prose, (code) => ' '.repeat(code.length))
}

const encodedSpace = '&#(?:x0*(?:9|20|A0)|0*(?:9|32|160));'
const emptyListItem = new RegExp(`^\\s*(?:[-*+]|\\d+\\.)\\s+(?:${encodedSpace}\\s*)+$`, 'i')

function changesMarkdown(letter: string, startsBlock: boolean, previous: string, after: string): boolean {
  if ('\\`*_[]~=|'.includes(letter)) return true
  if (letter === '&') return /^(?:#|\w|&#)/.test(after)
  if (letter === '!') return after.startsWith('[')
  if (letter === '(') return previous === ']'
  return startsBlock && '#+->.)'.includes(letter)
}

function decodeNumericCharacterReferences(markdown: string): string {
  return rewriteMarkdownProse(markdown, (prose) => {
    const line = (emptyListItem.test(prose) ? '' : prose).replace(/ (?=&#(?:x0*20|0*32);)/gi, '')
    const blockSignsEnd = /^(?:[\s\d#*+.)>-]|&#\w+;)*/.exec(line)![0].length
    return line.replace(
      /(?<!\\)(\\*)&#(?:x([\da-f]+)|(\d+));/gi,
      (source, backslashes: string, hex: string | undefined, decimal: string | undefined, offset: number) => {
        if (isEscaped(backslashes)) return source
        const codePoint = Number.parseInt(hex ?? decimal ?? '', hex === undefined ? 10 : 16)
        const isLetter =
          codePoint > 0 &&
          codePoint <= 0x10ffff &&
          (codePoint < 0xd800 || codePoint > 0xdfff)
        const letter = isLetter ? String.fromCodePoint(codePoint) : '\ufffd'
        if (/[\r\n]/.test(letter) && line.includes('|')) return `${backslashes} `
        const end = offset + source.length
        const isSign = changesMarkdown(letter, offset < blockSignsEnd, line[offset - 1], line.slice(end, end + 2))
        return `${backslashes}${isSign ? '\\' : ''}${letter}`
      },
    )
  })
}

export function neutralizeUnsafeMarkdownLinks(markdown: string): string {
  return rewriteMarkdownProse(markdown, neutralizeUnsafeLinksInProse)
}

function isEscaped(backslashes: string): boolean {
  return backslashes.length % 2 === 1
}

export function restoreEncodedLetters(markdown: string): string {
  return rewriteMarkdownProse(markdown, (prose) => prose.replace(
    /(?<!\\)(\\*)&#x([\dA-F]{1,5});/g,
    (source, backslashes: string, code: string) => {
      const letter = String.fromCodePoint(Number.parseInt(code, 16))
      return isEscaped(backslashes) || !letter.trim() ? source : `${backslashes}${letter}`
    },
  ))
}

function inline(s: string): string {
  const kept: string[] = []
  const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`

  let out = s
    .replace(/(?<!\\)((?:\\\\)*)`([^`]+)`/g, (_, backslashes: string, code: string) => (
      `${backslashes}${keep(`<code>${code}</code>`)}`
    ))
    .replace(
      markdownLinkPattern,
      (markdown: string, text: string, href: string | undefined) => {
        if (href === undefined || !isSafeMarkdownHref(href)) return markdown
        const label = text.replace(/\\(.)/g, (escaped: string, punctuation: string) => (
          escapableMarkdownPunctuation.has(punctuation) ? keep(punctuation) : escaped
        ))
        return keep(anchor(withoutAngleBrackets(unescapeMarkdownPunctuation(href)), formats(label)))
      },
    )
  out = out.replace(
    /&lt;(https?:\/\/[^\s<>&]+)&gt;/g,
    (_source, url: string) => keep(anchor(url, url)),
  )
  out = out.replace(
    /https?:\/\/[^\s<\0]*[^\s<\0\\.,:;!?'")\]}]/g,
    (url) => {
      const source = url.replace(/\\?&(?:g|l)t$/, '')
      const address = unescapeMarkdownPunctuation(source)
      return keep(anchor(address, address)) + url.slice(source.length)
    },
  )
  out = out.replace(/\\(.)/g, (escaped: string, punctuation: string) => (
    escapableMarkdownPunctuation.has(punctuation) ? keep(punctuation) : escaped
  ))

  out = formats(out)
  while (/\u0000\d+\u0000/.test(out)) {
    out = out.replace(/\u0000(\d+)\u0000/g, (_, index: string) => kept[Number(index)])
  }
  return out
}

function parseTableRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return null

  const cells: string[] = []
  let cell = ''
  for (let i = trimmed.startsWith('|') ? 1 : 0; i < trimmed.length; i++) {
    const c = trimmed[i]
    if (c === '\\' && (trimmed[i + 1] === '|' || trimmed[i + 1] === '\\')) {
      cell += trimmed[++i]
    } else if (c === '|') {
      cells.push(cell.trim())
      cell = ''
    } else cell += c
  }
  if (cell) cells.push(cell.trim())
  return cells.length > 1 ? cells : null
}

function parseTableSeparator(line: string): string[] | null {
  const cells = parseTableRow(line)
  if (!cells) return null
  const columnRule = line.trimStart().startsWith('|') ? /^:?-+:?$/ : /^:?-{3,}:?$/
  return cells.every((cell) => columnRule.test(cell)) ? cells : null
}

export function startsMarkdownTable(line: string, next = ''): boolean {
  const separator = parseTableSeparator(next.trimEnd())
  return separator !== null && parseTableRow(line)?.length === separator.length
}

const MAX_FILLED_CELLS = 20_000

function tableRow(cells: string[], tag: 'td' | 'th', separators: string[]): string {
  const scope = tag === 'th' ? ' scope="col"' : ''
  return '<tr>' + separators.map((separator, i) => {
    const align = !separator.endsWith(':') ? '' : separator.startsWith(':')
      ? ' data-align="center"' : ' data-align="right"'
    return `<${tag}${scope}${align}>${inline(cells[i] ?? '')}</${tag}>`
  }).join('') + '</tr>'
}

type MarkdownListType = 'ul' | 'ol'
type MarkdownListMarker = {
  indent: number
  type: MarkdownListType
  start: number
  text: string
}
type MarkdownListItem = MarkdownListMarker & { children: MarkdownListGroup[] }
type MarkdownListGroup = {
  type: MarkdownListType
  start: number
  items: MarkdownListItem[]
}

function listMarker(line: string): MarkdownListMarker | null {
  const match = /^([ \t]*)(?:(\d+)\.|([-*+]))\s+(?!\s)(.*)$/.exec(line)
  if (!match) return null
  return {
    indent: match[1].replace(/\t/g, '  ').length,
    type: match[2] ? 'ol' : 'ul',
    start: match[2] ? Number(match[2]) : 1,
    text: match[4],
  }
}

const MAX_LIST_DEPTH = 100

function parseListGroup(
  markers: readonly MarkdownListMarker[],
  startIndex: number,
  depth = 1,
): { group: MarkdownListGroup; nextIndex: number } {
  const first = markers[startIndex]
  const group: MarkdownListGroup = { type: first.type, start: first.start, items: [] }
  let index = startIndex

  while (index < markers.length) {
    const marker = markers[index]
    const deeper = marker.indent > first.indent && depth === MAX_LIST_DEPTH
    if ((marker.indent !== first.indent && !deeper) || marker.type !== first.type) break
    const item: MarkdownListItem = { ...marker, children: [] }
    group.items.push(item)
    index += 1

    while (depth < MAX_LIST_DEPTH && index < markers.length && markers[index].indent > first.indent) {
      const nested = parseListGroup(markers, index, depth + 1)
      item.children.push(nested.group)
      index = nested.nextIndex
    }
  }

  return { group, nextIndex: index }
}

function renderListItem(item: MarkdownListItem): string[] {
  const task = item.type === 'ul' ? /^\[([ xX])\]\s+(.*)$/.exec(item.text) : null
  const content = task
    ? `<label><input type="checkbox"${task[1].toLowerCase() === 'x' ? ' checked' : ''} disabled />${inline(task[2])}</label>`
    : inline(item.text)
  const className = task
    ? ` class="task${task[1].toLowerCase() === 'x' ? ' done' : ''}"`
    : ''
  if (!item.children.length) return [`<li${className}>${content}</li>`]

  return [
    `<li${className}>${content}`,
    ...item.children.flatMap(renderListGroup),
    '</li>',
  ]
}

function renderListGroup(group: MarkdownListGroup): string[] {
  const open = group.type === 'ol' && group.start !== 1
    ? `<ol start="${group.start}">`
    : `<${group.type}>`
  return [open, ...group.items.flatMap(renderListItem), `</${group.type}>`]
}

function renderListMarkers(markers: readonly MarkdownListMarker[]): string[] {
  const rendered: string[] = []
  let index = 0
  while (index < markers.length) {
    const parsed = parseListGroup(markers, index)
    rendered.push(renderListGroup(parsed.group).join('\n'))
    index = parsed.nextIndex
  }
  return rendered
}

export function renderMarkdown(md: string): string {
  const escaped = escapeHtml(normalizeMarkdownTransport(replaceNulls(md)))
  const lines = escaped.split('\n')
  const out: string[] = []

  let filledCells = 0
  let inCode = false
  let codeBuf: string[] = []
  let paraBuf: Array<{ text: string; hardBreak: boolean }> = []

  const flushPara = () => {
    if (paraBuf.length) {
      const content = paraBuf.map(({ text, hardBreak }, index) => {
        const separator = hardBreak ? '<br />' : index < paraBuf.length - 1 ? ' ' : ''
        return `${inline(text)}${separator}`
      }).join('')
      out.push(`<p>${content}</p>`)
      paraBuf = []
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    const line = raw.trimEnd()

    if (/^```/.test(line.trim())) {
      if (inCode) {
        out.push(`<pre><code>${codeBuf.join('\n')}</code></pre>`)
        codeBuf = []
        inCode = false
      } else {
        flushPara()
        inCode = true
      }
      continue
    }
    if (inCode) {
      codeBuf.push(line)
      continue
    }

    if (line.trim() === '') {
      let last = i
      while (last + 1 < lines.length && lines[last + 1].trim() === '') last += 1
      const opensDocument = out.length === 0 && paraBuf.length === 0
      flushPara()
      const empties = authoredBlankParagraphs(
        last - i + 1,
        !opensDocument && last < lines.length - 1,
      )
      for (let empty = 0; empty < empties; empty += 1) out.push('<p><br /></p>')
      i = last
      continue
    }

    const headerCells = parseTableRow(line)
    const separatorCells = i + 1 < lines.length ? parseTableSeparator(lines[i + 1].trimEnd()) : null
    if (headerCells && separatorCells && headerCells.length === separatorCells.length) {
      flushPara()

      out.push('<table>')
      out.push(`<thead>${tableRow(headerCells, 'th', separatorCells)}</thead>`)
      out.push('<tbody>')

      let rowIndex = i + 2
      while (rowIndex < lines.length) {
        const rowLine = lines[rowIndex].trimEnd()
        const rowCells = parseTableRow(rowLine)
        if (!rowCells || rowLine.trim() === '') break
        filledCells += Math.max(0, separatorCells.length - rowCells.length)
        out.push(tableRow(rowCells, 'td', filledCells > MAX_FILLED_CELLS
          ? separatorCells.slice(0, rowCells.length) : separatorCells))
        rowIndex += 1
      }

      out.push('</tbody>')
      out.push('</table>')
      i = rowIndex - 1
      continue
    }

    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      flushPara()
      out.push('<hr />')
      continue
    }

    const h = /^(#{1,6})\s+(?!\s)(.*)$/.exec(line)
    if (h) {
      flushPara()
      const level = h[1].length
      out.push(`<h${level}>${inline(h[2])}</h${level}>`)
      continue
    }

    const bq = /^(?:&gt;|>)\s?(.*)$/.exec(line)
    if (bq) {
      flushPara()
      out.push(`<blockquote><p>${inline(bq[1])}</p></blockquote>`)
      continue
    }

    if (listMarker(line)) {
      flushPara()
      const markers: MarkdownListMarker[] = []
      let row = i
      for (; row < lines.length; row += 1) {
        const candidate = lines[row].trimEnd()
        if (candidate.trim() === '') {
          let next = row + 1
          while (next < lines.length && lines[next].trim() === '') next += 1
          if (next === lines.length || !listMarker(lines[next].trimEnd())) break
          row = next - 1
          continue
        }
        const marker = listMarker(candidate)
        if (!marker) break
        markers.push(marker)
      }
      out.push(renderListMarkers(markers).join('\n'))
      i = row - 1
      continue
    }

    const trailingSlashes = /(?<!\\)\\+$/.exec(line)?.[0].length ?? 0
    const slashHardBreak = trailingSlashes % 2 === 1
    paraBuf.push({
      text: (slashHardBreak ? line.slice(0, -1) : line).trim(),
      hardBreak: raw.endsWith('  ') || slashHardBreak,
    })
  }

  if (inCode) out.push(`<pre><code>${codeBuf.join('\n')}</code></pre>`)
  flushPara()

  return out.join('\n')
}
