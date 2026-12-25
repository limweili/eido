import { useSyncExternalStore } from 'react'
import type { CliModel } from '../../electron/cliSetupBridgeContract'
import { DEFAULT_HARNESS_MODELS, DEFAULT_LOCAL_HARNESS_SETTINGS, isLocalHarness, type AiProvider, type LocalHarnessId } from './aiProviderTypes'
import { useGraph } from '../graph/store'
import { modelLabel } from './models'

type Entry = Readonly<{ models: readonly CliModel[]; loading?: boolean; readAt: number }>
type Lists = Partial<Record<LocalHarnessId, Entry>>
const FRESH_MS = 30 * 60_000
let lists: Lists = {}
const listeners = new Set<() => void>()
const read = () => lists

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

export async function loadCliModels(provider: AiProvider) {
  if (!isLocalHarness(provider) || typeof window === 'undefined' || !window.eidoCliSetup?.models) return
  const settings = useGraph.getState().settings.harnesses?.[provider]
  if (settings?.paused) return
  const current = lists[provider]
  if ((settings?.command.trim() || DEFAULT_LOCAL_HARNESS_SETTINGS[provider].command) !== DEFAULT_LOCAL_HARNESS_SETTINGS[provider].command) {
    if (current?.models.length) publish(provider, { models: [], readAt: 0 })
    return
  }
  if (current?.loading || (current && Date.now() - current.readAt < (current.models.length ? FRESH_MS : 60_000))) return
  publish(provider, { models: current?.models ?? [], loading: true, readAt: 0 })
  const models = await window.eidoCliSetup.models(provider).catch(() => [])
  publish(provider, { models: models.length ? models : current?.models ?? [], readAt: Date.now() })
}

const starterModels = (provider: LocalHarnessId): readonly CliModel[] => provider === 'antigravity'
  ? ([['gemini-4-carbon', 'Gemini Carbon', 3], ['gemini-4-neon', 'Gemini Neon', 4], ['gemini-helium', 'Gemini Helium', 4],
    ['gemini-4-hydrogen', 'Gemini Hydrogen', 4], ['claude-opus-5-5', 'Claude Opus 5.5', 3], ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 3]] as const)
    .flatMap(([id, name, levels]) => efforts.slice(0, levels).map(level => ({ id: id + '-' + level, name })))
  : DEFAULT_HARNESS_MODELS[provider].map(id => ({ id, name: modelLabel(id) }))

export type CliModelChoice = Readonly<{ value: string; label: string; variants: readonly string[] }>

const effort = /-(low|medium|high|xhigh)$/
const withoutEffort = (name: string) => name.replace(/ \((?:Low|Medium|High|XHigh)\)$/i, '')
const efforts = ['low', 'medium', 'high', 'xhigh']

export function cliModelChoices(provider: LocalHarnessId, selected: string, saved: readonly string[], live: readonly CliModel[]): CliModelChoice[] {
  const starters = starterModels(provider)
  const listed = live.length ? live : starters
  const rows = new Map<string, { label: string; ids: string[] }>()
  for (const { id, name } of [{ id: 'default', name: 'Default' }, ...listed.filter(({ id }) => id !== 'default')]) {
    const family = provider === 'antigravity' && effort.test(id) ? id.replace(effort, '') : id
    const row = rows.get(family)
    if (row) row.ids.push(id)
    else rows.set(family, { label: family === id ? name : withoutEffort(name), ids: [id] })
  }
  const known = new Set([...rows.values()].flatMap(row => row.ids))
  for (const id of new Set([...saved, selected])) {
    if (id && !known.has(id) && (id === selected || !starters.some(model => model.id === id))) rows.set(id, { label: modelLabel(id), ids: [id] })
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
  const name = (entries[provider]?.models.find(model => model.id === id) ?? starterModels(provider).find(model => model.id === id))?.name
  return id === 'default' ? 'Default' : name ? withoutEffort(name) : modelLabel(id)
}
