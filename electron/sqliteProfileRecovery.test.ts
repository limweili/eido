import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandPlan'
import {
  PROFILE_CONTRACT_VERSIONS,
  type ProfileCommandBatch,
  type ProfileSnapshot,
} from '../src/persistence/profileServiceContract'
import { SYNTHETIC_PNG_ASSET } from '../src/persistence/fixtures/profileFixtureCorpus'
import { createCompleteProfileFixture } from '../src/persistence/fixtures/profileLogicalProjectionFixture'
import { identifyReader } from './sqliteProfileRecovery'
import { inspectSqliteProfileRevisionDatabase } from './sqliteProfileRevisionStore'
import {
  acquireSqliteProfileOwner,
  type SqliteProfileOwnerCoordinator,
  type SqliteProfileOwnerCoordinatorOptions,
} from './sqliteProfileOwnerCoordinator'
import {
  createSqliteRuntimeOpener,
  openSqliteExclusiveRuntime,
  type SqliteDatabase,
  type SqliteRuntime,
} from './sqliteRuntime'

const disposableRoots: string[] = []
const coordinators: SqliteProfileOwnerCoordinator[] = []
let commit = 0
let event = 0
const openTestRuntime = createSqliteRuntimeOpener({
  openDatabase: (location) => new DatabaseSync(location) as unknown as SqliteDatabase,
})

afterEach(async () => {
  await Promise.allSettled(coordinators.splice(0).map((coordinator) => coordinator.close()))
  for (const root of disposableRoots.splice(0)) {
    const expectedPrefix = path.join(tmpdir(), 'eido-462-recovery-')
    if (!root.startsWith(expectedPrefix)) throw new Error('Refusing to remove an unexpected test directory')
    rmSync(root, { recursive: true, force: true })
  }
})

