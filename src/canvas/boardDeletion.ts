export type BoardDeletionOptions = Readonly<{
  cardIds: readonly string[]
  connectionIds: readonly string[]
  includesGroup: boolean
  confirmGroupDelete: () => Promise<boolean>
  onConfirmed?: () => void
  deleteCard: (cardId: string) => void
  deleteConnections: (connectionIds: string[]) => void
}>

export async function executeBoardDeletion({
  cardIds,
  connectionIds,
  includesGroup,
  confirmGroupDelete,
  onConfirmed,
  deleteCard,
  deleteConnections,
}: BoardDeletionOptions): Promise<boolean> {
  const capturedCardIds = [...cardIds]
  const capturedConnectionIds = [...connectionIds]
  if (includesGroup && !(await confirmGroupDelete())) return false

  onConfirmed?.()
  for (const cardId of capturedCardIds) deleteCard(cardId)
  if (capturedConnectionIds.length) deleteConnections(capturedConnectionIds)
  return true
}
