import type {
  Card,
  CompactionSummary,
  Connection,
  Highlight,
  HighlightTag,
  IdeaSummary,
  IntentLogEvent,
  Output,
  RunRecord,
  SavedBoard,
} from '../graph/types'
import { listModPartIdentities } from '../mods'
import {
  decodeProfileModRecord,
  stampedControlsMatchTemplate,
  validateProfileModDocumentTransport,
  type ProfileModDocument,
  type ProfileModIdentityPair,
  type ProfileModInstanceRecord,
  type ProfileModTemplateRecord,
} from './profileModRecords'
import {
  ProfileLogicalProjectionError,
  projectIncrementalGuiLogicalDocument,
  type IncrementalBoardDelta,
  type ProfileAssetProjector,
  type ProfileLogicalDocument,
  type ProfileLogicalRecordSpec,
} from './profileLogicalProjection'
import {
  profileServiceFailure,
  type ProfileServiceFailure,
  type ProfileSettingRecord,
} from './profileServiceContract'
import {
  captureProfileGuiInertJson,
  ProfileGuiJsonCaptureError,
  type ProfileGuiSaveRequest,
} from './profileGuiSaveScheduler'
import { isProfileIntentActorId } from './profileIntentActor'

export const GUI_PROFILE_PROJECTION_VERSION = 2 as const

export type GuiUserModTemplate = Readonly<{
  templateId: string
  mod: ProfileModDocument
}>

export type GuiNewModOrigin =
  | Readonly<{
      kind: 'direct'
      instanceId: string
    }>
  | Readonly<{
      kind: 'stamped'
      instanceId: string
      sourceTemplateId: string
      sourceTemplateVersion: number
      sourceToInstanceIdMap: Readonly<{
        mod: ProfileModIdentityPair
        controls: readonly ProfileModIdentityPair[]
      }>
    }>

export const PROFILE_LOCALE_SETTING_ID = 'profile-setting-locale'

export type GuiPortableProfileSetting = Readonly<{
  id: string
  recordVersion: ProfileSettingRecord['recordVersion']
  classification: 'portable-profile'
  value: ProfileSettingRecord['value']
}>

export type GuiBoardDelta = Readonly<{
  version: SavedBoard['version']
  updatedAt: string
  hasSettings?: boolean
  settings?: SavedBoard['settings']
  hasAiSettings?: boolean
  aiSettings?: SavedBoard['aiSettings']
  upsertedCards?: readonly Card[]
  deletedCardIds?: readonly string[]
  cardOrder?: readonly string[]
  connections?: readonly Connection[]
  outputs?: readonly Output[]
  runs?: readonly RunRecord[]
  highlights?: readonly Highlight[]
  highlightTags?: readonly HighlightTag[]
  compactionSummaries?: readonly CompactionSummary[]
  appendedIntentLog?: readonly IntentLogEvent[]
  baseIntentLogLength?: number
}>

export type GuiProfileProjection = Readonly<{
  projectionVersion: typeof GUI_PROFILE_PROJECTION_VERSION
  profileId: string
  activeIdeaId: string
  ideas: readonly IdeaSummary[]
  boardReplacements: Readonly<Record<string, SavedBoard>>
  boardDeltas?: Readonly<Record<string, GuiBoardDelta>>
  userModTemplates: readonly GuiUserModTemplate[]
  profileSettings: readonly GuiPortableProfileSetting[]
  newModOrigins: Readonly<Record<string, GuiNewModOrigin>>
}>

export type GuiNewModMaterialization = Readonly<{
  origin: GuiNewModOrigin
  profileId: string
  boardRecordId: string
  cardId: string
  committedAt: string
  mod: ProfileModDocument
  sourceTemplate?: ProfileModTemplateRecord
}>

export type GuiOrdinaryNewIdeaAuthorization = Readonly<{
  authorizationId: string
  profileId: string
  baseRevision: number
  ideaId: string
  boardId: string
  createdAt: string
  expiresAt: string
}>

export type GuiProfileOwnerContext = Readonly<{
  trustedActorId: string
  ordinaryNewIdeas: readonly GuiOrdinaryNewIdeaAuthorization[]
}>

export type GuiProfileProjectionRequest = ProfileGuiSaveRequest<
  GuiProfileProjection,
  GuiProfileOwnerContext
>

export type ProfileGuiProjectionDependencies = Readonly<{
  projectAsset: ProfileAssetProjector
  materializeUserModTemplate(input: Readonly<{
    profileId: string
    templateId: string
    committedAt: string
    mod: ProfileModDocument
    existing?: ProfileModTemplateRecord
  }>): ProfileModTemplateRecord
  materializeNewModInstance(input: GuiNewModMaterialization): ProfileModInstanceRecord
}>

export class ProfileGuiProjectionError extends Error {
  constructor(
    public readonly code: 'invalid' | 'conflict' | 'unsupported-future-version',
    message: string,
    public readonly currentRevision?: number,
  ) {
    super(message)
    this.name = 'ProfileGuiProjectionError'
  }
}

export function profileGuiProjectionFailure(error: unknown): ProfileServiceFailure | undefined {
  if (!(error instanceof ProfileGuiProjectionError)) return undefined
  return profileServiceFailure(error.code, {
    ...(error.code === 'conflict' && error.currentRevision !== undefined
      ? { currentRevision: error.currentRevision }
      : {}),
  })
}

export type GuiProfileLogicalProjectionMerge = Readonly<{
  logicalDocument: ProfileLogicalDocument
}>

