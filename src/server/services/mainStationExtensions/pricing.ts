import { getNetworkProxyFetchOptions, loadNetworkSettings } from '../networkSettings.js'
import { isRecord } from './errors.js'

export const PRICING_CACHE_TTL_MS = 60_000
export const PRICING_TIMEOUT_MS = 15_000

export type PricingRow = {
  model_name: string
  model_ratio?: number | string
  completion_ratio?: number | string
  model_price?: number | string
  quota_type?: number | string
  supported_endpoint_types?: string[]
  model_type?: string
  tags?: string
  enable_groups?: string[]
}

export type PricingSnapshot = {
  rows: PricingRow[]
  groupRatio: Record<string, number>
  byModel: Map<string, PricingRow>
  fetchedAt: number
}

export type ModelReferencePricing = {
  inputPerMillionUsd?: number
  outputPerMillionUsd?: number
  fixedPriceUsd?: number
  priceLabel?: string
}

type CacheEntry = { at: number; snapshot: PricingSnapshot }

const cache = new Map<string, CacheEntry>()
const flights = new Map<string, Promise<PricingSnapshot>>()

function finite(value: unknown): number | undefined {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isFinite(num) ? num : undefined
}

function includesAny(value: string, needles: string[]): boolean {
  const lower = value.toLowerCase()
  return needles.some(needle => lower.includes(needle))
}

