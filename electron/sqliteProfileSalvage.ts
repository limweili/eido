import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import {
  hydrateProfileLogicalDocument,
  type ProfileAssetHydrator,
} from '../src/persistence/profileLogicalProjection'
import {
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
  type ProfileRevisionRecord,
} from '../src/persistence/profileRevisionKernel'
import {
  PROFILE_CONTRACT_VERSIONS,
  ProfileUnsupportedFutureVersionError,
  type ProfileSnapshot,
} from '../src/persistence/profileServiceContract'
import { setAsideUnreadableRecords } from '../src/persistence/profileUnreadableRecords'
import { removeExactSqliteStage } from './sqliteProfileImportStage'
import { readSavedRecords, unavailableAssetHydrator } from './sqliteProfileRecords'
import {
  isObjectRecord,
  parseJson,
  readColumn,
  readExpectedVersion,
  readInteger,
  readString,
  requireString,
} from './sqliteProfileRowValues'
import { openSqliteRuntime, withSqliteRuntime, type SqliteRuntime } from './sqliteRuntime'

export function salvageCurrentSqliteProfileSnapshot(options: {
  databasePath: string
  hydrateAsset?: ProfileAssetHydrator
  openRuntime?: (databasePath: string) => SqliteRuntime
}): Readonly<{ snapshot: ProfileSnapshot; sourceRecordVersion: 1 | 2 }> {
  const sourcePath = path.resolve(options.databasePath)
  const workingPath = path.join(
    path.dirname(sourcePath),
    `.${path.basename(sourcePath)}.salvage-${randomUUID()}.sqlite`,
  )
  for (const suffix of ['', '-wal', '-shm'] as const) {
    const source = `${sourcePath}${suffix}`
    if (existsSync(source)) copyFileSync(source, `${workingPath}${suffix}`, constants.COPYFILE_FICLONE)
  }
  try {
    return withSqliteRuntime(options.openRuntime ?? openSqliteRuntime, workingPath, (runtime) => {
      if (!runtime.integrityCheck().ok) {
        throw new ProfileRevisionCorruptionError('SQLite Profile integrity check failed')
      }
      return runtime.transaction('read', (connection) => {
        const headCount = readInteger(
          connection.prepare('SELECT COUNT(*) AS count FROM profile_meta').get(),
          'count',
        )
        if (headCount !== 1) {
          throw new ProfileRevisionCorruptionError('SQLite Profile salvage requires exactly one authority head')
        }
        const storedRecordVersion = readInteger(
          connection.prepare('SELECT record_version FROM profile_meta').get(),
          'record_version',
        )
        const sourceRecordVersion: 1 | 2 = storedRecordVersion === PROFILE_CONTRACT_VERSIONS.record
          ? PROFILE_CONTRACT_VERSIONS.record
          : 1
        const document = setAsideUnreadableRecords(
          storedRecordVersion === PROFILE_CONTRACT_VERSIONS.record
            ? readSavedRecords(connection)
            : readLegacyRecordAxisOneDocument(connection, storedRecordVersion),
        )
        return Object.freeze({
          snapshot: hydrateProfileLogicalDocument(
            document,
            options.hydrateAsset ?? unavailableAssetHydrator,
            { roundTrip: false },
          ),
          sourceRecordVersion,
        })
      })
    })
  } finally {
    removeExactSqliteStage(workingPath)
  }
}