export function mergeGuiProfileProjectionFromLogical(
  currentLogical: ProfileLogicalDocument,
  candidate: unknown,
  dependencies: ProfileGuiProjectionDependencies,
): GuiProfileLogicalProjectionMerge {
  let captured: unknown
  try {
    captured = captureProfileGuiInertJson(candidate, '$request')
  } catch (error) {
    if (error instanceof ProfileGuiJsonCaptureError) invalid(error.message)
    throw error
  }
  const request = decodeRequest(captured)
  const projection = request.projection
  const ownerContext = request.context
  if (projection.profileId !== currentLogical.head.profileId) {
    invalid('GUI projection targets a different Profile')
  }
  if (request.expectedRevision !== currentLogical.head.revision) {
    throw new ProfileGuiProjectionError(
      'conflict',
      `GUI projection expected revision ${request.expectedRevision}; current revision is ${currentLogical.head.revision}`,
      currentLogical.head.revision,
    )
  }
  if (currentLogical.head.revision >= Number.MAX_SAFE_INTEGER) {
    invalid('Profile revision cannot advance safely')
  }
  if (!isProfileIntentActorId(ownerContext.trustedActorId)) {
    invalid('Trusted GUI actor identity is missing or invalid')
  }

  const currentIdeas = new Map<string, IdeaSummary>()
  const currentBoardUpdatedAt = new Map<string, string>()
  const currentIntentsByBoard = new Map<string, ProfileLogicalRecordSpec[]>()
  const currentModTemplates: ProfileModTemplateRecord[] = []
  const currentModInstances: ProfileModInstanceRecord[] = []
  const currentModInstancesByOwner = new Map<string, ProfileModInstanceRecord[]>()
  for (const rec of currentLogical.records) {
    if (rec.kind === 'idea' && isPlainRecord(rec.payload)) {
      currentIdeas.set(rec.recordId, rec.payload as unknown as IdeaSummary)
    } else if (rec.kind === 'board' && isPlainRecord(rec.payload) && typeof rec.payload.updatedAt === 'string') {
      currentBoardUpdatedAt.set(rec.ownerId, rec.payload.updatedAt)
    } else if (rec.kind === 'intent-event') {
      const list = currentIntentsByBoard.get(rec.ownerId)
      if (list) list.push(rec)
      else currentIntentsByBoard.set(rec.ownerId, [rec])
    } else if (rec.kind === 'mod-template') {
      const decoded = decodeProfileModRecord({
        kind: 'mod-template',
        recordId: rec.recordId,
        ownerId: rec.ownerId,
        parentId: rec.parentId ?? '',
        recordVersion: rec.recordVersion,
        payload: rec.payload,
      })
      if (!decoded.ok || decoded.value.kind !== 'mod-template') {
        invalid(`Current Profile Mod template ${rec.recordId} is invalid`)
      }
      currentModTemplates.push(decoded.value)
    } else if (rec.kind === 'mod-instance') {
      const decoded = decodeProfileModRecord({
        kind: 'mod-instance',
        recordId: rec.recordId,
        ownerId: rec.ownerId,
        parentId: rec.parentId ?? '',
        recordVersion: rec.recordVersion,
        payload: rec.payload,
      })
      if (!decoded.ok || decoded.value.kind !== 'mod-instance') {
        invalid(`Current Profile Mod instance ${rec.recordId} is invalid`)
      }
      currentModInstances.push(decoded.value)
      const list = currentModInstancesByOwner.get(rec.ownerId)
      if (list) list.push(decoded.value)
      else currentModInstancesByOwner.set(rec.ownerId, [decoded.value])
    }
  }

  const ordinaryAuthorizations = new Map<string, GuiOrdinaryNewIdeaAuthorization>()
  const ordinaryAuthorizationIds = new Set<string>()
  for (const authorization of ownerContext.ordinaryNewIdeas) {
    if (!hasExactKeys(authorization, [
      'authorizationId',
      'profileId',
      'baseRevision',
      'ideaId',
      'boardId',
      'createdAt',
      'expiresAt',
    ])
      || !nonEmptyString(authorization.authorizationId)
      || authorization.profileId !== currentLogical.head.profileId
      || authorization.baseRevision !== request.expectedRevision
      || !nonEmptyString(authorization.ideaId)
      || authorization.boardId !== `board:${authorization.ideaId}`
      || !canonicalTimestamp(authorization.createdAt)
      || !canonicalTimestamp(authorization.expiresAt)
      || Date.parse(authorization.createdAt) > Date.parse(request.committedAt)
      || Date.parse(authorization.expiresAt) <= Date.parse(request.committedAt)
      || ordinaryAuthorizationIds.has(authorization.authorizationId)
      || ordinaryAuthorizations.has(authorization.ideaId)) {
      invalid('Trusted ordinary-Idea authorization is invalid or duplicated')
    }
    ordinaryAuthorizationIds.add(authorization.authorizationId)
    ordinaryAuthorizations.set(authorization.ideaId, authorization)
  }

  const requestedIdeaIds = new Set<string>()
  for (const idea of projection.ideas) {
    if (!isPlainRecord(idea) || typeof idea.id !== 'string' || idea.id.length === 0) {
      invalid('GUI projection contains an invalid Idea identity')
    }
    if (requestedIdeaIds.has(idea.id)) invalid(`GUI projection duplicates Idea ${idea.id}`)
    requestedIdeaIds.add(idea.id)
    const previous = currentIdeas.get(idea.id)
    if (previous) requireNonRewindingIdea(previous, idea)
  }
  if (!requestedIdeaIds.has(projection.activeIdeaId)) {
    invalid('GUI projection active Idea is missing')
  }

  const rawDeltas = projection.boardDeltas ?? {}
  for (const ideaId of Object.keys(projection.boardReplacements)) {
    if (!requestedIdeaIds.has(ideaId)) {
      invalid(`GUI projection supplies Board ${ideaId} outside its Idea catalog`)
    }
    if (hasOwn(rawDeltas, ideaId)) {
      invalid(`GUI projection supplies both replacement and delta for Board ${ideaId}`)
    }
  }
  for (const ideaId of Object.keys(rawDeltas)) {
    if (!requestedIdeaIds.has(ideaId)) {
      invalid(`GUI projection supplies Board delta ${ideaId} outside its Idea catalog`)
    }
    if (!currentIdeas.has(ideaId)) {
      invalid(`GUI projection new Idea ${ideaId} requires a full Board replacement`)
    }
  }

  const profileSettings = projection.profileSettings.map(decodePortableProfileSetting)
  const modTemplates = mergeUserModTemplatesFromRecords(
    currentLogical.head.profileId,
    currentModTemplates,
    projection.userModTemplates,
    request.committedAt,
    dependencies.materializeUserModTemplate,
  )
  const availableModTemplates = [...currentModTemplates, ...modTemplates]
  const usedInstanceRecordIds = new Set(currentModInstances.map((instance) => instance.recordId))
  const consumedOrigins = new Set<string>()

  const replacedBoards: Record<string, SavedBoard> = Object.create(null)
  const boardDeltas: Record<string, IncrementalBoardDelta> = Object.create(null)
  const modInstancesByBoard: Record<string, ProfileModInstanceRecord[]> = Object.create(null)
  const consumedOrdinaryAuthorizations = new Set<string>()

  for (const idea of projection.ideas) {
    const ownerId = `board:${idea.id}`
    const prevUpdatedAt = currentBoardUpdatedAt.get(idea.id)
    const replacement = ownValue(projection.boardReplacements, idea.id)
    const delta = ownValue(rawDeltas, idea.id)
    const boardInstances = currentModInstancesByOwner.get(ownerId) ?? []
    const boardInstancesByCard = new Map<string, ProfileModInstanceRecord[]>()
    for (const instance of boardInstances) {
      const list = boardInstancesByCard.get(instance.parentId)
      if (list) list.push(instance)
      else boardInstancesByCard.set(instance.parentId, [instance])
    }

    if (replacement !== undefined) {
      if (prevUpdatedAt !== undefined && Date.parse(replacement.updatedAt) < Date.parse(prevUpdatedAt)) {
        invalid(`GUI projection Board ${idea.id} cannot rewind updatedAt`)
      }
      const existingIntents = [...(currentIntentsByBoard.get(ownerId) ?? [])]
        .sort((left, right) => left.ordinal - right.ordinal)
      const reconciledIntent = reconcileIntentPrefixAgainstLogicalRecords(
        existingIntents,
        replacement,
        idea.id,
        ownerContext.trustedActorId,
        dependencies.projectAsset,
      )
      replacedBoards[idea.id] = reconciledIntent === undefined
        ? replacement
        : { ...replacement, intentLog: reconciledIntent }

      const nextMods: ProfileModInstanceRecord[] = []
      for (const card of replacement.cards) {
        if (card.modV2 === undefined) continue
        nextMods.push(reconcileCardModInstance({
          cardId: card.id,
          modV2: card.modV2,
          ownerId,
          profileId: currentLogical.head.profileId,
          committedAt: request.committedAt,
          existingForCard: boardInstancesByCard.get(card.id) ?? [],
          newModOrigins: projection.newModOrigins,
          availableModTemplates,
          usedInstanceRecordIds,
          consumedOrigins,
          materializeNewModInstance: dependencies.materializeNewModInstance,
        }))
      }
      modInstancesByBoard[idea.id] = nextMods
      continue
    }

    if (delta !== undefined) {
      assertValidGuiBoardDeltaEnvelope(delta, idea.id)
      if (prevUpdatedAt === undefined) {
        invalid(`GUI projection Board delta ${idea.id} requires an existing Board`)
      }
      if (Date.parse(delta.updatedAt) < Date.parse(prevUpdatedAt)) {
        invalid(`GUI projection Board ${idea.id} cannot rewind updatedAt`)
      }
      const existingIntents = [...(currentIntentsByBoard.get(ownerId) ?? [])]
        .sort((left, right) => left.ordinal - right.ordinal)
      if (delta.baseIntentLogLength !== existingIntents.length) {
        invalid(`GUI projection Board ${idea.id} must retain the exact append-only Intent prefix`)
      }
      const suffix = delta.appendedIntentLog ?? []
      if (suffix.some((event) => event.actorId !== ownerContext.trustedActorId)) {
        invalid(`GUI projection Board ${idea.id} contains an Intent suffix without trusted actor attribution`)
      }
      let previousAt = existingIntents.length === 0
        ? Number.NEGATIVE_INFINITY
        : Date.parse(String((existingIntents[existingIntents.length - 1]!.payload as Record<string, unknown>).at))
      for (const event of suffix) {
        const eventAt = Date.parse(event.at)
        if (!canonicalTimestamp(event.at) || eventAt < previousAt) {
          invalid(`GUI projection Board ${idea.id} contains a rewinding Intent suffix timestamp`)
        }
        previousAt = eventAt
      }
      const deltaMods: ProfileModInstanceRecord[] = []
      for (const card of delta.upsertedCards ?? []) {
        if (card.modV2 === undefined) continue
        deltaMods.push(reconcileCardModInstance({
          cardId: card.id,
          modV2: card.modV2,
          ownerId,
          profileId: currentLogical.head.profileId,
          committedAt: request.committedAt,
          existingForCard: boardInstancesByCard.get(card.id) ?? [],
          newModOrigins: projection.newModOrigins,
          availableModTemplates,
          usedInstanceRecordIds,
          consumedOrigins,
          materializeNewModInstance: dependencies.materializeNewModInstance,
        }))
      }
      boardDeltas[idea.id] = Object.freeze({
        ideaId: idea.id,
        version: delta.version,
        updatedAt: delta.updatedAt,
        hasSettings: delta.hasSettings === true,
        ...(delta.hasSettings ? { settings: delta.settings } : {}),
        hasAiSettings: delta.hasAiSettings === true,
        ...(delta.hasAiSettings ? { aiSettings: delta.aiSettings } : {}),
        ...(delta.upsertedCards !== undefined ? { upsertedCards: delta.upsertedCards } : {}),
        ...(delta.deletedCardIds !== undefined ? { deletedCardIds: delta.deletedCardIds } : {}),
        ...(delta.cardOrder !== undefined ? { cardOrder: delta.cardOrder } : {}),
        ...(delta.connections !== undefined ? { connections: delta.connections } : {}),
        ...(delta.outputs !== undefined ? { outputs: delta.outputs } : {}),
        ...(delta.runs !== undefined ? { runs: delta.runs } : {}),
        ...(delta.highlights !== undefined ? { highlights: delta.highlights } : {}),
        ...(delta.highlightTags !== undefined ? { highlightTags: delta.highlightTags } : {}),
        ...(delta.compactionSummaries !== undefined ? { compactionSummaries: delta.compactionSummaries } : {}),
        ...(delta.appendedIntentLog !== undefined ? { appendedIntentLog: delta.appendedIntentLog } : {}),
        ...(delta.baseIntentLogLength !== undefined ? { baseIntentLogLength: delta.baseIntentLogLength } : {}),
        modInstances: deltaMods,
      })
      continue
    }

    if (!currentIdeas.has(idea.id) || prevUpdatedAt === undefined) {
      invalid(`GUI projection new Idea ${idea.id} requires a Board replacement`)
    }
  }

  for (const idea of projection.ideas) {
    if (currentIdeas.has(idea.id)) continue
    const authorization = ordinaryAuthorizations.get(idea.id)
    const board = ownValue(replacedBoards, idea.id)
    if (!authorization
      || authorization.createdAt !== idea.createdAt
      || Date.parse(idea.updatedAt) < Date.parse(idea.createdAt)
      || Date.parse(idea.lastOpenedAt) < Date.parse(idea.createdAt)
      || !board
      || Date.parse(board.updatedAt) < Date.parse(authorization.createdAt)) {
      invalid(`GUI projection new Idea ${idea.id} lacks matching ordinary-create authorization`)
    }
    consumedOrdinaryAuthorizations.add(idea.id)
  }
  if (consumedOrdinaryAuthorizations.size !== ordinaryAuthorizations.size) {
    invalid('Trusted ordinary-Idea authorization was not consumed exactly once')
  }

  const originIds = Object.keys(projection.newModOrigins)
  if (originIds.length !== consumedOrigins.size
    || originIds.some((originId) => !consumedOrigins.has(originId))) {
    invalid('GUI projection contains an unused or conflicting new Mod origin')
  }

  let logicalDocument: ProfileLogicalDocument
  try {
    logicalDocument = projectIncrementalGuiLogicalDocument({
      currentLogical,
      nextHead: {
        profileId: currentLogical.head.profileId,
        revision: currentLogical.head.revision + 1,
        versions: currentLogical.head.versions,
        activeIdeaId: projection.activeIdeaId,
      },
      ideas: projection.ideas,
      replacedBoards,
      boardDeltas,
      modTemplates,
      modInstancesByBoard,
      profileSettings,
      projectAsset: dependencies.projectAsset,
    })
  } catch (error) {
    if (error instanceof ProfileLogicalProjectionError) {
      invalid(`GUI projection violates the logical Profile contract: ${error.message}`)
    }
    throw error
  }
  return Object.freeze({ logicalDocument })
}

