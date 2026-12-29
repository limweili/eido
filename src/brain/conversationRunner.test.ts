import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Card, Connection } from '../graph/types'
import { useGraph } from '../graph/store'
import { cutRunsAtRestore } from '../graph/store/restoredRuns'
import { createSeedMod } from '../mods/seeds'
import { snapshotModValues } from '../mods/snapshot'
import { PROFILE_REVIEW_MODEL } from '../shared/profileReviewPolicy'
import { words } from '../shared/words'
import {
  cancelConversation,
  stopAllConversations,
  makeConversationVariations,
  runAgentConversation,
  runConversation,
  type ConversationStream,
} from './conversationRunner'
import * as aiAccess from './aiAccess'
import { AiError, ContextOverflowError, InterruptedAnswerError } from './openRouter'
import { cancelAiRun, runGroupCompression, type CompletionStream } from './runEngine'
import { planConversationRun } from './executionPlan'
import * as runLifecycle from './runLifecycle'
import { resetOpenRouterCatalogForTests, seedOpenRouterCatalogForTests } from './openRouterCatalog'
import { userMessage } from './transcript'

const realAccess = aiAccess.resolveEngineAiAccess

function resetStore() {
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    compactionSummaries: [],
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    hydrated: false,
    currentIdeaId: null,
    ideas: [],
    keyPromptOpen: false,
    settings: {
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      reasoningEffort: 'medium',
    },
  })
}

function card(id: string, kind: Card['kind'], extra: Partial<Card> = {}): Card {
  return { id, kind, blocks: [{ id: `${id}-b`, text: '' }], position: { x: 0, y: 0 }, ...extra }
}

function feed(id: string, from: string, to: string): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: to },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
  }
}

function fakeStream(): { stream: ConversationStream; instructions: string[]; replies: string[] } {
  const instructions: string[] = []
  const replies: string[] = []
  const stream: ConversationStream = async (instruction, opts) => {
    const reply = `reply ${instructions.length + 1}`
    instructions.push(instruction)
    replies.push(reply)
    opts.onChunk(reply)
    return reply
  }
  return { stream, instructions, replies }
}

