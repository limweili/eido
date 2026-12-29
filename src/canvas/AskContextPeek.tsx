import { useMemo } from 'react'
import { useGraph } from '../graph/store'
import { DEFAULT_MODEL_SLUGS } from '../brain/models'
import { activeVersion, readAskV3State, roomParticipants } from '../brain/askMode'
import {
  askPromptBoard, roomBudget, compileAnswerContext, compileChatContext,
  compileDebateSharedContext, resolveAnswerTask,
} from '../brain/askV3Prompt'
import { resolveCardAiSettings, resolveRoomAiSettings } from '../brain/cardAiSettings'
import { useOpenRouterCatalog } from '../brain/openRouterCatalog'
import { publicChatHistory } from '../brain/askOutput'
import { cardText } from '../graph/graphHelpers'
import type { SavedBoard } from '../graph/types'
import { ContextPeek, type LiveAskContext } from './ContextPeek'
import { useBoardSnapshot } from './graphSelectors'
import { effectiveCardReach } from '../brain/agenticRun'

type AskContextPeekProps = {
  askAiCardId: string
  activeDraft?: string
  replyTo?: import('../brain/roomReplies').RoomReply
  onClose: () => void
}

export function AskContextPeek({ askAiCardId, activeDraft = '', replyTo, onClose }: AskContextPeekProps) {
  const baseSettings = useGraph((state) => state.settings)
  const onReorder = useGraph((state) => state.reorderContextItems)
  const board = useBoardSnapshot()
  const catalog = useOpenRouterCatalog()
  const card = board.cards.find((candidate) => candidate.id === askAiCardId)
  const settings = useMemo(() => resolveCardAiSettings(card, baseSettings), [card, baseSettings])
  const { model, provider } = settings
  const pinnedModels = settings.recommendedModelCatalog ?? DEFAULT_MODEL_SLUGS
  const previewBoard = useMemo<SavedBoard>(
    () => askPromptBoard(board, baseSettings),
    [board, baseSettings],
  )
  const askState = useMemo(
    () => readAskV3State(card?.meta, {
      primaryModel: model,
      pinnedModels,
      savedModels: settings.models,
      provider,
    }),
    [card?.meta, model, pinnedModels, settings.models, provider],
  )
  const participants = useMemo(
    () => card ? roomParticipants(board, card, askState, model).map(participant => {
      const resolved = resolveRoomAiSettings(card, baseSettings, participant)
      return { ...participant, model: resolved.model, provider: resolved.provider }
    }) : [],
    [board, card, askState, model, baseSettings],
  )
  const mode = participants.length > 1 ? 'debate'
    : askState.mode !== 'answer' || (activeDraft.trim() && activeVersion(askState)?.messages.length)
      ? 'chat' : 'answer'
  const reach = effectiveCardReach(card, { provider, linkupKeyPresent: useGraph((s) => s.linkupKeyPresent) })
  const storedTask = card && activeVersion(askState)?.messages.length !== 0 ? cardText(card) : ''
  const compiled = useMemo(() => {
    const budgetSettings = { provider, compactionMode: settings.compactionMode }
    if (mode === 'debate') {
      return compileDebateSharedContext(
        previewBoard,
        askAiCardId,
        participants,
        roomBudget(participants, budgetSettings, reach),
      )
    }
    const budget = roomBudget([participants[0] ?? model], budgetSettings, reach)
    if (mode === 'chat') return compileChatContext(previewBoard, askAiCardId, budget)
    const task = resolveAnswerTask(askState, activeDraft, storedTask)
    return compileAnswerContext(previewBoard, askAiCardId, task, budget)
  }, [catalog, previewBoard, askAiCardId, askState, participants, model, provider, mode, reach, settings.compactionMode, activeDraft, storedTask])
  const live = useMemo<LiveAskContext>(
    () => ({
      board: previewBoard,
      askAiCardId,
      state: { ...askState, mode, chatMessages: publicChatHistory(askState, previewBoard, participants) },
      participants,
      activeDraft, replyTo,
      model,
      systemPrompt: settings.systemPrompt ?? '',
    }),
    [previewBoard, askAiCardId, askState, participants, mode, activeDraft, replyTo, model, settings.systemPrompt],
  )

  return (
    <ContextPeek
      compiled={compiled}
      askAiCardId={askAiCardId}
      live={live}
      onReorder={onReorder}
      onClose={onClose}
    />
  )
}