const GUI_BOARD_DELTA_ALLOWED_KEYS = new Set([
  'version',
  'updatedAt',
  'hasSettings',
  'settings',
  'hasAiSettings',
  'aiSettings',
  'upsertedCards',
  'deletedCardIds',
  'cardOrder',
  'connections',
  'outputs',
  'runs',
  'highlights',
  'highlightTags',
  'compactionSummaries',
  'appendedIntentLog',
  'baseIntentLogLength',
])

function assertValidGuiBoardDeltaEnvelope(candidate: unknown, ideaId: string): asserts candidate is GuiBoardDelta {
  if (!isPlainRecord(candidate)) {
    invalid(`GUI projection Board delta ${ideaId} must be a plain object`)
  }
  for (const key of Object.keys(candidate)) {
    if (!GUI_BOARD_DELTA_ALLOWED_KEYS.has(key)) {
      invalid(`GUI projection Board delta ${ideaId} contains unknown field ${key}`)
    }
  }
  if (candidate.version !== 1
    || typeof candidate.updatedAt !== 'string'
    || !canonicalTimestamp(candidate.updatedAt)
    || typeof candidate.baseIntentLogLength !== 'number'
    || !Number.isSafeInteger(candidate.baseIntentLogLength)
    || candidate.baseIntentLogLength < 0) {
    invalid(`GUI projection Board delta ${ideaId} has invalid header or baseIntentLogLength`)
  }
  if (candidate.hasSettings !== undefined && typeof candidate.hasSettings !== 'boolean') {
    invalid(`GUI projection Board delta ${ideaId} has invalid hasSettings flag`)
  }
  if (candidate.settings !== undefined && candidate.hasSettings !== true) {
    invalid(`GUI projection Board delta ${ideaId} supplies settings without hasSettings=true`)
  }
  if (candidate.hasAiSettings !== undefined && typeof candidate.hasAiSettings !== 'boolean') {
    invalid(`GUI projection Board delta ${ideaId} has invalid hasAiSettings flag`)
  }
  if (candidate.aiSettings !== undefined && candidate.hasAiSettings !== true) {
    invalid(`GUI projection Board delta ${ideaId} supplies aiSettings without hasAiSettings=true`)
  }
  if (candidate.upsertedCards !== undefined && !Array.isArray(candidate.upsertedCards)) {
    invalid(`GUI projection Board delta ${ideaId} has invalid upsertedCards`)
  }
  if (candidate.deletedCardIds !== undefined
    && (!Array.isArray(candidate.deletedCardIds)
      || !candidate.deletedCardIds.every((id) => typeof id === 'string' && id.length > 0))) {
    invalid(`GUI projection Board delta ${ideaId} has invalid deletedCardIds`)
  }
  if (candidate.cardOrder !== undefined
    && (!Array.isArray(candidate.cardOrder)
      || !candidate.cardOrder.every((id) => typeof id === 'string' && id.length > 0))) {
    invalid(`GUI projection Board delta ${ideaId} has invalid cardOrder`)
  }
  if (candidate.connections !== undefined && !Array.isArray(candidate.connections)) {
    invalid(`GUI projection Board delta ${ideaId} has invalid connections`)
  }
  if (candidate.outputs !== undefined && !Array.isArray(candidate.outputs)) {
    invalid(`GUI projection Board delta ${ideaId} has invalid outputs`)
  }
  if (candidate.runs !== undefined && !Array.isArray(candidate.runs)) {
    invalid(`GUI projection Board delta ${ideaId} has invalid runs`)
  }
  if (candidate.highlights !== undefined && !Array.isArray(candidate.highlights)) {
    invalid(`GUI projection Board delta ${ideaId} has invalid highlights`)
  }
  if (candidate.highlightTags !== undefined && !Array.isArray(candidate.highlightTags)) {
    invalid(`GUI projection Board delta ${ideaId} has invalid highlightTags`)
  }
  if (candidate.compactionSummaries !== undefined && !Array.isArray(candidate.compactionSummaries)) {
    invalid(`GUI projection Board delta ${ideaId} has invalid compactionSummaries`)
  }
  if (candidate.appendedIntentLog !== undefined && !Array.isArray(candidate.appendedIntentLog)) {
    invalid(`GUI projection Board delta ${ideaId} has invalid appendedIntentLog`)
  }
}

