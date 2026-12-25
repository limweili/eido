import type { BoardChange, BoardChangeEmission } from '../graph/boardChange'
import {
  PASSIVE_CARD_LOOK_AHEAD_MARGIN_PX,
  PASSIVE_CARD_PRELOAD_MARGIN_PX,
  PASSIVE_CARD_RETENTION_MARGIN_PX,
  PASSIVE_CARD_TEXT_WEIGHT_LIMIT,
  planPassiveCardResidency,
  residencyLookAheadViewport,
  residencyViewportMoving,
} from './cardResidency'
import { cardLabel, cardText } from '../graph/graphHelpers'
import { unreadableCardMessage } from '../graph/boardSemantics'
import type { Card, Connection, Output } from '../graph/types'
import { CONNECTION_INTERACTION_STROKE_WIDTH_PX } from './connections/connectionAppearance'
import { CANVAS_CARD_LAYER_MAX } from '../ui/tokens'
import {
  resolvedCardSize,
  type BoardRenderIndex,
  type BoardViewport,
  type BoardViewportSize,
} from './renderPlanning'
import {
  BAND_CROSSFADE_HALF_WIDTH,
  bandLayerOpacities,
  MAP_BAND_MAX_ZOOM,
  READING_BAND_MIN_ZOOM,
  type DetailBand,
} from './detailBands'

export { BAND_CROSSFADE_HALF_WIDTH, MAP_BAND_MAX_ZOOM, READING_BAND_MIN_ZOOM } from './detailBands'
export type { DetailBand } from './detailBands'

export const FULL_DETAIL_CARD_LIMIT = 540
export const DETAIL_CULL_MARGIN_PX = 1800
export const OVERVIEW_CULL_MARGIN_PX = 300
export const ASSET_TEXT_WEIGHT = 20_000

const EMPTY_IDS = new Set<string>()
const EMPTY_CARDS: Card[] = []
const EMPTY_CONNECTIONS: Connection[] = []

export type CanvasDisplayPriority = 'landmark' | 'user-authored' | 'system-generated'

export type CanvasCardSummary = {
  label: string
  preview: string
  displayPriority: CanvasDisplayPriority
}

export type BoardCardMetric = {
  kind: Card['kind']
  title: string
  modLabel: string
  blocks: Card['blocks']
  outputTextLength: number
  assetCount: number
  summary: CanvasCardSummary
  weight: number
}

export type BoardScenePerfCounters = {
  summaryComputations: number
  weightComputations: number
  summaryCardIds: string[]
  weightCardIds: string[]
  sceneDerivations: number
  cardMetricDerivations: number
  cardMetricVisits: number
  cardMetricFullRebuilds: number
}

export type BoardSceneNumericCounters = Pick<
  BoardScenePerfCounters,
  | 'sceneDerivations'
  | 'cardMetricDerivations'
  | 'cardMetricVisits'
  | 'cardMetricFullRebuilds'
>

const boardScenePerfCounters = {
  summaryComputations: 0,
  weightComputations: 0,
  summaryCardIds: new Set<string>(),
  weightCardIds: new Set<string>(),
  sceneDerivations: 0,
  cardMetricDerivations: 0,
  cardMetricVisits: 0,
  cardMetricFullRebuilds: 0,
}

export type BoardSceneOptions = {
  cards: Card[]
  connections: Connection[]
  cardMetrics: BoardCardMetrics
  renderIndex: BoardRenderIndex
  viewport: BoardViewport
  settledViewport: BoardViewport
  viewportSize: BoardViewportSize
  readOnly: boolean
  navigationActive: boolean
  zoomNavigationActive: boolean
  shouldPlanConnections: boolean
  previousScene?: BoardScene | null
}

export type BoardScene = {
  band: DetailBand
  readingCardOpacity: number
  fullyDetailed: boolean
  boardDetailTextWeight: number
  admittedDetailTextWeight: number
  oversizePassiveCardIds: ReadonlySet<string>
  oversizePassiveTextWeight: number
  detailTextWeightBudget: number
  weightDemotedCardIds: ReadonlySet<string>
  visibleCards: Card[]
  visibleCardIds: ReadonlySet<string>
  visibleConnections: Connection[]
  detailCards: Card[]
  detailCardIds: ReadonlySet<string>
  passiveCardIds: ReadonlySet<string>
  lookAheadCardIds: ReadonlySet<string>
  safetyCardIds: ReadonlySet<string>
  residencyHistoryCardIds: ReadonlySet<string>
  residencyViewport?: BoardViewport
  hitTestCandidates: Card[]
  renderCanvasCards: boolean
  useCanvasConnections: boolean
  useOverviewLayer: boolean
  showConnections: boolean
  overviewSuppressedCardIds: ReadonlySet<string>
  suppressMountedCardPaint: boolean
  overviewMarginPx: number
  cardSummariesById: ReadonlyMap<string, CanvasCardSummary>
}

export type SceneApertureState = {
  settled: boolean
  zoomChanging: boolean
  changing: boolean
  navigationActive: boolean
  zoomNavigationActive: boolean
}

export function apertureStateForScene({
  viewport,
  settledViewport,
  navigationActive,
  zoomNavigationActive,
}: {
  viewport: BoardViewport
  settledViewport: BoardViewport
  navigationActive: boolean
  zoomNavigationActive: boolean
}): SceneApertureState {
  const settled =
    settledViewport.x === viewport.x && settledViewport.y === viewport.y && settledViewport.zoom === viewport.zoom
  const zoomChanging = Math.abs(settledViewport.zoom - viewport.zoom) > 0.001
  return {
    settled,
    zoomChanging,
    changing: !settled || zoomChanging,
    navigationActive,
    zoomNavigationActive,
  }
}

const READING_BAND_EXIT_ZOOM = READING_BAND_MIN_ZOOM * (1 - BAND_CROSSFADE_HALF_WIDTH)
const MAP_BAND_EXIT_ZOOM = MAP_BAND_MAX_ZOOM * (1 + BAND_CROSSFADE_HALF_WIDTH)

