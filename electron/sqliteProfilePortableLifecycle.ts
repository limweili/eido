import { createHash, randomUUID } from 'node:crypto'
import type { CardAsset, IdeaSummary, SavedBoard } from '../src/graph/types'
import {
  hydrateProfileLogicalAsset,
  readProfileLogicalAssetPayload,
  toProfileLogicalAssetPayload,
} from '../src/persistence/profileAssetKernel'
import {
  GUI_PROFILE_PROJECTION_VERSION,
  type GuiNewModOrigin,
} from '../src/persistence/profileGuiProjection'
import {
  captureProfileGuiInertJson,
  PROFILE_GUI_CAPTURE_MAX_BYTES,
  ProfileGuiJsonCaptureError,
} from '../src/persistence/profileGuiSaveScheduler'
import { isSettingsEnvelope } from '../src/persistence/settingsEnvelope'
import {
  extractProfileIdeaClosure,
  ProfileIdeaClosureError,
  preflightProfileIdeaRemap,
  toProfileIdeaClosureDocument,
} from '../src/persistence/profileIdeaClosure'
import {
  ProfileIdeaIdentityRemapError,
  preflightLegacyProfileIdeaRemap,
  remapLegacyProfileIdea,
  remapProfileIdea,
  type ProfileIdeaIdentityAllocation,
} from '../src/persistence/profileIdeaIdentityRemap'
import {
  hydrateProfileLogicalDocument,
  type ProfileAssetProjector,
  type ProfileLogicalDocument,
} from '../src/persistence/profileLogicalProjection'
import {
  canonicalProfilePortableDocumentBytes,
  PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS,
  ProfilePortableArchiveError,
  planProfilePortableArchive,
  readProfilePortableArchive,
  type ProfilePortableArchiveManifest,
} from '../src/persistence/profilePortableArchive'
import { canonicalProfileJson } from '../src/persistence/profileRevisionKernel'
import {
  PROFILE_PORTABLE_LIFECYCLE_VERSION,
  ProfileUnsupportedFutureVersionError,
  profileServiceFailure,
  type ProfileDuplicateIdeaRequest,
  type ProfileIdeaLifecycleReceipt,
  type ProfileImportIdeaClosureRequest,
  type ProfilePortableExportReceipt,
  type ProfilePortableExportRequest,
  type ProfilePortableFreshImportReceipt,
  type ProfilePortableFreshImportRequest,
  type ProfileServiceResult,
} from '../src/persistence/profileServiceContract'
import {
  closeProfilePortableZipSource,
  observeProfilePortableZip,
  PROFILE_IDEA_CLOSURE_ZIP_PATHS,
  writeProfileIdeaClosureZip,
  writeProfilePortableZip,
  type ProfileIdeaClosureZipEntry,
  type ProfilePortableZipDestination,
} from './profilePortableZip'
import {
  consumeProfilePortableSource,
  ProfilePortableSourceError,
  type ProfilePortableSource,
} from './profilePortableSource'
import {
  SqliteProfileBlobCapabilityError,
  SqliteProfileBlobCorruptionError,
  SqliteProfileBlobInputError,
  type SqlitePortableStagedBlob,
  type SqliteProfileBlobStore,
} from './sqliteProfileBlobStore'
import {
  PROFILE_BRIDGE_ENVELOPE_MAX_BYTES,
  PROFILE_BRIDGE_VERSION,
} from './profileBridgeContract'
import {
  PROFILE_UTILITY_ENVELOPE_MAX_BYTES,
  PROFILE_UTILITY_PROTOCOL_VERSION,
} from './profileUtilityProtocol'
import { readProfileLogicalBlobRoots, type SqliteProfileRevisionStore } from './sqliteProfileRevisionStore'

export type SqlitePreparedFreshProfileImport = Readonly<{
  operationId: string
  idempotencyKey: string
  requestDigest: string
  integrityRoot: string
  logicalDigest: string
  document: ProfileLogicalDocument
  manifest: ProfilePortableArchiveManifest
  stagedBlobs: readonly SqlitePortableStagedBlob[]
  receipt: ProfilePortableFreshImportReceipt
}>

export type SqliteIdeaClosureExportRequest = Readonly<{
  version: typeof PROFILE_PORTABLE_LIFECYCLE_VERSION
  operationId: string
  expectedRevision: number
  sourceIdeaId: string
  destination: ProfilePortableZipDestination
}>

export type SqliteIdeaClosureExportReceipt = Readonly<{
  operationId: string
  profileId: string
  ideaId: string
  revision: number
  entryCount: number
  missingFiles: number
  verified: true
}>

export type SqliteProfilePortableLifecycle = Readonly<{
  exportPortable(
    request: ProfilePortableExportRequest<ProfilePortableZipDestination>,
  ): Promise<ProfileServiceResult<ProfilePortableExportReceipt>>
  exportIdeaClosure(
    request: SqliteIdeaClosureExportRequest,
  ): Promise<ProfileServiceResult<SqliteIdeaClosureExportReceipt>>
  prepareFreshImport(
    request: ProfilePortableFreshImportRequest<ProfilePortableSource>,
  ): Promise<ProfileServiceResult<SqlitePreparedFreshProfileImport>>
  duplicateIdea(
    request: ProfileDuplicateIdeaRequest,
  ): Promise<ProfileServiceResult<ProfileIdeaLifecycleReceipt>>
  importIdeaClosure(
    request: ProfileImportIdeaClosureRequest<ProfilePortableSource>,
  ): Promise<ProfileServiceResult<ProfileIdeaLifecycleReceipt>>
}>

export type SqliteProfilePortableLifecycleOptions = Readonly<{
  store: () => SqliteProfileRevisionStore
  blobStore: SqliteProfileBlobStore
  now?: () => string
  createIdentity?: (kind: string) => string
  observeRevision?: (revision: number) => void
}>

