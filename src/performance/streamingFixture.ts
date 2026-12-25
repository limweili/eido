import type { Output, SavedBoard } from '../graph/types'

export function firstOutputVersion(outputs: Output[]) {
  const version = outputs[0]?.versions[0]
  if (!version) throw new Error('Missing Output Version for streaming benchmark')
  return version
}

export function withStreamingFirstOutput(board: SavedBoard): SavedBoard {
  const version = firstOutputVersion(board.outputs)
  return {
    ...board,
    outputs: [
      { ...board.outputs[0], chosenVersionId: version.id },
      ...board.outputs.slice(1),
    ],
    runs: board.runs.map((run) => run.id === version.fromRunId
      ? { ...run, status: 'running', finishedAt: undefined }
      : run),
  }
}
