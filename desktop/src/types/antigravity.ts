import type { AntigravityResult } from '../lib/desktopHost/types'

/** Optional metadata from a successful management-only ACP session. */
export type AntigravityAccount = Extract<AntigravityResult, { state: 'signed-in' }> & {
  version?: string
  tierName?: string
  currentModelId?: string
  currentEffortLevel?: string
  supportedReasoningEfforts?: string[]
  models?: Array<{ id: string; name: string }>
}
