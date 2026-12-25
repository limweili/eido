import type { AnyModFaceDefinition } from '../types'
import { filterFaceDefinition } from '../filterFace'
import { matrixFaceDefinition } from '../matrixFace'
import { mixerFaceDefinition } from '../mixerFace'

export const complexFaceDefinitions: readonly AnyModFaceDefinition[] = [
  mixerFaceDefinition,
  filterFaceDefinition,
  matrixFaceDefinition,
]