function hasWord(value: string, words: string[]): boolean {
  const lower = value.toLowerCase()
  return words.some(word => new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`, 'u').test(lower))
}

function nonChatByName(id: string): boolean {
  const value = id.toLowerCase()
  if (hasWord(value, ['image', 'images', 'imagen']) || includesAny(value, ['dall-e', 'dalle', 'midjourney', 'mj_', 'stable-diffusion', 'flux', 'ideogram', 'recraft', 'kolors', 'seedream'])) return true
  if (hasWord(value, ['video', 'sora', 'veo', 'kling', 'hailuo', 'vidu', 'luma', 'runway', 'pixverse']) || includesAny(value, ['seedance', 'wanx'])) return true
  if (hasWord(value, ['tts', 'stt', 'whisper', 'audio', 'speech', 'voice', 'suno', 'realtime', 'music'])) return true
  if (includesAny(value, ['embed', 'text2vec', 'moderation', 'rerank']) || hasWord(value, ['bge', 'm3e', 'ada', 'curie'])) return true
  return false
}

export function isChatPricingModel(raw: PricingRow | Record<string, unknown>): boolean {
  if (!isRecord(raw)) return false
  const id = typeof raw.model_name === 'string' ? raw.model_name.trim() : ''
  if (!id || nonChatByName(id)) return false
  const modelType = typeof raw.model_type === 'string' ? raw.model_type.trim() : ''
  if (modelType.includes('对话')) return true
  const normalizedType = modelType.toLowerCase()
  if (normalizedType === 'chat' || normalizedType === 'text') return true
  if (includesAny(modelType, ['图像', '绘画', 'image', '视频', 'video', '音频', '语音', 'audio', 'tts', 'stt', '音乐', '向量', 'embed', '检索', 'rerank'])) {
    return false
  }
  const endpoints = Array.isArray(raw.supported_endpoint_types)
    ? raw.supported_endpoint_types.filter((item): item is string => typeof item === 'string')
    : []
  if (endpoints.length > 0) {
    const joined = endpoints.join(',').toLowerCase()
    const chatEndpoint = endpoints.some(item => /chat|completions|responses|anthropic|messages/i.test(item))
    if (!chatEndpoint && includesAny(joined, ['image-generation', 'image', '文生图', '图生图', '生图', '绘画', 'video', '视频', 'tts', 'stt', 'audio', 'speech', '语音', 'embedding', 'rerank'])) {
      return false
    }
  }
  if (typeof raw.tags === 'string' && includesAny(raw.tags, ['文生图', '图生图', '生图', '绘画', '文生视频', '图生视频', '文本转语音', '转录', '音乐', '向量', '嵌入', '重排'])) {
    return false
  }
  return true
}

export function groupRatioOf(body: unknown): Record<string, number> {
  if (!isRecord(body) || !isRecord(body.group_ratio)) return {}
  const out: Record<string, number> = {}
  for (const [name, value] of Object.entries(body.group_ratio)) {
    if (!name) continue
    const ratio = finite(value)
    if (ratio !== undefined) out[name] = ratio
  }
  return out
}

function rowGroupRatio(row: PricingRow, groupRatio: Record<string, number>, preferredGroup?: string): number {
  if (preferredGroup && groupRatio[preferredGroup] !== undefined) return groupRatio[preferredGroup]
  if (Array.isArray(row.enable_groups) && row.enable_groups.length > 0) {
    let min = Number.POSITIVE_INFINITY
    for (const group of row.enable_groups) {
      if (typeof group !== 'string' || !group) continue
      const ratio = groupRatio[group]
      if (ratio !== undefined && ratio < min) min = ratio
    }
    if (Number.isFinite(min)) return min
  }
  return 1
}

function roundPrice(value: number): number {
  return Number(value.toFixed(6))
}

function formatUsd(value: number): string {
  if (value >= 1) return `$${Number(value.toFixed(2))}`
  if (value >= 0.01) return `$${Number(value.toFixed(3))}`
  return `$${Number(value.toPrecision(3))}`
}

export function referencePricingFor(row: PricingRow, groupRatio: Record<string, number>, preferredGroup?: string): ModelReferencePricing {
  const group = rowGroupRatio(row, groupRatio, preferredGroup)
  const modelRatio = finite(row.model_ratio)
  const completionRatio = finite(row.completion_ratio)
  const modelPrice = finite(row.model_price)
  const quotaType = finite(row.quota_type)
  const isFixed = modelPrice !== undefined && modelPrice >= 0 && (quotaType === 1 || modelRatio === undefined)
  if (isFixed) {
    const fixedPriceUsd = roundPrice(modelPrice * group)
    return { fixedPriceUsd, priceLabel: `${formatUsd(fixedPriceUsd)} / call` }
  }
  if (modelRatio !== undefined) {
    const inputPerMillionUsd = roundPrice(modelRatio * 2 * group)
    const outputPerMillionUsd = completionRatio !== undefined ? roundPrice(modelRatio * completionRatio * 2 * group) : undefined
    const priceLabel = outputPerMillionUsd !== undefined
      ? `${formatUsd(inputPerMillionUsd)} in / ${formatUsd(outputPerMillionUsd)} out per 1M`
      : `${formatUsd(inputPerMillionUsd)} in per 1M`
    return {
      inputPerMillionUsd,
      ...(outputPerMillionUsd !== undefined ? { outputPerMillionUsd } : {}),
      priceLabel,
    }
  }
  return {}
}

export function clearMainStationPricingCache(): void {
  cache.clear()
  flights.clear()
}

export async function fetchMainStationPricing(
  baseUrl: string,
  options: { refresh?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<PricingSnapshot> {
  const key = baseUrl.replace(/\/+$/, '')
  const cached = cache.get(key)
  if (!options.refresh && cached && Date.now() - cached.at < PRICING_CACHE_TTL_MS) {
    return cached.snapshot
  }
  const existing = flights.get(key)
  if (existing) return existing

  const flight = (async () => {
    const fetchImpl = options.fetchImpl ?? fetch
    const url = `${key}/api/pricing`
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(PRICING_TIMEOUT_MS),
      ...getNetworkProxyFetchOptions(await loadNetworkSettings(), url),
    })
    if (!response.ok) throw new Error(`pricing returned HTTP ${response.status}`)
    const body = await response.json() as unknown
    const data = isRecord(body) ? body.data : undefined
    const rows = Array.isArray(data)
      ? data.filter((row): row is PricingRow => isRecord(row) && typeof row.model_name === 'string' && row.model_name.trim() !== '')
      : null
    if (!rows || rows.length === 0) throw new Error('pricing payload has no model rows')
    const snapshot: PricingSnapshot = {
      rows,
      groupRatio: groupRatioOf(body),
      byModel: new Map(rows.map(row => [row.model_name.trim(), row])),
      fetchedAt: Date.now(),
    }
    cache.set(key, { at: Date.now(), snapshot })
    return snapshot
  })().finally(() => {
    flights.delete(key)
  })
  flights.set(key, flight)
  return flight
}

export type FilterableModel = {
  id: string
  pricing?: ModelReferencePricing
  priceLabel?: string
}

export function filterAndTagModelsWithPricing<T extends FilterableModel>(
  models: readonly T[],
  snapshot: PricingSnapshot,
  options: { preferredGroup?: string } = {},
): T[] {
  const out: T[] = []
  for (const model of models) {
    const row = snapshot.byModel.get(model.id)
    if (!row) {
      out.push(model)
      continue
    }
    if (!isChatPricingModel(row)) continue
    const pricing = referencePricingFor(row, snapshot.groupRatio, options.preferredGroup)
    out.push({
      ...model,
      ...(Object.keys(pricing).length > 0 ? { pricing } : {}),
      ...(pricing.priceLabel ? { priceLabel: pricing.priceLabel } : {}),
    })
  }
  return out
}

export async function applyMainStationPricingFilter<T extends FilterableModel>(
  result: { ok: true; models: T[] } | { ok: false },
  baseUrl: string,
  options: { enabled?: boolean; fetchImpl?: typeof fetch; groupName?: string } = {},
): Promise<typeof result> {
  if (!result.ok || options.enabled === false) return result
  try {
    const snapshot = await fetchMainStationPricing(baseUrl, { fetchImpl: options.fetchImpl })
    const models = filterAndTagModelsWithPricing(result.models, snapshot, { preferredGroup: options.groupName })
    return models.length > 0 ? { ...result, models } : result
  } catch {
    return result
  }
}
