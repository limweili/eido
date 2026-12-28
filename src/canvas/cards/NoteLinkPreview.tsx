import { ExternalLink, Globe2, RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useGraph } from '../../graph/store'
import {
  durableLinkPreview,
  type LoadedLinkPreview,
} from '../../shared/linkPreview'
import { cachedLinkPreview, loadLinkPreview } from '../../shared/loadLinkPreview'
import { words } from '../../shared/words'
import { IconButton, StateWord } from '../../ui/primitives'

export function NoteLinkPreview({
  cardId,
  preview,
}: Readonly<{
  cardId: string
  preview: LoadedLinkPreview
}>) {
  const setLinkPreview = useGraph((state) => state.setLinkPreview)
  const removeNotePreview = useGraph((state) => state.removeNotePreview)
  const mounted = useRef(false)
  const announcedStatus = useRef<typeof preview.status | undefined>(
    preview.status === 'loading' ? undefined : preview.status,
  )
  const [loadedPreview, setLoadedPreview] = useState<LoadedLinkPreview>(
    () => usableCachedPreview(preview) ?? preview,
  )
  const [retrying, setRetrying] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const hostname = displayHostname(preview.url)
  const visiblePreview = loadedPreview.url === preview.url ? loadedPreview : preview
  const title = visiblePreview.title?.trim() || hostname
  const label = preview.status === 'fallback'
    ? `${words.openLinkPreview} ${title}, ${preview.url}`
    : `${words.openLinkPreview} ${title}`
  const description = visiblePreview.description
    || (preview.status === 'fallback' ? displayUrl(preview.url) : undefined)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (announcedStatus.current === preview.status) return
    announcedStatus.current = preview.status
    setAnnouncement(
      preview.status === 'loading'
        ? words.linkPreviewLoading
        : preview.status === 'ready'
          ? `${words.linkPreviewReady} ${title}`
          : words.linkPreviewUnavailable,
    )
  }, [preview.status, title])

  useEffect(() => {
    if (preview.status !== 'loading') return
    if (preview.status === 'loading' && loadedPreview.status !== 'loading') {
      setLinkPreview(cardId, durableLinkPreview(loadedPreview))
      return
    }
    const leaving = new AbortController()
    void loadLinkPreview(preview.url, leaving.signal).then((resolved) => {
      if (leaving.signal.aborted) return
      setLoadedPreview(resolved)
      setLinkPreview(cardId, durableLinkPreview(resolved))
    })
    return () => leaving.abort()
  }, [cardId, loadedPreview.status, preview.status, preview.url, setLinkPreview])

  useEffect(() => {
    if (preview.status !== 'ready' || hasPreviewMedia(visiblePreview)) return
    if (cachedLinkPreview(preview.url)) return
    const leaving = new AbortController()
    void loadLinkPreview(preview.url, leaving.signal).then((resolved) => {
      if (!leaving.signal.aborted && resolved.status === 'ready') setLoadedPreview(resolved)
    })
    return () => leaving.abort()
  }, [preview.status, preview.url, visiblePreview])

  const retryPreview = () => {
    if (retrying || preview.status === 'loading') return
    const loading = { url: preview.url, status: 'loading' } as const
    setRetrying(true)
    if (preview.status !== 'ready') setLoadedPreview(loading)
    if (preview.status !== 'ready') setLinkPreview(cardId, loading)
    void loadLinkPreview(preview.url).then((resolved) => {
      if (!mounted.current) return
      const preserveDurableMetadata = preview.status === 'ready' && resolved.status === 'fallback'
      setLoadedPreview(preserveDurableMetadata ? preview : resolved)
      setRetrying(false)
      if (!preserveDurableMetadata) setLinkPreview(cardId, durableLinkPreview(resolved))
    })
  }

  return (
    <div className="link-preview-frame has-actions">
      <span className="link-preview-announcement" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
      <a
        className="link-preview-card"
        href={preview.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={label}
        aria-describedby={description
          ? `${cardId}-link-preview-description`
          : undefined}
        draggable={false}
        onDragStart={(event) => event.preventDefault()}
      >
        {visiblePreview.imageDataUrl ? (
          <img
            className="link-preview-image"
            src={visiblePreview.imageDataUrl}
            alt=""
            draggable={false}
          />
        ) : null}
        <span className="link-preview-copy">
          {preview.status === 'loading' ? (
            <StateWord className="link-preview-loading" tone="running">
              {words.linkPreviewLoading}
            </StateWord>
          ) : (
            <>
              <span className="link-preview-headline">
                <span className="link-preview-site-mark link-preview-compact-mark" aria-hidden="true">
                  {visiblePreview.faviconDataUrl ? (
                    <img src={visiblePreview.faviconDataUrl} alt="" draggable={false} />
                  ) : (
                    <Globe2 />
                  )}
                </span>
                <strong className="link-preview-title t-title">{title}</strong>
              </span>
              {description ? (
                <span
                  id={`${cardId}-link-preview-description`}
                  className="link-preview-description e-prose t-prose-s"
                >
                  {description}
                </span>
              ) : null}
            </>
          )}
          <span className="link-preview-site t-ui">
            <span className="link-preview-site-mark" aria-hidden="true">
              {visiblePreview.faviconDataUrl ? (
                <img src={visiblePreview.faviconDataUrl} alt="" draggable={false} />
              ) : (
                <Globe2 />
              )}
            </span>
            <span className="link-preview-site-name">
              {visiblePreview.siteName?.trim() || hostname}
            </span>
            <span className="link-preview-open-icon" aria-hidden="true">
              <ExternalLink />
            </span>
          </span>
        </span>
      </a>
      <span className="link-preview-actions">
        <IconButton
          className="link-preview-retry nodrag nopan"
          variant="ghost"
          size="compact"
          label={retrying || preview.status === 'loading'
            ? words.refreshingLinkPreview
            : preview.status === 'ready'
              ? words.refreshLinkPreview
              : words.retryLinkPreview}
          icon={<RefreshCw />}
          onClick={retryPreview}
          aria-disabled={retrying || preview.status === 'loading'}
          aria-busy={retrying || preview.status === 'loading'}
        />
        <IconButton
          className="link-preview-remove nodrag nopan"
          variant="ghost"
          size="compact"
          label={words.removeLinkPreview}
          icon={<X />}
          onClick={() => removeNotePreview(cardId, preview.url)}
        />
      </span>
    </div>
  )
}

function displayHostname(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./i, '')
  } catch {
    return value
  }
}

function displayUrl(value: string): string {
  try {
    const url = new URL(value)
    const host = url.hostname.replace(/^www\./i, '')
    const rest = `${url.pathname}${url.search}${url.hash}`.replace(/\/$/, '')
    return rest ? `${host}${rest}` : host
  } catch {
    return value
  }
}

function hasPreviewMedia(preview: LoadedLinkPreview): boolean {
  return Boolean(preview.imageDataUrl || preview.faviconDataUrl)
}

function usableCachedPreview(preview: LoadedLinkPreview): LoadedLinkPreview | undefined {
  const cached = cachedLinkPreview(preview.url)
  return preview.status === 'ready' && cached?.status === 'fallback' ? undefined : cached
}
