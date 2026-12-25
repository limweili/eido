import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  unlinkSync,
  type BigIntStats,
} from 'node:fs'
import path from 'node:path'
import { Data } from 'effect'
import {
  validateProfileLogicalDocument,
  type ProfileLogicalDocument,
} from '../src/persistence/profileLogicalProjection'
import { canonicalProfileJson } from '../src/persistence/profileRevisionKernel'
import { validateRevisionHistory } from './sqliteProfileHistoryCheck'
import {
  readDocument,
  readProfileLogicalBlobRoots,
  seedProfile,
  toLogicalDocument,
  toRevisionDocument,
} from './sqliteProfileRecords'
import { codeUnitCompare } from './sqliteProfileRowValues'
import {
  CREATE_SCHEMA_SQL,
  ensureCurrentProfileSchema,
  profileAgentEventSchemaGenerationState,
} from './sqliteProfileSchema'
import {
  checkpointedInFull,
  openSqliteRuntime,
  withSqliteRuntime,
  type SqliteRuntime,
} from './sqliteRuntime'

class ImportStageOccupied extends Data.TaggedError('ImportStageOccupied')<{
  message: string
}> {}

class ImportStageDamaged extends Data.TaggedError('ImportStageDamaged')<{
  message: string
}> {}

class ImportStageFileChanged extends Data.TaggedError('ImportStageFileChanged')<{
  message: string
}> {}

declare const sqliteProfileImportStageBrand: unique symbol

export type SqliteProfileImportStage = Readonly<{
  [sqliteProfileImportStageBrand]: true
}>

type SqliteProfileImportStageState = {
  databasePath: string
  profileId: string
  revision: number
  databaseDigest: string
  databaseSize: number
  blobRoots: readonly Readonly<{ sha256: string; size: number }>[]
  claimed: boolean
}

const sqliteProfileImportStages = new WeakMap<SqliteProfileImportStage, SqliteProfileImportStageState>()

export function createSqliteProfileImportStage(options: Readonly<{
  databasePath: string
  document: unknown
  openRuntime?: (databasePath: string) => SqliteRuntime
  now?: () => string
}>): SqliteProfileImportStage {
  const databasePath = path.resolve(options.databasePath)
  if (!path.isAbsolute(options.databasePath) || options.databasePath.includes('\0')
    || [databasePath, `${databasePath}-wal`, `${databasePath}-shm`].some(existsSync)) {
    throw new ImportStageOccupied({
      message: 'SQLite Profile import stage path is invalid or occupied',
    })
  }
  const document = validateProfileLogicalDocument(options.document)
  const runtimeOpener = options.openRuntime ?? openSqliteRuntime
  let runtime: SqliteRuntime | undefined
  try {
    runtime = runtimeOpener(databasePath)
    runtime.transaction('write', (connection) => {
      connection.exec(CREATE_SCHEMA_SQL)
      profileAgentEventSchemaGenerationState(connection)
      ensureCurrentProfileSchema(connection)
      seedProfile(connection, toRevisionDocument(document), (options.now ?? (() => new Date().toISOString()))())
    })
    if (!checkpointedInFull(runtime.checkpointFull())) {
      throw new ImportStageDamaged({
        message: 'SQLite Profile import stage could not be checkpointed',
      })
    }
    assertStageHolds(runtime, document, {
      integrity: 'SQLite Profile import stage failed integrity',
      meaning: 'SQLite Profile import stage changed logical meaning',
    })
    runtime.close()
    runtime = undefined

    withSqliteRuntime(runtimeOpener, databasePath, (reopened) => {
      assertStageHolds(reopened, document, {
        integrity: 'SQLite Profile import stage failed reopen integrity',
        meaning: 'SQLite Profile import stage changed after reopen',
      })
    })
    flushRegularFile(databasePath)
    if ([`${databasePath}-wal`, `${databasePath}-shm`].some(existsSync)) {
      throw new ImportStageDamaged({
        message: 'SQLite Profile import stage retained working sidecars',
      })
    }
    const evidence = digestRegularFile(databasePath)
    const handle = Object.freeze(Object.create(null)) as SqliteProfileImportStage
    sqliteProfileImportStages.set(handle, {
      databasePath,
      profileId: document.head.profileId,
      revision: document.head.revision,
      databaseDigest: evidence.digest,
      databaseSize: evidence.size,
      blobRoots: readProfileLogicalBlobRoots(document),
      claimed: false,
    })
    return handle
  } catch (error) {
    try {
      runtime?.close()
    } finally {
      removeExactSqliteStage(databasePath)
    }
    throw error
  }
}