export function createSqliteProfilePortableLifecycle(
  options: SqliteProfilePortableLifecycleOptions,
): SqliteProfilePortableLifecycle {
  const now = options.now ?? (() => new Date().toISOString())
  const createIdentity = options.createIdentity ?? ((kind: string) => `${kind}-${randomUUID()}`)

  const lifecycle: SqliteProfilePortableLifecycle = {
    async exportPortable(request) {
      if (!validExportRequest(request)) return profileServiceFailure('invalid')
      try {
        const observed = await options.store().logicalDocument()
        if (!observed.ok) return observed
        if (observed.value.head.revision !== request.expectedRevision) {
          return profileServiceFailure('conflict', { currentRevision: observed.value.head.revision })
        }
        const unavailableBlobs = await options.blobStore.unavailableBlobs(
          readProfileLogicalBlobRoots(observed.value),
        )
        const plan = await planProfilePortableArchive({ document: observed.value, sha256, unavailableBlobs })
        await writeProfilePortableZip({
          destination: request.destination,
          plan,
          openBlob: ({ sha256: digest, size }) => (
            options.blobStore.streamVerifiedBlob({ sha256: digest, size })
          ),
        })
        return {
          ok: true,
          value: Object.freeze({
            operationId: request.operationId,
            profileId: observed.value.head.profileId,
            revision: observed.value.head.revision,
            integrityRoot: plan.manifest.integrity.root,
            entryCount: plan.entries.length,
            missingFiles: unavailableBlobs.size,
            verified: true,
          }),
        }
      } catch (error) {
        return lifecycleFailure(error)
      }
    },

    async exportIdeaClosure(request) {
      if (!validIdeaClosureExportRequest(request)) return profileServiceFailure('invalid')
      try {
        const observed = await options.store().logicalDocument()
        if (!observed.ok) return observed
        if (observed.value.head.revision !== request.expectedRevision) {
          return profileServiceFailure('conflict', { currentRevision: observed.value.head.revision })
        }
        const sourceIdea = readIdea(observed.value, request.sourceIdeaId)
        const closure = extractProfileIdeaClosure(observed.value, request.sourceIdeaId)
        preflightProfileIdeaRemap(closure)
        const uniqueBlobs = new Map<string, number>()
        for (const asset of closure.assets) {
          const existingSize = uniqueBlobs.get(asset.sha256)
          if (existingSize === undefined) {
            uniqueBlobs.set(asset.sha256, asset.size)
          } else if (existingSize !== asset.size) {
            return profileServiceFailure('corrupt-or-recovery-required')
          }
        }
        const unavailable = await options.blobStore.unavailableBlobs(
          [...uniqueBlobs].map(([digest, size]) => ({ sha256: digest, size })),
        )
        const sortedBlobs = [...uniqueBlobs.entries()]
          .filter(([digest]) => !unavailable.has(digest))
          .sort(([left], [right]) => codeUnitCompare(left, right))
        const encoder = new TextEncoder()
        const closureBytes = encoder.encode(canonicalProfileJson(closure))
        if (closureBytes.byteLength > PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS.maxProfileBytes) {
          return profileServiceFailure('idea-remap-too-large')
        }
        const manifestBytes = encoder.encode(canonicalProfileJson({
          format: 'eido-idea-closure-zip',
          version: 1,
          profileId: observed.value.head.profileId,
          revision: observed.value.head.revision,
          ideaId: sourceIdea.id,
          ideaName: sourceIdea.name,
          closureSha256: sha256(closureBytes),
          blobCount: sortedBlobs.length,
        }))
        if (manifestBytes.byteLength > PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS.maxManifestBytes) {
          return profileServiceFailure('idea-remap-too-large')
        }
        const entries: ProfileIdeaClosureZipEntry[] = [
          {
            path: PROFILE_IDEA_CLOSURE_ZIP_PATHS.manifest,
            content: { kind: 'bytes', bytes: manifestBytes },
          },
          {
            path: PROFILE_IDEA_CLOSURE_ZIP_PATHS.closure,
            content: { kind: 'bytes', bytes: closureBytes },
          },
          ...sortedBlobs.map(([digest, size]): ProfileIdeaClosureZipEntry => ({
            path: `${PROFILE_IDEA_CLOSURE_ZIP_PATHS.blobPrefix}${digest}`,
            content: { kind: 'blob', sha256: digest, size },
          })),
        ]
        await writeProfileIdeaClosureZip({
          destination: request.destination,
          entries,
          openBlob: ({ sha256: digest, size }) => (
            options.blobStore.streamVerifiedBlob({ sha256: digest, size })
          ),
        })
        return {
          ok: true,
          value: Object.freeze({
            operationId: request.operationId,
            profileId: observed.value.head.profileId,
            ideaId: request.sourceIdeaId,
            revision: observed.value.head.revision,
            entryCount: entries.length,
            missingFiles: unavailable.size,
            verified: true as const,
          }),
        }
      } catch (error) {
        return lifecycleFailure(error)
      }
    },

    async prepareFreshImport(request) {
      if (!validFreshImportRequest(request)) return profileServiceFailure('invalid')
      const operationId = request.operationId
      try {
        const source = consumeProfilePortableSource(request.source)
        if (source.kind !== 'archive') return profileServiceFailure('invalid')
        const read = await readArchive(operationId, source.source, options.blobStore)
        assertHydratedProfileWithinCaptureBudget(read.document)
        const requestJson = canonicalProfileJson({
          version: request.version,
          operationId,
          idempotencyKey: request.idempotencyKey,
          integrityRoot: read.manifest.integrity.root,
        })
        const importedRecordIds = Object.freeze(read.document.records
          .map((record) => record.recordId)
          .sort(codeUnitCompare))
        const importedAssetIds = Object.freeze(read.manifest.assets
          .map((asset) => asset.logicalAssetId)
          .sort(codeUnitCompare))
        const receipt: ProfilePortableFreshImportReceipt = Object.freeze({
          operationId,
          profileId: read.document.head.profileId,
          revision: read.document.head.revision,
          importedRecordIds,
          importedAssetIds,
          verified: true,
          replayed: false,
        })
        return {
          ok: true,
          value: Object.freeze({
            operationId,
            idempotencyKey: request.idempotencyKey,
            requestDigest: sha256(new TextEncoder().encode(requestJson)),
            integrityRoot: read.manifest.integrity.root,
            logicalDigest: sha256(canonicalProfilePortableDocumentBytes(read.document)),
            document: read.document,
            manifest: read.manifest,
            stagedBlobs: read.stagedBlobs,
            receipt,
          }),
        }
      } catch (error) {
        options.blobStore.discardPortableStages(operationId)
        return lifecycleFailure(error)
      }
    },

    async duplicateIdea(request) {
      if (!validDuplicateRequest(request)) return profileServiceFailure('invalid')
      try {
        const requestEvidence = {
          version: request.version,
          expectedRevision: request.expectedRevision,
          sourceIdeaId: request.sourceIdeaId,
          ...(request.name === undefined ? {} : { name: request.name }),
        }
        const replay = await options.store().replayIdeaLifecycleRevision({
          kind: 'duplicate-idea',
          operationId: request.operationId,
          idempotencyKey: request.idempotencyKey,
          request: requestEvidence,
        })
        if (!replay.ok) return replay
        if (replay.value !== null) {
          options.observeRevision?.(replay.value.revision)
          return { ok: true, value: replay.value }
        }
        const current = await options.store().logicalDocument()
        if (!current.ok) return current
        if (current.value.head.revision !== request.expectedRevision) {
          return profileServiceFailure('conflict', { currentRevision: current.value.head.revision })
        }
        const sourceIdea = readIdea(current.value, request.sourceIdeaId)
        const committedAt = now()
        const targetIdea = createTargetIdea(
          createIdentity,
          request.name ?? `${sourceIdea.name} copy`,
          committedAt,
          sourceIdea.settings,
        )
        const remapped = remapProfileIdea({
          sourceDocument: current.value,
          sourceIdeaId: request.sourceIdeaId,
          destinationDocument: current.value,
          targetIdea,
          hydrateSourceAsset: (payload) => options.blobStore.hydrateAsset(payload),
          allocateIdentity: (identity) => allocate(createIdentity, identity),
          skipHydrationSizeCap: true,
          sanitizeDuplicateExecution: true,
        })
        assertHydratedProfileWithinCaptureBudget(Object.freeze({
          head: Object.freeze({ ...remapped.document.head, revision: request.expectedRevision + 1 }),
          records: remapped.document.records,
        }))
        const result = await options.store().commitIdeaLifecycleRevision({
          kind: 'duplicate-idea',
          operationId: request.operationId,
          idempotencyKey: request.idempotencyKey,
          expectedRevision: request.expectedRevision,
          request: requestEvidence,
          candidate: remapped.document,
          targetIdeaId: targetIdea.id,
          importedAssetIds: importedAssetIds(remapped.identityMap),
          committedAt,
        })
        if (result.ok) options.observeRevision?.(result.value.revision)
        return result
      } catch (error) {
        return lifecycleFailure(error)
      }
    },

    async importIdeaClosure(request) {
      if (!validIdeaImportRequest(request)) return profileServiceFailure('invalid')
      const operationId = request.operationId
      try {
        const source = consumeProfilePortableSource(request.source)
        if (source.kind === 'archive') {
          const read = await readArchive(operationId, source.source, options.blobStore)
          const archiveIdeas = read.document.records
            .filter((record) => record.kind === 'idea')
            .sort((left, right) => left.ordinal - right.ordinal)
          if (archiveIdeas.length === 0) {
            options.blobStore.discardPortableStages(operationId)
            return profileServiceFailure('invalid')
          }
          const orderedIdeas = [
            ...archiveIdeas.filter((record) => record.recordId !== read.document.head.activeIdeaId),
            ...archiveIdeas.filter((record) => record.recordId === read.document.head.activeIdeaId),
          ]
          const committedAt = now()

          const firstStepEvidence = {
            version: request.version,
            expectedRevision: request.expectedRevision,
            source: {
              kind: 'archive' as const,
              integrityRoot: read.manifest.integrity.root,
              sourceIdeaId: orderedIdeas[0]!.recordId,
            },
            ...(orderedIdeas.length === 1 && request.name !== undefined ? { name: request.name } : {}),
          }
          const initialReplay = await options.store().replayIdeaLifecycleRevision({
            kind: 'import-idea',
            operationId: request.operationId,
            idempotencyKey: request.idempotencyKey,
            request: firstStepEvidence,
          })
          if (!initialReplay.ok) {
            options.blobStore.discardPortableStages(operationId)
            return initialReplay
          }

          if (initialReplay.value === null) {
            const current = await options.store().logicalDocument()
            if (!current.ok) {
              options.blobStore.discardPortableStages(operationId)
              return current
            }
            if (current.value.head.revision !== request.expectedRevision) {
              options.blobStore.discardPortableStages(operationId)
              return profileServiceFailure('conflict', { currentRevision: current.value.head.revision })
            }
            const plannedSteps: Array<{
              stepOpId: string
              stepIdemKey: string
              expectedRevision: number
              stepEvidence: Record<string, unknown>
              candidate: ProfileLogicalDocument
              targetIdeaId: string
              importedAssetIds: readonly string[]
            }> = []
            let workingDocument: ProfileLogicalDocument = current.value
            for (let index = 0; index < orderedIdeas.length; index += 1) {
              const ideaRecord = orderedIdeas[index]!
              const expectedRevision = request.expectedRevision + index
              const stepOpId = index === 0 ? request.operationId : `${request.operationId}:board:${index}`
              const stepIdemKey = index === 0 ? request.idempotencyKey : `${request.idempotencyKey}:board:${index}`
              const stepEvidence = {
                version: request.version,
                expectedRevision,
                source: {
                  kind: 'archive' as const,
                  integrityRoot: read.manifest.integrity.root,
                  sourceIdeaId: ideaRecord.recordId,
                },
                ...(orderedIdeas.length === 1 && request.name !== undefined ? { name: request.name } : {}),
              }
              const sourceIdea = readIdea(read.document, ideaRecord.recordId)
              const targetIdea = createTargetIdea(
                createIdentity,
                orderedIdeas.length === 1 && request.name !== undefined
                  ? request.name
                  : sourceIdea.name,
                committedAt,
                sourceIdea.settings,
              )
              const remappedBoard = remapProfileIdea({
                sourceDocument: read.document,
                sourceIdeaId: ideaRecord.recordId,
                destinationDocument: workingDocument,
                targetIdea,
                hydrateSourceAsset: (payload) => (
                  options.blobStore.hydratePortableAsset(operationId, payload, read.stagedBlobs)
                ),
                allocateIdentity: (identity) => allocate(createIdentity, identity),
                skipHydrationSizeCap: true,
              })
              plannedSteps.push({
                stepOpId,
                stepIdemKey,
                expectedRevision,
                stepEvidence,
                candidate: remappedBoard.document,
                targetIdeaId: targetIdea.id,
                importedAssetIds: importedAssetIds(remappedBoard.identityMap),
              })
              workingDocument = Object.freeze({
                head: Object.freeze({
                  ...remappedBoard.document.head,
                  revision: expectedRevision + 1,
                }),
                records: remappedBoard.document.records,
              })
            }

            assertHydratedProfileWithinCaptureBudget(workingDocument)

            options.blobStore.publishPortableBlobs(operationId, read.stagedBlobs)
            const batchResult = await options.store().commitIdeaLifecycleRevisionBatch(
              plannedSteps.map((step) => ({
                kind: 'import-idea' as const,
                operationId: step.stepOpId,
                idempotencyKey: step.stepIdemKey,
                expectedRevision: step.expectedRevision,
                request: step.stepEvidence,
                candidate: step.candidate,
                targetIdeaId: step.targetIdeaId,
                importedAssetIds: step.importedAssetIds,
                committedAt,
              })),
            )
            options.blobStore.discardPortableStages(operationId)
            if (!batchResult.ok) return batchResult
            const allInsertedRecordIds = new Set<string>()
            const allImportedAssetIds = new Set<string>()
            let lastReceipt: ProfileIdeaLifecycleReceipt | undefined
            for (const receipt of batchResult.value) {
              for (const recordId of receipt.insertedRecordIds) allInsertedRecordIds.add(recordId)
              for (const assetId of receipt.importedAssetIds) allImportedAssetIds.add(assetId)
              lastReceipt = receipt
              options.observeRevision?.(receipt.revision)
            }
            if (!lastReceipt) return profileServiceFailure('invalid')
            return {
              ok: true,
              value: Object.freeze({
                kind: 'import-idea' as const,
                operationId: request.operationId,
                previousRevision: request.expectedRevision,
                revision: lastReceipt.revision,
                targetIdeaId: lastReceipt.targetIdeaId,
                insertedRecordIds: Object.freeze([...allInsertedRecordIds].sort(codeUnitCompare)),
                importedAssetIds: Object.freeze([...allImportedAssetIds].sort(codeUnitCompare)),
                replayed: false,
              }),
            }
          }

          const allInsertedRecordIds = new Set<string>()
          const allImportedAssetIds = new Set<string>()
          let nextExpectedRevision = request.expectedRevision
          let lastReceipt: ProfileIdeaLifecycleReceipt = initialReplay.value
          for (let index = 0; index < orderedIdeas.length; index += 1) {
            const ideaRecord = orderedIdeas[index]!
            const stepOpId = index === 0 ? request.operationId : `${request.operationId}:board:${index}`
            const stepIdemKey = index === 0 ? request.idempotencyKey : `${request.idempotencyKey}:board:${index}`
            const stepEvidence = {
              version: request.version,
              expectedRevision: nextExpectedRevision,
              source: {
                kind: 'archive' as const,
                integrityRoot: read.manifest.integrity.root,
                sourceIdeaId: ideaRecord.recordId,
              },
              ...(orderedIdeas.length === 1 && request.name !== undefined ? { name: request.name } : {}),
            }
            const stepReplay = index === 0
              ? initialReplay
              : await options.store().replayIdeaLifecycleRevision({
                  kind: 'import-idea',
                  operationId: stepOpId,
                  idempotencyKey: stepIdemKey,
                  request: stepEvidence,
                })
            if (!stepReplay.ok || stepReplay.value === null) {
              options.blobStore.discardPortableStages(operationId)
              return stepReplay.ok ? profileServiceFailure('invalid') : stepReplay
            }
            for (const recordId of stepReplay.value.insertedRecordIds) allInsertedRecordIds.add(recordId)
            for (const assetId of stepReplay.value.importedAssetIds) allImportedAssetIds.add(assetId)
            lastReceipt = stepReplay.value
            nextExpectedRevision = stepReplay.value.revision
            options.observeRevision?.(stepReplay.value.revision)
          }
          options.blobStore.discardPortableStages(operationId)
          return {
            ok: true,
            value: Object.freeze({
              kind: 'import-idea' as const,
              operationId: request.operationId,
              previousRevision: request.expectedRevision,
              revision: lastReceipt.revision,
              targetIdeaId: lastReceipt.targetIdeaId,
              insertedRecordIds: Object.freeze([...allInsertedRecordIds].sort(codeUnitCompare)),
              importedAssetIds: Object.freeze([...allImportedAssetIds].sort(codeUnitCompare)),
              replayed: true,
            }),
          }
        }
        const sourceEvidence = source.kind === 'idea-closure'
          ? {
              kind: source.kind,
              source: source.closure.source,
              closureDigest: sha256(new TextEncoder().encode(canonicalProfileJson(source.closure))),
            }
          : {
              kind: source.kind,
              digest: sha256(new TextEncoder().encode(canonicalProfileJson(source.source))),
            }
        const requestEvidence = {
          version: request.version,
          expectedRevision: request.expectedRevision,
          source: sourceEvidence,
          ...(request.name === undefined ? {} : { name: request.name }),
        }
        const replay = await options.store().replayIdeaLifecycleRevision({
          kind: 'import-idea',
          operationId,
          idempotencyKey: request.idempotencyKey,
          request: requestEvidence,
        })
        if (!replay.ok) return replay
        if (replay.value !== null) {
          if (source.kind === 'idea-closure') {
            preflightProfileIdeaRemap(source.closure)
            await stageIdeaClosureBlobs(
              operationId,
              source.closure,
              source.openBlob,
              options.blobStore,
            )
            options.blobStore.discardPortableStages(operationId)
          }
          options.observeRevision?.(replay.value.revision)
          return { ok: true, value: replay.value }
        }
        const current = await options.store().logicalDocument()
        if (!current.ok) return current
        if (current.value.head.revision !== request.expectedRevision) {
          return profileServiceFailure('conflict', { currentRevision: current.value.head.revision })
        }
        const committedAt = now()
        let remapped: ReturnType<typeof remapProfileIdea>
        if (source.kind === 'idea-closure') {
          preflightProfileIdeaRemap(source.closure)
          const handles = await stageIdeaClosureBlobs(
            operationId,
            source.closure,
            source.openBlob,
            options.blobStore,
          )
          const sourceDocument = toProfileIdeaClosureDocument(source.closure)
          const sourceIdea = readIdea(sourceDocument, source.closure.source.ideaId)
          const targetIdea = createTargetIdea(
            createIdentity,
            request.name ?? sourceIdea.name,
            committedAt,
            sourceIdea.settings,
          )
          remapped = remapProfileIdea({
            sourceDocument,
            sourceIdeaId: source.closure.source.ideaId,
            destinationDocument: current.value,
            targetIdea,
            hydrateSourceAsset: (payload) => (
              options.blobStore.hydratePortableAsset(operationId, payload, handles)
            ),
            allocateIdentity: (identity) => allocate(createIdentity, identity),
          })
          assertHydratedProfileWithinCaptureBudget(Object.freeze({
            head: Object.freeze({ ...remapped.document.head, revision: request.expectedRevision + 1 }),
            records: remapped.document.records,
          }))
          options.blobStore.publishPortableBlobs(operationId, handles)
          const result = await commitImportedIdea(
            request,
            targetIdea,
            remapped,
            requestEvidence,
            committedAt,
          )
          options.blobStore.discardPortableStages(operationId)
          return result
        }

        const stableLegacy = normalizeLegacySource(source.source, request.name, committedAt, createIdentity)
        preflightLegacyProfileIdeaRemap({
          sourceIdea: stableLegacy.idea,
          sourceBoard: stableLegacy.board,
          importedAt: committedAt,
        })
        const legacyAssets = new Map<string, CardAsset>()
        const targetIdea = createTargetIdea(
          createIdentity,
          request.name ?? stableLegacy.idea.name,
          committedAt,
          stableLegacy.idea.settings,
        )
        remapped = remapLegacyProfileIdea({
          sourceIdea: stableLegacy.idea,
          sourceBoard: stableLegacy.board,
          destinationDocument: current.value,
          targetIdea,
          importedAt: committedAt,
          projectAsset: collectLegacyAsset(legacyAssets),
          allocateIdentity: (identity) => allocate(createIdentity, identity),
        })
        assertHydratedProfileWithinCaptureBudget(Object.freeze({
          head: Object.freeze({ ...remapped.document.head, revision: request.expectedRevision + 1 }),
          records: remapped.document.records,
        }))
        for (const asset of legacyAssets.values()) options.blobStore.materializeAsset(asset)
        return commitImportedIdea(
          request,
          targetIdea,
          remapped,
          requestEvidence,
          committedAt,
        )
      } catch (error) {
        options.blobStore.discardPortableStages(operationId)
        return lifecycleFailure(error)
      }
    },
  }

  async function commitImportedIdea(
    request: ProfileImportIdeaClosureRequest<ProfilePortableSource>,
    targetIdea: IdeaSummary,
    remapped: ReturnType<typeof remapProfileIdea>,
    requestEvidence: unknown,
    committedAt: string,
  ): Promise<ProfileServiceResult<ProfileIdeaLifecycleReceipt>> {
    const result = await options.store().commitIdeaLifecycleRevision({
      kind: 'import-idea',
      operationId: request.operationId,
      idempotencyKey: request.idempotencyKey,
      expectedRevision: request.expectedRevision,
      request: requestEvidence,
      candidate: remapped.document,
      targetIdeaId: targetIdea.id,
      importedAssetIds: importedAssetIds(remapped.identityMap),
      committedAt,
    })
    if (result.ok) options.observeRevision?.(result.value.revision)
    return result
  }

  return Object.freeze(lifecycle)
}