function reconcileCardModInstance(input: Readonly<{
  cardId: string
  modV2: ProfileModDocument
  ownerId: string
  profileId: string
  committedAt: string
  existingForCard: readonly ProfileModInstanceRecord[]
  newModOrigins: Readonly<Record<string, GuiNewModOrigin>>
  availableModTemplates: readonly ProfileModTemplateRecord[]
  usedInstanceRecordIds: Set<string>
  consumedOrigins: Set<string>
  materializeNewModInstance: ProfileGuiProjectionDependencies['materializeNewModInstance']
}>): ProfileModInstanceRecord {
  const {
    cardId,
    modV2,
    ownerId,
    profileId,
    committedAt,
    existingForCard,
    newModOrigins,
    availableModTemplates,
    usedInstanceRecordIds,
    consumedOrigins,
    materializeNewModInstance,
  } = input
  if (existingForCard.length === 0) {
    const rawOrigin = ownValue(newModOrigins, cardId)
    if (!rawOrigin) invalid(`GUI projection new Mod Card ${cardId} is missing its origin`)
    const origin = decodeNewModOrigin(rawOrigin, cardId, modV2, availableModTemplates)
    if (usedInstanceRecordIds.has(origin.instanceId)) {
      invalid(`GUI projection Mod instance ${origin.instanceId} conflicts with an existing native identity`)
    }
    const sourceTemplate = origin.kind === 'stamped'
      ? findTemplateVersion(
          availableModTemplates,
          origin.sourceTemplateId,
          origin.sourceTemplateVersion,
        )
      : undefined
    const materialized = materializeNewModInstance({
      origin,
      profileId,
      boardRecordId: ownerId,
      cardId,
      committedAt,
      mod: deepFreeze(cloneJson(modV2)) as ProfileModDocument,
      ...(sourceTemplate ? { sourceTemplate: deepFreeze(cloneJson(sourceTemplate)) } : {}),
    })
    if (materialized.recordId !== origin.instanceId
      || materialized.ownerId !== ownerId
      || materialized.parentId !== cardId) {
      invalid(`GUI projection new Mod on Card ${cardId} materialized with conflicting native identity`)
    }
    validateMaterializedNewMod(materialized, origin, committedAt)
    usedInstanceRecordIds.add(origin.instanceId)
    consumedOrigins.add(cardId)
    return cloneJson(materialized)
  }
  if (existingForCard.length !== 1 || !existingForCard[0]) {
    invalid(`GUI projection Mod Card ${cardId} has ambiguous native provenance`)
  }
  const instance = existingForCard[0]
  if (deepEqualJson(instance.payload.mod, modV2)) return instance
  return cloneJson({
    ...instance,
    payload: { ...instance.payload, mod: modV2 },
  }) as ProfileModInstanceRecord
}

