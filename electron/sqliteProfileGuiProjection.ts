import { createHash, randomUUID } from 'node:crypto'
import { unavailableAssetDigest } from '../src/graph/unreadable'
import type { CardAsset } from '../src/graph/types'
import {
  readProfileLogicalAssetPayload,
  toProfileLogicalAssetPayload,
  type ProfileLogicalAssetPayload,
} from '../src/persistence/profileAssetKernel'
import {
  GUI_PROFILE_PROJECTION_VERSION,
  mergeGuiProfileProjectionFromLogical,
  ProfileGuiProjectionError,
  profileGuiProjectionFailure,
  type GuiNewModMaterialization,
  type GuiOrdinaryNewIdeaAuthorization,
  type GuiProfileProjectionRequest,
} from '../src/persistence/profileGuiProjection'
import {
  createDirectProfileModInstance,
  createUserProfileModTemplate,
  decodeProfileModRecord,
  latestModTemplateTime,
  PROFILE_MOD_RECORD_VERSION,
  stampProfileModTemplate,
  updateProfileModTemplate,
  type ProfileModTemplateRecord,
} from '../src/persistence/profileModRecords'
import type { ProfileLogicalDocument } from '../src/persistence/profileLogicalProjection'
import { canonicalProfileJson } from '../src/persistence/profileRevisionKernel'
import {
  profileServiceFailure,
  type ProfileServiceResult,
} from '../src/persistence/profileServiceContract'
import {
  captureProfileGuiInertJson,
  ProfileGuiJsonCaptureError,
} from '../src/persistence/profileGuiSaveScheduler'
import {
  SqliteProfileBlobCorruptionError,
  SqliteProfileBlobInputError,
  type SqliteProfileBlobStore,
} from './sqliteProfileBlobStore'
import type {
  SqliteProfileGuiProjectionCommitReceipt,
  SqliteProfileRevisionStore,
} from './sqliteProfileRevisionStore'

const ORDINARY_IDEA_AUTHORIZATION_LIFETIME_MS = 5 * 60 * 1_000

export type SqliteProfileGuiProjectionAdapter = Readonly<{
  authorizeOrdinaryIdeaCreate(
    ideaId: string,
  ): Promise<ProfileServiceResult<GuiOrdinaryNewIdeaAuthorization>>
  commitGuiProjection(
    candidate: unknown,
  ): Promise<ProfileServiceResult<SqliteProfileGuiProjectionCommitReceipt>>
}>

