import type { RuntimeModes } from '../../../src/shared/runtimeModes'
import type { ReasoningEffortLevel } from './settings'

export type RuntimeSelection = RuntimeModes & {
  providerId: string | null
  modelId: string
  effortLevel?: ReasoningEffortLevel
}
