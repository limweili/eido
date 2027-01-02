import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectableExternalClientId } from '../src/shared/eidoCliMcpContract'
import {
  parseEidoCliMcpActionResult,
  parseEidoCliMcpSetupSnapshot,
  parseEidoCliMcpTestResult,
} from './eidoCliMcpBridgeContract'
import {
  createEidoCliMcpSetupService,
  inspectExecutable,
  type EidoCliMcpSetupDependencies,
} from './eidoCliMcpSetup'
import { MAC_EIDO_COMMAND, renderMacEidoCommandLauncher } from './eidoCommandLauncher'

let root: string
let resourcesPath: string
let bundle: string
let local: string
let old: string
const brew = '/opt/homebrew/bin'
const claudeRegistration = `eido:
  Scope: User config (available in all your projects)
  Status: ✔ Connected
  Type: stdio
  Command: eido
  Args: mcp
  Environment:

To remove this server, run: claude mcp remove eido -s user`
const codexRegistration = `eido
  enabled: true
  transport: stdio
  command: eido
  args: mcp
  cwd: -
  env: -
  remove: codex mcp remove eido`
const missing = { stderr: "Error: No MCP server named 'eido' found." }
const runClient = vi.fn<NonNullable<EidoCliMcpSetupDependencies['runClient']>>()
const install = vi.fn<NonNullable<EidoCliMcpSetupDependencies['installMacosEidoCommand']>>()

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'eido-profile-proof-')))
  resourcesPath = path.join(root, "Eido's App.app", 'Contents', 'Resources')
  bundle = path.join(resourcesPath, 'bin', 'eido')
  old = path.join(root, 'Previous/Eido.app/Contents/Resources/bin/eido')
  local = path.join(root, '.local', 'bin', 'eido')
  runClient.mockReset().mockResolvedValue({ stdout: codexRegistration })
  install.mockReset().mockResolvedValue(undefined)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function executable(file: string, body = '#!/bin/sh\nexit 0\n') {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, body, { mode: 0o755 })
}

function isolatedPath(file: string) {
  return file.startsWith(root + path.sep) ? file : path.join(root, 'system', file)
}

function setup(overrides: Partial<EidoCliMcpSetupDependencies> = {}) {
  return createEidoCliMcpSetupService({
    isPackaged: true,
    platform: 'darwin',
    resourcesPath,
    homeDirectory: root,
    env: { HOME: root, PATH: '/usr/bin:/bin' },
    liveGatewayReady: () => true,
    inspectExecutable: file => inspectExecutable(isolatedPath(file)),
    runClient,
    installMacosEidoCommand: install,
    ...overrides,
  })
}

it('recognizes the packaged Windows executable on PATH without offering macOS installation', async () => {
  const file = bundle + '.exe'
  await executable(file)
  const service = setup({ platform: 'win32', env: { PATH: path.dirname(file) } })
  expect(await service.inspect()).toMatchObject({
    platform: 'win32', cliState: 'installed', cliCommandPath: file,
    cliInvokeCommand: 'eido', canInstallCommand: false,
  })
})

