import {
  PROFILE_RENDERER_CHECKPOINT_ACK_EVENT,
  PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT,
  type ProfileRendererCheckpointAck,
  type ProfileRendererCheckpointRequest,
  InstalledProfileBridge,
  type ProfileBridgeHydration,
  type ProfileBridgeIdeaClosureExportRequest,
  type ProfileBridgeIdeaClosureExportResult,
  type ProfileBridgeImportIdeaClosureRequest,
  type ProfileBridgeImportIdeaClosureResult,
  type ProfileBridgePortableExportRequest,
  type ProfileBridgePortableExportResult,
  type ProfileBridgeRecoveryInspection,
  type ProfileBridgeRecoveryRestoreReceipt,
  type ProfileBridgeRestorePortableBackupReceipt,
  type ProfileBridgeRestorePortableBackupRequest,
  type ProfileBridgeStartFreshReceipt,
  type RendererProfileProjection,
} from '../../electron/profileBridgeContract'
import {
  GUI_PROFILE_PROJECTION_VERSION,
  stampedOriginFitsTemplates,
  type GuiBoardDelta,
  type GuiNewModOrigin,
  type GuiUserModTemplate,
} from '../persistence/profileGuiProjection'
import {
  validateProfileModDocumentTransport,
  type ProfileModDocument,
} from '../persistence/profileModRecords'
import {
  PROFILE_PORTABLE_LIFECYCLE_VERSION,
  type ProfileDuplicateIdeaRequest,
  type ProfileIdeaLifecycleReceipt,
  type ProfileServiceFailure,
  type ProfileSnapshot,
} from '../persistence/profileServiceContract'
import { captureProfileGuiInertJson } from '../persistence/profileGuiSaveScheduler'
import { isProfileIntentActorId } from '../persistence/profileIntentActor'
import { listModPartIdentities, remapModPartIdentities } from '../mods'
import { PROFILE_BUILT_IN_MOD_TEMPLATES } from '../persistence/profileBuiltInMods'
import {
  captureStampedProfileModOrigin,
  type ProfileModOriginCompanion,
  type ProfileModTemplateRevision,
} from './profileModOrigins'
import type { IdeaSummary, SavedBoard } from './types'
import { newId } from '../shared/ids'
import { mergeLiveProfileAuthority } from './profileLiveAuthorityMerge'
import { editClosedBoard, onlyRunProgressChanged } from './closedBoardEdit'

export type ProfileRendererEnvironment = Readonly<Record<string, unknown>> & Readonly<{
  eidoDesktop?: unknown
  eidoProfile?: unknown
  location?: unknown
}>

export type ProfileRendererSelectionOptions = Readonly<{
  mode?: 'browser-development'
}>

export type BrowserDevelopmentPersistence = Readonly<{
  kind: 'browser-development'
}>

export type PackagedProfilePersistence = Readonly<{
  kind: 'packaged-profile'
  persistence: ProfileRendererPersistence
}>

export type ProfileRendererPersistenceSelection =
  | BrowserDevelopmentPersistence
  | PackagedProfilePersistence

const REQUIRED_PROFILE_BRIDGE_METHODS = [
  'runtimeProbe',
  'hydrate',
  'ackHydration',
  'createOrdinaryIdea',
  'commitGuiProjection',
  'flush',
  'status',
  'capabilities',
  'query',
  'exportPortable',
  'duplicateIdea',
  'importIdeaClosure',
  'inspectRecovery',
  'restoreRecovery',
  'startFresh',
] as const satisfies readonly (keyof InstalledProfileBridge)[]

export type ProfileRendererHydration = Readonly<{
  intentActorId: string
  idea: IdeaSummary
  board: SavedBoard
  ideas: readonly IdeaSummary[]
  userModTemplates: readonly GuiUserModTemplate[]
  modOrigins: Readonly<Record<string, GuiNewModOrigin>>
}>

export type ProfileRendererAuthoritativeUpdate = Readonly<{
  previousRevision: number
  revision: number
  previous: ProfileRendererHydration
  next: ProfileRendererHydration
  authoritativeTransition: Readonly<{
    previous: ProfileRendererHydration
    next: ProfileRendererHydration
  }>
}>

export type ProfileRendererAuthoritativeApplyResult = Readonly<{
  status: 'applied' | 'blocked' | 'stale'
  revision: number
}>

export type ProfileRendererSaveReceiptMeta = Readonly<{
  generation: number
  activeIdeaId: string
  savedAt: string
  catalogMutation: boolean
}>

export type ProfileRendererStateSink = Readonly<{
  applyHydration(hydration: ProfileRendererHydration): undefined
  applyAuthoritativeUpdate(
    update: ProfileRendererAuthoritativeUpdate,
  ): ProfileRendererAuthoritativeApplyResult
  admitHydration(): undefined
  flushDeferredEdits?(state: ProfileRendererCommitState): void
  applySaveStatus(
    status: ProfileRendererSaveStatus,
    meta?: ProfileRendererSaveReceiptMeta,
  ): void
  applyTerminalFailure(failure: ProfileRendererTerminalFailure): void
}>

export type ProfileRendererTerminalFailure = Readonly<{
  kind: 'terminal'
  error: ProfileRendererPersistenceError
}>

export type ProfileRendererPersistence = Readonly<{
  connectStateSink(sink: ProfileRendererStateSink): void
  hydrate(): Promise<ProfileRendererHydration>
  applyAuthoritativeSnapshot(snapshot: ProfileSnapshot): ProfileRendererAuthoritativeApplyResult
  waitForProfileOperation(): Promise<void> | undefined
  beginAuthoritativeMutation(
    state: ProfileRendererCommitState,
    recaptureState?: () => ProfileRendererCommitState,
  ): Promise<ProfileRendererFlushReceipt>
  captureAuthoritativeMutationProgress(state: ProfileRendererCommitState): boolean
  sealAuthoritativeMutation(state: ProfileRendererCommitState): Promise<ProfileRendererFlushReceipt>
  finishAuthoritativeMutation(): Promise<ProfileRendererFlushReceipt>
  stampModTemplate(templateId: string): ProfileModOriginCompanion
  schedule(state: ProfileRendererCommitState): number
  flush(): Promise<ProfileRendererFlushReceipt>
  getCommittedGeneration?(): number
  peekIdea(id: string): ProfileRendererHydration | null
  getCachedBoards(): Readonly<Record<string, SavedBoard>>
  updateIdeaBoard?(
    ideaId: string,
    mutate: (board: SavedBoard) => SavedBoard | null,
    onStaged?: (idea: IdeaSummary) => void,
  ): Promise<IdeaSummary | 'active' | null>
  loadIdea(id: string): Promise<ProfileRendererHydration | null>
  createOrdinaryIdea(name?: string): Promise<ProfileRendererHydration>
  renameIdea(id: string, name: string): Promise<ProfileRendererHydration>
  renameCurrentIdea(name: string, targetIdeaId?: string): Promise<ProfileRendererHydration>
  deleteIdea(id: string, options?: Readonly<{ inOneSave?: boolean }>): Promise<ProfileRendererHydration>
  openSavedProfileAfterRefusedSave?(): Promise<ProfileRendererPersistence>
  getBoardsBeforeRefusedSave?(): Readonly<Record<string, SavedBoard>>
  duplicateIdea(sourceIdeaId: string, name?: string): Promise<ProfileRendererLifecycleResult>
  duplicateCurrentIdea(name?: string): Promise<ProfileRendererLifecycleResult>
  exportPortable(request: ProfileRendererPortableExportRequest): Promise<ProfileBridgePortableExportResult>
  exportIdeaClosure(
    request: ProfileRendererIdeaClosureExportRequest,
  ): Promise<ProfileBridgeIdeaClosureExportResult>
  importIdeaClosure(
    request: ProfileRendererImportIdeaClosureRequest,
  ): Promise<ProfileRendererImportIdeaClosureResult>
  restorePortableBackup(
    request: ProfileRendererRestorePortableBackupRequest,
  ): Promise<ProfileRendererRestorePortableBackupResult>
  inspectRecovery(): Promise<ProfileBridgeRecoveryInspection>
  restoreRecovery(candidateId: string): Promise<ProfileRendererRecoveryRestoreResult>
  startFreshProfile(): Promise<ProfileRendererStartFreshResult>
}>

export type ProfileRendererCommitState = Readonly<{
  activeIdeaId: string
  ideas: readonly IdeaSummary[]
  board: SavedBoard
  userModTemplates: readonly GuiUserModTemplate[]
  newModOrigins: Readonly<Record<string, GuiNewModOrigin>>
}>

export type ProfileRendererFlushReceipt = Readonly<{
  generation: number
  nativeGeneration: number
  revision: number
}>

export type ProfileRendererSaveStatus = 'saving' | 'saved' | 'failed'

export type ProfileRendererPersistenceOptions = Readonly<{
  now?: () => string
  createIdeaId?: () => string
  createOperationIdentity?: () => Readonly<{
    operationId: string
    idempotencyKey: string
  }>
  preferBoardDeltas?: boolean
}>

export type ProfileRendererCheckpointHandlerOptions = Readonly<{
  prepareForCheckpoint?: () => Promise<void>
  failureIsShown?: () => boolean
}>

export type ProfileRendererPortableExportRequest = Readonly<
  Omit<ProfileBridgePortableExportRequest, 'expectedRevision' | 'version'>
>

export type ProfileRendererIdeaClosureExportRequest = Readonly<
  Omit<ProfileBridgeIdeaClosureExportRequest, 'expectedRevision' | 'version'>
>

export type ProfileRendererRestorePortableBackupRequest = Readonly<
  Omit<ProfileBridgeRestorePortableBackupRequest, 'version'>
>

export type ProfileRendererRestorePortableBackupResult =
  | Readonly<{ cancelled: true }>
  | Readonly<{
      receipt: ProfileBridgeRestorePortableBackupReceipt
      hydration: ProfileRendererHydration
    }>

export type ProfileRendererImportIdeaClosureRequest = Readonly<
  Omit<ProfileBridgeImportIdeaClosureRequest, 'expectedRevision' | 'version'>
>

export type ProfileRendererLifecycleResult = Readonly<{
  receipt: ProfileIdeaLifecycleReceipt
  hydration: ProfileRendererHydration
}>

export type ProfileRendererImportIdeaClosureResult =
  | Readonly<{ cancelled: true }>
  | ProfileRendererLifecycleResult

export type ProfileRendererRecoveryRestoreResult = Readonly<{
  receipt: ProfileBridgeRecoveryRestoreReceipt
  hydration: ProfileRendererHydration
}>

export type ProfileRendererStartFreshResult = Readonly<{
  receipt: ProfileBridgeStartFreshReceipt
  hydration: ProfileRendererHydration
}>

export class ProfileRendererPersistenceError extends Error {
  public readonly beforeCatalogSubmission?: boolean
  public readonly beforeTransferIpc?: boolean
  constructor(
    message: string,
    public readonly failure?: ProfileServiceFailure,
    options?: Readonly<{
      beforeCatalogSubmission?: boolean
      beforeTransferIpc?: boolean
    }>,
  ) {
    super(message)
    this.name = 'ProfileRendererPersistenceError'
    if (options?.beforeCatalogSubmission !== undefined) {
      this.beforeCatalogSubmission = options.beforeCatalogSubmission
    }
    if (options?.beforeTransferIpc !== undefined) {
      this.beforeTransferIpc = options.beforeTransferIpc
    }
  }
}

export type ProfileRendererCheckpointPersistence = Pick<
  ProfileRendererPersistence,
  'schedule' | 'flush'
> & Readonly<{
  waitForTransition?: () => Promise<void>
  runSerializedCheckpoint?: (
    captureCurrentState: () => ProfileRendererCommitState,
    prepareForCheckpoint?: () => Promise<void>,
  ) => Promise<ProfileRendererFlushReceipt>
}>

export function registerProfileRendererCheckpointHandler(
  target: EventTarget,
  persistence: ProfileRendererCheckpointPersistence,
  captureCurrentState: () => ProfileRendererCommitState,
  options: ProfileRendererCheckpointHandlerOptions = {},
): () => void {
  let inFlightToken: string | undefined
  let registered = true
  const dispatchAck = (ack: ProfileRendererCheckpointAck) => {
    if (!registered) return
    target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, {
      detail: Object.freeze(ack),
    }))
  }
  const listener: EventListener = (event) => {
    const detail = (event as CustomEvent<unknown>).detail
    if (!isProfileRendererCheckpointRequest(detail) || inFlightToken !== undefined) return
    inFlightToken = detail.token
    const failureShown = options.failureIsShown?.() ?? false
    const checkpoint = async () => {
      if (persistence.runSerializedCheckpoint) {
        return persistence.runSerializedCheckpoint(captureCurrentState, options.prepareForCheckpoint)
      }
      if (options.prepareForCheckpoint) await options.prepareForCheckpoint()
      if (persistence.waitForTransition) await persistence.waitForTransition()
      persistence.schedule(captureCurrentState())
      return persistence.flush()
    }
    void checkpoint()
      .then((receipt) => {
        dispatchAck(Object.freeze({
          token: detail.token,
          ok: true,
          generation: receipt.generation,
          nativeGeneration: receipt.nativeGeneration,
          revision: receipt.revision,
        }))
      })
      .catch(() => {
        dispatchAck(Object.freeze({
          token: detail.token,
          ok: false,
          failureShown,
        }))
      })
      .finally(() => {
        inFlightToken = undefined
      })
  }
  target.addEventListener(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, listener)
  return () => {
    registered = false
    inFlightToken = undefined
    target.removeEventListener(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, listener)
  }
}

function isProfileRendererCheckpointRequest(
  candidate: unknown,
): candidate is ProfileRendererCheckpointRequest {
  if (!candidate || typeof candidate !== 'object') return false
  const record = candidate as Record<string, unknown>
  return Object.keys(record).length === 1
    && typeof record.token === 'string'
    && record.token.length > 0
    && record.token.length <= 256
}

function mergeLifecycleUserModTemplates(
  baseTemplates: readonly GuiUserModTemplate[] | undefined,
  heldTemplates: readonly GuiUserModTemplate[],
  authoritativeTemplates: readonly GuiUserModTemplate[],
): readonly GuiUserModTemplate[] {
  if (!baseTemplates) {
    throw new ProfileRendererPersistenceError('Profile Mod template merge base is unavailable')
  }
  const toUniqueMap = (templates: readonly GuiUserModTemplate[]) => {
    const mapped = new Map(templates.map((template) => [template.templateId, template]))
    if (mapped.size !== templates.length) {
      throw new ProfileRendererPersistenceError('Profile Mod template catalog is ambiguous')
    }
    return mapped
  }
  const base = toUniqueMap(baseTemplates)
  const held = toUniqueMap(heldTemplates)
  const authoritative = toUniqueMap(authoritativeTemplates)
  const orderedIds = [...new Set([
    ...authoritative.keys(),
    ...held.keys(),
    ...base.keys(),
  ])]
  const merged: GuiUserModTemplate[] = []
  for (const id of orderedIds) {
    const selected = selectLifecycleValue(
      `Mod template ${id}`,
      base.get(id),
      held.get(id),
      authoritative.get(id),
    )
    if (selected) merged.push(selected)
  }
  return Object.freeze(merged)
}

