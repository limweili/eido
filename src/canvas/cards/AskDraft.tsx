import { useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { FileText, X } from 'lucide-react'
import type { CardAsset } from '../../graph/types'
import { assetsFromFiles, clipboardHasSupportedAssets } from '../../shared/clipboardAssets'
import { updateWords } from '../../shared/updateWords'
import { useUnsavedChange, useUnsentText } from '../../shared/useUnsentText'
import { IconButton } from '../../ui/primitives'
import { AI_HARNESS_ASSET_MAX_BYTES, AI_HARNESS_MAX_ASSETS, validAiHarnessAssets } from '../../../electron/aiHarnessBridgeContract'
import type { RoomReply } from '../../brain/roomReplies'
import './askDraft.css'

type Draft = {
  text: string
  attachments: readonly CardAsset[]
  replyTo?: RoomReply
  autoMention?: string
  skillChoice?: { name: string; agentId: string }
  loading?: number
  error?: string
}
const empty: Draft = { text: '', attachments: [] }

export function useAskDraft(ideaId: string | null, cardId: string, threadId?: string, threads?: ReadonlyMap<string, unknown>) {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  const key = threadId ?? ''
  const draft = drafts.get(key) ?? empty
  const generation = useRef(0)
  const reachable = [...drafts].filter(([at]) => !at || threads?.has(at)).map(([at, d]) => ({
    at,
    loading: !!d.loading,
    texts: [...(d.text === d.autoMention ? [] : [d.text]), ...d.attachments.map(file => file.name)].filter(text => text.trim()),
  }))
  useUnsentText(reachable.flatMap(({ texts }) => texts),
    reachable.some(({ at, texts }) => at && at !== key && texts.length) ? updateWords.unsentInThread : undefined)
  useUnsavedChange(reachable.some(({ loading }) => loading))
  const setDraft = (edit: (draft: Draft) => Draft) => setDrafts(previous => {
    const next = new Map(previous)
    const value = edit(previous.get(key) ?? empty)
    if (value === empty) next.delete(key)
    else next.set(key, value)
    return next
  })
  const clear = () => {
    generation.current++
    setDrafts(new Map())
  }
  useLayoutEffect(() => {
    clear()
    return () => { generation.current++ }
  }, [ideaId, cardId])
  const setText = (text: string) => setDraft(d => ({ ...d, text, autoMention: undefined }))
  const setSkillChoice = (skillChoice: Draft['skillChoice']) => setDraft(d => ({ ...d, skillChoice }))
  const rename = (edit: (text: string) => string) => setDrafts(previous => {
    let next = previous
    for (const [at, d] of previous) {
      const text = edit(d.text)
      if (text === d.text) continue
      if (next === previous) next = new Map(previous)
      next.set(at, { ...d, text, autoMention: d.autoMention === d.text ? text : undefined })
    }
    return next
  })
  const setReplyTo = (replyTo?: RoomReply, prefix = '') => setDraft(d => {
    const original = d.autoMention === d.text ? '' : d.text
    return { ...d, replyTo, text: prefix + original, autoMention: original ? undefined : prefix || undefined }
  })
  const remove = (id: string) => setDraft(d => ({
    ...d, attachments: d.attachments.filter(file => file.id !== id), error: undefined,
  }))
  const take = () => {
    setDraft(() => empty)
    const ticket = generation.current
    return () => {
      if (ticket === generation.current) setDraft(d => d.text || d.attachments.length || d.loading ? d : draft)
    }
  }
  const addFiles = async (files: File[]) => {
    if (files.length + draft.attachments.length > AI_HARNESS_MAX_ASSETS
      || files.some(file => file.type === 'application/pdf' && file.size > AI_HARNESS_ASSET_MAX_BYTES)) {
      setDraft(d => ({ ...d, error: 'Try fewer or smaller files.' }))
      return
    }
    const ticket = generation.current
    setDraft(d => ({ ...d, loading: (d.loading ?? 0) + 1, error: undefined }))
    const decoded = await Promise.all(files.map(async file => {
      if (!file.size) return
      const [asset] = await assetsFromFiles([file]).catch(() => [])
      return asset
    }))
    const items = decoded.filter((item): item is CardAsset => !!item)
    const skipped = files.filter((_, i) => !decoded[i]).map(file => file.name || 'Untitled')
    if (ticket !== generation.current) return
    setDraft(d => {
      const next = [...d.attachments, ...items]
      const fits = validAiHarnessAssets(next.map(({ dataUrl, name, mimeType, kind }) => ({ dataUrl, name, mimeType, kind })))
      const error = !fits ? 'Try fewer or smaller files.'
        : skipped.length ? `Couldn’t add ${skipped.join(', ')}. Use a picture or a PDF.` : d.error
      return { ...d, attachments: fits ? next : d.attachments, loading: (d.loading ?? 1) - 1, error }
    })
  }
  const onPaste = (event: ClipboardEvent) => {
    if (!clipboardHasSupportedAssets(event)) return
    const { files: list, items } = event.clipboardData
    const files = list.length ? Array.from(list) : Array.from(items ?? []).flatMap(item => item.getAsFile() ?? [])
    const text = event.clipboardData.getData('text/plain').trim()
    if (text && !files.some(file => file.name && text.includes(file.name))) return
    event.preventDefault()
    event.stopPropagation()
    void addFiles(files)
  }
  const onDrop = (event: DragEvent) => {
    if (!event.dataTransfer.files.length) return
    event.preventDefault()
    event.stopPropagation()
    void addFiles(Array.from(event.dataTransfer.files))
  }
  return { draft, main: drafts.get(''), setReplyTo, setSkillChoice, setText, rename, clear, take, remove, addFiles, onPaste, onDrop }
}

export function DraftFiles({ draft, remove }: Pick<ReturnType<typeof useAskDraft>, 'draft' | 'remove'>) {
  if (!draft.attachments.length && !draft.loading && !draft.error) return null
  return <div className="ask-files nowheel" aria-label="Attachments" role="group">
    {draft.attachments.map(file => (
      <div key={file.id} className="ask-file">
        {file.kind === 'image' ? <img src={file.dataUrl} alt={file.name} /> :
          <><FileText size={16} aria-hidden /><span>{file.name}</span></>}
        <IconButton label={'Remove ' + file.name} tooltip="Remove" icon={<X aria-hidden />} size="compact"
          variant="ghost" onClick={() => remove(file.id)} />
      </div>
    ))}
    {!!draft.loading && <span role="status" className="t-hint">Adding…</span>}
    {draft.error && <span role="alert" className="t-hint">{draft.error}</span>}
  </div>
}

export function continueDraftList(event: KeyboardEvent<HTMLTextAreaElement>, setText: (text: string) => void) {
  const input = event.currentTarget
  const { value, selectionStart: cursor, selectionEnd } = input
  if (event.key !== 'Enter' || !event.shiftKey || cursor !== selectionEnd) return
  const start = value.slice(0, cursor).lastIndexOf('\n') + 1
  const list = /^([ \t]*)([-+*•]|(\d{1,6})[.)])([ \t]+)(.*)$/.exec(value.slice(start, cursor))
  if (!list) return
  event.preventDefault()
  event.stopPropagation()
  const [, indent, bullet, number, gap, item] = list
  const marker = number ? Number(number) + 1 + bullet.slice(-1) : bullet
  const prefix = item.trim() ? value.slice(0, cursor) + '\n' + indent + marker + gap : value.slice(0, start)
  setText(prefix + value.slice(cursor))
  requestAnimationFrame(() => {
    if (document.activeElement === input && input.value === prefix + value.slice(cursor)) input.setSelectionRange(prefix.length, prefix.length)
  })
}
