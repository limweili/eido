import type { CSSProperties } from 'react'
import { dragBlockingClass } from '../cardInteraction'
import type { OutputVersion } from '../../graph/types'
import { words } from '../../shared/words'
import { Tooltip } from '../../ui/primitives'
import { useToolStatus } from '../CliWork'
import { provisionalReasonLabel } from './cardChrome'

function VersionChip({ version, active, selected, onChoose }: {
  version: OutputVersion
  active: boolean
  selected: boolean
  onChoose: (versionId: string) => void
}) {
  const toolStatus = useToolStatus(version.id)
  const versionLabel = `Version ${version.number}`
  const stoppedLabel = toolStatus === 'still-running'
    ? words.errHarnessStillRunning
    : toolStatus === 'running' ? undefined : provisionalReasonLabel(version.provisionalReason)
  const provisionalLabel = version.provisional ? stoppedLabel : undefined
  const fillState = version.provisional ? 'provisional' : version.accepted ? 'kept' : ''
  return (
    <Tooltip content={provisionalLabel ?? versionLabel}>
      <button
        type="button"
        className={`ver-chip t-value ${dragBlockingClass(selected)} ${active ? 'active' : ''} ${fillState}`}
        aria-current={active ? 'true' : undefined}
        aria-label={provisionalLabel ? `${versionLabel}: ${provisionalLabel}` : versionLabel}
        onClick={() => onChoose(version.id)}
      >
        v{version.number}
      </button>
    </Tooltip>
  )
}

export function VersionSwitcher({
  versions,
  chosenId,
  selected,
  onChoose,
  style,
}: {
  versions: OutputVersion[]
  chosenId: string | undefined
  selected: boolean
  onChoose: (versionId: string) => void
  style?: CSSProperties
}) {
  if (versions.length <= 1) return null
  return (
    <div className="version-switcher" style={style}>
      {versions.map((version) => (
        <VersionChip
          key={version.id}
          version={version}
          active={version.id === chosenId}
          selected={selected}
          onChoose={onChoose}
        />
      ))}
    </div>
  )
}