export function createSqliteProfileGuiProjectionAdapter(options: Readonly<{
  store(): SqliteProfileRevisionStore
  blobStore: SqliteProfileBlobStore
  now?: () => string
  createAuthorizationId?: () => string
}>): SqliteProfileGuiProjectionAdapter {
  const now = options.now ?? (() => new Date().toISOString())
  const createAuthorizationId = options.createAuthorizationId
    ?? (() => `ordinary-idea-${randomUUID()}`)
  const MAX_ASSET_CACHE_ENTRIES = 2048
  const MAX_ASSET_CACHE_BYTES = 64 * 1024 * 1024
  let verifiedAssetCacheBytes = 0
  const verifiedAssetCache = new Map<string, Readonly<{
    dataUrl: string
    byteLength: number
    payload: ProfileLogicalAssetPayload
  }>>()
  const cacheVerifiedAsset = (
    assetId: string,
    dataUrl: string,
    payload: ProfileLogicalAssetPayload,
  ): void => {
    const byteLength = dataUrl.length * 2
    if (byteLength > MAX_ASSET_CACHE_BYTES) return
    const prior = verifiedAssetCache.get(assetId)
    if (prior) {
      verifiedAssetCacheBytes -= prior.byteLength
      verifiedAssetCache.delete(assetId)
    }
    while (verifiedAssetCache.size >= MAX_ASSET_CACHE_ENTRIES
      || (verifiedAssetCacheBytes + byteLength > MAX_ASSET_CACHE_BYTES && verifiedAssetCache.size > 0)) {
      const oldestKey = verifiedAssetCache.keys().next().value
      if (oldestKey === undefined) break
      const oldest = verifiedAssetCache.get(oldestKey)
      verifiedAssetCache.delete(oldestKey)
      if (oldest) verifiedAssetCacheBytes -= oldest.byteLength
    }
    verifiedAssetCache.set(assetId, Object.freeze({ dataUrl, byteLength, payload }))
    verifiedAssetCacheBytes += byteLength
  }

  let latestCommittedAt = ''

  return Object.freeze({
    async authorizeOrdinaryIdeaCreate(ideaId) {
      if (!nonEmptyString(ideaId)) return profileServiceFailure('invalid')
      const store = options.store()
      const logicalDocument = await store.logicalDocument()
      if (!logicalDocument.ok) return logicalDocument
      const latestTemplateAt = latestModTemplateTime(logicalDocument.value.records.filter((record) => (
        record.kind === 'mod-template'
      )) as unknown as ProfileModTemplateRecord[])
      let createdAt: string
      let expiresAt: string
      let authorizationId: string
      try {
        createdAt = [now(), latestCommittedAt, latestTemplateAt].sort().at(-1)!
        const createdMilliseconds = Date.parse(createdAt)
        authorizationId = createAuthorizationId()
        if (!canonicalTimestamp(createdAt) || !nonEmptyString(authorizationId)) {
          return profileServiceFailure('internal')
        }
        expiresAt = new Date(
          createdMilliseconds + ORDINARY_IDEA_AUTHORIZATION_LIFETIME_MS,
        ).toISOString()
      } catch {
        return profileServiceFailure('internal')
      }
      const identity = store.currentProfileIdentity()
      return store.issueGuiOrdinaryIdeaAuthorization(Object.freeze({
        authorizationId,
        profileId: identity.profileId,
        baseRevision: identity.revision,
        ideaId,
        boardId: `board:${ideaId}`,
        createdAt,
        expiresAt,
      }))
    },

    async commitGuiProjection(candidate) {
      let request: GuiProfileProjectionRequest
      try {
        request = captureProfileGuiInertJson(candidate, '$request') as GuiProfileProjectionRequest
      } catch (error) {
        if (error instanceof ProfileGuiJsonCaptureError) return profileServiceFailure('invalid')
        return profileServiceFailure('internal')
      }

      const projectionVersion = (
        request as unknown as { projection?: { projectionVersion?: unknown } }
      ).projection?.projectionVersion
      if (Number.isSafeInteger(projectionVersion)
        && Number(projectionVersion) > GUI_PROFILE_PROJECTION_VERSION) {
        return profileServiceFailure('unsupported-future-version')
      }

      const store = options.store()
      const replay = await store.replayGuiProjectionRevision(request)
      if (!replay.ok) return replay
      if (replay.value) return { ok: true, value: replay.value }

      const logicalDocument = await store.logicalDocument()
      if (!logicalDocument.ok) return logicalDocument

      try {
        const merged = mergeGuiProfileProjectionFromLogical(logicalDocument.value, request, {
          projectAsset: createGuiAssetProjector(
            logicalDocument.value,
            options.blobStore,
            verifiedAssetCache,
            cacheVerifiedAsset,
          ),
          materializeUserModTemplate(input) {
            const result = input.existing
              ? updateProfileModTemplate(input.existing, {
                  updatedAt: input.committedAt,
                  mod: input.mod,
                })
              : createUserProfileModTemplate({
                  profileId: input.profileId,
                  templateId: input.templateId,
                  createdAt: input.committedAt,
                  mod: input.mod,
                })
            if (!result.ok) throw new ProfileGuiProjectionError('invalid', result.message)
            return result.value
          },
          materializeNewModInstance(input) {
            return materializeNewModInstance(input)
          },
        })
        if (request.committedAt > latestCommittedAt) latestCommittedAt = request.committedAt
        return store.commitGuiProjectionRevision({
          request,
          candidate: merged.logicalDocument,
        })
      } catch (error) {
        const failure = profileGuiProjectionFailure(error)
        if (failure) return failure
        if (error instanceof SqliteProfileBlobInputError) return profileServiceFailure('invalid')
        if (error instanceof SqliteProfileBlobCorruptionError) {
          return profileServiceFailure('corrupt-or-recovery-required')
        }
        return profileServiceFailure('internal')
      }
    },
  })
}

