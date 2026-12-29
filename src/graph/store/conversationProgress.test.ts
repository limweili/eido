import { afterEach, describe, expect, it } from 'vitest'
import { userMessage } from '../../brain/transcript'
import type { Card, Output, RunRecord } from '../types'
import { applyConversationProgressTo } from './conversationProgress'
import { cutRunsAtRestore, forgetRestoredRunCut } from './restoredRuns'

afterEach(() => forgetRestoredRunCut())

const board = (status: RunRecord['status']) => ({
  cards: [{ id: 'talk', kind: 'conversation', blocks: [], position: { x: 0, y: 0 } }] as Card[],
  outputs: [{
    id: 'output', resultCardId: 'result',
    versions: [{ id: 'version', number: 1, text: 'Restored', createdAt: '', fromRunId: 'run', transcript: [] }],
  }] as Output[],
  runs: [{ id: 'run', kind: 'conversation', status, askAiCardId: 'talk', producedVersionId: 'version' }] as unknown as RunRecord[],
})
const late = { messages: [userMessage('Late')], turns: [], turnsBefore: 0, titles: new Map<string, string>() }

describe('progress of a Conversation', () => {
  it('goes into the Board while the Conversation runs', () => {
    const open = board('running')
    expect(applyConversationProgressTo(open, 'run', late)).toBe(true)
    expect(open.outputs[0]!.versions[0]!.transcript).toMatchObject([{ text: 'Late' }])
  })

  it.each(['done', 'failed', 'canceled'] as const)('leaves a Board alone where the Conversation is %s', (status) => {
    const ended = board(status)
    expect(applyConversationProgressTo(ended, 'run', late)).toBe(false)
    expect(ended).toEqual(board(status))
  })

  it('leaves a restored Board alone where the Conversation was running', () => {
    const restored = board('running')
    cutRunsAtRestore([restored as never])
    expect(applyConversationProgressTo(restored, 'run', late)).toBe(false)
    expect(restored).toEqual(board('running'))
  })
})
