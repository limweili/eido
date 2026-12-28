import { execFile, type ChildProcess } from 'node:child_process'
import { Effect } from 'effect'

const TASKKILL_LIMIT_MS = 5_000
const TASKKILL_ATTEMPTS = 2
const EXIT_NOTICE_MS = 250
const POWERSHELL_LIMIT_MS = 10_000
const KILL_LIMIT_MS = 1_500
const COMMAND_SHELL = /(?:^|[\\/])cmd(?:\.exe)?$/i

type TaskkillOutcome = Readonly<{ stopped: boolean; finished: boolean; named: readonly number[] }>

const taskkill = (program: string, pid: number) => Effect.callback<TaskkillOutcome>((resume) => {
  execFile(program, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: TASKKILL_LIMIT_MS }, (error, _stdout, stderr) => {
    resume(Effect.succeed({
      stopped: !error,
      finished: !error || typeof error.code === 'number',
      named: processIdsIn(stderr).filter((named) => named !== process.pid),
    }))
  })
})

const processIdsIn = (text: string | undefined): number[] => (text?.match(/\d+/g) ?? []).map(Number)

const stopToolsStartedBy = (powershell: string, shell: number) => Effect.callback<readonly number[] | undefined>((resume) => {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$shell = Get-CimInstance Win32_Process -Filter 'ProcessId = ${shell}'`,
    '$tools = @()',
    '$shells = @($shell | Where-Object { $_ })',
    `while ($shells.Count) {
      $children = @(foreach ($parent in $shells) {
        Get-CimInstance Win32_Process -Filter "ParentProcessId = $($parent.ProcessId)" |
          Where-Object { $_.Name -ne 'conhost.exe' -and $_.CreationDate -ge $parent.CreationDate }
      })
      $tools += $children
      $shells = @($children | Where-Object { $_.Name -eq 'cmd.exe' })
    }`,
    '$tools | ForEach-Object { $_.ProcessId; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
  ].join('\n')
  execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: POWERSHELL_LIMIT_MS }, (error, stdout) => {
    resume(Effect.succeed(error ? undefined : processIdsIn(stdout)))
  })
})

export const hasNotExited = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null

export const stopWindowsTree = Effect.fnUntraced(function* (child: ChildProcess, program: string) {
  const running = () => hasNotExited(child)
  if (!child.pid || !running()) return true
  const refused = new Set<number>()
  for (let attempt = 0; attempt < TASKKILL_ATTEMPTS; attempt++) {
    const { stopped, finished, named } = yield* taskkill(program, child.pid)
    for (const helper of named) refused.add(helper)
    if (stopped) return yield* waitUntilGone(() => [...refused].some(processExists), EXIT_NOTICE_MS)
    if (yield* waitUntilGone(running, EXIT_NOTICE_MS)) {
      return finished && (yield* waitUntilGone(() => [...refused].some(processExists), EXIT_NOTICE_MS))
    }
  }
  child.kill('SIGKILL')
  return false
})

export const stopWindowsToolOnly = Effect.fnUntraced(function* (child: ChildProcess, powershell: string | undefined) {
  const running = () => hasNotExited(child)
  if (!child.pid || !running()) return true
  let toolsGone = true
  if (COMMAND_SHELL.test(child.spawnfile)) {
    const tools = powershell ? yield* stopToolsStartedBy(powershell, child.pid) : undefined
    toolsGone = tools !== undefined && (yield* waitUntilGone(() => tools.some(processExists), KILL_LIMIT_MS))
  }
  if (running()) child.kill('SIGKILL')
  return (yield* waitUntilGone(running, KILL_LIMIT_MS)) && toolsGone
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
