import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Card } from '../src/graph/types'
import {
  isUnavailableAsset,
  readUnreadable,
  recoveredCardText,
  unreadableCard,
  type UnreadableRecord,
} from '../src/graph/unreadable'
import {
  closeProfilePortableZipSource,
  createProfilePortableZipDestination,
  createProfilePortableZipSource,
  observeProfilePortableZip,
  PROFILE_IDEA_CLOSURE_ZIP_PATHS,
  writeProfileIdeaClosureZip,
} from './profilePortableZip'
import { openSqliteRuntime } from './sqliteRuntime'
import { NOTES_020 as NOTES, useProfile020, type OpenedProfile, type ProfileFiles } from './fixtures/profile020'

const { filesFrom020, filesIn, open, profileFrom } = useProfile020()

const UNREADABLE_CARD_KIND = `UPDATE profile_records
  SET payload_json = json_set(payload_json, '$.kind', 'hologram') WHERE record_id = ?`

const SLOW_DISK_MS = 90_000

describe('one unreadable record', () => {
  const kinds = savedRecords(filesFrom020()).filter(({ kind }) => (
    kind !== 'profile' && kind !== 'compatibility-state'
  ))
  const oneOfEach = kinds.filter((record, index) => (
    kinds.findIndex(({ kind, card }) => kind === record.kind && card === record.card) === index
  ))

  it.each(oneOfEach.flatMap(({ kind, id }) => [
    [kind, id, 'text that is not JSON', "payload_json = '{' || payload_json"],
    [kind, id, 'a field from a newer version', "payload_json = json_set(payload_json, '$.fromNewerVersion', 'kept')"],
    [kind, id, 'content of the wrong shape', "payload_json = json_object('saved', json(payload_json))"],
  ] as const))('%s %s with %s stays on disk and every Board opens', async (kind, id, _what, change) => {
    const root = filesFrom020()
    const before = await contentOf(root)
    const [original] = edit(root, `UPDATE profile_records SET ${change} WHERE kind = ? AND record_id = ?`, kind, id)

    const eido = await open(root)
    expect(eido.state).toBe('ready')
    const after = await eido.hydrate()
    expect(after.ideas.map((idea) => idea.id)).toEqual(['idea-main', 'idea-second'])
    for (const [ideaId, board] of Object.entries(after.boards)) {
      expect(board.cards.map((card) => card.id).sort()).toEqual(before[ideaId]!.map((card) => card.id).sort())
      const changed = board.cards.filter((card) => (
        JSON.stringify(card) !== JSON.stringify(before[ideaId]!.find((other) => other.id === card.id))
      ))
      expect(changed.length).toBeLessThanOrEqual(1)
    }
    const keptNow = (snapshot: typeof after) => keptRecords(snapshot)
      .filter((record) => record.recordId === id && record.kind === kind)
    const kept = keptNow(after)
    const holders = Object.values(after.boards).flatMap((board) => [
      ...board.cards.map((card) => unreadableCard(card)), readUnreadable(board.settings),
    ]).filter((content) => content !== undefined)
    expect(holders.every(({ records }) => records.some((record) => record.recordId === id && record.kind === kind)))
      .toBe(true)
    if (holders.length > 0 && !after.boards['idea-main']!.cards.concat(after.boards['idea-second']!.cards).some(unreadableCard)) {
      expect(keptRecords(after)).toHaveLength(kind === 'highlight-tag' ? 2 : 1)
    }
    const content = kept[0] ? kept[0].unparsed ?? JSON.stringify(kept[0].payload) : contentOnDisk(root, kind, id)
    expect(contentIn(content)).toEqual(contentIn(original!))

    await eido.saveBoard((board) => ({ ...board, cards: [...board.cards, note('written after')] }))
    await eido.close()
    const again = await open(root)
    expect(again.state).toBe('ready')
    expect((await again.board()).cards.some((card) => card.id === 'written after')).toBe(true)
    expect(keptNow(await again.hydrate())).toEqual(kept)
  })
})