const DETAIL_BAND_ORDER: Record<DetailBand, number> = { map: 0, overview: 1, reading: 2 }

export type SceneBandOccupancy = {
  cardDenseViewport: boolean
}

function nominalBandForZoom(zoom: number): DetailBand {
  if (zoom >= READING_BAND_MIN_ZOOM) return 'reading'
  if (zoom <= MAP_BAND_MAX_ZOOM) return 'map'
  return 'overview'
}

function deadbandedBandForZoom(zoom: number, previousBand: DetailBand): DetailBand {
  switch (previousBand) {
    case 'reading':
      if (zoom > READING_BAND_EXIT_ZOOM) return 'reading'
      return zoom <= MAP_BAND_MAX_ZOOM ? 'map' : 'overview'
    case 'map':
      if (zoom < MAP_BAND_EXIT_ZOOM) return 'map'
      return nominalBandForZoom(zoom)
    case 'overview':
      return nominalBandForZoom(zoom)
  }
}

export function bandForScene({
  zoom,
  occupancy,
  settleState,
  previousBand,
}: {
  zoom: number
  occupancy: SceneBandOccupancy
  settleState: SceneApertureState
  previousBand: DetailBand | null
}): DetailBand {
  const zoomBand = previousBand === null ? nominalBandForZoom(zoom) : deadbandedBandForZoom(zoom, previousBand)
  const overOccupied = occupancy.cardDenseViewport
  const targetBand = zoomBand === 'reading' && overOccupied ? 'overview' : zoomBand
  if (previousBand === null) return targetBand
  const promoting = DETAIL_BAND_ORDER[targetBand] > DETAIL_BAND_ORDER[previousBand]
  if (promoting && isDetailApertureUnsettled(settleState)) return previousBand
  return targetBand
}

export function overviewSuppressionForScene({
  readOnly,
  canRenderWholeBoardDetail,
  aperture,
  detailCardIds,
}: {
  readOnly: boolean
  canRenderWholeBoardDetail: boolean
  aperture: SceneApertureState
  detailCardIds: ReadonlySet<string>
}): ReadonlySet<string> {
  const fullDetailNavigationUnderlay = !readOnly && canRenderWholeBoardDetail && aperture.changing
  return fullDetailNavigationUnderlay ? EMPTY_IDS : detailCardIds
}

export type BoardCardMetrics = {
  boardDetailTextWeight: number
  cardSummariesById: ReadonlyMap<string, CanvasCardSummary>
  cardWeightById: ReadonlyMap<string, number>
}

type BoardCardMetricsInternals = {
  cards: readonly Card[]
  outputs: readonly Output[]
  changeSeq: number
  metricById: Map<string, BoardCardMetric>
}

const boardCardMetricsInternals = new WeakMap<BoardCardMetrics, BoardCardMetricsInternals>()

export type DeriveBoardCardMetricsOptions = {
  cards: readonly Card[]
  outputs: readonly Output[]
  cardById: (cardId: string) => Card | undefined
  change: BoardChangeEmission | null
  previous: BoardCardMetrics | null
}

const STRUCTURAL_CARD_ASPECTS = new Set(['position', 'size', 'grouping', 'layer', 'order'])

function isMetricNeutralChange(change: BoardChange): boolean {
  if (change.cards?.added?.length || change.cards?.removed?.length) return false
  if (change.outputs) return false
  if (!change.cards?.updated?.length) return true
  if (!change.cardAspects?.length) return false
  return change.cardAspects.every((aspect) => STRUCTURAL_CARD_ASPECTS.has(aspect))
}

export function deriveBoardCardMetrics({
  cards,
  outputs,
  cardById,
  change,
  previous,
}: DeriveBoardCardMetricsOptions): BoardCardMetrics {
  const internals = previous ? boardCardMetricsInternals.get(previous) : undefined
  if (previous && internals) {
    const sameCards = internals.cards === cards
    const sameOutputs = internals.outputs === outputs
    if (sameCards && sameOutputs) {
      if (change) internals.changeSeq = change.seq
      return previous
    }
    const step = change && change.seq === internals.changeSeq + 1 ? change.change : null
    const explainsDifference =
      step !== null && (sameCards || Boolean(step.cards)) && (sameOutputs || Boolean(step.outputs))
    if (step && explainsDifference) {
      if (isMetricNeutralChange(step)) {
        internals.cards = cards
        internals.outputs = outputs
        internals.changeSeq = change!.seq
        return previous
      }
      const collectionsStable =
        !step.cards?.added?.length &&
        !step.cards?.removed?.length &&
        !step.outputs?.added?.length &&
        !step.outputs?.removed?.length
      if (collectionsStable) {
        const updated = applyTargetedMetricUpdate({ outputs, cardById, change: step, previous, internals })
        if (updated) {
          internals.cards = cards
          internals.outputs = outputs
          internals.changeSeq = change!.seq
          if (updated !== previous) {
            boardCardMetricsInternals.delete(previous)
            boardCardMetricsInternals.set(updated, internals)
          }
          return updated
        }
      }
    }
  }
  return rebuildBoardCardMetrics(cards, outputs, change, previous, internals)
}