function streamingResponse(text: string) {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`),
      )
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200 })
}

function activeVersionId(): string | undefined {
  for (const o of useGraph.getState().outputs) {
    const v = o.versions[o.versions.length - 1]
    if (v?.transcript?.some((m) => m.streaming)) return v.id
  }
  return undefined
}

function transcriptOf(versionId: string) {
  for (const o of useGraph.getState().outputs) {
    const v = o.versions.find((x) => x.id === versionId)
    if (v) return v
  }
  return undefined
}

beforeEach(resetStore)
afterEach(() => vi.unstubAllGlobals())

describe('runConversation - normal cycle', () => {
  it('cycles ordered participants for the configured turns into one Result version', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationStyle: 'debate', conversationTurns: 2 }),
        card('pro', 'askAi', { title: 'Pro', blocks: [{ id: 'p', text: 'For.' }] }),
        card('con', 'askAi', { title: 'Con', blocks: [{ id: 'c', text: 'Against.' }] }),
      ],
      connections: [feed('c-pro', 'pro', 'conv'), feed('c-con', 'con', 'conv')],
    })

    const fake = fakeStream()
    const outcome = await runConversation('conv', { stream: fake.stream })
    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    if (!outcome.ok || outcome.status !== 'done') throw new Error('expected done outcome')

    const version = transcriptOf(outcome.versionId)!
    const transcript = version.transcript!
    expect(transcript.map((m) => m.speakerName)).toEqual(['Pro', 'Con', 'Pro', 'Con'])
    expect(transcript.every((m) => !m.streaming)).toBe(true)
    expect(fake.instructions[1]).toContain('Pro: reply 1')

    const result = useGraph.getState().cards.find((c) => c.kind === 'result')
    expect(result).toBeTruthy()
    expect(version.text).toContain('Pro: reply 1')
  })

  it('keeps Card images from a participant whose model reads only text', async () => {
    seedOpenRouterCatalogForTests([{
      id: 'maker/text', name: 'Text', vendor: 'maker', created: 1, contextLength: 100_000, promptPerMillion: 1, completionPerMillion: 1,
      supportsTools: true, supportsReasoning: true, supportsVision: false, isFree: false, isVariant: false, weeklyRank: 1, intelligenceIndex: null,
    }])
    const photo = { id: 'photo', kind: 'image' as const, name: 'photo.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA', size: 3, createdAt: '' }
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationStyle: 'debate', conversationTurns: 1 }),
        card('pro', 'askAi', { title: 'Pro', model: 'maker/text', blocks: [{ id: 'p', text: 'For.' }] }),
        card('con', 'askAi', { title: 'Con', model: 'maker/other', blocks: [{ id: 'c', text: 'Against.' }] }),
        card('open', 'note', { blocks: [{ id: 'o', text: 'Open.' }], assets: [photo] }),
      ],
      connections: [feed('c-pro', 'pro', 'conv'), feed('c-con', 'con', 'conv'), feed('c-open', 'open', 'conv')],
    })
    const sent: unknown[] = []
    const instructions: string[] = []
    const stream: ConversationStream = async (instruction, opts) => {
      instructions.push(instruction)
      sent.push([opts.model, opts.assets?.length, instruction.includes('cannot read pictures: "photo.png"')])
      opts.onChunk('Reply')
      return 'Reply'
    }
    expect(await runConversation('conv', { stream })).toMatchObject({ ok: true })
    resetOpenRouterCatalogForTests()
    expect(sent).toEqual([['maker/text', 0, true], ['maker/other', 1, false]])
    expect(useGraph.getState().runs[0]?.conversation?.turns.map((turn) => turn.instruction)).toEqual(instructions)
  })

  it('runs a single participant and uses the default model when the card has none', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('solo', 'askAi', { title: 'Solo' }),
      ],
      connections: [feed('c-solo', 'solo', 'conv')],
    })
    const models: string[] = []
    const stream: ConversationStream = async (_i, opts) => {
      models.push(opts.model)
      opts.onChunk('hi')
      return 'hi'
    }
    const outcome = await runConversation('conv', { stream })
    expect(outcome.ok).toBe(true)
    expect(models).toEqual(['default/model'])
  })

  it('streams mixed providers through one Conversation and preserves their identity on continuation', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('remote', 'askAi', { title: 'Remote', model: 'shared-model' }),
        card('local', 'askAi', { title: 'Local', model: 'shared-model', meta: { aiProvider: 'codex' } }),
      ],
      connections: [feed('c-remote', 'remote', 'conv'), feed('c-local', 'local', 'conv')],
    })
    const calls: string[] = []
    const harnessRun = vi.fn(async (request: { harness: string; prompt: string }, onChunk: (chunk: string) => void, onReset?: () => void) => {
      calls.push(request.harness)
      expect(request.prompt).toContain('Remote: remote answer')
      onChunk('Working on a lookup.')
      onReset?.()
      onChunk('local answer')
      return { ok: true as const, text: 'local answer' }
    })
    vi.stubGlobal('window', { eidoAiHarness: { run: harnessRun, cancel: vi.fn() } })
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls.push('openrouter')
      return streamingResponse('remote answer')
    }))
    const first = await runConversation('conv')
    expect(first).toMatchObject({ ok: true, status: 'done' })
    if (!first.ok || first.status !== 'done') throw new Error('expected completed Conversation')
    expect(calls).toEqual(['openrouter', 'codex'])
    expect(transcriptOf(first.versionId)?.text).toContain('Local: local answer')
    expect(transcriptOf(first.versionId)?.text).not.toContain('Working on a lookup.')

    const second = await runConversation('conv', { continueInVersionId: first.versionId, rounds: 1 })
    expect(second).toMatchObject({ ok: true, versionId: first.versionId, status: 'done' })
    expect(calls).toEqual(['openrouter', 'codex', 'openrouter', 'codex'])

    useGraph.setState((state) => ({
      cards: JSON.parse(JSON.stringify(state.cards)).map((item: Card) => item.id === 'local'
        ? { ...item, meta: { ...item.meta, aiProvider: 'claude-code' } }
        : item),
    }))
    await expect(runConversation('conv', { continueInVersionId: first.versionId, rounds: 1 }))
      .resolves.toMatchObject({ ok: false, message: 'conversationProviderChanged' })
    expect(calls).toHaveLength(4)
  })

  it('records participant-scoped Mods on that participant and sends them only on their turns', async () => {
    const roomSeed = createSeedMod('slider', { title: 'Room rigor' })
    const roomMod = {
      ...roomSeed,
      state: {
        ...roomSeed.state,
        items: [{ id: 'rigor', label: 'Room rigor', v: 80, frame: '' }],
      },
    }
    const proSeed = createSeedMod('slider', { title: 'Pro challenger' })
    const proMod = {
      ...proSeed,
      state: {
        ...proSeed.state,
        items: [
          {
            id: 'challenge-depth',
            label: 'Challenge',
            v: 70,
            frame: 'Challenge confident assumptions: {value}.',
          },
        ],
      },
    }
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('pro', 'askAi', { title: 'Pro' }),
        card('con', 'askAi', { title: 'Con' }),
        card('room-mod', 'mod', { modV2: roomMod }),
        card('pro-mod', 'mod', { modV2: proMod }),
      ],
      connections: [
        feed('c-pro', 'pro', 'conv'),
        feed('c-con', 'con', 'conv'),
        { ...feed('c-room-mod', 'room-mod', 'conv'), role: 'modifies' },
        { ...feed('c-room-mod-duplicate', 'room-mod', 'conv'), role: 'modifies' },
        { ...feed('c-pro-mod', 'pro-mod', 'pro'), role: 'modifies' },
      ],
    })

    const fake = fakeStream()
    const outcome = await runConversation('conv', { stream: fake.stream })
    expect(outcome.ok).toBe(true)

    expect(fake.instructions[0]).toContain('Room rigor: 80 out of 100.')
    expect(fake.instructions[0]).toContain('Challenge confident assumptions: 70%.')
    expect(fake.instructions[1]).toContain('Room rigor: 80 out of 100.')
    expect(fake.instructions[1]).not.toContain('Challenge confident assumptions: 70%.')

    const run = useGraph.getState().runs.find((candidate) => candidate.kind === 'conversation')!
    const provenance = run.conversation!
    const proRecord = provenance.participants.find((participant) => participant.cardId === 'pro')!
    const conRecord = provenance.participants.find((participant) => participant.cardId === 'con')!
    expect(proRecord.participantMods).toEqual([
      {
        cardId: 'pro-mod',
        label: 'Pro challenger',
        instructions: [
          'How much of each to use, from none to the most that fits.',
          'Challenge confident assumptions: 70%.',
        ],
      },
    ])
    expect(conRecord.participantMods).toEqual([])
    expect(provenance.topLevelMods).toEqual([
      {
        cardId: 'room-mod',
        label: 'Room rigor',
        instructions: [
          'How much of each to use, from none to the most that fits.',
          'Room rigor: 80 out of 100.',
        ],
      },
      {
        cardId: 'room-mod',
        label: 'Room rigor',
        instructions: [
          'How much of each to use, from none to the most that fits.',
          'Room rigor: 80 out of 100.',
        ],
      },
    ])
    expect(run.modIds).toEqual(['room-mod', 'room-mod', 'pro-mod'])
    expect(run.appliedMods).toEqual([
      {
        modVersion: 2,
        modCardId: 'room-mod',
        controlValues: snapshotModValues(roomMod),
        appliedInstructions: [
          'How much of each to use, from none to the most that fits.',
          'Room rigor: 80 out of 100.',
        ],
      },
      {
        modVersion: 2,
        modCardId: 'room-mod',
        controlValues: snapshotModValues(roomMod),
        appliedInstructions: [
          'How much of each to use, from none to the most that fits.',
          'Room rigor: 80 out of 100.',
        ],
      },
      {
        modVersion: 2,
        modCardId: 'pro-mod',
        participantCardId: 'pro',
        controlValues: snapshotModValues(proMod),
        appliedInstructions: [
          'How much of each to use, from none to the most that fits.',
          'Challenge confident assumptions: 70%.',
        ],
      },
    ])
  })

  it('reports no participants when only non-Ask-AI cards are connected', async () => {
    useGraph.setState({
      cards: [card('conv', 'conversation'), card('note', 'note', { blocks: [{ id: 'n', text: 'x' }] })],
      connections: [feed('c-note', 'note', 'conv')],
    })
    const outcome = await runConversation('conv', { stream: fakeStream().stream })
    expect(outcome).toMatchObject({ ok: false, reason: 'no-participants' })
  })
})

describe('runConversation - Speaker Names', () => {
  it('keeps the eighth admitted Conversation variation within the provider temperature bound', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('speaker', 'askAi', { title: 'Speaker' }),
      ],
      connections: [feed('c-speaker', 'speaker', 'conv')],
    })
    const admittedPlan = planConversationRun(useGraph.getState().snapshot(), 'conv')
    if (!admittedPlan) throw new Error('expected Conversation plan')
    const bodies: Array<{ temperature?: number }> = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) => {
      bodies.push(JSON.parse(String(request?.body)) as { temperature?: number })
      return streamingResponse('Spoken')
    }))

    await expect(runAgentConversation('conv', {
      admittedPlan,
      triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'session-conversation-8' },
      mode: 'variations',
      variationIndex: 8,
      variationCount: 8,
    })).resolves.toMatchObject({ ok: true, status: 'done' })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.temperature).toBe(2)
  })

  it('uses admitted deterministic labels without a naming call or Card-title mutation', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('blank', 'askAi', { blocks: [{ id: 'b', text: 'Be skeptical.' }] }),
      ],
      connections: [feed('c-blank', 'blank', 'conv')],
    })
    const admittedPlan = planConversationRun(useGraph.getState().snapshot(), 'conv')
    if (!admittedPlan) throw new Error('expected Conversation plan')
    const generateSpeakerName = vi.fn(async () => 'Hidden Name')
    const triggeredBy = Object.freeze({
      kind: 'agent' as const,
      client: 'codex',
      sessionId: 'session-agent-conversation',
    })

    const outcome = await runConversation('conv', {
      stream: fakeStream().stream,
      generateSpeakerName,
      admittedPlan,
      triggeredBy,
    })
    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    if (!outcome.ok || outcome.status !== 'done') {
      throw new Error('expected admitted Conversation to complete')
    }
    expect(generateSpeakerName).not.toHaveBeenCalled()
    expect(useGraph.getState().cards.find((candidate) => candidate.id === 'blank')?.title)
      .toBeUndefined()
    expect(transcriptOf(outcome.versionId)?.transcript?.[0]?.speakerName).toBe('Speaker 1')
    expect(useGraph.getState().runs[0]?.triggeredBy).toEqual(triggeredBy)
  })

  it('rejects admitted Conversation drift before any provider call', async () => {
    useGraph.setState({
      cards: [card('conv', 'conversation'), card('speaker', 'askAi')],
      connections: [feed('c-speaker', 'speaker', 'conv')],
    })
    const admittedPlan = planConversationRun(useGraph.getState().snapshot(), 'conv')
    if (!admittedPlan) throw new Error('expected Conversation plan')
    useGraph.setState({
      cards: useGraph.getState().cards.map((candidate) => candidate.id === 'speaker'
        ? { ...candidate, blocks: [{ id: 'speaker-b', text: 'Changed role.' }] }
        : candidate),
    })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(runAgentConversation('conv', {
      admittedPlan,
      triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'session-drift' },
      mode: 'run',
      variationIndex: 1,
      variationCount: 1,
    })).resolves.toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(fetch).not.toHaveBeenCalled()
    expect(useGraph.getState().runs).toEqual([])
  })

  it('generates and saves a name for an untitled participant, leaving titled ones alone', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('pro', 'askAi', { title: 'Pro', blocks: [{ id: 'p', text: 'For.' }] }),
        card('blank', 'askAi', { blocks: [{ id: 'b', text: 'Be skeptical.' }] }),
      ],
      connections: [feed('c-pro', 'pro', 'conv'), feed('c-blank', 'blank', 'conv')],
    })

    const outcome = await runConversation('conv', {
      stream: fakeStream().stream,
      generateSpeakerName: async () => 'Skeptic',
    })
    expect(outcome.ok).toBe(true)

    expect(useGraph.getState().cards.find((c) => c.id === 'pro')!.title).toBe('Pro')
    expect(useGraph.getState().cards.find((c) => c.id === 'blank')!.title).toBe('Skeptic')
  })

  it('uses the fixed review model for budgeting, naming, turns, and provenance', async () => {
    const huge = 'A fact worth keeping. '.repeat(22_000)
    vi.stubGlobal('window', {
      eidoDesktop: true,
      eidoProfileReview: true,
    })
    const speakerNameModels: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) => {
      const body = JSON.parse(String(request?.body)) as { model: string }
      speakerNameModels.push(body.model)
      return streamingResponse('Researcher')
    }))
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('speaker', 'askAi', {
          model: 'participant/override',
          blocks: [{ id: 's', text: 'Make the case.' }],
        }),
        card('huge', 'note', { blocks: [{ id: 'hg', text: huge }] }),
      ],
      connections: [
        feed('cp', 'speaker', 'conv'),
        { ...feed('ch', 'huge', 'speaker'), strength: 'weak' as const },
      ],
    })
    const turnModels: string[] = []
    const compactionModels: string[] = []
    const stream: ConversationStream = async (_instruction, opts) => {
      turnModels.push(opts.model)
      opts.onChunk('spoken')
      return 'spoken'
    }
    const compactionStream: CompletionStream = async (_instruction, opts) => {
      compactionModels.push(opts.model)
      opts.onChunk('short summary')
      return 'short summary'
    }

    expect(await runConversation('conv', { stream, compactionStream })).toMatchObject({
      ok: true,
      status: 'done',
    })

    expect(compactionModels).toEqual([PROFILE_REVIEW_MODEL])
    expect(speakerNameModels).toEqual([PROFILE_REVIEW_MODEL])
    expect(turnModels).toEqual([PROFILE_REVIEW_MODEL])
    const run = useGraph.getState().runs.find((candidate) => candidate.kind === 'conversation')!
    expect(run.model).toBe(PROFILE_REVIEW_MODEL)
    expect(run.conversation?.participants[0]?.model).toBe(PROFILE_REVIEW_MODEL)
    expect(useGraph.getState().compactionSummaries[0]?.model).toBe(PROFILE_REVIEW_MODEL)
  })
})

describe('runConversation - variations', () => {
  it('creates a small stack of fresh transcript versions with variation framing', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('solo', 'askAi', { title: 'Solo' }),
      ],
      connections: [feed('c-solo', 'solo', 'conv')],
    })

    const variationNotes: string[] = []
    const temperatures: number[] = []
    const stream: ConversationStream = async (_instruction, opts) => {
      const reply = `reply ${variationNotes.length + 1}`
      variationNotes.push(opts.variationNote ?? '')
      temperatures.push(opts.temperature ?? 0)
      opts.onChunk(reply)
      return reply
    }

    const outcome = await makeConversationVariations('conv', 3, { stream })
    expect(outcome).toMatchObject({ ok: true, status: 'done' })

    const versions = useGraph.getState().outputs[0].versions
    expect(versions).toHaveLength(3)
    expect(versions.map((v) => v.number)).toEqual([1, 2, 3])
    expect(versions.map((v) => v.text)).toEqual(['Solo: reply 1', 'Solo: reply 2', 'Solo: reply 3'])
    expect(variationNotes[1]).toContain('different angle')
    expect(temperatures).toEqual([0.5, 0.75, 1])
  })
})

describe('runConversation - Interjection while streaming', () => {
  it('does not restart the current turn and shows the Interjection to the next turn', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 2 }),
        card('solo', 'askAi', { title: 'Solo' }),
      ],
      connections: [feed('c-solo', 'solo', 'conv')],
    })

    const instructions: string[] = []
    let interjected = false
    const stream: ConversationStream = async (instruction, opts) => {
      instructions.push(instruction)
      opts.onChunk('answer')
      if (!interjected) {
        interjected = true
        const versionId = activeVersionId()!
        useGraph.getState().appendTranscriptMessage(versionId, userMessage('focus on cost'))
      }
      return 'answer'
    }

    const outcome = await runConversation('conv', { stream })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok || outcome.status !== 'done') return

    const transcript = transcriptOf(outcome.versionId)!.transcript!
    expect(transcript[0]).toMatchObject({ speakerKind: 'participant', text: 'answer', streaming: false })
    expect(transcript[1]).toMatchObject({ speakerKind: 'user', text: 'focus on cost' })
    expect(instructions[1]).toContain('You: focus on cost')
  })
})

describe('runConversation - failure and cancel keep a Provisional Version', () => {
  it('keeps the Partial Transcript and marks the version failed when a turn fails', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('a', 'askAi', { title: 'A' }),
        card('b', 'askAi', { title: 'B' }),
      ],
      connections: [feed('c-a', 'a', 'conv'), feed('c-b', 'b', 'conv')],
    })

    let calls = 0
    const stream: ConversationStream = async (_i, opts) => {
      calls++
      if (calls === 2) throw new Error('boom')
      opts.onChunk('first')
      return 'first'
    }

    const outcome = await runConversation('conv', { stream })
    expect(outcome).toMatchObject({ ok: false, reason: 'failed' })

    const version = useGraph.getState().outputs[0].versions[useGraph.getState().outputs[0].versions.length - 1]
    expect(version.provisional).toBe(true)
    expect(version.provisionalReason).toBe('failed')
    expect(version.transcript!.some((m) => m.text === 'first')).toBe(true)
    expect(version.transcript!.every((m) => !m.streaming)).toBe(true)
  })

  it('keeps the transcript as a canceled Provisional Version when canceled mid-run', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 3 }),
        card('solo', 'askAi', { title: 'Solo' }),
      ],
      connections: [feed('c-solo', 'solo', 'conv')],
    })

    let calls = 0
    const stream: ConversationStream = async (_i, opts) => {
      calls++
      opts.onChunk(`turn ${calls}`)
      if (calls === 2) cancelConversation('conv')
      return `turn ${calls}`
    }

    const outcome = await runConversation('conv', { stream })
    expect(outcome).toMatchObject({ ok: true, status: 'canceled' })

    const version = useGraph.getState().outputs[0].versions[useGraph.getState().outputs[0].versions.length - 1]
    expect(version.provisional).toBe(true)
    expect(version.provisionalReason).toBe('canceled')
    expect(version.transcript!.filter((m) => m.speakerKind === 'participant')).toHaveLength(2)
    expect(version.text).toContain('turn 1')
    expect(version.text).not.toContain('turn 2')
  })

  it('cancels a persisted running run even when the in-memory controller is gone', () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('result', 'result'),
      ],
      connections: [feed('c-result', 'conv', 'result')],
      outputs: [
        {
          id: 'out',
          resultCardId: 'result',
          chosenVersionId: 'ver',
          versions: [
            {
              id: 'ver',
              number: 1,
              text: 'Solo: half written',
              createdAt: '2026-01-01T00:00:00.000Z',
              fromRunId: 'run',
              transcript: [
                {
                  id: 'msg',
                  speakerKind: 'participant',
                  speakerName: 'Solo',
                  participantCardId: 'solo',
                  text: 'half written',
                  turnNumber: 1,
                  streaming: true,
                },
              ],
            },
          ],
        },
      ],
      runs: [
        {
          id: 'run',
          startedAt: '2026-01-01T00:00:00.000Z',
          askAiCardId: 'conv',
          model: 'default/model',
          usedCardIds: ['conv', 'solo'],
          usedConnectionIds: [],
          modIds: [],
          appliedMods: [],
          compiledInstruction: '',
          status: 'running',
          producedVersionId: 'ver',
          kind: 'conversation',
          conversation: {
            settings: { topic: '', style: 'debate', turnsPerParticipant: 1 },
            participants: [],
            sharedContext: [],
            topLevelMods: [],
            turns: [],
          },
        },
      ],
    })

    cancelConversation('conv')

    const run = useGraph.getState().runs.find((r) => r.id === 'run')!
    const version = useGraph.getState().outputs[0].versions[0]
    expect(run.status).toBe('canceled')
    expect(version.provisional).toBe(true)
    expect(version.provisionalReason).toBe('canceled')
    expect(version.transcript![0].streaming).toBe(false)
  })

  describe('when its Result is removed', () => {
    const removals: [string, () => void][] = [
      ['deleted by the person', () => {
        const store = useGraph.getState()
        store.deleteCard(store.cards.find(({ kind }) => kind === 'result')!.id)
      }],
      ['removed with Undo', () => {
        while (useGraph.getState().outputs.length) useGraph.getState().undo()
      }],
      ['removed from outside the window', () => useGraph.setState((state) => ({
        cards: state.cards.filter(({ kind }) => kind !== 'result'), outputs: [],
      }))],
    ]
    const board = (title: string) => useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 3 }),
        card('first', 'askAi', { title }),
        card('second', 'askAi', { title }),
      ],
      connections: [feed('c-first', 'first', 'conv'), feed('c-second', 'second', 'conv')],
    })
    const conversationRun = () => useGraph.getState().runs.find(({ kind }) => kind === 'conversation')

    it.each(removals)('ends the answer and asks for no more when it is %s', async (_how, remove) => {
      board('Solo')
      let calls = 0
      let answerEnded: boolean | undefined
      const stream: ConversationStream = async (_instruction, options) => {
        calls += 1
        options.onChunk('partial')
        remove()
        answerEnded = options.signal?.aborted
        options.onChunk(' more')
        return 'partial more'
      }
      expect(await runConversation('conv', { stream })).toMatchObject({ ok: true, status: 'canceled' })
      expect(calls).toBe(1)
      expect(answerEnded).toBe(true)
      expect(conversationRun()?.status ?? 'removed').toMatch(/canceled|removed/)
      expect(useGraph.getState().outputs).toEqual([])
    })

    it.each(removals)('asks for no more names or answers when it is %s', async (_how, remove) => {
      board('')
      const fake = fakeStream()
      const generateSpeakerName = vi.fn(async () => { remove(); return 'Critic' })
      expect(await runConversation('conv', { stream: fake.stream, generateSpeakerName })).toMatchObject({ ok: true, status: 'canceled' })
      expect(generateSpeakerName).toHaveBeenCalledTimes(1)
      expect(fake.instructions).toEqual([])
      expect(useGraph.getState().cards.filter(({ kind }) => kind === 'askAi').map(({ title }) => title)).toEqual(['', ''])
      expect(conversationRun()?.status ?? 'removed').toMatch(/canceled|removed/)
    })

    it('comes back as a stopped Result with Undo', async () => {
      board('Solo')
      const stream: ConversationStream = async (_instruction, options) => {
        options.onChunk('partial')
        removals[0]![1]()
        return 'partial'
      }
      await runConversation('conv', { stream })
      useGraph.getState().undo()
      const version = useGraph.getState().outputs[0]!.versions[0]!
      expect(version).toMatchObject({ provisional: true, provisionalReason: 'canceled' })
      expect(version.transcript).toMatchObject([{ text: 'partial', streaming: false }])
    })

    it('does not end the answer when the person opens another Board and stops a Card with the same id there', async () => {
      board('Solo')
      useGraph.setState({ currentIdeaId: 'one' })
      let answerEnded: boolean | undefined
      const stream: ConversationStream = async (_instruction, options) => {
        const { cards, outputs, runs } = useGraph.getState()
        useGraph.setState({ currentIdeaId: 'two', cards: [], outputs: [], runs: [] })
        cancelConversation('conv')
        answerEnded ??= options.signal?.aborted
        useGraph.setState({ currentIdeaId: 'one', cards, outputs, runs })
        options.onChunk('reply')
        return 'reply'
      }
      expect(await runConversation('conv', { stream })).toMatchObject({ ok: true, status: 'done' })
      expect(answerEnded).toBe(false)
    })

    it('sends no stop to the AI when the run ends by itself', async () => {
      board('Solo')
      const signals: (AbortSignal | undefined)[] = []
      const stream: ConversationStream = async (_instruction, options) => {
        signals.push(options.signal)
        options.onChunk('reply')
        return 'reply'
      }
      expect(await runConversation('conv', { stream })).toMatchObject({ ok: true, status: 'done' })
      expect(signals.map((signal) => signal?.aborted)).toEqual(Array(6).fill(false))
    })

    it.each([['by itself', false], ['with an error', true]])('stops watching the Board when the run ends %s', async (_how, fails) => {
      board('Solo')
      const subscribe = useGraph.subscribe
      const watching = new Set<unknown>()
      const spy = vi.spyOn(useGraph, 'subscribe').mockImplementation((listener) => {
        const unsubscribe = subscribe(listener)
        watching.add(listener)
        return () => { watching.delete(listener); unsubscribe() }
      })
      onTestFinished(() => spy.mockRestore())
      await runConversation('conv', { stream: fails ? async () => { throw new Error('offline') } : fakeStream().stream })
      expect(spy).toHaveBeenCalled()
      expect(watching.size).toBe(0)
    })

    it('comes back stopped with Redo before the answer ends', async () => {
      board('Solo')
      let calls = 0
      const stream: ConversationStream = async (_instruction, options) => {
        calls += 1
        options.onChunk('partial')
        removals[1]![1]()
        while (useGraph.getState().redoStack.length) useGraph.getState().redo()
        return 'partial'
      }
      await runConversation('conv', { stream })
      expect(calls).toBe(1)
      expect(conversationRun()?.status).toBe('canceled')
      const version = useGraph.getState().outputs[0]!.versions[0]!
      expect(version).toMatchObject({ provisional: true, provisionalReason: 'canceled' })
      expect(version.transcript).toMatchObject([{ text: 'partial', streaming: false }])
    })

    it.each([['in full', false], ['with an error', true]])('ends when the person takes back that it goes on in an older Result and the answer ends %s', async (_how, fails) => {
      board('Solo')
      const first = await runConversation('conv', { stream: fakeStream().stream })
      if (!first.ok || !first.versionId) throw new Error('expected a version')
      let calls = 0
      const stream: ConversationStream = async (_instruction, options) => {
        calls += 1
        options.onChunk('partial')
        useGraph.getState().undo()
        if (fails) throw new Error('aborted')
        return 'partial'
      }
      expect(await runConversation('conv', { stream, continueInVersionId: first.versionId })).toMatchObject({ status: 'canceled' })
      expect(calls).toBe(1)
      expect(conversationRun()?.status).toBe('done')
      expect(useGraph.getState().outputs[0]!.versions[0]!.transcript!.some(({ streaming }) => streaming)).toBe(false)
    })

    it('ends the answer when its run ended from outside the window', async () => {
      board('Solo')
      let answerEnded: boolean | undefined
      const stream: ConversationStream = async (_instruction, options) => {
        useGraph.setState((state) => ({ runs: state.runs.map((item) => ({ ...item, status: 'canceled' as const })) }))
        answerEnded = options.signal?.aborted
        return ''
      }
      expect(await runConversation('conv', { stream })).toMatchObject({ status: 'canceled' })
      expect(answerEnded).toBe(true)
    })

    it('leaves the message of a restored Board as it is', async () => {
      board('Solo')
      const stream: ConversationStream = async (_instruction, options) => {
        options.onChunk('partial')
        const { outputs, runs } = useGraph.getState()
        cutRunsAtRestore([])
        useGraph.setState({ outputs, runs })
        return 'partial'
      }
      expect(await runConversation('conv', { stream })).toMatchObject({ status: 'canceled' })
      expect(useGraph.getState().outputs[0]!.versions[0]!.transcript).toMatchObject([{ text: 'partial', streaming: true }])
    })

    it('goes on when another Result is deleted', async () => {
      board('Solo')
      useGraph.setState((state) => ({
        cards: [...state.cards, card('other', 'conversation', { conversationTurns: 1 })],
        connections: [...state.connections, feed('c-other', 'first', 'other')],
      }))
      await runConversation('other', { stream: fakeStream().stream })
      const older = useGraph.getState().outputs[0]!.resultCardId
      let calls = 0
      const stream: ConversationStream = async (_instruction, options) => {
        calls += 1
        if (calls === 1) useGraph.getState().deleteCard(older)
        options.onChunk('reply')
        return 'reply'
      }
      expect(await runConversation('conv', { stream })).toMatchObject({ ok: true, status: 'done' })
      expect(calls).toBe(6)
    })
  })

  it('continues from an existing transcript in the SAME version after a user message', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('solo', 'askAi', { title: 'Solo' }),
      ],
      connections: [feed('c-solo', 'solo', 'conv')],
    })

    const first = await runConversation('conv', { stream: fakeStream().stream })
    expect(first.ok).toBe(true)
    if (!first.ok || first.status !== 'done') return

    const second = await runConversation('conv', {
      stream: fakeStream().stream,
      continueInVersionId: first.versionId,
      leadingUserMessage: 'what about cost?',
      rounds: 1,
    })
    expect(second.ok).toBe(true)
    if (!second.ok || second.status !== 'done') return

    expect(second.versionId).toBe(first.versionId)

    const version = transcriptOf(second.versionId)!.transcript!
    expect(version.map((m) => m.speakerKind)).toEqual(['participant', 'user', 'participant'])
    expect(version.find((m) => m.speakerKind === 'user')!.text).toBe('what about cost?')
    expect(version[version.length - 1].turnNumber).toBe(2)
    expect(useGraph.getState().outputs[0].versions).toHaveLength(1)
  })

  it('asks for a new version instead of relabeling a cross-provider continuation', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('solo', 'askAi', { title: 'Solo' }),
      ],
      connections: [feed('c-solo', 'solo', 'conv')],
    })
    const first = await runConversation('conv', { stream: fakeStream().stream })
    if (!first.ok) throw new Error('expected initial conversation')
    const originalRun = useGraph.getState().runs[0]!
    useGraph.setState((state) => ({
      settings: {
        ...state.settings,
        provider: 'codex',
        model: 'default',
        models: ['default'],
      },
    }))
    const stream = vi.fn(async () => '')

    await expect(runConversation('conv', {
      stream,
      continueInVersionId: first.versionId,
      rounds: 1,
    })).resolves.toEqual({
      ok: false,
      reason: 'failed',
      message: 'conversationProviderChanged',
      artifacts: [],
    })
    expect(stream).not.toHaveBeenCalled()
    expect(useGraph.getState().runs[0]).toMatchObject({
      id: originalRun.id,
      provider: originalRun.provider,
      model: 'default/model',
      status: 'done',
    })
  })

  it('updates historical top-level Conversation provenance to the fixed review model', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('solo', 'askAi', { title: 'Solo', model: 'historical/participant' }),
      ],
      connections: [feed('c-solo', 'solo', 'conv')],
    })
    const first = await runConversation('conv', { stream: fakeStream().stream })
    if (!first.ok) throw new Error('expected initial conversation')
    expect(useGraph.getState().runs[0]?.model).toBe('default/model')

    vi.stubGlobal('window', { eidoDesktop: true, eidoProfileReview: true })
    const models: string[] = []
    const stream: ConversationStream = async (_instruction, opts) => {
      models.push(opts.model)
      opts.onChunk('continued')
      return 'continued'
    }
    const continued = await runConversation('conv', {
      stream,
      continueInVersionId: first.versionId,
      rounds: 1,
    })

    expect(continued).toMatchObject({ ok: true, status: 'done' })
    expect(models).toEqual([PROFILE_REVIEW_MODEL])
    expect(useGraph.getState().runs[0]?.model).toBe(PROFILE_REVIEW_MODEL)
    expect(useGraph.getState().runs[0]?.conversation?.participants[0]?.model)
      .toBe(PROFILE_REVIEW_MODEL)
  })

  it('starts each fresh Run as a new version (Run again ⇒ v2)', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('solo', 'askAi', { title: 'Solo' }),
      ],
      connections: [feed('c-solo', 'solo', 'conv')],
    })

    const first = await runConversation('conv', { stream: fakeStream().stream })
    const second = await runConversation('conv', { stream: fakeStream().stream })
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return

    expect(second.versionId).not.toBe(first.versionId)
    expect(useGraph.getState().outputs[0].versions).toHaveLength(2)
  })
})

describe('runConversation - context budget', () => {
  const HUGE = 'A fact worth keeping. '.repeat(22_000)

  it("compacts a participant's oversized private context instead of sending it whole", async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationStyle: 'debate', conversationTurns: 1 }),
        card('speaker', 'askAi', { title: 'Solo', blocks: [{ id: 's', text: 'Make the case.' }] }),
        card('small', 'note', { blocks: [{ id: 'sm', text: 'A small strong thought.' }] }),
        card('huge', 'note', { blocks: [{ id: 'hg', text: HUGE }] }),
      ],
      connections: [
        feed('cp', 'speaker', 'conv'),
        feed('cs', 'small', 'speaker'),
        { ...feed('ch', 'huge', 'speaker'), strength: 'weak' as const },
      ],
    })

    const turns: string[] = []
    const compactions: string[] = []
    const stream: ConversationStream = async (instruction, opts) => {
      turns.push(instruction)
      opts.onChunk('spoken')
      return 'spoken'
    }
    const compactionStream: CompletionStream = async (instruction, opts) => {
      compactions.push(instruction)
      opts.onChunk('THE-SHORT-SUMMARY')
      return 'THE-SHORT-SUMMARY'
    }

    const outcome = await runConversation('conv', {
      stream,
      compactionStream,
      generateSpeakerName: async () => 'Solo',
    })

    expect(outcome).toMatchObject({ ok: true, status: 'done' })
    expect(compactions).toHaveLength(1)
    expect(useGraph.getState().compactionSummaries.map((s) => s.cardId)).toContain('huge')
    expect(turns[0]).toContain('THE-SHORT-SUMMARY')
    expect(turns[0]).not.toContain(HUGE)
    const run = useGraph.getState().runs.find((r) => r.kind === 'conversation')!
    expect(run.contextBudget?.compactedCardIds).toContain('huge')
  })

  it('leaves an under-budget conversation untouched with no budget provenance', async () => {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('speaker', 'askAi', { title: 'Solo', blocks: [{ id: 's', text: 'Speak.' }] }),
        card('small', 'note', { blocks: [{ id: 'sm', text: 'A small thought.' }] }),
      ],
      connections: [feed('cp', 'speaker', 'conv'), feed('cs', 'small', 'speaker')],
    })

    const compactions: string[] = []
    const stream: ConversationStream = async (_instruction, opts) => {
      opts.onChunk('spoken')
      return 'spoken'
    }
    const compactionStream: CompletionStream = async (instruction, opts) => {
      compactions.push(instruction)
      opts.onChunk('unused')
      return 'unused'
    }

    await runConversation('conv', { stream, compactionStream, generateSpeakerName: async () => 'Solo' })

    expect(compactions).toHaveLength(0)
    const run = useGraph.getState().runs.find((r) => r.kind === 'conversation')!
    expect(run.contextBudget).toBeUndefined()
  })
})

describe('runConversation with a changed Group', () => {
  function changedGroup() {
    useGraph.setState({
      cards: [
        card('conv', 'conversation', { conversationTurns: 1 }),
        card('solo', 'askAi', { title: 'Solo' }),
        card('facts', 'group', { title: 'Facts' }),
        card('kept', 'note', { groupId: 'facts', blocks: [{ id: 'k', text: 'KEPT-FACT' }] }),
        card('private', 'note', { blocks: [{ id: 'x', text: 'PRIVATE-FACT' }] }),
      ],
      connections: [feed('c-solo', 'solo', 'conv'), { ...feed('c-facts', 'facts', 'conv'), meta: { groupMode: 'compress' } }],
      outputs: [{ id: 'digest', resultCardId: 'facts', chosenVersionId: 'd1', versions: [
        { id: 'd1', number: 1, text: 'SUMMARY with PRIVATE-FACT', digestKey: 'digest:before', fromRunId: 'digest-run', createdAt: '' },
      ] }],
    })
  }
  const compaction = (text: string) => vi.fn<CompletionStream>(async (_instruction, options) => {
    options.onChunk(text)
    return text
  })

  it('makes a new summary first and sends that', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: true, status: 'done' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(compactionStream.mock.calls[0]![0]).toContain('KEPT-FACT')
    expect(compactionStream.mock.calls[0]![0]).not.toContain('PRIVATE-FACT')
    expect(fake.instructions.join('\n')).toContain('NEW SUMMARY')
    expect(fake.instructions.join('\n')).not.toContain('PRIVATE-FACT')

    await runConversation('conv', { stream: fake.stream, compactionStream })
    expect(compactionStream).toHaveBeenCalledTimes(1)
  })

  it('makes one summary when two runs need it at the same time', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    await Promise.all([1, 2].map(() => runConversation('conv', { stream: fake.stream, compactionStream })))
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(fake.instructions).toHaveLength(2)
    expect(fake.instructions.every((instruction) => instruction.includes('NEW SUMMARY'))).toBe(true)
  })

  it('keeps a shared summary going when only one of its users stops', async () => {
    changedGroup()
    let finish!: (text: string) => void
    let signal: AbortSignal | undefined
    const stream = vi.fn<CompletionStream>((_instruction, options) => {
      signal = options.signal
      return new Promise((resolve) => { finish = resolve })
    })
    const first = new AbortController()
    const stopped = runGroupCompression('facts', { stream, signal: first.signal })
    const kept = runGroupCompression('facts', { stream })
    await vi.waitFor(() => expect(stream).toHaveBeenCalled())
    first.abort()
    expect(await stopped).toMatchObject({ ok: true, status: 'canceled' })
    expect(signal?.aborted).toBe(false)
    finish('NEW SUMMARY')
    expect(await kept).toMatchObject({ ok: true, status: 'done' })
    expect(stream).toHaveBeenCalledTimes(1)
  })

  it('makes a new summary before a later variation when the first one changed the Group', async () => {
    changedGroup()
    const bodies: string[] = []
    const stream: ConversationStream = async (instruction, options) => {
      bodies.push(instruction)
      if (bodies.length === 1) useGraph.setState((state) => ({
        cards: state.cards.map((item) => item.id === 'kept' ? { ...item, blocks: [{ id: 'k', text: 'EDITED-FACT' }] } : item),
      }))
      options.onChunk('reply')
      return 'reply'
    }
    let summaries = 0
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse(`SUMMARY ${summaries += 1}`)))
    expect(await makeConversationVariations('conv', 2, { stream })).toMatchObject({ ok: true, status: 'done' })
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toContain('SUMMARY 1')
    expect(bodies[1]).toContain('SUMMARY 2')
  })

  it('stops cleanly when it is stopped while a later variation makes its summary', async () => {
    changedGroup()
    let replies = 0
    const stream: ConversationStream = async (_instruction, options) => {
      replies += 1
      useGraph.setState((state) => ({
        cards: state.cards.map((item) => item.id === 'kept' ? { ...item, blocks: [{ id: 'k', text: 'EDITED-FACT' }] } : item),
      }))
      options.onChunk('reply')
      return 'reply'
    }
    let summaries = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      summaries += 1
      if (summaries === 2) cancelConversation('conv')
      return streamingResponse('SUMMARY')
    }))
    expect(await makeConversationVariations('conv', 2, { stream })).toMatchObject({ ok: true, status: 'canceled' })
    expect(replies).toBe(1)
  })

  it('stops when the Group is edited while the context is compacted', async () => {
    changedGroup()
    const big = 'long private note '.repeat(20_000)
    useGraph.setState((state) => ({
      settings: { ...state.settings, compactionMode: 'eager' },
      cards: [...state.cards, card('big', 'note', { title: 'Big', blocks: [{ id: 'b', text: big }] })],
      connections: [...state.connections, { ...feed('c-big', 'big', 'solo'), strength: 'weak' }],
    }))
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async (instruction, options) => {
      if (instruction.includes('long private note')) useGraph.setState((state) => ({
        cards: state.cards.map((item) => item.id === 'kept' ? { ...item, blocks: [{ id: 'k', text: 'EDITED-FACT' }] } : item),
      }))
      options.onChunk('SHORT')
      return 'SHORT'
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: false, message: 'errGroupNotCompacted' })
    expect(compactionStream).toHaveBeenCalledTimes(2)
    expect(fake.instructions).toEqual([])
  })

  it('does not pay for a summary when the run will be refused', async () => {
    changedGroup()
    const compactionStream = compaction('NEW SUMMARY')
    const stream = fakeStream().stream
    const first = await runConversation('conv', { stream, compactionStream })
    if (!first.ok || !first.versionId) throw new Error('expected a version')
    compactionStream.mockClear()
    useGraph.setState((state) => ({
      cards: state.cards.map((item) => item.id === 'kept' ? { ...item, blocks: [{ id: 'k', text: 'EDITED-FACT' }] }
        : item.id === 'solo' ? { ...item, model: 'other/model', meta: { aiProvider: 'claude-code' } } : item),
    }))
    expect(await runConversation('conv', { stream, compactionStream, continueInVersionId: first.versionId }))
      .toMatchObject({ ok: false, message: 'conversationProviderChanged' })
    useGraph.setState((state) => ({ connections: state.connections.filter(({ id }) => id !== 'c-solo') }))
    expect(await runConversation('conv', { stream, compactionStream })).toMatchObject({ ok: false, reason: 'no-participants' })
    expect(compactionStream).not.toHaveBeenCalled()
  })

  it('sends nothing when the new summary fails', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async () => { throw new Error('offline') })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: false, message: 'errGroupNotCompacted' })
    expect(fake.instructions).toEqual([])
  })

  it('sends nothing when it is stopped while the summary is made', async () => {
    changedGroup()
    let endedRequest = false
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async (_instruction, options) => {
      cancelConversation('conv')
      expect(options.signal?.aborted).toBe(true)
      endedRequest = true
      throw new Error('stopped')
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: true, status: 'canceled' })
    expect(endedRequest).toBe(true)
    expect(fake.instructions).toEqual([])
  })

  const takeOut = (id: string) => useGraph.setState((state) => ({
    cards: state.cards.map((item) => item.id === id ? { ...item, groupId: undefined } : item),
  }))
  const editKept = () => useGraph.setState((state) => ({
    cards: state.cards.map((item) => item.id === 'kept' ? { ...item, blocks: [{ id: 'k', text: 'EDITED-FACT' }] } : item),
  }))

  it.each(['fails', 'is empty'])('does not send the old summary of a Group that was emptied while shortening a Card %s', async (how) => {
    changedGroup()
    useGraph.setState((state) => ({
      settings: { ...state.settings, compactionMode: 'eager' },
      cards: [...state.cards, card('big', 'note', { title: 'Big', blocks: [{ id: 'b', text: 'long private note '.repeat(20_000) }] })],
      connections: [...state.connections, { ...feed('c-big', 'big', 'solo'), strength: 'weak' }],
    }))
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async (instruction, options) => {
      if (instruction.includes('long private note')) {
        takeOut('kept')
        if (how === 'fails') throw new Error('offline')
        return ''
      }
      options.onChunk('SUMMARY OF KEPT-FACT')
      return 'SUMMARY OF KEPT-FACT'
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: true, status: 'done' })
    expect(fake.instructions).toHaveLength(1)
    expect(fake.instructions[0]).not.toContain('KEPT-FACT')
  })

  it('makes no summary of a Group that holds a Card kept private to one AI', async () => {
    changedGroup()
    useGraph.setState((state) => ({
      cards: [...state.cards, card('role', 'note', { groupId: 'facts', blocks: [{ id: 'r', text: 'ROLE-FACT' }] })],
      connections: [
        feed('c-solo', 'solo', 'conv'),
        { ...feed('c-facts', 'facts', 'solo'), meta: { groupMode: 'compress' } },
        { ...feed('seat', 'role', 'solo'), meta: { aiParticipant: { model: 'a/one' } } },
      ],
    }))
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: true, status: 'done' })
    expect(compactionStream).not.toHaveBeenCalled()
    expect(fake.instructions.join('\n')).not.toContain('SUMMARY')
  })

  it('does not pay for a summary when an AI in the Conversation has no key', async () => {
    changedGroup()
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: '' },
      cards: state.cards.map((item) => item.id === 'facts' ? { ...item, meta: { aiProvider: 'claude-code' } } : item),
    }))
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: false, reason: 'no-key' })
    expect(compactionStream).not.toHaveBeenCalled()
  })

  it('names the Group and the cause when its summary cannot be made', async () => {
    changedGroup()
    const compactionStream = vi.fn<CompletionStream>(async () => { throw new AiError('unreachable') })
    expect(await runConversation('conv', { stream: fakeStream().stream, compactionStream }))
      .toMatchObject({ ok: false, group: { label: 'Facts', cause: words.errNoConnection } })
  })

  it('sends nothing and names the cause when the Group summary breaks off', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async (_instruction, options) => {
      options.onChunk('HALF-SUMMARY')
      throw new InterruptedAnswerError('answer-cut-off', 'HALF-SUMMARY')
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream }))
      .toMatchObject({ ok: false, group: { label: 'Facts', cause: words.errAnswerCutOff } })
    expect(fake.instructions).toEqual([])
    const facts = useGraph.getState().outputs.find(({ resultCardId }) => resultCardId === 'facts')!
    expect(facts.versions.find(({ id }) => id === facts.chosenVersionId)?.text).not.toContain('HALF-SUMMARY')
  })

  it('gives a reason when the summary is stopped on the Group Card', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async () => {
      cancelAiRun('facts')
      throw new Error('stopped')
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream }))
      .toMatchObject({ ok: false, group: { label: 'Facts', cause: words.groupCompactionStopped } })
    expect(fake.instructions).toEqual([])
  })

  it('makes a new summary for a run that starts after a shared one ended', async () => {
    changedGroup()
    const compactionStream = compaction('NEW SUMMARY')
    await runGroupCompression('facts', { stream: compactionStream })
    editKept()
    await runGroupCompression('facts', { stream: compactionStream })
    expect(compactionStream).toHaveBeenCalledTimes(2)
    expect(compactionStream.mock.calls[1]![0]).toContain('EDITED-FACT')
  })

  const deleteResult = () => {
    const store = useGraph.getState()
    store.deleteCard(store.cards.find(({ kind }) => kind === 'result')!.id)
  }

  const longCard = (id: string, text: string) => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, compactionMode: 'eager' },
      cards: [...state.cards, card(id, 'note', { title: id, blocks: [{ id: `${id}-b`, text: `${text} `.repeat(2_000) }] })],
      connections: [...state.connections, { ...feed(`c-${id}`, id, 'solo'), strength: 'weak' }],
    }))
  }
  const shortening = (during: () => void) => vi.fn<CompletionStream>(async (instruction, options) => {
    if (instruction.includes('LONG-ONE')) during()
    const text = instruction.includes('PRIVATE-FACT') ? 'SUMMARY with PRIVATE-FACT' : 'SHORT'
    options.onChunk(text)
    return text
  })

  it.each([
    ['changed Groups are compacted', () => {
      editKept()
      useGraph.getState().setCardText('extra', 'EDITED-FACT')
    }, 'EDITED-FACT'],
    ['a long Card is shortened', () => ['one', 'two'].forEach((id) => (
      useGraph.getState().setCardText(id, `NEW-${id} `.repeat(4_000))
    )), 'NEW-'],
  ])('asks for no more variations when the Result is deleted while %s for the next one', async (_when, change, waitFor) => {
    changedGroup()
    useGraph.setState((state) => ({ settings: { ...state.settings, compactionMode: 'eager' } }))
    useGraph.setState((state) => ({
      cards: [
        ...state.cards,
        card('more', 'group', { title: 'More' }),
        card('extra', 'note', { groupId: 'more', blocks: [{ id: 'e', text: 'PRIVATE-FACT' }] }),
      ],
      connections: [...state.connections, { ...feed('c-more', 'more', 'conv'), meta: { groupMode: 'compress' } }],
    }))
    longCard('one', 'LONG-ONE')
    longCard('two', 'LONG-TWO')
    const fake = fakeStream()
    let deleted = false
    let requestsAfterDelete = 0
    const compactionStream = vi.fn<CompletionStream>(async (instruction, options) => {
      if (deleted) requestsAfterDelete += 1
      if (fake.replies.length && !deleted && new RegExp(waitFor).test(instruction)) {
        deleteResult()
        deleted = true
      }
      const text = /PRIVATE-FACT|EDITED-FACT/.test(instruction) ? 'SUMMARY with PRIVATE-FACT' : 'SHORT'
      options.onChunk(text)
      return text
    })
    const stream: ConversationStream = async (instruction, options) => {
      const reply = await fake.stream(instruction, options)
      if (fake.replies.length === 1) change()
      return reply
    }
    expect(await makeConversationVariations('conv', 3, { stream, compactionStream })).toMatchObject({ ok: true, status: 'canceled' })
    expect(deleted).toBe(true)
    expect(requestsAfterDelete).toBe(0)
    expect(fake.instructions).toHaveLength(1)
    expect(useGraph.getState().cards.some(({ kind }) => kind === 'result')).toBe(false)
  })

  it('asks for no answer when Eido closes while a Group is compacted', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async (_instruction, options) => {
      void stopAllConversations()
      options.onChunk('SUMMARY')
      return 'SUMMARY'
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream }))
      .toMatchObject({ ok: true, status: 'canceled' })
    expect(compactionStream).toHaveBeenCalledOnce()
    expect(fake.instructions).toEqual([])
  })

  it('ends quietly when the Result is deleted right after a variation finishes', async () => {
    changedGroup()
    const fake = fakeStream()
    const stopWatching = useGraph.subscribe((state) => {
      if (!state.runs.some(({ kind, status }) => kind === 'conversation' && status === 'done')) return
      stopWatching()
      queueMicrotask(deleteResult)
    })
    expect(await makeConversationVariations('conv', 3, { stream: fake.stream, compactionStream: shortening(() => {}) }))
      .toMatchObject({ ok: true, status: 'canceled' })
    expect(fake.instructions).toHaveLength(1)
    expect(useGraph.getState().cards.some(({ kind }) => kind === 'result')).toBe(false)
  })

  it('still says why a variation failed when the Result is deleted right after the failure', async () => {
    changedGroup()
    const fake = fakeStream()
    const stream: ConversationStream = (instruction, options) => {
      if (fake.instructions.length) throw new Error('Synthetic failure')
      return fake.stream(instruction, options)
    }
    const deleted = vi.fn(deleteResult)
    const stopWatching = useGraph.subscribe((state) => {
      if (!state.runs.some(({ kind, status }) => kind === 'conversation' && status === 'failed')) return
      stopWatching()
      queueMicrotask(deleted)
    })
    expect(await makeConversationVariations('conv', 3, { stream, compactionStream: shortening(() => {}) }))
      .toMatchObject({ ok: false, reason: 'failed' })
    expect(deleted).toHaveBeenCalledOnce()
    expect(useGraph.getState().cards.some(({ kind }) => kind === 'result')).toBe(false)
  })

  it('says why it ends when another Board is opened while a Group is compacted for the next variation', async () => {
    changedGroup()
    useGraph.setState({ currentIdeaId: 'one', ideas: [{ id: 'one', name: 'One', createdAt: '', updatedAt: '', lastOpenedAt: '' }] })
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async (_instruction, options) => {
      if (fake.replies.length) queueMicrotask(() => useGraph.setState({ currentIdeaId: 'other-board', cards: [], connections: [], outputs: [], runs: [] }))
      options.onChunk('SUMMARY')
      return 'SUMMARY'
    })
    const stream: ConversationStream = async (instruction, options) => {
      const reply = await fake.stream(instruction, options)
      editKept()
      return reply
    }
    expect(await makeConversationVariations('conv', 3, { stream, compactionStream })).toMatchObject({ ok: false, reason: 'board-left', message: 'conversationVersionsKept' })
    expect(fake.instructions).toHaveLength(1)
  })

  it('does not shorten the old summary of a Group that changed while another Card was shortened', async () => {
    changedGroup()
    longCard('one', 'LONG-ONE')
    useGraph.setState((state) => ({
      cards: state.cards.map((item) => item.id === 'private' ? { ...item, groupId: 'facts' } : item),
      connections: [
        ...state.connections.filter(({ id }) => id !== 'c-facts'),
        { ...feed('c-facts', 'facts', 'solo'), strength: 'weak', meta: { groupMode: 'compress' } },
      ],
    }))
    const fake = fakeStream()
    const compactionStream = shortening(() => takeOut('private'))
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({
      ok: false, message: 'errGroupNotCompacted', group: { label: 'Facts', cause: words.groupChangedMeanwhile },
    })
    expect(compactionStream).toHaveBeenCalledTimes(2)
    expect(compactionStream.mock.calls[1]![0]).toContain('LONG-ONE')
    expect(fake.instructions).toEqual([])
  })

  it('leaves no empty Result when it is stopped while a Card is shortened', async () => {
    changedGroup()
    useGraph.setState((state) => ({ connections: state.connections.filter(({ id }) => id !== 'c-facts') }))
    longCard('one', 'LONG-ONE')
    const fake = fakeStream()
    const compactionStream = shortening(() => cancelConversation('conv'))
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toEqual({ ok: true, status: 'canceled', artifacts: [] })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(fake.instructions).toEqual([])
    expect(useGraph.getState().runs).toEqual([])
  })

  it('says that the Board changed when the Conversation Card is deleted and the summary then fails', async () => {
    changedGroup()
    const compactionStream = vi.fn<CompletionStream>(async () => {
      useGraph.getState().deleteCard('conv')
      throw new AiError('unreachable')
    })
    expect(await runConversation('conv', { stream: fakeStream().stream, compactionStream })).toMatchObject({ ok: false, reason: 'plan-changed' })
  })

  it('goes on with a compacted Group when another Board is opened while a speaker gets its name', async () => {
    changedGroup()
    useGraph.setState((state) => ({
      currentIdeaId: 'one', cards: state.cards.map((item) => item.id === 'solo' ? { ...item, title: '' } : item),
    }))
    const fake = fakeStream()
    await runConversation('conv', {
      stream: fake.stream, compactionStream: compaction('NEW SUMMARY'),
      generateSpeakerName: async () => {
        useGraph.setState({ currentIdeaId: 'two', cards: [], connections: [], outputs: [], runs: [] })
        return 'Critic'
      },
    })
    expect(fake.instructions).toHaveLength(1)
  })

  it('stops only the Conversation of the Board that is named, not the one of the open Board', () => {
    changedGroup()
    useGraph.setState({ currentIdeaId: 'two' })
    const { runId } = useGraph.getState().beginConversationRun('conv', {
      model: 'synthetic-model', usedCardIds: [], usedConnectionIds: [], conversation: {
        settings: { topic: '', style: 'debate', turnsPerParticipant: 1 }, participants: [], sharedContext: [], topLevelMods: [], turns: [],
      },
    })
    const status = () => useGraph.getState().runs.find(({ id }) => id === runId)?.status
    cancelConversation('conv', 'one')
    expect(status()).toBe('running')
    cancelConversation('conv', 'two')
    expect(status()).toBe('canceled')
  })

  it('does not call another fault a changed Board', async () => {
    changedGroup()
    const compile = vi.spyOn(runLifecycle, 'compileUnderBudget').mockRejectedValueOnce(new ContextOverflowError('too long'))
    onTestFinished(() => compile.mockRestore())
    expect(await runConversation('conv', { stream: fakeStream().stream, compactionStream: compaction('NEW SUMMARY') }))
      .toMatchObject({ ok: false, reason: 'failed', message: 'errTooLong' })
  })

  it('does not send the old text of a long Card that was edited while another one was shortened', async () => {
    changedGroup()
    useGraph.setState((state) => ({ connections: state.connections.filter(({ id }) => id !== 'c-facts') }))
    longCard('one', 'LONG-ONE')
    longCard('two', 'PRIVATE-FACT')
    const fake = fakeStream()
    const compactionStream = shortening(() => useGraph.setState((state) => ({
      cards: state.cards.map((item) => item.id === 'two' ? { ...item, blocks: [{ id: 'two-b', text: 'Nothing. '.repeat(2_000) }] } : item),
    })))
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: false, reason: 'plan-changed', changedCard: 'two' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(fake.instructions).toEqual([])
    compactionStream.mockClear()
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: true, status: 'done' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
  })

  it.each(['Result', 'Conversation Card'])('pays for no second long Card after the %s is deleted', async (deleted) => {
    changedGroup()
    const fake = fakeStream()
    const first = await runConversation('conv', { stream: fake.stream, compactionStream: compaction('NEW SUMMARY') })
    if (!first.ok || !first.versionId) throw new Error('expected a version')
    longCard('one', 'LONG-ONE')
    longCard('two', 'LONG-TWO')
    fake.instructions.length = 0
    const compactionStream = shortening(() => deleted === 'Result' ? deleteResult() : useGraph.getState().deleteCard('conv'))
    expect(await runConversation('conv', {
      stream: fake.stream, compactionStream, continueInVersionId: first.versionId, leadingUserMessage: 'And now?',
    })).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(fake.instructions).toEqual([])
  })

  it('sends nothing when the Conversation Card is deleted while the summary is made', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async (_instruction, options) => {
      useGraph.getState().deleteCard('conv')
      options.onChunk('NEW SUMMARY')
      return 'NEW SUMMARY'
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(fake.instructions).toEqual([])
  })

  it('stops when Stop is pressed during the access check after the summary', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    const access = vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementation(async (request) => {
      if (request.action === 'conversation' && compactionStream.mock.calls.length) cancelConversation('conv')
      return realAccess(request)
    })
    onTestFinished(() => access.mockRestore())
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: true, status: 'canceled' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(fake.instructions).toEqual([])
    expect(useGraph.getState().runs.filter(({ kind }) => kind === 'conversation')).toEqual([])
  })

  it('goes on when the person chooses another default model while a name is made', async () => {
    changedGroup()
    useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'solo' ? { ...item, title: '' } : item) }))
    const fake = fakeStream()
    expect(await runConversation('conv', {
      stream: fake.stream, compactionStream: compaction('NEW SUMMARY'),
      generateSpeakerName: async () => {
        useGraph.setState((state) => ({ settings: { ...state.settings, model: 'other/model' } }))
        return 'Critic'
      },
    })).toMatchObject({ ok: true, status: 'done' })
    expect(fake.instructions[0]).toContain('NEW SUMMARY')
  })

  it('sends nothing when the Result is deleted while a long Card is shortened', async () => {
    changedGroup()
    const fake = fakeStream()
    const first = await runConversation('conv', { stream: fake.stream, compactionStream: compaction('NEW SUMMARY') })
    if (!first.ok || !first.versionId) throw new Error('expected a version')
    useGraph.setState((state) => ({
      settings: { ...state.settings, compactionMode: 'eager' },
      cards: [...state.cards, card('big', 'note', { title: 'Big', blocks: [{ id: 'b', text: 'long private note '.repeat(20_000) }] })],
      connections: [...state.connections, { ...feed('c-big', 'big', 'solo'), strength: 'weak' }],
    }))
    fake.instructions.length = 0
    const compactionStream = vi.fn<CompletionStream>(async (_instruction, options) => {
      deleteResult()
      options.onChunk('SHORT')
      return 'SHORT'
    })
    expect(await runConversation('conv', {
      stream: fake.stream, compactionStream, continueInVersionId: first.versionId, leadingUserMessage: 'And now?',
    })).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(fake.instructions).toEqual([])
  })

  it('sends nothing when the Result is deleted while the summary is made', async () => {
    changedGroup()
    useGraph.setState((state) => ({
      cards: [
        ...state.cards,
        card('more', 'group', { title: 'More' }),
        card('extra', 'note', { groupId: 'more', blocks: [{ id: 'e', text: 'EXTRA-FACT' }] }),
      ],
      connections: [...state.connections, { ...feed('c-more', 'more', 'conv'), meta: { groupMode: 'compress' } }],
    }))
    const fake = fakeStream()
    const first = await runConversation('conv', { stream: fake.stream, compactionStream: compaction('NEW SUMMARY') })
    if (!first.ok || !first.versionId) throw new Error('expected a version')
    useGraph.setState((state) => ({
      cards: state.cards.map((item) => ['kept', 'extra'].includes(item.id) ? { ...item, blocks: [{ id: 'k', text: 'EDITED-FACT' }] } : item),
    }))
    fake.instructions.length = 0
    const onMessageSaved = vi.fn()
    const compactionStream = vi.fn<CompletionStream>(async (_instruction, options) => {
      deleteResult()
      options.onChunk('NEWER SUMMARY')
      return 'NEWER SUMMARY'
    })
    expect(await runConversation('conv', {
      stream: fake.stream, compactionStream, continueInVersionId: first.versionId, leadingUserMessage: 'And now?', onMessageSaved,
    })).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(fake.instructions).toEqual([])
    expect(onMessageSaved).not.toHaveBeenCalled()
    expect(useGraph.getState().runs.filter(({ status }) => status === 'running')).toEqual([])
  })

  it('says when the message is in the Conversation, before the first answer', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    const first = await runConversation('conv', { stream: fake.stream, compactionStream })
    if (!first.ok || !first.versionId) throw new Error('expected a version')
    const versionId = first.versionId
    const texts = () => useGraph.getState().graph().versionById(versionId)?.version.transcript?.map(({ text }) => text)
    const seen: unknown[] = []
    await runConversation('conv', {
      stream: async (_instruction, options) => { seen.push('answer'); options.onChunk('ok'); return 'ok' },
      compactionStream, continueInVersionId: versionId, leadingUserMessage: 'And now?', rounds: 1,
      onMessageSaved: () => seen.push(texts()?.includes('And now?')),
    })
    expect(seen).toEqual([true, 'answer'])
  })

  it.each([
    ['edited', () => editKept()],
    ['emptied', () => takeOut('kept')],
  ])('sends no old summary when the Group is %s while speaker names are made', async (_how, change) => {
    changedGroup()
    useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'solo' ? { ...item, title: '' } : item) }))
    const fake = fakeStream()
    const outcome = await runConversation('conv', {
      stream: fake.stream, compactionStream: compaction('NEW SUMMARY'),
      generateSpeakerName: async () => { change(); return 'Critic' },
    })
    expect(outcome).toMatchObject({ ok: false, group: { label: 'Facts', cause: words.groupChangedMeanwhile } })
    expect(fake.instructions).toEqual([])
    expect(useGraph.getState().runs.filter(({ status }) => status === 'running')).toEqual([])
  })

  it('goes on when its own new version changes a Group that is linked to it', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    await runConversation('conv', { stream: fake.stream, compactionStream })
    useGraph.setState((state) => ({
      cards: state.cards.map((item) => item.kind === 'result' ? { ...item, groupId: 'facts' } : item.id === 'solo' ? { ...item, title: '' } : item),
    }))
    fake.instructions.length = 0
    expect(await runConversation('conv', { stream: fake.stream, compactionStream, generateSpeakerName: async () => 'Critic' }))
      .toMatchObject({ ok: true, status: 'done' })
    expect(fake.instructions).toHaveLength(1)
  })

  it.each([
    ['unlinked', () => useGraph.setState((state) => ({ connections: state.connections.filter(({ id }) => id !== 'c-facts') }))],
    ['deleted', () => useGraph.getState().deleteCard('facts')],
  ])('sends nothing and does not talk about compacting when the Group is %s while names are made', async (_how, change) => {
    changedGroup()
    useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'solo' ? { ...item, title: '' } : item) }))
    const fake = fakeStream()
    expect(await runConversation('conv', {
      stream: fake.stream, compactionStream: compaction('NEW SUMMARY'), generateSpeakerName: async () => { change(); return 'Critic' },
    })).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(fake.instructions).toEqual([])
  })

  it('keeps a title that the person types while the names are made', async () => {
    changedGroup()
    useGraph.setState((state) => ({
      cards: [...state.cards.map((item) => item.id === 'solo' ? { ...item, title: '' } : item), card('two', 'askAi')],
      connections: [...state.connections, feed('c-two', 'two', 'conv')],
    }))
    let names = 0
    await runConversation('conv', {
      stream: fakeStream().stream, compactionStream: compaction('NEW SUMMARY'),
      generateSpeakerName: async () => {
        names += 1
        if (names === 2) useGraph.getState().setCardTitle('solo', 'My own title')
        return `Name ${names}`
      },
    })
    expect(useGraph.getState().cards.filter(({ kind }) => kind === 'askAi').map(({ title }) => title)).toEqual(['My own title', 'Name 2'])
    expect(useGraph.getState().runs.find(({ kind }) => kind === 'conversation')?.conversation?.participants.map(({ name }) => name)).toEqual(['My own title', 'Name 2'])
  })

  const chooseOtherModel = () => useGraph.setState((state) => ({ settings: { ...state.settings, model: 'other/model' } }))
  const answering = (instructions: string[], meanwhile: () => void): ConversationStream => async (instruction, options) => {
    instructions.push(instruction)
    meanwhile()
    options.onChunk('reply')
    return 'reply'
  }

  it('sends the paid summary in every variation when the person chooses another default model meanwhile', async () => {
    changedGroup()
    const instructions: string[] = []
    const compactionStream = compaction('NEW SUMMARY')
    expect(await makeConversationVariations('conv', 3, { stream: answering(instructions, chooseOtherModel), compactionStream }))
      .toMatchObject({ ok: true, status: 'done' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(instructions.map((instruction) => instruction.includes('NEW SUMMARY'))).toEqual([true, true, true])
  })

  it('pays for no summary that the next variation could not use', async () => {
    changedGroup()
    const instructions: string[] = []
    const compactionStream = compaction('NEW SUMMARY')
    const stream = answering(instructions, () => {
      chooseOtherModel()
      useGraph.setState((state) => ({
        cards: state.cards.map((item) => item.id === 'kept' ? { ...item, blocks: [{ id: 'k', text: 'EDITED-FACT' }] } : item),
      }))
    })
    expect(await makeConversationVariations('conv', 3, { stream, compactionStream })).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(compactionStream).toHaveBeenCalledTimes(1)
    expect(instructions).toHaveLength(1)
  })

  it.each([
    ['a file is removed from a Card', { cards: (item: Card) => item.id === 'kept' ? { ...item, assets: [] } : item }],
    ['a Connection becomes Avoid', { connections: (item: Connection) => item.id === 'c-inside' ? { ...item, polarity: 'pushesAgainst' as const } : item }],
    ['the prompt of the Group changes', { cards: (item: Card) => item.id === 'facts' ? { ...item, compressionPrompt: 'Only the dates.' } : item }],
  ])('sends no old summary when, while a name is made, %s', async (_what, change: { cards?: (item: Card) => Card; connections?: (item: Connection) => Connection }) => {
    changedGroup()
    useGraph.setState((state) => ({
      cards: [
        ...state.cards.map((item) => item.id === 'solo' ? { ...item, title: '' } : item.id === 'kept'
          ? { ...item, assets: [{ id: 'photo', kind: 'image' as const, name: 'photo.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA', size: 3, createdAt: '' }] }
          : item),
        card('second', 'note', { groupId: 'facts', blocks: [{ id: 's', text: 'SECOND-FACT' }] }),
      ],
      connections: [...state.connections, feed('c-inside', 'kept', 'second')],
    }))
    const fake = fakeStream()
    expect(await runConversation('conv', {
      stream: fake.stream, compactionStream: compaction('NEW SUMMARY'),
      generateSpeakerName: async () => {
        useGraph.setState((state) => ({
          cards: change.cards ? state.cards.map(change.cards) : state.cards,
          connections: change.connections ? state.connections.map(change.connections) : state.connections,
        }))
        return 'Critic'
      },
    })).toMatchObject({ ok: false, message: 'errGroupNotCompacted' })
    expect(fake.instructions).toEqual([])
  })

  it('goes on when an empty Group gets its first Card while a name is made', async () => {
    changedGroup()
    useGraph.setState((state) => ({
      cards: state.cards.map((item) => item.id === 'solo' ? { ...item, title: '' } : item.id === 'kept' ? { ...item, groupId: undefined } : item),
    }))
    const fake = fakeStream()
    expect(await runConversation('conv', {
      stream: fake.stream, compactionStream: compaction('NEW SUMMARY'),
      generateSpeakerName: async () => {
        useGraph.setState((state) => ({ cards: state.cards.map((item) => item.id === 'kept' ? { ...item, groupId: 'facts' } : item) }))
        return 'Critic'
      },
    })).toMatchObject({ ok: true, status: 'done' })
    expect(fake.instructions).toHaveLength(1)
    expect(fake.instructions[0]).not.toContain('PRIVATE-FACT')
  })

  it('makes every variation when the person chooses another default model meanwhile', async () => {
    changedGroup()
    useGraph.setState((state) => ({ connections: state.connections.filter(({ id }) => id !== 'c-facts') }))
    let replies = 0
    const stream: ConversationStream = async (_instruction, options) => {
      replies += 1
      useGraph.setState((state) => ({ settings: { ...state.settings, model: 'other/model' } }))
      options.onChunk('reply')
      return 'reply'
    }
    expect(await makeConversationVariations('conv', 3, { stream })).toMatchObject({ ok: true, status: 'done' })
    expect(replies).toBe(3)
  })

  it('sends nothing on another Board that is opened before the first request', async () => {
    changedGroup()
    useGraph.setState({ currentIdeaId: 'one', ideas: [{ id: 'one', name: 'One', createdAt: '', updatedAt: '', lastOpenedAt: '' }] })
    useGraph.setState((state) => ({ connections: state.connections.filter(({ id }) => id !== 'c-facts') }))
    const fake = fakeStream()
    const run = runConversation('conv', { stream: fake.stream })
    useGraph.setState({ currentIdeaId: 'other-board' })
    expect(await run).toMatchObject({ ok: false, reason: 'board-left', message: 'conversationBoardLeft' })
    expect(fake.instructions).toEqual([])
    expect(useGraph.getState().runs).toEqual([])
  })

  it('goes on when the new speaker name belongs to a Card in the Group', async () => {
    changedGroup()
    useGraph.setState((state) => ({
      cards: [
        ...state.cards.map((item) => item.id === 'solo' ? { ...item, title: '', groupId: 'facts' } : item),
        card('two', 'askAi'),
      ],
      connections: [...state.connections, feed('c-two', 'two', 'conv')],
    }))
    const fake = fakeStream()
    expect(await runConversation('conv', {
      stream: fake.stream, compactionStream: compaction('NEW SUMMARY'), generateSpeakerName: async () => 'Critic',
    })).toMatchObject({ ok: true, status: 'done' })
    expect(useGraph.getState().cards.find(({ id }) => id === 'solo')?.title).toBe('Critic')
  })

  it('pays for no new summary when an AI is unlinked during the first variation', async () => {
    changedGroup()
    useGraph.setState((state) => ({
      cards: [...state.cards, card('two', 'askAi', { title: 'Two' })],
      connections: [...state.connections, feed('c-two', 'two', 'conv')],
    }))
    let summaries = 0
    vi.stubGlobal('fetch', vi.fn(async () => { summaries += 1; return streamingResponse('SUMMARY') }))
    const stream: ConversationStream = async (_instruction, options) => {
      editKept()
      useGraph.setState((state) => ({ connections: state.connections.filter(({ id }) => id !== 'c-two') }))
      options.onChunk('reply')
      return 'reply'
    }
    expect(await makeConversationVariations('conv', 2, { stream })).toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(summaries).toBe(1)
  })

  it('sends nothing on another Board that is opened while the summary is made', async () => {
    changedGroup()
    useGraph.setState({ currentIdeaId: 'one', ideas: [{ id: 'one', name: 'One', createdAt: '', updatedAt: '', lastOpenedAt: '' }] })
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async (_instruction, options) => {
      options.onChunk('NEW SUMMARY')
      queueMicrotask(() => useGraph.setState({ currentIdeaId: 'other-board' }))
      return 'NEW SUMMARY'
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: false, reason: 'board-left', message: 'conversationBoardLeft' })
    expect(fake.instructions).toEqual([])
  })

  it.each([
    ['a missing connection', new AiError('unreachable'), { reason: 'failed', group: { label: 'Facts', cause: words.errNoConnection } }],
    ['a refused key', new AiError('bad-key'), { reason: 'failed', group: { label: 'Facts', cause: words.errKeyRefused } }],
    ['an unknown error', new Error('unknown'), { reason: 'board-left', message: 'conversationBoardLeft' }],
  ])('gives the true reason when the summary fails because of %s after another Board is opened', async (_what, error, reason) => {
    changedGroup()
    useGraph.setState({ currentIdeaId: 'one', ideas: [{ id: 'one', name: 'One', createdAt: '', updatedAt: '', lastOpenedAt: '' }] })
    const fake = fakeStream()
    const compactionStream = vi.fn<CompletionStream>(async () => {
      useGraph.setState({ currentIdeaId: 'other-board', cards: [], connections: [], outputs: [], runs: [] })
      throw error
    })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: false, ...reason })
    expect(fake.instructions).toEqual([])
  })

  it('asks for a key when it was removed before the summary is made', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    vi.spyOn(aiAccess, 'resolveEngineAiAccess')
      .mockImplementationOnce(async (request) => {
        useGraph.setState((state) => ({ settings: { ...state.settings, apiKey: '' } }))
        return realAccess(request)
      })
    expect(await runConversation('conv', { stream: fake.stream, compactionStream })).toMatchObject({ ok: false, reason: 'no-key' })
    expect(compactionStream).not.toHaveBeenCalled()
  })

  it.each(['a changed', 'no'])('sends nothing when it is stopped right after the start, with %s Group', async (linked) => {
    changedGroup()
    if (linked === 'no') useGraph.setState((state) => ({ connections: state.connections.filter(({ id }) => id === 'c-solo') }))
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    const run = runConversation('conv', { stream: fake.stream, compactionStream })
    cancelConversation('conv')
    expect(await run).toMatchObject({ ok: true, status: 'canceled' })
    expect(compactionStream).not.toHaveBeenCalled()
    expect(fake.instructions).toEqual([])
  })

  it('refuses a run that an agent started instead of changing its approved plan', async () => {
    changedGroup()
    const fake = fakeStream()
    const compactionStream = compaction('NEW SUMMARY')
    const admittedPlan = planConversationRun(useGraph.getState().snapshot(), 'conv')!
    expect(await runConversation('conv', { admittedPlan, stream: fake.stream, compactionStream })).toMatchObject({ ok: false, message: 'errGroupNotCompacted', group: { cause: words.groupNeedsCompacting } })
    expect(compactionStream).not.toHaveBeenCalled()
    expect(fake.instructions).toEqual([])
  })
})