function readLegacyRecordAxisOneDocument(
  runtime: SqliteRuntime,
  sourceRecordVersion: number,
): ProfileRevisionDocument {
  if (sourceRecordVersion !== 1) {
    if (sourceRecordVersion > PROFILE_CONTRACT_VERSIONS.record) {
      throw new ProfileUnsupportedFutureVersionError('SQLite Profile record_version is from a future version')
    }
    throw new ProfileRevisionCorruptionError('SQLite Profile record_version is invalid')
  }
  const headRow = runtime.prepare('SELECT * FROM profile_meta').get()
  if (!headRow
    || readString(headRow, 'format') !== 'eido-profile'
    || readString(headRow, 'source') !== 'friends-alpha') {
    throw new ProfileRevisionCorruptionError('SQLite legacy Profile authority format is unsupported')
  }
  const profileId = readString(headRow, 'profile_id')
  const records = runtime.prepare(`
SELECT record_id, kind, owner_id, parent_id, ordinal, record_version,
       created_revision, updated_revision, payload_json
FROM profile_records
WHERE profile_id = ?
ORDER BY kind, owner_id, ordinal, record_id
`).all(profileId).flatMap((row): ProfileRevisionRecord[] => {
    const kind = readString(row, 'kind') as ProfileRevisionRecord['kind']
    if (readInteger(row, 'record_version') !== 1) {
      throw new ProfileRevisionCorruptionError('SQLite legacy Profile record axis is mixed')
    }
    if (kind === 'mod-template' || kind === 'mod-instance') return []
    const parent = readColumn(row, 'parent_id')
    let payload = parseJson(readString(row, 'payload_json'), 'legacy Profile record payload')
    if (kind === 'migration-ledger-entry' && isObjectRecord(payload)) {
      payload = Object.freeze({ ...payload, recordVersion: PROFILE_CONTRACT_VERSIONS.record })
    } else if (kind === 'card') {
      payload = stripLegacyModFromCardPayload(payload)
    } else if (kind === 'intent-event') {
      payload = stripLegacyModFromIntentPayload(payload)
    }
    return [{
      recordId: readString(row, 'record_id'),
      kind,
      ownerId: readString(row, 'owner_id'),
      parentId: parent === null ? null : requireString(parent, 'parent_id'),
      ordinal: readInteger(row, 'ordinal'),
      recordVersion: PROFILE_CONTRACT_VERSIONS.record,
      createdRevision: readInteger(row, 'created_revision'),
      updatedRevision: readInteger(row, 'updated_revision'),
      payload,
    }]
  })
  return {
    head: {
      profileId,
      revision: readInteger(headRow, 'current_revision'),
      versions: {
        profile: readExpectedVersion(headRow, 'profile_version', PROFILE_CONTRACT_VERSIONS.profile),
        schema: readExpectedVersion(headRow, 'schema_version', PROFILE_CONTRACT_VERSIONS.schema),
        record: PROFILE_CONTRACT_VERSIONS.record,
        asset: readExpectedVersion(headRow, 'asset_version', PROFILE_CONTRACT_VERSIONS.asset),
        app: readExpectedVersion(headRow, 'app_version', PROFILE_CONTRACT_VERSIONS.app),
        command: readExpectedVersion(headRow, 'command_version', PROFILE_CONTRACT_VERSIONS.command),
        export: readExpectedVersion(headRow, 'export_version', PROFILE_CONTRACT_VERSIONS.export),
      },
      activeIdeaId: readString(headRow, 'active_idea_id'),
    },
    records,
  }
}

function stripLegacyModFromCardPayload(payload: unknown): ProfileRevisionRecord['payload'] {
  if (!isObjectRecord(payload) || !Object.prototype.hasOwnProperty.call(payload, 'mod')) {
    return payload as ProfileRevisionRecord['payload']
  }
  const { mod: _legacyMod, ...cardWithoutLegacyMod } = payload
  return Object.freeze(cardWithoutLegacyMod) as ProfileRevisionRecord['payload']
}

function stripLegacyModFromIntentPayload(payload: unknown): ProfileRevisionRecord['payload'] {
  if (!isObjectRecord(payload) || !isObjectRecord(payload.data)) return payload as ProfileRevisionRecord['payload']
  const card = payload.data.card
  if (!isObjectRecord(card) || !Object.prototype.hasOwnProperty.call(card, 'mod')) {
    return payload as ProfileRevisionRecord['payload']
  }
  const { mod: _legacyMod, ...cardWithoutLegacyMod } = card
  return Object.freeze({
    ...payload,
    data: Object.freeze({ ...payload.data, card: Object.freeze(cardWithoutLegacyMod) }),
  }) as ProfileRevisionRecord['payload']
}
