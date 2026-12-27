import { EventEmitter } from 'node:events'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { NOTES_020, useProfile020 } from './fixtures/profile020'
import { createInstalledProfileHost, type InstalledProfileHost } from './installedProfileHost'
import {
  PROFILE_BRIDGE_VERSION,
  type ProfileBridgeOperation,
  type ProfileBridgeOperationPayloads,
  type ProfileBridgeOperationResults,
  type ProfileBridgeRequest,
} from './profileBridgeContract'
import { createProfileUtilityHost } from './profileUtilityHost'
import { createProfileUtilityRequest, type ProfileUtilityInitializePayload } from './profileUtilityProtocol'
import { acquireSqliteProfileOwner } from './sqliteProfileOwnerCoordinator'

const { filesFrom020 } = useProfile020()
const launched: InstalledProfileHost[] = []
const utilities: ReturnType<typeof createProfileUtilityHost>[] = []

afterEach(async () => {
  for (const host of launched.splice(0)) await host.terminate()
  for (const utility of utilities.splice(0)) {
    await utility.handle(createProfileUtilityRequest('close', 'close', {})).catch(() => undefined)
  }
})

describe('opening the installed Profile', () => {
  it('reads the attachments once, when the window asks for the Boards', async () => {
    const { host, reads, ask } = await launch(filesFrom020())
    expect(host.startup).toMatchObject({ state: 'ready' })
    expect(reads).toEqual([])

    const first = await ask('hydrate', {})
    expect(notes(first.snapshot)).toEqual(NOTES_020)
    expect(host.startup).toMatchObject({
      profileId: first.snapshot.profileId,
      revision: first.snapshot.revision,
    })
    expect(reads).toEqual(['snapshot'])
    await ask('ack-hydration', first.acknowledgement)

    const reloaded = await ask('hydrate', {})
    expect(reloaded.acknowledgement.epoch).not.toBe(first.acknowledgement.epoch)
    await expect(ask('flush', {})).rejects.toThrow('conflict')
    await ask('ack-hydration', reloaded.acknowledgement)
    await expect(ask('flush', {})).resolves.toMatchObject({ revision: first.snapshot.revision })
  })

  it('still reads the attachments before a headless Agent opens the Profile', async () => {
    const reads: string[] = []
    const utility = countingUtility(reads)
    await expect(utility.initialize({
      route: 'exclusive-headless-owner',
      databasePath: path.join(filesFrom020(), 'profile.sqlite'),
      transport: 'cli',
      actor: { client: 'eido-test', sessionId: 'headless' },
    })).resolves.toMatchObject({ state: 'ready' })
    expect(reads).toEqual(['status'])
  })

  it('repairs from an earlier copy when damage shows up after the window opened', async () => {
    const root = filesFrom020()
    const { ask } = await launch(root)
    damageProfileRecord(root)

    await expect(ask('hydrate', {})).rejects.toThrow('corrupt-or-recovery-required')
    await expect(ask('commit-gui-projection', {
      projection: {
        projectionVersion: 2,
        activeIdeaId: 'idea-main',
        ideas: [],
        boardReplacements: {},
        userModTemplates: [],
        newModOrigins: {},
      },
    })).rejects.toThrow('corrupt-or-recovery-required')
    const copies = (await ask('inspect-recovery', {})).candidates.filter(({ verified }) => verified)
    expect(copies.length).toBeGreaterThan(0)
    await ask('restore-recovery', { candidateId: copies[0]!.id })
    const restored = await ask('hydrate', {})
    expect(notes(restored.snapshot)).toEqual(NOTES_020)
    await ask('ack-hydration', restored.acknowledgement)
    await expect(ask('flush', {})).resolves.toMatchObject({ revision: restored.snapshot.revision })
  })

  it('refuses every request when the Profile service stops before the window asks', async () => {
    const lost = vi.fn()
    const { transport, ask } = await launch(filesFrom020(), lost)
    transport.emit('exit', 1)
    expect(lost).toHaveBeenCalledOnce()
    await expect(ask('hydrate', {})).rejects.toThrow('internal')
    await expect(ask('flush', {})).rejects.toThrow('internal')
  })
})

function countingUtility(reads: string[]) {
  const utility = createProfileUtilityHost({
    acquireProfileOwner: (options) => {
      const acquired = acquireSqliteProfileOwner(options)
      if (!acquired.ok) return acquired
      const { snapshot, status } = acquired.value
      return {
        ok: true,
        value: {
          ...acquired.value,
          snapshot() { reads.push('snapshot'); return snapshot() },
          status() { reads.push('status'); return status() },
        },
      }
    },
  })
  utilities.push(utility)
  return utility
}

async function launch(root: string, onTerminalLoss?: () => void) {
  const reads: string[] = []
  const utility = countingUtility(reads)
  const transport = Object.assign(new EventEmitter(), {
    postMessage(message: { kind: string; payload: ProfileUtilityInitializePayload }) {
      if (message.kind === 'close-acknowledgement') return
      void (message.kind === 'initialize' ? utility.initialize(message.payload) : utility.handle(message))
        .then((answer) => transport.emit('message', answer))
    },
    kill() {
      queueMicrotask(() => transport.emit('exit', 0))
      return true
    },
  })
  let sequence = 0
  const next = (name: string) => `${name}-${++sequence}`
  const host = await createInstalledProfileHost({
    transport: transport as never,
    initialize: {
      route: 'active-owner',
      databasePath: path.join(root, 'profile.sqlite'),
      portableTempRoot: path.join(root, 'portable-operations'),
    },
    trustedActorId: 'eido-desktop-gui',
    createRequestId: () => 'launch',
    createIdentity: () => ({
      clientTxnId: next('client'),
      idempotencyKey: next('key'),
      committedAt: new Date().toISOString(),
    }),
    createHydrationEpoch: () => next('epoch'),
    ...(onTerminalLoss ? { onTerminalLoss } : {}),
  })
  launched.push(host)
  async function ask<Operation extends ProfileBridgeOperation>(
    operation: Operation,
    payload: ProfileBridgeOperationPayloads[Operation],
  ): Promise<ProfileBridgeOperationResults[Operation]> {
    const response = await host.route({
      version: PROFILE_BRIDGE_VERSION,
      requestId: next('request'),
      operation,
      payload,
    } as ProfileBridgeRequest)
    if (!response.ok) throw new Error(response.error.code)
    return response.value as ProfileBridgeOperationResults[Operation]
  }
  return { host, reads, transport, ask }
}

function damageProfileRecord(root: string): void {
  const database = new DatabaseSync(path.join(root, 'profile.sqlite'))
  database.exec("UPDATE profile_records SET payload_json = '{' WHERE kind = 'profile'")
  database.close()
}

function notes(snapshot: ProfileSnapshot): (string | undefined)[] {
  return snapshot.boards['idea-main']!.cards
    .flatMap(({ blocks }) => blocks.map(({ text }) => text))
    .filter((text) => text?.startsWith('old session'))
}
