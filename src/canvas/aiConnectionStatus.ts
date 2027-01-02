import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { CliSetupAction, CliSetupResult } from '../../electron/cliSetupBridgeContract'
import {
  AI_PROVIDERS, DEFAULT_LOCAL_HARNESS_SETTINGS, isLocalHarness,
  type AiProvider, type LocalHarnessId, type LocalHarnessSettingsMap,
} from '../brain/aiProviderTypes'
import { loadCliModels } from '../brain/cliModels'
import { isProfileReviewExecution } from '../shared/profileReviewPolicy'

export const LOCAL_AIS = AI_PROVIDERS.filter(isLocalHarness)

export function hasAiSetup() {
  return typeof window !== 'undefined' && Boolean(window.eidoCliSetup) && !isProfileReviewExecution()
}

export function customCommand(provider: LocalHarnessId, settings?: LocalHarnessSettingsMap) {
  const command = settings?.[provider]?.command.trim()
  return !!command && command !== DEFAULT_LOCAL_HARNESS_SETTINGS[provider].command
}

type Status = {
  result?: CliSetupResult
  pending?: CliSetupAction
  attempted?: CliSetupAction
  updated?: CliSetupResult
  stopping?: boolean
}
type Snapshot = Partial<Record<LocalHarnessId, Status>>
let snapshot: Snapshot = {}
const read = () => snapshot
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publish(provider: LocalHarnessId, status: Status) {
  snapshot = { ...snapshot, [provider]: status }
  listeners.forEach(listener => listener())
}

export async function checkAi(provider: LocalHarnessId, action: CliSetupAction = 'status') {
  if (!hasAiSetup()) return
  const previous = snapshot[provider]
  if (previous?.pending) return
  publish(provider, { ...previous, pending: action, ...(action === 'update' ? { updated: undefined } : {}) })
  let result: CliSetupResult
  try {
    result = await window.eidoCliSetup!.request(provider, action, () => {
      const current = snapshot[provider]
      if (current?.pending) publish(provider, { ...current, stopping: true })
    })
  } catch {
    result = 'failed'
  }
  if (action === 'update') {
    publish(provider, { ...previous, updated: result === 'cancelled' ? undefined : result })
    if (result !== 'cancelled') void loadCliModels(provider, true)
    void checkAi(provider)
    return
  }
  publish(provider, result === 'cancelled' ? previous ?? { result } : { result, attempted: action, updated: previous?.updated })
}

export async function stopSetup(provider: LocalHarnessId) {
  const current = snapshot[provider]
  if (!current?.pending || current.stopping || !hasAiSetup()) return
  publish(provider, { ...current, stopping: true })
  await window.eidoCliSetup!.request(provider, 'cancel').catch(() => {})
}

export function useAiConnectionState() {
  return useSyncExternalStore(subscribe, read, read)
}

export function useAiConnections(settings?: LocalHarnessSettingsMap, commands?: LocalHarnessSettingsMap) {
  const state = useAiConnectionState()
  const lastActive = useRef<LocalHarnessId[]>([])
  const active = LOCAL_AIS.filter(id => !settings?.[id]?.paused && !customCommand(id, commands ?? settings))
  useEffect(() => {
    for (const id of active) if (!lastActive.current.includes(id)) void checkAi(id)
    lastActive.current = active
  }, [active])
  return { state, refresh: () => active.forEach(id => void checkAi(id)) }
}

export function needsAiSetup(provider: AiProvider, settings: {
  apiKey: string
  harnesses?: LocalHarnessSettingsMap
}) {
  if (!hasAiSetup()) return false
  if (provider === 'openrouter') return !settings.apiKey.trim()
  if (settings.harnesses?.[provider]?.paused) return true
  if (customCommand(provider, settings.harnesses)) return false
  const status = snapshot[provider]
  return status?.pending === 'install' || status?.pending === 'login'
    || status?.result === 'missing' || status?.result === 'signed-out' || status?.result === 'installed'
}

export function setupFailure(key?: string) {
  return hasAiSetup() && (key === 'errHarnessUnavailable' || key === 'errHarnessPaused')
}