function mergeLifecycleIdeaSummaries(
  baseIdeas: readonly IdeaSummary[],
  heldIdeas: readonly IdeaSummary[],
  authoritativeIdeas: readonly IdeaSummary[],
): readonly IdeaSummary[] {
  const toUniqueMap = (ideas: readonly IdeaSummary[]) => {
    const mapped = new Map(ideas.map((idea) => [idea.id, idea]))
    if (mapped.size !== ideas.length) {
      throw new ProfileRendererPersistenceError('Profile Idea catalog is ambiguous')
    }
    return mapped
  }
  const base = toUniqueMap(baseIdeas)
  const held = toUniqueMap(heldIdeas)
  const authoritative = toUniqueMap(authoritativeIdeas)
  const orderedIds = [...new Set([
    ...authoritative.keys(),
    ...held.keys(),
    ...base.keys(),
  ])]
  const merged: IdeaSummary[] = []
  for (const id of orderedIds) {
    const selected = selectLifecycleValue(
      `Idea ${id}`,
      base.get(id),
      held.get(id),
      authoritative.get(id),
    )
    if (selected) merged.push(selected)
  }
  return Object.freeze(merged)
}

function mergeLifecycleBoards(
  ideas: readonly IdeaSummary[],
  baseBoards: Readonly<Record<string, SavedBoard>>,
  heldBoards: Readonly<Record<string, SavedBoard>>,
  authoritativeBoards: Readonly<Record<string, SavedBoard>>,
): Readonly<Record<string, SavedBoard>> {
  const merged: Record<string, SavedBoard> = {}
  for (const idea of ideas) {
    const board = selectLifecycleValue(
      `Idea ${idea.id} Board`,
      baseBoards[idea.id],
      heldBoards[idea.id],
      authoritativeBoards[idea.id],
    )
    if (!board) {
      throw new ProfileRendererPersistenceError(`Profile Idea ${idea.id} has no Board`)
    }
    merged[idea.id] = board
  }
  return Object.freeze(merged)
}

function selectLifecycleValue<Value>(
  label: string,
  base: Value | undefined,
  held: Value | undefined,
  authoritative: Value | undefined,
): Value | undefined {
  const heldChanged = !sameOptionalInertJson(held, base)
  const authoritativeChanged = !sameOptionalInertJson(authoritative, base)
  if (heldChanged && authoritativeChanged) {
    if (!sameOptionalInertJson(held, authoritative)) {
      throw new ProfileRendererPersistenceError(
        `Profile ${label} changed concurrently and cannot be reconciled`,
      )
    }
    return held
  }
  if (heldChanged) return held
  if (authoritativeChanged) return authoritative
  return base
}

function sameOptionalInertJson(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  return deepEqualJson(left, right)
}

function deepEqualJson(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
      if (!deepEqualJson(left[index], right[index])) return false
    }
    return true
  }
  if (Array.isArray(right)) return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  let leftDefined = 0
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index]!
    const leftVal = leftRecord[key]
    if (leftVal === undefined) continue
    leftDefined += 1
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)
      || !deepEqualJson(leftVal, rightRecord[key])) {
      return false
    }
  }
  const rightKeys = Object.keys(rightRecord)
  let rightDefined = 0
  for (let index = 0; index < rightKeys.length; index += 1) {
    if (rightRecord[rightKeys[index]!] !== undefined) rightDefined += 1
  }
  return leftDefined === rightDefined
}

const BOARD_DELTA_THRESHOLD = 32

function buildGuiBoardDelta(base: SavedBoard, next: SavedBoard): GuiBoardDelta | null {
  if (base.version !== next.version) return null
  const baseLog = base.intentLog ?? []
  const nextLog = next.intentLog ?? []
  if (nextLog.length < baseLog.length) return null
  for (let index = 0; index < baseLog.length; index += 1) {
    if (!deepEqualJson(baseLog[index], nextLog[index])) return null
  }

  const baseCardById = new Map(base.cards.map((card) => [card.id, card] as const))
  const nextCardIds = new Set<string>()
  const upsertedCards: SavedBoard['cards'][number][] = []
  const insertedCardIds: string[] = []
  for (const card of next.cards) {
    if (nextCardIds.has(card.id)) return null
    nextCardIds.add(card.id)
    const prev = baseCardById.get(card.id)
    if (!prev) {
      upsertedCards.push(card)
      insertedCardIds.push(card.id)
    } else if (!deepEqualJson(prev, card)) {
      upsertedCards.push(card)
    }
  }
  const deletedCardIds: string[] = []
  for (const card of base.cards) {
    if (!nextCardIds.has(card.id)) deletedCardIds.push(card.id)
  }
  const deletedSet = new Set(deletedCardIds)
  const defaultOrder = [
    ...base.cards.filter((card) => !deletedSet.has(card.id)).map((card) => card.id),
    ...insertedCardIds,
  ]
  let orderChanged = defaultOrder.length !== next.cards.length
  if (!orderChanged) {
    for (let index = 0; index < defaultOrder.length; index += 1) {
      if (defaultOrder[index] !== next.cards[index]!.id) {
        orderChanged = true
        break
      }
    }
  }

  const settingsChanged = !sameOptionalInertJson(base.settings, next.settings)
  const aiSettingsChanged = !sameOptionalInertJson(base.aiSettings, next.aiSettings)
  const connectionsChanged = !deepEqualJson(base.connections, next.connections)
  const outputsChanged = !deepEqualJson(base.outputs, next.outputs)
  const runsChanged = !deepEqualJson(base.runs, next.runs)
  const highlightsChanged = !sameOptionalInertJson(base.highlights ?? [], next.highlights ?? [])
  const highlightTagsChanged = !sameOptionalInertJson(base.highlightTags ?? [], next.highlightTags ?? [])
  const compactionChanged = !sameOptionalInertJson(
    base.compactionSummaries ?? [],
    next.compactionSummaries ?? [],
  )
  const appendedIntentLog = nextLog.length > baseLog.length
    ? nextLog.slice(baseLog.length)
    : undefined

  return {
    version: next.version,
    updatedAt: next.updatedAt,
    ...(settingsChanged ? { hasSettings: true, settings: next.settings } : {}),
    ...(aiSettingsChanged ? { hasAiSettings: true, aiSettings: next.aiSettings } : {}),
    ...(upsertedCards.length > 0 ? { upsertedCards } : {}),
    ...(deletedCardIds.length > 0 ? { deletedCardIds } : {}),
    ...(orderChanged ? { cardOrder: next.cards.map((card) => card.id) } : {}),
    ...(connectionsChanged ? { connections: next.connections } : {}),
    ...(outputsChanged ? { outputs: next.outputs } : {}),
    ...(runsChanged ? { runs: next.runs } : {}),
    ...(highlightsChanged ? { highlights: next.highlights ?? [] } : {}),
    ...(highlightTagsChanged ? { highlightTags: next.highlightTags ?? [] } : {}),
    ...(compactionChanged ? { compactionSummaries: next.compactionSummaries ?? [] } : {}),
    baseIntentLogLength: baseLog.length,
    ...(appendedIntentLog !== undefined ? { appendedIntentLog } : {}),
  }
}

function withOriginsOfKeptMods(
  merged: ReturnType<typeof mergeLiveProfileAuthority>,
  savedOrigins: Readonly<Record<string, GuiNewModOrigin>>,
  knownOrigins: Readonly<Record<string, GuiNewModOrigin>>,
): ReturnType<typeof mergeLiveProfileAuthority> {
  const mods = Object.values(merged.boards).flatMap((board) => board.cards.filter((card) => card.modV2))
  const modIds = new Set(mods.map((mod) => mod.id))
  const stagedOrigins = Object.entries(merged.projection.newModOrigins)
  const neededOrigins = stagedOrigins.filter(([id]) => modIds.has(id))
  const keptOrigins = mods.flatMap((mod) => {
    const origin = savedOrigins[mod.id] ? undefined : knownOrigins[mod.id]
    return origin ? [[mod.id, origin] as const] : []
  })
  if (keptOrigins.length === 0 && neededOrigins.length === stagedOrigins.length) return merged
  return Object.freeze({
    ...merged,
    projection: captureProfileGuiInertJson({
      ...merged.projection,
      newModOrigins: Object.fromEntries([...keptOrigins, ...neededOrigins]),
    }, '$rendererProfileProjection'),
  })
}

function withoutOutdatedOrigins(
  projection: RendererProfileProjection,
  boards: Readonly<Record<string, SavedBoard>>,
  templates: ProfileSnapshot['modTemplates'],
): RendererProfileProjection {
  const outdated = Object.values(boards).flatMap((board) => board.cards.flatMap((card) => {
    const origin = projection.newModOrigins[card.id]
    return card.modV2 && origin?.kind === 'stamped'
      && !stampedOriginFitsTemplates(origin, card.modV2, templates)
      ? [[card.id, { kind: 'direct', instanceId: origin.instanceId }] as const]
      : []
  }))
  if (outdated.length === 0) return projection
  return captureProfileGuiInertJson({
    ...projection,
    newModOrigins: { ...projection.newModOrigins, ...Object.fromEntries(outdated) },
  }, '$rendererProfileProjection')
}

function captureChangedParts(base: SavedBoard, edited: SavedBoard): SavedBoard {
  return Object.freeze(Object.fromEntries(Object.entries(edited).map(([part, value]) => [
    part,
    value === base[part as keyof SavedBoard]
      ? value
      : captureProfileGuiInertJson(value, `$profileBackgroundBoard.${part}`),
  ]))) as unknown as SavedBoard
}

function withWholeClosedBoards(
  projection: RendererProfileProjection,
  boards: Readonly<Record<string, SavedBoard>>,
): RendererProfileProjection | null {
  const { boardDeltas = {}, ...rest } = projection
  const { [projection.activeIdeaId]: openBoardDelta, ...closedBoardDeltas } = boardDeltas
  const closedIdeaIds = Object.keys(closedBoardDeltas)
  if (closedIdeaIds.length === 0) return null
  return captureProfileGuiInertJson({
    ...rest,
    boardReplacements: {
      ...rest.boardReplacements,
      ...Object.fromEntries(closedIdeaIds.map((ideaId) => [ideaId, boards[ideaId]!])),
    },
    ...(openBoardDelta ? { boardDeltas: { [projection.activeIdeaId]: openBoardDelta } } : {}),
  } satisfies RendererProfileProjection, '$rendererProfileProjection')
}

function sameLiveBoardContent(left: SavedBoard, right: SavedBoard): boolean {
  const collections = [
    'cards', 'connections', 'outputs', 'runs',
    'highlights', 'highlightTags', 'intentLog', 'compactionSummaries',
  ] as const
  return left.version === right.version
    && sameOptionalInertJson(left.settings, right.settings)
    && collections.every((key) => sameOptionalInertJson(left[key] ?? [], right[key] ?? []))
}

function outcomeIsUncertain(failure: ProfileServiceFailure): boolean {
  return failure.code === 'internal'
}

export function selectProfileRendererPersistence(
  environment: ProfileRendererEnvironment,
  options: ProfileRendererSelectionOptions = {},
): ProfileRendererPersistenceSelection {
  const hasDesktopSentinel = Object.prototype.hasOwnProperty.call(environment, 'eidoDesktop')
  const hasProfileBridge = Object.prototype.hasOwnProperty.call(environment, 'eidoProfile')
  if (!hasDesktopSentinel && !hasProfileBridge) {
    if (options.mode === 'browser-development' || isLocalBrowserDevelopment(environment.location)) {
      return Object.freeze({ kind: 'browser-development' })
    }
    throw new Error('Packaged Profile bridge is unavailable')
  }
  const bridge = environment.eidoProfile
  if (environment.eidoDesktop !== true || !isInstalledProfileBridge(bridge)) {
    throw new Error('Packaged Profile bridge is unavailable')
  }
  return Object.freeze({
    kind: 'packaged-profile',
    persistence: createProfileRendererPersistence(bridge),
  })
}

function isLocalBrowserDevelopment(location: unknown): boolean {
  if (!location || typeof location !== 'object') return false
  const candidate = location as Record<string, unknown>
  if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return false
  return candidate.hostname === 'localhost'
    || candidate.hostname === '127.0.0.1'
    || candidate.hostname === '[::1]'
}

