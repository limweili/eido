import { expect, it } from 'vitest'
import { attachAgentClaimedTransitionEvidence } from './sqliteProfileAgentCommandAudit'

type Arguments = Parameters<typeof attachAgentClaimedTransitionEvidence>

const template = (recordId: string, ordinal: number) => ({
  recordId,
  kind: 'mod-template',
  ownerId: 'profile',
  parentId: 'profile',
  ordinal,
  recordVersion: 1,
  payload: { title: `Synthetic ${recordId}` },
})

const deleteTemplates = (ids: readonly string[], places: Record<string, number>) => attachAgentClaimedTransitionEvidence(
  {
    version: 1,
    schemaVersion: 1,
    expectedRevision: 1,
    idempotencyKey: 'delete-templates',
    dryRun: false,
    commands: ids.map((templateId) => ({
      version: 1, id: `delete-${templateId}`, name: 'mod-template.delete', payload: { templateId, expectedTemplateVersion: 1 },
    })),
  } as Arguments[0],
  {
    commandResults: ids.map((templateId) => ({
      commandId: `delete-${templateId}`, name: 'mod-template.delete', templateId, deletedTemplateVersion: 1,
    })),
    intentEventDrafts: [],
    profileAgentEventDrafts: ids.map((templateId) => ({
      version: 1, type: 'mod-template.deleted', templateId, deletedTemplateVersion: 1,
    })),
    recordChanges: ['a', 'b', 'c', 'd'].flatMap((id, ordinal) => {
      const before = template(id, ordinal)
      if (ids.includes(id)) return [{ operation: 'delete', before }]
      return places[id] === undefined ? [] : [{ operation: 'replace', before, after: template(id, places[id]) }]
    }),
  } as unknown as Arguments[1],
  {
    installedSurfaceVersion: 5,
    profileId: 'profile',
    actorId: 'local-agent',
    transport: 'cli',
    clientTxnId: 'txn',
    commitId: 'agent:txn',
    committedAt: '2026-07-19T00:00:00.000Z',
  } as Arguments[2],
  (record) => `${record.recordId}@${record.ordinal}`,
)

it.each([
  ['accepts templates that moved up by the number of deletes before them', { b: 0, d: 1 }, true],
  ['refuses a template that did not move far enough', { b: 0, d: 2 }, false],
  ['refuses a template that moved too far', { b: 0, d: 0 }, false],
  ['refuses a template that moved down', { b: 3, d: 1 }, false],
])('%s', (_name, places, accepted) => {
  expect(deleteTemplates(['a', 'c'], places) !== undefined).toBe(accepted)
})

it('keeps the saved evidence of a delete in the form that saved Profiles have', () => {
  const evidence = deleteTemplates(['a'], { b: 0, c: 1, d: 2 })!.profileAgentEventDrafts
    .map((draft) => (draft as { claimedTransitionEvidence?: unknown }).claimedTransitionEvidence)

  expect(evidence).toMatchInlineSnapshot(`
    [
      {
        "count": 4,
        "sha256": "b3962fab2f28b9aeda94057d71d2c612d75313fc0b089cf1b4f72975099de447",
        "version": 1,
      },
    ]
  `)
})
