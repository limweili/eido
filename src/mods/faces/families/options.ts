import { orderFaceDefinition } from '../orderFace'
import { selectFaceDefinition } from '../selectFace'
import type { AnyModFaceDefinition } from '../types'

export const optionFaceDefinitions: readonly AnyModFaceDefinition[] = [
  selectFaceDefinition,
  orderFaceDefinition,
]