describe.skipIf(process.platform === 'win32')('read-only desktop CLI discovery', () => {
  it('requires an executable inside Resources and samples live readiness on each inspection', async () => {
    let ready = false
    const service = setup({ liveGatewayReady: () => ready })
    expect(await service.inspect()).toMatchObject({
      environment: 'packaged-desktop', platform: 'darwin', cliState: 'not-installed',
      cliCommandPath: null, cliInvokeCommand: 'eido', canInstallCommand: false, liveGatewayReady: false,
    })
    await executable(bundle)
    ready = true
    const snapshot = await service.inspect()
    expect(snapshot).toMatchObject({
      cliState: 'not-installed', cliInvokeCommand: bundle, canInstallCommand: true, liveGatewayReady: true,
    })
    expect(parseEidoCliMcpSetupSnapshot(snapshot)).toEqual(snapshot)
    for (const value of [snapshot, snapshot.clients, snapshot.clients.codex, snapshot.clients['claude-code']]) {
      expect(Object.isFrozen(value)).toBe(true)
    }
    await chmod(bundle, 0o644)
    expect((await service.inspect()).canInstallCommand).toBe(false)
    expect(runClient).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
  })

  it.each([MAC_EIDO_COMMAND, '/opt/homebrew/bin/eido', '/usr/bin/eido', '/bin/eido'])(
    'recognizes a current launcher in %s even on a stripped PATH', async file => {
      await executable(bundle)
      await executable(isolatedPath(file), renderMacEidoCommandLauncher(bundle))
      expect(await setup({ env: {} }).inspect()).toMatchObject({
        cliState: 'installed', cliCommandPath: file, cliInvokeCommand: 'eido',
      })
    },
  )

  it('uses an absolute user-local path until that directory is on PATH', async () => {
    await executable(bundle)
    await executable(local, renderMacEidoCommandLauncher(bundle))
    expect(await setup().inspect()).toMatchObject({
      cliState: 'installed', cliCommandPath: local, cliInvokeCommand: local,
    })
    expect(await setup({ env: { PATH: path.dirname(local) } }).inspect()).toMatchObject({
      cliState: 'installed', cliCommandPath: local, cliInvokeCommand: 'eido',
    })
  })

  it('avoids a command shadowed by another executable earlier on PATH', async () => {
    await executable(bundle)
    await executable(local)
    await executable(isolatedPath(MAC_EIDO_COMMAND), renderMacEidoCommandLauncher(bundle))
    await executable(path.join(root, '.local/bin/codex'))
    const service = setup({ env: { PATH: path.dirname(local) } })
    expect(await service.inspect()).toMatchObject({
      cliState: 'installed', cliCommandPath: MAC_EIDO_COMMAND, cliInvokeCommand: MAC_EIDO_COMMAND,
      clients: { codex: { connected: false, detail: expect.stringMatching(/reconnect/i) } },
    })
    runClient.mockResolvedValue({ stdout: `command: ${MAC_EIDO_COMMAND}\nargs: mcp` })
    expect((await service.inspect()).clients.codex).toMatchObject({ connected: true, detail: null })
  })

  it('distinguishes a current symlink from a broken legacy link and a foreign link', async () => {
    await executable(bundle)
    const target = isolatedPath(MAC_EIDO_COMMAND)
    await mkdir(path.dirname(target), { recursive: true })
    await symlink(bundle, target)
    expect(await setup().inspect()).toMatchObject({
      cliState: 'installed', cliCommandPath: MAC_EIDO_COMMAND, cliInvokeCommand: 'eido',
    })
    await rm(target)
    await symlink(old, target)
    expect(await setup().inspect()).toMatchObject({
      cliState: 'needs-update', cliCommandPath: MAC_EIDO_COMMAND, cliInvokeCommand: bundle,
    })
    await rm(target)
    await symlink(path.join(root, 'foreign'), target)
    expect(await setup().inspect()).toMatchObject({
      cliState: 'conflict', cliCommandPath: MAC_EIDO_COMMAND, cliInvokeCommand: bundle, canInstallCommand: false,
    })
  })

  it('detects a moved app and a conflicting file without running either', async () => {
    await executable(bundle)
    const target = isolatedPath(MAC_EIDO_COMMAND)
    await executable(target, renderMacEidoCommandLauncher(old))
    expect(await setup().inspect()).toMatchObject({
      cliState: 'needs-update', cliCommandPath: MAC_EIDO_COMMAND, cliInvokeCommand: bundle,
    })
    await executable(target, renderMacEidoCommandLauncher(bundle) + 'exit 0\n')
    await executable(local, renderMacEidoCommandLauncher(bundle))
    expect(await setup().inspect()).toMatchObject({
      cliState: 'conflict', cliCommandPath: MAC_EIDO_COMMAND, cliInvokeCommand: bundle, canInstallCommand: false,
    })
    expect(runClient).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
  })

  it('reports working dev commands honestly without offering to install', async () => {
    await executable(bundle)
    const service = setup({ isPackaged: false, env: { PATH: path.dirname(local) } })
    expect(await service.inspect()).toMatchObject({
      environment: 'dev-desktop', cliState: 'dev-unavailable', cliInvokeCommand: 'eido',
      cliCommandPath: null, canInstallCommand: false,
    })
    await executable(local)
    expect(await service.inspect()).toMatchObject({
      cliState: 'installed', cliCommandPath: local, cliInvokeCommand: 'eido', canInstallCommand: false,
    })
  })

  it('treats filesystem and gateway failures as unavailable', async () => {
    const service = setup({
      platform: 'freebsd',
      inspectExecutable: async () => { throw new Error('unavailable') },
      liveGatewayReady() { throw new Error('closed') },
    })
    expect(await service.inspect()).toMatchObject({
      platform: 'unknown', liveGatewayReady: false, canInstallCommand: false, cliState: 'not-installed',
    })
  })

  it('checks both registrations with bounded, direct commands and never exposes diagnostics', async () => {
    const claude = path.join(root, '.claude', 'local', 'claude')
    const codex = path.join(brew, 'codex')
    await executable(claude)
    await executable(isolatedPath(codex))
    runClient.mockImplementation(async command => {
      if (command === claude) {
        return { stdout: claudeRegistration.replace('Environment:', 'Environment:\n    TOKEN=private-token') }
      }
      throw new Error('timeout private-token')
    })
    const snapshot = await setup().inspect()
    expect(snapshot.clients['claude-code']).toMatchObject({ installed: true, commandPath: claude, connected: true })
    expect(snapshot.clients.codex).toMatchObject({
      installed: true, commandPath: codex, connected: false, detail: expect.stringMatching(/could not check/i),
    })
    expect(JSON.stringify(snapshot)).not.toContain('private-token')
    expect(runClient).toHaveBeenCalledTimes(2)
    for (const command of [claude, codex]) {
      expect(runClient).toHaveBeenCalledWith(command, ['mcp', 'get', 'eido'], expect.objectContaining({
        shell: false, timeout: 2500, cwd: root,
      }))
    }
  })

  it.each([
    ['claude-code', claudeRegistration],
    ['codex', codexRegistration],
    ['codex', 'command = "eido"\nargs = ["mcp", "--eido-profile-proof-root=/tmp/Proof Root"]'],
    ['codex', 'command: /usr/local/bin/eido args: ["mcp"]'],
    ['claude-code', 'Command: eido\nArgs: mcp --eido-profile-proof-root=/tmp/Proof Root'],
    ['claude-code', 'eido: eido mcp'],
    ['codex', 'command: eido mcp --extra'],
    ['codex', '{"enabled":true,"transport":{"type":"stdio","command":"eido","args":["mcp"]}}'],
  ] as const)('recognizes a working %s registration %#', async (id, stdout) => {
    await executable(bundle)
    await executable(isolatedPath(MAC_EIDO_COMMAND), renderMacEidoCommandLauncher(bundle))
    await executable(path.join(root, '.local/bin', id === 'codex' ? 'codex' : 'claude'))
    runClient.mockResolvedValue({ stdout })
    expect((await setup().inspect()).clients[id]).toMatchObject({ connected: true, detail: null })
  })

  it.each(['darwin', 'linux', 'win32'])('recognizes the current %s bundle path with spaces', async platform => {
    const suffix = platform === 'win32' ? '.exe' : ''
    await executable(bundle + suffix)
    await executable(path.join(root, '.local/bin/codex' + suffix))
    const command = platform === 'win32' ? (bundle + suffix).replaceAll('/', '\\') : bundle
    runClient.mockResolvedValue({ stdout: `command: ${command}\nargs: mcp` })
    expect((await setup({ platform }).inspect()).clients.codex).toMatchObject({ connected: true, detail: null })
  })

  it('recognizes a quoted Claude Code bundle and the current user-local launcher', async () => {
    await executable(bundle)
    await executable(local, renderMacEidoCommandLauncher(bundle))
    await executable(path.join(root, '.local/bin/claude'))
    for (const file of [bundle, local]) {
      runClient.mockResolvedValue({ stdout: claudeRegistration.replace('Command: eido', `Command: "${file}"`) })
      expect((await setup().inspect()).clients['claude-code']).toMatchObject({ connected: true, detail: null })
    }
  })

  it.each([
    ['claude-code', claudeRegistration.replace('✔ Connected', '⊘ Disabled for this project'), /disabled in Claude Code/i],
    ['claude-code', 'disabled: true\nCommand: eido\nArgs: mcp', /disabled in Claude Code/i],
    ['codex', codexRegistration.replace('enabled: true', 'enabled: false'), /disabled in Codex/i],
    ['codex', 'eido (disabled)', /disabled in Codex/i],
    ['codex', 'enabled = false\ncommand = "eido"\nargs = ["mcp"]', /disabled in Codex/i],
    ['codex', 'command: node\nargs: ["mcp"]', /different command.*reconnect/i],
    ['claude-code', 'Command: /usr/local/bin/other-tool\nArgs: mcp', /different command.*reconnect/i],
    ['claude-code', 'Command: python\nArgs: eido mcp', /different command.*reconnect/i],
    ['codex', 'command: eido\nargs: ["info","mcp"]', /eido mcp.*reconnect/i],
    ['codex', 'command: eido\nargs: mcp-other', /eido mcp.*reconnect/i],
    ['claude-code', 'Command: eido', /eido mcp.*reconnect/i],
    ['claude-code', 'Command: /Applications/Old Eido.app/Contents/Resources/bin/eido\nArgs: mcp', /old.*reconnect/i],
    ['codex', 'command: /missing/eido\nargs: mcp', /path.*reconnect/i],
    ['codex', 'command: /usr/local/bin/eido\nargs: mcp', /path.*reconnect/i],
    ['codex', 'transport: http\nurl: private-token', /different server.*reconnect/i],
    ['claude-code', claudeRegistration.replace('✔ Connected', '✘ Failed to connect'), /could not connect/i],
    ['codex', 'eido', /could not confirm/i],
  ] as const)('explains why %s is not connected %#', async (id, stdout, detail) => {
    await executable(bundle)
    await executable(path.join(root, '.local/bin', id === 'codex' ? 'codex' : 'claude'))
    runClient.mockResolvedValue({ stdout })
    const client = (await setup().inspect()).clients[id]
    expect(client).toMatchObject({ connected: false, detail: expect.stringMatching(detail) })
    expect(client.detail).not.toContain('private-token')
  })

  it('reports a timed out inspection without including the CLI output', async () => {
    await executable(path.join(root, '.local/bin/codex'))
    runClient.mockRejectedValue({ killed: true, stderr: 'private-token' })
    const { codex } = (await setup().inspect()).clients
    expect(codex).toMatchObject({ connected: false, detail: expect.stringMatching(/timed out/i) })
    expect(codex.detail).not.toContain('private-token')
  })

  it('resolves version-manager CLIs and distinguishes missing registrations from lookup failures', async () => {
    const bin = path.join(root, '.nvm/versions/node/v24/bin')
    await executable(path.join(bin, 'claude'))
    await executable(path.join(bin, 'agy'))
    await executable(path.join(root, '.volta/bin/codex'))
    runClient.mockRejectedValue({ stderr: 'No MCP server named eido found.' })
    const { clients } = await setup({ env: { PATH: bin } }).inspect()
    for (const client of Object.values(clients)) {
      expect(client).toMatchObject({ installed: true, connected: false, detail: null })
    }
  })
})

