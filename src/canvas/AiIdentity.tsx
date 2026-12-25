import { Bot, MessageCircle } from 'lucide-react'
import type { AiProvider } from '../brain/aiProviderTypes'

function aiRole(provider: AiProvider) {
  if (provider === 'openrouter') {
    return { icon: MessageCircle, name: 'Chat', detail: 'Can’t open your folders', plural: 'Can’t open your folders' }
  }
  return {
    icon: Bot,
    name: 'Agent',
    detail: 'Works in your folders',
    plural: 'Work in your folders',
  }
}

export function aiRoleLabel(provider: AiProvider) {
  const { name, detail } = aiRole(provider)
  return name + ' · ' + detail
}

type RoleProps = { provider: AiProvider }

export function AiRoleIcon({ provider, size = 14 }: RoleProps & { size?: number }) {
  const { icon: Icon } = aiRole(provider)
  return <Icon className="ai-role-icon" aria-hidden="true" size={size} strokeWidth={1.75} />
}

export function AiRoleHeading({ provider, plural = false }: RoleProps & { plural?: boolean }) {
  const { name, detail, plural: details } = aiRole(provider)
  return (
    <span className="ai-role">
      <AiRoleIcon provider={provider} />
      <strong>{plural ? name + 's' : name}</strong>
      <span className="t-hint">{plural ? details : detail}</span>
    </span>
  )
}
