import { appendFileSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'

export const UPDATE_LOG_FILE_NAME = 'eido-update.log'
export const UPDATE_LOG_PREVIOUS_FILE_NAME = 'eido-update.previous.log'
export const UPDATE_LOG_MAX_BYTES = 128 * 1024

export type UpdateLog = (message: string) => void

export function createUpdateLog(userDataRoot: string): UpdateLog {
  const file = path.join(userDataRoot, UPDATE_LOG_FILE_NAME)
  return (message) => {
    console.error(message)
    try {
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > UPDATE_LOG_MAX_BYTES) {
        renameSync(file, path.join(userDataRoot, UPDATE_LOG_PREVIOUS_FILE_NAME))
      }
      appendFileSync(file, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 })
    } catch (error) {
      console.error('EIDO_UPDATE_LOG_UNAVAILABLE:', error)
    }
  }
}