describe('owner-held SQLite Profile recovery', () => {
  it('creates a verified recovery generation on every clean close', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot(), {
      automaticRecoveryPoints: true,
    })
    await healthy.close()
    mutateDatabase(databasePath, 'UPDATE profile_meta SET profile_version = 0')

    const recovering = acquire(databasePath, 'owner-b', 'b')
    expect(await recovering.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: {
        mode: 'inspect',
        candidates: [{ revision: 7, verified: true }],
      },
    })
  })

  it('rejects malformed recovery identifiers without demoting a healthy owner', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const identity = fileIdentity(databasePath)

    expect(await healthy.recover({
      mode: 'restore',
      candidateId: '../not-owned',
      expectedRevision: 7,
    })).toMatchObject({ ok: false, code: 'invalid' })
    expect(await healthy.status()).toMatchObject({ ok: true, value: { revision: 7 } })
    expect(fileIdentity(databasePath)).toEqual(identity)
  })

  it('restores an older generation above the sidecar high-water without releasing authority', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const sidecarIdentity = fileIdentity(`${databasePath}.owner.sqlite`)
    const originalProfileIdentity = fileIdentity(databasePath)

    expect(await healthy.createRecoveryPoint()).toMatchObject({
      ok: true,
      value: { revision: 7, verified: true },
    })
    expect(await healthy.applyCommandBatch(updateBatch('eight', 7, 'Acknowledged revision eight')))
      .toMatchObject({ ok: true, value: { revision: 8 } })
    await healthy.close()

    const corruptor = new DatabaseSync(databasePath)
    corruptor.exec('UPDATE profile_meta SET profile_version = 0')
    corruptor.close()

    const recovering = acquire(databasePath, 'owner-b', 'b')
    expect(fileIdentity(`${databasePath}.owner.sqlite`)).toEqual(sidecarIdentity)
    expect(acquireSqliteProfileOwner(ownerOptions(databasePath, 'owner-c', 'c')))
      .toMatchObject({ ok: false, code: 'busy' })
    expect(await recovering.status()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })

    const inspection = await recovering.recover({ mode: 'inspect' })
    expect(inspection).toMatchObject({
      ok: true,
      value: {
        mode: 'inspect',
        candidates: [{ revision: 7, verified: true }],
        rejectedCandidateIds: [],
      },
    })
    if (!inspection.ok || inspection.value.mode !== 'inspect') {
      throw new Error('Expected one inspected recovery candidate')
    }
    const candidateId = inspection.value.selectedCandidateId
    if (!candidateId) throw new Error('Expected the verified candidate to be selected')

    expect(await recovering.recover({
      mode: 'restore',
      candidateId,
      expectedRevision: 8,
    })).toMatchObject({
      ok: true,
      value: {
        mode: 'restore',
        selectedCandidateId: candidateId,
        previousRevision: 8,
        revision: 9,
        quarantinedCurrentState: true,
      },
    })
    expect(fileIdentity(`${databasePath}.owner.sqlite`)).toEqual(sidecarIdentity)
    expect(fileIdentity(databasePath)).not.toEqual(originalProfileIdentity)
    expect(await recovering.snapshot()).toMatchObject({
      ok: true,
      value: {
        revision: 9,
        boards: { 'idea-main': { cards: [{ blocks: [{ text: 'Synthetic source note' }] }] } },
      },
    })
    await recovering.close()
    const reopened = acquire(databasePath, 'owner-d', 'd')
    expect(await reopened.applyAgentCommandBatch(recoveryAgentCreateRequest(9), 'cli')).toMatchObject({
      ok: true,
      value: { previousRevision: 9, revision: 10 },
    })
    expect(await reopened.recover({ mode: 'restore', candidateId, expectedRevision: 8 })).toMatchObject({
      ok: false,
      code: 'conflict',
      currentRevision: 10,
    })
  })

  it('drains an accepted recovery restore before an immediate close', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-close-after-restore', 'q', assetFreeSnapshot())
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a recovery point before restore')

    const restoring = healthy.recover({
      mode: 'restore',
      candidateId: point.value.id,
      expectedRevision: 7,
    })
    const closing = healthy.close()

    expect(await restoring).toMatchObject({
      ok: true,
      value: { previousRevision: 7, revision: 8 },
    })
    await closing
    const reopened = acquire(databasePath, 'owner-after-closed-restore', 'r')
    expect(await reopened.status()).toMatchObject({ ok: true, value: { revision: 8 } })
  })

  it('acquires a missing Profile in recovery-only mode under its existing sidecar', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a recovery point before removing the Profile')
    await healthy.close()
    unlinkSync(databasePath)

    const recovering = acquire(databasePath, 'owner-b', 'b')
    expect(await recovering.snapshot()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    expect(acquireSqliteProfileOwner(ownerOptions(databasePath, 'owner-c', 'c')))
      .toMatchObject({ ok: false, code: 'busy' })
    expect(await recovering.recover({
      mode: 'restore',
      candidateId: point.value.id,
      expectedRevision: 7,
    })).toMatchObject({
      ok: true,
      value: {
        previousRevision: 7,
        revision: 8,
        quarantinedCurrentState: false,
      },
    })
  })

  it('does not adopt a recovery head whose exact sidecar operation evidence mismatches', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a recovery point before testing operation closure')
    expect(await healthy.applyCommandBatch(updateBatch('eight', 7, 'Acknowledged revision eight')))
      .toMatchObject({ ok: true, value: { revision: 8 } })
    expect(await healthy.recover({
      mode: 'restore',
      candidateId: point.value.id,
      expectedRevision: 8,
    })).toMatchObject({ ok: true, value: { revision: 9 } })
    await healthy.close()

    mutateDatabase(
      `${databasePath}.owner.sqlite`,
      "UPDATE profile_recovery_operations SET candidate_id = 'different-candidate'",
    )
    const recovering = acquire(databasePath, 'owner-b', 'b')
    expect(await recovering.status()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    expect(acquireSqliteProfileOwner(ownerOptions(databasePath, 'owner-c', 'c')))
      .toMatchObject({ ok: false, code: 'busy' })
  })

  it('selects only complete strict candidates while ignoring unrelated blob leftovers', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    expect(await healthy.applyAssetCommandBatch(addAssetBatch(7))).toMatchObject({
      ok: true,
      value: { revision: 8 },
    })
    const created = await healthy.createRecoveryPoint()
    if (!created.ok) throw new Error('Expected an asset-backed recovery generation')
    const validId = created.value.id
    expect(await healthy.applyAssetCommandBatch(removeAssetBatch(8))).toMatchObject({
      ok: true,
      value: { revision: 9 },
    })
    expect(await healthy.blobCandidates()).toMatchObject({
      ok: true,
      value: { final: [{ referenced: true }] },
    })
    const generationsRoot = path.join(`${databasePath}.recovery`, 'generations')
    cloneAndResealCandidate(generationsRoot, validId, 'corrupt-database', (candidateDatabase) => {
      writeFileSync(candidateDatabase, Buffer.from('not a sqlite database'))
    })
    cloneAndResealCandidate(generationsRoot, validId, 'future-version', (candidateDatabase) => {
      mutateDatabase(candidateDatabase, 'UPDATE profile_meta SET profile_version = 99')
    })
    cloneAndResealCandidate(generationsRoot, validId, 'broken-receipt', (candidateDatabase) => {
      mutateDatabase(candidateDatabase, "UPDATE profile_revisions SET receipt_json = '{}' WHERE revision = 8")
    })
    cloneAndResealCandidate(generationsRoot, validId, 'extra-receipt-field', (candidateDatabase) => {
      mutateDatabase(
        candidateDatabase,
        "UPDATE profile_revisions SET receipt_json = json_set(receipt_json, '$.unexpected', 1) WHERE revision = 8",
      )
    })
    cloneAndResealCandidate(generationsRoot, validId, 'orphan-intent', (candidateDatabase) => {
      mutateDatabase(candidateDatabase, `
INSERT INTO profile_records (
  profile_id, record_id, kind, owner_id, parent_id, ordinal, record_version,
  created_revision, updated_revision, payload_json
)
SELECT profile_id, 'event-orphan', kind, owner_id, parent_id, ordinal + 1, record_version,
       created_revision, updated_revision,
       json_set(payload_json, '$.id', 'event-orphan', '$.seq', json_extract(payload_json, '$.seq') + 1)
FROM profile_records
WHERE kind = 'intent-event'
ORDER BY ordinal DESC
LIMIT 1
`)
    })

    const blobRoot = `${databasePath}.blobs`
    const extraDigest = 'f'.repeat(64)
    mkdirSync(path.join(blobRoot, 'sha256', 'ff'), { recursive: true })
    writeFileSync(path.join(blobRoot, 'sha256', 'ff', extraDigest), Buffer.from('unreferenced'))
    mkdirSync(path.join(blobRoot, 'staging'), { recursive: true })
    writeFileSync(path.join(blobRoot, 'staging', 'leftover.stage'), Buffer.from('staged'))

    await healthy.close()
    mutateDatabase(databasePath, 'UPDATE profile_meta SET schema_version = 0')
    const recovering = acquire(databasePath, 'owner-b', 'b')
    expect(await recovering.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: {
        selectedCandidateId: validId,
        candidates: [{ id: validId, revision: 8 }],
        rejectedCandidateIds: [
          'broken-receipt',
          'corrupt-database',
          'extra-receipt-field',
          'future-version',
          'orphan-intent',
        ],
      },
    })

    const finalPath = finalBlobPath(databasePath)
    writeFileSync(finalPath, Buffer.alloc(SYNTHETIC_PNG_ASSET.size, 0))
    expect(await recovering.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: { selectedCandidateId: validId, candidates: [{ id: validId, revision: 8 }] },
    })
  })

  it('does not offer a recovery copy whose manifest changed after the copy was finished', async () => {
    const databasePath = disposableDatabasePath()
    const owner = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const created = await owner.createRecoveryPoint()
    if (!created.ok) throw new Error('Expected a recovery copy')
    const { id } = created.value
    expect(await owner.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: { candidates: [{ id }], rejectedCandidateIds: [] },
    })

    const manifestPath = path.join(`${databasePath}.recovery`, 'generations', id, 'manifest.json')
    writeFileSync(manifestPath, `${readFileSync(manifestPath, 'utf8')}\n`)
    expect(await owner.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: { candidates: [], rejectedCandidateIds: [id] },
    })
  })

  it('rejects a candidate ahead of trusted high-water before canonical quarantine', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    expect(await healthy.applyCommandBatch(updateBatch('eight', 7, 'Acknowledged revision eight')))
      .toMatchObject({ ok: true, value: { revision: 8 } })
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a revision-eight recovery point')
    await healthy.close()

    mutateDatabase(
      `${databasePath}.owner.sqlite`,
      'UPDATE profile_recovery_state SET revision_high_water = 7 WHERE identity = 1',
    )
    mutateDatabase(databasePath, 'UPDATE profile_meta SET profile_version = 0')
    const canonicalIdentity = fileIdentity(databasePath)
    const recovering = acquire(databasePath, 'owner-b', 'b')

    expect(await recovering.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: {
        candidates: [],
        rejectedCandidateIds: [point.value.id],
      },
    })
    expect(await recovering.recover({
      mode: 'restore',
      candidateId: point.value.id,
      expectedRevision: 7,
    })).toMatchObject({
      ok: false,
      code: 'not-found',
      currentRevision: 7,
    })
    expect(fileIdentity(databasePath)).toEqual(canonicalIdentity)
  })

  it('keeps only the newest three copies made on the same day', async () => {
    const databasePath = disposableDatabasePath()
    const coordinator = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const created: string[] = []
    const first = await coordinator.createRecoveryPoint()
    if (!first.ok) throw new Error('Expected the first recovery point')
    created.push(first.value.id)
    for (const revision of [8, 9, 10]) {
      expect(await coordinator.applyCommandBatch(updateBatch(
        `revision-${revision}`,
        revision - 1,
        `Revision ${revision}`,
      ))).toMatchObject({ ok: true, value: { revision } })
      const point = await coordinator.createRecoveryPoint()
      if (!point.ok) throw new Error(`Expected recovery point ${revision}`)
      created.push(point.value.id)
    }

    const inspection = await coordinator.recover({ mode: 'inspect' })
    expect(inspection).toMatchObject({
      ok: true,
      value: { candidates: [{ revision: 10 }, { revision: 9 }, { revision: 8 }] },
    })
    expect(existsSync(path.join(`${databasePath}.recovery`, 'generations', created[0]!))).toBe(false)
  })

  it('also keeps the newest copy of each of the last seven days', async () => {
    const { coordinator, save } = datedCopies()
    const kept: string[] = []
    for (let day = 1; day <= 10; day += 1) {
      await save(`2026-03-${String(day).padStart(2, '0')}T12:00:00.000Z`)
      const newestOfDay = await save(`2026-03-${String(day).padStart(2, '0')}T12:01:00.000Z`)
      if (day >= 4 && day < 10) kept.unshift(newestOfDay)
    }
    const today = [
      await save('2026-03-10T12:02:00.000Z'),
      await save('2026-03-10T12:03:00.000Z'),
      await save('2026-03-10T12:04:00.000Z'),
    ]

    expect(await copyIds(coordinator)).toEqual([...today.reverse(), ...kept])
  }, 30_000)

  it('keeps the newest three copies however old they are', async () => {
    const { coordinator, save } = datedCopies()
    const old = [
      await save('2026-01-05T12:00:00.000Z'),
      await save('2026-01-05T12:01:00.000Z'),
      await save('2026-01-05T12:02:00.000Z'),
    ]
    const today = await save('2026-03-10T12:00:00.000Z')

    expect(await copyIds(coordinator)).toEqual([today, old[2], old[1]])
  })

  it('never lets a damaged copy push out an intact one from the same day', async () => {
    const { coordinator, databasePath, save } = datedCopies()
    const intact = await save('2026-03-08T12:00:00.000Z')
    const damaged = await save('2026-03-08T12:01:00.000Z')
    writeFileSync(
      path.join(`${databasePath}.recovery`, 'generations', damaged, 'profile.sqlite'),
      'damaged',
    )
    const today = [
      await save('2026-03-10T12:00:00.000Z'),
      await save('2026-03-10T12:01:00.000Z'),
      await save('2026-03-10T12:02:00.000Z'),
      await save('2026-03-10T12:03:00.000Z'),
    ]

    expect(await copyIds(coordinator)).toEqual([...today.slice(1).reverse(), intact])
  })

  it('replaces the previous idle copy only when both are from the same day', async () => {
    const { coordinator, save } = datedCopies()
    const yesterday = await save('2026-03-09T12:00:00.000Z')
    const morning = await save('2026-03-10T12:00:00.000Z', { replaceCandidateId: yesterday })
    const later = await save('2026-03-10T12:05:00.000Z', { replaceCandidateId: morning })

    expect(await copyIds(coordinator)).toEqual([later, yesterday])
  })

  it('saves the current Boards before restoring an older copy, so the restore can be undone', async () => {
    const { coordinator, save } = datedCopies()
    const oldest = await save('2026-03-10T12:00:00.000Z')
    await save('2026-03-10T12:01:00.000Z')
    await save('2026-03-10T12:02:00.000Z')
    const edited = await save('2026-03-10T12:03:00.000Z', undefined, false)

    expect(await coordinator.recover({
      mode: 'restore', candidateId: oldest, expectedRevision: edited,
    })).toMatchObject({ ok: true, value: { selectedCandidateId: oldest, revision: edited + 1 } })
    expect(await noteText(coordinator)).toBe('Saved 2026-03-10T12:00:00.000Z')

    const inspected = await coordinator.recover({ mode: 'inspect' })
    if (!inspected.ok || inspected.value.mode !== 'inspect') throw new Error('Expected copies')
    const beforeRestore = inspected.value.candidates.find((copy) => copy.revision === edited)
    if (!beforeRestore) throw new Error('Expected a copy of the Boards from before the restore')
    expect(await coordinator.recover({
      mode: 'restore', candidateId: beforeRestore.id, expectedRevision: edited + 1,
    })).toMatchObject({ ok: true })
    expect(await noteText(coordinator)).toBe('Saved 2026-03-10T12:03:00.000Z')
  })

  it('keeps the copy made before a restore for seven days, whatever else is copied', async () => {
    const { coordinator, save } = datedCopies()
    const first = await save('2026-03-10T12:00:00.000Z')
    const second = await save('2026-03-10T12:10:00.000Z')
    const realWork = await save('2026-03-10T12:20:00.000Z', undefined, false)
    const restore = async (candidateId: string) => {
      const restored = await coordinator.recover({
        mode: 'restore', candidateId, expectedRevision: coordinator.recoveryHighWaterRevision(),
      })
      if (!restored.ok) throw new Error('Expected the restore to work')
    }
    await restore(first)
    await restore(second)
    const safety = await copyWithRevision(coordinator, realWork)
    expect(safety).toBeDefined()

    const later = async (at: string) => save(at, undefined, true, coordinator.recoveryHighWaterRevision())
    for (const minute of ['30', '40', '50', '55']) await later(`2026-03-10T12:${minute}:00.000Z`)
    expect(await copyIds(coordinator)).toContain(safety)
    for (const day of ['11', '12', '13', '14', '15', '16']) await later(`2026-03-${day}T12:00:00.000Z`)
    expect(await copyIds(coordinator)).toContain(safety)
    await later('2026-03-17T12:00:00.000Z')
    expect(await copyIds(coordinator)).not.toContain(safety)
  }, 30_000)

  it('also keeps a copy that already held the current Boards when the first of many restores began', async () => {
    const { coordinator, save, setClock } = datedCopies()
    const first = await save('2026-03-10T12:00:00.000Z')
    await save('2026-03-10T12:05:00.000Z')
    const current = await save('2026-03-10T12:10:00.000Z')
    for (const [index, candidateId] of [first, first, first, first, current].entries()) {
      setClock(`2026-03-10T12:1${index + 1}:00.000Z`)
      expect(await coordinator.recover({
        mode: 'restore', candidateId, expectedRevision: coordinator.recoveryHighWaterRevision(),
      })).toMatchObject({ ok: true })
    }
    const madeBeforeRestores = (await copyIds(coordinator)).slice(0, 4)
    for (const minute of ['30', '40', '45', '50', '55']) {
      await save(`2026-03-10T12:${minute}:00.000Z`, undefined, true, coordinator.recoveryHighWaterRevision())
    }
    expect((await copyIds(coordinator)).slice(3)).toEqual([...madeBeforeRestores, current])
  })

  it('never removes the copy it has just made, even when the clock moved back', async () => {
    const { coordinator, save } = datedCopies()
    for (const minute of ['00', '10', '20']) await save(`2026-03-10T12:${minute}:00.000Z`)
    const newest = await save('2026-03-10T11:30:00.000Z')
    expect(await copyIds(coordinator)).toContain(newest)
  })

  it('leaves copies of another Profile alone', async () => {
    const { databasePath, save } = datedCopies()
    const generations = path.join(`${databasePath}.recovery`, 'generations')
    const other = await save('2026-01-01T12:00:00.000Z')
    const manifestPath = path.join(generations, other, 'manifest.json')
    writeFileSync(manifestPath, readFileSync(manifestPath, 'utf8')
      .replace('"profileId":"profile-synthetic"', '"profileId":"profile-before-start-fresh"'))
    for (const minute of ['00', '10', '20', '30']) await save(`2026-03-10T12:${minute}:00.000Z`)
    expect(readFileSync(manifestPath, 'utf8')).toContain('profile-before-start-fresh')
  })

  it.each(['cannot be written', 'cannot be read back'])(
    'changes nothing when the copy made before a restore %s',
    async (problem) => {
      const { coordinator, databasePath, save, breakNextCopy } = datedCopies()
      const copy = await save('2026-03-10T12:00:00.000Z')
      const edited = await save('2026-03-10T12:01:00.000Z', undefined, false)
      const identity = fileIdentity(databasePath)
      breakNextCopy(problem === 'cannot be written' ? 'throw' : 'damage')

      expect(await coordinator.recover({
        mode: 'restore', candidateId: copy, expectedRevision: edited,
      })).toMatchObject({ ok: false })
      expect(fileIdentity(databasePath)).toEqual(identity)
      expect(await noteText(coordinator)).toBe('Saved 2026-03-10T12:01:00.000Z')
      expect(await coordinator.applyCommandBatch(updateBatch('after', edited, 'Still saving')))
        .toMatchObject({ ok: true })
    },
  )

  it('keeps the previous idle copy when its replacement cannot be read back', async () => {
    const { coordinator, save, breakNextCopy } = datedCopies()
    const intact = await save('2026-03-10T12:00:00.000Z')
    breakNextCopy('damage')
    await save('2026-03-10T12:05:00.000Z', { replaceCandidateId: intact })

    expect(await copyIds(coordinator)).toEqual([intact])
  })

  it('keeps incomplete generation publication ineligible', async () => {
    const databasePath = disposableDatabasePath()
    let cut = true
    const coordinator = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot(), {
      recoveryTestHooks: {
        afterGenerationFilesFlushed: () => {
          if (!cut) return
          cut = false
          throw new Error('synthetic incomplete generation publication')
        },
      },
    })
    expect(await coordinator.createRecoveryPoint()).toMatchObject({ ok: false, code: 'internal' })
    expect(await coordinator.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: { candidates: [], rejectedCandidateIds: [expect.any(String)] },
    })
  })

  it('keeps a pre-quarantine reservation recovery-only across owner restart', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a recovery point before reservation')
    expect(await healthy.applyCommandBatch(updateBatch('eight', 7, 'Acknowledged revision eight')))
      .toMatchObject({ ok: true, value: { revision: 8 } })
    let cut = true
    const request = {
      mode: 'restore' as const,
      candidateId: point.value.id,
      expectedRevision: 8,
    }

    await healthy.close()
    const reserving = acquire(databasePath, 'owner-b', 'b', undefined, {
      recoveryTestHooks: {
        beforeRestoreRollback: () => { throw new Error('synthetic crash') },
        afterReservationBeforeQuarantine: () => {
          if (!cut) return
          cut = false
          throw new Error('synthetic post-reservation cut')
        },
      },
    })
    expect(await reserving.recover(request)).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
      currentRevision: 9,
    })
    await reserving.close()

    const restarted = acquire(databasePath, 'owner-c', 'c')
    expect(await restarted.status()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    expect(await restarted.applyCommandBatch(updateBatch('reserved-nine', 8, 'Must not reuse nine')))
      .toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })
    expect(await restarted.recover(request)).toMatchObject({
      ok: true,
      value: { previousRevision: 8, revision: 9 },
    })
  })

  it('reverifies candidate bytes after quarantine before publishing them', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a recovery point before the verification-window fault')
    expect(await healthy.applyCommandBatch(updateBatch('eight', 7, 'Acknowledged revision eight')))
      .toMatchObject({ ok: true, value: { revision: 8 } })
    await healthy.close()

    let changed = false
    const candidateDatabase = path.join(
      `${databasePath}.recovery`,
      'generations',
      point.value.id,
      'profile.sqlite',
    )
    const recovering = acquire(databasePath, 'owner-b', 'b', undefined, {
      recoveryTestHooks: {
        afterQuarantineBeforePromotion: () => {
          if (changed) return
          changed = true
          mutateDatabase(
            candidateDatabase,
            "UPDATE profile_meta SET updated_at = '2099-01-01T00:00:00.000Z'",
          )
        },
      },
    })

    expect(await recovering.recover({
      mode: 'restore',
      candidateId: point.value.id,
      expectedRevision: 8,
    })).toMatchObject({
      ok: false,
      code: 'internal',
      currentRevision: 8,
    })
    expect(await recovering.status()).toMatchObject({ ok: true, value: { revision: 8 } })
    expect(await recovering.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: {
        candidates: [{ revision: 8, verified: true }],
        rejectedCandidateIds: [point.value.id],
      },
    })
  })

  it('resets only operation-owned stage sidecars before an exact retry copy', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a recovery point before planting stale stage state')
    expect(await healthy.applyCommandBatch(updateBatch('eight', 7, 'Acknowledged revision eight')))
      .toMatchObject({ ok: true, value: { revision: 8 } })
    await healthy.close()

    const operationId = 'stale-stage-retry'
    const stagePath = `${databasePath}.restore-${operationId}.stage`
    const unrelatedPath = `${stagePath}.unrelated`
    let planted = false
    const recovering = acquire(databasePath, 'owner-b', 'b', undefined, {
      createRecoveryOperationId: () => operationId,
      openProfileRuntime: (location) => {
        if (
          path.resolve(location) === path.resolve(stagePath)
          && (existsSync(`${stagePath}-wal`) || existsSync(`${stagePath}-shm`))
        ) throw new Error('stale operation-owned SQLite stage sidecar survived recopy')
        return openTestRuntime(location)
      },
      recoveryTestHooks: {
        afterQuarantineBeforePromotion: () => {
          if (planted) return
          planted = true
          writeFileSync(stagePath, Buffer.from('stale stage main'))
          writeFileSync(`${stagePath}-wal`, Buffer.from('stale stage wal'))
          writeFileSync(`${stagePath}-shm`, Buffer.from('stale stage shm'))
          writeFileSync(unrelatedPath, Buffer.from('must survive'))
        },
      },
    })

    expect(await recovering.recover({
      mode: 'restore',
      candidateId: point.value.id,
      expectedRevision: 8,
    })).toMatchObject({
      ok: true,
      value: { previousRevision: 8, revision: 9 },
    })
    expect(readFileSync(unrelatedPath, 'utf8')).toBe('must survive')
  })

  it.each([
    'afterQuarantineBeforePromotion',
    'afterPromotionBeforeReopen',
  ] as const)('retries the same reserved restore safely after %s', async (faultHook) => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a recovery point before the fault cut')
    expect(await healthy.applyCommandBatch(updateBatch('eight', 7, 'Acknowledged revision eight')))
      .toMatchObject({ ok: true, value: { revision: 8 } })
    await healthy.close()
    mutateDatabase(databasePath, 'UPDATE profile_meta SET record_version = 0')

    let cut = true
    const recovering = acquire(databasePath, 'owner-b', 'b', undefined, {
      recoveryTestHooks: {
        beforeRestoreRollback: () => { throw new Error('synthetic crash') },
        [faultHook]: () => {
          if (!cut) return
          cut = false
          throw new Error(`synthetic ${faultHook}`)
        },
      },
    })
    const request = {
      mode: 'restore' as const,
      candidateId: point.value.id,
      expectedRevision: 8,
    }
    expect(await recovering.recover(request)).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
      currentRevision: 9,
    })
    expect(acquireSqliteProfileOwner(ownerOptions(databasePath, 'owner-c', 'c')))
      .toMatchObject({ ok: false, code: 'busy' })
    let retryOwner = recovering
    if (faultHook === 'afterQuarantineBeforePromotion') {
      await recovering.close()
      retryOwner = acquire(databasePath, 'owner-restarted', 'd')
      expect(await retryOwner.status()).toMatchObject({
        ok: false,
        code: 'corrupt-or-recovery-required',
      })
      expect(await retryOwner.applyCommandBatch(updateBatch('reserved-nine', 8, 'Must not reuse nine')))
        .toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })
    }
    expect(await retryOwner.recover(request)).toMatchObject({
      ok: true,
      value: { previousRevision: 8, revision: 9 },
    })
    expect(await retryOwner.applyCommandBatch(updateBatch('ten', 9, 'Revision ten')))
      .toMatchObject({ ok: true, value: { revision: 10 } })
  })
})

