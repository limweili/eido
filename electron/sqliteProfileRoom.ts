import { statSync } from 'node:fs'
import { Data } from 'effect'
import {
  PROFILE_LARGE_SAVE_BYTES,
  PROFILE_OPENED_TEXT_WEIGHT,
  PROFILE_ROOM_BYTES,
  PROFILE_SPARE_ROOM_BYTES,
  PROFILE_TEXT_WEIGHT,
} from '../src/persistence/profileRoom'
import { sqliteProfileBlobPath, sqliteProfileBlobRoot } from './sqliteProfileBlobStore'
import { readInteger, readString } from './sqliteProfileRowValues'
import type { SqliteRuntime } from './sqliteRuntime'

export class ProfileTooLarge extends Data.TaggedError('ProfileTooLarge')<{
  message: string
}> {}

const LARGEST_FILE_BYTES = 2 ** 40

const fileKey = (file: string) => (
  `json_extract(${file}, '$.sha256') || ':' || json_extract(${file}, '$.size')`
)
const fileBytes = (file: string) => `CASE
  WHEN ${fileKey(file)} IN (SELECT value FROM json_each((SELECT keys FROM missing_files))) THEN 0
  ELSE 4 * ((MIN(CAST(json_extract(${file}, '$.size') AS INTEGER), ${LARGEST_FILE_BYTES}) + 2) / 3)
END`

const roomUsedSql = (textWeight: number) => `
WITH missing_files(keys) AS (SELECT ?)
SELECT CAST(COALESCE(SUM(
  (${textWeight} * octet_length(payload_json) - CASE
    WHEN instr(payload_json, '"data:') > 0 AND json_valid(payload_json) THEN (
      SELECT COALESCE(SUM(octet_length(atom)), 0) * ${textWeight - 1}
      FROM json_tree(payload_json)
      WHERE type = 'text' AND substr(atom, 1, 5) = 'data:'
    )
    ELSE 0
  END) * CASE kind WHEN 'mod-instance' THEN 2 ELSE 1 END
  + CASE
    WHEN kind = 'logical-asset' AND json_valid(payload_json)
      THEN COALESCE(${fileBytes('payload_json')}, 0)
    WHEN kind = 'intent-event' AND instr(payload_json, '"assets":[') > 0 AND json_valid(payload_json) THEN (
      SELECT COALESCE(SUM(${fileBytes('value')}), 0)
      FROM json_each(payload_json, '$.data.card.assets')
      WHERE type = 'object'
    )
    ELSE 0
  END
), 0) AS INTEGER) AS used
FROM profile_records
WHERE profile_id = ?`

const ROOM_USED_SQL = roomUsedSql(PROFILE_TEXT_WEIGHT)
const OPENED_SIZE_SQL = roomUsedSql(PROFILE_OPENED_TEXT_WEIGHT)

const SAVED_FILES_SQL = `
SELECT DISTINCT ${fileKey('file')} AS file_key
FROM (
  SELECT payload_json AS file
  FROM profile_records
  WHERE profile_id = ?1 AND kind = 'logical-asset' AND json_valid(payload_json)
  UNION ALL
  SELECT value AS file
  FROM (
    SELECT payload_json
    FROM profile_records
    WHERE profile_id = ?1 AND kind = 'intent-event'
      AND instr(payload_json, '"assets":[') > 0 AND json_valid(payload_json)
  ), json_each(payload_json, '$.data.card.assets')
  WHERE type = 'object'
)
WHERE file_key IS NOT NULL`

type Room = Readonly<{ used: number; usedIfNoFileIsMissing: number }>

const NOT_MEASURED: Room = Object.freeze({ used: 0, usedIfNoFileIsMissing: Infinity })

const measuredRooms = new WeakMap<SqliteRuntime, Readonly<{
  blobRoot: string
  whenOpened: Room
  byRevision: Map<number, Room>
}>>()

function fileIsMissing(blobRoot: string, key: string): boolean {
  const [sha256 = '', size] = key.split(':')
  try {
    const found = statSync(sqliteProfileBlobPath(blobRoot, sha256), { throwIfNoEntry: false })
    return found === undefined || String(found.size) !== size
  } catch {
    return false
  }
}

function missingFiles(runtime: SqliteRuntime, blobRoot: string, profileId: string): string {
  return JSON.stringify(runtime.prepare(SAVED_FILES_SQL).all(profileId)
    .map((row) => readString(row, 'file_key'))
    .filter((key) => fileIsMissing(blobRoot, key)))
}

function measureSavedRecords(runtime: SqliteRuntime, profileId: string, missing: string): Room {
  const measure = runtime.prepare(ROOM_USED_SQL)
  const used = readInteger(measure.get(missing, profileId), 'used')
  return {
    used,
    usedIfNoFileIsMissing: missing === '[]' ? used : readInteger(measure.get('[]', profileId), 'used'),
  }
}

export function measureProfileRoom(runtime: SqliteRuntime, databasePath: string): number {
  const head = runtime.prepare('SELECT profile_id, current_revision FROM profile_meta').get()
  const profileId = readString(head, 'profile_id')
  const blobRoot = sqliteProfileBlobRoot(databasePath)
  const room = measureSavedRecords(runtime, profileId, missingFiles(runtime, blobRoot, profileId))
  measuredRooms.set(runtime, {
    blobRoot,
    whenOpened: room,
    byRevision: new Map([[readInteger(head, 'current_revision'), room]]),
  })
  return room.used
}

export function keepProfileOpenable(
  runtime: SqliteRuntime,
  { profileId, fromRevision, revision, mayUseSpareRoom }: Readonly<{
    profileId: string
    fromRevision: number
    revision: number
    mayUseSpareRoom?: boolean
  }>,
): void {
  const measured = measuredRooms.get(runtime)
  if (!measured) throw new Error('SQLite Profile was not measured when it opened')
  const before = measured.byRevision.get(fromRevision) ?? NOT_MEASURED
  const written = readInteger(
    runtime.prepare(`${ROOM_USED_SQL} AND updated_revision = ?`).get('[]', profileId, revision),
    'used',
  )
  let room: Room = {
    used: before.used + written,
    usedIfNoFileIsMissing: before.usedIfNoFileIsMissing + written,
  }
  if (room.usedIfNoFileIsMissing > PROFILE_ROOM_BYTES.largeSave) {
    const missing = missingFiles(runtime, measured.blobRoot, profileId)
    room = measureSavedRecords(runtime, profileId, missing)
    const added = room.used - before.used
    const limit = added > PROFILE_LARGE_SAVE_BYTES ? PROFILE_ROOM_BYTES.largeSave : PROFILE_ROOM_BYTES.anySave
    const fitsInSpareRoom = () => mayUseSpareRoom === true
      && room.used - measured.whenOpened.used <= PROFILE_SPARE_ROOM_BYTES
      && readInteger(runtime.prepare(OPENED_SIZE_SQL).get(missing, profileId), 'used') <= PROFILE_ROOM_BYTES.opens
    if (added > 0 && room.used > limit && !fitsInSpareRoom()) {
      throw new ProfileTooLarge({ message: 'SQLite Profile would become too large to open again' })
    }
  }
  measured.byRevision.set(revision, room)
}
