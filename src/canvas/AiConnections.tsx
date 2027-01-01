import { useId, useState, type ReactNode } from 'react'
import { Check, RefreshCw } from 'lucide-react'
import { DEFAULT_LOCAL_HARNESS_SETTINGS, type AiProvider, type LocalHarnessId, type LocalHarnessSettingsMap } from '../brain/aiProviderTypes'
import { cardAiProvider } from '../brain/cardAiSettings'
import { useGraph } from '../graph/store'
import { ModalShell } from '../ui/overlays'
import { Button, IconButton } from '../ui/primitives'
import { LOCAL_AIS, checkAi, customCommand, hasAiSetup, needsAiSetup, stopSetup, useAiConnections, useAiConnectionState } from './aiConnectionStatus'
import { AiRoleHeading } from './AiIdentity'
import './aiConnections.css'

const TOOLS = {
  'claude-code': { name: 'Claude Code', account: 'Claude', help: 'https://code.claude.com/docs/en/setup' },
  codex: { name: 'Codex', account: 'ChatGPT', help: 'https://developers.openai.com/codex/cli/' },
  antigravity: { name: 'Antigravity', account: 'Google', help: 'https://antigravity.google/docs/install/?tab=cli' },
}

export function toolName(id: LocalHarnessId) { return TOOLS[id].name }

type SelectAI = (provider: AiProvider) => void
type ListProps = {
  hasKey: boolean
} & ({
  mode: 'settings'
  defaultProvider: AiProvider
  onDefault: SelectAI
  commands: LocalHarnessSettingsMap
  keyEditor: ReactNode
  showKey: boolean
} | {
  mode: 'run' | 'choose'
  choose: SelectAI
  manageKey: () => void
})

function ConnectionRow({ list, provider, detail, available, action, children, configured = true }: {
  list: ListProps
  provider: AiProvider
  detail: ReactNode
  available: boolean
  action: ReactNode
  children?: ReactNode
  configured?: boolean
}) {
  const name = provider === 'openrouter' ? 'OpenRouter' : TOOLS[provider].name
  const settings = list.mode === 'settings' ? list : undefined
  const current = configured && provider === settings?.defaultProvider
  return (
    <div className="ai-connection" role="group" aria-label={name}>
      <div className="ai-connection-info">
        <div className="ai-connection-name t-ui">{name}</div>
        {detail && <div className="t-hint" aria-live="polite">{detail}</div>}
      </div>
      <div className="ai-connection-actions">
        {settings && (current || available) && (
          <Button variant="ghost" size="compact" className={current ? 'ai-connection-default' : 'ai-set-default'}
            aria-disabled={current || undefined}
            onClick={current ? undefined : () => settings.onDefault(provider)}>
            {current ? <><Check size={13} aria-hidden="true" />Default</> : 'Set default'}
          </Button>
        )}
        {action}
        {list.mode !== 'settings' && available && (
          <Button size="compact" className="ai-use" aria-label={(list.mode === 'run' ? 'Send with ' : 'Use ') + name}
            onClick={() => list.choose(provider)}>{list.mode === 'run' ? 'Send' : 'Use'}</Button>
        )}
      </div>
      {children}
    </div>
  )
}

function AgentAccessButton({ id, custom, paused }: { id: LocalHarnessId; custom: boolean; paused: boolean }) {
  const setPaused = useGraph(s => s.setHarnessPaused)
  const [confirming, setConfirming] = useState(false)
  if (paused) return <Button size="compact" onClick={() => setPaused(id, false)}>Reconnect</Button>
  return (
    <Button size="compact" className="ai-disconnect" aria-label={'Disconnect ' + toolName(id)}
      aria-description="Stops new requests in Eido on this computer. You stay signed in."
      data-confirming={confirming || undefined}
      onPointerMove={event => { if (event.pointerType !== 'touch') setConfirming(true) }}
      onPointerLeave={event => { if (event.pointerType !== 'touch') setConfirming(false) }}
      onBlur={() => setConfirming(false)}
      onClick={event => {
        if (!confirming && event.detail !== 0) {
          setConfirming(true)
          return
        }
        setConfirming(false)
        setPaused(id, true)
      }}>
      <span className="ai-disconnect-state">{custom ? 'Custom' : 'Connected'}</span>
      <span className="ai-disconnect-action">Disconnect</span>
    </Button>
  )
}

