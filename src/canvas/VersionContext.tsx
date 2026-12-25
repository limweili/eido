import { useState } from 'react'
import { modelLabel } from '../brain/models'
import { useGraph } from '../graph/store'
import type { ConversationProvenance, OutputVersion, RunContextBudget } from '../graph/types'
import { writeTextToClipboard } from '../shared/clipboardText'
import { contextFit, versionSourceChanges, words } from '../shared/words'
import { Chip, Button, ContextRow } from '../ui/primitives'
import { ModalShell } from '../ui/overlays'
import { wheelGate } from './cardInteraction'
import { makeBudgetLabel } from './cards/cardChrome'
import { useSourceChangeStatus } from './graphSelectors'
import { goToContextCard } from './ContextList'
import { MarkdownPreview } from './MarkdownPreview'

export function VersionContext({
  version,
  onClose,
  onNavigate,
}: {
  version: OutputVersion
  onClose: () => void
  onNavigate?: () => void
}) {
  const [open, setOpen] = useState(true)
  const run = useGraph((state) => state.runs.find((candidate) => candidate.id === version.fromRunId))
  const madeAt = (() => {
    try {
      return new Date(version.createdAt).toLocaleString()
    } catch {
      return version.createdAt
    }
  })()
  const conversation = run?.kind === 'conversation' ? run.conversation : undefined
  const title = conversation
    ? `${words.ctxConversationTitle} · v${version.number}`
    : `${words.versionContextTitle} · v${version.number}`
  const changes = useSourceChangeStatus(version)?.changes ?? []
  const deleted = changes.filter((change) => change.reason === 'deleted').length
  const budget = run?.contextBudget
  const touched = budget && (budget.compactedCardIds.length > 0 || budget.droppedCardIds.length > 0)
  const settings = conversation?.settings

  return (
    <ModalShell
      open={open}
      title={title}
      titleMeta={<Chip tone="scope">{words.versionSnapshotChip}</Chip>}
      className="context-surface version-context-surface"
      dismissOnBackdrop
      onDismiss={() => setOpen(false)}
      onExitComplete={onClose}
    >
      <div className="context-surface__sections">
        {run && (
          <div className="context-surface__summary">
            {settings ? (
              <span>
                {STYLE_LABEL[settings.style] ?? settings.style} · {settings.turnsPerParticipant} {words.ctxTurns.toLowerCase()} · {madeAt}
              </span>
            ) : (
              <>
                <span><strong>{modelLabel(run.model)}</strong> · {madeAt}</span>
                {run.triggeredBy?.kind === 'agent' && <Chip tone="scope">{words.versionAgentChip}</Chip>}
              </>
            )}
            {touched && (
              <Chip tone="attention">{contextFit(budget.compactedCardIds.length, budget.droppedCardIds.length)}</Chip>
            )}
          </div>
        )}
        {changes.length > 0 && (
          <div className="context-surface__stale-banner">
            <div>
              <strong>{words.versionChangedSince} v{version.number}</strong> · {versionSourceChanges(changes.length - deleted, deleted)}
            </div>
            <div className="context-surface__stale-list">
              {changes.map((change) => change.reason === 'deleted' ? (
                <span key={change.cardId} className="context-surface__stale-deleted">
                  {change.label} ({words.sourceChangedDeleted})
                </span>
              ) : (
                <Button
                  key={change.cardId}
                  variant="quiet"
                  size="inline"
                  onClick={() => {
                    if (!useGraph.getState().graph().cardById(change.cardId)) return
                    goToContextCard(change.cardId, () => setOpen(false))
                    onNavigate?.()
                  }}
                >
                  {change.label}
                </Button>
              ))}
            </div>
          </div>
        )}
        {touched && <BudgetBanner budget={budget} />}
        {conversation ? (
          <ConversationContext conversation={conversation} madeAt={madeAt} />
        ) : run ? (
          <AskContext text={run.compiledInstruction} />
        ) : (
          <p className="result-empty">{words.versionContextMissing}</p>
        )}
      </div>
    </ModalShell>
  )
}

const STYLE_LABEL: Record<string, string> = {
  debate: words.conversationStyleDebate,
  critique: words.conversationStyleCritique,
  interview: words.conversationStyleInterview,
  collaborate: words.conversationStyleCollaborate,
}

function BudgetBanner({ budget }: { budget: RunContextBudget }) {
  const label = makeBudgetLabel()
  return (
    <div className="context-surface__budget-banner">
      {budget.compactedCardIds.length > 0 && (
        <div><Chip tone="attention">{words.peekStatusCompacted}</Chip> {budget.compactedCardIds.map(label).join(', ')}</div>
      )}
      {budget.droppedCardIds.length > 0 && (
        <div><Chip tone="avoid">{words.peekStatusOmitted}</Chip> {budget.droppedCardIds.map(label).join(', ')}</div>
      )}
    </div>
  )
}

