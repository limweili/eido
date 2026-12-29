import { describe, expect, it } from 'vitest'
import type { FollowUpInput, FollowUpMessage, IntentLogEvent } from '../graph/types'
import { FOLLOW_UP_INPUT_LIMITS } from '../shared/followUpInputLimits'
import { createCompleteProfileFixture } from './fixtures/profileLogicalProjectionFixture'
import { validatePreFollowUpReceiptMessage } from './fixtures/preFollowUpReceiptValidator'
import {
  hydrateProfileLogicalDocument,
  isValidFollowUpInputs,
  projectProfileSnapshot,
  validateProfileLogicalDocument,
  validateSavedBoardTransport,
} from './profileLogicalProjection'
import { remapProfileIdea } from './profileIdeaIdentityRemap'
import { followUpImagesNotSent, withFollowUpImagesNotSent, withRenamedQuestionImagesNotSent } from '../brain/followUpImagesNotSent'

const AT = '2026-07-19T03:00:00.000Z'

function input(): FollowUpInput {
  return {
    sourceId: 'card-note',
    title: 'Frozen note',
    text: 'The exact text sent with this turn.',
    fingerprint: 'frozen-input-v2',
    replaces: 'frozen-input-v1',
    assets: [{
      kind: 'image', name: 'frozen.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,aGVsbG8=',
    }, {
      kind: 'file', name: 'frozen.txt', mimeType: 'text/plain',
      dataUrl: 'data:text/plain;base64,d29ybGQ=',
    }],
  }
}

function receiptFixture() {
  const fixture = createCompleteProfileFixture()
  const snapshot = structuredClone(fixture.snapshot)
  const board = snapshot.boards['idea-main']!
  const version = board.outputs[0]!.versions[0]!
  const message = version.followUpThread!.messages[0]!
  message.inputs = [input()]
  message.provider = 'codex'
  message.model = 'gpt-5.6'
  const added: IntentLogEvent = {
    id: 'follow-up-input-added', at: AT, ideaId: 'idea-main',
    type: 'followup.message.added', versionId: version.id,
    data: { outputId: board.outputs[0]!.id, message: structuredClone(message) },
  }
  const cleared: IntentLogEvent = {
    id: 'follow-up-input-cleared', at: AT, ideaId: 'idea-main',
    type: 'followup.thread.cleared', versionId: version.id,
    data: { outputId: board.outputs[0]!.id, previousMessages: [structuredClone(message)] },
  }
  board.intentLog = [...(board.intentLog ?? []), added, cleared]
  return { ...fixture, snapshot, board, message }
}

