import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react'
import { ChevronRight, FileText } from 'lucide-react'
import { answerCliWork, captureCliWorkFiles, cliWorkActivityLabel, cliWorkDuration, cliWorkStep, getCliWork, locateCliWorkFile, openCliWorkFile, previewCliWorkFile, subscribeCliWork, validCliWorkFileReferences, type CliWorkEntry, type CliWorkFileReference, type CliWorkSnapshot } from '../brain/cliWork'
import { stopRoomTurn } from '../brain/roomInput'
import type { AiHarnessPermission } from '../../electron/aiHarnessBridgeContract'
import { Button } from '../ui/primitives'
import { renderMarkdown } from '../shared/markdown'
import { words } from '../shared/words'
import { followCardTextLink } from './cardLinks'
import { CliWorkPreview } from './CliWorkPreview'
import { cliWorkArtifacts, cliWorkFileName, type CliWorkDocument } from './cliWorkDocuments'
import '../styles/127-cli-work.css'

let activePreview: { owner: symbol; close: () => void } | undefined

const linkOpeners = new Map<string, (target: string, opener: HTMLElement) => void>()

export function openReplyFile(workKey: string, target: string, opener: HTMLElement) {
  linkOpeners.get(workKey)?.(target, opener)
}

const RECENT_STEPS = 6

function WorkEntry({ entry, live, repeated, before }: { entry: CliWorkEntry; live: boolean; repeated: number; before?: CliWorkEntry }) {
  if (entry.kind === 'progress' && entry.detail) return <li className="cli-work__say markdown e-prose t-prose-s" dir="auto"
    onClick={followCardTextLink} dangerouslySetInnerHTML={{ __html: renderMarkdown(entry.detail) }} />
  const { action, subject } = cliWorkStep(entry, live)
  const last = before && !(before.kind === 'progress' && before.detail) ? cliWorkStep(before) : undefined
  return <li className="cli-work__entry" data-named={subject ? '' : undefined} data-same={subject && last?.subject && last.action === action ? '' : undefined}>
    <span>{action}</span>{' '}
    {subject && <span className="cli-work__detail" dir="auto" title={subject}>{subject}</span>}
    {repeated > 1 && <span className="cli-work__repeat">×{repeated}</span>}
  </li>
}

function useWorkSnapshot(workKey: string) {
  const subscribe = useCallback((listener: () => void) => subscribeCliWork(workKey, listener), [workKey])
  const snapshot = useCallback(() => getCliWork(workKey), [workKey])
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

export function useToolStatus(workKey: string) {
  return useWorkSnapshot(workKey)?.status
}

export function OnceToolEnded({ workKey, panel = true, children }: { workKey: string; panel?: boolean; children: ReactNode }) {
  const status = useToolStatus(workKey)
  if (status === 'still-running') return panel ? null : <p className="t-hint" role="alert">{words.errHarnessStillRunning}</p>
  return status === 'running' ? null : children
}

function WorkSteps({ work }: { work: CliWorkSnapshot }) {
  const running = work.status === 'running'
  const [all, setAll] = useState(false)
  const rows = useMemo(() => {
    const rows: { entry: CliWorkEntry; repeated: number }[] = []
    for (const entry of work.entries) {
      const last = rows[rows.length - 1]
      if (last && entry.kind === last.entry.kind && entry.detail === last.entry.detail && entry.path === last.entry.path
        && entry.label === last.entry.label) rows[rows.length - 1] = { entry, repeated: last.repeated + 1 }
      else rows.push({ entry, repeated: 1 })
    }
    return rows
  }, [work.entries])
  const hidden = running && !all ? Math.max(0, rows.length - RECENT_STEPS) : 0
  return <>
    {hidden > 0 && <Button variant="ghost" size="inline" className="cli-work__more" onClick={() => setAll(true)}>
      Show {hidden} earlier {hidden === 1 ? 'step' : 'steps'}
    </Button>}
    {!hidden && work.omitted > 0 && <p className="t-hint">{work.omitted} earlier steps not kept</p>}
    <ol className="cli-work__steps">
      {rows.slice(hidden).map(({ entry, repeated }, index, shown) =>
        <WorkEntry key={entry.id} entry={entry} repeated={repeated} before={shown[index - 1]?.entry} live={running && index === shown.length - 1} />)}
    </ol>
    {!rows.length && <p className="t-hint">{running ? 'Getting started…' : 'No steps to show.'}</p>}
  </>
}

const DOUBLE_CLICK_MS = 400

function PermissionPrompt({ workKey, permission, more }: { workKey: string; permission: AiHarnessPermission; more: number }) {
  const [answered, setAnswered] = useState(false)
  const [shownAt] = useState(() => performance.now())
  const [scrolls, setScrolls] = useState(false)
  const detail = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => {
    const box = detail.current
    setScrolls(box !== null && box.scrollHeight > box.clientHeight + 1)
  })
  const answer = (allow: boolean) => {
    if (performance.now() - shownAt < DOUBLE_CLICK_MS) return
    setAnswered(true)
    answerCliWork(workKey, permission.id, allow)
  }
  return <div className="cli-permission" role="group" aria-label={`${permission.title}?`}
    onKeyDown={event => { if (/^(Delete|Backspace|Arrow.*)$/.test(event.key)) event.stopPropagation() }}>
    {permission.detail && <pre ref={detail} className="cli-permission__detail" tabIndex={0} dir="auto">{permission.detail}</pre>}
    <div className="cli-permission__actions">
      <Button variant="primary" size="compact" disabled={answered} onClick={() => answer(true)}>Allow once</Button>
      <Button variant="quiet" size="compact" disabled={answered} onClick={() => answer(false)}>Deny</Button>
      {(scrolls || more > 0) && <span className="t-hint">{!scrolls ? `${more} more to answer` : more > 0 ? `Scroll ↕ · ${more} more` : 'Scroll ↕'}</span>}
    </div>
  </div>
}