describe('a card this version does not know', () => {
  it('keeps its place, its group, its connections and its readable text', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-note')
    const eido = await open(root)
    const board = await eido.board()
    const card = board.cards.find(({ id }) => id === 'card-note')!
    expect(unreadableCard(card)).toMatchObject({ reason: 'unsupported' })
    expect(card.groupId).toBe('card-group')
    expect(recoveredCardText(card)).toContain('Synthetic source note')
    expect(board.connections.some((connection) => connection.from.cardId === 'card-note')).toBe(true)
  })

  it('still holds the cards inside it when it was a group', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-group')
    const { cards } = await (await open(root)).board()
    expect(unreadableCard(cards.find(({ id }) => id === 'card-group')!)).toBeDefined()
    expect(cards.find(({ id }) => id === 'card-note')).toMatchObject({ groupId: 'card-group' })
    expect(unreadableCard(cards.find(({ id }) => id === 'card-note')!)).toBeUndefined()
  })

  it('comes back by itself, where it is now, once a version can read it', async () => {
    const root = filesFrom020()
    const before = (await contentOf(root))['idea-main']!.find(({ id }) => id === 'card-note')!
    edit(root, UNREADABLE_CARD_KIND, 'card-note')
    const older = await open(root)
    await older.saveBoard((board) => ({
      ...board,
      cards: board.cards.map((card) => (card.id === 'card-note' ? { ...card, position: { x: 777, y: 888 } } : card)),
    }))
    await older.close()
    editKept(root, 'card-note', (record) => ({
      ...record, payload: { ...(record.payload as object), kind: 'note' },
    }))

    const newer = await open(root)
    expect(newer.state).toBe('ready')
    const card = (await newer.board()).cards.find(({ id }) => id === 'card-note')!
    expect(card).toEqual({ ...before, position: { x: 777, y: 888 } })
    expect(keptRecords(await newer.hydrate())).toEqual([])
    await newer.saveBoard((board) => ({ ...board, cards: [...board.cards, note('written after')] }))
    await newer.close()
    expect((await open(root)).state).toBe('ready')
  })

  it('keeps what an older version wrote in its place, before and after it comes back', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-note')
    await (await open(root)).close()
    withDatabase(root, (database) => {
      const row = database.prepare("SELECT * FROM profile_records WHERE record_id = 'card-note'").get()!
      const card = JSON.parse(String(row.payload_json))
      database.prepare("UPDATE profile_records SET payload_json = ? WHERE record_id = 'card-note'")
        .run(JSON.stringify({ ...card, title: 'Renamed in 0.2.0' }))
      const block = {
        ...row, record_id: 'written-block', kind: 'block', parent_id: 'card-note', ordinal: 0,
        payload_json: JSON.stringify({ id: 'written-block', kind: 'line', text: 'Written in 0.2.0' }),
      }
      const columns = Object.keys(block)
      database.prepare(`INSERT INTO profile_records (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .run(...Object.values(block) as string[])
    })
    const texts = (cards: readonly Card[]) => cards.flatMap(({ blocks }) => blocks.map(({ text }) => text))
    const between = await open(root)
    const board = await between.board()
    expect(texts(board.cards)).toContain('Written in 0.2.0')
    expect(unreadableCard(board.cards.find(({ id }) => id === 'card-note')!)).toBeDefined()
    await between.close()

    editKept(root, 'card-note', (record) => ({ ...record, payload: { ...(record.payload as object), kind: 'note' } }))
    const { cards } = await (await open(root)).board()
    expect(texts(cards)).toEqual(expect.arrayContaining(['Written in 0.2.0', 'Synthetic source note']))
    expect(cards.find(({ id }) => id === 'card-note')).toMatchObject({ title: 'Renamed in 0.2.0', kind: 'note' })
  })

  it('keeps its pictures in view and in a backup when its own data is broken', async () => {
    const root = filesFrom020()
    edit(root, "UPDATE profile_records SET payload_json = '{' || payload_json WHERE record_id = ?", 'card-note')
    const eido = await open(root)
    const unavailable = async (profile: OpenedProfile) => (await profile.board()).cards
      .find(({ id }) => id === 'card-note')!.assets!.map(isUnavailableAsset)
    expect(await unavailable(eido)).toEqual([false])
    expect(await backUp(eido, root)).toMatchObject({ missingFiles: 0 })
    await eido.close()
    rmSync(pictures(root)[0]!)
    const again = await open(root)
    expect(await unavailable(again)).toEqual([true])
    await restoreOwnBackup(again, root)
    expect(await unavailable(again)).toEqual([false])
  }, SLOW_DISK_MS)

  describe('that can be read again', () => {
    let readableAgain: ProfileFiles

    beforeAll(async () => {
      const root = filesFrom020()
      edit(root, UNREADABLE_CARD_KIND, 'card-note')
      const first = await open(root)
      await first.saveBoard((board) => ({ ...board, cards: [...board.cards, note('written before')] }))
      await first.close()
      editKept(root, 'card-note', (record) => ({ ...record, payload: { ...(record.payload as object), kind: 'note' } }))
      readableAgain = filesIn(root)
    }, SLOW_DISK_MS)

    it.each([
      'afterStartFreshReservation',
      'afterStartFreshQuarantine',
      'afterStartFreshStageBeforePromotion',
      'afterStartFreshPromotionBeforeReopen',
    ] as const)('leaves the Boards open and unchanged when bringing it back fails at %s', async (step) => {
      const root = profileFrom(readableAgain)
      const inode = () => lstatSync(path.join(root, 'profile.sqlite')).ino
      const before = inode()

      let failures = 0
      const failing = await open(root, { [step]: () => { failures += 1; throw new Error('disk full') } })
      expect(failures).toBe(1)
      expect(failing.state).toBe('ready')
      expect(inode()).toBe(before)
      expect(unreadableCard((await failing.board()).cards.find(({ id }) => id === 'card-note')!)).toBeDefined()
      await failing.saveBoard((board) => ({ ...board, cards: [...board.cards, note('written after')] }))
      await failing.close()

      const { cards } = await (await open(root)).board()
      expect(unreadableCard(cards.find(({ id }) => id === 'card-note')!)).toBeUndefined()
      expect(cards.map(({ id }) => id)).toEqual(expect.arrayContaining(['written before', 'written after']))
    })

    it.each([
      'afterStartFreshQuarantine',
      'afterStartFreshStageBeforePromotion',
      'afterStartFreshPromotionBeforeReopen',
    ] as const)('opens at the next start when a failure at %s could not be recorded', async (step) => {
      const root = profileFrom(readableAgain)
      const inode = () => lstatSync(path.join(root, 'profile.sqlite')).ino
      const before = inode()
      const inOwnerFile = (sql: string) => {
        const owner = new DatabaseSync(path.join(root, 'profile.sqlite.owner.sqlite'))
        owner.exec(sql)
        owner.close()
      }
      inOwnerFile(`CREATE TRIGGER refuse BEFORE DELETE ON profile_start_fresh_operations
        BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
      const failing = await open(root, { [step]: () => { throw new Error('disk full') } })
      expect(failing.state).not.toBe('ready')
      await failing.close()
      expect(inode()).toBe(before)

      inOwnerFile('DROP TRIGGER refuse')
      const again = await open(root)
      expect(again.state).toBe('ready')
      const { cards } = await again.board()
      expect(unreadableCard(cards.find(({ id }) => id === 'card-note')!)).toBeUndefined()
      expect(cards.map(({ id }) => id)).toContain('written before')
    })
  })

  it('moves nothing when its replacement cannot be written', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-note')
    await (await open(root)).close()
    editKept(root, 'card-note', (record) => ({ ...record, payload: { ...(record.payload as object), kind: 'note' } }))
    let refused = 0
    let moved = false
    const eido = await open(root, { afterStartFreshQuarantine: () => { moved = true } }, {
      openProfileRuntime: (file) => {
        if (file.endsWith('.stage')) {
          refused += 1
          throw new Error('disk full')
        }
        return openSqliteRuntime(file)
      },
    })
    expect(refused).toBe(1)
    expect(moved).toBe(false)
    expect(eido.state).toBe('ready')
  })

  it('keeps a picture an older version added in its place when it comes back', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-title')
    const eido = await open(root)
    await eido.saveBoard((board) => {
      const picture = board.cards.find(({ id }) => id === 'card-note')!.assets![0]!
      return {
        ...board,
        cards: board.cards.map((card) => card.id === 'card-title'
          ? { ...card, assets: [{ ...picture, id: 'added-picture' }] } : card),
      }
    })
    await eido.close()
    editKept(root, 'card-title', (record) => ({ ...record, payload: { ...(record.payload as object), kind: 'note' } }))
    const card = (await (await open(root)).board()).cards.find(({ id }) => id === 'card-title')!
    expect(unreadableCard(card)).toBeUndefined()
    expect(card.assets!.map(({ id }) => id)).toEqual(['added-picture'])
  })

  it('is gone only when it is removed, and nothing else goes with it', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-title')
    const eido = await open(root)
    await eido.saveBoard((board) => ({ ...board, cards: board.cards.filter(({ id }) => id !== 'card-title') }))
    await eido.close()
    const again = await open(root)
    expect((await again.board()).cards.some(({ id }) => id === 'card-title')).toBe(false)
    expect(keptRecords(await again.hydrate())).toEqual([])
    expect(await again.notes()).toEqual(NOTES)
  })

  it('keeps a connection until it is removed from the Board, and then it stays gone', async () => {
    const root = filesFrom020()
    edit(root, "UPDATE profile_records SET payload_json = '{' || payload_json WHERE record_id = ?", 'connection-mod-ask')
    const eido = await open(root)
    expect(readUnreadable((await eido.board()).settings)!.records.map(({ recordId }) => recordId)).toEqual(['connection-mod-ask'])
    await eido.saveBoard(({ settings: _settings, ...board }) => board)
    await eido.close()
    const again = await open(root)
    expect(keptRecords(await again.hydrate())).toEqual([])
    expect(await again.notes()).toEqual(NOTES)
  })

  it('shows that an answer is unreadable instead of an empty card', async () => {
    const root = filesFrom020()
    edit(root, "UPDATE profile_records SET payload_json = '{' || payload_json WHERE record_id = ?", 'output-result')
    const card = (await (await open(root)).board()).cards.find(({ id }) => id === 'card-result')!
    expect(unreadableCard(card)!.records.map(({ kind }) => kind)).toEqual(expect.arrayContaining(['output', 'output-version']))
    expect(recoveredCardText(card)).toContain('Synthetic result')
  })

  it('comes back in every copy of it, each with its own parts', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-title')
    const eido = await open(root)
    await eido.saveBoard((board) => ({
      ...board,
      cards: [...board.cards, {
        ...board.cards.find(({ id }) => id === 'card-title')!, id: 'copied-title', position: { x: 9, y: 9 },
      }],
    }))
    await eido.ok('duplicate-idea', {
      request: {
        version: 1,
        operationId: 'copy-board',
        idempotencyKey: 'copy-board',
        expectedRevision: await eido.currentRevision(),
        sourceIdeaId: 'idea-main',
        name: 'Copied Board',
      },
    })
    await eido.close()
    editKept(root, 'card-title', (record) => ({ ...record, payload: { ...(record.payload as object), kind: 'title' } }))
    const again = await open(root)
    expect(again.state).toBe('ready')
    const { boards } = await again.hydrate()
    const titles = Object.values(boards).flatMap((board) => board.cards)
      .filter((card) => card.blocks[0]?.text === 'Synthetic title')
    expect(titles).toHaveLength(4)
    expect(titles.every((card) => card.kind === 'title')).toBe(true)
    expect(new Set(titles.flatMap((card) => [card.id, card.blocks[0]!.id])).size).toBe(8)
    expect(keptRecords(await again.hydrate())).toEqual([])
  })

  it('can be read about but not edited from the command line', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-note')
    edit(root, "UPDATE profile_records SET payload_json = '{' WHERE record_id = ?", 'connection-mod-ask')
    const eido = await open(root)
    const { items } = await eido.ok('query', {
      request: { recordKinds: ['board', 'card'], limit: 50, byteLimit: 262_144 },
    }) as { items: { recordId: string; payload: { meta?: unknown } }[] }
    expect(items.find(({ recordId }) => recordId === 'card-note')!.payload.meta)
      .toEqual({ unreadable: { reason: 'unsupported' } })
    expect(JSON.stringify(items)).not.toContain('hologram')
    expect(JSON.stringify(items)).not.toContain('connection-mod-ask')
    const run = async (name: string, payload: object) => eido.ok('apply-agent-command-batch', {
      transport: 'cli',
      actor: { client: 'eido-test', sessionId: 'session' },
      request: {
        version: 1,
        schemaVersion: 1,
        expectedRevision: await eido.currentRevision(),
        idempotencyKey: name,
        dryRun: false,
        commands: [{ version: 1, id: 'command', name, payload: { ideaId: 'idea-main', ...payload } }],
      },
    } as never)
    await expect(run('card.update-content', { cardId: 'card-note', body: 'changed' })).rejects.toThrow('capability-denied')
    await expect(run('card.set-identity', { card: { cardId: 'card-note' }, identity: null })).rejects.toThrow('capability-denied')
    await run('card.delete', { cardId: 'card-note' })
    expect((await eido.board()).cards.some(({ id }) => id === 'card-note')).toBe(false)
    const history = await eido.ok('query', { request: { recordKinds: ['intent-event'], limit: 50, byteLimit: 262_144 } })
    expect(JSON.stringify(history)).toContain('card.deleted')
    expect(JSON.stringify(history)).not.toContain('hologram')
  })

  it('can be many cards at once', async () => {
    const root = filesFrom020()
    for (const id of ['card-note', 'card-ask', 'card-result', 'card-mod', 'card-second']) edit(root, UNREADABLE_CARD_KIND, id)
    const eido = await open(root)
    const snapshot = await eido.hydrate()
    expect(Object.values(snapshot.boards).flatMap((board) => board.cards).filter(unreadableCard).map(({ id }) => id).sort())
      .toEqual(['card-ask', 'card-mod', 'card-note', 'card-result', 'card-second'])
    expect(await eido.notes()).toEqual(NOTES)
  })

  it('does not stop earlier copies from being restored', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-title')
    const first = await open(root)
    await first.saveBoard((board) => ({ ...board, cards: [...board.cards, note('after damage')] }))
    await first.close()
    const eido = await open(root)
    const [latest, ...older] = await eido.copies()
    await eido.ok('restore-recovery', { candidateId: older.at(-1)!.id })
    expect(keptRecords(await eido.hydrate())).toEqual([])
    await eido.ok('restore-recovery', { candidateId: latest!.id })
    const { cards } = await eido.board()
    expect(cards.some(({ id }) => id === 'after damage')).toBe(true)
    expect(unreadableCard(cards.find(({ id }) => id === 'card-title')!)).toBeDefined()
  })

  it('goes into a backup file and comes out of it unchanged', async () => {
    const root = filesFrom020()
    edit(root, UNREADABLE_CARD_KIND, 'card-title')
    const eido = await open(root)
    const kept = keptRecords(await eido.hydrate())
    await backUp(eido, root)
    await eido.saveBoard((board) => ({ ...board, cards: [] , connections: [], outputs: [], runs: [], highlights: [] }))
    await restoreOwnBackup(eido, root)
    expect(keptRecords(await eido.hydrate())).toEqual(kept)
    expect(await eido.notes()).toEqual(NOTES)
  })
})

