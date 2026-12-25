import { createHash } from 'node:crypto'
import type * as Files from 'node:fs'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createCompleteProfileFixture } from '../src/persistence/fixtures/profileLogicalProjectionFixture'
import { toProfileLogicalAssetPayload } from '../src/persistence/profileAssetKernel'
import { projectProfileSnapshot } from '../src/persistence/profileLogicalProjection'
import { planProfilePortableArchive } from '../src/persistence/profilePortableArchive'
import { createProfilePortableZipDestination, writeProfilePortableZip } from './profilePortableZip'

const disk = vi.hoisted(() => ({ damages: undefined as string | undefined }))

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof Files>()
  const writeSync = (descriptor: number, bytes: Uint8Array, offset: number, length: number, position: number) => {
    const damaged = disk.damages !== undefined && Buffer.from(bytes).includes(disk.damages)
      ? bytes.map((byte, index) => index === bytes.length - 1 ? byte ^ 1 : byte)
      : bytes
    return actual.writeSync(descriptor, damaged, offset, length, position)
  }
  return { ...actual, writeSync }
})

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

async function backup() {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-rules-backup-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const archivePath = path.join(root, 'backup.zip')
  writeFileSync(archivePath, 'older backup')
  const pictures = new Map<string, Uint8Array>()
  const document = projectProfileSnapshot(createCompleteProfileFixture().snapshot, (asset) => {
    const bytes = new Uint8Array(Buffer.from(asset.dataUrl.slice(asset.dataUrl.indexOf(',') + 1), 'base64'))
    pictures.set(sha256(bytes), bytes)
    return toProfileLogicalAssetPayload(asset, sha256(bytes))
  })
  const plan = await planProfilePortableArchive({ document, sha256 })
  return {
    write: (read: (bytes: Uint8Array) => Uint8Array = (bytes) => bytes) => writeProfilePortableZip({
      destination: createProfilePortableZipDestination({
        archivePath, operationTempRoot: path.join(root, 'operations'), overwrite: true,
      }),
      plan,
      openBlob: async function* (request) { yield read(pictures.get(request.sha256)!) },
    }),
    saved: () => readFileSync(archivePath).toString('latin1'),
    files: () => readdirSync(root).sort(),
  }
}

it('refuses a backup whose picture changed while it was read, and keeps the older backup', async () => {
  const { write, saved, files } = await backup()

  await expect(write((bytes) => bytes.map((byte, index) => index === 0 ? byte ^ 1 : byte)))
    .rejects.toMatchObject({ code: 'integrity-mismatch' })
  expect(saved()).toBe('older backup')
  expect(files()).toEqual(['backup.zip', 'operations'])

  await write()
  expect(saved()).toMatch(/^PK/)
})

it('reads a new backup again before it replaces the older one', async () => {
  const { write, saved, files } = await backup()
  disk.damages = '"records"'
  onTestFinished(() => { disk.damages = undefined })

  await expect(write()).rejects.toMatchObject({ code: 'integrity-mismatch' })
  expect(saved()).toBe('older backup')
  expect(files()).toEqual(['backup.zip', 'operations'])
})