function applyTargetedMetricUpdate({
  outputs,
  cardById,
  change,
  previous,
  internals,
}: {
  outputs: readonly Output[]
  cardById: (cardId: string) => Card | undefined
  change: BoardChange
  previous: BoardCardMetrics
  internals: BoardCardMetricsInternals
}): BoardCardMetrics | null {
  const outputsTouched = Boolean(change.outputs)
  const outputTextLengths = outputsTouched ? outputTextLengthsByCardId(outputs) : null
  const affectedCardIds = new Set<string>()
  for (const id of change.cards?.updated ?? []) affectedCardIds.add(id)
  for (const outputId of change.outputs?.updated ?? []) {
    const nextOutput = outputs.find((candidate) => candidate.id === outputId)
    const previousOutput = internals.outputs.find((candidate) => candidate.id === outputId)
    if (!nextOutput || !previousOutput) return null
    affectedCardIds.add(nextOutput.resultCardId)
    affectedCardIds.add(previousOutput.resultCardId)
  }

  boardScenePerfCounters.cardMetricDerivations += 1
  const changedMetrics: { id: string; metric: BoardCardMetric; previousMetric: BoardCardMetric }[] = []
  for (const id of affectedCardIds) {
    boardScenePerfCounters.cardMetricVisits += 1
    const card = cardById(id)
    const previousMetric = internals.metricById.get(id)
    if (!card || !previousMetric) return null
    const outputTextLength = outputsTouched ? (outputTextLengths!.get(id) ?? 0) : previousMetric.outputTextLength
    const metric = metricForCard(card, outputTextLength, previousMetric)
    if (metric !== previousMetric) changedMetrics.push({ id, metric, previousMetric })
  }
  if (!changedMetrics.length) return previous

  const metricById = internals.metricById
  let boardDetailTextWeight = previous.boardDetailTextWeight
  let summariesChanged = false
  let weightsChanged = false
  for (const { metric, previousMetric } of changedMetrics) {
    if (metric.summary !== previousMetric.summary) summariesChanged = true
    if (metric.weight !== previousMetric.weight) weightsChanged = true
    boardDetailTextWeight += metric.weight - previousMetric.weight
  }
  const cardSummariesById = summariesChanged
    ? new Map(previous.cardSummariesById)
    : previous.cardSummariesById
  const cardWeightById = weightsChanged ? new Map(previous.cardWeightById) : previous.cardWeightById
  for (const { id, metric } of changedMetrics) {
    metricById.set(id, metric)
    if (summariesChanged) (cardSummariesById as Map<string, CanvasCardSummary>).set(id, metric.summary)
    if (weightsChanged) (cardWeightById as Map<string, number>).set(id, metric.weight)
  }
  if (!summariesChanged && !weightsChanged) return previous
  return { boardDetailTextWeight, cardSummariesById, cardWeightById }
}

function rebuildBoardCardMetrics(
  cards: readonly Card[],
  outputs: readonly Output[],
  change: BoardChangeEmission | null,
  previous: BoardCardMetrics | null,
  previousInternals: BoardCardMetricsInternals | undefined,
): BoardCardMetrics {
  boardScenePerfCounters.cardMetricDerivations += 1
  boardScenePerfCounters.cardMetricFullRebuilds += 1
  const outputTextLengths = outputTextLengthsByCardId(outputs)
  const metricById = new Map<string, BoardCardMetric>()
  const nextSummaries = new Map<string, CanvasCardSummary>()
  const nextWeights = new Map<string, number>()
  let boardDetailTextWeight = 0

  for (const card of cards) {
    boardScenePerfCounters.cardMetricVisits += 1
    const metric = metricForCard(card, outputTextLengths.get(card.id) ?? 0, previousInternals?.metricById.get(card.id))
    metricById.set(card.id, metric)
    nextSummaries.set(card.id, metric.summary)
    nextWeights.set(card.id, metric.weight)
    boardDetailTextWeight += metric.weight
  }

  const projection: BoardCardMetrics = {
    boardDetailTextWeight,
    cardSummariesById: reuseMapByEntries(nextSummaries, previous?.cardSummariesById),
    cardWeightById: reuseMapByEntries(nextWeights, previous?.cardWeightById),
  }
  if (
    previous &&
    previousInternals &&
    projection.cardSummariesById === previous.cardSummariesById &&
    projection.cardWeightById === previous.cardWeightById &&
    projection.boardDetailTextWeight === previous.boardDetailTextWeight
  ) {
    previousInternals.cards = cards
    previousInternals.outputs = outputs
    previousInternals.changeSeq = change?.seq ?? previousInternals.changeSeq
    previousInternals.metricById = metricById
    return previous
  }
  boardCardMetricsInternals.set(projection, { cards, outputs, changeSeq: change?.seq ?? 0, metricById })
  return projection
}

function metricForCard(card: Card, outputTextLength: number, previousMetric: BoardCardMetric | undefined): BoardCardMetric {
  const title = card.title ?? ''
  const modLabel = card.modV2?.title ?? ''
  const assetCount = card.assets?.length ?? 0
  const sameSummaryInputs =
    previousMetric !== undefined &&
    previousMetric.kind === card.kind &&
    previousMetric.title === title &&
    previousMetric.modLabel === modLabel &&
    previousMetric.blocks === card.blocks
  const sameWeightInputs =
    previousMetric !== undefined &&
    previousMetric.blocks === card.blocks &&
    previousMetric.outputTextLength === outputTextLength &&
    previousMetric.assetCount === assetCount
  if (sameSummaryInputs && sameWeightInputs) return previousMetric
  return {
    kind: card.kind,
    title,
    modLabel,
    blocks: card.blocks,
    outputTextLength,
    assetCount,
    summary: sameSummaryInputs ? previousMetric.summary : computeSummaryForCard(card),
    weight: sameWeightInputs ? previousMetric.weight : computeCardTextWeight(card, outputTextLength),
  }
}

