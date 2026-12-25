import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type { CardAuthorship } from '../src/graph/types'
import {
  validateProfileAgentChangeTrailRequest,
  type ProfileAgentChangeTrailPage,
  type ProfileAgentChangeTrailRequest,
} from '../src/persistence/profileAgentChangeTrail'
import {
  normalizeProfileAgentCardNeighborsRequest,
  normalizeProfileAgentCardSetBoundsRequest,
  type NormalizedProfileAgentCardNeighborsRequest,
  type ProfileAgentCardNeighbors,
  type ProfileAgentCardSetBounds,
  type ProfileAgentCardSetBoundsRequest,
} from '../src/persistence/profileAgentSpatialQuery'
import type {
  GuiOrdinaryNewIdeaAuthorization,
  GuiProfileProjectionRequest,
} from '../src/persistence/profileGuiProjection'
import {
  PROFILE_AGENT_COMMAND_BATCH_CAPABILITY_VERSION,
  validateInstalledProfileAgentCommandRequest,
  type ProfileAgentCommandBatchReceipt,
  type ProfileAgentInstalledTransport,
} from '../src/persistence/profileAgentCommandInstallation'
import {
  captureProfileGuiInertJson,
  ProfileGuiJsonCaptureError,
} from '../src/persistence/profileGuiSaveScheduler'
import type {
  ProfileCommandBatchReceipt,
  ProfileCapabilities,
  ProfileOwnershipRequest,
  ProfileDuplicateIdeaRequest,
  ProfileIdeaLifecycleReceipt,
  ProfileImportIdeaClosureRequest,
  ProfilePortableExportReceipt,
  ProfilePortableExportRequest,
  ProfilePortableFreshImportRequest,
  ProfileQueryPage,
  ProfileQueryRequest,
  ProfileRecoveryPointSummary,
  ProfileRecoveryRequest,
  ProfileServiceResult,
  ProfileSnapshot,
  ProfileStatus,
} from '../src/persistence/profileServiceContract'
import {
  ProfileUnsupportedFutureVersionError,
  profileServiceFailure,
  validateProfileCommandBatch,
  validateProfileQuery,
} from '../src/persistence/profileServiceContract'
import { ProfileRevisionCorruptionError } from '../src/persistence/profileRevisionKernel'
import { projectProfileSnapshot,
  type ProfileLogicalDocument,
} from '../src/persistence/profileLogicalProjection'
import {
  validateProfileResultInspectionRequest,
  type ProfileResultInspectionPage,
  type ProfileResultInspectionRequest,
} from '../src/persistence/profileResultInspection'
import {
  createSqliteProfileBlobStore,
  SqliteProfileBlobCorruptionError,
  type SqliteProfileBlobCandidates,
  type SqliteProfileBlobStore,
} from './sqliteProfileBlobStore'
import {
  createSqliteProfileRevisionStore,
  inspectSqliteProfileRevisionDatabase,
  salvageCurrentSqliteProfileSnapshot,
  type SqliteProfileRevisionStore,
  type SqliteProfileRevisionStoreOptions,
  type SqliteProfileGuiProjectionCommitReceipt,
} from './sqliteProfileRevisionStore'
import {
  createSqliteProfileGuiProjectionAdapter,
  type SqliteProfileGuiProjectionAdapter,
} from './sqliteProfileGuiProjection'
import {
  createSqliteProfileRecoveryManager,
  isSqliteProfileRecoveryCandidateId,
  type SqliteProfileRecoveryInspection,
  type SqliteProfileRecoveryManager,
  type SqliteProfileRecoveryManagerOptions,
  type SqliteProfileRecoveryPointOptions,
  type SqliteProfileRecoveryRestoreReceipt,
  type SqliteProfileStartFreshReceipt,
} from './sqliteProfileRecovery'
import {
  assertSameSqlitePhysicalFile as assertSamePhysicalFile,
  captureSqlitePhysicalFile as capturePhysicalFile,
  issueSqliteProfileOwnershipCapability,
  requireSqlitePhysicalFile as requirePhysicalFile,
  SqliteProfileOwnershipCapabilityError as PhysicalAuthorityError,
  type SqlitePhysicalFileIdentity as PhysicalFileIdentity,
  type SqliteProfileOwnershipCapability,
} from './sqliteProfileOwnerCapability'
import {
  openSqliteExclusiveRuntime,
  type SqliteExclusiveRuntime,
  type SqliteOutput,
  type SqliteRow,
  type SqliteRuntime,
} from './sqliteRuntime'
import type { ProfilePortableZipDestination } from './profilePortableZip'
import type { ProfilePortableSource } from './profilePortableSource'
import { ProfileIdeaClosureError } from '../src/persistence/profileIdeaClosure'
import { settleAtOnce } from '../src/shared/promiseBoundary'
import {
  assertHydratedProfileWithinCaptureBudget,
  createSqliteProfilePortableLifecycle,
  type SqliteIdeaClosureExportReceipt,
  type SqliteIdeaClosureExportRequest,
  type SqliteProfilePortableLifecycle,
} from './sqliteProfilePortableLifecycle'

export type SqlitePortableBackupRestoreReceipt = Readonly<{
  mode: 'restore-portable-backup'
  operationId: string
  previousRevision: number
  profileId: string
  revision: number
  quarantinedCurrentState: boolean
}>

export type SqliteProfileOwner = Readonly<{
  ownerId: string
  generation: number
  route: ProfileOwnershipRequest['route']
}>

export interface SqliteProfileOwnerCoordinator {
  readonly owner: SqliteProfileOwner
  status(): Promise<ProfileServiceResult<ProfileStatus>>
  capabilities(): Promise<ProfileServiceResult<ProfileCapabilities>>
  query(request: ProfileQueryRequest): Promise<ProfileServiceResult<ProfileQueryPage>>
  inspectResult(
    request: ProfileResultInspectionRequest,
  ): Promise<ProfileServiceResult<ProfileResultInspectionPage>>
  changes(
    request: ProfileAgentChangeTrailRequest,
  ): Promise<ProfileServiceResult<ProfileAgentChangeTrailPage>>
  agentCardNeighbors(
    request: NormalizedProfileAgentCardNeighborsRequest,
  ): Promise<ProfileServiceResult<ProfileAgentCardNeighbors>>
  agentCardSetBounds(
    request: ProfileAgentCardSetBoundsRequest,
  ): Promise<ProfileServiceResult<ProfileAgentCardSetBounds>>
  snapshot(): Promise<ProfileServiceResult<ProfileSnapshot>>
  confirmHeadRevision(expectedRevision: number): Promise<ProfileServiceResult<Readonly<{
    revision: number
    durable: boolean
    dirty: boolean
  }>>>
  profileHeaderAndSettings(): Promise<ProfileServiceResult<Readonly<{
    profileId: string
    revision: number
    activeIdeaId: string
    profileSettings: readonly import('../src/persistence/profileServiceContract').ProfileSettingRecord[]
  }>>>
  authorizeOrdinaryIdeaCreate(
    ideaId: string,
  ): Promise<ProfileServiceResult<GuiOrdinaryNewIdeaAuthorization>>
  commitGuiProjection(
    candidate: unknown,
  ): Promise<ProfileServiceResult<SqliteProfileGuiProjectionCommitReceipt>>
  applyCommandBatch(candidate: unknown): Promise<ProfileServiceResult<ProfileCommandBatchReceipt>>
  applyAgentCommandBatch(
    candidate: unknown,
    transport: ProfileAgentInstalledTransport,
    actor?: Readonly<Pick<CardAuthorship, 'client' | 'sessionId'>>,
  ): Promise<ProfileServiceResult<ProfileAgentCommandBatchReceipt>>
  applyAssetCommandBatch(candidate: unknown): Promise<ProfileServiceResult<ProfileCommandBatchReceipt>>
  blobCandidates(): Promise<ProfileServiceResult<SqliteProfileBlobCandidates>>
  createRecoveryPoint(
    pointOptions?: SqliteProfileRecoveryPointOptions,
  ): Promise<ProfileServiceResult<ProfileRecoveryPointSummary>>
  recoveryHighWaterRevision(): number
  recover(request: ProfileRecoveryRequest): Promise<ProfileServiceResult<
    SqliteProfileRecoveryInspection | SqliteProfileRecoveryRestoreReceipt
  >>
  startFresh(): Promise<ProfileServiceResult<SqliteProfileStartFreshReceipt>>
  exportPortable(
    request: ProfilePortableExportRequest<ProfilePortableZipDestination>,
  ): Promise<ProfileServiceResult<ProfilePortableExportReceipt>>
  exportIdeaClosure(
    request: SqliteIdeaClosureExportRequest,
  ): Promise<ProfileServiceResult<SqliteIdeaClosureExportReceipt>>
  restorePortableBackup(
    request: ProfilePortableFreshImportRequest<ProfilePortableSource>,
  ): Promise<ProfileServiceResult<SqlitePortableBackupRestoreReceipt>>
  duplicateIdea(
    request: ProfileDuplicateIdeaRequest,
  ): Promise<ProfileServiceResult<ProfileIdeaLifecycleReceipt>>
  importIdeaClosure(
    request: ProfileImportIdeaClosureRequest<ProfilePortableSource>,
  ): Promise<ProfileServiceResult<ProfileIdeaLifecycleReceipt>>
  close(): Promise<void>
}

