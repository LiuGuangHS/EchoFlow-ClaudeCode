import { createHash } from 'node:crypto'
import { z } from 'zod'
import { buildGrokIdentityHeaders, GROK_CLI_BASE_URL } from '../../services/grokAuth/fetch.js'
import {
  buildDeepSeekClientHeaders,
  DEEPSEEK_AUTH_HEADER,
  getDeepSeekPlatformOrigin,
  resolveDeepSeekClientIdentity,
} from '../../services/deepseekAuth/client.js'
import type { ProviderQuota, QuotaProviderId } from '../types/providerQuota.js'
import { hahaGrokOAuthService } from './hahaGrokOAuthService.js'
import { hahaDeepSeekOAuthService } from './hahaDeepSeekOAuthService.js'
import { getNetworkProxyFetchOptions, loadNetworkSettings } from './networkSettings.js'

const wallet = z.object({
  currency: z.enum(['CNY', 'USD']),
  balance: z.string().regex(/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i).refine(value => Number.isFinite(Number(value))),
})
const userSummary = z.object({
  code: z.literal(0),
  data: z.object({
    biz_code: z.literal(0),
    biz_data: z.object({ normal_wallets: z.array(wallet), bonus_wallets: z.array(wallet) }),
  }),
})
const numberField = z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number)]).pipe(z.number().finite().nonnegative())
const billing = z.object({
  config: z.object({
    currentPeriod: z.object({
      type: z.string().trim().min(1),
      start: z.iso.datetime({ offset: true }),
      end: z.iso.datetime({ offset: true }),
    }),
    // Protobuf JSON elides scalar fields whose value is zero.
    creditUsagePercent: numberField.default(0),
    onDemandCap: z.object({ val: numberField.pipe(z.number().int()).default(0) }).optional(),
  }),
})

type CacheEntry = {
  identity: string
  checkedAt: number
  planCheckedAt?: number
  planLabel?: string
  current?: ProviderQuota
  pending?: Promise<ProviderQuota>
}

const cache = new Map<QuotaProviderId, CacheEntry>()
const GROK = 'grok-official'
const FRESH_MS = 300_000
const FORCE_INTERVAL_MS = 15_000
const FAILURE_INTERVAL_MS = 60_000
const PLAN_INTERVAL_MS = 3_600_000

function signedOut(providerId: QuotaProviderId): ProviderQuota {
  return { providerId, signedIn: false, status: 'signed_out', windows: [] }
}

function retryDeadline(header: string | null): string {
  const now = Date.now()
  const deadline = header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? '')
  return new Date(deadline > now && deadline <= 8.64e15 ? deadline : now + FAILURE_INTERVAL_MS).toISOString()
}

async function credential(id: QuotaProviderId) {
  if (id === GROK) {
    const tokens = await hahaGrokOAuthService.ensureFreshTokens()
    if (tokens?.accessToken) return { token: tokens.accessToken, base: GROK_CLI_BASE_URL }
  } else {
    const tokens = await hahaDeepSeekOAuthService.loadTokens()
    const base = getDeepSeekPlatformOrigin()
    if (tokens?.token && tokens.issuer === base) return { token: tokens.token, base }
  }
}

