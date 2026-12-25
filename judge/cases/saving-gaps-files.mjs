import { mkdirSync } from 'node:fs'
import {
  DAY, IMPORT_FAILED, RED, asset, boardFile, boardName, boardRows, boardText, card, changes, content, fixture, goTo, lane, names, resetProfile, startFrom,
} from '../lib/storage.mjs'
import { editRecord, importOne, insert, patched, signedBackup, signedBoard, status } from '../lib/saving-gaps.mjs'

const area = 'storage'
const LATER = 4 * DAY
const board = fixture('0.3.0')['board.zip']
const backup = fixture('0.3.0')['backup.zip']

const u16 = (place, field, value) => (archive) => patched(archive, (bytes, at) => { bytes.writeUInt16LE(value, (place === 'end' ? at.end : place === 'list' ? at.list : 0) + field) })
const u32 = (place, field, value) => (archive) => patched(archive, (bytes, at) => { bytes.writeUInt32LE(value, (place === 'end' ? at.end : place === 'list' ? at.list : 0) + field) })
const locator = Buffer.alloc(20)
locator.writeUInt32LE(0x07064b50, 0)

const ZIP = {
  'a comment': (archive) => patched(archive, (bytes, { end }) => { bytes.writeUInt16LE(5, end + 20); return Buffer.concat([bytes, Buffer.from('hello')]) }),
  'text after the end': (archive) => Buffer.concat([archive, Buffer.from('more')]),
  'text before the start': (archive) => insert(archive, 'start', Buffer.from('PK\x03\x04start', 'latin1')),
  'text before the list': (archive) => insert(archive, 'list', Buffer.from('a gap')),
  'list size wrong': u32('end', 12, 10),
  'a second disk': u16('end', 4, 1),
  'no entries counted': (archive) => u16('end', 10, 0)(u16('end', 8, 0)(archive)),
  'one entry too many counted': (archive) => patched(archive, (bytes, { end }) => { const count = bytes.readUInt16LE(end + 8) + 1; bytes.writeUInt16LE(count, end + 8); bytes.writeUInt16LE(count, end + 10) }),
  'one entry too few counted': (archive) => patched(archive, (bytes, { end }) => { const count = bytes.readUInt16LE(end + 8) - 1; bytes.writeUInt16LE(count, end + 8); bytes.writeUInt16LE(count, end + 10) }),
  'more entries than allowed': (archive) => u16('end', 10, 60_000)(u16('end', 8, 60_000)(archive)),
  'large file locator': (archive) => insert(archive, 'end', locator, { inList: true }),
  'large file record': u32('list', 0, 0x06064b50),
  'list record broken': u32('list', 0, 1),
  'list name too long': u16('list', 28, 60_000),
  'name is not UTF-8': (archive) => patched(archive, (bytes, { list }) => { bytes[list + 46] = 0xff; bytes[30] = 0xff }),
  'name with a control character': (archive) => patched(archive, (bytes, { list }) => { bytes[list + 46] = 7; bytes[30] = 7 }),
  'packed smaller': (archive) => u16('list', 10, 8)(u16('start', 8, 8)(archive)),
  'locked with a password': (archive) => u16('list', 8, 0x801)(u16('start', 6, 0x801)(archive)),
  'other date': u16('list', 14, 0x5b21),
  'first part broken': u32('start', 0, 1),
  'first part has another name': (archive) => patched(archive, (bytes) => { bytes[30] = 0x4d }),
  'first part has another check': u32('start', 14, 1),
  'first part outside the file': u32('list', 42, 0xfffffff),
  'check wrong in both': (archive) => u32('list', 16, 1)(u32('start', 14, 1)(archive)),
}

const without = (key) => ({ [key]: gone, ...rest }) => { void gone; return rest }
const firstOf = (kind) => { let found; return (record) => record.kind === kind && (found ??= record.recordId) === record.recordId }
const spaced = (value) => JSON.stringify(value, null, 2)
const mark = Buffer.from([0xef, 0xbb, 0xbf])
const twice = (kind) => (document) => { const one = document.records.find((record) => record.kind === kind); return { ...document, records: [...document.records, one] } }