export function createBoardScene({
  cards,
  connections,
  cardMetrics,
  renderIndex,
  viewport,
  settledViewport,
  viewportSize,
  readOnly,
  navigationActive,
  zoomNavigationActive,
  shouldPlanConnections,
  previousScene,
}: BoardSceneOptions): BoardScene {
  boardScenePerfCounters.sceneDerivations += 1
  const canRenderWholeBoardDetail = cards.length <= FULL_DETAIL_CARD_LIMIT
  const aperture = apertureStateForScene({ viewport, settledViewport, navigationActive, zoomNavigationActive })

  const boundedReadingResidency = !readOnly
  const renderWindow = boundedReadingResidency
    ? renderIndex.query(viewport, viewportSize, 0, { includeConnections: false }).cards
    : canRenderWholeBoardDetail
    ? cards
    : renderIndex.query(viewport, viewportSize, DETAIL_CULL_MARGIN_PX, { includeConnections: false }).cards
  const visibleCards = reuseCardArray(renderWindow, previousScene?.visibleCards)
  const visibleCardIds = reuseSetForCards(visibleCards, previousScene?.visibleCardIds)
  const previousResidencyViewport = previousScene?.residencyViewport
  const lookAheadQueryActive = boundedReadingResidency && residencyViewportMoving(viewport, previousResidencyViewport)
  const lookAheadCards = lookAheadQueryActive
    ? renderIndex.query(
        residencyLookAheadViewport(viewport, previousResidencyViewport),
        viewportSize,
        PASSIVE_CARD_LOOK_AHEAD_MARGIN_PX,
        { includeConnections: false },
      ).cards
    : EMPTY_CARDS
  const lookAheadCardIds = reuseSetForCards(lookAheadCards, previousScene?.lookAheadCardIds)
  const plannedPassiveResidency = boundedReadingResidency
    ? (() => {
        return planPassiveCardResidency({
          visibleCardIds: visibleCards.map((card) => card.id),
          preloadCardIds: () => renderIndex
            .query(viewport, viewportSize, PASSIVE_CARD_PRELOAD_MARGIN_PX, { includeConnections: false })
            .cards.map((card) => card.id),
          lookAheadCardIds: lookAheadCards.map((card) => card.id),
          cardWeightById: cardMetrics.cardWeightById,
          previousPassiveCardIds:
            previousScene?.residencyHistoryCardIds ?? previousScene?.passiveCardIds,
          retentionCardIds: () => renderIndex
            .query(viewport, viewportSize, PASSIVE_CARD_RETENTION_MARGIN_PX, { includeConnections: false })
            .cards.map((card) => card.id),
          viewport,
          previousViewport: previousResidencyViewport,
        })
      })()
    : null
  const plannedPassiveCardIds = plannedPassiveResidency?.passiveCardIds ?? null
  const cardDenseViewport = visibleCards.length > FULL_DETAIL_CARD_LIMIT

  const band = bandForScene({
    zoom: viewport.zoom,
    occupancy: { cardDenseViewport },
    settleState: aperture,
    previousBand: previousScene?.band ?? null,
  })

  const readingMountDisallowed = cardDenseViewport
  const readingCardOpacity = readingMountDisallowed
    ? 0
    : bandLayerOpacities(viewport.zoom, {
        readingMinZoom: READING_BAND_MIN_ZOOM,
        mapMaxZoom: MAP_BAND_MAX_ZOOM,
      }).reading

  const routing = layerRoutingForScene({
    readOnly,
    shouldPlanConnections,
    canRenderWholeBoardDetail,
    boundedReadingResidency,
    band,
    readingCardOpacity,
  })

  const passiveCards = plannedPassiveCardIds && readingCardOpacity > 0
    ? [...plannedPassiveCardIds]
        .map((cardId) => renderIndex.cardById(cardId))
        .filter((card): card is Card => Boolean(card))
    : visibleCards
  const detailCards = reuseCardArray(
    readOnly
      ? visibleCards.length <= FULL_DETAIL_CARD_LIMIT
        ? visibleCards
        : EMPTY_CARDS
      : readingCardOpacity > 0
        ? passiveCards
        : EMPTY_CARDS,
    previousScene?.detailCards,
  )
  const detailCardIds = reuseSetForCards(detailCards, previousScene?.detailCardIds)
  const residencyHistoryCardIds = plannedPassiveCardIds
    ? reuseIdSet(plannedPassiveCardIds, previousScene?.residencyHistoryCardIds)
    : detailCardIds
  const passiveCardIds = boundedReadingResidency
    ? readingCardOpacity > 0
      ? detailCardIds
      : EMPTY_IDS
    : detailCardIds
  const oversizePassiveCardIds = boundedReadingResidency && readingCardOpacity > 0
    ? reuseIdSet(
        plannedPassiveResidency?.oversizePassiveCardIds ?? EMPTY_IDS,
        previousScene?.oversizePassiveCardIds,
      )
    : EMPTY_IDS
  const oversizePassiveTextWeight = oversizePassiveCardIds.size
    ? (plannedPassiveResidency?.oversizePassiveTextWeight ?? 0)
    : 0
  const safetyCardIds = boundedReadingResidency
    ? passiveCardIds.size === 0
      ? visibleCardIds
      : reuseIdSet(
          new Set([...visibleCardIds].filter((cardId) => !passiveCardIds.has(cardId))),
          previousScene?.safetyCardIds,
        )
    : EMPTY_IDS
  const weightDemotedCardIds = boundedReadingResidency && readingCardOpacity > 0
    ? safetyCardIds
    : EMPTY_IDS
  const admittedDetailTextWeight = boundedReadingResidency
    ? readingCardOpacity > 0
      ? (plannedPassiveResidency?.admittedTextWeight ?? 0)
      : 0
    : detailCards.length
      ? cardMetrics.boardDetailTextWeight
      : 0
  const residencyViewport = boundedReadingResidency
    ? reuseViewport(viewport, previousScene?.residencyViewport)
    : undefined

  const visibleConnections = reuseConnectionArray(
    !routing.showConnections
      ? EMPTY_CONNECTIONS
      : boundedReadingResidency
        ? renderIndex.connectionsForCards(detailCards)
        : canRenderWholeBoardDetail
          ? connections
          : renderIndex.connectionsForCards(visibleCards),
    previousScene?.visibleConnections,
  )

  const paintOccludingCardIds = readOnly || readingCardOpacity >= 1 ? detailCardIds : EMPTY_IDS
  const overviewSuppressedCardIds = overviewSuppressionForScene({
    readOnly,
    canRenderWholeBoardDetail: canRenderWholeBoardDetail || boundedReadingResidency,
    aperture,
    detailCardIds: paintOccludingCardIds,
  })
  const suppressMountedCardPaint = readOnly || (readingCardOpacity >= 1 && !aperture.changing)
  const hitTestCandidates = reuseCardArray(
    routing.renderCanvasCards
      ? readingCardOpacity <= 0 && !overviewSuppressedCardIds.size
        ? visibleCards
        : visibleCards.filter(
            (card) =>
              !overviewSuppressedCardIds.has(card.id) &&
              (readingCardOpacity <= 0 || safetyCardIds.has(card.id)),
          )
      : EMPTY_CARDS,
    previousScene?.hitTestCandidates,
  )

  return {
    band,
    readingCardOpacity,
    fullyDetailed: isSupersetOf(detailCardIds, visibleCardIds),
    boardDetailTextWeight: cardMetrics.boardDetailTextWeight,
    admittedDetailTextWeight,
    oversizePassiveCardIds,
    oversizePassiveTextWeight,
    detailTextWeightBudget: PASSIVE_CARD_TEXT_WEIGHT_LIMIT,
    weightDemotedCardIds,
    visibleCards,
    visibleCardIds,
    visibleConnections,
    detailCards,
    detailCardIds,
    passiveCardIds,
    lookAheadCardIds,
    safetyCardIds,
    residencyHistoryCardIds,
    residencyViewport,
    hitTestCandidates,
    renderCanvasCards: routing.renderCanvasCards,
    useCanvasConnections: routing.useCanvasConnections,
    useOverviewLayer: routing.useOverviewLayer,
    showConnections: routing.showConnections,
    overviewSuppressedCardIds,
    suppressMountedCardPaint,
    overviewMarginPx: OVERVIEW_CULL_MARGIN_PX,
    cardSummariesById: cardMetrics.cardSummariesById,
  }
}

