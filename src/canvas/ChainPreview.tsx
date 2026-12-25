import { Check, Globe, X } from 'lucide-react'
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { cardUsesPaidResearch } from '../brain/agenticRun'
import type { AiProvider } from '../brain/aiProviderTypes'
import {
  chainRunPreview,
  reusedUpstreamCount,
  type ChainStepStatus,
} from '../brain/chainStaleness'
import { gatherConnectedThoughtWithCachedSummaries } from '../brain/contextCompaction'
import { budgetFor } from '../brain/modelWindows'
import { formatResearchTotalUsd, researchDepthOf } from '../brain/researchDepth'
import {
  buildApprovedPaidPlan,
  type ApprovedPaidPlan,
  type ChainApprovedPaidPlan,
} from '../brain/runEngine'
import { cardById, cardLabel, resultCardFor } from '../graph/graphHelpers'
import { useGraph } from '../graph/store'
import { DEFAULT_COMPACTION_MODE, type Card, type SavedBoard } from '../graph/types'
import { cardAiProvider, askAiSettingsForBoard } from '../brain/cardAiSettings'
import {
  chainConfirmAllLabel,
  chainConfirmRunLabel,
  chainResearchSummaryLabel,
  chainRunAllLabel,
  chainRunPrimaryLabel,
  chainSourceChangedLabel,
  chainStepWillRunStatus,
  contextFit,
  words,
} from '../shared/words'
import { ModalShell, useOverlayContract } from '../ui/overlays'
import {
  Button,
  IconButton,
  Segmented,
  Tooltip,
  useFloatingPortalDestination,
} from '../ui/primitives'
import {
  clearChainPreviewHighlight,
  setChainPreviewHighlight,
  setChainPreviewHoveredCard,
  useChainPreviewHoveredCardId,
  type ChainPreviewCardRole,
} from './chainPreviewHighlight'
import { useBoardSnapshot } from './graphSelectors'

export const CHAIN_RESEARCH_DEPTHS = [
  { value: 'S', label: words.researchDepthS, cost: words.researchDepthSHint },
  { value: 'M', label: words.researchDepthM, cost: words.researchDepthMHint },
  { value: 'L', label: words.researchDepthL, cost: words.researchDepthLHint },
  { value: 'XL', label: words.researchDepthXL, cost: words.researchDepthXLHint },
] as const

export type ChainResearchDepthChoice = (typeof CHAIN_RESEARCH_DEPTHS)[number]['value']

export function approvedPaidPlanFor(
  mode: 'normal' | 'everything',
  cards: readonly Card[],
  provider: AiProvider = 'openrouter',
  depthOverride?: Readonly<{ cardId: string; depth: ChainResearchDepthChoice }>,
): ApprovedPaidPlan {
  return {
    mode,
    steps: cards.map((card) => ({
      cardId: card.id,
      depth:
        depthOverride && depthOverride.cardId === card.id
          ? depthOverride.depth
          : researchDepthOf(card),
      provider: cardAiProvider(card, { provider }),
    })),
  }
}

export function paidResearchPlanSignature(
  mode: 'normal' | 'everything',
  cards: readonly Card[],
  provider: AiProvider = 'openrouter',
  depthOverride?: Readonly<{ cardId: string; depth: ChainResearchDepthChoice }>,
): string {
  return JSON.stringify(approvedPaidPlanFor(mode, cards, provider, depthOverride))
}

type ChainPreviewProps = {
  targetAskAiCardId: string
  mode: 'gate' | 'peek'
  anchorRef?: RefObject<HTMLElement | null>
  returnFocusRef?: RefObject<HTMLElement | null>
  ignoreOutsideRefs?: readonly RefObject<HTMLElement | null>[]
  onRun: (
    everything: boolean,
    approvedPaidPlan: ChainApprovedPaidPlan,
  ) => void
  onClose: () => void
}

type PopoverPlacement = Readonly<{
  left: number
  top: number
  maxHeight: number
}>

const POPOVER_WIDTH = 300
const NARROW_VIEWPORT_WIDTH = 720
const POPOVER_GAP = 12
const VIEWPORT_INSET = 12
const MIN_POPOVER_HEIGHT = 200
const MIN_POPOVER_HEIGHT_SINGLE_RESEARCH = 340
const MIN_POPOVER_HEIGHT_MULTI_RESEARCH = 380

