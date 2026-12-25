import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createAiHarnessRunRequest, type AiHarnessConversation } from './aiHarnessBridgeContract'
import { createAiHarnessConversations } from './aiHarnessConversations.test-helper'

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return { ...real, readFile: vi.fn(real.readFile) }
})

let root: string

beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'eido-conversation-memory-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function turn(message: string, history: AiHarnessConversation['history'] = []) {
  return {
    ...createAiHarnessRunRequest('codex', 'codex', 'default', 'medium', message, []),
    conversation: { key: 'board:ask:version', context: '', history, message },
  }
}

it('stops, and forgets no chat, when the disk cannot read the saved list of chats', async () => {
  const first = createAiHarnessConversations({ root })
  const opening = await first.prepare(turn('Name a tree'))
  await opening.complete('thread-1', 'Plum')
  opening.release()
  await first.close()
  const next = turn('And another', [{ role: 'user', text: 'Name a tree' }, { role: 'assistant', text: 'Plum' }])

  const unreadable = createAiHarnessConversations({ root })
  vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('disk error'), { code: 'EIO' }))
  await expect(unreadable.prepare(next)).rejects.toThrow()
  await unreadable.close()

  const readable = createAiHarnessConversations({ root })
  const resumed = await readable.prepare(next)
  expect(resumed.threadId).toBe('thread-1')
  resumed.release()
  await readable.close()
})