describe('a recovery copy this app has already read', () => {
  it('reads a new copy once and does not open the older copies again', async () => {
    const { save, coordinator, openedCopies } = countedCopies()
    const ids: string[] = []
    for (const minute of ['00', '01', '02', '03', '04']) {
      const id = await save(`2026-03-10T12:${minute}:00.000Z`)
      expect(openedCopies.splice(0)).toEqual([id])
      ids.push(id)
    }

    expect(await coordinator.createRecoveryPoint()).toMatchObject({ ok: true, value: { id: ids.at(-1) } })
    expect(openedCopies.splice(0)).toEqual([])
    expect(await copyIds(coordinator)).toEqual(ids.slice(2).reverse())
  })

  it('opens every copy again when it is restored or listed', async () => {
    const { save, coordinator, openedCopies } = countedCopies()
    const oldest = await save('2026-03-10T12:00:00.000Z')
    const newest = await save('2026-03-10T12:01:00.000Z')
    openedCopies.splice(0)

    expect((await copyIds(coordinator)).sort()).toEqual([oldest, newest].sort())
    expect(openedCopies.splice(0).sort()).toEqual([oldest, newest].sort())
    expect(await coordinator.recover({
      mode: 'restore', candidateId: oldest, expectedRevision: coordinator.recoveryHighWaterRevision(),
    })).toMatchObject({ ok: true })
    expect(openedCopies.filter((id) => id === oldest)).toHaveLength(3)
  })

  it('opens the copy of the current Boards again before a restore replaces them', async () => {
    const { save, coordinator, openedCopies } = countedCopies()
    const oldest = await save('2026-03-10T12:00:00.000Z')
    const current = await save('2026-03-10T12:01:00.000Z')
    openedCopies.splice(0)
    expect(await coordinator.createRecoveryPoint({ beforeRestore: true })).toMatchObject({ ok: true, value: { id: current } })
    expect(openedCopies.splice(0)).toEqual([current])

    await save('2026-03-10T12:02:00.000Z', undefined, false)
    const known = await copyIds(coordinator)
    openedCopies.splice(0)
    expect(await coordinator.recover({
      mode: 'restore', candidateId: oldest, expectedRevision: coordinator.recoveryHighWaterRevision(),
    })).toMatchObject({ ok: true })
    const [created, ...others] = openedCopies.filter((id) => !known.includes(id))
    expect(others).toEqual([created])
  })

  it('finds the same content in a new copy with pictures as the shorter reading that it replaces', async () => {
    const databasePath = disposableDatabasePath()
    const coordinator = acquire(databasePath, 'owner-a', 'a', createCompleteProfileFixture().snapshot)
    const point = await coordinator.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a copy')
    const copy = path.join(`${databasePath}.recovery`, 'generations', point.value.id)
    const manifest = JSON.parse(readFileSync(path.join(copy, 'manifest.json'), 'utf8'))
    const shorter = inspectSqliteProfileRevisionDatabase({
      databasePath: path.join(copy, 'profile.sqlite'),
      metadataOnly: true,
      setAsideUnreadable: true,
      legacyReadOnlyRecovery: true,
      openRuntime: openTestRuntime,
    })

    expect(manifest.blobs.length).toBeGreaterThan(0)
    expect(shorter.setAside).toBeUndefined()
    expect({
      profileId: shorter.profileId, sourceRevision: shorter.revision, versions: shorter.versions, blobs: shorter.blobRoots,
    }).toEqual({
      profileId: manifest.profileId, sourceRevision: manifest.sourceRevision, versions: manifest.versions, blobs: manifest.blobs,
    })
  })

  it('completes nothing and removes nothing when the new copy does not rebuild to the same Boards', async () => {
    let addDetail = false
    const { save, coordinator, generations } = countedCopies({
      openCopy: (_location, runtime) => (addDetail ? withUnknownBoardDetail(runtime) : runtime),
    })
    const good: string[] = []
    for (const minute of ['00', '01', '02']) good.push(await save(`2026-03-10T12:${minute}:00.000Z`))
    await save('2026-03-10T12:03:00.000Z', undefined, false)
    addDetail = true

    expect(await coordinator.createRecoveryPoint()).toMatchObject({ ok: false, code: 'internal' })
    const [unfinished, ...others] = readdirSync(generations).filter((id) => !good.includes(id))
    expect(others).toEqual([])
    expect(existsSync(path.join(generations, unfinished!, 'complete.json'))).toBe(false)
    expect(good.every((id) => existsSync(path.join(generations, id)))).toBe(true)
  })

  it.each([
    ['is not intact', () => undefined, false],
    ['has a broken history', breakHistory, true],
  ] as const)('completes nothing and removes nothing when the new copy %s', async (_problem, damage, intact) => {
    let breakNew = false
    const { save, coordinator, databasePath, generations } = countedCopies({
      openCopy: (location, runtime) => {
        if (!breakNew || existsSync(path.join(path.dirname(location), 'complete.json'))) return runtime
        damage(location)
        return { ...runtime, integrityCheck: () => ({ ok: intact, messages: [] }) }
      },
    })
    const good: string[] = []
    for (const minute of ['00', '01', '02']) good.unshift(await save(`2026-03-10T12:${minute}:00.000Z`))
    await save('2026-03-10T12:03:00.000Z', undefined, false)
    breakNew = true

    expect(await coordinator.createRecoveryPoint()).toMatchObject({ ok: false, code: 'internal' })
    const unfinished = readdirSync(generations).filter((id) => !good.includes(id))
    expect(unfinished).toHaveLength(1)
    expect(existsSync(path.join(generations, unfinished[0]!, 'complete.json'))).toBe(false)
    expect(await copyIds(coordinator)).toEqual(good)
    expect(existsSync(databasePath)).toBe(true)
  })

  it.each<[string, (copy: string) => void]>([
    ['cut short', (copy) => truncateSync(path.join(copy, 'profile.sqlite'), 4096)],
    ['changed by one bit', (copy) => flipBit(path.join(copy, 'profile.sqlite'))],
    ['missing its data', (copy) => unlinkSync(path.join(copy, 'profile.sqlite'))],
    ['missing its manifest', (copy) => unlinkSync(path.join(copy, 'manifest.json'))],
    ['given a changed manifest', (copy) => rewriteManifest(copy, { createdAt: '2026-03-10T12:02:30.000Z' }, false)],
    ['missing its completion file', (copy) => unlinkSync(path.join(copy, 'complete.json'))],
    ['given a wrong completion file', (copy) => writeFileSync(path.join(copy, 'complete.json'), '{}')],
    ['shared with another file', (copy) => linkSync(path.join(copy, 'profile.sqlite'), `${copy}-other-name`)],
    ['named for another Profile', (copy) => rewriteManifest(copy, { profileId: 'profile-other' })],
    ['ahead of the newest revision', (copy) => rewriteManifest(copy, { sourceRevision: 900 })],
    ['listing pictures it does not hold', (copy) => (
      rewriteManifest(copy, { blobs: [{ sha256: 'f'.repeat(64), size: 12 }] })
    )],
    ['from a newer version', (copy) => (
      rewriteManifest(copy, { versions: { ...PROFILE_CONTRACT_VERSIONS, record: 99 } })
    )],
    ['holding a history this version refuses', (copy) => {
      breakHistory(path.join(copy, 'profile.sqlite'))
      sealCopy(copy)
    }],
  ])('is never used or counted once it is %s', async (_damage, damage) => {
    const { save, coordinator, generations } = countedCopies()
    const good = [await save('2026-03-10T12:00:00.000Z'), await save('2026-03-10T12:01:00.000Z')]
    const damaged = await save('2026-03-10T12:02:00.000Z')
    damage(path.join(generations, damaged))

    const point = await coordinator.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a new copy')
    expect(point.value.id).not.toBe(damaged)
    expect(await copyIds(coordinator)).toEqual([point.value.id, ...good.reverse()])
    expect(existsSync(path.join(generations, damaged))).toBe(true)
  })

  it('still counts a copy whose unreadable records can be set aside, and reads it once', async () => {
    const { save, generations, openedCopies } = countedCopies()
    const oldest = await save('2026-03-10T12:00:00.000Z')
    const unreadable = await save('2026-03-10T12:01:00.000Z')
    const copy = path.join(generations, unreadable)
    editCopy(path.join(copy, 'profile.sqlite'), `
UPDATE profile_records SET payload_json = json_set(payload_json, '$.kind', 'from-a-newer-version')
WHERE record_id = 'card-note'`)
    sealCopy(copy)
    const third = await save('2026-03-10T12:02:00.000Z')
    openedCopies.splice(0)

    const newest = await save('2026-03-10T12:03:00.000Z')
    expect(openedCopies.splice(0)).toEqual([newest])
    expect(readdirSync(generations).sort()).toEqual([newest, third, unreadable].sort())
    expect(existsSync(path.join(generations, oldest))).toBe(false)
  })

  it('is read again by a different version of the app, which decides for itself', async () => {
    const first = countedCopies({ readerId: () => 'version-one' })
    const good = [await first.save('2026-03-10T12:00:00.000Z'), await first.save('2026-03-10T12:01:00.000Z')]
    const refused = await first.save('2026-03-10T12:02:00.000Z')
    await first.coordinator.close()

    const second = countedCopies({
      readerId: () => 'version-two',
      databasePath: first.databasePath,
      openCopy: (location, runtime) => {
        if (location.includes(refused)) throw new Error('synthetic copy this version cannot read')
        return runtime
      },
    })
    const newest = await second.save('2026-03-10T12:03:00.000Z', undefined, true, 10)
    expect(second.openedCopies.splice(0)).toEqual([newest, refused, good[1], good[0]])
    expect(readdirSync(second.generations).sort()).toEqual([...good, refused, newest].sort())

    await second.save('2026-03-10T12:04:00.000Z')
    expect(second.openedCopies.splice(0).slice(1)).toEqual([refused])
  })

  it('is recorded under the exact code and SQLite version that read it', async () => {
    const { save, coordinator, databasePath } = datedCopies()
    await save('2026-03-10T12:00:00.000Z')
    await coordinator.close()
    const owner = new DatabaseSync(`${databasePath}.owner.sqlite`)
    const recorded = owner.prepare('SELECT reader_id FROM profile_recovery_read_copies').all()
    owner.close()

    expect(recorded.map((row) => row.reader_id)).toEqual([
      createHash('sha256')
        .update(readFileSync(path.join(import.meta.dirname, 'sqliteProfileRecovery.ts')))
        .update(process.versions.sqlite!)
        .digest('hex'),
    ])
  })

  it('is tied to the bytes of the code that read it, and to nothing when they cannot be read', () => {
    const folder = path.dirname(disposableDatabasePath())
    const [first, second] = ['first.cjs', 'second.cjs'].map((name) => path.join(folder, name))
    writeFileSync(first!, 'reads copies')
    writeFileSync(second!, 'reads copies differently')

    const firstId = identifyReader(() => first!)
    expect(firstId).toMatch(/^[0-9a-f]{64}$/)
    expect(identifyReader(() => first!)).toBe(firstId)
    expect(identifyReader(() => second!)).not.toBe(firstId)
    expect(identifyReader(() => path.join(folder, 'missing.cjs'))).toBeUndefined()
    expect(identifyReader(() => { throw new ReferenceError('__filename is not defined') })).toBeUndefined()
  })

  it('is recorded for the version that was running when the Profile opened', async () => {
    let installed = 'version-one'
    const first = countedCopies({ readerId: () => installed })
    installed = 'version-two'
    const copy = await first.save('2026-03-10T12:00:00.000Z')
    await first.coordinator.close()

    const second = countedCopies({ readerId: () => installed, databasePath: first.databasePath })
    expect(await second.coordinator.createRecoveryPoint()).toMatchObject({ ok: true, value: { id: copy } })
    expect(second.openedCopies).toEqual([copy])
  })

  it('is not trusted when its data changed after it was read and before it was sealed', async () => {
    let changeNew = false
    const { save, coordinator } = countedCopies({
      openCopy: (location, runtime) => ({
        ...runtime,
        close: () => {
          runtime.close()
          if (!changeNew) return
          changeNew = false
          breakHistory(location)
        },
      }),
    })
    const good: string[] = []
    for (const minute of ['00', '01', '02']) good.unshift(await save(`2026-03-10T12:${minute}:00.000Z`))
    changeNew = true
    const changed = await save('2026-03-10T12:03:00.000Z')

    expect(await copyIds(coordinator)).toEqual(good)
    const point = await coordinator.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a new copy')
    expect(point.value.id).not.toBe(changed)
    expect(await copyIds(coordinator)).toEqual([point.value.id, ...good.slice(0, 2)])
  })

  it.each(['-wal', '-shm', '-journal'])('is read again when a %s file lies beside it', async (suffix) => {
    const { save, coordinator, generations, openedCopies } = countedCopies()
    const id = await save('2026-03-10T12:00:00.000Z')
    writeFileSync(path.join(generations, id, `profile.sqlite${suffix}`), '')
    openedCopies.splice(0)

    expect(await coordinator.createRecoveryPoint()).toMatchObject({ ok: true, value: { id } })
    expect(openedCopies).toEqual([id])
  })

  it('is read again, with the same copies kept, when the earlier reading was not recorded', async () => {
    const { save, coordinator, openedCopies } = countedCopies({
      readerId: () => undefined,
    })
    const ids: string[] = []
    for (const minute of ['00', '01', '02', '03']) ids.unshift(await save(`2026-03-10T12:${minute}:00.000Z`))
    expect(openedCopies.slice(-4)).toEqual([ids[0], ids[0], ids[1], ids[2]])
    expect(await copyIds(coordinator)).toEqual(ids.slice(0, 3))
  })

  it.each<[string, (ownerPath: string) => void]>([
    ['has another shape', (ownerPath) => {
      const owner = new DatabaseSync(ownerPath)
      owner.exec('DROP TABLE profile_recovery_read_copies; CREATE TABLE profile_recovery_read_copies (other TEXT)')
      owner.close()
    }],
    ['is damaged on disk', damageReadRecord],
  ])('is read again, with the same copies kept, when the record of readings %s', async (_problem, damage) => {
    const first = countedCopies()
    const ids = [await first.save('2026-03-10T12:00:00.000Z')]
    await first.coordinator.close()
    damage(`${first.databasePath}.owner.sqlite`)

    const { save, coordinator, openedCopies } = countedCopies({ databasePath: first.databasePath })
    ids.unshift(await save('2026-03-10T12:01:00.000Z', undefined, true, 8))
    for (const minute of ['02', '03']) ids.unshift(await save(`2026-03-10T12:${minute}:00.000Z`))
    expect(openedCopies.slice(-5)).toEqual([ids[0], ids[0], ids[0], ids[1], ids[2]])
    expect(await copyIds(coordinator)).toEqual(ids.slice(0, 3))
  })

  it('leaves no record behind for copies that were removed', async () => {
    const { save, coordinator, databasePath, generations } = countedCopies()
    for (const minute of ['00', '01', '02', '03', '04', '05']) await save(`2026-03-10T12:${minute}:00.000Z`)
    await coordinator.close()
    const owner = new DatabaseSync(`${databasePath}.owner.sqlite`)
    const recorded = owner.prepare('SELECT candidate_id FROM profile_recovery_read_copies').all()
    owner.close()
    expect(recorded.length).toBeLessThanOrEqual(readdirSync(generations).length + 1)
  })
})