function minPopoverHeightFor(paidStepCount: number): number {
  if (paidStepCount >= 2) return MIN_POPOVER_HEIGHT_MULTI_RESEARCH
  if (paidStepCount === 1) return MIN_POPOVER_HEIGHT_SINGLE_RESEARCH
  return MIN_POPOVER_HEIGHT
}

function tokenPixels(name: string): number {
  if (typeof window === 'undefined') return 0
  return Number.parseFloat(
    window.getComputedStyle(document.documentElement).getPropertyValue(name),
  ) || 0
}

function resolveAnchorElement(
  anchorRef: RefObject<HTMLElement | null> | undefined,
  targetAskAiCardId: string,
): HTMLElement | null {
  if (anchorRef?.current?.isConnected) return anchorRef.current
  if (typeof document === 'undefined' || typeof CSS === 'undefined' || typeof CSS.escape !== 'function') {
    return anchorRef?.current ?? null
  }
  const escaped = CSS.escape(targetAskAiCardId)
  return (
    document.querySelector<HTMLElement>(`.react-flow__node[data-id="${escaped}"] > .card`)
    ?? document.querySelector<HTMLElement>(`.react-flow__node[data-id="${escaped}"]`)
  )
}

function placementsEqual(
  left: PopoverPlacement | null,
  right: PopoverPlacement | null,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.left === right.left && left.top === right.top && left.maxHeight === right.maxHeight
}

function isCardElementVisibleInViewport(
  cardId: string,
  viewportWidth: number,
  viewportHeight: number,
  boundaryTop: number,
): boolean {
  const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(cardId)}"]`)
  if (!node) return false
  const rect = node.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  return (
    rect.right > 0
    && rect.left < viewportWidth
    && rect.bottom > boundaryTop
    && rect.top < viewportHeight
  )
}

function computePopoverPlacement(
  anchor: HTMLElement | null,
  layer: HTMLElement | null,
  mode: 'gate' | 'peek',
  stepCardIds: readonly string[],
  minHeight: number = MIN_POPOVER_HEIGHT,
): PopoverPlacement | null {
  if (!anchor || typeof window === 'undefined') return null
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight
  if (viewportWidth < NARROW_VIEWPORT_WIDTH) return null

  const anchorRect = anchor.getBoundingClientRect()
  if (anchorRect.width <= 0 || anchorRect.height <= 0) return null

  const boundaryTop = tokenPixels('--e-topbar-height') + VIEWPORT_INSET
  const anchorVisible =
    anchorRect.right > 0
    && anchorRect.left < viewportWidth
    && anchorRect.bottom > boundaryTop
    && anchorRect.top < viewportHeight
  if (!anchorVisible) return null

  const availableViewportHeight = viewportHeight - boundaryTop - VIEWPORT_INSET
  if (availableViewportHeight < minHeight) return null

  const maxHeight = availableViewportHeight
  const measuredHeight = layer?.getBoundingClientRect().height || Math.max(240, minHeight)
  const popoverHeight = Math.min(measuredHeight, maxHeight)
  const rightFits = viewportWidth - VIEWPORT_INSET - (anchorRect.right + POPOVER_GAP) >= POPOVER_WIDTH
  const leftFits = anchorRect.left - POPOVER_GAP - VIEWPORT_INSET >= POPOVER_WIDTH

  if (mode === 'gate' && !rightFits && !leftFits) {
    const hasOffscreenStep = stepCardIds.some(
      (cardId) => !isCardElementVisibleInViewport(cardId, viewportWidth, viewportHeight, boundaryTop),
    )
    if (hasOffscreenStep) return null
  }

  const maxLeft = Math.max(VIEWPORT_INSET, viewportWidth - VIEWPORT_INSET - POPOVER_WIDTH)
  const maxTop = Math.max(boundaryTop, viewportHeight - VIEWPORT_INSET - popoverHeight)

  if (rightFits) {
    return {
      left: anchorRect.right + POPOVER_GAP,
      top: Math.max(boundaryTop, Math.min(anchorRect.top, maxTop)),
      maxHeight,
    }
  }
  if (leftFits) {
    return {
      left: anchorRect.left - POPOVER_GAP - POPOVER_WIDTH,
      top: Math.max(boundaryTop, Math.min(anchorRect.top, maxTop)),
      maxHeight,
    }
  }

  const belowTop = Math.max(boundaryTop, anchorRect.bottom + POPOVER_GAP)
  const spaceBelow = Math.min(maxHeight, viewportHeight - VIEWPORT_INSET - belowTop)
  if (spaceBelow >= minHeight) {
    return {
      left: Math.max(VIEWPORT_INSET, Math.min(anchorRect.left, maxLeft)),
      top: belowTop,
      maxHeight: spaceBelow,
    }
  }

  const spaceAbove = Math.min(maxHeight, anchorRect.top - POPOVER_GAP - boundaryTop)
  if (spaceAbove >= minHeight) {
    return {
      left: Math.max(VIEWPORT_INSET, Math.min(anchorRect.left, maxLeft)),
      top: Math.max(boundaryTop, anchorRect.top - POPOVER_GAP - Math.min(popoverHeight, spaceAbove)),
      maxHeight: spaceAbove,
    }
  }

  return null
}

