import { BoardFolderButton } from './canvas/BoardFolders'
import { ReactFlowProvider, useReactFlow, type Viewport } from '@xyflow/react'
import { AlertTriangle, ChevronDown, MoreHorizontal } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { Board } from './canvas/Board'
import { BoardsPopover } from './canvas/BoardsPopover'
import { EarlierCopyRow } from './canvas/EarlierCopies'
import { HighlightsPanel } from './canvas/HighlightsPanel'
import { renderedCardSize } from './canvas/renderPlanning'
import { SaveStatusPopover, platformShortcut } from './canvas/SaveStatusPopover'
import { useSteadySaveState } from './canvas/useSteadySaveState'
import { TimelinePlayback } from './canvas/TimelinePlayback'
import { playbackEventIndexAtProgress, playbackProgressForEventIndex } from './canvas/playbackTimeline'
import { UndoControls } from './canvas/UndoControls'
import { UpdateSurfaces } from './canvas/UpdateSurfaces'
import { UnreadableOnBoard } from './canvas/UnreadableOnBoard'
import { noteFontSizeOf } from './graph/noteFontSize'
import { useGraph, type ProfileStartupState } from './graph/store'
import { createTimelineProjector, type TimelineProjection } from './graph/timeline'
import type { Card, Connection, SavedBoard } from './graph/types'
import { words } from './shared/words'
import { isModalOverlayActive } from './ui/overlays'
import { Badge, Button, IconButton, Menu, MenuItem, Popover, StateWord } from './ui/primitives'
import { useAppliedTheme } from './ui/themeStore'
import { cameraDuration, useAppliedReducedMotion } from './ui/motion'
import type { ThemeId } from './ui/tokens'
import { useRendererCountersEnabled } from './ui/rendererCountersPreference'

const PLAYBACK_DURATION_MS = 12000
const PLAYBACK_PROJECTION_THROTTLE_MS = 45
const EMPTY_GHOST_CARD_IDS = new Set<string>()
const EMPTY_GHOST_CONNECTION_IDS = new Set<string>()
const BoardSearchPanel = lazy(() =>
  import('./canvas/BoardSearchPanel').then((module) => ({ default: module.BoardSearchPanel })),
)
const BottomDock = lazy(() =>
  import('./canvas/BottomDock').then((module) => ({ default: module.BottomDock })),
)
const SettingsModal = lazy(() =>
  import('./canvas/SettingsModal').then((module) => ({ default: module.SettingsModal })),
)
const RendererCountersOverlay = lazy(() =>
  import('./canvas/RendererCountersOverlay').then((module) => ({
    default: module.RendererCountersOverlay,
  })),
)

