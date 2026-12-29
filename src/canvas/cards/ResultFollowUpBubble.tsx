import { Copy, FilePlus2 } from 'lucide-react'
import { memo } from 'react'
import type { FollowUpInput, FollowUpMessage } from '../../graph/types'
import { ImagesNotSent, InputReceipts } from './ReplyInputs'
import { CliWork, OnceToolEnded } from '../CliWork'
import { followCardTextLink } from '../cardLinks'
import { words } from '../../shared/words'
import { IconButton } from '../../ui/primitives'
import { RunToolTrail } from './RunToolTrail'

export type RenderedFollowUpMessage = {
  message: FollowUpMessage
  html: string
  sentInputs?: readonly FollowUpInput[]
}

export const FollowUpBubble = memo(function FollowUpBubble({
  message,
  html,
  sentInputs,
  copied,
  onResend,
  onCopy,
  onTurnIntoNote,
}: RenderedFollowUpMessage & {
  copied: boolean
  onResend?: (input: FollowUpInput) => void
  onCopy: (message: FollowUpMessage) => Promise<void>
  onTurnIntoNote: (message: FollowUpMessage) => void
}) {
  const receiver = message.role === 'user' && message.provider && message.model
    ? { provider: message.provider, model: message.model, at: Date.parse(message.createdAt) } : undefined
  return (
    <div
      className={`followup-bubble ${message.role}`}
      role="group"
      aria-label={message.role === 'user' ? words.you : words.followUpAssistant}
    >
      {message.role === 'assistant' && message.toolSteps?.length ? (
        <RunToolTrail
          steps={message.toolSteps}
          running={message.status === 'streaming'}
          selected={false}
        />
      ) : null}
      {message.role === 'assistant' && <CliWork workKey={message.id} text={message.text} />}
      {message.role === 'user' && !!message.inputs?.length && (
        <InputReceipts inputs={message.inputs} onResend={onResend} receiver={receiver} />
      )}
      {receiver && !!sentInputs?.length && <ImagesNotSent inputs={sentInputs} {...receiver} />}
      {html ? (
        <div
          className="bubble-text markdown e-prose t-prose-s"
          onClick={followCardTextLink}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : message.status === 'streaming' ? null : (
        <div className="bubble-text result-empty t-prose-s">{words.transcriptStreaming}</div>
      )}
      {message.status === 'streaming' && (
        <span
          className="streaming-dot"
          role="status"
          aria-label={words.transcriptStreaming}
        />
      )}
      {message.status === 'stopped' && (
        <OnceToolEnded workKey={message.id}><div className="followup-status">{words.followUpStopped}</div></OnceToolEnded>
      )}
      {message.status === 'failed' && (
        <div className="followup-status warn">{words.followUpFailed}</div>
      )}
      {message.role === 'assistant'
        && message.status !== 'streaming'
        && message.text.trim() && (
        <div className="followup-bubble-actions">
          <IconButton
            label={copied ? words.copied : words.copy}
            tooltipOpen={copied}
            icon={<Copy aria-hidden="true" />}
            variant="ghost"
            size="compact"
            className="followup-copy"
            onClick={() => void onCopy(message)}
          />
          <IconButton
            label={words.turnIntoNote}
            icon={<FilePlus2 aria-hidden="true" />}
            variant="ghost"
            size="compact"
            className="followup-note"
            onClick={() => onTurnIntoNote(message)}
          />
        </div>
      )}
    </div>
  )
})
