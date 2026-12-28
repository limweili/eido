import {
  closeSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProductionProfileSeed } from './profileUtilityHost'
import {
  acquireSqliteProfileOwner,
  type SqliteProfileOwnerCoordinator,
  type SqliteProfileOwnerCoordinatorOptions,
} from './sqliteProfileOwnerCoordinator'
import { openSqliteRuntime, withSqliteRuntime } from './sqliteRuntime'

const roots: string[] = []
const owners: SqliteProfileOwnerCoordinator[] = []
const lockedFolders = vi.hoisted(() => new Set<string>())
const unreadableFolders = vi.hoisted(() => new Set<string>())
const positionedReads = vi.hoisted(() => ({
  longest: Infinity,
  whenDone: undefined as ((count: number) => void) | undefined,
}))

vi.mock('./windowsFsRetry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./windowsFsRetry')>()
  return {
    ...actual,
    rmPathResilientSync: (...[target, options]: Parameters<typeof actual.rmPathResilientSync>) => {
      if (lockedFolders.has(path.basename(target))) throw new Error('synthetic locked folder')
      actual.rmPathResilientSync(target, options)
    },
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readdirSync: (...[target, options]: Parameters<typeof actual.readdirSync>) => {
      if (unreadableFolders.has(path.basename(String(target)))) throw new Error('synthetic unreadable folder')
      return actual.readdirSync(target, options)
    },
    readSync: (
      descriptor: number,
      bytes: NodeJS.ArrayBufferView,
      offset: number,
      length: number,
      position: number | null,
    ) => {
      if (position === null) return actual.readSync(descriptor, bytes, offset, length, position)
      const allowed = Math.min(length, positionedReads.longest)
      const count = actual.readSync(descriptor, bytes, offset, allowed, position)
      positionedReads.whenDone?.(count)
      return count
    },
  }
})

afterEach(async () => {
  lockedFolders.clear()
  unreadableFolders.clear()
  positionedReads.longest = Infinity
  positionedReads.whenDone = undefined
  await Promise.allSettled(owners.splice(0).map((owner) => owner.close()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('startup copies left by an interrupted open', () => {
  it('are removed by the next healthy open when the Profile did not change', async () => {
    const databasePath = await closedProfile()
    const first = interruptOpen(databasePath)
    const second = interruptOpen(databasePath)
    expect(startupCopies(databasePath)).toEqual([first, second].sort())

    const owner = open(databasePath)

    expect(startupCopies(databasePath)).toEqual([])
    expect(await owner.status()).toMatchObject({ ok: true, value: { revision: 0 } })
  })

  it('are removed when the copy was cut short', async () => {
    const databasePath = await closedProfile()
    const half = Math.floor(statSync(databasePath).size / 131_072) * 65_536
    truncateSync(copyFile(databasePath, interruptOpen(databasePath)), half)
    const reserved = copyFile(databasePath, interruptOpen(databasePath))
    const size = statSync(reserved).size
    truncateSync(reserved, half)
    truncateSync(reserved, size)
    rmSync(copyFile(databasePath, interruptOpen(databasePath)))

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([])
  })

  it('stay when one block differs from the Profile', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    const file = openSync(copyFile(databasePath, left), 'r+')
    writeSync(file, 'only here', statSync(databasePath).size - 100)
    closeSync(file)

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([left])
  })

  it.each([
    ['other bytes', Buffer.from('only here')],
    ['an emptied page', Buffer.alloc(4_096)],
  ])('stay when each read returns only a part of a block and the copy holds %s', async (_content, bytes) => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    const file = openSync(copyFile(databasePath, left), 'r+')
    writeSync(file, bytes, 0, bytes.length, 8_192)
    closeSync(file)
    expect(readFileSync(copyFile(databasePath, left)).equals(readFileSync(databasePath))).toBe(false)
    positionedReads.longest = 4_096

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([left])
  })

  it.each([
    ['compared bytes are overwritten', (location: string) => {
      const file = openSync(location, 'r+')
      writeSync(file, 'only here', 8_192)
      closeSync(file)
    }],
    ['bytes are added at the end', (location: string) => writeFileSync(location, 'only here', { flag: 'a' })],
    ['a file is added', (location: string) => writeFileSync(`${location}-wal`, 'only here')],
  ])('stay when %s during the comparison', async (_change, changeCopy) => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    positionedReads.whenDone = (count) => {
      if (count > 0) return
      positionedReads.whenDone = undefined
      changeCopy(copyFile(databasePath, left))
    }

    open(databasePath)

    expect(positionedReads.whenDone).toBeUndefined()
    expect(startupCopies(databasePath)).toEqual([left])
  })

  it('stay when reads end before the end of the file', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    positionedReads.longest = 0

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([left])
  })

  it('are removed when each read returns only a part of a block', async () => {
    const databasePath = await closedProfile()
    interruptOpen(databasePath)
    positionedReads.longest = 1_000

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([])
  })

  it('stay when they are longer than the Profile', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    writeFileSync(copyFile(databasePath, left), readFileSync(databasePath).subarray(-65_536), { flag: 'a' })

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([left])
  })

  it('stay when they hold saved changes that the Profile does not have', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    writeFileSync(`${copyFile(databasePath, left)}-wal`, 'changes that were not merged')

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([left])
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
    linkSync(copyFile(databasePath, linkedFile), path.join(path.dirname(databasePath), 'second-name.sqlite'))

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([linkedFile, linkedFolder].sort())
    expect(existsSync(path.join(elsewhere, path.basename(databasePath)))).toBe(true)
  })

  it('leave every other folder alone', async () => {
    const databasePath = await closedProfile()
    const preserved = path.join(quarantine(databasePath), 'start-fresh-earlier-profile')
    mkdirSync(preserved, { recursive: true })
    cpSync(databasePath, path.join(preserved, path.basename(databasePath)))

    open(databasePath)

    expect(existsSync(path.join(preserved, path.basename(databasePath)))).toBe(true)
  })

  it('do not stop the open when they cannot be removed', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    lockedFolders.add(left)

    const owner = open(databasePath)

    expect(await owner.status()).toMatchObject({ ok: true, value: { revision: 0 } })
    expect(startupCopies(databasePath)).toEqual([left])
  })

  it('do not stop the open when their list cannot be read', async () => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    unreadableFolders.add('quarantine')

    const owner = open(databasePath)
    unreadableFolders.clear()

    expect(await owner.status()).toMatchObject({ ok: true, value: { revision: 0 } })
    expect(startupCopies(databasePath)).toEqual([left])
  })

  it('are still removed when others cannot be compared or removed', async () => {
    const databasePath = await closedProfile()
    for (let count = 0; count < 4; count += 1) interruptOpen(databasePath)
    const [locked, unreadable] = readdirSync(quarantine(databasePath))
    lockedFolders.add(locked!)
    rmSync(copyFile(databasePath, unreadable!))
    mkdirSync(copyFile(databasePath, unreadable!))

    open(databasePath)

    expect(startupCopies(databasePath)).toEqual([locked, unreadable].sort())
  })
})

