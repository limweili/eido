import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import test from 'node:test'

import {
  PACKAGING_NODE_RANGE,
  detectRuntimeToolchain,
  inspectDeclaredToolchain,
  inspectLockedNodeEngines,
  inspectPackagingToolchain,
  inspectRepositoryToolchain,
  inspectRuntimeToolchain,
  inspectRuntimeWarnings,
  isBrokenNode26SqliteBackupVersion,
  runToolchainPolicy,
} from './toolchain-policy.mjs'

const currentManifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
const currentDeclaration = inspectDeclaredToolchain(currentManifest)
assert.deepEqual(currentDeclaration.issues, [])
const currentToolchain = currentDeclaration.toolchain
const node22 = '22.18.0'
const node24 = '24.7.0'
const node26 = '26.9.0'
const npm10 = '10.9.0'
const npm11 = '11.0.0'

function supportedEngines(nodeRange = currentToolchain.nodeEngine, npmRange = currentToolchain.npmEngine) {
  return {
    engines: { node: nodeRange, npm: npmRange },
    devEngines: {
      runtime: { name: 'node', version: nodeRange, onFail: 'warn' },
      packageManager: { name: 'npm', version: npmRange, onFail: 'warn' },
    },
  }
}

test('Node 22.18+, 24+, and 26+ work with npm 10+ without Volta or preinstall blocking', () => {
  assert.equal(currentManifest.volta, undefined)
  assert.equal(currentManifest.packageManager, undefined)
  assert.equal(currentManifest.scripts.preinstall, undefined)
  for (const nodeVersion of [node22, '22.23.1', node24, '24.21.0', '26.5.0', node26, '26.13.1']) {
    for (const npmVersion of [npm10, npm11, '11.17.0', '12.0.0']) {
      assert.deepEqual(inspectRuntimeToolchain({ nodeVersion, npmVersion }, currentToolchain), [])
    }
  }
})

test('unsupported runtime versions produce fixes for both tools', () => {
  for (const nodeVersion of ['20.19.0', '22.12.0', '22.17.1']) {
    assert.deepEqual(inspectRuntimeToolchain(
      { nodeVersion, npmVersion: '9.8.1' }, currentToolchain,
    ), [
      `Node.js ${nodeVersion} does not satisfy Eido's supported range ${currentToolchain.nodeEngine}. Switch Node.js versions and rerun the command.`,
      `npm 9.8.1 does not satisfy Eido's supported range ${currentToolchain.npmEngine}. Switch npm versions and rerun the command.`,
    ])
  }
})

test('Node 26.0 through 26.8 emits a clear SQLite backup warning locally and fails closed for packaging', async () => {
  assert.equal(isBrokenNode26SqliteBackupVersion('26.5.0'), true)
  assert.equal(isBrokenNode26SqliteBackupVersion('26.8.9'), true)
  assert.equal(isBrokenNode26SqliteBackupVersion('26.9.0'), false)
  assert.equal(isBrokenNode26SqliteBackupVersion('24.12.0'), false)

  const warnings = inspectRuntimeWarnings({ nodeVersion: '26.5.0' })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /node:sqlite backup\(\) hang fixed in Node\.js 26\.9\.0/)
  assert.deepEqual(inspectRuntimeWarnings({ nodeVersion: node24 }), [])
  assert.deepEqual(inspectRuntimeWarnings({ nodeVersion: node26 }), [])

  const emitted = []
  assert.deepEqual(await runToolchainPolicy({
    args: ['--runtime'],
    runtime: { nodeVersion: '26.5.0', npmVersion: npm11 },
    warn: (message) => emitted.push(message),
  }), [])
  assert.equal(emitted.length, 1)
  assert.match(emitted[0], /26\.9\.0/)

  const packaging265 = inspectPackagingToolchain({ nodeVersion: '26.5.0', npmVersion: npm11 }, currentToolchain)
  assert.equal(packaging265.length, 1)
  assert.match(packaging265[0], /cannot package or certify Eido.*backup\(\) hang fixed in Node\.js 26\.9\.0/)

  const packaging22 = inspectPackagingToolchain({ nodeVersion: node22, npmVersion: npm10 }, currentToolchain)
  assert.equal(packaging22.length, 1)
  assert.match(packaging22[0], /does not satisfy Eido's packaging requirement/)

  const packaging246 = inspectPackagingToolchain({ nodeVersion: '24.6.0', npmVersion: npm11 }, currentToolchain)
  assert.equal(packaging246.length, 1)
  assert.match(packaging246[0], /packaging requirement/)

  assert.deepEqual(inspectPackagingToolchain({ nodeVersion: node24, npmVersion: npm11 }, currentToolchain), [])
  assert.deepEqual(inspectPackagingToolchain({ nodeVersion: node26, npmVersion: npm11 }, currentToolchain), [])
})