function layerRoutingForScene({
  readOnly,
  shouldPlanConnections,
  canRenderWholeBoardDetail,
  boundedReadingResidency,
  band,
  readingCardOpacity,
}: {
  readOnly: boolean
  shouldPlanConnections: boolean
  canRenderWholeBoardDetail: boolean
  boundedReadingResidency: boolean
  band: DetailBand
  readingCardOpacity: number
}) {
  const belowReading = band !== 'reading'
  const readingInteractionActive = readingCardOpacity > 0
  const renderOverviewCards = !readOnly && (belowReading || readingCardOpacity < 1)
  const fullDetailNavigationFallback =
    !readOnly && band === 'reading' && (canRenderWholeBoardDetail || boundedReadingResidency)
  const renderCanvasCards = renderOverviewCards || fullDetailNavigationFallback
  const useCanvasConnections = !readOnly && shouldPlanConnections && !readingInteractionActive
  const useOverviewLayer = renderCanvasCards || useCanvasConnections
  return {
    renderCanvasCards,
    useCanvasConnections,
    useOverviewLayer,
    showConnections: shouldPlanConnections && !useCanvasConnections,
  }
}

function isDetailApertureUnsettled(aperture: SceneApertureState): boolean {
  return aperture.navigationActive || aperture.zoomNavigationActive || aperture.changing
}

export const GESTURE_PARTICIPANT_LIMIT = 2

export type MountPlan = {
  mountedCards: readonly Card[]
  liveCardIds: ReadonlySet<string>
  proxyCardIds: ReadonlySet<string>
  excludedParticipantIds: ReadonlySet<string>
  paintOccludingCardIds: ReadonlySet<string>
  overviewSuppressedCardIds: ReadonlySet<string>
}

export function mountPlanForScene({
  scene,
  gestureParticipantIds,
  liveOwnerIds = EMPTY_IDS,
  cardById,
}: {
  scene: BoardScene
  gestureParticipantIds: ReadonlySet<string>
  liveOwnerIds?: ReadonlySet<string>
  cardById: (cardId: string) => Card | undefined
}): MountPlan {
  const visualDomPaintActive = scene.readingCardOpacity > 0 || scene.suppressMountedCardPaint
  const scenePaintOccludingCardIds = visualDomPaintActive ? scene.detailCardIds : EMPTY_IDS
  if (!gestureParticipantIds.size && !liveOwnerIds.size) {
    return {
      mountedCards: scene.detailCards,
      liveCardIds: liveOwnerIds,
      proxyCardIds: gestureParticipantIds,
      excludedParticipantIds: EMPTY_IDS,
      paintOccludingCardIds: scenePaintOccludingCardIds,
      overviewSuppressedCardIds: scene.overviewSuppressedCardIds,
    }
  }

  const liveCards: Card[] = []
  const fullCardIds = new Set(scene.detailCardIds)
  for (const cardId of liveOwnerIds) {
    if (fullCardIds.has(cardId)) continue
    const card = cardById(cardId)
    if (!card) continue
    fullCardIds.add(cardId)
    liveCards.push(card)
  }
  const proxyCardIds = new Set<string>()
  const proxyCards: Card[] = []
  const excludedParticipantIds = new Set<string>()
  let admitted = 0
  for (const cardId of gestureParticipantIds) {
    if (admitted >= GESTURE_PARTICIPANT_LIMIT) {
      excludedParticipantIds.add(cardId)
      continue
    }
    if (fullCardIds.has(cardId)) {
      admitted += 1
      continue
    }
    const card = cardById(cardId)
    if (!card) {
      excludedParticipantIds.add(cardId)
      continue
    }
    admitted += 1
    proxyCardIds.add(cardId)
    proxyCards.push(card)
  }

  const paintOccludingCardIds =
    visualDomPaintActive && liveCards.length
      ? fullCardIds
      : scenePaintOccludingCardIds
  const overviewSuppressedCardIds = scene.suppressMountedCardPaint && liveCards.length
    ? paintOccludingCardIds
    : scene.overviewSuppressedCardIds

  return {
    mountedCards:
      liveCards.length || proxyCards.length
        ? [...scene.detailCards, ...liveCards, ...proxyCards]
        : scene.detailCards,
    liveCardIds: liveOwnerIds,
    proxyCardIds: proxyCardIds.size ? proxyCardIds : EMPTY_IDS,
    excludedParticipantIds: excludedParticipantIds.size ? excludedParticipantIds : EMPTY_IDS,
    paintOccludingCardIds,
    overviewSuppressedCardIds,
  }
}

