import { execFile, type ChildProcess } from 'node:child_process'
import { Effect } from 'effect'

const TASKKILL_LIMIT_MS = 5_000
const TASKKILL_ATTEMPTS = 2
const EXIT_NOTICE_MS = 250

type TaskkillOutcome = Readonly<{ stopped: boolean; finished: boolean; named: readonly number[] }>

const taskkill = (program: string, pid: number) => Effect.callback<TaskkillOutcome>((resume) => {
  execFile(program, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: TASKKILL_LIMIT_MS }, (error, _stdout, stderr) => {
    resume(Effect.succeed({
      stopped: !error,
      finished: !error || typeof error.code === 'number',
      named: (stderr?.match(/\d+/g) ?? []).map(Number).filter((named) => named !== process.pid),
    }))
  })
})

export const hasNotExited = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null

export const stopWindowsTree = Effect.fnUntraced(function* (child: ChildProcess, program: string) {
  const running = () => hasNotExited(child)
  if (!child.pid || !running()) return true
  for (let attempt = 0; attempt < TASKKILL_ATTEMPTS; attempt++) {
    const { stopped, finished, named } = yield* taskkill(program, child.pid)
    if (stopped) return true
    if (yield* waitUntilGone(running, EXIT_NOTICE_MS)) {
      return finished && (yield* waitUntilGone(() => named.some(processExists), EXIT_NOTICE_MS))
    }
  }
  child.kill('SIGKILL')
  return false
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