function reconcileIntentPrefixAgainstLogicalRecords(
  existingIntents: readonly ProfileLogicalRecordSpec[],
  replacement: SavedBoard,
  ideaId: string,
  trustedActorId: string,
  projectAsset: ProfileGuiProjectionDependencies['projectAsset'],
): IntentLogEvent[] | undefined {
  if (existingIntents.length === 0 && replacement.intentLog === undefined) {
    return undefined
  }
  const next = replacement.intentLog ?? []
  if (next.length < existingIntents.length) {
    invalid(`GUI projection Board ${ideaId} must retain the exact append-only Intent prefix`)
  }
  for (let index = 0; index < existingIntents.length; index += 1) {
    const existing = existingIntents[index]!.payload as Record<string, unknown>
    const candidate = next[index]
    if (!candidate || candidate.id !== existingIntents[index]!.recordId
      || !sameIntentEventIgnoringAssetsAndAuthorship(existing, candidate, projectAsset)) {
      invalid(`GUI projection Board ${ideaId} must retain the exact append-only Intent prefix`)
    }
  }
  const suffix = next.slice(existingIntents.length)
  if (suffix.some((event) => event.actorId !== trustedActorId)) {
    invalid(`GUI projection Board ${ideaId} contains an Intent suffix without trusted actor attribution`)
  }
  let previousAt = existingIntents.length === 0
    ? Number.NEGATIVE_INFINITY
    : Date.parse(String((existingIntents[existingIntents.length - 1]!.payload as Record<string, unknown>).at))
  for (const event of suffix) {
    const eventAt = Date.parse(event.at)
    if (!canonicalTimestamp(event.at) || eventAt < previousAt) {
      invalid(`GUI projection Board ${ideaId} contains a rewinding Intent suffix timestamp`)
    }
    previousAt = eventAt
  }
  return next
}