describe('every startup copy stays when the open is not proven healthy', () => {
  it.each([
    ['the Profile is damaged', (databasePath: string) => {
      change(databasePath, 'UPDATE profile_meta SET profile_version = 0')
    }],
    ['the Profile is damaged and moved to another device', (databasePath: string) => {
      change(databasePath, "UPDATE profile_revisions SET commit_id = 'damaged'")
      change(`${databasePath}.owner.sqlite`, "UPDATE profile_owner_generation SET profile_device = '1'")
    }],
    ['a newer revision was saved before', (databasePath: string) => {
      change(`${databasePath}.owner.sqlite`, 'UPDATE profile_recovery_state SET revision_high_water = 9')
    }],
    ['a restore did not finish', (databasePath: string) => {
      change(`${databasePath}.owner.sqlite`, `
INSERT INTO profile_recovery_operations
VALUES ('operation', 'candidate', 0, 0, 1, 'operation-quarantine', 'reserved', '2026-01-01T00:00:00.000Z', NULL)`)
    }],
  ])('because %s', async (_reason, prepare) => {
    const databasePath = await closedProfile()
    const left = interruptOpen(databasePath)
    prepare(databasePath)

    const acquired = acquireSqliteProfileOwner({ databasePath })
    if (acquired.ok) {
      owners.push(acquired.value)
      expect(await acquired.value.status()).toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })
    }

    const kept = startupCopies(databasePath)
    expect(kept).toContain(left)
    expect(kept).toHaveLength(2)
  })
})

async function closedProfile(): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-startup-copies-'))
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

function change(location: string, sql: string): void {
  withSqliteRuntime(openSqliteRuntime, location, (runtime) => { runtime.exec(sql) })
}

function copyFile(databasePath: string, copyId: string): string {
  return path.join(quarantine(databasePath), copyId, path.basename(databasePath))
}

function startupCopies(databasePath: string): string[] {
  if (!existsSync(quarantine(databasePath))) return []
  return readdirSync(quarantine(databasePath)).filter((name) => name.startsWith('startup-')).sort()
}

function quarantine(databasePath: string): string {
  return path.join(`${databasePath}.recovery`, 'quarantine')
}
