import { afterEach, expect, it, vi } from 'vitest'
import { resetGraphPersistenceForTests } from '../store'
import {
  endWaitingBoardDeletes,
  isBoardDeletingForCatalogOp,
  isBoardDeletionInFlight,
  markPackagedBoardDeleting,
} from './catalogQueue'
import { packagedDeletingWaiters, packagedInFlightDeleteIds } from './sharedState'

afterEach(resetGraphPersistenceForTests)

it('lets a write that waits for the delete of a Board go on when the deletes end', () => {
  const goOn = vi.fn()
  packagedInFlightDeleteIds.add('board')
  markPackagedBoardDeleting('board', 1)
  packagedDeletingWaiters.set('board', new Set([goOn]))

  endWaitingBoardDeletes()

  expect(goOn).toHaveBeenCalledOnce()
  expect(isBoardDeletionInFlight('board')).toBe(false)
  expect(isBoardDeletingForCatalogOp('board', 2)).toBe(false)
})