describe('a picture whose file is damaged or missing', () => {
  const damages: [string, (file: string) => void][] = [
    ['changed', (file) => { const bytes = readFileSync(file); bytes[0]! ^= 1; writeFileSync(file, bytes) }],
    ['emptied', (file) => writeFileSync(file, '')],
    ['missing', (file) => rmSync(file)],
  ]

  it.each(damages)('costs only that picture when it is %s', async (_state, damage) => {
    const root = filesFrom020()
    const before = await contentOf(root)
    const [picture] = pictures(root)
    const intact = readFileSync(picture!)
    damage(picture!)

    const eido = await open(root)
    expect(eido.state).toBe('ready')
    const { cards } = await eido.board()
    expect(cards.flatMap((card) => card.assets ?? []).map(isUnavailableAsset)).toEqual([true])
    const withoutPictures = (list: readonly Card[]) => list.map(({ assets: _assets, ...card }) => card)
    expect(withoutPictures(cards)).toEqual(withoutPictures(before['idea-main']!))

    await eido.saveBoard((board) => ({ ...board, cards: [...board.cards, note('written after')] }))
    await eido.close()
    writeFileSync(picture!, intact)
    const again = await open(root)
    expect((await again.board()).cards.find(({ id }) => id === 'card-note')!.assets)
      .toEqual(before['idea-main']!.find(({ id }) => id === 'card-note')!.assets)
  })

  it.each(damages)('does not block earlier copies when it is %s', async (_state, damage) => {
    const root = filesFrom020()
    damage(pictures(root)[0]!)
    const eido = await open(root)
    expect(await eido.copies()).toHaveLength(3)
    await eido.restoreCopyFrom('2026-03-01')
    expect(await eido.notes()).toEqual(NOTES.slice(0, 1))
    await eido.restoreCopyFrom('2026-03-03')
    expect(await eido.notes()).toEqual(NOTES)
  })

  it.each(damages)('is repaired by a backup file that has it when it is %s', async (_state, damage) => {
    const root = filesFrom020()
    damage(pictures(root)[0]!)
    const eido = await open(root)
    await eido.restoreBackup(root)
    expect((await eido.board()).cards.flatMap((card) => card.assets ?? []).map(isUnavailableAsset)).toEqual([false])
  })

  it.each(damages)('is left out of a new backup, which still restores, when it is %s', async (_state, damage) => {
    const root = filesFrom020()
    damage(pictures(root)[0]!)
    const eido = await open(root)
    expect(await backUp(eido, root)).toMatchObject({ missingFiles: 1 })
    await eido.saveBoard((board) => ({ ...board, cards: [...board.cards, note('after the backup')] }))
    await restoreOwnBackup(eido, root)
    const { cards } = await eido.board()
    expect(cards.some(({ id }) => id === 'after the backup')).toBe(false)
    expect(cards.flatMap((card) => card.assets ?? []).map(isUnavailableAsset)).toEqual([true])
  })

  it('does not stop one Board from being exported and imported', async () => {
    const root = filesFrom020()
    const eido = await open(root)
    await eido.close()
    rmSync(pictures(root)[0]!)
    const damaged = await open(root)
    const destinationPath = path.join(root, 'board.zip')
    const exported = await damaged.ok('export-idea-closure', {
      request: {
        version: 1, operationId: 'export-board', expectedRevision: await damaged.currentRevision(), sourceIdeaId: 'idea-main',
      },
      destinationPath,
    })
    expect(exported).toMatchObject({ missingFiles: 1 })
    await damaged.ok('import-idea-closure', {
      request: {
        version: 1,
        operationId: 'import-board',
        idempotencyKey: 'import-board',
        expectedRevision: await damaged.currentRevision(),
        name: 'Imported',
      },
      sourcePath: destinationPath,
    } as never)
    const { ideas, boards } = await damaged.hydrate()
    const imported = boards[ideas.find(({ name }) => name === 'Imported')!.id]!
    expect(imported.cards.flatMap((card) => card.assets ?? []).map(isUnavailableAsset)).toEqual([true])
  })
})

