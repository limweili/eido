import { statSync } from 'node:fs'
import { Data } from 'effect'
import { unavailableAssetUrl } from '../src/graph/unreadable'
import { hydrateProfileLogicalAsset } from '../src/persistence/profileAssetKernel'
import { hydrateProfileLogicalDocument, type ProfileLogicalDocument } from '../src/persistence/profileLogicalProjection'
import {
  PROFILE_LARGE_SAVE_BYTES,
  PROFILE_OPENING_MARGIN_BYTES,
  PROFILE_ROOM_BYTES,
  PROFILE_SMALL_SAVES_ONLY_BYTES,
  PROFILE_SMALL_SPARE_ROOM_BYTES,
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

const ROOM_USED_SQL = `
WITH missing_files(keys) AS (SELECT ?)
SELECT CAST(COALESCE(SUM(
  (${PROFILE_TEXT_WEIGHT} * octet_length(payload_json) - CASE
    WHEN instr(payload_json, '"data:') > 0 AND json_valid(payload_json) THEN (
      SELECT COALESCE(SUM(octet_length(atom)), 0) * ${PROFILE_TEXT_WEIGHT - 1}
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

export function profileOpenedBytes(document: ProfileLogicalDocument, missing: ReadonlySet<string>): number {
  let fileContentBytes = 0
  const opened = hydrateProfileLogicalDocument(document, (file) => {
    if (missing.has(`${file.sha256}:${file.size}`)) {
      return hydrateProfileLogicalAsset(file, unavailableAssetUrl(file.sha256))
    }
    fileContentBytes += 4 * Math.ceil(file.size / 3)
    return hydrateProfileLogicalAsset(file, `data:${file.mimeType};base64,`)
  }, { validateLocalAssetBytes: false, roundTrip: false })
  return fileContentBytes + Buffer.byteLength(JSON.stringify(opened))
}

export function keepProfileOpenable(
  runtime: SqliteRuntime,
  { profileId, fromRevision, revision, openedBytes }: Readonly<{
    profileId: string
    fromRevision: number
    revision: number
    openedBytes?: (missing: ReadonlySet<string>) => number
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
    const addedSinceOpened = room.used - measured.whenOpened.used
    const keptForSmallSaves = addedSinceOpened <= PROFILE_SMALL_SPARE_ROOM_BYTES ? 0 : PROFILE_SMALL_SAVES_ONLY_BYTES
    const fitsInSpareRoom = () => openedBytes !== undefined
      && addedSinceOpened <= PROFILE_SPARE_ROOM_BYTES
      && openedBytes(new Set(JSON.parse(missing) as string[]))
        <= PROFILE_ROOM_BYTES.opens - PROFILE_OPENING_MARGIN_BYTES - keptForSmallSaves
    if (added > 0 && room.used > limit && !fitsInSpareRoom()) {
      throw new ProfileTooLarge({ message: 'SQLite Profile would become too large to open again' })
    }
  }
  measured.byRevision.set(revision, room)
}
