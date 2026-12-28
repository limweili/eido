import type { LocalHarnessId } from '../src/brain/aiProviderTypes'

export type CliSetupAction = 'status' | 'login' | 'install'
export type CliSetupResult = 'ready' | 'signed-out' | 'missing' | 'unknown' | 'failed' | 'installed' | 'cancelled' | 'timeout' | 'still-running'
export const CLI_SETUP_CHANNEL = 'eido:cli-setup:v1' as const
export type CliSetupOperation = CliSetupAction | 'cancel' | 'models'
export type CliModel = Readonly<{ id: string; name: string }>
type Request = Readonly<{ version: 1; provider: LocalHarnessId; operation: CliSetupOperation }>
export type InstalledCliSetupBridge = Readonly<{
  request(provider: LocalHarnessId, operation: Exclude<CliSetupOperation, 'models'>): Promise<CliSetupResult>
  models(provider: LocalHarnessId): Promise<readonly CliModel[]>
}>

export function cliModelList(value: unknown): readonly CliModel[] {
  if (!Array.isArray(value)) return []
  const models = new Map<string, CliModel>()
  for (const item of value.slice(0, 200)) {
    const { id, name } = (item && typeof item === 'object' ? item : {}) as Partial<Record<'id' | 'name', unknown>>
    if (typeof id !== 'string' || !/^[\w.:/@[\]+-]{1,128}$/.test(id) || models.has(id)) continue
    const label = typeof name === 'string' ? name.replace(/[^\p{L}\p{N}\p{P}\p{S} ]/gu, '').trim().slice(0, 80) : ''
    models.set(id, { id, name: label || id })
    if (models.size === 100) break
  }
  return [...models.values()]
}

export function assertCliSetupRequest(value: unknown): Request {
  const request = value as Partial<Request> | null
  if (!request || typeof request !== 'object' || Array.isArray(request)
    || Object.keys(request).sort().join(',') !== 'operation,provider,version'
    || request.version !== 1 || !['claude-code', 'codex', 'antigravity'].includes(request.provider as string)
    || !['status', 'login', 'install', 'cancel', 'models'].includes(request.operation as string)) {
    throw new Error('AI setup request denied')
  }
  return request as Request
}

export function createInstalledCliSetupBridge(
  invoke: (request: Request) => Promise<unknown>,
): InstalledCliSetupBridge {
  return Object.freeze({
    async request(provider, operation) {
      const result = await invoke(assertCliSetupRequest({ version: 1, provider, operation }))
      if (!['ready', 'signed-out', 'missing', 'unknown', 'failed', 'installed', 'cancelled', 'timeout', 'still-running']
        .includes(result as string)) throw new Error('Unexpected AI setup response')
      return result as CliSetupResult
    },
    async models(provider) {
      return cliModelList(await invoke(assertCliSetupRequest({ version: 1, provider, operation: 'models' })))
    },
  })
}