async function fetchQuota(
  providerId: QuotaProviderId,
  entry: CacheEntry,
  base: string,
  token: string,
): Promise<ProviderQuota> {
  const settings = await loadNetworkSettings()
  const headers = providerId === GROK
    ? buildGrokIdentityHeaders(token)
    : new Headers({ ...buildDeepSeekClientHeaders(resolveDeepSeekClientIdentity()), [DEEPSEEK_AUTH_HEADER]: token })
  headers.set('Accept', 'application/json')
  const get = (url: string) => fetch(url, {
    headers, redirect: 'error', signal: AbortSignal.timeout(10_000),
    ...getNetworkProxyFetchOptions(settings, url),
  })
  if (providerId === GROK && (entry.planCheckedAt === undefined || Date.now() - entry.planCheckedAt >= PLAN_INTERVAL_MS)) {
    // The plan label is optional. A settings outage must not hide valid billing data.
    try {
      const res = await get(base + '/settings')
      if (res.ok) {
        const settings = await res.json() as { subscription_tier_display?: unknown }
        const label = settings.subscription_tier_display
        if (typeof label === 'string' && label.length <= 100 && !label.includes(token)) entry.planLabel = label.trim()
        entry.planCheckedAt = Date.now()
      } else {
        await res.body?.cancel()
      }
    } catch {
      // Only reuse the label associated with this credential.
    }
  }

  const response = await get(base + (providerId === GROK ? '/billing?format=credits' : '/api/v0/users/get_user_summary'))
  const result: ProviderQuota = {
    providerId, signedIn: true, status: 'ok', windows: [], fetchedAt: new Date(Date.now()).toISOString(),
    ...(entry.planLabel && { planLabel: entry.planLabel }),
  }
  if (!response.ok) {
    await response.body?.cancel()
    const httpStatus = response.status
    if (providerId === GROK && httpStatus === 412) {
      return { ...result, status: 'local_only', noticeCode: 'grok_team_no_personal_quota' }
    }
    if (httpStatus === 401 || httpStatus === 403) return { ...result, status: 'unauthorized', httpStatus }
    if (httpStatus === 429) {
      return { ...result, status: 'rate_limited', httpStatus, rateLimitedUntil: retryDeadline(response.headers.get('retry-after')) }
    }
    return { ...result, status: 'unavailable', httpStatus }
  }

  const payload = await response.json()
  if (providerId === GROK) {
    const { config } = billing.parse(payload)
    const { start, end, type } = config.currentPeriod
    const periodMs = Date.parse(end) - Date.parse(start)
    if (periodMs <= 0) return { ...result, status: 'unavailable' }
    const usedPercent = Math.min(100, config.creditUsagePercent)
    result.windows.push({
      id: type === 'USAGE_PERIOD_TYPE_WEEKLY' ? 'seven_day' : 'current_period',
      periodMs, usedPercent, remainingPercent: 100 - usedPercent, resetsAt: new Date(end).toISOString(),
    })
    if (config.onDemandCap?.val) result.onDemandCapCents = config.onDemandCap.val
  } else {
    if (payload?.code === 40003) return { ...result, status: 'unauthorized', httpStatus: 401 }
    const data = userSummary.parse(payload).data.biz_data
    result.balance = { normalWallets: data.normal_wallets, bonusWallets: data.bonus_wallets }
  }
  return result
}

/** One in-memory entry per desktop account type. Neither credentials nor upstream errors reach the renderer. */
export async function getProviderQuota(providerId: QuotaProviderId, force = false): Promise<ProviderQuota> {
  let auth
  try {
    auth = await credential(providerId)
  } catch {
    cache.delete(providerId)
    return { providerId, signedIn: true, status: 'unavailable', windows: [] }
  }
  if (!auth) {
    cache.delete(providerId)
    return signedOut(providerId)
  }
  const identity = createHash('sha256').update(JSON.stringify([auth.base, auth.token])).digest('hex')
  let entry = cache.get(providerId)
  if (entry?.identity !== identity) {
    entry = { identity, checkedAt: 0 }
    cache.set(providerId, entry)
  }
  if (entry.pending) return entry.pending
  const last = entry.current
  if (last) {
    const ttl = last.status === 'ok' || last.status === 'local_only' ? FRESH_MS : FAILURE_INTERVAL_MS
    if (last.rateLimitedUntil && Date.parse(last.rateLimitedUntil) > Date.now()) return last
    if (Date.now() - entry.checkedAt < (force ? FORCE_INTERVAL_MS : ttl)) return last
  }
  entry.pending = fetchQuota(providerId, entry, auth.base, auth.token)
    .catch((): ProviderQuota => ({ providerId, signedIn: true, status: 'unavailable', windows: [] }))
    .then(result => {
      if (cache.get(providerId) !== entry) return signedOut(providerId)
      entry.checkedAt = Date.now()
      if (last && (result.status === 'unavailable' || result.status === 'rate_limited')) {
        result.windows = last.windows
        result.balance = last.balance
        result.onDemandCapCents = last.onDemandCapCents
        result.planLabel = entry.planLabel
        result.fetchedAt = last.fetchedAt
      }
      entry.current = result
      return result
    })
    .finally(() => { delete entry.pending })
  return entry.pending
}