export default function App() {
  const theme = useAppliedTheme()
  const reducedMotion = useAppliedReducedMotion()
  const rendererCountersEnabled = useRendererCountersEnabled()
  const hydrate = useGraph((s) => s.hydrate)
  const hydrated = useGraph((s) => s.hydrated)
  const profileStartupState = useGraph((s) => s.profileStartupState)
  const keyPromptOpen = useGraph((s) => s.keyPromptOpen)
  const setKeyPromptOpen = useGraph((s) => s.setKeyPromptOpen)
  const ideaManagerOpen = useGraph((s) => s.ideaManagerOpen)
  const setIdeaManagerOpen = useGraph((s) => s.setIdeaManagerOpen)
  const setHighlightsPanelOpen = useGraph((s) => s.setHighlightsPanelOpen)
  const [playbackOpen, setPlaybackOpen] = useState(false)
  const [boardSearchOpen, setBoardSearchOpen] = useState(false)
  const ideaPillRef = useRef<HTMLButtonElement | null>(null)
  const [playbackReturnViewport, setPlaybackReturnViewport] = useState<Viewport | null>(null)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (playbackOpen || keyPromptOpen || isModalOverlayActive(event.target)) return
      if ((!event.metaKey && !event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        const target = event.target
        if (
          target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA') &&
          !ideaManagerOpen
        ) {
          return
        }
        event.preventDefault()
        setBoardSearchOpen(false)
        setIdeaManagerOpen(!ideaManagerOpen)
        return
      }
      if (ideaManagerOpen) return
      if (key !== 'f') return
      event.preventDefault()
      setHighlightsPanelOpen(false)
      setBoardSearchOpen(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [ideaManagerOpen, keyPromptOpen, playbackOpen, setHighlightsPanelOpen, setIdeaManagerOpen])

  if (!hydrated) return <><ProfileStartupSurface state={profileStartupState} /><UpdateSurfaces /></>

  return (
    <ReactFlowProvider>
      <div className={`app ${playbackOpen ? 'playback-active' : ''}`}>
        <TopBar
          ideaPillRef={ideaPillRef}
          playbackOpen={playbackOpen}
          searchOpen={boardSearchOpen}
          onSetSearchOpen={setBoardSearchOpen}
          onOpenPlayback={() => {
            setBoardSearchOpen(false)
            setIdeaManagerOpen(false)
            setPlaybackOpen(true)
          }}
          onExitPlayback={() => setPlaybackOpen(false)}
          onCaptureViewport={setPlaybackReturnViewport}
        />
        <div className={`board-wrap ${playbackOpen ? 'playback-mode' : ''}`}>
          {playbackOpen ? (
            <PlaybackBoard
              theme={theme}
              reducedMotion={reducedMotion}
              onExit={() => setPlaybackOpen(false)}
            />
          ) : (
            <>
              <Board
                theme={theme}
                reducedMotion={reducedMotion}
                ghostCardIds={EMPTY_GHOST_CARD_IDS}
                ghostConnectionIds={EMPTY_GHOST_CONNECTION_IDS}
                resumeViewport={playbackReturnViewport}
              />
              <EmptyState />
              <UndoControls />
              <Suspense fallback={null}>
                <BottomDock />
              </Suspense>
              <HighlightsPanel />
              {boardSearchOpen && (
                <Suspense fallback={null}>
                  <ConnectedBoardSearchPanel
                    open
                    onClose={() => setBoardSearchOpen(false)}
                  />
                </Suspense>
              )}
            </>
          )}
        </div>
      </div>
      {rendererCountersEnabled && (
        <Suspense fallback={null}>
          <RendererCountersOverlay />
        </Suspense>
      )}
      {keyPromptOpen && (
        <Suspense fallback={null}>
          <SettingsModal initialCategory="ai" onClose={() => setKeyPromptOpen(false)} />
        </Suspense>
      )}
      <BoardsPopover
        open={ideaManagerOpen}
        triggerRef={ideaPillRef}
        onClose={() => setIdeaManagerOpen(false)}
      />
      <UpdateSurfaces />
    </ReactFlowProvider>
  )
}

export function ProfileStartupSurface({ state }: { state: ProfileStartupState }) {
  const candidates = useGraph((store) => store.recoveryCandidates)
  const restoringCandidateId = useGraph((store) => store.restoringRecoveryCandidateId)
  const startingFresh = useGraph((store) => store.startingFreshProfile)
  const profileStartupError = useGraph((store) => store.profileStartupError)
  const profileStartupErrorKind = useGraph((store) => store.profileStartupErrorKind)
  const restoreProfileRecovery = useGraph((store) => store.restoreProfileRecovery)
  const startFreshProfile = useGraph((store) => store.startFreshProfile)
  const restoreFullBackup = useGraph((store) => store.restoreFullBackupFromNative)
  const [restoringBackup, setRestoringBackup] = useState(false)
  const verifiedCandidates = candidates.filter((candidate) => candidate.verified)
  const busy = restoringCandidateId !== null || startingFresh || restoringBackup
  const restoreBackup = async () => {
    setRestoringBackup(true)
    try {
      await restoreFullBackup()
    } finally {
      setRestoringBackup(false)
    }
  }

  if (state === 'recovery-required') {
    return (
      <main className="app">
        <div className="board-wrap">
          <section className="empty empty--recovery" aria-labelledby="profile-recovery-title">
            <h2 id="profile-recovery-title" className="t-display">{words.profileRecoveryTitle}</h2>
            <p className="t-hint">{words.profileRecoveryHint}</p>
            {verifiedCandidates.length === 0 && !profileStartupError ? (
              <p className="t-hint" role="alert">{words.profileRecoveryEmpty}</p>
            ) : verifiedCandidates.map((candidate) => (
              <EarlierCopyRow
                key={candidate.id}
                copy={candidate}
                restoring={restoringCandidateId === candidate.id}
                disabled={busy}
                onRestore={() => void restoreProfileRecovery(candidate.id)}
              />
            ))}
            {restoringBackup ? (
              <StateWord tone="running">{words.restoringProfile}</StateWord>
            ) : (
              <Button
                className="empty__action"
                disabled={busy}
                onClick={() => void restoreBackup()}
              >
                {words.restoreFromBackup}
              </Button>
            )}
            <p className="t-hint">{words.startFreshProfileHint}</p>
            {startingFresh ? (
              <StateWord tone="running">{words.startingFreshProfile}</StateWord>
            ) : (
              <Button
                className="empty__action"
                disabled={busy}
                onClick={() => void startFreshProfile()}
              >
                {words.startFreshProfile}
              </Button>
            )}
            {profileStartupError && (
              <p className="idea-error t-hint" role="alert" aria-live="assertive">
                {profileStartupErrorKind === 'start-fresh'
                  ? words.profileStartFreshFailed
                  : profileStartupErrorKind === 'restore-backup'
                    ? words.restoreBackupFailed
                    : words.profileRecoveryFailed}
              </p>
            )}
          </section>
        </div>
      </main>
    )
  }

  const failed = state === 'failed'
  const tooLarge = profileStartupErrorKind === 'too-large'
  const failedTitle = tooLarge ? words.profileChangeTooLargeTitle : words.profileUnavailableTitle
  const failedHint = tooLarge ? words.profileChangeTooLargeHint : words.profileUnavailableHint
  return (
    <main className="app">
      <div className="board-wrap">
        <section className="empty" role={failed ? 'alert' : 'status'} aria-live="polite">
          <h2 className="t-display">
            {failed ? failedTitle : words.profileLoadingTitle}
          </h2>
          <p className="t-hint">
            {failed ? failedHint : words.profileLoadingHint}
          </p>
        </section>
      </div>
    </main>
  )
}

function ConnectedBoardSearchPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const cards = useGraph((s) => s.cards)
  const connections = useGraph((s) => s.connections)
  const outputs = useGraph((s) => s.outputs)
  const runs = useGraph((s) => s.runs)
  const requestCardFocus = useGraph((s) => s.requestCardFocus)
  const setActiveTool = useGraph((s) => s.setActiveTool)
  const board = useMemo(() => ({ cards, connections, outputs, runs }), [cards, connections, outputs, runs])

  return (
    <BoardSearchPanel
      open={open}
      board={board}
      onActivate={(cardId) => {
        setActiveTool('select')
        requestCardFocus(cardId)
      }}
      onClose={onClose}
    />
  )
}

