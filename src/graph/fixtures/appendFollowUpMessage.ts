import type { FollowUpMessage } from '../types'
import { useGraph } from '../store'

export function appendFollowUpMessage(versionId: string, message: FollowUpMessage): void {
  const { commit, outputs } = useGraph.getState()
  const output = outputs.find(({ versions }) => versions.some(({ id }) => id === versionId))
  commit(
    'Append follow-up message',
    (draft) => {
      for (const { versions } of draft.outputs) {
        for (const version of versions) {
          if (version.id !== versionId) continue
          version.followUpThread = {
            collapsed: false,
            ...version.followUpThread,
            messages: [...(version.followUpThread?.messages ?? []), message],
          }
        }
      }
    },
    [{
      type: 'followup.message.added',
      versionId,
      data: {
        outputId: output?.id,
        resultCardId: output?.resultCardId,
        message: structuredClone(message),
      },
    }],
  )
}
