import { execFile, type ChildProcess, type ExecFileException } from 'node:child_process'
import path from 'node:path'
import { Effect } from 'effect'

const TASKKILL_LIMIT_MS = 5_000
const TASKKILL_ATTEMPTS = 2
const EXIT_NOTICE_MS = 250
const POWERSHELL_LIMIT_MS = 30_000
const KILL_LIMIT_MS = 10_000
const COMMAND_SHELL = 'cmd.exe'
const PLAIN_PROGRAM_NAME = /^[\w .-]+$/

type TaskkillOutcome = Readonly<{ stopped: boolean; finished: boolean; named: readonly number[] }>

type ProgramResult = Readonly<{ error: ExecFileException | null; stdout: string; stderr: string }>

const runWindowsProgram = (program: string, args: string[], timeout: number) => Effect.callback<ProgramResult>((resume) => {
  try {
    execFile(program, args, { windowsHide: true, timeout }, (error, stdout, stderr) => {
      resume(Effect.succeed({ error, stdout, stderr }))
    })
  } catch (error) {
    resume(Effect.succeed({ error: error as ExecFileException, stdout: '', stderr: '' }))
  }
})

const taskkill = (program: string, pid: number) => runWindowsProgram(program, ['/PID', String(pid), '/T', '/F'], TASKKILL_LIMIT_MS).pipe(
  Effect.map(({ error, stderr }): TaskkillOutcome => ({
    stopped: !error,
    finished: !error || typeof error.code === 'number',
    named: processIdsIn(stderr).filter((named) => named !== process.pid),
  })),
)

const processIdsIn = (text: string | undefined): number[] => (text?.match(/\d+/g) ?? []).map(Number)

export const stopToolsScript = (shell: number, owner: number, shellName: string): string => [
  "$ErrorActionPreference = 'Stop'",
  `$shellNames = '${COMMAND_SHELL}', '${shellName}'`,
  `$shells = @(Get-CimInstance Win32_Process -Filter 'ProcessId = ${shell}' |
    Where-Object { $shellNames -contains $_.Name -and $_.ParentProcessId -eq ${owner} })`,
  "if ($shells.Count) { 'starter found' }",
  '$tools = @()',
  `while ($shells.Count) {
    $children = @(foreach ($parent in $shells) {
      Get-CimInstance Win32_Process -Filter "ParentProcessId = $($parent.ProcessId)" |
        Where-Object { $_.Name -ne 'conhost.exe' -and $_.CreationDate -ge $parent.CreationDate }
    })
    $tools += $children
    $shells = @($children | Where-Object { $shellNames -contains $_.Name })
  }`,
  `foreach ($tool in $tools) {
    $process = Get-Process -Id $tool.ProcessId -ErrorAction SilentlyContinue
    if (!$process) { continue }
    $null = $process.Handle
    $known = $null -ne $process.StartTime
    $lag = if ($known) { ($process.StartTime - $tool.CreationDate).TotalMilliseconds }
    if ($known -and ($lag -ge 1 -or $lag -le -1)) { continue }
    $tool.ProcessId
    if ($known) { try { Stop-Process -InputObject $process -Force } catch { } }
  }`,
].join('\n')

const stopToolsStartedBy = (powershell: string, shell: number, shellName: string) => (
  runWindowsProgram(powershell, ['-NoProfile', '-NonInteractive', '-Command', stopToolsScript(shell, process.pid, shellName)], POWERSHELL_LIMIT_MS).pipe(
    Effect.map(({ error, stdout }) => ({ complete: !error && stdout.includes('starter found'), tools: processIdsIn(stdout) })),
  )
)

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

function commandShellName(program: string): string | undefined {
  const name = path.win32.basename(program).toLowerCase()
  if (name === 'cmd' || name === COMMAND_SHELL) return COMMAND_SHELL
  return program === process.env.comspec ? name : undefined
}

export const stopWindowsToolOnly = Effect.fnUntraced(function* (child: ChildProcess, powershell: string | undefined) {
  const running = () => hasNotExited(child)
  if (!child.pid || !running()) return true
  let toolsGone = true
  const shellName = commandShellName(child.spawnfile)
  if (shellName) {
    const { complete, tools } = powershell && PLAIN_PROGRAM_NAME.test(shellName)
      ? yield* stopToolsStartedBy(powershell, child.pid, shellName)
      : { complete: false, tools: [] }
    const starterEnded = !running()
    toolsGone = (yield* waitUntilGone(() => tools.some(processExists), KILL_LIMIT_MS)) && (complete || starterEnded)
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