async function readArchive(
  operationId: string,
  source: Parameters<typeof observeProfilePortableZip>[0],
  blobStore: SqliteProfileBlobStore,
): Promise<Readonly<{
  document: ProfileLogicalDocument
  manifest: ProfilePortableArchiveManifest
  stagedBlobs: readonly SqlitePortableStagedBlob[]
}>> {
  try {
    const container = await observeProfilePortableZip(source)
    const read = await readProfilePortableArchive({
      container,
      sha256,
      stageBlob: (input) => blobStore.stagePortableBlob(operationId, input),
    })
    return Object.freeze({
      document: read.document,
      manifest: read.manifest,
      stagedBlobs: Object.freeze(read.verifiedBlobs.map((blob) => blob.content)),
    })
  } finally {
    closeProfilePortableZipSource(source)
  }
}

async function stageIdeaClosureBlobs(
  operationId: string,
  closure: Parameters<typeof preflightProfileIdeaRemap>[0] & { assets: readonly Readonly<{
    sha256: string
    size: number
  }>[] },
  openBlob: (request: Readonly<{ sha256: string; size: number }>) => (
    AsyncIterable<Uint8Array> | undefined | Promise<AsyncIterable<Uint8Array> | undefined>
  ),
  blobStore: SqliteProfileBlobStore,
): Promise<readonly SqlitePortableStagedBlob[]> {
  const roots = new Map<string, number>()
  for (const asset of closure.assets) {
    const previous = roots.get(asset.sha256)
    if (previous !== undefined && previous !== asset.size) {
      throw new ProfileIdeaIdentityRemapError('Profile Idea blob has conflicting sizes')
    }
    roots.set(asset.sha256, asset.size)
  }
  const handles: SqlitePortableStagedBlob[] = []
  for (const [digest, size] of [...roots].sort(([left], [right]) => codeUnitCompare(left, right))) {
    const bytes = await openBlob({ sha256: digest, size })
    if (!bytes) continue
    const staged = await blobStore.stagePortableBlob(operationId, {
      path: `blobs/sha256/${digest}`,
      expectedSha256: digest,
      expectedSize: BigInt(size),
      maxBytes: size,
      bytes,
    })
    handles.push(staged.content)
  }
  return Object.freeze(handles)
}

