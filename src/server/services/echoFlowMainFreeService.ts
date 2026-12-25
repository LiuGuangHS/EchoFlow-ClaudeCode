import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { getAppVersion } from '../../utils/userAgent.js'
import { EchoFlowMainFreeSourceSchema, type EchoFlowMainFreeSource } from '../types/provider.js'
import {
  echoFlowAccountService,
  EchoFlowApiError,
  ECHOFLOW_BASE_URLS,
  usableKey,
  type EchoFlowApiService,
} from './echoflowApiService.js'
import { getEchoFlowConfigDir, getEchoFlowInternalDir } from './echoFlowConfigRoot.js'
import { getNetworkProxyFetchOptions, loadNetworkSettings } from './networkSettings.js'
import { PRODUCT_CLI_COMMAND } from '../../utils/productIdentity.generated.js'

export const ECHOFLOW_MAIN_FREE_BASE_URL = `${ECHOFLOW_BASE_URLS.main}/desktop/v1`

// Wire-contract header name defined by the main-station gateway.
const MAIN_FREE_ATTEST_HEADER = 'X-OpenLux-Desktop'
const ATTEST_PREFIX = 'dsk-'
const RENEW_MARGIN_MS = 24 * 60 * 60_000
const REQUEST_TIMEOUT_MS = 15_000
const CATALOG_TIMEOUT_MS = 8_000
const STATUS_TTL_MS = 30_000

export type EchoFlowMainFreeErrorCode =
  | 'session_required'
  | 'token_unavailable'
  | 'free_not_enabled'
  | 'attest_failed'
  | 'catalog_failed'
  | 'model_not_free'
  | 'store_unreadable'

export class EchoFlowMainFreeError extends Error {
  constructor(
    readonly code: EchoFlowMainFreeErrorCode,
    readonly status?: number,
    readonly detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'EchoFlowMainFreeError'
  }
}

export type EchoFlowFreeTierSummary = {
  signedIn: boolean
  ready: boolean
  enabled: boolean
  expiresAt?: number
  freeModels: string[]
  /** Free models the station also delivers as chat models. Empty when the station reports none. */
  chatFreeModels: string[]
  perMinute?: number
  perDay?: number
  usedToday?: number
  remainingToday?: number
  resetAt?: number
  message?: string
}

const attestEnvelopeSchema = z.object({
  success: z.boolean().optional(),
  message: z.string().optional(),
  data: z.object({
    key: z.string().optional(),
    expires_at: z.number().optional(),
  }).passthrough().optional(),
}).passthrough()

const freeTierEnvelopeSchema = z.object({
  success: z.boolean().optional(),
  message: z.string().optional(),
  data: z.object({
    enabled: z.boolean().optional(),
    free_models: z.array(z.string()).optional(),
    per_user_rpm: z.number().optional(),
    per_user_daily_requests: z.number().optional(),
    used_today: z.number().optional(),
    remaining_today: z.number().optional(),
    daily_reset_at: z.number().optional(),
  }).passthrough().optional(),
}).passthrough()

