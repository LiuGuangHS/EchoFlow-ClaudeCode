/** Independent choices. Ultracode overrides effort for execution only. */
export type RuntimeModes = {
  openAIFastMode?: boolean
  claudeFastMode?: boolean
  ultracode?: boolean
}

export type RuntimeConfig = RuntimeModes & {
  providerId: string | null
  modelId: string
  effortLevel?: string
}

export type ReportedServiceTier = 'fast' | 'priority' | 'standard' | 'default' | 'flex' | 'scale'
export type FastModeStatus = ReportedServiceTier | 'cooldown' | 'unconfirmed' | 'unavailable'

export function reportedServiceTier(value: unknown): ReportedServiceTier | undefined {
  switch (value) {
    case 'fast':
    case 'priority':
    case 'standard':
    case 'default':
    case 'flex':
    case 'scale':
      return value
  }
}

export function readRuntimeModes(value: RuntimeModes | Record<string, unknown>): RuntimeModes {
  return {
    ...(typeof value.openAIFastMode === 'boolean' ? { openAIFastMode: value.openAIFastMode } : {}),
    ...(typeof value.claudeFastMode === 'boolean' ? { claudeFastMode: value.claudeFastMode } : {}),
    ...(typeof value.ultracode === 'boolean' ? { ultracode: value.ultracode } : {}),
  }
}

export function sameRuntimeModes(a: RuntimeModes | null | undefined, b: RuntimeModes): boolean {
  return (a?.openAIFastMode ?? false) === (b.openAIFastMode ?? false) &&
    (a?.claudeFastMode ?? false) === (b.claudeFastMode ?? false) &&
    (a?.ultracode ?? false) === (b.ultracode ?? false)
}

export function supportsClaudeFast(model: string): boolean {
  return /(?:^|[./])(?:claude-)?opus-4-[68](?=$|[-:@\[])/i.test(model)
}

export function supportsClaudeXHigh(model: string): boolean {
  return /(?:^|[./])(?:claude-)?(?:opus-4-[78]|(?:opus|sonnet|haiku|fable|mythos)-5)(?=$|[-:@\[])/i.test(model)
}