function normalizeLegacySource(
  source: Readonly<{ idea?: unknown; board: unknown }>,
  requestedName: string | undefined,
  importedAt: string,
  createIdentity: (kind: string) => string,
): Readonly<{ idea: IdeaSummary; board: unknown }> {
  const idea = source.idea
  if (isIdeaSummary(idea)) return Object.freeze({ idea, board: source.board })
  const sourceIdea: IdeaSummary = Object.freeze({
    id: createIdentity('legacy-source-idea'),
    name: requestedName ?? 'Imported idea',
    createdAt: importedAt,
    updatedAt: importedAt,
    lastOpenedAt: importedAt,
  })
  return Object.freeze({ idea: sourceIdea, board: source.board })
}

function collectLegacyAsset(assets: Map<string, CardAsset>): ProfileAssetProjector {
  return (asset) => {
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(asset.dataUrl)
    if (!match || match[1] !== asset.mimeType || match[2]!.length % 4 !== 0) {
      throw new ProfileIdeaIdentityRemapError('Legacy Idea asset data URL is invalid')
    }
    const bytes = Buffer.from(match[2]!, 'base64')
    if (bytes.toString('base64') !== match[2] || bytes.length !== asset.size) {
      throw new ProfileIdeaIdentityRemapError('Legacy Idea asset bytes do not match metadata')
    }
    const previous = assets.get(asset.id)
    if (previous && canonicalProfileJson(previous) !== canonicalProfileJson(asset)) {
      throw new ProfileIdeaIdentityRemapError(`Legacy Idea asset ${asset.id} changes metadata`)
    }
    assets.set(asset.id, asset)
    return toProfileLogicalAssetPayload(asset, createHash('sha256').update(bytes).digest('hex'))
  }
}