const PROFILE = {
  'JSON with a byte order mark': { profile: (value) => Buffer.concat([mark, Buffer.from(JSON.stringify(value))]) },
  'text is not UTF-8': { profile: () => Buffer.from([0x7b, 0xff, 0xfe, 0x7d]) },
  'no JSON inside': { profile: () => '{"head":' },
  'JSON with spaces': { profile: spaced },
  'a list inside': { profile: () => [] },
  'no Boards': { profile: ({ head: top, records }) => ({ head: top, records: records.filter(({ kind }) => ['profile', 'mod-template', 'profile-setting', 'compatibility-state'].includes(kind)) }) },
  'a record twice': { profile: twice('card') },
  'records in another order': { profile: ({ head: top, records }) => ({ head: top, records: [...records].reverse() }) },
  'unknown active Board': { profile: (value) => ({ ...value, head: { ...value.head, activeIdeaId: 'idea_gone' } }) },
  'manifest with spaces': { sealed: spaced },
  'manifest is a list': { sealed: () => [] },
  'manifest is no JSON': { sealed: () => 'none' },
  'manifest misses a field': { sealed: without('assets') },
  'seal wrong': { sealed: (value) => ({ ...value, integrity: { ...value.integrity, root: '0'.repeat(64) } }) },
  'seal of another kind': { sealed: (value) => ({ ...value, integrity: { ...value.integrity, algorithm: 'md5' } }) },
  'made by a later Eido': { manifest: (value) => ({ ...value, version: 2 }) },
  'version zero': { manifest: (value) => ({ ...value, version: 0 }) },
  'other record version': { manifest: (value) => ({ ...value, profile: { ...value.profile, versions: { ...value.profile.versions, record: 3 } } }) },
  'other revision': { manifest: (value) => ({ ...value, profile: { ...value.profile, revision: value.profile.revision + 1 } }) },
  'other left out list': { manifest: (value) => ({ ...value, excludedState: ['credentials'] }) },
  'entries are no list': { manifest: (value) => ({ ...value, entries: {} }) },
  'entries in another order': { manifest: (value) => ({ ...value, entries: [...value.entries].reverse() }) },
  'an entry of another kind': { manifest: (value) => ({ ...value, entries: value.entries.map((entry) => ({ ...entry, mediaType: 'text/plain' })) }) },
  'an entry with another size': { manifest: (value) => ({ ...value, entries: value.entries.map((entry, index) => (index === 1 ? { ...entry, size: entry.size + 1 } : entry)) }) },
  'an entry not listed': { manifest: (value) => ({ ...value, entries: value.entries.slice(0, -1) }) },
  'pictures in another order': { manifest: (value) => ({ ...value, assets: [...value.assets].reverse() }) },
  'a picture not listed': { manifest: (value) => ({ ...value, assets: value.assets.slice(1) }) },
  'a picture with a bad size': { manifest: (value) => ({ ...value, assets: value.assets.map((entry) => ({ ...entry, size: -1 })) }) },
  'a picture with two sizes': { profile: editRecord(firstOf('logical-asset'), ({ payload }) => ({ payload: { ...payload, size: payload.size + 1 } })) },
}

const KEPT = {
  'a Card without a place': { profile: editRecord(firstOf('card'), ({ payload }) => ({ payload: without('position')(payload) })) },
  'text that is a number': { profile: editRecord(firstOf('block'), ({ payload }) => ({ payload: { ...payload, text: 5 } })) },
  'an unknown Card kind': { profile: editRecord(firstOf('card'), ({ payload }) => ({ payload: { ...payload, kind: 'hologram' } })) },
  'a line to a missing Card': { profile: editRecord(firstOf('connection'), ({ payload }) => ({ payload: { ...payload, toCardId: 'card-gone' } })) },
  'an owner that is missing': { profile: editRecord(firstOf('card'), () => ({ ownerId: 'board:gone', parentId: 'board:gone' })) },
  'a Board without its dates': { profile: editRecord(firstOf('idea'), ({ payload }) => ({ payload: { ...payload, updatedAt: 'yesterday' } })) },
}

const CLOSURE = {
  'closure of another kind': { closure: (value) => ({ ...value, format: 'other' }) },
  'closure of another version': { closure: (value) => ({ ...value, version: 9 }) },
  'closure with an extra field': { closure: (value) => ({ ...value, note: 'hello' }) },
  'closure from other versions': { closure: (value) => ({ ...value, source: { ...value.source, versions: { ...value.source.versions, record: 9 } } }) },
  'closure in another order': { closure: (value) => ({ ...value, records: [...value.records].reverse() }) },
  'closure without records': { closure: (value) => ({ ...value, records: [] }) },
  'closure without a picture': { closure: (value) => ({ ...value, assets: value.assets.slice(1) }) },
  'closure with a record twice': { closure: twice('card') },
  'closure is no JSON': { closure: () => '{' },
  'closure is not UTF-8': { closure: () => Buffer.from([0x22, 0xff, 0x22]) },
  'no manifest': { entries: (list) => list.slice(1) },
  'manifest of another kind': { manifest: (value) => ({ ...value, format: 'other' }) },
  'manifest is no JSON': { manifest: () => 'none' },
  'neither a Board nor a backup': { entries: (list) => list.filter(({ name }) => name !== 'idea-closure.json') },
}

