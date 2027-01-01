import { Fragment, useEffect, useId, useRef, useState } from 'react'
import {
  Bot,
  ChevronDown,
  LayoutDashboard,
  Activity,
  Plug,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useGraph } from '../graph/store'
import {
  DEFAULT_CHAIN_CONFIRM_THRESHOLD,
  DEFAULT_COMPACTION_MODE,
  type CompactionMode,
} from '../graph/types'
import {
  DEFAULT_MODEL,
  DEFAULT_MODEL_SLUGS,
  cleanModelSlug,
  isOpenRouterSlug,
} from '../brain/models'
import { ensureOpenRouterCatalogFresh } from '../brain/openRouterCatalog'
import { OpenRouterModelList } from '../ui/OpenRouterModelList'
import { reasoningOptionsFor, selectedReasoningOption } from '../ui/reasoningOptions'
import { normalizeRecommendedModelCatalog } from '../ui/recommendedModelCatalog'
import {
  AI_PROVIDERS,
  DEFAULT_HARNESS_MODELS,
  DEFAULT_LOCAL_HARNESS_SETTINGS,
  isLocalHarness,
  type AiProvider,
  type LocalHarnessSettingsMap,
  type ProviderModelSettingsMap,
} from '../brain/aiProviderTypes'
import { cliModelChoices, loadCliModels, useCliModels } from '../brain/cliModels'
import type { EidoCliMcpBridge } from '../shared/eidoCliMcpContract'
import { isProfileReviewExecution } from '../shared/profileReviewPolicy'
import { useUnsavedChange, useUnsentText } from '../shared/useUnsentText'
import { chainConfirmHint, words } from '../shared/words'

const LINKUP_SIGNUP = 'https://www.linkup.so/'
const OPENROUTER_SIGNUP = 'https://openrouter.ai/'

function KeySignupLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      className="settings-signup-link"
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        event.preventDefault()
        window.open(href, '_blank', 'noopener,noreferrer')
      }}
    >
      {children}
    </a>
  )
}
import { ModalShell, useModalChrome } from '../ui/overlays'
import {
  setOpenRouterWebSearchReminderDismissed,
  useOpenRouterWebSearchReminderDismissed,
} from '../ui/openRouterWebSearchReminder'
import {
  Button,
  IconButton,
  Segmented,
  Stepper,
  Toggle,
  type SegmentedOption,
} from '../ui/primitives'
import type { ThemePreference } from '../ui/theme'
import { setThemePreference, useThemePreference } from '../ui/themeStore'
import {
  setRendererCountersEnabled,
  useRendererCountersEnabled,
} from '../ui/rendererCountersPreference'
import { setWireRecordEnabled, useWireRecordEnabled } from '../ui/wireRecordPreference'
import { CliMcpOnboardingPanel } from './CliMcpOnboardingPanel'
import { WireRecordPanel } from './WireRecordPanel'
import { AiConnectionList, toolName, ToolUpdateRow } from './AiConnections'
import { AiRoleHeading, AiRoleIcon, aiRoleLabel } from './AiIdentity'
import { customCommand, hasAiSetup, LOCAL_AIS, useAiConnectionState } from './aiConnectionStatus'

const THEME_OPTIONS: readonly SegmentedOption<ThemePreference>[] = [
  { value: 'light', label: words.themeLight },
  { value: 'dark', label: words.themeDark },
  { value: 'system', label: words.themeMatchSystem },
]

const COMPACTION_OPTIONS: { mode: CompactionMode; label: string; hint: string }[] = [
  { mode: 'never', label: words.compactionNever, hint: words.compactionNeverHint },
  { mode: 'when-needed', label: words.compactionWhenNeeded, hint: words.compactionWhenNeededHint },
  { mode: 'eager', label: words.compactionEager, hint: words.compactionEagerHint },
]

const PROVIDER_PRESENTATION: Readonly<Record<AiProvider, {
  label: string
  accessHint: string | null
}>> = {
  openrouter: {
    label: words.aiProviderOpenRouter,
    accessHint: null,
  },
  'claude-code': {
    label: words.aiProviderClaudeCode,
    accessHint: words.localHarnessAccessClaudeCode,
  },
  codex: {
    label: words.aiProviderCodex,
    accessHint: words.localHarnessAccessCodex,
  },
  antigravity: {
    label: words.aiProviderAntigravity,
    accessHint: words.localHarnessAccessAntigravity,
  },
}

const PROVIDER_OPTIONS: readonly SegmentedOption<AiProvider>[] = AI_PROVIDERS.map((provider) => ({
  value: provider,
  label: PROVIDER_PRESENTATION[provider].label,
}))

