import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { Data } from 'effect'
import { isCardAuthorship } from '../src/graph/cardAuthorship'
import type { CardAuthorship } from '../src/graph/types'
import type {
  ProfileAgentCommandSurfaceVersion,
} from '../src/persistence/profileAgentCommandManifest'
import {
  projectProfileSnapshot,
  type ProfileAssetHydrator,
  type ProfileAssetProjector,
} from '../src/persistence/profileLogicalProjection'
import type { ProfileRevisionDocument } from '../src/persistence/profileRevisionKernel'
import type { ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { validateRevisionHistory } from './sqliteProfileHistoryCheck'
import {
  assertLiveSqliteProfileOwnershipCapability,
  assertSqliteProfileOwnershipCapability,
  bindSqliteProfileOwnershipCapability,
  type SqliteProfileOwnershipCapability,
} from './sqliteProfileOwnerCapability'
import {
  hydrateRevisionDocument,
  readDocument,
  seedProfile,
  toRevisionDocument,
  unavailableAssetHydrator,
  unavailableAssetProjector,
} from './sqliteProfileRecords'
import { measureProfileRoom } from './sqliteProfileRoom'
import { readInteger, readString } from './sqliteProfileRowValues'
import {
  CREATE_SCHEMA_SQL,
  ensureCurrentProfileSchema,
  preflightExistingProfileVersionAxes,
} from './sqliteProfileSchema'
import {
  closeKeepingFirstFailure,
  openSqliteRuntime,
  type SqliteCheckpointResult,
  type SqliteRuntime,
} from './sqliteRuntime'

class ProfileStoreClosed extends Data.TaggedError('ProfileStoreClosed')<{
  message: string
}> {}

class ProfileStoreUncertain extends Data.TaggedError('ProfileStoreUncertain')<{
  message: string
}> {}

class ProfileHeadDuplicated extends Data.TaggedError('ProfileHeadDuplicated')<{
  message: string
}> {}

class ProfileSeedMissing extends Data.TaggedError('ProfileSeedMissing')<{
  message: string
}> {}

export type SqliteProfileRevisionStoreOptions = {
  databasePath: string
  seed?: ProfileSnapshot
  ownershipCapability: SqliteProfileOwnershipCapability
  materializeAsset?: ProfileAssetProjector
  hydrateAsset?: ProfileAssetHydrator
  openRuntime?: (databasePath: string) => SqliteRuntime
  now?: () => string
  createCommitId?: () => string
  createIntentEventId?: () => string
  agentCommandSurfaceVersion?: ProfileAgentCommandSurfaceVersion
  createProfileAgentEventId?: () => string
  createAgentClientTxnId?: () => string
  agentActor?: Readonly<Pick<CardAuthorship, 'client' | 'sessionId'>>
  testHooks?: {
    beforeCommit?: () => void
  }
}

type DocumentRead = Readonly<{
  dataVersion: number
  localChanges: number
  document: ProfileRevisionDocument
}>

type Header = Pick<ProfileSnapshot, 'profileId' | 'revision' | 'versions' | 'compatibility'>

export type SqliteProfileSession = ReturnType<typeof openSqliteProfileSession>

export function openSqliteProfileSession(options: SqliteProfileRevisionStoreOptions) {
  if (options.agentCommandSurfaceVersion !== undefined
    && options.agentCommandSurfaceVersion !== 1
    && options.agentCommandSurfaceVersion !== 2
    && options.agentCommandSurfaceVersion !== 3
    && options.agentCommandSurfaceVersion !== 4
    && options.agentCommandSurfaceVersion !== 5) {
    throw new Error('SQLite Profile Agent command surface version is unsupported')
  }
  assertLiveSqliteProfileOwnershipCapability(
    options.ownershipCapability,
    options.databasePath,
  )
  const runtime = (options.openRuntime ?? openSqliteRuntime)(options.databasePath)
  const now = options.now ?? (() => new Date().toISOString())
  let uncertain = false
  let closed = false
  let latestRead: DocumentRead | undefined
  let verifiedHistory: ProfileRevisionDocument | undefined
  let ownFileTimes: string | undefined
  const assetFreeViews = new WeakMap<ProfileRevisionDocument, {
    header: Header
    snapshotJson?: string
  }>()

  const assertOwnedBy = (connection: SqliteRuntime) => {
    assertSqliteProfileOwnershipCapability(
      options.ownershipCapability,
      connection,
      options.databasePath,
    )
  }

  const forgetDocument = () => {
    latestRead = undefined
    verifiedHistory = undefined
  }

  const onlyThisSessionWroteFiles = (): boolean => (
    ownFileTimes !== undefined && ownFileTimes === readFileTimes(options.databasePath)
  )

  const writeFiles = <Result>(write: () => Result): Result => {
    const untouched = onlyThisSessionWroteFiles()
    const result = write()
    if (untouched) ownFileTimes = readFileTimes(options.databasePath)
    return result
  }

  const readDataVersion = (connection: SqliteRuntime): number => readInteger(
    connection.prepare('PRAGMA data_version').get(),
    'data_version',
  )

  const readSnapshot = (document: ProfileRevisionDocument): ProfileSnapshot => {
    const cached = assetFreeViews.get(document)
    if (cached?.snapshotJson !== undefined) return JSON.parse(cached.snapshotJson) as ProfileSnapshot
    let hasAssets = false
    const snapshot = hydrateRevisionDocument(document, (metadata) => {
      hasAssets = true
      return (options.hydrateAsset ?? unavailableAssetHydrator)(metadata)
    })
    if (!hasAssets) {
      const { profileId, revision, versions, compatibility } = snapshot
      const json = JSON.stringify(snapshot)
      assetFreeViews.set(document, {
        header: structuredClone({ profileId, revision, versions, compatibility }),
        ...(json.length <= 16 * 1024 * 1024 ? { snapshotJson: json } : {}),
      })
    }
    return snapshot
  }

  const session = {
    options,
    runtime,
    now,
    fallbackAgentSessionId: randomId('agent-session')(),
    assertUsable() {
      if (closed) {
        throw new ProfileStoreClosed({ message: 'SQLite Profile revision store is closed' })
      }
      if (uncertain) {
        throw new ProfileStoreUncertain({
          message: 'SQLite Profile revision store has uncertain transaction state',
        })
      }
    },
    assertAuthority() {
      session.assertUsable()
      assertLiveSqliteProfileOwnershipCapability(
        options.ownershipCapability,
        options.databasePath,
      )
    },
    ownedTransaction<Result>(
      mode: 'read' | 'write',
      operation: (connection: SqliteRuntime) => Result,
    ): Result {
      const run = () => runtime.transaction(mode, (connection) => {
        assertOwnedBy(connection)
        return operation(connection)
      })
      return mode === 'write' ? writeFiles(run) : run()
    },
    transaction<Result>(
      mode: 'read' | 'write',
      operation: (connection: SqliteRuntime) => Result,
    ): Result {
      session.assertAuthority()
      return session.ownedTransaction(mode, operation)
    },
    keptDocument: (): ProfileRevisionDocument | undefined => latestRead?.document,
    currentDocument(connection: SqliteRuntime): ProfileRevisionDocument {
      const dataVersion = readDataVersion(connection)
      const head = connection.prepare(
        'SELECT current_revision, active_idea_id, total_changes() AS local_changes FROM profile_meta',
      ).get()
      const localChanges = readInteger(head, 'local_changes')
      if (latestRead
        && latestRead.dataVersion === dataVersion
        && latestRead.localChanges === localChanges
        && readInteger(head, 'current_revision') === latestRead.document.head.revision
        && readString(head, 'active_idea_id') === latestRead.document.head.activeIdeaId) {
        return latestRead.document
      }
      const document = readDocument(connection)
      latestRead = { dataVersion, localChanges, document }
      verifiedHistory = undefined
      return document
    },
    checkHistory(connection: SqliteRuntime, document: ProfileRevisionDocument): void {
      if (verifiedHistory === document) return
      validateRevisionHistory(connection, document)
      verifiedHistory = document
    },
    forgetDocument,
    mustRereadFromDisk(connection: SqliteRuntime): boolean {
      return !onlyThisSessionWroteFiles()
        || connection.prepare("SELECT 1 AS present FROM sqlite_schema WHERE type = 'trigger' LIMIT 1").get()
          !== undefined
    },
    checkpointFull(): SqliteCheckpointResult {
      return writeFiles(runtime.checkpointFull)
    },
    stampDocument(connection: SqliteRuntime, document: ProfileRevisionDocument): DocumentRead {
      return {
        document,
        dataVersion: readDataVersion(connection),
        localChanges: readInteger(
          connection.prepare('SELECT total_changes() AS local_changes').get(),
          'local_changes',
        ),
      }
    },
    adoptCommitted(read: DocumentRead): void {
      latestRead = read
      verifiedHistory = read.document
    },
    readSnapshot,
    readHeader(document: ProfileRevisionDocument): Header {
      const cached = assetFreeViews.get(document)
      return cached ? structuredClone(cached.header) : readSnapshot(document)
    },
    stopIfRollbackUncertain(error: unknown): void {
      if (!(error instanceof AggregateError)) return
      uncertain = true
      closeKeepingFirstFailure(runtime)
    },
    close() {
      if (closed) return
      runtime.close()
      forgetDocument()
      closed = true
    },
  }

  try {
    if (options.agentActor !== undefined
      && !isCardAuthorship({ kind: 'agent', ...options.agentActor })) {
      throw new Error('SQLite Profile Agent actor identity is invalid')
    }
    runtime.transaction('read', (connection) => {
      preflightExistingProfileVersionAxes(connection, options.seed !== undefined)
    })
    runtime.transaction('write', (connection) => {
      connection.exec(CREATE_SCHEMA_SQL)
      ensureCurrentProfileSchema(connection)
      const count = readInteger(
        connection.prepare('SELECT COUNT(*) AS count FROM profile_meta').get(),
        'count',
      )
      if (count > 1) {
        throw new ProfileHeadDuplicated({
          message: 'SQLite Profile database contains more than one authority head',
        })
      }
      if (count === 0) {
        if (!options.seed) {
          throw new ProfileSeedMissing({
            message: 'SQLite Profile database is empty and requires an explicit seed',
          })
        }
        const projected = projectProfileSnapshot(
          options.seed,
          options.materializeAsset ?? unavailableAssetProjector,
        )
        seedProfile(connection, toRevisionDocument(projected), now())
      }
      measureProfileRoom(connection, options.databasePath)
      bindSqliteProfileOwnershipCapability(
        options.ownershipCapability,
        connection,
        options.databasePath,
      )
    })
    ownFileTimes = readFileTimes(options.databasePath)
  } catch (error) {
    runtime.close()
    throw error
  }
  return Object.freeze(session)
}

function readFileTimes(databasePath: string): string | undefined {
  try {
    return [databasePath, `${databasePath}-wal`].map((file) => {
      const { mtimeNs, ctimeNs } = statSync(file, { bigint: true })
      return `${mtimeNs}:${ctimeNs}`
    }).join('|')
  } catch {
    return undefined
  }
}

export const randomId = (prefix: string) => () => `${prefix}-${randomUUID()}`