export function isCardInteractionTarget(target: EventTarget | null): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null
  if (!element || typeof element.closest !== 'function') return false
  return Boolean(element.closest('.react-flow__node, .react-flow__resize-control'))
}

export type PointerNavigationEvent = {
  target: EventTarget | null
  buttons?: number
}

export function createPointerNavigationTracker(markNavigationActive: () => void) {
  let gestureOnCard = false
  return {
    pointerdown(event: PointerNavigationEvent) {
      gestureOnCard = isCardInteractionTarget(event.target)
      if (!gestureOnCard) markNavigationActive()
    },
    pointermove(event: PointerNavigationEvent) {
      if (!event.buttons || gestureOnCard) return
      markNavigationActive()
    },
  }
}

export function resetBoardScenePerfCounters() {
  boardScenePerfCounters.summaryComputations = 0
  boardScenePerfCounters.weightComputations = 0
  boardScenePerfCounters.summaryCardIds.clear()
  boardScenePerfCounters.weightCardIds.clear()
  boardScenePerfCounters.sceneDerivations = 0
  boardScenePerfCounters.cardMetricDerivations = 0
  boardScenePerfCounters.cardMetricVisits = 0
  boardScenePerfCounters.cardMetricFullRebuilds = 0
}

export function boardScenePerfCountersSnapshot(): BoardScenePerfCounters {
  return {
    summaryComputations: boardScenePerfCounters.summaryComputations,
    weightComputations: boardScenePerfCounters.weightComputations,
    summaryCardIds: [...boardScenePerfCounters.summaryCardIds],
    weightCardIds: [...boardScenePerfCounters.weightCardIds],
    ...boardSceneNumericCountersSnapshot(),
  }
}

export function boardSceneNumericCountersSnapshot(): BoardSceneNumericCounters {
  return {
    sceneDerivations: boardScenePerfCounters.sceneDerivations,
    cardMetricDerivations: boardScenePerfCounters.cardMetricDerivations,
    cardMetricVisits: boardScenePerfCounters.cardMetricVisits,
    cardMetricFullRebuilds: boardScenePerfCounters.cardMetricFullRebuilds,
  }
}

function displayPriorityForCard(card: Card): CanvasDisplayPriority {
  if (card.kind === 'group' || card.kind === 'title') return 'landmark'
  if (card.title?.trim()) return 'user-authored'
  if (card.kind === 'result' || card.kind === 'mod') return 'system-generated'
  return cardText(card) ? 'user-authored' : 'system-generated'
}

export function summaryForCard(card: Card): CanvasCardSummary {
  const label = cardLabel(card)
  const displayPriority = displayPriorityForCard(card)
  if (card.kind === 'mod') return { label, preview: card.modV2?.title ?? 'Mod', displayPriority }
  const unreadable = unreadableCardMessage(card)
  if (unreadable) return { label, preview: unreadable, displayPriority }
  const text = cardText(card).replace(/\s+/g, ' ').trim()
  if (!text || text === label) return { label, preview: card.kind, displayPriority }
  return { label, preview: text.length > 90 ? `${text.slice(0, 87)}...` : text, displayPriority }
}

export function renderLayer(card: Card, fallback: number): number {
  const layer = storedLayer(card, fallback)
  return card.kind === 'group'
    ? -100 + Math.min(90, layer)
    : Math.min(CANVAS_CARD_LAYER_MAX, 100 + layer)
}

export type CanvasPointerTarget =
  | { kind: 'none' }
  | { kind: 'card-body'; cardId: string }
  | { kind: 'card-port'; cardId: string; port: 'source' | 'target' }
  | { kind: 'connection-badge'; connectionId: string }

export function samePointerTarget(a: CanvasPointerTarget, b: CanvasPointerTarget): boolean {
  if (a === b) return true
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case 'none':
      return true
    case 'card-body':
      return a.cardId === (b as Extract<CanvasPointerTarget, { kind: 'card-body' }>).cardId
    case 'card-port': {
      const other = b as Extract<CanvasPointerTarget, { kind: 'card-port' }>
      return a.cardId === other.cardId && a.port === other.port
    }
    case 'connection-badge':
      return a.connectionId === (b as Extract<CanvasPointerTarget, { kind: 'connection-badge' }>).connectionId
  }
}

export function nearestSceneCardAtClientPoint({
  candidates,
  viewport,
  viewportRect,
  clientX,
  clientY,
  leadRadiusPx,
  measuredCardSizeById,
  cardById,
}: {
  candidates: readonly Card[]
  viewport: BoardViewport
  viewportRect: Pick<DOMRect, 'left' | 'top'>
  clientX: number
  clientY: number
  leadRadiusPx: number
  measuredCardSizeById?: (cardId: string) => { width: number; height: number } | undefined
  cardById?: (cardId: string) => Card | undefined
}): { card: Card; distance: number } | null {
  const safeZoom = Number.isFinite(viewport.zoom) ? Math.max(0.01, viewport.zoom) : 1
  const pointX = clientX - viewportRect.left
  const pointY = clientY - viewportRect.top
  let hit: { card: Card; distance: number; layer: number; order: number } | null = null

  for (let order = 0; order < candidates.length; order += 1) {
    const indexedCard = candidates[order]
    const card = cardById?.(indexedCard.id) ?? indexedCard
    const size = resolvedCardSize(card, measuredCardSizeById?.(card.id))
    const x = card.position.x * safeZoom + viewport.x
    const y = card.position.y * safeZoom + viewport.y
    const deltaX = Math.max(x - pointX, 0, pointX - (x + size.width * safeZoom))
    const deltaY = Math.max(y - pointY, 0, pointY - (y + size.height * safeZoom))
    const distance = Math.hypot(deltaX, deltaY)
    if (distance > leadRadiusPx) continue
    const layer = renderLayer(card, order)
    if (
      !hit ||
      distance < hit.distance ||
      (distance === hit.distance && (layer > hit.layer || (layer === hit.layer && order > hit.order)))
    ) {
      hit = { card, distance, layer, order }
    }
  }

  return hit ? { card: hit.card, distance: hit.distance } : null
}

