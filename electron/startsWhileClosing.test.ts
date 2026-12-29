import { afterEach, expect, it, vi } from 'vitest'
import { readAskV3State } from '../src/brain/askMode'
import { runInlineAnswer, runInlineChain, runInlineChat, runInlineDebate, runRound } from '../src/brain/askV3Runner'
import { runConversation } from '../src/brain/conversationRunner'
import { returnedConversationMessage, startConversation, startConversationVariations } from '../src/brain/conversationStarts'
import { runFollowUp } from '../src/brain/followUpRunner'
import { groupInputKey, liveRoomInput } from '../src/brain/roomInput'
import { RESEARCH_JOB_META_KEY } from '../src/brain/researchJobMeta'
import { makeVariations, resumeResearchRun, runCard, runGroupCompression } from '../src/brain/runEngine'
import { stopWorkAtClose } from '../src/desktop/stopWorkAtClose'
import {
  captureCurrentProfileRendererCommitState,
  freezeProfileRendererMutationAdmissionForUpdate,
  profileRendererCheckpointPersistence,
  useGraph,
  waitForActiveProfileTransition,
} from '../src/graph/store'
import { packagedTransferFreezeTokens } from '../src/graph/store/sharedState'
import type { Connection } from '../src/graph/types'
import { onEachProfileMessage, restart, save, store, useLiveEido } from './fixtures/liveEido'
import { request, requests, useStreamedAnswers } from './fixtures/streamedAnswers'

const { refusedSaves } = useLiveEido()
useStreamedAnswers()

const MODEL = 'made-up/model'
let begin: () => Promise<void>
let putOff: () => void

function eidoThatCanClose() {
  return stopWorkAtClose({
    bridge: { onStop: (stop, mayStartAgain) => { begin = stop; putOff = mayStartAgain } },
    drainAgentRuns: async () => undefined,
    waitForBoardChanges: waitForActiveProfileTransition,
    saveClosedBoards: () => store().flushBackgroundIdeaWrites(),
    freezeBoardChanges: freezeProfileRendererMutationAdmissionForUpdate,
  })
}

afterEach(() => {
  putOff()
  onEachProfileMessage(() => undefined)
})

const lastSave = (closing: ReturnType<typeof eidoThatCanClose>) => (
  profileRendererCheckpointPersistence().runSerializedCheckpoint!(
    captureCurrentProfileRendererCommitState, closing.prepareForCheckpoint,
  )
)

const link = (from: string, to: string, extra: Partial<Connection> = {}): Connection => ({
  id: `${from}-${to}`, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...extra,
})

const add = (kind: 'askAi' | 'conversation' | 'group' | 'note', text = 'Made-up text') => {
  const id = store().addCard(kind, { x: store().cards.length * 500, y: 500 })
  if (kind === 'group') store().setCardTitle(id, text)
  else store().setCardText(id, text)
  return id
}

async function answered(outcome: Promise<unknown>, text: string) {
  const { send, end } = await request(requests.length)
  send(text)
  end()
  await outcome
}

const askedIn = (id: string) => readAskV3State(store().graph().cardById(id)?.meta).versions
  .flatMap(({ messages }) => messages.map(({ text }) => text))
const textOf = (id: string) => store().graph().cardById(id)?.blocks[0]?.text
const transcript = () => store().outputs[0]?.versions.at(-1)?.transcript?.map(({ text }) => text)
const followUps = () => store().outputs[0]?.versions[0]?.followUpThread?.messages.map(({ text }) => text)

type Start = Readonly<{ send: () => Promise<unknown>; kept?: () => unknown; is?: unknown }>

function conversation() {
  const id = add('conversation', 'Made-up topic')
  const speaker = add('askAi')
  store().setCardTitle(speaker, 'One')
  useGraph.setState({ connections: [link(speaker, id)] })
  return id
}

function groupChat() {
  const id = add('askAi', '')
  const other = add('askAi')
  store().setCardTitle(other, 'Two')
  store().addConnection(other, id)
  store().setConnectionAsAi(store().connections[0]!.id, MODEL, 'openrouter')
  return id
}

async function finishedConversation() {
  const id = conversation()
  await answered(startConversation(id, id, { rounds: 1 }), 'First answer')
  return id
}

