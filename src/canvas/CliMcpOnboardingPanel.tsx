import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { writeTextToClipboard } from '../shared/clipboardText'
import {
  createBrowserFallbackCliMcpSnapshot,
  formatAntigravityConnectCommand,
  formatClaudeCodeConnectCommand,
  formatCodexConnectCommand,
  formatGenericMcpJsonConfig,
  getEidoCliMcpBridge,
  type ConnectableExternalClientId,
  type EidoCliMcpActionResult,
  type EidoCliMcpBridge,
  type EidoCliMcpSetupSnapshot,
  type EidoCliMcpTestResult,
  type ExternalAiClientId,
} from '../shared/eidoCliMcpContract'
import {
  cliMcpConnectLabel,
  cliMcpMissingClientHint,
  cliMcpReadyLabel,
  cliMcpTestLabel,
  words,
} from '../shared/words'
import { Button, Chip, IconButton, Segmented, StateWord, Tooltip } from '../ui/primitives'

const clientNames = {
  'claude-code': words.aiProviderClaudeCode,
  codex: words.cliMcpCodex,
  antigravity: words.cliMcpAntigravity,
  cursor: words.cliMcpCursor,
  'other-mcp': words.cliMcpOther,
} satisfies Record<ExternalAiClientId, string>

const clientOptions = (Object.keys(clientNames) as ExternalAiClientId[]).map(value => ({
  value,
  label: clientNames[value],
}))

type Action =
  | { kind: 'inspect' | 'install' }
  | { kind: 'connect'; client: ConnectableExternalClientId }
  | { kind: 'test'; client: ExternalAiClientId }
type Feedback = Action & Pick<EidoCliMcpActionResult, 'ok' | 'message'> & {
  route?: EidoCliMcpTestResult['route']
}

const failureMessages = {
  inspect: words.cliMcpInspectFailed,
  install: words.cliMcpInstallFailed,
  connect: words.cliMcpConnectFailed,
  test: words.cliMcpTestFailed,
}

function useSetup(bridge: EidoCliMcpBridge | null) {
  const [snapshot, setSnapshot] = useState<EidoCliMcpSetupSnapshot | null>(null)
  const [pending, setPending] = useState<Action | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const request = useRef(0)

  const run = useCallback(async (action: Action) => {
    const id = ++request.current
    setPending(action)
    setFeedback(null)
    try {
      if (!bridge) {
        setSnapshot(createBrowserFallbackCliMcpSnapshot())
      } else if (action.kind === 'inspect') {
        const next = await bridge.inspect()
        if (id === request.current) setSnapshot(next)
      } else if (action.kind === 'test') {
        const result = await bridge.testConnection()
        if (id !== request.current) return
        const message = result.ok ? cliMcpTestLabel(result) : result.message || words.cliMcpTestFailed
        setFeedback({ ...action, ok: result.ok, route: result.route, message })
      } else {
        const result = action.kind === 'connect'
          ? await bridge.connectClient(action.client)
          : await bridge.installCommand()
        if (id !== request.current) return
        setSnapshot(result.snapshot)
        setFeedback({ ...action, ok: result.ok, message: result.message })
      }
    } catch {
      if (id === request.current) setFeedback({ ...action, ok: false, message: failureMessages[action.kind] })
    } finally {
      if (id === request.current) setPending(null)
    }
  }, [bridge])

  useEffect(() => {
    setSnapshot(null)
    void run({ kind: 'inspect' })
    return () => { request.current++ }
  }, [run])

  return { snapshot, pending, feedback, run }
}

function commandStatus({ environment, cliState }: EidoCliMcpSetupSnapshot) {
  if (environment === 'browser') {
    return { label: words.cliMcpDesktopRequired, hint: words.cliMcpBrowserHint }
  }
  switch (cliState) {
    case 'installed': return { label: words.cliMcpInstalled }
    case 'needs-update': return { label: words.cliMcpUpdateAvailable }
    case 'not-installed': return { label: words.cliMcpNotInstalled }
    case 'conflict': return { label: words.cliMcpConflict, hint: words.cliMcpConflictHint }
    case 'dev-unavailable': return { label: words.cliMcpDevBuild, hint: words.cliMcpDevHint }
  }
}

