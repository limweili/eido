// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { StrictMode, useLayoutEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Button } from '../primitives'
import { OverlayProvider, useDialogs, type DialogService } from './index'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

function DialogJourney() {
  const dialogs = useDialogs()
  const [outcome, setOutcome] = useState('')

  const run = async () => {
    const capturedTarget = 'card-a'
    const confirmation = dialogs.confirm({
      title: 'Delete this card?',
      message: 'This removes the card and its connections.',
      confirmLabel: 'Delete card',
      tone: 'danger',
    })
    const stop = dialogs.confirm({
      title: 'Stop here?',
      message: 'Later runs should avoid this path.',
      confirmLabel: 'Stop run',
    })

    const confirmed = await confirmation
    setOutcome(`${capturedTarget}|${confirmed}|${await stop}`)
  }

  return (
    <>
      <Button onClick={() => void run()}>Run dialogs</Button>
      <output aria-label="Dialog outcome">{outcome}</output>
    </>
  )
}

function CancellationJourney() {
  const dialogs = useDialogs()
  const [outcome, setOutcome] = useState('')

  const run = async () => {
    const confirmation = dialogs.confirm({
      title: 'Leave this run?',
      message: 'The current draft stays on the card.',
      confirmLabel: 'Leave run',
    })
    const discard = dialogs.confirm({
      title: 'Discard the draft?',
      message: 'The draft leaves the card.',
      confirmLabel: 'Discard draft',
    })
    setOutcome(`${await confirmation}|${await discard}`)
  }

  return (
    <>
      <Button onClick={() => void run()}>Run cancellation</Button>
      <output aria-label="Cancellation outcome">{outcome}</output>
    </>
  )
}

function DialogServiceProbe({ capture }: { capture: (service: DialogService) => void }) {
  const service = useDialogs()
  useLayoutEffect(() => capture(service), [capture, service])
  return null
}

describe('async dialog service rendered outcomes', () => {
  it('serializes requests FIFO', async () => {
    const appRoot = document.createElement('div')
    appRoot.id = 'root'
    document.body.append(appRoot)
    render(
      <StrictMode>
        <OverlayProvider>
          <DialogJourney />
        </OverlayProvider>
      </StrictMode>,
      { container: appRoot },
    )

    const invoker = screen.getByRole('button', { name: 'Run dialogs' })
    invoker.focus()
    fireEvent.click(invoker)

    expect(await screen.findByRole('dialog', { name: 'Delete this card?' }))
      .toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Stop here?' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Delete card' }))

    expect(await screen.findByRole('dialog', { name: 'Stop here?' }))
      .toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Delete this card?' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Stop run' }))

    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Dialog outcome' }).textContent)
        .toBe('card-a|true|true')
    })
    await waitFor(() => expect(invoker).toHaveFocus())
  })

  it('settles Escape and Cancel without accepting either queued request', async () => {
    const appRoot = document.createElement('div')
    appRoot.id = 'root'
    document.body.append(appRoot)
    render(
      <StrictMode>
        <OverlayProvider>
          <CancellationJourney />
        </OverlayProvider>
      </StrictMode>,
      { container: appRoot },
    )

    fireEvent.click(screen.getByRole('button', { name: 'Run cancellation' }))
    expect(await screen.findByRole('dialog', { name: 'Leave this run?' }))
      .toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(await screen.findByRole('dialog', { name: 'Discard the draft?' }))
      .toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Cancellation outcome' }).textContent)
        .toBe('false|false')
    })
  })

  it('settles and advances the FIFO only after the active modal finishes exiting', async () => {
    const appRoot = document.createElement('div')
    appRoot.id = 'root'
    document.body.append(appRoot)
    let service: DialogService | null = null
    const capture = (next: DialogService) => { service = next }
    render(
      <StrictMode>
        <OverlayProvider>
          <DialogServiceProbe capture={capture} />
        </OverlayProvider>
      </StrictMode>,
      { container: appRoot },
    )

    let confirmation!: Promise<boolean>
    let queued!: Promise<boolean>
    let confirmationSettled = false
    act(() => {
      confirmation = service!.confirm({
        title: 'Exit before settle',
        message: 'The next request waits for this exit beat.',
        confirmLabel: 'Continue',
      })
      queued = service!.confirm({
        title: 'Queued until retirement',
        message: 'This must not stack over an exiting confirm.',
        confirmLabel: 'Continue queued',
      })
      void confirmation.then(() => { confirmationSettled = true })
    })

    const confirmDialog = await screen.findByRole('dialog', { name: 'Exit before settle' })
    const confirmBackdrop = confirmDialog.parentElement!
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await act(async () => Promise.resolve())

    expect(confirmBackdrop).toHaveAttribute('data-state', 'exiting')
    expect(confirmBackdrop).toHaveAttribute('inert')
    expect(confirmationSettled).toBe(false)
    expect(screen.queryByRole('dialog', { name: 'Queued until retirement' })).toBeNull()

    fireEvent.transitionEnd(confirmBackdrop, { propertyName: 'opacity' })
    await expect(confirmation).resolves.toBe(true)
    const queuedDialog = await screen.findByRole('dialog', {
      name: 'Queued until retirement',
    })
    const queuedBackdrop = queuedDialog.parentElement!
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.transitionEnd(queuedBackdrop, { propertyName: 'opacity' })
    await expect(queued).resolves.toBe(false)
  })

  it('settles the active and queued requests when the provider unmounts', async () => {
    const appRoot = document.createElement('div')
    appRoot.id = 'root'
    document.body.append(appRoot)
    let service: DialogService | null = null
    const capture = (next: DialogService) => { service = next }
    const view = render(
      <StrictMode>
        <OverlayProvider>
          <DialogServiceProbe capture={capture} />
        </OverlayProvider>
      </StrictMode>,
      { container: appRoot },
    )

    let confirmation!: Promise<boolean>
    let queued!: Promise<boolean>
    act(() => {
      confirmation = service!.confirm({
        title: 'Active confirm',
        message: 'This request is active.',
        confirmLabel: 'Continue',
      })
      queued = service!.confirm({
        title: 'Queued confirm',
        message: 'This request is queued.',
        confirmLabel: 'Continue queued',
      })
    })
    expect(await screen.findByRole('dialog', { name: 'Active confirm' }))
      .toBeInTheDocument()

    view.unmount()

    await expect(confirmation).resolves.toBe(false)
    await expect(queued).resolves.toBe(false)
    await waitFor(() => expect(document.getElementById('eido-overlay-root')).toBeNull())
    expect(appRoot).not.toHaveAttribute('inert')
  })
})
