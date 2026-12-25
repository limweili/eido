import { countFaceDefinition } from '../countFace'
import { dialFaceDefinition } from '../dialFace'
import { sliderFaceDefinition } from '../sliderFace'
import { switchFaceDefinition } from '../switchFace'
import type { AnyModFaceDefinition } from '../types'

export const rowFaceDefinitions: readonly AnyModFaceDefinition[] = [
  sliderFaceDefinition,
  dialFaceDefinition,
  countFaceDefinition,
  switchFaceDefinition,
]