function CopyWell({ text, label, prompt = false }: {
  text: string
  label: string
  prompt?: boolean
}) {
  const [state, setState] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle')
  const copied = state === 'copied'
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setState('idle'), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function copy() {
    setState('copying')
    const ok = await writeTextToClipboard(text).catch(() => false)
    setState(ok ? 'copied' : 'failed')
  }

  return (
    <div className="cli-mcp-well">
      {prompt ? <span className="t-prose-s">{text}</span> : <code className="t-ui">{text}</code>}
      <Tooltip content={copied ? words.copied : label}>
        <Button
          variant="ghost"
          size="compact"
          aria-label={copied ? words.copied : label}
          aria-live="polite"
          onClick={copy}
          disabled={state === 'copying'}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? words.copied : prompt ? label : words.copy}
        </Button>
      </Tooltip>
      {state === 'failed' && <span className="cli-mcp-error t-hint" role="status">{words.cliMcpCopyFailed}</span>}
    </div>
  )
}

function Step({ number, title, complete, current, controls, children }: {
  number: number
  title: string
  complete: boolean
  current: boolean
  controls?: ReactNode
  children: ReactNode
}) {
  return (
    <li className="cli-mcp-step" aria-current={current ? 'step' : undefined}>
      <span className="chain-step-dot" data-complete={complete} aria-hidden="true">
        {complete ? <Check size={13} strokeWidth={2} /> : number}
      </span>
      <div className="cli-mcp-content">
        <div className="cli-mcp-row">
          <h4>{title}</h4>
          {controls}
        </div>
        {children}
      </div>
    </li>
  )
}

function Result({ feedback }: { feedback: Feedback | null }) {
  return (
    <div className="cli-mcp-result" aria-live="polite">
      {feedback && (
        <span className={feedback.ok ? 'cli-mcp-status t-ui' : 'cli-mcp-error t-hint'}>
          {feedback.message}
        </span>
      )}
    </div>
  )
}

