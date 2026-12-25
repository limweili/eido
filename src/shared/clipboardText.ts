export type ClipboardTextWriter = (text: string) => Promise<boolean>

type ClipboardTextData = {
  files?: ArrayLike<unknown>
  getData: (type: string) => string
}

export function markdownTextFromClipboard(data: ClipboardTextData): string | null {
  if ((data.files?.length ?? 0) > 0) return null
  return data.getData('text/markdown') || data.getData('text/plain') || null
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