it('refuses an exported Board that lost a file it says it has', async () => {
  const root = filesFrom020()
  const eido = await open(root)
  const whole = path.join(root, 'board.zip')
  await eido.ok('export-idea-closure', {
    request: {
      version: 1, operationId: 'export-board', expectedRevision: await eido.currentRevision(), sourceIdeaId: 'idea-main',
    },
    destinationPath: whole,
  })
  const source = createProfilePortableZipSource(whole)
  const { entries } = await observeProfilePortableZip(source)
  const kept = entries.filter((entry) => !entry.path.startsWith(PROFILE_IDEA_CLOSURE_ZIP_PATHS.blobPrefix))
  expect(kept.length).toBeLessThan(entries.length)
  const cut = path.join(root, 'cut.zip')
  mkdirSync(path.join(root, 'cut'))
  await writeProfileIdeaClosureZip({
    destination: createProfilePortableZipDestination({ archivePath: cut, operationTempRoot: path.join(root, 'cut') }),
    entries: await Promise.all(kept.map(async (entry) => ({
      path: entry.path, content: { kind: 'bytes' as const, bytes: await entry.readBytes(Number(entry.size)) },
    }))),
    openBlob: () => { throw new Error('This archive has no files') },
  })
  closeProfilePortableZipSource(source)
  await expect(eido.ok('import-idea-closure', {
    request: {
      version: 1, operationId: 'import-cut', idempotencyKey: 'import-cut',
      expectedRevision: await eido.currentRevision(), name: 'Imported',
    },
    sourcePath: cut,
  } as never)).rejects.toThrow('import-idea-closure failed')
  expect((await eido.hydrate()).ideas).toHaveLength(2)
})