function PlaybackBoard({
  theme,
  reducedMotion,
  onExit,
}: {
  theme: ThemeId
  reducedMotion: boolean
  onExit: () => void
}) {
  const cards = useGraph((s) => s.cards)
  const connections = useGraph((s) => s.connections)
  const intentLog = useGraph((s) => s.intentLog)
  const outputs = useGraph((s) => s.outputs)
  const [playing, setPlaying] = useState(false)
  const [playbackProgress, setPlaybackProgress] = useState(0)
  const [projectedProgress, setProjectedProgress] = useState(0)
  const [playbackSpeed, setPlaybackSpeed] = useState(2)
  const lastProjectedAtRef = useRef(0)
  const playbackProgressRef = useRef(0)
  const { fitBounds } = useReactFlow()

  useEffect(() => {
    playbackProgressRef.current = playbackProgress
  }, [playbackProgress])

  const playbackBoard = useMemo<Pick<SavedBoard, 'cards' | 'connections' | 'intentLog' | 'outputs'>>(
    () => ({
      cards,
      connections,
      intentLog,
      outputs,
    }),
    [cards, connections, intentLog, outputs],
  )
  const timelineProjector = useMemo(() => createTimelineProjector(playbackBoard), [playbackBoard])
  const range = timelineProjector.range
  const playbackEventCount = timelineProjector.eventCount
  const projectedEventIndex = playbackEventIndexAtProgress(playbackEventCount, projectedProgress)
  const projection = useMemo(
    () => timelineProjector.projectThrough(projectedEventIndex),
    [projectedEventIndex, timelineProjector],
  )
  const boardProjection = useStablePlaybackProjection(projection)

  const timelineBounds = useMemo(() => {
    if (!range) return null
    const endProjection = timelineProjector.projectAt(range.endAt)
    if (!endProjection.cards.length) return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const card of endProjection.cards) {
      const size = renderedCardSize(card)
      minX = Math.min(minX, card.position.x)
      minY = Math.min(minY, card.position.y)
      maxX = Math.max(maxX, card.position.x + size.width)
      maxY = Math.max(maxY, card.position.y + size.height)
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  }, [range, timelineProjector])

  useEffect(() => {
    if (!timelineBounds) return
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        void fitBounds(timelineBounds, {
          padding: 0.15,
          duration: cameraDuration(0, reducedMotion),
        })
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [fitBounds, reducedMotion, timelineBounds])

  useEffect(() => {
    const elapsed = performance.now() - lastProjectedAtRef.current
    const delay = Math.max(0, PLAYBACK_PROJECTION_THROTTLE_MS - elapsed)
    const handle = window.setTimeout(() => {
      lastProjectedAtRef.current = performance.now()
      setProjectedProgress(playbackProgress)
    }, delay)
    return () => window.clearTimeout(handle)
  }, [playbackProgress])

  const changePlaying = useCallback((nextPlaying: boolean) => {
    if (nextPlaying && playbackProgressRef.current >= 1) {
      setPlaybackProgress(0)
      setProjectedProgress(0)
    }
    setPlaying(nextPlaying)
  }, [])

  const stepToEvent = useCallback(
    (direction: 1 | -1) => {
      if (!range || playbackEventCount === 0) return
      setPlaying(false)
      setPlaybackProgress((current) => {
        const currentEventIndex = playbackEventIndexAtProgress(playbackEventCount, current)
        return playbackProgressForEventIndex(currentEventIndex + direction, playbackEventCount)
      })
    },
    [playbackEventCount, range],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isModalOverlayActive(event.target)) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Escape') {
        onExit()
        return
      }
      if (event.key === ' ') {
        event.preventDefault()
        changePlaying(!playing)
        return
      }
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault()
        stepToEvent(event.key === 'ArrowRight' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [changePlaying, onExit, playing, stepToEvent])

  useEffect(() => {
    if (!playing || !range) return
    let frame = 0
    let previous = performance.now()
    const step = (now: number) => {
      const delta = now - previous
      previous = now
      setPlaybackProgress((current) => {
        const next = Math.min(1, current + (delta * playbackSpeed) / PLAYBACK_DURATION_MS)
        if (next >= 1) setPlaying(false)
        return next
      })
      frame = window.requestAnimationFrame(step)
    }
    frame = window.requestAnimationFrame(step)
    return () => window.cancelAnimationFrame(frame)
  }, [playbackSpeed, playing, range])

  return (
    <>
      <Board
        theme={theme}
        reducedMotion={reducedMotion}
        cards={boardProjection.cards}
        connections={boardProjection.connections}
        readOnly
        ghostCardIds={boardProjection.ghostCardIds}
        ghostConnectionIds={boardProjection.ghostConnectionIds}
      />
      <TimelinePlayback
        onExit={onExit}
        range={range}
        projection={projection}
        progress={playbackProgress}
        playing={playing}
        speed={playbackSpeed}
        onProgressChange={(progress) => {
          setPlaying(false)
          setPlaybackProgress(progress)
        }}
        onPlayingChange={changePlaying}
        onSpeedChange={setPlaybackSpeed}
      />
    </>
  )
}