describe('owner-held SQLite Profile start-fresh escape hatch', () => {
  it('automatically rebuilds valid current Board state when revision evidence needs repair', async () => {
    const databasePath = disposableDatabasePath()
    const source = structuredClone(assetFreeSnapshot())
    source.boards['idea-main']!.cards[0]!.assets = [SYNTHETIC_PNG_ASSET]
    const healthy = acquire(databasePath, 'owner-a', 'a', source)
    expect(await healthy.applyCommandBatch(updateBatch(
      'eight',
      7,
      'The user must see this exact recovered Board text',
    ))).toMatchObject({ ok: true, value: { revision: 8 } })
    const beforeFailure = await healthy.snapshot()
    expect(beforeFailure).toMatchObject({
      ok: true,
      value: {
        activeIdeaId: 'idea-main',
        boards: {
          'idea-main': {
            cards: [{ blocks: [{ text: 'The user must see this exact recovered Board text' }] }],
          },
        },
      },
    })
    await healthy.close()

    mutateDatabase(
      databasePath,
      "UPDATE profile_revisions SET receipt_json = '{}' WHERE revision = 8",
    )
    const damagedBytes = readFileSync(databasePath)

    const repaired = acquire(databasePath, 'owner-b', 'b', freshSeedSnapshot())
    expect(await repaired.status()).toMatchObject({ ok: true, value: { revision: 9 } })
    const afterRepair = await repaired.snapshot()
    expect(afterRepair).toMatchObject({
      ok: true,
      value: {
        activeIdeaId: 'idea-main',
        revision: 9,
        boards: {
          'idea-main': {
            cards: [{ blocks: [{ text: 'The user must see this exact recovered Board text' }] }],
          },
        },
      },
    })
    if (!beforeFailure.ok || !afterRepair.ok) throw new Error('Expected Profile snapshots')
    expect(afterRepair.value.boards).toEqual(beforeFailure.value.boards)
    expect(afterRepair.value.ideas).toEqual(beforeFailure.value.ideas)
    expect(afterRepair.value.boards['idea-main']!.cards[0]!.assets)
      .toEqual([SYNTHETIC_PNG_ASSET])
    expect(startFreshPreservedLocations(databasePath).some((location) => (
      readFileSync(location).equals(damagedBytes)
    ))).toBe(true)
  })

  it('refuses automatic repair when Profile authority has multiple heads', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    await healthy.close()
    mutateDatabase(databasePath, `
PRAGMA foreign_keys = OFF;
INSERT INTO profile_meta (
  profile_id, format, profile_version, schema_version, record_version,
  asset_version, app_version, command_version, export_version, source,
  current_revision, active_idea_id, seed_profile_agent_event_manifest_json, updated_at
)
SELECT 'profile-ambiguous', format, profile_version, schema_version, record_version,
       asset_version, app_version, command_version, export_version, source,
       current_revision, active_idea_id, seed_profile_agent_event_manifest_json, updated_at
FROM profile_meta
WHERE profile_id = 'profile-synthetic';
`)

    const recovering = acquire(databasePath, 'owner-b', 'b', freshSeedSnapshot())
    expect(await recovering.status()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    expect(await recovering.snapshot()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
  })

  it.each([
    'afterStartFreshReservation',
    'afterStartFreshQuarantine',
    'afterStartFreshStageBeforePromotion',
    'afterStartFreshPromotionBeforeReopen',
  ] as const)('resumes automatic same-Board repair after %s', async (faultHook) => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    expect(await healthy.applyCommandBatch(updateBatch(
      'eight-auto-resume',
      7,
      'Automatic repair must resume with this Board',
    ))).toMatchObject({ ok: true, value: { revision: 8 } })
    await healthy.close()
    mutateDatabase(
      databasePath,
      "UPDATE profile_revisions SET receipt_json = '{}' WHERE revision = 8",
    )

    let cut = true
    const interrupted = acquire(databasePath, 'owner-b', 'b', freshSeedSnapshot(), {
      recoveryTestHooks: {
        [faultHook]: () => {
          if (!cut) return
          cut = false
          throw new Error(`synthetic ${faultHook}`)
        },
      },
    })
    expect(await interrupted.status()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    await interrupted.close()

    const resumed = acquire(databasePath, 'owner-c', 'c', freshSeedSnapshot())
    expect(await resumed.status()).toMatchObject({ ok: true, value: { revision: 9 } })
    expect(await resumed.snapshot()).toMatchObject({
      ok: true,
      value: {
        revision: 9,
        boards: {
          'idea-main': {
            cards: [{ blocks: [{ text: 'Automatic repair must resume with this Board' }] }],
          },
        },
      },
    })
  })

  it('automatically upgrades a shipped record-axis-1 Profile without changing its Board', async () => {
    const databasePath = disposableDatabasePath()
    const source = structuredClone(assetFreeSnapshot())
    source.boards['idea-main']!.cards[0]!.kind = 'mod'
    source.boards['idea-main']!.cards[0]!.assets = [SYNTHETIC_PNG_ASSET]
    const healthy = acquire(databasePath, 'owner-a', 'a', source)
    const beforeUpgrade = await healthy.snapshot()
    await healthy.close()
    downgradeRecordAxisToOne(databasePath)
    insertRetiredLegacyCardMod(databasePath)
    insertRetiredLegacyModInstance(databasePath)
    const legacyBytes = readFileSync(databasePath)

    const upgraded = acquire(databasePath, 'owner-b', 'b', freshSeedSnapshot())
    expect(await upgraded.status()).toMatchObject({ ok: true, value: { revision: 8 } })
    const afterUpgrade = await upgraded.snapshot()
    if (!beforeUpgrade.ok || !afterUpgrade.ok) throw new Error('Expected upgraded snapshots')
    expect(afterUpgrade.value.boards).toEqual(beforeUpgrade.value.boards)
    expect(afterUpgrade.value.ideas).toEqual(beforeUpgrade.value.ideas)
    expect(afterUpgrade.value.modInstances).toEqual([])
    expect(afterUpgrade.value.boards['idea-main']!.cards[0]!.assets)
      .toEqual([SYNTHETIC_PNG_ASSET])
    expect(startFreshPreservedLocations(databasePath).some((location) => (
      readFileSync(location).equals(legacyBytes)
    ))).toBe(true)
  })

  it('starts fresh beside the set-aside incompatible Profile bytes', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    await healthy.close()
    mutateDatabase(databasePath, 'UPDATE profile_meta SET record_version = 1')
    const oldBytes = readFileSync(databasePath)
    const sidecarIdentity = fileIdentity(`${databasePath}.owner.sqlite`)

    const recovering = acquire(databasePath, 'owner-b', 'b', freshSeedSnapshot())
    expect(await recovering.status()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })

    expect(await recovering.startFresh()).toMatchObject({
      ok: true,
      value: {
        mode: 'start-fresh',
        previousRevision: 7,
        profileId: 'profile-fresh',
        revision: 0,
        quarantinedCurrentState: true,
      },
    })

    expect(await recovering.status()).toMatchObject({ ok: true, value: { revision: 0 } })
    expect(await recovering.snapshot()).toMatchObject({
      ok: true,
      value: {
        profileId: 'profile-fresh',
        revision: 0,
        boards: { 'idea-main': { cards: [{ blocks: [{ text: 'Synthetic source note' }] }] } },
      },
    })
    expect(fileIdentity(`${databasePath}.owner.sqlite`)).toEqual(sidecarIdentity)

    const setAside = startFreshQuarantineDatabasePaths(databasePath)
    expect(setAside).toHaveLength(1)
    expect(readFileSync(setAside[0]!).equals(oldBytes)).toBe(true)

    expect(await recovering.applyCommandBatch(updateBatch('fresh-one', 0, 'First fresh edit')))
      .toMatchObject({ ok: true, value: { revision: 1 } })
    expect(recovering.recoveryHighWaterRevision()).toBe(1)

    await recovering.close()
    const reopened = acquire(databasePath, 'owner-c', 'c')
    expect(await reopened.status()).toMatchObject({ ok: true, value: { revision: 1 } })
    expect(readFileSync(setAside[0]!).equals(oldBytes)).toBe(true)
  })

  it('refuses start-fresh while the Profile is healthy', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const identity = fileIdentity(databasePath)

    expect(await healthy.startFresh()).toMatchObject({
      ok: false,
      code: 'conflict',
      currentRevision: 7,
    })
    expect(await healthy.status()).toMatchObject({ ok: true, value: { revision: 7 } })
    expect(fileIdentity(databasePath)).toEqual(identity)
  })

  it.each([
    'afterStartFreshReservation',
    'afterStartFreshQuarantine',
    'afterStartFreshStageBeforePromotion',
    'afterStartFreshPromotionBeforeReopen',
  ] as const)('never loses set-aside bytes nor admits a half-seeded Profile after %s', async (faultHook) => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    await healthy.close()
    mutateDatabase(databasePath, 'UPDATE profile_meta SET record_version = 1')
    const oldBytes = readFileSync(databasePath)

    let cut = true
    const faulted = acquire(databasePath, 'owner-b', 'b', freshSeedSnapshot(), {
      recoveryTestHooks: {
        [faultHook]: () => {
          if (!cut) return
          cut = false
          throw new Error(`synthetic ${faultHook}`)
        },
      },
    })
    expect(await faulted.startFresh()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    expect(await faulted.status()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    expect(startFreshPreservedLocations(databasePath).some((location) => (
      readFileSync(location).equals(oldBytes)
    ))).toBe(true)

    await faulted.close()
    const restarted = acquire(databasePath, 'owner-c', 'c', freshSeedSnapshot())
    expect(await restarted.status()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    expect(await restarted.applyCommandBatch(updateBatch('half-seeded', 0, 'Must not admit')))
      .toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })

    expect(await restarted.startFresh()).toMatchObject({
      ok: true,
      value: {
        mode: 'start-fresh',
        previousRevision: 7,
        revision: 0,
        quarantinedCurrentState: true,
      },
    })
    expect(await restarted.status()).toMatchObject({ ok: true, value: { revision: 0 } })
    const setAside = startFreshQuarantineDatabasePaths(databasePath)
    expect(setAside).toHaveLength(1)
    expect(readFileSync(setAside[0]!).equals(oldBytes)).toBe(true)
  })

  it('blocks restore behind a pending start-fresh and rejects stale candidates afterwards', async () => {
    const databasePath = disposableDatabasePath()
    const healthy = acquire(databasePath, 'owner-a', 'a', assetFreeSnapshot())
    const point = await healthy.createRecoveryPoint()
    if (!point.ok) throw new Error('Expected a recovery point before the start-fresh fault')
    await healthy.close()
    mutateDatabase(databasePath, 'UPDATE profile_meta SET record_version = 1')

    let cut = true
    const recovering = acquire(databasePath, 'owner-b', 'b', freshSeedSnapshot(), {
      recoveryTestHooks: {
        afterStartFreshQuarantine: () => {
          if (!cut) return
          cut = false
          throw new Error('synthetic start-fresh quarantine cut')
        },
      },
    })
    expect(await recovering.startFresh()).toMatchObject({
      ok: false,
      code: 'corrupt-or-recovery-required',
    })
    expect(await recovering.recover({
      mode: 'restore',
      candidateId: point.value.id,
      expectedRevision: 7,
    })).toMatchObject({ ok: false, code: 'conflict' })

    expect(await recovering.startFresh()).toMatchObject({
      ok: true,
      value: { mode: 'start-fresh', previousRevision: 7, revision: 0 },
    })
    expect(await recovering.recover({ mode: 'inspect' })).toMatchObject({
      ok: true,
      value: {
        candidates: [],
        rejectedCandidateIds: [point.value.id],
      },
    })
    expect(existsSync(path.join(`${databasePath}.recovery`, 'generations', point.value.id))).toBe(true)
  })
})