function readIdea(document: ProfileLogicalDocument, ideaId: string): IdeaSummary {
  const record = document.records.find((candidate) => (
    candidate.kind === 'idea' && candidate.recordId === ideaId
  ))
  if (!record || !isIdeaSummary(record.payload)) {
    throw new ProfileIdeaIdentityRemapError(`Profile does not contain Idea ${ideaId}`)
  }
  return record.payload
}

function createTargetIdea(
  createIdentity: (kind: string) => string,
  name: string,
  timestamp: string,
  settings?: IdeaSummary['settings'],
): IdeaSummary {
  if (!nonEmptyString(name) || !canonicalTimestamp(timestamp)) {
    throw new ProfileIdeaIdentityRemapError('Target Idea metadata is invalid')
  }
  if (settings !== undefined && !isSettingsEnvelope(settings)) {
    throw new ProfileIdeaIdentityRemapError('Target Idea settings envelope is invalid')
  }
  return Object.freeze({
    id: createIdentity('idea'),
    name,
    createdAt: timestamp,
    updatedAt: timestamp,
    lastOpenedAt: timestamp,
    ...(settings !== undefined ? { settings: structuredClone(settings) } : {}),
  })
}

export function assertHydratedProfileWithinCaptureBudget(
  document: ProfileLogicalDocument,
  maxBytes: number = PROFILE_GUI_CAPTURE_MAX_BYTES,
): void {
  let fastLowerBound = Buffer.byteLength(JSON.stringify(document.head), 'utf8')
  const addFastAssetDelta = (payload: unknown) => {
    const asset = readProfileLogicalAssetPayload(payload)
    if (!asset) return
    const dataUrlLen = `data:${asset.mimeType};base64,`.length + 4 * Math.ceil(asset.size / 3)
    fastLowerBound += Math.max(0, dataUrlLen - 64)
  }
  for (const record of document.records) {
    const payloadBytes = Buffer.byteLength(JSON.stringify(record.payload), 'utf8')
    fastLowerBound += payloadBytes
    if (record.kind === 'mod-instance' && isPlainRecord(record.payload) && 'mod' in record.payload) {
      fastLowerBound += Buffer.byteLength(JSON.stringify(record.payload.mod), 'utf8')
    } else if (record.kind === 'logical-asset') {
      addFastAssetDelta(record.payload)
    } else if (record.kind === 'intent-event' && isPlainRecord(record.payload)) {
      const data = record.payload.data
      if (isPlainRecord(data) && isPlainRecord(data.card) && Array.isArray(data.card.assets)) {
        for (const rawAsset of data.card.assets) {
          addFastAssetDelta(rawAsset)
        }
      }
    }
    if (fastLowerBound > maxBytes) {
      throw new ProfileIdeaClosureError(
        'idea-remap-too-large',
        `Resulting Profile exceeds the ${maxBytes}-byte renderer capture budget`,
      )
    }
  }

  let snapshotAssetBase64ExpansionBytes = 0
  const placeholderSnapshot = hydrateProfileLogicalDocument(
    document,
    (payload) => {
      const placeholderDataUrl = `data:${payload.mimeType};base64,`
      snapshotAssetBase64ExpansionBytes += 4 * Math.ceil(payload.size / 3)
      return hydrateProfileLogicalAsset(payload, placeholderDataUrl)
    },
    { validateLocalAssetBytes: false },
  )

  const captureWithinBudget = (
    value: unknown,
    capturePath: string,
    remainingBytes: number,
  ): void => {
    if (remainingBytes <= 0) {
      throw new ProfileIdeaClosureError(
        'idea-remap-too-large',
        `Resulting Profile exceeds the ${maxBytes}-byte renderer capture budget`,
      )
    }
    try {
      captureProfileGuiInertJson(value, capturePath, remainingBytes)
    } catch (error) {
      if (error instanceof ProfileGuiJsonCaptureError) {
        const code = error.message.includes('capture limit')
          ? 'idea-remap-too-large'
          : 'invalid'
        throw new ProfileIdeaClosureError(code, error.message)
      }
      throw error
    }
  }

  const worstCaseRequestId = 'x'.repeat(256)
  const installedActorId = 'eido-desktop-gui'
  const worstCaseEpoch = 'x'.repeat(512)

  captureWithinBudget(
    {
      version: PROFILE_UTILITY_PROTOCOL_VERSION,
      kind: 'response',
      requestId: worstCaseRequestId,
      operation: 'hydrate',
      result: {
        ok: true,
        value: placeholderSnapshot,
      },
    },
    '$profileUtilityChildMessage',
    maxBytes + PROFILE_UTILITY_ENVELOPE_MAX_BYTES - snapshotAssetBase64ExpansionBytes,
  )

  captureWithinBudget(
    {
      version: PROFILE_BRIDGE_VERSION,
      requestId: worstCaseRequestId,
      operation: 'hydrate',
      ok: true,
      value: {
        intentActorId: installedActorId,
        snapshot: placeholderSnapshot,
        acknowledgement: {
          epoch: worstCaseEpoch,
          revision: placeholderSnapshot.revision,
        },
      },
    },
    '$bridgeResponse',
    maxBytes + PROFILE_BRIDGE_ENVELOPE_MAX_BYTES - snapshotAssetBase64ExpansionBytes,
  )

  captureWithinBudget(
    placeholderSnapshot,
    '$profileSnapshot',
    maxBytes - snapshotAssetBase64ExpansionBytes,
  )

  const activeIdea = placeholderSnapshot.ideas.find(
    (candidate) => candidate.id === placeholderSnapshot.activeIdeaId,
  )
  const activeBoard = Object.prototype.hasOwnProperty.call(
    placeholderSnapshot.boards,
    placeholderSnapshot.activeIdeaId,
  )
    ? placeholderSnapshot.boards[placeholderSnapshot.activeIdeaId]
    : undefined
  if (!activeIdea || !activeBoard) {
    throw new ProfileIdeaClosureError('invalid', 'Resulting Profile has no active Idea Board')
  }
  const userModTemplates = placeholderSnapshot.modTemplates
    .filter((template) => template.payload.provenance.kind === 'user')
    .map((template) => ({
      templateId: template.recordId,
      mod: template.payload.mod,
    }))
  const modOrigins = placeholderModOriginsFromSnapshot(placeholderSnapshot)
  const activeBoardExpansionBytes = boardPlaceholderBase64ExpansionBytes(activeBoard)
  captureWithinBudget(
    {
      intentActorId: installedActorId,
      idea: activeIdea,
      board: activeBoard,
      ideas: placeholderSnapshot.ideas,
      userModTemplates,
      modOrigins,
    },
    '$profileHydration',
    maxBytes - activeBoardExpansionBytes,
  )

  let heaviestIdea: IdeaSummary | undefined
  let heaviestBoard: SavedBoard | undefined
  let heaviestBoardExpansion = 0
  let heaviestWeight = Buffer.byteLength(JSON.stringify(activeIdea), 'utf8')
    + Buffer.byteLength(JSON.stringify(activeBoard), 'utf8')
    + activeBoardExpansionBytes
  for (const candidateIdea of placeholderSnapshot.ideas) {
    if (candidateIdea.id === activeIdea.id) continue
    if (!Object.prototype.hasOwnProperty.call(placeholderSnapshot.boards, candidateIdea.id)) continue
    const candidateBoard = placeholderSnapshot.boards[candidateIdea.id]
    if (!candidateBoard) continue
    const expansion = boardPlaceholderBase64ExpansionBytes(candidateBoard)
    const weight = Buffer.byteLength(JSON.stringify(candidateIdea), 'utf8')
      + Buffer.byteLength(JSON.stringify(candidateBoard), 'utf8')
      + expansion
    if (weight > heaviestWeight) {
      heaviestWeight = weight
      heaviestIdea = candidateIdea
      heaviestBoard = candidateBoard
      heaviestBoardExpansion = expansion
    }
  }
  if (heaviestIdea && heaviestBoard) {
    captureWithinBudget(
      {
        intentActorId: installedActorId,
        idea: heaviestIdea,
        board: heaviestBoard,
        ideas: placeholderSnapshot.ideas,
        userModTemplates,
        modOrigins,
      },
      '$profileHydration',
      maxBytes - heaviestBoardExpansion,
    )
  }

  captureWithinBudget(
    {
      projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
      activeIdeaId: placeholderSnapshot.activeIdeaId,
      ideas: placeholderSnapshot.ideas,
      boardReplacements: {},
      userModTemplates,
      newModOrigins: {},
    },
    '$rendererProfileProjection',
    maxBytes,
  )
}

