import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { extendCheckpoint } from '../src/brain/followUpDelivery'
import type { AiHarnessConversation, AiHarnessRunRequest } from './aiHarnessBridgeContract'
import { HistoryRequiredError } from './aiHarnessConversations'
import { createAiHarnessConversations, type AiHarnessConversations } from './aiHarnessConversations.test-helper'

const initialMessage = 'Private connected material: the green orchard.'
const firstAnswer = 'Private selected answer: start with the plum trees.'
const question = 'Which should we plant first?'

function request(
  conversation: Partial<AiHarnessConversation> = {},
  overrides: Partial<AiHarnessRunRequest> = {},
): AiHarnessRunRequest {
  return {
    version: 1,
    requestId: 'request-1',
    operation: 'run',
    harness: 'codex',
    command: '/private/installed/codex',
    model: 'default',
    reasoningEffort: 'medium',
    prompt: initialMessage,
    assets: [],
    conversation: {
      key: 'private-idea:private-run:private-version',
      context: 'Private additional Eido guidance.',
      history: [],
      message: initialMessage,
      ...conversation,
    },
    ...overrides,
  }
}

function followUp(conversation: Partial<AiHarnessConversation> = {}): AiHarnessRunRequest {
  return request({
    history: [
      { role: 'user', text: initialMessage },
      { role: 'assistant', text: firstAnswer },
    ],
    message: question,
    ...conversation,
  })
}