type ProfileStoreOptions = Pick<
  SqliteProfileRevisionStoreOptions,
  | 'seed'
  | 'now'
  | 'createCommitId'
  | 'createIntentEventId'
  | 'createAgentClientTxnId'
  | 'agentActor'
  | 'testHooks'
>

export type SqliteProfileOwnerCoordinatorOptions = ProfileStoreOptions & {
  databasePath: string
  automaticRecoveryPoints?: boolean
  ownerId?: string
  route?: ProfileOwnershipRequest['route']
  createOwnerToken?: () => string
  openExclusiveRuntime?: (databasePath: string) => SqliteExclusiveRuntime
  openProfileRuntime?: (databasePath: string) => SqliteRuntime
  blobTestHooks?: {
    afterStageFlush?: () => void
    beforeFinalDurabilityBarrier?: (context: { existingFinal: boolean }) => void
    afterPortableStageFlush?: () => void
    beforePortablePromote?: () => void
  }
  createPortableIdentity?: (kind: string) => string
  recoveryTestHooks?: SqliteProfileRecoveryManagerOptions['testHooks']
  createRecoveryCandidateId?: (revision: number) => string
  createRecoveryOperationId?: () => string
  createGuiIdeaAuthorizationId?: () => string
}

export type SqliteProfileOwnerAcquisition = ProfileServiceResult<SqliteProfileOwnerCoordinator>

type ProfileOwnerSession = Readonly<{
  ownerId: string
  ownerToken: string
  generation: number
}>

