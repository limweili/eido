export type BoardDeletionOptions = Readonly<{
  cardIds: readonly string[]
  connectionIds: readonly string[]
  includesGroup: boolean
  confirmGroupDelete: () => Promise<boolean>
  onConfirmed?: () => void
  deleteCardsAndConnections: (cardIds: readonly string[], connectionIds: readonly string[]) => void
}>

export async function executeBoardDeletion({
  cardIds,
  connectionIds,
  includesGroup,
  confirmGroupDelete,
  onConfirmed,
  deleteCardsAndConnections,
}: BoardDeletionOptions): Promise<boolean> {
  const capturedCardIds = [...cardIds]
  const capturedConnectionIds = [...connectionIds]
  if (includesGroup && !(await confirmGroupDelete())) return false

  onConfirmed?.()
  deleteCardsAndConnections(capturedCardIds, capturedConnectionIds)
  return true
}
