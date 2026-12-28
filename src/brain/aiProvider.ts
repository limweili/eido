import {
  DEFAULT_LOCAL_HARNESS_SETTINGS,
  AI_PROVIDERS,
  isLocalHarness,
  type LocalHarnessId,
  type LocalHarnessSettings,
} from './aiProviderTypes'
import {
  AiError,
  type CompletionStream,
  type StreamOptions,
} from './openRouter'
import { withoutUnavailableAssets } from './leftOut'
import { openRoomInput } from './roomInput'
import { startCliWork } from './cliWork'
import { parseCliSkill } from './cliSkill'
import { createAiHarnessRunRequest, validAiHarnessAssets } from '../../electron/aiHarnessBridgeContract'
import { THINKING_PARTNER_GUIDANCE } from '../shared/openRouterProtocol'
import { isProfileReviewExecution } from '../shared/profileReviewPolicy'
import { useGraph } from '../graph/store'

type ProviderSettings = Readonly<{
  harnesses?: Partial<Record<LocalHarnessId, LocalHarnessSettings>>
}>

export function localProviderCompletions(
  settings: ProviderSettings,
): Readonly<Partial<Record<LocalHarnessId, CompletionStream>>> {
  if (isProfileReviewExecution()) return Object.freeze({})
  const completions: Partial<Record<LocalHarnessId, CompletionStream>> = {}
  for (const provider of AI_PROVIDERS) {
    if (!isLocalHarness(provider)) continue
    const command = settings.harnesses?.[provider]?.command
      || DEFAULT_LOCAL_HARNESS_SETTINGS[provider].command
    const paused = settings.harnesses?.[provider]?.paused
    completions[provider] = async (instruction, options) => {
      if (paused) throw new AiError('harness-paused')
      return streamHarnessCompletion(provider, command, instruction, options)
    }
  }
  return Object.freeze(completions)
}

