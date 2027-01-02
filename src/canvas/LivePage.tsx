import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CliWorkDocument } from './cliWorkDocuments'

export function useLivePage(file: CliWorkDocument): string | null | undefined {
  const bridge = window.eidoWorkspaces
  const { address, content, kind } = file
  const wanted = kind === 'html' && !!content.trim() && !address && !!bridge
  const [shown, setShown] = useState<{ content: string; address: string | null }>()
  useEffect(() => {
    if (!wanted) return
    let current = true
    const show = (address: string | null) => { if (current) setShown({ content, address }) }
    bridge!.showPage(content).then(show, () => show(null))
    return () => { current = false }
  }, [wanted, bridge, content])
  return address ?? (shown?.content === content ? shown.address : undefined)
}

let pressedElsewhere = false
const pressWatchers = new Set<() => void>()

function setPressedElsewhere(pressed: boolean) {
  if (pressedElsewhere === pressed) return
  pressedElsewhere = pressed
  for (const changed of pressWatchers) changed()
}

function watchPresses(changed: () => void) {
  pressWatchers.add(changed)
  return () => { pressWatchers.delete(changed) }
}

if (typeof window !== 'undefined') {
  const release = () => setPressedElsewhere(false)
  window.addEventListener('pointerdown', () => setPressedElsewhere(true), true)
  window.addEventListener('pointermove', event => { if (!event.buttons) release() }, true)
  for (const end of ['pointerup', 'pointercancel']) window.addEventListener(end, release, true)
  window.addEventListener('blur', release)
}

export function LivePage({ address, content, name, hidden, onStop }: { address?: string | null; content: string; name: string; hidden: boolean; onStop: () => void }) {
  const view = useRef<HTMLWebViewElement>(null)
  useEffect(() => {
    const page = view.current
    const ends = ['render-process-gone', 'close']
    for (const end of ends) page?.addEventListener(end, onStop)
    return () => { for (const end of ends) page?.removeEventListener(end, onStop) }
  }, [address, onStop])
  const shared = { className: 'cli-preview__frame', title: name, hidden, 'data-press-elsewhere': useSyncExternalStore(watchPresses, () => pressedElsewhere) || undefined }
  return address
    ? <webview {...shared} ref={view} key={address} partition="report-page" src={address} />
    : <iframe {...shared} sandbox="allow-scripts allow-forms allow-popups" referrerPolicy="no-referrer" srcDoc={content} />
}