export function CliMcpOnboardingPanel({ cliMcpBridge, profileReview = false }: {
  cliMcpBridge?: EidoCliMcpBridge
  profileReview?: boolean
}) {
  const bridge = cliMcpBridge ?? getEidoCliMcpBridge()
  const { snapshot, pending, feedback, run } = useSetup(bridge)
  const [selected, setSelected] = useState<ExternalAiClientId>('claude-code')
  const client = selected === 'cursor' || selected === 'other-mcp' ? undefined : snapshot?.clients[selected]
  const name = clientNames[selected]
  const preview = snapshot?.environment === 'browser'
  const disabled = !bridge || preview || profileReview || pending !== null
  const installed = snapshot?.cliState === 'installed'
  const bundled = snapshot?.environment === 'packaged-desktop'
    && snapshot.cliState === 'not-installed' && snapshot.cliInvokeCommand !== 'eido'
  const updating = snapshot?.cliState === 'needs-update'
  const connected = client?.connected === true
  const test = feedback?.kind === 'test' && feedback.client === selected ? feedback : null
  const verified = test?.ok === true
  const usingBundle = bundled && (!snapshot.canInstallCommand || connected || (!client && verified))
  const commandReady = installed || usingBundle
  const ready = commandReady && (connected || (!client && verified)) && test?.ok !== false
  const status = snapshot && commandStatus(snapshot)
  const checking = pending?.kind === 'inspect'
  const live = test ? test.route === 'active-owner' : snapshot?.liveGatewayReady === true
  const summary = preview ? words.cliMcpPreview
    : test?.ok === false ? words.cliMcpCheckSetup
    : ready ? (client ? cliMcpReadyLabel(name, live) : words.cliMcpServerReady)
    : commandReady || connected ? words.cliMcpOneStep : words.cliMcpTwoSteps

  const canTest = connected || (!client && snapshot?.liveGatewayReady)
  const next = !commandReady ? 1 : !canTest ? 2 : !verified ? 3 : null
  const primary = disabled ? null : next
  const command = snapshot?.cliInvokeCommand ?? ''
  const platform = snapshot?.platform ?? 'unknown'
  const snippet = selected === 'claude-code' ? formatClaudeCodeConnectCommand(command, platform)
    : selected === 'codex' ? formatCodexConnectCommand(command, platform)
    : selected === 'antigravity' ? formatAntigravityConnectCommand((installed && snapshot.cliCommandPath) || command, platform)
    : formatGenericMcpJsonConfig(command)
  const connection = feedback?.kind === 'connect' && feedback.client === selected ? feedback : null
  const replaces = selected === 'antigravity' && (connected || !!client?.detail || connection?.ok === false)

  return (
    <div className="cli-mcp">
      <div className="cli-mcp-row">
        <div aria-live="polite">
          {checking ? <StateWord tone="running">{words.cliMcpChecking}</StateWord>
            : feedback?.kind === 'inspect' ? <span className="cli-mcp-error t-hint">{feedback.message}</span>
            : snapshot && <span className="cli-mcp-status t-ui" data-ready={ready}>{summary}</span>}
        </div>
        <IconButton
          variant="ghost"
          label={words.cliMcpRefresh}
          icon={<RefreshCw aria-hidden="true" />}
          disabled={!bridge || pending !== null}
          aria-busy={checking}
          onClick={() => run({ kind: 'inspect' })}
        />
      </div>
      {profileReview && <p className="settings-help t-hint">{words.cliMcpReview}</p>}
      {snapshot && status && (
        <ol className="cli-mcp-steps">
          <Step
            number={1}
            title={usingBundle ? words.cliMcpBundledTitle : words.cliMcpInstallTitle}
            complete={commandReady}
            current={next === 1}
            controls={(
              <>
                <span aria-live="polite">
                  <Chip tone={commandReady ? 'go' : preview ? 'neutral' : 'attention'} className="cli-mcp-status">
                    {usingBundle ? words.cliMcpBundled : status.label}
                  </Chip>
                </span>
                {snapshot.canInstallCommand && !installed && snapshot.cliState !== 'conflict' && (
                  <Button
                    variant={primary === 1 ? 'primary' : 'quiet'}
                    disabled={disabled}
                    onClick={() => run({ kind: 'install' })}
                  >
                    {pending?.kind === 'install'
                      ? <StateWord tone="running">{updating ? words.cliMcpUpdating : words.cliMcpInstalling}</StateWord>
                      : updating ? words.cliMcpUpdate : words.cliMcpInstall}
                  </Button>
                )}
              </>
            )}
          >
            <span className="t-hint">{usingBundle ? words.cliMcpBundledHint : words.cliMcpInstallHint}</span>
            {status.hint && <span className="t-hint">{status.hint}</span>}
            <Result feedback={feedback?.kind === 'install' ? feedback : null} />
          </Step>

          <Step
            number={2}
            title={words.cliMcpConnectTitle}
            complete={connected}
            current={next === 2}
            controls={connected && <Chip tone="go" className="cli-mcp-status">{words.cliMcpConnected}</Chip>}
          >
            <div className="cli-mcp-row">
              <Segmented<ExternalAiClientId>
                ariaLabel={words.cliMcpConnectTitle}
                options={clientOptions}
                value={selected}
                onValueChange={setSelected}
              />
              {client?.installed && (
                <Button
                  variant={primary === 2 && !connected ? 'primary' : 'ghost'}
                  disabled={disabled}
                  onClick={() => run({ kind: 'connect', client: client.id })}
                >
                  {pending?.kind === 'connect' && pending.client === selected
                    ? <StateWord tone="running">{words.cliMcpConnecting}</StateWord>
                    : connected ? words.cliMcpReconnect : cliMcpConnectLabel(name)}
                </Button>
              )}
            </div>
            {client && !client.installed && !preview && (
              <span className="t-hint">
                {cliMcpMissingClientHint(client.id === 'antigravity' ? words.cliMcpAntigravityCli : name)}
              </span>
            )}
            {client?.detail && <span className="t-hint" role="status">{client.detail}</span>}
            {!client && (
              <span className="t-hint">{selected === 'cursor' ? words.cliMcpCursorHint : words.cliMcpOtherHint}</span>
            )}
            <Result feedback={connection} />
            {replaces && <span className="t-hint" role="status">{words.cliMcpAntigravityReplaces}</span>}
            {client && platform === 'win32' && <span className="t-hint">{words.cliMcpPowerShell}</span>}
            <CopyWell
              key={selected + snippet}
              text={snippet}
              label={client ? words.cliMcpCopyCommand : words.cliMcpCopyJson}
            />
          </Step>

          <Step
            number={3}
            title={words.cliMcpTestTitle}
            complete={verified}
            current={next === 3}
            controls={(
              <Button
                variant={primary === 3 ? 'primary' : 'quiet'}
                onClick={() => run({ kind: 'test', client: selected })}
                disabled={disabled}
              >
                {pending?.kind === 'test' && pending.client === selected
                  ? <StateWord tone="running">{words.cliMcpTesting}</StateWord> : words.cliMcpTest}
              </Button>
            )}
          >
            <Result feedback={test} />
            <h5>{words.cliMcpTryPrompt}</h5>
            <CopyWell text={words.cliMcpPrompt} label={words.cliMcpCopyPrompt} prompt />
          </Step>
        </ol>
      )}
    </div>
  )
}