function initialProviderModels(settings: Readonly<{
  provider?: AiProvider
  providerModels?: ProviderModelSettingsMap
  model: string
  models: readonly string[]
}>): ProviderModelSettingsMap {
  const activeProvider = settings.provider ?? 'openrouter'
  const defaults = Object.fromEntries(AI_PROVIDERS.map((candidate) => {
    const models = candidate === 'openrouter'
      ? [...DEFAULT_MODEL_SLUGS]
      : [...DEFAULT_HARNESS_MODELS[candidate]]
    return [candidate, { model: models[0] ?? DEFAULT_MODEL, models }]
  })) as unknown as ProviderModelSettingsMap
  return {
    ...defaults,
    ...settings.providerModels,
    [activeProvider]: {
      model: settings.model,
      models: [...settings.models],
    },
  } as ProviderModelSettingsMap
}

function initialHarnessCommands(
  harnesses: LocalHarnessSettingsMap | undefined,
): LocalHarnessSettingsMap {
  return Object.fromEntries(AI_PROVIDERS.slice(1).map((provider) => [provider, {
    command: harnesses?.[provider as keyof LocalHarnessSettingsMap]?.command
      ?? DEFAULT_LOCAL_HARNESS_SETTINGS[provider as keyof LocalHarnessSettingsMap].command,
  }])) as LocalHarnessSettingsMap
}

export type SettingsCategory = 'general' | 'ai' | 'connect' | 'board' | 'diagnostics'

const CATEGORY_HEADINGS = {
  general: {
    id: 'settings-general-title',
    title: words.settingsGeneralTitle,
    subtitle: words.settingsGeneralSubtitle,
  },
  ai: {
    id: 'settings-ai-title',
    title: words.settingsAiNav,
    subtitle: words.settingsAiSubtitle,
  },
  connect: {
    id: 'settings-connect-title',
    title: words.settingsConnectNav,
    subtitle: words.settingsConnectSubtitle,
  },
  board: {
    id: 'settings-board-title',
    title: words.settingsBoardTitle,
    subtitle: words.settingsBoardSubtitle,
  },
  diagnostics: {
    id: 'settings-diagnostics-title',
    title: words.settingsDiagnosticsTitle,
    subtitle: words.settingsDiagnosticsSubtitle,
  },
}

const CATEGORIES: Array<{
  id: SettingsCategory
  label: string
  icon: LucideIcon
}> = [
  {
    id: 'general',
    label: words.settingsGeneralNav,
    icon: SlidersHorizontal,
  },
  {
    id: 'ai',
    label: words.settingsAiNav,
    icon: Bot,
  },
  {
    id: 'connect',
    label: words.settingsConnectNav,
    icon: Plug,
  },
  {
    id: 'board',
    label: words.settingsBoardNav,
    icon: LayoutDashboard,
  },
  {
    id: 'diagnostics',
    label: words.settingsDiagnosticsNav,
    icon: Activity,
  },
]

function SettingsTitle() {
  const { titleId, title } = useModalChrome()
  return <h2 id={titleId} className="settings-nav__title t-display">{title}</h2>
}

function SettingsPanelHeader({ activeHeading }: { activeHeading: { id: string; title: string; subtitle: string } }) {
  const { closeLabel, requestClose } = useModalChrome()
  return (
    <div className="settings-panel-header">
      <div>
        <h3 id={activeHeading.id} className="t-title">{activeHeading.title}</h3>
        <p className="settings-panel-header__subtitle t-hint">{activeHeading.subtitle}</p>
      </div>
      <IconButton
        variant="ghost"
        label={closeLabel}
        icon={<X aria-hidden="true" />}
        onClick={requestClose}
      />
    </div>
  )
}