it('lets a card with a missing picture be copied', async () => {
  const root = filesFrom020()
  rmSync(pictures(root)[0]!)
  const eido = await open(root)
  await eido.saveBoard((board) => {
    const source = board.cards.find(({ id }) => id === 'card-note')!
    return { ...board, cards: [...board.cards, {
      ...note('copy'), assets: source.assets!.map((asset) => ({ ...asset, id: `${asset.id}-copy` })),
    }] }
  })
  await eido.close()
  const { cards } = await (await open(root)).board()
  expect(cards.find(({ id }) => id === 'copy')!.assets!.map(isUnavailableAsset)).toEqual([true])
})

it('repairs a damaged picture when the same picture is added again', async () => {
  const root = filesFrom020()
  const [picture] = pictures(root)
  const intact = readFileSync(picture!)
  const { assets } = (await contentOf(root))['idea-main']!.find(({ id }) => id === 'card-note')!
  writeFileSync(picture!, 'damaged')
  const eido = await open(root)
  const added = assets!.map((asset) => ({ ...asset, id: `${asset.id}-again` }))
  await eido.saveBoard((board) => ({
    ...board, cards: board.cards.map((card) => (card.id === 'card-note' ? { ...card, assets: added } : card)),
  }))
  expect(readFileSync(picture!)).toEqual(intact)
})

