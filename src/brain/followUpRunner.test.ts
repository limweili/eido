import { appendFollowUpMessage } from '../graph/fixtures/appendFollowUpMessage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import type { Card, FollowUpMessage, RunRecord } from '../graph/types'
import { PROFILE_REVIEW_MODEL } from '../shared/profileReviewPolicy'
import * as aiAccess from './aiAccess'
import {
  buildFollowUpInstruction,
  cancelFollowUp,
  forgetCardNotesForTests,
  runFollowUp,
  type FollowUpStream,
} from './followUpRunner'
import { CARD_COMPACTION_SYSTEM_PROMPT, CARD_HANDOFF_PREAMBLE } from './cardContextCompaction'
import { recordModelWindow, resetModelWindowsForTests } from './modelWindows'
import { resetOpenRouterCatalogForTests, seedOpenRouterCatalogForTests } from './openRouterCatalog'
import { resetTokenCalibrationForTests } from './tokenCalibration'

it('rejects a combined receipt over the saved-content limit before admitting a turn', async () => {
  const stream = vi.fn()
  const inputs = Array.from({ length: 51 }, (_, index) => ({
    sourceId: String(index), fingerprint: 'revision', title: 'Source', text: 'previously sent',
  }))
  await expect(runFollowUp('v1', 'Again', { stream, inputs })).resolves.toMatchObject({
    ok: false, message: 'errTooLong',
  })
  expect(stream).not.toHaveBeenCalled()
})

function resetStore() {
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    selection: null,
    selectedCardIds: [],
    saveState: 'saved',
    hydrated: false,
    currentIdeaId: null,
    keyPromptOpen: false,
    settings: {
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      reasoningEffort: 'medium',
    },
  })
}

function card(id: string, text: string): Card {
  return {
    id,
    kind: 'askAi',
    blocks: [{ id: `${id}-b`, text }],
    position: { x: 0, y: 0 },
  }
}

function run(
  id: string,
  compiledInstruction: string,
  provider: RunRecord['provider'] = 'openrouter',
): RunRecord {
  return {
    id,
    startedAt: '2026-01-01T00:00:00.000Z',
    askAiCardId: 'ask',
    model: 'stored/model',
    provider,
    usedCardIds: ['note-old'],
    usedConnectionIds: ['conn-old'],
    modIds: [],
    appliedMods: [],
    compiledInstruction,
    producedVersionId: 'v1',
    status: 'done',
  }
}

function prior(id: string, role: FollowUpMessage['role'], text: string): FollowUpMessage {
  return {
    id,
    role,
    text,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'complete',
  }
}