function sameIntentEventIgnoringAssetsAndAuthorship(
  logicalPayload: Record<string, unknown>,
  candidate: IntentLogEvent,
  projectAsset: ProfileGuiProjectionDependencies['projectAsset'],
): boolean {
  if (logicalPayload.type !== candidate.type
    || logicalPayload.id !== candidate.id
    || logicalPayload.at !== candidate.at
    || logicalPayload.actorId !== candidate.actorId
    || logicalPayload.ideaId !== candidate.ideaId) {
    return false
  }
  if (candidate.type !== 'card.created'
    && candidate.type !== 'group.created'
    && candidate.type !== 'card.deleted') {
    return deepEqualJson(logicalPayload, candidate)
  }
  if (!isPlainRecord(logicalPayload.data) || !isPlainRecord(logicalPayload.data.card)) return false
  const {
    createdBy: _lc,
    lastModifiedBy: _lm,
    assets: logicalAssets,
    ...logicalCardRest
  } = logicalPayload.data.card
  const {
    createdBy: _cc,
    lastModifiedBy: _cm,
    assets: candidateAssets,
    ...candidateCardRest
  } = candidate.data.card
  if ((logicalAssets === undefined) !== (candidateAssets === undefined)) {
    return false
  }
  if (logicalAssets !== undefined) {
    if (!Array.isArray(logicalAssets) || !Array.isArray(candidateAssets)
      || logicalAssets.length !== candidateAssets.length) {
      return false
    }
    for (let index = 0; index < logicalAssets.length; index += 1) {
      try {
        const projected = projectAsset(candidateAssets[index]!)
        if (!deepEqualJson(logicalAssets[index], projected)) return false
      } catch {
        return false
      }
    }
  }
  const { card: _lCard, ...logicalDataRest } = logicalPayload.data
  const { card: _cCard, ...candidateDataRest } = candidate.data
  const { data: _lData, ...logicalTopRest } = logicalPayload
  const { data: _cData, ...candidateTopRest } = candidate
  return deepEqualJson(logicalTopRest, candidateTopRest)
    && deepEqualJson(logicalDataRest, candidateDataRest)
    && deepEqualJson(logicalCardRest, candidateCardRest)
}

function mergeUserModTemplatesFromRecords(
  profileId: string,
  currentTemplates: readonly ProfileModTemplateRecord[],
  requested: readonly GuiUserModTemplate[],
  committedAt: string,
  materialize: ProfileGuiProjectionDependencies['materializeUserModTemplate'],
): ProfileModTemplateRecord[] {
  const builtIns = currentTemplates.filter((template) => template.payload.provenance.kind === 'built-in')
  const existingUsers = new Map(currentTemplates
    .filter((template) => template.payload.provenance.kind === 'user')
    .map((template) => [template.recordId, template] as const))
  const builtInIds = new Set(builtIns.map((template) => template.recordId))
  const seen = new Set<string>()
  const users = requested.map((template, ordinal) => {
    if (!hasExactKeys(template, ['templateId', 'mod'])
      || !nonEmptyString(template.templateId)
      || !validateProfileModDocumentTransport(template.mod).ok) {
      invalid(`GUI projection user Mod template ${ordinal} has an invalid identity`)
    }
    const { templateId, mod } = template
    if (seen.has(templateId)) invalid(`GUI projection duplicates user Mod template ${templateId}`)
    if (builtInIds.has(templateId)) invalid(`GUI projection cannot replace built-in Mod template ${templateId}`)
    seen.add(templateId)
    const existing = existingUsers.get(templateId)
    if (existing && deepEqualJson(existing.payload.mod, mod)) {
      return existing
    }
    const record = materialize({
      profileId,
      templateId,
      committedAt,
      mod: deepFreeze(cloneJson(mod)) as ProfileModDocument,
      ...(existing ? { existing: cloneJson(existing) } : {}),
    })
    validateMaterializedUserTemplate(
      record,
      templateId,
      mod,
      existing,
      profileId,
      committedAt,
    )
    return cloneJson(record)
  })
  return [...builtIns, ...users]
}

function validateMaterializedUserTemplate(
  record: ProfileModTemplateRecord,
  templateId: string,
  mod: ProfileModDocument,
  existing: ProfileModTemplateRecord | undefined,
  profileId: string,
  committedAt: string,
): void {
  if (record.kind !== 'mod-template'
    || record.recordId !== templateId
    || record.ownerId !== profileId
    || record.parentId !== profileId
    || record.payload.provenance.kind !== 'user'
    || canonicalJson(record.payload.mod) !== canonicalJson(mod)) {
    invalid(`GUI projection user Mod template ${templateId} materialized with conflicting native identity`)
  }
  if (!existing) {
    if (record.payload.templateVersion !== 1
      || record.payload.createdAt !== committedAt
      || record.payload.updatedAt !== committedAt) {
      invalid(`GUI projection new user Mod template ${templateId} has invalid native creation metadata`)
    }
    return
  }
  if (record.payload.templateVersion !== existing.payload.templateVersion + 1
    || Date.parse(committedAt) <= Date.parse(existing.payload.updatedAt)
    || record.payload.updatedAt !== committedAt
    || canonicalJson(templateEnvelopeWithoutPayload(record))
      !== canonicalJson(templateEnvelopeWithoutPayload(existing))
    || canonicalJson(templateImmutablePayload(record))
      !== canonicalJson(templateImmutablePayload(existing))) {
    invalid(`GUI projection user Mod template ${templateId} did not preserve native metadata`)
  }
}

function templateEnvelopeWithoutPayload(record: ProfileModTemplateRecord): Record<string, unknown> {
  const { payload: _payload, ...envelope } = record
  return envelope
}

