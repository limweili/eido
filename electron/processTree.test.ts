import { execFile, type ChildProcess } from 'node:child_process'
import { Effect } from 'effect'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stopWindowsTree } from './processTree'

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

  it('leaves a process id alone when its tool has already ended', async () => {
    const child = running()
    child.exitCode = 0
    await expect(stop(child)).resolves.toBe(true)
    expect(execFile).not.toHaveBeenCalled()
  })
})