function useStablePlaybackProjection(projection: TimelineProjection): TimelineProjection {
  const previousRef = useRef<TimelineProjection | null>(null)

  return useMemo(() => {
    const previous = previousRef.current
    if (previous && samePlaybackGraph(previous, projection)) {
      const stable = {
        ...projection,
        cards: previous.cards,
        connections: previous.connections,
        ghostCardIds: previous.ghostCardIds,
        ghostConnectionIds: previous.ghostConnectionIds,
      }
      previousRef.current = stable
      return stable
    }

    previousRef.current = projection
    return projection
  }, [projection])
}

function samePlaybackGraph(a: TimelineProjection, b: TimelineProjection): boolean {
  return (
    sameGhostIds(a.ghostCardIds, b.ghostCardIds) &&
    sameGhostIds(a.ghostConnectionIds, b.ghostConnectionIds) &&
    a.cards.length === b.cards.length &&
    a.connections.length === b.connections.length &&
    a.cards.every((card, index) => samePlaybackCard(card, b.cards[index])) &&
    a.connections.every((connection, index) => samePlaybackConnection(connection, b.connections[index]))
  )
}

function sameGhostIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const id of a) {
    if (!b.has(id)) return false
  }
  return true
}

function samePlaybackCard(a: Card, b: Card): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.title === b.title &&
    a.headerColor === b.headerColor &&
    a.headerFill === b.headerFill &&
    a.groupId === b.groupId &&
    noteFontSizeOf(a) === noteFontSizeOf(b) &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    (a.size?.width ?? null) === (b.size?.width ?? null) &&
    (a.size?.height ?? null) === (b.size?.height ?? null) &&
    a.modV2 === b.modV2 &&
    samePlaybackBlocks(a.blocks, b.blocks) &&
    (a.assets?.length ?? 0) === (b.assets?.length ?? 0)
  )
}