function AskContext({ text }: { text: string }) {
  const [copiedText, setCopiedText] = useState<string>()
  if (!text.trim()) return <p className="result-empty">{words.peekNoText}</p>
  return (
    <section className="context-surface__section" aria-label={words.versionContextSent}>
      <div className="context-surface__raw-box">
        <div className="context-surface__raw-head">
          <h3 className="context-surface__section-title t-micro">{words.versionContextSent}</h3>
          <Button
            variant="quiet"
            size="compact"
            onClick={async () => setCopiedText(await writeTextToClipboard(text) ? text : undefined)}
          >
            {copiedText === text ? words.copied : words.copy}
          </Button>
        </div>
        <pre className="context-surface__raw-text version-context-surface__text" ref={wheelGate()}>{text}</pre>
      </div>
    </section>
  )
}

function ConversationContext({
  conversation,
  madeAt,
}: {
  conversation: ConversationProvenance
  madeAt: string
}) {
  const { settings, participants, sharedContext, topLevelMods, turns } = conversation

  return (
    <div className="context-surface__sections conversation-context-surface">
      <section className="context-surface__section" aria-label={words.ctxSettings}>
        <h3 className="context-surface__section-title t-micro">{words.ctxSettings}</h3>
        <div className="context-surface__settings-card">
          <div>
            <div aria-hidden={!settings.topic || undefined}>
              {words.ctxTopic}: <span>{settings.topic || words.peekEmptyValue}</span>
            </div>
            {!settings.topic && (
              <span className="context-surface__empty-topic">{words.ctxTopic}: {words.peekEmptyValue}</span>
            )}
          </div>
          <div>{words.ctxStyle}: <span>{STYLE_LABEL[settings.style] ?? settings.style}</span></div>
          <div>{words.ctxTurns}: <span>{settings.turnsPerParticipant}</span></div>
          <div>{words.versionMadeAt}: <span>{madeAt}</span></div>
        </div>
      </section>

      <section className="context-surface__section" aria-label={words.ctxParticipants}>
        <h3 className="context-surface__section-title t-micro">{words.ctxParticipants}</h3>
        <div className="context-surface__group">
          {participants.map((participant) => (
            <ContextRow
              key={participant.cardId}
              defaultExpanded
              title={participant.name}
              status={<span className="t-value">{modelLabel(participant.model)}</span>}
              snippet={
                <div className="conversation-context-surface__facts">
                  {participant.role && (
                    <MarkdownPreview
                      className="conversation-context-surface__markdown"
                      text={participant.role}
                      emptyText={words.peekNoText}
                    />
                  )}
                  {!!participant.participantMods?.length && (
                    <div className="conversation-context-surface__guidance">
                      <strong className="t-micro">{words.ctxParticipantMods}</strong>
                      {participant.participantMods.map((mod) => (
                        <div key={mod.cardId}>
                          <strong>{mod.label}</strong>
                          <MarkdownPreview
                            className="conversation-context-surface__markdown"
                            text={mod.instructions.join('\n\n')}
                            emptyText={words.peekNoText}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              }
            />
          ))}
        </div>
      </section>

      <section className="context-surface__section" aria-label={words.ctxSharedContext}>
        <h3 className="context-surface__section-title t-micro">{words.ctxSharedContext}</h3>
        {sharedContext.length === 0 ? (
          <div className="result-empty">{words.ctxNoSharedContext}</div>
        ) : (
          <div className="context-surface__group">
            {sharedContext.map((context) => (
              <ContextRow
                key={context.cardId}
                defaultExpanded
                title={context.label || context.text.split('\n')[0] || words.ctxSharedContext}
                snippet={
                  <MarkdownPreview
                    className="conversation-context-surface__markdown"
                    text={context.text}
                    emptyText={words.peekNoText}
                  />
                }
              />
            ))}
          </div>
        )}
      </section>

      <section className="context-surface__section" aria-label={words.ctxTopLevelMods}>
        <h3 className="context-surface__section-title t-micro">{words.ctxTopLevelMods}</h3>
        {topLevelMods.length === 0 ? (
          <div className="result-empty">{words.ctxNoMods}</div>
        ) : (
          <div className="context-surface__group">
            {topLevelMods.map((mod) => (
              <ContextRow
                key={mod.cardId}
                defaultExpanded
                title={mod.label}
                snippet={
                  <MarkdownPreview
                    className="conversation-context-surface__markdown"
                    text={mod.instructions.join('\n\n')}
                    emptyText={words.peekNoText}
                  />
                }
              />
            ))}
          </div>
        )}
      </section>

      {turns.length > 0 && (
        <section className="context-surface__section" aria-label={words.ctxPerTurn}>
          <h3 className="context-surface__section-title t-micro">{words.ctxPerTurn}</h3>
          <div className="context-surface__group">
            {turns.map((turn, index) => (
              <ContextRow
                key={`${turn.speakerName}-${turn.currentTurn}-${index}`}
                title={`${turn.speakerName} · turn ${turn.currentTurn}/${turn.totalTurns}`}
                snippet={
                  <MarkdownPreview
                    className="version-context-surface__text"
                    text={turn.instruction}
                    emptyText={words.peekNoText}
                    contentRef={wheelGate()}
                  />
                }
              />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