describe.skipIf(process.platform === 'win32')('installing eido', () => {
  it('checks the result on disk after an upgrade', async () => {
    await executable(bundle)
    const target = isolatedPath(MAC_EIDO_COMMAND)
    await executable(target, renderMacEidoCommandLauncher(old))
    expect((await setup().installCommand()).ok).toBe(false)
    install.mockImplementationOnce(() => executable(target, renderMacEidoCommandLauncher(bundle)))
    const result = await setup().installCommand()
    expect(install).toHaveBeenLastCalledWith(resourcesPath)
    expect(result).toMatchObject({
      ok: true, message: 'The eido command is installed and ready.', snapshot: { cliState: 'installed' },
    })
    expect(Object.isFrozen(result)).toBe(true)
    expect(parseEidoCliMcpActionResult(result)).toEqual(result)
  })

  it.each([
    { isPackaged: false }, { platform: 'linux' }, { platform: 'win32' }, { resourcesPath: '' },
  ])('never starts the installer when unsupported %#', async change => {
    await executable(bundle)
    expect(await setup(change).installCommand()).toMatchObject({ ok: false, snapshot: { canInstallCommand: false } })
    expect(install).not.toHaveBeenCalled()
  })

  it.each([
    [{ stderr: 'User canceled. (-128)' }, /^Installation cancelled[.]$/],
    [{ code: 73 }, /Another command/],
    [{ stderr: 'execution error: (73)' }, /Another command/],
    [{ code: -128 }, /^Installation cancelled[.]$/],
    [{ message: 'osascript ...\nexit 73\n...', stderr: 'Permission denied' }, /administrator/],
    [new Error('private-token'), /administrator/],
  ] as const)('reports installer failures safely %#', async (error, message) => {
    await executable(bundle)
    install.mockRejectedValueOnce(error)
    const result = await setup().installCommand()
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(message) })
    expect(JSON.stringify(result)).not.toContain('private-token')
  })
})

