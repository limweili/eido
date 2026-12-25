import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InstalledAiHarnessBridge } from '../../electron/aiHarnessBridgeContract'
import { runInlineAnswer } from '../brain/askV3Runner'
import { activeVersion, readAskV3State } from '../brain/askMode'
import { loadCliModels } from '../brain/cliModels'
import { liveRoomInput } from '../brain/roomInput'
import { useGraph } from '../graph/store'

const original = useGraph.getState()

beforeEach(() => {
  useGraph.setState({
    currentIdeaId: 'board',
    cards: [{
      id: 'ask', kind: 'askAi', blocks: [{ id: 'ask-text', text: 'Draft a story.' }],
      position: { x: 0, y: 0 }, model: 'gpt-5', meta: { aiProvider: 'codex' },
    }],
    connections: [], outputs: [], runs: [],
  })
})

afterEach(() => {
  useGraph.setState(original, true)
  vi.unstubAllGlobals()
})

it('sends nothing more to a running tool after the person pauses it', async () => {
  let finish!: (result: Awaited<ReturnType<InstalledAiHarnessBridge['run']>>) => void
  const run = vi.fn<InstalledAiHarnessBridge['run']>(() => new Promise((resolve) => { finish = resolve }))
  const steer = vi.fn<NonNullable<InstalledAiHarnessBridge['steer']>>().mockResolvedValue('accepted')
  vi.stubGlobal('window', { eidoAiHarness: { run, steer, cancel: vi.fn(async () => undefined) } })

  const answering = runInlineAnswer('ask', 'Start', 'gpt-5')
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
  const ask = useGraph.getState().graph().cardById('ask')
  const reply = activeVersion(readAskV3State(ask?.meta))!.messages.slice(-1)[0]
  const send = liveRoomInput(reply.id)!

  expect(await send({ id: 'before', text: 'Make it blue' })).toBe('accepted')
  useGraph.getState().setHarnessPaused('codex', true)
  expect(await send({ id: 'after', text: 'Also add my address' })).toBe('next-turn')

  expect(steer.mock.calls.map(([, id]) => id)).toEqual(['before'])
  finish({ ok: true, text: 'Done' })
  await answering
})

it('does not start a paused tool only to list its models', async () => {
  const models = vi.fn(async () => [])
  vi.stubGlobal('window', { eidoCliSetup: { models } })

  useGraph.getState().setHarnessPaused('claude-code', true)
  await loadCliModels('claude-code')
  expect(models).not.toHaveBeenCalled()

  useGraph.getState().setHarnessPaused('claude-code', false)
  await loadCliModels('claude-code')
  expect(models).toHaveBeenCalledWith('claude-code')
})