export function createProfileRendererPersistence(
  bridge: InstalledProfileBridge,
  options: ProfileRendererPersistenceOptions = {},
): ProfileRendererPersistence {
  type PendingRendererCommit = Readonly<{
    generation: number
    projection: RendererProfileProjection
    boards: Readonly<Record<string, SavedBoard>>
    changesUserModTemplates: boolean
  }>

  const now = options.now ?? (() => new Date().toISOString())
  const createIdeaId = options.createIdeaId ?? (() => newId('idea'))
  const createOperationIdentity = options.createOperationIdentity ?? (() => Object.freeze({
    operationId: newId('profile-operation'),
    idempotencyKey: newId('profile-idempotency'),
  }))
  const preferBoardDeltas = options.preferBoardDeltas === true
  let projection: RendererProfileProjection | undefined
  let boardsCache: Readonly<Record<string, SavedBoard>> | undefined
  let serverBoards: Readonly<Record<string, SavedBoard>> | undefined
  let boardsBeforeActiveSave: Readonly<Record<string, SavedBoard>> | undefined
  let templateSources: Readonly<Record<string, Readonly<{
    mod: ProfileModDocument
    revision: ProfileModTemplateRevision
  }>>> | undefined
  let nativeModOrigins: Readonly<Record<string, GuiNewModOrigin>> | undefined
  let stateSink: ProfileRendererStateSink | undefined
  let stateOperationStarted = false
  let revision: number | undefined
  let profileId: string | undefined
  let hydrationRevision: number | undefined
  let latestGeneration = 0
  let nextGeneration = 0
  let latestNativeGeneration = 0
  let latestReceipt: Readonly<{
    localGeneration: number
    nativeGeneration: number
    revision: number
  }> | undefined
  let latestNativeReceipt: Readonly<{ generation: number; revision: number }> | undefined
  const originLatestGeneration = new Map<string, number>()
  const originIntroducedGeneration = new Map<string, number>()
  let activeCommit: Readonly<{
    generation: number
    promise: Promise<void>
  }> | undefined
  let queuedCommit: Readonly<{
    generation: number
    projection: RendererProfileProjection
    boards: Readonly<Record<string, SavedBoard>>
  }> | undefined
  let stateVersion = 0
  const stateWaiters = new Set<() => void>()
  let lifecycleExclusive = false
  let liveAuthoritativeMutation = false
  let liveAuthoritativeProgressCapture = false
  let lifecycleEpoch = 0
  let lifecycleAuthoritativeInstalled = false
  let lifecycleMutationCommitted = false
  let lifecycleHeldCommit: PendingRendererCommit | undefined
  let lifecycleMergeBase: Readonly<{
    projection: RendererProfileProjection
    boards: Readonly<Record<string, SavedBoard>>
  }> | undefined
  let lifecycleMergeAuthority: Readonly<{
    projection: RendererProfileProjection
    boards: Readonly<Record<string, SavedBoard>>
  }> | undefined
  let hydrationAckPending = false
  let recoveryRequired = false
  let recoveryOperationActive = false
  let savedTemplates: ProfileSnapshot['modTemplates'] = []
  let templateSourcesStale = false
  let templateRefreshRequired = false
  const lifecycleWaiters = new Set<() => void>()
  const exportRequests = new Map<string, ProfileBridgePortableExportRequest>()
  const importRequests = new Map<string, ProfileBridgeImportIdeaClosureRequest>()
  let pendingDuplicate: Readonly<{
    sourceIdeaId: string
    name?: string
    request: ProfileDuplicateIdeaRequest
  }> | undefined
  let pendingPeekOpenedAt: Readonly<{
    ideaId: string
    openedAt: string
  }> | undefined
  let pendingCatalogCommit: Readonly<{
    baseProjection: RendererProfileProjection
    baseBoards: Readonly<Record<string, SavedBoard>>
  }> | undefined
  const authoritativeRenamedNames = new Map<string, string>()
  const generationSaveMeta = new Map<number, ProfileRendererSaveReceiptMeta>()
  let intentActorId: string | undefined
  let terminalError: ProfileRendererPersistenceError | undefined

  const emit = (
    status: ProfileRendererSaveStatus,
    meta?: ProfileRendererSaveReceiptMeta,
  ) => {
    try {
      stateSink?.applySaveStatus(status, meta)
    } catch {
    }
  }

  const requireStateSink = (): ProfileRendererStateSink => {
    stateOperationStarted = true
    if (!stateSink) {
      throw new ProfileRendererPersistenceError('Profile renderer state sink is not connected')
    }
    return stateSink
  }

  function enterTerminal(error: unknown, message: string): ProfileRendererPersistenceError {
    const firstTransition = terminalError === undefined
    terminalError ??= error instanceof ProfileRendererPersistenceError
      ? error
      : new ProfileRendererPersistenceError(message)
    emit('failed')
    if (firstTransition) {
      try {
        stateSink?.applyTerminalFailure(Object.freeze({
          kind: 'terminal',
          error: terminalError,
        }))
      } catch {
      }
    }
    const waiters = [...lifecycleWaiters]
    lifecycleWaiters.clear()
    waiters.forEach((resolve) => resolve())
    return terminalError
  }

  const invokeBridge = async <Result>(
    invoke: () => Promise<Result>,
    terminalMessage: string,
  ): Promise<Result> => {
    try {
      return await invoke()
    } catch {
      throw enterTerminal(undefined, terminalMessage)
    }
  }

  const requireHydrated = () => {
    requireStateSink()
    if (terminalError) throw terminalError
    if (recoveryRequired) {
      throw new ProfileRendererPersistenceError('Profile recovery is required')
    }
    if (!projection || !boardsCache || !templateSources || !nativeModOrigins || revision === undefined) {
      throw new ProfileRendererPersistenceError('Profile renderer persistence is not hydrated')
    }
  }

  const retireOrigins = (
    generation: number,
    submittedProjection: RendererProfileProjection,
  ) => {
    if (!projection) return
    const nextOrigins = { ...projection.newModOrigins }
    let changed = false
    for (const originId of Object.keys(submittedProjection.newModOrigins)) {
      if (originLatestGeneration.get(originId) !== generation) continue
      delete nextOrigins[originId]
      originLatestGeneration.delete(originId)
      changed = true
    }
    if (changed) {
      projection = captureProfileGuiInertJson({
        ...projection,
        newModOrigins: nextOrigins,
      }, '$rendererProfileProjection')
    }
  }

  const settleCommit = async (
    generation: number,
    submittedProjection: RendererProfileProjection,
    submittedBoards: Readonly<Record<string, SavedBoard>>,
  ) => {
    try {
      let submitted = await bridge.commitGuiProjection(submittedProjection)
      if (!submitted.ok && submitted.code === 'invalid') {
        const wholeProjection = withWholeClosedBoards(submittedProjection, submittedBoards)
        if (wholeProjection) {
          console.warn('[eido] a closed Board change was refused, saving the whole Board', submitted)
          submitted = await bridge.commitGuiProjection(wholeProjection)
        }
      }
      if (!submitted.ok) {
        throw new ProfileRendererPersistenceError('Profile projection commit failed', submitted)
      }
      const receipt = submitted.value
      if (!positiveSafeInteger(receipt.generation)
        || !nonNegativeSafeInteger(receipt.revision)
        || receipt.durable !== true
        || receipt.dirty !== false
        || hydrationRevision === undefined
        || receipt.revision <= hydrationRevision) {
        throw new ProfileRendererPersistenceError('Profile projection commit was not exact')
      }
      if (latestNativeReceipt
        && receipt.generation === latestNativeReceipt.generation
        && receipt.revision !== latestNativeReceipt.revision) {
        throw new ProfileRendererPersistenceError('Profile native generation changed revision')
      }
      if (latestNativeReceipt && receipt.generation < latestNativeReceipt.generation) {
        throw new ProfileRendererPersistenceError('Profile native generation rewound')
      }
      latestNativeReceipt = Object.freeze({ generation: receipt.generation, revision: receipt.revision })
      latestReceipt = Object.freeze({
        localGeneration: generation,
        nativeGeneration: receipt.generation,
        revision: receipt.revision,
      })
      if (receipt.generation > latestNativeGeneration) {
        latestNativeGeneration = receipt.generation
        revision = receipt.revision
      } else if (receipt.generation === latestNativeGeneration) {
        revision = Math.max(revision ?? receipt.revision, receipt.revision)
      }
      nativeModOrigins = captureProfileGuiInertJson({
        ...nativeModOrigins,
        ...submittedProjection.newModOrigins,
      }, '$profileNativeModOrigins')
      retireOrigins(generation, submittedProjection)
      const receiptMeta = generationSaveMeta.get(generation)
      for (const recordedGen of generationSaveMeta.keys()) {
        if (recordedGen <= generation) generationSaveMeta.delete(recordedGen)
      }
      if (generation === latestGeneration) emit('saved', receiptMeta)
    } catch (error) {
      enterTerminal(error, 'Profile projection outcome is uncertain')
    }
  }

  function stripConsumedOrigins(
    candidate: RendererProfileProjection,
  ): RendererProfileProjection {
    const origins = Object.entries(candidate.newModOrigins)
    if (origins.length === 0) return candidate
    const stillPending = new Set(Object.keys(projection?.newModOrigins ?? {}))
    const savedModCardIds = new Set(Object.values(serverBoards ?? {})
      .flatMap((board) => board.cards.flatMap((card) => card.modV2 ? [card.id] : [])))
    const neededOrigins = origins.filter(([originId]) => (
      !savedModCardIds.has(originId)
        && (stillPending.has(originId) || originIntroducedGeneration.has(originId))
    ))
    if (neededOrigins.length === origins.length) return candidate
    return captureProfileGuiInertJson({
      ...candidate,
      newModOrigins: Object.fromEntries(neededOrigins),
    }, '$rendererProfileProjection')
  }

  function signalState(): void {
    stateVersion += 1
    const waiters = [...stateWaiters]
    stateWaiters.clear()
    waiters.forEach((resolve) => resolve())
  }

  function submitImmediately(
    generation: number,
    queuedProjection: RendererProfileProjection,
    submittedBoards: Readonly<Record<string, SavedBoard>>,
  ): void {
    const addsBoard = queuedProjection.ideas.some(({ id }) => !serverBoards?.[id])
    const wholeProjection = (addsBoard && withWholeClosedBoards(queuedProjection, submittedBoards))
      || queuedProjection
    const submittedProjection = withoutOutdatedOrigins(wholeProjection, submittedBoards, savedTemplates)
    boardsBeforeActiveSave = serverBoards
    serverBoards = submittedBoards
    const originIds = Object.keys(submittedProjection.newModOrigins)
    for (const originId of originIds) {
      originLatestGeneration.set(originId, generation)
      originIntroducedGeneration.delete(originId)
    }
    const task = settleCommit(generation, submittedProjection, submittedBoards)
      .finally(() => {
        activeCommit = undefined
        if (!terminalError) boardsBeforeActiveSave = undefined
        if (!terminalError && queuedCommit) {
          const next = queuedCommit
          queuedCommit = undefined
          submitImmediately(next.generation, stripConsumedOrigins(next.projection), next.boards)
        } else if (terminalError) {
          queuedCommit = undefined
        }
        signalState()
      })
    activeCommit = Object.freeze({ generation, promise: task })
    signalState()
  }

  function maxIsoTimestamp(...candidates: readonly (string | undefined)[]): string {
    let best: string | undefined
    let bestMs = Number.NEGATIVE_INFINITY
    for (const candidate of candidates) {
      if (candidate === undefined) continue
      const ms = Date.parse(candidate)
      if (best === undefined || (!Number.isNaN(ms) && (Number.isNaN(bestMs) || ms > bestMs))) {
        best = candidate
        bestMs = ms
      }
    }
    return best ?? now()
  }

  function boardDeltaIfWorthwhile(base: SavedBoard | undefined, next: SavedBoard): GuiBoardDelta | null {
    return base !== undefined && (
      preferBoardDeltas
      || base.cards.length >= BOARD_DELTA_THRESHOLD
      || (base.intentLog?.length ?? 0) >= BOARD_DELTA_THRESHOLD
    ) ? buildGuiBoardDelta(base, next) : null
  }

  function mergePendingProjection(
    previous: RendererProfileProjection,
    next: RendererProfileProjection,
  ): RendererProfileProjection {
    const survivingIds = new Set(next.ideas.map((idea) => idea.id))
    const previousIdeaById = new Map(previous.ideas.map((idea) => [idea.id, idea]))
    let clampedOpenedAt = false
    const mergedIdeas = next.ideas.map((idea) => {
      const prev = previousIdeaById.get(idea.id)
      const renamedName = authoritativeRenamedNames.get(idea.id)
      if (!prev && renamedName === undefined) return idea
      const monotonicUpdatedAt = maxIsoTimestamp(idea.updatedAt, prev?.updatedAt)
      const monotonicOpenedAt = maxIsoTimestamp(idea.lastOpenedAt, prev?.lastOpenedAt)
      const nextName = renamedName ?? idea.name
      if (monotonicUpdatedAt === idea.updatedAt
        && monotonicOpenedAt === idea.lastOpenedAt
        && nextName === idea.name) {
        return idea
      }
      clampedOpenedAt = true
      return { ...idea, name: nextName, updatedAt: monotonicUpdatedAt, lastOpenedAt: monotonicOpenedAt }
    })
    const mergedReplacements: Record<string, SavedBoard> = { ...next.boardReplacements }
    const mergedDeltas: Record<string, GuiBoardDelta> = { ...(next.boardDeltas ?? {}) }
    let carriedPrevious = false
    for (const [ideaId, board] of Object.entries(previous.boardReplacements)) {
      if (!survivingIds.has(ideaId)) continue
      if (Object.prototype.hasOwnProperty.call(mergedReplacements, ideaId)
        || Object.prototype.hasOwnProperty.call(mergedDeltas, ideaId)) continue
      mergedReplacements[ideaId] = board
      carriedPrevious = true
    }
    for (const [ideaId, delta] of Object.entries(previous.boardDeltas ?? {})) {
      if (!survivingIds.has(ideaId)) continue
      if (Object.prototype.hasOwnProperty.call(mergedReplacements, ideaId)
        || Object.prototype.hasOwnProperty.call(mergedDeltas, ideaId)) continue
      mergedDeltas[ideaId] = delta
      carriedPrevious = true
    }
    if (!carriedPrevious && !clampedOpenedAt) return next
    const hasDeltas = Object.keys(mergedDeltas).length > 0
    return captureProfileGuiInertJson({
      ...next,
      ideas: mergedIdeas,
      boardReplacements: mergedReplacements,
      ...(hasDeltas ? { boardDeltas: mergedDeltas } : {}),
    } satisfies RendererProfileProjection, '$rendererProfileProjection')
  }

  function enqueueCommit(
    generation: number,
    submittedProjection: RendererProfileProjection,
    submittedBoards: Readonly<Record<string, SavedBoard>>,
  ): void {
    if (!activeCommit) {
      submitImmediately(generation, stripConsumedOrigins(submittedProjection), submittedBoards)
      return
    }
    const mergedProjection = queuedCommit
      ? mergePendingProjection(queuedCommit.projection, submittedProjection)
      : submittedProjection
    queuedCommit = Object.freeze({
      generation,
      projection: mergedProjection,
      boards: submittedBoards,
    })
    signalState()
  }

  async function waitForRendererDrain(): Promise<void> {
    while (activeCommit || queuedCommit) {
      const observedVersion = stateVersion
      if (!activeCommit && !queuedCommit) return
      await new Promise<void>((resolve) => {
        if (stateVersion !== observedVersion) resolve()
        else stateWaiters.add(resolve)
      })
    }
  }

  async function waitForLifecycleRelease(): Promise<void> {
    while (lifecycleExclusive) {
      if (terminalError) throw terminalError
      await new Promise<void>((resolve) => {
        if (!lifecycleExclusive || terminalError) resolve()
        else lifecycleWaiters.add(resolve)
      })
    }
    if (terminalError) throw terminalError
  }

  function prepareCommit(
    state: ProfileRendererCommitState,
    baseProjection: RendererProfileProjection,
    baseBoards: Readonly<Record<string, SavedBoard>>,
    retainBaseBoardReplacements: boolean,
    prepareOptions: Readonly<{
      computeMeaningDiff?: boolean
      metadataOnly?: boolean
      catalogMutation?: boolean
      deltaBaseBoards?: Readonly<Record<string, SavedBoard>>
    }> = {},
  ): Readonly<{
      projection: RendererProfileProjection
      boards: Readonly<Record<string, SavedBoard>>
      introducedOriginIds: readonly string[]
      changesUserModTemplates: boolean
      changesRendererMeaning: boolean
    }> {
    const captured = captureProfileGuiInertJson(state, '$profileRendererState')
    if (!captured.ideas.some((idea) => idea.id === captured.activeIdeaId)) {
      throw new ProfileRendererPersistenceError('Renderer state has no active Idea')
    }
    const baseIdeaById = new Map(baseProjection.ideas.map((idea) => [idea.id, idea]))
    const capturedIdeaById = new Map(captured.ideas.map((idea) => [idea.id, idea]))
    const normalizedIdeas = !prepareOptions.catalogMutation && baseIdeaById.has(captured.activeIdeaId)
      ? baseProjection.ideas.map((baseIdea) => {
          if (baseIdea.id !== captured.activeIdeaId) {
            return baseIdea
          }
          const candidateIdea = capturedIdeaById.get(baseIdea.id) ?? baseIdea
          const peekedAt = pendingPeekOpenedAt?.ideaId === baseIdea.id
            ? pendingPeekOpenedAt.openedAt
            : undefined
          const renamedName = authoritativeRenamedNames.get(baseIdea.id)
          if (renamedName !== undefined && candidateIdea.name === renamedName) {
            authoritativeRenamedNames.delete(baseIdea.id)
          }
          const resolvedName = renamedName ?? candidateIdea.name
          const monotonicUpdatedAt = maxIsoTimestamp(candidateIdea.updatedAt, baseIdea.updatedAt)
          const monotonicOpenedAt = maxIsoTimestamp(
            candidateIdea.lastOpenedAt,
            baseIdea.lastOpenedAt,
            peekedAt,
          )
          return resolvedName === candidateIdea.name
            && monotonicUpdatedAt === candidateIdea.updatedAt
            && monotonicOpenedAt === candidateIdea.lastOpenedAt
            ? candidateIdea
            : {
                ...candidateIdea,
                name: resolvedName,
                updatedAt: monotonicUpdatedAt,
                lastOpenedAt: monotonicOpenedAt,
              }
        })
      : captured.ideas.map((idea) => {
          const baseIdea = baseIdeaById.get(idea.id)
          const peekedAt = pendingPeekOpenedAt?.ideaId === idea.id
            ? pendingPeekOpenedAt.openedAt
            : undefined
          const monotonicUpdatedAt = maxIsoTimestamp(idea.updatedAt, baseIdea?.updatedAt)
          const monotonicOpenedAt = maxIsoTimestamp(
            idea.lastOpenedAt,
            baseIdea?.lastOpenedAt,
            peekedAt,
          )
          return monotonicUpdatedAt === idea.updatedAt && monotonicOpenedAt === idea.lastOpenedAt
            ? idea
            : { ...idea, updatedAt: monotonicUpdatedAt, lastOpenedAt: monotonicOpenedAt }
        })
    const ideaIds = new Set(normalizedIdeas.map((idea) => idea.id))
    const boards: Record<string, SavedBoard> = {}
    for (const [ideaId, board] of Object.entries(baseBoards)) {
      if (ideaIds.has(ideaId)) boards[ideaId] = board
    }
    const currentActiveBoardForTimestamp = baseBoards[captured.activeIdeaId]
    const activeBoardUpdatedAt = maxCanonicalIsoTimestamp(
      captured.board.updatedAt,
      currentActiveBoardForTimestamp?.updatedAt,
    )
    const activeBoard: SavedBoard = captured.board.updatedAt === activeBoardUpdatedAt
      ? captured.board
      : { ...captured.board, updatedAt: activeBoardUpdatedAt }
    boards[captured.activeIdeaId] = activeBoard
    const frozenBoards = Object.freeze(boards)
    const userModTemplates = captured.userModTemplates
    const boardReplacements = retainBaseBoardReplacements
      ? Object.fromEntries(Object.entries(baseProjection.boardReplacements)
          .filter(([ideaId]) => ideaIds.has(ideaId))) as Record<string, SavedBoard>
      : {}
    let boardDeltas: Record<string, GuiBoardDelta> | undefined
    if (!prepareOptions.metadataOnly) {
      const deltaBase = !retainBaseBoardReplacements
        ? prepareOptions.deltaBaseBoards?.[captured.activeIdeaId]
        : undefined
      const delta = boardDeltaIfWorthwhile(deltaBase, activeBoard)
      if (delta !== null) {
        boardDeltas = { [captured.activeIdeaId]: delta }
      } else {
        boardReplacements[captured.activeIdeaId] = activeBoard
      }
    }
    const boardModCardIds = new Set<string>()
    for (const board of Object.values(frozenBoards)) {
      for (const card of board.cards) {
        if (card.modV2) boardModCardIds.add(card.id)
      }
    }
    const mergedOrigins = Object.fromEntries(Object.entries({
      ...baseProjection.newModOrigins,
      ...captured.newModOrigins,
    }).filter(([cardId]) => boardModCardIds.has(cardId)))
    const changesUserModTemplates = !deepEqualJson(
      userModTemplates,
      baseProjection.userModTemplates,
    )
    let changesRendererMeaning = false
    if (prepareOptions.computeMeaningDiff) {
      const currentActiveBoard = baseBoards[captured.activeIdeaId]
      changesRendererMeaning = captured.activeIdeaId !== baseProjection.activeIdeaId
        || !deepEqualJson(normalizedIdeas, baseProjection.ideas)
        || !currentActiveBoard
        || !sameLiveBoardContent(activeBoard, currentActiveBoard)
        || changesUserModTemplates
        || !deepEqualJson(mergedOrigins, baseProjection.newModOrigins)
    }
    return Object.freeze({
      projection: captureProfileGuiInertJson({
        projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
        activeIdeaId: captured.activeIdeaId,
        ideas: normalizedIdeas,
        boardReplacements,
        ...(boardDeltas ? { boardDeltas } : {}),
        userModTemplates,
        newModOrigins: mergedOrigins,
      } satisfies RendererProfileProjection, '$rendererProfileProjection'),
      boards: frozenBoards,
      introducedOriginIds: Object.freeze(Object.keys(captured.newModOrigins)
        .filter((cardId) => boardModCardIds.has(cardId))),
      changesUserModTemplates,
      changesRendererMeaning,
    })
  }

  const acceptInstalledSnapshot = (
    installed: ReturnType<typeof installSnapshot>,
    acceptOptions: Readonly<{ allowProfileIdChange?: boolean }> = {},
  ): ProfileRendererHydration => {
    if (activeCommit || queuedCommit) {
      throw new ProfileRendererPersistenceError('Profile snapshot cannot replace pending renderer work')
    }
    if (!acceptOptions.allowProfileIdChange
      && profileId !== undefined
      && profileId !== installed.profileId) {
      throw new ProfileRendererPersistenceError('Profile snapshot identity changed')
    }
    const heldCommit = lifecycleExclusive ? lifecycleHeldCommit : undefined
    const heldIntroductions = lifecycleExclusive
      ? [...originIntroducedGeneration.entries()]
      : []
    profileId = installed.profileId
    projection = installed.projection
    boardsCache = installed.boards
    pendingPeekOpenedAt = undefined
    pendingCatalogCommit = undefined
    authoritativeRenamedNames.clear()
    serverBoards = installed.boards
    templateSources = installed.templateSources
    savedTemplates = installed.savedTemplates
    nativeModOrigins = installed.modOrigins
    revision = installed.revision
    hydrationRevision = installed.revision
    latestGeneration = 0
    nextGeneration = heldCommit?.generation ?? 0
    latestNativeGeneration = 0
    latestReceipt = undefined
    latestNativeReceipt = undefined
    originLatestGeneration.clear()
    originIntroducedGeneration.clear()
    for (const [originId, generation] of heldIntroductions) {
      originIntroducedGeneration.set(originId, generation)
    }
    lifecycleHeldCommit = heldCommit
    templateSourcesStale = Boolean(heldCommit?.changesUserModTemplates)
    templateRefreshRequired = false
    if (lifecycleExclusive) {
      lifecycleMergeAuthority = Object.freeze({
        projection: installed.projection,
        boards: installed.boards,
      })
    }
    return installed.hydration
  }

  const acceptSnapshot = (
    snapshot: ProfileSnapshot,
    candidateIntentActorId: string,
    acceptOptions: Readonly<{ allowProfileIdChange?: boolean }> = {},
  ): ProfileRendererHydration => acceptInstalledSnapshot(
    installSnapshot(snapshot, candidateIntentActorId),
    acceptOptions,
  )

  const reconcileHeldCommit = (
    held: PendingRendererCommit,
  ): PendingRendererCommit => {
    requireHydrated()
    const base = lifecycleMergeBase
    const authoritative = lifecycleMergeAuthority
    if (!base || !authoritative) {
      throw new ProfileRendererPersistenceError('Profile lifecycle merge base is unavailable')
    }
    const ideas = mergeLifecycleIdeaSummaries(
      base.projection.ideas,
      held.projection.ideas,
      authoritative.projection.ideas,
    )
    const activeIdeaId = selectLifecycleValue(
      'active Idea',
      base.projection.activeIdeaId,
      held.projection.activeIdeaId,
      authoritative.projection.activeIdeaId,
    )
    if (!activeIdeaId || !ideas.some((idea) => idea.id === activeIdeaId)) {
      throw new ProfileRendererPersistenceError('Reconciled Profile has no active Idea Board')
    }
    const mergedBoards = mergeLifecycleBoards(
      ideas,
      base.boards,
      held.boards,
      authoritative.boards,
    )
    const activeBoard = mergedBoards[activeIdeaId]
    if (!activeBoard) {
      throw new ProfileRendererPersistenceError('Reconciled Profile has no active Idea Board')
    }
    const userModTemplates = mergeLifecycleUserModTemplates(
      base.projection.userModTemplates,
      held.projection.userModTemplates,
      authoritative.projection.userModTemplates,
    )
    const boardReplacements = Object.fromEntries(Object.entries(mergedBoards)
      .filter(([ideaId, board]) => !sameOptionalInertJson(board, authoritative.boards[ideaId])))
    const replacementModCardIds = new Set(Object.values(boardReplacements)
      .flatMap((board) => board.cards.flatMap((card) => card.modV2 ? [card.id] : [])))
    const newModOrigins = Object.fromEntries(Object.entries(held.projection.newModOrigins)
      .filter(([cardId]) => replacementModCardIds.has(cardId)))
    return Object.freeze({
      generation: held.generation,
      changesUserModTemplates: JSON.stringify(userModTemplates)
        !== JSON.stringify(authoritative.projection.userModTemplates),
      projection: captureProfileGuiInertJson({
        projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
        activeIdeaId,
        ideas,
        boardReplacements,
        userModTemplates,
        newModOrigins,
      } satisfies RendererProfileProjection, '$rendererProfileRebasedProjection'),
      boards: captureProfileGuiInertJson(mergedBoards, '$profileRebasedBoardsCache'),
    })
  }

  const hydrationFromState = (
    candidateProjection: RendererProfileProjection,
    candidateBoards: Readonly<Record<string, SavedBoard>>,
    candidateNativeModOrigins: Readonly<Record<string, GuiNewModOrigin>> = nativeModOrigins!,
  ): ProfileRendererHydration => {
    requireHydrated()
    const userModTemplates = candidateProjection.userModTemplates
    if (!validGuiUserModTemplates(userModTemplates)) {
      throw new ProfileRendererPersistenceError('Current Profile user Mod library is invalid')
    }
    const idea = candidateProjection.ideas.find((candidate) => (
      candidate.id === candidateProjection.activeIdeaId
    ))
    const board = candidateBoards[candidateProjection.activeIdeaId]
    if (!idea || !board) {
      throw new ProfileRendererPersistenceError('Current Profile has no active Idea Board')
    }
    const candidateModCardIds = new Set<string>()
    for (const candidateBoard of Object.values(candidateBoards)) {
      for (const card of candidateBoard.cards) {
        if (!card.modV2) continue
        if (candidateModCardIds.has(card.id)) {
          throw new ProfileRendererPersistenceError(
            `Current Profile Mod Card ${card.id} has ambiguous Board ownership`,
          )
        }
        candidateModCardIds.add(card.id)
      }
    }
    const availableOrigins = {
      ...candidateNativeModOrigins,
      ...candidateProjection.newModOrigins,
    }
    const modOrigins = Object.fromEntries([...candidateModCardIds].map((cardId) => {
      const origin = availableOrigins[cardId]
      if (!origin) {
        throw new ProfileRendererPersistenceError(
          `Current Profile Mod Card ${cardId} has no exact native origin`,
        )
      }
      return [cardId, origin]
    }))
    return captureProfileGuiInertJson({
      intentActorId: intentActorId!,
      idea,
      board,
      ideas: candidateProjection.ideas,
      userModTemplates,
      modOrigins,
    }, '$profileHydration')
  }

  const currentUserModTemplates = (): readonly GuiUserModTemplate[] => {
    requireHydrated()
    return hydrationFromState(projection!, boardsCache!).userModTemplates
  }

  const currentHydration = (): ProfileRendererHydration => {
    requireHydrated()
    return hydrationFromState(projection!, boardsCache!)
  }

  const acceptAndAcknowledgeHydration = async (
    hydration: ProfileBridgeHydration,
    preserveRendererCheckpoint = false,
    allowProfileIdChange = false,
  ): Promise<ProfileRendererHydration> => {
    const { intentActorId: candidateIntentActorId, snapshot, acknowledgement } = hydration
    if (typeof acknowledgement.epoch !== 'string'
      || acknowledgement.epoch.length === 0
      || !nonNegativeSafeInteger(acknowledgement.revision)
      || acknowledgement.revision !== snapshot.revision) {
      throw enterTerminal(undefined, 'Profile hydration acknowledgement was not exact')
    }
    if (!isProfileIntentActorId(candidateIntentActorId)) {
      throw enterTerminal(undefined, 'Profile hydration Intent actor identity was invalid')
    }
    if (intentActorId !== undefined && intentActorId !== candidateIntentActorId) {
      throw enterTerminal(undefined, 'Profile hydration Intent actor identity changed')
    }
    intentActorId ??= candidateIntentActorId
    hydrationAckPending = true
    const rendererCheckpoint = preserveRendererCheckpoint
      ? Object.freeze({
          latestGeneration,
          nextGeneration,
          latestReceipt,
        })
      : undefined
    let installed: ProfileRendererHydration
    try {
      installed = acceptSnapshot(snapshot, candidateIntentActorId, { allowProfileIdChange })
    } catch {
      throw enterTerminal(undefined, 'Profile hydration snapshot was invalid')
    }
    if (rendererCheckpoint) {
      latestGeneration = rendererCheckpoint.latestGeneration
      nextGeneration = Math.max(nextGeneration, rendererCheckpoint.nextGeneration)
      latestNativeGeneration = 0
      latestNativeReceipt = undefined
      latestReceipt = rendererCheckpoint.latestReceipt
        ? Object.freeze({
            localGeneration: rendererCheckpoint.latestReceipt.localGeneration,
            nativeGeneration: 0,
            revision: snapshot.revision,
          })
        : undefined
    }
    let rendererHydration = installed
    try {
      let rollingProjection = projection!
      let rollingBoards = boardsCache!
      if (lifecycleExclusive && lifecycleHeldCommit) {
        const rebased = reconcileHeldCommit(lifecycleHeldCommit)
        lifecycleHeldCommit = rebased
        rollingProjection = rebased.projection
        rollingBoards = rebased.boards
      }
      if (lifecycleExclusive) {
        projection = rollingProjection
        boardsCache = rollingBoards
        lifecycleMergeBase = Object.freeze({
          projection: rollingProjection,
          boards: rollingBoards,
        })
        lifecycleMergeAuthority = Object.freeze({
          projection: rollingProjection,
          boards: rollingBoards,
        })
        rendererHydration = hydrationFromState(rollingProjection, rollingBoards)
      }
      const applicationResult = requireStateSink().applyHydration(rendererHydration)
      if (applicationResult !== undefined) {
        throw new Error('Renderer hydration application must be synchronous')
      }
    } catch {
      throw enterTerminal(undefined, 'Profile renderer hydration application failed')
    }
    try {
      const acknowledged = await bridge.ackHydration(
        acknowledgement.epoch,
        acknowledgement.revision,
      )
      if (!acknowledged.ok
        || acknowledged.value.acknowledged !== true
        || acknowledged.value.epoch !== acknowledgement.epoch
        || acknowledged.value.revision !== acknowledgement.revision) {
        throw enterTerminal(
          acknowledged.ok ? undefined : acknowledged,
          'Profile hydration acknowledgement failed',
        )
      }
      hydrationAckPending = false
      recoveryRequired = false
      try {
        const admissionResult = requireStateSink().admitHydration()
        if (admissionResult !== undefined) {
          throw new Error('Renderer hydration admission must be synchronous')
        }
      } catch {
        throw enterTerminal(undefined, 'Profile renderer hydration admission failed')
      }
      return rendererHydration
    } catch (error) {
      if (error === terminalError) throw error
      throw enterTerminal(error, 'Profile hydration acknowledgement failed')
    }
  }

  const refreshAfterLifecycle = async (preserveRendererCheckpoint = false): Promise<void> => {
    const refreshed = await invokeBridge(
      () => bridge.hydrate(),
      'Profile lifecycle hydration route failed',
    )
    if (!refreshed.ok) {
      throw enterTerminal(
        new ProfileRendererPersistenceError('Profile lifecycle refresh failed', refreshed),
        'Profile lifecycle refresh failed',
      )
    }
    await acceptAndAcknowledgeHydration(refreshed.value, preserveRendererCheckpoint)
    lifecycleAuthoritativeInstalled = true
  }

  const failOperation = (message: string, failure?: ProfileServiceFailure): never => {
    emit('failed')
    throw new ProfileRendererPersistenceError(message, failure)
  }

  const rememberLifecycleRequest = <Request>(cache: Map<string, Request>, key: string, request: Request): Request => {
    cache.set(key, request)
    if (cache.size > 64) cache.delete(cache.keys().next().value!)
    return request
  }

  async function flushRenderer(waitForLifecycle: boolean): Promise<ProfileRendererFlushReceipt> {
    requireHydrated()
    while (true) {
      if (waitForLifecycle) await waitForLifecycleRelease()
      await waitForRendererDrain()
      if (waitForLifecycle && lifecycleExclusive) continue
      if (terminalError) throw terminalError
      const targetGeneration = latestGeneration
      const targetReceipt = targetGeneration === 0
        ? Object.freeze({ nativeGeneration: latestNativeGeneration, revision: revision! })
        : latestReceipt?.localGeneration === targetGeneration ? latestReceipt : undefined
      if (!targetReceipt || revision === undefined) {
        throw new ProfileRendererPersistenceError('Latest renderer generation is not confirmed')
      }
      const result = await invokeBridge(
        () => bridge.flush(),
        'Profile flush route failed',
      )
      if (!result.ok) throw new ProfileRendererPersistenceError('Profile flush failed', result)
      if (waitForLifecycle && lifecycleExclusive) continue
      if (activeCommit || queuedCommit || latestGeneration !== targetGeneration) continue
      if (result.value.generation < targetReceipt.nativeGeneration
        || result.value.revision < targetReceipt.revision) {
        throw new ProfileRendererPersistenceError('Profile flush did not confirm the latest generation')
      }
      latestNativeGeneration = Math.max(latestNativeGeneration, result.value.generation)
      revision = Math.max(revision, result.value.revision)
      return Object.freeze({
        generation: targetGeneration,
        nativeGeneration: result.value.generation,
        revision: result.value.revision,
      })
    }
  }

  async function drainLifecycleHeldCommits(): Promise<void> {
    while (lifecycleHeldCommit) {
      if (terminalError) throw terminalError
      const held = lifecycleHeldCommit
      lifecycleHeldCommit = undefined
      let candidate: PendingRendererCommit
      let rawBase: PendingRendererCommit
      try {
        const sanitized = Object.freeze({
          ...held,
          projection: stripConsumedOrigins(held.projection),
        })
        rawBase = sanitized
        candidate = sanitized
      } catch (error) {
        throw enterTerminal(error, 'Held renderer state could not be reconciled')
      }
      projection = candidate.projection
      boardsCache = candidate.boards
      latestGeneration = candidate.generation
      nextGeneration = Math.max(nextGeneration, candidate.generation)
      if (candidate.changesUserModTemplates) {
        templateSourcesStale = true
        templateRefreshRequired = true
      }
      enqueueCommit(candidate.generation, candidate.projection, candidate.boards)
      await flushRenderer(false)
      lifecycleMergeBase = Object.freeze({
        projection: rawBase.projection,
        boards: rawBase.boards,
      })
      if (lifecycleAuthoritativeInstalled) {
        lifecycleMergeAuthority = Object.freeze({ projection: projection!, boards: boardsCache! })
      }
      if (!templateRefreshRequired && !heldCommitChangesUserModTemplates()) {
        templateSourcesStale = false
      }
    }
  }

  function heldCommitChangesUserModTemplates(): boolean {
    return lifecycleHeldCommit?.changesUserModTemplates ?? false
  }

  async function stabilizeLifecycleGate(): Promise<void> {
    while (templateRefreshRequired || lifecycleHeldCommit) {
      if (terminalError) throw terminalError
      if (templateRefreshRequired) {
        await refreshAfterLifecycle(true)
      } else {
        await drainLifecycleHeldCommits()
      }
    }
  }

  function releaseLifecycleGate(expectedGeneration: number): void {
    const releaseError = !terminalError
      && (lifecycleHeldCommit !== undefined
        || templateSourcesStale
        || templateRefreshRequired
        || nextGeneration !== expectedGeneration)
      ? enterTerminal(undefined, 'Profile lifecycle gate changed during release')
      : undefined
    lifecycleExclusive = false
    liveAuthoritativeMutation = false
    liveAuthoritativeProgressCapture = false
    lifecycleAuthoritativeInstalled = false
    lifecycleMutationCommitted = false
    lifecycleHeldCommit = undefined
    lifecycleMergeBase = undefined
    lifecycleMergeAuthority = undefined
    const waiters = [...lifecycleWaiters]
    lifecycleWaiters.clear()
    waiters.forEach((resolve) => resolve())
    if (releaseError) throw releaseError
  }

  function stateMatchesAuthoritativeActiveBoard(
    state: ProfileRendererCommitState,
    baseProjection: RendererProfileProjection,
  ): boolean {
    return state.activeIdeaId === baseProjection.activeIdeaId
      && baseProjection.ideas.some((idea) => idea.id === state.activeIdeaId)
  }

  async function beginLiveAuthoritativeMutation(
    state: ProfileRendererCommitState,
    recaptureState?: () => ProfileRendererCommitState,
  ): Promise<ProfileRendererFlushReceipt> {
    requireHydrated()
    let waitedForLifecycle = false
    if (lifecycleExclusive) {
      if (liveAuthoritativeMutation) {
        throw new ProfileRendererPersistenceError('Another Profile authority operation is active')
      }
      waitedForLifecycle = true
      await waitForLifecycleRelease()
      requireHydrated()
      if (lifecycleExclusive) {
        throw new ProfileRendererPersistenceError('Another Profile authority operation is active')
      }
    }
    const candidateState = waitedForLifecycle ? recaptureState?.() : state
    if (
      candidateState
      && (!pendingCatalogCommit || candidateState.activeIdeaId === projection!.activeIdeaId)
      && stateMatchesAuthoritativeActiveBoard(candidateState, projection!)
    ) {
      requireStateSink().flushDeferredEdits?.(candidateState)
      const prepared = prepareCommit(candidateState, projection!, boardsCache!, false, {
        computeMeaningDiff: true,
      })
      if (prepared.changesRendererMeaning) scheduleCommit(candidateState)
    }
    lifecycleExclusive = true
    liveAuthoritativeMutation = true
    liveAuthoritativeProgressCapture = true
    lifecycleEpoch += 1
    lifecycleAuthoritativeInstalled = false
    lifecycleMutationCommitted = false
    lifecycleMergeBase = Object.freeze({ projection: projection!, boards: boardsCache! })
    try {
      return await flushRenderer(false)
    } catch (error) {
      try {
        releaseLifecycleGate(nextGeneration)
      } catch {
      }
      throw error
    }
  }

  async function finishLiveAuthoritativeMutation(): Promise<ProfileRendererFlushReceipt> {
    requireHydrated()
    if (!lifecycleExclusive || !liveAuthoritativeMutation) {
      throw new ProfileRendererPersistenceError('No live Profile authority operation is active')
    }
    liveAuthoritativeProgressCapture = false
    let expectedReleaseGeneration = nextGeneration
    try {
      let receipt: ProfileRendererFlushReceipt
      do {
        await stabilizeLifecycleGate()
        receipt = await flushRenderer(false)
      } while (templateRefreshRequired || lifecycleHeldCommit)
      expectedReleaseGeneration = nextGeneration
      return receipt
    } finally {
      releaseLifecycleGate(expectedReleaseGeneration)
    }
  }

  async function sealLiveAuthoritativeMutation(
    state: ProfileRendererCommitState,
  ): Promise<ProfileRendererFlushReceipt> {
    requireHydrated()
    if (!lifecycleExclusive || !liveAuthoritativeMutation) {
      throw new ProfileRendererPersistenceError('No live Profile authority operation is active')
    }
    liveAuthoritativeProgressCapture = false
    publicPersistence.schedule(state)
    await stabilizeLifecycleGate()
    return flushRenderer(false)
  }

  async function refreshTemplateSourcesAfterFlush(): Promise<ProfileRendererFlushReceipt> {
    while (true) {
      if (!templateRefreshRequired) {
        const receipt = await flushRenderer(true)
        if (!templateRefreshRequired) return receipt
        continue
      }
      if (lifecycleExclusive) {
        await waitForLifecycleRelease()
        continue
      }
      lifecycleExclusive = true
      lifecycleEpoch += 1
      lifecycleAuthoritativeInstalled = false
      lifecycleMutationCommitted = false
      lifecycleMergeBase = Object.freeze({ projection: projection!, boards: boardsCache! })
      let expectedReleaseGeneration = nextGeneration
      try {
        while (templateRefreshRequired || lifecycleHeldCommit) {
          await stabilizeLifecycleGate()
        }
        expectedReleaseGeneration = nextGeneration
      } finally {
        releaseLifecycleGate(expectedReleaseGeneration)
      }
    }
  }

  const withLifecycleCheckpoint = async <Value, Result>(
    operation: (revision: number) => Promise<Value>,
    complete: (value: Value) => Result,
  ): Promise<Result> => {
    requireHydrated()
    if (lifecycleExclusive) {
      throw new ProfileRendererPersistenceError('Another Profile lifecycle operation is active')
    }
    lifecycleExclusive = true
    lifecycleEpoch += 1
    lifecycleAuthoritativeInstalled = false
    lifecycleMutationCommitted = false
    lifecycleMergeBase = Object.freeze({ projection: projection!, boards: boardsCache! })
    let expectedReleaseGeneration = nextGeneration
    try {
      let value: Value | undefined
      let operationError: unknown
      try {
        let checkpoint = await flushRenderer(false)
        while (templateRefreshRequired) {
          await refreshAfterLifecycle(true)
          checkpoint = await flushRenderer(false)
        }
        value = await operation(checkpoint.revision)
      } catch (error) {
        operationError = error
      }
      try {
        if (lifecycleMutationCommitted && !lifecycleAuthoritativeInstalled) {
          lifecycleHeldCommit = undefined
          if (!terminalError) {
            operationError = enterTerminal(
              operationError,
              'Profile lifecycle mutation could not be authoritatively rehydrated',
            )
          }
        } else if (!terminalError) {
          while (templateRefreshRequired || lifecycleHeldCommit) {
            await stabilizeLifecycleGate()
          }
        }
      } catch (error) {
        operationError = error
      }
      expectedReleaseGeneration = nextGeneration
      if (operationError) throw operationError
      return complete(value!)
    } finally {
      releaseLifecycleGate(expectedReleaseGeneration)
    }
  }

  const scheduleCommit = (
    state: ProfileRendererCommitState,
    commitOptions: Readonly<{ metadataOnly?: boolean; catalogMutation?: boolean }> = {},
  ): number => {
    requireHydrated()
    if (terminalError) throw terminalError
    if (hydrationAckPending && !lifecycleExclusive) {
      throw new ProfileRendererPersistenceError('Profile hydration acknowledgement is pending')
    }
    const baseProjection = lifecycleHeldCommit?.projection ?? projection!
    const baseBoards = lifecycleHeldCommit?.boards ?? boardsCache!
    const prepared = prepareCommit(state, baseProjection, baseBoards, lifecycleExclusive, {
      metadataOnly: commitOptions.metadataOnly === true,
      catalogMutation: commitOptions.catalogMutation === true,
      deltaBaseBoards: serverBoards,
    })
    nextGeneration += 1
    const generation = nextGeneration
    const activeIdeaSummary = prepared.projection.ideas.find(
      (idea) => idea.id === prepared.projection.activeIdeaId,
    )
    const activeBoardForMeta = prepared.boards[prepared.projection.activeIdeaId]
    const savedAtForMeta = maxIsoTimestamp(
      activeIdeaSummary?.updatedAt,
      activeBoardForMeta?.updatedAt,
    )
    generationSaveMeta.set(generation, Object.freeze({
      generation,
      activeIdeaId: prepared.projection.activeIdeaId,
      savedAt: savedAtForMeta,
      catalogMutation: commitOptions.catalogMutation === true,
    }))
    if (generationSaveMeta.size > 128) {
      const oldest = generationSaveMeta.keys().next().value
      if (oldest !== undefined) generationSaveMeta.delete(oldest)
    }
    for (const originId of prepared.introducedOriginIds) {
      if (!originLatestGeneration.has(originId) && !originIntroducedGeneration.has(originId)) {
        originIntroducedGeneration.set(originId, generation)
      }
    }
    const candidateOriginIds = new Set(Object.keys(prepared.projection.newModOrigins))
    for (const originId of originIntroducedGeneration.keys()) {
      if (!candidateOriginIds.has(originId)) originIntroducedGeneration.delete(originId)
    }
    emit('saving')
    if (lifecycleExclusive) {
      if (prepared.changesUserModTemplates) templateSourcesStale = true
      lifecycleHeldCommit = Object.freeze({
        generation,
        projection: prepared.projection,
        boards: prepared.boards,
        changesUserModTemplates: Boolean(
          lifecycleHeldCommit?.changesUserModTemplates || prepared.changesUserModTemplates,
        ),
      })
      return generation
    }
    projection = prepared.projection
    boardsCache = prepared.boards
    latestGeneration = generation
    if (prepared.changesUserModTemplates) {
      templateSourcesStale = true
      templateRefreshRequired = true
    }
    enqueueCommit(generation, prepared.projection, prepared.boards)
    return generation
  }

  const flushIfPending = async (): Promise<void> => {
    if (activeCommit || queuedCommit || templateRefreshRequired || lifecycleExclusive) {
      await publicPersistence.flush()
    }
  }

  const createOrdinaryIdeaInternal = async (
    name: string,
    clearPendingCatalogOnSuccess: boolean,
    replacedIdeaId?: string,
  ): Promise<ProfileRendererHydration> => {
    let submitted = false
    let catalogToken: Readonly<{
      baseProjection: RendererProfileProjection
      baseBoards: Readonly<Record<string, SavedBoard>>
    }> | undefined
    try {
      await flushIfPending()
      requireHydrated()
      const ideaId = createIdeaId()
      const authorization = await invokeBridge(
        () => bridge.createOrdinaryIdea(ideaId),
        'Ordinary Idea authorization route failed',
      )
      if (!authorization.ok) {
        return failOperation('Ordinary Idea authorization failed', authorization)
      }
      if (authorization.value.ideaId !== ideaId
        || authorization.value.authorized !== true
        || !canonicalTimestamp(authorization.value.createdAt)) {
        return failOperation('Ordinary Idea authorization was not exact')
      }
      await flushIfPending()
      requireHydrated()
      const createdAt = authorization.value.createdAt
      const idea: IdeaSummary = {
        id: ideaId,
        name: name.trim() || 'Untitled idea',
        createdAt,
        updatedAt: createdAt,
        lastOpenedAt: createdAt,
      }
      const board: SavedBoard = {
        version: 1,
        cards: [],
        connections: [],
        outputs: [],
        runs: [],
        updatedAt: createdAt,
      }
      catalogToken = pendingCatalogCommit === undefined
        ? Object.freeze({ baseProjection: projection!, baseBoards: boardsCache! })
        : undefined
      if (catalogToken) pendingCatalogCommit = catalogToken
      scheduleCommit({
        activeIdeaId: ideaId,
        ideas: [...projection!.ideas.filter(({ id }) => id !== replacedIdeaId), idea],
        board,
        userModTemplates: currentUserModTemplates(),
        newModOrigins: {},
      }, { catalogMutation: true })
      submitted = true
      await publicPersistence.flush()
      if (clearPendingCatalogOnSuccess) {
        pendingCatalogCommit = undefined
      }
      return currentHydration()
    } catch (error) {
      if (!submitted) {
        if (catalogToken && pendingCatalogCommit === catalogToken) {
          pendingCatalogCommit = undefined
        }
        if (error instanceof ProfileRendererPersistenceError) {
          throw new ProfileRendererPersistenceError(error.message, error.failure, {
            beforeCatalogSubmission: true,
          })
        }
      }
      throw error
    }
  }

  let catalogOpDepth = 0
  let catalogOpChain: Promise<void> = Promise.resolve()
  const enqueueCatalogOp = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    const startImmediately = catalogOpDepth === 0
    catalogOpDepth += 1
    const run = async (): Promise<Result> => {
      try {
        return await operation()
      } finally {
        catalogOpDepth -= 1
      }
    }
    const next = startImmediately
      ? run()
      : catalogOpChain.then(run, run)
    catalogOpChain = next.then(() => undefined, () => undefined)
    return next
  }

  let publicPersistence: ProfileRendererPersistence

  publicPersistence = Object.freeze({
    connectStateSink(sink) {
      if (stateSink || stateOperationStarted) {
        throw new ProfileRendererPersistenceError('Profile renderer state sink is already fixed')
      }
      if (!sink || typeof sink !== 'object'
        || typeof sink.applyHydration !== 'function'
        || typeof sink.applyAuthoritativeUpdate !== 'function'
        || typeof sink.admitHydration !== 'function'
        || typeof sink.applySaveStatus !== 'function'
        || typeof sink.applyTerminalFailure !== 'function') {
        throw new ProfileRendererPersistenceError('Profile renderer state sink is invalid')
      }
      stateSink = Object.freeze(sink)
    },
    async hydrate() {
      requireStateSink()
      if (terminalError) throw terminalError
      if (recoveryRequired || recoveryOperationActive) {
        throw new ProfileRendererPersistenceError('Profile recovery is required')
      }
      if (lifecycleExclusive) {
        throw new ProfileRendererPersistenceError('Profile hydration cannot overlap lifecycle work')
      }
      if (activeCommit || queuedCommit) {
        throw new ProfileRendererPersistenceError('Profile hydration cannot replace pending renderer work')
      }
      const startedLifecycleEpoch = lifecycleEpoch
      const result = await invokeBridge(
        () => bridge.hydrate(),
        'Profile hydration route failed',
      )
      if (!result.ok) {
        if (result.code === 'corrupt-or-recovery-required') {
          recoveryRequired = true
          throw new ProfileRendererPersistenceError('Profile hydration failed', result)
        }
        throw enterTerminal(
          new ProfileRendererPersistenceError('Profile hydration failed', result),
          'Profile hydration failed',
        )
      }
      if (lifecycleExclusive || lifecycleEpoch !== startedLifecycleEpoch) {
        throw new ProfileRendererPersistenceError('Profile hydration was superseded by lifecycle work')
      }
      return acceptAndAcknowledgeHydration(result.value)
    },
    applyAuthoritativeSnapshot(snapshot) {
      requireHydrated()
      if (terminalError) throw terminalError
      const currentRevision = revision!
      if (recoveryRequired
        || recoveryOperationActive
        || (lifecycleExclusive && !liveAuthoritativeMutation)
        || hydrationAckPending
        || activeCommit
        || queuedCommit) {
        return Object.freeze({ status: 'blocked' as const, revision: currentRevision })
      }

      let candidate: ReturnType<typeof installSnapshot>
      try {
        candidate = installSnapshot(snapshot, intentActorId!)
        if (candidate.profileId !== profileId) {
          throw new ProfileRendererPersistenceError('Profile snapshot identity changed')
        }
      } catch (error) {
        throw enterTerminal(error, 'Authoritative Profile snapshot was invalid')
      }
      if (candidate.revision <= currentRevision) {
        return Object.freeze({ status: 'stale' as const, revision: currentRevision })
      }

      const held = liveAuthoritativeMutation ? lifecycleHeldCommit : undefined
      const activeRendererProjection = held ? held.projection : projection!
      const activeRendererBoards = held ? held.boards : boardsCache!
      let previousHydration: ProfileRendererHydration
      if (liveAuthoritativeMutation && pendingCatalogCommit) {
        if (pendingCatalogCommit.baseProjection.activeIdeaId === activeRendererProjection.activeIdeaId) {
          previousHydration = hydrationFromState(
            captureProfileGuiInertJson({
              ...activeRendererProjection,
              ideas: pendingCatalogCommit.baseProjection.ideas,
            } satisfies RendererProfileProjection, '$rendererProfileProjection'),
            activeRendererBoards,
          )
        } else {
          previousHydration = hydrationFromState(
            captureProfileGuiInertJson({
              ...pendingCatalogCommit.baseProjection,
              userModTemplates: activeRendererProjection.userModTemplates,
            } satisfies RendererProfileProjection, '$rendererProfileProjection'),
            pendingCatalogCommit.baseBoards,
          )
        }
      } else {
        previousHydration = held
          ? hydrationFromState(held.projection, held.boards)
          : currentHydration()
      }
      let authoritativePreviousHydration = previousHydration
      let mergedLiveState: ReturnType<typeof mergeLiveProfileAuthority> | undefined
      let nextHydration = candidate.hydration
      if (liveAuthoritativeMutation) {
        const base = lifecycleMergeBase
        if (!base) {
          throw enterTerminal(undefined, 'Live Profile authority merge base was unavailable')
        }
        try {
          const previousAuthority = lifecycleMergeAuthority ?? base
          authoritativePreviousHydration = hydrationFromState(
            previousAuthority.projection,
            previousAuthority.boards,
          )
          mergedLiveState = withOriginsOfKeptMods(
            mergeLiveProfileAuthority(
              base,
              held ?? base,
              Object.freeze({ projection: candidate.projection, boards: candidate.boards }),
            ),
            candidate.modOrigins,
            nativeModOrigins!,
          )
          nextHydration = hydrationFromState(
            mergedLiveState.projection,
            mergedLiveState.boards,
            candidate.modOrigins,
          )
        } catch (error) {
          throw enterTerminal(error, 'Live Profile authority state could not be reconciled')
        }
      }
      const update = Object.freeze({
        previousRevision: currentRevision,
        revision: candidate.revision,
        previous: previousHydration,
        next: nextHydration,
        authoritativeTransition: Object.freeze({
          previous: authoritativePreviousHydration,
          next: candidate.hydration,
        }),
      })
      let applied: ProfileRendererAuthoritativeApplyResult
      try {
        applied = requireStateSink().applyAuthoritativeUpdate(update)
      } catch (error) {
        throw enterTerminal(error, 'Authoritative Profile renderer application failed')
      }
      if (applied.status === 'blocked') {
        return Object.freeze({ status: 'blocked' as const, revision: currentRevision })
      }
      if (applied.status !== 'applied' || applied.revision !== candidate.revision) {
        throw enterTerminal(undefined, 'Authoritative Profile renderer application was inexact')
      }
      acceptInstalledSnapshot(candidate)
      if (mergedLiveState) {
        const authoritativeState = Object.freeze({
          projection: candidate.projection,
          boards: candidate.boards,
        })
        const hasHeldDelta = !sameOptionalInertJson(
          mergedLiveState,
          authoritativeState,
        )
        lifecycleHeldCommit = hasHeldDelta
          ? Object.freeze({
              generation: held?.generation ?? nextGeneration,
              projection: mergedLiveState.projection,
              boards: mergedLiveState.boards,
              changesUserModTemplates: JSON.stringify(mergedLiveState.projection.userModTemplates)
                !== JSON.stringify(candidate.projection.userModTemplates),
            })
          : undefined
        projection = mergedLiveState.projection
        boardsCache = mergedLiveState.boards
        lifecycleMergeBase = authoritativeState
        lifecycleMergeAuthority = authoritativeState
        lifecycleAuthoritativeInstalled = true
      }
      return Object.freeze({ status: 'applied' as const, revision: candidate.revision })
    },
    waitForProfileOperation: () => lifecycleExclusive ? waitForLifecycleRelease() : undefined,
    beginAuthoritativeMutation: beginLiveAuthoritativeMutation,
    captureAuthoritativeMutationProgress(state) {
      if (!lifecycleExclusive
        || !liveAuthoritativeMutation
        || !liveAuthoritativeProgressCapture) {
        return false
      }
      const baseProjection = lifecycleHeldCommit?.projection ?? projection!
      if (!stateMatchesAuthoritativeActiveBoard(state, baseProjection)) return false
      const baseBoards = lifecycleHeldCommit?.boards ?? boardsCache!
      const prepared = prepareCommit(state, baseProjection, baseBoards, true, {
        computeMeaningDiff: true,
      })
      if (!prepared.changesRendererMeaning) return false
      scheduleCommit(state)
      return true
    },
    sealAuthoritativeMutation: sealLiveAuthoritativeMutation,
    finishAuthoritativeMutation: finishLiveAuthoritativeMutation,
    stampModTemplate(templateId) {
      requireHydrated()
      if (templateSourcesStale || hydrationAckPending) {
        throw new ProfileRendererPersistenceError('Profile Mod template revisions are refreshing')
      }
      const source = templateSources![templateId]
      if (!source) {
        throw new ProfileRendererPersistenceError('Profile Mod template revision is unavailable')
      }
      const remapped = remapModPartIdentities(
        source.mod,
        ({ role }) => newId(`mod-${role}`),
      )
      return captureStampedProfileModOrigin(
        source.mod,
        remapped.value,
        source.revision,
        newId('mod-instance'),
      )
    },
    schedule(state) {
      requireHydrated()
      const baseProjection = lifecycleHeldCommit?.projection ?? projection!
      if (!baseProjection.ideas.some((idea) => idea.id === state.activeIdeaId)) {
        return latestGeneration
      }
      if (pendingCatalogCommit && state.activeIdeaId !== baseProjection.activeIdeaId) {
        return latestGeneration
      }
      return scheduleCommit(state)
    },
    async flush() {
      const receipt = await flushRenderer(true)
      return templateRefreshRequired ? refreshTemplateSourcesAfterFlush() : receipt
    },
    getCommittedGeneration() {
      return latestReceipt?.localGeneration ?? 0
    },
    peekIdea(id) {
      if (terminalError
        || recoveryRequired
        || activeCommit
        || queuedCommit
        || lifecycleExclusive
        || templateRefreshRequired
        || !projection
        || !boardsCache
        || !intentActorId) {
        return null
      }
      const board = boardsCache[id]
      const selected = projection.ideas.find((idea) => idea.id === id)
      if (!board || !selected) return null
      const openedAt = maxIsoTimestamp(selected.lastOpenedAt, now())
      pendingPeekOpenedAt = Object.freeze({ ideaId: id, openedAt })
      const candidateProjection = Object.freeze({
        ...projection,
        activeIdeaId: id,
        ideas: Object.freeze(projection.ideas.map((idea) => (
          idea.id === id ? Object.freeze({ ...idea, lastOpenedAt: openedAt }) : idea
        ))),
      })
      return hydrationFromState(candidateProjection, boardsCache)
    },
    getCachedBoards() {
      return boardsCache ?? Object.freeze({})
    },
    async updateIdeaBoard(ideaId, mutate, onStaged) {
      while (true) {
        requireHydrated()
        if (terminalError) throw terminalError
        if (lifecycleExclusive) {
          await waitForLifecycleRelease()
          continue
        }
        if (hydrationAckPending) {
          throw new ProfileRendererPersistenceError('Profile hydration acknowledgement is pending')
        }
        const baseProjection = projection!
        const baseBoards = boardsCache!
        if (baseProjection.activeIdeaId === ideaId) {
          return 'active'
        }
        const existingBoard = baseBoards[ideaId]
        const existingIdea = baseProjection.ideas.find((idea) => idea.id === ideaId)
        if (!existingBoard || !existingIdea) {
          return null
        }
        const mutated = editClosedBoard(existingBoard, mutate)
        if (!mutated) return null
        const monotonicUpdatedAt = maxCanonicalIsoTimestamp(
          existingBoard.updatedAt,
          existingIdea.updatedAt,
          mutated.updatedAt,
          now(),
        )
        const nextBoard = captureChangedParts(existingBoard, { ...mutated, updatedAt: monotonicUpdatedAt })
        const nextBoards: Readonly<Record<string, SavedBoard>> = Object.freeze({
          ...baseBoards,
          [ideaId]: nextBoard,
        })
        const nextIdea: IdeaSummary = { ...existingIdea, updatedAt: monotonicUpdatedAt }
        const nextIdeas = baseProjection.ideas.map((idea) => (
          idea.id === ideaId ? nextIdea : idea
        ))
        const deltaBase = serverBoards?.[ideaId]
        const delta = deltaBase && onlyRunProgressChanged(deltaBase, nextBoard)
          ? boardDeltaIfWorthwhile(deltaBase, nextBoard)
          : null
        const { boardDeltas: _committedBoardDeltas, ...baseProjectionWithoutDeltas } = baseProjection
        const nextProjection = captureProfileGuiInertJson({
          ...baseProjectionWithoutDeltas,
          ideas: nextIdeas,
          ...(delta
            ? { boardReplacements: {}, boardDeltas: { [ideaId]: delta } }
            : { boardReplacements: { [ideaId]: nextBoard } }),
        } satisfies RendererProfileProjection, '$rendererProfileProjection')
        nextGeneration += 1
        const generation = nextGeneration
        generationSaveMeta.set(generation, Object.freeze({
          generation,
          activeIdeaId: nextProjection.activeIdeaId,
          savedAt: monotonicUpdatedAt,
          catalogMutation: false,
        }))
        if (generationSaveMeta.size > 128) {
          const oldest = generationSaveMeta.keys().next().value
          if (oldest !== undefined) generationSaveMeta.delete(oldest)
        }
        emit('saving')
        projection = nextProjection
        boardsCache = nextBoards
        latestGeneration = generation
        enqueueCommit(generation, nextProjection, nextBoards)
        onStaged?.(nextIdea)
        await publicPersistence.flush()
        return nextIdea
      }
    },
    async loadIdea(id) {
      return enqueueCatalogOp(async () => {
        let submitted = false
        let catalogToken: Readonly<{
          baseProjection: RendererProfileProjection
          baseBoards: Readonly<Record<string, SavedBoard>>
        }> | undefined
        try {
          await flushIfPending()
          requireHydrated()
          const board = boardsCache![id]
          const selected = projection!.ideas.find((idea) => idea.id === id)
          if (!board || !selected) return null
          const peekedOpenedAt = pendingPeekOpenedAt?.ideaId === id
            ? pendingPeekOpenedAt.openedAt
            : undefined
          pendingPeekOpenedAt = undefined
          const openedAt = maxIsoTimestamp(selected.lastOpenedAt, peekedOpenedAt, now())
          const ideas = projection!.ideas.map((idea) => idea.id === id
            ? { ...idea, lastOpenedAt: openedAt }
            : idea)
          const baseProjection = peekedOpenedAt !== undefined
            ? captureProfileGuiInertJson({
                ...projection!,
                activeIdeaId: id,
                ideas: projection!.ideas.map((idea) => (
                  idea.id === id ? { ...idea, lastOpenedAt: peekedOpenedAt } : idea
                )),
              } satisfies RendererProfileProjection, '$rendererProfileProjection')
            : projection!
          catalogToken = pendingCatalogCommit === undefined
            ? Object.freeze({ baseProjection, baseBoards: boardsCache! })
            : undefined
          if (catalogToken) pendingCatalogCommit = catalogToken
          scheduleCommit({
            activeIdeaId: id,
            ideas,
            board,
            userModTemplates: currentUserModTemplates(),
            newModOrigins: {},
          }, { metadataOnly: true, catalogMutation: true })
          submitted = true
          await publicPersistence.flush()
          pendingCatalogCommit = undefined
          return currentHydration()
        } catch (error) {
          if (!submitted) {
            if (catalogToken && pendingCatalogCommit === catalogToken) {
              pendingCatalogCommit = undefined
            }
            if (error instanceof ProfileRendererPersistenceError) {
              throw new ProfileRendererPersistenceError(error.message, error.failure, {
                beforeCatalogSubmission: true,
              })
            }
          }
          throw error
        }
      })
    },
    async createOrdinaryIdea(name = 'Untitled idea') {
      return enqueueCatalogOp(() => createOrdinaryIdeaInternal(name, true))
    },
    async renameIdea(id, name) {
      return enqueueCatalogOp(async () => {
        let submitted = false
        let catalogToken: Readonly<{
          baseProjection: RendererProfileProjection
          baseBoards: Readonly<Record<string, SavedBoard>>
        }> | undefined
        try {
          await flushIfPending()
          const current = currentHydration()
          const target = projection!.ideas.find((idea) => idea.id === id)
          if (!target) {
            pendingCatalogCommit = undefined
            return current
          }
          const renamed = name.trim() || target.name
          const priorRenamed = authoritativeRenamedNames.get(id)
          const ideas = projection!.ideas.map((idea) => idea.id === id
            ? { ...idea, name: renamed, updatedAt: now() }
            : idea)
          catalogToken = pendingCatalogCommit === undefined
            ? Object.freeze({ baseProjection: projection!, baseBoards: boardsCache! })
            : undefined
          if (catalogToken) pendingCatalogCommit = catalogToken
          authoritativeRenamedNames.set(id, renamed)
          try {
            scheduleCommit({
              activeIdeaId: current.idea.id,
              ideas,
              board: current.board,
              userModTemplates: current.userModTemplates,
              newModOrigins: {},
            }, { metadataOnly: true, catalogMutation: true })
            submitted = true
          } catch (error) {
            if (priorRenamed === undefined) authoritativeRenamedNames.delete(id)
            else authoritativeRenamedNames.set(id, priorRenamed)
            throw error
          }
          await publicPersistence.flush()
          pendingCatalogCommit = undefined
          return currentHydration()
        } catch (error) {
          if (!submitted) {
            if (catalogToken && pendingCatalogCommit === catalogToken) {
              pendingCatalogCommit = undefined
            }
            if (error instanceof ProfileRendererPersistenceError) {
              throw new ProfileRendererPersistenceError(error.message, error.failure, {
                beforeCatalogSubmission: true,
              })
            }
          }
          throw error
        }
      })
    },
    async renameCurrentIdea(name, targetIdeaId) {
      requireHydrated()
      const targetId = targetIdeaId
        ?? pendingCatalogCommit?.baseProjection.activeIdeaId
        ?? projection!.activeIdeaId
      return publicPersistence.renameIdea(targetId, name)
    },
    async deleteIdea(id, { inOneSave = false } = {}) {
      return enqueueCatalogOp(async () => {
        let submitted = false
        let successorAttempted = false
        let catalogToken: Readonly<{
          baseProjection: RendererProfileProjection
          baseBoards: Readonly<Record<string, SavedBoard>>
        }> | undefined
        try {
          await flushIfPending()
          requireHydrated()
          if (!projection!.ideas.some((idea) => idea.id === id)) {
            pendingCatalogCommit = undefined
            return currentHydration()
          }
          catalogToken = pendingCatalogCommit === undefined
            ? Object.freeze({ baseProjection: projection!, baseBoards: boardsCache! })
            : undefined
          if (catalogToken) pendingCatalogCommit = catalogToken
          if (projection!.ideas.length === 1) {
            successorAttempted = true
            await createOrdinaryIdeaInternal('Untitled idea', false, inOneSave ? id : undefined)
            submitted = true
            if (catalogToken && pendingCatalogCommit === undefined) {
              catalogToken = Object.freeze({ baseProjection: projection!, baseBoards: boardsCache! })
              pendingCatalogCommit = catalogToken
            }
          }
          const remaining = projection!.ideas.filter((idea) => idea.id !== id)
          const activeIdeaId = projection!.activeIdeaId === id
            ? remaining[0]!.id
            : projection!.activeIdeaId
          const board = boardsCache![activeIdeaId]
          if (!board) return failOperation('Deleted Idea has no safe successor')
          scheduleCommit({
            activeIdeaId,
            ideas: remaining,
            board,
            userModTemplates: currentUserModTemplates(),
            newModOrigins: {},
          }, { metadataOnly: true, catalogMutation: true })
          submitted = true
          await publicPersistence.flush()
          pendingCatalogCommit = undefined
          return currentHydration()
        } catch (error) {
          const beforeSubmission = !submitted && (
            !successorAttempted
            || (error instanceof ProfileRendererPersistenceError && error.beforeCatalogSubmission === true)
          )
          if (beforeSubmission) {
            if (catalogToken && pendingCatalogCommit === catalogToken) {
              pendingCatalogCommit = undefined
            }
            if (error instanceof ProfileRendererPersistenceError) {
              throw new ProfileRendererPersistenceError(error.message, error.failure, {
                beforeCatalogSubmission: true,
              })
            }
          }
          throw error
        }
      })
    },
    getBoardsBeforeRefusedSave() {
      return boardsBeforeActiveSave ?? serverBoards ?? Object.freeze({})
    },
    async openSavedProfileAfterRefusedSave() {
      if (terminalError?.failure?.code !== 'idea-remap-too-large') {
        throw new ProfileRendererPersistenceError('Only a refused save lets the saved Profile be opened again')
      }
      const saved = createProfileRendererPersistence(bridge, options)
      saved.connectStateSink(Object.freeze({
        applyHydration: () => undefined,
        applyAuthoritativeUpdate: ({ revision: current }: ProfileRendererAuthoritativeUpdate) => (
          Object.freeze({ status: 'blocked' as const, revision: current })
        ),
        admitHydration: () => undefined,
        applySaveStatus: () => undefined,
        applyTerminalFailure: () => undefined,
      }))
      await saved.hydrate()
      return saved
    },
    async duplicateIdea(sourceIdeaId, name) {
      return enqueueCatalogOp(() => withLifecycleCheckpoint(
        async (checkpointRevision) => {
          requireHydrated()
          if (!projection!.ideas.some((idea) => idea.id === sourceIdeaId)) {
            return failOperation(`Cannot duplicate unknown Idea ${sourceIdeaId}`)
          }
          const reusable = pendingDuplicate
            && pendingDuplicate.sourceIdeaId === sourceIdeaId
            && pendingDuplicate.name === name
            ? pendingDuplicate.request
            : undefined
          const identity = reusable ? undefined : createOperationIdentity()
          const request = reusable ?? Object.freeze({
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: identity!.operationId,
            idempotencyKey: identity!.idempotencyKey,
            expectedRevision: checkpointRevision,
            sourceIdeaId,
            ...(name === undefined ? {} : { name }),
          } satisfies ProfileDuplicateIdeaRequest)
          pendingDuplicate = Object.freeze({ sourceIdeaId, ...(name === undefined ? {} : { name }), request })
          const result = await invokeBridge(
            () => bridge.duplicateIdea(request),
            'Idea duplication route failed',
          )
          if (!result.ok) {
            if (!outcomeIsUncertain(result)) pendingDuplicate = undefined
            return failOperation('Idea duplication failed', result)
          }
          pendingDuplicate = undefined
          lifecycleMutationCommitted = true
          await refreshAfterLifecycle()
          return result.value
        },
        (receipt) => Object.freeze({ receipt, hydration: currentHydration() }),
      ))
    },
    async duplicateCurrentIdea(name) {
      requireHydrated()
      const targetId = pendingCatalogCommit?.baseProjection.activeIdeaId ?? projection!.activeIdeaId
      return publicPersistence.duplicateIdea(targetId, name)
    },
    async exportPortable(request) {
      return withLifecycleCheckpoint(
        async (checkpointRevision) => {
          const existing = exportRequests.get(request.operationId)
          const effective = existing ?? rememberLifecycleRequest(
            exportRequests,
            request.operationId,
            Object.freeze({
              version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
              operationId: request.operationId,
              expectedRevision: checkpointRevision,
            }),
          )
          const result = await invokeBridge(
            () => bridge.exportPortable(effective),
            'Portable Export route failed',
          )
          if (!result.ok) {
            if (!outcomeIsUncertain(result)) exportRequests.delete(request.operationId)
            return failOperation('Portable Export failed', result)
          }
          exportRequests.delete(request.operationId)
          return result.value
        },
        (result) => result,
      )
    },
    async exportIdeaClosure(request) {
      return withLifecycleCheckpoint(
        async (checkpointRevision) => {
          if (typeof bridge.exportIdeaClosure !== 'function') {
            return failOperation('Single-board export is unavailable in this desktop build')
          }
          const effective = Object.freeze({
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: request.operationId,
            expectedRevision: checkpointRevision,
            sourceIdeaId: request.sourceIdeaId,
            ...(request.suggestedName === undefined ? {} : { suggestedName: request.suggestedName }),
          } satisfies ProfileBridgeIdeaClosureExportRequest)
          const result = await invokeBridge(
            () => bridge.exportIdeaClosure!(effective),
            'Single-board Export route failed',
          )
          if (!result.ok) {
            return failOperation('Single-board Export failed', result)
          }
          return result.value
        },
        (result) => result,
      )
    },
    async restorePortableBackup(request) {
      let transferIpcInvoked = false
      try {
        requireStateSink()
        if (terminalError) throw terminalError
        if (recoveryOperationActive || lifecycleExclusive) {
          throw new ProfileRendererPersistenceError('Another Profile operation is active')
        }
        if (typeof bridge.restorePortableBackup !== 'function') {
          throw new ProfileRendererPersistenceError('Full backup restore is unavailable in this desktop build')
        }
        if (!recoveryRequired) {
          await flushIfPending()
        }
        recoveryOperationActive = true
        try {
          const effective = Object.freeze({
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: request.operationId,
            idempotencyKey: request.idempotencyKey,
          } satisfies ProfileBridgeRestorePortableBackupRequest)
          transferIpcInvoked = true
          const restored = await invokeBridge(
            () => bridge.restorePortableBackup!(effective),
            'Portable backup restore route failed',
          )
          if (!restored.ok) {
            throw new ProfileRendererPersistenceError('Portable backup restore failed', restored)
          }
          if ('cancelled' in restored.value) {
            return Object.freeze({ cancelled: true as const })
          }
          const refreshed = await invokeBridge(
            () => bridge.hydrate(),
            'Portable backup hydration route failed',
          )
          if (!refreshed.ok) {
            throw enterTerminal(
              new ProfileRendererPersistenceError('Portable backup hydration failed', refreshed),
              'Portable backup hydration failed',
            )
          }
          const hydration = await acceptAndAcknowledgeHydration(refreshed.value, false, true)
          return Object.freeze({ receipt: restored.value, hydration })
        } finally {
          recoveryOperationActive = false
        }
      } catch (error) {
        if (!transferIpcInvoked && error instanceof ProfileRendererPersistenceError) {
          throw new ProfileRendererPersistenceError(error.message, error.failure, {
            ...(error.beforeCatalogSubmission !== undefined
              ? { beforeCatalogSubmission: error.beforeCatalogSubmission }
              : {}),
            beforeTransferIpc: true,
          })
        }
        throw error
      }
    },
    async importIdeaClosure(request) {
      let transferIpcInvoked = false
      try {
        return await withLifecycleCheckpoint(
          async (checkpointRevision) => {
            const existing = importRequests.get(request.operationId)
            if (existing && (existing.idempotencyKey !== request.idempotencyKey || existing.name !== request.name)) {
              return failOperation('Idea closure import retry changed its exact request')
            }
            const effective = existing ?? rememberLifecycleRequest(
              importRequests,
              request.operationId,
              Object.freeze({
                version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
                operationId: request.operationId,
                idempotencyKey: request.idempotencyKey,
                expectedRevision: checkpointRevision,
                ...(request.name === undefined ? {} : { name: request.name }),
              }),
            )
            transferIpcInvoked = true
            const result = await invokeBridge(
              () => bridge.importIdeaClosure(effective),
              'Idea closure import route failed',
            )
            if (!result.ok) {
              if (!outcomeIsUncertain(result)) importRequests.delete(request.operationId)
              return failOperation('Idea closure import failed', result)
            }
            const value: ProfileBridgeImportIdeaClosureResult = result.value
            importRequests.delete(request.operationId)
            if ('cancelled' in value) return Object.freeze({ cancelled: true as const })
            lifecycleMutationCommitted = true
            await refreshAfterLifecycle()
            return value
          },
          (value): ProfileRendererImportIdeaClosureResult => (
            'cancelled' in value
              ? Object.freeze({ cancelled: true as const })
              : Object.freeze({ receipt: value, hydration: currentHydration() })
          ),
        )
      } catch (error) {
        if (!transferIpcInvoked && error instanceof ProfileRendererPersistenceError) {
          throw new ProfileRendererPersistenceError(error.message, error.failure, {
            ...(error.beforeCatalogSubmission !== undefined
              ? { beforeCatalogSubmission: error.beforeCatalogSubmission }
              : {}),
            beforeTransferIpc: true,
          })
        }
        throw error
      }
    },
    async inspectRecovery() {
      requireStateSink()
      if (terminalError) throw terminalError
      const result = await invokeBridge(
        () => bridge.inspectRecovery(),
        'Profile recovery inspection route failed',
      )
      if (!result.ok) {
        throw new ProfileRendererPersistenceError('Profile recovery inspection failed', result)
      }
      return result.value
    },
    async restoreRecovery(candidateId) {
      requireStateSink()
      if (terminalError) throw terminalError
      if (recoveryOperationActive || lifecycleExclusive) {
        throw new ProfileRendererPersistenceError('Another Profile recovery operation is active')
      }
      if (!recoveryRequired) await flushIfPending()
      if (recoveryOperationActive || lifecycleExclusive || activeCommit || queuedCommit) {
        throw new ProfileRendererPersistenceError('Another Profile recovery operation is active')
      }
      if (typeof candidateId !== 'string' || candidateId.length === 0 || candidateId.length > 256) {
        throw new ProfileRendererPersistenceError('Profile recovery candidate is invalid')
      }
      recoveryOperationActive = true
      try {
        const restored = await invokeBridge(
          () => bridge.restoreRecovery(candidateId),
          'Profile recovery restore route failed',
        )
        if (!restored.ok) {
          throw new ProfileRendererPersistenceError('Profile recovery restore failed', restored)
        }
        if (restored.value.selectedCandidateId !== candidateId
          || restored.value.revision <= restored.value.previousRevision) {
          throw new ProfileRendererPersistenceError('Profile recovery restore was not exact')
        }
        const refreshed = await invokeBridge(
          () => bridge.hydrate(),
          'Profile recovery hydration route failed',
        )
        if (!refreshed.ok) {
          throw enterTerminal(
            new ProfileRendererPersistenceError('Profile recovery hydration failed', refreshed),
            'Profile recovery hydration failed',
          )
        }
        const hydration = await acceptAndAcknowledgeHydration(refreshed.value)
        return Object.freeze({ receipt: restored.value, hydration })
      } finally {
        recoveryOperationActive = false
      }
    },
    async startFreshProfile() {
      requireStateSink()
      if (terminalError) throw terminalError
      if (!recoveryRequired) {
        throw new ProfileRendererPersistenceError('Profile recovery is not required')
      }
      if (recoveryOperationActive || lifecycleExclusive || activeCommit || queuedCommit) {
        throw new ProfileRendererPersistenceError('Another Profile recovery operation is active')
      }
      recoveryOperationActive = true
      try {
        const fresh = await invokeBridge(
          () => bridge.startFresh(),
          'Profile start-fresh route failed',
        )
        if (!fresh.ok) {
          throw new ProfileRendererPersistenceError('Profile start-fresh failed', fresh)
        }
        if (fresh.value.mode !== 'start-fresh') {
          throw new ProfileRendererPersistenceError('Profile start-fresh receipt was not exact')
        }
        const refreshed = await invokeBridge(
          () => bridge.hydrate(),
          'Profile start-fresh hydration route failed',
        )
        if (!refreshed.ok) {
          throw enterTerminal(
            new ProfileRendererPersistenceError('Profile start-fresh hydration failed', refreshed),
            'Profile start-fresh hydration failed',
          )
        }
        const hydration = await acceptAndAcknowledgeHydration(refreshed.value)
        return Object.freeze({ receipt: fresh.value, hydration })
      } finally {
        recoveryOperationActive = false
      }
    },
  })
  return publicPersistence
}

