import { useSyncExternalStore } from 'react'
import { cliModelList, type CliModel } from '../../electron/cliSetupBridgeContract'
import { DEFAULT_HARNESS_MODELS, DEFAULT_LOCAL_HARNESS_SETTINGS, AI_PROVIDERS, isLocalHarness, type AiProvider, type LocalHarnessId } from './aiProviderTypes'
import { useGraph } from '../graph/store'
import { modelLabel } from './models'

type Entry = Readonly<{ models: readonly CliModel[]; loading?: boolean; readAt: number }>
type Lists = Partial<Record<LocalHarnessId, Entry>>
const FRESH_MS = 60_000
const STORAGE_KEY = 'eido-cli-models-v1'
let lists: Lists = lastKnownLists()
const requests: Partial<Record<LocalHarnessId, symbol>> = {}
const listeners = new Set<() => void>()
const read = () => lists

function lastKnownLists(): Lists {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>
    return Object.fromEntries(AI_PROVIDERS.filter(isLocalHarness).flatMap(provider => {
      const models = cliModelList(stored[provider])
      return models.length ? [[provider, { models, readAt: 0 }]] : []
    }))
  } catch { return {} }
}

function remember() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(
      Object.entries(lists).map(([provider, entry]) => [provider, entry.models]),
    )))
  } catch { }
}

function publish(provider: LocalHarnessId, entry: Entry) {
  lists = { ...lists, [provider]: entry }
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useCliModels() {
  return useSyncExternalStore(subscribe, read, read)
}

export async function loadCliModels(provider: AiProvider, toolChanged = false) {
  if (!isLocalHarness(provider) || typeof window === 'undefined' || !window.eidoCliSetup?.models) return
  const settings = useGraph.getState().settings.harnesses?.[provider]
  if (settings?.paused) return
  const current = lists[provider]
  if ((settings?.command.trim() || DEFAULT_LOCAL_HARNESS_SETTINGS[provider].command) !== DEFAULT_LOCAL_HARNESS_SETTINGS[provider].command) {
    delete requests[provider]
    if (current?.models.length || current?.loading) publish(provider, { models: [], readAt: 0 })
    return
  }
  if (!toolChanged && (current?.loading || (current && Date.now() - current.readAt < FRESH_MS))) return
  const request = Symbol(provider)
  requests[provider] = request
  publish(provider, { models: current?.models ?? [], loading: true, readAt: 0 })
  const models = await window.eidoCliSetup.models(provider).catch(() => [])
  if (requests[provider] !== request) return
  publish(provider, { models: models.length ? models : current?.models ?? [], readAt: Date.now() })
  if (models.length) remember()
}

const namesThatFollowTheNewestModel = (provider: LocalHarnessId): readonly CliModel[] => provider === 'claude-code'
  ? DEFAULT_HARNESS_MODELS[provider].map(id => ({ id, name: modelLabel(id) }))
  : []

export type CliModelChoice = Readonly<{ value: string; label: string; variants: readonly string[] }>

const effort = /-(low|medium|high|xhigh)$/
const withoutEffort = (name: string) => name.replace(/ \((?:Low|Medium|High|XHigh)\)$/i, '')
const efforts = ['low', 'medium', 'high', 'xhigh']
const hasLevel = (provider: LocalHarnessId, id: string) => provider === 'antigravity' && effort.test(id)
const nameFromId = (id: string) => id.replace(effort, '').replace(/(\d)-(?=\d)/g, '$1.').split('-')
  .map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
const levelsFromId = (id: string): readonly CliModel[] => efforts
  .filter(level => level !== 'xhigh' || id.endsWith('-xhigh'))
  .map(level => ({ id: id.replace(effort, '-' + level), name: nameFromId(id) }))

export function cliModelChoices(provider: LocalHarnessId, selected: string, saved: readonly string[], live: readonly CliModel[]): CliModelChoice[] {
  const listed = live.length ? live : [
    ...namesThatFollowTheNewestModel(provider),
    ...new Map([...saved, selected].filter(id => hasLevel(provider, id)).flatMap(levelsFromId).map(model => [model.id, model])).values(),
  ]
  const rows = new Map<string, { label: string; ids: string[] }>()
  for (const { id, name } of [{ id: 'default', name: 'Default' }, ...listed.filter(({ id }) => id !== 'default')]) {
    const family = hasLevel(provider, id) ? id.replace(effort, '') : id
    const row = rows.get(family)
    if (row) row.ids.push(id)
    else rows.set(family, { label: family === id ? name : withoutEffort(name), ids: [id] })
  }
  const known = new Set([...rows.values()].flatMap(row => row.ids))
  for (const id of new Set([...saved, selected])) {
    if (id && !known.has(id) && (id === selected || !live.length || !DEFAULT_HARNESS_MODELS[provider].includes(id))) rows.set(id, { label: modelLabel(id), ids: [id] })
  }
  return [...rows.values()].map(({ label, ids }) => {
    const variants = [...ids].sort((a, b) => efforts.indexOf(effort.exec(a)?.[1] ?? '') - efforts.indexOf(effort.exec(b)?.[1] ?? ''))
    return {
      label,
      value: ids.find(id => id === selected) ?? variants.find(id => id.endsWith('-medium')) ?? variants[0],
      variants: variants.length > 1 ? variants : [],
    }
  })
}

export function cliModelLabel(provider: LocalHarnessId, id: string, entries: Lists = lists): string {
  const name = (entries[provider]?.models.find(model => model.id === id) ?? namesThatFollowTheNewestModel(provider).find(model => model.id === id))?.name
  return id === 'default' ? 'Default' : name ? withoutEffort(name) : hasLevel(provider, id) ? nameFromId(id) : modelLabel(id)
}