export function SettingsModal({
  onClose,
  initialCategory = 'general',
  cliMcpBridge,
}: Readonly<{
  onClose: () => void
  cliMcpBridge?: EidoCliMcpBridge
  initialCategory?: SettingsCategory
}>) {
  const profileReview = isProfileReviewExecution()
  const setup = hasAiSetup()
  const intent = useGraph(s => s.settingsIntent)
  const showKey = intent === 'keys'
  const keyInputRef = useRef<HTMLInputElement>(null)
  const themePreference = useThemePreference()
  const rendererCountersEnabled = useRendererCountersEnabled()
  const wireRecordEnabled = useWireRecordEnabled()
  const openRouterWebSearchReminderDismissed = useOpenRouterWebSearchReminderDismissed()
  const storageStatus = useGraph((s) => s.storageStatus)
  const storageHint = storageStatus?.backend === 'browser'
    ? storageStatus.warning || words.settingsStorageBrowserHint
    : storageStatus?.dataFile || words.settingsStorageDiskHint
  const settings = useGraph((s) => s.settings)
  const apiKeyLocked = useGraph((s) => s.apiKeyLocked)
  const linkupKeyLocked = useGraph((s) => s.linkupKeyLocked)
  const setApiKey = useGraph((s) => s.setApiKey)
  const setLinkupKey = useGraph((s) => s.setLinkupKey)
  const setProvider = useGraph((s) => s.setProvider)
  const setOpenRouterModel = useGraph((s) => s.setOpenRouterModel)
  const setRecommendedModelCatalog = useGraph((s) => s.setRecommendedModelCatalog)
  const setHarnessCommand = useGraph((s) => s.setHarnessCommand)
  const setSystemPrompt = useGraph((s) => s.setSystemPrompt)
  const setReasoningEffort = useGraph((s) => s.setReasoningEffort)
  const setChainConfirmThreshold = useGraph((s) => s.setChainConfirmThreshold)
  const setCompactionMode = useGraph((s) => s.setCompactionMode)

  const compactionHeadingId = useId()
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>(
    setup && intent === 'general' ? 'general' : initialCategory,
  )
  const activeHeading = CATEGORY_HEADINGS[activeCategory]
  const [keyDraft, setKeyDraft] = useState<string>()
  const [linkupKeyDraft, setLinkupKeyDraft] = useState<string>()
  const savedApiKeyRef = useRef('')
  const savedLinkupKeyRef = useRef('')
  const [systemPrompt, setSystemPromptDraft] = useState(settings.systemPrompt ?? '')
  const [newModel, setNewModel] = useState('')
  const [modelAddInvalid, setModelAddInvalid] = useState(false)
  const [modelsFor, setModelsFor] = useState<AiProvider>()
  const [provider, setProviderDraft] = useState<AiProvider>(settings.provider ?? 'openrouter')
  const [providerModels, setProviderModelsDraft] = useState<ProviderModelSettingsMap>(
    () => initialProviderModels(settings),
  )
  const [harnessCommands, setHarnessCommandsDraft] = useState<LocalHarnessSettingsMap>(
    () => initialHarnessCommands(settings.harnesses),
  )
  const savedCommands = initialHarnessCommands(settings.harnesses)
  const promptChanged = systemPrompt !== (settings.systemPrompt ?? '')
  const changedCommands = LOCAL_AIS.map((id) => harnessCommands[id].command.trim())
    .filter((command, index) => command !== savedCommands[LOCAL_AIS[index]].command.trim())
  useUnsentText([promptChanged ? systemPrompt : '', newModel, ...changedCommands])
  useUnsavedChange(promptChanged || changedCommands.length > 0
    || (keyDraft ?? settings.apiKey).trim() !== settings.apiKey.trim()
    || (linkupKeyDraft ?? settings.linkupKey ?? '').trim() !== (settings.linkupKey ?? '').trim())
  const [open, setOpen] = useState(true)
  const [saveFailed, setSaveFailed] = useState(false)
  const closingRef = useRef(false)
  const panelRef = useRef<HTMLElement>(null)

  const chainConfirmThreshold = settings.chainConfirmThreshold ?? DEFAULT_CHAIN_CONFIRM_THRESHOLD
  const compactionMode = settings.compactionMode ?? DEFAULT_COMPACTION_MODE
  const modelsProvider = setup ? modelsFor ?? provider : provider
  const selectedModels = providerModels[modelsProvider]
  const cliModels = useCliModels()
  const recommendedModels = settings.recommendedModelCatalog ?? DEFAULT_MODEL_SLUGS

  const hasConfiguredOpenRouterKey = Boolean(settings.apiKey.trim())

  useEffect(() => {
    if (activeCategory !== 'ai' || profileReview) return
    if (isLocalHarness(modelsProvider)) { void loadCliModels(modelsProvider); return }
    if (!hasConfiguredOpenRouterKey) return
    void ensureOpenRouterCatalogFresh()
  }, [activeCategory, modelsProvider, profileReview, hasConfiguredOpenRouterKey])

  const saveHarnessCommands = () => {
    for (const harness of Object.keys(harnessCommands) as Array<keyof LocalHarnessSettingsMap>) {
      setHarnessCommand(harness, harnessCommands[harness].command.trim())
    }
  }

  const addModelSlug = (rawInput: string) => {
    if (profileReview) return
    const slug = cleanModelSlug(rawInput)
    if (!slug) return
    if (modelsProvider === 'openrouter' && !isOpenRouterSlug(slug)) {
      setModelAddInvalid(true)
      return
    }
    setModelAddInvalid(false)
    const selection = providerModels[modelsProvider]
    const catalog = modelsProvider === 'openrouter'
      ? settings.recommendedModelCatalog ?? DEFAULT_MODEL_SLUGS
      : selection.models
    if (catalog.includes(slug)) return
    const nextCatalog = modelsProvider === 'openrouter' ? [...catalog, slug] : catalog
    const nextModels = modelsProvider === 'openrouter'
      ? normalizeRecommendedModelCatalog([...nextCatalog, selection.model])
      : [...selection.models, slug]
    const next = {
      ...providerModels,
      [modelsProvider]: {
        ...selection,
        models: nextModels,
      },
    } as ProviderModelSettingsMap
    setProviderModelsDraft(next)
    if (modelsProvider === 'openrouter') {
      setRecommendedModelCatalog(nextCatalog)
    }
    setNewModel('')
  }

  const onAdd = () => addModelSlug(newModel)

  const onRemove = (modelKey: string) => {
    if (profileReview || modelsProvider !== 'openrouter') return
    const selection = providerModels.openrouter
    const catalog = settings.recommendedModelCatalog ?? DEFAULT_MODEL_SLUGS
    const models = catalog.filter((candidate) => candidate !== modelKey)
    if (models.length === 0) return
    const selected = selection.model === modelKey
    const nextSelected = selected ? models[0]! : selection.model
    const runtimeModels = normalizeRecommendedModelCatalog([...models, nextSelected])
    const next = {
      ...providerModels,
      openrouter: { ...selection, model: nextSelected, models: runtimeModels },
    } as ProviderModelSettingsMap

    if (selected) setOpenRouterModel(nextSelected)
    setRecommendedModelCatalog(models)
    setProviderModelsDraft(next)

  }

  const saveKeys = async () => {
    const apiKey = keyDraft?.trim()
    if (apiKey !== undefined && apiKey !== savedApiKeyRef.current) {
      await setApiKey(apiKey)
      savedApiKeyRef.current = apiKey
    }
    const linkupKey = linkupKeyDraft?.trim()
    if (linkupKey !== undefined && linkupKey !== savedLinkupKeyRef.current) {
      await setLinkupKey(linkupKey)
      savedLinkupKeyRef.current = linkupKey
    }
  }

  const saveAndClose = async (action: 'done' | 'dismiss') => {
    if (closingRef.current) return
    closingRef.current = true
    try {
      if (!profileReview) {
        if (!saveFailed || action === 'done') await saveKeys()
        saveHarnessCommands()
        const saved = useGraph.getState().settings
        const savedKey = saved.apiKey.trim()
        const keepDefault = setup && provider === 'openrouter'
          && (!savedKey || (keyDraft !== undefined && keyDraft.trim() !== savedKey))
        setProvider(keepDefault ? (saved.provider ?? 'openrouter') : provider, providerModels)
      }
      setSystemPrompt(systemPrompt)
      setSaveFailed(false)
      setOpen(false)
    } catch {
      setSaveFailed(true)
      closingRef.current = false
    }
  }

  const openRouterKey = (
    <div className="settings-field-block">
      {!setup && <p className="settings-vendor">{words.apiKeyVendor}</p>}
      <input
        id="settings-api-key"
        ref={keyInputRef}
        autoFocus={setup}
        className="e-field"
        type="password"
        aria-label={words.apiKeyLabel}
        placeholder={words.keyPlaceholder}
        value={keyDraft ?? settings.apiKey}
        onChange={(event) => {
          if (keyDraft === undefined) savedApiKeyRef.current = settings.apiKey.trim()
          setKeyDraft(event.target.value)
        }}
        autoComplete="off"
        disabled={profileReview}
      />
      <p className="settings-help t-hint">
        {words.apiKeyHint}{' '}
        <KeySignupLink href={OPENROUTER_SIGNUP}>{words.apiKeyGet}</KeySignupLink>
      </p>
      <p className="settings-help t-hint">{words.apiKeyStorageHint}</p>
      {apiKeyLocked ? (
        <p className="settings-help t-hint" role="status">
          {words.apiKeyLockedNotice}
        </p>
      ) : null}
    </div>
  )

  return (
    <ModalShell
      open={open}
      title={words.settings}
      dismissOnBackdrop
      closeLabel={words.settingsClose}
      chrome="none"
      className="settings-modal"
      initialFocusRef={setup ? keyInputRef : undefined}
      onDismiss={() => saveAndClose('dismiss')}
      onExitComplete={onClose}
      footer={(
        <>
          {saveFailed && (
            <p className="t-hint settings-save-error" role="alert">{words.settingsSaveFailed}</p>
          )}
          <Button variant={activeCategory === 'connect' ? 'quiet' : 'primary'} onClick={() => saveAndClose('done')}>
            {words.settingsSaveAndClose}
          </Button>
        </>
      )}
    >
      <div className="settings-shell">
        <nav className="settings-nav" aria-label={words.settingsCategoriesLabel}>
          <SettingsTitle />
          {CATEGORIES.map((category) => {
            const Icon = category.icon
            const active = activeCategory === category.id
            return (
              <Fragment key={category.id}>
                {category.id === 'diagnostics' && (
                  <div className="settings-nav__divider" aria-hidden="true" />
                )}
                <button
                  type="button"
                  className={active ? 'active' : ''}
                  aria-label={category.label}
                  aria-pressed={active}
                  onClick={() => {
                    setActiveCategory(category.id)
                    if (panelRef.current) panelRef.current.scrollTop = 0
                  }}
                >
                  <Icon aria-hidden="true" />
                  <strong className="t-ui">{category.label}</strong>
                </button>
              </Fragment>
            )
          })}
        </nav>

        <div className="settings-panel-region">
          <SettingsPanelHeader activeHeading={setup && activeCategory === 'ai'
            ? { ...activeHeading, subtitle: 'Choose the AI for new Cards on this Board.' }
            : activeHeading} />
          <main ref={panelRef} className="settings-panel">
            {activeCategory === 'general' && (
              <section className="settings-category" aria-labelledby={activeHeading.id}>
                <div className="settings-section">
                  <div className="settings-section-head">
                    <h4>{words.settingsAppearanceTitle}</h4>
                  </div>
                  <div className="settings-row">
                    <div>
                      <span className="t-ui">{words.themeLabel}</span>
                      <p className="settings-help t-hint">{words.themeHint}</p>
                    </div>
                    <Segmented
                      className="settings-theme-picker"
                      ariaLabel={words.themeLabel}
                      value={themePreference}
                      options={THEME_OPTIONS}
                      onValueChange={setThemePreference}
                    />
                  </div>
                </div>

                <div className="settings-section">
                  <div className="settings-section-head">
                    <h4>{words.settingsStorageTitle}</h4>
                  </div>
                  <div className="settings-row">
                    <div>
                      <span className="t-ui">{words.settingsStorageLabel}</span>
                      <p className="settings-help t-hint">{storageHint}</p>
                    </div>
                    <span className="settings-row__value t-micro">
                      {storageStatus?.backend === 'browser'
                        ? words.settingsStorageBrowserValue
                        : words.settingsStorageLocalValue}
                    </span>
                  </div>
                </div>
              </section>
            )}

            {activeCategory === 'ai' && (
              <section className="settings-category" aria-labelledby={activeHeading.id}>
                {setup ? (
                  <AiConnectionList
                    mode="settings" defaultProvider={provider} commands={harnessCommands}
                    hasKey={Boolean((keyDraft ?? settings.apiKey).trim())}
                    onDefault={next => {
                      setProviderDraft(next)
                      setNewModel('')
                      setModelAddInvalid(false)
                    }}
                    keyEditor={openRouterKey} showKey={showKey}
                  />
                ) : (
                <div className="settings-section">
                  <div className="settings-section-head">
                    <h4>Default AI</h4>
                    <AiRoleHeading provider={provider} />
                  </div>
                  <div className="settings-provider-grid">
                    {PROVIDER_OPTIONS.map((option) => (
                      <label
                        key={option.value}
                        className={`settings-provider-card ${provider === option.value ? 'active' : ''}`}
                      >
                        <input
                          type="radio"
                          name="ai-provider"
                          aria-description={aiRoleLabel(option.value)}
                          value={option.value}
                          checked={provider === option.value}
                          onChange={() => {
                            const nextProvider = option.value
                            setProviderDraft(nextProvider)
                            setNewModel('')
                            setModelAddInvalid(false)
                          }}
                          disabled={profileReview}
                        />
                        <span className="t-ui">{option.label}</span>
                        <AiRoleIcon provider={option.value} />
                      </label>
                    ))}
                  </div>
                </div>
                )}

                {!setup && (
                  <div className="settings-section">
                    <div className="settings-section-head">
                      <h4>
                        {provider === 'openrouter' ? words.settingsModelAccessTitle : words.settingsHarnessAccessTitle}
                      </h4>
                      {provider !== 'openrouter' && (
                        <p className="settings-section-hint t-hint">{words.localHarnessLoginHint}</p>
                      )}
                    </div>
                    {provider === 'openrouter' ? (
                      openRouterKey
                    ) : (
                      <div className="settings-field-block">
                        <label className="t-ui" htmlFor="settings-harness-command">{words.localHarnessCommandLabel}</label>
                        <input
                          id="settings-harness-command"
                          className="e-field"
                          type="text"
                          value={harnessCommands[provider].command}
                          onChange={(event) => {
                            const command = event.target.value
                            setHarnessCommandsDraft((current) => ({
                              ...current,
                              [provider]: { command },
                            }) as LocalHarnessSettingsMap)
                          }}
                          autoComplete="off"
                          disabled={profileReview}
                        />
                        <p className="settings-help t-hint">{words.localHarnessCommandHint}</p>
                        <p className="settings-help t-hint">{PROVIDER_PRESENTATION[provider].accessHint}</p>
                        <p className="settings-help t-hint">{words.localHarnessHistoryHint}</p>
                      </div>
                    )}
                  </div>
                )}

                <SettingsDisclosure enabled={setup} title={words.settingsWebSearchTitle}>
                {(setup || provider === 'openrouter') && (
                  <div className="settings-section">
                    <div className="settings-section-head">
                      {!setup && <h4>{words.settingsWebSearchTitle}</h4>}
                      <p className="settings-section-hint t-hint">{words.settingsWebSearchHint}</p>
                    </div>
                    <div className="settings-field-block">
                      <p className="settings-vendor">{words.linkupKeyVendor}</p>
                      <input
                        id="settings-linkup-key"
                        className="e-field"
                        type="password"
                        aria-label={words.linkupKeyLabel}
                        placeholder={words.linkupKeyPlaceholder}
                        value={linkupKeyDraft ?? settings.linkupKey ?? ''}
                        onChange={(event) => {
                          if (linkupKeyDraft === undefined) {
                            savedLinkupKeyRef.current = (settings.linkupKey ?? '').trim()
                          }
                          setLinkupKeyDraft(event.target.value)
                        }}
                        autoComplete="off"
                        disabled={profileReview}
                      />
                      <p className="settings-help t-hint">
                        {words.linkupKeyHint}{' '}
                        <KeySignupLink href={LINKUP_SIGNUP}>{words.linkupKeyGet}</KeySignupLink>
                      </p>
                      {linkupKeyLocked ? (
                        <p className="settings-help t-hint" role="status">
                          {words.linkupKeyLockedNotice}
                        </p>
                      ) : null}
                    </div>
                    <div className="settings-row settings-row--divided">
                      <div>
                        <span className="t-ui">{words.settingsWebSearchReminderLabel}</span>
                        <p className="settings-help t-hint">{words.settingsWebSearchReminderHint}</p>
                      </div>
                      <Toggle
                        label={words.settingsWebSearchReminderLabel}
                        checked={!openRouterWebSearchReminderDismissed}
                        onCheckedChange={(show) => setOpenRouterWebSearchReminderDismissed(!show)}
                      />
                    </div>
                  </div>
                )}

                </SettingsDisclosure>
                <SettingsDisclosure enabled={setup} title="Models & reasoning">
                <div className="settings-section">
                  <div className="settings-section-head">
                    {setup ? <Segmented ariaLabel={words.aiProviderLabel} value={modelsProvider} options={PROVIDER_OPTIONS}
                      onValueChange={next => { setModelsFor(next); setNewModel(''); setModelAddInvalid(false) }} />
                      : <h4>{words.models}</h4>}
                    <p className="settings-section-hint t-hint">
                      {words.modelsHint}
                    </p>
                  </div>

                  {modelsProvider === 'antigravity' ? (
                    <p className="settings-help t-hint">{words.reasoningModelOwnedAntigravity}</p>
                  ) : (
                    <div className="settings-row settings-reasoning">
                      <div>
                        <span className="t-ui">{words.reasoningEffort}</span>
                        <p className="settings-help t-hint">{words.reasoningEffortHint}</p>
                      </div>
                      <Segmented
                        className="settings-reasoning-picker"
                        ariaLabel={words.reasoningEffort}
                        value={selectedReasoningOption(modelsProvider, settings.reasoningEffort, selectedModels.model)}
                        options={reasoningOptionsFor(modelsProvider, selectedModels.model)}
                        onValueChange={next => setReasoningEffort(
                          next === selectedReasoningOption(modelsProvider, settings.reasoningEffort, selectedModels.model)
                            ? settings.reasoningEffort : next,
                        )}
                      />
                    </div>
                  )}
                  {modelsProvider === 'openrouter' ? (
                    <OpenRouterModelList
                      mode="settings"
                      value={selectedModels.model}
                      savedModels={selectedModels.models}
                      pinnedModels={recommendedModels}
                      ariaLabel={words.models}
                      disabled={profileReview}
                      onSelect={(slug) => {
                        setProviderModelsDraft((current) => {
                          const selection = current.openrouter
                          const models = normalizeRecommendedModelCatalog([...recommendedModels, slug])
                          return {
                            ...current,
                            openrouter: {
                              ...selection,
                              model: slug,
                              models,
                            },
                          }
                        })
                      }}
                      onTogglePin={(slug) => {
                        if (recommendedModels.includes(slug)) {
                          onRemove(slug)
                        } else {
                          addModelSlug(slug)
                        }
                      }}
                    />
                  ) : (
                    <>
                      <div className="model-list">
                        {cliModelChoices(modelsProvider, selectedModels.model, selectedModels.models, cliModels[modelsProvider]?.models ?? []).map(({ value: slug, label }) => {
                          const isDefault = selectedModels.model === slug
                          const added = !DEFAULT_HARNESS_MODELS[modelsProvider].includes(slug)
                            && selectedModels.models.includes(slug) && !cliModels[modelsProvider]?.models.some(model => model.id === slug)
                          return (
                            <div className={`model-row${isDefault ? ' is-default' : ''}`} key={slug}>
                              <label className="model-row-main">
                                <input
                                  type="radio"
                                  name="default-model"
                                  checked={isDefault}
                                  onChange={() => {
                                    setProviderModelsDraft((current) => ({
                                      ...current,
                                      [modelsProvider]: {
                                        model: slug,
                                        models: [...new Set([...current[modelsProvider].models, slug])],
                                      },
                                    }) as ProviderModelSettingsMap)
                                  }}
                                  disabled={profileReview}
                                />
                                <span className="model-row-text">
                                  <span className="model-row-label">{label}</span>
                                </span>
                              </label>
                              {added && <IconButton
                                variant="ghost"
                                size="compact"
                                className="model-row-remove-btn"
                                label={`${words.modelRemove} ${label}`}
                                tooltip={words.modelRemove}
                                icon={<X aria-hidden="true" />}
                                onClick={() => {
                                  setProviderModelsDraft((current) => {
                                    const selection = current[modelsProvider]
                                    const models = selection.models.filter((candidate) => candidate !== slug)
                                    if (models.length === 0) return current
                                    return {
                                      ...current,
                                      [modelsProvider]: {
                                        model: selection.model === slug ? models[0]! : selection.model,
                                        models,
                                      },
                                    } as ProviderModelSettingsMap
                                  })
                                }}
                                disabled={profileReview || selectedModels.models.length <= 1}
                              />}
                            </div>
                          )
                        })}
                        {cliModels[modelsProvider]?.loading && !cliModels[modelsProvider]?.models.length
                          && <p className="settings-help t-hint" role="status">{words.cliModelsLoading}</p>}
                      </div>

                      <div className="model-add">
                        <input
                          type="text"
                          className="e-field"
                          aria-label={`${PROVIDER_PRESENTATION[modelsProvider].label} model`}
                          placeholder={words.modelAddHarnessPlaceholder}
                          value={newModel}
                          aria-invalid={modelAddInvalid || undefined}
                          aria-describedby={modelAddInvalid ? 'settings-model-add-error' : undefined}
                          onChange={(event) => {
                            setNewModel(event.target.value)
                            setModelAddInvalid(false)
                          }}
                          disabled={profileReview}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              onAdd()
                            }
                          }}
                        />
                        <Button
                          size="field-mate"
                          onClick={onAdd}
                          disabled={profileReview || !cleanModelSlug(newModel)}
                        >
                          {words.modelAdd}
                        </Button>
                      </div>

                      {modelAddInvalid && (
                        <p
                          id="settings-model-add-error"
                          className="model-add-error t-hint"
                          role="alert"
                        >
                          {words.modelAddInvalid}
                        </p>
                      )}
                      <ToolUpdateRow id={modelsProvider} />
                    </>
                  )}
                </div>
                </SettingsDisclosure>
                {setup && <StartupCommands commands={harnessCommands} onChange={setHarnessCommandsDraft} />}
              </section>
            )}

            {activeCategory === 'connect' && (
              <section className="settings-category" aria-labelledby={activeHeading.id}>
                <CliMcpOnboardingPanel cliMcpBridge={cliMcpBridge} profileReview={profileReview} />
              </section>
            )}

            {activeCategory === 'board' && (
              <section className="settings-category" aria-labelledby={activeHeading.id}>
                <div className="settings-section">
                  <div className="settings-section-head">
                    <h4>{words.systemPromptLabel}</h4>
                    <p className="settings-section-hint t-hint">{words.systemPromptHint}</p>
                  </div>
                  <div className="settings-prompt-field">
                    <textarea
                      id="settings-system-prompt"
                      aria-label={words.systemPromptLabel}
                      className="e-field e-field--prose e-textarea"
                      value={systemPrompt}
                      placeholder={words.systemPromptPlaceholder}
                      onChange={(event) => setSystemPromptDraft(event.target.value)}
                      spellCheck
                    />
                  </div>
                </div>

                <div className="settings-section">
                  <div className="settings-section-head">
                    <h4>{words.settingsChainTitle}</h4>
                  </div>
                  <div className="settings-row">
                    <div>
                      <span className="t-ui">{words.chainConfirmLabel}</span>
                      <p className="settings-help t-hint">{chainConfirmHint(chainConfirmThreshold)}</p>
                    </div>
                    <Stepper
                      label={words.chainConfirmLabel}
                      value={chainConfirmThreshold}
                      min={0}
                      max={Number.MAX_SAFE_INTEGER}
                      decrementLabel={words.chainConfirmDecrease}
                      incrementLabel={words.chainConfirmIncrease}
                      onValueChange={setChainConfirmThreshold}
                    />
                  </div>
                </div>

                <div className="settings-section">
                  <div className="settings-section-head">
                    <h4 id={compactionHeadingId}>{words.settingsCompactionTitle}</h4>
                  </div>
                  <div
                    className="settings-choice-list"
                    role="radiogroup"
                    aria-labelledby={compactionHeadingId}
                  >
                    {COMPACTION_OPTIONS.map((option) => (
                      <label
                        key={option.mode}
                        className={`settings-choice ${compactionMode === option.mode ? 'active' : ''}`}
                      >
                        <input
                          type="radio"
                          name="compaction-mode"
                          checked={compactionMode === option.mode}
                          onChange={() => setCompactionMode(option.mode)}
                        />
                        <span className="settings-choice-text">
                          <span className="settings-choice-label t-ui">{option.label}</span>
                          <span className="settings-choice-hint t-hint">{option.hint}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {activeCategory === 'diagnostics' && (
              <section className="settings-category" aria-labelledby={activeHeading.id}>
                <div className="settings-section">
                  <div className="settings-section-head">
                    <h4>{words.settingsBoardInfoTitle}</h4>
                  </div>
                  <div className="settings-row">
                    <div>
                      <span className="t-ui">{words.settingsRendererCountersLabel}</span>
                      <p className="settings-help t-hint">{words.settingsRendererCountersHint}</p>
                    </div>
                    <Toggle
                      label={words.settingsRendererCountersLabel}
                      checked={rendererCountersEnabled}
                      onCheckedChange={(enabled) => {
                        setRendererCountersEnabled(enabled)
                      }}
                    />
                  </div>
                  <div className="settings-row">
                    <div>
                      <span className="t-ui">{words.settingsWireRecordLabel}</span>
                      <p className="settings-help t-hint">{words.settingsWireRecordHint}</p>
                    </div>
                    <Toggle
                      label={words.settingsWireRecordLabel}
                      checked={wireRecordEnabled}
                      onCheckedChange={(enabled) => {
                        setWireRecordEnabled(enabled)
                      }}
                    />
                  </div>
                  {wireRecordEnabled && <WireRecordPanel />}
                </div>
              </section>
            )}
          </main>
        </div>
      </div>
    </ModalShell>
  )
}

function StartupCommands({ commands, onChange }: {
  commands: LocalHarnessSettingsMap
  onChange: (commands: LocalHarnessSettingsMap) => void
}) {
  const state = useAiConnectionState()
  return (
    <SettingsDisclosure enabled title="Startup commands">
      <p className="t-hint settings-help">Only use commands you trust. Custom commands skip automatic checks.</p>
      {LOCAL_AIS.map(id => {
        const change = (command: string) => onChange({ ...commands, [id]: { ...commands[id], command } })
        return (
          <div key={id} className="ai-startup-command">
            <label className="t-ui">
              {toolName(id)}
              <input className="e-field" type="text" autoComplete="off" disabled={!!state[id]?.pending}
                aria-label={'Command to start ' + toolName(id)} value={commands[id].command}
                onChange={event => change(event.target.value)} />
            </label>
            {customCommand(id, commands) && (
              <Button size="compact" onClick={() => change(DEFAULT_LOCAL_HARNESS_SETTINGS[id].command)}>
                Restore automatic setup
              </Button>
            )}
          </div>
        )
      })}
    </SettingsDisclosure>
  )
}

function SettingsDisclosure({ enabled, children, title }: {
  enabled: boolean
  children: React.ReactNode
  title: string
}) {
  if (!enabled) return <>{children}</>
  return (
    <details className="ai-settings-detail">
      <summary className="t-ui">{title}<ChevronDown size={14} aria-hidden="true" /></summary>
      {children}
    </details>
  )
}
