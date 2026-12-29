import { toolStepKey } from '../../brain/agenticRun'
import { RESEARCH_JOB_SETTING, researchJobOf } from '../../brain/researchJobMeta'
import { clearSetting, hasSetting, setCardEnvelope } from '../../persistence/settingsEnvelope'
import { newId } from '../../shared/ids'
import { versionToGoBackTo } from '../graphHelpers'
import type {
  Card,
  Connection,
  IntentLogEventDraft,
  Output,
  RunRecord,
  RunToolStep,
  SavedBoard,
} from '../types'
import {
  getActorId,
  findDraftItem,
  stampIntentEvents,
  type BoardCommitState,
} from '../commitFunnel'
import type { SettleRunOptions, RunTerminalStatus, SetGraph, GetGraph } from './types'
import { pendingBackgroundVersionChunks } from './sharedState'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { applyConversationProgress } from './conversationProgress'
import { cloneForLog } from './cardHelpers'
import type { DurableCommits } from './durableCommits'
import type { ProfileAuthority } from './profileAuthority'
import { packagedProfilePersistence, requirePackagedIntentActorId } from './profileSession'
import { BOARD_REPLACEMENT_DEFERRED_ERROR } from './profileTransitions'
import { isRunCutByRestore } from './restoredRuns'

const RUN_CUT_BY_RESTORE_ERROR = new Error('The Profile was restored while this Run was active')

export const versionChosenBeforeRun = new Map<string, string>()