function stepSubline(status: ChainStepStatus, isTarget: boolean): string | null {
  if (status.reason === 'research-reused') {
    return `${words.chainResearchLabel} · ${words.chainResearchReused}`
  }
  if (!status.willRun || isTarget) return null
  if (status.reason === 'source-changed') {
    const changedLabel = status.changedSourceLabels?.[0]
    if (changedLabel) return chainSourceChangedLabel(changedLabel)
    if (status.modelChanged) return words.chainReasonModelChanged
    return words.chainReasonInputChanged
  }
  if (status.reason === 'never-ran') return words.chainReasonNeverRan
  return null
}

export function ChainPreview({
  targetAskAiCardId,
  mode,
  anchorRef,
  returnFocusRef,
  ignoreOutsideRefs,
  onRun,
  onClose,
}: ChainPreviewProps) {
  const titleId = `e-chain-preview-${useId().replace(/:/g, '')}`
  const [modalOpen, setModalOpen] = useState(true)
  const pendingRunRef = useRef<{
    everything: boolean
    approvedPaidPlan: ChainApprovedPaidPlan
  } | null>(null)
  const popoverRef = useRef<HTMLElement | null>(null)
  const dismissedByOutsideRef = useRef(false)
  const portalDestination = useFloatingPortalDestination()
  const board = useBoardSnapshot()
  const currentIdeaId = useGraph((state) => state.currentIdeaId)
  const settings = useGraph((state) => state.settings)
  const linkupKeyPresent = useGraph((state) => state.linkupKeyPresent)
  const setCardResearchDepth = useGraph((state) => state.setCardResearchDepth)
  const hoveredCardId = useChainPreviewHoveredCardId()
  const provider = settings.provider ?? 'openrouter'
  const paidResearch = useMemo(
    () => ({
      provider: settings.provider,
      linkupKey: settings.linkupKey,
      linkupKeyPresent,
    }),
    [linkupKeyPresent, settings.linkupKey, settings.provider],
  )

  const statuses = useMemo(
    () => chainRunPreview(board, targetAskAiCardId, paidResearch),
    [board, paidResearch, targetAskAiCardId],
  )
  const stepCardIds = useMemo(() => statuses.map((status) => status.step.cardId), [statuses])
  const willRun = useMemo(() => statuses.filter((status) => status.willRun), [statuses])
  const reusedCount = reusedUpstreamCount(statuses)
  const allFresh = willRun.length === 0

  const runningResearchCards = useMemo(
    () =>
      willRun
        .map((status) => cardById(board, status.step.cardId))
        .filter((card): card is Card => cardUsesPaidResearch(card, paidResearch)),
    [board, paidResearch, willRun],
  )
  const allResearchCards = useMemo(
    () =>
      statuses
        .map((status) => cardById(board, status.step.cardId))
        .filter((card): card is Card => cardUsesPaidResearch(card, paidResearch)),
    [board, paidResearch, statuses],
  )
  const maxPaidResearchCount = Math.max(
    runningResearchCards.length,
    reusedCount > 0 ? allResearchCards.length : 0,
  )
  const minPopoverHeight = minPopoverHeightFor(maxPaidResearchCount)

  const [placement, setPlacement] = useState<PopoverPlacement | null>(() =>
    computePopoverPlacement(
      resolveAnchorElement(anchorRef, targetAskAiCardId),
      null,
      mode,
      stepCardIds,
      minPopoverHeight,
    ),
  )
  const lastPopoverPlacementRef = useRef<PopoverPlacement | null>(placement)
  if (placement) lastPopoverPlacementRef.current = placement

  const [surface, setSurface] = useState<'popover' | 'modal'>(() =>
    placement && portalDestination ? 'popover' : 'modal',
  )

  const recomputePlacement = useCallback(() => {
    const next = computePopoverPlacement(
      resolveAnchorElement(anchorRef, targetAskAiCardId),
      popoverRef.current,
      mode,
      stepCardIds,
      minPopoverHeight,
    )
    setPlacement((current) => (placementsEqual(current, next) ? current : next))
  }, [anchorRef, minPopoverHeight, mode, stepCardIds, targetAskAiCardId])

  const activePlacement = placement ?? lastPopoverPlacementRef.current
  const usePopover = surface === 'popover' && Boolean(activePlacement && portalDestination)

  const popoverOverlay = useOverlayContract({
    active: usePopover,
    interactive: usePopover,
    modal: false,
    dismissOnEscape: true,
    dismissOnBackdrop: false,
    preventScroll: true,
    initialFocusRef: popoverRef,
    returnFocusRef,
    shouldReturnFocus: () => !dismissedByOutsideRef.current,
    onDismiss: () => {
      dismissedByOutsideRef.current = false
      clearChainPreviewHighlight(targetAskAiCardId)
      onClose()
    },
  })
  const isTopmostRef = useRef(popoverOverlay.isTopmost)
  isTopmostRef.current = popoverOverlay.isTopmost

  const desiredSurface: 'popover' | 'modal' =
    placement && portalDestination ? 'popover' : 'modal'
  const surfaceCoveredByModal =
    surface === 'popover'
      ? popoverOverlay.isCoveredByModal
      : popoverOverlay.activeModalCount > 1

  useLayoutEffect(() => {
    if (surfaceCoveredByModal || !modalOpen) return
    if (surface !== desiredSurface) {
      setSurface(desiredSurface)
    }
  }, [desiredSurface, modalOpen, surface, surfaceCoveredByModal])

  const previewBoard = useMemo<SavedBoard>(
    () => ({
      ...board,
      aiSettings: {
        model: settings.model,
        models: settings.models,
        providerModels: settings.providerModels,
        reasoningEffort: settings.reasoningEffort ?? 'medium',
        provider: settings.provider ?? 'openrouter',
        systemPrompt: settings.systemPrompt,
        compactionMode: settings.compactionMode ?? DEFAULT_COMPACTION_MODE,
      },
    }),
    [
      board,
      settings.model,
      settings.models,
      settings.providerModels,
      settings.reasoningEffort,
      settings.provider,
      settings.systemPrompt,
      settings.compactionMode,
    ],
  )

  const targetFit = useMemo(() => {
    const targetCard = previewBoard.cards.find((card) => card.id === targetAskAiCardId)
    if (!targetCard) return null
    const { model, provider } = askAiSettingsForBoard(previewBoard, targetCard)
    const compiled = gatherConnectedThoughtWithCachedSummaries(previewBoard, targetAskAiCardId, {
      budgetTokens: budgetFor(model, provider),
      mode: settings.compactionMode ?? DEFAULT_COMPACTION_MODE,
    })
    let compacted = 0
    let pending = 0
    let omitted = 0
    for (const entry of compiled.preview.context) {
      if (entry.budgetStatus === 'compacted') compacted += 1
      else if (entry.budgetStatus === 'will-compact') pending += 1
      else if (entry.budgetStatus === 'dropped') omitted += 1
    }
    const label = contextFit(compacted, omitted, pending)
    if (!label) return null
    const settled = compacted && omitted
      ? words.compactionMarkerBoth
      : compacted
        ? words.compactionCompactedMarker
        : omitted
          ? words.compactionDroppedMarker
          : ''
    const description = [settled, pending ? words.compactionPendingMarker : '']
      .filter(Boolean)
      .join(' ')
    return { label, description }
  }, [previewBoard, settings.compactionMode, targetAskAiCardId])

  const normalResearchSignature = useMemo(
    () => paidResearchPlanSignature('normal', runningResearchCards, provider),
    [provider, runningResearchCards],
  )
  const allResearchSignature = useMemo(
    () => paidResearchPlanSignature('everything', allResearchCards, provider),
    [allResearchCards, provider],
  )
  const [confirmedSignature, setConfirmedSignature] = useState<string | null>(
    () => normalResearchSignature,
  )
  const [reconfirmNormalSignature, setReconfirmNormalSignature] = useState<string | null>(null)

  const isRunAllPending =
    reusedCount > 0
    && allResearchCards.length > 0
    && confirmedSignature === allResearchSignature
  const isNormalReconfirmArmed =
    !isRunAllPending
    && runningResearchCards.length > 0
    && confirmedSignature === normalResearchSignature
    && reconfirmNormalSignature === normalResearchSignature

  const displayedStatuses = useMemo(
    () =>
      isRunAllPending
        ? statuses.map((status) => ({
            ...status,
            willRun: true,
            reason:
              status.reason === 'research-reused' || status.reason === 'fresh'
                ? ('target-rerun' as const)
                : status.reason,
          }))
        : statuses,
    [isRunAllPending, statuses],
  )
  const displayedWillRun = useMemo(
    () => displayedStatuses.filter((status) => status.willRun),
    [displayedStatuses],
  )
  const shownResearchCards = isRunAllPending
    ? allResearchCards
    : runningResearchCards

  useLayoutEffect(() => {
    if (!usePopover) {
      clearChainPreviewHighlight(targetAskAiCardId)
      return
    }
    const roleMap = new Map<string, ChainPreviewCardRole>()
    const keptSourceIds = new Set<string>()
    let runCounter = 0
    for (const status of displayedStatuses) {
      if (status.willRun) {
        runCounter += 1
        roleMap.set(status.step.cardId, { kind: 'run', stepNumber: runCounter })
      } else {
        roleMap.set(status.step.cardId, { kind: 'kept' })
        keptSourceIds.add(status.step.cardId)
        const resultCard = resultCardFor(board, status.step.cardId)
        if (resultCard) keptSourceIds.add(resultCard.id)
      }
    }
    setChainPreviewHighlight(targetAskAiCardId, roleMap, keptSourceIds)
    return () => clearChainPreviewHighlight(targetAskAiCardId)
  }, [board, displayedStatuses, targetAskAiCardId, usePopover])

  useLayoutEffect(() => {
    recomputePlacement()
    const anchor = resolveAnchorElement(anchorRef, targetAskAiCardId)
    if (!anchor) return

    const onPointerDown = (event: PointerEvent) => {
      if (!usePopover || !isTopmostRef.current) return
      const target = event.target
      if (!(target instanceof Node)) return
      if (
        popoverRef.current?.contains(target)
        || returnFocusRef?.current?.contains(target)
        || ignoreOutsideRefs?.some((ref) => ref.current?.contains(target))
      ) return
      dismissedByOutsideRef.current = true
      clearChainPreviewHighlight(targetAskAiCardId)
      onClose()
    }

    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', recomputePlacement)
    window.addEventListener('scroll', recomputePlacement, true)

    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(recomputePlacement)
    resizeObserver?.observe(anchor)
    if (popoverRef.current) resizeObserver?.observe(popoverRef.current)

    const mutationObserver =
      typeof MutationObserver === 'undefined' ? null : new MutationObserver(recomputePlacement)
    let ancestor: HTMLElement | null = anchor.parentElement
    while (ancestor) {
      mutationObserver?.observe(ancestor, {
        attributes: true,
        attributeFilter: ['class', 'style'],
      })
      ancestor = ancestor.parentElement
    }

    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('resize', recomputePlacement)
      window.removeEventListener('scroll', recomputePlacement, true)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
    }
  }, [
    anchorRef,
    ignoreOutsideRefs,
    onClose,
    recomputePlacement,
    returnFocusRef,
    targetAskAiCardId,
    usePopover,
  ])

  const closePreview = () => {
    clearChainPreviewHighlight(targetAskAiCardId)
    if (usePopover) {
      dismissedByOutsideRef.current = false
      onClose()
    } else {
      setModalOpen(false)
    }
  }

  const cancelRunAll = () => {
    setConfirmedSignature(normalResearchSignature)
    setReconfirmNormalSignature(null)
  }

  const requestRun = (everything: boolean) => {
    if (everything) {
      if (allResearchCards.length > 0 && confirmedSignature !== allResearchSignature) {
        setConfirmedSignature(allResearchSignature)
        setReconfirmNormalSignature(null)
        return
      }
    } else if (runningResearchCards.length > 0 && confirmedSignature !== normalResearchSignature) {
      setConfirmedSignature(normalResearchSignature)
      setReconfirmNormalSignature(normalResearchSignature)
      return
    }
    const scheduledCardIds = (everything ? statuses : willRun).map((status) => status.step.cardId)
    const approvedPaidPlan = buildApprovedPaidPlan(
      board,
      scheduledCardIds,
      paidResearch,
      currentIdeaId,
      everything ? 'everything' : 'normal',
    )
    clearChainPreviewHighlight(targetAskAiCardId)
    if (usePopover) {
      dismissedByOutsideRef.current = false
      onRun(everything, approvedPaidPlan)
      return
    }
    pendingRunRef.current = { everything, approvedPaidPlan }
    setModalOpen(false)
  }

  const onSelectResearchDepth = (cardId: string, nextDepth: ChainResearchDepthChoice) => {
    const activeMode: 'normal' | 'everything' = isRunAllPending ? 'everything' : 'normal'
    const nextSignature = paidResearchPlanSignature(activeMode, shownResearchCards, provider, {
      cardId,
      depth: nextDepth,
    })
    setCardResearchDepth(cardId, nextDepth)
    if (isRunAllPending) {
      setConfirmedSignature(nextSignature)
      return
    }
    if (confirmedSignature === normalResearchSignature) {
      setConfirmedSignature(nextSignature)
      if (reconfirmNormalSignature === normalResearchSignature) {
        setReconfirmNormalSignature(nextSignature)
      }
    }
  }

  const stepList = (
    <div className="chain-step-list">
      {displayedStatuses.map((status, index) => {
        const card = cardById(board, status.step.cardId)
        const isTarget = status.step.cardId === targetAskAiCardId
        const runIndex = status.willRun ? displayedWillRun.indexOf(status) + 1 : undefined
        const hasNextRun = status.willRun && Boolean(displayedStatuses[index + 1]?.willRun)
        const subline = stepSubline(status, isTarget)
        const fit = isTarget ? targetFit : null
        const isHovered = hoveredCardId === status.step.cardId
        const srStatus =
          status.willRun && runIndex !== undefined
            ? chainStepWillRunStatus(runIndex, displayedWillRun.length)
            : status.reason === 'research-reused'
              ? words.chainStepReusedStatus
              : words.chainStepKeptStatus

        return (
          <button
            key={status.step.id}
            type="button"
            className={[
              'chain-step-row',
              status.willRun ? 'chain-step-row--run' : 'chain-step-row--kept',
              hasNextRun && 'chain-step-row--has-next',
              isHovered && 'chain-step-row--hovered',
            ].filter(Boolean).join(' ')}
            data-card-id={status.step.cardId}
            onPointerEnter={() => setChainPreviewHoveredCard(status.step.cardId)}
            onPointerLeave={() => setChainPreviewHoveredCard(null)}
            onFocus={() => setChainPreviewHoveredCard(status.step.cardId)}
            onBlur={() => setChainPreviewHoveredCard(null)}
            onClick={() => useGraph.getState().requestCardFocus(status.step.cardId)}
          >
            <span
              className={[
                'chain-step-dot',
                !status.willRun && 'chain-step-dot--kept',
              ].filter(Boolean).join(' ')}
              aria-hidden="true"
            >
              {status.willRun ? runIndex : <Check size={13} strokeWidth={2} />}
            </span>
            <span className="chain-step-text">
              <span className="chain-step-name">{card ? cardLabel(card) : status.step.cardId}</span>
              <span className="chain-step-sr">{`, ${srStatus}`}</span>
              {subline && <span className="chain-step-why">{subline}</span>}
              {fit && (
                <Tooltip content={fit.description}>
                  <span className="chain-step-trim">{fit.label}</span>
                </Tooltip>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )

  const totalResearchCost = useMemo(
    () => formatResearchTotalUsd(shownResearchCards.map((card) => researchDepthOf(card))),
    [shownResearchCards],
  )

  const researchSection = shownResearchCards.length > 0 && (
    <div className="chain-research">
      <div className="chain-research__head t-micro">
        <Globe size={13} aria-hidden="true" />
        <span>{words.chainWebResearchTitle}</span>
        {shownResearchCards.length > 1 && (
          <span className="chain-research__summary">
            {chainResearchSummaryLabel(shownResearchCards.length, totalResearchCost)}
          </span>
        )}
      </div>
      <div
        className="chain-research__list"
        role="region"
        aria-label={words.chainWebResearchStepsLabel}
        tabIndex={0}
      >
        {shownResearchCards.map((card) => {
          const depth = researchDepthOf(card)
          const cost = CHAIN_RESEARCH_DEPTHS.find((option) => option.value === depth)?.cost
          return (
            <div key={card.id} className="chain-research__card">
              {shownResearchCards.length > 1 && (
                <span className="chain-research__card-name">{cardLabel(card)}</span>
              )}
              <div className="chain-research__row">
                <Segmented
                  ariaLabel={
                    shownResearchCards.length > 1
                      ? `${words.researchDepthChoiceLabel} (${cardLabel(card)})`
                      : words.researchDepthChoiceLabel
                  }
                  className="chain-research__pick"
                  value={depth}
                  options={CHAIN_RESEARCH_DEPTHS}
                  onValueChange={(nextDepth) => onSelectResearchDepth(card.id, nextDepth)}
                />
                {cost && <span className="chain-research__cost t-micro">{cost}</span>}
              </div>
            </div>
          )
        })}
      </div>
      <span className="chain-research__note">{words.chainWebResearchNote}</span>
    </div>
  )

  const footer = isRunAllPending ? (
    <>
      <Button
        className="chain-preview__rerun-all"
        variant="ghost"
        size="compact"
        onClick={cancelRunAll}
      >
        {words.backToPreviousView}
      </Button>
      <Button variant="primary" size="compact" onClick={() => requestRun(true)}>
        {chainConfirmAllLabel(statuses.length)}
      </Button>
    </>
  ) : (
    <>
      {reusedCount > 0 && (
        <Button
          className="chain-preview__rerun-all"
          variant="ghost"
          size="compact"
          onClick={() => requestRun(true)}
        >
          {chainRunAllLabel(statuses.length)}
        </Button>
      )}
      {!allFresh && (
        <Button variant="primary" size="compact" onClick={() => requestRun(false)}>
          {isNormalReconfirmArmed
            ? chainConfirmRunLabel(willRun.length, reusedCount)
            : chainRunPrimaryLabel(willRun.length, reusedCount)}
        </Button>
      )}
    </>
  )

  if (usePopover && activePlacement && portalDestination) {
    return createPortal(
      <aside
        ref={(element) => {
          popoverRef.current = element
          popoverOverlay.scopeRef.current = element
          popoverOverlay.surfaceRef.current = element
        }}
        className="chain-popover"
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{
          left: activePlacement.left,
          top: activePlacement.top,
          maxHeight: activePlacement.maxHeight,
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="chain-popover__head">
          <h2 id={titleId} className="t-title">{words.whatWillRun}</h2>
          <IconButton
            variant="ghost"
            size="inline"
            label={words.close}
            icon={<X aria-hidden="true" />}
            onClick={closePreview}
          />
        </header>
        <div className="chain-popover__body">
          {stepList}
        </div>
        {researchSection}
        <footer className="chain-popover__foot">{footer}</footer>
      </aside>,
      portalDestination,
    )
  }

  return (
    <ModalShell
      open={modalOpen}
      title={words.whatWillRun}
      className="chain-preview-modal"
      dismissOnBackdrop
      returnFocusRef={returnFocusRef}
      onDismiss={() => setModalOpen(false)}
      onExitComplete={() => {
        const pendingRun = pendingRunRef.current
        if (pendingRun === null) onClose()
        else onRun(pendingRun.everything, pendingRun.approvedPaidPlan)
      }}
      footer={footer}
    >
      <div className="chain-preview-modal__body">
        {stepList}
      </div>
      {researchSection}
    </ModalShell>
  )
}