const CLOSURE_KEPT = {
  'a picture left out and counted': { manifest: (value) => ({ ...value, blobCount: value.blobCount - 1 }), entries: (list) => list.slice(0, -1) },
  'closure with spaces': { closure: spaced },
  'a Board file with a Card without a place': { closure: editRecord(firstOf('card'), ({ payload }) => ({ payload: without('position')(payload) })) },
  'a Board file with an unknown Card kind': { closure: editRecord(firstOf('card'), ({ payload }) => ({ payload: { ...payload, kind: 'hologram' } })) },
}

const picture = asset('asset-old', 'old.png', RED, 48, 32)
const withPicture = (...edits) => JSON.stringify(boardFile('Old picture', { cards: edits.map((edit, index) => card(`card-${index}`, 'Picture', { x: index * 300, assets: [{ ...picture, ...edit }] })) }))
const LEGACY = {
  'picture is a link': withPicture({ dataUrl: 'https://example.com/a.png' }),
  'picture with other bytes': withPicture({ size: 3 }),
  'picture of another type': withPicture({ mimeType: 'image/jpeg' }),
  'one picture id for two pictures': withPicture({}, { name: 'other.png' }),
  'a number that is too large': '{"version":1,"cards":[{"id":"a","kind":"note","position":{"x":1e999,"y":0},"blocks":[]}],"connections":[],"outputs":[],"runs":[]}',
  'a Board with no name': JSON.stringify({ ...boardFile('x'), idea: { ...boardFile('x').idea, name: '' } }),
  'a Board with an odd date': JSON.stringify({ ...boardFile('Dated'), idea: { ...boardFile('Dated').idea, createdAt: 'yesterday' } }),
  'a very long list': `[${'0,'.repeat(2_000_001)}0]`,
}

const signed = (sign, archive, list) => Object.entries(list).map(([name, edit]) => [name, () => sign(archive, edit)])

async function refuseAll(world, record, files) {
  await world.advance(LATER)
  const page = await world.open()
  await goTo(page, 'Second session')
  await world.settle()
  const start = content(world)
  for (const [name, make] of files) record(name, await importOne(world, page, name, make(), IMPORT_FAILED))
  record('changes', changes(start, content(world)))
  record('Board', await boardText(world, page))
  await world.close()
  record('left in temp', names(world.at('tmp', 'profile-portable-operations')))
  record('status', await status(world))
}

async function keepEach(world, record, files) {
  await world.advance(LATER)
  for (const [name, make] of files) {
    await resetProfile(world, '0.3.0')
    const page = await world.open()
    await goTo(page, 'Second session')
    await world.settle()
    const start = content(world)
    const answer = await importOne(world, page, name, make(), IMPORT_FAILED)
    record(name, { answer, open: await boardName(page), boards: boardRows(world), changes: changes(start, content(world)), board: await boardText(world, page) })
    await world.close()
    record(`${name}, status`, await status(world))
  }
}

export default lane([
  {
    id: 'saving-odd-archives', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await refuseAll(world, record, [
        ...Object.entries(ZIP).map(([name, make]) => [name, () => make(board)]),
        ['names that differ by case', () => signedBoard(board, { entries: (list) => [...list, { name: 'MANIFEST.json', data: Buffer.from('{}') }] })],
        ...signed(signedBoard, board, CLOSURE),
        ...Object.entries(LEGACY).map(([name, text]) => [name, () => text]),
        ['a folder', () => { mkdirSync(world.at('files', 'a folder'), { recursive: true }); return `path:${world.at('files', 'a folder')}` }],
        ['a file that is gone', () => `path:${world.at('files', 'gone.zip')}`],
      ])
    },
  },
  {
    id: 'saving-odd-backups', area, seedRoot: startFrom('0.3.0'),
    run: (world, record) => refuseAll(world, record, signed(signedBackup, backup, PROFILE)),
  },
  {
    id: 'saving-partly-readable-files', area, seedRoot: startFrom('0.3.0'),
    run: (world, record) => keepEach(world, record, [...signed(signedBackup, backup, KEPT), ...signed(signedBoard, board, CLOSURE_KEPT)]),
  },
])