describe.skipIf(process.platform === 'win32')('registering external clients', () => {
  it.each(['claude-code', 'codex'] as const)('replaces and verifies the %s registration', async id => {
    await executable(bundle)
    const claude = id === 'claude-code'
    const command = path.join(root, '.local/bin', claude ? 'claude' : 'codex')
    await executable(command)
    const scope = claude ? ['--scope', 'user'] : []
    if (claude) await executable(isolatedPath(MAC_EIDO_COMMAND), renderMacEidoCommandLauncher(bundle))
    const stdout = claude ? claudeRegistration : codexRegistration.replace('command: eido', `command: ${bundle}`)
    runClient.mockResolvedValue({ stdout })
      .mockResolvedValueOnce({ stdout: `command: ${old}\nargs: mcp` })
    const result = await setup().connectClient(id)
    expect(result.ok).toBe(true)
    expect(result.snapshot.clients[id].connected).toBe(true)
    expect(runClient.mock.calls.map(([file, args]) => [file, args])).toEqual([
      [command, claude ? ['mcp', 'get', 'eido'] : ['mcp', 'get', 'eido', '--json']],
      [command, ['mcp', 'remove', ...scope, 'eido']],
      [command, ['mcp', 'add', ...scope, 'eido', '--', claude ? 'eido' : bundle, 'mcp']],
      [command, ['mcp', 'get', 'eido']],
    ])
    for (const [, , options] of runClient.mock.calls) {
      expect(options).toMatchObject({ shell: false, windowsHide: true, killSignal: 'SIGKILL' })
      expect(options.timeout).toBeGreaterThan(0)
      expect(options.env.PATH?.split(path.delimiter)).toEqual(expect.arrayContaining([
        '/usr/bin', '/bin', '/usr/local/bin', brew, path.dirname(local), path.join(root, '.claude/local'),
      ]))
    }
  })

  it.each(['claude-code', 'codex'] as const)('restores the exact prior %s command when replacement fails', async id => {
    await executable(bundle)
    const claude = id === 'claude-code'
    await executable(path.join(root, '.local/bin', claude ? 'claude' : 'codex'))
    const prior = path.join(root, 'Old Eido.app/Contents/Resources/bin/eido')
    const scope = claude ? ['--scope', 'local'] : []
    const args = ['mcp', claude ? '--old' : '--eido-profile-proof-root=/tmp/Old Root']
    const stdout = claude
      ? `eido:
  Scope: Local config (private to you in this project)
  Type: stdio
  Command: ${prior}
  Args: mcp --old
  Environment:`
      : JSON.stringify({
        name: 'eido', enabled: true, disabled_reason: null,
        transport: { type: 'stdio', command: prior, args, env: null, env_vars: [], cwd: null },
        enabled_tools: null, disabled_tools: null, startup_timeout_sec: null, tool_timeout_sec: null,
      })
    runClient.mockResolvedValue({ stdout })
      .mockResolvedValueOnce({ stdout })
      .mockResolvedValueOnce({ stdout: 'removed' })
      .mockRejectedValueOnce(new Error('private-token'))
    const result = await setup().connectClient(id)
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/could not reconnect.*previous.*restored/i) })
    expect(JSON.stringify(result)).not.toContain('private-token')
    expect(result.snapshot.clients[id].connected).toBe(false)
    expect(runClient.mock.calls.map(([, args]) => args)).toEqual([
      claude ? ['mcp', 'get', 'eido'] : ['mcp', 'get', 'eido', '--json'],
      ['mcp', 'remove', ...scope, 'eido'],
      ['mcp', 'add', ...scope, 'eido', '--', bundle, 'mcp'],
      ['mcp', 'add', ...scope, 'eido', '--', prior, ...args],
      ['mcp', 'get', 'eido'],
    ])
  })

  it('reports a failed reconnect even when the restored setup is connected', async () => {
    await executable(bundle)
    await executable(path.join(root, '.local/bin/claude'))
    await executable(isolatedPath(MAC_EIDO_COMMAND), renderMacEidoCommandLauncher(bundle))
    const stdout = claudeRegistration.replace('Command: eido', `Command: ${MAC_EIDO_COMMAND}`)
    runClient.mockResolvedValue({ stdout })
      .mockResolvedValueOnce({ stdout })
      .mockResolvedValueOnce({ stdout: 'removed' })
      .mockRejectedValueOnce(new Error('failed to add'))
    const result = await setup().connectClient('claude-code')
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/previous Eido setup was restored/i)
    expect(result.snapshot.clients['claude-code']).toMatchObject({ connected: true, detail: null })
    expect(runClient.mock.calls[3][1]).toEqual(['mcp', 'add', '--scope', 'user', 'eido', '--', MAC_EIDO_COMMAND, 'mcp'])
  })

  it('reports both failures if even the previous registration cannot be restored', async () => {
    await executable(bundle)
    await executable(path.join(root, '.local/bin/codex'))
    runClient.mockResolvedValueOnce({ stdout: 'command = "eido"\nargs = ["mcp", "--old"]' })
      .mockResolvedValueOnce({ stdout: 'removed' })
      .mockRejectedValueOnce(new Error('private-token'))
      .mockRejectedValueOnce(new Error('private-token'))
      .mockRejectedValueOnce(missing)
    const result = await setup().connectClient('codex')
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/could not reconnect.*could not restore/i) })
    expect(result.snapshot.clients.codex.connected).toBe(false)
    expect(JSON.stringify(result)).not.toContain('private-token')
    expect(runClient.mock.calls[3][1]).toEqual(['mcp', 'add', 'eido', '--', 'eido', 'mcp', '--old'])
  })

  it('skips removal and rollback if a fresh connection fails', async () => {
    await executable(bundle)
    await executable(path.join(root, '.local/bin/claude'))
    runClient.mockRejectedValueOnce({ stderr: 'No user-scoped MCP server found with name: eido' })
      .mockRejectedValueOnce(new Error('private-token'))
      .mockRejectedValueOnce(missing)
    const result = await setup().connectClient('claude-code')
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/could not add/i) })
    expect(result.message).not.toContain('restore')
    expect(runClient.mock.calls.map(([, args]) => args)).toEqual([
      ['mcp', 'get', 'eido'],
      ['mcp', 'add', '--scope', 'user', 'eido', '--', bundle, 'mcp'],
      ['mcp', 'get', 'eido'],
    ])
  })

  it.each([
    'eido',
    'Try running eido mcp',
    'Scope: Unknown\nCommand: eido\nArgs: mcp',
    'Type: http\nURL: private-token',
    'Command: eido\nArgs: ["mcp", 42]',
    'Command: eido\nArgs: ["mcp"',
    'Command: eido\nArgs: mcp --eido-profile-proof-root=/tmp/Old Root',
    'Command: eido\nArgs: mcp\nEnvironment:\n  TOKEN=private-token',
    'Command: eido\nArgs: mcp\nEnvironment:\n  NAME=private-token',
    'command: eido\nargs: mcp\nenv: TOKEN=*****',
    'command: eido\nargs: mcp\ncwd: /custom',
    'command: eido\nargs: mcp\nenabled: false',
    '{"command":"eido","args":["mcp"],"env":{"KEY":"private-token"}}',
    '{"command":"eido","args":["mcp"],"enabled_tools":[]}',
  ])('leaves a registration intact if it cannot be restored safely %#', async stdout => {
    await executable(bundle)
    await executable(path.join(root, '.local/bin/claude'))
    runClient.mockResolvedValue({ stdout })
    const result = await setup().connectClient('claude-code')
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/nothing was changed/i) })
    expect(JSON.stringify(result)).not.toContain('private-token')
    expect(runClient.mock.calls.map(([, args]) => args[1])).toEqual(['get', 'get'])
  })

  it('uses the bundle when a different executable occupies the fixed path', async () => {
    await executable(bundle)
    await executable(isolatedPath(MAC_EIDO_COMMAND))
    await executable(isolatedPath('/usr/local/bin/codex'))
    runClient.mockRejectedValueOnce(missing)
      .mockResolvedValue({ stdout: `command: ${bundle}\nargs: mcp` })
    expect((await setup().connectClient('codex')).ok).toBe(true)
    expect(runClient.mock.calls[1][1]).toEqual(['mcp', 'add', 'eido', '--', bundle, 'mcp'])
  })

  it('passes a bundle path containing spaces and quotes as one argument to a real child', async () => {
    await executable(bundle)
    await executable(local, renderMacEidoCommandLauncher(bundle))
    const file = path.join(root, '.local/bin/codex')
    const log = path.join(root, 'arguments')
    await executable(file, `#!${process.execPath}
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n')
console.log(process.argv.includes('--json') ? "No MCP server named 'eido' found." : ${JSON.stringify('command: ' + bundle + '\nargs: mcp')})
`)
    const service = setup({ runClient: undefined })
    const result = await service.connectClient('codex')
    expect(result.ok).toBe(true)
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(calls).toEqual([
      ['mcp', 'get', 'eido', '--json'],
      ['mcp', 'add', 'eido', '--', bundle, 'mcp'],
      ['mcp', 'get', 'eido'],
    ])
  })

  it('does not remove a registration when the ID, CLI or command is unavailable', async () => {
    const service = setup()
    expect((await service.connectClient('cursor' as ConnectableExternalClientId)).ok).toBe(false)
    expect((await service.connectClient('claude-code')).ok).toBe(false)
    expect(runClient).not.toHaveBeenCalled()
    await executable(path.join(root, '.local/bin/codex'))
    expect((await service.connectClient('codex')).ok).toBe(false)
    expect(runClient.mock.calls.map(([, args]) => args)).toEqual([['mcp', 'get', 'eido']])
  })

  it.each(['remove', 'get'])('returns a fresh snapshot without adding when %s fails', async operation => {
    await executable(bundle)
    await executable(path.join(root, '.local/bin/codex'))
    runClient.mockImplementation(async (_, args) => {
      if (args[1] === operation) throw new Error('private-token')
      return { stdout: codexRegistration }
    })
    const result = await setup().connectClient('codex')
    expect(result.ok).toBe(false)
    expect(result.snapshot.clients.codex.installed).toBe(true)
    expect(JSON.stringify(result)).not.toContain('private-token')
    const calls = runClient.mock.calls.map(([, args]) => args[1])
    expect(calls).toEqual(operation === 'remove' ? ['get', 'remove', 'get'] : ['get', 'get'])
  })
})

