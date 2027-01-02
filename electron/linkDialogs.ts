import { dialog, type BaseWindow } from 'electron'

const MAX_SHOWN_ADDRESS = 400
const MAX_SITE_NAME = 253

export async function confirmOpenLink(window: BaseWindow, url: string): Promise<boolean> {
  const { host } = new URL(url)
  if (host.length > MAX_SITE_NAME) return false
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    buttons: ['Cancel', 'Open in browser'],
    defaultId: 0,
    cancelId: 0,
    message: 'Open ' + host + ' in your browser?',
    detail: 'The page in the side preview wants to open this address:\n\n'
      + (url.length > MAX_SHOWN_ADDRESS ? url.slice(0, MAX_SHOWN_ADDRESS) + '…\n\nThe address is ' + url.length + ' characters long and may carry text from the page.' : url),
  })
  return response === 1
}
