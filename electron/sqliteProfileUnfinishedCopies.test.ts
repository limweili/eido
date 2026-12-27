import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createProductionProfileSeed } from './profileUtilityHost'
import {
  acquireSqliteProfileOwner,
  type SqliteProfileOwnerCoordinator,
  type SqliteProfileOwnerCoordinatorOptions,
} from './sqliteProfileOwnerCoordinator'
import { openSqliteExclusiveRuntime, openSqliteRuntime, withSqliteRuntime } from './sqliteRuntime'

const roots: string[] = []
const owners: SqliteProfileOwnerCoordinator[] = []

afterEach(async () => {
  await Promise.allSettled(owners.splice(0).map((owner) => owner.close()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('copies left by an open that did not finish', () => {
  it('are removed by the next healthy open', async () => {
    const databasePath = await closedProfile()
    const first = interruptOpen(databasePath)
    const second = interruptOpen(databasePath)
    expect(startupCopies(databasePath)).toEqual([first, second].sort())

    const owner = open(databasePath)

    expect(startupCopies(databasePath)).toEqual([])
    expect(await owner.status()).toMatchObject({ ok: true, value: { revision: 0 } })
    expect(await unfinishedRecords(databasePath, owner)).toEqual([])
  })

  it('stay while another process owns the Profile', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    let during: string[] = []
    let rival: ReturnType<typeof acquireSqliteProfileOwner> | undefined

    open(databasePath, {
      openProfileRuntime: (location) => {
        rival ??= acquireSqliteProfileOwner({ databasePath })
        during = startupCopies(databasePath)
        return openSqliteRuntime(location)
      },
    })

    expect(rival).toMatchObject({ ok: false, code: 'busy' })
    expect(during).toContain(left)
    expect(during).toHaveLength(2)
  })

  it('stay when no record proves that they are unfinished', async () => {
    const databasePath = await closedProfile()
    const unknown = path.join(quarantine(databasePath), 'startup-from-an-older-version')
    mkdirSync(unknown, { recursive: true })
    cpSync(databasePath, path.join(unknown, path.basename(databasePath)))

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual(['startup-from-an-older-version'])
  })

  it('stay when they hold a file that an open never writes', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    const added = path.join(quarantine(databasePath), left, 'my-notes.txt')
    writeFileSync(added, 'keep me')

    open(databasePath)

    expect(readFileSync(added, 'utf8')).toBe('keep me')
    expect(startupCopies(databasePath)).toEqual([left])
  })

  it('stay when they are linked to another place', async () => {
    const databasePath = await closedProfile()
    const linkedFile = interruptOpen(databasePath)
    const linkedFolder = interruptOpen(databasePath)
    const elsewhere = path.join(path.dirname(databasePath), 'elsewhere')
    const folder = path.join(quarantine(databasePath), linkedFolder)
    renameSync(folder, elsewhere)
    symlinkSync(elsewhere, folder, 'junction')
    linkSync(
      path.join(quarantine(databasePath), linkedFile, path.basename(databasePath)),
      path.join(path.dirname(databasePath), 'second-name.sqlite'),
    )

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([linkedFile, linkedFolder].sort())
    expect(existsSync(path.join(elsewhere, path.basename(databasePath)))).toBe(true)
  })

  it('stay when a record names a folder that is not a startup copy', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    const preserved = 'operation-earlier-profile'
    renameSync(path.join(quarantine(databasePath), left), path.join(quarantine(databasePath), preserved))
    withSqliteRuntime(openSqliteRuntime, `${databasePath}.owner.sqlite`, (runtime) => {
      runtime.prepare('UPDATE profile_unfinished_copies SET copy_id = ?').run(preserved)
    })

    open(databasePath)

    expect(existsSync(path.join(quarantine(databasePath), preserved, path.basename(databasePath)))).toBe(true)
  })

  it('stay for good once an open found damage', async () => {
    const databasePath = await closedProfile()
    const good = interruptOpen(databasePath)
    const restore = damage(databasePath)

    const damaged = open(databasePath)
    expect(await damaged.status()).toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })
    await damaged.close()
    const kept = startupCopies(databasePath)
    expect(kept).toHaveLength(2)
    expect(kept).toContain(good)

    restore()
    const healthy = open(databasePath)
    expect(await healthy.status()).toMatchObject({ ok: true })
    expect(startupCopies(databasePath)).toEqual(kept)
  })

  it('stay when the Profile file was replaced since they were made', async () => {
    const databasePath = await closedProfile()
    const good = interruptOpen(databasePath)
    withSqliteRuntime(openSqliteRuntime, `${databasePath}.owner.sqlite`, (runtime) => {
      runtime.prepare("UPDATE profile_unfinished_copies SET source_file = '1:1'").run()
    })

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([good])
  })

  it('are not left when the copy itself fails', async () => {
    const databasePath = await closedProfile()
    mkdirSync(`${databasePath}-wal`)

    expect(acquireSqliteProfileOwner({ databasePath })).toMatchObject({ ok: false })

    expect(startupCopies(databasePath)).toEqual([])
  })
})