function currentTemplateMod(template: ProfileSnapshot['modTemplates'][number]): ProfileModDocument {
  const stored = template.payload.mod
  if (template.payload.provenance.kind !== 'built-in') return stored
  const current = PROFILE_BUILT_IN_MOD_TEMPLATES
    .find((candidate) => candidate.templateId === template.recordId)?.mod
  if (!current) return stored
  const partIds = (mod: ProfileModDocument) => (
    listModPartIdentities(mod).map((part) => part.sourceId).join('\n')
  )
  return partIds(current) === partIds(stored) ? current : stored
}

function installSnapshot(
  value: ProfileSnapshot,
  intentActorId: string,
): Readonly<{
  profileId: string
  hydration: ProfileRendererHydration
  projection: RendererProfileProjection
  revision: number
  boards: Readonly<Record<string, SavedBoard>>
  modOrigins: Readonly<Record<string, GuiNewModOrigin>>
  savedTemplates: ProfileSnapshot['modTemplates']
  templateSources: Readonly<Record<string, Readonly<{
    mod: ProfileModDocument
    revision: ProfileModTemplateRevision
  }>>>
}> {
  const snapshot = captureProfileGuiInertJson(value, '$profileSnapshot')
  const idea = snapshot.ideas.find((candidate) => candidate.id === snapshot.activeIdeaId)
  const board = Object.prototype.hasOwnProperty.call(snapshot.boards, snapshot.activeIdeaId)
    ? snapshot.boards[snapshot.activeIdeaId]
    : undefined
  if (!idea || !board) {
    throw new ProfileRendererPersistenceError('Profile snapshot has no active Idea Board')
  }
  const userRecords = snapshot.modTemplates.filter((template) => (
    template.payload.provenance.kind === 'user'
  ))
  const userModTemplates = userRecords.map((template) => ({
    templateId: template.recordId,
    mod: template.payload.mod,
  }))
  if (!validGuiUserModTemplates(userModTemplates)) {
    throw new ProfileRendererPersistenceError('Profile snapshot has an invalid user Mod library')
  }
  const modOrigins = profileModOriginsFromSnapshot(snapshot)
  const hydration = captureProfileGuiInertJson({
    intentActorId,
    idea,
    board,
    ideas: snapshot.ideas,
    userModTemplates,
    modOrigins,
  }, '$profileHydration')
  const rendererProjection = captureProfileGuiInertJson({
    projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
    activeIdeaId: snapshot.activeIdeaId,
    ideas: snapshot.ideas,
    boardReplacements: {},
    userModTemplates,
    newModOrigins: {},
  } satisfies RendererProfileProjection, '$rendererProfileProjection')
  const sources: Record<string, Readonly<{
    mod: ProfileModDocument
    revision: ProfileModTemplateRevision
  }>> = {}
  for (const template of snapshot.modTemplates) {
    if (!validateProfileModDocumentTransport(template.payload.mod).ok
      || Object.prototype.hasOwnProperty.call(sources, template.recordId)) {
      throw new ProfileRendererPersistenceError('Profile snapshot has an ambiguous Mod template revision')
    }
    sources[template.recordId] = Object.freeze({
      mod: currentTemplateMod(template),
      revision: Object.freeze({
        sourceTemplateId: template.recordId,
        sourceTemplateVersion: template.payload.templateVersion,
      }),
    })
  }
  return Object.freeze({
    profileId: snapshot.profileId,
    hydration,
    projection: rendererProjection,
    revision: snapshot.revision,
    boards: captureProfileGuiInertJson(snapshot.boards, '$profileBoardsCache'),
    modOrigins,
    templateSources: Object.freeze(sources),
    savedTemplates: snapshot.modTemplates,
  })
}

