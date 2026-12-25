import { makeSavedBoard } from '../save'
import type { GetGraph } from './types'
import { packagedTransferFreezeTokens, packagedDeletingIds, shared } from './sharedState'
import { boardAiSettingsFrom } from './aiSettings'
import { packagedProfilePersistence } from './profileSession'

export function createBoardSaving(get: GetGraph) {
  const profileMutationAdmittedBase = () => !shared.profileRendererMutationAdmissionFrozen
    && shared.activeBoardReplacingTransitions === 0
    && (!packagedProfilePersistence()
      || (get().hydrated
        && get().profileStartupState === 'ready'
        && !shared.packagedReconciling
        && packagedTransferFreezeTokens.size === 0))

  const profileMutationAdmitted = () => profileMutationAdmittedBase()
    && (!packagedProfilePersistence()
      || !(get().currentIdeaId !== null && packagedDeletingIds.has(get().currentIdeaId!)))

  const captureBrowserDevelopmentSave = () => {
    const state = get()
    const ideaId = state.currentIdeaId
    if (!ideaId || ideaId === shared.browserDeletingIdeaId) return null
    const {
      cards,
      connections,
      outputs,
      runs,
      highlights,
      highlightTags,
      intentLog,
      compactionSummaries,
      settings,
      boardSettings,
      foreignAiSettings,
    } = state
    const aiSettings = boardAiSettingsFrom(settings, foreignAiSettings)
    const updatedAt = new Date().toISOString()

    return () => Object.freeze({
      ideaId,
      board: makeSavedBoard({
        cards,
        connections,
        outputs,
        runs,
        highlights,
        highlightTags,
        intentLog,
        compactionSummaries,
        aiSettings,
        settings: boardSettings,
        updatedAt,
      }),
    })
  }

  return {
    profileMutationAdmittedBase,
    profileMutationAdmitted,
    captureBrowserDevelopmentSave,
  }
}

export type BoardSaving = ReturnType<typeof createBoardSaving>
