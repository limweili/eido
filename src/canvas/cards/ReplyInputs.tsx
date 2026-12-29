import { Paperclip, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useGraph } from '../../graph/store'
import type { FollowUpInput } from '../../graph/types'
import { isUnavailableAsset } from '../../graph/unreadable'
import type { AiProvider } from '../../brain/aiProviderTypes'
import { readsNoImages } from '../../brain/imageInput'
import { modelLabel } from '../../brain/models'
import { useOpenRouterCatalog } from '../../brain/openRouterCatalog'
import type { ReplayPreview } from '../../brain/followUpDelivery'
import { listFollowUpInputCandidates, materializeFollowUpInput, suggestFollowUpInputs, type FollowUpInputCandidate } from '../../brain/followUpInputs'
import { ModalShell } from '../../ui/overlays'
import { Button, IconButton } from '../../ui/primitives'
import { unsentInVersion } from '../../shared/updateWords'
import { useUnsentText } from '../../shared/useUnsentText'
import { contextImagesNotSentLine, words } from '../../shared/words'
import { roomModelLabel } from './RoomModelPicker'
import './replyInputs.css'

const providerName = {
  'claude-code': words.aiProviderClaudeCode,
  antigravity: words.aiProviderAntigravity,
  codex: words.aiProviderCodex,
  openrouter: words.aiProviderOpenRouter,
}
export type ReplyDraft = { text: string; inputs: FollowUpInput[] }
const empty: ReplyDraft = { text: '', inputs: [] }
const unsentIn = ({ text, inputs }: ReplyDraft) =>
  [text, ...inputs.map(input => input.title)].filter(value => value.trim())
const unavailable = 'That Card is no longer available.'
const errors = {
  'missing-card': unavailable, 'missing-version': unavailable,
  'self-reference': 'Choose a different Card.',
  'too-large': 'This selection is too large. Use a shorter excerpt or fewer attachments.',
  'already-included': 'Included earlier. Choose Send again to repeat it.',
  empty: 'This Card has no content to share.',
  'needs-summary': 'This Group has no current compacted version. Compact it, then add it.',
}
const blocked = { empty: 'Empty', 'needs-summary': 'Compact it first', 'too-large': 'Too large' }
type Review = ReplayPreview & { resolve: (value: boolean) => void }

type NumberedVersion = Readonly<{ id: string; number: number }>
const noVersions: readonly NumberedVersion[] = []
const draftKey = (ideaId: string | null, versionId: string) => JSON.stringify([ideaId, versionId])

export function useReplyDraft(ideaId: string | null, versionId: string, versions = noVersions) {
  const [drafts, setDrafts] = useState<Record<string, ReplyDraft>>({})
  const [review, setReview] = useState<Review>()
  const [sent, setSent] = useState(empty)
  const reachable = versions.map(({ id, number }) => ({
    id, number, texts: unsentIn(drafts[draftKey(ideaId, id)] ?? empty),
  }))
  const elsewhere = reachable.find(({ id, texts }) => id !== versionId && texts.length)
  useUnsentText([...reachable.flatMap(({ texts }) => texts), ...(review ? unsentIn(sent) : [])],
    elsewhere && unsentInVersion(elsewhere.number))
  const key = draftKey(ideaId, versionId)
  const draft = drafts[key] ?? empty
  const update = useCallback((fn: (d: ReplyDraft) => ReplyDraft) => {
    setDrafts(current => ({ ...current, [key]: fn(current[key] ?? empty) }))
  }, [key])
  const setText = (text: string) => update(current => ({ ...current, text }))
  const setInputs = useCallback((inputs: FollowUpInput[]) => update(current => ({ ...current, inputs })), [update])
  const restore = (sent: ReplyDraft) => update(current => current.text || current.inputs.length ? current : sent)

  const currentKey = useRef<string | undefined>(undefined)
  useEffect(() => {
    currentKey.current = key
    return () => { currentKey.current = undefined }
  }, [key])
  const confirmReplay = useCallback((preview: ReplayPreview) => new Promise<boolean>(resolve => {
    if (preview.signal.aborted || currentKey.current !== key) return resolve(false)
    const cancel = () => finish(false)
    function finish(value: boolean) {
      preview.signal.removeEventListener('abort', cancel)
      setReview(current => current?.resolve === finish ? undefined : current)
      resolve(value)
    }
    preview.signal.addEventListener('abort', cancel, { once: true })
    setReview({ ...preview, resolve: finish })
  }), [key])
  useEffect(() => () => review?.resolve(false), [review, key])
  const clear = () => {
    setSent(draft)
    update(() => empty)
  }
  return { draft, setText, setInputs, restore, clear, confirmReplay, review }
}

