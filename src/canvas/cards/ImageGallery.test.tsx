// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CardAsset } from '../../graph/types'
import { words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { ImageGallery } from './ImageGallery'

const images: CardAsset[] = ['first', 'second', 'third'].map((id) => ({
  id,
  name: `${id}.png`,
  kind: 'image',
  mimeType: 'image/png',
  size: 1,
  createdAt: '2026-07-01T00:00:00.000Z',
  dataUrl: `data:image/png;base64,${id}`,
}))

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

function openGallery(startId: string) {
  render(<OverlayProvider><ImageGallery images={images} startId={startId} onClose={vi.fn()} /></OverlayProvider>)
}

function expectShown(name: string, count: string) {
  expect(document.querySelector('figure img')).toHaveAttribute('alt', name)
  expect(screen.getByText(count)).toBeInTheDocument()
}

describe('moving through the image gallery', () => {
  it('wraps between the first and last image with the buttons', () => {
    openGallery('first')
    expectShown('first.png', '1 / 3')
    fireEvent.click(screen.getByRole('button', { name: words.previousImage }))
    expectShown('third.png', '3 / 3')
    fireEvent.click(screen.getByRole('button', { name: words.previousImage }))
    expectShown('second.png', '2 / 3')
    fireEvent.click(screen.getByRole('button', { name: words.nextImage }))
    fireEvent.click(screen.getByRole('button', { name: words.nextImage }))
    expectShown('first.png', '1 / 3')
  })

  it('wraps between the first and last image with the arrow keys', () => {
    openGallery('first')
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expectShown('third.png', '3 / 3')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expectShown('first.png', '1 / 3')
  })
})
