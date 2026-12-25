import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FileHandle } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createLocalCredentialStore,
  LEGACY_PLAINTEXT_CREDENTIAL_RELATIVE_PATH,
  LocalCredentialStorageUnavailable,
} from './localCredentialStore'

const disk = vi.hoisted(() => ({
  failRename: false,
  failRead: false,
  beforeOpen: undefined as (() => void) | undefined,
  handles: [] as FileHandle[],
}))

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (disk.failRename) throw new Error('The disk refused the rename')
      await actual.rename(from, to)
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      disk.beforeOpen?.()
      const handle = await actual.open(...args)
      disk.handles.push(handle)
      if (disk.failRead) handle.readFile = async () => { throw new Error('The disk refused the read') }
      return handle
    },
  }
})

let userDataRoot: string

const openStore = () => createLocalCredentialStore({
  userDataRoot,
  protection: {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`),
    decryptString: (sealed) => Buffer.from(sealed.toString().slice(7), 'base64').toString(),
  },
})

beforeEach(() => {
  userDataRoot = mkdtempSync(path.join(os.tmpdir(), 'eido-credential-cleanup-'))
  Object.assign(disk, { failRename: false, failRead: false, beforeOpen: undefined, handles: [] })
})

afterEach(() => {
  rmSync(userDataRoot, { recursive: true, force: true })
})

it('removes the unfinished file when a key cannot be saved, and saves the next key', async () => {
  const store = openStore()
  disk.failRename = true
  await expect(store.set('synthetic-first-key')).rejects.toBeInstanceOf(LocalCredentialStorageUnavailable)
  expect(readdirSync(path.join(userDataRoot, 'credentials'))).toEqual([])

  disk.failRename = false
  await store.set('synthetic-second-key')
  await expect(store.read()).resolves.toEqual({ state: 'present', apiKey: 'synthetic-second-key' })
})

it('closes the key file when reading it fails', async () => {
  const store = openStore()
  await store.set('synthetic-key')
  disk.failRead = true
  await expect(store.read()).rejects.toBeInstanceOf(LocalCredentialStorageUnavailable)
  expect(disk.handles).toHaveLength(2)
  expect(disk.handles.map(({ fd }) => fd)).toEqual([-1, -1])
})

it('refuses a key file that is replaced after its owner and mode were checked', async () => {
  const keyPath = path.join(userDataRoot, LEGACY_PLAINTEXT_CREDENTIAL_RELATIVE_PATH)
  const otherPath = path.join(path.dirname(keyPath), 'other-file')
  mkdirSync(path.dirname(keyPath), { mode: 0o700 })
  writeFileSync(keyPath, JSON.stringify({ version: 1, apiKey: 'synthetic-key-a' }), { mode: 0o600 })
  writeFileSync(otherPath, JSON.stringify({ version: 1, apiKey: 'synthetic-key-b' }), { mode: 0o600 })
  disk.beforeOpen = () => {
    disk.beforeOpen = undefined
    renameSync(otherPath, keyPath)
  }

  await expect(openStore().read()).rejects.toThrow('Local credential storage is unavailable')
  expect(disk.beforeOpen).toBeUndefined()
})
