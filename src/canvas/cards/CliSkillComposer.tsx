import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isLocalHarness, type AiProvider, type LocalHarnessId } from '../../brain/aiProviderTypes'
import { cliSkillQuery, completeCliSkill, parseCliSkill, searchCliSkills } from '../../brain/cliSkill'
import { Users } from 'lucide-react'
import { AskAvatar } from './AskAvatar'
import { words } from '../../shared/words'
import { useFloatingLayer } from '../../ui/primitives/floating'
import { useFloatingPortalDestination } from '../../ui/primitives/FloatingPortalScope'
import { useExitPresence } from '../../ui/primitives/presence'
import './cliControls.css'

type Skill = { name: string; description: string }
export type CliSkillAgent = Readonly<{ id: string; provider: LocalHarnessId; label: string }>
type Candidate = Skill & { key: string; agentId?: string; agentLabel?: string }
type Catalog = { scope: string; skills: Candidate[]; error?: string }
function MentionIcon({ person }: { person?: { provider: AiProvider; color: string } }) {
  return person ? <AskAvatar {...person} /> : <span className="ask-avatar cli-mention-all"><Users size={14} aria-hidden /></span>
}
const EDITOR = 'textarea, [contenteditable="true"], [role="textbox"]'

export function CliSkillComposer({ provider, workspaceId, agents, mentions, skillsEnabled = true, onChooseAgent, text, onChange, active = true, children, className = '' }: {
  provider: AiProvider
  workspaceId?: string
  agents?: readonly CliSkillAgent[]
  mentions?: readonly { id: string; name: string; label: string; provider: AiProvider; color: string }[]
  onChooseAgent?: (id: string, name: string) => void
  text: string
  onChange: (text: string) => void
  active?: boolean
  skillsEnabled?: boolean
  children: ReactNode
  className?: string
}) {
  const targets = agents === undefined
    ? (isLocalHarness(provider) ? [{ id: '', provider, label: '' }] : [])
    : agents.filter((agent, index) => isLocalHarness(agent.provider) && agents.findIndex((other) => other.id === agent.id) === index)
  const scope = JSON.stringify([workspaceId, targets.map(({ id, provider, label }) => [id, provider, label])])
  const [dismissed, setDismissed] = useState('')
  const [loaded, setLoaded] = useState<Catalog>()
  const [selected, setSelected] = useState(0)
  const [caret, setCaret] = useState<{ text: string; offset: number }>()
  const [composing, setComposing] = useState(false)
  const composition = useRef(false)
  const completion = useRef<{ text: string; offset: number } | undefined>(undefined)
  const wrapper = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const offset = caret?.text === text ? caret.offset : text.length
  const prefix = cliSkillQuery(text, offset)
  const match = mentions?.length && offset >= 0 && !text.trimStart().startsWith('/')
    ? /(?:^|[\s(])@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, offset)) : null
  const prefixAt = match?.[1]
  const open = active && !composing && (prefixAt !== undefined || (skillsEnabled && targets.length > 0 && prefix !== undefined))
    && dismissed !== `${scope}:${text}`
  const close = () => { setDismissed(`${scope}:${text}`); if (loaded?.error) setLoaded(undefined) }
  useEffect(() => { setDismissed(key => key === `${scope}:${text}` ? key : '') }, [scope, text])
  const presence = useExitPresence(open)
  const portal = useFloatingPortalDestination()
  const listId = `cli-skills-${useId().replace(/:/g, '')}`
  const position = useFloatingLayer({
    open, triggerRef: wrapper, layerRef: menu, preferredSide: 'top', onDismiss: close, dismissOnTab: false,
    onEscapeKeyDown: (event) => { if (composition.current || event.isComposing || event.keyCode === 229) event.preventDefault() },
  })

  useEffect(() => {
    if (!open || prefixAt !== undefined || loaded?.scope === scope) return
    let current = true
    const bridge = window.eidoWorkspaces
    if (!bridge) { setLoaded({ scope, skills: [], error: words.cliSkillsDesktop }); return }
    const providers = [...new Set(targets.map((target) => target.provider))]
    void Promise.allSettled(providers.map((id) => bridge.skills(id, workspaceId))).then((results) => {
      if (!current) return
      const rows: Candidate[] = []
      for (const target of targets) {
        const result = results[providers.indexOf(target.provider)]
        if (result.status !== 'fulfilled') continue
        const counts = new Map<string, number>()
        for (const skill of result.value) counts.set(skill.name, (counts.get(skill.name) ?? 0) + 1)
        for (const skill of result.value) {
          if (counts.get(skill.name) !== 1 || parseCliSkill(`/${skill.name}`)?.name !== skill.name) continue
          rows.push({ ...skill, key: `${target.id}:${skill.name}`, ...(agents === undefined ? {} : { agentId: target.id, agentLabel: target.label }) })
        }
      }
      setLoaded({ scope, skills: rows, ...(results.some((result) => result.status === 'rejected') ? { error: words.cliSkillsFailed } : {}) })
    })
    return () => { current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scope, loaded?.scope, prefixAt])

  const query = prefixAt ?? prefix ?? ''
  const skills = useMemo<Candidate[]>(() => {
    if (prefixAt === undefined) return searchCliSkills(loaded?.scope === scope ? loaded.skills : [], query)
    const rows = [{ id: '@all', name: 'all', label: 'Everyone' }, ...(mentions ?? [])]
    return rows.filter(m => m.name.toLowerCase().startsWith(prefixAt.toLowerCase()))
      .map(m => ({ key: m.id, name: m.name, agentLabel: m.label, description: '' }))
  }, [prefixAt, mentions, loaded, scope, query])
  const index = Math.min(selected, Math.max(0, skills.length - 1))
  useEffect(() => { setSelected(0) }, [query, scope, open])
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [open, index, skills.length])
  useEffect(() => {
    const editor = wrapper.current?.querySelector<HTMLElement>(EDITOR)
    if (!open || !editor) return
    const attributes = { 'aria-autocomplete': 'list', 'aria-controls': listId, 'aria-activedescendant': skills[index] ? `${listId}-${index}` : '' }
    const before = Object.keys(attributes).map((name) => [name, editor.getAttribute(name)] as const)
    for (const [name, value] of Object.entries(attributes)) { if (value) editor.setAttribute(name, value); else editor.removeAttribute(name) }
    return () => { for (const [name, value] of before) { if (value === null) editor.removeAttribute(name); else editor.setAttribute(name, value) } }
  }, [open, listId, index, skills])
  useLayoutEffect(() => {
    const pending = completion.current
    if (!pending || pending.text !== text) return
    completion.current = undefined
    const editor = wrapper.current?.querySelector<HTMLElement>(EDITOR)
    editor?.focus({ preventScroll: true })
    if (editor instanceof HTMLTextAreaElement) editor.setSelectionRange(pending.offset, pending.offset)
  }, [text, dismissed])
  const choose = (skill: Candidate) => {
    if (prefixAt !== undefined) {
      const start = offset - prefixAt.length - 1
      const tail = text.slice(offset).replace(/^[\p{L}\p{N}_-]*/u, '')
      const token = '@' + skill.name + (/^\s/.test(tail) ? '' : ' ')
      const next = text.slice(0, start) + token + tail
      completion.current = { text: next, offset: start + token.length }
      setDismissed(`${scope}:${next}`)
      onChange(next)
      return
    }
    const next = completeCliSkill(text, skill.name)
    completion.current = { text: next, offset: (next.match(/^\s*/)?.[0].length ?? 0) + skill.name.length + 2 }
    setDismissed(`${scope}:${next}`)
    if (skill.agentId !== undefined) onChooseAgent?.(skill.agentId, skill.name)
    onChange(next)
  }
  const trackCaret = () => {
    const editor = wrapper.current?.querySelector<HTMLElement>(EDITOR)
    if (editor instanceof HTMLTextAreaElement) {
      setCaret({ text, offset: editor.selectionStart === editor.selectionEnd ? editor.selectionStart : -1 })
    }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (composition.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === 'Enter' || event.key === 'Escape') event.stopPropagation()
      return
    }
    if (!open) return
    if (prefixAt && event.key === 'Enter' && skills[index]?.name.toLowerCase() === prefixAt.toLowerCase()) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation()
      if (skills.length) setSelected(event.key === 'Home' ? 0 : event.key === 'End' ? skills.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + skills.length) % skills.length)
    } else if (!event.shiftKey && (event.key === 'Enter' || (event.key === 'Tab' && skills[index]))) {
      event.preventDefault(); event.stopPropagation()
      if (skills[index]) choose(skills[index])
    } else if (event.key === 'Tab') close()
  }

  return <div ref={wrapper} className={`cli-skill-composer ${className}`} onKeyDownCapture={onKeyDown} onSelect={trackCaret}
    onCompositionStart={() => { composition.current = true; setComposing(true) }}
    onCompositionEnd={() => { composition.current = false; setComposing(false) }}>
    {children}
    {presence.mounted && portal && createPortal(<div ref={menu} className="e-picker__listbox cli-skill-menu nodrag nowheel" data-mention={!!match || undefined} data-state={presence.state}
      aria-hidden={presence.state === 'exiting' || undefined} {...(presence.state === 'exiting' ? { inert: true } : {})}
      onTransitionEnd={presence.onTransitionEnd}
      style={position ? { left: position.left, top: position.top,
        ...(match ? {} : { minWidth: Math.min(position.minWidth, position.maxWidth), maxWidth: position.maxWidth }), maxHeight: Math.min(360, position.maxHeight) } : undefined}
      onPointerDown={(event) => { event.preventDefault(); event.stopPropagation() }}>
      <div role="listbox" id={listId} aria-label={match ? 'Mention' : words.cliSkillsLabel}>
        {skills.map((skill, row) => <button id={`${listId}-${row}`} type="button" role="option" aria-selected={row === index} tabIndex={-1} key={skill.key}
          aria-label={[(match ? '@' : '/') + skill.name, match || targets.length > 1 ? skill.agentLabel : '', skill.description].filter(Boolean).join(' ')}
          className="e-picker__option cli-skill-option" data-active={row === index} onPointerMove={() => setSelected(row)} onClick={() => choose(skill)}>
          <span className="cli-skill-title">{match && <MentionIcon person={mentions?.find(m => m.id === skill.key)} />}<span className="cli-skill-name">{match ? '@' : '/'}{skill.name}</span>{(match || targets.length > 1) && skill.name !== skill.agentLabel && <span className="cli-skill-agent">{skill.agentLabel}</span>}</span>
          {skill.description && <span className="cli-skill-description">{skill.description}</span>}
        </button>)}
      </div>
      {!skills.length && <p className="t-ui cli-skill-status" role="status">{match ? 'No one here with that name.' : loaded?.scope !== scope ? words.cliSkillsReading : loaded.error ?? (query && query !== 'skills' ? words.cliSkillsNoMatch : words.cliSkillsEmpty)}</p>}
      {!match && skills.length > 0 && loaded?.error && <p className="t-ui cli-skill-status" role="status">{loaded.error}</p>}
    </div>, portal)}
  </div>
}