async function streamHarnessCompletion(
  provider: LocalHarnessId,
  command: string,
  instruction: string,
  options: StreamOptions,
): Promise<string> {
  const bridge = typeof window === 'undefined' ? undefined : window.eidoAiHarness
  if (!bridge) throw new AiError('harness-unavailable')

  const { cli, conversation, signal } = options
  const ideaId = cli?.ideaId
  const workspaceId = cli?.workspaceId
  const commandToken = cli && parseCliSkill(cli.task)
  let skill = commandToken
  const work = cli && startCliWork(cli.workKey, provider, workspaceId)
  let activeId: string | undefined
  const onAbort = () => {
    if (activeId) void bridge.cancel(activeId)
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    if (workspaceId && !ideaId) throw new AiError('workspace-unavailable')
    if (workspaceId && !cli?.assertWorkspace) {
      const workspace = await window.eidoWorkspaces?.describe(workspaceId).catch(() => undefined)
      if (!workspace) throw new AiError('workspace-unavailable')
    }
    if (commandToken) {
      const skills = await window.eidoWorkspaces?.skills(provider, workspaceId)
      const matches = skills?.filter(item => item.name === commandToken.name).length ?? 0
      if (commandToken.name === 'skills' || matches > 1 || (!matches && !commandToken.args)) throw new AiError('unknown-skill')
      if (!matches) skill = undefined
    }

    const send = async (text: string, assets: StreamOptions['assets'], thread: StreamOptions['conversation']) => {
      if (signal?.aborted) throw new AiError('canceled')
      const task = cli?.task.trim() ?? ''
      const available = withoutUnavailableAssets(skill ? withSkillMarker(text, task) : text, assets)
      const content = available.text
      const prompt = thread?.checkpoint
        ? (skill ? content : 'Continue')
        : cli?.groupChat
          ? [options.systemPrompt, FILE_GUIDANCE, SOURCE_GUIDANCE, options.variationNote, content].filter(Boolean).join('\n\n')
          : harnessPrompt(content, options.systemPrompt, options.variationNote, !!ideaId)
      const request = createAiHarnessRunRequest(
        provider, command, options.model, options.reasoningEffort, prompt,
        (available.assets ?? []).map(({ kind, name, mimeType, dataUrl }) => ({ kind, name, mimeType, dataUrl })),
        undefined,
        thread && { ...thread, context: JSON.stringify(['eido-thinking-partner-v2', cli?.groupChat ? cli.groupChat.systemPrompt ?? '' : options.systemPrompt]) },
      )
      if (!validAiHarnessAssets(request.assets)) throw new AiError('harness-attachments')
      if (cli?.assertWorkspace) await cli.assertWorkspace()
      if (signal?.aborted) throw new AiError('canceled')
      if (useGraph.getState().settings.harnesses?.[provider]?.paused) throw new AiError('harness-paused')
      activeId = request.requestId
      try {
        const interactive = !!(ideaId && thread && cli?.onInput && bridge.steer && !skill && !request.assets.length)
        const run = bridge.run({
          ...request,
          ...(interactive ? { interactive: true as const } : {}),
          ...(ideaId ? { ideaId } : {}),
          ...(ideaId && cli?.cardId ? { cardId: cli.cardId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(skill ? { skill } : {}),
        }, options.onChunk, options.onAnswerRestart, work?.activity,
        permissions => work?.permissions(permissions, (permissionId, allow) => {
          void bridge.answer?.(request.requestId, permissionId, allow)
        }))
        if (!interactive || !cli?.onInput || !bridge.steer) return await run
        const steer = bridge.steer
        const accepted = cli.onInput
        const closeInput = openRoomInput(cli.workKey, async message => {
          try {
            await cli.assertWorkspace?.()
          } catch {
            return 'next-turn'
          }
          if (signal?.aborted || activeId !== request.requestId
            || useGraph.getState().settings.harnesses?.[provider]?.paused) return 'next-turn'
          const body = cli.inputText ? cli.inputText(message) : message.text
          if (!body) return 'next-turn'
          const outcome = await steer(request.requestId, message.id, body)
          if (outcome === 'accepted') accepted(message)
          return outcome
        })
        try {
          return await run
        } finally {
          activeId = undefined
          await closeInput()
        }
      } finally {
        activeId = undefined
      }
    }

    let result = await send(instruction, options.assets, conversation)
    if (!result.ok && result.error === 'needs-history' && conversation?.checkpoint && cli?.recover) {
      const replay = await cli.recover()
      result = await send(replay.instruction, replay.assets, {
        key: conversation.key, message: replay.message ?? conversation.message, history: replay.history,
      })
    }
    if (!result.ok) throw new AiError(result.error === 'unavailable' ? 'harness-unavailable' : result.error)
    work?.finish('done')
    return result.text
  } catch (error) {
    work?.finish(signal?.aborted || (error instanceof AiError && error.message === 'replay-declined') ? 'stopped' : 'failed')
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

function withSkillMarker(text: string, task: string): string {
  const marker = 'Use the selected skill with the supplied arguments.'
  const heading = '## TASK\n'
  if (text.startsWith(heading + task)) return heading + marker + text.slice(heading.length + task.length)
  if (text.endsWith(task)) return text.slice(0, -task.length) + marker
  const prefix = '\nYou: '
  const last = text.lastIndexOf(prefix + task)
  if (last < 0) return text
  const start = last + prefix.length
  return text.slice(0, start) + marker + text.slice(start + task.length)
}

const FILE_GUIDANCE =
  'When asked for a page, report or other document, save it as a file in the current folder. Reply with a short summary ' +
  'and a Markdown link that uses the file name alone, such as [report.html](report.html). ' +
  'Do not paste the contents of a saved file into the reply unless asked. ' +
  'Keep a web page in one file that works offline. Write its text, tables and charts directly as HTML, CSS and SVG, not with a script.'

const SOURCE_GUIDANCE = 'Name a web source by its site. Link only its normal page address, never a long redirect link.'

function harnessPrompt(instruction: string, systemPrompt: string, variationNote: string | undefined, files: boolean): string {
  return [
    systemPrompt.trim() ? `Additional guidance:\n${systemPrompt.trim()}` : '',
    THINKING_PARTNER_GUIDANCE,
    files ? FILE_GUIDANCE : '',
    SOURCE_GUIDANCE,
    variationNote?.trim() ? variationNote.trim() : '',
    '## INSTRUCTION',
    instruction,
  ].filter(Boolean).join('\n\n')
}
