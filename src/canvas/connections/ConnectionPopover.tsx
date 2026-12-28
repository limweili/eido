import { useViewport, ViewportPortal } from '@xyflow/react'
import { Trash2 } from 'lucide-react'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import type { WireRole } from '../../graph/aiConnection'
import { aiWireWouldOverfillRoom } from '../../graph/aiRoomCapacity'
import { useGraph } from '../../graph/store'
import type {
  Connection,
  ConnectionGroupMode,
  ConnectionStrength,
} from '../../graph/types'
import { nextAiModelForRoom } from '../../brain/askMode'
import { resolveCardAiSettings } from '../../brain/cardAiSettings'
import { RoomModelPicker } from '../cards/RoomModelPicker'
import { useUnsavedChange, useUnsentText } from '../../shared/useUnsentText'
import { words } from '../../shared/words'
import { useOverlayContract } from '../../ui/overlays'
import { FieldLabel, Menu, MenuItem, Segmented, TextArea } from '../../ui/primitives'
import { pillScaleForZoom } from '../zoomChrome'
import { connectionEditorModel, moveConnectionStrengthByArrow } from './connectionEditor'
import {
  initialReasonDraft,
  reasonText,
  reasonToCommit,
  reasonTransition,
} from './connectionReasonMachine'

type RoleChoice = WireRole['kind']

const ROLE_OPTIONS = [
  { value: 'helps', label: `+ ${words.helps}` },
  { value: 'avoid', label: `− ${words.pushesAgainst}` },
] as const satisfies readonly { value: RoleChoice; label: string }[]

function storeReason(connectionId: string): string {
  return useGraph.getState().graph().connectionById(connectionId)?.reason ?? ''
}

function AiModelRow({
  connection,
  onOpenChange,
}: {
  connection: Connection
  onOpenChange: (open: boolean) => void
}) {
  useEffect(() => () => onOpenChange(false), [onOpenChange])
  return (
    <div className="popover-row">
      <span className="popover-label t-micro">Model</span>
      <RoomModelPicker
        cardId={connection.to.cardId}
        participant={{ ...connection.meta!.aiParticipant!, id: 'wire:' + connection.id }}
        variant="compact"
        ariaLabel="Model"
        onOpenChange={onOpenChange}
      />
    </div>
  )
}

const GROUP_MODE_OPTIONS = [
  { value: 'full', label: words.groupCompactionAuto },
  { value: 'compress', label: words.groupCompactionAlways },
] as const

