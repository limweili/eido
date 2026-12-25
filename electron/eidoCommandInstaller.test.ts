import { spawn } from 'node:child_process'
import { chmod, lstat, mkdtemp, mkdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installMacosEidoCommand,
  resolveMacosEidoCommandSource,
  type EidoCommandInstallerRunner,
} from './eidoCommandInstaller'
import {
  MAC_EIDO_COMMAND,
  MAC_EIDO_COMMAND_INSTALL_SCRIPT,
  isMacEidoBundleCommand,
  parseMacEidoCommandLauncher,
  renderMacEidoCommandLauncher,
} from './eidoCommandLauncher'

const ownedRoots: string[] = []

afterEach(async () => {
  await Promise.all(ownedRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('macOS eido PATH command offer', () => {
  it('installs only the executable app-bundle shim through the fixed privileged target', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'eido-command-installer-'))
    ownedRoots.push(root)
    const resourcesPath = path.join(root, 'Eido.app', 'Contents', 'Resources')
    const source = path.join(resourcesPath, 'bin', 'eido')
    await mkdir(path.dirname(source), { recursive: true })
    await writeFile(source, '#!/bin/sh\nexit 0\n')
    await chmod(source, 0o755)
    const run = vi.fn(async () => undefined)

    const canonicalSource = await realpath(source)
    expect(resolveMacosEidoCommandSource(resourcesPath)).toBe(canonicalSource)
    await installMacosEidoCommand(resourcesPath, run)

    expect(run).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledWith(
      '/usr/bin/osascript',
      ['-e', expect.stringContaining('with administrator privileges'), MAC_EIDO_COMMAND_INSTALL_SCRIPT,
        MAC_EIDO_COMMAND, canonicalSource, renderMacEidoCommandLauncher(canonicalSource)],
      expect.objectContaining({ windowsHide: true }),
    )
  })

  it.skipIf(process.platform === 'win32')('refuses a packaged shim symlink that escapes the signed Resources directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'eido-command-installer-'))
    ownedRoots.push(root)
    const resourcesPath = path.join(root, 'Eido.app', 'Contents', 'Resources')
    const outside = path.join(root, 'outside-eido')
    await mkdir(path.join(resourcesPath, 'bin'), { recursive: true })
    await writeFile(outside, '#!/bin/sh\nexit 0\n')
    await chmod(outside, 0o755)
    await symlink(outside, path.join(resourcesPath, 'bin', 'eido'))

    expect(() => resolveMacosEidoCommandSource(resourcesPath)).toThrow(
      'Packaged eido command source is invalid',
    )
  })

  it.runIf(process.platform === 'darwin')('emits AppleScript accepted by the platform compiler', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'eido-command-installer-'))
    ownedRoots.push(root)
    const resourcesPath = path.join(root, 'Eido.app', 'Contents', 'Resources')
    const source = path.join(resourcesPath, 'bin', 'eido')
    const compiled = path.join(root, 'install-eido.scpt')
    await mkdir(path.dirname(source), { recursive: true })
    await writeFile(source, '#!/bin/sh\nexit 0\n')
    await chmod(source, 0o755)
    let script: string | undefined
    const run: EidoCommandInstallerRunner = async (_executable, args) => {
      script = args[1]
    }

    await installMacosEidoCommand(resourcesPath, run)
    expect(typeof script).toBe('string')
    const result = await runCommand(
      '/usr/bin/osacompile',
      ['-o', compiled, '-e', script as string],
      root,
      '',
    )

    expect(result).toEqual({ code: 0, stdout: '', stderr: '' })
  })

  it.runIf(process.platform === 'darwin')('installs a regular launcher that preserves arguments and stdin', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'eido-command-installer-'))
    ownedRoots.push(root)
    const packagedExecutable = path.join(root, "Eido's App.app", 'Contents', 'Resources', 'bin', 'eido')
    const workingDirectory = path.join(root, 'unrelated-cwd')
    await Promise.all([
      mkdir(path.dirname(packagedExecutable), { recursive: true }),
      mkdir(workingDirectory, { recursive: true }),
    ])
    await writeFile(packagedExecutable, '#!/bin/sh\nprintf "<%s>\\n" "$@"\ncat\n')
    await chmod(packagedExecutable, 0o755)
    const pathCommand = path.join(root, 'path-bin', 'eido')
    const launcher = renderMacEidoCommandLauncher(packagedExecutable)
    const install = () => runCommand('/bin/sh', [
      '-c', MAC_EIDO_COMMAND_INSTALL_SCRIPT, 'eido-install', pathCommand, packagedExecutable, launcher,
    ], root, '')

    expect((await install()).code).toBe(0)
    const fresh = await lstat(pathCommand)
    expect(fresh.isFile()).toBe(true)
    expect(fresh.mode & 0o111).toBe(0o111)
    expect(await readFile(pathCommand, 'utf8')).toBe(launcher)
    expect((await install()).code).toBe(0)
    expect((await lstat(pathCommand)).ino).toBe(fresh.ino)

    await rm(pathCommand)
    await symlink(packagedExecutable, pathCommand)
    expect((await install()).code).toBe(0)
    expect((await lstat(pathCommand)).isFile()).toBe(true)

    const result = await runCommand(pathCommand, ['batch', 'two words'], workingDirectory, '{"raw":true}\n')
    expect(result).toEqual({
      code: 0,
      stdout: '<batch>\n<two words>\n{"raw":true}\n',
      stderr: '',
    })

    await writeFile(pathCommand, 'unrelated')
    expect((await install()).code).toBe(73)
    expect(await readFile(pathCommand, 'utf8')).toBe('unrelated')
  })

  it.runIf(process.platform === 'darwin').each(['launcher', 'legacy link'])(
    'updates a %s after the old app was moved, even if the old path is missing',
    async kind => {
      const { target, source, install } = await fixture()
      const old = path.join(path.dirname(target), "Sam's old apps", 'Eido Beta.app/Contents/Resources/bin/eido')
      expect(isMacEidoBundleCommand(old)).toBe(true)
      expect(parseMacEidoCommandLauncher(renderMacEidoCommandLauncher(old))).toBe(old)
      if (kind === 'legacy link') await symlink(old, target)
      else await writeFile(target, renderMacEidoCommandLauncher(old), { mode: 0o755 })

      expect(await install()).toEqual({ code: 0, stdout: '', stderr: '' })
      const updated = await lstat(target)
      expect(updated.isFile()).toBe(true)
      expect(updated.mode & 0o111).toBe(0o111)
      expect(await readFile(target, 'utf8')).toBe(renderMacEidoCommandLauncher(source))
      expect((await install()).code).toBe(0)
      expect((await lstat(target)).ino).toBe(updated.ino)
    },
  )

  it.runIf(process.platform === 'darwin').each([
    '#!/bin/sh\nexit 0\n',
    renderMacEidoCommandLauncher('/opt/other/bin/eido'),
    renderMacEidoCommandLauncher('/old/Eido.app/Contents/Resources/bin/eido') + 'exit 0\n',
    renderMacEidoCommandLauncher('/old/Eido.app/Contents/Resources/bin/eido') + '\n',
    renderMacEidoCommandLauncher('/old/Eido.app/Contents/Resources/bin/eido').replace('/old', "/old' && 'other"),
  ])('leaves a foreign executable untouched %#', async content => {
    const { target, install } = await fixture()
    expect(parseMacEidoCommandLauncher(content)).toBeNull()
    await writeFile(target, content, { mode: 0o755 })
    expect((await install()).code).toBe(73)
    expect(await readFile(target, 'utf8')).toBe(content)
  })

  it.runIf(process.platform === 'darwin').each([
    '/opt/other/bin/eido', '../Eido.app/Contents/Resources/bin/eido',
    '/old/../Eido.app/Contents/Resources/bin/eido', '/old/Eido.app/Contents/Resources/bin/eido\n',
  ])('leaves a foreign symlink untouched %#', async link => {
    const { target, install } = await fixture()
    expect(isMacEidoBundleCommand(link)).toBe(false)
    await symlink(link, target)
    expect((await install()).code).toBe(73)
    expect(await readlink(target)).toBe(link)
  })
})

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eido-command-installer-'))
  ownedRoots.push(root)
  const target = path.join(root, 'eido')
  const source = path.join(root, 'Eido.app/Contents/Resources/bin/eido')
  await mkdir(path.dirname(source), { recursive: true })
  await writeFile(source, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const install = () => runCommand('/bin/sh', [
    '-c', MAC_EIDO_COMMAND_INSTALL_SCRIPT, 'eido-install', target, source, renderMacEidoCommandLauncher(source),
  ], root, '')
  return { target, source, install }
}

function runCommand(
  executable: string,
  args: string[],
  cwd: string,
  input: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)))
    child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)))
    child.once('error', reject)
    child.once('close', code => resolve({
      code,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }))
    child.stdin.end(input)
  })
}
