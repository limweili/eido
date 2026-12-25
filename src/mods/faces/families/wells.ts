import { padFaceDefinition } from '../padFace'
import { radarFaceDefinition } from '../radarFace'
import type { AnyModFaceDefinition } from '../types'

export const wellFaceDefinitions: readonly AnyModFaceDefinition[] = [
  padFaceDefinition,
  radarFaceDefinition,
]