function countedCopies({ readerId = () => 'this-version', databasePath, openCopy = (_location, runtime) => runtime }: {
  readerId?: () => string | undefined
  databasePath?: string
  openCopy?: (location: string, runtime: SqliteRuntime) => SqliteRuntime
} = {}) {
  const openedCopies: string[] = []
  const copies = datedCopies(databasePath, {
    openProfileRuntime: (location) => {
      const copy = path.dirname(location)
      if (path.basename(path.dirname(copy)) !== 'generations') return openTestRuntime(location)
      openedCopies.push(path.basename(copy))
      const runtime = openTestRuntime(location)
      try {
        return openCopy(location, runtime)
      } catch (error) {
        runtime.close()
        throw error
      }
    },
  }, { identifyReader: readerId })
  return { ...copies, openedCopies, generations: path.join(`${copies.databasePath}.recovery`, 'generations') }
}

function withUnknownBoardDetail(runtime: SqliteRuntime): SqliteRuntime {
  return {
    ...runtime,
    transaction: (mode, operation) => runtime.transaction(mode, (connection) => (
      operation(withUnknownBoardDetail(connection))
    )),
    prepare: (sql) => {
      const statement = runtime.prepare(sql)
      return {
        get: (...parameters) => statement.get(...parameters),
        run: (...parameters) => statement.run(...parameters),
        all: (...parameters) => statement.all(...parameters).map((row) => (
          row.kind === 'board' && typeof row.payload_json === 'string'
            ? { ...row, payload_json: JSON.stringify({ ...JSON.parse(row.payload_json), unknownDetail: true }) }
            : row
        )),
      }
    },
  }
}

