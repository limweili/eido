export type ClipboardTextWriter = (text: string) => Promise<boolean>

type ClipboardTextData = {
  files?: ArrayLike<unknown>
  getData: (type: string) => string
}

const copiedText = (data: ClipboardTextData) => data.getData('text/markdown') || data.getData('text/plain')

export function markdownTextFromClipboard(data: ClipboardTextData): string | null {
  if ((data.files?.length ?? 0) > 0) return null
  return copiedText(data) || null
}

const startsNewLine = 'address, article, aside, blockquote, br, center, dd, details, dialog, dir, div, dl, dt, fieldset, figcaption, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hgroup, hr, legend, li, main, menu, nav, ol, optgroup, option, p, pre, search, section, summary, table, td, th, ul'

function textFromWebPage(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  for (const hidden of body.querySelectorAll('script, style')) hidden.remove()
  for (const block of body.querySelectorAll(startsNewLine)) {
    block.before('\n')
    block.after('\n')
  }
  return body.textContent!
}

export function tableCellTextFromClipboard(data: ClipboardTextData): { text: string; isMarkdown: boolean } {
  const text = copiedText(data)
  return text ? { text, isMarkdown: true } : { text: textFromWebPage(data.getData('text/html')), isMarkdown: false }
}

export const writeTextToClipboard: ClipboardTextWriter = async (text) => {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
  }

  if (typeof document === 'undefined') return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '0'
  document.body.appendChild(textarea)
  textarea.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
  }
}