export function ReplayReview({ review }: { review: Review }) {
  const { provider, model, instruction, files, resolve } = review
  return <ModalShell open title={`Continue with ${providerName[provider]}?`}
    subtitle={model === 'default' ? undefined : modelLabel(model)} dismissOnBackdrop onDismiss={() => resolve(false)}
    footer={<><Button variant="quiet" onClick={() => resolve(false)}>Cancel</Button>
      <Button variant="primary" onClick={() => resolve(true)}>Continue with {providerName[provider]}</Button></>}>
    <div className="reply-review nowheel t-prose-s">
      <p>Continuing shares this chat and its saved context with <strong>{providerName[provider]}</strong>.
        Earlier tool activity stays private.</p>
      {!!review.priorCopies?.length && <p>
        This includes earlier copies of Cards outside the current context. <strong>{review.priorCopies.join(', ')}</strong>
      </p>}
      {review.folder && <p>This AI can edit files in <strong>{review.folder}</strong>.
        Check for unfinished edits if you stopped it earlier.</p>}
      {files.length > 0 && <p>Included files · {files.join(', ')}</p>}
      <details><summary className="t-ui">Review what will be shared</summary>
        <pre>{instruction}</pre></details>
    </div>
  </ModalShell>
}

type SourcePreview = { input: FollowUpInput; action?: string; apply?: () => void }

function PreviewInput({ preview, notSent, close }: { preview: SourcePreview; notSent?: NotSent; close: () => void }) {
  const { input, action, apply } = preview
  return <ModalShell open title={input.title} subtitle={input.replaces ? 'Updated Card' : 'Card snapshot'}
    dismissOnBackdrop onDismiss={close} footer={<>
      <Button variant="quiet" onClick={close}>{words.close}</Button>
      {apply && <Button variant="primary" onClick={() => { apply(); close() }}>{action}</Button>}
    </>}>
    <div className="reply-review nowheel">
      <pre>{input.text}</pre>
      {input.assets?.map((asset, i) => <div key={i}>{asset.name} · {isUnavailableAsset(asset) ? words.assetUnavailable : asset.mimeType}
        {asset.kind === 'image' && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(asset.dataUrl)
          && <img alt={asset.name} src={asset.dataUrl} />}
      </div>)}
      {notSent && <ImagesNotSent {...notSent} names={imageNames([input]).filter(name => notSent.names.includes(name))} />}
      <p className="t-micro">This copy is saved with the question. Editing or disconnecting its source later leaves this copy unchanged.</p>
    </div>
  </ModalShell>
}

type NotSent = Readonly<{ provider: AiProvider; model: string; names: readonly string[] }>

const imageNames = (inputs: readonly FollowUpInput[]) => [...new Set(
  inputs.flatMap(input => input.assets ?? []).filter(asset => asset.kind === 'image').map(asset => asset.name),
)]

export function ImagesNotSent({ provider, model, names }: NotSent) {
  return names.length > 0 && <p className="reply-not-sent nowheel t-micro">
    {contextImagesNotSentLine(roomModelLabel(provider, model), names)}
  </p>
}

export function InputReceipts({ inputs, onResend, notSent }: {
  inputs: FollowUpInput[]; onResend?: (input: FollowUpInput) => void; notSent?: NotSent
}) {
  const [active, setActive] = useState<FollowUpInput>()
  return <div className="reply-receipts t-micro">
    <span>Included</span>
    {inputs.map((input, index) => <Button key={index} size="inline" variant="quiet"
      title={input.title} onClick={() => setActive(input)}>{input.title}</Button>)}
    {active && <PreviewInput preview={{ input: active, action: 'Send again', apply: onResend && (() => onResend(active)) }}
      notSent={notSent} close={() => setActive(undefined)} />}
  </div>
}

const actionFor = (source: FollowUpInputCandidate) =>
  source.state === 'already-included' ? 'Send again'
    : source.state === 'changed' ? 'Use latest'
    : source.state === 'summarized' ? 'Add full Card' : 'Add to next message'

function SourcePicker({ versionId, inputs, inspect, close }: {
  versionId: string
  inputs: FollowUpInput[]
  inspect: (candidate: FollowUpInputCandidate) => void
  close: () => void
}) {
  const [query, setQuery] = useState('')
  const inventory = useMemo(() => listFollowUpInputCandidates(useGraph.getState().snapshot(), versionId, inputs), [versionId, inputs])
  const match = query.trim().toLocaleLowerCase()
  const filtered = inventory.filter(candidate =>
    !match || (candidate.title + ' ' + candidate.preview).toLocaleLowerCase().includes(match))
  return <ModalShell open title="Add Card" subtitle="Choose a snapshot for the next message."
    dismissOnBackdrop onDismiss={close}>
    <div className="reply-review nowheel">
      <input type="search" aria-label="Search Cards" placeholder="Search Cards…" className="e-field t-ui"
        value={query} onChange={e => setQuery(e.target.value)} />
      {filtered.length === 0 && <p>No matching Cards.</p>}
      {filtered.map(candidate => {
        const pending = inputs.some(input => input.sourceId === candidate.sourceId)
        const disabled = candidate.state in blocked
        const status = disabled ? blocked[candidate.state as keyof typeof blocked]
          : pending ? 'Staged' : actionFor(candidate)
        return <button type="button" className="reply-source" key={candidate.sourceId}
          disabled={disabled || (pending && candidate.state === 'already-included')} onClick={() => inspect(candidate)}>
          <span className="reply-source-title t-ui">{candidate.title}</span>
          <span className="t-micro">{status}</span>
          <span className="reply-source-excerpt t-micro">{candidate.preview || candidate.kind}</span>
        </button>
      })}
    </div>
  </ModalShell>
}