function templateImmutablePayload(record: ProfileModTemplateRecord): Record<string, unknown> {
  const {
    templateVersion: _templateVersion,
    updatedAt: _updatedAt,
    mod: _mod,
    ...immutable
  } = record.payload
  return immutable
}

function decodeRequest(candidate: unknown): GuiProfileProjectionRequest {
  if (!hasExactKeys(candidate, [
    'generation',
    'expectedRevision',
    'clientTxnId',
    'idempotencyKey',
    'committedAt',
    'context',
    'projection',
  ])) invalid('Request is not the exact GUI save envelope')
  if (!positiveSafeInteger(candidate.generation)
    || !nonNegativeSafeInteger(candidate.expectedRevision)
    || !nonEmptyString(candidate.clientTxnId)
    || !nonEmptyString(candidate.idempotencyKey)
    || !canonicalTimestamp(candidate.committedAt)
    || !hasExactKeys(candidate.context, ['trustedActorId', 'ordinaryNewIdeas'])
    || !isProfileIntentActorId(candidate.context.trustedActorId)
    || !Array.isArray(candidate.context.ordinaryNewIdeas)
    || !hasProjectionEnvelopeKeys(candidate.projection)) {
    invalid('Request is not the exact GUI projection envelope')
  }
  const projection = candidate.projection as Record<string, unknown>
  if (projection.projectionVersion !== GUI_PROFILE_PROJECTION_VERSION) {
    if (Number.isSafeInteger(projection.projectionVersion)
      && Number(projection.projectionVersion) > GUI_PROFILE_PROJECTION_VERSION) {
      throw new ProfileGuiProjectionError(
        'unsupported-future-version',
        `GUI projection version ${String(projection.projectionVersion)} is not supported`,
      )
    }
    invalid(`GUI projection version must be ${GUI_PROFILE_PROJECTION_VERSION}`)
  }
  if (!nonEmptyString(projection.profileId)
    || !nonEmptyString(projection.activeIdeaId)
    || !Array.isArray(projection.ideas)
    || !isPlainRecord(projection.boardReplacements)
    || (projection.boardDeltas !== undefined && !isPlainRecord(projection.boardDeltas))
    || !Array.isArray(projection.userModTemplates)
    || !Array.isArray(projection.profileSettings)
    || !isPlainRecord(projection.newModOrigins)) {
    invalid('GUI projection envelope fields are invalid')
  }
  return candidate as unknown as GuiProfileProjectionRequest
}

const REQUIRED_PROJECTION_KEYS = [
  'projectionVersion',
  'profileId',
  'activeIdeaId',
  'ideas',
  'boardReplacements',
  'userModTemplates',
  'profileSettings',
  'newModOrigins',
] as const

function hasProjectionEnvelopeKeys(value: unknown): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false
  const actual = Object.keys(value)
  const expectedCount = hasOwn(value, 'boardDeltas')
    ? REQUIRED_PROJECTION_KEYS.length + 1
    : REQUIRED_PROJECTION_KEYS.length
  return actual.length === expectedCount
    && REQUIRED_PROJECTION_KEYS.every((key) => hasOwn(value, key))
}

function validateMaterializedNewMod(
  record: ProfileModInstanceRecord,
  origin: GuiNewModOrigin,
  committedAt: string,
): void {
  if (origin.kind === 'direct') {
    if (record.recordId !== origin.instanceId
      || record.payload.source.kind !== 'direct'
      || !('createdAt' in record.payload)
      || record.payload.createdAt !== committedAt) {
      invalid(`GUI projection new Mod ${record.recordId} has invalid direct native metadata`)
    }
    return
  }
  if (record.payload.source.kind !== 'template'
    || !('stampedAt' in record.payload)
    || !('idMap' in record.payload)
    || record.payload.source.templateId !== origin.sourceTemplateId
    || record.payload.source.templateVersion !== origin.sourceTemplateVersion
    || record.payload.stampedAt !== committedAt
    || canonicalJson(record.payload.idMap) !== canonicalJson(origin.sourceToInstanceIdMap)) {
    invalid(`GUI projection new Mod ${record.recordId} has invalid stamped native metadata`)
  }
}

function decodeNewModOrigin(
  candidate: GuiNewModOrigin,
  cardId: string,
  mod: ProfileModDocument,
  templates: readonly ProfileModTemplateRecord[],
): GuiNewModOrigin {
  if (!validateProfileModDocumentTransport(mod).ok) {
    invalid(`GUI projection new Mod Card ${cardId} does not satisfy the current Mod schema`)
  }
  const instanceParts = listModPartIdentities(mod)
  if (hasExactKeys(candidate, ['kind', 'instanceId'])
    && candidate.kind === 'direct'
    && nonEmptyString(candidate.instanceId)
    && candidate.instanceId !== cardId
    && !instanceParts.some((part) => part.sourceId === candidate.instanceId)) {
    return Object.freeze({ kind: 'direct', instanceId: candidate.instanceId })
  }
  if (isPlainRecord(candidate) && candidate.kind === 'direct') {
    invalid(`GUI projection new Mod Card ${cardId} has an invalid direct origin`)
  }
  if (!hasExactKeys(candidate, [
    'kind',
    'instanceId',
    'sourceTemplateId',
    'sourceTemplateVersion',
    'sourceToInstanceIdMap',
  ])
    || candidate.kind !== 'stamped'
    || !nonEmptyString(candidate.instanceId)
    || candidate.instanceId === cardId
    || !nonEmptyString(candidate.sourceTemplateId)
    || !positiveSafeInteger(candidate.sourceTemplateVersion)
    || !hasExactKeys(candidate.sourceToInstanceIdMap, ['mod', 'controls'])
    || !validIdentityPair(candidate.sourceToInstanceIdMap.mod)
    || !Array.isArray(candidate.sourceToInstanceIdMap.controls)
    || !candidate.sourceToInstanceIdMap.controls.every(validIdentityPair)) {
    invalid(`GUI projection new Mod Card ${cardId} has an invalid stamped origin`)
  }
  const sourceIds = [
    candidate.sourceToInstanceIdMap.mod.sourceId,
    ...candidate.sourceToInstanceIdMap.controls.map((pair) => pair.sourceId),
  ]
  const instanceIds = [
    candidate.sourceToInstanceIdMap.mod.instanceId,
    ...candidate.sourceToInstanceIdMap.controls.map((pair) => pair.instanceId),
  ]
  if (candidate.sourceToInstanceIdMap.mod.sourceId !== candidate.sourceTemplateId
    || candidate.sourceToInstanceIdMap.mod.instanceId !== candidate.instanceId
    || !stampedOriginFitsTemplates(candidate, mod, templates)
    || new Set(sourceIds).size !== sourceIds.length
    || new Set(instanceIds).size !== instanceIds.length
    || sourceIds.some((sourceId) => instanceIds.includes(sourceId))) {
    invalid(`GUI projection new Mod Card ${cardId} cannot verify its stamped template origin`)
  }
  return deepFreeze(cloneJson(candidate))
}

