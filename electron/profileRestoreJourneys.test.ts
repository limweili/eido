import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOTES_020 as NOTES, useProfile020, type OpenedProfile } from './fixtures/profile020'

const { filesFrom020, open } = useProfile020()

describe('Profiles, copies and backups written by Eido 0.2.0', () => {
  it('opens the Profile with everything in it', async () => {
    const eido = await open(filesFrom020())
    expect(eido.state).toBe('ready')
    expect(await eido.notes()).toEqual(NOTES)
    expect(await eido.assetCount()).toBeGreaterThan(0)
  })

  it('lists every earlier copy and restores each of them', async () => {
    const eido = await open(filesFrom020())
    const copies = await eido.copies()
    expect(copies.map(({ createdAt }) => createdAt.slice(0, 10)))
      .toEqual(['2026-03-03', '2026-03-02', '2026-03-01'])
    for (const [index, copy] of copies.entries()) {
      await eido.ok('restore-recovery', { candidateId: copy.id })
      expect(await eido.notes()).toEqual(NOTES.slice(0, 3 - index))
      expect(await eido.assetCount()).toBeGreaterThan(0)
    }
  })

  it('restores an earlier copy when the Profile itself is damaged', async () => {
    const root = filesFrom020()
    writeFileSync(path.join(root, 'profile.sqlite'), 'damaged')
    const eido = await open(root)
    expect(eido.state).toBe('recovery-required')
    await eido.ok('restore-recovery', { candidateId: (await eido.copies())[0]!.id })
    expect(await eido.notes()).toEqual(NOTES)
  })

  it.each([['healthy', false], ['damaged', true]])(
    'restores the backup file over a %s Profile',
    async (_state, damaged) => {
      const root = filesFrom020()
      if (damaged) writeFileSync(path.join(root, 'profile.sqlite'), 'damaged')
      const eido = await open(root)
      expect(eido.state).toBe(damaged ? 'recovery-required' : 'ready')
      await eido.restoreBackup(root)
      expect(await eido.notes()).toEqual(NOTES.slice(0, 2))
      expect(await eido.assetCount()).toBeGreaterThan(0)
    },
  )
})

it('changes nothing when the copy made before restoring a backup file fails', async () => {
  const root = filesFrom020()
  let full = false
  const eido = await open(root, {
    afterGenerationFilesFlushed: () => { if (full) throw new Error('synthetic full disk') },
  })
  await eido.restoreCopyFrom('2026-03-01')
  full = true
  await expect(eido.restoreBackup(root)).rejects.toThrow('restore-portable-backup failed')
  expect(await eido.notes()).toEqual(NOTES.slice(0, 1))
  full = false
  await eido.restoreBackup(root)
  expect(await eido.notes()).toEqual(NOTES.slice(0, 2))
})

describe('a restore that does not finish', () => {
  const steps = ['afterReservationBeforeQuarantine', 'afterQuarantineBeforePromotion'] as const
  const crashSteps = [...steps, 'afterPromotionBeforeReopen'] as const
  const choices: [string, (eido: OpenedProfile, root: string) => Promise<void>, string[]][] = [
    ['the same copy', async (eido) => eido.restoreCopyFrom('2026-03-01'), NOTES.slice(0, 1)],
    ['another copy', async (eido) => eido.restoreCopyFrom('2026-03-02'), NOTES.slice(0, 2)],
    ['the latest Boards', async (eido) => {
      await eido.ok('restore-recovery', { candidateId: (await eido.copies())[0]!.id })
    }, NOTES],
    ['a backup file', async (eido, root) => eido.restoreBackup(root), NOTES.slice(0, 2)],
    ['starting fresh', async (eido) => { await eido.ok('start-fresh', {}) }, []],
  ]

  it.each(steps)('leaves the open Boards as they were when it fails at %s', async (step) => {
    const root = filesFrom020()
    const eido = await open(root, failOnce(step))
    await expect(eido.restoreCopyFrom('2026-03-01')).rejects.toThrow('internal')
    expect(await eido.notes()).toEqual(NOTES)
    await eido.restoreCopyFrom('2026-03-01')
    expect(await eido.notes()).toEqual(NOTES.slice(0, 1))
    await eido.close()
    expect((await open(root)).state).toBe('ready')
  })

  it.each(crashSteps.flatMap((step) => choices.map(([name, choose, notes]) => [step, name, choose, notes] as const)))(
    'after a crash at %s, the repair screen can still use %s',
    async (step, _name, choose, notes) => {
      const root = filesFrom020()
      const crashed = await open(root, { ...failOnce(step), beforeRestoreRollback: () => { throw new Error('crash') } })
      await expect(crashed.restoreCopyFrom('2026-03-01')).rejects.toThrow('corrupt-or-recovery-required')
      await crashed.close()

      const reopened = await open(root)
      expect(reopened.state).toBe('recovery-required')
      await choose(reopened, root)
      expect(await notesOrNone(reopened)).toEqual(notes)
      await reopened.close()
      const again = await open(root)
      expect(again.state).toBe('ready')
      expect(await notesOrNone(again)).toEqual(notes)
    },
  )

  it('never undoes a restore whose copy is already in place', async () => {
    const root = filesFrom020()
    const eido = await open(root, failOnce('afterPromotionBeforeReopen'))
    await expect(eido.restoreCopyFrom('2026-03-01')).rejects.toThrow('corrupt-or-recovery-required')
    await eido.restoreCopyFrom('2026-03-01')
    expect(await eido.notes()).toEqual(NOTES.slice(0, 1))
    await eido.close()
    const again = await open(root)
    expect(again.state).toBe('ready')
    await again.restoreCopyFrom('2026-03-03')
    expect(await again.notes()).toEqual(NOTES)
  })

  it.each(choices)('after a failure on the repair screen, it can still use %s', async (_name, choose, notes) => {
    const root = filesFrom020()
    writeFileSync(path.join(root, 'profile.sqlite'), 'damaged')
    const eido = await open(root, failOnce('afterQuarantineBeforePromotion'))
    expect(eido.state).toBe('recovery-required')
    const before = await eido.currentRevision()
    await expect(eido.restoreCopyFrom('2026-03-01')).rejects.toThrow('corrupt-or-recovery-required')
    expect(await eido.currentRevision()).toBe(before)
    await choose(eido, root)
    expect(await notesOrNone(eido)).toEqual(notes)
  })
})

function failOnce(
  step: 'afterReservationBeforeQuarantine' | 'afterQuarantineBeforePromotion' | 'afterPromotionBeforeReopen',
) {
  let failed = false
  return {
    [step]: () => {
      if (failed) return
      failed = true
      throw new Error('synthetic full disk')
    },
  }
}

async function notesOrNone(eido: OpenedProfile): Promise<string[]> {
  return eido.notes().catch(() => [])
}

it('keeps the Boards from before a backup file was restored', async () => {
  const root = filesFrom020()
  const first = await open(root)
  await first.restoreBackup(root)
  await first.close()
  for (let session = 0; session < 4; session += 1) {
    const eido = await open(root)
    await eido.ok('restore-recovery', { candidateId: (await eido.copies())[0]!.id })
    await eido.close()
  }
  const last = await open(root)
  await last.restoreCopyFrom('2026-03-03')
  expect(await last.notes()).toEqual(NOTES)
})
