import { execFile, type ChildProcess } from 'node:child_process'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stopToolsScript, stopWindowsToolOnly, stopWindowsTree } from './processTree'

vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), execFile: vi.fn() }))

type Child = ChildProcess & { exitCode: number | null; kill: ReturnType<typeof vi.fn> }
type Attempt = Readonly<{ error?: { code: number | string | null }; stderr?: string; ends?: boolean }>

const GONE = 4_194_300

function windowsAnswers(child: Child, ...attempts: Attempt[]) {
  vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], _options: object, done: (...result: unknown[]) => void) => {
    const { error, stderr = '', ends } = attempts.shift() ?? {}
    if (ends) child.exitCode = 1
    done(error ? Object.assign(new Error('taskkill'), error) : null, '', stderr)
  }) as never)
}

const running = () => ({ pid: GONE, exitCode: null, signalCode: null, kill: vi.fn(() => true) }) as unknown as Child
const stop = (child: Child) => Effect.runPromise(stopWindowsTree(child, 'taskkill'))
const RAN_OUT = { code: null }

beforeEach(() => { vi.mocked(execFile).mockReset() })
afterEach(() => { vi.unstubAllEnvs() })

describe('stopping a Windows tool and its helpers', () => {
  it('tries again while the tool still runs and never stops only the tool in between', async () => {
    const child = running()
    windowsAnswers(child, { error: RAN_OUT }, {})
    await expect(stop(child)).resolves.toBe(true)
    expect(execFile).toHaveBeenCalledTimes(2)
    expect(vi.mocked(execFile).mock.calls.map(([, args]) => args)).toEqual(Array(2).fill(['/PID', String(GONE), '/T', '/F']))
    expect(child.kill).not.toHaveBeenCalled()
  })

  it.each([['ran out of time', RAN_OUT], ['is missing', { code: 'ENOENT' }], ['was refused', { code: 1 }]])('stops the tool itself and says so when taskkill %s twice', async (_reason, error) => {
    const child = running()
    windowsAnswers(child, { error }, { error })
    await expect(stop(child)).resolves.toBe(false)
    expect(execFile).toHaveBeenCalledTimes(2)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it('stops the tool itself and says so when Windows refuses to start taskkill', async () => {
    const child = running()
    vi.mocked(execFile).mockImplementation(() => { throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }) })
    await expect(stop(child)).resolves.toBe(false)
    expect(execFile).toHaveBeenCalledTimes(2)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it('does not use the process id again after the tool ended', async () => {
    const child = running()
    windowsAnswers(child, { error: RAN_OUT, ends: true })
    await expect(stop(child)).resolves.toBe(false)
    expect(execFile).toHaveBeenCalledOnce()
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('accepts a tool that ended by itself during the stop', async () => {
    const child = running()
    windowsAnswers(child, { error: { code: 128 }, stderr: `ERROR: The process "${GONE}" not found.`, ends: true })
    await expect(stop(child)).resolves.toBe(true)
  })

  it('does not take Eido, the parent of the tool, for a helper that still runs', async () => {
    const child = running()
    windowsAnswers(child, {
      error: { code: 255 },
      stderr: `ERROR: The process with PID ${GONE} (child process of PID ${process.pid}) could not be terminated.\r\nReason: Access is denied.\r\r\n`,
      ends: true,
    })
    await expect(stop(child)).resolves.toBe(true)
  })

  it('reports a helper that Windows refused to stop', async () => {
    const child = running()
    windowsAnswers(child, {
      error: { code: 255 },
      stderr: `ERROR: The process with PID ${process.ppid} (child process of PID ${GONE}) could not be terminated.\r\nReason: Access is denied.`,
      ends: true,
    })
    await expect(stop(child)).resolves.toBe(false)
  })

  it.each([['ended', { error: { code: 128 }, ends: true }], ['was stopped', {}]])('remembers a refused helper when the tool %s in the second try', async (_how, second) => {
    const child = running()
    windowsAnswers(child, {
      error: { code: 255 }, stderr: `ERROR: The process with PID ${process.ppid} (child process of PID ${GONE}) could not be terminated.`,
    }, second)
    await expect(stop(child)).resolves.toBe(false)
    expect(execFile).toHaveBeenCalledTimes(2)
  })

  it('leaves a process id alone when its tool has already ended', async () => {
    const child = running()
    child.exitCode = 0
    await expect(stop(child)).resolves.toBe(true)
    expect(execFile).not.toHaveBeenCalled()
  })
})

describe('stopping a Windows sign-in without its browser', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const signIn = (spawnfile: string) => {
    const child = Object.assign(running(), { spawnfile })
    child.kill.mockImplementation(() => { child.exitCode = 1; return true })
    return child
  }
  const powershellAnswers = (error: Error | null, stdout = '') => {
    vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], _options: object, done: (...result: unknown[]) => void) => done(error, stdout, '')) as never)
  }
  const stopToolOnly = async (child: Child, powershell?: string) => {
    const stopped = Effect.runPromise(stopWindowsToolOnly(child, powershell))
    await vi.advanceTimersByTimeAsync(30_000)
    return stopped
  }

  it('stops a tool that Windows started directly by itself', async () => {
    const child = signIn('C:\\tools\\codex.exe')
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(true)
    expect(execFile).not.toHaveBeenCalled()
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it.each([
    ['cannot be listed', new Error('blocked'), '', 'powershell.exe'],
    ['goes on', null, `starter found\n${process.ppid}`, 'powershell.exe'],
    ['cannot be found', null, '', 'powershell.exe'],
    ['cannot be looked for', null, '', undefined],
  ])('says so when the tool behind a .cmd starter %s', async (_reason, error, stdout, powershell) => {
    const child = signIn('C:\\WINDOWS\\system32\\cmd.exe')
    powershellAnswers(error, stdout)
    await expect(stopToolOnly(child, powershell)).resolves.toBe(false)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it('waits for the tool when Windows needs 25 seconds to list the processes', async () => {
    const child = signIn('cmd.exe')
    vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], { timeout }: { timeout: number }, done: (...result: unknown[]) => void) => {
      if (timeout > 25_000) done(null, 'starter found', '')
      else done(new Error('time'), '', '')
    }) as never)
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(true)
  })

  it('says so and still ends the starter when Windows refuses to start PowerShell', async () => {
    const child = signIn('cmd.exe')
    vi.mocked(execFile).mockImplementation(() => { throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }) })
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(false)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it.each([
    ['ends', 9_000, true, 9_100],
    ['does not end', 60_000, false, 10_100],
  ])('looks until a stopped tool that needs time %s', async (_end, ends, stopped, answered) => {
    const child = signIn('cmd.exe')
    const started = Date.now()
    const exists = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (Date.now() - started < ends) return true
      throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    })
    powershellAnswers(null, 'starter found\n4321')
    try {
      const answer = Effect.runPromise(stopWindowsToolOnly(child, 'powershell.exe')).then((value) => ({ value, after: Date.now() - started }))
      await vi.advanceTimersByTimeAsync(30_000)
      const { value, after } = await answer
      expect(value).toBe(stopped)
      expect(after).toBeLessThan(answered)
      expect(exists).toHaveBeenCalledWith(4321, 0)
    } finally { exists.mockRestore() }
  })

  it('waits for a starter that needs 9 seconds to end', async () => {
    const child = signIn('cmd.exe')
    child.kill.mockImplementation(() => { setTimeout(() => { child.exitCode = 1 }, 9_000); return true })
    powershellAnswers(null, 'starter found')
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(true)
  })

  it('says so when the starter itself does not end', async () => {
    const child = signIn('cmd.exe')
    child.kill.mockReturnValue(false)
    powershellAnswers(null, 'starter found')
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(false)
  })

  it.each([
    ['nothing', null, '', true],
    ['a live tool', null, `starter found\n${process.ppid}`, false],
    ['a live tool before it ran out of time', new Error('time'), `starter found\n${process.ppid}`, false],
  ])('checks only the tools it found when the starter ended by itself and PowerShell named %s', async (_named, error, stdout, gone) => {
    const child = signIn('cmd.exe')
    vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], options: { timeout: number }, done: (...result: unknown[]) => void) => {
      expect(options.timeout).toBeGreaterThan(0)
      child.exitCode = 0
      done(error, stdout, '')
    }) as never)
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(gone)
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('says so when PowerShell runs out of time before it names a tool', async () => {
    const child = signIn('cmd.exe')
    powershellAnswers(new Error('time'), 'starter found')
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(false)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it.each([
    ['C:\\tools\\other shell.exe', 1, true],
    ["C:\\tools\\it's a shell.exe", 0, false],
  ])('looks for the tool behind the shell that Windows is set to use (%s)', async (shell, lookups, stopped) => {
    vi.stubEnv('comspec', shell)
    const child = signIn(shell)
    powershellAnswers(null, 'starter found')
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(stopped)
    expect(execFile).toHaveBeenCalledTimes(lookups)
    if (lookups) expect(String(vi.mocked(execFile).mock.calls[0]![1])).toContain("'other shell.exe'")
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it.each(['cmd', 'C:\\WINDOWS\\system32\\CMD.EXE'])('looks for the tool behind %s', async (shell) => {
    powershellAnswers(null, 'starter found')
    await expect(stopToolOnly(signIn(shell), 'powershell.exe')).resolves.toBe(true)
    expect(String(vi.mocked(execFile).mock.calls[0]![1])).toContain("'cmd.exe', 'cmd.exe'")
  })

  it('leaves an ended sign-in alone', async () => {
    const child = signIn('cmd.exe')
    child.exitCode = 0
    await expect(stopToolOnly(child, 'powershell.exe')).resolves.toBe(true)
    expect(execFile).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
  })
})

describe.skipIf(process.platform !== 'win32')('the script that stops the tools of a starter', () => {
  const EIDO = 50
  const PROCESSES = [
    [100, 'cmd.exe', EIDO, 10],
    [101, 'conhost.exe', 100, 11],
    [102, 'node.exe', 100, 11],
    [103, 'cmd.exe', 100, 11],
    [104, 'node.exe', 103, 12],
    [105, 'older.exe', 100, 5],
    [106, 'browser.exe', 102, 13],
    [200, 'cmd.exe', 999, 10],
    [201, 'node.exe', 200, 11],
    [300, 'explorer.exe', EIDO, 10],
    [301, 'node.exe', 300, 11],
    [500, 'Other Shell.exe', EIDO, 10],
    [501, 'node.exe', 500, 11],
    [502, 'other shell.exe', 500, 11],
    [503, 'node.exe', 502, 12],
    [504, 'cmd.exe', 500, 11],
    [505, 'node.exe', 504, 12],
  ].map(([id, name, parent, created]) => (
    `[pscustomobject]@{ ProcessId = ${id}; Name = '${name}'; ParentProcessId = ${parent}; CreationDate = ([datetime]'2026-01-01').AddSeconds(${created}) }`
  ))
  const LIST_PROCESSES = "$field, $value = $Filter -split ' = '; $processes | Where-Object { $_.$field -eq $value }"

  const OPEN_PROCESS = '$found = $processes | Where-Object { $_.ProcessId -eq $Id }; $start = $found.CreationDate.AddTicks(2)'

  async function run(scripts: string[], lookup = LIST_PROCESSES, open = OPEN_PROCESS, stop = '') {
    const { execFile: start } = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    const script = [
      `$processes = @(${PROCESSES.join('; ')})`,
      `function Get-CimInstance { param($Class, $Filter) ${lookup} }`,
      `function Get-Process { param($Id, $ErrorAction) ${open}; [pscustomobject]@{ Id = $Id; Start = $start } | Add-Member -PassThru ScriptProperty Handle { $global:held += @($this.Id) } | Add-Member -PassThru ScriptProperty StartTime { if ($held -contains $this.Id) { $this.Start } } }`,
      `function Stop-Process { param($InputObject, [switch]$Force, $ErrorAction) ${stop}; if ($Force -and $held -contains $InputObject.Id) { "stopped $($InputObject.Id)" } }`,
      "$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'",
      ...scripts,
    ].join('\n')
    return new Promise<{ failed: boolean; lines: string[] }>((resolve) => {
      start('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }, (error, stdout) => {
        resolve({ failed: Boolean(error), lines: stdout.trim().split(/\r?\n/) })
      })
    })
  }

  it('ends only the tools that the starter of Eido started, also where PowerShell is restricted', async () => {
    const scripts = [100, 200, 300, 400].flatMap((starter) => [`'starter ${starter}'`, stopToolsScript(starter, EIDO, 'cmd.exe')])
    await expect(run([...scripts, "'starter 500'", stopToolsScript(500, EIDO, 'other shell.exe')])).resolves.toEqual({ failed: false, lines: [
      'starter 100', 'starter found', '102', 'stopped 102', '103', 'stopped 103', '104', 'stopped 104',
      'starter 200', 'starter 300', 'starter 400',
      'starter 500', 'starter found', ...['501', '502', '504', '503', '505'].flatMap((id) => [id, `stopped ${id}`]),
    ] })
  }, 30_000)

  it.each([
    ['a later program that got its id', '$start = ($processes | Where-Object { $_.ProcessId -eq $Id }).CreationDate.AddMilliseconds(2)', []],
    ['an earlier program with its id', '$start = ($processes | Where-Object { $_.ProcessId -eq $Id }).CreationDate.AddMilliseconds(-2)', []],
    ['a tool that has ended', "Write-Error 'gone' -ErrorAction $ErrorAction; return", []],
    ['a tool that Eido may not look into', '$start = $null', ['102', '103', '104']],
  ])('does not end %s', async (_what, open, lines) => {
    await expect(run([stopToolsScript(100, EIDO, 'cmd.exe')], LIST_PROCESSES, open)).resolves.toEqual({ failed: false, lines: ['starter found', ...lines] })
  }, 30_000)

  it('goes on when a tool ends by itself just before its stop', async () => {
    const stop = "if ($InputObject.Id -eq 102) { throw 'has exited' }"
    await expect(run([stopToolsScript(100, EIDO, 'cmd.exe')], LIST_PROCESSES, OPEN_PROCESS, stop)).resolves.toEqual({
      failed: false, lines: ['starter found', '102', '103', 'stopped 103', '104', 'stopped 104'],
    })
  }, 30_000)

  it('fails when Windows does not list the tools', async () => {
    const lookup = `if ($Filter -like 'Parent*') { Write-Error 'refused' } else { ${LIST_PROCESSES} }`
    await expect(run([stopToolsScript(100, EIDO, 'cmd.exe')], lookup)).resolves.toEqual({ failed: true, lines: ['starter found'] })
  }, 30_000)
})
