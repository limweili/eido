import { DEFAULT_MODEL_SLUGS, isOpenRouterSlug } from '../../brain/models'
import {
  DEFAULT_LOCAL_HARNESS_SETTINGS,
  isAiProvider,
  isLocalHarness,
  type AiProvider,
  type LocalHarnessId,
  type ProviderModelSettingsMap,
} from '../../brain/aiProviderTypes'
import { isProfileReviewExecution } from '../../shared/profileReviewPolicy'
import {
  nearestReasoningEffort,
  DEFAULT_CHAIN_CONFIRM_THRESHOLD,
  DEFAULT_COMPACTION_MODE,
  type CompactionMode,
  type CompactionSummary,
  type ReasoningEffort,
} from '../types'
import {
  normalizeRecommendedModelCatalog,
  saveRecommendedModelCatalog,
} from '../../ui/recommendedModelCatalog'
import type { GraphState } from '../store'
import type { SetGraph, GetGraph, GraphCore } from './types'
import {
  normalizeProviderModelSettingsMap,
  sameModelList,
  pinInheritedAiSelection,
  normalizeHarnesses,
  saveLocalHarnessSettings,
  normalizeChainConfirmThreshold,
  normalizeCompactionMode,
} from './aiSettings'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'

export type SettingsActions = {
  setProvider: (provider: AiProvider, providerModels?: ProviderModelSettingsMap) => void
  setOpenRouterModel: (model: string) => void
  setRecommendedModelCatalog: (models: readonly string[]) => void
  setHarnessCommand: (provider: LocalHarnessId, command: string) => void
  setHarnessPaused: (provider: LocalHarnessId, paused: boolean) => void
  setSystemPrompt: (prompt: string) => void
  setReasoningEffort: (effort: ReasoningEffort) => void
  setChainConfirmThreshold: (threshold: number) => void
  setCompactionMode: (mode: CompactionMode) => void
  recordCompactionSummary: (summary: CompactionSummary, ideaId?: string | null) => Promise<void>
  setKeyPromptOpen: (open: boolean, intent?: GraphState['settingsIntent']) => void
  setIdeaManagerOpen: (open: boolean) => void
}