export function claimSqliteProfileImportStage(stage: SqliteProfileImportStage): Readonly<{
  databasePath: string
  profileId: string
  revision: number
  databaseDigest: string
  databaseSize: number
  blobRoots: readonly Readonly<{ sha256: string; size: number }>[]
}> {
  const state = sqliteProfileImportStages.get(stage)
  if (!state || state.claimed) throw new Error('SQLite Profile import stage capability is invalid')
  const evidence = digestRegularFile(state.databasePath)
  if (evidence.digest !== state.databaseDigest || evidence.size !== state.databaseSize) {
    throw new ImportStageFileChanged({
      message: 'SQLite Profile import stage changed before publication',
    })
  }
  state.claimed = true
  return Object.freeze({
    databasePath: state.databasePath,
    profileId: state.profileId,
    revision: state.revision,
    databaseDigest: state.databaseDigest,
    databaseSize: state.databaseSize,
    blobRoots: state.blobRoots,
  })
}

function assertStageHolds(
  runtime: SqliteRuntime,
  document: ProfileLogicalDocument,
  messages: Readonly<{ integrity: string; meaning: string }>,
): void {
  if (!runtime.integrityCheck().ok) throw new ImportStageDamaged({ message: messages.integrity })
  runtime.transaction('read', (connection) => {
    const persisted = readDocument(connection)
    validateRevisionHistory(connection, persisted)
    if (canonicalLogicalMeaning(toLogicalDocument(persisted)) !== canonicalLogicalMeaning(document)) {
      throw new ImportStageDamaged({ message: messages.meaning })
    }
  })
}

function withDescriptor<Result>(
  location: string,
  flags: number,
  use: (descriptor: number) => Result,
): Result {
  const descriptor = openSync(location, flags)
  try {
    return use(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function flushRegularFile(location: string): void {
  withDescriptor(location, constants.O_RDWR, (descriptor) => {
    const metadata = fstatSync(descriptor, { bigint: true })
    if (!metadata.isFile() || metadata.nlink !== 1n) {
      throw new ImportStageFileChanged({
        message: 'SQLite Profile import stage is not a private regular file',
      })
    }
    fsyncSync(descriptor)
  })
}

function digestRegularFile(location: string): Readonly<{ digest: string; size: number }> {
  const before = lstatSync(location, { bigint: true })
  if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1n) {
    throw new ImportStageFileChanged({
      message: 'SQLite Profile import stage is not a private regular file',
    })
  }
  const digest = createHash('sha256')
  let size = 0
  withDescriptor(location, constants.O_RDONLY, (descriptor) => {
    const opened = fstatSync(descriptor, { bigint: true })
    if (!opened.isFile() || !samePrivateFile(opened, before)) {
      throw new ImportStageFileChanged({
        message: 'SQLite Profile import stage identity changed while opening',
      })
    }
    const buffer = Buffer.allocUnsafe(64 * 1024)
    while (true) {
      const count = readSync(descriptor, buffer, 0, buffer.byteLength, null)
      if (count === 0) break
      size += count
      digest.update(buffer.subarray(0, count))
    }
  })
  const after = lstatSync(location, { bigint: true })
  if (after.isSymbolicLink() || !after.isFile() || !samePrivateFile(after, before)
    || after.size !== BigInt(size)) {
    throw new ImportStageFileChanged({
      message: 'SQLite Profile import stage identity changed while reading',
    })
  }
  return Object.freeze({ digest: digest.digest('hex'), size })
}

function samePrivateFile(current: BigIntStats, before: BigIntStats): boolean {
  return current.nlink === 1n
    && current.dev === before.dev && current.ino === before.ino
    && current.birthtimeNs === before.birthtimeNs && current.size === before.size
}

function canonicalLogicalMeaning(document: ProfileLogicalDocument): string {
  return canonicalProfileJson({
    head: document.head,
    records: [...document.records].sort((left, right) => (
      codeUnitCompare(left.kind, right.kind)
      || codeUnitCompare(left.ownerId, right.ownerId)
      || left.ordinal - right.ordinal
      || codeUnitCompare(left.recordId, right.recordId)
    )),
  })
}

export function removeExactSqliteStage(databasePath: string): void {
  for (const location of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
    try {
      unlinkSync(location)
    } catch (error) {
      if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}