const CREATE_OWNER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS profile_owner_generation (
  identity INTEGER PRIMARY KEY CHECK (identity = 1),
  generation INTEGER NOT NULL CHECK (generation >= 1),
  owner_token TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  profile_device TEXT,
  profile_inode TEXT,
  profile_birthtime TEXT,
  CHECK (
    (profile_device IS NULL AND profile_inode IS NULL AND profile_birthtime IS NULL)
    OR (profile_device IS NOT NULL AND profile_inode IS NOT NULL AND profile_birthtime IS NOT NULL)
  )
);
`

export function acquireSqliteProfileOwner(
  options: SqliteProfileOwnerCoordinatorOptions,
): SqliteProfileOwnerAcquisition {
  let canonicalProfilePath: string
  try {
    canonicalProfilePath = canonicalizeProfileDatabasePath(options.databasePath)
  } catch {
    return profileServiceFailure('invalid')
  }

  let ownerId: string
  let route: ProfileOwnershipRequest['route']
  let ownerToken: string
  let acquiredAt: string
  try {
    ownerId = options.ownerId ?? `owner-${randomUUID()}`
    route = normalizeRoute(options.route)
    ownerToken = (options.createOwnerToken ?? createPrivateOwnerToken)()
    acquiredAt = (options.now ?? (() => new Date().toISOString()))()
    validateOwnerMetadata(ownerId, ownerToken)
  } catch {
    return profileServiceFailure('invalid')
  }

  const sidecarPath = `${canonicalProfilePath}.owner.sqlite`
  let profileIdentity: PhysicalFileIdentity | undefined
  let expectedSidecarIdentity: PhysicalFileIdentity | undefined
  try {
    profileIdentity = capturePhysicalFile(canonicalProfilePath)
  } catch {
    return profileServiceFailure('corrupt-or-recovery-required')
  }
  try {
    expectedSidecarIdentity = capturePhysicalFile(sidecarPath)
    if (profileIdentity && !expectedSidecarIdentity) {
      return profileServiceFailure('corrupt-or-recovery-required')
    }
  } catch {
    return profileServiceFailure('corrupt-or-recovery-required')
  }
  const canInitializeAuthority = !profileIdentity && !expectedSidecarIdentity
  if (canInitializeAuthority && !options.seed) {
    return profileServiceFailure('invalid')
  }
  let sidecar: SqliteExclusiveRuntime
  try {
    sidecar = (options.openExclusiveRuntime ?? openSqliteExclusiveRuntime)(sidecarPath)
  } catch (error) {
    return profileServiceFailure(isBusyError(error) ? 'busy' : 'internal')
  }

  let generation!: number
  let store: SqliteProfileRevisionStore | undefined
  let blobStore!: SqliteProfileBlobStore
  let recoveryManager!: SqliteProfileRecoveryManager
  let ownershipCapability!: SqliteProfileOwnershipCapability
  let activeProfileIdentity: PhysicalFileIdentity | undefined
  let profileOpen = false
  let startupProfileFenceMatched = false
  let startupSafetyCopy: ReturnType<SqliteProfileRecoveryManager['captureStartupSafetyCopy']>
  let mode: 'healthy' | 'recovery' = 'recovery'
  try {
    const openedSidecarIdentity = requirePhysicalFile(sidecarPath)
    if (expectedSidecarIdentity) assertSamePhysicalFile(expectedSidecarIdentity, openedSidecarIdentity)
    expectedSidecarIdentity = openedSidecarIdentity
    revalidateProfileIdentity(canonicalProfilePath, profileIdentity)
    const advanced = advanceOwnerGeneration(
      sidecar,
      ownerId,
      ownerToken,
      acquiredAt,
      profileIdentity,
      canInitializeAuthority,
    )
    startupProfileFenceMatched = advanced.profileIdentityMatches
    generation = advanced.generation
    ownershipCapability = issueSqliteProfileOwnershipCapability({
      profileDatabasePath: canonicalProfilePath,
      sidecarPath,
      sidecarRuntime: sidecar,
    })
    blobStore = createSqliteProfileBlobStore({
      profileDatabasePath: canonicalProfilePath,
      ownershipCapability,
      ...(options.blobTestHooks ? { testHooks: options.blobTestHooks } : {}),
    })
    recoveryManager = createSqliteProfileRecoveryManager({
      profileDatabasePath: canonicalProfilePath,
      sidecarRuntime: sidecar,
      blobStore,
      ...(options.openProfileRuntime ? { openProfileRuntime: options.openProfileRuntime } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.createRecoveryCandidateId
        ? { createCandidateId: options.createRecoveryCandidateId }
        : {}),
      ...(options.createRecoveryOperationId
        ? { createOperationId: options.createRecoveryOperationId }
        : {}),
      ...(options.recoveryTestHooks ? { testHooks: options.recoveryTestHooks } : {}),
    })
    recoveryManager.initialize()
    if (profileIdentity) startupSafetyCopy = recoveryManager.captureStartupSafetyCopy()
    if (
      advanced.profileDeviceDrift
      && profileIdentity
      && startupSafetyCopy
    ) {
      const inspection = inspectSqliteProfileRevisionDatabase({
        databasePath: startupSafetyCopy.databasePath,
        hydrateAsset: (payload) => blobStore.hydrateAsset(payload),
        ...(options.openProfileRuntime ? { openRuntime: options.openProfileRuntime } : {}),
      })
      revalidateProfileIdentity(canonicalProfilePath, profileIdentity)
      if (
        inspection.profileId !== recoveryManager.trustedProfileId()
        || inspection.revision !== recoveryManager.highWater()
      ) {
        throw new PhysicalAuthorityError(
          'SQLite Profile device remount evidence does not match its owner authority',
        )
      }
      rebindProfileDeviceAfterRemount(
        sidecar,
        { ownerId, ownerToken, generation },
        profileIdentity,
      )
      startupProfileFenceMatched = true
    }
    if ((canInitializeAuthority && options.seed) || startupProfileFenceMatched) {
      try {
        if (startupProfileFenceMatched) recoveryManager.forgetRolledBackStartFresh()
        store = openFencedProfileStore(
          options,
          canonicalProfilePath,
          ownershipCapability,
          blobStore,
          canInitializeAuthority && options.seed !== undefined,
        )
        profileOpen = true
        const openedProfileIdentity = requirePhysicalFile(canonicalProfilePath)
        if (profileIdentity) assertSamePhysicalFile(profileIdentity, openedProfileIdentity)
        bindInitialProfileIdentity(
          sidecar,
          { ownerId, ownerToken, generation },
          openedProfileIdentity,
        )
        activeProfileIdentity = openedProfileIdentity
        const currentProfile = store.currentProfileIdentity()
        recoveryManager.initialize(currentProfile)
        if (
          recoveryManager.hasPendingOperation()
          || recoveryManager.highWater() !== currentProfile.revision
        ) {
          store.close()
          store = undefined
          profileOpen = false
          mode = 'recovery'
        } else {
          mode = 'healthy'
          if (startupSafetyCopy) {
            recoveryManager.discardStartupSafetyCopy(startupSafetyCopy)
            startupSafetyCopy = undefined
          }
        }
      } catch (error) {
        if (profileOpen && store) {
          store.close()
          profileOpen = false
        }
        store = undefined
        if (error instanceof ProfileUnsupportedFutureVersionError) {
          sidecar.close()
          return profileServiceFailure('unsupported-future-version', {
            supportedVersions: error.supportedVersions,
          })
        }
        if (isBusyError(error)) {
          sidecar.close()
          return profileServiceFailure('busy')
        }
      }
    }
    assertSamePhysicalFile(expectedSidecarIdentity, requirePhysicalFile(sidecarPath))
  } catch (error) {
    if (profileOpen && store) {
      try {
        store.close()
      } catch {
        return profileServiceFailure('internal')
      }
    }
    sidecar.close()
    return profileServiceFailure(
      error instanceof ProfileUnsupportedFutureVersionError
        ? 'unsupported-future-version'
        : isBusyError(error)
        ? 'busy'
          : error instanceof PhysicalAuthorityError
            || error instanceof ProfileRevisionCorruptionError
            || error instanceof SqliteProfileBlobCorruptionError
          ? 'corrupt-or-recovery-required'
          : 'internal',
      error instanceof ProfileUnsupportedFutureVersionError
        ? { supportedVersions: error.supportedVersions }
        : {},
    )
  }

  const session: ProfileOwnerSession = Object.freeze({ ownerId, ownerToken, generation })
  let accepting = mode === 'healthy'
  let closingRequested = false
  let closed = false
  let authorityLost = false
  let queue = Promise.resolve()
  let closePromise: Promise<void> | undefined
  let transitionPromise: Promise<ProfileServiceResult<unknown>> | undefined

  const replaceProfile = (document: ProfileLogicalDocument, keepCurrentOnFailure = false) => {
    const promoted = recoveryManager.startFresh({ document, keepCurrentOnFailure })
    if (!promoted.ok) throw new PhysicalAuthorityError('SQLite Profile automatic repair failed')

    const replacementIdentity = requirePhysicalFile(canonicalProfilePath)
    store = openFencedProfileStore(
      options,
      canonicalProfilePath,
      ownershipCapability,
      blobStore,
      false,
    )
    profileOpen = true
    const repairedProfile = store.currentProfileIdentity()
    if (
      repairedProfile.profileId !== document.head.profileId
      || repairedProfile.revision !== document.head.revision
      || repairedProfile.latestRecovery
    ) throw new PhysicalAuthorityError('SQLite Profile automatic repair changed Profile identity')
    revalidateProfileIdentity(canonicalProfilePath, replacementIdentity)
    replaceBoundProfileIdentity(sidecar, session, replacementIdentity)
    activeProfileIdentity = replacementIdentity
    recoveryManager.completeStartFresh(promoted.value)
    recoveryManager.initialize(repairedProfile)
    if (
      recoveryManager.hasPendingOperation()
      || recoveryManager.highWater() !== repairedProfile.revision
    ) throw new PhysicalAuthorityError('SQLite Profile automatic repair violated recovery authority')
  }

  const pendingRecoveryKind = recoveryManager.pendingOperationKind()
  const automaticRepairSource = startupSafetyCopy?.databasePath
    ?? recoveryManager.pendingStartFreshSourcePath()
    ?? (profileIdentity ? canonicalProfilePath : undefined)
  if (
    mode === 'recovery'
    && options.seed
    && automaticRepairSource
    && pendingRecoveryKind !== 'restore'
    && (startupProfileFenceMatched || pendingRecoveryKind === 'start-fresh')
  ) {
    try {
      const salvage = salvageCurrentSqliteProfileSnapshot({
        databasePath: automaticRepairSource,
        hydrateAsset: (payload) => blobStore.hydrateAsset(payload),
        ...(options.openProfileRuntime ? { openRuntime: options.openProfileRuntime } : {}),
      })
      const salvaged = salvage.sourceRecordVersion === 1
        ? Object.freeze({
            ...salvage.snapshot,
            modTemplates: options.seed.modTemplates.map((template) => Object.freeze({
              ...template,
              ownerId: salvage.snapshot.profileId,
              parentId: salvage.snapshot.profileId,
            })),
            modInstances: [],
          })
        : salvage.snapshot
      if (salvaged.profileId !== recoveryManager.trustedProfileId()) {
        throw new PhysicalAuthorityError('SQLite Profile automatic repair identity is untrusted')
      }
      if (pendingRecoveryKind !== 'start-fresh') {
        recoveryManager.observeRevision(salvaged.revision)
      }
      const repairedSnapshot = Object.freeze({
        ...salvaged,
        revision: recoveryManager.highWater() + 1,
      })
      replaceProfile(projectProfileSnapshot(
        repairedSnapshot,
        (asset) => blobStore.materializeAsset(asset),
      ))
      mode = 'healthy'
      accepting = true
    } catch {
      if (profileOpen && store) {
        try {
          store.close()
        } catch {
          authorityLost = true
        }
      }
      profileOpen = false
      store = undefined
      mode = 'recovery'
      accepting = false
    }
  }

  const assertLiveSidecar = () => {
    assertSidecarOwnership(sidecar, sidecarPath, expectedSidecarIdentity, session)
  }

  const assertLiveAuthority = () => {
    assertLiveSidecar()
    if (mode !== 'healthy' || !activeProfileIdentity || !store || !profileOpen) {
      throw new PhysicalAuthorityError('SQLite Profile is recovery-only')
    }
    revalidateProfileIdentity(canonicalProfilePath, activeProfileIdentity)
    assertBoundProfileIdentity(sidecar, activeProfileIdentity)
  }

  const markAuthorityLost = () => {
    accepting = false
    authorityLost = true
    return profileServiceFailure('corrupt-or-recovery-required')
  }

  const liveStore = (): SqliteProfileRevisionStore => {
    if (!store || !profileOpen || mode !== 'healthy') {
      throw new PhysicalAuthorityError('SQLite Profile store is recovery-only')
    }
    return store
  }

  const enterRecoveryMode = () => {
    accepting = false
    mode = 'recovery' as const
    if (profileOpen && store) {
      store.close()
      profileOpen = false
    }
    store = undefined
  }

  const handleProfileFailure = () => {
    try {
      assertLiveSidecar()
      enterRecoveryMode()
      return profileServiceFailure('corrupt-or-recovery-required')
    } catch {
      return markAuthorityLost()
    }
  }

  const portableLifecycle: SqliteProfilePortableLifecycle = createSqliteProfilePortableLifecycle({
    store: liveStore,
    blobStore,
    ...(options.now ? { now: options.now } : {}),
    ...(options.createPortableIdentity ? { createIdentity: options.createPortableIdentity } : {}),
    observeRevision: (revision) => recoveryManager.observeRevision(revision),
  })
  const guiProjection: SqliteProfileGuiProjectionAdapter = createSqliteProfileGuiProjectionAdapter({
    store: liveStore,
    blobStore,
    ...(options.now ? { now: options.now } : {}),
    ...(options.createGuiIdeaAuthorizationId
      ? { createAuthorizationId: options.createGuiIdeaAuthorizationId }
      : {}),
  })

  const enqueueHealthyOperation = <Value>(
    operation: () => Promise<ProfileServiceResult<Value>>,
  ): Promise<ProfileServiceResult<Value>> => {
    if (mode === 'recovery') {
      return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
    }
    if (!accepting || closed || authorityLost || transitionPromise) {
      return Promise.resolve(profileServiceFailure('busy'))
    }
    return new Promise((resolve) => {
      queue = queue.then(async () => {
        try {
          assertLiveAuthority()
          const result = await operation()
          if (!result.ok && result.code === 'corrupt-or-recovery-required') {
            enterRecoveryMode()
            resolve(result)
            return
          }
          assertLiveAuthority()
          resolve(result)
        } catch {
          resolve(handleProfileFailure())
        }
      })
    })
  }

  const reopenUntouchedProfile = (): boolean => {
    if (!activeProfileIdentity || !existsSync(canonicalProfilePath)) return false
    try {
      assertLiveSidecar()
      assertSamePhysicalFile(activeProfileIdentity, requirePhysicalFile(canonicalProfilePath))
      recoveryManager.forgetRolledBackStartFresh()
      if (recoveryManager.hasPendingOperation()) return false
      store = openFencedProfileStore(
        options,
        canonicalProfilePath,
        ownershipCapability,
        blobStore,
        false,
      )
      profileOpen = true
      mode = 'healthy'
      accepting = !closingRequested
      return true
    } catch {
      return false
    }
  }

  if (mode === 'healthy' && store) {
    try {
      const readable = store.readableAgain()
      if (readable) {
        const document = {
          ...readable,
          head: { ...readable.head, revision: recoveryManager.highWater() + 1 },
        }
        store.close()
        profileOpen = false
        store = undefined
        replaceProfile(document, true)
      }
    } catch {
      if (profileOpen && store) store.close()
      profileOpen = false
      store = undefined
      if (!reopenUntouchedProfile()) {
        mode = 'recovery'
        accepting = false
      }
    }
  }

  const performRecoveryRestore = async (
    request: Extract<ProfileRecoveryRequest, { mode: 'restore' }>,
  ): Promise<ProfileServiceResult<SqliteProfileRecoveryRestoreReceipt>> => {
    const currentHighWater = recoveryManager.highWater()
    if (mode === 'healthy' && request.expectedRevision !== currentHighWater) {
      accepting = !closingRequested
      transitionPromise = undefined
      return profileServiceFailure('conflict', { currentRevision: currentHighWater })
    }
    const inspection = recoveryManager.inspect()
    if (!inspection.ok) {
      if (mode === 'healthy') accepting = !closingRequested
      transitionPromise = undefined
      return inspection
    }
    if (!inspection.value.candidates.some((candidate) => candidate.id === request.candidateId)) {
      if (mode === 'healthy') accepting = !closingRequested
      transitionPromise = undefined
      return profileServiceFailure('not-found', { currentRevision: currentHighWater })
    }
    const rejectedCandidateIds = [...inspection.value.rejectedCandidateIds]
    const wasHealthy = mode === 'healthy'
    accepting = false
    try {
      assertLiveSidecar()
      const queuedHighWater = recoveryManager.highWater()
      if (mode === 'healthy' && request.expectedRevision !== queuedHighWater) {
        accepting = !closingRequested
        transitionPromise = undefined
        return profileServiceFailure('conflict', { currentRevision: queuedHighWater })
      }
      if (profileOpen && store) {
        const current = await settleAtOnce(recoveryManager.createRecoveryPoint(store, { beforeRestore: true }))
        if (!current.ok) {
          accepting = !closingRequested
          transitionPromise = undefined
          return current
        }
        store.close()
        profileOpen = false
      }
      store = undefined
      mode = 'recovery'
      const promoted = recoveryManager.promote(request)
      if (!promoted.ok) {
        const reopened = wasHealthy && reopenUntouchedProfile()
        transitionPromise = undefined
        return reopened && promoted.code === 'corrupt-or-recovery-required'
          ? profileServiceFailure('internal', { currentRevision: recoveryManager.highWater() })
          : promoted
      }
      assertLiveSidecar()
      const replacementIdentity = requirePhysicalFile(canonicalProfilePath)
      const reopened = openFencedProfileStore(
        options,
        canonicalProfilePath,
        ownershipCapability,
        blobStore,
        false,
      )
      store = reopened
      profileOpen = true
      if (reopened.currentRevision() !== promoted.value.revision) {
        throw new PhysicalAuthorityError('Recovered SQLite Profile revision does not match its reservation')
      }
      revalidateProfileIdentity(canonicalProfilePath, replacementIdentity)
      replaceBoundProfileIdentity(sidecar, session, replacementIdentity)
      activeProfileIdentity = replacementIdentity
      recoveryManager.observeRevision(promoted.value.revision)
      recoveryManager.complete(promoted.value.operationId)
      mode = 'healthy'
      accepting = !closingRequested
      transitionPromise = undefined
      return {
        ok: true,
        value: Object.freeze({
          mode: 'restore' as const,
          selectedCandidateId: promoted.value.candidateId,
          rejectedCandidateIds,
          quarantinedCurrentState: promoted.value.quarantinedCurrentState,
          previousRevision: promoted.value.previousRevision,
          revision: promoted.value.revision,
        }),
      }
    } catch {
      if (profileOpen && store) {
        try {
          store.close()
        } catch {
          authorityLost = true
        }
      }
      profileOpen = false
      store = undefined
      mode = 'recovery'
      accepting = false
      transitionPromise = undefined
      return profileServiceFailure('corrupt-or-recovery-required', {
        currentRevision: recoveryManager.highWater(),
      })
    }
  }

  const performStartFresh = async (): Promise<
    ProfileServiceResult<SqliteProfileStartFreshReceipt>
  > => {
    try {
      assertLiveSidecar()
      if (!options.seed) {
        transitionPromise = undefined
        return profileServiceFailure('invalid')
      }
      if (profileOpen && store) {
        store.close()
        profileOpen = false
      }
      store = undefined
      mode = 'recovery'
      const document = projectProfileSnapshot(
        options.seed,
        (asset) => blobStore.materializeAsset(asset),
      )
      const promoted = recoveryManager.startFresh({ document })
      if (!promoted.ok) {
        transitionPromise = undefined
        return promoted
      }
      assertLiveSidecar()
      const replacementIdentity = requirePhysicalFile(canonicalProfilePath)
      const reopened = openFencedProfileStore(
        options,
        canonicalProfilePath,
        ownershipCapability,
        blobStore,
        false,
      )
      store = reopened
      profileOpen = true
      const freshProfile = reopened.currentProfileIdentity()
      if (freshProfile.profileId !== promoted.value.profileId
        || freshProfile.revision !== promoted.value.revision
        || freshProfile.latestRecovery) {
        throw new PhysicalAuthorityError('Fresh SQLite Profile does not match its start-fresh evidence')
      }
      revalidateProfileIdentity(canonicalProfilePath, replacementIdentity)
      replaceBoundProfileIdentity(sidecar, session, replacementIdentity)
      activeProfileIdentity = replacementIdentity
      recoveryManager.completeStartFresh(promoted.value)
      recoveryManager.initialize(freshProfile)
      if (recoveryManager.hasPendingOperation()
        || recoveryManager.highWater() !== freshProfile.revision) {
        throw new PhysicalAuthorityError('SQLite start-fresh violated recovery authority')
      }
      mode = 'healthy'
      accepting = !closingRequested
      transitionPromise = undefined
      return {
        ok: true,
        value: Object.freeze({
          mode: 'start-fresh' as const,
          operationId: promoted.value.operationId,
          previousRevision: promoted.value.previousRevision,
          profileId: promoted.value.profileId,
          revision: promoted.value.revision,
          quarantinedCurrentState: promoted.value.quarantinedCurrentState,
        }),
      }
    } catch {
      if (profileOpen && store) {
        try {
          store.close()
        } catch {
          authorityLost = true
        }
      }
      profileOpen = false
      store = undefined
      mode = 'recovery'
      accepting = false
      transitionPromise = undefined
      return profileServiceFailure('corrupt-or-recovery-required', {
        currentRevision: recoveryManager.highWater(),
      })
    }
  }

  const startRecoveryRestore = (
    request: Extract<ProfileRecoveryRequest, { mode: 'restore' }>,
  ): Promise<ProfileServiceResult<SqliteProfileRecoveryRestoreReceipt>> => {
    accepting = false
    transitionPromise = queue.then(() => performRecoveryRestore(request))
    const activeRecovery = transitionPromise as Promise<
      ProfileServiceResult<SqliteProfileRecoveryRestoreReceipt>
    >
    queue = activeRecovery.then(() => undefined)
    return activeRecovery
  }

  const coordinator: SqliteProfileOwnerCoordinator = {
    owner: Object.freeze({ ownerId, generation, route }),
    async status() {
      if (authorityLost || mode === 'recovery') {
        return profileServiceFailure('corrupt-or-recovery-required')
      }
      if (closed) return profileServiceFailure('internal')
      if (transitionPromise) return profileServiceFailure('busy')
      try {
        assertLiveAuthority()
        const result = await liveStore().status()
        assertLiveAuthority()
        if (!result.ok) {
          if (result.code === 'corrupt-or-recovery-required') enterRecoveryMode()
          return result
        }
        return {
          ok: true,
          value: {
            ...result.value,
            owner: { mode: 'mutable', route },
          },
        }
      } catch {
        return handleProfileFailure()
      }
    },
    capabilities() {
      if (mode === 'recovery') {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (!accepting || closed || authorityLost || transitionPromise) {
        return Promise.resolve(profileServiceFailure('busy'))
      }
      return new Promise((resolve) => {
        queue = queue.then(async () => {
          try {
            assertLiveAuthority()
            const result = await liveStore().capabilities()
            if (!result.ok && result.code === 'corrupt-or-recovery-required') {
              enterRecoveryMode()
              resolve(result)
              return
            }
            assertLiveAuthority()
            resolve(result)
          } catch {
            resolve(handleProfileFailure())
          }
        })
      })
    },
    query(request) {
      const validation = validateProfileQuery(request)
      if (!validation.ok) return Promise.resolve(validation)
      if (mode === 'recovery') {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (!accepting || closed || authorityLost || transitionPromise) {
        return Promise.resolve(profileServiceFailure('busy'))
      }
      return new Promise((resolve) => {
        queue = queue.then(async () => {
          try {
            assertLiveAuthority()
            const result = await liveStore().query(validation.value)
            if (!result.ok && result.code === 'corrupt-or-recovery-required') {
              enterRecoveryMode()
              resolve(result)
              return
            }
            assertLiveAuthority()
            resolve(result)
          } catch {
            resolve(handleProfileFailure())
          }
        })
      })
    },
    inspectResult(request) {
      const validation = validateProfileResultInspectionRequest(request)
      if (!validation.ok) return Promise.resolve(validation)
      return enqueueHealthyOperation(() => liveStore().inspectResult(validation.value))
    },
    changes(request) {
      const validation = validateProfileAgentChangeTrailRequest(request)
      if (!validation.ok) return Promise.resolve(validation)
      if (mode === 'recovery') {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (!accepting || closed || authorityLost || transitionPromise) {
        return Promise.resolve(profileServiceFailure('busy'))
      }
      return new Promise((resolve) => {
        queue = queue.then(async () => {
          try {
            assertLiveAuthority()
            const result = await liveStore().changes(validation.value)
            if (!result.ok && result.code === 'corrupt-or-recovery-required') {
              enterRecoveryMode()
              resolve(result)
              return
            }
            assertLiveAuthority()
            resolve(result)
          } catch {
            resolve(handleProfileFailure())
          }
        })
      })
    },
    agentCardNeighbors(request) {
      const normalized = normalizeProfileAgentCardNeighborsRequest(request)
      if (!normalized) return Promise.resolve(profileServiceFailure('invalid'))
      return enqueueHealthyOperation(() => liveStore().agentCardNeighbors(normalized))
    },
    agentCardSetBounds(request) {
      const normalized = normalizeProfileAgentCardSetBoundsRequest(request)
      if (!normalized) return Promise.resolve(profileServiceFailure('invalid'))
      return enqueueHealthyOperation(() => liveStore().agentCardSetBounds(normalized))
    },
    async snapshot() {
      if (authorityLost || mode === 'recovery') {
        return profileServiceFailure('corrupt-or-recovery-required')
      }
      if (closed) return profileServiceFailure('internal')
      if (transitionPromise) return profileServiceFailure('busy')
      try {
        assertLiveAuthority()
        const result = await liveStore().snapshot()
        assertLiveAuthority()
        if (!result.ok) {
          if (result.code === 'corrupt-or-recovery-required') enterRecoveryMode()
          return result
        }
        return result
      } catch {
        return handleProfileFailure()
      }
    },
    async confirmHeadRevision(expectedRevision) {
      if (authorityLost || mode === 'recovery') {
        return profileServiceFailure('corrupt-or-recovery-required')
      }
      if (closed) return profileServiceFailure('internal')
      if (transitionPromise) return profileServiceFailure('busy')
      try {
        assertLiveAuthority()
        const result = await liveStore().confirmHeadRevision(expectedRevision)
        assertLiveAuthority()
        if (!result.ok && result.code === 'corrupt-or-recovery-required') {
          enterRecoveryMode()
        }
        return result
      } catch {
        return handleProfileFailure()
      }
    },
    async profileHeaderAndSettings() {
      if (authorityLost || mode === 'recovery') {
        return profileServiceFailure('corrupt-or-recovery-required')
      }
      if (closed) return profileServiceFailure('internal')
      if (transitionPromise) return profileServiceFailure('busy')
      try {
        assertLiveAuthority()
        const result = await liveStore().profileHeaderAndSettings()
        assertLiveAuthority()
        if (!result.ok && result.code === 'corrupt-or-recovery-required') {
          enterRecoveryMode()
        }
        return result
      } catch {
        return handleProfileFailure()
      }
    },
    authorizeOrdinaryIdeaCreate(ideaId) {
      return enqueueHealthyOperation(() => guiProjection.authorizeOrdinaryIdeaCreate(ideaId))
    },
    commitGuiProjection(candidate) {
      let captured: GuiProfileProjectionRequest
      try {
        captured = captureProfileGuiInertJson(candidate, '$request') as GuiProfileProjectionRequest
      } catch (error) {
        return Promise.resolve(profileServiceFailure(
          error instanceof ProfileGuiJsonCaptureError ? 'invalid' : 'internal',
        ))
      }
      return enqueueHealthyOperation(async () => {
        const result = await guiProjection.commitGuiProjection(captured)
        if (result.ok) recoveryManager.observeRevision(result.value.revision)
        return result
      })
    },
    applyCommandBatch(candidate) {
      const validation = validateProfileCommandBatch(candidate)
      if (!validation.ok) return Promise.resolve(validation)
      if (mode === 'recovery') {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (!accepting || closed || authorityLost) return Promise.resolve(profileServiceFailure('busy'))
      return new Promise((resolve) => {
        queue = queue.then(async () => {
          try {
            assertLiveAuthority()
            const result = await liveStore().applyCommandBatch(validation.value)
            if (result.ok && !result.value.dryRun) recoveryManager.observeRevision(result.value.revision)
            if (!result.ok && result.code === 'corrupt-or-recovery-required') enterRecoveryMode()
            resolve(result)
          } catch {
            resolve(handleProfileFailure())
          }
        })
      })
    },
    applyAgentCommandBatch(candidate, transport, actor) {
      const validation = validateInstalledProfileAgentCommandRequest(candidate)
      if (!validation.ok) return Promise.resolve(validation)
      if (transport !== 'cli' && transport !== 'mcp') {
        return Promise.resolve(profileServiceFailure('capability-denied'))
      }
      return enqueueHealthyOperation(async () => {
        const result = await liveStore().applyAgentCommandBatch(validation.value, transport, actor)
        if (result.ok && !result.value.dryRun) recoveryManager.observeRevision(result.value.revision)
        return result
      })
    },
    applyAssetCommandBatch(candidate) {
      if (mode === 'recovery') {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (!accepting || closed || authorityLost) return Promise.resolve(profileServiceFailure('busy'))
      return new Promise((resolve) => {
        queue = queue.then(async () => {
          try {
            assertLiveAuthority()
            const current = liveStore()
            const currentRoots = await current.referencedAssetDigests()
            if (!currentRoots.ok) {
              if (currentRoots.code === 'corrupt-or-recovery-required') enterRecoveryMode()
              resolve(currentRoots)
              return
            }
            const prepared = blobStore.prepareAssetCommandBatch(candidate)
            if (!prepared.ok) {
              resolve(prepared)
              return
            }
            const result = await current.applyPreparedAssetCommandBatch(prepared.value)
            if (result.ok && !result.value.dryRun) recoveryManager.observeRevision(result.value.revision)
            if (!result.ok && result.code === 'corrupt-or-recovery-required') {
              enterRecoveryMode()
              resolve(result)
              return
            }
            assertLiveAuthority()
            resolve(result)
          } catch {
            resolve(handleProfileFailure())
          }
        })
      })
    },
    blobCandidates() {
      if (mode === 'recovery') {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (!accepting || closed || authorityLost) return Promise.resolve(profileServiceFailure('busy'))
      return new Promise((resolve) => {
        queue = queue.then(async () => {
          try {
            assertLiveAuthority()
            const roots = await liveStore().referencedAssetDigests()
            if (!roots.ok) {
              if (roots.code === 'corrupt-or-recovery-required') enterRecoveryMode()
              resolve(roots)
              return
            }
            const retainedRoots = recoveryManager.retainedBlobDigests()
            const candidates = blobStore.candidates(Object.freeze([
              ...new Set([...roots.value, ...retainedRoots]),
            ].sort()))
            assertLiveAuthority()
            resolve({ ok: true, value: candidates })
          } catch (error) {
            if (error instanceof SqliteProfileBlobCorruptionError) {
              enterRecoveryMode()
              resolve(profileServiceFailure('corrupt-or-recovery-required'))
              return
            }
            resolve(handleProfileFailure())
          }
        })
      })
    },
    createRecoveryPoint(pointOptions) {
      if (mode === 'recovery') {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (!accepting || closed || authorityLost || transitionPromise) {
        return Promise.resolve(profileServiceFailure('busy'))
      }
      return new Promise((resolve) => {
        queue = queue.then(async () => {
          try {
            assertLiveAuthority()
            const result = await settleAtOnce(recoveryManager.createRecoveryPoint(liveStore(), pointOptions))
            assertLiveAuthority()
            resolve(result)
          } catch {
            resolve(handleProfileFailure())
          }
        })
      })
    },
    recoveryHighWaterRevision() {
      if (closed || authorityLost) {
        throw new PhysicalAuthorityError('SQLite Profile recovery authority is unavailable')
      }
      assertLiveSidecar()
      return recoveryManager.highWater()
    },
    recover(request: ProfileRecoveryRequest) {
      if (closed) return Promise.resolve(profileServiceFailure('internal'))
      if (authorityLost || transitionPromise) {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (request.mode === 'inspect') {
        return new Promise((resolve) => {
          queue = queue.then(() => {
            try {
              assertLiveSidecar()
              resolve(recoveryManager.inspect())
            } catch {
              resolve(markAuthorityLost())
            }
          })
        })
      }
      if (
        request.mode !== 'restore'
        || !isSqliteProfileRecoveryCandidateId(request.candidateId)
        || !Number.isSafeInteger(request.expectedRevision)
        || request.expectedRevision < 0
      ) return Promise.resolve(profileServiceFailure('invalid'))
      if (mode === 'healthy') {
        accepting = false
        transitionPromise = queue.then(async () => {
          try {
            assertLiveAuthority()
            return performRecoveryRestore(request)
          } catch {
            transitionPromise = undefined
            return handleProfileFailure()
          }
        })
        const activeRecovery = transitionPromise as Promise<
          ProfileServiceResult<SqliteProfileRecoveryRestoreReceipt>
        >
        queue = activeRecovery.then(() => undefined)
        return activeRecovery
      }
      return startRecoveryRestore(request)
    },
    startFresh() {
      if (closed) return Promise.resolve(profileServiceFailure('internal'))
      if (authorityLost || transitionPromise) {
        return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
      }
      if (mode === 'healthy') {
        try {
          return Promise.resolve(profileServiceFailure('conflict', {
            currentRevision: recoveryManager.highWater(),
          }))
        } catch {
          return Promise.resolve(profileServiceFailure('corrupt-or-recovery-required'))
        }
      }
      accepting = false
      transitionPromise = queue.then(() => performStartFresh())
      const activeStartFresh = transitionPromise as Promise<
        ProfileServiceResult<SqliteProfileStartFreshReceipt>
      >
      queue = activeStartFresh.then(() => undefined)
      return activeStartFresh
    },
    exportPortable(request) {
      return enqueueHealthyOperation(() => portableLifecycle.exportPortable(request))
    },
    exportIdeaClosure(request) {
      return enqueueHealthyOperation(() => portableLifecycle.exportIdeaClosure(request))
    },
    duplicateIdea(request) {
      return enqueueHealthyOperation(() => portableLifecycle.duplicateIdea(request))
    },
    importIdeaClosure(request) {
      return enqueueHealthyOperation(() => portableLifecycle.importIdeaClosure(request))
    },
    restorePortableBackup(request) {
      if (closed) return Promise.resolve(profileServiceFailure('internal'))
      if (authorityLost || transitionPromise || closingRequested) {
        return Promise.resolve(profileServiceFailure('busy'))
      }
      accepting = false
      transitionPromise = queue.then(async (): Promise<ProfileServiceResult<SqlitePortableBackupRestoreReceipt>> => {
        try {
          assertLiveSidecar()
          const prepared = await portableLifecycle.prepareFreshImport(request)
          if (!prepared.ok) {
            if (mode === 'healthy') accepting = !closingRequested
            transitionPromise = undefined
            return prepared
          }
          const operationId = prepared.value.operationId
          const wasHealthy = mode === 'healthy'
          try {
            let maxRetainedForTarget: number | undefined
            try {
              maxRetainedForTarget = recoveryManager.highestRetainedRevisionForProfile(
                prepared.value.document.head.profileId,
              )
            } catch (error) {
              blobStore.discardPortableStages(operationId)
              if (mode === 'healthy') accepting = !closingRequested
              transitionPromise = undefined
              const fsCode = readErrorCode(error)
              return profileServiceFailure(
                fsCode === 'EBUSY' || fsCode === 'EACCES' || fsCode === 'EPERM' || fsCode === 'EMFILE'
                  ? 'busy'
                  : 'corrupt-or-recovery-required',
                { currentRevision: recoveryManager.highWater() },
              )
            }
            if (mode === 'healthy' && profileOpen && store) {
              const current = await settleAtOnce(recoveryManager.createRecoveryPoint(store, { beforeRestore: true }))
              if (!current.ok) {
                blobStore.discardPortableStages(operationId)
                accepting = !closingRequested
                transitionPromise = undefined
                return current
              }
            }
            const currentHighWater = recoveryManager.highWater()
            const floorRevision = Math.max(currentHighWater, maxRetainedForTarget ?? -1)
            const restoredRevision = Math.max(
              prepared.value.document.head.revision,
              floorRevision + 1,
            )
            const restoredDocument = restoredRevision === prepared.value.document.head.revision
              ? prepared.value.document
              : Object.freeze({
                  head: Object.freeze({
                    ...prepared.value.document.head,
                    revision: restoredRevision,
                  }),
                  records: prepared.value.document.records,
                })
            try {
              assertHydratedProfileWithinCaptureBudget(restoredDocument)
            } catch (error) {
              blobStore.discardPortableStages(operationId)
              if (mode === 'healthy') accepting = !closingRequested
              transitionPromise = undefined
              if (error instanceof ProfileIdeaClosureError) {
                return profileServiceFailure(error.code)
              }
              return profileServiceFailure('invalid')
            }
            blobStore.publishPortableBlobs(operationId, prepared.value.stagedBlobs)
            if (profileOpen && store) {
              store.close()
              profileOpen = false
            }
            store = undefined
            mode = 'recovery'
            const promoted = recoveryManager.startFresh({
              document: restoredDocument,
              keepCurrentOnFailure: wasHealthy,
            })
            if (!promoted.ok) {
              blobStore.discardPortableStages(operationId)
              if (wasHealthy) reopenUntouchedProfile()
              transitionPromise = undefined
              return promoted
            }
            assertLiveSidecar()
            const replacementIdentity = requirePhysicalFile(canonicalProfilePath)
            const reopened = openFencedProfileStore(
              options,
              canonicalProfilePath,
              ownershipCapability,
              blobStore,
              false,
            )
            store = reopened
            profileOpen = true
            const restoredProfile = reopened.currentProfileIdentity()
            if (restoredProfile.profileId !== promoted.value.profileId
              || restoredProfile.revision !== promoted.value.revision) {
              throw new PhysicalAuthorityError('Restored SQLite Profile does not match its backup evidence')
            }
            revalidateProfileIdentity(canonicalProfilePath, replacementIdentity)
            replaceBoundProfileIdentity(sidecar, session, replacementIdentity)
            activeProfileIdentity = replacementIdentity
            recoveryManager.completeStartFresh(promoted.value)
            recoveryManager.initialize(restoredProfile)
            if (recoveryManager.hasPendingOperation()
              || recoveryManager.highWater() !== restoredProfile.revision) {
              throw new PhysicalAuthorityError('SQLite backup restore violated recovery authority')
            }
            blobStore.discardPortableStages(operationId)
            mode = 'healthy'
            accepting = !closingRequested
            transitionPromise = undefined
            return {
              ok: true,
              value: Object.freeze({
                mode: 'restore-portable-backup' as const,
                operationId: promoted.value.operationId,
                previousRevision: promoted.value.previousRevision,
                profileId: promoted.value.profileId,
                revision: promoted.value.revision,
                quarantinedCurrentState: promoted.value.quarantinedCurrentState,
              }),
            }
          } catch {
            try {
              blobStore.discardPortableStages(operationId)
            } catch {
              authorityLost = true
            }
            if (profileOpen && store) {
              try {
                store.close()
              } catch {
                authorityLost = true
              }
            }
            profileOpen = false
            store = undefined
            if (!wasHealthy || !reopenUntouchedProfile()) {
              mode = 'recovery'
              accepting = false
            }
            transitionPromise = undefined
            return profileServiceFailure(
              mode === 'healthy' ? 'internal' : 'corrupt-or-recovery-required',
              { currentRevision: recoveryManager.highWater() },
            )
          }
        } catch {
          if (mode === 'healthy') accepting = !closingRequested
          transitionPromise = undefined
          return profileServiceFailure('internal')
        }
      })
      const activeRestore = transitionPromise as Promise<ProfileServiceResult<SqlitePortableBackupRestoreReceipt>>
      queue = activeRestore.then(() => undefined)
      return activeRestore
    },
    close() {
      if (closePromise) return closePromise
      closingRequested = true
      accepting = false
      closePromise = queue.then(async () => {
        if (profileOpen && store) {
          if (options.automaticRecoveryPoints && mode === 'healthy' && !authorityLost) {
            try {
              await settleAtOnce(recoveryManager.createRecoveryPoint(store))
            } catch {
            }
          }
          store.close()
          profileOpen = false
        }
        sidecar.close()
        closed = true
      })
      return closePromise
    },
  }

  return { ok: true, value: Object.freeze(coordinator) }
}

function openFencedProfileStore(
  options: SqliteProfileOwnerCoordinatorOptions,
  canonicalProfilePath: string,
  ownershipCapability: SqliteProfileOwnershipCapability,
  blobStore: SqliteProfileBlobStore,
  allowSeed: boolean,
): SqliteProfileRevisionStore {
  return createSqliteProfileRevisionStore({
    databasePath: canonicalProfilePath,
    ...(allowSeed && options.seed ? { seed: options.seed } : {}),
    ownershipCapability,
    agentCommandSurfaceVersion: PROFILE_AGENT_COMMAND_BATCH_CAPABILITY_VERSION,
    materializeAsset: (asset) => blobStore.materializeAsset(asset),
    hydrateAsset: (payload) => blobStore.hydrateAsset(payload),
    ...(options.openProfileRuntime ? { openRuntime: options.openProfileRuntime } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.createCommitId ? { createCommitId: options.createCommitId } : {}),
    ...(options.createIntentEventId ? { createIntentEventId: options.createIntentEventId } : {}),
    ...(options.createAgentClientTxnId
      ? { createAgentClientTxnId: options.createAgentClientTxnId }
      : {}),
    ...(options.agentActor ? { agentActor: options.agentActor } : {}),
    ...(options.testHooks ? { testHooks: options.testHooks } : {}),
  })
}

function canonicalizeProfileDatabasePath(location: string): string {
  if (!path.isAbsolute(location) || location.includes('\0')) {
    throw new Error('SQLite Profile path must be absolute')
  }
  const resolved = path.resolve(location)
  if (path.basename(resolved).length === 0) throw new Error('SQLite Profile path requires a file name')
  try {
    return realpathSync.native(resolved)
  } catch (error) {
    if (readErrorCode(error) !== 'ENOENT') throw error
  }
  const parent = realpathSync.native(path.dirname(resolved))
  return path.join(parent, path.basename(resolved))
}

function advanceOwnerGeneration(
  runtime: SqliteExclusiveRuntime,
  ownerId: string,
  ownerToken: string,
  acquiredAt: string,
  profileIdentity: PhysicalFileIdentity | undefined,
  allowInitializeAuthority: boolean,
): Readonly<{
  generation: number
  profileIdentityMatches: boolean
  profileDeviceDrift: boolean
}> {
  return runtime.transaction('write', (connection) => {
    connection.exec(CREATE_OWNER_SCHEMA_SQL)
    const row = connection.prepare(`
