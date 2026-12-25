import { describe, expect, it } from 'vitest'
import { serializeIdeaExport } from '../graph/ideaExport'
import { makeSavedBoard } from '../graph/save'
import { sanitizeDuplicateExecutionState } from '../graph/duplicateBoardSanitize'
import { createCompleteProfileFixture } from './fixtures/profileLogicalProjectionFixture'
import { extractProfileIdeaClosure, readProfileIdeaClosure } from './profileIdeaClosure'
import { remapProfileIdea } from './profileIdeaIdentityRemap'
import { hydrateProfileLogicalDocument, projectProfileSnapshot } from './profileLogicalProjection'
import { withoutBoardDeviceState, withoutCardDeviceState } from './cardDeviceState'

const WORKSPACE_ID = 'f5cf47bc-1572-4fe7-a850-b5112845438b'

function fixtureWithWorkspace() {
  const fixture = createCompleteProfileFixture()
  const board = fixture.snapshot.boards['idea-main']!
  for (const card of board.cards) card.meta = { ...card.meta, cliWorkspaceId: WORKSPACE_ID, futureChoice: 'keep' }
  for (const event of board.intentLog ?? []) {
    if (event.type === 'card.created' || event.type === 'group.created' || event.type === 'card.deleted') {
      event.data.card.meta = { ...event.data.card.meta, cliWorkspaceId: WORKSPACE_ID, futureChoice: 'keep' }
    }
  }
  return { ...fixture, board }
}

describe('device-local Card state boundaries', () => {
  it('keeps local saves and logical reloads attached to their workspace', () => {
    const fixture = fixtureWithWorkspace()
    const saved = makeSavedBoard(fixture.board)
    const document = projectProfileSnapshot(fixture.snapshot, fixture.projectAsset)
    const reloaded = hydrateProfileLogicalDocument(document, fixture.hydrateAsset)

    expect(saved.cards[0]?.meta?.cliWorkspaceId).toBe(WORKSPACE_ID)
    expect(reloaded.boards['idea-main']?.cards[0]?.meta?.cliWorkspaceId).toBe(WORKSPACE_ID)
  })

  it('removes only the owned device key, including invalid values, without mutating cards', () => {
    const card = { meta: { cliWorkspaceId: { invalid: true }, futureChoice: 'keep' } }
    expect(withoutCardDeviceState(card)).toEqual({ meta: { futureChoice: 'keep' } })
    expect(card.meta).toHaveProperty('cliWorkspaceId')
    expect(withoutCardDeviceState({ meta: { cliWorkspaceId: WORKSPACE_ID } })).toEqual({})
    expect(withoutCardDeviceState({ meta: { futureChoice: 'keep' } })).toEqual({ meta: { futureChoice: 'keep' } })
  })

  it('removes current and historical references from Board copies and JSON exports', () => {
    const fixture = fixtureWithWorkspace()
    const idea = fixture.snapshot.ideas.find((candidate) => candidate.id === 'idea-main')!
    const before = JSON.stringify(fixture.board)

    expect(JSON.stringify(withoutBoardDeviceState(fixture.board))).not.toContain('cliWorkspaceId')
    expect(JSON.stringify(sanitizeDuplicateExecutionState(fixture.board))).not.toContain('cliWorkspaceId')
    expect(serializeIdeaExport(idea, fixture.board)).not.toContain('cliWorkspaceId')
    expect(serializeIdeaExport(idea, fixture.board)).toContain('futureChoice')
    expect(JSON.stringify(fixture.board)).toBe(before)
  })

  it('removes references when extracting or reading a transferable Idea closure', () => {
    const fixture = fixtureWithWorkspace()
    const document = projectProfileSnapshot(fixture.snapshot, fixture.projectAsset)
    const closure = extractProfileIdeaClosure(document, 'idea-main')
    expect(JSON.stringify(closure)).not.toContain('cliWorkspaceId')
    const foreignClosure = {
      ...closure,
      records: closure.records.map((record) => document.records.find((source) => source.recordId === record.recordId)!),
    }
    expect(JSON.stringify(foreignClosure)).toContain('cliWorkspaceId')
    expect(JSON.stringify(readProfileIdeaClosure(foreignClosure))).not.toContain('cliWorkspaceId')
    expect(JSON.stringify(document)).toContain('cliWorkspaceId')
  })

  it('removes references from remapped Cards while preserving the local source Idea', () => {
    const fixture = fixtureWithWorkspace()
    const document = projectProfileSnapshot(fixture.snapshot, fixture.projectAsset)
    const sourceIdea = fixture.snapshot.ideas.find((idea) => idea.id === 'idea-main')!
    const result = remapProfileIdea({
      sourceDocument: document,
      sourceIdeaId: sourceIdea.id,
      destinationDocument: document,
      targetIdea: { ...sourceIdea, id: 'idea-workspace-copy' },
      hydrateSourceAsset: fixture.hydrateAsset,
      allocateIdentity: ({ kind, sourceId }) => `copy:${kind}:${sourceId}`,
    })
    const copiedRecords = result.document.records.filter((record) => record.ownerId === 'board:idea-workspace-copy')
    const sourceRecords = result.document.records.filter((record) => record.ownerId === 'board:idea-main')
    expect(copiedRecords.some((record) => record.kind === 'card')).toBe(true)
    expect(JSON.stringify(copiedRecords)).not.toContain('cliWorkspaceId')
    expect(JSON.stringify(sourceRecords)).toContain(WORKSPACE_ID)
  })
})
