import { useRef } from 'react'
import { openCliWorkFile } from '../brain/cliWork'
import { CliWorkPreview } from './CliWorkPreview'
import { closeSidePreview, keepSidePreview, openPreviewChoice, openPreviewFile, useSidePreview } from './sidePreview'

export function SidePreviewHost() {
  const { preview, kept } = useSidePreview()
  const opener = useRef<HTMLElement | null>(null)
  if (!preview) return null
  const { source, reference, choiceId } = preview
  opener.current = preview.opener
  return <CliWorkPreview
    key={source.owner}
    name={preview.name} document={preview.document} loading={preview.loading}
    kept={kept} onKeep={keepSidePreview} onClose={closeSidePreview} returnFocusRef={opener}
    onOpenFile={reference && (mode => openCliWorkFile(source.ideaId, reference, mode))}
    onRetry={reference && (() => { void openPreviewFile(source, reference, choiceId) })}
    choices={source.choices} activeId={choiceId}
    onSelect={id => {
      const choice = source.choices.find(item => item.id === id)
      if (choice) openPreviewChoice(source, choice)
    }}
  />
}
