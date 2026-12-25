import type { Connection, IntentLogEventDraft } from '../types'
import { readDraftArray } from '../commitFunnel'
import { contextOrder } from '../contextQuery'
import { cloneForLog } from './cardHelpers'

export function planConnectionContextOrders(
  existingConnections: readonly Connection[],
  additions: readonly Connection[],
): {
  normalizedSlots: Map<string, number>
  additions: Connection[]
} {
  const normalizedSlots = new Map<string, number>()
  if (additions.length === 0) return { normalizedSlots, additions: [] }

  const addedIndicesByTarget = new Map<string, number[]>()
  additions.forEach((conn, index) => {
    const group = addedIndicesByTarget.get(conn.to.cardId) ?? []
    group.push(index)
    addedIndicesByTarget.set(conn.to.cardId, group)
  })

  const existingByTarget = new Map<string, Connection[]>()
  for (const conn of existingConnections) {
    if (!addedIndicesByTarget.has(conn.to.cardId)) continue
    const group = existingByTarget.get(conn.to.cardId) ?? []
    group.push(conn)
    existingByTarget.set(conn.to.cardId, group)
  }

  const nextAdditions = [...additions]
  for (const [targetId, addedIndices] of addedIndicesByTarget) {
    const existingIncoming = existingByTarget.get(targetId)
    if (!existingIncoming || existingIncoming.length === 0) continue

    const hasExplicitOrder = existingIncoming.some((conn) => typeof conn.meta?.contextOrder === 'number')
    if (!hasExplicitOrder) continue

    const sorted = existingIncoming
      .map((conn, index) => ({ conn, index, slot: contextOrder(conn, index) }))
      .sort((a, b) => a.slot - b.slot)

    const allSafeAscending = sorted.every(({ slot }, index) =>
      Number.isSafeInteger(slot) && (index === 0 || slot > sorted[index - 1]!.slot),
    )
    const highestSlot = allSafeAscending
      ? Math.max(sorted[sorted.length - 1]!.slot, existingIncoming.length - 1)
      : NaN
    const canAppendCleanly = allSafeAscending
      && highestSlot <= Number.MAX_SAFE_INTEGER - addedIndices.length

    let nextSlot: number
    if (canAppendCleanly) {
      nextSlot = highestSlot + 1
    } else {
      sorted.forEach(({ conn }, index) => {
        if (conn.meta?.contextOrder !== index) normalizedSlots.set(conn.id, index)
      })
      nextSlot = sorted.length
    }

    for (const additionIndex of addedIndices) {
      const connection = nextAdditions[additionIndex]!
      nextAdditions[additionIndex] = {
        ...connection,
        meta: { ...connection.meta, contextOrder: nextSlot++ },
      }
    }
  }

  return { normalizedSlots, additions: nextAdditions }
}

export function contextOrderNormalizationEvents(
  beforeConnections: readonly Connection[],
  normalizedSlots: ReadonlyMap<string, number>,
): Extract<IntentLogEventDraft, { type: 'connection.changed' }>[] {
  if (normalizedSlots.size === 0) return []
  const events: Extract<IntentLogEventDraft, { type: 'connection.changed' }>[] = []
  for (const before of beforeConnections) {
    const slot = normalizedSlots.get(before.id)
    if (slot === undefined || before.meta?.contextOrder === slot) continue
    const after: Connection = { ...before, meta: { ...before.meta, contextOrder: slot } }
    events.push({
      type: 'connection.changed',
      connectionId: after.id,
      data: { before: cloneForLog(before), after: cloneForLog(after) },
    })
  }
  return events
}

export function applyContextOrderNormalization(
  draft: { connections: Connection[] },
  normalizedSlots: ReadonlyMap<string, number>,
  additions: readonly Connection[] = [],
): void {
  if (normalizedSlots.size === 0) {
    if (additions.length > 0) draft.connections.push(...additions)
    return
  }
  const normalized = readDraftArray(draft.connections).map((conn) => {
    const slot = normalizedSlots.get(conn.id)
    if (slot === undefined || conn.meta?.contextOrder === slot) return conn
    return { ...conn, meta: { ...conn.meta, contextOrder: slot } }
  })
  draft.connections = additions.length > 0 ? [...normalized, ...additions] : normalized
}

export function reorderedContextSlots(connections: Connection[], connectionIds: string[]) {
  const byId = new Map(connections.map((conn) => [conn.id, conn]))
  const targets = new Map<string, { ids: string[]; incoming: Connection[] }>()
  for (const id of new Set(connectionIds)) {
    const conn = byId.get(id)
    if (!conn) continue
    const target = conn.to.cardId
    const group = targets.get(target) ?? { ids: [], incoming: [] }
    group.ids.push(id)
    targets.set(target, group)
  }
  for (const conn of connections) targets.get(conn.to.cardId)?.incoming.push(conn)

  const order = new Map<string, number>()
  for (const { ids, incoming } of targets.values()) {
    const subset = new Set(ids)
    const sorted = incoming
      .map((conn, index) => ({ id: conn.id, index, slot: contextOrder(conn, index) }))
      .sort((a, b) => a.slot - b.slot || a.index - b.index)
    let next = 0
    const desired = sorted.map(({ id }) => subset.has(id) ? ids[next++] : id)
    if (desired.every((id, index) => id === sorted[index].id)) continue

    const reusable = sorted.every(({ slot }, index) =>
      Number.isSafeInteger(slot) && (index === 0 || slot > sorted[index - 1].slot),
    )
    desired.forEach((id, index) => order.set(id, reusable ? sorted[index].slot : index))
  }
  return order
}