function createGuiAssetProjector(
  currentLogical: ProfileLogicalDocument,
  blobStore: SqliteProfileBlobStore,
  verifiedAssetCache: Map<string, Readonly<{
    dataUrl: string
    byteLength: number
    payload: ProfileLogicalAssetPayload
  }>>,
  cacheVerifiedAsset: (
    assetId: string,
    dataUrl: string,
    payload: ProfileLogicalAssetPayload,
  ) => void,
): (asset: CardAsset) => ProfileLogicalAssetPayload {
  const existing = new Map<string, ProfileLogicalAssetPayload>()
  const registerExisting = (payload: ProfileLogicalAssetPayload) => {
    const previous = existing.get(payload.id)
    if (previous && canonicalProfileJson(previous) !== canonicalProfileJson(payload)) {
      throw new SqliteProfileBlobCorruptionError(
        `Current logical Profile asset ${payload.id} has conflicting references`,
      )
    }
    existing.set(payload.id, payload)
  }
  for (const record of currentLogical.records) {
    if (record.kind === 'logical-asset') {
      const payload = readProfileLogicalAssetPayload(record.payload)
      if (!payload || payload.id !== record.recordId) {
        throw new SqliteProfileBlobCorruptionError('Current logical Profile asset inventory is invalid')
      }
      registerExisting(payload)
      continue
    }
    if (record.kind === 'intent-event'
      && record.payload
      && typeof record.payload === 'object'
      && !Array.isArray(record.payload)
      && 'data' in record.payload) {
      const data = (record.payload as Record<string, unknown>).data
      const card = data && typeof data === 'object' && !Array.isArray(data) && 'card' in data
        ? (data as Record<string, unknown>).card
        : undefined
      const historicalAssets = card && typeof card === 'object' && !Array.isArray(card) && 'assets' in card
        ? (card as Record<string, unknown>).assets
        : undefined
      if (Array.isArray(historicalAssets)) {
        for (const candidateAsset of historicalAssets) {
          const payload = readProfileLogicalAssetPayload(candidateAsset)
          if (!payload) {
            throw new SqliteProfileBlobCorruptionError('Current logical Profile historical asset is invalid')
          }
          registerExisting(payload)
        }
      }
    }
  }
  const materializedNew = new Map<string, Readonly<{
    asset: CardAsset
    payload: ProfileLogicalAssetPayload
  }>>()

  return (asset) => {
    const previousPayload = existing.get(asset.id)
    if (previousPayload) {
      const cached = verifiedAssetCache.get(asset.id)
      if (cached
        && cached.dataUrl === asset.dataUrl
        && canonicalProfileJson(cached.payload) === canonicalProfileJson(previousPayload)) {
        const expected = toProfileLogicalAssetPayload(asset, previousPayload.sha256)
        if (canonicalProfileJson(expected) === canonicalProfileJson(previousPayload)) {
          return previousPayload
        }
      }
      const unavailable = unavailableAssetDigest(asset)
      const comma = asset.dataUrl.indexOf(',')
      if (comma === -1) {
        throw new SqliteProfileBlobInputError(
          `GUI projection changed immutable logical asset ${asset.id}`,
        )
      }
      const digest = unavailable ?? createHash('sha256')
        .update(Buffer.from(asset.dataUrl.slice(comma + 1), 'base64'))
        .digest('hex')
      const expected = toProfileLogicalAssetPayload(asset, digest)
      if (canonicalProfileJson(expected) !== canonicalProfileJson(previousPayload)) {
        throw new SqliteProfileBlobInputError(
          `GUI projection changed immutable logical asset ${asset.id}`,
        )
      }
      cacheVerifiedAsset(asset.id, asset.dataUrl, previousPayload)
      return previousPayload
    }

    const admitted = materializedNew.get(asset.id)
    if (admitted) {
      if (canonicalProfileJson(admitted.asset) !== canonicalProfileJson(asset)) {
        throw new SqliteProfileBlobInputError(
          `GUI projection reuses logical asset ${asset.id} with different bytes or metadata`,
        )
      }
      return admitted.payload
    }
    const payload = blobStore.materializeAsset(asset)
    materializedNew.set(asset.id, Object.freeze({
      asset: cloneJson(asset),
      payload,
    }))
    cacheVerifiedAsset(asset.id, asset.dataUrl, payload)
    return payload
  }
}

function materializeNewModInstance(input: GuiNewModMaterialization) {
  if (input.origin.kind === 'direct') {
    const result = createDirectProfileModInstance({
      boardRecordId: input.boardRecordId,
      cardId: input.cardId,
      instanceId: input.origin.instanceId,
      createdAt: input.committedAt,
      mod: input.mod,
    })
    if (!result.ok) throw new ProfileGuiProjectionError('invalid', result.message)
    return result.value
  }
  const { origin, sourceTemplate } = input
  if (sourceTemplate) {
    const stamped = stampProfileModTemplate(sourceTemplate, {
      boardRecordId: input.boardRecordId,
      cardId: input.cardId,
      instanceId: origin.instanceId,
      controlIds: origin.sourceToInstanceIdMap.controls.map((pair) => pair.instanceId),
      stampedAt: input.committedAt,
    })
    if (!stamped.ok) throw new ProfileGuiProjectionError('invalid', stamped.message)
  }
  const retainedEnvelope = decodeProfileModRecord({
    kind: 'mod-instance',
    recordId: origin.instanceId,
    ownerId: input.boardRecordId,
    parentId: input.cardId,
    recordVersion: PROFILE_MOD_RECORD_VERSION,
    payload: {
      source: {
        kind: 'template',
        templateId: origin.sourceTemplateId,
        templateVersion: origin.sourceTemplateVersion,
      },
      idMap: origin.sourceToInstanceIdMap,
      stampedAt: input.committedAt,
      mod: input.mod,
    },
  })
  if (!retainedEnvelope.ok || retainedEnvelope.value.kind !== 'mod-instance') {
    throw new ProfileGuiProjectionError(
      retainedEnvelope.ok ? 'invalid' : retainedEnvelope.code === 'unsupported-future-version'
        ? 'unsupported-future-version'
        : 'invalid',
      retainedEnvelope.ok ? 'Stamped GUI Mod materialization changed kind' : retainedEnvelope.message,
    )
  }
  return retainedEnvelope.value
}

function canonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const milliseconds = Date.parse(value)
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function cloneJson<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}