export function stampedOriginFitsTemplates(
  origin: Extract<GuiNewModOrigin, { kind: 'stamped' }>,
  mod: ProfileModDocument,
  templates: readonly ProfileModTemplateRecord[],
): boolean {
  const { sourceTemplateId, sourceTemplateVersion, sourceToInstanceIdMap } = origin
  const template = findTemplateVersion(templates, sourceTemplateId, sourceTemplateVersion)
  return template
    ? stampedControlsMatchTemplate(sourceToInstanceIdMap.controls, mod, template)
    : isPastTemplateVersion(templates, sourceTemplateId, sourceTemplateVersion)
}

function findTemplateVersion(
  templates: readonly ProfileModTemplateRecord[],
  templateId: string,
  templateVersion: number,
): ProfileModTemplateRecord | undefined {
  return templates.find((template) => template.recordId === templateId
    && template.payload.templateVersion === templateVersion)
}

function isPastTemplateVersion(
  templates: readonly ProfileModTemplateRecord[],
  templateId: string,
  templateVersion: number,
): boolean {
  return templates.every((template) => (
    template.recordId !== templateId || templateVersion < template.payload.templateVersion
  ))
}

function validIdentityPair(value: unknown): value is ProfileModIdentityPair {
  return hasExactKeys(value, ['sourceId', 'instanceId'])
    && nonEmptyString(value.sourceId)
    && nonEmptyString(value.instanceId)
    && value.sourceId !== value.instanceId
}

function requireNonRewindingIdea(previous: IdeaSummary, next: IdeaSummary): void {
  if (next.createdAt !== previous.createdAt) {
    invalid(`GUI projection Idea ${next.id} cannot rewrite createdAt`)
  }
  for (const field of ['updatedAt', 'lastOpenedAt'] as const) {
    if (Date.parse(next[field]) < Date.parse(previous[field])) {
      invalid(`GUI projection Idea ${next.id} cannot rewind ${field}`)
    }
  }
}

function decodePortableProfileSetting(
  candidate: GuiPortableProfileSetting,
  ordinal: number,
): GuiPortableProfileSetting {
  if (!hasExactKeys(candidate, ['id', 'recordVersion', 'classification', 'value'])
    || !nonEmptyString(candidate.id)
    || candidate.recordVersion !== 1
    || candidate.classification !== 'portable-profile') {
    invalid(`GUI projection Profile setting ${ordinal} is not an admitted portable setting`)
  }
  if (candidate.id !== PROFILE_LOCALE_SETTING_ID) {
    return deepFreeze(cloneJson(candidate)) as GuiPortableProfileSetting
  }
  if (!hasExactKeys(candidate.value, ['locale']) || !canonicalLocale(candidate.value.locale)) {
    invalid(`GUI projection Profile setting ${ordinal} is not an admitted portable setting`)
  }
  return deepFreeze(cloneJson(candidate)) as GuiPortableProfileSetting
}

function canonicalLocale(value: unknown): value is string {
  if (!nonEmptyString(value) || value.length > 64) return false
  try {
    return Intl.getCanonicalLocales(value)[0] === value
  } catch {
    return false
  }
}

function deepEqualJson(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (typeof left !== 'object') return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
      if (!deepEqualJson(left[index], right[index])) return false
    }
    return true
  }
  if (Array.isArray(right)) return false
  const leftObj = left as Record<string, unknown>
  const rightObj = right as Record<string, unknown>
  const leftKeys = Object.keys(leftObj)
  const rightKeys = Object.keys(rightObj)
  let leftDefined = 0
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index]!
    const leftVal = leftObj[key]
    if (leftVal === undefined) continue
    leftDefined += 1
    if (!hasOwn(rightObj, key)) return false
    if (!deepEqualJson(leftVal, rightObj[key])) return false
  }
  let rightDefined = 0
  for (let index = 0; index < rightKeys.length; index += 1) {
    if (rightObj[rightKeys[index]!] !== undefined) rightDefined += 1
  }
  return leftDefined === rightDefined
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJson(value))
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson)
  if (!isPlainRecord(value)) return value
  const result = Object.create(null) as Record<string, unknown>
  for (const key of Object.keys(value).sort()) result[key] = sortJson(value[key])
  return result
}

function hasExactKeys(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false
  const actual = Object.keys(value)
  return actual.length === expected.length && expected.every((key) => hasOwn(value, key))
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && !Object.is(value, -0)
}

function positiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

function canonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const milliseconds = Date.parse(value)
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value
}

function ownValue<Value>(value: Readonly<Record<string, Value>>, key: string): Value | undefined {
  return hasOwn(value, key) ? value[key] : undefined
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function cloneJson<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

function deepFreeze<Value>(value: Value): Value {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value
  for (const entry of Object.values(value)) deepFreeze(entry)
  return Object.freeze(value)
}

function invalid(message: string): never {
  throw new ProfileGuiProjectionError('invalid', message)
}
