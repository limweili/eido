import { useEffect, useState } from 'react'
import { useGraph } from '../graph/store'
import type { ProfileRecoveryPointSummary } from '../persistence/profileServiceContract'
import { words } from '../shared/words'
import { ModalShell } from '../ui/overlays'
import { Button, StateWord } from '../ui/primitives'

function formatCopyDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function EarlierCopyRow({
  copy,
  restoring,
  disabled,
  onRestore,
}: {
  copy: ProfileRecoveryPointSummary
  restoring: boolean
  disabled: boolean
  onRestore: () => void
}) {
  const date = formatCopyDate(copy.createdAt)
  return (
    <div className="idea-row">
      <span className="idea-row-date t-value">{date}</span>
      {restoring ? (
        <StateWord tone="running">{words.restoringProfile}</StateWord>
      ) : (
        <Button
          aria-label={`${words.restoreProfile} ${date}`}
          className="empty__action"
          disabled={disabled}
          onClick={onRestore}
        >
          {words.restoreProfile}
        </Button>
      )}
    </div>
  )
}

export function EarlierCopiesDialog({ onClose }: { onClose: () => void }) {
  const listEarlierCopies = useGraph((s) => s.listEarlierCopies)
  const restoreEarlierCopy = useGraph((s) => s.restoreEarlierCopy)
  const [copies, setCopies] = useState<readonly ProfileRecoveryPointSummary[] | null>(null)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    listEarlierCopies().then(
      (found) => { if (current) setCopies(found) },
      () => {
        if (!current) return
        setCopies([])
        setError(words.earlierCopiesUnavailable)
      },
    )
    return () => { current = false }
  }, [listEarlierCopies])

  const restore = async (copyId: string) => {
    setError('')
    setRestoringId(copyId)
    const restored = await restoreEarlierCopy(copyId).catch(() => false)
    setRestoringId(null)
    if (restored === 'busy') setError(words.otherActionRuns)
    else if (restored) onClose()
    else setError(words.earlierCopyRestoreFailed)
  }

  return (
    <ModalShell
      open
      title={words.earlierCopiesTitle}
      subtitle={words.earlierCopiesHint}
      dismissOnBackdrop={false}
      initialFocus="surface"
      onDismiss={() => { if (restoringId === null) onClose() }}
    >
      <div className="earlier-copies">
        {copies === null ? (
          <StateWord tone="running">{words.earlierCopiesLoading}</StateWord>
        ) : copies.length === 0 && !error ? (
          <p className="t-hint">{words.earlierCopiesEmpty}</p>
        ) : copies.map((copy) => (
          <EarlierCopyRow
            key={copy.id}
            copy={copy}
            restoring={restoringId === copy.id}
            disabled={restoringId !== null}
            onRestore={() => void restore(copy.id)}
          />
        ))}
        {error && <p className="idea-error t-hint" role="alert">{error}</p>}
      </div>
    </ModalShell>
  )
}