SELECT generation, profile_device, profile_inode, profile_birthtime
FROM profile_owner_generation
WHERE identity = 1
`).get()
    if (!row) {
      if (!allowInitializeAuthority || profileIdentity) {
        throw new PhysicalAuthorityError('SQLite owner sidecar has no bound Profile identity')
      }
      connection.prepare(`
INSERT INTO profile_owner_generation (
  identity, generation, owner_token, owner_id, acquired_at
) VALUES (1, 1, ?, ?, ?)
`).run(ownerToken, ownerId, acquiredAt)
      return Object.freeze({
        generation: 1,
        profileIdentityMatches: false,
        profileDeviceDrift: false,
      })
    }
    const persistedIdentity = readPersistedProfileIdentity(row)
    if (!persistedIdentity) {
      throw new PhysicalAuthorityError('SQLite owner sidecar Profile identity is incomplete')
    }
    let profileIdentityMatches = false
    let profileDeviceDrift = false
    if (profileIdentity) {
      try {
        assertSamePhysicalFile(persistedIdentity, profileIdentity)
        profileIdentityMatches = true
      } catch (error) {
        if (!(error instanceof PhysicalAuthorityError)) throw error
        profileDeviceDrift = isDeviceOnlyPhysicalIdentityDrift(
          persistedIdentity,
          profileIdentity,
        )
      }
    }
    const generation = readPositiveInteger(row, 'generation') + 1
    if (!Number.isSafeInteger(generation)) throw new Error('SQLite owner generation is exhausted')
    connection.prepare(`