const deliveryEnvelopeSchema = z.object({
  success: z.boolean().optional(),
  message: z.string().optional(),
  data: z.object({
    free_models: z.array(z.string()).optional(),
    chat_models: z.array(z.string()).optional(),
    intent: z.object({
      configured: z.union([z.boolean(), z.number()]).optional(),
      chat_models: z.array(z.string()).optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough()

export type EchoFlowModelDelivery = {
  freeModels: string[]
  /** Station-declared chat models; absent from the envelope when the station omits it. */
  chatModels?: string[]
  intentChatModels?: string[]
  intentConfigured?: boolean
}

/**
 * Free models the station also delivers for chat. The station may express this
 * through `chat_models` or through `intent.chat_models`, so both are accepted.
 * A station that reports neither keeps every free model usable: the free list
 * itself is the only statement we can rely on.
 */
export function chatCapableFreeModels(delivery: EchoFlowModelDelivery): string[] {
  const declared = delivery.chatModels ?? delivery.intentChatModels
  if (!declared) return delivery.freeModels
  const chat = new Set(declared)
  return delivery.freeModels.filter(model => chat.has(model))
}

const storedStateSchema = z.object({
  schemaVersion: z.literal(1),
  deviceId: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/),
  attest: z.object({
    userId: z.string().min(1),
    key: z.string().startsWith(ATTEST_PREFIX),
    expiresAt: z.number(),
    savedAt: z.number(),
  }).passthrough().optional(),
}).passthrough()

type StoredState = z.infer<typeof storedStateSchema>
type StoredAttest = NonNullable<StoredState['attest']>

export function mainFreeAttestHeaders(key: string): Record<string, string> {
  return { [MAIN_FREE_ATTEST_HEADER]: key }
}

function uniqueNames(values: readonly (string | undefined)[] | undefined): string[] {
  if (!Array.isArray(values)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function attestExpiryMs(key: string): number | undefined {
  if (!key.startsWith(ATTEST_PREFIX)) return undefined
  const payload = key.slice(ATTEST_PREFIX.length).split('.')[0]
  if (!payload) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: unknown }
    return typeof parsed.exp === 'number' && Number.isFinite(parsed.exp) ? parsed.exp * 1000 : undefined
  } catch {
    return undefined
  }
}

function isDisabledToken(status?: string): boolean {
  return /^(?:0|2|3|4|disabled|expired|revoked|inactive|exhausted)$/i.test(status?.trim() ?? '')
}

export class EchoFlowMainFreeService {
  private readonly writes = new Map<string, Promise<void>>()
  private inflightAttest?: { key: string; result: Promise<StoredAttest> }
  private statusCache?: { summary: EchoFlowFreeTierSummary; fetchedAt: number; userId?: string }
  private inflightStatus?: { generation: number; promise: Promise<EchoFlowFreeTierSummary> }
  private deliveryCache?: { delivery: EchoFlowModelDelivery; at: number }
  private generation = 0

  constructor(private readonly accounts: EchoFlowApiService = echoFlowAccountService) {}

  private statePath(): string {
    return path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'echoflow-main-free.json')
  }

  private async readState(): Promise<StoredState> {
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code === 'ENOENT') return { schemaVersion: 1, deviceId: randomBytes(20).toString('hex') }
      throw new EchoFlowMainFreeError('store_unreadable', undefined, 'unable to read the local free-tier store')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new EchoFlowMainFreeError('store_unreadable', undefined, 'local free-tier store is not valid JSON')
    }
    if (parsed && typeof parsed === 'object' && 'schemaVersion' in parsed &&
        (parsed as { schemaVersion: unknown }).schemaVersion !== 1) {
      throw new EchoFlowMainFreeError('store_unreadable', undefined, 'unsupported local free-tier store version')
    }
    const result = storedStateSchema.safeParse(parsed)
    if (!result.success) {
      throw new EchoFlowMainFreeError('store_unreadable', undefined, 'local free-tier store failed validation')
    }
    return result.data
  }

  private async updateState(update: (state: StoredState) => StoredState): Promise<StoredState> {
    const next = (this.writes.get('state') ?? Promise.resolve()).then(async () => {
      const current = await this.readState()
      const updated = update(current)
      const file = this.statePath()
      await fs.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp.${randomBytes(4).toString('hex')}`
      try {
        await fs.writeFile(tmp, `${JSON.stringify({ ...updated, schemaVersion: 1 }, null, 2)}\n`, { mode: 0o600 })
        await fs.rename(tmp, file)
        await fs.chmod(file, 0o600).catch(() => {})
      } catch (error) {
        await fs.rm(tmp, { force: true }).catch(() => {})
        throw error
      }
      return updated
    })
    this.writes.set('state', next.then(() => {}, () => {}))
    return next
  }

  private async bearerJson<T>(
    pathname: string,
    bearer: string,
    init: { method?: string; body?: string } = {},
    timeoutMs = REQUEST_TIMEOUT_MS,
    signal?: AbortSignal,
    failureCode: EchoFlowMainFreeErrorCode = 'attest_failed',
  ): Promise<{ status: number; body: T }> {
    const url = `${ECHOFLOW_BASE_URLS.main}${pathname}`
    const timeout = AbortSignal.timeout(timeoutMs)
    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${bearer}`,
        Accept: 'application/json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: init.body } : {}),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...getNetworkProxyFetchOptions(await loadNetworkSettings(), url),
    }).catch((error) => {
      if (signal?.aborted) throw error
      throw new EchoFlowMainFreeError(failureCode, undefined, error instanceof Error ? error.message : String(error))
    })
    const body = await response.json().catch(() => null) as T
    return { status: response.status, body }
  }

  /** Fetch the server-owned model delivery with a call token. */
  async fetchModelDelivery(skKey: string, signal?: AbortSignal): Promise<EchoFlowModelDelivery> {
    const { status, body } = await this.bearerJson<unknown>(
      '/api/desktop-config/model-delivery', skKey, {}, CATALOG_TIMEOUT_MS, signal, 'catalog_failed',
    )
    const envelope = deliveryEnvelopeSchema.safeParse(body)
    if (status < 200 || status >= 300 || !envelope.success || envelope.data.success !== true || !envelope.data.data) {
      throw new EchoFlowMainFreeError('catalog_failed', status, envelope.success ? envelope.data.message : undefined)
    }
    const data = envelope.data.data
    const intentChatModels = uniqueNames(data.intent?.chat_models)
    return {
      freeModels: uniqueNames(data.free_models),
      ...(data.chat_models !== undefined ? { chatModels: uniqueNames(data.chat_models) } : {}),
      ...(intentChatModels.length ? { intentChatModels } : {}),
      ...(data.intent?.configured !== undefined ? { intentConfigured: Boolean(data.intent.configured) } : {}),
    }
  }

  /** Fetch the server-owned free model list with a call token. */
  async fetchFreeModelIds(skKey: string, signal?: AbortSignal): Promise<string[]> {
    return (await this.fetchModelDelivery(skKey, signal)).freeModels
  }

  private async issueAttest(force: boolean, signal?: AbortSignal): Promise<StoredAttest> {
    const session = this.accounts.liveSessionCredential('main')
    if (!session) throw new EchoFlowMainFreeError('session_required')

    const existing = await this.readState()
    if (!force && existing.attest && existing.attest.userId === session.userId &&
        existing.attest.expiresAt - Date.now() > RENEW_MARGIN_MS) {
      return existing.attest
    }

    const generation = this.generation
    const deviceId = existing.deviceId
    let status: number
    let parsed: z.infer<typeof attestEnvelopeSchema>
    try {
      const result = await this.accounts.requestWithSession<unknown>(
        '/api/desktop/attest',
        {
          method: 'POST',
          body: JSON.stringify({ device_id: deviceId, app_version: getAppVersion().slice(0, 32) }),
          ...(signal ? { signal } : {}),
        },
      )
      status = result.status
      parsed = attestEnvelopeSchema.parse(result.data)
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof EchoFlowApiError) {
        if (error.code === 'token_invalid') throw new EchoFlowMainFreeError('session_required', error.status)
        if (error.status === 503) throw new EchoFlowMainFreeError('free_not_enabled', error.status, error.detail)
        throw new EchoFlowMainFreeError('attest_failed', error.status, error.detail)
      }
      if (error instanceof z.ZodError) throw new EchoFlowMainFreeError('attest_failed', undefined, 'invalid attest response')
      throw new EchoFlowMainFreeError('attest_failed', undefined, error instanceof Error ? error.message : String(error))
    }

    if (status === 401 || status === 403) {
      throw new EchoFlowMainFreeError('session_required', status)
    }
    if (status === 503) {
      throw new EchoFlowMainFreeError('free_not_enabled', status, parsed?.message ?? 'free models are not enabled on this station')
    }
    const key = parsed?.data?.key
    if (status < 200 || status >= 300 || parsed?.success !== true || typeof key !== 'string' || !key.startsWith(ATTEST_PREFIX)) {
      throw new EchoFlowMainFreeError('attest_failed', status, parsed?.message)
    }
    const expiresAt = attestExpiryMs(key) ?? (parsed.data?.expires_at ? parsed.data.expires_at * 1000 : 0)
    if (!expiresAt || expiresAt <= Date.now()) {
      throw new EchoFlowMainFreeError('attest_failed', status, 'attest credential is already expired')
    }
    const record: StoredAttest = { userId: session.userId, key, expiresAt, savedAt: Date.now() }
    if (generation === this.generation) {
      await this.updateState(state => ({
        ...state,
        deviceId,
        attest: record,
      }))
    }
    return record
  }

  async ensureAttest(force = false, signal?: AbortSignal): Promise<StoredAttest> {
    const coalesceKey = force ? `force:${Date.now()}` : 'reuse'
    if (!force && this.inflightAttest?.key === coalesceKey) return this.inflightAttest.result
    const result = this.issueAttest(force, signal).finally(() => {
      if (this.inflightAttest?.result === result) this.inflightAttest = undefined
    })
    this.inflightAttest = { key: coalesceKey, result }
    return result
  }

  private async candidateTokens(tokenId?: string): Promise<{ id: string; status?: string }[]> {
    const account = await this.accounts.getAccount('main')
    if (!account || account.live === false) throw new EchoFlowMainFreeError('session_required')
    const tokens = account.tokens ?? []
    const candidates = tokenId ? tokens.filter(token => token.id === tokenId) : tokens
    return candidates.filter(candidate => !isDisabledToken(candidate.status))
  }

  private async candidateTokensWithAutoCreate(signal?: AbortSignal): Promise<{ id: string; status?: string }[]> {
    const candidates = await this.candidateTokens(undefined)
    if (candidates.length) return candidates
    signal?.throwIfAborted()
    try {
      await this.accounts.createAccountToken('main', PRODUCT_CLI_COMMAND)
    } catch (error) {
      if (error instanceof EchoFlowApiError && error.code === 'token_invalid') {
        throw new EchoFlowMainFreeError('session_required', error.status)
      }
      throw new EchoFlowMainFreeError('token_unavailable', undefined, error instanceof Error ? error.message : String(error))
    }
    return this.candidateTokens(undefined)
  }

  private async selectSkKey(
    tokenId?: string,
    accountId?: string,
    signal?: AbortSignal,
  ): Promise<{ key: string; tokenId: string; tokenName: string }> {
    const candidates = await this.candidateTokens(tokenId)
    signal?.throwIfAborted()
    let lastError: unknown
    for (const candidate of candidates) {
      try {
        const selected = await this.accounts.selectAccountToken('main', candidate.id, accountId)
        const key = usableKey(selected.key)
        if (key) return { key: key.startsWith('sk-') ? key : `sk-${key}`, tokenId: selected.id, tokenName: selected.name }
      } catch (error) {
        lastError = error
      }
    }
    throw new EchoFlowMainFreeError('token_unavailable', undefined,
      lastError instanceof Error ? lastError.message : 'no stored call token with a complete key is available')
  }

  /** Resolve and verify everything needed to configure a free-tier provider. */
  async prepareProvider(
    input: { tokenId?: string; model?: string },
    signal?: AbortSignal,
  ): Promise<{ source: EchoFlowMainFreeSource; main: string; baseUrl: string }> {
    const account = await this.accounts.getAccount('main')
    if (!account || account.live === false) throw new EchoFlowMainFreeError('session_required')
    const [attest, candidates] = await Promise.all([
      this.ensureAttest(false, signal),
      input.tokenId ? this.candidateTokens(input.tokenId) : this.candidateTokensWithAutoCreate(signal),
    ])
    signal?.throwIfAborted()
    if (!candidates.length) throw new EchoFlowMainFreeError('token_unavailable', undefined, 'no enabled call token is available')

    let lastError: unknown
    for (const candidate of candidates) {
      signal?.throwIfAborted()
      try {
        const selected = await this.accounts.selectAccountToken('main', candidate.id, account.userId)
        const rawKey = usableKey(selected.key)
        if (!rawKey) continue
        const key = rawKey.startsWith('sk-') ? rawKey : `sk-${rawKey}`
        const delivery = await this.fetchModelDelivery(key, signal)
        const deliveryModels = delivery.freeModels
        if (!deliveryModels.length) {
          throw new EchoFlowMainFreeError('free_not_enabled', undefined, 'the station currently offers no free models')
        }
        // A free row the station does not deliver for chat cannot answer a
        // session, so the default model is chosen from the chat-capable rows.
        const chatModels = chatCapableFreeModels(delivery)
        const main = input.model && chatModels.includes(input.model)
          ? input.model
          : chatModels[0]
        if (!main) {
          throw new EchoFlowMainFreeError('free_not_enabled', undefined, 'the station delivers no chat-capable free model')
        }
        return {
          source: EchoFlowMainFreeSourceSchema.parse({
            kind: 'echoflow-main-free',
            tokenId: selected.id,
            tokenName: selected.name,
            accountId: account.userId,
            freeModels: deliveryModels,
            chatFreeModels: chatModels,
          }),
          main,
          baseUrl: ECHOFLOW_MAIN_FREE_BASE_URL,
        }
      } catch (error) {
        if (signal?.aborted) throw error
        if (error instanceof EchoFlowMainFreeError && error.code === 'free_not_enabled') throw error
        lastError = error
      }
    }
    throw new EchoFlowMainFreeError('token_unavailable', undefined,
      lastError instanceof Error ? lastError.message : 'no stored call token with a complete key is available')
  }

  /** Resolve the per-request sk- and free-tier credential for the local proxy. */
  async resolveInference(
    rawSource: EchoFlowMainFreeSource,
    modelId: string,
  ): Promise<{ skKey: string; headers: Record<string, string>; baseUrl: string }> {
    const parsed = EchoFlowMainFreeSourceSchema.safeParse(rawSource)
    if (!parsed.success) throw new EchoFlowMainFreeError('token_unavailable')
    const source = parsed.data
    if (!source.freeModels.includes(modelId)) {
      throw new EchoFlowMainFreeError('model_not_free', 400, `model "${modelId}" is not in the free model list`)
    }
    const sk = await this.selectSkKey(source.tokenId, source.accountId)
    const delivery = await this.fetchModelDelivery(sk.key)
    if (!delivery.freeModels.includes(modelId)) {
      throw new EchoFlowMainFreeError('model_not_free', 400, `model "${modelId}" is no longer in the free model list`)
    }
    // The free tier answers on Chat Completions only, so a free row the station
    // does not deliver for chat is refused here instead of upstream.
    if (!chatCapableFreeModels(delivery).includes(modelId)) {
      throw new EchoFlowMainFreeError('model_not_free', 400, `model "${modelId}" is not delivered for chat`)
    }
    let attest: StoredAttest
    try {
      attest = await this.ensureAttest(false)
    } catch (error) {
      const cached = await this.readState().then(state => state.attest).catch(() => undefined)
      if (cached && cached.expiresAt > Date.now() && cached.userId === (source.accountId ?? cached.userId)) {
        attest = cached
      } else {
        throw error
      }
    }
    if (source.accountId && attest.userId !== source.accountId) {
      throw new EchoFlowMainFreeError('session_required', undefined, 'signed-in account differs from the provider account')
    }
    return {
      skKey: sk.key,
      headers: mainFreeAttestHeaders(attest.key),
      baseUrl: ECHOFLOW_MAIN_FREE_BASE_URL,
    }
  }

  async status(force = false, signal?: AbortSignal): Promise<EchoFlowFreeTierSummary> {
    const session = this.accounts.liveSessionCredential('main')
    if (!force && this.statusCache && Date.now() - this.statusCache.fetchedAt < STATUS_TTL_MS &&
        this.statusCache.userId === session?.userId) {
      return this.statusCache.summary
    }
    if (this.inflightStatus?.generation === this.generation) return this.inflightStatus.promise
    const generation = this.generation
    const promise = this.fetchStatus(generation, force, session?.userId, signal).finally(() => {
      if (this.inflightStatus?.promise === promise) this.inflightStatus = undefined
    })
    this.inflightStatus = { generation, promise }
    return promise
  }

  private async fetchStatus(generation: number, force: boolean, sessionUserId: string | undefined, signal?: AbortSignal): Promise<EchoFlowFreeTierSummary> {
    const session = sessionUserId ? this.accounts.liveSessionCredential('main') : null
    const stored = await this.readState().catch(() => undefined)
    const cached = stored?.attest
    let attest: StoredAttest | undefined
    let message: string | undefined
    try {
      attest = await this.ensureAttest(force, signal)
    } catch (error) {
      attest = cached && cached.expiresAt > Date.now() ? cached : undefined
      if (error instanceof EchoFlowMainFreeError) {
        if (error.code === 'free_not_enabled') {
          const delivery = await this.fetchDeliverySafely(undefined, signal)
          return {
            signedIn: Boolean(session), ready: false, enabled: false,
            freeModels: delivery.freeModels, chatFreeModels: chatCapableFreeModels(delivery),
            message: error.detail ?? error.code,
          }
        }
        if (!attest) message = error.code
      } else if (!attest && error instanceof Error) {
        message = error.name
      }
    }

    if (generation !== this.generation) {
      return { signedIn: Boolean(session), ready: false, enabled: false, freeModels: [], chatFreeModels: [] }
    }

    const needDelivery = !attest || force || !this.deliveryCache || Date.now() - this.deliveryCache.at >= STATUS_TTL_MS
    const delivery = needDelivery ? await this.fetchDeliverySafely(undefined, signal) : this.deliveryCache.delivery
    if (needDelivery) this.deliveryCache = { delivery, at: Date.now() }
    const freeModels = delivery.freeModels
    const chatFreeModels = chatCapableFreeModels(delivery)

    if (!attest) {
      const summary: EchoFlowFreeTierSummary = {
        signedIn: Boolean(session), ready: false, enabled: false, freeModels, chatFreeModels,
        ...(message ? { message } : {}),
      }
      this.statusCache = { summary, fetchedAt: Date.now(), ...(session ? { userId: session.userId } : {}) }
      return summary
    }

    try {
      const { status, body } = await this.bearerJson<unknown>(
        '/desktop/v1/free-tier/status', attest.key, {}, 8_000, signal, 'attest_failed',
      )
      const envelope = freeTierEnvelopeSchema.safeParse(body)
      if (status >= 200 && status < 300 && envelope.success && envelope.data.success === true && envelope.data.data) {
        const data = envelope.data.data
        const summary: EchoFlowFreeTierSummary = {
          signedIn: Boolean(session), ready: data.enabled === true, enabled: data.enabled === true,
          expiresAt: attest.expiresAt,
          freeModels: freeModels.length ? freeModels : uniqueNames(data.free_models),
          chatFreeModels: freeModels.length ? chatFreeModels : uniqueNames(data.free_models),
          ...(data.per_user_rpm !== undefined ? { perMinute: data.per_user_rpm } : {}),
          ...(data.per_user_daily_requests !== undefined ? { perDay: data.per_user_daily_requests } : {}),
          ...(data.used_today !== undefined ? { usedToday: data.used_today } : {}),
          ...(data.remaining_today !== undefined ? { remainingToday: Math.max(0, data.remaining_today) } : {}),
          ...(data.daily_reset_at !== undefined ? { resetAt: data.daily_reset_at * 1000 } : {}),
        }
        this.statusCache = { summary, fetchedAt: Date.now(), ...(session ? { userId: session.userId } : {}) }
        return summary
      }
      const reason = envelope.data?.message ?? envelope.message
      if (status === 401) {
        await this.updateState(state => {
          const { attest: _removed, ...rest } = state
          return rest
        }).catch(() => {})
        attest = undefined
      }
      const last = this.statusCache?.summary
      return {
        signedIn: Boolean(session), ready: false, enabled: false,
        ...(attest ? { expiresAt: attest.expiresAt } : {}),
        freeModels: last?.freeModels.length ? last.freeModels : freeModels,
        chatFreeModels: last?.chatFreeModels.length ? last.chatFreeModels : chatFreeModels,
        ...(last?.remainingToday !== undefined ? { remainingToday: last.remainingToday } : {}),
        ...(last?.perDay !== undefined ? { perDay: last.perDay } : {}),
        ...(last?.perMinute !== undefined ? { perMinute: last.perMinute } : {}),
        message: reason ?? `status_${status}`,
      }
    } catch (error) {
      const last = this.statusCache?.summary
      return {
        signedIn: Boolean(session), ready: false, enabled: false,
        expiresAt: last?.expiresAt ?? attest.expiresAt,
        freeModels: last?.freeModels.length ? last.freeModels : freeModels,
        chatFreeModels: last?.chatFreeModels.length ? last.chatFreeModels : chatFreeModels,
        ...(last?.remainingToday !== undefined ? { remainingToday: last.remainingToday } : {}),
        ...(last?.perDay !== undefined ? { perDay: last.perDay } : {}),
        ...(last?.perMinute !== undefined ? { perMinute: last.perMinute } : {}),
        message: error instanceof EchoFlowMainFreeError && error.detail ? error.detail : (error instanceof Error ? error.message : 'unavailable'),
      }
    }
  }

  private async fetchDeliverySafely(_tokenId?: string, signal?: AbortSignal): Promise<EchoFlowModelDelivery> {
    const candidates = await this.candidateTokens().catch(() => [])
    for (const candidate of candidates) {
      try {
        const selected = await this.accounts.selectAccountToken('main', candidate.id)
        const rawKey = usableKey(selected.key)
        if (!rawKey) continue
        return await this.fetchModelDelivery(rawKey.startsWith('sk-') ? rawKey : `sk-${rawKey}`, signal)
      } catch {
        // Try the next stored call token.
      }
    }
    return { freeModels: [] }
  }

  async hasLocalCredential(userId?: string): Promise<boolean> {
    const stored = await this.readState().then(state => state.attest).catch(() => undefined)
    return Boolean(stored && stored.expiresAt > Date.now() && (!userId || stored.userId === userId))
  }

  /** Revoke this device's free-tier credential on the station and remove it locally. */
  async revoke(): Promise<void> {
    this.generation += 1
    this.inflightAttest = undefined
    this.inflightStatus = undefined
    this.statusCache = undefined
    const session = this.accounts.liveSessionCredential('main')
    const state = await this.readState().catch(() => undefined)
    if (session && state?.attest) {
      try {
        await this.accounts.requestWithSession(
          `/api/desktop/attest?device_id=${encodeURIComponent(state.deviceId)}`,
          { method: 'DELETE' },
        )
      } catch {
        // Local cleanup still runs; the server-side credential expires on its own.
      }
    }
    await this.updateState(current => {
      const { attest: _removed, ...rest } = current
      return rest
    }).catch(() => {})
  }
}

export const echoFlowMainFreeService = new EchoFlowMainFreeService()