beforeEach(() => {
  resetStore()
  forgetCardNotesForTests()
  resetModelWindowsForTests()
  resetTokenCalibrationForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('buildFollowUpInstruction', () => {
  it('combines frozen run context, selected result text, prior thread, and the new question', () => {
    const instruction = buildFollowUpInstruction({
      originalInstruction: 'FROZEN CONTEXT',
      resultText: 'Original answer.',
      priorMessages: [prior('p1', 'user', 'Earlier?'), prior('p2', 'assistant', 'Earlier answer.')],
      question: 'What changed?',
    })

    expect(instruction).toContain('FROZEN CONTEXT')
    expect(instruction).toContain('Original answer.')
    expect(instruction).toContain('User: Earlier?')
    expect(instruction).toContain('Assistant: Earlier answer.')
    expect(instruction).toContain('What changed?')
  })
})

describe('native result continuation', () => {
  it('uses the result version and frozen visible history on its Card provider', async () => {
    const bridgeRun = vi.fn(async (_request: unknown, onChunk: (text: string) => void, onReset?: () => void) => {
      onChunk('Interim tool preamble')
      onReset?.()
      onChunk('A follow-up answer')
      return { ok: true as const, text: 'A follow-up answer' }
    })
    vi.stubGlobal('window', { eidoAiHarness: { run: bridgeRun, cancel: vi.fn() } })
    useGraph.setState((state) => ({
      currentIdeaId: 'idea-native',
      settings: { ...state.settings, provider: 'openrouter', apiKey: '', model: 'remote/model' },
      cards: [{ ...card('ask', 'NEW LIVE TASK MUST NOT ENTER'), model: 'default', meta: { aiProvider: 'codex' } }],
      outputs: [{
        id: 'out', resultCardId: 'result', chosenVersionId: 'v1',
        versions: [{ id: 'v1', number: 1, text: 'Selected answer', createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run' }],
      }],
      runs: [{ ...run('run', 'FROZEN INITIAL TASK', 'codex'), model: 'default' }],
    }))
    expect(await runFollowUp('v1', 'First question')).toMatchObject({ ok: true, status: 'done' })
    expect(await runFollowUp('v1', 'Second question')).toMatchObject({ ok: true, status: 'done' })
    const requests = bridgeRun.mock.calls.map(([request]) => request as {
      harness: string; prompt: string; conversation: { key: string; message: string; history: unknown[] }
    })
    expect(requests[0]!.harness).toBe('codex')
    expect(requests[0]!.conversation).toMatchObject({
      key: JSON.stringify(['idea-native', 'run', 'v1']), message: 'First question',
      history: [], checkpoint: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(requests[1]!.conversation).toMatchObject({ message: 'Second question', history: [] })
    expect(JSON.stringify(requests)).not.toContain('FROZEN INITIAL TASK')
    expect(JSON.stringify(requests[1])).not.toContain('First question')
    expect(requests[1]!.prompt).not.toContain('NEW LIVE TASK MUST NOT ENTER')
    const saved = JSON.stringify(useGraph.getState().snapshot())
    expect(saved).not.toContain('eido-thinking-partner-v1')
    expect(saved).not.toContain('conversation_id')
    expect(saved).toContain('A follow-up answer')
    expect(saved).not.toContain('Interim tool preamble')

    const originalResolve = aiAccess.resolveEngineAiAccess
    const editDuringAdmission = vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementation(async (request, options) => {
      const decision = await originalResolve(request, options)
      useGraph.setState((state) => ({ outputs: state.outputs.map((output) => ({
        ...output, versions: output.versions.map((version) => ({ ...version, text: 'Edited selected answer' })),
      })) }))
      return decision
    })
    try {
      expect(await runFollowUp('v1', 'Third question')).toMatchObject({ ok: true, status: 'cancelled-before-start' })
      expect(bridgeRun).toHaveBeenCalledTimes(2)
    } finally {
      editDuringAdmission.mockRestore()
    }
  })

  it.each([[undefined, 'Notes'], [true, undefined]] as const)('names a folder as editable before sharing again only if it is (read-only: %s)', async (readOnly, folder) => {
    const id = '46f1b189-6fd8-4da2-bc29-f27767517481'
    const described = { id, name: 'Notes', ...(readOnly ? { readOnly } : {}) }
    const bridgeRun = vi.fn(async () => ({ ok: false as const, error: 'needs-history' as const }))
    vi.stubGlobal('window', { eidoAiHarness: { run: bridgeRun, cancel: vi.fn() },
      eidoWorkspaces: { boardFolders: async () => ({ workspaceId: id, folders: [described] }), describe: async () => described } })
    useGraph.setState({
      currentIdeaId: 'idea-native',
      cards: [{ ...card('ask', 'Task'), model: 'default', meta: { aiProvider: 'codex' } }],
      outputs: [{
        id: 'out', resultCardId: 'result', chosenVersionId: 'v1',
        versions: [{ id: 'v1', number: 1, text: 'Answer', createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run' }],
      }],
      runs: [{ ...run('run', 'Task', 'codex'), model: 'default' }],
    })
    const confirmReplay = vi.fn(async (_preview: { folder?: string }) => false)
    await runFollowUp('v1', 'Continue', { confirmReplay })
    expect(confirmReplay).toHaveBeenCalledOnce()
    expect(confirmReplay.mock.calls[0]![0].folder).toBe(folder)
  })
})

describe('runFollowUp', () => {
  it('streams a reply from stored run provenance, not the current board', async () => {
    useGraph.setState({
      cards: [card('ask', 'CURRENT BOARD TEXT SHOULD NOT APPEAR')],
      outputs: [
        {
          id: 'out',
          resultCardId: 'result',
          chosenVersionId: 'v1',
          versions: [
            {
              id: 'v1',
              number: 1,
              text: 'Selected result text.',
              createdAt: '2026-01-01T00:00:00.000Z',
              fromRunId: 'run',
            },
          ],
        },
      ],
      runs: [run('run', 'OLD FROZEN CONTEXT')],
    })

    const seen: { instruction?: string; model?: string } = {}
    const stream: FollowUpStream = async (instruction, opts) => {
      seen.instruction = instruction
      seen.model = opts.model
      opts.onChunk('follow-up answer')
      return 'follow-up answer'
    }

    const outcome = await runFollowUp('v1', 'Please extend it.', { stream })

    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    expect(seen.model).toBe('stored/model')
    expect(seen.instruction).toContain('OLD FROZEN CONTEXT')
    expect(seen.instruction).toContain('Selected result text.')
    expect(seen.instruction).toContain('Please extend it.')
    expect(seen.instruction).not.toContain('CURRENT BOARD TEXT SHOULD NOT APPEAR')

    const messages = useGraph.getState().outputs[0].versions[0].followUpThread?.messages
    expect(messages?.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(messages?.[1]).toMatchObject({ text: 'follow-up answer', status: 'complete' })
  })

  it('uses the current provider model after the Idea changes provider', async () => {
    useGraph.setState((state) => ({
      settings: {
        ...state.settings,
        provider: 'openrouter',
        model: 'current/openrouter-model',
        models: ['current/openrouter-model'],
      },
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'A result created by Claude.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [run('run', 'OLD FROZEN CONTEXT', 'claude-code')],
    }))
    let model = ''
    const stream: FollowUpStream = async (_instruction, opts) => {
      model = opts.model
      opts.onChunk('continued')
      return 'continued'
    }

    await expect(runFollowUp('v1', 'Continue.', { stream })).resolves.toMatchObject({ ok: true })

    expect(model).toBe('current/openrouter-model')
  })

  it.each([[false, 0], [true, 1], [undefined, 1]])('sends the picture of an added Card when the model reads pictures: %s', async (supportsVision, count) => {
    seedOpenRouterCatalogForTests([{
      id: 'maker/model', name: 'Model', vendor: 'maker', created: 1, contextLength: 100_000, promptPerMillion: 1, completionPerMillion: 1,
      supportsTools: true, supportsReasoning: true, supportsVision, isFree: false, isVariant: false, weeklyRank: 1, intelligenceIndex: null,
    }])
    useGraph.setState((state) => ({
      settings: { ...state.settings, provider: 'openrouter', model: 'maker/model', models: ['maker/model'] },
      outputs: [{ id: 'out', resultCardId: 'result', chosenVersionId: 'v1',
        versions: [{ id: 'v1', number: 1, text: 'Result.', createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run' }] }],
      runs: [{ ...run('run', 'CONTEXT'), model: 'maker/model' }],
    }))
    const sent: unknown[] = []
    const stream: FollowUpStream = async (instruction, opts) => {
      sent.push([opts.assets?.length, instruction.includes('cannot read pictures: "chart.png"')])
      opts.onChunk('Reply')
      return 'Reply'
    }
    const inputs = [{ sourceId: 'note', fingerprint: 'one', title: 'Note', text: 'Text', assets: [{
      kind: 'image' as const, name: 'chart.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,YQ==',
    }] }]
    await expect(runFollowUp('v1', 'Look.', { stream, inputs })).resolves.toMatchObject({ ok: true })
    await expect(runFollowUp('v1', 'Again.', { stream })).resolves.toMatchObject({ ok: true })
    expect(sent).toEqual([[count, count === 0], [count, count === 0]])

    useGraph.setState(({ outputs }) => ({ outputs: outputs.map((output) => ({ ...output, versions: output.versions.map((version) => ({
      ...version, followUpThread: { ...version.followUpThread!, messages: version.followUpThread!.messages.map((message) => ({ ...message, provider: 'codex' as const })) },
    })) })) }))
    const confirmReplay = vi.fn(async (_preview: { instruction: string; files: string[] }) => false)
    await runFollowUp('v1', 'Third.', { stream, confirmReplay })
    resetOpenRouterCatalogForTests()
    expect(confirmReplay).toHaveBeenCalledOnce()
    expect(confirmReplay.mock.calls[0]![0].files).toHaveLength(count)
    expect(confirmReplay.mock.calls[0]![0].instruction.includes('cannot read pictures: "chart.png"')).toBe(count === 0)
  })

  it('stops streaming and preserves the partial assistant reply', async () => {
    useGraph.setState({
      outputs: [
        {
          id: 'out',
          resultCardId: 'result',
          chosenVersionId: 'v1',
          versions: [
            {
              id: 'v1',
              number: 1,
              text: 'Selected result text.',
              createdAt: '2026-01-01T00:00:00.000Z',
              fromRunId: 'run',
            },
          ],
        },
      ],
      runs: [run('run', 'OLD FROZEN CONTEXT')],
    })

    const stream: FollowUpStream = async (_instruction, opts) => {
      opts.onChunk('partial')
      cancelFollowUp('v1')
      return 'partial'
    }

    const outcome = await runFollowUp('v1', 'Stop after this.', { stream })

    expect(outcome).toMatchObject({ ok: true, status: 'stopped' })
    const messages = useGraph.getState().outputs[0].versions[0].followUpThread?.messages
    expect(messages?.[1]).toMatchObject({ role: 'assistant', text: 'partial', status: 'stopped' })
  })

  describe('while follow-ups stream into several answers', () => {
    const threads = () => useGraph.getState().outputs.map((output) => (
      output.versions[0]!.followUpThread?.messages.map(({ text, status }) => ({ text, status }))
    ))

    async function streamInto(answers: string[]) {
      const send: Record<string, (chunk: string) => void> = {}
      const finish: Record<string, () => void> = {}
      const aborted = (id: string) => signals[id]!.aborted
      const signals: Record<string, AbortSignal> = {}
      useGraph.setState({
        cards: [card('note', 'Note'), ...answers.map((id) => ({ ...card(id, id), kind: 'result' as const }))],
        outputs: answers.map((id) => ({
          id: `out-${id}`,
          resultCardId: id,
          chosenVersionId: `version-${id}`,
          versions: [{
            id: `version-${id}`, number: 1, text: id, createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run',
          }],
        })),
        runs: [run('run', 'OLD FROZEN CONTEXT')],
        intentLog: [], undoStack: [], redoStack: [],
      })
      const settled = answers.map((id) => runFollowUp(`version-${id}`, `Ask ${id}`, {
        stream: (_instruction, opts) => new Promise((resolve) => {
          signals[id] = opts.signal!
          send[id] = opts.onChunk
          finish[id] = () => resolve('')
        }),
      }))
      await vi.waitFor(() => expect(Object.keys(send)).toHaveLength(answers.length))
      for (const id of answers) send[id]!(`${id} early`)
      useGraph.setState({ undoStack: [], redoStack: [] })
      return { send, aborted, finishAll: () => { Object.values(finish).forEach((end) => end()); return Promise.all(settled) } }
    }

    it('one Undo brings back every deleted answer with the text it had, and further Undos lose nothing', async () => {
      const shown = (id: string, status: string) => [
        { text: `Ask ${id}`, status: 'complete' }, { text: `${id} early`, status },
      ]
      const streams = await streamInto(['a', 'b'])

      useGraph.getState().deleteCardsAndConnections(['a', 'note', 'b'], [])
      expect(useGraph.getState().cards).toEqual([])
      expect([streams.aborted('a'), streams.aborted('b')]).toEqual([true, true])

      useGraph.getState().undo()
      expect(useGraph.getState().cards.map(({ id }) => id)).toEqual(['note', 'a', 'b'])
      expect(threads()).toEqual([shown('a', 'stopped'), shown('b', 'stopped')])
      streams.send.a!(' late')
      expect(threads()).toEqual([shown('a', 'stopped'), shown('b', 'stopped')])

      while (useGraph.getState().undoStack.length) useGraph.getState().undo()
      expect(useGraph.getState().cards.map(({ id }) => id)).toEqual(['note', 'a', 'b'])
      expect(threads()).toEqual([shown('a', 'stopped'), shown('b', 'stopped')])
      await streams.finishAll()
    })

    it.each(
      [0, 2].flatMap((earlier) => ['more text', 'a tool call', 'its end'].map((later) => ({ earlier, later }))),
    )('stops a reply after $earlier messages that Undo took back and Redo returned before $later', async ({ earlier, later }) => {
      let send: (chunk: string) => void = () => undefined
      let finish: () => void = () => undefined
      let restartAnswer: () => void = () => undefined
      const streams = await streamInto(['a'])
      await streams.finishAll()
      useGraph.setState(({ outputs }) => ({
        undoStack: [],
        redoStack: [],
        outputs: earlier ? outputs : outputs.map((output) => ({
          ...output, versions: output.versions.map(({ followUpThread: _followUpThread, ...version }) => version),
        })),
      }))
      const reply = () => threads()[0]?.[earlier + 1]
      const outcome = runFollowUp('version-a', 'Ask again', {
        stream: (_instruction, opts) => new Promise((resolve) => {
          send = opts.onChunk
          restartAnswer = () => opts.onAnswerRestart?.()
          finish = () => resolve('')
        }),
      })
      await vi.waitFor(() => {
        send('early')
        expect(reply()?.text).toContain('early')
      })
      const written = reply()!.text

      useGraph.getState().undo()
      expect(reply()).toBeUndefined()
      useGraph.getState().redo()
      if (later === 'more text') send(' late')
      if (later === 'a tool call') restartAnswer()
      finish()

      expect(await outcome).toMatchObject({ ok: true, status: 'stopped' })
      expect(reply()).toEqual({ text: written, status: 'stopped' })
    })

    it('keeps text that streams into an answer between the deletion of a note and its Undo', async () => {
      const streams = await streamInto(['a'])
      useGraph.getState().deleteCardsAndConnections(['note'], [])
      streams.send.a!(' later')
      useGraph.getState().undo()
      expect(useGraph.getState().cards.map(({ id }) => id)).toEqual(['note', 'a'])
      expect(threads()[0]![1]).toEqual({ text: 'a early later', status: 'streaming' })
      await streams.finishAll()
    })
  })

  it('drops reply text that arrives after the answer it belongs to was changed', async () => {
    const answer = (text: string) => [{
      id: 'out',
      resultCardId: 'result',
      chosenVersionId: 'v1',
      versions: [{ id: 'v1', number: 1, text, createdAt: '2026-01-01T00:00:00.000Z', fromRunId: 'run' }],
    }]
    useGraph.setState({ outputs: answer('First answer.'), runs: [run('run', 'OLD FROZEN CONTEXT')] })
    let aborted: boolean | undefined
    const stream: FollowUpStream = async (_instruction, opts) => {
      opts.onChunk('early ')
      useGraph.setState((state) => ({
        outputs: state.outputs.map((output) => ({
          ...output,
          versions: output.versions.map((version) => ({ ...version, text: 'Changed answer.' })),
        })),
      }))
      opts.onChunk('late')
      aborted = opts.signal?.aborted
      return 'early late'
    }

    await runFollowUp('v1', 'Tell me more.', { stream })

    const messages = useGraph.getState().outputs[0]!.versions[0]!.followUpThread?.messages
    expect(messages?.[1]?.text).toBe('early ')
    expect(aborted).toBe(true)
  })

  it('uses the fixed review model instead of historical run provenance', async () => {
    vi.stubGlobal('window', {
      eidoDesktop: true,
      eidoProfileReview: true,
    })
    useGraph.setState({
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Selected result text.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [run('run', 'OLD FROZEN CONTEXT')],
    })
    const models: string[] = []
    const stream: FollowUpStream = async (_instruction, opts) => {
      models.push(opts.model)
      opts.onChunk('continued')
      return 'continued'
    }

    expect(await runFollowUp('v1', 'Continue.', { stream })).toMatchObject({
      ok: true,
      status: 'done',
    })
    expect(models).toEqual([PROFILE_REVIEW_MODEL])
  })

  it('clamps an agentic follow-up to the Web tools, even on a research-armed Card', async () => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, linkupKey: 'lk-test' },
      cards: [{ ...card('ask', 'unused'), meta: { reachMode: 'research' } }],
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Selected result text.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [{ ...run('run', 'OLD FROZEN CONTEXT'), agentic: true as const }],
    }))
    let toolNames: string[] | undefined
    const stream: FollowUpStream = async (_instruction, opts) => {
      toolNames = opts.eidoTools?.tools.map((tool) => tool.declaration.function.name)
      opts.onChunk('Let me look. ')
      opts.onAnswerRestart?.()
      opts.onChunk('The answer.')
      return 'The answer.'
    }

    const outcome = await runFollowUp('v1', 'Check the web again.', { stream })

    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    expect(toolNames).toEqual(['search_web', 'fetch_page'])
    const messages = useGraph.getState().outputs[0].versions[0].followUpThread?.messages
    expect(messages?.[1]).toMatchObject({ role: 'assistant', text: 'The answer.', status: 'complete' })
  })

  it('keeps a Linkup follow-up armed with the user key', async () => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, linkupKey: 'lk-test' },
      cards: [{ ...card('ask', 'unused'), meta: { reachMode: 'web' } }],
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Selected result text.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [{ ...run('run', 'OLD FROZEN CONTEXT'), agentic: true as const }],
    }))
    let seen: { agentic?: boolean; tools?: string[] } | undefined
    const stream: FollowUpStream = async (_instruction, opts) => {
      seen = {
        agentic: opts.agentic,
        tools: opts.eidoTools?.tools.map((tool) => tool.declaration.function.name),
      }
      opts.onChunk('The answer, from what was already read.')
      return 'The answer, from what was already read.'
    }

    const outcome = await runFollowUp('v1', 'Check the web again.', { stream })

    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    expect(seen).toEqual({ agentic: true, tools: ['search_web', 'fetch_page'] })
    const messages = useGraph.getState().outputs[0].versions[0].followUpThread?.messages
    expect(messages?.[1]).toMatchObject({ role: 'assistant', status: 'complete' })
  })

  it('keeps a keyless local-harness follow-up armed from its admitted BYOK route', async () => {
    useGraph.setState((state) => ({
      settings: {
        ...state.settings,
        apiKey: '',
        provider: 'claude-code',
        model: 'stored/model',
        models: ['stored/model'],
      },
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Selected result text.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [{ ...run('run', 'OLD FROZEN CONTEXT', 'claude-code'), agentic: true as const }],
    }))
    let seen: { agentic?: boolean; tools?: string[] } | undefined
    const stream: FollowUpStream = async (_instruction, opts) => {
      seen = {
        agentic: opts.agentic,
        tools: opts.eidoTools?.tools.map((tool) => tool.declaration.function.name),
      }
      opts.onChunk('The local answer.')
      return 'The local answer.'
    }

    await expect(runFollowUp('v1', 'Continue locally.', { stream })).resolves.toMatchObject({
      ok: true,
      status: 'done',
    })
    expect(seen).toEqual({ agentic: true, tools: undefined })
  })

  it('builds no executors for a follow-up when no Linkup key exists', async () => {
    useGraph.setState({
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Selected result text.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [{ ...run('run', 'OLD FROZEN CONTEXT'), agentic: true as const }],
    })
    const seen: unknown[] = []
    const stream: FollowUpStream = async (_instruction, opts) => {
      seen.push(opts.eidoTools)
      opts.onChunk('ok')
      return 'ok'
    }

    await expect(
      runFollowUp('v1', 'Continue.', { stream, approvedOpenRouterServerSearch: true }),
    ).resolves.toMatchObject({ ok: true })
    expect(seen).toEqual([undefined])
  })

  it('fails closed when approvedOpenRouterServerSearch is omitted even if the source Ask card was deleted', async () => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, provider: 'openrouter', linkupKey: '' },
      linkupKeyPresent: false,
      cards: [],
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Completed answer from deleted ask.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [{ ...run('run', 'OLD FROZEN CONTEXT'), agentic: true as const }],
    }))
    let calls = 0
    const stream: FollowUpStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('should not run')
      return 'should not run'
    }

    await expect(runFollowUp('v1', 'Follow up.', { stream })).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'chainPlanChanged',
    })
    expect(calls).toBe(0)
  })

  it('aborts with chainPlanChanged if Linkup is removed or provider switches during access resolution', async () => {
    const seedLinkupWebFollowUp = () => {
      resetStore()
      useGraph.setState((state) => ({
        settings: { ...state.settings, provider: 'openrouter', linkupKey: 'lk-test' },
        linkupKeyPresent: true,
        cards: [{ ...card('ask', 'Search.'), agentic: true }],
        outputs: [{
          id: 'out',
          resultCardId: 'result',
          chosenVersionId: 'v1',
          versions: [{
            id: 'v1',
            number: 1,
            text: 'Completed web answer.',
            createdAt: '2026-01-01T00:00:00.000Z',
            fromRunId: 'run',
          }],
        }],
        runs: [{ ...run('run', 'OLD FROZEN CONTEXT'), agentic: true as const }],
      }))
    }

    const originalResolve = aiAccess.resolveEngineAiAccess
    let calls = 0
    const stream: FollowUpStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('should not run')
      return 'should not run'
    }

    seedLinkupWebFollowUp()
    const removeKeySpy = vi
      .spyOn(aiAccess, 'resolveEngineAiAccess')
      .mockImplementation(async (request, options) => {
        const decision = await originalResolve(request, options)
        useGraph.setState((state) => ({
          settings: { ...state.settings, linkupKey: '' },
          linkupKeyPresent: false,
        }))
        return decision
      })
    try {
      await expect(runFollowUp('v1', 'Follow up.', { stream })).resolves.toMatchObject({
        ok: false,
        reason: 'failed',
        message: 'chainPlanChanged',
      })
      expect(calls).toBe(0)
    } finally {
      removeKeySpy.mockRestore()
    }

    seedLinkupWebFollowUp()
    const switchProviderSpy = vi
      .spyOn(aiAccess, 'resolveEngineAiAccess')
      .mockImplementation(async (request, options) => {
        const decision = await originalResolve(request, options)
        useGraph.setState((state) => ({
          settings: { ...state.settings, provider: 'codex' },
        }))
        return decision
      })
    try {
      await expect(runFollowUp('v1', 'Follow up.', { stream })).resolves.toMatchObject({
        ok: false,
        reason: 'failed',
        message: 'chainPlanChanged',
      })
      expect(calls).toBe(0)
    } finally {
      switchProviderSpy.mockRestore()
    }
  })

  it('fails closed with webSearchErrorNoKey when linkupKeyPresent is true but linkupKey string is blank', async () => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, provider: 'openrouter', linkupKey: '' },
      linkupKeyPresent: true,
      cards: [{ ...card('ask', 'Search.'), agentic: true }],
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Completed web answer.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [{ ...run('run', 'OLD FROZEN CONTEXT'), agentic: true as const }],
    }))
    let calls = 0
    const stream: FollowUpStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('should not run')
      return 'should not run'
    }

    await expect(runFollowUp('v1', 'Follow up.', { stream })).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'webSearchErrorNoKey',
    })
    expect(calls).toBe(0)
  })

  it('fails closed without enabling OpenRouter server search when a Research card loses its Linkup key', async () => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, provider: 'openrouter', linkupKey: '' },
      linkupKeyPresent: false,
      cards: [{ ...card('ask', 'Investigate.'), agentic: true, meta: { reachMode: 'research' } }],
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Completed research answer.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [{ ...run('run', 'OLD FROZEN CONTEXT'), agentic: true as const }],
    }))
    let calls = 0
    const stream: FollowUpStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('should not run')
      return 'should not run'
    }

    await expect(runFollowUp('v1', 'Follow up.', { stream })).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'errResearchNoLinkupKey',
    })
    expect(calls).toBe(0)
  })

  it('fails closed when approvedOpenRouterServerSearch is false and Linkup is unavailable', async () => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, provider: 'openrouter', linkupKey: '' },
      linkupKeyPresent: false,
      cards: [{ ...card('ask', 'Search.'), agentic: true }],
      outputs: [{
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [{
          id: 'v1',
          number: 1,
          text: 'Completed web answer.',
          createdAt: '2026-01-01T00:00:00.000Z',
          fromRunId: 'run',
        }],
      }],
      runs: [{ ...run('run', 'OLD FROZEN CONTEXT'), agentic: true as const }],
    }))
    let calls = 0
    const stream: FollowUpStream = async (_instruction, opts) => {
      calls += 1
      opts.onChunk('should not run')
      return 'should not run'
    }

    await expect(
      runFollowUp('v1', 'Follow up.', { stream, approvedOpenRouterServerSearch: false }),
    ).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'chainPlanChanged',
    })
    expect(calls).toBe(0)
  })
})

