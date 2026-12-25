import { spawnSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RUNTIME_POLICY_COMMAND = 'node scripts/ci/toolchain-policy.mjs --runtime'
const PACKAGING_POLICY_COMMAND = `${RUNTIME_POLICY_COMMAND} --packaging`
const REPOSITORY_POLICY_COMMAND = `${RUNTIME_POLICY_COMMAND} --repository`
const REQUIRED_POLICY_COMMAND = 'npm run ci:toolchain && node scripts/ci/required.mjs'
const PACKAGING_GUARD_PREFIX = 'npm run ci:packaging --silent && '
const PACKAGING_SCRIPTS = new Set([
  'desktop:package:dir',
  'desktop:smoke',
  'installer',
])
export const PACKAGING_NODE_RANGE = '>=24.7 <25 || >=26.9'
const CI_NODE_VERSION_FILE = '.github/node-version'

function parseVersion(value) {
  const match = String(value ?? '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/)
  return match ? match.slice(1).map(Number) : undefined
}

function compareVersions(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

function parseRangeVersion(value) {
  const parts = value.replace(/^v/, '').split('.')
  if (parts.length > 3 || parts.some((part) => !/^(?:\d+|[xX*])$/.test(part))) return undefined
  const wildcard = parts.findIndex((part) => /^[xX*]$/.test(part))
  const precision = wildcard === -1 ? parts.length : wildcard
  const numbers = parts.slice(0, precision).map(Number)
  while (numbers.length < 3) numbers.push(0)
  return { numbers, precision }
}

function parseRange(range) {
  if (typeof range !== 'string') return undefined
  const alternatives = range.split('||').map((alternative) => alternative.trim()
    .replace(/(>=|<=|>|<|=|\^)\s+/g, '$1').split(/\s+/).map((constraint) => {
      const comparator = constraint.match(/^(>=|<=|>|<|=|\^)?(.+)$/)
      if (!comparator) return undefined
      const bound = parseRangeVersion(comparator[2])
      return bound && { operator: comparator[1] ?? '', ...bound }
    }))
  return alternatives.every((constraints) => constraints.every(Boolean)) ? alternatives : undefined
}

function satisfiesConstraint(version, { operator, numbers, precision }) {
  const comparison = compareVersions(version, numbers)

  if (operator === '^') {
    const upper = [...numbers]
    if (upper[0] > 0) {
      upper[0] += 1
      upper[1] = 0
      upper[2] = 0
    } else if (upper[1] > 0) {
      upper[1] += 1
      upper[2] = 0
    } else {
      upper[2] += 1
    }
    return comparison >= 0 && compareVersions(version, upper) < 0
  }

  if (operator === '>=') return comparison >= 0
  if (operator === '>') return comparison > 0
  if (operator === '<=') return comparison <= 0
  if (operator === '<') return comparison < 0
  if (operator === '=') return comparison === 0

  if (precision === 0) return true
  if (precision === 3) return comparison === 0
  const upper = [...numbers]
  upper[precision - 1] += 1
  for (let index = precision; index < upper.length; index += 1) upper[index] = 0
  return comparison >= 0 && compareVersions(version, upper) < 0
}

function satisfiesRange(version, range) {
  return parseRange(range)?.some((constraints) => constraints.every((constraint) =>
    satisfiesConstraint(version, constraint),
  )) ?? false
}

export function inspectDeclaredToolchain(manifest) {
  const issues = []
  const runtime = manifest?.devEngines?.runtime
  const packageManager = manifest?.devEngines?.packageManager
  const nodeEngine = manifest?.engines?.node
  const npmEngine = manifest?.engines?.npm

  if (!parseRange(nodeEngine)) {
    issues.push('package.json: engines.node must declare a valid Node version range.')
  }
  if (!parseRange(npmEngine)) {
    issues.push('package.json: engines.npm must declare a valid npm version range.')
  }
  if (
    runtime?.name !== 'node'
    || runtime?.version !== nodeEngine
    || runtime?.onFail !== 'warn'
  ) {
    issues.push('package.json: devEngines.runtime must mirror engines.node with onFail set to warn so the Eido runtime guard can provide remediation.')
  }
  if (
    packageManager?.name !== 'npm'
    || packageManager?.version !== npmEngine
    || packageManager?.onFail !== 'warn'
  ) {
    issues.push('package.json: devEngines.packageManager must mirror engines.npm with onFail set to warn so the Eido runtime guard can provide remediation.')
  }
  return {
    issues,
    toolchain: issues.length === 0 ? Object.freeze({ nodeEngine, npmEngine }) : undefined,
  }
}

export function inspectLockedNodeEngines(lock, nodeVersion) {
  const version = parseVersion(nodeVersion)
  if (!version) return [`Unable to inspect lockfile engines with invalid Node version ${nodeVersion}.`]

  const issues = []
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    const range = entry.engines?.node
    if (range && !satisfiesRange(version, range)) {
      issues.push(`${path || '<root>'} requires Node ${range}, which rejects ${nodeVersion}.`)
    }
  }
  return issues
}

export function isBrokenNode26SqliteBackupVersion(nodeVersion) {
  const parsed = parseVersion(nodeVersion)
  return Boolean(parsed && parsed[0] === 26 && parsed[1] < 9)
}

export function inspectRuntimeWarnings({ nodeVersion } = {}) {
  if (isBrokenNode26SqliteBackupVersion(nodeVersion)) {
    return [
      `Node.js ${nodeVersion} has an upstream node:sqlite backup() hang fixed in Node.js 26.9.0. Use Node.js 26.9+ or 24.7+ to run SQLite recovery tests or package Eido.`,
    ]
  }
  return []
}

export function inspectBackupTestToolchain({ nodeVersion } = {}) {
  if (!isBrokenNode26SqliteBackupVersion(nodeVersion)) return []
  return [
    `Node.js ${nodeVersion} hangs in node:sqlite backup(), so the backup tests cannot finish. This is not a fault in your change. Switch to Node.js 26.9+ or 24.7+ and rerun the command.`,
  ]
}

export function inspectPackagingToolchain({ nodeVersion, npmVersion }, toolchain = {}) {
  const issues = inspectRuntimeToolchain({ nodeVersion, npmVersion }, toolchain)
  const parsedNode = parseVersion(nodeVersion)
  if (!parsedNode) return issues

  if (isBrokenNode26SqliteBackupVersion(nodeVersion)) {
    issues.push(
      `Node.js ${nodeVersion} cannot package or certify Eido because Node.js 26.0 through 26.8 has an upstream node:sqlite backup() hang fixed in Node.js 26.9.0. Switch to Node.js 26.9+ or 24.7+ and rerun the command.`,
    )
  } else if (!satisfiesRange(parsedNode, PACKAGING_NODE_RANGE)) {
    issues.push(
      `Node.js ${nodeVersion} does not satisfy Eido's packaging requirement ${PACKAGING_NODE_RANGE} (needed for standalone CLI SEA packaging and SQLite recovery). Switch to Node.js 26.9+ or 24.7+ and rerun the command.`,
    )
  }
  return issues
}

export function inspectRuntimeToolchain({ nodeVersion, npmVersion }, toolchain = {}) {
  const issues = []
  const parsedNode = parseVersion(nodeVersion)
  const parsedNpm = parseVersion(npmVersion)

  if (!parsedNode) {
    issues.push(`Unable to determine a stable Node.js version. Install a version that satisfies ${toolchain.nodeEngine}.`)
  } else if (!satisfiesRange(parsedNode, toolchain.nodeEngine)) {
    issues.push(`Node.js ${nodeVersion} does not satisfy Eido's supported range ${toolchain.nodeEngine}. Switch Node.js versions and rerun the command.`)
  }
  if (!parsedNpm) {
    issues.push(`Unable to determine a stable npm version. Install a version that satisfies ${toolchain.npmEngine}.`)
  } else if (!satisfiesRange(parsedNpm, toolchain.npmEngine)) {
    issues.push(`npm ${npmVersion} does not satisfy Eido's supported range ${toolchain.npmEngine}. Switch npm versions and rerun the command.`)
  }

  return issues
}

function workflowJobs(source) {
  const lines = source.split(/\r?\n/)
  const jobsIndex = lines.findIndex((line) => /^jobs:\s*$/.test(line))
  if (jobsIndex === -1) return []

  const starts = []
  for (let index = jobsIndex + 1; index < lines.length; index += 1) {
    if (/^\S/.test(lines[index]) && !/^\s*#/.test(lines[index])) break
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[index])) starts.push(index)
  }

  return starts.map((start, index) => lines.slice(start, starts[index + 1] ?? lines.length).join('\n'))
}

function inspectWorkflow(source, path) {
  const issues = []
  for (const job of workflowJobs(source)) {
    const setupCount = (job.match(/actions\/setup-node@/g) ?? []).length
    const usesNode = /\b(?:npm|npx)\s/.test(job)
    if (usesNode && setupCount === 0) {
      issues.push(`${path}: every npm or npx job must set up the supported Node runtime.`)
      continue
    }
    if (setupCount === 0) continue

    const versionFileCount = (job.match(/^\s+node-version-file:\s*['"]?\.github\/node-version['"]?\s*$/gm) ?? []).length
    if (versionFileCount !== setupCount || /^\s+node-version:\s*/m.test(job)) {
      issues.push(`${path}: every setup-node step must use node-version-file: ${CI_NODE_VERSION_FILE}.`)
    }

    if (/npm\s+install\s+(?:--global|-g)\s+npm@/i.test(job)) {
      issues.push(`${path}: use npm bundled with the CI version of Node.js.`)
    }
    if (/\bnpm run build:electron(?:\s|$)/.test(job)) {
      issues.push(`${path}: workflows must use npm run build:electron:strict so the native C helper build stays fail-closed.`)
    }
  }
  return issues
}

async function readWorkflows(root) {
  const directory = join(root, '.github', 'workflows')
  const entries = await readdir(directory, { withFileTypes: true })
  const workflows = []
  for (const entry of entries) {
    if (!entry.isFile() || !/\.ya?ml$/.test(entry.name)) continue
    workflows.push({
      name: entry.name,
      source: await readFile(join(directory, entry.name), 'utf8'),
    })
  }
  return workflows
}

async function inspectRepositorySurfaces(root, manifest, toolchain) {
  const issues = []
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))

  if (
    typeof manifest.scripts?.preinstall === 'string'
    && manifest.scripts.preinstall.includes('toolchain-policy.mjs')
  ) {
    issues.push('package.json: preinstall must not block npm install with toolchain-policy.mjs.')
  }
  if (manifest.scripts?.['ci:runtime'] !== RUNTIME_POLICY_COMMAND) {
    issues.push('package.json: ci:runtime must remain the direct runtime policy entrypoint.')
  }
  if (manifest.scripts?.['ci:packaging'] !== PACKAGING_POLICY_COMMAND) {
    issues.push('package.json: ci:packaging must remain the packaging runtime policy entrypoint.')
  }
  if (manifest.scripts?.['ci:toolchain'] !== REPOSITORY_POLICY_COMMAND) {
    issues.push('package.json: ci:toolchain must validate the runtime and repository policy.')
  }
  if (manifest.scripts?.['ci:required'] !== REQUIRED_POLICY_COMMAND) {
    issues.push('package.json: ci:required must enforce ci:toolchain before the canonical required runner.')
  }
  for (const name of PACKAGING_SCRIPTS) {
    const command = manifest.scripts?.[name]
    if (command === undefined) continue
    if (typeof command !== 'string' || !command.startsWith(PACKAGING_GUARD_PREFIX)) {
      issues.push(`package.json: packaging script "${name}" must begin with npm run ci:packaging --silent.`)
    }
    if (typeof command === 'string' && /\bnpm run build:electron(?:\s|$)/.test(command)) {
      issues.push(`package.json: packaging script "${name}" must use npm run build:electron:strict so the native C helper build stays fail-closed.`)
    }
  }
  if (
    typeof manifest.scripts?.['build:electron:strict'] === 'string'
    && manifest.scripts['build:electron:strict'].includes('--optional')
  ) {
    issues.push('package.json: build:electron:strict must not pass --optional to the native helper build.')
  }

  const lockEngines = lock.packages?.['']?.engines
  if (
    toolchain
    && (lockEngines?.node !== toolchain.nodeEngine || lockEngines?.npm !== toolchain.npmEngine)
  ) {
    issues.push('package-lock.json: root engines must match package.json.')
  }
  const ciNode = (await readFile(join(root, CI_NODE_VERSION_FILE), 'utf8')).trim()
  if (!/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(ciNode)) {
    issues.push(`${CI_NODE_VERSION_FILE}: declare one exact Node.js version for CI, such as 26.15.1.`)
  } else if (toolchain) {
    const pinned = parseVersion(ciNode)
    if (!satisfiesRange(pinned, toolchain.nodeEngine)) {
      issues.push(`${CI_NODE_VERSION_FILE}: Node.js ${ciNode} must satisfy engines.node in package.json.`)
    } else if (!satisfiesRange(pinned, PACKAGING_NODE_RANGE)) {
      issues.push(`${CI_NODE_VERSION_FILE}: Node.js ${ciNode} must satisfy Eido's packaging requirement ${PACKAGING_NODE_RANGE}.`)
    }
    if (satisfiesRange(parseVersion(process.versions.node), toolchain.nodeEngine)) {
      issues.push(...inspectLockedNodeEngines(lock, process.versions.node))
    }
  }

  const workflowDirectory = join(root, '.github', 'workflows')
  const workflows = await readWorkflows(root)
  for (const { name, source } of workflows) {
    issues.push(...inspectWorkflow(source, `.github/workflows/${name}`))
  }

  const ciSource = await readFile(join(workflowDirectory, 'ci.yml'), 'utf8')
  if ((ciSource.match(/run:\s*npm run ci:required\s*$/gm) ?? []).length !== 1) {
    issues.push('.github/workflows/ci.yml: npm run ci:required must remain the one canonical gate invocation.')
  }

  return issues
}

export async function inspectRepositoryToolchain(root = process.cwd()) {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const declared = inspectDeclaredToolchain(manifest)
  return [
    ...declared.issues,
    ...await inspectRepositorySurfaces(root, manifest, declared.toolchain),
  ]
}

export function detectRuntimeToolchain({
  env = process.env,
  nodeVersion = process.versions.node,
  platform = process.platform,
  spawn = spawnSync,
} = {}) {
  const userAgent = env.npm_config_user_agent
  const npmFromUserAgent = userAgent?.match(/^npm\/([^\s]+)/)?.[1]
  if (userAgent) {
    return { nodeVersion, npmVersion: npmFromUserAgent }
  }

  const npm = platform === 'win32' ? 'npm.cmd' : 'npm'
  const result = platform === 'win32'
    ? spawn(`${npm} --version`, { encoding: 'utf8', shell: true })
    : spawn(npm, ['--version'], { encoding: 'utf8', shell: false })
  return {
    nodeVersion,
    npmVersion: result.status === 0 ? result.stdout.trim() : undefined,
  }
}

export async function runToolchainPolicy({
  args = process.argv.slice(2),
  root = process.cwd(),
  runtime,
  warn,
} = {}) {
  const supported = new Set(['--runtime', '--packaging', '--repository', '--backup-tests'])
  const unknown = args.find((argument) => !supported.has(argument))
  if (unknown) return [`Unknown toolchain policy mode: ${unknown}.`]
  if (args.length === 0) return ['Choose at least one toolchain policy mode: --runtime, --packaging, --repository, or --backup-tests.']

  const issues = []
  try {
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    const declared = inspectDeclaredToolchain(manifest)
    issues.push(...declared.issues)
    const packagingMode = args.includes('--packaging')
    const backupTests = args.includes('--backup-tests')
    if ((args.includes('--runtime') || packagingMode || backupTests) && declared.toolchain) {
      const detected = runtime ?? detectRuntimeToolchain()
      if (backupTests) issues.push(...inspectBackupTestToolchain(detected))
      if (packagingMode) {
        issues.push(...inspectPackagingToolchain(detected, declared.toolchain))
      } else {
        issues.push(...inspectRuntimeToolchain(detected, declared.toolchain))
        if (typeof warn === 'function' && !backupTests) {
          for (const warning of inspectRuntimeWarnings(detected)) warn(warning)
        }
      }
    }
    if (args.includes('--repository')) {
      issues.push(...await inspectRepositorySurfaces(root, manifest, declared.toolchain))
    }
  } catch (error) {
    issues.push(`Toolchain policy inspection failed: ${error.message}`)
  }
  return issues
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isCli) {
  const issues = await runToolchainPolicy({
    warn: (message) => console.warn(`Toolchain policy warning: ${message}`),
  })
  if (issues.length > 0) {
    console.error('Toolchain policy failed:')
    for (const issue of issues) console.error(`- ${issue}`)
    process.exitCode = 1
  } else {
    console.log('Toolchain policy passed.')
  }
}