export function hitTestSceneCardAtClientPoint({
  candidates,
  viewport,
  viewportRect,
  clientX,
  clientY,
  measuredCardSizeById,
  cardById,
}: {
  candidates: readonly Card[]
  viewport: BoardViewport
  viewportRect: Pick<DOMRect, 'left' | 'top'>
  clientX: number
  clientY: number
  measuredCardSizeById?: (cardId: string) => { width: number; height: number } | undefined
  cardById?: (cardId: string) => Card | undefined
}): Card | null {
  const safeZoom = Number.isFinite(viewport.zoom) ? Math.max(0.01, viewport.zoom) : 1
  return hitTestSceneCardAtBoardPoint({
    candidates,
    boardX: (clientX - viewportRect.left - viewport.x) / safeZoom,
    boardY: (clientY - viewportRect.top - viewport.y) / safeZoom,
    measuredCardSizeById,
    cardById,
  })
}

export function connectionLimitForZoom(zoom: number): number {
  if (zoom < 0.12) return 2200
  if (zoom < 0.3) return 700
  return 64
}

export const CONNECTION_HIT_TOLERANCE_PX = CONNECTION_INTERACTION_STROKE_WIDTH_PX / 2

export function connectionHitTolerancePx(_zoom: number): number {
  return CONNECTION_HIT_TOLERANCE_PX
}

const CONNECTION_HIT_SAMPLE_SEGMENTS = 24

export type PaintedConnection = {
  connection: Connection
  sourceX: number
  sourceY: number
  targetX: number
  targetY: number
  curve: number
}

export function planPaintedConnections({
  connections,
  suppressedConnectionIds,
  cardById,
  measuredCardSizeById,
  viewport,
  viewportSize,
}: {
  connections: readonly Connection[]
  suppressedConnectionIds?: ReadonlySet<string>
  cardById: (cardId: string) => Card | undefined
  measuredCardSizeById?: (cardId: string) => { width: number; height: number } | undefined
  viewport: BoardViewport
  viewportSize: BoardViewportSize
}): PaintedConnection[] {
  const zoom = Number.isFinite(viewport.zoom) ? Math.max(0.01, viewport.zoom) : 1
  const maxConnections = connectionLimitForZoom(zoom)
  const painted: PaintedConnection[] = []

  for (const connection of connections) {
    if (painted.length >= maxConnections) break
    if (suppressedConnectionIds?.has(connection.id)) continue
    const source = cardById(connection.from.cardId)
    const target = cardById(connection.to.cardId)
    if (!source || !target) continue

    const sourceFrame = connectionEndpointFrame(source, viewport, zoom, measuredCardSizeById)
    const targetFrame = connectionEndpointFrame(target, viewport, zoom, measuredCardSizeById)
    const sourceX = sourceFrame.x + sourceFrame.width
    const sourceY = sourceFrame.y + sourceFrame.height / 2
    const targetX = targetFrame.x
    const targetY = targetFrame.y + targetFrame.height / 2
    if (!lineIntersectsViewport(sourceX, sourceY, targetX, targetY, viewportSize)) continue

    painted.push({
      connection,
      sourceX,
      sourceY,
      targetX,
      targetY,
      curve: Math.max(18, Math.min(140, Math.abs(targetX - sourceX) * 0.36)),
    })
  }

  return painted
}

function lineIntersectsViewport(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  viewportSize: BoardViewportSize,
): boolean {
  const minX = Math.min(sourceX, targetX)
  const maxX = Math.max(sourceX, targetX)
  const minY = Math.min(sourceY, targetY)
  const maxY = Math.max(sourceY, targetY)
  return maxX >= 0 && minX <= viewportSize.width && maxY >= 0 && minY <= viewportSize.height
}

export function hitTestPaintedConnectionsAtClientPoint({
  paintedConnections,
  viewport,
  viewportRect,
  clientX,
  clientY,
  tolerancePx,
}: {
  paintedConnections: readonly PaintedConnection[]
  viewport: BoardViewport
  viewportRect: Pick<DOMRect, 'left' | 'top'>
  clientX: number
  clientY: number
  tolerancePx?: number
}): Connection | null {
  const zoom = Number.isFinite(viewport.zoom) ? Math.max(0.01, viewport.zoom) : 1
  const tolerance = tolerancePx ?? connectionHitTolerancePx(zoom)
  const pointX = clientX - viewportRect.left
  const pointY = clientY - viewportRect.top

  let hit: { connection: Connection; distance: number } | null = null
  for (const { connection, sourceX, sourceY, targetX, targetY, curve } of paintedConnections) {
    const reach = tolerance + curve
    if (
      pointX < Math.min(sourceX, targetX) - reach ||
      pointX > Math.max(sourceX, targetX) + reach ||
      pointY < Math.min(sourceY, targetY) - tolerance ||
      pointY > Math.max(sourceY, targetY) + tolerance
    ) {
      continue
    }

    const distance = distanceToConnectionCurve({
      pointX,
      pointY,
      sourceX,
      sourceY,
      targetX,
      targetY,
      curve,
    })
    if (distance <= tolerance && (!hit || distance < hit.distance)) {
      hit = { connection, distance }
    }
  }

  return hit?.connection ?? null
}

function connectionEndpointFrame(
  card: Card,
  viewport: BoardViewport,
  zoom: number,
  measuredCardSizeById?: (cardId: string) => { width: number; height: number } | undefined,
) {
  const size = resolvedCardSize(card, measuredCardSizeById?.(card.id))
  return {
    x: card.position.x * zoom + viewport.x,
    y: card.position.y * zoom + viewport.y,
    width: size.width * zoom,
    height: size.height * zoom,
  }
}