describe('frozen follow-up input and destination receipts', () => {
  it('documents the deliberate refusal of new content by the previous strict validator', () => {
    const fixture = receiptFixture()
    const legacy = fixture.board.outputs[0]!.versions[0]!.followUpThread!.messages[1]!
    expect(() => validatePreFollowUpReceiptMessage(legacy)).not.toThrow()
    for (const receipt of [{ inputs: [input()] }, { provider: 'codex' }, { model: 'gpt-5.6' }]) {
      expect(() => validatePreFollowUpReceiptMessage({ ...legacy, ...receipt }))
        .toThrow(/current follow-up message/)
    }
  })

  it('round-trips current and historical receipts exactly through logical persistence and Board import', () => {
    const fixture = receiptFixture()
    const document = projectProfileSnapshot(fixture.snapshot, fixture.projectAsset)
    const hydrated = hydrateProfileLogicalDocument(
      validateProfileLogicalDocument(JSON.parse(JSON.stringify(document))),
      fixture.hydrateAsset,
    )
    const saved = hydrated.boards['idea-main']!
    saved.cards.find((card) => card.id === 'card-note')!.blocks[0]!.text = 'Changed later'
    const imported = validateSavedBoardTransport(JSON.parse(JSON.stringify(saved)))

    expect(imported.outputs[0]!.versions[0]!.followUpThread!.messages[0]).toEqual(fixture.message)
    expect(imported.intentLog!.slice(-2)).toEqual(fixture.board.intentLog!.slice(-2))
    expect(imported.cards.find((card) => card.id === 'card-note')!.blocks[0]!.text).toBe('Changed later')
    expect(imported.outputs[0]!.versions[0]!.followUpThread!.messages[0]!.inputs![0]!.text)
      .toBe('The exact text sent with this turn.')
    expect(imported.outputs[0]!.versions[0]!.followUpThread!.messages[1]).not.toHaveProperty('inputs')
    expect(imported.outputs[0]!.versions[0]!.followUpThread!.messages[1]).not.toHaveProperty('provider')
  })

  it('remaps source Card identities in current messages and history while preserving frozen bytes and fingerprints', () => {
    const fixture = receiptFixture()
    fixture.message.inputs!.push({ ...input(), sourceId: 'card-retired-input', assets: [] })
    const sourceDocument = projectProfileSnapshot(fixture.snapshot, fixture.projectAsset)
    const result = remapProfileIdea({
      sourceDocument, sourceIdeaId: 'idea-main', destinationDocument: sourceDocument,
      targetIdea: { id: 'idea-receipt-copy', name: 'Receipt copy', createdAt: AT, updatedAt: AT, lastOpenedAt: AT },
      hydrateSourceAsset: fixture.hydrateAsset,
      allocateIdentity: ({ kind, sourceId }) => `copy:${kind}:${sourceId}`,
    })
    const copied = result.document.records.find((record) => (
      record.kind === 'follow-up-message' && record.recordId === `copy:follow-up-message:${fixture.message.id}`
    ))!.payload as unknown as FollowUpMessage
    expect(copied.inputs).toEqual(fixture.message.inputs!.map((item) => ({
      ...item, sourceId: `copy:card:${item.sourceId}`,
    })))
    expect(copied).toMatchObject({ provider: 'codex', model: 'gpt-5.6' })
    const historical = result.document.records.filter((record) => (
      record.kind === 'intent-event' && record.recordId.startsWith('copy:intent-event:follow-up-input-')
    )).map((record) => record.payload as unknown as IntentLogEvent)
    expect(historical).toHaveLength(2)
    for (const event of historical) {
      const message = event.type === 'followup.message.added'
        ? event.data.message
        : event.type === 'followup.thread.cleared' ? event.data.previousMessages[0]! : undefined
      expect(message?.inputs).toEqual([{ ...input(), sourceId: 'copy:card:card-note' }])
    }
    expect(result.identityMap).toContainEqual({
      kind: 'card', sourceId: 'card-retired-input', targetId: 'copy:card:card-retired-input', defined: false,
    })
  })

  it('keeps the names of images that were not sent through a save, an export and a copied Board', () => {
    const fixture = receiptFixture()
    const output = fixture.board.outputs[0]!
    fixture.board.cards = fixture.board.cards.map((card) => card.id === output.resultCardId
      ? withFollowUpImagesNotSent(withFollowUpImagesNotSent(card, fixture.message, ['frozen.png']), { id: 'gone' }, ['gone.png'])
      : withFollowUpImagesNotSent(card, { id: 'gone' }, ['gone.png']))
    const sourceDocument = projectProfileSnapshot(fixture.snapshot, fixture.projectAsset)
    const { document } = remapProfileIdea({
      sourceDocument, sourceIdeaId: 'idea-main', destinationDocument: sourceDocument,
      targetIdea: { id: 'idea-copy', name: 'Copy', createdAt: AT, updatedAt: AT, lastOpenedAt: AT },
      hydrateSourceAsset: fixture.hydrateAsset,
      allocateIdentity: ({ kind, sourceId }) => `copy:${kind}:${sourceId}`,
    })
    const { boards } = hydrateProfileLogicalDocument(
      validateProfileLogicalDocument(JSON.parse(JSON.stringify(document))),
      (asset) => ({ ...fixture.hydrateAsset({ ...asset, id: asset.id.replace('copy:logical-asset:', '') }), id: asset.id }),
    )
    for (const board of [validateSavedBoardTransport(JSON.parse(JSON.stringify(boards['idea-main']))), boards['idea-copy']!]) {
      const { resultCardId, versions } = board.outputs[0]!
      const [question, answer] = versions[0]!.followUpThread!.messages
      const result = board.cards.find((card) => card.id === resultCardId)
      expect(followUpImagesNotSent(result, question!)).toEqual(['frozen.png'])
      expect(followUpImagesNotSent(result, answer!)).toBeUndefined()
      expect(question).not.toHaveProperty('imagesNotSent')
      expect(board.cards.map((card) => JSON.stringify(card).includes('gone.png')))
        .toEqual(board.cards.map(() => board !== boards['idea-copy']))
      expect(board.cards.filter((card) => card.meta && 'followUpImagesNotSent' in card.meta))
        .toHaveLength(board === boards['idea-copy'] ? 1 : board.cards.length)
    }
  })

  it('moves the names of thousands of questions to new ids in one step', () => {
    const questions = Array.from({ length: 5_000 }, (_, index) => ({ id: `question-${index}` }))
    const saved = Object.fromEntries(questions.map(({ id }) => [id, [`${id}.png`]]))
    const source = { id: 'result', kind: 'result' as const, blocks: [], position: { x: 0, y: 0 }, meta: { followUpImagesNotSent: saved } }
    const target = { ...source, meta: { kept: true } }
    const copy = withRenamedQuestionImagesNotSent(target, source, questions, (id) => `copy:${id}`)
    expect(copy.meta).toHaveProperty('kept', true)
    expect(questions.every(({ id }) => followUpImagesNotSent(copy, { id: `copy:${id}` })?.[0] === `${id}.png`)).toBe(true)
  }, 1_000)

  it.each([undefined, null, 'frozen.png', [], [4], { 0: 'frozen.png' }])('shows no line for a saved value of %j', (names) => {
    expect(followUpImagesNotSent({ meta: { followUpImagesNotSent: { question: names } } }, { id: 'question' })).toBeUndefined()
  })

  it.each([
    ['unknown input field', (value: FollowUpMessage) => { Object.assign(value.inputs![0]!, { localPath: '/tmp/private' }) }],
    ['missing source identity', (value: FollowUpMessage) => { value.inputs![0]!.sourceId = '' }],
    ['malformed replacement', (value: FollowUpMessage) => { value.inputs![0]!.replaces = 4 as never }],
    ['unknown asset field', (value: FollowUpMessage) => { Object.assign(value.inputs![0]!.assets![0]!, { path: '/tmp/private' }) }],
    ['asset outside a data URL', (value: FollowUpMessage) => { value.inputs![0]!.assets![0]!.dataUrl = 'file:///tmp/private' }],
    ['mismatched asset MIME', (value: FollowUpMessage) => { value.inputs![0]!.assets![0]!.mimeType = 'text/plain' }],
    ['unknown provider receipt', (value: FollowUpMessage) => { value.provider = 'future-provider' as never }],
    ['empty model receipt', (value: FollowUpMessage) => { value.model = '' }],
    ['oversized text', (value: FollowUpMessage) => { value.inputs![0]!.text = 'x'.repeat(FOLLOW_UP_INPUT_LIMITS.maxTextLength + 1) }],
    ['too many inputs', (value: FollowUpMessage) => { value.inputs = Array.from({ length: FOLLOW_UP_INPUT_LIMITS.maxInputs + 1 }, input) }],
    ['too many assets', (value: FollowUpMessage) => {
      value.inputs![0]!.assets = Array.from({ length: FOLLOW_UP_INPUT_LIMITS.maxAssets + 1 }, () => input().assets![0]!)
    }],
    ['oversized combined assets', (value: FollowUpMessage) => {
      const asset = { ...input().assets![0]!, dataUrl: `data:image/png;base64,${'A'.repeat(FOLLOW_UP_INPUT_LIMITS.maxAssetDataUrlLength / 2)}` }
      value.inputs![0]!.assets = [asset, asset]
    }],
    ['oversized assets across inputs', (value: FollowUpMessage) => {
      const asset = { ...input().assets![0]!, dataUrl: `data:image/png;base64,${'A'.repeat(FOLLOW_UP_INPUT_LIMITS.maxTotalAssetDataUrlLength / 2)}` }
      value.inputs = [{ ...input(), assets: [asset] }, { ...input(), sourceId: 'card-note-2', assets: [asset] }]
    }],
  ] as const)('refuses %s instead of dropping or truncating submitted content', (_name, mutate) => {
    const fixture = receiptFixture()
    mutate(fixture.message)
    expect(() => validateSavedBoardTransport(fixture.board)).toThrow(/current follow-up message/)
  })

  it('shares its exact input validation with the send boundary', () => {
    expect(isValidFollowUpInputs([input()])).toBe(true)
    expect(isValidFollowUpInputs([{ ...input(), text: 'x'.repeat(FOLLOW_UP_INPUT_LIMITS.maxTextLength + 1) }])).toBe(false)
    expect(isValidFollowUpInputs(undefined)).toBe(false)
  })
})
