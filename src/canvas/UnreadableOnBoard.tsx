import { FileX2 } from 'lucide-react'
import { useState } from 'react'
import { useGraph } from '../graph/store'
import { readUnreadable, type UnreadableRecord } from '../graph/unreadable'
import { words } from '../shared/words'
import { useDialogs } from '../ui/overlays'
import { Button, IconButton, Popover } from '../ui/primitives'

const NAMES: readonly (readonly [kind: string, one: string, many: string])[] = [
  ['connection', 'connection', 'connections'],
  ['output', 'AI answer', 'AI answers'],
  ['highlight', 'highlight', 'highlights'],
  ['intent-event', 'history entry', 'history entries'],
]
const PARTS = new Set(['output-version', 'transcript-message', 'follow-up-message'])

export function UnreadableOnBoard() {
  const records = useGraph((s) => readUnreadable(s.boardSettings)?.records)
  return records?.length ? <UnreadableNotice records={records} /> : null
}

function UnreadableNotice({ records }: { records: readonly UnreadableRecord[] }) {
  const remove = useGraph((s) => s.removeUnreadableRecords)
  const dialogs = useDialogs()
  const [open, setOpen] = useState(false)

  const named = NAMES.map(([kind, one, many]) => (
    [one, many, records.filter((record) => record.kind === kind).length] as [string, string, number]
  ))
  const others = records.filter(({ kind }) => !PARTS.has(kind) && !NAMES.some(([name]) => name === kind)).length
  const parts = [...named, ['other detail', 'other details', others] as [string, string, number]]
    .filter(([, , count]) => count > 0)

  const onRemove = async () => {
    setOpen(false)
    if (await dialogs.confirm({
      title: words.removeUnreadableTitle,
      message: words.removeUnreadableConfirm,
      confirmLabel: words.removeUnreadable,
      tone: 'danger',
    })) remove()
  }

  return (
    <Popover
      preferredWidth={300}
      ariaHasPopup="dialog"
      open={open}
      onOpenChange={setOpen}
      dismissOnTab={false}
      trigger={(
        <IconButton
          className="unreadable-on-board-trigger"
          variant="ghost"
          size="compact"
          label={words.unreadableOnBoard}
          tooltip={open ? null : `${words.unreadableOnBoard}.`}
          icon={<FileX2 aria-hidden="true" focusable="false" />}
        />
      )}
    >
      <div className="unreadable-on-board" role="dialog" aria-label={words.unreadableOnBoard}>
        <span className="t-title">{words.unreadableOnBoard}</span>
        <p className="t-ui">{parts.map(([one, many, count]) => `${count} ${count === 1 ? one : many}`).join(', ')}</p>
        <p className="t-hint">{words.unreadableOnBoardHint}</p>
        <Button size="compact" variant="danger" onClick={() => void onRemove()}>{words.removeUnreadable}</Button>
      </div>
    </Popover>
  )
}
