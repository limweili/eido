import type { ChildProcess } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Effect, Fiber } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { runStandaloneEidoCliEffect } from './eidoCliStandalone'
import { EidoCliInputTooLarge, readEidoCliInput } from './eidoCliValueSources'

const children = vi.hoisted((): ChildProcess[] => [])

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn(file: string, _args: string[], options: { env: NodeJS.ProcessEnv }) {
      const child = actual.spawn(process.execPath, [file], {
        env: { ...options.env, SystemRoot: process.env.SystemRoot },
        stdio: 'pipe',
      })
      children.push(child)
      return child
    },
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    stat: async (file: string) => Object.assign(await actual.stat(file), { mode: 0o100755 }),
  }
})

describe('cancelling the eido command', () => {
  it('ends the headless child and removes its short temporary directory', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'eido-cancel-'))
    await mkdir('/tmp', { recursive: true })
    try {
      const contents = path.join(root, 'Eido.app', 'Contents')
      const started = path.join(root, 'started')
      await mkdir(path.join(contents, 'MacOS'), { recursive: true })
      await writeFile(path.join(contents, 'MacOS', 'Eido'), [
        `require('node:fs').writeFileSync(${JSON.stringify(started)}, process.env.TMPDIR)`,
        'setInterval(() => undefined, 1_000)',
      ].join('\n'))
      const stdout: string[] = []
      const running = Effect.runFork(runStandaloneEidoCliEffect({
        argv: ['status'],
        environment: { TMPDIR: path.resolve('/', 'long-temporary-segment-'.repeat(8)) },
        platform: 'darwin',
        executablePath: path.join(contents, 'Resources', 'bin', 'eido'),
        homeDirectory: root,
        stdin: (async function* () {})(),
        stdout: { write: (value) => { stdout.push(value) } },
        stderr: { write: () => undefined },
        liveClient: { invoke: async () => ({
          state: 'absent', reason: 'locator-not-found', admission: 'none', fallback: 'headless',
        }) },
      }))
      const scratch = await vi.waitFor(async () => {
        const directory = await readFile(started, 'utf8')
        expect(directory).toMatch(/^\/tmp\/eido-/)
        return directory
      }, { timeout: 10_000 })
      await access(scratch)

      await Effect.runPromise(Fiber.interrupt(running))

      expect(children).toHaveLength(1)
      expect(children[0]!.exitCode ?? children[0]!.signalCode).not.toBeNull()
      await expect(access(scratch)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(stdout).toEqual([])
    } finally {
      children[0]?.kill('SIGKILL')
      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 20_000)

  it('closes an input that is still being read', async () => {
    const close = vi.fn(async () => ({ done: true as const, value: undefined }))
    const input = {
      [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined), return: close }),
    }
    const reading = Effect.runFork(readEidoCliInput(input, 10))
    await Effect.runPromise(Fiber.interrupt(reading))
    expect(close).toHaveBeenCalledOnce()
  })

  it('names an input over its limit and closes it', async () => {
    let closed = false
    async function* input() {
      try {
        yield '12345'
        yield '67890a'
        yield 'never read'
      } finally {
        closed = true
      }
    }
    const failure = await Effect.runPromise(Effect.flip(readEidoCliInput(input(), 10)))
    expect(failure).toBeInstanceOf(EidoCliInputTooLarge)
    expect(failure).toMatchObject({ maxBytes: 10 })
    expect(closed).toBe(true)
  })
})
