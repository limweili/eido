import type { AiExecutionPlan } from './executionPlan'
import { providerOf, type LocalHarnessId } from './aiProviderTypes'
import type { CompletionStream, StreamOptions } from './openRouter'
import { ensureModelWindowsFresh } from './modelWindows'

export type AiExecutionSource = 'in-app' | 'agent-cli'
export type AiExecutionAction =
  | 'ask'
  | 'chain'
  | 'conversation'
  | 'follow-up'
  | 'group-compression'
  | 'variation'

const accessGrantMarker: unique symbol = Symbol('eido.ai-access-grant')

export type AiAccessGrant = Readonly<{
  routeClass: 'byok'
  policyRevision: null
  [accessGrantMarker]: true
}>

export type AiAccessDenial = Readonly<{
  ok: false
  explanation: 'setup'
  code: 'api-key-required'
}>
export type AiAccessDecision =
  | Readonly<{ ok: true; grant: AiAccessGrant }>
  | AiAccessDenial
export type AiAccessFailure = Readonly<{
  ok: false
  reason: 'no-key'
  message: 'errCouldNotReach'
  access: AiAccessDenial
}>

export type AiAccessRequest = Readonly<{
  action?: AiExecutionAction
  source: AiExecutionSource
  byokCredential: string
  requestedModel: string
  providerModelIds: readonly string[]
  executionPlan: AiExecutionPlan
  localCompletions?: Readonly<Partial<Record<LocalHarnessId, CompletionStream>>>
}>
export type EngineAiAccessRequest = AiAccessRequest & Readonly<{
  action: AiExecutionAction
}>

type GrantAuthority = Readonly<{
  credential: string
  completions: Readonly<Partial<Record<LocalHarnessId, CompletionStream>>>
}>

const grantAuthorities = new WeakMap<AiAccessGrant, GrantAuthority>()

export function resolveAiAccess(request: AiAccessRequest): AiAccessDecision {
  const required = new Set(request.executionPlan.providerCallManifest.map(providerOf))
  const credential = required.has('openrouter') ? request.byokCredential.trim() : ''
  if (required.has('openrouter') && !credential) {
    return Object.freeze({ ok: false, explanation: 'setup', code: 'api-key-required' })
  }
  const completions: Partial<Record<LocalHarnessId, CompletionStream>> = {}
  for (const provider of required) {
    if (provider !== 'openrouter') completions[provider] = request.localCompletions?.[provider]
  }
  return Object.freeze({
    ok: true,
    grant: createGrant({ credential, completions: Object.freeze(completions) }),
  })
}

export async function resolveEngineAiAccess(
  request: EngineAiAccessRequest,
  _options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<AiAccessDecision> {
  const decision = resolveAiAccess(request)
  if (decision.ok && grantAuthority(decision.grant).credential) {
    void ensureModelWindowsFresh(request.byokCredential)
  }
  return decision
}

export function aiAccessFailure(access: AiAccessDenial): AiAccessFailure {
  return Object.freeze({ ok: false, reason: 'no-key', message: 'errCouldNotReach', access })
}

function grantAuthority(grant: AiAccessGrant): GrantAuthority {
  const authority = grantAuthorities.get(grant)
  if (!authority || grant[accessGrantMarker] !== true) {
    throw new Error('AI access grant is invalid')
  }
  return authority
}

export function assertAiAccessGrant(grant: AiAccessGrant, _requestedModel: string): void {
  grantAuthority(grant)
}

export function fetchOpenRouterWithAccess(
  grant: AiAccessGrant,
  _requestedModel: string,
  body: string,
  extraHeaders: Readonly<Record<string, string>> = {},
  signal?: AbortSignal,
): Promise<Response> {
  const authority = grantAuthority(grant)
  if (!authority.credential) {
    throw new Error('Local provider access does not use OpenRouter fetch')
  }
  return fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
      Authorization: `Bearer ${authority.credential}`,
    },
    body,
    signal,
  })
}

export function streamLocalCompletionWithAccess(
  grant: AiAccessGrant,
  instruction: string,
  options: StreamOptions,
): Promise<string> | undefined {
  const authority = grantAuthority(grant)
  const { provider } = options
  if (provider === 'openrouter') return undefined
  const completion = authority.completions[provider]
  if (!completion) return Promise.reject(new Error('harness-unavailable'))
  return completion(instruction, options)
}

function createGrant(authority: GrantAuthority): AiAccessGrant {
  const grant: AiAccessGrant = Object.freeze({
    routeClass: 'byok',
    policyRevision: null,
    [accessGrantMarker]: true as const,
  })
  grantAuthorities.set(grant, Object.freeze(authority))
  return grant
}