it('starts quickly when it holds many things it still cannot read', async () => {
  const root = filesFrom020()
  const eido = await open(root)
  const count = 1_000
  await eido.saveBoard((board) => {
    const [connection] = board.connections
    return {
      ...board,
      cards: [...board.cards, ...Array.from({ length: count }, (_, index) => note(`many-${index}`))],
      connections: [...board.connections, ...Array.from({ length: count - 1 }, (_, index) => ({
        ...connection!, id: `many-connection-${index}`, from: { cardId: `many-${index}` }, to: { cardId: `many-${index + 1}` },
      }))],
    }
  })
  await eido.close()
  edit(root, "UPDATE profile_records SET payload_json = json_set(payload_json, '$.fromNewerVersion', 1) WHERE kind = 'connection'")
  await (await open(root)).close()
  const start = performance.now()
  const again = await open(root)
  expect(performance.now() - start).toBeLessThan(4_000)
  expect(readUnreadable((await again.board()).settings)!.records.length).toBeGreaterThan(count)
}, 60_000)

it('still refuses to save a card it cannot read', async () => {
  const eido = await open(filesFrom020())
  await expect(eido.saveBoard((board) => ({
    ...board, cards: [...board.cards, { ...note('bad'), kind: 'hologram' } as never],
  }))).rejects.toThrow()
  expect(await eido.notes()).toEqual(NOTES)
})