export function ConnectionPopover({
  connection,
  labelX,
  labelY,
  pillRef,
  returnFocusRef = pillRef,
  onClose,
}: {
  connection: Connection
  labelX: number
  labelY: number
  pillRef: RefObject<HTMLButtonElement | null>
  returnFocusRef?: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const viewport = useViewport()
  const { zoom } = viewport
  const sourceKind = useGraph((s) => s.graph().cardById(connection.from.cardId)?.kind)
  const target = useGraph((s) => s.graph().cardById(connection.to.cardId))
  const settings = useGraph((s) => s.settings)
  const [pickerOpen, setPickerOpen] = useState(false)
  const setStrength = useGraph((s) => s.setConnectionStrength)
  const setRole = useGraph((s) => s.setConnectionRole)
  const setGroupMode = useGraph((s) => s.setConnectionGroupMode)
  const setReason = useGraph((s) => s.setConnectionReason)
  const deleteConnection = useGraph((s) => s.deleteConnection)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const strengthRefs = useRef<Record<ConnectionStrength, HTMLButtonElement | null>>({
    strong: null,
    weak: null,
  })
  const liveReason = useGraph((s) => s.graph().connectionById(connection.id)?.reason) ?? connection.reason ?? ''
  const [draft, dispatchDraft] = useReducer(reasonTransition, liveReason, initialReasonDraft)
  const reasonDraft = reasonText(draft)
  useUnsentText(draft.kind === 'dirty' ? [draft.text] : [])
  useUnsavedChange(draft.kind === 'dirty')
  useEffect(() => {
    dispatchDraft({ type: 'storeChanged', value: liveReason })
  }, [liveReason])
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const reasonId = `connection-reason-${useId().replace(/:/g, '')}`
  const overlay = useOverlayContract({
    modal: false,
    dismissOnBackdrop: false,
    returnFocusRef,
    onDismiss: onClose,
  })

  const model = connectionEditorModel(connection, sourceKind, target?.kind)
  const roomFull = useGraph((s) =>
    Boolean(target && model.showAi && aiWireWouldOverfillRoom(s, target, connection)))
  const isDotted = connection.polarity === 'pushesAgainst'
  const groupMode = connection.meta?.groupMode ?? 'full'

  useLayoutEffect(() => {
    const field = reasonRef.current
    if (!field) return
    field.style.height = 'auto'
    const height = field.scrollHeight
    if (height > 0) field.style.height = `${Math.min(height, 108)}px`
  }, [reasonDraft, model.showReason])

  const latestDraftRef = useRef({ draft, showReason: model.showReason })
  useLayoutEffect(() => {
    latestDraftRef.current = { draft, showReason: model.showReason }
  })
  useEffect(() => {
    return () => {
      const { draft: last, showReason } = latestDraftRef.current
      if (!showReason) return
      const text = reasonToCommit(last, storeReason(connection.id))
      if (text !== null) setReason(connection.id, text)
    }
  }, [connection.id, setReason])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!overlay.isTopmost || pickerOpen) return
      const target = event.target
      if (!(target instanceof Node)) return
      if (rootRef.current?.contains(target) || pillRef.current?.contains(target)) return
      onClose()
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [onClose, overlay.isTopmost, pillRef, pickerOpen])

  const commitReason = () => {
    const text = reasonToCommit(draft, storeReason(connection.id))
    if (text !== null) setReason(connection.id, text)
    dispatchDraft({ type: 'committed', value: storeReason(connection.id) })
  }
  const onStrengthKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      !moveConnectionStrengthByArrow({
        current: connection.strength,
        key: event.key,
        targets: strengthRefs.current,
        onSelect: (strength) => setStrength(connection.id, strength),
      })
    ) return
    event.preventDefault()
    event.stopPropagation()
  }
  const anchorOffsetPx = 12 * zoom * pillScaleForZoom(zoom) + 8
  const side = labelY * zoom + viewport.y > window.innerHeight * 0.58 ? 'top' : 'bottom'
  const anchorTranslate =
    side === 'top'
      ? `translate(-50%, calc(-100% - ${anchorOffsetPx}px))`
      : `translate(-50%, ${anchorOffsetPx}px)`

  return (
    <ViewportPortal>
      <div
        ref={(element) => {
          rootRef.current = element
          overlay.scopeRef.current = element
          overlay.surfaceRef.current = element
        }}
        data-connection-id={connection.id}
        data-polarity={model.isAi ? 'ai' : connection.polarity}
        data-role={connection.role}
        data-side={side}
        className="e-popover-surface connection-popover nodrag nopan"
        role="dialog"
        aria-label={words.connectionTitle}
        tabIndex={-1}
        style={{
          position: 'absolute',
          transform: `translate(${labelX}px, ${labelY}px) scale(${1 / zoom}) ${anchorTranslate}`,
          transformOrigin: '0 0',
          pointerEvents: 'all',
        }}
      >
        {!model.isMod && (
          <div className="connection-character">
            {model.showPolarity && (
              <Segmented<RoleChoice>
                className="connection-polarity"
                ariaLabel={words.useAs}
                value={model.isAi ? 'ai' : connection.polarity === 'pushesAgainst' ? 'avoid' : 'helps'}
                options={model.showAi
                  ? [...ROLE_OPTIONS, { value: 'ai', label: 'AI', disabled: roomFull && !model.isAi }]
                  : ROLE_OPTIONS}
                onValueChange={(choice) => {
                  if (choice !== 'ai') {
                    setRole(connection.id, { kind: choice })
                    return
                  }
                  if (model.isAi || !target) return
                  const selection = resolveCardAiSettings(target, settings)
                  const nextModel = nextAiModelForRoom(useGraph.getState(), target, {
                    primaryModel: selection.model,
                    pinnedModels: settings.recommendedModelCatalog,
                    savedModels: selection.models,
                    provider: selection.provider,
                  })
                  setRole(connection.id, {
                    kind: 'ai', model: nextModel,
                    provider: selection.provider, reasoningEffort: selection.reasoningEffort,
                  })
                }}
              />
            )}
            {model.showPolarity && model.showAi && roomFull && !model.isAi && (
              <span className="popover-label t-micro connection-room-full">{words.askRoomFull}</span>
            )}
            {model.isAi && <AiModelRow connection={connection} onOpenChange={setPickerOpen} />}
            {model.showStrength && (
              <div className="line-swatches" role="radiogroup" aria-label={words.strength}>
                {(['strong', 'weak'] as const).map((strength) => {
                  const active = connection.strength === strength
                  return (
                    <button
                      key={strength}
                      ref={(element) => {
                        strengthRefs.current[strength] = element
                      }}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      aria-label={words[strength]}
                      tabIndex={active ? 0 : -1}
                      className={active ? 'line-swatch active' : 'line-swatch'}
                      onClick={() => setStrength(connection.id, strength)}
                      onKeyDown={onStrengthKeyDown}
                    >
                      <svg viewBox="0 0 28 8" aria-hidden="true">
                        <path
                          d="M2 4 H26.5"
                          stroke="currentColor"
                          strokeWidth={strength === 'strong' ? 3 : 1.5}
                          strokeDasharray={isDotted ? '0.1 6' : undefined}
                          strokeLinecap="round"
                          fill="none"
                        />
                      </svg>
                      <span>{words[strength]}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {model.showReason && (
          <div className="popover-row connection-reason-row">
            <FieldLabel className="popover-label t-micro" htmlFor={reasonId}>{words.connectionReason}</FieldLabel>
            <TextArea
              ref={reasonRef}
              id={reasonId}
              className="connection-reason"
              rows={2}
              value={reasonDraft}
              placeholder={words.connectionReasonPlaceholder}
              aria-label={words.connectionReason}
              onChange={(event) => dispatchDraft({ type: 'type', text: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  commitReason()
                  event.currentTarget.blur()
                }
              }}
            />
          </div>
        )}

        {model.showGroupMode && (
          <div className="popover-row">
            <span className="popover-label t-micro">{words.groupShares}</span>
            <Segmented<ConnectionGroupMode>
              className="connection-group-mode"
              ariaLabel={words.groupShares}
              value={groupMode}
              options={GROUP_MODE_OPTIONS}
              onValueChange={(mode) => setGroupMode(connection.id, mode)}
            />
          </div>
        )}

        <Menu ariaLabel={words.connectionTitle} className="connection-actions">
          <MenuItem
            danger
            onClick={() => {
              onClose()
              deleteConnection(connection.id)
            }}
          >
            <Trash2 size={14} aria-hidden="true" />
            {words.deleteConnection}
          </MenuItem>
        </Menu>
      </div>
    </ViewportPortal>
  )
}