function profileModOriginsFromSnapshot(
  snapshot: ProfileSnapshot,
): Readonly<Record<string, GuiNewModOrigin>> {
  const expected = new Map<string, Readonly<{
    ownerId: string
    parentId: string
    mod: ProfileModDocument
  }>>()
  for (const [ideaId, board] of Object.entries(snapshot.boards)) {
    for (const card of board.cards) {
      if (!card.modV2) continue
      if (expected.has(card.id)) {
        throw new ProfileRendererPersistenceError(
          `Profile snapshot Mod Card ${card.id} has ambiguous Board ownership`,
        )
      }
      expected.set(card.id, Object.freeze({
        ownerId: `board:${ideaId}`,
        parentId: card.id,
        mod: card.modV2,
      }))
    }
  }

  const origins: Record<string, GuiNewModOrigin> = {}
  for (const instance of snapshot.modInstances) {
    const match = expected.get(instance.parentId)
    if (!match || Object.prototype.hasOwnProperty.call(origins, instance.parentId)
      || instance.ownerId !== match.ownerId
      || instance.parentId !== match.parentId
      || instance.recordId === instance.parentId
      || !sameOptionalInertJson(instance.payload.mod, match.mod)) {
      throw new ProfileRendererPersistenceError(
        `Profile snapshot Mod ${instance.recordId} has ambiguous native provenance`,
      )
    }
    if (!('idMap' in instance.payload)) {
      origins[instance.parentId] = Object.freeze({
        kind: 'direct',
        instanceId: instance.recordId,
      })
    } else {
      const payload = instance.payload
      origins[instance.parentId] = captureProfileGuiInertJson({
        kind: 'stamped',
        instanceId: instance.recordId,
        sourceTemplateId: payload.source.templateId,
        sourceTemplateVersion: payload.source.templateVersion,
        sourceToInstanceIdMap: payload.idMap,
      } satisfies GuiNewModOrigin, '$profileModOrigin')
    }
  }
  if (Object.keys(origins).length !== expected.size
    || [...expected.keys()].some((cardId) => !Object.prototype.hasOwnProperty.call(origins, cardId))) {
    throw new ProfileRendererPersistenceError('Profile snapshot Mod provenance is incomplete')
  }
  return captureProfileGuiInertJson(origins, '$profileModOrigins')
}