const starts: Readonly<Record<string, () => Start | Promise<Start>>> = {
  'a Conversation': () => {
    const id = conversation()
    return { send: () => startConversation(id, id), kept: () => textOf(id), is: 'Made-up topic' }
  },
  'variations of a Conversation': async () => {
    const id = await finishedConversation()
    return { send: () => startConversationVariations(id, id, 3) }
  },
  'a message in a Conversation': async () => {
    const id = await finishedConversation()
    const { resultCardId, versions } = store().outputs[0]!
    return {
      send: () => startConversation(id, resultCardId, {
        continueInVersionId: versions[0]!.id, leadingUserMessage: 'Typed words', rounds: 1,
      }),
      kept: () => [
        transcript(), store().outputs[0]!.versions[0]!.text.includes('Typed words'),
        returnedConversationMessage(store().currentIdeaId, resultCardId),
      ],
      is: [['First answer', 'Typed words'], true, undefined],
    }
  },
  'the first prompt of an Ask AI Card': () => {
    const id = add('askAi', 'Typed words')
    return {
      send: () => runInlineAnswer(id, 'Typed words', MODEL),
      kept: () => [textOf(id), askedIn(id)], is: ['Typed words', []],
    }
  },
  'a message in an Ask AI Card': async () => {
    const id = add('askAi', 'First question')
    await answered(runInlineAnswer(id, 'First question', MODEL), 'First answer')
    return {
      send: () => runInlineChat(id, 'Typed words', MODEL),
      kept: () => askedIn(id), is: ['First question', 'First answer', 'Typed words'],
    }
  },
  'a new answer to the same prompt': async () => {
    const id = add('askAi', 'First question')
    await answered(runInlineAnswer(id, 'First question', MODEL), 'First answer')
    return {
      send: () => runInlineAnswer(id, 'First question', MODEL),
      kept: () => askedIn(id), is: ['First question', 'First answer'],
    }
  },
  'the first message in a group chat': () => {
    const id = groupChat()
    return {
      send: () => runInlineDebate(id, { userMessage: 'Typed words @all' }),
      kept: () => askedIn(id), is: ['Typed words @all'],
    }
  },
  'a Chain': () => {
    const [first, last] = [add('askAi', 'First question'), add('askAi', 'Typed words')]
    useGraph.setState({ connections: [link(first, last)] })
    return {
      send: () => runInlineChain(last, { targetPrompt: 'Typed words', targetModel: MODEL }),
      kept: () => [textOf(last), askedIn(first), askedIn(last)], is: ['Typed words', [], []],
    }
  },
  'an answer in a Result': () => {
    const id = add('askAi', 'Typed words')
    return { send: () => runCard(id), kept: () => textOf(id), is: 'Typed words' }
  },
  'variations of an answer': async () => {
    const id = add('askAi', 'First question')
    await answered(runCard(id), 'First answer')
    return { send: () => makeVariations(id, 3) }
  },
  'a message on a Result': async () => {
    const id = add('askAi', 'First question')
    await answered(runCard(id), 'First answer')
    return {
      send: () => runFollowUp(store().outputs[0]!.versions[0]!.id, 'Typed words'),
      kept: followUps, is: ['Typed words', ''],
    }
  },
  'Compact on a Group': () => {
    const group = add('group', 'Facts')
    const fact = add('note', 'MADE-UP-FACT')
    useGraph.setState(({ cards }) => ({ cards: cards.map((card) => card.id === fact ? { ...card, groupId: group } : card) }))
    return { send: () => runGroupCompression(group) }
  },
  'Continue on paid research': () => {
    const id = add('askAi', 'Typed words')
    useGraph.setState(({ cards, settings }) => ({
      settings: { ...settings, linkupKey: 'made-up-key' },
      cards: cards.map((card) => card.id === id
        ? { ...card, meta: { ...card.meta, [RESEARCH_JOB_META_KEY]: { id: 'job-1', submittedAt: new Date().toISOString() } } }
        : card),
    }))
    return { send: () => resumeResearchRun(id) }
  },
}

it.each(Object.keys(starts))('does not start %s once Eido has begun to close, and keeps what was typed', async (what) => {
  const closing = eidoThatCanClose()
  const { send, kept, is } = await starts[what]!()
  await save()
  const runs = store().runs.map(({ status }) => status)
  const sentBefore = requests.length

  await begin()
  const ended = send()
  await lastSave(closing)
  expect(requests).toHaveLength(sentBefore)
  await ended
  await restart()

  expect(refusedSaves).toEqual([])
  expect(requests).toHaveLength(sentBefore)
  expect(store().runs.map(({ status }) => status)).toEqual(runs)
  expect(kept?.()).toEqual(is)
})

