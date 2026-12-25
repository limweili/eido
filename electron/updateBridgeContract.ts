import { isValidUpdateVersion } from './updateVersion'

export const UPDATE_BRIDGE_CHANNEL = 'eido:update:v2' as const

export const UPDATE_STAGES = [
  'starting',
  'downloading',
  'checking',
  'saving',
  'still-preparing',
  'restarting',
] as const
export type UpdateStage = (typeof UPDATE_STAGES)[number]

export type UpdateSurface =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'offer'; version: string }>
  | Readonly<{
      kind: 'working'
      version: string
      stage: UpdateStage
      receivedBytes?: number
      totalBytes?: number
    }>
  | Readonly<{ kind: 'ready'; version: string }>
  | Readonly<{ kind: 'failed'; version: string; rejected: boolean }>
  | Readonly<{
      kind: 'halted'
      reason: 'recalled' | 'unsupported-floor'
      hasNewerVersion: boolean
      saved: boolean | 'saving'
    }>

export type UpdateSurfaceMessage = Readonly<{ revision: number; surface: UpdateSurface }>

export const UPDATE_ACTIONS = ['read', 'install', 'later', 'restart', 'ask-again', 'download', 'dismiss'] as const
export type UpdateAction = (typeof UPDATE_ACTIONS)[number]

export type InstalledUpdateBridge = Readonly<{
  watch(listener: (surface: UpdateSurface) => void): () => void
  respond(action: Exclude<UpdateAction, 'read'>): Promise<void>
}>

export function assertUpdateAction(candidate: unknown): UpdateAction {
  if (!UPDATE_ACTIONS.includes(candidate as UpdateAction)) throw new Error('Update request was denied')
  return candidate as UpdateAction
}

export function createInstalledUpdateBridge(options: Readonly<{
  invoke(channel: string, action: UpdateAction): Promise<unknown>
  subscribe(listener: (candidate: unknown) => void): void
}>): InstalledUpdateBridge {
  const listeners = new Set<(surface: UpdateSurface) => void>()
  let latest: UpdateSurfaceMessage | undefined

  const accept = (candidate: unknown): void => {
    const message = readUpdateSurfaceMessage(candidate)
    if (!message || (latest && message.revision <= latest.revision)) return
    latest = message
    for (const listener of [...listeners]) listener(message.surface)
  }
  options.subscribe(accept)

  return Object.freeze({
    watch(listener) {
      listeners.add(listener)
      if (latest) listener(latest.surface)
      options.invoke(UPDATE_BRIDGE_CHANNEL, 'read').then(accept, waitForMainToAnnounceItself)
      return () => { listeners.delete(listener) }
    },
    async respond(action) {
      await options.invoke(UPDATE_BRIDGE_CHANNEL, action)
    },
  })
}

function waitForMainToAnnounceItself(): void {}

export function readUpdateSurfaceMessage(candidate: unknown): UpdateSurfaceMessage | undefined {
  if (!isRecord(candidate) || !isCount(candidate.revision)) return undefined
  const surface = readUpdateSurface(candidate.surface)
  return surface && { revision: candidate.revision, surface }
}

function readUpdateSurface(candidate: unknown): UpdateSurface | undefined {
  if (!isRecord(candidate)) return undefined
  const { kind, version, stage, receivedBytes, totalBytes, rejected, reason, hasNewerVersion, saved } = candidate
  if (kind === 'none') return { kind }
  if (kind === 'halted') {
    return (reason === 'recalled' || reason === 'unsupported-floor')
      && typeof hasNewerVersion === 'boolean'
      && (saved === 'saving' || typeof saved === 'boolean')
      ? { kind, reason, hasNewerVersion, saved }
      : undefined
  }
  if (!isValidUpdateVersion(version)) return undefined
  if (kind === 'offer' || kind === 'ready') return { kind, version }
  if (kind === 'failed') return typeof rejected === 'boolean' ? { kind, version, rejected } : undefined
  if (kind !== 'working'
    || !UPDATE_STAGES.includes(stage as UpdateStage)
    || (receivedBytes !== undefined && !isCount(receivedBytes))
    || (totalBytes !== undefined && !isCount(totalBytes))) return undefined
  return {
    kind,
    version,
    stage: stage as UpdateStage,
    ...(receivedBytes === undefined ? {} : { receivedBytes }),
    ...(totalBytes === undefined ? {} : { totalBytes }),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}