describe('registering Antigravity', () => {
  const windows = process.platform === 'win32'
  const suffix = windows ? '.exe' : ''
  let agy: string
  let config: string
  let eido: string

  beforeEach(async () => {
    agy = path.join(root, '.local', 'bin', 'agy' + suffix)
    config = path.join(root, '.gemini', 'config', 'mcp_config.json')
    eido = bundle + suffix
    await executable(agy)
    await executable(eido)
    runClient.mockResolvedValue({ stdout: '' })
  })

  const service = (env: NodeJS.ProcessEnv = {}) => setup({ platform: windows ? 'win32' : 'darwin', env })

  async function save(text: string) {
    await mkdir(path.dirname(config), { recursive: true })
    await writeFile(config, text)
  }

  const saveServer = (server: unknown) => save(JSON.stringify({ mcpServers: { eido: server } }))

  function agySavesServers() {
    runClient.mockImplementation(async (_, args) => {
      if (args[1] === 'remove') await save('{"mcpServers":{}}')
      if (args[1] === 'add') {
        const [command, ...rest] = args.slice(args.indexOf('--') + 1)
        await saveServer({ command, args: rest, disabled: false })
      }
      return { stdout: '' }
    })
  }

  const ran = () => runClient.mock.calls.map(([file, args]) => [file, args])

  it.each(['agy/bin', 'Microsoft/WinGet/Links'])('finds the Windows CLI in %s without a PATH entry', async directory => {
    await rm(agy)
    const file = path.join(root, 'AppData', 'Local', directory, 'agy.exe')
    await executable(file)
    const { antigravity } = (await setup({ platform: 'win32', env: {} }).inspect()).clients
    expect(antigravity).toMatchObject({ installed: true, commandPath: file })
  })

  it.each([
    ['no settings file', null],
    ['an empty settings file', ''],
    ['no servers', '{}'],
    ['an empty server list', '{"mcpServers":null}'],
    ['only other servers', '{"mcpServers":{"other":{"serverUrl":"https://example.test"}}}'],
  ])('offers to connect with %s', async (_, text) => {
    if (text !== null) await save(text)
    const snapshot = await service().inspect()
    expect(snapshot.clients.antigravity).toEqual({
      id: 'antigravity', installed: true, connected: false, commandPath: agy, detail: null,
    })
    expect(parseEidoCliMcpSetupSnapshot(snapshot)).toEqual(snapshot)
    expect(runClient).not.toHaveBeenCalled()
  })

  it.each(['stdio', 'STDIO', ''])('recognizes the saved server with the type "%s"', async type => {
    await saveServer({ command: eido, args: ['mcp'], type })
    expect((await service().inspect()).clients.antigravity).toMatchObject({ connected: true, detail: null })
  })

  it('recognizes the saved server, also after a byte order mark', async () => {
    const text = JSON.stringify({ mcpServers: { eido: { command: eido, args: ['mcp'], disabled: false } } })
    for (const saved of [text, '\uFEFF' + text]) {
      await save(saved)
      expect((await service().inspect()).clients.antigravity).toMatchObject({ connected: true, detail: null })
    }
  })

  it.each([
    [{ command: 'eido', args: ['mcp'], disabled: true }, /disabled in Antigravity/i],
    [{ command: 'node', args: ['mcp'] }, /different command.*reconnect/i],
    [{ command: '/missing/eido', args: ['mcp'] }, /path.*reconnect/i],
    [{ command: '/missing/eido', args: ['mcp'], env: { KEY: 'private-token' } }, /custom settings.*can't safely replace/i],
    [{ command: 'eido' }, /eido mcp.*reconnect/i],
    [{ command: 'eido', args: ['mcp'], Disabled: true }, /disabled in Antigravity/i],
    [{ command: 'eido', args: ['mcp'], serverUrl: 'https://private-token.test' }, /custom settings/i],
    [{ command: 'eido', args: ['mcp'], url: 'https://private-token.test' }, /custom settings/i],
    [{ command: 'eido', args: ['mcp'], type: 'http' }, /custom settings/i],
    [{ command: 'eido', args: 'mcp' }, /invalid settings/i],
    [{ command: 'eido', args: ['mcp', 1] }, /invalid settings/i],
    [{ command: 'eido', args: ['mcp'], disabled: 'false' }, /invalid settings/i],
    [{ command: ['eido'], args: ['mcp'] }, /invalid settings/i],
    [{ command: 'eido', args: ['mcp'], env: 'private-token' }, /invalid settings/i],
    [{ command: 'eido', args: ['mcp'], disabledTools: 'private-token' }, /invalid settings/i],
    ['private-token', /invalid settings/i],
    [null, /invalid settings/i],
  ])('explains why Antigravity is not connected %#', async (server, detail) => {
    await saveServer(server)
    const { antigravity } = (await service().inspect()).clients
    expect(antigravity).toMatchObject({ connected: false, detail: expect.stringMatching(detail) })
    expect(antigravity.detail).not.toContain('private-token')
  })

  it('adds the server and reads the saved settings back', async () => {
    agySavesServers()
    const result = await service().connectClient('antigravity')
    expect(result).toMatchObject({ ok: true, message: 'Eido is connected to Antigravity.' })
    expect(result.snapshot.clients.antigravity.connected).toBe(true)
    expect(ran()).toEqual([[agy, ['mcp', 'add', 'eido', '--', eido, 'mcp']]])
  })

  it('does not claim a connection that Antigravity did not save', async () => {
    const result = await service().connectClient('antigravity')
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/could not verify/i) })
  })

  it('registers the full path, because the Antigravity app may not share the PATH of the terminal', async () => {
    agySavesServers()
    const setupWithPath = service({ PATH: path.dirname(eido) })
    expect((await setupWithPath.inspect()).cliInvokeCommand).toBe('eido')
    expect((await setupWithPath.connectClient('antigravity')).ok).toBe(true)
    expect(ran()).toEqual([[agy, ['mcp', 'add', 'eido', '--', eido, 'mcp']]])
  })

  it('replaces an old path in one step, so a failure cannot lose it', async () => {
    const prior = path.join(root, 'Old Eido', 'eido' + suffix)
    await saveServer({ command: prior, args: ['mcp', '--old root'], disabled: false })
    agySavesServers()
    const save = runClient.getMockImplementation()!
    runClient.mockImplementation(async (file, args, options) => {
      if (args[1] === 'add') throw new Error('private-token')
      return save(file, args, options)
    })
    const failed = await service().connectClient('antigravity')
    expect(failed).toMatchObject({ ok: false, message: expect.stringMatching(/could not add Eido/i) })
    expect(JSON.stringify(failed)).not.toContain('private-token')
    expect(ran()).toEqual([[agy, ['mcp', 'add', 'eido', '--', eido, 'mcp']]])
    expect(JSON.parse(await readFile(config, 'utf8')).mcpServers.eido)
      .toEqual({ command: prior, args: ['mcp', '--old root'], disabled: false })
    agySavesServers()
    expect((await service().connectClient('antigravity')).ok).toBe(true)
    expect(JSON.parse(await readFile(config, 'utf8')).mcpServers.eido.command).toBe(eido)
  })

  it.each([
    '{ not json',
    '[]',
    '{"mcpServers":[]}',
    '{"mcpServers":{"eido":null}}',
    '{"mcpServers":{"eido":{"command":"eido","args":["mcp"],"enabledTools":[]}}}',
    '{\n  // note\n  "mcpServers": {}\n}',
    '{"mcpServers":{"eido":{"command":"eido","args":["mcp"],"env":{"KEY":"private-token"}}}}',
    '{"mcpServers":{"eido":{"command":"eido","args":["mcp"],"disabledTools":["idea.list"]}}}',
    '{"mcpServers":{"eido":{"command":"eido","args":["mcp"],"disabled":true}}}',
    '{"mcpServers":{"eido":{"serverUrl":"https://private-token.test"}}}',
  ])('leaves settings intact that it cannot read or restore %#', async text => {
    await save(text)
    const result = await service().connectClient('antigravity')
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/nothing was changed/i) })
    expect(JSON.stringify(result)).not.toContain('private-token')
    expect(runClient).not.toHaveBeenCalled()
    expect(await readFile(config, 'utf8')).toBe(text)
  })

  it('says that the settings file needs a correction', async () => {
    await save('{"mcpServers":{}, // note\n}')
    const { message, snapshot } = await service().connectClient('antigravity')
    expect(message).toMatch(/comments or invalid settings.*nothing was changed.*correct the file/i)
    expect(snapshot.clients.antigravity.detail).toMatch(/comments or invalid settings.*correct the file/i)
  })

  it('replaces an entry whose optional settings are empty', async () => {
    await saveServer({ command: '/missing/eido', args: ['mcp'], type: 'stdio', env: {}, disabledTools: [], cwd: null })
    agySavesServers()
    expect((await service().connectClient('antigravity')).ok).toBe(true)
  })

  it('changes nothing when it cannot open the settings file', async () => {
    await mkdir(config, { recursive: true })
    expect((await service().inspect()).clients.antigravity.detail).toMatch(/could not check/i)
    expect(await service().connectClient('antigravity')).toMatchObject({
      ok: false, message: expect.stringMatching(/could not check.*nothing was changed/i),
    })
    expect(runClient).not.toHaveBeenCalled()
  })
})

