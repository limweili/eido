import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstalledAiHarnessBridge } from '../../electron/aiHarnessBridgeContract'
import { useGraph } from '../graph/store'
import type { Card, Connection } from '../graph/types'
import { activeVersion, readAskV3State } from './askMode'
import {
  cancelAskV3Run, isAskV3Running, isAskV3Stopping,
  runInlineAnswer, runInlineChain, runInlineChat, runInlineDebate, runRound,
} from './askV3Runner'
import { groupInputKey, liveRoomInput, stopRoomTurn } from './roomInput'
import { publicTurnHistory } from './roomDelivery'
import { extendCheckpoint } from './followUpDelivery'
import { askStepFreshness } from './chainStaleness'

const run = vi.fn<InstalledAiHarnessBridge['run']>()
const cancel = vi.fn<InstalledAiHarnessBridge['cancel']>()
const skills = vi.fn(async () => [{ name: 'outline' }])
const folder = '11111111-aaaa-bbbb-cccc-000000000001'
const model = 'gpt-5'
const card = (id: string, text: string, more?: Partial<Card>): Card => ({
  id, kind: 'note', blocks: [{ id: id + '-text', text }], position: { x: 1, y: 1 }, ...more,
})
const wire = (id: string, more?: Partial<Connection>): Connection => ({
  id: id + '-wire', from: { cardId: id }, to: { cardId: 'ask' },
  strength: 'strong', polarity: 'helps', role: 'feeds', ...more,
})
const ask = card('ask', 'Draft a story.', {
  kind: 'askAi', model, meta: { aiProvider: 'codex' },
})
const fact = card('source', 'SAVED-MATERIAL violet')
const request = (index: number) => run.mock.calls[index]![0]
const chat = (text: string, options?: Parameters<typeof runInlineChat>[4]) =>
  runInlineChat('ask', text, model, undefined, options)

function version() {
  return activeVersion(readAskV3State(useGraph.getState().graph().cardById('ask')?.meta))!
}

beforeEach(() => {
  let count = 0
  run.mockReset().mockImplementation(async (_request, onChunk) => {
    onChunk('transient')
    return { ok: true, text: 'Final-' + (++count) }
  })
  cancel.mockReset().mockResolvedValue(undefined)
  skills.mockClear()
  vi.stubGlobal('window', {
    eidoAiHarness: { run, cancel },
    eidoWorkspaces: {
      skills, describe: async () => ({ name: 'Posters' }),
      boardFolders: async (ideaId: string) => ideaId === 'board'
        ? { workspaceId: folder, folders: [{ name: 'Posters' }] } : undefined,
    },
  })
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network operation') }))
  useGraph.setState(state => ({
    currentIdeaId: 'board', cards: [ask, fact], connections: [wire('source')],
    outputs: [], runs: [], compactionSummaries: [], undoStack: [], redoStack: [], undoNoticeId: null,
    settings: {
      ...state.settings, provider: 'openrouter', apiKey: '', systemPrompt: '',
      model: 'remote/model', models: ['remote/model'], compactionMode: 'when-needed',
    },
  }))
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})

it('starts native sessions under the Mods-first rules, so an older session is not resumed', async () => {
  await runInlineAnswer('ask', 'Draft a story.', model)
  expect(JSON.parse(request(0).conversation!.context!)[0]).toBe('eido-mods-first-v1')
})

describe('live messages to a native Ask turn', () => {
  async function open() {
    let finish!: (value: Awaited<ReturnType<InstalledAiHarnessBridge['run']>>) => void
    run.mockImplementationOnce((_request, onChunk, _restart, activity) => new Promise(resolve => {
      onChunk('Private draft')
      activity?.({ kind: 'file', label: 'Reading a file', path: 'private/brief.md' })
      finish = resolve
    }))
    const steer = vi.fn<NonNullable<InstalledAiHarnessBridge['steer']>>().mockResolvedValue('accepted')
    Object.assign(window.eidoAiHarness!, { steer })
    const done = runInlineAnswer('ask', 'Start', model)
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    const key = version().messages.slice(-1)[0]!.id
    const send = liveRoomInput(key)!
    expect(request(0).interactive).toBe(true)
    return { key, steer, done, send, finish: () => finish({ ok: true, text: 'The result' }) }
  }

  it('delivers only new text, preserving consecutive inputs on resume and in recovery history', async () => {
    const { key, steer, done, send, finish } = await open()
    const first = { id: crypto.randomUUID(), text: 'Make it blue' }
    const second = { id: crypto.randomUUID(), text: 'Also shorter' }
    expect(await send({ ...first, text: '/outline' })).toBe('next-turn')
    expect(await send(first)).toBe('accepted')
    expect(await send(second)).toBe('accepted')
    expect(steer.mock.calls).toEqual([first, second].map(input => [request(0).requestId, input.id, input.text]))
    expect(version().messages.map(m => m.text)).toEqual(['Start', first.text, second.text, ''])
    finish()
    expect(await done).toBe('done')
    expect(liveRoomInput(key)).toBeUndefined()
    expect(await send(first)).toBe('next-turn')
    expect(version().messages.slice(-1)[0]).toMatchObject({ id: key, text: 'The result' })
    let prefix = await extendCheckpoint('', 'user', request(0).conversation!.message)
    for (const input of [first, second]) prefix = await extendCheckpoint(prefix, 'user', input.text)
    const checkpoint = await extendCheckpoint(prefix, 'assistant', 'The result')
    expect(await chat('Later')).toBe('done')
    expect(request(1).conversation).toMatchObject({ message: 'Later', checkpoint, history: [] })
    expect(JSON.stringify(request(1))).not.toMatch(/Make it blue|Also shorter|SAVED-MATERIAL|Private draft|brief.md/)
    run.mockResolvedValueOnce({ ok: false, error: 'needs-history' })
    await chat('Recover')
    expect(JSON.stringify(request(3))).toContain('Make it blue')
    expect(JSON.stringify(request(3))).toContain('Also shorter')
  })

  it('keeps mid-turn quotes out of the authored text while checkpointing exactly what the agent saw', async () => {
    const { done, send, finish, steer } = await open()
    const user = version().messages[0]
    const input = { id: crypto.randomUUID(), text: 'Please clarify.', replyTo: { id: user.id } }
    expect(await send({ ...input, replyTo: { id: 'missing' } })).toBe('next-turn')
    expect(await send(input)).toBe('accepted')
    const delivered = 'Replying to this excerpt (context only)\n> Start\n\nPlease clarify.'
    expect(steer).toHaveBeenCalledWith(request(0).requestId, input.id, delivered)
    finish()
    expect(await done).toBe('done')
    expect(version().messages[1]).toMatchObject(input)
    const original = await extendCheckpoint('', 'user', request(0).conversation!.message)
    const edited = await extendCheckpoint(original, 'user', delivered)
    const checkpoint = await extendCheckpoint(edited, 'assistant', 'The result')
    await chat('Later')
    expect(request(1).conversation).toMatchObject({ checkpoint, message: 'Later' })
  })

  it('settles a final only after the last in-flight acknowledgement', async () => {
    const { done, send, steer, finish } = await open()
    let confirm!: () => void
    steer.mockImplementationOnce(() => new Promise(resolve => { confirm = () => resolve('accepted') }))
    const pending = send({ id: crypto.randomUUID(), text: 'Now' })
    await vi.waitFor(() => expect(steer).toHaveBeenCalledOnce())
    finish()
    expect(await send({ id: crypto.randomUUID(), text: 'Duplicate' })).toBe('next-turn')
    confirm()
    expect(await pending).toBe('accepted')
    expect(await done).toBe('done')
    expect(version().messages.map(m => m.text)).toEqual(['Start', 'Now', 'The result'])
  })

  it('rejects changed Card context before sending', async () => {
    const { steer, send, finish, done } = await open()
    useGraph.setState({ connections: [] })
    expect(await send({ id: crypto.randomUUID(), text: 'Use that' })).toBe('next-turn')
    expect(steer).not.toHaveBeenCalled()
    finish()
    await done
  })

  it('takes back the last message sent into a working turn, and never resumes the session that saw it', async () => {
    const { done, send, finish } = await open()
    await send({ id: 'blue', text: 'Make it blue' })
    await send({ id: 'secret', text: 'PRIVATE-SLIP' })
    expect(useGraph.getState().undoStack).toHaveLength(3)
    useGraph.getState().undo()
    expect(cancel).not.toHaveBeenCalled()
    expect(useGraph.getState()).toMatchObject({ undoNoticeId: expect.any(String), undoNoticeWords: 'undoKeptAnswer' })
    expect(version().messages.map(m => m.text)).toEqual(['Start', 'Make it blue', ''])
    expect(await send({ id: 'short', text: 'Also shorter' })).toBe('accepted')
    expect(version().messages.map(m => m.text)).toEqual(['Start', 'Make it blue', 'Also shorter', ''])
    finish()
    expect(await done).toBe('done')
    expect(version().messages.map(m => m.text)).toEqual(['Start', 'Make it blue', 'Also shorter', 'The result'])
    expect(await chat('Later')).toBe('done')
    expect(request(1).conversation!.checkpoint).toBeUndefined()
    expect(JSON.stringify(request(1))).toContain('Make it blue')
    expect(JSON.stringify(request(1))).not.toContain('PRIVATE-SLIP')
  })

  it('takes the next message into a working turn after Undo and Redo of the last one', async () => {
    const { done, send, finish } = await open()
    await send({ id: 'blue', text: 'Make it blue' })
    useGraph.getState().undo()
    useGraph.getState().redo()
    expect(await send({ id: 'short', text: 'Also shorter' })).toBe('accepted')
    expect(version().messages.map(m => m.text)).toEqual(['Start', 'Make it blue', 'Also shorter', ''])
    finish()
    expect(await done).toBe('done')
    expect(await chat('Later')).toBe('done')
    expect(request(1).conversation!.checkpoint).toBeTruthy()
  })

  it('stops the turn when the Send that started it is taken back too', async () => {
    const { done, send, finish } = await open()
    await send({ id: 'blue', text: 'Make it blue' })
    useGraph.getState().undo()
    useGraph.getState().undo()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith(request(0).requestId))
    finish()
    expect(await done).toBe('canceled')
    expect(readAskV3State(useGraph.getState().graph().cardById('ask')?.meta).versions).toEqual([])
    expect(run).toHaveBeenCalledOnce()
  })

  it('never replays an unconfirmed message or invents a receipt', async () => {
    const { key, steer, done, send, finish } = await open()
    steer.mockResolvedValueOnce('next-turn').mockRejectedValueOnce(new Error('transport closed'))
    const input = { id: crypto.randomUUID(), text: 'Maybe' }
    expect(await send(input)).toBe('next-turn')
    expect(await send(input)).toBe('uncertain')
    expect(liveRoomInput(key)).toBeUndefined()
    expect(await send(input)).toBe('next-turn')
    finish()
    await done
    expect(run).toHaveBeenCalledOnce()
    expect(version().messages.map(m => m.text)).toEqual(['Start', 'The result'])
  })
})