test('the full check stops at once on a Node version that hangs the backup tests', async () => {
  assert.match(currentManifest.scripts.check, /^npm run ci:toolchain -- --backup-tests && /)
  for (const nodeVersion of ['26.0.0', '26.5.0', '26.8.9']) {
    const issues = await runToolchainPolicy({
      args: ['--runtime', '--backup-tests'], runtime: { nodeVersion, npmVersion: npm11 },
    })
    assert.equal(issues.length, 1)
    assert.match(issues[0], /not a fault in your change.*26\.9\+ or 24\.7\+/)
  }
  for (const nodeVersion of [node22, node24, node26]) {
    assert.deepEqual(await runToolchainPolicy({
      args: ['--runtime', '--backup-tests'], runtime: { nodeVersion, npmVersion: npm11 },
    }), [])
  }
})

test('an npm entrypoint reaches Eido remediation for an incompatible Node version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eido-toolchain-entrypoint-'))
  try {
    const script = 'scripts/ci/toolchain-policy.mjs'
    await mkdir(join(root, 'scripts', 'ci'), { recursive: true })
    await copyFile(new URL('./toolchain-policy.mjs', import.meta.url), join(root, script))
    await writeFile(join(root, 'package.json'), JSON.stringify({
      ...supportedEngines('>=99 <100'),
      scripts: { 'ci:runtime': `node ${script} --runtime` },
    }))

    const windows = process.platform === 'win32'
    const result = spawnSync(windows ? 'npm.cmd' : 'npm', ['run', 'ci:runtime', '--silent'], {
      cwd: root,
      encoding: 'utf8',
      shell: windows,
      env: {
        ...process.env,
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`,
      },
    })
    assert.ifError(result.error)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Node\.js .* does not satisfy Eido's supported range >=99 <100/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function makeToolchainFixture({ ciNode = '26.15.1', nodeEngine, npmEngine } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'eido-toolchain-'))
  const declaration = supportedEngines(nodeEngine, npmEngine)
  await mkdir(join(root, '.github', 'workflows'), { recursive: true })
  await writeFile(join(root, '.github', 'node-version'), `${ciNode}\n`)
  await writeFile(join(root, 'package.json'), JSON.stringify({
    ...declaration,
    scripts: {
      'ci:runtime': 'node scripts/ci/toolchain-policy.mjs --runtime',
      'ci:packaging': 'node scripts/ci/toolchain-policy.mjs --runtime --packaging',
      'ci:toolchain': 'node scripts/ci/toolchain-policy.mjs --runtime --repository',
      'ci:required': 'npm run ci:toolchain && node scripts/ci/required.mjs',
      dev: 'vite',
      typecheck: 'tsc --noEmit',
      'desktop:package:dir': 'npm run ci:packaging --silent && electron-builder --dir',
      'desktop:smoke': 'npm run ci:packaging --silent && node scripts/electron/packaged-smoke.mjs',
    },
  }))
  await writeFile(join(root, 'package-lock.json'), JSON.stringify({
    packages: { '': { engines: declaration.engines } },
  }))
  await writeFile(join(root, '.github', 'workflows', 'ci.yml'), `name: CI
jobs:
  required:
    steps:
      - uses: actions/setup-node@immutable
        with:
          node-version-file: .github/node-version
      - run: npm run ci:required
`)
  return root
}

test('malformed and prerelease versions fail closed', () => {
  assert.deepEqual(inspectRuntimeToolchain(
    { nodeVersion: '26.0.0-rc.1', npmVersion: undefined }, currentToolchain,
  ), [
    `Unable to determine a stable Node.js version. Install a version that satisfies ${currentToolchain.nodeEngine}.`,
    `Unable to determine a stable npm version. Install a version that satisfies ${currentToolchain.npmEngine}.`,
  ])
})

test('a non-npm lifecycle cannot be mistaken for the supported package manager', () => {
  const detected = detectRuntimeToolchain({
    env: { npm_config_user_agent: `yarn/4.9.2 npm/? node/v${node24} win32 x64` },
    nodeVersion: node24,
  })
  assert.deepEqual(detected, { nodeVersion: node24, npmVersion: undefined })
  assert.deepEqual(inspectRuntimeToolchain(detected, currentToolchain), [
    `Unable to determine a stable npm version. Install a version that satisfies ${currentToolchain.npmEngine}.`,
  ])
})

test('direct Windows policy checks execute the npm command shim through the shell', () => {
  const calls = []
  const detected = detectRuntimeToolchain({
    env: {},
    nodeVersion: node24,
    platform: 'win32',
    spawn(command, options) {
      calls.push({ command, options })
      return { status: 0, stdout: `${npm11}\n` }
    },
  })
  assert.deepEqual(detected, { nodeVersion: node24, npmVersion: npm11 })
  assert.deepEqual(calls, [{
    command: 'npm.cmd --version',
    options: { encoding: 'utf8', shell: true },
  }])
})

test('CI selects a packaging-safe version independently of the contributor runtime', async () => {
  const root = await makeToolchainFixture()
  try {
    assert.deepEqual(await runToolchainPolicy({
      args: ['--runtime', '--repository'], root,
      runtime: { nodeVersion: node22, npmVersion: npm10 },
    }), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('an unsupported or inexact CI Node version fails the repository check', async () => {
  const packaging = `must satisfy Eido's packaging requirement ${PACKAGING_NODE_RANGE}.`
  const inexact = 'declare one exact Node.js version for CI, such as 26.15.1.'
  for (const [ciNode, problem] of [
    ['20.19.0', 'Node.js 20.19.0 must satisfy engines.node in package.json.'],
    ['25.9.0', `Node.js 25.9.0 ${packaging}`],
    ['26.8.2', `Node.js 26.8.2 ${packaging}`],
    ['26', inexact],
    ['26.x', inexact],
    ['lts/*', inexact],
    ['v26.15.1', inexact],
    ['26.15.1-rc.1', inexact],
    ['26.15.01', inexact],
  ]) {
    const root = await makeToolchainFixture({ ciNode })
    try {
      assert.deepEqual(await inspectRepositoryToolchain(root), [`.github/node-version: ${problem}`])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('the lockfile and CI version file stay coherent with toolchain policy', async () => {
  const root = await makeToolchainFixture()
  try {
    const lockPath = join(root, 'package-lock.json')
    const lock = JSON.parse(await readFile(lockPath, 'utf8'))
    lock.packages[''].engines.npm = '>=11 <12'
    await writeFile(lockPath, JSON.stringify(lock))

    const workflowPath = join(root, '.github', 'workflows', 'ci.yml')
    const workflow = await readFile(workflowPath, 'utf8')
    await writeFile(workflowPath, workflow.replace('node-version-file: .github/node-version', 'node-version: 24.13.0'))

    assert.deepEqual(await inspectRepositoryToolchain(root), [
      'package-lock.json: root engines must match package.json.',
      '.github/workflows/ci.yml: every setup-node step must use node-version-file: .github/node-version.',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the package declaration rejects malformed ranges and cross-field drift', () => {
  const manifest = supportedEngines('>=24 ||', '>=10')
  manifest.devEngines.packageManager.version = '>=11'
  const declaration = inspectDeclaredToolchain(manifest)
  assert.deepEqual(declaration.issues, [
    'package.json: engines.node must declare a valid Node version range.',
    'package.json: devEngines.packageManager must mirror engines.npm with onFail set to warn so the Eido runtime guard can provide remediation.',
  ])
  assert.equal(declaration.toolchain, undefined)
})

test('canonical CI and packaging scripts cannot bypass toolchain policy while local dev scripts stay unblocked', async () => {
  const root = await makeToolchainFixture()
  try {
    const path = join(root, 'package.json')
    const manifest = JSON.parse(await readFile(path, 'utf8'))
    manifest.scripts.preinstall = 'node scripts/ci/toolchain-policy.mjs --runtime'
    manifest.scripts['ci:required'] = 'node scripts/ci/required.mjs'
    manifest.scripts['build:electron:strict'] = 'node scripts/electron/profile-live-gateway-helper.mjs --optional'
    manifest.scripts['desktop:package:dir'] = 'electron-builder --dir'
    manifest.scripts['desktop:smoke'] = 'npm run ci:packaging --silent && npm run build:electron'
    manifest.scripts.lint = 'eslint .'
    await writeFile(path, JSON.stringify(manifest))
    assert.deepEqual(await inspectRepositoryToolchain(root), [
      'package.json: preinstall must not block npm install with toolchain-policy.mjs.',
      'package.json: ci:required must enforce ci:toolchain before the canonical required runner.',
      'package.json: packaging script "desktop:package:dir" must begin with npm run ci:packaging --silent.',
      'package.json: packaging script "desktop:smoke" must use npm run build:electron:strict so the native C helper build stays fail-closed.',
      'package.json: build:electron:strict must not pass --optional to the native helper build.',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workflows use the npm bundled with the CI version of Node', async () => {
  const root = await makeToolchainFixture()
  try {
    const path = join(root, '.github', 'workflows', 'ci.yml')
    const source = await readFile(path, 'utf8')
    await writeFile(path, source.replace(
      '      - run: npm run ci:required',
      '      - run: npm install --global npm@11.6.2\n      - run: npm run build:electron\n      - run: npm run ci:required',
    ))
    assert.deepEqual(await inspectRepositoryToolchain(root), [
      '.github/workflows/ci.yml: use npm bundled with the CI version of Node.js.',
      '.github/workflows/ci.yml: workflows must use npm run build:electron:strict so the native C helper build stays fail-closed.',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('supported Node versions satisfy every locked dependency engine', async () => {
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
  assert.deepEqual(inspectLockedNodeEngines(lock, node22), [])
  assert.deepEqual(inspectLockedNodeEngines(lock, node24), [])
  assert.deepEqual(inspectLockedNodeEngines(lock, node26), [])
  assert.ok(inspectLockedNodeEngines(lock, '20.19.0').includes(
    `<root> requires Node ${currentToolchain.nodeEngine}, which rejects 20.19.0.`,
  ))
})

test('the policy entrypoint fails closed for a mismatched runtime, packaging guard, and unknown modes', async () => {
  assert.deepEqual(await runToolchainPolicy({
    args: ['--runtime'], runtime: { nodeVersion: node22, npmVersion: npm10 },
  }), [])
  assert.deepEqual(await runToolchainPolicy({
    args: ['--runtime', '--packaging'], runtime: { nodeVersion: node24, npmVersion: npm11 },
  }), [])
  const packagingFailure = await runToolchainPolicy({
    args: ['--runtime', '--packaging'], runtime: { nodeVersion: '26.5.0', npmVersion: npm11 },
  })
  assert.equal(packagingFailure.length, 1)
  assert.match(packagingFailure[0], /backup\(\) hang fixed in Node\.js 26\.9\.0/)
  const failures = await runToolchainPolicy({
    args: ['--runtime'], runtime: { nodeVersion: '20.0.0', npmVersion: '9.0.0' },
  })
  assert.match(failures[0], /^Node\.js 20\.0\.0 does not satisfy/)
  assert.match(failures[1], /^npm 9\.0\.0 does not satisfy/)
  assert.deepEqual(await runToolchainPolicy({ args: ['--unknown'] }), [
    'Unknown toolchain policy mode: --unknown.',
  ])
})