function boardPlaceholderBase64ExpansionBytes(board: SavedBoard): number {
  let expansion = 0
  const addAsset = (asset: unknown): void => {
    if (!isPlainRecord(asset)) return
    if (typeof asset.dataUrl !== 'string' || !asset.dataUrl.endsWith(';base64,')) return
    if (typeof asset.size !== 'number' || !Number.isSafeInteger(asset.size) || asset.size < 0) return
    expansion += 4 * Math.ceil(asset.size / 3)
  }
  for (const card of board.cards) {
    if (!card.assets) continue
    for (const asset of card.assets) {
      addAsset(asset)
    }
  }
  for (const event of board.intentLog ?? []) {
    const data: unknown = event.data
    if (!isPlainRecord(data) || !isPlainRecord(data.card)) continue
    const assets = data.card.assets
    if (!Array.isArray(assets)) continue
    for (const asset of assets) {
      addAsset(asset)
    }
  }
  return expansion
}

function placeholderModOriginsFromSnapshot(
  snapshot: ReturnType<typeof hydrateProfileLogicalDocument>,
): Record<string, GuiNewModOrigin> {
  const origins: Record<string, GuiNewModOrigin> = {}
  for (const instance of snapshot.modInstances) {
    if (!('idMap' in instance.payload)) {
      origins[instance.parentId] = {
        kind: 'direct',
        instanceId: instance.recordId,
      }
    } else {
      origins[instance.parentId] = {
        kind: 'stamped',
        instanceId: instance.recordId,
        sourceTemplateId: instance.payload.source.templateId,
        sourceTemplateVersion: instance.payload.source.templateVersion,
        sourceToInstanceIdMap: instance.payload.idMap,
      }
    }
  }
  return origins
}