function editCopy(location: string, sql: string): void {
  const database = new DatabaseSync(location)
  expect(Number(database.prepare(sql).run().changes)).toBeGreaterThan(0)
  database.close()
}

function damageReadRecord(ownerPath: string): void {
  const owner = new DatabaseSync(ownerPath)
  owner.exec('PRAGMA journal_mode=DELETE')
  const page = Number(owner.prepare(`
SELECT rootpage FROM sqlite_schema WHERE name = 'profile_recovery_read_copies'
`).get()!.rootpage)
  const size = Number(owner.prepare('PRAGMA page_size').get()!.page_size)
  owner.close()
  const bytes = readFileSync(ownerPath)
  writeFileSync(ownerPath, bytes.fill(0xee, (page - 1) * size, page * size))
}

function breakHistory(location: string): void {
  editCopy(location, "UPDATE profile_revisions SET commit_id = 'changed' WHERE previous_revision IS NULL")
}

function flipBit(location: string): void {
  const bytes = readFileSync(location)
  bytes[bytes.length - 1]! ^= 1
  writeFileSync(location, bytes)
}

function sealCopy(copy: string): void {
  const bytes = readFileSync(path.join(copy, 'profile.sqlite'))
  rewriteManifest(copy, {
    database: { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length },
  })
}