it('replaces the Profile file once, and only when it has something unreadable', async () => {
  const root = filesFrom020()
  const file = () => lstatSync(path.join(root, 'profile.sqlite')).ino
  const start = async () => { await (await open(root)).close() }
  const original = file()
  await start()
  expect(file()).toBe(original)
  edit(root, UNREADABLE_CARD_KIND, 'card-title')
  await start()
  const setAside = file()
  expect(setAside).not.toBe(original)
  await start()
  expect(file()).toBe(setAside)
})

function note(id: string): Card {
  return { id, kind: 'note', position: { x: 0, y: 0 }, blocks: [{ id: `block:${id}`, kind: 'line', text: id }] }
}

async function contentOf(root: string): Promise<Record<string, readonly Card[]>> {
  const eido = await open(root)
  const { boards } = await eido.hydrate()
  await eido.close()
  return Object.fromEntries(Object.entries(boards).map(([id, board]) => [id, board.cards]))
}

function keptRecords(snapshot: Awaited<ReturnType<OpenedProfile['hydrate']>>): readonly UnreadableRecord[] {
  return Object.values(snapshot.boards).flatMap((board) => [
    ...board.cards.flatMap((card) => unreadableCard(card)?.records ?? []),
    ...(readUnreadable(board.settings)?.records ?? []),
  ])
}