function distanceToConnectionCurve({
  pointX,
  pointY,
  sourceX,
  sourceY,
  targetX,
  targetY,
  curve,
}: {
  pointX: number
  pointY: number
  sourceX: number
  sourceY: number
  targetX: number
  targetY: number
  curve: number
}): number {
  const control1X = sourceX + curve
  const control2X = targetX - curve
  let previousX = sourceX
  let previousY = sourceY
  let best = Number.POSITIVE_INFINITY

  for (let step = 1; step <= CONNECTION_HIT_SAMPLE_SEGMENTS; step += 1) {
    const t = step / CONNECTION_HIT_SAMPLE_SEGMENTS
    const inverse = 1 - t
    const a = inverse * inverse * inverse
    const b = 3 * inverse * inverse * t
    const c = 3 * inverse * t * t
    const d = t * t * t
    const x = a * sourceX + b * control1X + c * control2X + d * targetX
    const y = a * sourceY + b * sourceY + c * targetY + d * targetY
    best = Math.min(best, distanceToSegment(pointX, pointY, previousX, previousY, x, y))
    previousX = x
    previousY = y
  }

  return best
}

function distanceToSegment(
  pointX: number,
  pointY: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): number {
  const deltaX = endX - startX
  const deltaY = endY - startY
  const lengthSq = deltaX * deltaX + deltaY * deltaY
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((pointX - startX) * deltaX + (pointY - startY) * deltaY) / lengthSq))
  const nearestX = startX + t * deltaX
  const nearestY = startY + t * deltaY
  return Math.hypot(pointX - nearestX, pointY - nearestY)
}

export function hitTestSceneCardAtBoardPoint({
  candidates,
  boardX,
  boardY,
  measuredCardSizeById,
  cardById,
}: {
  candidates: readonly Card[]
  boardX: number
  boardY: number
  measuredCardSizeById?: (cardId: string) => { width: number; height: number } | undefined
  cardById?: (cardId: string) => Card | undefined
}): Card | null {
  let hit: { card: Card; layer: number; order: number } | null = null

  for (let order = 0; order < candidates.length; order += 1) {
    const indexedCard = candidates[order]
    const card = cardById?.(indexedCard.id) ?? indexedCard
    const size = resolvedCardSize(card, measuredCardSizeById?.(card.id))
    const inside =
      boardX >= card.position.x &&
      boardX <= card.position.x + size.width &&
      boardY >= card.position.y &&
      boardY <= card.position.y + size.height
    if (!inside) continue
    const layer = renderLayer(card, order)
    if (!hit || layer > hit.layer || (layer === hit.layer && order > hit.order)) {
      hit = { card, layer, order }
    }
  }

  return hit?.card ?? null
}

function computeSummaryForCard(card: Card): CanvasCardSummary {
  boardScenePerfCounters.summaryComputations += 1
  boardScenePerfCounters.summaryCardIds.add(card.id)
  return summaryForCard(card)
}

function computeCardTextWeight(card: Card, outputTextLength: number): number {
  boardScenePerfCounters.weightComputations += 1
  boardScenePerfCounters.weightCardIds.add(card.id)
  return cardTextWeight(card, outputTextLength)
}

function outputTextLengthsByCardId(outputs: readonly Output[]): Map<string, number> {
  const lengths = new Map<string, number>()
  for (const output of outputs) {
    const chosenId = output.chosenVersionId ?? output.versions[output.versions.length - 1]?.id
    const chosen = output.versions.find((version) => version.id === chosenId)
    lengths.set(output.resultCardId, chosen?.text.length ?? 0)
  }
  return lengths
}

function cardTextWeight(card: Card, outputTextLength: number): number {
  const ownTextLength = card.blocks.reduce((sum, block) => sum + block.text.length, 0)
  const assetWeight = (card.assets?.length ?? 0) * ASSET_TEXT_WEIGHT
  return ownTextLength + outputTextLength + assetWeight
}

function storedLayer(card: Card, fallback: number): number {
  return typeof card.zIndex === 'number' && Number.isFinite(card.zIndex) ? card.zIndex : fallback
}

function isSupersetOf(container: ReadonlySet<string>, contained: ReadonlySet<string>): boolean {
  if (contained.size > container.size) return false
  for (const id of contained) {
    if (!container.has(id)) return false
  }
  return true
}

function reuseSetForCards(cards: readonly Card[], previous?: ReadonlySet<string>): ReadonlySet<string> {
  if (previous && previous.size === cards.length) {
    let same = true
    for (const card of cards) {
      if (!previous.has(card.id)) {
        same = false
        break
      }
    }
    if (same) return previous
  }
  return cards.length ? new Set(cards.map((card) => card.id)) : EMPTY_IDS
}

function reuseIdSet(ids: ReadonlySet<string>, previous?: ReadonlySet<string>): ReadonlySet<string> {
  if (previous && previous.size === ids.size) {
    for (const id of ids) {
      if (!previous.has(id)) return ids
    }
    return previous
  }
  return ids.size ? ids : EMPTY_IDS
}

function reuseViewport(viewport: BoardViewport, previous?: BoardViewport): BoardViewport {
  return previous && previous.x === viewport.x && previous.y === viewport.y && previous.zoom === viewport.zoom
    ? previous
    : viewport
}

function reuseCardArray<T extends readonly Card[]>(cards: T, previous?: readonly Card[]): T {
  if (previous && previous.length === cards.length && cards.every((card, index) => previous[index] === card)) {
    return previous as T
  }
  return cards
}

function reuseConnectionArray(connections: Connection[], previous?: readonly Connection[]): Connection[] {
  if (
    previous &&
    previous.length === connections.length &&
    connections.every((connection, index) => previous[index] === connection)
  ) {
    return previous as Connection[]
  }
  return connections
}

function reuseMapByEntries<T>(
  next: Map<string, T>,
  previous?: ReadonlyMap<string, T>,
): ReadonlyMap<string, T> {
  if (previous && previous.size === next.size) {
    let same = true
    for (const [key, value] of next) {
      if (previous.get(key) !== value) {
        same = false
        break
      }
    }
    if (same) return previous
  }
  return next
}