it.each(Object.keys(starts))('does not start %s while a close waits for a Board action, and keeps what was typed', async (what) => {
  const closing = eidoThatCanClose()
  const { send, kept, is } = await starts[what]!()
  await save()
  const sentBefore = requests.length
  let ended: Promise<unknown> | undefined
  onEachProfileMessage(() => { ended ??= send() })

  const renamed = store().renameIdea('second', 'New name')
  await begin()
  const closed = lastSave(closing)
  await renamed
  await closed
  expect(ended).toBeDefined()
  await ended
  await restart()

  expect(refusedSaves).toEqual([])
  expect(requests).toHaveLength(sentBefore)
  expect(store().ideas.map(({ name }) => name)).toContain('New name')
  expect(kept?.()).toEqual(is)
})

it('ends the replies that a group chat is writing, and starts no next one', async () => {
  const closing = eidoThatCanClose()
  const id = groupChat()
  const ended = runInlineDebate(id, { userMessage: 'First words @all' })
  const [one, two] = [await request(0), await request(1)]
  await begin()

  const { id: versionId } = readAskV3State(store().graph().cardById(id)?.meta).versions[0]!
  await expect(liveRoomInput(groupInputKey(id, versionId))!({ id: 'later', text: 'Typed words @all' })).resolves.toBe('accepted')
  one.send('Answer one @Two')
  one.end()
  two.send('Answer two')
  two.end()
  await lastSave(closing)
  expect(requests).toHaveLength(2)
  await ended
  await restart()

  expect(refusedSaves).toEqual([])
  expect(requests).toHaveLength(2)
  expect(askedIn(id)).toHaveLength(4)
  expect(askedIn(id)).toEqual(expect.arrayContaining(['First words @all', 'Typed words @all', 'Answer one @Two', 'Answer two']))
})

it('lets only the speaker that is writing finish when a round of a group chat runs at the close', async () => {
  const closing = eidoThatCanClose()
  const id = groupChat()
  await answered(runInlineDebate(id, { userMessage: 'First words @Two' }), 'Answer one')
  const ended = runRound(id)
  const { send, end } = await request(1)
  await begin()
  void runRound(id)
  send('Answer two')
  end()
  await lastSave(closing)
  expect(requests).toHaveLength(2)
  await ended
  await restart()

  expect(refusedSaves).toEqual([])
  expect(requests).toHaveLength(2)
  expect(askedIn(id)).toEqual(['First words @Two', 'Answer one', 'Answer two'])
})

it('never says that a message is saved when its Board cannot take it', async () => {
  eidoThatCanClose()
  const id = await finishedConversation()
  const continueInVersionId = store().outputs[0]!.versions[0]!.id
  await save()
  await begin()
  const onMessageSaved = vi.fn()
  const send = () => runConversation(id, {
    ideaId: 'first', continueInVersionId, leadingUserMessage: 'Typed words', rounds: 1, onMessageSaved,
  })
  const boardExport = Symbol('synthetic-export')
  packagedTransferFreezeTokens.add(boardExport)
  await expect(send()).resolves.toMatchObject({ status: 'canceled' })
  packagedTransferFreezeTokens.delete(boardExport)
  await store().loadIdea('second')
  await expect(send()).resolves.toMatchObject({ status: 'canceled' })
  expect(onMessageSaved).not.toHaveBeenCalled()
})

it.each([
  ['the next step of a Chain', () => {
    const [first, last] = [add('askAi', 'First question'), add('askAi', 'Last question')]
    useGraph.setState({ connections: [link(first, last)] })
    return () => runInlineChain(last, { targetPrompt: 'Last question', targetModel: MODEL })
  }],
  ['the next variation', () => {
    const id = add('askAi', 'First question')
    return () => makeVariations(id, 3)
  }],
])('does not start %s once Eido has begun to close', async (_what, prepare) => {
  const closing = eidoThatCanClose()
  const ended = prepare()()
  const { send, end } = await request(0)
  send('First answer')
  await begin()
  end()
  await ended
  await lastSave(closing)
  await restart()

  expect(refusedSaves).toEqual([])
  expect(requests).toHaveLength(1)
  expect(JSON.stringify([store().cards, store().outputs])).toContain('First answer')
  expect(store().runs.filter(({ status }) => status === 'running')).toEqual([])
})

it.each(Object.keys(starts))('starts %s again when the update that began to close Eido is put off', async (what) => {
  eidoThatCanClose()
  const { send } = await starts[what]!()
  const runsBefore = store().runs.length
  const sentBefore = requests.length
  await begin()
  putOff()

  const ended = send()
  if (what === 'Continue on paid research') {
    await ended
    expect(store().runs).toHaveLength(runsBefore + 1)
    return
  }
  await request(sentBefore)
  requests.at(-1)!.breakOff()
})