export function createRunSettlement(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    shouldDeferForBoardAuthority,
    waitForBoardReplacementsToSettle,
    commit,
    monotonicIsoTimestamp,
    persistCandidateCommitDurably,
    cancelBackgroundChunkFlushTimer,
    flushBufferedBackgroundChunksForIdea,
    mutateTargetIdeaBoard,
    visitOutputVersions,
  }: BoardSaving & ProfileAuthority & BoardCommits & BackgroundWrites & DurableCommits,
) {
  const hasDestinationVersion = (
    outputs: readonly Output[],
    versionId: string | undefined,
  ): boolean => Boolean(
    versionId && outputs.some((output) => output.versions.some((v) => v.id === versionId)),
  )

  const destinationVersionText = (
    outputs: readonly Output[],
    versionId: string | undefined,
  ): string => {
    if (!versionId) return ''
    for (const output of outputs) {
      const version = output.versions.find((candidate) => candidate.id === versionId)
      if (version) return version.text
    }
    return ''
  }

  const assertDoneSettlementValid = (
    run: RunRecord,
    outputs: readonly Output[],
    opts?: SettleRunOptions,
  ): void => {
    const versionId = run.producedVersionId
    if (!hasDestinationVersion(outputs, versionId)) {
      throw new Error('Destination Result version was removed before delivery')
    }
    if (opts?.clearResearchJob || run.kind === 'groupDigest') {
      const effectiveText = opts?.finalText !== undefined
        ? opts.finalText
        : destinationVersionText(outputs, versionId)
      if (!effectiveText.trim()) {
        throw new Error(
          run.kind === 'groupDigest'
            ? 'Cannot settle group digest run as done with empty text'
            : 'Cannot settle paid Research run as done with empty answer text',
        )
      }
    }
  }

  const applyClearResearchJobOnDraft = (
    cards: Card[],
    clearJob: SettleRunOptions['clearResearchJob'],
  ): void => {
    if (!clearJob) return
    const card = findDraftItem(cards, (candidate) => candidate.id === clearJob.cardId)
    if (!card || !hasSetting(card, RESEARCH_JOB_SETTING)) return
    if (clearJob.expectedJobId !== undefined && researchJobOf(card)?.id !== clearJob.expectedJobId) return
    setCardEnvelope(card, clearSetting(card, RESEARCH_JOB_SETTING))
  }

  const requiresStrictSettlementTarget = (
    status: RunTerminalStatus,
    targetIdeaId: string | null | undefined,
    opts?: SettleRunOptions,
  ): boolean => (
    opts?.finalText !== undefined
    || opts?.clearResearchJob !== undefined
    || (status === 'done' && targetIdeaId !== undefined && targetIdeaId !== null)
  )

  const validateRunSettlementTarget = (
    run: RunRecord | undefined,
    outputs: readonly Output[],
    runId: string,
    status: RunTerminalStatus,
    targetIdeaId: string | null | undefined,
    opts?: SettleRunOptions,
  ): run is RunRecord => {
    const strictTarget = requiresStrictSettlementTarget(status, targetIdeaId, opts)
    if (!run) {
      if (strictTarget) {
        throw new Error(`Persisted run ${runId} is missing on target Board`)
      }
      return false
    }
    if (run.status !== 'running') {
      if (status === 'done' && run.status !== 'done') {
        throw isRunCutByRestore(run.id)
          ? RUN_CUT_BY_RESTORE_ERROR
          : new Error(`Persisted run ${runId} is not running on target Board`)
      }
      return false
    }
    if (isRunCutByRestore(run.id) && (status !== 'canceled' || opts !== undefined)) {
      throw RUN_CUT_BY_RESTORE_ERROR
    }
    if (strictTarget && !hasDestinationVersion(outputs, run.producedVersionId)) {
      throw new Error('Destination Result version was removed before delivery')
    }
    if (status === 'done') {
      assertDoneSettlementValid(run, outputs, opts)
    }
    return true
  }

  const settleFailedVersion = (
    outputs: Output[],
    run: RunRecord,
    keptText: string | undefined,
  ): void => {
    const versionId = run.producedVersionId
    const chosenBefore = versionChosenBeforeRun.get(run.id)
    for (const [laterRunId, chosenId] of versionChosenBeforeRun) {
      if (chosenId === versionId && chosenBefore) versionChosenBeforeRun.set(laterRunId, chosenBefore)
    }
    for (const output of outputs) {
      const failed = output.versions.find((version) => version.id === versionId)
      if (!failed) continue
      if (keptText) {
        failed.text = keptText
        failed.provisional = true
        failed.provisionalReason = 'failed'
      } else {
        output.versions = output.versions.filter((version) => version.id !== versionId)
      }
      if (output.chosenVersionId !== versionId) continue
      const fallback = versionToGoBackTo(output, chosenBefore)
      if (fallback === undefined) delete output.chosenVersionId
      else output.chosenVersionId = fallback.id
    }
  }

  const mergeToolSteps = (
    existing: readonly RunToolStep[] | undefined,
    incoming: readonly RunToolStep[] | undefined,
  ): RunToolStep[] | undefined => {
    if (!existing?.length && !incoming?.length) return undefined
    const indexByKey = new Map<string, number>()
    const merged: RunToolStep[] = []
    for (const step of [...(existing ?? []), ...(incoming ?? [])]) {
      const key = toolStepKey(step)
      const existingIndex = indexByKey.get(key)
      if (existingIndex === undefined) {
        indexByKey.set(key, merged.length)
        merged.push(step)
      } else {
        const previous = merged[existingIndex]!
        const nextTitle = step.title?.trim()
        const prevTitle = previous.title?.trim()
        if (nextTitle && (!prevTitle || nextTitle.length > prevTitle.length)) {
          merged[existingIndex] = { ...previous, ...step, title: step.title }
        }
      }
    }
    return merged
  }

  const buildRunSettlementEvents = (params: {
    runId: string
    status: RunTerminalStatus
    settled: RunRecord
    message?: string
    emptyResultCardIds: ReadonlySet<string>
    cards: readonly Card[]
    connections: readonly Connection[]
    outputs: readonly Output[]
    deletedConnectionIds?: Set<string>
  }): IntentLogEventDraft[] => {
    const {
      runId,
      status,
      settled,
      message,
      emptyResultCardIds,
      cards,
      connections,
      outputs,
      deletedConnectionIds,
    } = params
    const events: IntentLogEventDraft[] = []
    if (status === 'done') events.push({ type: 'run.completed', runId, data: { run: cloneForLog(settled) } })
    if (status === 'failed') events.push({ type: 'run.failed', runId, data: { run: cloneForLog(settled), message } })
    if (status === 'canceled') events.push({ type: 'run.canceled', runId, data: { run: cloneForLog(settled) } })
    if (settled.kind === 'groupDigest') {
      const at = { cardId: settled.askAiCardId, runId, versionId: settled.producedVersionId }
      if (status === 'done') {
        events.push({ type: 'group.compression.completed', ...at, data: { run: cloneForLog(settled) } })
      }
      if (status === 'failed') {
        events.push({ type: 'group.compression.failed', ...at, data: { run: cloneForLog(settled), message } })
      }
      if (status === 'canceled') {
        events.push({ type: 'group.compression.canceled', ...at, data: { run: cloneForLog(settled) } })
      }
    }
    for (const cardId of emptyResultCardIds) {
      const deletedCard = cards.find((c) => c.id === cardId)
      if (!deletedCard) continue
      const deletedConnections = connections.filter(
        (c) => c.from.cardId === cardId || c.to.cardId === cardId,
      )
      if (deletedConnectionIds) {
        for (const conn of deletedConnections) deletedConnectionIds.add(conn.id)
      }
      const deletedOutputs = outputs.filter((o) => o.resultCardId === cardId)
      events.push({
        type: 'card.deleted',
        cardId,
        data: {
          card: cloneForLog(deletedCard),
          connections: cloneForLog(deletedConnections),
          outputs: cloneForLog(deletedOutputs),
        },
      })
    }
    return events
  }

  const applySettleRunToSavedBoard = (
    board: SavedBoard,
    runId: string,
    status: RunTerminalStatus,
    message?: string,
    targetIdeaId?: string | null,
    opts?: SettleRunOptions,
  ): SavedBoard | null => {
    const run = board.runs.find((r) => r.id === runId)
    if (!validateRunSettlementTarget(run, board.outputs, runId, status, targetIdeaId, opts)) {
      return null
    }
    const existingIntentLog = board.intentLog ?? []
    const latestLogAt = existingIntentLog[existingIntentLog.length - 1]?.at
    const latestBaseAt = latestLogAt && Date.parse(latestLogAt) > Date.parse(board.updatedAt)
      ? latestLogAt
      : board.updatedAt
    const finishedAt = monotonicIsoTimestamp(latestBaseAt)
    const settledToolSteps = opts?.appendToolSteps?.length
      ? mergeToolSteps(run.toolSteps, opts.appendToolSteps)
      : run.toolSteps
    const settled: RunRecord = {
      ...run,
      ...(settledToolSteps !== undefined ? { toolSteps: settledToolSteps } : {}),
      status,
      finishedAt,
      ...(status === 'failed' ? { errorMessage: message } : {}),
    }

    const emptyOutputIds = new Set<string>()
    const emptyResultCardIds = new Set<string>()
    if (status === 'failed' && run.kind !== 'conversation' && opts?.cleanupEmptyResult) {
      for (const output of board.outputs) {
        if (!output.versions.some((v) => v.id === run.producedVersionId)) continue
        const remaining = output.versions.filter((v) => v.id !== run.producedVersionId)
        if (remaining.length === 0) {
          emptyOutputIds.add(output.id)
          emptyResultCardIds.add(output.resultCardId)
        }
      }
    }
    const events = buildRunSettlementEvents({
      runId,
      status,
      settled,
      message,
      emptyResultCardIds,
      cards: board.cards,
      connections: board.connections,
      outputs: board.outputs,
    })

    if (opts?.appendToolSteps?.length) {
      run.toolSteps = settledToolSteps
    }
    if (opts?.conversation) applyConversationProgress(board, run, opts.conversation)
    if (status === 'done' && opts?.finalText !== undefined) {
      visitOutputVersions(board, run.producedVersionId, (version) => {
        version.text = opts.finalText!
      })
    } else if (status === 'failed' && run.kind !== 'conversation') {
      settleFailedVersion(board.outputs, run, opts?.keptText)
      if (emptyOutputIds.size > 0) {
        board.outputs = board.outputs.filter((o) => !emptyOutputIds.has(o.id))
        board.cards = board.cards.filter((c) => !emptyResultCardIds.has(c.id))
        board.connections = board.connections.filter(
          (c) => !emptyResultCardIds.has(c.from.cardId) && !emptyResultCardIds.has(c.to.cardId),
        )
        if (board.highlights) {
          board.highlights = board.highlights.filter((h) => !emptyResultCardIds.has(h.cardId))
        }
      }
    } else if (status === 'canceled' || status === 'failed') {
      visitOutputVersions(board, run.producedVersionId, (version) => {
        if (status === 'canceled' && opts?.finalText !== undefined && (opts.finalText.length > 0 || version.text.length === 0)) {
          version.text = opts.finalText
        }
        version.provisional = true
        version.provisionalReason = status === 'failed' ? 'failed' : 'canceled'
        if (run.kind === 'conversation') {
          if (status === 'failed') version.provisionalMessage = message
          version.transcript = (version.transcript ?? []).map((m) => ({ ...m, streaming: false }))
        } else {
          delete version.provisionalMessage
        }
      })
    }
    applyClearResearchJobOnDraft(board.cards, opts?.clearResearchJob)
    run.status = status
    run.finishedAt = finishedAt
    if (status === 'failed') run.errorMessage = message
    board.updatedAt = finishedAt
    const stamped = events.length
      ? stampIntentEvents(events, {
          commitId: newId('commit'),
          actorId: packagedProfilePersistence() ? requirePackagedIntentActorId() : getActorId(),
          clientTxnId: newId('txn'),
          at: finishedAt,
          ideaId: targetIdeaId ?? undefined,
          retainedEvents: existingIntentLog,
        })
      : []
    const intentLog = stamped.length ? [...existingIntentLog, ...stamped] : existingIntentLog
    return { ...board, intentLog }
  }

  const settleRun = (
    runId: string,
    status: RunTerminalStatus,
    message?: string,
    targetIdeaId?: string | null,
    opts?: SettleRunOptions,
  ): Promise<void> => {
    const originatingIdeaId = targetIdeaId === undefined ? get().currentIdeaId : targetIdeaId
    const requirePersisted = requiresStrictSettlementTarget(status, targetIdeaId, opts)
    let attemptedAuthorityReconcile = false
    const endRunCutByRestore = (error: unknown): Promise<void> => {
      if (error !== RUN_CUT_BY_RESTORE_ERROR) throw error
      return settleRun(runId, 'canceled', undefined, targetIdeaId).then(() => {
        if (status === 'done' && requirePersisted) throw error
      })
    }
    const executeSettlementAttempt = (resolvedTargetIdeaId: string | null | undefined): Promise<void> => {
      const effectiveIdeaId = resolvedTargetIdeaId === undefined ? get().currentIdeaId : resolvedTargetIdeaId
      if (effectiveIdeaId) {
        cancelBackgroundChunkFlushTimer(effectiveIdeaId)
        if (pendingBackgroundVersionChunks.has(effectiveIdeaId)) {
          void flushBufferedBackgroundChunksForIdea(effectiveIdeaId)
        }
      }
      return mutateTargetIdeaBoard(
        resolvedTargetIdeaId,
        (holdingIdeaLock = false) => {
          if (shouldDeferForBoardAuthority(effectiveIdeaId, !attemptedAuthorityReconcile)) {
            throw BOARD_REPLACEMENT_DEFERRED_ERROR
          }
          const run = get().graph().runById(runId)
          if (!validateRunSettlementTarget(run, get().outputs, runId, status, resolvedTargetIdeaId, opts)) {
            return
          }
          if (requirePersisted && !profileMutationAdmitted()) {
            throw new Error('Board mutation admission is closed for run settlement')
          }
          const finishedAt = new Date().toISOString()
          const settledToolSteps = opts?.appendToolSteps?.length
            ? mergeToolSteps(run.toolSteps, opts.appendToolSteps)
            : run.toolSteps
          const settled: RunRecord = {
            ...run,
            ...(settledToolSteps !== undefined ? { toolSteps: settledToolSteps } : {}),
            status,
            finishedAt,
            ...(status === 'failed' ? { errorMessage: message } : {}),
          }

          const emptyOutputIds = new Set<string>()
          const emptyResultCardIds = new Set<string>()
          const deletedConnectionIds = new Set<string>()
          if (status === 'failed' && run.kind !== 'conversation' && opts?.cleanupEmptyResult) {
            for (const output of get().outputs) {
              if (!output.versions.some((v) => v.id === run.producedVersionId)) continue
              const remaining = output.versions.filter((v) => v.id !== run.producedVersionId)
              if (remaining.length === 0) {
                emptyOutputIds.add(output.id)
                emptyResultCardIds.add(output.resultCardId)
              }
            }
          }
          const events = buildRunSettlementEvents({
            runId,
            status,
            settled,
            message,
            emptyResultCardIds,
            cards: get().cards,
            connections: get().connections,
            outputs: get().outputs,
            deletedConnectionIds,
          })

          const applySettlementDraft = (draft: BoardCommitState) => {
            const written = opts?.conversation && draft.runs.find((candidate) => candidate.id === runId)
            if (written) applyConversationProgress(draft, written, opts!.conversation!)
            if (status === 'done' && opts?.finalText !== undefined) {
              visitOutputVersions(draft, run.producedVersionId, (version) => {
                version.text = opts.finalText!
              })
            } else if (status === 'failed' && run.kind !== 'conversation') {
              settleFailedVersion(draft.outputs, run, opts?.keptText)
              if (emptyOutputIds.size > 0) {
                draft.outputs = draft.outputs.filter((o) => !emptyOutputIds.has(o.id))
                draft.cards = draft.cards.filter((c) => !emptyResultCardIds.has(c.id))
                draft.connections = draft.connections.filter(
                  (c) => !emptyResultCardIds.has(c.from.cardId) && !emptyResultCardIds.has(c.to.cardId),
                )
                draft.highlights = draft.highlights.filter((h) => !emptyResultCardIds.has(h.cardId))
              }
            } else if (status === 'canceled' || status === 'failed') {
              visitOutputVersions(draft, run.producedVersionId, (version) => {
                if (status === 'canceled' && opts?.finalText !== undefined && (opts.finalText.length > 0 || version.text.length === 0)) {
                  version.text = opts.finalText
                }
                version.provisional = true
                version.provisionalReason = status === 'failed' ? 'failed' : 'canceled'
                if (run.kind === 'conversation') {
                  if (status === 'failed') version.provisionalMessage = message
                  version.transcript = (version.transcript ?? []).map((m) => ({ ...m, streaming: false }))
                } else {
                  delete version.provisionalMessage
                }
              })
            }
            applyClearResearchJobOnDraft(draft.cards, opts?.clearResearchJob)
            const target = findDraftItem(draft.runs, (r) => r.id === runId)
            if (!target) return
            if (opts?.appendToolSteps?.length) {
              target.toolSteps = mergeToolSteps(target.toolSteps, opts.appendToolSteps)
            }
            target.status = status
            target.finishedAt = finishedAt
            if (status === 'failed') target.errorMessage = message
          }

          const cleanupDeletedSelection = () => {
            if (emptyResultCardIds.size === 0) return
            set((s) => {
              const selectionDeleted =
                (s.selection?.kind === 'card' && emptyResultCardIds.has(s.selection.id))
                || (s.selection?.kind === 'connection' && deletedConnectionIds.has(s.selection.id))
              const editorDeleted =
                s.connectionEditorId !== null && deletedConnectionIds.has(s.connectionEditorId)
              return {
                ...(selectionDeleted ? { selection: null } : {}),
                selectedCardIds: s.selectedCardIds.filter((cardId) => !emptyResultCardIds.has(cardId)),
                ...(editorDeleted ? { connectionEditorId: null } : {}),
              }
            })
          }

          const hasDurableBackend = Boolean(
            packagedProfilePersistence() || (get().hydrated && get().currentIdeaId),
          )
          const label = status === 'done' ? 'Finish run' : status === 'failed' ? 'Fail run' : 'Cancel run'
          const historyMode = run.triggeredBy?.kind === 'agent' ? 'external' : 'ending'
          if (requirePersisted && hasDurableBackend) {
            return persistCandidateCommitDurably(
              label,
              applySettlementDraft,
              () => {
                const liveRun = get().graph().runById(runId) ?? run
                const liveSettledToolSteps = opts?.appendToolSteps?.length
                  ? mergeToolSteps(liveRun.toolSteps, opts.appendToolSteps)
                  : liveRun.toolSteps
                const liveSettled: RunRecord = {
                  ...liveRun,
                  ...(liveSettledToolSteps !== undefined ? { toolSteps: liveSettledToolSteps } : {}),
                  status,
                  finishedAt,
                  ...(status === 'failed' ? { errorMessage: message } : {}),
                }
                return buildRunSettlementEvents({
                  runId,
                  status,
                  settled: liveSettled,
                  message,
                  emptyResultCardIds,
                  cards: get().cards,
                  connections: get().connections,
                  outputs: get().outputs,
                  deletedConnectionIds,
                })
              },
              historyMode,
              {
                validate: () => {
                  const liveRun = get().graph().runById(runId)
                  if (!validateRunSettlementTarget(liveRun, get().outputs, runId, status, resolvedTargetIdeaId, opts)) {
                    throw new Error(`Persisted run ${runId} is no longer valid for settlement`)
                  }
                },
                afterCommit: cleanupDeletedSelection,
                holdingIdeaLock,
                deferOnReplacement: true,
                allowAuthorityReconcile: () => !attemptedAuthorityReconcile,
                reconcileBackground: (() => {
                  let alreadySatisfied = false
                  return {
                    mutateSaved: (board: SavedBoard) => {
                      alreadySatisfied = false
                      const existingRun = board.runs.find((candidate) => candidate.id === runId)
                      const jobCleared = !opts?.clearResearchJob
                        || researchJobOf(board.cards.find((c) => c.id === opts.clearResearchJob!.cardId))?.id !== opts.clearResearchJob.expectedJobId
                      const textMatches = status !== 'done'
                        || opts?.finalText === undefined
                        || (existingRun !== undefined && destinationVersionText(board.outputs, existingRun.producedVersionId) === opts.finalText)
                      if (existingRun?.status === status && jobCleared && textMatches) {
                        alreadySatisfied = true
                        return null
                      }
                      return applySettleRunToSavedBoard(
                        board,
                        runId,
                        status,
                        message,
                        resolvedTargetIdeaId,
                        opts,
                      )
                    },
                    isAlreadySatisfied: () => alreadySatisfied,
                  }
                })(),
              },
            ).then((commitResult) => {
              if (commitResult.commitId === null && !commitResult.changed) {
                throw new Error(`Could not commit run ${runId} settlement onto active Board`)
              }
            })
          }

          const commitResult = commit(label, applySettlementDraft, events, historyMode)
          if (requirePersisted && commitResult.commitId === null && !commitResult.changed) {
            throw new Error(`Could not commit run ${runId} settlement onto active Board`)
          }
          cleanupDeletedSelection()
        },
        (board) => applySettleRunToSavedBoard(board, runId, status, message, resolvedTargetIdeaId, opts),
        true,
        requirePersisted,
        true,
        () => !attemptedAuthorityReconcile,
      )
    }

    const executeSettleRunWithReplacementWait = async (
      attemptStart: number,
    ): Promise<void> => {
      const targetForRetry = targetIdeaId === undefined ? originatingIdeaId : targetIdeaId
      for (let attempt = attemptStart; attempt < 8; attempt += 1) {
        if (shouldDeferForBoardAuthority(targetForRetry, !attemptedAuthorityReconcile)) {
          if (await waitForBoardReplacementsToSettle(targetForRetry, !attemptedAuthorityReconcile)) {
            attemptedAuthorityReconcile = true
          }
        }
        try {
          await executeSettlementAttempt(targetForRetry)
          return
        } catch (error) {
          if (error === BOARD_REPLACEMENT_DEFERRED_ERROR) {
            continue
          }
          return endRunCutByRestore(error)
        }
      }
      throw new Error(`Run ${runId} settlement could not complete during repeated Board replacements`)
    }

    if (shouldDeferForBoardAuthority(originatingIdeaId, !attemptedAuthorityReconcile)) {
      return executeSettleRunWithReplacementWait(0)
    }
    try {
      return executeSettlementAttempt(targetIdeaId).catch((error) => {
        if (error === BOARD_REPLACEMENT_DEFERRED_ERROR) {
          return executeSettleRunWithReplacementWait(1)
        }
        return endRunCutByRestore(error)
      })
    } catch (error) {
      if (error === BOARD_REPLACEMENT_DEFERRED_ERROR) {
        return executeSettleRunWithReplacementWait(1)
      }
      return Promise.reject(error)
    }
  }

  return {
    settleRun: (...args: Parameters<typeof settleRun>): Promise<void> => {
      const settled = settleRun(...args)
      void settled.then(() => { versionChosenBeforeRun.delete(args[0]) }, () => {})
      return settled
    },
  }
}

export type RunSettlement = ReturnType<typeof createRunSettlement>