export function StopTurn({ workKey, name }: { workKey: string; name: string }) {
  const [stopping, setStopping] = useState(false)
  return <Button variant="ghost" size="inline" className="ask-msg-stop nodrag" aria-label={'Stop ' + name}
    disabled={stopping} onClick={event => { event.stopPropagation(); setStopping(true); stopRoomTurn(workKey) }}>
    {stopping ? 'Stopping…' : 'Stop'}
  </Button>
}

type PreviewState = {
  id: number
  choiceId: string
  name: string
  loading: boolean
  document?: CliWorkDocument
  reference?: CliWorkFileReference
}

type PreviewChoice = { id: string; name: string; document: CliWorkDocument } | { id: string; name: string; reference: CliWorkFileReference }

export function CliWork({ workKey, text, ideaId, files, name, color, children }: { workKey: string; text: string; children?: ReactNode; name?: string; color?: string; ideaId?: string | null; files?: readonly CliWorkFileReference[] }) {
  const work = useWorkSnapshot(workKey)
  const running = work?.status === 'running'
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [preview, setPreview] = useState<PreviewState>()
  const [reportedFiles, setReportedFiles] = useState<CliWorkFileReference[]>([])
  const previewOwner = useRef(Symbol())
  const previewRequest = useRef(0)
  const previewOpener = useRef<HTMLElement | null>(null)
  const trailId = useId()
  const artifacts = useMemo(() => running ? [] : cliWorkArtifacts(text), [running, text])
  const references = useMemo(() => validCliWorkFileReferences(files ?? reportedFiles), [files, reportedFiles])
  useEffect(() => {
    let current = true
    setReportedFiles([])
    if (!files && ideaId && work && !running) {
      void captureCliWorkFiles(workKey, ideaId).then(value => { if (current) setReportedFiles(value) })
    }
    return () => { current = false }
  }, [workKey, ideaId, work?.finishedAt, running, files])
  const choices = useMemo((): PreviewChoice[] => {
    if (running) return []
    return [
      ...(ideaId && window.eidoWorkspaces ? references.map((reference, index) => ({ id: `file:${index}`, name: cliWorkFileName(reference.path), reference })) : []),
      ...artifacts.map(document => ({ id: `answer:${document.id}`, name: document.name, document })),
    ]
  }, [running, ideaId, references, artifacts])

  const buttons = choices.filter(choice => !text.includes('](' + choice.name + ')'))

  const closePreview = useCallback(() => {
    previewRequest.current += 1
    setPreview(undefined)
    if (activePreview?.owner === previewOwner.current) activePreview = undefined
  }, [])

  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running, work?.startedAt])

  useEffect(() => {
    setPreview(undefined)
    setOpen(false)
    const owner = previewOwner.current
    return () => {
      previewRequest.current += 1
      if (activePreview?.owner === owner) activePreview = undefined
    }
  }, [workKey])

  const beginPreview = (opener?: HTMLElement | null) => {
    if (activePreview?.owner !== previewOwner.current) activePreview?.close()
    activePreview = { owner: previewOwner.current, close: closePreview }
    if (opener) previewOpener.current = opener
    return ++previewRequest.current
  }
  const openFile = async (reference: CliWorkFileReference, choiceId: string, opener?: HTMLElement | null) => {
    const id = beginPreview(opener)
    const name = cliWorkFileName(reference.path)
    setPreview({ id, choiceId, name, reference, loading: true })
    try {
      const document = await previewCliWorkFile(ideaId, reference)
      if (previewRequest.current === id) setPreview({ id, choiceId, name: document?.name ?? name, reference, document: document ?? undefined, loading: false })
    } catch {
      if (previewRequest.current === id) setPreview({ id, choiceId, name, reference, loading: false })
    }
  }
  const openLink = async (target: string, opener: HTMLElement) => {
    const id = beginPreview(opener)
    setPreview({ id, choiceId: 'link', name: cliWorkFileName(target), loading: true })
    const reference = await locateCliWorkFile(ideaId, target).catch(() => null)
    if (previewRequest.current !== id) return
    if (!reference) { setPreview({ id, choiceId: 'link', name: cliWorkFileName(target), loading: false }); return }
    const listed = references.findIndex(file => file.folderId === reference.folderId && file.path === reference.path)
    void openFile(reference, listed < 0 ? 'link' : `file:${listed}`)
  }
  useEffect(() => {
    linkOpeners.set(workKey, openLink)
    return () => { if (linkOpeners.get(workKey) === openLink) linkOpeners.delete(workKey) }
  })
  const choosePreview = (choice: PreviewChoice, opener?: HTMLElement) => {
    if ('reference' in choice) { void openFile(choice.reference, choice.id, opener); return }
    const id = beginPreview(opener)
    setPreview({ id, choiceId: choice.id, name: choice.name, document: choice.document, loading: false })
  }

  const current = work?.entries[work.entries.length - 1]
  const duration = work ? cliWorkDuration((work.finishedAt ?? now) - work.startedAt) : ''
  const [permission] = work?.permissions ?? []
  const summary = permission ? `${permission.title}?` : running ? open || !current ? 'Working' : cliWorkActivityLabel(current, true)
    : work?.status === 'stopped' ? 'Stopped after'
    : work?.status === 'failed' ? 'Couldn’t finish'
    : work?.status === 'still-running' ? 'Couldn’t stop'
    : 'Worked for'

  const surface = { onClick: (event: SyntheticEvent) => event.stopPropagation(), onPointerDown: (event: SyntheticEvent) => event.stopPropagation() }
  return <>
    {work && <div className="cli-work nodrag nopan nowheel" data-work-state={work.status} {...surface}>
      <div className="cli-work__bar">
        <Button variant="ghost" size="inline" className="cli-work__summary" aria-expanded={open} aria-controls={open ? trailId : undefined} aria-label={permission ? `${name ?? 'The agent'} needs your OK` : running && name ? name + ' is working' : undefined} onClick={() => setOpen(!open)}>
          {running && <span className="streaming-dot" style={color ? { background: color } : undefined} aria-hidden="true" />}
          <span className="cli-work__label" role={running ? 'status' : undefined} aria-live={running ? 'polite' : undefined}>{summary}</span>
          {work.status !== 'failed' && work.status !== 'still-running' && (!running || duration !== '0s') && <span className="cli-work__time">{duration === '0s' ? '<1s' : duration}</span>}
          <ChevronRight className="cli-work__chevron" size={12} aria-hidden="true" />
        </Button>
      </div>
      {permission && <PermissionPrompt key={permission.id} workKey={workKey} permission={permission} more={work.permissions.length - 1} />}
      {work.status === 'still-running' && <p className="t-hint" role="alert">{words.errHarnessStillRunning}</p>}
      {open && <div className="cli-work__history" id={trailId} role="region" aria-label="Work details">
        <WorkSteps work={work} />
      </div>}
    </div>}
    {children}
    {buttons.length > 0 && <div className="cli-work__deliverables nodrag nopan" role="group" aria-label="Results" {...surface}>
      {buttons.slice(0, 2).map(choice => <Button key={choice.id} variant="ghost" size="inline" className="cli-work__file" title={choice.name} onClick={event => choosePreview(choice, event.currentTarget)}>
        <FileText size={13} aria-hidden="true" /><span>{choice.name}</span>
      </Button>)}
      {buttons.length > 2 && <Button variant="ghost" size="inline" className="cli-work__more"
        onClick={event => choosePreview(buttons[2], event.currentTarget)}>+{buttons.length - 2} more</Button>}
    </div>}
    {preview && <CliWorkPreview name={preview.name} document={preview.document} loading={preview.loading} onClose={closePreview} returnFocusRef={previewOpener}
      onOpenFile={preview.reference && (mode => openCliWorkFile(ideaId, preview.reference!, mode))}
      onRetry={preview.reference ? () => { void openFile(preview.reference!, preview.choiceId) } : undefined}
      choices={choices.map(choice => ({ id: choice.id, name: choice.name }))} activeId={preview.choiceId}
      onSelect={id => { const choice = choices.find(item => item.id === id); if (choice) choosePreview(choice) }} />}
  </>
}