function isInstalledProfileBridge(candidate: unknown): candidate is InstalledProfileBridge {
  return Boolean(candidate)
    && typeof candidate === 'object'
    && REQUIRED_PROFILE_BRIDGE_METHODS.every((method) => (
      typeof (candidate as Record<string, unknown>)[method] === 'function'
    ))
}

function validGuiUserModTemplates(value: unknown): value is readonly GuiUserModTemplate[] {
  if (!Array.isArray(value)) return false
  const templateIds = new Set<string>()
  for (const candidate of value) {
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return false
    const record = candidate as Record<string, unknown>
    if (Object.getPrototypeOf(record) !== Object.prototype
      || Object.keys(record).length !== 2
      || !Object.prototype.hasOwnProperty.call(record, 'templateId')
      || !Object.prototype.hasOwnProperty.call(record, 'mod')
      || typeof record.templateId !== 'string'
      || !record.templateId.trim()
      || templateIds.has(record.templateId)
      || !validateProfileModDocumentTransport(record.mod).ok) {
      return false
    }
    templateIds.add(record.templateId)
  }
  return true
}

function positiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

function canonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const milliseconds = Date.parse(value)
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value
}

function maxCanonicalIsoTimestamp(...values: (string | undefined)[]): string {
  let bestMs = Number.NEGATIVE_INFINITY
  for (const value of values) {
    if (!value) continue
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > bestMs) {
      bestMs = parsed
    }
  }
  return new Date(Number.isFinite(bestMs) ? bestMs : Date.now()).toISOString()
}
