import { ArrowDown, CornerUpLeft, X } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { RoomMessage } from '../../brain/askMode'
import { canReply, replySelection, sentExcerpt, shownExcerpt, type RoomReply } from '../../brain/roomReplies'
import { Button, IconButton } from '../../ui/primitives'
import { focusQuietly } from '../../ui/primitives/focus'
import { splitMentions } from './mentionTags'
import { useAskScroll } from './useAskScroll'
import './askReplies.css'

export function MentionText({ text, tags }: { text: string; tags: string }) {
  if (!tags) return text
  const { parts, colors } = splitMentions(text, tags)
  return parts.map((part, i) => i % 2
    ? <span key={i} className="ask-mention" style={{ '--e-ai': colors[(i - 1) / 2] } as CSSProperties}>{part}</span> : part)
}

export function ReplyLine({ parent, link, author, show = text => text, dismiss }: {
  parent: RoomMessage; link: RoomReply; author: string; show?: (text: string) => string; dismiss?: () => void
}) {
  const excerpt = show(shownExcerpt(parent, link))
  const sent = show(sentExcerpt(parent, link))
  const content = <><CornerUpLeft size={13} aria-hidden /><span title={dismiss && sent}>{author} · {excerpt}</span></>
  if (dismiss) return <div className="ask-reply-line is-draft" role="group" aria-label="Replying to" aria-description={sent}>
    {content}
    <IconButton variant="ghost" size="inline" icon={<X />} label="Cancel reply" tooltip="Cancel reply" onClick={dismiss} />
  </div>
  return <button type="button" className="ask-reply-line" title={sent} onClick={event => {
    const list = event.currentTarget.closest('.ask-thread')
    const source = Array.from(list?.querySelectorAll<HTMLElement>('[data-message]') ?? [])
      .find(el => el.dataset.message === parent.id)
    const stage = list?.parentElement
    if (!source || !stage) return
    const scale = stage.getBoundingClientRect().height / stage.offsetHeight || 1
    stage.scrollTop += (source.getBoundingClientRect().top - stage.getBoundingClientRect().top) / scale - 12
    focusQuietly(source, true)
  }}>{content}</button>
}

export function MessageList({ className, style, messages, children, onReply, stored = text => text }: {
  style?: CSSProperties
  className: string; messages: readonly RoomMessage[]; children: ReactNode
  onReply?: (message: RoomMessage, link: RoomReply) => void
  stored?: (text: string) => string
}) {
  const list = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const [quote, setQuote] = useState<{ source: RoomMessage; link: RoomReply; x: number; y: number }>()
  const select = () => {
    const root = list.current
    const selection = window.getSelection()
    if (!onReply || !root || !selection?.rangeCount || selection.isCollapsed) return
    setQuote(undefined)
    const range = selection.getRangeAt(0)
    const node = range.commonAncestorContainer
    const body = (node instanceof Element ? node : node.parentElement)?.closest('.ask-answer-prose,.ask-answer-prompt__text,.ask-user-bubble')
    const id = body?.closest<HTMLElement>('[data-message]')?.dataset.message
    const source = messages.find(m => m.id === id)
    if (!body || !root.contains(body) || !source || !canReply(source)) return
    const link = replySelection(source, stored(selection.toString()))
    if (!link || !range.getBoundingClientRect) return
    const rect = range.getBoundingClientRect()
    const area = root.getBoundingClientRect()
    const scale = area.width / root.offsetWidth || 1
    const x = Math.max(0, Math.min(root.offsetWidth - 90, (rect.left - area.left) / scale))
    const above = (rect.top - area.top) / scale - 34
    const y = rect.top - (root.parentElement?.getBoundingClientRect().top ?? 0) > 35 * scale
      ? above : (rect.bottom - area.top) / scale + 3
    setQuote({ source, link, x, y })
  }
  useEffect(() => {
    const release = (event: MouseEvent) => {
      if (pressed.current || (event.target instanceof Node && list.current?.contains(event.target))) select()
      pressed.current = false
    }
    document.addEventListener('mouseup', release)
    return () => document.removeEventListener('mouseup', release)
  })
  useEffect(() => {
    if (!quote) return
    const clear = () => {
      const selection = window.getSelection()
      if (!selection?.rangeCount || selection.isCollapsed || !list.current?.contains(selection.anchorNode)) setQuote(undefined)
    }
    document.addEventListener('selectionchange', clear)
    return () => document.removeEventListener('selectionchange', clear)
  }, [quote])
  return <div className={'ask-thread ' + className} role="list" aria-label="Messages" ref={list} style={style}
    onMouseDown={() => { pressed.current = true }} onKeyUp={event => { if (event.shiftKey || event.key === 'Shift') select() }}>
    {children}
    {quote && onReply && <Button variant="quiet" size="compact" className="ask-quote-action"
      style={{ left: quote.x, top: quote.y }} onMouseDown={event => event.preventDefault()}
      onClick={() => { onReply(quote.source, quote.link); setQuote(undefined) }}>
      <CornerUpLeft size={13} aria-hidden />Quote
    </Button>}
  </div>
}

export function ThreadBody({ rootId, last, running, children, composer }: {
  rootId: string; last: RoomMessage; running: boolean; children: ReactNode; composer: ReactNode
}) {
  const stage = useRef<HTMLDivElement>(null)
  const scroll = useAskScroll(stage, rootId, running, last)
  return <div className="ask-thread-pane">
    <div className="ask-thread-body" ref={stage} onScroll={scroll.measure}>{children}</div>
    <div className="ask-thread-latest">
      {scroll.away && <IconButton label="Jump to latest" tooltip="Jump to latest" icon={<ArrowDown />} onClick={scroll.jump} size="compact" className="ask-latest" />}
    </div>
    {composer}
  </div>
}