describe('device-local AI conversation references', () => {
  let root: string
  const registries: AiHarnessConversations[] = []

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'eido-ai-conversations-test-'))
  })

  afterEach(async () => {
    await Promise.all(registries.splice(0).map((registry) => registry.close()))
    await rm(root, { recursive: true, force: true })
  })

  function registry(options: Parameters<typeof createAiHarnessConversations>[0] = { root }) {
    const instance = createAiHarnessConversations(options)
    registries.push(instance)
    return instance
  }

  async function completeInitial(instance: AiHarnessConversations, input = request()) {
    const turn = await instance.prepare(input)
    try {
      await turn.complete('native-thread-1', firstAnswer)
    } finally {
      turn.release()
    }
    return turn.directory
  }

  it('resumes an exact visible conversation after restart and keeps staged attachments', async () => {
    const first = registry()
    const directory = await completeInitial(first)
    await writeFile(path.join(directory, 'attachment.txt'), 'Synthetic attachment')
    await first.close()

    const resumed = await registry().prepare(followUp())
    try {
      expect(resumed.threadId).toBe('native-thread-1')
      expect(resumed.directory).toBe(directory)
      expect(await readFile(path.join(directory, 'attachment.txt'), 'utf8')).toBe('Synthetic attachment')
      await resumed.complete('native-thread-1', 'Plant the plums first.')
    } finally {
      resumed.release()
    }

    const saved = await readFile(path.join(root, 'references.json'), 'utf8')
    for (const privateText of [initialMessage, firstAnswer, question, 'Plant the plums first.',
      'Private additional Eido guidance.', 'private-idea', '/private/installed/codex']) {
      expect(saved).not.toContain(privateText)
    }
    expect(JSON.parse(saved).references[0].threadId).toBe('native-thread-1')
    expect(JSON.parse(saved).references[0].workspace).toBe(path.basename(directory))
  })

  it('starts afresh once from a chat saved before Boards had their own folder', async () => {
    const board = { ideaId: 'synthetic-board' }
    const first = registry()
    await completeInitial(first, request({}, board))
    await first.close()
    const manifest = path.join(root, 'references.json')
    const saved = JSON.parse(await readFile(manifest, 'utf8'))
    const before = ['codex', '/private/installed/codex', 'default', 'Private additional Eido guidance.', null, board.ideaId]
    saved.references[0].envelope = createHash('sha256').update(JSON.stringify(before)).digest('hex')
    await writeFile(manifest, JSON.stringify(saved))

    const turn = await registry().prepare({ ...followUp(), ...board })
    expect(turn.threadId).toBeUndefined()
    turn.release()
  })

  it.each([
    ['context', () => followUp({ context: 'Changed guidance' })],
    ['visible history', () => followUp({ history: [{ role: 'user', text: 'Edited material' }] })],
    ['model', () => ({ ...followUp(), model: 'another-model' })],
    ['provider', () => ({ ...followUp(), harness: 'claude-code' as const })],
    ['command', () => ({ ...followUp(), command: '/another/codex' })],
    ['folder', () => ({ ...followUp(), workspaceId: randomUUID() })],
    ['Board', () => ({ ...followUp(), ideaId: 'another-board' })],
    ['version', () => followUp({ key: 'another-version' })],
  ])('starts in a clean workspace when %s changes', async (_label, changedRequest) => {
    const instance = registry()
    const originalDirectory = await completeInitial(instance)
    const fresh = await instance.prepare(changedRequest())
    try {
      expect(fresh.threadId).toBeUndefined()
      expect(fresh.directory).not.toBe(originalDirectory)
    } finally {
      fresh.release()
    }
  })

  it('keeps a thread across effort changes and a provably unlaunched turn', async () => {
    const first = registry()
    await completeInitial(first)
    const turn = await first.prepare({ ...followUp(), reasoningEffort: 'high' })
    try {
      expect(turn.threadId).toBe('native-thread-1')
      await turn.restoreBeforeLaunch()
    } finally { turn.release() }
    await first.close()
    const next = await registry().prepare(followUp())
    try {
      expect(next.threadId).toBe('native-thread-1')
    } finally { next.release() }
  })

  it('consumes the durable reference before launch and never resumes an uncertain turn', async () => {
    const first = registry()
    const directory = await completeInitial(first)
    const failed = await first.prepare(followUp())
    expect(failed.threadId).toBe('native-thread-1')
    expect(JSON.parse(await readFile(path.join(root, 'references.json'), 'utf8')).references).toEqual([])
    failed.release()
    await first.close()
    await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })

    const retry = await registry().prepare(followUp())
    try {
      expect(retry.threadId).toBeUndefined()
      expect(retry.directory).not.toBe(directory)
    } finally {
      retry.release()
    }
  })

  it('rejects concurrent turns on one version while allowing different versions', async () => {
    const instance = registry()
    const firstPromise = instance.prepare(request())
    await expect(instance.prepare(request())).rejects.toThrow('active turn')
    const secondPromise = instance.prepare(request({ key: 'second-version' }))
    const [first, second] = await Promise.all([firstPromise, secondPromise])
    try {
      expect(first.directory).not.toBe(second.directory)
      const closing = instance.close()
      await expect(instance.prepare(request({ key: 'third-version' }))).rejects.toThrow('closed')
      let closed = false
      void closing.then(() => { closed = true })
      await Promise.resolve()
      expect(closed).toBe(false)
      first.release()
      second.release()
      await closing
    } finally {
      first.release()
      second.release()
    }
  })

  it('requires the full newly visible turn before reusing a completed native session', async () => {
    const first = registry()
    await completeInitial(first)
    const turn = await first.prepare(followUp())
    await turn.complete('native-thread-1', 'Plant the plums first.')
    turn.release()
    await first.close()

    const continued = await registry().prepare(followUp({
      history: [...followUp().conversation!.history,
        { role: 'user', text: question },
        { role: 'assistant', text: 'Plant the plums first.' }],
      message: 'What about next year?',
    }))
    try {
      expect(continued.threadId).toBe('native-thread-1')
    } finally {
      continued.release()
    }
  })

  it('never resumes a session that saw a turn which was taken back', async () => {
    const instance = registry()
    const directory = await completeInitial(instance)
    const checkpoint = await extendCheckpoint(await extendCheckpoint('', 'user', initialMessage), 'assistant', firstAnswer)
    const taken = await instance.prepare(request({ message: question, checkpoint }))
    expect(taken.threadId).toBe('native-thread-1')
    await taken.complete('native-thread-1', 'Plant the plums first.')
    taken.release()

    await expect(instance.prepare(request({ message: 'Something else', checkpoint }))).rejects.toThrow(HistoryRequiredError)
    const fresh = await instance.prepare(request({ message: 'All visible text' }))
    try {
      expect(fresh.threadId).toBeUndefined()
      expect(fresh.directory).not.toBe(directory)
    } finally {
      fresh.release()
    }
  })

  it('bounds references and removes only evicted owned workspaces', async () => {
    const manifest = path.join(root, 'references.json')
    const first = registry()
    const oldest = await completeInitial(first, request({ key: 'version-0' }))
    await first.close()
    await writeFile(path.join(root, 'keep.txt'), 'Not a workspace')
    const [reference] = JSON.parse(await readFile(manifest, 'utf8')).references
    const others = Array.from({ length: 126 }, (_, index) => ({
      ...reference,
      key: createHash('sha256').update(JSON.stringify(`version-${index + 1}`)).digest('hex'),
      workspace: `session-${randomUUID()}`,
      usedAt: reference.usedAt + 1,
    }))
    await Promise.all(others.map(({ workspace }) => mkdir(path.join(root, workspace))))
    await writeFile(manifest, JSON.stringify({ version: 1, references: [...others, reference] }))

    const instance = registry()
    const second = await completeInitial(instance, request({ key: 'version-127' }))
    const newest = await completeInitial(instance, request({ key: 'version-128' }))
    await instance.close()
    const kept = [...others.map(({ workspace }) => workspace), path.basename(second), path.basename(newest)].sort()
    const saved: { workspace: string }[] = JSON.parse(await readFile(manifest, 'utf8')).references
    expect(saved.map(({ workspace }) => workspace).sort()).toEqual(kept)
    await expect(stat(oldest)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(root)).filter((name) => name.startsWith('session-')).sort()).toEqual(kept)
    expect(await readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('Not a workspace')
  })

  it('expires idle references after 30 days and creates a fresh workspace', async () => {
    let now = 1_800_000_000_000
    const instance = registry({ root, now: () => now })
    const old = await completeInitial(instance)
    now += 31 * 24 * 60 * 60 * 1000
    const fresh = await instance.prepare(followUp())
    try {
      expect(fresh.threadId).toBeUndefined()
      expect(fresh.directory).not.toBe(old)
      await expect(stat(old)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      fresh.release()
    }
  })

  it('collects old crash-orphaned workspaces without removing recent or unrelated directories', async () => {
    const old = path.join(root, `session-${randomUUID()}`)
    const recent = path.join(root, `session-${randomUUID()}`)
    const unrelated = path.join(root, 'keep-directory')
    await Promise.all([old, recent, unrelated].map((directory) => mkdir(directory)))
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
    await Promise.all([old, unrelated].map((directory) => utimes(directory, expired, expired)))
    const turn = await registry().prepare(request())
    try {
      await expect(stat(old)).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await stat(recent)).isDirectory()).toBe(true)
      expect((await stat(unrelated)).isDirectory()).toBe(true)
    } finally {
      turn.release()
    }
  })

  it('rebuilds from Eido content when its native workspace was removed', async () => {
    const instance = registry()
    const old = await completeInitial(instance)
    await rm(old, { recursive: true, force: true })
    const fresh = await instance.prepare(followUp())
    try {
      expect(fresh.threadId).toBeUndefined()
      expect(fresh.directory).not.toBe(old)
    } finally {
      fresh.release()
    }
  })

  it('treats corrupt metadata as a cache miss and does not admit invalid native IDs', async () => {
    await writeFile(path.join(root, 'references.json'), '{broken')
    const instance = registry()
    const fresh = await instance.prepare(request())
    try {
      expect(fresh.threadId).toBeUndefined()
      await expect(fresh.complete('unsafe\nreference', firstAnswer)).rejects.toThrow('invalid')
    } finally {
      fresh.release()
    }
    await instance.close()
    expect(JSON.parse(await readFile(path.join(root, 'references.json'), 'utf8')).references).toEqual([])
  })

  it('refuses a conversation folder that is a link to another folder', async () => {
    const elsewhere = path.join(root, 'elsewhere')
    const link = path.join(root, 'ai-sessions')
    await mkdir(elsewhere)
    await symlink(elsewhere, link, 'junction')
    const registry = createAiHarnessConversations({ root: link })
    registries.push(registry)

    await expect(registry.prepare(request())).rejects.toThrow('AI conversation directory is unavailable')
    expect(await readdir(elsewhere)).toEqual([])
  })

  it('creates no workspace until used and removes an unconfigured temporary registry on close', async () => {
    const instance = registry({})
    const turn = await instance.prepare(request())
    const temporaryRoot = path.dirname(turn.directory)
    await turn.complete('native-thread-1', firstAnswer)
    turn.release()
    await instance.close()
    await expect(stat(temporaryRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(turn.complete('native-thread-1', firstAnswer)).rejects.toThrow('settled')
  })
})