function withDatabase<Value>(root: string, use: (database: DatabaseSync) => Value): Value {
  const database = new DatabaseSync(path.join(root, 'profile.sqlite'))
  try {
    return use(database)
  } finally {
    database.close()
  }
}

function savedRecords(root: string): { kind: string; id: string; card: string | null }[] {
  return withDatabase(root, (database) => database
    .prepare(`SELECT kind, record_id AS id, iif(kind = 'card', json_extract(payload_json, '$.kind'), NULL) AS card
      FROM profile_records ORDER BY kind, owner_id, ordinal`)
    .all() as { kind: string; id: string; card: string | null }[])
}

function edit(root: string, sql: string, ...values: string[]): string[] {
  return withDatabase(root, (database) => {
    const { changes } = database.prepare(sql).run(...values)
    expect(Number(changes)).toBeGreaterThan(0)
    return database.prepare('SELECT payload_json AS payload FROM profile_records WHERE record_id = ?')
      .all(values.at(-1) ?? '').map((row) => String(row.payload))
  })
}

function contentOnDisk(root: string, kind: string, id: string): string {
  return withDatabase(root, (database) => String(database
    .prepare('SELECT payload_json AS payload FROM profile_records WHERE kind = ? AND record_id = ?')
    .get(kind, id)?.payload))
}

function contentIn(content: string): unknown {
  try {
    return JSON.parse(content)
  } catch {
    return content
  }
}

function editKept(root: string, cardId: string, change: (record: UnreadableRecord) => UnreadableRecord): void {
  withDatabase(root, (database) => {
    const rows = database.prepare(`SELECT record_id AS id, payload_json AS payload FROM profile_records
      WHERE kind = 'card' AND json_extract(payload_json, '$.meta.unreadable') IS NOT NULL`).all()
    for (const row of rows) {
      const payload = JSON.parse(String(row.payload))
      payload.meta.unreadable.records = payload.meta.unreadable.records.map((record: UnreadableRecord) => (
        record.recordId === cardId ? change(record) : record
      ))
      database.prepare('UPDATE profile_records SET payload_json = ? WHERE record_id = ?')
        .run(JSON.stringify(payload), row.id!)
    }
  })
}

function pictures(root: string): string[] {
  const folder = path.join(root, 'profile.sqlite.blobs', 'sha256')
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name))
}

async function backUp(eido: OpenedProfile, root: string): Promise<unknown> {
  return eido.ok('export-portable', {
    request: { version: 1, operationId: 'own-backup', expectedRevision: await eido.currentRevision() },
    destinationPath: path.join(root, 'own-backup.zip'),
  } as never)
}

async function restoreOwnBackup(eido: OpenedProfile, root: string): Promise<void> {
  await eido.ok('restore-portable-backup', {
    request: { version: 1, operationId: 'restore-own', idempotencyKey: 'restore-own' },
    sourcePath: path.join(root, 'own-backup.zip'),
  })
}