function rewriteManifest(copy: string, change: Record<string, unknown>, complete = true): void {
  const manifestPath = path.join(copy, 'manifest.json')
  const completePath = path.join(copy, 'complete.json')
  const manifest = { ...JSON.parse(readFileSync(manifestPath, 'utf8')), ...change }
  const bytes = JSON.stringify(manifest)
  writeFileSync(manifestPath, bytes)
  if (!complete) return
  writeFileSync(completePath, JSON.stringify({
    ...JSON.parse(readFileSync(completePath, 'utf8')),
    manifestSha256: createHash('sha256').update(bytes).digest('hex'),
    databaseSha256: manifest.database.sha256,
  }))
}

function datedCopies(
  existingPath?: string,
  extra: Partial<SqliteProfileOwnerCoordinatorOptions> = {},
  hooks: SqliteProfileOwnerCoordinatorOptions['recoveryTestHooks'] = {},
) {
  const databasePath = existingPath ?? disposableDatabasePath()
  let now = '2026-01-01T12:00:00.000Z'
  let revision = 7
  let nextCopy: 'throw' | 'damage' | undefined
  const coordinator = acquire(databasePath, 'owner-a', 'a', existingPath ? undefined : assetFreeSnapshot(), {
    now: () => now,
    ...extra,
    recoveryTestHooks: {
      ...hooks,
      afterGenerationFilesFlushed: () => {
        const problem = nextCopy
        nextCopy = undefined
        if (problem === 'throw') throw new Error('synthetic full disk')
        if (problem !== 'damage') return
        const generations = path.join(`${databasePath}.recovery`, 'generations')
        const unfinished = readdirSync(generations)
          .find((id) => !existsSync(path.join(generations, id, 'complete.json')))!
        writeFileSync(path.join(generations, unfinished, 'profile.sqlite'), 'damaged')
      },
    },
  })
  async function save(
    at: string, options?: { replaceCandidateId: string }, copy?: true, from?: number,
  ): Promise<string>
  async function save(at: string, options: undefined, copy: false): Promise<number>
  async function save(
    at: string, options?: { replaceCandidateId: string }, copy = true, from = revision,
  ) {
    now = at
    revision = from
    const saved = await coordinator.applyCommandBatch(updateBatch(at, revision, `Saved ${at}`))
    if (!saved.ok) throw new Error('Expected the edit to save')
    revision += 1
    if (!copy) return revision
    const point = await coordinator.createRecoveryPoint(options)
    if (!point.ok) throw new Error('Expected a copy')
    return point.value.id
  }
  const breakNextCopy = (problem: 'throw' | 'damage') => { nextCopy = problem }
  const setClock = (at: string) => { now = at }
  return { coordinator, databasePath, save, breakNextCopy, setClock }
}

async function copyIds(coordinator: SqliteProfileOwnerCoordinator): Promise<string[]> {
  const inspected = await coordinator.recover({ mode: 'inspect' })
  if (!inspected.ok || inspected.value.mode !== 'inspect') throw new Error('Expected copies')
  return inspected.value.candidates.map((copy) => copy.id)
}

async function copyWithRevision(
  coordinator: SqliteProfileOwnerCoordinator,
  revision: number,
): Promise<string | undefined> {
  const inspected = await coordinator.recover({ mode: 'inspect' })
  if (!inspected.ok || inspected.value.mode !== 'inspect') throw new Error('Expected copies')
  return inspected.value.candidates.find((copy) => copy.revision === revision)?.id
}

async function noteText(coordinator: SqliteProfileOwnerCoordinator): Promise<string | undefined> {
  const snapshot = await coordinator.snapshot()
  if (!snapshot.ok) throw new Error('Expected the Profile to open')
  return snapshot.value.boards['idea-main']?.cards.find((card) => card.id === 'card-note')?.blocks[0]?.text
}

function startFreshQuarantineDatabasePaths(databasePath: string): string[] {
  const quarantineRoot = path.join(`${databasePath}.recovery`, 'quarantine')
  if (!existsSync(quarantineRoot)) return []
  return readdirSync(quarantineRoot)
    .filter((name) => name.startsWith('start-fresh-'))
    .map((name) => path.join(quarantineRoot, name, path.basename(databasePath)))
    .filter((location) => existsSync(location))
}

function startFreshPreservedLocations(databasePath: string): string[] {
  const quarantineRoot = path.join(`${databasePath}.recovery`, 'quarantine')
  const startupSafetyCopies = existsSync(quarantineRoot)
    ? readdirSync(quarantineRoot)
      .filter((name) => name.startsWith('startup-'))
      .map((name) => path.join(quarantineRoot, name, path.basename(databasePath)))
      .filter((location) => existsSync(location))
    : []
  return [
    ...(existsSync(databasePath) ? [databasePath] : []),
    ...startFreshQuarantineDatabasePaths(databasePath),
    ...startupSafetyCopies,
  ]
}

function freshSeedSnapshot(): ProfileSnapshot {
  return {
    ...assetFreeSnapshot(),
    profileId: 'profile-fresh',
    revision: 0,
  }
}