function allocate(
  createIdentity: (kind: string) => string,
  identity: ProfileIdeaIdentityAllocation,
): string {
  return createIdentity(identity.kind)
}

function importedAssetIds(
  mappings: readonly Readonly<{ kind: string; targetId: string; defined: boolean }>[],
): readonly string[] {
  return Object.freeze(mappings
    .filter((mapping) => mapping.kind === 'logical-asset' && mapping.defined)
    .map((mapping) => mapping.targetId)
    .sort(codeUnitCompare))
}

function validExportRequest(
  request: unknown,
): request is ProfilePortableExportRequest<ProfilePortableZipDestination> {
  return isPlainRecord(request)
    && hasExactKeys(request, ['destination', 'expectedRevision', 'operationId', 'version'])
    && validBaseRequest(request)
    && Number.isSafeInteger(request.expectedRevision)
    && Number(request.expectedRevision) >= 0
    && request.destination !== null
    && typeof request.destination === 'object'
}

function validFreshImportRequest(
  request: unknown,
): request is ProfilePortableFreshImportRequest<ProfilePortableSource> {
  return isPlainRecord(request)
    && hasExactKeys(request, ['idempotencyKey', 'operationId', 'source', 'version'])
    && validBaseRequest(request)
    && nonEmptyString(request.idempotencyKey)
    && request.source !== null
    && typeof request.source === 'object'
}

