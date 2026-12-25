export type RoomContextReceipt = {
  version: 2
  seat?: string
  parts: { cardId: string; fingerprint: string }[]
  sourceIds: string[]
}

export function validRoomContextReceipt(value: RoomContextReceipt | undefined): value is RoomContextReceipt {
  return value?.version === 2 && (value.seat === undefined || typeof value.seat === 'string')
    && Array.isArray(value.sourceIds) && value.sourceIds.every(id => typeof id === 'string')
    && Array.isArray(value.parts) && value.parts.every(part => part && typeof part.cardId === 'string'
      && typeof part.fingerprint === 'string')
}

export function remapRoomContextReceipt(
  receipt: RoomContextReceipt,
  remap: (cardId: string) => string,
): RoomContextReceipt {
  if (!validRoomContextReceipt(receipt)) return receipt
  const seat = receipt.seat && remap(receipt.seat)
  const parts = receipt.parts.map(({ cardId, fingerprint }) => ({ cardId: remap(cardId), fingerprint }))
  const sourceIds = receipt.sourceIds.map(remap)
  if (seat === receipt.seat && sourceIds.every((id, i) => id === receipt.sourceIds[i])
    && parts.every((part, i) => part.cardId === receipt.parts[i].cardId)) return receipt
  return { version: 2, ...(seat ? { seat } : {}), parts, sourceIds }
}
