import { newId } from '../shared/ids'
import type { TranscriptMessage } from '../graph/types'
import { singleLineName } from './modScope'

export const INCOMPLETE_TURN_NOTE = '\n(This turn is incomplete: the AI stopped before it finished.)'

export function lastTurnBrokeOff(transcript: TranscriptMessage[]): boolean {
  const turns = transcript.filter((m) => m.speakerKind === 'participant')
  return Boolean(turns[turns.length - 1]?.text.endsWith(INCOMPLETE_TURN_NOTE))
}

export function startParticipantMessage(args: {
  participantCardId: string
  speakerName: string
  turnNumber: number
}): TranscriptMessage {
  return {
    id: newId('msg'),
    speakerKind: 'participant',
    speakerName: args.speakerName,
    participantCardId: args.participantCardId,
    text: '',
    turnNumber: args.turnNumber,
    streaming: true,
  }
}

export function userMessage(text: string, speakerName = 'You'): TranscriptMessage {
  return {
    id: newId('msg'),
    speakerKind: 'user',
    speakerName,
    text: text.trim(),
    streaming: false,
  }
}

export function publicMessages(transcript: TranscriptMessage[]): TranscriptMessage[] {
  return transcript.filter((m) => !m.streaming)
}

export function withRoundMessages(
  transcript: readonly TranscriptMessage[],
  round: readonly TranscriptMessage[],
): TranscriptMessage[] {
  const written = new Map(round.map((message) => [message.id, message]))
  const shown = new Set(transcript.map(({ id }) => id))
  return [
    ...transcript.map((message) => written.get(message.id) ?? message),
    ...round.filter(({ id }) => !shown.has(id)),
  ]
}

export function participantTurnCount(
  transcript: TranscriptMessage[],
  participantCardId: string,
): number {
  return transcript.filter(
    (m) => m.speakerKind === 'participant' && m.participantCardId === participantCardId,
  ).length
}

export function flattenTranscript(transcript: TranscriptMessage[]): string {
  return transcript
    .filter((m) => m.text.trim())
    .map((m) => `${singleLineName(m.speakerName)}: ${m.text.trim()}`)
    .join('\n\n')
}

export function transcriptForPrompt(transcript: TranscriptMessage[]): string {
  return flattenTranscript(publicMessages(transcript))
}
