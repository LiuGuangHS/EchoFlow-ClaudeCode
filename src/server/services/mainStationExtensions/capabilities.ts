import { isRecord } from './errors.js'

export type CapabilityLimits = {
  contextWindow?: number
  maxOutputTokens?: number
  inputModalities?: string[]
}

const DEFAULT_ALLOWED_SCOPES = ['echoflow', 'yunwu', 'main']

function positiveTokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1024 ? value : undefined
}

function modalitiesOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const out: string[] = []
  for (const item of value) {
    if (item !== 'text' && item !== 'image') return undefined
    if (!out.includes(item)) out.push(item)
  }
  return out
}

export function parseModelCapabilityMap(
  desktopConfigData: unknown,
  options: { allowedProviderScopes?: string[] } = {},
): Map<string, CapabilityLimits> {
  const out = new Map<string, CapabilityLimits>()
  const root = isRecord(desktopConfigData) ? desktopConfigData : {}
  const section = isRecord(root.modelCapabilities) ? root.modelCapabilities : isRecord(root.data) && isRecord((root.data as Record<string, unknown>).modelCapabilities) ? (root.data as Record<string, unknown>).modelCapabilities as Record<string, unknown> : null
  if (!section || !isRecord(section.rollout) || section.rollout.enabled !== true || !Array.isArray(section.items)) return out
  const allowed = new Set((options.allowedProviderScopes ?? DEFAULT_ALLOWED_SCOPES).map(scope => scope.toLowerCase()))
  for (const entry of section.items) {
    if (!isRecord(entry)) continue
    const modelName = typeof entry.model_name === 'string' ? entry.model_name.trim() : ''
    if (!modelName) continue
    const scope = (typeof entry.provider_scope === 'string' && entry.provider_scope.trim() ? entry.provider_scope.trim() : 'yunwu').toLowerCase()
    if (!allowed.has(scope)) continue
    if (entry.category !== undefined && entry.category !== 'chat') continue
    const contextWindow = positiveTokens(entry.context_window)
    const maxOutputTokens = positiveTokens(entry.max_output_tokens)
    const inputModalities = modalitiesOf(entry.input)
    const limits: CapabilityLimits = {
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(inputModalities ? { inputModalities } : {}),
    }
    if (Object.keys(limits).length > 0) out.set(modelName, limits)
  }
  return out
}

/**
 * Fill only missing model capacity metadata; never overwrite explicit limits.
 */
export function mergeMissingCapabilityLimits(
  modelIds: readonly string[],
  capabilities: Map<string, CapabilityLimits>,
  existing: { contextWindows?: Record<string, number>; maxOutputTokens?: Record<string, number> } = {},
): { contextWindows: Record<string, number>; maxOutputTokens: Record<string, number> } {
  const contextWindows = { ...(existing.contextWindows ?? {}) }
  const maxOutputTokens = { ...(existing.maxOutputTokens ?? {}) }
  for (const id of modelIds) {
    const limits = capabilities.get(id)
    if (!limits) continue
    if (limits.contextWindow !== undefined && !Object.hasOwn(contextWindows, id)) {
      contextWindows[id] = limits.contextWindow
    }
    if (limits.maxOutputTokens !== undefined && !Object.hasOwn(maxOutputTokens, id)) {
      maxOutputTokens[id] = limits.maxOutputTokens
    }
  }
  return { contextWindows, maxOutputTokens }
}

export function applyMissingCapabilityLimits<T extends { id: string; contextWindow?: number; maxOutputTokens?: number }>(
  models: readonly T[],
  capabilities: Map<string, CapabilityLimits>,
): T[] {
  return models.map(model => {
    const limits = capabilities.get(model.id)
    if (!limits) return model
    return {
      ...model,
      ...(model.contextWindow === undefined && limits.contextWindow !== undefined ? { contextWindow: limits.contextWindow } : {}),
      ...(model.maxOutputTokens === undefined && limits.maxOutputTokens !== undefined ? { maxOutputTokens: limits.maxOutputTokens } : {}),
    }
  })
}

export async function fetchMainStationCapabilityMap(
  client: { getJson: (pathname: string) => Promise<{ data: unknown }> },
  options: { providerScope?: string } = {},
): Promise<Map<string, CapabilityLimits>> {
  try {
    const result = await client.getJson('/api/desktop-config')
    return parseModelCapabilityMap(result.data, {
      ...(options.providerScope ? { allowedProviderScopes: [options.providerScope] } : {}),
    })
  } catch {
    return new Map()
  }
}
