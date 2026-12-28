import { dialog } from 'electron'
import { ProfileUtilityClientError } from './profileUtilityClient'

export type ClosedReason = 'saving' | 'window' | 'quit' | 'start' | 'newer' | 'busy'

const TITLE = 'Eido had to close'
const OPEN_AGAIN = 'Open Eido again'
const CLOSE = 'Close'
const LAST_CHANGES = 'Your Boards are kept up to the last save, but your last changes may be missing.'
const START_AGAIN = 'Open Eido again. If it still does not start, keep your Eido files and ask for help at github.com/limweili/eido/issues.'
const TRY_AGAIN = 'Open Eido again to go on. If this happens again, restart your computer.'

const DETAILS: Readonly<Record<ClosedReason, string>> = {
  saving: `Eido could not save safely, so it stopped. ${LAST_CHANGES}\n\n${TRY_AGAIN}`,
  window: `The Eido window stopped working. ${LAST_CHANGES}\n\n${TRY_AGAIN}`,
  quit: `Eido could not close normally. ${LAST_CHANGES}\n\n${TRY_AGAIN}`,
  start: `Eido could not start. Your Boards are still on this computer.\n\n${START_AGAIN}`,
  newer: 'Your Boards were saved by a newer Eido. Download the newest Eido from eido.so to open them.',
  busy: 'Another copy of Eido or an AI tool is using your Boards. Close it, then open Eido again.',
}

export function startFailureReason(error: unknown): ClosedReason {
  const code = error instanceof ProfileUtilityClientError ? error.failure?.code : undefined
  if (code === 'unsupported-future-version') return 'newer'
  return code === 'busy' ? 'busy' : 'start'
}

export async function askToOpenAgain(reason: ClosedReason): Promise<boolean> {
  const buttons = reason === 'newer' ? [CLOSE] : [OPEN_AGAIN, CLOSE]
  try {
    const { response } = await dialog.showMessageBox({
      type: 'error',
      buttons,
      defaultId: 0,
      cancelId: buttons.indexOf(CLOSE),
      title: TITLE,
      message: TITLE,
      detail: DETAILS[reason],
    })
    return buttons[response] === OPEN_AGAIN
  } catch (error) {
    console.error('EIDO_CLOSED_DIALOG_UNAVAILABLE:', error)
    return false
  }
}
