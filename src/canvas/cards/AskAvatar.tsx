import type { ReactNode } from 'react'
import type { AiProvider } from '../../brain/aiProviderTypes'
import { AiRoleIcon, aiRoleLabel } from '../AiIdentity'

export function AskAvatar({ provider, color, showLabel = false, children }: { provider: AiProvider; color: string; showLabel?: boolean; children?: ReactNode }) {
  return <span className="ask-avatar" style={{ background: color }} aria-hidden={!showLabel || undefined}>
    <span className="ask-avatar__letter" aria-label={showLabel ? aiRoleLabel(provider) : undefined}>
      <AiRoleIcon provider={provider} size={12} />
    </span>
    {children}
  </span>
}
