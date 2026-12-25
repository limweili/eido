import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { AI_PROVIDERS, defaultModelsForProvider, type AiProvider } from '../../brain/aiProviderTypes'
import { cliModelLabel, loadCliModels, useCliModels } from '../../brain/cliModels'
import type { DebateParticipant } from '../../brain/askMode'
import { modelShortName } from '../../brain/askOutput'
import { resolveRoomAiSettings } from '../../brain/cardAiSettings'
import { DEFAULT_MODEL_SLUGS } from '../../brain/models'
import { useGraph } from '../../graph/store'
import { nearestReasoningEffort, type ReasoningEffort } from '../../graph/types'
import { isProfileReviewExecution } from '../../shared/profileReviewPolicy'
import { words } from '../../shared/words'
import { ModelPicker, type ModelPickerProps } from '../../ui/ModelPicker'
import { Button, Segmented } from '../../ui/primitives'
import { hasAiSetup, needsAiSetup } from '../aiConnectionStatus'

const labels: Record<AiProvider, string> = {
  openrouter: 'OpenRouter',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
}
const providers = AI_PROVIDERS.map(value => ({ value, label: labels[value] }))

export function roomModelLabel(provider: AiProvider, model: string) {
  if (provider === 'openrouter') return modelShortName(model)
  if (model === 'default') return labels[provider]
  return labels[provider] + ' · ' + cliModelLabel(provider, model)
}

type RoomModelPickerProps = Pick<ModelPickerProps,
  'ariaLabel' | 'variant' | 'className' | 'disabled' | 'triggerContent' | 'triggerTitle' |
  'open' | 'onOpenChange' | 'externalAnchorRef' | 'hideTrigger'
> & {
  cardId: string
  participant?: DebateParticipant
  adding?: boolean
  emptyLabel?: string
  onSelect?: (model: string, provider: AiProvider, effort: ReasoningEffort) => void
  onConnectAI?: () => void
}

export function RoomModelPicker({
  cardId, participant, adding, onSelect, onConnectAI,
  variant = 'ghost', disabled, emptyLabel = words.modelLabel, onOpenChange,
  ...props
}: RoomModelPickerProps) {
  const settings = useGraph(useShallow(s => ({
    provider: s.settings.provider,
    providerModels: s.settings.providerModels,
    models: s.settings.models,
    model: s.settings.model,
    reasoningEffort: s.settings.reasoningEffort,
    apiKey: s.settings.apiKey,
    harnesses: s.settings.harnesses,
  })))
  const card = useGraph(useShallow(s => {
    const item = s.graph().cardById(cardId)
    return { model: item?.model, meta: item?.meta }
  }))
  const pinned = useGraph(s => s.settings.recommendedModelCatalog ?? DEFAULT_MODEL_SLUGS)
  const current = resolveRoomAiSettings(card, settings, participant)
  const [preview, setPreview] = useState<AiProvider>()
  const [effortDraft, setEffortDraft] = useState<ReasoningEffort>()
  const provider = preview ?? current.provider
  const selected = !adding && provider === current.provider
  const value = selected ? current.model : ''
  const models = provider === current.provider ? current.models
    : provider === (settings.provider ?? 'openrouter') ? settings.models
      : settings.providerModels?.[provider]?.models ?? defaultModelsForProvider(provider)
  const effort = nearestReasoningEffort(provider,
    effortDraft ?? (provider === current.provider ? current.reasoningEffort : settings.reasoningEffort), value)
  useCliModels()
  const label = roomModelLabel(current.provider, current.model)
  const role = current.provider === 'openrouter' ? 'Chat' : 'Agent'
  const locked = disabled || isProfileReviewExecution()
  const needsSetup = needsAiSetup(provider, settings)
  const switchTab = (next?: AiProvider) => { setPreview(next); setEffortDraft(undefined) }
  const changeOpen = (open: boolean) => {
    if (open) for (const { value } of providers) if (!needsAiSetup(value, settings)) void loadCliModels(value)
    switchTab(open ? current.provider : undefined)
    onOpenChange?.(open)
  }
  useEffect(() => { if (props.open === false) switchTab() }, [props.open])

  function commit(model: string, reasoningEffort = nearestReasoningEffort(provider, effort, model)) {
    if (locked) return
    const store = useGraph.getState()
    if (onSelect) return onSelect(model, provider, reasoningEffort)
    if (participant?.id.startsWith('wire:')) {
      store.setConnectionAiModel(participant.id.slice(5), model, provider, reasoningEffort)
    } else if (participant && participant.id !== 'default') {
      store.updateAskV3State(cardId, room => ({
        ...room,
        standaloneParticipants: room.standaloneParticipants.map(seat =>
          seat.id === participant.id ? { ...seat, model, provider, reasoningEffort } : seat),
      }))
    } else {
      store.setCardAiModel(cardId, model, provider, reasoningEffort)
    }
  }

  if (onConnectAI && !adding && current.provider === 'openrouter' && hasAiSetup() && !settings.apiKey.trim()) {
    return <Button variant="ghost" size="compact" className={props.className}
      disabled={locked} onClick={onConnectAI}>Choose AI</Button>
  }

  return <ModelPicker {...props} variant={variant} disabled={locked} emptyLabel={emptyLabel}
    provider={provider} savedModels={models} value={value} pinnedModels={pinned}
    onTogglePin={model => useGraph.getState().setRecommendedModelCatalog(
      pinned.includes(model) ? pinned.filter(slug => slug !== model) : [...pinned, model])}
    triggerContent={props.triggerContent ?? <span className="e-picker__value">{label}</span>}
    triggerTitle={props.triggerTitle ?? (label + ' · ' + role)}
    triggerDescription={label + ' · ' + role}
    onOpenChange={changeOpen}
    providerControls={<div className="e-model-picker__providers">
      <Segmented ariaLabel={words.aiProviderLabel} className="e-model-picker__reasoning-control"
        value={provider} options={providers} onValueChange={switchTab} disabled={locked} />
    </div>}
    providerSetup={needsSetup ? {
      label: 'Connect ' + labels[provider],
      onConnect: onConnectAI ?? (() => useGraph.getState().setKeyPromptOpen(true,
        provider === 'openrouter' ? 'keys' : 'ai')),
    } : undefined}
    onValueChange={model => commit(model)}
    reasoningEffort={effort}
    onReasoningEffortChange={next => selected ? commit(current.model, next) : setEffortDraft(next)}
  />
}