function samePlaybackBlocks(a: Card['blocks'], b: Card['blocks']): boolean {
  return a.length === b.length && a.every((block, index) => block.id === b[index].id && block.text === b[index].text)
}

function samePlaybackConnection(a: Connection, b: Connection): boolean {
  return (
    a.id === b.id &&
    a.from.cardId === b.from.cardId &&
    a.from.blockId === b.from.blockId &&
    a.to.cardId === b.to.cardId &&
    a.to.blockId === b.to.blockId &&
    a.strength === b.strength &&
    a.polarity === b.polarity &&
    a.role === b.role &&
    a.reason === b.reason &&
    (a.meta?.groupMode ?? null) === (b.meta?.groupMode ?? null)
  )
}

export function TopBar({
  ideaPillRef,
  playbackOpen,
  searchOpen,
  onSetSearchOpen,
  onOpenPlayback,
  onExitPlayback,
  onCaptureViewport,
}: {
  ideaPillRef?: MutableRefObject<HTMLButtonElement | null>
  playbackOpen: boolean
  searchOpen: boolean
  onSetSearchOpen: (open: boolean) => void
  onOpenPlayback: () => void
  onExitPlayback: () => void
  onCaptureViewport: (viewport: Viewport) => void
}) {
  const { getViewport } = useReactFlow()
  const headerRef = useRef<HTMLElement | null>(null)
  const localIdeaPillRef = useRef<HTMLButtonElement | null>(null)
  const resolvedIdeaPillRef = ideaPillRef ?? localIdeaPillRef
  const saveTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [savePopoverOpen, setSavePopoverOpen] = useState(false)
  const [moreActionsOpen, setMoreActionsOpen] = useState(false)
  const [topbarWidth, setTopbarWidth] = useState(0)

  const saveState = useSteadySaveState()
  const storageStatus = useGraph((s) => s.storageStatus)
  const ideas = useGraph((s) => s.ideas)
  const currentIdeaId = useGraph((s) => s.currentIdeaId)
  const ideaManagerOpen = useGraph((s) => s.ideaManagerOpen)
  const setKeyPromptOpen = useGraph((s) => s.setKeyPromptOpen)
  const setIdeaManagerOpen = useGraph((s) => s.setIdeaManagerOpen)
  const retrySave = useGraph((s) => s.retrySave)
  const highlightCount = useGraph((s) => s.highlights.length)
  const highlightsPanelOpen = useGraph((s) => s.highlightsPanelOpen)
  const setHighlightsPanelOpen = useGraph((s) => s.setHighlightsPanelOpen)
  const currentIdea = ideas.find((idea) => idea.id === currentIdeaId)

  useEffect(() => {
    const header = headerRef.current
    if (!header || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const next = Math.round(header.getBoundingClientRect().width)
      setTopbarWidth((prev) => (prev === next ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])

  const isFailed = saveState === 'failed'
  const hidePlayback =
    !playbackOpen && topbarWidth > 0 && topbarWidth <= (isFailed ? 800 : 720)
  const hideSearchAndHighlights =
    !playbackOpen && topbarWidth > 0 && topbarWidth <= (isFailed ? 680 : 600)
  const hasCollapsedActions = hidePlayback || hideSearchAndHighlights

  const saveLabel =
    saveState === 'saving'
      ? words.saving
      : saveState === 'failed'
        ? words.saveFailed
        : words.saved
  const saveTitle =
    storageStatus?.backend === 'disk'
      ? storageStatus.dataFile
      : storageStatus?.backend === 'browser'
        ? storageStatus.warning || words.browserStorageWarning
        : undefined

  return (
    <header ref={headerRef} className="topbar">
      <span className="brand t-display">Eido<span aria-hidden="true">.</span></span>
      <div className="topbar-idea">
        <Button
          ref={(element) => {
            resolvedIdeaPillRef.current = element
          }}
          className="idea-pill"
          size="compact"
          typographyRole="ui"
          aria-expanded={ideaManagerOpen}
          aria-haspopup="dialog"
          onClick={() => {
            onSetSearchOpen(false)
            setSavePopoverOpen(false)
            setMoreActionsOpen(false)
            setIdeaManagerOpen(!ideaManagerOpen)
          }}
          title={`${words.ideas} · ${platformShortcut('K')}`}
        >
          <span>{currentIdea?.name ?? words.ideas}</span>
          <ChevronDown aria-hidden="true" focusable="false" />
        </Button>

        <button
          ref={saveTriggerRef}
          type="button"
          className={`save-state t-value ${saveState === 'failed' ? 'failed' : ''} ${
            storageStatus?.backend === 'browser' ? 'browser' : ''
          }`}
          title={saveTitle}
          aria-expanded={savePopoverOpen}
          aria-haspopup="dialog"
          onClick={() => {
            setIdeaManagerOpen(false)
            setMoreActionsOpen(false)
            setSavePopoverOpen((prev) => !prev)
          }}
        >
          {saveState === 'failed' && (
            <AlertTriangle className="save-state__icon" aria-hidden="true" focusable="false" />
          )}
          <span role="status" aria-live="polite" aria-atomic="true">
            {saveLabel}
          </span>
        </button>

        {saveState === 'failed' && !savePopoverOpen && (
          <Button
            className="topbar-retry"
            variant="quiet"
            size="compact"
            onClick={() => void retrySave()}
          >
            {words.retrySave}
          </Button>
        )}

        {!playbackOpen && <UnreadableOnBoard key={currentIdeaId} />}
      </div>

      <div className="topbar-folders">
        <BoardFolderButton key={currentIdeaId} hidden={playbackOpen} />
      </div>
      <div className="topbar-actions" role="group" aria-label={words.topbarActions}>
        {!playbackOpen && !hideSearchAndHighlights && (
          <>
            <Button
              className="topbar-action"
              variant="ghost"
              size="compact"
              aria-pressed={searchOpen}
              onClick={() => {
                setHighlightsPanelOpen(false)
                onSetSearchOpen(!searchOpen)
              }}
              title={words.boardSearchLabel}
            >
              {words.boardSearch}
            </Button>

            <Button
              className="topbar-action"
              variant="ghost"
              size="compact"
              aria-pressed={highlightsPanelOpen}
              onClick={() => {
                onSetSearchOpen(false)
                setHighlightsPanelOpen(!highlightsPanelOpen)
              }}
              title={words.highlightsTitle}
            >
              {words.highlights}
              {highlightCount > 0 && <Badge>{highlightCount}</Badge>}
            </Button>
          </>
        )}

        {!hidePlayback && (
          <Button
            className="topbar-action"
            variant="ghost"
            size="compact"
            aria-pressed={playbackOpen}
            title={playbackOpen ? 'Exit playback · Esc' : undefined}
            onClick={() => {
              if (playbackOpen) {
                onExitPlayback()
                return
              }
              onSetSearchOpen(false)
              onCaptureViewport(getViewport())
              onOpenPlayback()
            }}
          >
            {playbackOpen ? 'Exit playback' : words.playback}
          </Button>
        )}

        {hasCollapsedActions && (
          <Popover
            open={moreActionsOpen}
            onOpenChange={(next) => {
              if (next) {
                setIdeaManagerOpen(false)
                setSavePopoverOpen(false)
              }
              setMoreActionsOpen(next)
            }}
            trigger={
              <IconButton
                variant="ghost"
                size="compact"
                label={words.topbarMoreActions}
                tooltip={words.topbarMoreActions}
                icon={<MoreHorizontal aria-hidden="true" focusable="false" />}
              />
            }
          >
            <Menu ariaLabel={words.topbarMoreActions}>
              {hideSearchAndHighlights && (
                <>
                  <MenuItem
                    onClick={() => {
                      setMoreActionsOpen(false)
                      setHighlightsPanelOpen(false)
                      onSetSearchOpen(!searchOpen)
                    }}
                  >
                    <span>{words.boardSearch}</span>
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setMoreActionsOpen(false)
                      onSetSearchOpen(false)
                      setHighlightsPanelOpen(!highlightsPanelOpen)
                    }}
                  >
                    <span>{words.highlights}</span>
                    {highlightCount > 0 && <Badge>{highlightCount}</Badge>}
                  </MenuItem>
                </>
              )}
              {hidePlayback && (
                <MenuItem
                  onClick={() => {
                    setMoreActionsOpen(false)
                    onSetSearchOpen(false)
                    onCaptureViewport(getViewport())
                    onOpenPlayback()
                  }}
                >
                  <span>{words.playback}</span>
                </MenuItem>
              )}
            </Menu>
          </Popover>
        )}

        <Button
          className="topbar-action"
          variant="ghost"
          size="compact"
          onClick={() => {
            onSetSearchOpen(false)
            setSavePopoverOpen(false)
            setMoreActionsOpen(false)
            setIdeaManagerOpen(false)
            setKeyPromptOpen(true, 'general')
          }}
        >
          {words.settings}
        </Button>
      </div>

      <SaveStatusPopover
        open={savePopoverOpen}
        triggerRef={saveTriggerRef}
        onClose={() => setSavePopoverOpen(false)}
      />
    </header>
  )
}

export function EmptyState() {
  const count = useGraph((s) => s.cards.length)
  const addCard = useGraph((s) => s.addCard)
  if (count > 0) return null
  return (
    <section className="empty" aria-labelledby="empty-title">
      <svg
        className="empty-ghost"
        viewBox="0 0 236 96"
        aria-hidden="true"
        focusable="false"
      >
        <rect className="empty-ghost__card empty-ghost__card--first" x="1" y="9" width="102" height="58" rx="8" />
        <rect className="empty-ghost__card empty-ghost__card--second" x="133" y="29" width="102" height="58" rx="8" />
        <path className="empty-ghost__wire" d="M 104 38 C 121 38 115 58 132 58" />
        <svg
          className="empty-ghost__asterisk"
          x="44"
          y="30"
          width="16"
          height="16"
          viewBox="0 0 24 24"
        >
          <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9" />
        </svg>
      </svg>
      <h2 className="t-display" id="empty-title">{words.emptyTitle}</h2>
      <p className="t-hint">{words.emptyHint}</p>
      <Button className="empty__action" variant="primary" onClick={() => {
        addCard('note', { x: 0, y: 0 })
      }}>
        {words.addNote}
      </Button>
    </section>
  )
}