const SMALL_WINDOW_TOKENS = 10_000

function seedLongDiscussion(oldAnswer: string) {
  useGraph.setState({
    outputs: [
      {
        id: 'out',
        resultCardId: 'result',
        chosenVersionId: 'v1',
        versions: [
          {
            id: 'v1',
            number: 1,
            text: 'Selected result text.',
            createdAt: '2026-01-01T00:00:00.000Z',
            fromRunId: 'run',
            followUpThread: {
              messages: [
                prior('u1', 'user', 'The oldest question?'),
                prior('a1', 'assistant', oldAnswer),
                prior('u2', 'user', 'The freshest question?'),
                prior('a2', 'assistant', 'The freshest answer.'),
              ],
            },
          },
        ],
      },
    ],
    runs: [run('run', 'FROZEN CONTEXT')],
  })
  recordModelWindow('stored/model', SMALL_WINDOW_TOKENS)
}

function twoCallStream(note: string, reply = 'the continued answer') {
  const asked: string[] = []
  const stream: FollowUpStream = async (instruction, opts) => {
    asked.push(instruction)
    const text = instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT) ? note : reply
    opts.onChunk(text)
    return text
  }
  return { asked, stream }
}

describe('runFollowUp staying inside the model window', () => {
  it('sends the whole discussion while it still fits', async () => {
    seedLongDiscussion('A short earlier answer.')
    const { asked, stream } = twoCallStream('a note nobody should need')

    await runFollowUp('v1', 'Carry on.', { stream })

    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('A short earlier answer.')
    expect(asked[0]).not.toContain(CARD_HANDOFF_PREAMBLE)
  })

  it('replaces the older turns with a note once the card outgrows the window', async () => {
    const oldAnswer = `The oldest answer, at length. ${'detail '.repeat(6_000)}`
    seedLongDiscussion(oldAnswer)
    const { asked, stream } = twoCallStream('What has been answered: the oldest answer said so.')

    const outcome = await runFollowUp('v1', 'Carry on.', { stream })

    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    expect(asked).toHaveLength(2)
    expect(asked[0].startsWith(CARD_COMPACTION_SYSTEM_PROMPT)).toBe(true)
    expect(asked[0]).toContain('The oldest question?')
    expect(asked[1]).toContain(CARD_HANDOFF_PREAMBLE)
    expect(asked[1]).toContain('What has been answered: the oldest answer said so.')
    expect(asked[1]).not.toContain('The oldest question?')
    expect(asked[1]).toContain('The freshest answer.')
    expect(asked[1]).toContain('Carry on.')
  })

  it('tells the reader it happened, in the trail the reply already uses', async () => {
    seedLongDiscussion(`The oldest answer. ${'detail '.repeat(6_000)}`)
    const { stream } = twoCallStream('What has been answered: plenty.')

    await runFollowUp('v1', 'Carry on.', { stream })

    const messages = useGraph.getState().outputs[0].versions[0].followUpThread?.messages ?? []
    const reply = messages[messages.length - 1]
    expect(reply.toolSteps).toEqual([
      { kind: 'compaction', detail: 'What has been answered: plenty.' },
    ])
  })

  it('leaves the reader their whole discussion on the card', async () => {
    seedLongDiscussion(`The oldest answer. ${'detail '.repeat(6_000)}`)
    const { stream } = twoCallStream('What has been answered: plenty.')

    await runFollowUp('v1', 'Carry on.', { stream })

    const messages = useGraph.getState().outputs[0].versions[0].followUpThread?.messages ?? []
    expect(messages.map((message) => message.id).slice(0, 4)).toEqual(['u1', 'a1', 'u2', 'a2'])
    expect(messages[1].text).toContain('The oldest answer.')
  })

  it('answers on the full discussion when the summariser fails', async () => {
    seedLongDiscussion(`The oldest answer. ${'detail '.repeat(6_000)}`)
    const asked: string[] = []
    const stream: FollowUpStream = async (instruction, opts) => {
      asked.push(instruction)
      if (instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT)) throw new Error('summariser down')
      opts.onChunk('answered anyway')
      return 'answered anyway'
    }

    const outcome = await runFollowUp('v1', 'Carry on.', { stream })

    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    expect(asked[1]).toContain('The oldest question?')
    expect(asked[1]).not.toContain(CARD_HANDOFF_PREAMBLE)
    const messages = useGraph.getState().outputs[0].versions[0].followUpThread?.messages ?? []
    expect(messages[messages.length - 1].toolSteps).toBeUndefined()
  })

  it('answers on the full discussion when the summariser says nothing', async () => {
    seedLongDiscussion(`The oldest answer. ${'detail '.repeat(6_000)}`)
    const { asked, stream } = twoCallStream('   ')

    await runFollowUp('v1', 'Carry on.', { stream })

    expect(asked[1]).toContain('The oldest question?')
    expect(asked[1]).not.toContain(CARD_HANDOFF_PREAMBLE)
  })

  it('reuses the note it already paid for on the next follow-up', async () => {
    seedLongDiscussion(`The oldest answer. ${'detail '.repeat(6_000)}`)
    const { asked, stream } = twoCallStream('What has been answered: plenty.')

    await runFollowUp('v1', 'Carry on.', { stream })
    await runFollowUp('v1', 'And again.', { stream })

    expect(asked.filter((text) => text.startsWith(CARD_COMPACTION_SYSTEM_PROMPT))).toHaveLength(1)
    expect(asked[2]).toContain('What has been answered: plenty.')
    expect(asked[2]).not.toContain('The oldest question?')
    expect(asked[2]).toContain('And again.')
  })

  it('supersedes its own note rather than stacking a second one beside it', async () => {
    const bulk = 'detail '.repeat(6_000)
    seedLongDiscussion(`The oldest answer. ${bulk}`)
    const asked: string[] = []
    let round = 0
    const stream: FollowUpStream = async (instruction, opts) => {
      asked.push(instruction)
      const summarising = instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT)
      if (summarising) round += 1
      const text = summarising ? `NOTE ${round}: what has been answered.` : 'the continued answer'
      opts.onChunk(text)
      return text
    }

    await runFollowUp('v1', 'Carry on.', { stream })
    appendFollowUpMessage('v1', prior('u9', 'user', 'And more?'))
    appendFollowUpMessage('v1', prior('a9', 'assistant', `A later answer. ${bulk}`))
    await runFollowUp('v1', 'Once more.', { stream })

    expect(round).toBe(2)
    const secondAsk = asked.filter((text) => text.startsWith(CARD_COMPACTION_SYSTEM_PROMPT))[1]
    expect(secondAsk.split('NOTE 1: what has been answered.')).toHaveLength(2)
    expect(secondAsk).not.toContain(CARD_HANDOFF_PREAMBLE)
    const secondReply = asked[asked.length - 1]
    expect(secondReply).toContain('NOTE 2: what has been answered.')
    expect(secondReply).not.toContain('NOTE 1: what has been answered.')
    expect(secondReply).not.toContain('The oldest question?')
  })

  it('stops asking for a note once nothing is left but the note itself', async () => {
    const bulk = 'detail '.repeat(6_000)
    seedLongDiscussion(`The oldest answer. ${bulk}`)
    const { asked, stream } = twoCallStream('NOTE: what has been answered, at some length.')

    await runFollowUp('v1', 'One.', { stream })
    await runFollowUp('v1', 'Two.', { stream })
    await runFollowUp('v1', 'Three.', { stream })

    expect(asked.filter((text) => text.startsWith(CARD_COMPACTION_SYSTEM_PROMPT))).toHaveLength(1)
    expect(asked[asked.length - 1]).toContain('NOTE: what has been answered, at some length.')
    expect(asked[asked.length - 1]).toContain('Three.')
  })

  it('keeps reusing its second note, having recorded only real messages as covered', async () => {
    const bulk = 'detail '.repeat(6_000)
    seedLongDiscussion(`The oldest answer. ${bulk}`)
    const asked: string[] = []
    let round = 0
    const stream: FollowUpStream = async (instruction, opts) => {
      asked.push(instruction)
      const summarising = instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT)
      if (summarising) round += 1
      const text = summarising ? `NOTE ${round}: what has been answered.` : 'the continued answer'
      opts.onChunk(text)
      return text
    }

    await runFollowUp('v1', 'One.', { stream })
    appendFollowUpMessage('v1', prior('u9', 'user', 'And more?'))
    appendFollowUpMessage('v1', prior('a9', 'assistant', `A later answer. ${bulk}`))
    await runFollowUp('v1', 'Two.', { stream })
    await runFollowUp('v1', 'Three.', { stream })

    expect(round).toBe(2)
    const last = asked[asked.length - 1]
    expect(last).toContain('NOTE 2: what has been answered.')
    expect(last).not.toContain('The oldest question?')
    expect(last).toContain('Three.')
  })

  it('drops a note whose discussion has changed underneath it', async () => {
    seedLongDiscussion(`The oldest answer. ${'detail '.repeat(6_000)}`)
    const asked: string[] = []
    let round = 0
    const stream: FollowUpStream = async (instruction, opts) => {
      asked.push(instruction)
      const summarising = instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT)
      if (summarising) round += 1
      const text = summarising ? `NOTE ${round}: what has been answered.` : 'the continued answer'
      opts.onChunk(text)
      return text
    }

    await runFollowUp('v1', 'Carry on.', { stream })
    useGraph.setState((state) => ({
      outputs: state.outputs.map((output) => ({
        ...output,
        versions: output.versions.map((version) => ({
          ...version,
          followUpThread: {
            messages: [
              prior('z1', 'user', 'A different discussion entirely.'),
              prior('z2', 'assistant', `Another long answer. ${'other '.repeat(6_000)}`),
            ],
          },
        })),
      })),
    }))
    await runFollowUp('v1', 'And now?', { stream })

    const summariserAsks = asked.filter((text) => text.startsWith(CARD_COMPACTION_SYSTEM_PROMPT))
    expect(summariserAsks).toHaveLength(2)
    expect(summariserAsks[1]).toContain('A different discussion entirely.')
    expect(summariserAsks[1]).not.toContain('NOTE 1: what has been answered.')
    const last = asked[asked.length - 1]
    expect(last).toContain('NOTE 2: what has been answered.')
    expect(last).not.toContain('NOTE 1: what has been answered.')
  })

  it('sends the real discussion again once the reader moves to a roomier model', async () => {
    seedLongDiscussion(`The oldest answer. ${'detail '.repeat(6_000)}`)
    const { asked, stream } = twoCallStream('NOTE: what has been answered.')

    await runFollowUp('v1', 'Carry on.', { stream })
    resetModelWindowsForTests()
    await runFollowUp('v1', 'And now?', { stream })

    const last = asked[asked.length - 1]
    expect(last).toContain('The oldest question?')
    expect(last).not.toContain(CARD_HANDOFF_PREAMBLE)
  })

  it('sends the discussion whole when the note comes back no smaller', async () => {
    const bulk = 'detail '.repeat(6_000)
    seedLongDiscussion(`The oldest answer. ${bulk}`)
    const { asked, stream } = twoCallStream(`A near transcription. ${bulk} ${bulk}`)

    await runFollowUp('v1', 'Carry on.', { stream })

    expect(asked[1]).toContain('The oldest question?')
    expect(asked[1]).not.toContain(CARD_HANDOFF_PREAMBLE)
    const messages = useGraph.getState().outputs[0].versions[0].followUpThread?.messages ?? []
    expect(messages[messages.length - 1].toolSteps).toBeUndefined()
  })

  it('does not buy the same unshortenable note twice', async () => {
    const bulk = 'detail '.repeat(6_000)
    seedLongDiscussion(`The oldest answer. ${bulk}`)
    const { asked, stream } = twoCallStream(`A near transcription. ${bulk} ${bulk}`)

    await runFollowUp('v1', 'Carry on.', { stream })
    await runFollowUp('v1', 'And again?', { stream })

    expect(asked).toHaveLength(3)
    expect(asked.filter((instruction) => instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT))).toHaveLength(1)
    expect(asked[2]).toContain('The oldest question?')
  })

  it('does not re-buy an unshortenable note every time the discussion inches forward', async () => {
    const bulk = 'detail '.repeat(6_000)
    seedLongDiscussion(`The oldest answer. ${bulk}`)
    const { asked, stream } = twoCallStream(`A near transcription. ${bulk} ${bulk}`, 'answer '.repeat(900))

    for (let index = 0; index < 5; index += 1) {
      await runFollowUp('v1', `Question ${index}.`, { stream })
    }

    const summariserCalls = asked.filter((instruction) =>
      instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT),
    ).length
    expect(summariserCalls).toBeLessThanOrEqual(2)
  })

  it('honours a cancel pressed while the note is being written', async () => {
    seedLongDiscussion(`The oldest answer. ${'detail '.repeat(6_000)}`)
    const stream: FollowUpStream = async (instruction) => {
      if (instruction.startsWith(CARD_COMPACTION_SYSTEM_PROMPT)) {
        cancelFollowUp('v1')
        throw new Error('canceled')
      }
      throw new Error('the reply must never be asked for')
    }

    const outcome = await runFollowUp('v1', 'Carry on.', { stream })

    expect(outcome).toMatchObject({ ok: true, status: 'stopped' })
  })
})