export function ReplyInputs({ versionId, provider, model, earlier, inputs, change, selected, error }: {
  versionId: string; provider: AiProvider; model: string; earlier: readonly FollowUpInput[]; inputs: FollowUpInput[]
  change: (next: FollowUpInput[]) => void; selected: boolean; error?: string
}) {
  const [picker, setPicker] = useState(false)
  const [preview, setPreview] = useState<SourcePreview>()
  const [notice, setNotice] = useState('')
  const [dismissed, dismiss] = useState('')
  const connections = useGraph(state => selected ? state.connections : null)
  const cards = useGraph(state => selected ? state.cards : null)
  const outputs = useGraph(state => selected ? state.outputs : null)
  const suggestions = useMemo(() => {
    if (!selected) return []
    return suggestFollowUpInputs(useGraph.getState().snapshot(), versionId, inputs)
  }, [selected, versionId, inputs, connections, cards, outputs])
  useOpenRouterCatalog()
  const notSentFrom = (sources: readonly FollowUpInput[]): NotSent => (
    { provider, model, names: readsNoImages(provider, model) ? imageNames(sources) : [] })
  const first = suggestions.find(source => !inputs.some(input => input.sourceId === source.sourceId))
  const stage = (input: FollowUpInput) => {
    const next = inputs.filter(item => item.sourceId !== input.sourceId)
    change([...next, input])
    setNotice('')
  }
  const inspect = (source: FollowUpInputCandidate) => {
    setPicker(false)
    const result = materializeFollowUpInput(useGraph.getState().snapshot(), versionId, source.sourceId,
      { pending: inputs, resend: true })
    if (!result.ok) return setNotice(errors[result.reason])
    setPreview({ input: result.input, action: actionFor(source), apply: () => stage(result.input) })
  }

  return <>
    <div className="reply-inputs t-micro">
      <Button size="inline" variant="ghost" onClick={() => { setPicker(true); setNotice('') }}>
        <Paperclip size={13} aria-hidden="true" />Add Card
      </Button>
      <span className="reply-recipient">{providerName[provider]}</span>
      {first && first.sourceId !== dismissed && <span className="reply-suggestion">
        <Button size="inline" variant="quiet" title={first.title} onClick={() => inspect(first)}>
          {first.state === 'changed' ? 'Use latest' : 'Add'} · {first.title}
        </Button>
        <IconButton label="Dismiss suggestion" icon={<X />} size="compact" variant="ghost"
          onClick={() => dismiss(first.sourceId)} />
      </span>}
    </div>
    {!!inputs.length && <div className="reply-chips nowheel">
      {inputs.map(input => {
        const update = suggestions.find(item => item.sourceId === input.sourceId)
        const missing = !useGraph.getState().graph().cardById(input.sourceId)
        return <div className="reply-chip" key={input.sourceId}>
          <Button size="inline" variant="quiet" title={input.title}
            onClick={() => setPreview({ input })}>{input.title}</Button>
          {update && <Button size="inline" variant="ghost" onClick={() => inspect(update)}>Use latest</Button>}
          {missing && <span className="t-micro">Source removed</span>}
          <IconButton label={`Remove ${input.title}`} size="compact" variant="ghost" icon={<X />}
            onClick={() => change(inputs.filter(item => item !== input))} />
        </div>
      })}
    </div>}
    <ImagesNotSent {...notSentFrom([...earlier, ...inputs])} />
    {(notice || error) && <div className="t-micro" role="status">{notice || error}</div>}
    {picker && <SourcePicker versionId={versionId} inputs={inputs} inspect={inspect} close={() => setPicker(false)} />}
    {preview && <PreviewInput preview={preview} notSent={notSentFrom([preview.input])} close={() => setPreview(undefined)} />}
  </>
}

export function useReplyDrop(id: string, versionId: string, enabled: boolean, inputs: FollowUpInput[],
  change: (inputs: FollowUpInput[]) => void) {
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = root.current?.closest('.card')
    if (!el || !enabled) return
    const stage = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== 'string') return
      const result = materializeFollowUpInput(useGraph.getState().snapshot(), versionId, event.detail, { pending: inputs })
      if (!result.ok) { setError(errors[result.reason]); return }
      change([...inputs.filter(item => item.sourceId !== result.input.sourceId), result.input])
      setError('')
    }
    el.addEventListener('eido-reply-drop', stage)
    return () => el.removeEventListener('eido-reply-drop', stage)
  }, [id, versionId, enabled, inputs, change])
  return { root, error }
}
