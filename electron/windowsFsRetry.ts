import { renameSync, rmSync, unlinkSync, type RmOptions } from 'node:fs'

const WINDOWS_TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const MAX_WINDOWS_FS_ATTEMPTS = 6
const WINDOWS_RETRY_BASE_MS = 15

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function sleepSyncMs(durationMs: number): void {
  const signal = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(signal, 0, 0, durationMs)
}

export function runWithWindowsFsRetry<Result>(operation: () => Result): Result {
  if (process.platform !== 'win32') return operation()
  let lastError: unknown
  for (let attempt = 0; attempt < MAX_WINDOWS_FS_ATTEMPTS; attempt += 1) {
    try {
      return operation()
    } catch (error) {
      lastError = error
      const code = errorCode(error)
      if (!code || !WINDOWS_TRANSIENT_LOCK_CODES.has(code) || attempt + 1 >= MAX_WINDOWS_FS_ATTEMPTS) {
        throw error
      }
      sleepSyncMs(WINDOWS_RETRY_BASE_MS * (attempt + 1))
    }
  }
  throw lastError
}

export function renameFileResilientSync(oldPath: string, newPath: string): void {
  runWithWindowsFsRetry(() => renameSync(oldPath, newPath))
}

export function unlinkFileResilientSync(filePath: string): void {
  runWithWindowsFsRetry(() => unlinkSync(filePath))
}

export function rmPathResilientSync(targetPath: string, options?: RmOptions): void {
  runWithWindowsFsRetry(() => rmSync(targetPath, options))
}
