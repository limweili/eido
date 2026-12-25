import { createHash } from 'node:crypto'

export const EIDO_CLI_VALUELESS_OPTIONS: ReadonlySet<string> = Object.freeze(new Set([
  '--help',
  '-h',
  '--full',
  '--pretty',
  '--dry-run',
  '--apply',
  '--clear',
  '--clear-reason',
]))

const EIDO_CLI_KEY_EXCLUDED_OPTIONS: ReadonlySet<string> = Object.freeze(new Set([
  '--request-id',
  '--command-id',
  '--idempotency-key',
  '--pretty',
  '--help',
  '-h',
]))

export function eidoCliOptionConsumesValue(argument: string | undefined): boolean {
  return argument?.startsWith('--') === true && !EIDO_CLI_VALUELESS_OPTIONS.has(argument)
}

export function deriveEidoCliIdempotencyKey(argv: readonly string[]): string {
  const positionals: string[] = []
  const options: Array<readonly [string, string]> = []
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (!token.startsWith('--')) {
      positionals.push(token)
      continue
    }
    if (!eidoCliOptionConsumesValue(token)) {
      options.push([token, ''] as const)
      continue
    }
    options.push([token, argv[index + 1] ?? ''] as const)
    index += 1
  }
  const kept = options
    .filter(([flag]) => !EIDO_CLI_KEY_EXCLUDED_OPTIONS.has(flag))
    .sort((left, right) => left[0].localeCompare(right[0]))
  const canonical = JSON.stringify({
    version: 1,
    command: positionals,
    options: kept.map(([flag, value]) => [flag, value]),
  })
  return `derived:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`
}