export function AiConnectionList(props: ListProps) {
  const harnesses = useGraph(s => s.settings.harnesses)
  const commands = props.mode === 'settings' ? props.commands : harnesses
  const { state, refresh } = useAiConnections(harnesses, commands)
  const [editKey, setEditKey] = useState(props.mode === 'settings' && props.showKey)
  const keyPanel = useId()
  const locked = useGraph(s => s.apiKeyLocked) && !props.hasKey
  const checking = LOCAL_AIS.some(id => state[id]?.pending === 'status')
  const keyAction = locked ? 'Check key' : props.hasKey ? 'Edit key' : 'Add key'

  return (
    <div className="ai-connections">
      <div className="ai-connections-heading">
        <h4><AiRoleHeading provider={LOCAL_AIS[0]} plural /></h4>
        <IconButton variant="ghost" size="compact" label="Check again" icon={<RefreshCw />}
          onClick={refresh} disabled={checking} />
      </div>
      {LOCAL_AIS.map(id => {
        const { account, help } = TOOLS[id]
        const paused = !!harnesses?.[id]?.paused
        const custom = customCommand(id, commands)
        const { result, pending, stopping, attempted } = state[id] ?? {}
        let status = account + ' account'
        let action: ReactNode
        let needsHelp = false
        let available = false
        if (pending && pending !== 'status') {
          status = stopping ? 'Stopping…' : pending === 'login' ? 'Continue in your browser.'
            : pending === 'update' ? 'Updating…' : 'Installing…'
          needsHelp = pending === 'login' && !stopping
          action = <Button size="compact" onClick={() => void stopSetup(id)} disabled={stopping}>Cancel</Button>
        } else if (paused || custom || result === 'ready') {
          available = !paused
          if (custom) status = 'Custom setup'
          if (props.mode === 'settings' || paused) action = <AgentAccessButton id={id} paused={paused} custom={custom} />
        } else if (pending || !result) {
          action = <Button size="compact" disabled>Checking…</Button>
        } else if (result === 'missing') {
          action = <Button size="compact" onClick={() => void checkAi(id, 'install')}>Install</Button>
        } else if (result === 'signed-out') {
          action = <Button size="compact" onClick={() => void checkAi(id, 'login')}>Sign in</Button>
        } else {
          needsHelp = result !== 'still-running'
          available = result === 'unknown'
          status = result === 'installed' ? 'Installed. Reopen Eido to finish.'
            : result === 'timeout' ? 'This took too long.'
              : result === 'still-running' ? 'This may still be running. Restart your computer to stop it.'
                : result === 'cancelled' ? 'Setup cancelled.'
                  : result === 'failed' && attempted === 'install' ? 'Install manually, then check again.'
                    : result === 'failed' && attempted === 'login' ? 'Sign-in didn’t finish.'
                      : 'Couldn’t check sign-in.'
          action = <Button size="compact" onClick={() => void checkAi(id)}>Retry</Button>
        }

        const detail = <>{status}
          {needsHelp && <> <a className="settings-signup-link" href={help} target="_blank" rel="noreferrer"
            onClick={e => { e.preventDefault(); window.open(help, '_blank', 'noopener,noreferrer') }}>Setup help</a></>}
        </>
        return <ConnectionRow key={id} provider={id} list={props} detail={detail}
          available={available} action={action} />
      })}
      <div className="ai-connections-heading">
        <h4><AiRoleHeading provider="openrouter" plural /></h4>
      </div>
      <ConnectionRow provider="openrouter" list={props} available={props.hasKey} configured={props.hasKey || locked}
        detail={locked ? 'Key unavailable' : undefined}
        action={props.mode === 'settings' ? (
          <Button size="compact" aria-controls={keyPanel} aria-expanded={editKey} onClick={() => setEditKey(!editKey)}>
            {editKey ? 'Close editor' : keyAction}
          </Button>
        ) : !props.hasKey && (
          <Button size="compact" onClick={props.manageKey}>{keyAction}</Button>
        )}
      >
        {props.mode === 'settings' && (
          <div id={keyPanel} hidden={!editKey} className="ai-key-editor">{editKey && props.keyEditor}</div>
        )}
      </ConnectionRow>
    </div>
  )
}