UPDATE profile_owner_generation
SET generation = ?, owner_token = ?, owner_id = ?, acquired_at = ?
WHERE identity = 1
`).run(generation, ownerToken, ownerId, acquiredAt)
    return Object.freeze({ generation, profileIdentityMatches, profileDeviceDrift })
  })
}

function rebindProfileDeviceAfterRemount(
  runtime: SqliteExclusiveRuntime,
  session: ProfileOwnerSession,
  identity: PhysicalFileIdentity,
): void {
  runtime.transaction('write', (connection) => {
    const row = readOwnerRow(connection)
    assertOwnerSession(row, session)
    const persisted = readPersistedProfileIdentity(row)
    if (!persisted || !isDeviceOnlyPhysicalIdentityDrift(persisted, identity)) {
      throw new PhysicalAuthorityError(
        'SQLite Profile device remount identity is not a narrow rebind',
      )
    }
    writeBoundProfileIdentity(connection, identity)
  })
}

function isDeviceOnlyPhysicalIdentityDrift(
  persisted: PhysicalFileIdentity,
  actual: PhysicalFileIdentity,
): boolean {
  return persisted.device !== actual.device
    && persisted.inode === actual.inode
    && persisted.birthtime === actual.birthtime
}

function bindInitialProfileIdentity(
  runtime: SqliteExclusiveRuntime,
  session: ProfileOwnerSession,
  identity: PhysicalFileIdentity,
): void {
  runtime.transaction('write', (connection) => {
    const row = readOwnerRow(connection)
    assertOwnerSession(row, session)
    const persisted = readPersistedProfileIdentity(row)
    if (persisted) {
      assertSamePhysicalFile(persisted, identity)
      return
    }
    writeBoundProfileIdentity(connection, identity)
  })
}

function assertBoundProfileIdentity(
  runtime: SqliteExclusiveRuntime,
  identity: PhysicalFileIdentity,
): void {
  runtime.transaction('read', (connection) => {
    const persisted = readPersistedProfileIdentity(readOwnerRow(connection))
    if (!persisted) throw new PhysicalAuthorityError('SQLite owner Profile identity is missing')
    assertSamePhysicalFile(persisted, identity)
  })
}

function replaceBoundProfileIdentity(
  runtime: SqliteExclusiveRuntime,
  session: ProfileOwnerSession,
  identity: PhysicalFileIdentity,
): void {
  runtime.transaction('write', (connection) => {
    assertOwnerSession(readOwnerRow(connection), session)
    writeBoundProfileIdentity(connection, identity)
  })
}

function readOwnerRow(runtime: SqliteRuntime): SqliteRow {
  const row = runtime.prepare(`