it('asks for the session as it was before a Send that was taken back', async () => {
  expect(await chat('Pick a colour')).toBe('done')
  const { checkpoint } = version().messages[1].delivery!
  expect(await chat('PRIVATE-SLIP')).toBe('done')
  const seen = version().messages[3].delivery!.checkpoint
  useGraph.getState().undo()

  run.mockResolvedValueOnce({ ok: false, error: 'needs-history' })
  expect(await chat('Continue')).toBe('done')
  expect(request(2).conversation!.checkpoint).toBe(checkpoint)
  expect(checkpoint).not.toBe(seen)
  expect(request(3).conversation?.checkpoint).toBeUndefined()
  expect(JSON.stringify(request(3))).toContain('Pick a colour')
  for (const index of [2, 3]) expect(JSON.stringify(request(index))).not.toContain('PRIVATE-SLIP')
})

describe('group mentions', () => {
  function team() {
    useGraph.setState({
      cards: [
        { ...ask, meta: { ...ask.meta, askV3: {
          versions: [], standaloneParticipants: [
            { id: 'default', provider: 'codex', model },
            { id: 'writer', provider: 'claude-code', model: 'opus' },
            { id: 'review', provider: 'antigravity', model: 'default' },
          ],
        } } }, fact,
      ],
    })
  }
  const send = (userMessage: string) => runInlineDebate('ask', { userMessage })

  it('starts mentions together, publishes by completion, and resumes each CLI with only unseen public context', async () => {
    team()
    const finish = new Map<string, (text: string) => void>()
    const hold: InstalledAiHarnessBridge['run'] = (req, chunk, _reset, activity) => new Promise(resolve => {
      chunk('@Antigravity do not start')
      activity?.({ kind: 'command', label: 'Private task' })
      finish.set(req.harness, text => resolve({ ok: true, text }))
    })
    run.mockImplementationOnce(hold).mockImplementationOnce(hold)
    const first = send('@Codex check with @claude. @Codex')
    await vi.waitFor(() => expect(finish.size).toBe(2))
    expect(run).toHaveBeenCalledTimes(2)
    expect(version().messages.filter(m => m.streaming)).toHaveLength(2)
    expect(JSON.stringify(version())).not.toMatch(/do not start|Private task/)
    for (const [req] of run.mock.calls) {
      expect(req.prompt).toContain('in a group chat with')
      expect(req.prompt).toContain('Addressed to you now')
      expect(req.prompt).toContain('never a long redirect link')
      expect(req.prompt).not.toMatch(/Speak (directly )?as /)
      expect(req.prompt).toContain('SAVED-MATERIAL')
      expect(req.prompt).not.toMatch(/Private task|do not start/)
    }
    finish.get('claude-code')!('The gallery is open.')
    await vi.waitFor(() => expect(version().messages[1].text).toBe('The gallery is open.'))
    expect(version().messages[2].streaming).toBe(true)
    finish.get('codex')!('The park is open.')
    expect(await first).toBe('done')
    expect(run).toHaveBeenCalledTimes(2)
    expect(version().messages.slice(1).map(m => m.provider)).toEqual(['claude-code', 'codex'])
    expect(await send('@all compare. @codex')).toBe('done')
    expect(run).toHaveBeenCalledTimes(5)
    const second = (provider: string) => run.mock.calls.slice(2).find(([r]) => r.harness === provider)![0].conversation!
    expect(second('codex').checkpoint).toBeTruthy()
    expect(second('codex').message).toContain('@Claude: The gallery is open.')
    expect(second('codex').message).not.toMatch(/park is open|SAVED-MATERIAL|Private task|Final-/)
    expect(second('claude-code').message).toContain('@Codex: The park is open.')
    expect(second('claude-code').message).not.toMatch(/gallery is open|SAVED-MATERIAL|Private task|Final-/)
    expect(second('antigravity').message).toMatch(/gallery is open[\s\S]*park is open/)
    expect(await send('@Claude revise')).toBe('done')
    expect(run).toHaveBeenCalledTimes(6)
    expect(request(5).conversation?.message).not.toMatch(/park is open|gallery is open|do not start|SAVED-MATERIAL/)
  })

  it('starts a newly tagged person immediately and coalesces mentions for a busy participant', async () => {
    team()
    let release!: () => void
    run.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ ok: true, text: 'Original complete.' })
    }))
    const first = send('@Codex write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    const key = groupInputKey('ask', version().id)
    const post = liveRoomInput(key)!
    expect(await post({ id: 'unaddressed', text: 'hello' })).toBe('next-turn')
    expect(await post({ id: 'other', text: '@Claude find a venue' })).toBe('accepted')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(request(1).harness).toBe('claude-code')
    expect(await post({ id: 'correction', text: '@Codex use blue' })).toBe('accepted')
    expect(await post({ id: 'correction2', text: '@Codex or green' })).toBe('accepted')
    expect(run).toHaveBeenCalledTimes(2)
    release()
    expect(await first).toBe('done')
    expect(run).toHaveBeenCalledTimes(3)
    expect(request(2).harness).toBe('codex')
    expect(request(2).conversation?.checkpoint).toBeTruthy()
    const [history, current] = request(2).conversation!.message.split('Addressed to you now')
    expect(history).toContain('find a venue')
    expect(history).not.toContain('Original complete.')
    expect(current).toContain('use blue')
    expect(current).toContain('or green')
    expect(liveRoomInput(key)).toBeUndefined()
  })

  const hold = () => {
    const finish: Array<(text: string) => void> = []
    run.mockImplementation(() => new Promise(resolve => {
      finish.push(text => resolve({ ok: true, text }))
    }))
    return finish
  }
  const join = (provider: 'claude-code' | 'codex', id = 'late') => useGraph.getState().updateAskV3State('ask', state => ({
    ...state, standaloneParticipants: [
      ...(state.standaloneParticipants.length ? state.standaloneParticipants : [{ id: 'default', model, auto: false }]),
      { id, provider, model: provider === 'codex' ? model : 'sonnet', auto: false },
    ],
  }))
  const post = (id: string, text: string) => liveRoomInput(groupInputKey('ask', version().id))!({ id, text })

  it('starts an AI that joins a group while another works', async () => {
    team()
    const finish = hold()
    const first = send('@Codex write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    join('claude-code')
    expect(await post('late-1', '@Claude-2 say hello')).toBe('accepted')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(request(1).conversation?.message).toContain('@Claude-2 say hello')
    finish[0]('Draft complete. @Claude have a look')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(request(2).conversation?.message).toContain('Draft complete.')
    expect(JSON.stringify(request(2))).toContain('You are @Claude in a group chat')
    finish[1]('Hello.')
    finish[2]('Looks good.')
    expect(await first).toBe('done')
    expect(version().messages.map(m => m.text)).toEqual(expect.arrayContaining(['Hello.', 'Looks good.']))
  })

  it.each(['chat', 'chain'] as const)('starts a second AI beside a first %s answer that is still working', async kind => {
    const finish = hold()
    const first = kind === 'chat' ? chat('SOLO-QUESTION') : runInlineChain('ask', { targetPrompt: 'SOLO-QUESTION', targetModel: model })
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    join('claude-code')
    expect(await post('beside', '@Claude what do you think?')).toBe('accepted')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(request(1).harness).toBe('claude-code')
    expect(request(1).conversation?.message).toContain('SOLO-QUESTION')
    expect(request(1).conversation?.message).toContain('Addressed to you now\nUser: @Claude what do you think?')
    expect(await post('queued', '@Codex shorter please')).toBe('accepted')
    expect(run).toHaveBeenCalledTimes(2)
    finish[1]('A thought.')
    await vi.waitFor(() => expect(version().messages.some(m => m.text === 'A thought.')).toBe(true))
    finish[0]('Solo complete.')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(request(2).conversation?.message).toContain('Solo complete.')
    finish[2]('Shorter.')
    expect(await first).toBe('done')
    const saved = version().messages
    expect(saved.every(m => !m.streaming && !m.error && !m.provisional)).toBe(true)
    const question = saved.find(m => m.text === 'SOLO-QUESTION')!
    expect(saved.find(m => m.text === 'Solo complete.')?.replyTo).toEqual({ id: question.id })
  })

  it('keeps a solo answer as it was when someone joins but is not asked anything', async () => {
    const finish = hold()
    const first = chat('Write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    join('claude-code')
    finish[0]('Solo complete.')
    expect(await first).toBe('done')
    const last = version().messages.slice(-1)[0]
    expect(last).toMatchObject({ role: 'assistant', text: 'Solo complete.', streaming: false })
    expect(last.replyTo).toBeUndefined()
  })

  const cardTeam = () => {
    const member = (id: string, provider: string) => wire(id, { meta: { aiParticipant: { provider, model: 'default' } } } as Partial<Connection>)
    useGraph.setState({
      cards: [{ ...ask, meta: { ...ask.meta, askV3: { versions: [], standaloneParticipants: [], ownAiRemoved: true } } },
        card('news', 'Report the news.', { title: 'News Reporter' }), card('critic', 'Find mistakes.', { title: 'Critic' })],
      connections: [member('news', 'claude-code'), member('critic', 'codex')],
    })
  }
  const retitle = (id: string, title: string) => useGraph.setState(state => ({
    cards: state.cards.map(c => c.id === id ? { ...c, title } : c),
  }))
  const sentTo = (index: number) => JSON.stringify(request(index))

  it('hands work to a Card that was retitled while the other AI was still working', async () => {
    cardTeam()
    const finish = hold()
    const first = send('@Critic check this, then ask @news-reporter')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    const [critic, news] = ['codex', 'claude-code'].map(h => run.mock.calls.findIndex(([r]) => r.harness === h))
    finish[news]('Ready.')
    retitle('news', 'Editor')
    expect(await post('new-name', '@Editor anything else?')).toBe('accepted')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(request(2).harness).toBe('claude-code')
    expect(sentTo(2)).toContain('You are @Editor in a group chat')
    finish[2]('No.')
    await vi.waitFor(() => expect(version().messages.some(m => m.text === 'No.')).toBe(true))
    finish[critic]('Checked. @News-Reporter please publish.')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(4))
    expect(request(3).harness).toBe('claude-code')
    expect(request(3).conversation?.message).toContain('Checked. @Editor please publish.')
    finish[3]('Published.')
    expect(await first).toBe('done')
    expect(version().messages.every(m => !m.error && !m.provisional)).toBe(true)
  })

  it('hands work on after a new title, with nothing typed in between', async () => {
    cardTeam()
    const finish = hold()
    const first = send('@Critic check this')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    retitle('news', 'Editor')
    finish[0]('Checked. @News-Reporter please publish.')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(request(1).harness).toBe('claude-code')
    expect(sentTo(1)).toContain('You are @Editor in a group chat')
    expect(request(1).conversation?.message).toContain('Checked. @Editor please publish.')
    finish[1]('Published.')
    expect(await first).toBe('done')
  })

  it('keeps old messages with the AI they meant when two Cards swap titles', async () => {
    cardTeam()
    expect(await send('@Critic find the mistakes')).toBe('done')
    retitle('critic', 'Writer')
    retitle('news', 'Critic')
    run.mockClear()
    expect(await send('@Writer what did you find?')).toBe('done')
    expect(request(0).harness).toBe('codex')
    expect(await runInlineDebate('ask', { userMessage: '@Critic find the mistakes', newVersion: true })).toBe('done')
    expect(request(1).harness).toBe('codex')
    expect(run).toHaveBeenCalledTimes(2)
  })

  const leave = (id: string) => useGraph.getState().updateAskV3State('ask', state => ({
    ...state, standaloneParticipants: state.standaloneParticipants.filter(p => p.id !== id),
  }))

  it.each(['working', 'idle'] as const)('removes a %s AI without losing the answer another is writing', async state => {
    team()
    join('claude-code')
    const finish = hold()
    const first = send(state === 'working' ? '@Codex @Claude-2 draft it' : '@Codex draft it')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(state === 'working' ? 2 : 1))
    const theirs = version().messages.find(m => m.streaming && m.participantId === 'late')
    if (theirs) stopRoomTurn(theirs.id)
    leave('late')
    if (theirs) finish[1]('Too late.')
    finish[0]('Codex answer. @Claude-2 have a look')
    expect(await first).toBe('done')
    expect(run).toHaveBeenCalledTimes(state === 'working' ? 2 : 1)
    const saved = version().messages
    expect(saved.find(m => m.text.startsWith('Codex answer.'))).toMatchObject({ streaming: false })
    expect(saved.some(m => m.error || m.streaming || m.text === 'Too late.')).toBe(false)
  })

  it('lets the others finish when a connected Card stops being an AI', async () => {
    team()
    const wired = useGraph.getState()
    useGraph.setState({
      cards: [...wired.cards, { id: 'critic', kind: 'note', title: 'Critic', blocks: [{ id: 'c', text: 'CRITIC-BRIEF' }], position: { x: 0, y: 0 } }],
      connections: [...wired.connections, {
        id: 'w-critic', from: { cardId: 'critic' }, to: { cardId: 'ask' }, role: 'feeds', strength: 'strong', polarity: 'helps',
        meta: { aiParticipant: { model: 'sonnet', provider: 'claude-code' } },
      }],
    })
    const finish = hold()
    const first = send('@Critic @Codex draft it')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    const theirs = version().messages.find(m => m.streaming && m.participantId === 'wire:w-critic')!
    stopRoomTurn(theirs.id)
    useGraph.getState().removeAskParticipant('ask', 'wire:w-critic')
    const at = run.mock.calls.findIndex(([r]) => r.harness === 'codex')
    finish[1 - at]('Too late.')
    finish[at]('Codex answer.')
    expect(await first).toBe('done')
    const saved = version().messages
    expect(saved.find(m => m.text === 'Codex answer.')).toMatchObject({ streaming: false })
    expect(saved.some(m => m.error || m.streaming || m.text === 'Too late.')).toBe(false)
    expect(JSON.stringify(request(at))).not.toContain('CRITIC-BRIEF')
    expect(useGraph.getState().connections.find(c => c.id === 'w-critic')?.meta?.aiParticipant).toBeUndefined()
  })

  it('keeps the first answer when the only other AI is removed', async () => {
    const finish = hold()
    const first = chat('Write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    join('claude-code')
    leave('late')
    finish[0]('Solo complete.')
    expect(await first).toBe('done')
    expect(version().messages.slice(-1)[0]).toMatchObject({ text: 'Solo complete.', streaming: false })
  })

  it.each([
    ['its × is clicked', () => useGraph.getState().removeAskParticipant('ask', 'wire:w-critic')],
    ['its wire is deleted', () => useGraph.getState().deleteConnections(['w-critic'])],
    ['its wire becomes Avoid', () => useGraph.getState().setConnectionRole('w-critic', { kind: 'avoid' })],
    ['its Card is deleted', () => useGraph.getState().deleteCard('critic')],
    ['its Card is deleted in a selection', () => useGraph.getState().deleteCardsAndConnections(['critic'], ['w-critic'])],
  ] as const)('stops a Card AI when %s, and the rest carry on', async (_how, remove) => {
    team()
    const wired = useGraph.getState()
    useGraph.setState({
      cards: [...wired.cards, { id: 'critic', kind: 'note', title: 'Critic', blocks: [{ id: 'c', text: 'CRITIC-BRIEF' }], position: { x: 0, y: 0 } }],
      connections: [...wired.connections, {
        id: 'w-critic', from: { cardId: 'critic' }, to: { cardId: 'ask' }, role: 'feeds', strength: 'strong', polarity: 'helps',
        meta: { aiParticipant: { model: 'sonnet', provider: 'claude-code' } },
      }],
    })
    const finish = hold()
    const first = send('@Critic @Codex draft it')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    const at = run.mock.calls.findIndex(([r]) => r.harness === 'codex')
    remove()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith(request(1 - at).requestId))
    finish[1 - at]('Too late. @Codex redo it')
    finish[at]('Codex answer. @Critic @Claude carry on')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    finish[2]('Claude answer. @Codex fix it')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(4))
    expect(request(3).harness).toBe('codex')
    finish[3]('Fixed.')
    expect(await first).toBe('done')
    expect(run).toHaveBeenCalledTimes(4)
    const saved = version().messages
    expect(saved.some(m => m.error || m.streaming || m.text.startsWith('Too late.'))).toBe(false)
    expect(saved[saved.length - 1]).toMatchObject({ text: 'Fixed.' })
    for (const i of [at, 2, 3]) expect(JSON.stringify(request(i))).not.toContain('CRITIC-BRIEF')
  })

  it('takes back only the question asked last, and lets the first answer finish', async () => {
    team()
    const finish = hold()
    const first = send('@Codex write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    expect(await post('venue', '@Claude find a venue')).toBe('accepted')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(useGraph.getState().undoStack).toHaveLength(2)

    useGraph.getState().undo()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith(request(1).requestId))
    expect(cancel).not.toHaveBeenCalledWith(request(0).requestId)
    expect(useGraph.getState().undoNoticeId).toBeNull()
    finish[1]('Too late. @Antigravity check it')
    finish[0]('Draft complete.')
    expect(await first).toBe('done')
    expect(run).toHaveBeenCalledTimes(2)
    expect(version().messages.map(m => m.text)).toEqual(['@Codex write a draft', 'Draft complete.'])
  })

  it('never starts a waiting question that was taken back', async () => {
    team()
    const finish = hold()
    const first = send('@Codex write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    await post('blue', '@Codex use blue')
    await post('secret', '@Codex PRIVATE-SLIP')
    useGraph.getState().undo()
    finish[0]('Draft complete.')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(sentTo(1)).toContain('use blue')
    expect(sentTo(1)).not.toContain('PRIVATE-SLIP')
    finish[1]('Blue draft.')
    expect(await first).toBe('done')
    expect(run).toHaveBeenCalledTimes(2)
    expect(version().messages.find(m => m.text === 'Blue draft.')?.replyTo).toEqual({ id: 'blue' })
  })

  it('still asks an AI that another one mentions after its own question was taken back', async () => {
    team()
    const finish = hold()
    const first = send('@Codex write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    await post('venue', '@Claude find a venue')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    useGraph.getState().undo()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith(request(1).requestId))
    finish[1]('Too late.')
    finish[0]('Draft complete. @Claude check it')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(request(2).harness).toBe('claude-code')
    finish[2]('Checked.')
    expect(await first).toBe('done')
    expect(version().messages.map(m => m.text)).toEqual(['@Codex write a draft', 'Draft complete. @Claude check it', 'Checked.'])
  })

  it.each([false, true])('starts nothing when the only waiting question was taken back, with Redo: %s', async (redo) => {
    team()
    const finish = hold()
    const first = send('@Codex write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    await post('blue', '@Codex use blue')
    useGraph.getState().undo()
    if (redo) useGraph.getState().redo()
    finish[0]('Draft complete.')
    expect(await first).toBe('done')
    expect(run).toHaveBeenCalledOnce()
    expect(version().messages.some(m => m.id === 'blue')).toBe(redo)
    expect(useGraph.getState().undoNoticeWords === 'redoDidNotAsk' && useGraph.getState().undoNoticeId !== null).toBe(redo)
  })

  it('asks again without a question that was taken back while the next reply was prepared', async () => {
    team()
    const finish = hold()
    const first = send('@Codex write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    await post('blue', '@Codex use blue')
    await post('secret', '@Claude PRIVATE-SLIP')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    const { boardFolders } = window.eidoWorkspaces!
    let undone = 0
    Object.assign(window.eidoWorkspaces!, {
      boardFolders: async (ideaId: string) => {
        if (!undone && version().messages.some(m => m.streaming && m.replyTo?.id === 'blue')) {
          undone++
          useGraph.getState().undo()
        }
        return boardFolders(ideaId)
      },
    })
    finish[0]('Draft complete.')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(undone).toBe(1)
    expect(sentTo(2)).toContain('use blue')
    expect(sentTo(2)).not.toContain('PRIVATE-SLIP')
    finish[1]('Too late.')
    finish[2]('Blue draft.')
    expect(await first).toBe('done')
    expect(run).toHaveBeenCalledTimes(3)
    expect(version().messages.map(m => m.text)).toEqual([
      '@Codex write a draft', '@Codex use blue', 'Draft complete.', 'Blue draft.',
    ])
  })

  it('keeps a reply to two questions when only the later one is taken back', async () => {
    team()
    const finish = hold()
    const first = send('@Codex write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    await post('blue', '@Codex use blue')
    await post('green', '@Codex or green')
    finish[0]('Draft complete.')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    useGraph.getState().undo()
    expect(useGraph.getState()).toMatchObject({ undoNoticeId: expect.any(String), undoNoticeWords: 'undoKeptAnswer' })
    finish[1]('Blue or green draft.')
    expect(await first).toBe('done')
    expect(cancel).not.toHaveBeenCalled()
    expect(version().messages.map(m => m.text)).toEqual(expect.arrayContaining(['@Codex use blue', 'Blue or green draft.']))
    expect(version().messages.some(m => m.id === 'green')).toBe(false)
    useGraph.getState().undo()
    expect(version().messages.map(m => m.text)).toEqual(['@Codex write a draft', 'Draft complete.'])
  })

  it('stops everyone when a joined run is stopped', async () => {
    const finish = hold()
    const first = chat('Write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    join('claude-code')
    expect(await post('beside', '@Claude hello')).toBe('accepted')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    cancelAskV3Run('ask')
    finish.forEach(end => end('Too late.'))
    expect(await first).toBe('canceled')
    expect(version().messages.some(m => m.streaming || m.text === 'Too late.')).toBe(false)
  })

  it('stops the Run of an Ask AI Card that is deleted in a selection', async () => {
    const finish = hold()
    useGraph.setState({
      cards: [...useGraph.getState().cards, { id: 'beside', kind: 'note', blocks: [], position: { x: 0, y: 0 } }],
    })
    const first = chat('Write a draft')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    useGraph.getState().deleteCardsAndConnections(['beside', 'ask'], [])
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith(request(0).requestId))
    finish[0]('Too late.')
    expect(await first).toBe('plan-changed')
    expect(useGraph.getState().cards.some((card) => card.id === 'ask' || card.id === 'beside')).toBe(false)
  })

  it('keeps ordinary finals passive until a later mention and does not wake participants from replayed history', async () => {
    team()
    run.mockResolvedValueOnce({ ok: true, text: 'The theme is indigo.' })
    expect(await send('@Claude pick a theme')).toBe('done')
    expect(run).toHaveBeenCalledTimes(1)
    expect(request(0).harness).toBe('claude-code')
    expect(await send('@Codex write the page')).toBe('done')
    expect(run).toHaveBeenCalledTimes(2)
    expect(request(1).conversation?.message).toContain('@Claude: The theme is indigo.')
    expect(request(1).conversation?.message).toContain('Addressed to you now\nUser: @Codex write the page')
    run.mockResolvedValueOnce({ ok: false, error: 'needs-history' })
    expect(await send('@Codex revise')).toBe('done')
    expect(request(3).prompt).toContain('The theme is indigo.')
    expect(run).toHaveBeenCalledTimes(4)
  })

  it('updates the roster of an existing CLI once when a new participant joins', async () => {
    team()
    expect(await send('@Codex get started')).toBe('done')
    const checkpoint = version().messages[1].delivery!.checkpoint
    useGraph.setState(state => ({
      cards: [...state.cards, card('extra', 'PRIVATE-MATERIAL', { title: 'Artist' })],
      connections: [...state.connections, wire('extra', { meta: { aiParticipant: { provider: 'codex', model } } })],
    }))
    expect(await send('@Codex continue')).toBe('done')
    const next = request(1).conversation!
    expect(next.checkpoint).toBe(checkpoint)
    expect(next.context).toBe(request(0).conversation!.context)
    expect(next.message).toContain('group chat with the user and @Artist')
    expect(next.message).not.toMatch(/SAVED-MATERIAL|PRIVATE-MATERIAL|get started/)
    expect(await send('@Codex finish')).toBe('done')
    expect(request(2).conversation?.message).not.toContain('in a group chat with')
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('routes explicit peer requests from finals, skipping self, previous mentions, commentary, and repeated cycles', async () => {
    team()
    run.mockResolvedValueOnce({ ok: true, text: '@Claude choose a colour' })
      .mockResolvedValueOnce({ ok: true, text: 'Blue. @Codex try it.' })
      .mockResolvedValueOnce({ ok: true, text: '@Claude thanks. @Codex' })
    expect(await send('@Codex begin')).toBe('done')
    expect(run.mock.calls.map(([r]) => r.harness)).toEqual(['codex', 'claude-code', 'codex'])
    expect(request(1).conversation?.message).toContain('Addressed to you now\n@Codex: @Claude choose a colour')
    expect(request(2).conversation?.message).toContain('@Claude: Blue. @Codex try it.')
    expect(request(2).conversation?.message).not.toMatch(/choose a colour|@Codex begin/)
    expect(version().messages.map(m => m.role)).toEqual(['user', 'speaker', 'speaker', 'speaker'])
  })

  it('keeps the question when a failed participant is asked again while another still answers it', async () => {
    team()
    const finish = new Map<string, (result: Awaited<ReturnType<InstalledAiHarnessBridge['run']>>) => void>()
    const hold: InstalledAiHarnessBridge['run'] = req => new Promise(resolve => { finish.set(req.harness, resolve) })
    run.mockImplementationOnce(hold).mockImplementationOnce(hold)
    const first = send('@Codex @Claude OPEN-QUESTION')
    await vi.waitFor(() => expect(finish.size).toBe(2))
    finish.get('claude-code')!({ ok: false, error: 'failed' })
    await vi.waitFor(() => expect(version().messages.some(m => m.error)).toBe(true))
    expect(await liveRoomInput(groupInputKey('ask', version().id))!({ id: 'again', text: '@Claude try again' })).toBe('accepted')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(request(2).conversation?.message).toContain('OPEN-QUESTION')
    finish.get('codex')!({ ok: true, text: 'Codex answer.' })
    await first
    expect(await send('@Antigravity sum up')).toBe('done')
    expect(request(3).conversation?.message).toMatch(/OPEN-QUESTION[\s\S]*Codex answer/)
    expect(await send('@Codex continue')).toBe('done')
    expect(request(4).conversation?.checkpoint).toBeTruthy()
  })

  it('still routes a peer request after another participant failed out of order', async () => {
    team()
    const finish = new Map<string, (result: Awaited<ReturnType<InstalledAiHarnessBridge['run']>>) => void>()
    const hold: InstalledAiHarnessBridge['run'] = req => new Promise(resolve => { finish.set(req.harness, resolve) })
    run.mockImplementationOnce(hold).mockImplementationOnce(hold).mockImplementationOnce(hold)
    const first = send('@all go')
    await vi.waitFor(() => expect(finish.size).toBe(3))
    finish.get('claude-code')!({ ok: false, error: 'failed' })
    await vi.waitFor(() => expect(version().messages.some(m => m.error)).toBe(true))
    finish.get('antigravity')!({ ok: true, text: '@Claude please try again.' })
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(4))
    expect(request(3).harness).toBe('claude-code')
    finish.get('codex')!({ ok: true, text: '@Antigravity one more check.' })
    expect(await first).toBe('failed')
    expect(run.mock.calls.map(([r]) => r.harness).slice(3)).toEqual(['claude-code', 'antigravity'])
    expect(version().messages.some(m => m.provisional || m.streaming)).toBe(false)
  })

  it('requires a valid group address and only delivers attached material to the user’s recipients', async () => {
    team()
    expect(await send('Anyone?')).toBe('failed')
    expect(await send('@Nobody @all')).toBe('failed')
    expect(run).not.toHaveBeenCalled()
    run.mockResolvedValueOnce({ ok: true, text: '@all please comment' })
    expect(await runInlineDebate('ask', { userMessage: '@Codex look', attachments: [{
      id: 'photo', kind: 'image', name: 'poster.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,QUJD',
      size: 3, createdAt: new Date().toISOString(),
    }] })).toBe('done')
    expect(run).toHaveBeenCalledTimes(3)
    expect(request(0).assets).toHaveLength(1)
    expect(request(1).assets).toHaveLength(0)
    expect(request(2).assets).toHaveLength(0)
  })

  it.each([
    ['its first answer', '@Codex FIRST-QUESTION'],
    ['a shared question that Claude answered', '@Codex @Claude FIRST-QUESTION'],
  ])('still asks the waiting messages after an AI fails %s', async (_name, first) => {
    team()
    const settle: Array<(answer: Awaited<ReturnType<InstalledAiHarnessBridge['run']>>) => void> = []
    run.mockImplementation(() => new Promise(resolve => { settle.push(resolve) }))
    const done = send(first)
    const count = first.includes('@Claude') ? 2 : 1
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(count))
    if (count === 2) {
      settle[run.mock.calls.findIndex(([r]) => r.harness === 'claude-code')]({ ok: true, text: 'Claude answer.' })
      await vi.waitFor(() => expect(version().messages.some(m => m.text === 'Claude answer.')).toBe(true))
    }
    expect(await post('waiting', '@Codex WAITING-ONE')).toBe('accepted')
    expect(await post('waiting2', '@Codex WAITING-TWO')).toBe('accepted')
    settle[run.mock.calls.findIndex(([r]) => r.harness === 'codex')]({ ok: false, error: 'failed' })
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(count + 1))
    expect(request(count).harness).toBe('codex')
    const current = request(count).conversation!.message.split('Addressed to you now')[1]
    expect(current).toContain('WAITING-ONE')
    expect(current).toContain('WAITING-TWO')
    expect(current).not.toContain('FIRST-QUESTION')
    settle[count]({ ok: true, text: 'Answered.' })
    expect(await done).toBe('failed')
    expect(version().messages.slice(-1)[0]).toMatchObject({ text: 'Answered.', replyTo: { id: 'waiting2' } })
  })

  it('keeps a waiting message when a later one follows the failed answer', () => {
    const createdAt = '2026-01-01T00:00:00.000Z'
    const user = (id: string) => ({ id, role: 'user' as const, text: id, createdAt })
    const history = [user('first'), user('waiting'), { id: 'error', role: 'speaker' as const, text: '', error: 'Failed', participantId: 'default', createdAt }, user('later')]
    const board = { cards: [ask], connections: [] } as unknown as Parameters<typeof publicTurnHistory>[1]
    const seats = [{ id: 'default', model }, { id: 'writer', model: 'opus' }] as Parameters<typeof publicTurnHistory>[2]
    expect(publicTurnHistory(history, board, seats, false, [], ['waiting', 'later']).map(m => m.id)).toEqual(['waiting', 'later'])
    expect(publicTurnHistory(history, board, seats).map(m => m.id)).toEqual(['later'])
  })

  it('keeps messages waiting for the others when one AI changes model', async () => {
    team()
    const finish = hold()
    const done = send('@Codex @Claude go')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    const at = (harness: string) => run.mock.calls.findIndex(([r]) => r.harness === harness)
    expect(await post('claude', '@Claude CLAUDE-NEXT')).toBe('accepted')
    expect(await post('codex', '@Codex CODEX-NEXT')).toBe('accepted')
    finish[at('claude-code')]('Claude answer.')
    useGraph.getState().updateAskV3State('ask', state => ({
      ...state, standaloneParticipants: state.standaloneParticipants.map(p => p.id === 'writer' ? { ...p, model: 'sonnet' } : p),
    }))
    await new Promise(resolve => setTimeout(resolve, 20))
    finish[at('codex')]('Codex answer.')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(request(2).harness).toBe('codex')
    expect(request(2).conversation?.message).toContain('CODEX-NEXT')
    finish[2]('Codex second answer.')
    expect(await done).toBe('plan-changed')
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('never routes an interrupted final and keeps the other recipient alive on failure', async () => {
    team()
    run.mockResolvedValueOnce({ ok: false, error: 'failed' })
      .mockResolvedValueOnce({ ok: true, text: 'Still here.' })
    expect(await send('@Codex @Claude go')).toBe('failed')
    expect(run).toHaveBeenCalledTimes(2)
    expect(version().messages.some(m => m.text === 'Still here.')).toBe(true)
    run.mockImplementationOnce(async () => {
      cancelAskV3Run('ask')
      return { ok: true, text: '@all do it again' }
    })
    expect(await send('@Claude try')).toBe('canceled')
    expect(run).toHaveBeenCalledTimes(3)
  })
})

describe('native Ask turns', () => {
  it('sends one full prompt, then only the next question and an exact checkpoint, scoped to this version', async () => {
    expect(await runInlineAnswer('ask', 'Write the draft', model)).toBe('done')
    const first = request(0)
    const key = JSON.stringify(['room', 'board', 'ask', version().id, 'default'])
    expect(first).toMatchObject({ harness: 'codex', workspaceId: folder, conversation: { key, history: [] } })
    expect(first.cardId).toBe('ask')
    expect(first.prompt).toContain('SAVED-MATERIAL')
    expect(first.conversation!.message).toContain('Write the draft')
    expect(version().messages[1]).toMatchObject({ provider: 'codex', participantId: 'default', text: 'Final-1' })
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('fresh')
    const after = await extendCheckpoint('', 'user', first.conversation!.message)
    const checkpoint = await extendCheckpoint(after, 'assistant', 'Final-1')
    expect(await chat('Make it shorter')).toBe('done')
    expect(request(1)).toMatchObject({
      prompt: 'Continue', assets: [], conversation: { key, checkpoint, message: 'Make it shorter', history: [] },
    })
    expect(version().messages[3].delivery?.receipt).toEqual(version().messages[1].delivery?.receipt)
    expect(JSON.stringify(request(1))).not.toMatch(/SAVED-MATERIAL|Write the draft|Final-1/)
    expect(await runInlineAnswer('ask', 'New version', model)).toBe('done')
    expect(request(2).conversation?.key).not.toBe(key)
    expect(request(2).conversation?.checkpoint).toBeUndefined()
    expect(request(2).prompt).toContain('SAVED-MATERIAL')
  })

  it('adds the latest changes on send, then restores current material after a missing session', async () => {
    await runInlineAnswer('ask', 'Start', model)
    useGraph.setState(({ cards }) => ({
      cards: [...cards, card('other', 'NEW-FACT')], connections: [wire('source'), wire('other')],
    }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(await chat('Add one')).toBe('done')
    expect(request(1).conversation?.message).toContain('NEW-FACT')
    expect(JSON.stringify(request(1))).not.toContain('SAVED-MATERIAL')
    useGraph.getState().setCardText('other', 'EDITED')
    expect(await chat('Use the edit')).toBe('done')
    expect(request(2).conversation?.message).toContain('EDITED')
    expect(JSON.stringify(request(2))).not.toMatch(/SAVED-MATERIAL|NEW-FACT/)
    run.mockResolvedValueOnce({ ok: false, error: 'needs-history' })
    expect(await chat('Again')).toBe('done')
    expect(request(3).conversation?.message).toBe('Again')
    expect(request(4).prompt).toContain('SAVED-MATERIAL')
    expect(request(4).prompt).toContain('EDITED')
    expect(request(4).prompt).not.toContain('NEW-FACT')
    expect(request(4).conversation?.checkpoint).toBeUndefined()
    const after = await extendCheckpoint('', 'user', request(4).conversation!.message)
    const checkpoint = await extendCheckpoint(after, 'assistant', 'Final-4')
    await chat('One more')
    expect(request(5).conversation?.checkpoint).toBe(checkpoint)
    expect(request(5).conversation?.message).toBe('One more')
  })

  it('rebuilds from live connections if a Card disappears before a safe restore', async () => {
    await runInlineAnswer('ask', 'Start', model)
    useGraph.getState().setCardText('source', 'REMOVED-MATERIAL')
    run.mockImplementationOnce(async () => {
      useGraph.setState({ connections: [] })
      return { ok: false, error: 'needs-history' }
    })
    expect(await chat('Check')).toBe('done')
    expect(request(1).conversation?.message).toContain('REMOVED-MATERIAL')
    expect(JSON.stringify(request(2))).not.toMatch(/REMOVED-MATERIAL|SAVED-MATERIAL/)
    expect(version().messages[3].delivery?.receipt.parts).toEqual([])
    useGraph.setState({ connections: [wire('source')] })
    expect(await chat('Another')).toBe('done')
    expect(request(3).conversation?.message).toContain('REMOVED-MATERIAL')
  })

  it('ignores failed turns and never retries an uncertain result', async () => {
    await runInlineAnswer('ask', 'Start', model)
    run.mockResolvedValueOnce({ ok: false, error: 'failed' })
    expect(await chat('Never play again')).toBe('failed')
    expect(run).toHaveBeenCalledTimes(2)
    useGraph.getState().updateAskV3State('ask', state => ({
      ...state,
      versions: state.versions.map(v => ({
        ...v, messages: v.messages.map((m, i) => i === 1 ? { ...m, text: 'Edited answer' } : m),
      })),
    }))
    expect(await chat('Next')).toBe('done')
    expect(request(2).conversation?.checkpoint).toBeUndefined()
    expect(request(2).prompt).toContain('Edited answer')
    expect(request(2).prompt).not.toContain('Never play again')
  })

  it('isolates two same-model seats and gives each only unseen public turns and its own brief', async () => {
    useGraph.setState({
      cards: [ask, fact, card('brief', 'PRIVATE purple')],
      connections: [wire('brief', { meta: { aiParticipant: { model, provider: 'codex' } } }), wire('source')],
    })
    expect(await runRound('ask', { userMessage: 'Pitch' })).toBe('done')
    expect(request(0).prompt).toContain('PRIVATE purple')
    expect(request(1).prompt).not.toContain('PRIVATE purple')
    expect(request(1).prompt).toContain('Final-1')
    expect(request(1).conversation?.key).not.toBe(request(0).conversation?.key)
    expect(await runRound('ask')).toBe('done')
    expect(request(2).conversation?.message).toContain('Final-2')
    expect(request(2).conversation?.message).not.toMatch(/PRIVATE purple|SAVED-MATERIAL|Final-1|outline|Debate so far|Give one sharp/)
    expect(request(3).conversation?.message).toContain('Final-3')
    expect(request(3).conversation?.message).not.toMatch(/Final-2|PRIVATE purple|SAVED-MATERIAL/)
    for (const [req] of run.mock.calls) {
      expect(req.workspaceId).toBe(folder)
      expect(req.skill).toBeUndefined()
    }
    expect(skills).not.toHaveBeenCalled()
  })

  it('starts a fresh session without a formerly shared Card when it becomes private', async () => {
    await runInlineAnswer('ask', 'Start', model)
    useGraph.setState({ connections: [wire('source', { meta: { aiParticipant: { model, provider: 'codex' } } })] })
    expect(await runInlineDebate('ask', { participantId: 'default' })).toBe('done')
    expect(request(1).prompt).not.toContain('SAVED-MATERIAL')
    expect(request(1).conversation?.checkpoint).toBeUndefined()
  })

  it('only sends explicit solo skills, and aborts the device request on Board switch', async () => {
    await runInlineAnswer('ask', '/outline poster', model)
    expect(request(0).skill).toEqual({ name: 'outline', args: 'poster' })
    run.mockImplementationOnce(async (_req, chunk) => {
      useGraph.setState({ currentIdeaId: 'elsewhere' })
      chunk('Late text')
      return { ok: false, error: 'canceled' }
    })
    expect(await chat('Continue')).toBe('plan-changed')
    expect(cancel).toHaveBeenCalledWith(request(1).requestId)
    expect(request(1).skill).toBeUndefined()
    expect(JSON.stringify(version().messages)).not.toContain('Late text')
  })

  it('stops live work and reports unavailable tools without inventing an answer', async () => {
    run.mockImplementationOnce(async (_req, chunk) => {
      chunk('partial')
      cancelAskV3Run('ask')
      return { ok: false, error: 'canceled' }
    })
    expect(await runInlineAnswer('ask', 'Start', model)).toBe('canceled')
    expect(cancel).toHaveBeenCalledWith(request(0).requestId)
    expect(version().messages[1].delivery).toBeUndefined()
    const onSetup = vi.fn()
    run.mockResolvedValueOnce({ ok: false, error: 'unavailable' })
    expect(await chat('Next', { onSetup })).toBe('failed')
    expect(onSetup).toHaveBeenCalledWith('codex', 'errHarnessUnavailable')
    expect(version().messages[3]).toMatchObject({ streaming: false, text: '', error: expect.any(String) })
    expect(request(1).prompt).not.toContain('partial')
  })

  it('compacts a changed Card once before sending the update', async () => {
    await runInlineAnswer('ask', 'Start', model)
    useGraph.setState(({ settings, cards }) => ({
      cards: [cards[0], card('source', 'REVISION', { title: 'Revision' })],
      connections: [wire('source', { strength: 'weak' })],
      settings: { ...settings, compactionMode: 'eager' },
    }))
    expect(await chat('Proceed')).toBe('done')
    expect(request(1).prompt).toContain('REVISION')
    expect(request(2).conversation?.message).toContain('Context update')
    expect(request(2).conversation?.message).not.toContain('REVISION')
    expect(await chat('Next')).toBe('done')
    expect(request(3).conversation?.message).toBe('Next')
  })

  it('runs a skill for a specific AI on the Board and rejects an ambiguous group command', async () => {
    useGraph.setState({
      cards: [ask, fact, card('brief', 'PRIVATE purple')],
      connections: [wire('brief', { meta: { aiParticipant: { model, provider: 'codex' } } }), wire('source')],
    })
    expect(await runInlineDebate('ask', { userMessage: '/outline pitch' })).toBe('failed')
    expect(run).not.toHaveBeenCalled()
    expect(await runInlineDebate('ask', { userMessage: '/outline pitch', participantId: 'wire:brief-wire' })).toBe('done')
    expect(run).toHaveBeenCalledTimes(1)
    expect(request(0).skill).toEqual({ name: 'outline', args: 'pitch' })
    expect(request(0).workspaceId).toBe(folder)
  })

  it('keeps the final standalone speaker’s provider, model and reasoning in the same Board folder', async () => {
    const guest = { id: 'guest', provider: 'claude-code', model: 'opus', reasoningEffort: 'high' }
    useGraph.setState({ cards: [
      { ...ask, meta: { ...ask.meta, askV3: { versions: [], standaloneParticipants: [guest] } } }, fact,
    ] })
    expect(await runInlineAnswer('ask', 'Draft', model)).toBe('done')
    expect(request(0)).toMatchObject({ harness: 'claude-code', model: 'opus', reasoningEffort: 'high' })
    expect(request(0).workspaceId).toBe(folder)
    expect(askStepFreshness(useGraph.getState().snapshot(), 'ask').reason).toBe('fresh')
  })

  it('keeps saved slash text inert during automatic chain refresh and runs only the explicit target skill', async () => {
    const upstream = card('upstream', '/outline private task', {
      kind: 'askAi', model, meta: { aiProvider: 'codex' },
    })
    useGraph.setState({ cards: [ask, upstream], connections: [wire('upstream')] })
    expect(await runInlineChain('ask', { targetPrompt: '/outline poster', targetModel: model })).toBe('done')
    expect(request(0).prompt).toContain('/outline private task')
    expect(request(0).skill).toBeUndefined()
    expect(request(1).skill).toEqual({ name: 'outline', args: 'poster' })
    expect(skills).toHaveBeenCalledTimes(1)
  })

  it('gives a directed second AI the unanswered question without replaying failed turns', async () => {
    useGraph.setState({
      cards: [ask, fact],
      connections: [wire('source', { meta: { aiParticipant: { model, provider: 'codex' } } })],
    })
    run.mockImplementationOnce(async (_request, chunk) => {
      chunk('Unfinished reply')
      return { ok: false, error: 'failed' }
    })
    const onFirstReply = vi.fn()
    expect(await runInlineDebate('ask', { userMessage: '@Codex What color?', onFirstReply })).toBe('failed')
    expect(onFirstReply).not.toHaveBeenCalled()
    expect(await runInlineDebate('ask', { participantId: 'default', onFirstReply })).toBe('done')
    expect(onFirstReply).toHaveBeenCalledTimes(1)
    expect(request(1).prompt).toContain('What color?')
    expect(request(1).prompt).not.toContain('Unfinished reply')
    const firstCheckpoint = version().messages[2].delivery!.checkpoint
    run.mockResolvedValueOnce({ ok: false, error: 'failed' })
    expect(await runInlineDebate('ask', { userMessage: '@Codex Discard this' })).toBe('failed')
    expect(await runInlineDebate('ask', { userMessage: 'A new question', participantId: 'default' })).toBe('done')
    expect(request(3).conversation?.checkpoint).toBe(firstCheckpoint)
    expect(request(3).conversation?.message).toContain('A new question')
    expect(request(3).conversation?.message).not.toMatch(/Discard this|Unfinished reply|What color/)
  })

  it('acknowledges the first accepted answer once even when a later AI fails', async () => {
    useGraph.setState({
      cards: [ask, fact],
      connections: [wire('source', { meta: { aiParticipant: { model, provider: 'codex' } } })],
    })
    run.mockResolvedValueOnce({ ok: true, text: 'First accepted' })
      .mockResolvedValueOnce({ ok: false, error: 'failed' })
    const onFirstReply = vi.fn()
    expect(await runInlineDebate('ask', { userMessage: '@all Ask both', onFirstReply })).toBe('failed')
    expect(onFirstReply).toHaveBeenCalledTimes(1)
    expect(version().messages.filter(m => m.role === 'user').map(m => m.text)).toEqual(['@all Ask both'])
    expect(version().messages.filter(m => m.text === 'First accepted')).toHaveLength(1)
  })

  it.each(['stop', 'board change'] as const)('holds a native chain slot until the bridge settles after %s', async action => {
    let started!: () => void
    let finished!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const releasing = new Promise<void>(resolve => { finished = resolve })
    run.mockImplementationOnce(async () => {
      started()
      await releasing
      return { ok: false, error: 'canceled' }
    })
    const chain = runInlineChain('ask', { targetPrompt: 'Start' })
    await entered
    if (action === 'stop') cancelAskV3Run('ask')
    else useGraph.setState({ currentIdeaId: 'new-board' })
    expect(cancel).toHaveBeenCalledWith(request(0).requestId)
    expect(isAskV3Stopping('ask')).toBe(true)
    expect(await chat('Do not overlap')).toBe('busy')
    expect(run).toHaveBeenCalledTimes(1)
    finished()
    expect(await chain).toBe(action === 'stop' ? 'canceled' : 'plan-changed')
    expect(isAskV3Running('ask')).toBe(false)
  })
})