export function ToolUpdateRow({ id }: { id: LocalHarnessId }) {
  const harnesses = useGraph(s => s.settings.harnesses)
  const { result, pending, stopping, updated } = useAiConnectionState()[id] ?? {}
  const installed = result === 'ready' || result === 'signed-out' || result === 'unknown'
  if (!hasAiSetup() || !installed || harnesses?.[id]?.paused || customCommand(id, harnesses)) return null
  const name = toolName(id)
  const updating = pending === 'update'
  const detail = updating ? stopping ? 'Stopping…' : 'Updating. This can take a few minutes.'
    : updated === 'ready' ? 'Update finished.'
      : updated === 'unchanged' ? `${name} did not change. If a model is still missing, run “${DEFAULT_LOCAL_HARNESS_SETTINGS[id].command} update” in a terminal.`
      : updated === 'still-running' ? 'This may still be running. Restart your computer to stop it.'
        : updated ? `Couldn’t update. Run “${DEFAULT_LOCAL_HARNESS_SETTINGS[id].command} update” in a terminal.`
          : `This list comes from ${name}. A newer version can add models.`
  return (
    <div className="settings-row">
      <div>
        <span className="t-ui">Missing a model?</span>
        <p className="settings-help t-hint" role="status">{detail}</p>
      </div>
      {updating
        ? <Button size="compact" onClick={() => void stopSetup(id)} disabled={stopping}>Cancel</Button>
        : <Button size="compact" onClick={() => void checkAi(id, 'update')} disabled={!!pending}>{'Update ' + name}</Button>}
    </div>
  )
}

export function AiSetupDialog({ askId, onClose, onRun, fromResult }: {
  askId: string
  onClose: () => void
  onRun?: (provider: AiProvider) => void
  fromResult?: boolean
}) {
  const settings = useGraph(s => s.settings)
  const hasKey = !!settings.apiKey.trim()
  const [ideaId] = useState(() => useGraph.getState().currentIdeaId)
  const [problem, setProblem] = useState(false)
  const choose = (provider: AiProvider) => {
    const store = useGraph.getState()
    const card = store.graph().cardById(askId)
    if (!card || store.currentIdeaId !== ideaId || card.kind !== 'askAi') return onClose()
    if (cardAiProvider(card, store.settings) !== provider) store.setCardProvider(askId, provider)
    const updated = useGraph.getState()
    const selected = updated.graph().cardById(askId)
    if (!selected || cardAiProvider(selected, updated.settings) !== provider) return setProblem(true)
    if (!updated.apiKeyLocked && needsAiSetup(updated.settings.provider ?? 'openrouter', updated.settings)) {
      updated.setProvider(provider)
    }
    onClose()
    onRun?.(provider)
  }

  return (
    <ModalShell open title="Choose an AI" className="ai-setup" initialFocus="surface"
      subtitle={onRun ? 'Send shares your message and connected Cards. Account limits and charges apply.'
        : 'Your account’s limits and charges apply.'}
      dismissOnBackdrop onDismiss={onClose}>
      <AiConnectionList mode={onRun ? 'run' : 'choose'} choose={choose} hasKey={hasKey}
        manageKey={() => { onClose(); useGraph.getState().setKeyPromptOpen(true) }} />
      {fromResult && <p className="ai-setup-note t-hint">This changes the AI for the original Ask and its replies.</p>}
      {problem && <p role="alert" className="t-hint">Couldn’t update this Card. Close setup and try again.</p>}
    </ModalShell>
  )
}