SELECT owner_token, generation, profile_device, profile_inode, profile_birthtime
FROM profile_owner_generation
WHERE identity = 1
`).get()
  if (!row) throw new PhysicalAuthorityError('SQLite owner sidecar metadata is missing')
  return row
}

function assertOwnerSession(row: SqliteRow, session: ProfileOwnerSession): void {
  if (
    readString(row, 'owner_token') !== session.ownerToken
    || readPositiveInteger(row, 'generation') !== session.generation
  ) throw new PhysicalAuthorityError('SQLite owner sidecar session changed')
}

function writeBoundProfileIdentity(
  runtime: SqliteRuntime,
  identity: PhysicalFileIdentity,
): void {
  const result = runtime.prepare(`
UPDATE profile_owner_generation
SET profile_device = ?, profile_inode = ?, profile_birthtime = ?
WHERE identity = 1
`).run(
    identity.device.toString(),
    identity.inode.toString(),
    identity.birthtime.toString(),
  )
  if (Number(result.changes) !== 1) {
    throw new PhysicalAuthorityError('SQLite owner Profile identity was not bound')
  }
}

function assertSidecarOwnership(
  runtime: SqliteExclusiveRuntime,
  sidecarPath: string,
  expectedIdentity: PhysicalFileIdentity,
  expected: { ownerToken: string; generation: number },
): void {
  assertSamePhysicalFile(expectedIdentity, requirePhysicalFile(sidecarPath))
  const lockingMode = readColumn(runtime.prepare('PRAGMA locking_mode').get(), 'locking_mode')
  if (typeof lockingMode !== 'string' || lockingMode.toLowerCase() !== 'exclusive') {
    throw new Error('SQLite owner sidecar lost exclusive locking mode')
  }
  runtime.transaction('read', (connection) => {
    const row = connection.prepare(`