function acquire(
  databasePath: string,
  ownerId: string,
  tokenSeed: string,
  seed?: ProfileSnapshot,
  extra: Partial<SqliteProfileOwnerCoordinatorOptions> = {},
): SqliteProfileOwnerCoordinator {
  const result = acquireSqliteProfileOwner({
    ...ownerOptions(databasePath, ownerId, tokenSeed),
    ...extra,
    ...(seed ? { seed } : {}),
    createCommitId: () => `commit-recovery-${++commit}`,
    createIntentEventId: () => `event-recovery-${++event}`,
  })
  if (!result.ok) throw new Error(`Expected owner acquisition, received ${result.code}`)
  coordinators.push(result.value)
  return result.value
}

function ownerOptions(databasePath: string, ownerId: string, tokenSeed: string) {
  return {
    databasePath,
    ownerId,
    createOwnerToken: () => token(tokenSeed),
    openExclusiveRuntime: openSqliteExclusiveRuntime,
    openProfileRuntime: openTestRuntime,
    now: () => '2026-01-03T00:00:01.000Z',
  }
}

function token(seed: string): string {
  return seed.repeat(64)
}

function disposableDatabasePath(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-462-recovery-'))
  disposableRoots.push(root)
  return path.join(root, 'profile.sqlite')
}

function fileIdentity(location: string) {
  const metadata = lstatSync(location, { bigint: true })
  return {
    device: metadata.dev,
    inode: metadata.ino,
    birthtime: metadata.birthtimeNs,
  }
}

function updateBatch(suffix: string, expectedRevision: number, text: string): ProfileCommandBatch {
  return {
    version: PROFILE_CONTRACT_VERSIONS.command,
    schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
    expectedRevision,
    actor: { id: 'actor-synthetic', kind: 'user', transport: 'test' },
    clientTxnId: `txn-${suffix}`,
    idempotencyKey: `idempotency-${suffix}`,
    dryRun: false,
    commands: [{
      version: PROFILE_CONTRACT_VERSIONS.command,
      id: `command-${suffix}`,
      name: 'card.update-content',
      payload: {
        ideaId: 'idea-main',
        cardId: 'card-note',
        blockId: 'block-note',
        text,
      },
    }],
  }
}

function recoveryAgentCreateRequest(expectedRevision: number): ProfileAgentCommandRequest {
  return {
    version: 1,
    schemaVersion: 1,
    expectedRevision,
    idempotencyKey: 'recovery-agent-create',
    dryRun: false,
    commands: [{
      version: 1,
      id: 'recovery-agent-create-card',
      name: 'card.create',
      payload: {
        ideaId: 'idea-main',
        kind: 'note',
        position: { x: 400, y: 200 },
        text: 'Queued before completed recovery replay',
      },
    }],
  }
}

function addAssetBatch(expectedRevision: number): ProfileCommandBatch {
  return {
    version: PROFILE_CONTRACT_VERSIONS.command,
    schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
    expectedRevision,
    actor: { id: 'actor-synthetic', kind: 'user', transport: 'test' },
    clientTxnId: 'txn-add-asset',
    idempotencyKey: 'idempotency-add-asset',
    dryRun: false,
    commands: [{
      version: PROFILE_CONTRACT_VERSIONS.command,
      id: 'command-add-asset',
      name: 'card.asset.add',
      payload: {
        ideaId: 'idea-main',
        cardId: 'card-note',
        asset: SYNTHETIC_PNG_ASSET,
      },
    }],
  }
}

function removeAssetBatch(expectedRevision: number): ProfileCommandBatch {
  return {
    version: PROFILE_CONTRACT_VERSIONS.command,
    schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
    expectedRevision,
    actor: { id: 'actor-synthetic', kind: 'user', transport: 'test' },
    clientTxnId: 'txn-remove-asset',
    idempotencyKey: 'idempotency-remove-asset',
    dryRun: false,
    commands: [{
      version: PROFILE_CONTRACT_VERSIONS.command,
      id: 'command-remove-asset',
      name: 'card.asset.remove',
      payload: {
        ideaId: 'idea-main',
        cardId: 'card-note',
        assetId: SYNTHETIC_PNG_ASSET.id,
      },
    }],
  }
}

function cloneAndResealCandidate(
  generationsRoot: string,
  sourceId: string,
  targetId: string,
  mutate: (candidateDatabase: string) => void,
): void {
  const source = path.join(generationsRoot, sourceId)
  const target = path.join(generationsRoot, targetId)
  cpSync(source, target, { recursive: true, errorOnExist: true })
  const candidateDatabase = path.join(target, 'profile.sqlite')
  mutate(candidateDatabase)
  const databaseBytes = readFileSync(candidateDatabase)
  const manifestPath = path.join(target, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
  manifest.candidateId = targetId
  manifest.database = {
    sha256: sha256(databaseBytes),
    size: databaseBytes.length,
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8')
  writeFileSync(manifestPath, manifestBytes)
  const completePath = path.join(target, 'complete.json')
  const complete = JSON.parse(readFileSync(completePath, 'utf8')) as Record<string, unknown>
  complete.candidateId = targetId
  complete.manifestSha256 = sha256(manifestBytes)
  complete.databaseSha256 = sha256(databaseBytes)
  writeFileSync(completePath, JSON.stringify(complete))
}

function mutateDatabase(databasePath: string, sql: string): void {
  const database = new DatabaseSync(databasePath)
  try {
    database.exec(sql)
  } finally {
    database.close()
  }
}

function downgradeRecordAxisToOne(databasePath: string): void {
  mutateDatabase(databasePath, `
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;
CREATE TABLE profile_records_legacy (
  profile_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  parent_id TEXT,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  record_version INTEGER NOT NULL CHECK (record_version = 1),
  created_revision INTEGER NOT NULL CHECK (created_revision >= 0),
  updated_revision INTEGER NOT NULL CHECK (updated_revision >= created_revision),
  payload_json TEXT NOT NULL,
  PRIMARY KEY (profile_id, record_id)
);
INSERT INTO profile_records_legacy (
  profile_id, record_id, kind, owner_id, parent_id, ordinal, record_version,
  created_revision, updated_revision, payload_json
)
SELECT profile_id, record_id, kind, owner_id, parent_id, ordinal, 1,
       created_revision, updated_revision, payload_json
FROM profile_records;
DROP TABLE profile_records;
ALTER TABLE profile_records_legacy RENAME TO profile_records;
CREATE INDEX profile_records_owner_order
  ON profile_records(profile_id, kind, owner_id, ordinal);
CREATE INDEX profile_records_revision
  ON profile_records(profile_id, updated_revision);
UPDATE profile_meta SET record_version = 1;
COMMIT;
`)
}

function insertRetiredLegacyModInstance(databasePath: string): void {
  mutateDatabase(databasePath, `
INSERT INTO profile_records (
  profile_id, record_id, kind, owner_id, parent_id, ordinal, record_version,
  created_revision, updated_revision, payload_json
) VALUES (
  'profile-synthetic', 'legacy-mod-instance', 'mod-instance', 'board:idea-main',
  'card-note', 0, 1, 7, 7,
  '{"source":{"kind":"direct"},"createdAt":"2026-01-01T00:00:00.000Z","mod":{"id":"legacy-mod","label":"Retired controller","controls":[]}}'
);
`)
}

function insertRetiredLegacyCardMod(databasePath: string): void {
  const database = new DatabaseSync(databasePath)
  try {
    const row = database.prepare(`
SELECT payload_json
FROM profile_records
WHERE profile_id = 'profile-synthetic'
  AND record_id = 'card-note'
  AND kind = 'card'
`).get() as { payload_json?: unknown } | undefined
    if (!row || typeof row.payload_json !== 'string') {
      throw new Error('Synthetic legacy Card record is missing')
    }
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>
    database.prepare(`
UPDATE profile_records
SET payload_json = ?
WHERE profile_id = 'profile-synthetic'
  AND record_id = 'card-note'
  AND kind = 'card'
`).run(JSON.stringify({
      ...payload,
      mod: {
        id: 'legacy-mod',
        label: 'Retired controller',
        controls: [],
      },
    }))
  } finally {
    database.close()
  }
}

function finalBlobPath(databasePath: string): string {
  const digest = sha256(assetBytes())
  return path.join(`${databasePath}.blobs`, 'sha256', digest.slice(0, 2), digest)
}

function assetBytes(): Buffer {
  return Buffer.from(
    SYNTHETIC_PNG_ASSET.dataUrl.slice(SYNTHETIC_PNG_ASSET.dataUrl.indexOf(',') + 1),
    'base64',
  )
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function assetFreeSnapshot(): ProfileSnapshot {
  return {
    profileId: 'profile-synthetic',
    revision: 7,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: 'idea-main',
    ideas: [{
      id: 'idea-main',
      name: 'Synthetic Main',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    }],
    boards: {
      'idea-main': {
        version: 1,
        cards: [{
          id: 'card-note',
          kind: 'note',
          position: { x: 120, y: 80 },
          blocks: [{ id: 'block-note', text: 'Synthetic source note', kind: 'line' }],
        }],
        connections: [],
        outputs: [],
        runs: [],
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    },
    modTemplates: [],
    modInstances: [],
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  }
}
