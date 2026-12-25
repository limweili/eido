import { spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createInstallerConfig, INSTALLER_TARGETS } from '../../release/packaged/installer-config.mjs'
import { profileLiveGatewayHelperBuildPlan, resolveProfileLiveGatewayWindowsMsvcEnvironment } from './profile-live-gateway-helper.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export const UNSIGNED_IDENTITY = Object.freeze({
  packageName: 'eido-unofficial',
  appId: 'dev.eido.unofficial',
  productName: 'Eido Unofficial',
})
export const UNSIGNED_NOTICE = 'This build is unsigned and is not the official Eido. Windows and macOS will warn about it.'

export function createUnsignedManifest(source, version) {
  if (!VERSION.test(version)) throw new Error('Give a version such as 1.0.0')
  return {
    name: UNSIGNED_IDENTITY.packageName,
    description: `${UNSIGNED_IDENTITY.productName} (unsigned build)`,
    version,
    main: source.main,
    license: source.license,
    dependencies: {},
  }
}

export function createUnsignedInstallerConfig({ version, output }) {
  return createInstallerConfig({
    version,
    appId: UNSIGNED_IDENTITY.appId,
    productName: UNSIGNED_IDENTITY.productName,
    artifactName: 'Eido-Unofficial-${version}-${arch}-unsigned.${ext}',
    uninstallDisplayName: `${UNSIGNED_IDENTITY.productName} ${version} (unsigned)`,
    output,
  })
}

export function requireInstallerTarget(platform = process.platform, arch = process.arch) {
  if (INSTALLER_TARGETS[platform]?.arch !== arch) {
    throw new Error('Eido installers can be built on Windows x64 and on macOS with Apple silicon')
  }
}

export function requireCompiler({ platform = process.platform, environment = process.env, run = spawnSync } = {}) {
  if (platform === 'win32') {
    try {
      const { toolchain } = profileLiveGatewayHelperBuildPlan({ platform, environment, outputPath: 'helper.exe' })
      resolveProfileLiveGatewayWindowsMsvcEnvironment(toolchain, run, environment)
    } catch (error) {
      throw new Error(`No C compiler was found. Install Visual Studio Build Tools with "Desktop development with C++", then run this again. (${error.message})`)
    }
  } else if (run('xcrun', ['--find', 'clang']).status !== 0) {
    throw new Error('No C compiler was found. Run "xcode-select --install", then run this again.')
  }
}

export async function stageUnsignedInput({ version, input }) {
  const source = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'))
  await rm(input, { recursive: true, force: true })
  await mkdir(input, { recursive: true })
  for (const folder of ['dist', 'dist-electron']) {
    await cp(path.join(ROOT, folder), path.join(input, folder), { recursive: true })
  }
  await writeFile(path.join(input, 'package.json'), `${JSON.stringify(createUnsignedManifest(source, version), null, 2)}\n`)
}

function runNpm(...args) {
  const npm = process.env.npm_execpath
  if (!npm) throw new Error('Start this with npm run installer')
  const { status } = spawnSync(process.execPath, [npm, 'run', ...args], { cwd: ROOT, stdio: 'inherit' })
  if (status !== 0) throw new Error(`npm run ${args[0]} failed`)
}

async function main() {
  requireInstallerTarget()
  const { version: packageVersion } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'))
  const version = process.argv[2] ?? packageVersion
  if (!VERSION.test(version)) throw new Error('Give a version such as 1.0.0')
  requireCompiler()
  process.env.VITE_EIDO_RELEASE_VERSION = version
  runNpm('build', '--', '--mode', 'desktop-proof')
  runNpm('build:electron:strict')
  const input = path.join(ROOT, '.local', 'installer', 'input')
  const output = path.join(ROOT, '.local', 'installer', 'output')
  await stageUnsignedInput({ version, input })
  const { build } = await import('electron-builder')
  const files = await build({ projectDir: input, config: createUnsignedInstallerConfig({ version, output }), publish: 'never' })
  console.log(`${files.join('\n')}\n${UNSIGNED_NOTICE}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