describe.skipIf(process.platform === 'win32')('MCP over real child stdio', () => {
  async function server(file: string, route: string) {
    await executable(file, `#!${process.execPath}
const fs = require('node:fs')
const readline = require('node:readline')
const log = value => fs.appendFileSync(${JSON.stringify(path.join(root, 'probe'))}, JSON.stringify(value) + '\\n')
const route = ${JSON.stringify(route)}
log(process.argv.slice(2))
const input = readline.createInterface({ input: process.stdin })
input.on('close', () => log('closed'))
input.on('line', line => {
  const message = JSON.parse(line)
  log(message)
  const { id, method } = message
  if (id === undefined) return
  const reply = result => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  if (method === 'initialize') {
    reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'eido-profile', version: '1' } })
  } else if (method === 'tools/list') {
    const names = route === 'missing' ? [] : ['profile.status', 'idea.list']
    reply({ tools: names.map(name => ({ name, inputSchema: { type: 'object' } })) })
  } else if (method === 'tools/call') {
    if (route === 'timeout') return
    if (route === 'exit') process.exit(1)
    const gateway = route === 'denied' ? { ok: false, error: { message: 'private-token' } }
      : { version: 1, requestId: 'synthetic', ok: true, result: { state: 'ready', owner: { route } } }
    reply({ content: [{ type: 'text', text: JSON.stringify(gateway) }],
      structuredContent: gateway, isError: !gateway.ok })
  }
})
`)
  }

  async function transcript() {
    return (await readFile(path.join(root, 'probe'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  }

  it.each(['active-owner', 'exclusive-headless-owner', 'none'])(
    'probes the bundle and reads the %s gateway envelope', async route => {
      await server(bundle, route)
      await executable(local)
      const proofRoot = route === 'active-owner' ? root : undefined
      const result = await setup({ proofRoot }).testConnection()
      expect(result).toMatchObject({ ok: true, toolCount: 2, route: route === 'none' ? 'unknown' : route })
      expect(result.latencyMs).toBeGreaterThanOrEqual(0)
      expect(Object.isFrozen(result)).toBe(true)
      expect(parseEidoCliMcpTestResult(result)).toEqual(result)
      const [args, initialize, initialized, list, call, closed] = await transcript()
      expect(args).toEqual(proofRoot ? ['mcp', `--eido-profile-proof-root=${root}`] : ['mcp'])
      expect(initialize).toMatchObject({ jsonrpc: '2.0', method: 'initialize' })
      expect(initialized.method).toBe('notifications/initialized')
      expect(initialized.id).toBeUndefined()
      expect(list.method).toBe('tools/list')
      expect(call).toMatchObject({ method: 'tools/call', params: { name: 'profile.status', arguments: {} } })
      expect(closed).toBe('closed')
    },
  )

  it('uses the installed executable in development, or gives an actionable failure if missing', async () => {
    const service = setup({ isPackaged: false })
    expect(await service.testConnection()).toMatchObject({
      ok: false, route: 'unknown', toolCount: 0, message: expect.stringMatching(/install/i),
    })
    await server(local, 'active-owner')
    expect(await service.testConnection()).toMatchObject({ ok: true, route: 'active-owner' })
  })

  it.each(['missing', 'denied', 'exit', 'timeout'])('contains %s failures and closes the child', async route => {
    await server(bundle, route)
    const result = await setup({ probeTimeoutMs: route === 'timeout' ? 2_500 : undefined }).testConnection()
    expect(result).toMatchObject({ ok: false, toolCount: 0, route: 'unknown' })
    expect(Object.isFrozen(result)).toBe(true)
    expect(result.message).not.toContain('private-token')
    if (route === 'timeout') expect(result.message).toContain('timed out')
    if (route !== 'exit') expect((await transcript()).at(-1)).toBe('closed')
  })
})
