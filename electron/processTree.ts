import { execFile } from 'node:child_process'
import { Effect } from 'effect'

export const TASKKILL_LIMIT_MS = 1_500

export const taskkill = (program: string, args: string[]) => Effect.callback<boolean>((resume) => {
  execFile(program, args, { windowsHide: true, timeout: TASKKILL_LIMIT_MS }, (error) => {
    resume(Effect.succeed(!error))
  })
})

export function processExists(target: number): boolean {
  try {
    process.kill(target, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export function sendSignal(target: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(target, signal)
    return true
  } catch {
    return false
  }
}

export const waitUntilGone = Effect.fnUntraced(function* (alive: () => boolean, milliseconds: number) {
  const deadline = Date.now() + milliseconds
  while (alive() && Date.now() < deadline) yield* Effect.sleep(25)
  return !alive()
})