SELECT owner_token, generation
FROM profile_owner_generation
WHERE identity = 1
`).get()
    if (
      readString(row, 'owner_token') !== expected.ownerToken
      || readPositiveInteger(row, 'generation') !== expected.generation
    ) throw new Error('SQLite owner sidecar fence was lost')
  })
}

function revalidateProfileIdentity(
  location: string,
  expected: PhysicalFileIdentity | undefined,
): void {
  const actual = capturePhysicalFile(location)
  if (!expected && !actual) return
  if (!expected || !actual) throw new PhysicalAuthorityError('SQLite Profile file identity changed')
  assertSamePhysicalFile(expected, actual)
}

function readPersistedProfileIdentity(row: SqliteRow): PhysicalFileIdentity | undefined {
  const device = readColumn(row, 'profile_device')
  const inode = readColumn(row, 'profile_inode')
  const birthtime = readColumn(row, 'profile_birthtime')
  if (device === null && inode === null && birthtime === null) return undefined
  if (typeof device !== 'string' || typeof inode !== 'string' || typeof birthtime !== 'string') {
    throw new PhysicalAuthorityError('SQLite owner Profile identity is invalid')
  }
  try {
    return Object.freeze({
      device: BigInt(device),
      inode: BigInt(inode),
      birthtime: BigInt(birthtime),
    })
  } catch {
    throw new PhysicalAuthorityError('SQLite owner Profile identity is invalid')
  }
}

function normalizeRoute(route: unknown): ProfileOwnershipRequest['route'] {
  if (route === undefined) return 'exclusive-headless-owner'
  if (route === 'active-owner' || route === 'exclusive-headless-owner') return route
  throw new Error('SQLite owner route is invalid')
}

function validateOwnerMetadata(ownerId: string, ownerToken: string): void {
  if (ownerId.length === 0 || ownerToken.length < 32) {
    throw new Error('SQLite owner metadata is invalid')
  }
}

function createPrivateOwnerToken(): string {
  return randomBytes(32).toString('hex')
}

function readPositiveInteger(row: SqliteRow | undefined, key: string): number {
  const value = readColumn(row, key)
  const normalized = typeof value === 'bigint' ? Number(value) : value
  if (!Number.isSafeInteger(normalized) || Number(normalized) < 1) {
    throw new Error(`SQLite owner ${key} is invalid`)
  }
  return Number(normalized)
}

function readString(row: SqliteRow | undefined, key: string): string {
  const value = readColumn(row, key)
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`SQLite owner ${key} is invalid`)
  }
  return value
}

function readColumn(row: SqliteRow | undefined, key: string): SqliteOutput | undefined {
  if (!row || !(key in row)) return undefined
  return row[key]
}

function readErrorCode(error: unknown): unknown {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  return error.code
}

function isBusyError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const sqliteError = error as Error & { code?: unknown; errcode?: unknown }
  if (sqliteError.code === 'ERR_SQLITE_BUSY') return true
  return sqliteError.code === 'ERR_SQLITE_ERROR'
    && typeof sqliteError.errcode === 'number'
    && (sqliteError.errcode & 0xff) === 5
}