function validDuplicateRequest(request: unknown): request is ProfileDuplicateIdeaRequest {
  return isPlainRecord(request)
    && hasExactKeys(request, [
      'expectedRevision',
      'idempotencyKey',
      ...(request.name === undefined ? [] : ['name']),
      'operationId',
      'sourceIdeaId',
      'version',
    ])
    && validRevisionMutationRequest(request)
    && nonEmptyString(request.sourceIdeaId)
    && validOptionalName(request.name)
}

function validIdeaImportRequest(
  request: unknown,
): request is ProfileImportIdeaClosureRequest<ProfilePortableSource> {
  return isPlainRecord(request)
    && hasExactKeys(request, [
      'expectedRevision',
      'idempotencyKey',
      ...(request.name === undefined ? [] : ['name']),
      'operationId',
      'source',
      'version',
    ])
    && validRevisionMutationRequest(request)
    && request.source !== null
    && typeof request.source === 'object'
    && validOptionalName(request.name)
}

function validIdeaClosureExportRequest(
  request: unknown,
): request is SqliteIdeaClosureExportRequest {
  return isPlainRecord(request)
    && hasExactKeys(request, ['destination', 'expectedRevision', 'operationId', 'sourceIdeaId', 'version'])
    && validBaseRequest(request)
    && Number.isSafeInteger(request.expectedRevision)
    && Number(request.expectedRevision) >= 0
    && nonEmptyString(request.sourceIdeaId)
    && request.destination !== null
    && typeof request.destination === 'object'
}

function validRevisionMutationRequest(request: Record<string, unknown>): boolean {
  return validBaseRequest(request)
    && nonEmptyString(request.idempotencyKey)
    && Number.isSafeInteger(request.expectedRevision)
    && Number(request.expectedRevision) >= 0
}

function validBaseRequest(request: Record<string, unknown>): boolean {
  return request.version === PROFILE_PORTABLE_LIFECYCLE_VERSION && nonEmptyString(request.operationId)
}

function validOptionalName(name: unknown): name is string | undefined {
  return name === undefined || nonEmptyString(name)
}

const IDEA_SUMMARY_ALLOWED_KEYS = new Set([
  'createdAt',
  'id',
  'lastOpenedAt',
  'name',
  'settings',
  'updatedAt',
])

function isIdeaSummary(value: unknown): value is IdeaSummary {
  if (!isPlainRecord(value)) return false
  const keys = Object.keys(value)
  if (!keys.every((key) => IDEA_SUMMARY_ALLOWED_KEYS.has(key))) return false
  return nonEmptyString(value.id)
    && nonEmptyString(value.name)
    && canonicalTimestamp(String(value.createdAt))
    && canonicalTimestamp(String(value.updatedAt))
    && canonicalTimestamp(String(value.lastOpenedAt))
    && (value.settings === undefined || isSettingsEnvelope(value.settings))
}

function canonicalTimestamp(value: string): boolean {
  const milliseconds = Date.parse(value)
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value
}

function lifecycleFailure(error: unknown): ProfileServiceResult<never> {
  if (error instanceof ProfileIdeaClosureError && error.code === 'idea-remap-too-large') {
    return profileServiceFailure('idea-remap-too-large')
  }
  if (error instanceof ProfileUnsupportedFutureVersionError
    || error instanceof ProfilePortableArchiveError && error.code === 'unsupported-future-version') {
    return profileServiceFailure('unsupported-future-version')
  }
  if (error instanceof SqliteProfileBlobCorruptionError) {
    return profileServiceFailure('corrupt-or-recovery-required')
  }
  if (error instanceof ProfilePortableArchiveError
    || error instanceof ProfileIdeaClosureError
    || error instanceof ProfileIdeaIdentityRemapError
    || error instanceof ProfilePortableSourceError
    || error instanceof SqliteProfileBlobInputError
    || error instanceof SqliteProfileBlobCapabilityError
    || error instanceof TypeError) {
    return profileServiceFailure('invalid')
  }
  return profileServiceFailure('internal')
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',')
}

function codeUnitCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
