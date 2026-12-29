// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import { useGraph } from '../graph/store'
import { words } from '../shared/words'
import { SaveStatusPopover } from './SaveStatusPopover'

const { exportFullBackup, persistenceKind } = useGraph.getState()

afterEach(() => {
  cleanup()
  useGraph.setState({ exportFullBackup, persistenceKind })
})

it('says that Eido was busy when it refuses a backup, until the window closes', async () => {
  useGraph.setState({ persistenceKind: 'packaged-profile', exportFullBackup: async () => 'busy' })
  const popover = (open: boolean) => <SaveStatusPopover open={open} triggerRef={createRef()} onClose={() => {}} />
  const view = render(popover(true))
  await userEvent.click(screen.getByRole('button', { name: words.backupAllShort }))
  expect(await screen.findByRole('alert')).toHaveTextContent(words.otherActionRuns)

  view.rerender(popover(false))
  view.rerender(popover(true))
  expect(screen.queryByText(words.otherActionRuns)).toBeNull()
})
