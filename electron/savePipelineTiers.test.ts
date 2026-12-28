import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSeedMod } from '../src/mods'
import { createCompleteProfileFixture } from '../src/persistence/fixtures/profileLogicalProjectionFixture'
import { GUI_PROFILE_PROJECTION_VERSION } from '../src/persistence/profileGuiProjection'
import { createDirectProfileModInstance } from '../src/persistence/profileModRecords'
import { PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS, ProfilePortableArchiveError } from '../src/persistence/profilePortableArchive'
import { PROFILE_PORTABLE_LIFECYCLE_VERSION } from '../src/persistence/profileServiceContract'
import { createProfilePortableArchiveSource } from './profilePortableSource'
import {
  closeProfilePortableZipSource,
  createProfilePortableZipDestination,
  createProfilePortableZipSource,
  observeProfilePortableZip,
  PROFILE_IDEA_CLOSURE_ZIP_PATHS,
  writeProfileIdeaClosureZip,
} from './profilePortableZip'
import { createProfileUtilityHost } from './profileUtilityHost'
import { createProfileUtilityRequest } from './profileUtilityProtocol'
import { acquireSqliteProfileOwner } from './sqliteProfileOwnerCoordinator'
import { openSqliteRuntime } from './sqliteRuntime'

vi.mock('../src/persistence/profileGuiSaveScheduler', async (original) => ({
  ...await original<typeof import('../src/persistence/profileGuiSaveScheduler')>(),
  PROFILE_GUI_CAPTURE_MAX_BYTES: 128 * 1024 * 1024,
}))

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Save & Backup Tiers 1-3 pipeline', () => {
  it('commits incremental GuiBoardDelta edits cleanly and rejects tampered delta prefixes', async () => {
    const root = makeTempDir('eido-delta-tier-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    const acquired = acquireSqliteProfileOwner({
      databasePath: dbPath,
      seed: fixture.snapshot,
    })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value

    try {
      const initial = await coordinator.snapshot()
      expect(initial.ok).toBe(true)
      if (!initial.ok) return
      const activeId = initial.value.activeIdeaId
      const activeBoard = initial.value.boards[activeId]!
      const targetCard = activeBoard.cards[0]!
      const updatedCard = {
        ...targetCard,
        title: 'Delta-updated title',
        blocks: targetCard.blocks.map((block, index) => (
          index === 0 ? { ...block, text: 'Delta-updated body' } : block
        )),
      }
      const nextUpdatedAt = '2026-08-01T00:00:10.000Z'

      const committed = await coordinator.commitGuiProjection({
        generation: 1,
        expectedRevision: initial.value.revision,
        clientTxnId: 'txn-delta-1',
        idempotencyKey: 'idem-delta-1',
        committedAt: nextUpdatedAt,
        context: {
          trustedActorId: 'actor:test-user',
          ordinaryNewIdeas: [],
        },
        projection: {
          projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
          profileId: initial.value.profileId,
          activeIdeaId: activeId,
          ideas: initial.value.ideas.map((idea) => (
            idea.id === activeId ? { ...idea, updatedAt: nextUpdatedAt } : idea
          )),
          boardReplacements: {},
          boardDeltas: {
            [activeId]: {
              version: 1,
              updatedAt: nextUpdatedAt,
              upsertedCards: [updatedCard],
              baseIntentLogLength: (activeBoard.intentLog ?? []).length,
            },
          },
          userModTemplates: initial.value.modTemplates
            .filter((t) => t.payload.provenance.kind === 'user')
            .map((t) => ({ templateId: t.recordId, mod: t.payload.mod })),
          profileSettings: initial.value.profileSettings.map((setting) => ({
            id: setting.id,
            recordVersion: setting.recordVersion,
            classification: 'portable-profile' as const,
            value: setting.value,
          })),
          newModOrigins: {},
        },
      })
      expect(committed.ok).toBe(true)

      const after = await coordinator.snapshot()
      expect(after.ok).toBe(true)
      if (!after.ok) return
      expect(after.value.revision).toBe(initial.value.revision + 1)
      expect(after.value.boards[activeId]!.cards[0]!.title).toBe('Delta-updated title')
      expect(after.value.boards[activeId]!.cards[0]!.blocks[0]!.text).toBe('Delta-updated body')
      expect(after.value.boards[activeId]!.cards.length).toBe(activeBoard.cards.length)

      const rejected = await coordinator.commitGuiProjection({
        generation: 2,
        expectedRevision: after.value.revision,
        clientTxnId: 'txn-delta-bad',
        idempotencyKey: 'idem-delta-bad',
        committedAt: '2026-08-01T00:00:20.000Z',
        context: {
          trustedActorId: 'actor:test-user',
          ordinaryNewIdeas: [],
        },
        projection: {
          projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
          profileId: after.value.profileId,
          activeIdeaId: activeId,
          ideas: after.value.ideas,
          boardReplacements: {},
          boardDeltas: {
            [activeId]: {
              version: 1,
              updatedAt: '2026-08-01T00:00:20.000Z',
              baseIntentLogLength: 999_999,
            },
          },
          userModTemplates: after.value.modTemplates
            .filter((t) => t.payload.provenance.kind === 'user')
            .map((t) => ({ templateId: t.recordId, mod: t.payload.mod })),
          profileSettings: after.value.profileSettings.map((setting) => ({
            id: setting.id,
            recordVersion: setting.recordVersion,
            classification: 'portable-profile' as const,
            value: setting.value,
          })),
          newModOrigins: {},
        },
      })
      expect(rejected).toMatchObject({ ok: false, code: 'invalid' })
    } finally {
      await coordinator.close()
    }
  })

  it('exports a single board to .eido-board.zip with overwrite support and re-imports it via magic bytes', async () => {
    const root = makeTempDir('eido-single-board-zip-')
    const sourceDbPath = path.join(root, 'source.sqlite')
    const targetDbPath = path.join(root, 'target.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const boardZipPath = path.join(root, 'single-board.eido-board.zip')
    const fixture = createCompleteProfileFixture()

    const sourceHost = createProfileUtilityHost({
      createInitialProfile: () => fixture.snapshot,
    })
    const initSource = await sourceHost.initialize({
      route: 'active-owner',
      databasePath: sourceDbPath,
      portableTempRoot: tempRoot,
    })
    expect(initSource.kind).toBe('ready')

    try {
      writeFileSync(boardZipPath, 'placeholder-to-overwrite')

      const exportResponse = await sourceHost.handle(createProfileUtilityRequest(
        'req-export-board',
        'export-idea-closure',
        {
          request: {
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: 'op-export-single-board',
            expectedRevision: fixture.snapshot.revision,
            sourceIdeaId: fixture.snapshot.activeIdeaId,
          },
          destinationPath: boardZipPath,
          overwrite: true,
        },
      ))
      expect(exportResponse.result.ok).toBe(true)

      const zipSource = createProfilePortableZipSource(boardZipPath)
      try {
        const observation = await observeProfilePortableZip(zipSource)
        const paths = observation.entries.map((entry) => entry.path)
        expect(paths[0]).toBe(PROFILE_IDEA_CLOSURE_ZIP_PATHS.manifest)
        expect(paths[1]).toBe(PROFILE_IDEA_CLOSURE_ZIP_PATHS.closure)
        expect(paths).not.toContain('profile.json')
      } finally {
        closeProfilePortableZipSource(zipSource)
      }

      const targetHost = createProfileUtilityHost()
      const initTarget = await targetHost.initialize({
        route: 'active-owner',
        databasePath: targetDbPath,
        portableTempRoot: tempRoot,
      })
      expect(initTarget.kind).toBe('ready')
      try {
        const beforeHydrate = await targetHost.handle(createProfileUtilityRequest(
          'req-target-hydrate-before',
          'hydrate',
          {},
        ))
        expect(beforeHydrate.operation).toBe('hydrate')
        if (beforeHydrate.operation !== 'hydrate' || !beforeHydrate.result.ok) return
        const beforeCount = beforeHydrate.result.value.ideas.length

        const importResponse = await targetHost.handle(createProfileUtilityRequest(
          'req-import-board-zip',
          'import-idea-closure',
          {
            request: {
              version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
              operationId: 'op-import-single-board',
              idempotencyKey: 'idem-import-single-board',
              expectedRevision: beforeHydrate.result.value.revision,
            },
            sourcePath: boardZipPath,
          },
        ))
        expect(importResponse.operation).toBe('import-idea-closure')
        expect(importResponse.result.ok).toBe(true)
        if (importResponse.operation !== 'import-idea-closure' || !importResponse.result.ok) return
        expect(importResponse.result.value.revision).toBe(beforeHydrate.result.value.revision + 1)

        const afterHydrate = await targetHost.handle(createProfileUtilityRequest(
          'req-target-hydrate-after',
          'hydrate',
          {},
        ))
        expect(afterHydrate.operation).toBe('hydrate')
        expect(afterHydrate.result.ok).toBe(true)
        if (afterHydrate.operation !== 'hydrate' || !afterHydrate.result.ok) return
        expect(afterHydrate.result.value.ideas.length).toBe(beforeCount + 1)
        const importedId = importResponse.result.value.targetIdeaId
        const sourceCards = fixture.snapshot.boards[fixture.snapshot.activeIdeaId]!.cards
        expect(afterHydrate.result.value.boards[importedId]!.cards.length).toBe(sourceCards.length)
      } finally {
        await targetHost.handle(createProfileUtilityRequest('req-close-target', 'close', {}))
      }
    } finally {
      await sourceHost.handle(createProfileUtilityRequest('req-close-source', 'close', {}))
    }
  })

  it('imports all boards from a full .eido.zip without replacing existing boards, and restores full backups safely via quarantine', async () => {
    const root = makeTempDir('eido-full-backup-restore-')
    const sourceDbPath = path.join(root, 'source.sqlite')
    const targetDbPath = path.join(root, 'target.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const fullZipPath = path.join(root, 'eido-backup-2026-08-01.eido.zip')
    const corruptZipPath = path.join(root, 'corrupt.zip')
    writeFileSync(corruptZipPath, 'not a real zip archive')

    const fixture = createCompleteProfileFixture()
    const acquiredSource = acquireSqliteProfileOwner({
      databasePath: sourceDbPath,
      seed: fixture.snapshot,
    })
    expect(acquiredSource.ok).toBe(true)
    if (!acquiredSource.ok) return
    const sourceCoordinator = acquiredSource.value
    try {
      const exported = await sourceCoordinator.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-full',
        expectedRevision: fixture.snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath: fullZipPath,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported.ok).toBe(true)
    } finally {
      await sourceCoordinator.close()
    }

    const targetHost = createProfileUtilityHost()
    const initTarget = await targetHost.initialize({
      route: 'active-owner',
      databasePath: targetDbPath,
      portableTempRoot: tempRoot,
    })
    expect(initTarget.kind).toBe('ready')
    try {
      const before = await targetHost.handle(createProfileUtilityRequest('req-h1', 'hydrate', {}))
      expect(before.operation).toBe('hydrate')
      expect(before.result.ok).toBe(true)
      if (before.operation !== 'hydrate' || !before.result.ok) return
      const existingIdeaId = before.result.value.activeIdeaId
      const existingCount = before.result.value.ideas.length

      const imported = await targetHost.handle(createProfileUtilityRequest(
        'req-import-full-as-boards',
        'import-idea-closure',
        {
          request: {
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: 'op-import-full-boards',
            idempotencyKey: 'idem-import-full-boards',
            expectedRevision: before.result.value.revision,
          },
          sourcePath: fullZipPath,
        },
      ))
      expect(imported.operation).toBe('import-idea-closure')
      expect(imported.result).toMatchObject({ ok: true })
      if (imported.operation !== 'import-idea-closure' || !imported.result.ok) return
      expect(imported.result.value.revision).toBe(
        before.result.value.revision + fixture.snapshot.ideas.length,
      )

      const afterImport = await targetHost.handle(createProfileUtilityRequest('req-h2', 'hydrate', {}))
      expect(afterImport.operation).toBe('hydrate')
      expect(afterImport.result.ok).toBe(true)
      if (afterImport.operation !== 'hydrate' || !afterImport.result.ok) return
      expect(afterImport.result.value.ideas.length).toBe(existingCount + fixture.snapshot.ideas.length)
      expect(afterImport.result.value.ideas.some((idea) => idea.id === existingIdeaId)).toBe(true)

      const badRestore = await targetHost.handle(createProfileUtilityRequest(
        'req-bad-restore',
        'restore-portable-backup',
        {
          request: {
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: 'op-bad-restore',
            idempotencyKey: 'idem-bad-restore',
          },
          sourcePath: corruptZipPath,
        },
      ))
      expect(badRestore.result.ok).toBe(false)

      const stillHealthy = await targetHost.handle(createProfileUtilityRequest('req-status-after-bad', 'status', {}))
      expect(stillHealthy.result.ok).toBe(true)

      const restored = await targetHost.handle(createProfileUtilityRequest(
        'req-good-restore',
        'restore-portable-backup',
        {
          request: {
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: 'op-good-restore',
            idempotencyKey: 'idem-good-restore',
          },
          sourcePath: fullZipPath,
        },
      ))
      expect(restored.operation).toBe('restore-portable-backup')
      expect(restored.result.ok).toBe(true)
      if (restored.operation !== 'restore-portable-backup' || !restored.result.ok) return
      expect(restored.result.value.mode).toBe('restore-portable-backup')
      expect(restored.result.value.quarantinedCurrentState).toBe(true)
      expect(restored.result.value.profileId).toBe(fixture.snapshot.profileId)
      expect(restored.result.value.revision).toBe(fixture.snapshot.revision)

      const hydratedRestored = await targetHost.handle(createProfileUtilityRequest('req-h3', 'hydrate', {}))
      expect(hydratedRestored.operation).toBe('hydrate')
      expect(hydratedRestored.result.ok).toBe(true)
      if (hydratedRestored.operation !== 'hydrate' || !hydratedRestored.result.ok) return
      expect(hydratedRestored.result.value.profileId).toBe(fixture.snapshot.profileId)
      expect(hydratedRestored.result.value.ideas.length).toBe(fixture.snapshot.ideas.length)
    } finally {
      await targetHost.handle(createProfileUtilityRequest('req-close', 'close', {}))
    }

    expect(typeof createProfilePortableArchiveSource).toBe('function')
  })

  it('never deletes an overwrite=true backup archive if post-rename flush fails', async () => {
    const root = makeTempDir('eido-overwrite-preserve-')
    const dbPath = path.join(root, 'profile.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const archivePath = path.join(root, 'existing-backup.eido.zip')
    writeFileSync(archivePath, 'prior-backup-bytes')

    const fixture = createCompleteProfileFixture()
    const acquired = acquireSqliteProfileOwner({
      databasePath: dbPath,
      seed: fixture.snapshot,
    })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value

    try {
      const exported = await coordinator.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-overwrite-flush-fail',
        expectedRevision: fixture.snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath,
          operationTempRoot: tempRoot,
          overwrite: true,
          testHooks: {
            afterPublish() {
              throw new Error('simulated post-rename directory flush failure')
            },
          },
        }),
      })
      expect(exported.ok).toBe(false)
      expect(existsSync(archivePath)).toBe(true)
      const checkSource = createProfilePortableZipSource(archivePath)
      try {
        const obs = await observeProfilePortableZip(checkSource)
        expect(obs.entries.some((entry) => entry.path === 'profile.json')).toBe(true)
      } finally {
        closeProfilePortableZipSource(checkSource)
      }
    } finally {
      await coordinator.close()
    }
  })

  it('reopens the untouched live Profile if restorePortableBackup fails before quarantining it', async () => {
    const root = makeTempDir('eido-restore-reopen-')
    const sourceDbPath = path.join(root, 'source.sqlite')
    const targetDbPath = path.join(root, 'target.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const backupZipPath = path.join(root, 'backup.eido.zip')
    const fixture = createCompleteProfileFixture()

    const acquiredSource = acquireSqliteProfileOwner({
      databasePath: sourceDbPath,
      seed: fixture.snapshot,
    })
    expect(acquiredSource.ok).toBe(true)
    if (!acquiredSource.ok) return
    let sourceRevision = fixture.snapshot.revision
    const makeRenameCommit = (
      snap: typeof fixture.snapshot,
      newName: string,
      txnSuffix: string,
    ) => ({
      generation: 1,
      expectedRevision: snap.revision,
      clientTxnId: `txn-${txnSuffix}`,
      idempotencyKey: `idem-${txnSuffix}`,
      committedAt: '2026-08-01T00:00:10.000Z',
      context: {
        trustedActorId: 'actor:test-user',
        ordinaryNewIdeas: [] as const,
      },
      projection: {
        projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
        profileId: snap.profileId,
        activeIdeaId: snap.activeIdeaId,
        ideas: snap.ideas.map((idea, index) => (
          index === 0 ? { ...idea, name: newName, updatedAt: '2026-08-01T00:00:10.000Z' } : idea
        )),
        boardReplacements: {},
        userModTemplates: snap.modTemplates
          .filter((t) => t.payload.provenance.kind === 'user')
          .map((t) => ({ templateId: t.recordId, mod: t.payload.mod })),
        profileSettings: snap.profileSettings.map((setting) => ({
          id: setting.id,
          recordVersion: setting.recordVersion,
          classification: 'portable-profile' as const,
          value: setting.value,
        })),
        newModOrigins: {},
      },
    })
    try {
      const sourceSnap = await acquiredSource.value.snapshot()
      expect(sourceSnap.ok).toBe(true)
      if (!sourceSnap.ok) return
      const renamedSource = await acquiredSource.value.commitGuiProjection(
        makeRenameCommit(sourceSnap.value, 'Backup Source Renamed Board', 'rename-source'),
      )
      expect(renamedSource.ok).toBe(true)
      if (!renamedSource.ok) return
      sourceRevision = renamedSource.value.revision
      const exported = await acquiredSource.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-reopen-test',
        expectedRevision: sourceRevision,
        destination: createProfilePortableZipDestination({
          archivePath: backupZipPath,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported.ok).toBe(true)
    } finally {
      await acquiredSource.value.close()
    }

    const acquiredTarget = acquireSqliteProfileOwner({
      databasePath: targetDbPath,
      seed: fixture.snapshot,
      recoveryTestHooks: {
        afterStartFreshReservation() {
          throw new Error('simulated pre-quarantine failure')
        },
      },
    })
    expect(acquiredTarget.ok).toBe(true)
    if (!acquiredTarget.ok) return
    const targetCoordinator = acquiredTarget.value
    try {
      const statusBefore = await targetCoordinator.status()
      expect(statusBefore.ok).toBe(true)
      const attempted = await targetCoordinator.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-fail-pre-quarantine',
        idempotencyKey: 'idem-restore-fail-pre-quarantine',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(backupZipPath)),
      })
      expect(attempted.ok).toBe(false)
      expect(existsSync(targetDbPath)).toBe(true)
      const statusAfter = await targetCoordinator.status()
      expect(statusAfter.ok).toBe(true)
      if (!statusAfter.ok) return
      expect(statusAfter.value.profileId).toBe(fixture.snapshot.profileId)
      const snapAfter = await targetCoordinator.snapshot()
      expect(snapAfter.ok).toBe(true)
      if (!snapAfter.ok) return
      expect(snapAfter.value.revision).toBe(fixture.snapshot.revision)
      expect(snapAfter.value.ideas[0]?.name).toBe(fixture.snapshot.ideas[0]?.name)
      const postFailureWrite = await targetCoordinator.commitGuiProjection(
        makeRenameCommit(snapAfter.value, 'Still Writable After Failed Restore', 'post-fail'),
      )
      expect(postFailureWrite.ok).toBe(true)
    } finally {
      await targetCoordinator.close()
    }
  })

  it('replaces only the rolling idle recovery slot so earlier recovery points are never evicted', async () => {
    const root = makeTempDir('eido-idle-recovery-slot-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    let tick = 1
    const acquired = acquireSqliteProfileOwner({
      databasePath: dbPath,
      seed: fixture.snapshot,
      now: () => new Date(Date.parse('2026-08-01T00:00:00.000Z') + (tick++ * 60_000)).toISOString(),
    })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const baseline = await coordinator.createRecoveryPoint()
      expect(baseline.ok).toBe(true)
      if (!baseline.ok) return

      let lastIdleId: string | undefined
      for (let i = 0; i < 3; i += 1) {
        const snap = await coordinator.snapshot()
        expect(snap.ok).toBe(true)
        if (!snap.ok) return
        const nextUpdatedAt = new Date(Date.parse('2026-08-01T01:00:00.000Z') + (i * 60_000)).toISOString()
        const commit = await coordinator.commitGuiProjection({
          generation: i + 1,
          expectedRevision: snap.value.revision,
          clientTxnId: `txn-idle-${i}`,
          idempotencyKey: `idem-idle-${i}`,
          committedAt: nextUpdatedAt,
          context: { trustedActorId: 'actor:test-user', ordinaryNewIdeas: [] },
          projection: {
            projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
            profileId: snap.value.profileId,
            activeIdeaId: snap.value.activeIdeaId,
            ideas: snap.value.ideas.map((idea) => (
              idea.id === snap.value.activeIdeaId ? { ...idea, updatedAt: nextUpdatedAt } : idea
            )),
            boardReplacements: {},
            userModTemplates: snap.value.modTemplates
              .filter((t) => t.payload.provenance.kind === 'user')
              .map((t) => ({ templateId: t.recordId, mod: t.payload.mod })),
            profileSettings: snap.value.profileSettings.map((setting) => ({
              id: setting.id,
              recordVersion: setting.recordVersion,
              classification: 'portable-profile' as const,
              value: setting.value,
            })),
            newModOrigins: {},
          },
        })
        expect(commit.ok).toBe(true)
        const idle = await coordinator.createRecoveryPoint(
          lastIdleId ? { replaceCandidateId: lastIdleId } : undefined,
        )
        expect(idle.ok).toBe(true)
        if (idle.ok) lastIdleId = idle.value.id
      }

      const inspected = await coordinator.recover({ mode: 'inspect' })
      expect(inspected.ok).toBe(true)
      if (!inspected.ok || inspected.value.mode !== 'inspect') return
      expect(inspected.value.candidates.map((c) => c.id)).toContain(baseline.value.id)
      expect(inspected.value.candidates.map((c) => c.id)).toContain(lastIdleId)
      expect(inspected.value.candidates).toHaveLength(2)
    } finally {
      await coordinator.close()
    }
  })

  it('preserves authoritative stamped Intent prefixes across sequential small-board edits', async () => {
    const root = makeTempDir('eido-small-board-intents-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    const acquired = acquireSqliteProfileOwner({
      databasePath: dbPath,
      seed: fixture.snapshot,
    })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const initial = await coordinator.snapshot()
      expect(initial.ok).toBe(true)
      if (!initial.ok) return
      const activeId = initial.value.activeIdeaId
      const baseBoard = initial.value.boards[activeId]!
      const actorId = 'actor:test-user'
      const newCard1 = {
        id: 'card-seq-1',
        kind: 'note' as const,
        position: { x: 100, y: 120 },
        blocks: [{ id: 'block-seq-1', text: 'First card', kind: 'line' as const }],
      }
      const unstampedEvent1 = {
        id: 'intent-seq-1',
        at: '2026-08-02T00:00:01.000Z',
        actorId,
        ideaId: activeId,
        type: 'card.created' as const,
        cardId: newCard1.id,
        data: { card: newCard1 },
      }
      const boardAfterEdit1 = {
        ...baseBoard,
        updatedAt: '2026-08-02T00:00:01.000Z',
        cards: [...baseBoard.cards, newCard1],
        intentLog: [...(baseBoard.intentLog ?? []), unstampedEvent1],
      }
      const makeFullCommit = (
        snap: typeof initial.value,
        board: typeof boardAfterEdit1,
        gen: number,
        at: string,
      ) => ({
        generation: gen,
        expectedRevision: snap.revision,
        clientTxnId: `txn-seq-${gen}`,
        idempotencyKey: `idem-seq-${gen}`,
        committedAt: at,
        context: { trustedActorId: actorId, ordinaryNewIdeas: [] as const },
        projection: {
          projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
          profileId: snap.profileId,
          activeIdeaId: activeId,
          ideas: snap.ideas.map((idea) => (
            idea.id === activeId ? { ...idea, updatedAt: at } : idea
          )),
          boardReplacements: { [activeId]: board },
          userModTemplates: snap.modTemplates
            .filter((t) => t.payload.provenance.kind === 'user')
            .map((t) => ({ templateId: t.recordId, mod: t.payload.mod })),
          profileSettings: snap.profileSettings.map((setting) => ({
            id: setting.id,
            recordVersion: setting.recordVersion,
            classification: 'portable-profile' as const,
            value: setting.value,
          })),
          newModOrigins: {},
        },
      })

      const commit1 = await coordinator.commitGuiProjection(
        makeFullCommit(initial.value, boardAfterEdit1, 1, '2026-08-02T00:00:01.000Z'),
      )
      expect(commit1.ok).toBe(true)
      const after1 = await coordinator.snapshot()
      expect(after1.ok).toBe(true)
      if (!after1.ok) return
      const stamped1 = after1.value.boards[activeId]!.intentLog?.find((e) => e.id === unstampedEvent1.id)
      expect(stamped1?.type === 'card.created' && stamped1.data.card.createdBy).toBeTruthy()

      const newCard2 = {
        id: 'card-seq-2',
        kind: 'note' as const,
        position: { x: 220, y: 120 },
        blocks: [{ id: 'block-seq-2', text: 'Second card', kind: 'line' as const }],
      }
      const unstampedEvent2 = {
        id: 'intent-seq-2',
        at: '2026-08-02T00:00:02.000Z',
        actorId,
        ideaId: activeId,
        type: 'card.created' as const,
        cardId: newCard2.id,
        data: { card: newCard2 },
      }
      const boardAfterEdit2 = {
        ...boardAfterEdit1,
        updatedAt: '2026-08-02T00:00:02.000Z',
        cards: [...boardAfterEdit1.cards, newCard2],
        intentLog: [...boardAfterEdit1.intentLog, unstampedEvent2],
      }
      const commit2 = await coordinator.commitGuiProjection(
        makeFullCommit(after1.value, boardAfterEdit2, 2, '2026-08-02T00:00:02.000Z'),
      )
      expect(commit2.ok).toBe(true)
      const after2 = await coordinator.snapshot()
      expect(after2.ok).toBe(true)
      if (!after2.ok) return
      const preserved1 = after2.value.boards[activeId]!.intentLog?.find((e) => e.id === unstampedEvent1.id)
      const stamped2 = after2.value.boards[activeId]!.intentLog?.find((e) => e.id === unstampedEvent2.id)
      expect(preserved1?.type === 'card.created' && preserved1.data.card.createdBy).toBeTruthy()
      expect(stamped2?.type === 'card.created' && stamped2.data.card.createdBy).toBeTruthy()
    } finally {
      await coordinator.close()
    }
  })

  it('refuses duplication that would exceed the 128 MiB renderer capture budget', async () => {
    const root = makeTempDir('eido-capture-budget-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    const blobBytes = Buffer.alloc(10 * 1024 * 1024, 0x41)
    const dataUrl = `data:application/octet-stream;base64,${blobBytes.toString('base64')}`
    const activeId = fixture.snapshot.activeIdeaId
    const baseBoard = fixture.snapshot.boards[activeId]!
    const assetCards = Array.from({ length: 5 }, (_, idx) => ({
      id: `card-heavy-${idx}`,
      kind: 'note' as const,
      position: { x: idx * 40, y: 0 },
      blocks: [{ id: `block-heavy-${idx}`, text: `Heavy ${idx}`, kind: 'line' as const }],
      assets: [{
        id: `asset-heavy-${idx}`,
        kind: 'image' as const,
        name: `heavy-${idx}.bin`,
        mimeType: 'application/octet-stream',
        dataUrl,
        size: blobBytes.byteLength,
        createdAt: '2026-07-19T00:00:00.000Z',
      }],
    }))
    const heavySeed = {
      ...fixture.snapshot,
      boards: {
        ...fixture.snapshot.boards,
        [activeId]: {
          ...baseBoard,
          cards: [...baseBoard.cards, ...assetCards],
        },
      },
    }
    const acquired = acquireSqliteProfileOwner({ databasePath: dbPath, seed: heavySeed })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const dup = await coordinator.duplicateIdea({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-dup-too-large',
        idempotencyKey: 'idem-dup-too-large',
        expectedRevision: heavySeed.revision,
        sourceIdeaId: activeId,
      })
      expect(dup).toMatchObject({ ok: false, code: 'idea-remap-too-large' })
      const snap = await coordinator.snapshot()
      expect(snap.ok).toBe(true)
      if (!snap.ok) return
      expect(snap.value.revision).toBe(heavySeed.revision)
      expect(snap.value.ideas.length).toBe(heavySeed.ideas.length)
    } finally {
      await coordinator.close()
    }
  })

  it('keeps recovery authority monotonic when restoring an older backup over a newer Profile', async () => {
    const root = makeTempDir('eido-restore-monotonic-')
    const dbPath = path.join(root, 'profile.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const backupRev7 = path.join(root, 'rev7.eido.zip')
    const fixture = createCompleteProfileFixture()
    let tick = 1
    const acquired = acquireSqliteProfileOwner({
      databasePath: dbPath,
      seed: fixture.snapshot,
      now: () => `2026-08-03T00:00:${String(tick++).padStart(2, '0')}.000Z`,
    })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const makeRename = (snap: typeof fixture.snapshot, name: string, gen: number, at: string) => ({
        generation: gen,
        expectedRevision: snap.revision,
        clientTxnId: `txn-mon-${gen}`,
        idempotencyKey: `idem-mon-${gen}`,
        committedAt: at,
        context: { trustedActorId: 'actor:test-user', ordinaryNewIdeas: [] as const },
        projection: {
          projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
          profileId: snap.profileId,
          activeIdeaId: snap.activeIdeaId,
          ideas: snap.ideas.map((idea, idx) => (
            idx === 0 ? { ...idea, name, updatedAt: at } : idea
          )),
          boardReplacements: {},
          userModTemplates: snap.modTemplates
            .filter((t) => t.payload.provenance.kind === 'user')
            .map((t) => ({ templateId: t.recordId, mod: t.payload.mod })),
          profileSettings: snap.profileSettings.map((setting) => ({
            id: setting.id,
            recordVersion: setting.recordVersion,
            classification: 'portable-profile' as const,
            value: setting.value,
          })),
          newModOrigins: {},
        },
      })

      const exported = await coordinator.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-rev7',
        expectedRevision: fixture.snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath: backupRev7,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported.ok).toBe(true)

      const beforeEdit = await coordinator.snapshot()
      expect(beforeEdit.ok).toBe(true)
      if (!beforeEdit.ok) return
      const edit1 = await coordinator.commitGuiProjection(
        makeRename(beforeEdit.value, 'Pre-Restore Rev 8', 1, '2026-08-03T00:01:00.000Z'),
      )
      expect(edit1.ok).toBe(true)
      const preRestorePoint = await coordinator.createRecoveryPoint()
      expect(preRestorePoint.ok).toBe(true)
      if (!preRestorePoint.ok) return
      expect(preRestorePoint.value.revision).toBe(fixture.snapshot.revision + 1)

      const restored = await coordinator.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-older',
        idempotencyKey: 'idem-restore-older',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(backupRev7)),
      })
      expect(restored.ok).toBe(true)
      if (!restored.ok) return
      expect(restored.value.revision).toBeGreaterThan(fixture.snapshot.revision + 1)

      const afterRestore = await coordinator.snapshot()
      expect(afterRestore.ok).toBe(true)
      if (!afterRestore.ok) return
      const edit2 = await coordinator.commitGuiProjection(
        makeRename(afterRestore.value, 'Post-Restore Edit', 2, '2026-08-03T00:02:00.000Z'),
      )
      expect(edit2.ok).toBe(true)
      const postRestorePoint = await coordinator.createRecoveryPoint()
      expect(postRestorePoint.ok).toBe(true)
      if (!postRestorePoint.ok) return
      expect(postRestorePoint.value.id).not.toBe(preRestorePoint.value.id)
      expect(postRestorePoint.value.revision).toBeGreaterThan(preRestorePoint.value.revision)
    } finally {
      await coordinator.close()
    }
  })

  it('detects same-length 1-byte corruption in a recovery point and writes a fresh backup', async () => {
    const root = makeTempDir('eido-recovery-corrupt-byte-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    let tick = 1
    const acquired = acquireSqliteProfileOwner({
      databasePath: dbPath,
      seed: fixture.snapshot,
      now: () => `2026-08-04T00:00:${String(tick++).padStart(2, '0')}.000Z`,
    })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const point1 = await coordinator.createRecoveryPoint()
      expect(point1.ok).toBe(true)
      if (!point1.ok) return

      const savedDbPath = path.join(`${dbPath}.recovery`, 'generations', point1.value.id, 'profile.sqlite')
      const originalBytes = readFileSync(savedDbPath)
      const corruptedBytes = Buffer.from(originalBytes)
      corruptedBytes[128] = corruptedBytes[128]! ^ 0xff
      expect(corruptedBytes.byteLength).toBe(originalBytes.byteLength)
      writeFileSync(savedDbPath, corruptedBytes)

      const point2 = await coordinator.createRecoveryPoint()
      expect(point2.ok).toBe(true)
      if (!point2.ok) return
      expect(point2.value.id).not.toBe(point1.value.id)

      const inspected = await coordinator.recover({ mode: 'inspect' })
      expect(inspected.ok).toBe(true)
      if (!inspected.ok || inspected.value.mode !== 'inspect') return
      expect(inspected.value.rejectedCandidateIds).toContain(point1.value.id)
      expect(inspected.value.candidates.map((c) => c.id)).toContain(point2.value.id)
    } finally {
      await coordinator.close()
    }
  })

  it('rolls back all boards atomically if a multi-board archive import fails before commit', async () => {
    const root = makeTempDir('eido-atomic-multiboard-')
    const sourceDbPath = path.join(root, 'source.sqlite')
    const targetDbPath = path.join(root, 'target.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const fullZipPath = path.join(root, 'full.eido.zip')
    const fixture = createCompleteProfileFixture()
    expect(fixture.snapshot.ideas.length).toBeGreaterThanOrEqual(2)

    const acquiredSource = acquireSqliteProfileOwner({ databasePath: sourceDbPath, seed: fixture.snapshot })
    expect(acquiredSource.ok).toBe(true)
    if (!acquiredSource.ok) return
    try {
      const exported = await acquiredSource.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-atomic-test',
        expectedRevision: fixture.snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath: fullZipPath,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported.ok).toBe(true)
    } finally {
      await acquiredSource.value.close()
    }

    let failBeforeCommit = true
    const acquiredTarget = acquireSqliteProfileOwner({
      databasePath: targetDbPath,
      seed: fixture.snapshot,
      testHooks: {
        beforeCommit() {
          if (failBeforeCommit) throw new Error('simulated ENOSPC before multi-board commit')
        },
      },
    })
    expect(acquiredTarget.ok).toBe(true)
    if (!acquiredTarget.ok) return
    const target = acquiredTarget.value
    try {
      const failed = await target.importIdeaClosure({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-atomic-import',
        idempotencyKey: 'idem-atomic-import',
        expectedRevision: fixture.snapshot.revision,
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(fullZipPath)),
      })
      expect(failed.ok).toBe(false)
      if (!failed.ok) {
        expect(failed.currentRevision).toBe(fixture.snapshot.revision)
      }

      const snapAfterFail = await target.snapshot()
      expect(snapAfterFail.ok).toBe(true)
      if (!snapAfterFail.ok) return
      expect(snapAfterFail.value.revision).toBe(fixture.snapshot.revision)
      expect(snapAfterFail.value.ideas.length).toBe(fixture.snapshot.ideas.length)

      failBeforeCommit = false
      const retried = await target.importIdeaClosure({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-atomic-import',
        idempotencyKey: 'idem-atomic-import',
        expectedRevision: fixture.snapshot.revision,
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(fullZipPath)),
      })
      expect(retried.ok).toBe(true)
      const snapAfterRetry = await target.snapshot()
      expect(snapAfterRetry.ok).toBe(true)
      if (!snapAfterRetry.ok) return
      expect(snapAfterRetry.value.ideas.length).toBe(fixture.snapshot.ideas.length * 2)
    } finally {
      await target.close()
    }
  })

  it('never overwrites an existing valid backup in place when atomic sibling staging fails', async () => {
    const root = makeTempDir('eido-atomic-overwrite-')
    const dbPath = path.join(root, 'profile.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const lockedDir = path.join(root, 'locked-backups')
    mkdirSync(lockedDir)
    const backupZipPath = path.join(lockedDir, 'existing.eido.zip')
    const sentinel = Buffer.from('PREVIOUS-VALID-BACKUP-SENTINEL')
    writeFileSync(backupZipPath, sentinel)

    const fixture = createCompleteProfileFixture()
    const acquired = acquireSqliteProfileOwner({ databasePath: dbPath, seed: fixture.snapshot })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const publishFailed = await coordinator.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-overwrite-before-publish-fail',
        expectedRevision: fixture.snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath: backupZipPath,
          operationTempRoot: tempRoot,
          overwrite: true,
          testHooks: {
            beforePublish() {
              throw new Error('simulated publish failure before atomic rename')
            },
          },
        }),
      })
      expect(publishFailed.ok).toBe(false)
      expect(readFileSync(backupZipPath).equals(sentinel)).toBe(true)

      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        chmodSync(lockedDir, 0o555)
        try {
          const attempted = await coordinator.exportPortable({
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: 'op-overwrite-locked',
            expectedRevision: fixture.snapshot.revision,
            destination: createProfilePortableZipDestination({
              archivePath: backupZipPath,
              operationTempRoot: tempRoot,
              overwrite: true,
            }),
          })
          expect(attempted.ok).toBe(false)
        } finally {
          chmodSync(lockedDir, 0o755)
        }
        expect(readFileSync(backupZipPath).equals(sentinel)).toBe(true)
      }
    } finally {
      await coordinator.close()
    }
  })

  it('reopens the untouched live Profile if quarantine directory creation fails before first rename', async () => {
    const root = makeTempDir('eido-quarantine-mkdir-fail-')
    const sourceDbPath = path.join(root, 'source.sqlite')
    const targetDbPath = path.join(root, 'target.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const backupZipPath = path.join(root, 'backup.eido.zip')
    const fixture = createCompleteProfileFixture()

    const acquiredSource = acquireSqliteProfileOwner({ databasePath: sourceDbPath, seed: fixture.snapshot })
    expect(acquiredSource.ok).toBe(true)
    if (!acquiredSource.ok) return
    try {
      const exported = await acquiredSource.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-qfail',
        expectedRevision: fixture.snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath: backupZipPath,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported.ok).toBe(true)
    } finally {
      await acquiredSource.value.close()
    }

    const acquiredTarget = acquireSqliteProfileOwner({ databasePath: targetDbPath, seed: fixture.snapshot })
    expect(acquiredTarget.ok).toBe(true)
    if (!acquiredTarget.ok) return
    const target = acquiredTarget.value
    try {
      const recoveryRoot = `${targetDbPath}.recovery`
      mkdirSync(recoveryRoot, { recursive: true })
      const blockingFile = path.join(recoveryRoot, 'quarantine')
      writeFileSync(blockingFile, 'block-quarantine-dir')

      const attempted = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-qfail',
        idempotencyKey: 'idem-restore-qfail',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(backupZipPath)),
      })
      expect(attempted.ok).toBe(false)
      const statusAfter = await target.status()
      expect(statusAfter.ok).toBe(true)
      const snapAfter = await target.snapshot()
      expect(snapAfter.ok).toBe(true)
      if (!snapAfter.ok) return
      expect(snapAfter.value.revision).toBe(fixture.snapshot.revision)
    } finally {
      await target.close()
    }
  })

  it('round-trips extensible Idea.settings across export, duplicate, and import', async () => {
    const root = makeTempDir('eido-idea-settings-')
    const dbPath = path.join(root, 'profile.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const boardZipPath = path.join(root, 'board-with-settings.eido-board.zip')
    const fixture = createCompleteProfileFixture()
    const extensibleSettings = {
      schemaVersion: 1 as const,
      futureBoardFlag: 'preserved-value',
    }
    const seededWithSettings = {
      ...fixture.snapshot,
      ideas: fixture.snapshot.ideas.map((idea, idx) => (
        idx === 0 ? { ...idea, settings: extensibleSettings } : idea
      )),
    }
    const acquired = acquireSqliteProfileOwner({ databasePath: dbPath, seed: seededWithSettings })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const sourceIdeaId = seededWithSettings.ideas[0]!.id
      const exported = await coordinator.exportIdeaClosure({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-settings-idea',
        expectedRevision: seededWithSettings.revision,
        sourceIdeaId,
        destination: createProfilePortableZipDestination({
          archivePath: boardZipPath,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported.ok).toBe(true)

      const duplicated = await coordinator.duplicateIdea({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-dup-settings-idea',
        idempotencyKey: 'idem-dup-settings-idea',
        expectedRevision: seededWithSettings.revision,
        sourceIdeaId,
      })
      expect(duplicated.ok).toBe(true)
      if (!duplicated.ok) return
      const afterDup = await coordinator.snapshot()
      expect(afterDup.ok).toBe(true)
      if (!afterDup.ok) return
      const dupIdea = afterDup.value.ideas.find((i) => i.id === duplicated.value.targetIdeaId)
      expect(dupIdea?.settings).toEqual(extensibleSettings)
    } finally {
      await coordinator.close()
    }

    const host = createProfileUtilityHost()
    const init = await host.initialize({
      route: 'active-owner',
      databasePath: dbPath,
      portableTempRoot: tempRoot,
    })
    expect(init.kind).toBe('ready')
    try {
      const before = await host.handle(createProfileUtilityRequest('req-h-settings-before', 'hydrate', {}))
      expect(before.operation).toBe('hydrate')
      if (before.operation !== 'hydrate' || !before.result.ok) return
      const imported = await host.handle(createProfileUtilityRequest(
        'req-import-settings-idea',
        'import-idea-closure',
        {
          request: {
            version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
            operationId: 'op-import-settings-idea',
            idempotencyKey: 'idem-import-settings-idea',
            expectedRevision: before.result.value.revision,
          },
          sourcePath: boardZipPath,
        },
      ))
      expect(imported.operation).toBe('import-idea-closure')
      expect(imported.result.ok).toBe(true)
      if (imported.operation !== 'import-idea-closure' || !imported.result.ok) return
      const importedTargetId = imported.result.value.targetIdeaId
      const after = await host.handle(createProfileUtilityRequest('req-h-settings-after', 'hydrate', {}))
      expect(after.operation).toBe('hydrate')
      if (after.operation !== 'hydrate' || !after.result.ok) return
      const importedIdea = after.result.value.ideas.find((i) => i.id === importedTargetId)
      expect(importedIdea?.settings).toEqual(extensibleSettings)
    } finally {
      await host.handle(createProfileUtilityRequest('req-close-settings-host', 'close', {}))
    }
  })

  it('enforces single-board export/import parity at the 16 MiB closure bound', async () => {
    const root = makeTempDir('eido-single-export-parity-')
    const dbPath = path.join(root, 'profile.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const boardZipPath = path.join(root, 'too-big.eido-board.zip')
    const fixture = createCompleteProfileFixture()
    const oversizedBytes = Buffer.alloc(17 * 1024 * 1024, 0x42)
    const dataUrl = `data:application/octet-stream;base64,${oversizedBytes.toString('base64')}`
    const activeId = fixture.snapshot.activeIdeaId
    const baseBoard = fixture.snapshot.boards[activeId]!
    const oversizedSeed = {
      ...fixture.snapshot,
      boards: {
        ...fixture.snapshot.boards,
        [activeId]: {
          ...baseBoard,
          cards: [
            ...baseBoard.cards,
            {
              id: 'card-oversized-export',
              kind: 'note' as const,
              position: { x: 0, y: 0 },
              blocks: [{ id: 'block-oversized-export', text: 'Oversized', kind: 'line' as const }],
              assets: [{
                id: 'asset-oversized-export',
                kind: 'image' as const,
                name: 'oversized.bin',
                mimeType: 'application/octet-stream',
                dataUrl,
                size: oversizedBytes.byteLength,
                createdAt: '2026-07-19T00:00:00.000Z',
              }],
            },
          ],
        },
      },
    }
    const acquired = acquireSqliteProfileOwner({ databasePath: dbPath, seed: oversizedSeed })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const exported = await coordinator.exportIdeaClosure({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-too-big',
        expectedRevision: oversizedSeed.revision,
        sourceIdeaId: activeId,
        destination: createProfilePortableZipDestination({
          archivePath: boardZipPath,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported).toMatchObject({ ok: false, code: 'idea-remap-too-large' })
      expect(existsSync(boardZipPath)).toBe(false)
    } finally {
      await coordinator.close()
    }
  })

  it('accounts for dual Mod serialization in the 128 MiB duplication capture budget', async () => {
    const root = makeTempDir('eido-mod-dual-budget-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    const activeId = fixture.snapshot.activeIdeaId
    const baseBoard = fixture.snapshot.boards[activeId]!
    const boardId = `board:${activeId}`
    const bigModText = 'M'.repeat(3 * 1024 * 1024)
    const modCards = []
    const extraInstances = []
    for (let idx = 0; idx < 12; idx += 1) {
      const baseMod = createSeedMod('switch', {
        title: `HEAVY MOD ${idx}`,
        createId: (role, ordinal) => `heavy-mod-${idx}-${role}-${ordinal}`,
      })
      const heavyMod = {
        ...baseMod,
        opaqueProvenance: { heavyPayload: bigModText },
      }
      const created = createDirectProfileModInstance({
        boardRecordId: boardId,
        cardId: `card-heavy-mod-${idx}`,
        instanceId: `mod-inst-heavy-${idx}`,
        createdAt: '2026-07-19T00:00:00.000Z',
        mod: heavyMod,
      })
      if (!created.ok) throw new Error('Failed to create heavy mod instance')
      extraInstances.push(created.value)
      modCards.push({
        id: `card-heavy-mod-${idx}`,
        kind: 'mod' as const,
        position: { x: idx * 30, y: 0 },
        blocks: [{ id: `block-heavy-mod-${idx}`, text: `Mod ${idx}`, kind: 'line' as const }],
        modV2: created.value.payload.mod,
      })
    }
    const modHeavySeed = {
      ...fixture.snapshot,
      boards: {
        ...fixture.snapshot.boards,
        [activeId]: {
          ...baseBoard,
          cards: [...baseBoard.cards, ...modCards],
        },
      },
      modInstances: [...fixture.snapshot.modInstances, ...extraInstances],
    }
    const acquired = acquireSqliteProfileOwner({ databasePath: dbPath, seed: modHeavySeed })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const dup = await coordinator.duplicateIdea({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-dup-heavy-mod',
        idempotencyKey: 'idem-dup-heavy-mod',
        expectedRevision: modHeavySeed.revision,
        sourceIdeaId: activeId,
      })
      expect(dup).toMatchObject({ ok: false, code: 'idea-remap-too-large' })
      const snap = await coordinator.snapshot()
      expect(snap.ok).toBe(true)
      if (!snap.ok) return
      expect(snap.value.revision).toBe(modHeavySeed.revision)
      expect(snap.value.ideas.length).toBe(modHeavySeed.ideas.length)
    } finally {
      await coordinator.close()
    }
  }, 90_000)

  it('refuses oversized full backup restore (>128 MiB hydrated) before touching live Profile', async () => {
    const root = makeTempDir('eido-restore-budget-')
    const sourceDbPath = path.join(root, 'source.sqlite')
    const targetDbPath = path.join(root, 'target.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const oversizedBackupZip = path.join(root, 'oversized-backup.eido.zip')
    const fixture = createCompleteProfileFixture()

    const blobBytes = Buffer.alloc(10 * 1024 * 1024, 0x43)
    const dataUrl = `data:application/octet-stream;base64,${blobBytes.toString('base64')}`
    const activeId = fixture.snapshot.activeIdeaId
    const baseBoard = fixture.snapshot.boards[activeId]!
    const heavyCards = Array.from({ length: 10 }, (_, idx) => ({
      id: `card-restore-heavy-${idx}`,
      kind: 'note' as const,
      position: { x: idx * 20, y: 0 },
      blocks: [{ id: `block-restore-heavy-${idx}`, text: `Asset ${idx}`, kind: 'line' as const }],
      assets: [{
        id: `asset-restore-heavy-${idx}`,
        kind: 'image' as const,
        name: `restore-heavy-${idx}.bin`,
        mimeType: 'application/octet-stream',
        dataUrl,
        size: blobBytes.byteLength,
        createdAt: '2026-07-19T00:00:00.000Z',
      }],
    }))
    const oversizedSourceSeed = {
      ...fixture.snapshot,
      boards: {
        ...fixture.snapshot.boards,
        [activeId]: {
          ...baseBoard,
          cards: [...baseBoard.cards, ...heavyCards],
        },
      },
    }
    const acquiredSource = acquireSqliteProfileOwner({ databasePath: sourceDbPath, seed: oversizedSourceSeed })
    expect(acquiredSource.ok).toBe(true)
    if (!acquiredSource.ok) return
    try {
      const exported = await acquiredSource.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-oversized-restore',
        expectedRevision: oversizedSourceSeed.revision,
        destination: createProfilePortableZipDestination({
          archivePath: oversizedBackupZip,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported.ok).toBe(true)
    } finally {
      await acquiredSource.value.close()
    }

    const acquiredTarget = acquireSqliteProfileOwner({ databasePath: targetDbPath, seed: fixture.snapshot })
    expect(acquiredTarget.ok).toBe(true)
    if (!acquiredTarget.ok) return
    const target = acquiredTarget.value
    try {
      const restored = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-oversized-rejected',
        idempotencyKey: 'idem-restore-oversized-rejected',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(oversizedBackupZip)),
      })
      expect(restored).toMatchObject({ ok: false, code: 'idea-remap-too-large' })
      const statusAfter = await target.status()
      expect(statusAfter.ok).toBe(true)
      const snapAfter = await target.snapshot()
      expect(snapAfter.ok).toBe(true)
      if (!snapAfter.ok) return
      expect(snapAfter.value.revision).toBe(fixture.snapshot.revision)
    } finally {
      await target.close()
    }
  })

  it('never collides with abandoned recovery generations after Start Fresh + older backup restore', async () => {
    const root = makeTempDir('eido-lineage-startfresh-')
    const dbPath = path.join(root, 'profile.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const backupA7 = path.join(root, 'backup-a7.eido.zip')
    const fixture = createCompleteProfileFixture()
    let tick = 1
    const nextNow = () => `2026-08-05T00:00:${String(tick++).padStart(2, '0')}.000Z`

    const makeRename = (snap: typeof fixture.snapshot, name: string, gen: number, at: string) => ({
      generation: gen,
      expectedRevision: snap.revision,
      clientTxnId: `txn-lin-${gen}`,
      idempotencyKey: `idem-lin-${gen}`,
      committedAt: at,
      context: { trustedActorId: 'actor:test-user', ordinaryNewIdeas: [] as const },
      projection: {
        projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
        profileId: snap.profileId,
        activeIdeaId: snap.activeIdeaId,
        ideas: snap.ideas.map((idea, idx) => (
          idx === 0 ? { ...idea, name, updatedAt: at } : idea
        )),
        boardReplacements: {},
        userModTemplates: snap.modTemplates
          .filter((t) => t.payload.provenance.kind === 'user')
          .map((t) => ({ templateId: t.recordId, mod: t.payload.mod })),
        profileSettings: snap.profileSettings.map((setting) => ({
          id: setting.id,
          recordVersion: setting.recordVersion,
          classification: 'portable-profile' as const,
          value: setting.value,
        })),
        newModOrigins: {},
      },
    })

    let abandonedA8Id = ''
    const acquired1 = acquireSqliteProfileOwner({ databasePath: dbPath, seed: fixture.snapshot, now: nextNow })
    expect(acquired1.ok).toBe(true)
    if (!acquired1.ok) return
    try {
      const exp = await acquired1.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-exp-a7',
        expectedRevision: fixture.snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath: backupA7,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exp.ok).toBe(true)
      const s0 = await acquired1.value.snapshot()
      expect(s0.ok).toBe(true)
      if (!s0.ok) return
      const e1 = await acquired1.value.commitGuiProjection(
        makeRename(s0.value, 'Abandoned Lineage A8', 1, '2026-08-05T00:01:00.000Z'),
      )
      expect(e1.ok).toBe(true)
      const rp = await acquired1.value.createRecoveryPoint()
      expect(rp.ok).toBe(true)
      if (!rp.ok) return
      expect(rp.value.revision).toBe(fixture.snapshot.revision + 1)
      abandonedA8Id = rp.value.id
    } finally {
      await acquired1.value.close()
    }

    writeFileSync(dbPath, Buffer.from('corrupt-for-start-fresh'))
    const freshSeed = {
      ...fixture.snapshot,
      profileId: 'profile-fresh-b',
      revision: 0,
      activeIdeaId: 'idea-fresh-b',
      ideas: [{
        id: 'idea-fresh-b',
        name: 'Fresh Board B',
        createdAt: '2026-08-05T00:01:30.000Z',
        updatedAt: '2026-08-05T00:01:30.000Z',
        lastOpenedAt: '2026-08-05T00:01:30.000Z',
      }],
      boards: {
        'idea-fresh-b': {
          version: 1 as const,
          updatedAt: '2026-08-05T00:01:30.000Z',
          cards: [],
          connections: [],
          outputs: [],
          runs: [],
        },
      },
      modTemplates: [],
      modInstances: [],
      agentEvents: [],
      migrationLedger: [],
      recoveryPoints: [],
    }
    const acquired2 = acquireSqliteProfileOwner({ databasePath: dbPath, seed: freshSeed, now: nextNow })
    expect(acquired2.ok).toBe(true)
    if (!acquired2.ok) return
    try {
      const started = await acquired2.value.startFresh()
      expect(started.ok).toBe(true)
      if (!started.ok) return
      expect(started.value.profileId).toBe('profile-fresh-b')
      expect(started.value.revision).toBe(0)

      const restored = await acquired2.value.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-a7-after-fresh',
        idempotencyKey: 'idem-restore-a7-after-fresh',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(backupA7)),
      })
      expect(restored.ok).toBe(true)
      if (!restored.ok) return
      expect(restored.value.revision).toBeGreaterThan(fixture.snapshot.revision + 1)

      const sAfter = await acquired2.value.snapshot()
      expect(sAfter.ok).toBe(true)
      if (!sAfter.ok) return
      const e2 = await acquired2.value.commitGuiProjection(
        makeRename(sAfter.value, 'New Lineage Post-Restore', 2, '2026-08-05T00:02:00.000Z'),
      )
      expect(e2.ok).toBe(true)
      const rp2 = await acquired2.value.createRecoveryPoint()
      expect(rp2.ok).toBe(true)
      if (!rp2.ok) return
      expect(rp2.value.id).not.toBe(abandonedA8Id)
      expect(rp2.value.revision).toBeGreaterThan(fixture.snapshot.revision + 1)
    } finally {
      await acquired2.value.close()
    }
  })

  it('re-verifies backups on close and refuses to let blob-damaged backups prune intact generations', async () => {
    const root = makeTempDir('eido-damaged-close-prune-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    let tick = 1
    const nextNow = () => `2026-08-06T00:00:${String(tick++).padStart(2, '0')}.000Z`

    const acquired = acquireSqliteProfileOwner({
      databasePath: dbPath,
      seed: fixture.snapshot,
      automaticRecoveryPoints: true,
      now: nextNow,
    })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    const point1 = await coordinator.createRecoveryPoint()
    expect(point1.ok).toBe(true)
    if (!point1.ok) {
      await coordinator.close()
      return
    }
    const point1DbPath = path.join(`${dbPath}.recovery`, 'generations', point1.value.id, 'profile.sqlite')
    const bytes = Buffer.from(readFileSync(point1DbPath))
    bytes[64] = bytes[64]! ^ 0xff
    writeFileSync(point1DbPath, bytes)

    await coordinator.close()

    const reopened = acquireSqliteProfileOwner({ databasePath: dbPath, now: nextNow })
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) return
    try {
      const inspected = await reopened.value.recover({ mode: 'inspect' })
      expect(inspected.ok).toBe(true)
      if (!inspected.ok || inspected.value.mode !== 'inspect') return
      expect(inspected.value.rejectedCandidateIds).toContain(point1.value.id)
      expect(inspected.value.candidates.length).toBeGreaterThanOrEqual(1)
      expect(inspected.value.candidates[0]!.id).not.toBe(point1.value.id)
      const intactBaselineId = inspected.value.candidates[0]!.id

      const makeMetaEdit = (snap: typeof fixture.snapshot, gen: number, at: string) => ({
        generation: gen,
        expectedRevision: snap.revision,
        clientTxnId: `txn-prune-blob-${gen}`,
        idempotencyKey: `idem-prune-blob-${gen}`,
        committedAt: at,
        context: { trustedActorId: 'actor:test-user', ordinaryNewIdeas: [] as const },
        projection: {
          projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
          profileId: snap.profileId,
          activeIdeaId: snap.activeIdeaId,
          ideas: snap.ideas.map((idea, idx) => (
            idx === 0 ? { ...idea, name: `Prune Test ${gen}`, updatedAt: at } : idea
          )),
          boardReplacements: {},
          userModTemplates: snap.modTemplates
            .filter((t) => t.payload.provenance.kind === 'user')
            .map((t) => ({ templateId: t.recordId, mod: t.payload.mod })),
          profileSettings: snap.profileSettings.map((setting) => ({
            id: setting.id,
            recordVersion: setting.recordVersion,
            classification: 'portable-profile' as const,
            value: setting.value,
          })),
          newModOrigins: {},
        },
      })

      const snapA = await reopened.value.snapshot()
      expect(snapA.ok).toBe(true)
      if (!snapA.ok) return
      expect((await reopened.value.commitGuiProjection(makeMetaEdit(snapA.value, 1, '2026-08-06T00:01:00.000Z'))).ok).toBe(true)
      const intact2 = await reopened.value.createRecoveryPoint()
      expect(intact2.ok).toBe(true)
      if (!intact2.ok) return

      const snapB = await reopened.value.snapshot()
      expect(snapB.ok).toBe(true)
      if (!snapB.ok) return
      expect((await reopened.value.commitGuiProjection(makeMetaEdit(snapB.value, 2, '2026-08-06T00:02:00.000Z'))).ok).toBe(true)
      const damagedGen = await reopened.value.createRecoveryPoint()
      expect(damagedGen.ok).toBe(true)
      if (!damagedGen.ok) return
      const genDir = path.join(`${dbPath}.recovery`, 'generations', damagedGen.value.id)
      const manifestPath = path.join(genDir, 'manifest.json')
      const completePath = path.join(genDir, 'complete.json')
      const manifestObj = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
      manifestObj.blobs = [{ sha256: 'f'.repeat(64), size: 12 }]
      const updatedManifestBytes = Buffer.from(JSON.stringify(manifestObj), 'utf8')
      writeFileSync(manifestPath, updatedManifestBytes)
      const completeObj = JSON.parse(readFileSync(completePath, 'utf8')) as Record<string, unknown>
      completeObj.manifestSha256 = createHash('sha256').update(updatedManifestBytes).digest('hex')
      writeFileSync(completePath, Buffer.from(JSON.stringify(completeObj), 'utf8'))

      const snapC = await reopened.value.snapshot()
      expect(snapC.ok).toBe(true)
      if (!snapC.ok) return
      expect((await reopened.value.commitGuiProjection(makeMetaEdit(snapC.value, 3, '2026-08-06T00:03:00.000Z'))).ok).toBe(true)
      const intact3 = await reopened.value.createRecoveryPoint()
      expect(intact3.ok).toBe(true)
      if (!intact3.ok) return

      expect(existsSync(path.join(`${dbPath}.recovery`, 'generations', intactBaselineId))).toBe(true)
      expect(existsSync(path.join(`${dbPath}.recovery`, 'generations', intact2.value.id))).toBe(true)
      expect(existsSync(path.join(`${dbPath}.recovery`, 'generations', intact3.value.id))).toBe(true)
    } finally {
      await reopened.value.close()
    }
  })

  it('preserves unopened canonical DB bytes in startup safety copy before any fence write on WAL-free damaged Profile', async () => {
    const root = makeTempDir('eido-copy-first-walfree-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()

    const acquired1 = acquireSqliteProfileOwner({ databasePath: dbPath, seed: fixture.snapshot })
    expect(acquired1.ok).toBe(true)
    if (!acquired1.ok) return
    await acquired1.value.close()

    const raw = openSqliteRuntime(dbPath)
    try {
      raw.transaction('write', (conn) => {
        conn.prepare('UPDATE profile_revisions SET commit_id = ?').run('corrupted-history-commit-id')
      })
      raw.checkpointFull()
    } finally {
      raw.close()
    }
    expect(existsSync(`${dbPath}-wal`)).toBe(false)
    const unopenedHash = createHash('sha256').update(readFileSync(dbPath)).digest('hex')

    const acquired2 = acquireSqliteProfileOwner({ databasePath: dbPath })
    expect(acquired2.ok).toBe(true)
    if (!acquired2.ok) return
    try {
      const status = await acquired2.value.status()
      expect(status.ok).toBe(false)
      const quarantineRoot = path.join(`${dbPath}.recovery`, 'quarantine')
      expect(existsSync(quarantineRoot)).toBe(true)
      const startupDirs = readdirSync(quarantineRoot).filter((name) => name.startsWith('startup-'))
      expect(startupDirs.length).toBeGreaterThanOrEqual(1)
      const safetyCopyDb = path.join(quarantineRoot, startupDirs[0]!, path.basename(dbPath))
      expect(existsSync(safetyCopyDb)).toBe(true)
      const safetyCopyHash = createHash('sha256').update(readFileSync(safetyCopyDb)).digest('hex')
      expect(safetyCopyHash).toBe(unopenedHash)
    } finally {
      await acquired2.value.close()
    }
  })

  it('rejects single-board closure JSON entries exceeding the 64 MiB import bound', async () => {
    const root = makeTempDir('eido-closure-json-bound-')
    const tempRoot = path.join(root, 'portable-tmp')
    const outZip = path.join(root, 'oversized-closure.eido-board.zip')

    await expect(writeProfileIdeaClosureZip({
      destination: createProfilePortableZipDestination({
        archivePath: outZip,
        operationTempRoot: tempRoot,
        overwrite: true,
      }),
      entries: [
        {
          path: PROFILE_IDEA_CLOSURE_ZIP_PATHS.manifest,
          content: {
            kind: 'bytes',
            bytes: new Uint8Array(PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS.maxManifestBytes + 1),
          },
        },
        {
          path: PROFILE_IDEA_CLOSURE_ZIP_PATHS.closure,
          content: { kind: 'bytes', bytes: new Uint8Array(16) },
        },
      ],
      openBlob: async function* () { },
    })).rejects.toBeInstanceOf(ProfilePortableArchiveError)
    expect(existsSync(outZip)).toBe(false)

    await expect(writeProfileIdeaClosureZip({
      destination: createProfilePortableZipDestination({
        archivePath: outZip,
        operationTempRoot: tempRoot,
        overwrite: true,
      }),
      entries: [
        {
          path: PROFILE_IDEA_CLOSURE_ZIP_PATHS.manifest,
          content: { kind: 'bytes', bytes: new Uint8Array(16) },
        },
        {
          path: PROFILE_IDEA_CLOSURE_ZIP_PATHS.closure,
          content: {
            kind: 'bytes',
            bytes: new Uint8Array(PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS.maxProfileBytes + 1),
          },
        },
      ],
      openBlob: async function* () { },
    })).rejects.toBeInstanceOf(ProfilePortableArchiveError)
    expect(existsSync(outZip)).toBe(false)

    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    const activeId = fixture.snapshot.activeIdeaId
    const baseBoard = fixture.snapshot.boards[activeId]!
    const hugeBlockText = 'J'.repeat(8 * 1024 * 1024)
    const hugeCards = Array.from({ length: 9 }, (_, idx) => ({
      id: `card-huge-json-${idx}`,
      kind: 'note' as const,
      position: { x: idx * 20, y: 0 },
      blocks: [{ id: `block-huge-json-${idx}`, text: hugeBlockText, kind: 'line' as const }],
    }))
    const hugeJsonSeed = {
      ...fixture.snapshot,
      boards: {
        ...fixture.snapshot.boards,
        [activeId]: {
          ...baseBoard,
          cards: [...baseBoard.cards, ...hugeCards],
        },
      },
    }
    const acquired = acquireSqliteProfileOwner({ databasePath: dbPath, seed: hugeJsonSeed })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    try {
      const exported = await acquired.value.exportIdeaClosure({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-huge-json',
        expectedRevision: hugeJsonSeed.revision,
        sourceIdeaId: activeId,
        destination: createProfilePortableZipDestination({
          archivePath: outZip,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported).toMatchObject({ ok: false, code: 'idea-remap-too-large' })
      expect(existsSync(outZip)).toBe(false)
    } finally {
      await acquired.value.close()
    }
  })

  it('refuses restore of a 65-level nested portable setting and exact-128-MiB rebase overflow before quarantine', async () => {
    const root = makeTempDir('eido-restore-depth-and-boundary-')
    const sourceDeepDb = path.join(root, 'source-deep.sqlite')
    const targetDb = path.join(root, 'target.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const deepZip = path.join(root, 'deep-setting.eido.zip')
    const fixture = createCompleteProfileFixture()

    let nested: Record<string, unknown> | string = 'leaf'
    for (let depth = 0; depth < 65; depth += 1) {
      nested = { n: nested }
    }
    const deepSeed = {
      ...fixture.snapshot,
      profileSettings: [
        ...fixture.snapshot.profileSettings,
        {
          id: 'setting-deep-65',
          recordVersion: 1 as const,
          classification: 'portable-profile' as const,
          value: nested as typeof fixture.snapshot.profileSettings[number]['value'],
        },
      ],
    }
    const acquiredDeep = acquireSqliteProfileOwner({ databasePath: sourceDeepDb, seed: deepSeed })
    expect(acquiredDeep.ok).toBe(true)
    if (!acquiredDeep.ok) return
    try {
      const exp = await acquiredDeep.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-deep',
        expectedRevision: deepSeed.revision,
        destination: createProfilePortableZipDestination({
          archivePath: deepZip,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exp.ok).toBe(true)
    } finally {
      await acquiredDeep.value.close()
    }

    const acquiredTarget = acquireSqliteProfileOwner({ databasePath: targetDb, seed: fixture.snapshot })
    expect(acquiredTarget.ok).toBe(true)
    if (!acquiredTarget.ok) return
    const target = acquiredTarget.value
    try {
      const rejectedDeep = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-deep',
        idempotencyKey: 'idem-restore-deep',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(deepZip)),
      })
      expect(rejectedDeep.ok).toBe(false)
      expect((await target.status()).ok).toBe(true)
      const snapAfterDeep = await target.snapshot()
      expect(snapAfterDeep.ok).toBe(true)
      if (!snapAfterDeep.ok) return
      expect(snapAfterDeep.value.revision).toBe(fixture.snapshot.revision)

      const { PROFILE_GUI_CAPTURE_MAX_BYTES } = await import('../src/persistence/profileGuiSaveScheduler')
      const { hydrateProfileLogicalDocument, projectProfileSnapshot } = await import('../src/persistence/profileLogicalProjection')
      const { hydrateProfileLogicalAsset, toProfileLogicalAssetPayload } = await import('../src/persistence/profileAssetKernel')
      const exactBlobBytes = Buffer.alloc(10 * 1024 * 1024, 0x45)
      const exactBlobDigest = createHash('sha256').update(exactBlobBytes).digest('hex')
      const exactDataUrl = `data:application/octet-stream;base64,${exactBlobBytes.toString('base64')}`
      const activeId = fixture.snapshot.activeIdeaId
      const baseBoard = fixture.snapshot.boards[activeId]!
      const assetCards = Array.from({ length: 9 }, (_, idx) => ({
        id: `card-exact-128m-${idx}`,
        kind: 'note' as const,
        position: { x: idx * 20, y: 0 },
        blocks: [{ id: `block-exact-128m-${idx}`, text: `Asset ${idx}`, kind: 'line' as const }],
        assets: [{
          id: `asset-exact-128m-${idx}`,
          kind: 'image' as const,
          name: `exact-${idx}.bin`,
          mimeType: 'application/octet-stream',
          dataUrl: exactDataUrl,
          size: exactBlobBytes.byteLength,
          createdAt: '2026-07-19T00:00:00.000Z',
        }],
      }))
      const padCard = {
        id: 'card-exact-128m-pad',
        kind: 'note' as const,
        position: { x: 200, y: 0 },
        blocks: [{ id: 'block-exact-128m-pad', text: '', kind: 'line' as const }],
      }
      const probeSeedRev9 = {
        ...fixture.snapshot,
        revision: 9,
        boards: {
          ...fixture.snapshot.boards,
          [activeId]: {
            ...baseBoard,
            cards: [...baseBoard.cards, ...assetCards, padCard],
          },
        },
      }
      const probeLogical = projectProfileSnapshot(
        probeSeedRev9,
        (asset) => toProfileLogicalAssetPayload(asset, exactBlobDigest),
        { validateLocalAssetBytes: false },
      )
      let base64Delta = 0
      const probePlaceholder = hydrateProfileLogicalDocument(
        probeLogical,
        (payload) => {
          base64Delta += 4 * Math.ceil(payload.size / 3)
          return hydrateProfileLogicalAsset(payload, `data:${payload.mimeType};base64,`)
        },
        { validateLocalAssetBytes: false },
      )
      const currentHydratedBytes = Buffer.byteLength(JSON.stringify(probePlaceholder), 'utf8') + base64Delta
      const padLength = PROFILE_GUI_CAPTURE_MAX_BYTES - currentHydratedBytes
      expect(padLength).toBeGreaterThan(0)
      const exactSeedRev9 = {
        ...probeSeedRev9,
        boards: {
          ...probeSeedRev9.boards,
          [activeId]: {
            ...probeSeedRev9.boards[activeId]!,
            cards: [
              ...baseBoard.cards,
              ...assetCards,
              {
                ...padCard,
                blocks: [{ id: 'block-exact-128m-pad', text: 'P'.repeat(padLength), kind: 'line' as const }],
              },
            ],
          },
        },
      }
      const exactSourceDb = path.join(root, 'source-exact-128m.sqlite')
      const exactZip = path.join(root, 'exact-128m-rev9.eido.zip')
      const acquiredExact = acquireSqliteProfileOwner({ databasePath: exactSourceDb, seed: exactSeedRev9 })
      expect(acquiredExact.ok).toBe(true)
      if (!acquiredExact.ok) return
      try {
        const expExact = await acquiredExact.value.exportPortable({
          version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
          operationId: 'op-export-exact-128m',
          expectedRevision: 9,
          destination: createProfilePortableZipDestination({
            archivePath: exactZip,
            operationTempRoot: tempRoot,
            overwrite: true,
          }),
        })
        expect(expExact.ok).toBe(true)
      } finally {
        await acquiredExact.value.close()
      }

      const rev10TargetDb = path.join(root, 'target-rev10.sqlite')
      const rev10Seed = { ...fixture.snapshot, revision: 10 }
      const acquiredRev10 = acquireSqliteProfileOwner({ databasePath: rev10TargetDb, seed: rev10Seed })
      expect(acquiredRev10.ok).toBe(true)
      if (!acquiredRev10.ok) return
      try {
        const rejectedRebase = await acquiredRev10.value.restorePortableBackup({
          version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
          operationId: 'op-restore-exact-rebase-overflow',
          idempotencyKey: 'idem-restore-exact-rebase-overflow',
          source: createProfilePortableArchiveSource(createProfilePortableZipSource(exactZip)),
        })
        expect(rejectedRebase).toMatchObject({ ok: false, code: 'idea-remap-too-large' })
        expect((await acquiredRev10.value.status()).ok).toBe(true)
        const rev10Snap = await acquiredRev10.value.snapshot()
        expect(rev10Snap.ok).toBe(true)
        if (!rev10Snap.ok) return
        expect(rev10Snap.value.revision).toBe(10)
      } finally {
        await acquiredRev10.value.close()
      }
    } finally {
      await target.close()
    }
  })

  it('fails closed without touching live Profile if a retained recovery manifest throws EBUSY during restore', async () => {
    const root = makeTempDir('eido-ebusy-manifest-')
    const sourceDb = path.join(root, 'source.sqlite')
    const targetDb = path.join(root, 'target.sqlite')
    const tempRoot = path.join(root, 'portable-tmp')
    const backupZip = path.join(root, 'backup.eido.zip')
    const fixture = createCompleteProfileFixture()

    const acquiredSource = acquireSqliteProfileOwner({ databasePath: sourceDb, seed: fixture.snapshot })
    expect(acquiredSource.ok).toBe(true)
    if (!acquiredSource.ok) return
    try {
      const exp = await acquiredSource.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-ebusy',
        expectedRevision: fixture.snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath: backupZip,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exp.ok).toBe(true)
    } finally {
      await acquiredSource.value.close()
    }

    let injectEbusy = false
    const acquiredTarget = acquireSqliteProfileOwner({
      databasePath: targetDb,
      seed: fixture.snapshot,
      recoveryTestHooks: {
        onReadRetainedManifest() {
          if (injectEbusy) {
            const err = new Error('EBUSY: resource busy or locked') as Error & { code?: string }
            err.code = 'EBUSY'
            throw err
          }
        },
      },
    })
    expect(acquiredTarget.ok).toBe(true)
    if (!acquiredTarget.ok) return
    const target = acquiredTarget.value
    try {
      const rp = await target.createRecoveryPoint()
      expect(rp.ok).toBe(true)

      injectEbusy = true
      const attempted = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-ebusy',
        idempotencyKey: 'idem-restore-ebusy',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(backupZip)),
      })
      expect(attempted).toMatchObject({ ok: false, code: 'busy' })

      injectEbusy = false
      const statusAfter = await target.status()
      expect(statusAfter.ok).toBe(true)
      const snapAfter = await target.snapshot()
      expect(snapAfter.ok).toBe(true)
      if (!snapAfter.ok) return
      expect(snapAfter.value.revision).toBe(fixture.snapshot.revision)

      const oldGenDir = path.join(`${targetDb}.recovery`, 'generations', 'revision-1-corrupt-old')
      mkdirSync(oldGenDir, { recursive: true })
      writeFileSync(path.join(oldGenDir, 'manifest.json'), '{"format":"legacy-v0","broken":true')
      writeFileSync(path.join(oldGenDir, 'complete.json'), '{"format":"legacy-v0"}')

      const restoredDespiteCorruptManifest = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-despite-corrupt-manifest',
        idempotencyKey: 'idem-restore-despite-corrupt-manifest',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(backupZip)),
      })
      expect(restoredDespiteCorruptManifest.ok).toBe(true)
    } finally {
      await target.close()
    }
  })

  it('rejects a recovery generation whose SQLite DB has reachable assets but resealed empty manifest.blobs', async () => {
    const root = makeTempDir('eido-empty-manifest-blobs-')
    const dbPath = path.join(root, 'profile.sqlite')
    const fixture = createCompleteProfileFixture()
    let tick = 1
    const nextNow = () => `2026-08-07T00:00:${String(tick++).padStart(2, '0')}.000Z`

    const acquired = acquireSqliteProfileOwner({ databasePath: dbPath, seed: fixture.snapshot, now: nextNow })
    expect(acquired.ok).toBe(true)
    if (!acquired.ok) return
    const coordinator = acquired.value
    try {
      const rp1 = await coordinator.createRecoveryPoint()
      expect(rp1.ok).toBe(true)
      if (!rp1.ok) return

      const genDir = path.join(`${dbPath}.recovery`, 'generations', rp1.value.id)
      const manifestPath = path.join(genDir, 'manifest.json')
      const completePath = path.join(genDir, 'complete.json')
      const manifestObj = JSON.parse(readFileSync(manifestPath, 'utf8')) as { blobs: unknown[] }
      expect(manifestObj.blobs.length).toBeGreaterThanOrEqual(2)
      manifestObj.blobs = []
      const tamperedManifestBytes = Buffer.from(JSON.stringify(manifestObj), 'utf8')
      writeFileSync(manifestPath, tamperedManifestBytes)
      const completeObj = JSON.parse(readFileSync(completePath, 'utf8')) as Record<string, unknown>
      completeObj.manifestSha256 = createHash('sha256').update(tamperedManifestBytes).digest('hex')
      writeFileSync(completePath, Buffer.from(JSON.stringify(completeObj), 'utf8'))

      const rp2 = await coordinator.createRecoveryPoint()
      expect(rp2.ok).toBe(true)
      if (!rp2.ok) return
      expect(rp2.value.id).not.toBe(rp1.value.id)

      const inspected = await coordinator.recover({ mode: 'inspect' })
      expect(inspected.ok).toBe(true)
      if (!inspected.ok || inspected.value.mode !== 'inspect') return
      expect(inspected.value.rejectedCandidateIds).toContain(rp1.value.id)
      expect(inspected.value.candidates.map((c) => c.id)).toContain(rp2.value.id)
    } finally {
      await coordinator.close()
    }
  })

  it('refuses 60-level nested portable settings and renderer-hydration-duplicated 128 MiB overflows before quarantine', async () => {
    const root = makeTempDir('eido-r4-high2-')
    const tempRoot = path.join(root, 'portable-tmp')
    const fixture = createCompleteProfileFixture()

    const { captureProfileGuiInertJson } = await import('../src/persistence/profileGuiSaveScheduler')
    let nested60: Record<string, unknown> | string = 'leaf'
    for (let level = 0; level < 60; level += 1) {
      nested60 = { n: nested60 }
    }
    const deep60Snapshot = {
      ...fixture.snapshot,
      profileSettings: [
        ...fixture.snapshot.profileSettings,
        {
          id: 'setting-deep-60-envelope',
          recordVersion: 1 as const,
          classification: 'portable-profile' as const,
          value: nested60 as typeof fixture.snapshot.profileSettings[number]['value'],
        },
      ],
    }
    expect(() => captureProfileGuiInertJson(deep60Snapshot, '$profileSnapshot')).not.toThrow()
    expect(() => captureProfileGuiInertJson({
      version: 1,
      kind: 'response',
      requestId: 'req-1',
      operation: 'hydrate',
      result: { ok: true, value: deep60Snapshot },
    }, '$profileUtilityChildMessage')).toThrow(/64-level/)

    const deep60SourceDb = path.join(root, 'source-deep60.sqlite')
    const deep60Zip = path.join(root, 'deep-60-envelope.eido.zip')
    const acquiredDeep60 = acquireSqliteProfileOwner({ databasePath: deep60SourceDb, seed: deep60Snapshot })
    expect(acquiredDeep60.ok).toBe(true)
    if (!acquiredDeep60.ok) return
    try {
      const exp = await acquiredDeep60.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-deep-60',
        expectedRevision: deep60Snapshot.revision,
        destination: createProfilePortableZipDestination({
          archivePath: deep60Zip,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exp.ok).toBe(true)
    } finally {
      await acquiredDeep60.value.close()
    }

    const targetDb = path.join(root, 'target-r4-high2.sqlite')
    const acquiredTarget = acquireSqliteProfileOwner({ databasePath: targetDb, seed: fixture.snapshot })
    expect(acquiredTarget.ok).toBe(true)
    if (!acquiredTarget.ok) return
    const target = acquiredTarget.value
    try {
      const rejected60 = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-deep-60-envelope',
        idempotencyKey: 'idem-restore-deep-60-envelope',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(deep60Zip)),
      })
      expect(rejected60).toMatchObject({ ok: false, code: 'invalid' })
      expect((await target.status()).ok).toBe(true)
      const snapAfter60 = await target.snapshot()
      expect(snapAfter60.ok).toBe(true)
      if (!snapAfter60.ok) return
      expect(snapAfter60.value.revision).toBe(fixture.snapshot.revision)

      const blob10MiB = Buffer.alloc(10 * 1024 * 1024, 0x52)
      const blob10DataUrl = `data:application/octet-stream;base64,${blob10MiB.toString('base64')}`
      const activeId = fixture.snapshot.activeIdeaId
      const baseBoard = fixture.snapshot.boards[activeId]!
      const nineAssetCards = Array.from({ length: 9 }, (_, idx) => ({
        id: `card-dup-hydr-${idx}`,
        kind: 'note' as const,
        position: { x: idx * 20, y: 0 },
        blocks: [{ id: `block-dup-hydr-${idx}`, text: `Asset ${idx}`, kind: 'line' as const }],
        assets: [{
          id: `asset-dup-hydr-${idx}`,
          kind: 'image' as const,
          name: `asset-${idx}.bin`,
          mimeType: 'application/octet-stream',
          dataUrl: blob10DataUrl,
          size: blob10MiB.byteLength,
          createdAt: '2026-07-19T00:00:00.000Z',
        }],
      }))
      const fiveMiBSettings = 'S'.repeat(5 * 1024 * 1024)
      const dupHydrationSnapshot = {
        ...fixture.snapshot,
        ideas: fixture.snapshot.ideas.map((idea) => (
          idea.id === activeId
            ? { ...idea, settings: { schemaVersion: 1 as const, settings: { blob: fiveMiBSettings } } }
            : idea
        )),
        boards: {
          ...fixture.snapshot.boards,
          [activeId]: {
            ...baseBoard,
            cards: [...baseBoard.cards, ...nineAssetCards],
          },
        },
      }
      const dupSourceDb = path.join(root, 'source-dup-hydr.sqlite')
      const dupZip = path.join(root, 'dup-hydration-overflow.eido.zip')
      const acquiredDup = acquireSqliteProfileOwner({ databasePath: dupSourceDb, seed: dupHydrationSnapshot })
      expect(acquiredDup.ok).toBe(true)
      if (!acquiredDup.ok) return
      try {
        const expDup = await acquiredDup.value.exportPortable({
          version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
          operationId: 'op-export-dup-hydr',
          expectedRevision: dupHydrationSnapshot.revision,
          destination: createProfilePortableZipDestination({
            archivePath: dupZip,
            operationTempRoot: tempRoot,
            overwrite: true,
          }),
        })
        expect(expDup.ok).toBe(true)
      } finally {
        await acquiredDup.value.close()
      }

      const rejectedDup = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-dup-hydration-overflow',
        idempotencyKey: 'idem-restore-dup-hydration-overflow',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(dupZip)),
      })
      expect(rejectedDup).toMatchObject({ ok: false, code: 'idea-remap-too-large' })
      expect((await target.status()).ok).toBe(true)
      const snapAfterDup = await target.snapshot()
      expect(snapAfterDup.ok).toBe(true)
      if (!snapAfterDup.ok) return
      expect(snapAfterDup.value.revision).toBe(fixture.snapshot.revision)
    } finally {
      await target.close()
    }
  })

  it('fails closed without touching live Profile when generationsRoot throws EBUSY or EACCES during restore', async () => {
    const { cpSync } = await import('node:fs')
    const root = makeTempDir('eido-r4-high3-genroot-')
    const tempRoot = path.join(root, 'portable-tmp')
    const fixtureA = createCompleteProfileFixture()
    const profileASeed = {
      ...fixtureA.snapshot,
      revision: 9,
    }
    const profileBSeed = {
      ...fixtureA.snapshot,
      profileId: 'profile-lineage-b',
      revision: 0,
      activeIdeaId: 'idea-b-root',
      ideas: [{
        id: 'idea-b-root',
        name: 'Profile B Board',
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:00:00.000Z',
        lastOpenedAt: '2026-08-01T00:00:00.000Z',
      }],
      boards: {
        'idea-b-root': {
          version: 1 as const,
          cards: [],
          connections: [],
          outputs: [],
          runs: [],
          updatedAt: '2026-08-01T00:00:00.000Z',
        },
      },
      modTemplates: [],
      modInstances: [],
      profileSettings: [],
      agentEvents: [],
      migrationLedger: [],
      recoveryPoints: [],
    }

    const sourceADb = path.join(root, 'source-a.sqlite')
    const archiveAZip = path.join(root, 'archive-a-rev9.eido.zip')
    const acquiredA = acquireSqliteProfileOwner({ databasePath: sourceADb, seed: profileASeed })
    expect(acquiredA.ok).toBe(true)
    if (!acquiredA.ok) return
    try {
      const rpA = await acquiredA.value.createRecoveryPoint()
      expect(rpA.ok).toBe(true)
      const exported = await acquiredA.value.exportPortable({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-export-a-rev9',
        expectedRevision: 9,
        destination: createProfilePortableZipDestination({
          archivePath: archiveAZip,
          operationTempRoot: tempRoot,
          overwrite: true,
        }),
      })
      expect(exported.ok).toBe(true)
    } finally {
      await acquiredA.value.close()
    }

    const targetDb = path.join(root, 'target-lineage.sqlite')
    let injectedGenerationsErrorCode: 'EBUSY' | 'EACCES' | null = null
    const acquiredTarget = acquireSqliteProfileOwner({
      databasePath: targetDb,
      seed: profileBSeed,
      recoveryTestHooks: {
        onReadGenerationsRoot() {
          if (injectedGenerationsErrorCode) {
            const err = new Error(`${injectedGenerationsErrorCode}: generationsRoot inaccessible`) as Error & {
              code?: string
            }
            err.code = injectedGenerationsErrorCode
            throw err
          }
        },
      },
    })
    expect(acquiredTarget.ok).toBe(true)
    if (!acquiredTarget.ok) return
    const target = acquiredTarget.value
    try {
      expect(await target.status()).toEqual(expect.objectContaining({ ok: true }))
      cpSync(
        path.join(`${sourceADb}.recovery`, 'generations'),
        path.join(`${targetDb}.recovery`, 'generations'),
        { recursive: true },
      )

      injectedGenerationsErrorCode = 'EBUSY'
      const blockedByEbusy = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-a-ebusy-genroot',
        idempotencyKey: 'idem-restore-a-ebusy-genroot',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(archiveAZip)),
      })
      expect(blockedByEbusy).toMatchObject({ ok: false, code: 'busy' })

      injectedGenerationsErrorCode = 'EACCES'
      const blockedByEacces = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-a-eacces-genroot',
        idempotencyKey: 'idem-restore-a-eacces-genroot',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(archiveAZip)),
      })
      expect(blockedByEacces).toMatchObject({ ok: false, code: 'busy' })

      injectedGenerationsErrorCode = null
      expect(await target.status()).toMatchObject({ ok: true })
      const snapStillB = await target.snapshot()
      expect(snapStillB.ok).toBe(true)
      if (!snapStillB.ok) return
      expect(snapStillB.value.profileId).toBe(profileBSeed.profileId)
      expect(snapStillB.value.revision).toBe(0)

      const restoredA = await target.restorePortableBackup({
        version: PROFILE_PORTABLE_LIFECYCLE_VERSION,
        operationId: 'op-restore-a-after-recovery',
        idempotencyKey: 'idem-restore-a-after-recovery',
        source: createProfilePortableArchiveSource(createProfilePortableZipSource(archiveAZip)),
      })
      expect(restoredA.ok).toBe(true)
      if (!restoredA.ok) return
      expect(restoredA.value.profileId).toBe(profileASeed.profileId)
      expect(restoredA.value.revision).toBe(10)
    } finally {
      await target.close()
    }
  })
})
