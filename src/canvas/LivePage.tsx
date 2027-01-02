import { useEffect, useRef, useState } from 'react'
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

export function LivePage({ address, content, name, hidden, onStop }: { address?: string | null; content: string; name: string; hidden: boolean; onStop: () => void }) {
  const view = useRef<HTMLWebViewElement>(null)
  useEffect(() => {
    const page = view.current
    const ends = ['render-process-gone', 'close']
    for (const end of ends) page?.addEventListener(end, onStop)
    return () => { for (const end of ends) page?.removeEventListener(end, onStop) }
  }, [address, onStop])
  const shared = { className: 'cli-preview__frame', title: name, hidden }
  return address
    ? <webview {...shared} ref={view} key={address} partition="report-page" src={address} />
    : <iframe {...shared} sandbox="allow-scripts allow-forms allow-popups" referrerPolicy="no-referrer" srcDoc={content} />
}