describe('recovery copies that did not finish', () => {
  it('are removed by the next healthy open, and finished ones stay', async () => {
    const databasePath = await closedProfile()
    const first = open(databasePath, { createRecoveryCandidateId: () => 'finished' })
    expect(await first.createRecoveryPoint()).toMatchObject({ ok: true })
    await first.close()
    const finished = path.join(generations(databasePath), 'finished')
    rmSync(path.join(finished, 'manifest.json'))
    const second = open(databasePath, {
      createRecoveryCandidateId: () => 'unfinished',
      recoveryTestHooks: {
        afterGenerationFilesFlushed: () => { throw new Error('synthetic crash before completion') },
      },
    })
    expect(await second.createRecoveryPoint()).toMatchObject({ ok: false })
    await second.close()
    expect(readdirSync(generations(databasePath)).sort()).toEqual(['finished', 'unfinished'])

    const owner = open(databasePath)

    expect(readdirSync(generations(databasePath))).toEqual(['finished'])
    expect(readdirSync(finished).sort()).toEqual(['complete.json', 'profile.sqlite'])
    expect(await unfinishedRecords(databasePath, owner)).toEqual([])
  })
})

async function closedProfile(): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-unfinished-copies-'))
  roots.push(root)
  const databasePath = path.join(root, 'profile.sqlite')
  const owner = open(databasePath, { seed: createProductionProfileSeed() })
  await owner.close()
  return databasePath
}

function open(
  databasePath: string,
  extra: Partial<SqliteProfileOwnerCoordinatorOptions> = {},
): SqliteProfileOwnerCoordinator {
  const acquired = acquireSqliteProfileOwner({ databasePath, ...extra })
  if (!acquired.ok) throw new Error(acquired.message)
  owners.push(acquired.value)
  return acquired.value
}

function interruptOpen(databasePath: string): string {
  const before = new Set(startupCopies(databasePath))
  const acquired = acquireSqliteProfileOwner({
    databasePath,
    openProfileRuntime: () => { throw Object.assign(new Error('interrupted'), { code: 'ERR_SQLITE_BUSY' }) },
  })
  expect(acquired).toMatchObject({ ok: false, code: 'busy' })
  const left = startupCopies(databasePath).filter((name) => !before.has(name))
  expect(left).toHaveLength(1)
  return left[0]!
}

function damage(databasePath: string): () => void {
  const write = (version: number) => withSqliteRuntime(openSqliteRuntime, databasePath, (runtime) => {
    runtime.exec(`UPDATE profile_meta SET profile_version = ${version}`)
  })
  write(0)
  return () => write(1)
}

async function unfinishedRecords(
  databasePath: string,
  owner: SqliteProfileOwnerCoordinator,
): Promise<unknown[]> {
  await owner.close()
  return withSqliteRuntime(openSqliteExclusiveRuntime, `${databasePath}.owner.sqlite`, (runtime) => (
    runtime.prepare('SELECT * FROM profile_unfinished_copies').all()
  ))
}

function startupCopies(databasePath: string): string[] {
  if (!existsSync(quarantine(databasePath))) return []
  return readdirSync(quarantine(databasePath)).filter((name) => name.startsWith('startup-')).sort()
}

function quarantine(databasePath: string): string {
  return path.join(`${databasePath}.recovery`, 'quarantine')
}

function generations(databasePath: string): string {
  return path.join(`${databasePath}.recovery`, 'generations')
}