export function createSettingsActions(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    persist,
    writeBoardState,
    mutateTargetIdeaBoard,
    monotonicIsoTimestamp,
  }: BoardSaving & BoardCommits & BackgroundWrites & Pick<GraphCore, 'persist'>,
): SettingsActions {
  const updateRecommendedModelCatalog = (models: readonly string[]): void => {
    if (isProfileReviewExecution() || !profileMutationAdmitted()) return
    const current = get().settings
    const normalizedCatalog = normalizeRecommendedModelCatalog(models)
    const currentProviderModels = normalizeProviderModelSettingsMap(current.providerModels)
    const selected = current.provider === 'openrouter'
      ? current.model
      : currentProviderModels.openrouter.model
    const openrouterModels = normalizeRecommendedModelCatalog([
      ...normalizedCatalog,
      selected,
    ])
    const currentCatalog = current.recommendedModelCatalog ?? DEFAULT_MODEL_SLUGS
    if (sameModelList(currentCatalog, normalizedCatalog)
      && currentProviderModels.openrouter.model === selected
      && sameModelList(currentProviderModels.openrouter.models, openrouterModels)
      && (current.provider !== 'openrouter' || (
        current.model === selected && sameModelList(current.models, openrouterModels)
      ))) return
    const nextProviderModels = {
      ...currentProviderModels,
      openrouter: { model: selected, models: [...openrouterModels] },
    }
    set({
      settings: {
        ...current,
        providerModels: nextProviderModels,
        recommendedModelCatalog: [...normalizedCatalog],
        recommendedModelCatalogExplicit: true,
        ...(current.provider === 'openrouter'
          ? { model: selected, models: [...openrouterModels] }
          : {}),
      },
    })
    saveRecommendedModelCatalog(normalizedCatalog)
  }

  return {
    setProvider: (provider, providerModelsDraft) => {
      if (isProfileReviewExecution() || !profileMutationAdmitted() || !isAiProvider(provider)) return
      const current = get().settings
      const currentProvider = current.provider ?? 'openrouter'
      const currentProviderModels = normalizeProviderModelSettingsMap(current.providerModels)
      const providerModels = normalizeProviderModelSettingsMap(
        providerModelsDraft ?? {
          ...currentProviderModels,
          [currentProvider]: { model: current.model, models: current.models },
        },
        currentProviderModels,
      )
      const selection = providerModels[provider]
      const providerChanged = currentProvider !== provider
      const reasoningEffort = nearestReasoningEffort(provider, current.reasoningEffort, selection.model)
      const settingsChanged = providerChanged
        || current.reasoningEffort !== reasoningEffort
        || current.model !== selection.model
        || JSON.stringify(current.models) !== JSON.stringify(selection.models)
        || JSON.stringify(currentProviderModels) !== JSON.stringify(providerModels)
      if (!settingsChanged) return
      const settings = {
        ...current,
        provider,
        providerModels,
        reasoningEffort,
        model: selection.model,
        models: [...selection.models],
      }
      if (providerChanged && writeBoardState((draft) => {
        draft.cards.forEach((card, index) => {
          const pinned = pinInheritedAiSelection(card, current)
          if (pinned !== card) draft.cards[index] = pinned
        })
      }, { settings })) return
      set({ settings })
      persist()
    },
    setOpenRouterModel: (model) => {
      if (isProfileReviewExecution() || !profileMutationAdmitted()) return
      const selectedModel = model.trim()
      if (!isOpenRouterSlug(selectedModel)) return
      const current = get().settings
      const currentProviderModels = normalizeProviderModelSettingsMap(current.providerModels)
      const currentOpenRouterModel = current.provider === 'openrouter'
        ? current.model
        : currentProviderModels.openrouter.model
      const nestedSelectionMatches = currentProviderModels.openrouter.model === selectedModel
      const activeSelectionMatches = current.provider !== 'openrouter'
        || currentOpenRouterModel === selectedModel
      if (nestedSelectionMatches && activeSelectionMatches) return
      const catalog = normalizeRecommendedModelCatalog([
        ...(current.recommendedModelCatalog
          ?? currentProviderModels.openrouter.models
          ?? DEFAULT_MODEL_SLUGS),
        selectedModel,
      ])
      const openrouter = {
        model: selectedModel,
        models: catalog,
      }
      const settings = {
        ...current,
        providerModels: {
          ...currentProviderModels,
          openrouter,
        },
        ...(current.provider === 'openrouter'
          ? { model: selectedModel, models: [...catalog] }
          : {}),
      }
      set({ settings })
      persist()
    },
    setRecommendedModelCatalog: (models) => {
      updateRecommendedModelCatalog(models)
    },
    setHarnessCommand: (provider, command) => {
      if (isProfileReviewExecution() || !isLocalHarness(provider) || !profileMutationAdmitted()) return
      const current = get().settings
      const harnesses = normalizeHarnesses({
        ...(current.harnesses ?? DEFAULT_LOCAL_HARNESS_SETTINGS),
        [provider]: { ...current.harnesses?.[provider], command },
      })
      set({ settings: { ...current, harnesses } })
      saveLocalHarnessSettings(harnesses)
    },

    setHarnessPaused: (provider, paused) => {
      if (isProfileReviewExecution() || !isLocalHarness(provider) || !profileMutationAdmitted()) return
      const current = get().settings
      const harnesses = normalizeHarnesses({
        ...current.harnesses,
        [provider]: { ...current.harnesses?.[provider], paused },
      })
      set({ settings: { ...current, harnesses } })
      saveLocalHarnessSettings(harnesses)
    },
    setSystemPrompt: (systemPrompt) => {
      if (!profileMutationAdmitted()) return
      const settings = { ...get().settings, systemPrompt }
      set({ settings })
      persist()
    },
    setReasoningEffort: (reasoningEffort) => {
      if (!profileMutationAdmitted()) return
      const settings = { ...get().settings, reasoningEffort }
      set({ settings })
      persist()
    },
    setChainConfirmThreshold: (threshold) => {
      if (!profileMutationAdmitted()) return
      const chainConfirmThreshold = normalizeChainConfirmThreshold(threshold, DEFAULT_CHAIN_CONFIRM_THRESHOLD)
      const settings = { ...get().settings, chainConfirmThreshold }
      set({ settings })
      persist()
    },
    setCompactionMode: (mode) => {
      if (!profileMutationAdmitted()) return
      const compactionMode = normalizeCompactionMode(mode, DEFAULT_COMPACTION_MODE)
      const settings = { ...get().settings, compactionMode }
      set({ settings })
      persist()
    },
    recordCompactionSummary: (summary, ideaId) => {
      const withSummary = (summaries: readonly CompactionSummary[]) => [
        ...summaries.filter((candidate) => candidate.cardId !== summary.cardId),
        summary,
      ]
      const writeToOpenBoard = () => {
        writeBoardState((draft) => { draft.compactionSummaries = withSummary(draft.compactionSummaries) })
      }
      if (ideaId === undefined) {
        writeToOpenBoard()
        return Promise.resolve()
      }
      return mutateTargetIdeaBoard(
        ideaId,
        writeToOpenBoard,
        (board) => {
          board.compactionSummaries = withSummary(board.compactionSummaries ?? [])
          board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
          return board
        },
      )
    },
    setKeyPromptOpen: (keyPromptOpen, intent = 'keys') => set({
      keyPromptOpen, settingsIntent: keyPromptOpen ? intent : undefined,
    }),
    setIdeaManagerOpen: (ideaManagerOpen) => set({ ideaManagerOpen }),
  }
}
