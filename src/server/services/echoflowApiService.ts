import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { getEchoFlowConfigDir, getEchoFlowInternalDir } from './echoFlowConfigRoot.js'
import { diagnosticsService } from './diagnosticsService.js'
import { getNetworkProxyFetchOptions, loadNetworkSettings } from './networkSettings.js'
import { PRODUCT_CLI_COMMAND } from '../../utils/productIdentity.generated.js'

export type EchoFlowApiErrorCode = 'token_invalid' | 'service_unavailable' | 'invalid_response' | 'invalid_request' | 'invalid_key_format' | 'token_key_mismatch'

export class EchoFlowApiError extends Error {
  constructor(
    public readonly code: EchoFlowApiErrorCode,
    public readonly status?: number,
    /** The gateway's own message, kept so a rejected sign-in can be explained. */
    public readonly detail?: string,
  ) {
    super(code)
    this.name = 'EchoFlowApiError'
  }
}

export interface EchoFlowUserInfo {
  balance: number
  userGroup: string
  username: string
}

export type EchoFlowCurrency = {
  perUnit: number
  symbol: string
  rate: number
  tokens: boolean
}

export const DEFAULT_ECHOFLOW_CURRENCY: EchoFlowCurrency = {
  perUnit: 500_000,
  symbol: '$',
  rate: 1,
  tokens: false,
}

const CURRENCY_CACHE_TTL_MS = 10 * 60_000
const CURRENCY_TIMEOUT_MS = 8_000
const BALANCE_TIMEOUT_MS = 8_000
const SESSION_TIMEOUT_MS = 15_000
const KEY_PROBE_TIMEOUT_MS = 15_000
const DEVICE_TOKEN_NAME_PREFIX = 'echoflow-desktop-'
const PASTED_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/
const ROUTING_PRIORITIES = ['auto', 'price', 'speed', 'success_rate'] as const
const BATCH_UPDATE_FIELDS = ['name', 'group_ids', 'routing_priority', 'unlimited_quota'] as const
const TOKEN_USAGE_CACHE_TTL_MS = 10 * 60_000
const MAX_USAGE_RANGE_SECONDS = 180 * 24 * 60 * 60

export type TokenKeyHealth = 'valid' | 'invalid' | 'unknown'

export type EchoFlowAccountGroup = {
  id?: number | string
  name: string
  label?: string
  ratio?: number
  description?: string
  available?: boolean
}

export type AccountTokenUpdateInput = {
  ids: string[]
  updateFields: string[]
  fields: {
    name?: string
    groupIds?: number[]
    routingPriority?: string
    unlimitedQuota?: boolean
  }
}

let cachedDeviceSuffix: string | undefined
export function getDeviceTokenSuffix(): string {
  if (cachedDeviceSuffix) return cachedDeviceSuffix
  let username = ''
  try { username = os.userInfo().username } catch { username = '' }
  const material = `${os.hostname()}|${os.platform()}|${username}`
  cachedDeviceSuffix = createHash('sha256').update(material).digest('hex').slice(0, 6)
  return cachedDeviceSuffix
}

export function deviceTokenName(): string {
  return `${DEVICE_TOKEN_NAME_PREFIX}${getDeviceTokenSuffix()}`
}

export function parseEchoFlowCurrency(data: unknown): EchoFlowCurrency {
  const record = data && typeof data === 'object' ? data as Record<string, unknown> : {}
  const rawPerUnit = Number(record.quota_per_unit)
  const perUnit = Number.isFinite(rawPerUnit) && rawPerUnit > 0 ? rawPerUnit : DEFAULT_ECHOFLOW_CURRENCY.perUnit
  const type = String(record.currency_type ?? 'USD').toUpperCase()
  if (type === 'CNY') {
    const rawRate = Number(record.usd_exchange_rate)
    return { perUnit, symbol: '¥', rate: Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1, tokens: false }
  }
  if (type === 'CUSTOM') {
    const rawRate = Number(record.custom_currency_exchange_rate)
    const symbol = typeof record.custom_currency_symbol === 'string' && record.custom_currency_symbol.trim()
      ? record.custom_currency_symbol.trim().slice(0, 8)
      : '¤'
    return { perUnit, symbol, rate: Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1, tokens: false }
  }
  if (type === 'TOKENS') return { perUnit, symbol: '', rate: 1, tokens: true }
  return { ...DEFAULT_ECHOFLOW_CURRENCY, perUnit }
}

export function formatEchoFlowQuota(quota: number, currency: EchoFlowCurrency): string {
  if (currency.tokens) return String(Math.round(quota))
  return `${currency.symbol}${(quota / currency.perUnit * currency.rate).toFixed(2)}`
}

export function convertEchoFlowQuota(quota: number, currency: EchoFlowCurrency): number {
  if (currency.tokens) return Math.round(quota)
  return quota / currency.perUnit * currency.rate
}

export interface EchoFlowTokenOption {
  id: string
  name: string
  /** The gateway hands the key out once, at create time; a listed token may not have one. */
  key?: string
  status?: string
  group?: string
  groupIds?: number[]
  routingPriority?: string
  keyTail?: string
  automatic?: boolean
  remainQuota?: number
  unlimitedQuota?: boolean
  /** Formatted quota text matching the station's currency configuration. */
  remainQuotaText?: string
}

export type EchoFlowTokenSummary = Omit<EchoFlowTokenOption, 'key' | 'remainQuotaText'> & {
  keyPreview: string
  remainQuotaText?: string
  hasKey?: boolean
}

export type EchoFlowEndpoint = 'main' | 'dedicated'

export type EchoFlowAccount = {
  userId: string
  balance?: number
  currencySymbol?: string
  currencyTokens?: boolean
  userGroup?: string
  username?: string
  tokens?: EchoFlowTokenSummary[]
  refreshedAt?: number
  endpoint?: EchoFlowEndpoint
  /** A session or bearer account is usable only while this process holds it. */
  live?: boolean
}

export type EchoFlowCredential =
  | { kind: 'token'; userId: string; managementToken: string }
  | { kind: 'session'; userId: string; cookie: string; browser?: EchoFlowBrowserProfile }
  | { kind: 'bearer'; userId: string; accessToken: string }

/**
 * The gateway binds a browser session to the network fingerprint it was
 * created with — client address plus the request's own headers — and answers
 * `Session network fingerprint changed` once they differ. These are the values
 * the Electron sign-in window used, replayed on every server-side call.
 */
export type EchoFlowBrowserProfile = {
  userAgent: string
  acceptLanguage?: string
}

type EchoFlowCredentialKind = EchoFlowCredential['kind']

type StoredEchoFlowAccount = {
  userId: string
  credential?: EchoFlowCredentialKind
  managementToken?: string
  balance?: number
  currencySymbol?: string
  currencyTokens?: boolean
  userGroup?: string
  username?: string
  tokens?: EchoFlowTokenOption[]
  refreshedAt?: number
  endpoint?: EchoFlowEndpoint
}

type StoredEchoFlowAccounts = {
  schemaVersion: 3
  echoflowsihubKeys?: EchoFlowTokenOption[]
  accounts: Record<EchoFlowEndpoint, StoredEchoFlowAccount | null>
}

type PersonalKeyChange =
  | { key: string; name: string; group?: string }
  | { id: string; name?: string; group?: string }

const EMPTY_ACCOUNTS: StoredEchoFlowAccounts = {
  schemaVersion: 3,
  accounts: { main: null, dedicated: null },
}

export const ECHOFLOW_BASE_URLS: Record<EchoFlowEndpoint, string> = {
  main: 'https://api.echoflowai.cc',
  dedicated: 'https://expapi.echoflowai.cc',
}

export class EchoFlowApiService {
  constructor(private defaultBaseUrl = ECHOFLOW_BASE_URLS.main) {}

  private readonly credentials = new Map<EchoFlowEndpoint, EchoFlowCredential>()
  private readonly credentialVersions = { main: new AbortController(), dedicated: new AbortController() }
  private readonly tokenVersions = { main: new AbortController(), dedicated: new AbortController() }
  private nextListing = 0
  private readonly appliedListing = { main: 0, dedicated: 0 }
  private readonly rejectedCredentials = new Set<EchoFlowEndpoint>()
  private readonly currencyCache = new Map<EchoFlowEndpoint, { value: EchoFlowCurrency; at: number }>()
  private readonly tokenUsageCache = new Map<string, { value: Record<string, number>; at: number }>()
  private readonly tokenUsageInflight = new Map<string, Promise<Record<string, number>>>()
  private currencyInflight = new Map<EchoFlowEndpoint, Promise<EchoFlowCurrency>>()
  // Do not reuse an old credential under a login's new version while it is being verified.
  private readonly pendingCredentials = new Map<EchoFlowEndpoint, AbortSignal>()
  // shortcut: in-process writers only, add a file lock before introducing another writer process.
  private static readonly accountFileLocks = new Map<string, Promise<void>>()

  private changeCredentialVersion(endpoint: EchoFlowEndpoint): AbortSignal {
    this.credentialVersions[endpoint].abort(new EchoFlowApiError('token_invalid'))
    this.credentialVersions[endpoint] = new AbortController()
    return this.credentialVersions[endpoint].signal
  }

  private credentialSignal(endpoint: EchoFlowEndpoint): AbortSignal {
    if (this.pendingCredentials.has(endpoint) || this.rejectedCredentials.has(endpoint)) {
      throw new EchoFlowApiError('token_invalid')
    }
    return this.credentialVersions[endpoint].signal
  }

  // A change of login or a refreshed token list can invalidate a channel
  // while its temporary provider index is being written.
  accountSignal(endpoint: EchoFlowEndpoint): AbortSignal {
    return AbortSignal.any([this.credentialSignal(endpoint), this.tokenVersions[endpoint].signal])
  }

  accountCredentialSignal(endpoint: EchoFlowEndpoint): AbortSignal {
    return this.credentialSignal(endpoint)
  }

  private getBaseUrl(endpoint?: EchoFlowEndpoint): string {
    if (!endpoint) return this.defaultBaseUrl
    return ECHOFLOW_BASE_URLS[endpoint] || this.defaultBaseUrl
  }

  async getAccounts(): Promise<Record<EchoFlowEndpoint, EchoFlowAccount | null>> {
    const stored = await this.readAccounts()
    return {
      main: stored.accounts.main ? toPublicAccount(stored.accounts.main, this.isLive('main', stored.accounts.main)) : null,
      dedicated: stored.accounts.dedicated ? toPublicAccount(stored.accounts.dedicated, this.isLive('dedicated', stored.accounts.dedicated)) : null,
    }
  }

  private isLive(endpoint: EchoFlowEndpoint, account: StoredEchoFlowAccount): boolean {
    if (this.rejectedCredentials.has(endpoint)) return false
    // Token accounts keep their credential on disk; session and bearer
    // credentials live in memory only, so they are usable only in this process.
    if (account.credential === 'session' || account.credential === 'bearer') {
      const credential = this.credentials.get(endpoint)
      return credential?.kind === account.credential && credential.userId === account.userId
    }
    return true
  }

  async getAccount(endpoint: EchoFlowEndpoint = 'main'): Promise<EchoFlowAccount | null> {
    const accounts = await this.getAccounts()
    return accounts[endpoint]
  }

  clearCredential(endpoint: EchoFlowEndpoint): void {
    this.changeCredentialVersion(endpoint)
    this.rejectedCredentials.add(endpoint)
    this.pendingCredentials.delete(endpoint)
    this.credentials.delete(endpoint)
  }

  /** Live session credential for main-station device credentials; never persisted to providers.json. */
  liveSessionCredential(endpoint: EchoFlowEndpoint = 'main'): Extract<EchoFlowCredential, { kind: 'session' }> | null {
    const credential = this.credentials.get(endpoint)
    if (!credential || credential.kind !== 'session' || !this.credentialSignalSafe(endpoint)) return null
    return credential
  }

  private credentialSignalSafe(endpoint: EchoFlowEndpoint): boolean {
    try {
      this.credentialSignal(endpoint)
      return true
    } catch {
      return false
    }
  }

  /** Main-station request with the live session cookie and browser fingerprint, through the desktop network bridge when active. */
  async requestWithSession<T>(
    pathname: string,
    init: { method?: string; body?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
  ): Promise<{ status: number; data: T }> {
    const credential = this.liveSessionCredential('main')
    if (!credential) throw new EchoFlowApiError('token_invalid')
    const signal = AbortSignal.any([
      this.credentialSignal('main'),
      AbortSignal.timeout(SESSION_TIMEOUT_MS),
      ...(init.signal ? [init.signal] : []),
    ])
    const baseUrl = this.getBaseUrl('main')
    const bridge = siteNetworkBridgeConfig()
    const extraHeaders = init.headers ?? {}
    if (bridge) {
      const response = await fetch(`${bridge.url}/fetch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-echoflow-site-bridge': bridge.token },
        body: JSON.stringify({
          url: `${baseUrl}${pathname}`,
          method: init.method ?? 'GET',
          ...(init.body === undefined ? {} : { body: init.body }),
          headers: {
            ...sessionHeaders(baseUrl, credential),
            ...extraHeaders,
          },
        }),
        signal,
      }).catch(() => { throw new EchoFlowApiError('service_unavailable') })
      if (!response.ok) throw failureFromUpstream(response.status, await response.text().catch(() => ''), credential)
      const relay = await response.json().catch(() => null) as { status?: unknown; body?: unknown } | null
      const status = typeof relay?.status === 'number' ? relay.status : 0
      const text = typeof relay?.body === 'string' ? relay.body : ''
      if (status === 401 || status === 403) {
        const failure = failureFromUpstream(status, text, credential)
        if (failure.code === 'token_invalid') this.clearCredential('main')
        throw failure
      }
      if (status < 200 || status >= 300) {
        if (status === 503) {
          const message = parseUpstreamMessage(text)
          throw new EchoFlowApiError('service_unavailable', status, safeGatewayDetail(message, credential))
        }
        throw failureFromUpstream(status, text, credential)
      }
      try {
        return { status, data: JSON.parse(text) as T }
      } catch {
        throw new EchoFlowApiError('invalid_response', status)
      }
    }
    const response = await fetch(`${baseUrl}${pathname}`, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', ...sessionHeaders(baseUrl, credential), ...extraHeaders },
      ...(init.body === undefined ? {} : { body: init.body }),
      signal,
      ...getNetworkProxyFetchOptions(await loadNetworkSettings(), `${baseUrl}${pathname}`),
    }).catch((error) => {
      if (signal.aborted) throw new EchoFlowApiError('token_invalid')
      if (error instanceof EchoFlowApiError) throw error
      throw new EchoFlowApiError('service_unavailable')
    })
    const text = await response.text().catch(() => '')
    if (response.status === 401 || response.status === 403) {
      const failure = failureFromUpstream(response.status, text, credential)
      if (failure.code === 'token_invalid') this.clearCredential('main')
      throw failure
    }
    if (!response.ok) {
      if (response.status === 503) {
        const message = parseUpstreamMessage(text)
        throw new EchoFlowApiError('service_unavailable', response.status, safeGatewayDetail(message, credential))
      }
      throw failureFromUpstream(response.status, text, credential)
    }
    try {
      return { status: response.status, data: JSON.parse(text) as T }
    } catch {
      throw new EchoFlowApiError('invalid_response', response.status)
    }
  }

  async setCredential(endpoint: EchoFlowEndpoint, credential: EchoFlowCredential): Promise<EchoFlowAccount> {
    // The main site signs in with a cookie and the gateway with its own bearer
    // token, so each kind is only valid on the endpoint it comes from.
    if (credential.kind === 'session' && endpoint === 'dedicated') {
      throw new EchoFlowApiError('token_invalid')
    }
    if (credential.kind === 'bearer' && endpoint === 'main') {
      throw new EchoFlowApiError('token_invalid')
    }
    const trimmed: EchoFlowCredential = { ...credential, userId: credential.userId.trim() }
    if (!trimmed.userId) throw new EchoFlowApiError('token_invalid')

    const version = this.changeCredentialVersion(endpoint)
    this.pendingCredentials.set(endpoint, version)
    try {
      const user = await this.validateCredential(trimmed, endpoint)
      version.throwIfAborted()
      const tokens = trimmed.kind === 'token' ? await this.listTokensForCredential(trimmed, endpoint) : undefined

      return await this.commitAccount(endpoint, version, trimmed, (previous) => {
        const sameAccount = previous?.userId === trimmed.userId ? previous : undefined
        const { managementToken: _previousToken, ...metadata } = sameAccount ?? {}
        const currencyMeta = currencyAccountFields(this.currencyCache.get(endpoint)?.value)
        return trimmed.kind === 'token'
        ? {
            ...metadata,
            userId: trimmed.userId,
            credential: 'token',
            managementToken: trimmed.managementToken,
            ...user,
            ...currencyMeta,
            tokens: decorateTokenQuotas(
              reattachStoredTokenKeys(tokens ?? [], previous?.tokens, previous?.userId === trimmed.userId),
              this.currencyCache.get(endpoint)?.value ?? DEFAULT_ECHOFLOW_CURRENCY,
            ),
            refreshedAt: Date.now(),
            endpoint,
          }
        : {
            ...metadata,
            userId: trimmed.userId,
            credential: trimmed.kind,
            username: user.username || sameAccount?.username,
            ...currencyMeta,
            endpoint,
          }
      })
    } finally {
      if (this.pendingCredentials.get(endpoint) === version) this.pendingCredentials.delete(endpoint)
    }
  }

  async bindAccount(userId: string, managementToken: string, endpoint: EchoFlowEndpoint = 'main'): Promise<EchoFlowAccount> {
    const trimmedToken = managementToken.trim()
    if (!trimmedToken) throw new EchoFlowApiError('token_invalid')
    return this.setCredential(endpoint, { kind: 'token', userId, managementToken: trimmedToken })
  }

  // Kept as a compatibility boundary for older clients. It only reads the
  // requested account now; it never changes credentials or aliases a route.
  async updateEndpoint(endpoint: EchoFlowEndpoint): Promise<EchoFlowAccount> {
    const account = await this.getAccount(endpoint)
    if (!account) throw new EchoFlowApiError('token_invalid')
    return account
  }

  async refreshAccount(endpoint: EchoFlowEndpoint = 'main'): Promise<EchoFlowAccount> {
    const version = this.credentialSignal(endpoint)
    const accounts = await this.readAccounts()
    version.throwIfAborted()
    const account = accounts.accounts[endpoint]
    if (!account || !this.isLive(endpoint, account)) throw new EchoFlowApiError('token_invalid')
    const credential = storedCredential(account) ?? this.credentials.get(endpoint)
    if (!credential) throw new EchoFlowApiError('token_invalid')

    try {
      const user = await this.validateCredential(credential, endpoint)
      version.throwIfAborted()
      return await this.refreshTokens(endpoint, version, credential, user)
    } catch (error) {
      console.warn('[echoflow-api] account-refresh-failed:', JSON.stringify({
        endpoint,
        kind: credential.kind,
        status: error instanceof EchoFlowApiError ? error.status : undefined,
        code: error instanceof EchoFlowApiError ? error.code : 'unexpected',
      }))
      // A rejected credential must not keep the account looking live: the UI
      // offers sign-in again only when the account is not live.
      if (error instanceof EchoFlowApiError && error.code === 'token_invalid' && !version.aborted) {
        this.clearCredential(endpoint)
      }
      throw error
    }
  }

  private async refreshTokens(endpoint: EchoFlowEndpoint, version: AbortSignal, credential: EchoFlowCredential,
    user?: EchoFlowUserInfo, created?: { id?: string; name: string; key: string }): Promise<EchoFlowAccount> {
    const listing = ++this.nextListing
    let rejected = false
    const tokens = await this.listTokensForCredential(credential, endpoint).catch((error) => {
      // The create response is the only copy of that key; a list that
      // fails right after must not take it down with it.
      if (!created) throw error
      rejected = error instanceof EchoFlowApiError && error.code === 'token_invalid'
      console.warn('[echoflow-api] token-list-after-create-failed:', JSON.stringify({
        endpoint,
        code: error instanceof EchoFlowApiError ? error.code : 'unexpected',
        status: error instanceof EchoFlowApiError ? error.status : undefined,
      }))
      return null
    })
    const account = await this.commitAccount(endpoint, version, credential, (previous) => {
      if (!previous || previous.userId !== credential.userId || previous.credential !== credential.kind ||
          (credential.kind === 'token' && previous.managementToken !== credential.managementToken)) {
        throw new EchoFlowApiError('token_invalid')
      }
      // A listing in flight before a successful create must not erase the
      // one-time key from the newer snapshot.
      const stale = listing < this.appliedListing[endpoint]
      if (stale && !created) return previous
      const latest = tokens && !stale
        ? reattachStoredTokenKeys(tokens, previous.tokens)
        : previous.tokens ?? []
      return {
        ...previous,
        userId: credential.userId,
        credential: credential.kind,
        ...(credential.kind === 'token' ? { managementToken: credential.managementToken } : {}),
        ...user,
        ...currencyAccountFields(this.currencyCache.get(endpoint)?.value),
        tokens: decorateTokenQuotas(rememberCreatedToken(latest, created), this.currencyCache.get(endpoint)?.value ?? DEFAULT_ECHOFLOW_CURRENCY),
        ...(user ? { refreshedAt: Date.now() } : {}),
        endpoint,
      }
    }, listing)
    version.throwIfAborted()
    if (rejected) {
      this.clearCredential(endpoint)
      account.live = false
    }
    return account
  }

  /**
   * Creates a call token with the same defaults the site's own console uses.
   * `unlimited_quota` is not optional: without it the gateway makes a token
   * with zero quota, which authenticates and then refuses every request.
   * `routing_priority: 'auto'` is the console's answer to "At least one group
   * must be selected when smart routing is disabled" — smart routing on.
   */
  async createAccountToken(endpoint: EchoFlowEndpoint = 'main', name?: string): Promise<EchoFlowAccount> {
    const resolvedName = name?.trim() || (endpoint === 'main' ? deviceTokenName() : PRODUCT_CLI_COMMAND)
    const version = this.credentialSignal(endpoint)
    try {
      return await this.createToken(endpoint, resolvedName, version)
    } catch (error) {
      if (error instanceof EchoFlowApiError && error.code === 'token_invalid' && !version.aborted) {
        this.clearCredential(endpoint)
      }
      throw error
    }
  }

  private async createToken(endpoint: EchoFlowEndpoint, name: string, version: AbortSignal): Promise<EchoFlowAccount> {
    // A management-token account keeps its credential on disk, so creating a
    // token must work right after a restart, before any refresh loads it.
    const stored = (await this.readAccounts()).accounts[endpoint]
    version.throwIfAborted()
    if (!stored || !this.isLive(endpoint, stored)) throw new EchoFlowApiError('token_invalid')
    const credential = storedCredential(stored) ?? this.credentials.get(endpoint)
    if (!credential) throw new EchoFlowApiError('token_invalid')
    const body = endpoint === 'dedicated'
      ? { name, group_id: await this.getDedicatedGroupId(credential) }
      : { name, expired_time: -1, remain_quota: 0, unlimited_quota: true, model_limits_enabled: false, model_limits: '', routing_priority: 'auto' }
    version.throwIfAborted()
    const uncertainCreate = (status?: number) => new EchoFlowApiError(
      'service_unavailable', status, 'create outcome is uncertain; check the gateway token list before retrying',
    )
    let response: unknown
    try {
      response = await this.fetchManagementApi(endpoint === 'dedicated' ? '/api/v1/keys' : '/api/token/', credential, endpoint, {
        method: 'POST', body: JSON.stringify(body),
      })
    } catch (error) {
      if (!(error instanceof EchoFlowApiError)) throw error
      const unreadableSuccess = error.code === 'invalid_response' && error.status !== undefined && error.status >= 200 && error.status < 300
      if (error.code !== 'service_unavailable' && !unreadableSuccess) throw error
      throw uncertainCreate(error.status)
    }
    version.throwIfAborted()
    if (!response || typeof response !== 'object' || Array.isArray(response)) throw uncertainCreate()
    const created: { success?: boolean; code?: unknown; message?: unknown; data?: unknown } = response
    const refusal = gatewayRefusal(created)
    if (refusal) throw gatewayError(refusal, credential)
    // The gateway hands the key out once, right here; its token list never
    // repeats it, so this is the only chance to keep it.
    const data = created.data
    const item = data && typeof data === 'object' ? data : undefined
    const id = item && 'id' in item ? stringFrom(item.id) : undefined
    const key = usableKey(item && 'key' in item ? item.key : data)
    const createdKey = key?.startsWith('sk-') ? key : undefined
    const account = await this.refreshTokens(endpoint, version, credential, undefined, createdKey ? { id, name, key: createdKey } : undefined)
    if (createdKey) return account
    const matches = account.tokens?.filter(token => id ? token.id === id : token.name === name)
    if (!matches?.length) {
      throw new EchoFlowApiError('invalid_response', undefined, 'the created token is not present in the gateway list; refresh before retrying')
    }
    if (matches.length !== 1 || !matches[0]?.keyPreview ||
        (!id && stored.tokens?.some(token => publicTokenId(token) === matches[0]?.id && usableKey(token.key)))) {
      throw new EchoFlowApiError('invalid_response', undefined, 'the gateway did not provide a usable new key; check the token list before retrying')
    }
    return account
  }

  /** The dedicated gateway's call-token resource is `/api/v1/keys`, and every key needs a group. */
  private async getDedicatedGroupId(credential: EchoFlowCredential) {
    const groups = await this.fetchManagementApi<{ success?: boolean; code?: unknown; message?: unknown; data?: unknown }>(
      '/api/v1/groups/available', credential, 'dedicated',
    )
    const refusal = gatewayRefusal(groups)
    if (refusal) throw gatewayError(refusal, credential)
    const groupId = firstGroupId(groups.data ?? groups)
    if (groupId === null) {
      throw new EchoFlowApiError('invalid_response', undefined, 'the gateway offers no group to create a call token in')
    }
    return groupId
  }

  async personalKeys() {
    return ((await this.readAccounts()).echoflowsihubKeys ?? []).map(toTokenSummary)
  }

  async updatePersonalKey(input: PersonalKeyChange) {
    return this.commitPersonalKey(input, async summary => summary)
  }

  // Keep the account lock through the provider commit so a failed index write
  // can restore the exact previous key list without undoing another edit.
  async commitPersonalKey<T>(input: PersonalKeyChange, commit: (summary: EchoFlowTokenSummary) => Promise<T>) {
    return this.withAccountFile(async file => {
      const accounts = await this.readAccountsFile(file)
      const keys = [...(accounts.echoflowsihubKeys ?? [])]
      let entry: EchoFlowTokenOption
      if ('key' in input) {
        if (!usableKey(input.key)) throw new EchoFlowApiError('token_invalid', undefined, 'enter a complete personal key')
        const existing = keys.find(item => item.key === input.key)
        if (existing) return commit(toTokenSummary(existing))
        entry = { ...input, id: randomUUID() }
        keys.push(entry)
      } else {
        const index = keys.findIndex(item => item.id === input.id)
        if (index < 0) throw new EchoFlowApiError('token_invalid', undefined, 'the personal key is no longer available')
        entry = { ...keys[index]! }
        keys[index] = entry
        if ('name' in input && input.name) entry.name = input.name
        else if ('group' in input) {
          if (entry.group === input.group) return commit(toTokenSummary(entry))
          entry.group = input.group
        } else if (!('name' in input)) keys.splice(index, 1)
      }
      await this.writeAccounts({ ...accounts, echoflowsihubKeys: keys }, file)
      try {
        return await commit(toTokenSummary(entry))
      } catch (error) {
        await this.writeAccounts(accounts, file)
        throw error
      }
    })
  }

  async personalKey(id: string) {
    const item = (await this.readAccounts()).echoflowsihubKeys?.find(entry => entry.id === id)
    const key = usableKey(item?.key)
    if (!item || !key) throw new EchoFlowApiError('token_invalid', undefined, 'the personal key is unavailable; add the complete key again')
    return { ...item, name: toTokenSummary(item).name, key }
  }

  async selectAccountToken(endpoint: EchoFlowEndpoint, id: string, userId?: string): Promise<EchoFlowTokenOption & { key: string }> {
    const version = this.accountSignal(endpoint)
    const accounts = await this.readAccounts()
    version.throwIfAborted()
    const account = accounts.accounts[endpoint]
    if (userId !== undefined && (!account || account.userId !== userId || !this.isLive(endpoint, account))) {
      throw new EchoFlowApiError('token_invalid')
    }
    const token = account?.tokens?.find(candidate => publicTokenId(candidate) === id)
    if (!token) throw new EchoFlowApiError('token_invalid')
    if (/^(?:0|2|3|4|disabled|expired|revoked|inactive|exhausted)$/i.test(token.status?.trim() ?? '')) {
      throw new EchoFlowApiError('token_invalid', undefined, 'this token is unavailable; check its status in the console')
    }
    // A literal "sk-" is not a credential. The gateway only returns a key when
    // a token is created, so a listed token without a stored key cannot be
    // turned into a provider; saying so is the only honest answer.
    const key = usableKey(token.key)
    if (!key) {
      throw new EchoFlowApiError(
        'token_invalid',
        undefined,
        'this token has no stored key; its key is only shown when the token is created, so create a new token',
      )
    }
    const summary = toTokenSummary(token)
    return { ...token, id: summary.id, name: summary.name, key: withApiKeyPrefix(key) }
  }

  async disconnectAccount(endpoint: EchoFlowEndpoint = 'main'): Promise<void> {
    this.clearCredential(endpoint)
    await this.withAccountFile(async (accountPath) => {
      const accounts = await this.readAccountsFile(accountPath)
      accounts.accounts[endpoint] = null
      await this.writeAccounts(accounts, accountPath)
    })
  }

  /** Rotate a main-station token's key on the gateway and capture the newly returned plaintext. */
  async resetAccountTokenKey(endpoint: EchoFlowEndpoint, tokenId: string): Promise<{ id: string; name: string; key: string }> {
    if (endpoint !== 'main') throw new EchoFlowApiError('token_invalid', undefined, 'resetting keys is only supported on the main station')
    const version = this.credentialSignal(endpoint)
    const account = (await this.readAccounts()).accounts[endpoint]
    if (!account || !this.isLive(endpoint, account)) throw new EchoFlowApiError('token_invalid')
    const credential = storedCredential(account) ?? this.credentials.get(endpoint)
    if (!credential) throw new EchoFlowApiError('token_invalid')
    const target = account.tokens?.find(item => publicTokenId(item) === tokenId)
    if (!target) throw new EchoFlowApiError('token_invalid', undefined, 'the token is not in this account')
    const rawId = /^\d+$/.test(target.id) ? target.id : undefined
    if (!rawId) throw new EchoFlowApiError('token_invalid', undefined, 'this token entry does not carry a gateway id')
    const response = await this.fetchManagementApi<{ success?: boolean; message?: string; data?: unknown }>(
      `/api/token/${rawId}/reset_key`, credential, endpoint, { method: 'POST' },
    )
    version.throwIfAborted()
    const refusal = response && typeof response === 'object' ? gatewayRefusal(response) : undefined
    if (refusal) throw gatewayError(refusal, credential)
    const raw = response.data && typeof response.data === 'object' && 'key' in response.data
      ? (response.data as { key?: unknown }).key
      : response.data
    const clean = typeof raw === 'string' ? raw.trim().replace(/^sk-/, '') : ''
    const rotated = usableKey(clean ? `sk-${clean}` : undefined)
    if (!rotated) throw new EchoFlowApiError('invalid_response', undefined, 'the gateway did not return the new key')
    const refreshed = await this.refreshTokens(endpoint, version, credential, undefined, {
      id: rawId, name: target.name, key: rotated,
    })
    const current = refreshed.tokens?.find(item => publicTokenId(item) === tokenId)
    return { id: tokenId, name: current?.name ?? target.name, key: rotated }
  }

  /** Probe a held sk- key without risking gateway lockout: 401/403 means invalid, network/5xx/429 stay unknown. */
  async probeTokenKeyHealth(endpoint: EchoFlowEndpoint, key: string): Promise<TokenKeyHealth> {
    const fullKey = withApiKeyPrefix(key.trim())
    if (!usableKey(fullKey)) return 'invalid'
    const baseUrl = this.getBaseUrl(endpoint)
    const url = `${baseUrl}/api/usage/token/`
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${fullKey}` },
        signal: AbortSignal.timeout(KEY_PROBE_TIMEOUT_MS),
        ...getNetworkProxyFetchOptions(await loadNetworkSettings(), url),
      })
      const body = await response.json().catch(() => null) as { success?: unknown; message?: unknown; code?: unknown } | null
      if (response.status === 401 || response.status === 403) return 'invalid'
      if (body && body.success === false && isAuthFailure(typeof body.message === 'string' ? body.message : undefined)) {
        return 'invalid'
      }
      if (response.ok && body && body.success !== false) return 'valid'
      return 'unknown'
    } catch {
      return 'unknown'
    }
  }

  /**
   * Reuse a stored key that still passes `/api/usage/token/`. Unknown probes
   * are reused rather than creating another key. Only creates when explicitly
   * allowed and every known key is invalid.
   */
  async getOrPrepareDeviceToken(
    endpoint: EchoFlowEndpoint = 'main',
    options: { createIfNeeded?: boolean } = {},
  ): Promise<EchoFlowTokenOption & { key: string }> {
    const version = this.credentialSignal(endpoint)
    const account = (await this.readAccounts()).accounts[endpoint]
    if (!account || !this.isLive(endpoint, account)) throw new EchoFlowApiError('token_invalid')
    const known = (account.tokens ?? []).filter(token => {
      const key = usableKey(token.key)
      return key && !/^(?:0|2|3|4|disabled|expired|revoked|inactive|exhausted)$/i.test(token.status?.trim() ?? '')
    })
    const devicePrefix = `${DEVICE_TOKEN_NAME_PREFIX}`
    const ordered = [...known.filter(t => t.name.startsWith(devicePrefix)), ...known.filter(t => !t.name.startsWith(devicePrefix))]
    let allInvalid = ordered.length > 0
    let fallback: EchoFlowTokenOption | undefined
    for (const token of ordered) {
      version.throwIfAborted()
      const key = usableKey(token.key)!
      const health = await this.probeTokenKeyHealth(endpoint, key)
      if (health === 'invalid') continue
      allInvalid = false
      if (!token.name.startsWith(devicePrefix) && !fallback) {
        fallback = token
        continue
      }
      return this.selectAccountToken(endpoint, publicTokenId(token), account.userId)
    }
    if (fallback) return this.selectAccountToken(endpoint, publicTokenId(fallback), account.userId)
    if (options.createIfNeeded === false || (!allInvalid && ordered.length > 0)) {
      throw new EchoFlowApiError('token_invalid', undefined, 'no verified stored token key is available; bind a key or create a token explicitly')
    }
    const createdAccount = await this.createAccountToken(endpoint, deviceTokenName())
    const createdTokens = (createdAccount.tokens ?? []).filter(token => token.name === deviceTokenName())
    const withKey = createdTokens.find(token => token.keyPreview)
    if (withKey) {
      void this.cleanupDuplicateDeviceTokens(endpoint, deviceTokenName(), withKey.id).catch(() => {})
    }
    if (!withKey) {
      throw new EchoFlowApiError(
        'invalid_response',
        undefined,
        'the gateway did not return a usable device-token key; refresh before retrying',
      )
    }
    return this.selectAccountToken(endpoint, withKey.id, account.userId)
  }

  private async cleanupDuplicateDeviceTokens(endpoint: EchoFlowEndpoint, deviceName: string, keepId: string): Promise<void> {
    if (endpoint !== 'main') return
    const version = this.credentialSignal(endpoint)
    const account = (await this.readAccounts()).accounts[endpoint]
    if (!account) return
    const credential = storedCredential(account) ?? this.credentials.get(endpoint)
    if (!credential) return
    const prefix = DEVICE_TOKEN_NAME_PREFIX
    const keepToken = account.tokens?.find(t => publicTokenId(t) === keepId)
    for (const token of account.tokens ?? []) {
      if (publicTokenId(token) === keepId) continue
      if (keepToken && token.key && token.key === keepToken.key) continue
      if (!token.name.startsWith(prefix) || token.name !== deviceName) continue
      if (!/^(?:0|2|3|4|disabled|expired|revoked|inactive|exhausted)$/i.test(token.status?.trim() ?? '')) continue
      if (!/^\d+$/.test(token.id)) continue
      await this.fetchManagementApi(`/api/token/${token.id}`, credential, endpoint, { method: 'DELETE' }).catch(() => {})
    }
    void version
  }

  /** Bind a user-pasted full key to a masked listed token after ownership verification. */
  async bindAccountTokenKey(endpoint: EchoFlowEndpoint, tokenId: string, pastedKey: string): Promise<EchoFlowTokenSummary> {
    const clean = pastedKey.trim().replace(/^sk-/, '')
    if (!PASTED_KEY_PATTERN.test(clean)) {
      throw new EchoFlowApiError('invalid_key_format', 400, 'key must be 16-128 letters, digits, underscores or hyphens')
    }
    const fullKey = `sk-${clean}`
    const version = this.credentialSignal(endpoint)
    const account = (await this.readAccounts()).accounts[endpoint]
    if (!account || !this.isLive(endpoint, account)) throw new EchoFlowApiError('token_invalid')
    const credential = storedCredential(account) ?? this.credentials.get(endpoint)
    if (!credential) throw new EchoFlowApiError('token_invalid')
    const target = (account.tokens ?? []).find(token => publicTokenId(token) === tokenId)
    if (!target) throw new EchoFlowApiError('token_invalid', undefined, 'the token is not in this account')

    if (endpoint === 'main') {
      let found: EchoFlowTokenOption[]
      try {
        const response = await this.fetchManagementApi<{ success?: boolean; message?: string; data?: unknown }>(
          '/api/token/search', credential, endpoint, { method: 'GET', headers: { 'X-Token-Search': fullKey } }, SESSION_TIMEOUT_MS,
        )
        const refusal = gatewayRefusal(response)
        if (refusal) {
          if (isAuthFailure(refusal)) throw new EchoFlowApiError('token_invalid', undefined, safeGatewayDetail(refusal, credential))
          throw new EchoFlowApiError('service_unavailable', undefined, 'token search is unavailable; retry later')
        }
        const payload = response.data as { items?: unknown[] } | unknown[] | undefined
        const list = Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : []
        found = list.map(normalizeToken).filter((item): item is EchoFlowTokenOption => !!item)
      } catch (error) {
        if (error instanceof EchoFlowApiError) {
          if (error.code === 'token_invalid') throw error
          throw new EchoFlowApiError('service_unavailable', error.status, 'token search is unavailable; retry later')
        }
        throw new EchoFlowApiError('service_unavailable', undefined, 'token search is unavailable; retry later')
      }
      const matches = found.filter(item => publicTokenId(item) === tokenId)
      const owned = found.length === 1 && (matches.length === 1 || found[0]?.id === target.id)
      if (!owned) {
        throw new EchoFlowApiError('token_key_mismatch', 400, 'the pasted key does not uniquely belong to this token')
      }
      const tailRow = found[0] as unknown as { key_tail?: unknown } | undefined
      const keyTail = typeof tailRow?.key_tail === 'string' ? tailRow.key_tail.trim() : ''
      if (keyTail && !fullKey.endsWith(keyTail)) {
        throw new EchoFlowApiError('token_key_mismatch', 400, 'the pasted key does not belong to this token')
      }
    } else {
      const health = await this.probeTokenKeyHealth(endpoint, fullKey)
      if (health === 'invalid') throw new EchoFlowApiError('token_key_mismatch', 400, 'the gateway rejected this key')
      if (health !== 'valid') throw new EchoFlowApiError('service_unavailable', 503, 'key verification is unavailable; retry later')
    }

    version.throwIfAborted()
    return this.withAccountFile(async (accountPath) => {
      const latestFile = await this.readAccountsFile(accountPath)
      const current = latestFile.accounts[endpoint]
      if (!current || current.userId !== account.userId) throw new EchoFlowApiError('token_invalid')
      const tokens = current.tokens ?? []
      const next = tokens.map(token => publicTokenId(token) === tokenId ? { ...token, key: fullKey } : token)
      current.tokens = next
      await this.writeAccounts(latestFile, accountPath)
      const updated = next.find(token => publicTokenId(token) === tokenId)
      return toTokenSummary(updated ?? { ...target, key: fullKey })
    })
  }

  async updateAccountTokens(endpoint: EchoFlowEndpoint, input: AccountTokenUpdateInput): Promise<EchoFlowTokenSummary[]> {
    if (endpoint !== 'main') throw new EchoFlowApiError('invalid_request', 400, 'batch token updates are only supported on the main station')
    if (!Array.isArray(input.ids) || input.ids.length === 0 || !input.ids.every(id => /^\d+$/.test(id))) {
      throw new EchoFlowApiError('invalid_request', 400, 'ids must be non-empty numeric strings')
    }
    if (!Array.isArray(input.updateFields) || input.updateFields.length === 0) {
      throw new EchoFlowApiError('invalid_request', 400, 'updateFields must not be empty')
    }
    const allowed = new Set<string>(BATCH_UPDATE_FIELDS)
    const apiFieldAliases: Record<string, string> = {
      groupIds: 'group_ids', routingPriority: 'routing_priority', unlimitedQuota: 'unlimited_quota',
    }
    const mappedFields = input.updateFields.map(field => allowed.has(field) ? field : apiFieldAliases[field])
    if (!mappedFields.every(field => field && allowed.has(field))) {
      throw new EchoFlowApiError('invalid_request', 400, 'updateFields contains unsupported fields')
    }
    const { fields } = input
    const body: Record<string, unknown> = {
      ids: [...new Set(input.ids.map(Number))],
      update_fields: [...new Set(mappedFields)],
    }
    for (const field of new Set(mappedFields)) {
      if (field === 'name') {
        const name = fields.name?.trim()
        if (!name || Buffer.byteLength(name, 'utf8') > 30) {
          throw new EchoFlowApiError('invalid_request', 400, 'name must be non-empty and at most 30 UTF-8 bytes')
        }
        body.name = name
      } else if (field === 'group_ids') {
        if (!Array.isArray(fields.groupIds) || !fields.groupIds.every(id => Number.isInteger(id) && id > 0)) {
          throw new EchoFlowApiError('invalid_request', 400, 'groupIds must be positive integers')
        }
        body.group_ids = [...new Set(fields.groupIds)]
      } else if (field === 'routing_priority') {
        if (!(ROUTING_PRIORITIES as readonly string[]).includes(fields.routingPriority ?? '')) {
          throw new EchoFlowApiError('invalid_request', 400, 'routingPriority is invalid')
        }
        body.routing_priority = fields.routingPriority
      } else if (field === 'unlimited_quota') {
        if (typeof fields.unlimitedQuota !== 'boolean') {
          throw new EchoFlowApiError('invalid_request', 400, 'unlimitedQuota must be boolean')
        }
        body.unlimited_quota = fields.unlimitedQuota
      }
    }
    const version = this.credentialSignal(endpoint)
    const account = (await this.readAccounts()).accounts[endpoint]
    if (!account || !this.isLive(endpoint, account)) throw new EchoFlowApiError('token_invalid')
    const credential = storedCredential(account) ?? this.credentials.get(endpoint)
    if (!credential) throw new EchoFlowApiError('token_invalid')
    const response = await this.fetchManagementApi<{ success?: boolean; code?: unknown; message?: unknown }>(
      '/api/token/batch', credential, endpoint, { method: 'PUT', body: JSON.stringify(body) },
    )
    version.throwIfAborted()
    const refusal = response && typeof response === 'object' ? gatewayRefusal(response) : undefined
    if (refusal) throw gatewayError(refusal, credential)
    if (!response || response.success === false) throw new EchoFlowApiError('invalid_response', undefined, 'the gateway refused the token update')
    const refreshed = await this.refreshTokens(endpoint, version, credential)
    return refreshed.tokens ?? []
  }

  async listAccountGroups(endpoint: EchoFlowEndpoint): Promise<{ groups: EchoFlowAccountGroup[]; ratios?: Record<string, number>; availability?: Record<string, unknown> }> {
    const version = this.credentialSignal(endpoint)
    const account = (await this.readAccounts()).accounts[endpoint]
    if (!account || !this.isLive(endpoint, account)) throw new EchoFlowApiError('token_invalid')
    const credential = storedCredential(account) ?? this.credentials.get(endpoint)
    if (!credential) throw new EchoFlowApiError('token_invalid')
    const response = await this.fetchManagementApi<Record<string, unknown>>(
      endpoint === 'main' ? '/api/user/self/groups' : '/api/v1/groups/available', credential, endpoint, {},
    )
    version.throwIfAborted()
    if (!response || typeof response !== 'object') throw new EchoFlowApiError('invalid_response')
    const refusal = gatewayRefusal(response)
    if (refusal) throw gatewayError(refusal, credential)
    const payloadObj = isPlainRecord(response.data) ? response.data : undefined
    const nestedMeta = payloadObj && (payloadObj.group_ids || payloadObj.ratios || payloadObj.availability || payloadObj.data) ? payloadObj : undefined
    const data: Record<string, unknown> = nestedMeta ?? (payloadObj ?? response)
    const metaSource: Record<string, unknown> = nestedMeta ?? (response.group_ids || response.ratios ? response : data)
    const ratios: Record<string, number> = {}
    const availability: Record<string, unknown> = {}
    const groups: EchoFlowAccountGroup[] = []
    if (endpoint === 'main') {
      const ids = isPlainRecord(metaSource.group_ids) ? metaSource.group_ids : {}
      const descs = isPlainRecord(metaSource.descriptions) ? metaSource.descriptions : {}
      const groupRatios = isPlainRecord(metaSource.ratios) ? metaSource.ratios : {}
      const groupAvailability = isPlainRecord(metaSource.availability) ? metaSource.availability : {}
      const pushGroup = (name: string, raw: unknown, explicitId?: unknown) => {
        if (!name || ['group_ids', 'ratios', 'descriptions', 'availability'].includes(name)) return
        const record = isPlainRecord(raw) ? raw : {}
        const ratio = numberFrom(groupRatios[name]) ?? numberFrom(record.ratio) ?? (typeof raw === 'number' ? raw : undefined)
        if (ratio !== undefined) ratios[name] = ratio
        const avail = groupAvailability[name] ?? record.availability
        if (avail !== undefined) availability[name] = avail
        const rawId = explicitId ?? ids[name] ?? record.id
        const id = typeof rawId === 'number' || typeof rawId === 'string' ? rawId : undefined
        const status = isPlainRecord(avail) ? avail.status : undefined
        groups.push({
          ...(id !== undefined ? { id } : {}),
          name,
          label: typeof raw === 'string' && raw.trim() ? raw.trim() : name,
          ...(ratio !== undefined ? { ratio } : {}),
          ...(typeof (descs[name] ?? record.desc ?? record.description) === 'string'
            ? { description: String(descs[name] ?? record.desc ?? record.description) } : {}),
          ...(status !== undefined ? { available: status === 1 || status === 'ok' || status === 'healthy' || status === true } : {}),
        })
      }
      if (Array.isArray(response.data)) {
        for (const item of response.data) {
          if (isPlainRecord(item) && typeof item.name === 'string') pushGroup(item.name, item, item.id)
        }
      } else if (isPlainRecord(data.data)) {
        for (const [name, raw] of Object.entries(data.data)) pushGroup(name, raw)
      } else {
        const names = new Set([...Object.keys(ids), ...Object.keys(data)])
        for (const name of names) pushGroup(name, data[name])
      }
    } else {
      const list = Array.isArray(data) ? data : Array.isArray((data as { items?: unknown[] }).items) ? (data as { items: unknown[] }).items : []
      for (const item of list) {
        if (!isPlainRecord(item)) continue
        const name = stringFrom(item.name) ?? stringFrom(item.id)
        if (!name) continue
        groups.push({ ...(item.id !== undefined ? { id: item.id as number | string } : {}), name })
      }
    }
    return { groups, ratios, availability }
  }

  async getAccountTokenUsage(
    endpoint: EchoFlowEndpoint,
    options: { startTimestamp?: number; endTimestamp?: number } = {},
  ): Promise<{ usage: Record<string, number>; startTimestamp: number; endTimestamp: number }> {
    if (endpoint !== 'main') throw new EchoFlowApiError('invalid_request', 400, 'token usage is only supported on the main station')
    const nowSeconds = Math.floor(Date.now() / 1000)
    let end = options.endTimestamp ?? nowSeconds
    let start = options.startTimestamp ?? end - 7 * 24 * 60 * 60
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new EchoFlowApiError('invalid_request', 400, 'invalid usage time range')
    }
    if (end - start > MAX_USAGE_RANGE_SECONDS) start = end - MAX_USAGE_RANGE_SECONDS
    const version = this.credentialSignal(endpoint)
    const account = (await this.readAccounts()).accounts[endpoint]
    if (!account || !this.isLive(endpoint, account)) throw new EchoFlowApiError('token_invalid')
    const credential = storedCredential(account) ?? this.credentials.get(endpoint)
    if (!credential) throw new EchoFlowApiError('token_invalid')
    const cacheKey = `${endpoint}|${credential.userId}|${start}|${end}`
    const cached = this.tokenUsageCache.get(cacheKey)
    if (cached && Date.now() - cached.at < TOKEN_USAGE_CACHE_TTL_MS) {
      return { usage: cached.value, startTimestamp: start, endTimestamp: end }
    }
    const inflight = this.tokenUsageInflight.get(cacheKey)
    if (inflight) return { usage: await inflight, startTimestamp: start, endTimestamp: end }
    const task = (async () => {
      const response = await this.fetchManagementApi<{ success?: boolean; message?: unknown; data?: unknown }>(
        `/api/data/self?start_timestamp=${Math.floor(start)}&end_timestamp=${Math.floor(end)}&group_by=token`,
        credential, endpoint, {},
      )
      version.throwIfAborted()
      if (!response || response.success !== true || !Array.isArray(response.data)) {
        const message = typeof response?.message === 'string' ? response.message : undefined
        throw new EchoFlowApiError('service_unavailable', undefined, message ? safeGatewayDetail(message, credential) : 'token usage is unavailable')
      }
      const usage: Record<string, number> = {}
      for (const row of response.data) {
        if (!row || typeof row !== 'object') continue
        const record = row as { token_name?: unknown; quota?: unknown }
        if (typeof record.token_name === 'string' && typeof record.quota === 'number' && Number.isFinite(record.quota)) {
          usage[record.token_name] = (usage[record.token_name] ?? 0) + record.quota
        }
      }
      this.tokenUsageCache.set(cacheKey, { value: usage, at: Date.now() })
      return usage
    })()
    this.tokenUsageInflight.set(cacheKey, task)
    try {
      return { usage: await task, startTimestamp: start, endTimestamp: end }
    } finally {
      if (this.tokenUsageInflight.get(cacheKey) === task) this.tokenUsageInflight.delete(cacheKey)
    }
  }

  async validateManagementToken(userId: string, token: string, endpoint: EchoFlowEndpoint = 'main'): Promise<EchoFlowUserInfo> {
    return await this.validateCredential({ kind: 'token', userId, managementToken: token }, endpoint)
  }

  private async validateCredential(credential: EchoFlowCredential, endpoint: EchoFlowEndpoint): Promise<EchoFlowUserInfo> {
    // The account route belongs to the gateway, not to how the caller signed in.
    if (endpoint === 'dedicated') {
      const me = await this.fetchManagementApi<{
        success?: boolean
        code?: unknown
        message?: unknown
        data?: { id?: number | string; quota?: number; balance?: number; group?: string; username?: string; name?: string }
        quota?: number
        balance?: number
        group?: string
        username?: string
        name?: string
      }>('/api/v1/auth/me', credential, endpoint, {}, BALANCE_TIMEOUT_MS)

      if (!me || typeof me !== 'object') throw new EchoFlowApiError('invalid_response')
      const refusal = gatewayRefusal(me)
      if (refusal) {
        throw new EchoFlowApiError(isAuthFailure(refusal) ? 'token_invalid' : 'service_unavailable', undefined, safeGatewayDetail(refusal, credential))
      }
      const account = me.data ?? me
      const reportedId = 'id' in account ? account.id : undefined
      if (reportedId != null && String(reportedId) !== credential.userId) {
        throw new EchoFlowApiError('token_invalid', undefined, 'the sign-in belongs to another account')
      }
      const currency = await this.getStationCurrency(endpoint)
      return {
        balance: typeof account.quota === 'number' ? convertEchoFlowQuota(account.quota, currency) : 0,
        userGroup: account.group ?? 'default',
        username: account.username ?? account.name ?? '',
      }
    }

    const data = await this.fetchManagementApi<{ success?: boolean; message?: string; data?: { id?: number | string; user_id?: number | string; quota?: number; group?: string; username?: string } }>(
      '/api/user/self',
      credential,
      endpoint,
      {},
      BALANCE_TIMEOUT_MS,
    )

    if (!data?.success) {
      if (isAuthFailure(data?.message)) throw new EchoFlowApiError('token_invalid')
      throw new EchoFlowApiError('service_unavailable', undefined, safeGatewayDetail(data?.message, credential))
    }

    const account = data.data ?? {}
    // A restored cookie and the userId next to it must name the same user: a
    // login window closed after signing into another account leaves the new
    // cookie in the partition while the account file still holds the old id.
    // The sign-in path reads this id too, so a gateway that omits it cannot
    // have produced a session that should be trusted.
    const reportedId = account.id ?? account.user_id
    if (credential.kind === 'session' && reportedId == null) {
      throw new EchoFlowApiError('token_invalid', undefined, 'the gateway did not report which account the session belongs to')
    }
    if (reportedId != null && String(reportedId) !== credential.userId) {
      throw new EchoFlowApiError('token_invalid', undefined, 'the sign-in belongs to another account')
    }
    const currency = await this.getStationCurrency(endpoint)
    return {
      balance: typeof account.quota === 'number' ? convertEchoFlowQuota(account.quota, currency) : 0,
      userGroup: account.group ?? 'default',
      username: account.username ?? '',
    }
  }

  async getStationCurrency(endpoint: EchoFlowEndpoint = 'main'): Promise<EchoFlowCurrency> {
    const cached = this.currencyCache.get(endpoint)
    if (cached && Date.now() - cached.at < CURRENCY_CACHE_TTL_MS) return cached.value
    const inflight = this.currencyInflight.get(endpoint)
    if (inflight) return inflight
    const task = (async () => {
      try {
        const baseUrl = this.getBaseUrl(endpoint)
        const response = await fetch(`${baseUrl}/api/status`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(CURRENCY_TIMEOUT_MS),
          ...getNetworkProxyFetchOptions(await loadNetworkSettings(), `${baseUrl}/api/status`),
        })
        const body = response.ok ? await response.json().catch(() => null) as { success?: boolean; data?: unknown } | null : null
        const value = body && body.success !== false && body.data !== undefined
          ? parseEchoFlowCurrency(body.data)
          : cached?.value ?? DEFAULT_ECHOFLOW_CURRENCY
        this.currencyCache.set(endpoint, { value, at: Date.now() })
        return value
      } catch {
        const fallback = cached?.value ?? DEFAULT_ECHOFLOW_CURRENCY
        this.currencyCache.set(endpoint, { value: fallback, at: Date.now() })
        return fallback
      } finally {
        this.currencyInflight.delete(endpoint)
      }
    })()
    this.currencyInflight.set(endpoint, task)
    return task
  }

  async listTokens(userId: string, token: string, endpoint: EchoFlowEndpoint = 'main'): Promise<EchoFlowTokenOption[]> {
    return await this.listTokensForCredential({ kind: 'token', userId, managementToken: token }, endpoint)
  }

  async listTokensWithCredential(endpoint: EchoFlowEndpoint = 'main'): Promise<EchoFlowTokenOption[]> {
    const credential = this.credentials.get(endpoint)
    if (!credential) throw new EchoFlowApiError('token_invalid')
    return await this.listTokensForCredential(credential, endpoint)
  }

  private async listTokensForCredential(credential: EchoFlowCredential, endpoint: EchoFlowEndpoint = 'main'): Promise<EchoFlowTokenOption[]> {
    const pageSize = 100
    const tokens: EchoFlowTokenOption[] = []
    const seen = new Set<string>()
    // The dedicated gateway's call-token resource is `/api/v1/keys` (sub2api);
    // `/api/token/` only exists on the main site. The route belongs to the
    // gateway, so a management token bound to the dedicated gateway takes it too.
    // Both gateways number list pages from one using `page` and `page_size`.
    const [firstPage, listPath] = endpoint === 'dedicated'
      ? [1, (page: number) => `/api/v1/keys?page=${page}&page_size=${pageSize}`]
      : [1, (page: number) => `/api/token/?page=${page}&page_size=${pageSize}`]

    // Continue until `total` is reached or a short/empty page arrives, with a
    // hard cap matching the upstream client (20 pages) as a safety stop.
    const maxPages = 20
    for (let page = firstPage; page < firstPage + maxPages; page += 1) {
      type TokenPage = { items?: unknown[]; tokens?: unknown[]; records?: unknown[]; total?: number }
      const data = await this.fetchManagementApi<TokenPage & {
        success?: boolean
        data?: unknown[] | TokenPage
      }>(listPath(page), credential, endpoint, {}, SESSION_TIMEOUT_MS)

      // A refused page is not an empty list: returning the tokens collected so
      // far would tell the user their account has none.
      if (!data || typeof data !== 'object') throw new EchoFlowApiError('invalid_response')
      const refusal = gatewayRefusal(data)
      if (refusal) throw gatewayError(refusal, credential)
      // Both gateways may wrap the payload (`{code:0,data}` / `{success,data}`)
      // or answer with the list itself; read whichever is there.
      const payload = data.data ?? data
      const rawList = Array.isArray(payload)
        ? payload
        : Array.isArray(payload.items)
          ? payload.items
          : Array.isArray(payload.tokens)
            ? payload.tokens
            : Array.isArray(payload.records)
              ? payload.records
              : undefined
      if (!rawList) throw new EchoFlowApiError('invalid_response', undefined, 'the gateway did not return a token list; refresh to retry')
      const normalized = rawList.map(normalizeToken).filter((item): item is EchoFlowTokenOption => !!item)
      for (const item of normalized) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        tokens.push(item)
      }
      const total = typeof payload === 'object' && payload !== null && 'total' in payload && typeof payload.total === 'number' ? payload.total : undefined
      if (rawList.length === 0) break
      if (total !== undefined ? seen.size >= total : rawList.length < pageSize) break
    }

    return tokens
  }

  private async commitAccount(
    endpoint: EchoFlowEndpoint,
    version: AbortSignal,
    credential: EchoFlowCredential,
    update: (previous: StoredEchoFlowAccount | null) => StoredEchoFlowAccount,
    listing?: number,
  ): Promise<EchoFlowAccount> {
    return this.withAccountFile(async (accountPath) => {
      version.throwIfAborted()
      const accounts = await this.readAccountsFile(accountPath)
      version.throwIfAborted()
      const previous = accounts.accounts[endpoint]
      const stored = update(previous)
      accounts.accounts[endpoint] = stored
      await this.writeAccounts(accounts, accountPath, () => version.throwIfAborted())
      version.throwIfAborted()
      if (listing !== undefined) this.appliedListing[endpoint] = Math.max(listing, this.appliedListing[endpoint])
      if (JSON.stringify(previous?.tokens) !== JSON.stringify(stored.tokens)) {
        this.tokenVersions[endpoint].abort(new EchoFlowApiError('token_invalid', undefined, 'the token list changed; refresh the catalog'))
        this.tokenVersions[endpoint] = new AbortController()
      }
      this.rejectedCredentials.delete(endpoint)
      this.credentials.set(endpoint, credential)
      return toPublicAccount(stored, true)
    })
  }

  private async withAccountFile<T>(task: (accountPath: string) => Promise<T>): Promise<T> {
    const accountPath = this.getAccountPath()
    const previous = EchoFlowApiService.accountFileLocks.get(accountPath) ?? Promise.resolve()
    const next = previous.then(() => task(accountPath))
    const tracked = next.then(() => {}, () => {})
    EchoFlowApiService.accountFileLocks.set(accountPath, tracked)
    try {
      return await next
    } finally {
      if (EchoFlowApiService.accountFileLocks.get(accountPath) === tracked) {
        EchoFlowApiService.accountFileLocks.delete(accountPath)
      }
    }
  }

  private getAccountPath(): string {
    return path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'echoflow-account.json')
  }

  private readAccounts(): Promise<StoredEchoFlowAccounts> {
    return this.withAccountFile((accountPath) => this.readAccountsFile(accountPath))
  }

  private async readAccountsFile(accountPath: string): Promise<StoredEchoFlowAccounts> {
    try {
      const parsed = JSON.parse(await fs.readFile(accountPath, 'utf-8')) as unknown
      const normalized = normalizeStoredAccounts(parsed)
      if (normalized) {
        if ((parsed as { schemaVersion?: unknown }).schemaVersion !== 3) {
          await this.backupAccountsFile(accountPath)
          await this.writeAccounts(normalized, accountPath)
        }
        return normalized
      }
      if (isStoredAccount(parsed) && !('schemaVersion' in parsed) && !('accounts' in parsed)) {
        await this.backupAccountsFile(accountPath)
        const endpoint: EchoFlowEndpoint = parsed.endpoint === 'dedicated' ? 'dedicated' : 'main'
        const account = { ...parsed, credential: parsed.credential ?? 'token', endpoint }
        const migrated: StoredEchoFlowAccounts = {
          schemaVersion: 3,
          accounts: {
            main: endpoint === 'dedicated' ? null : account,
            dedicated: endpoint === 'dedicated' ? account : null,
          },
        }
        await this.writeAccounts(migrated, accountPath)
        return migrated
      }
      throw new EchoFlowApiError('invalid_response', undefined, 'unrecognized local account store')
    } catch (error) {
      if (errnoCode(error) !== 'ENOENT') throw error
    }

    return { ...EMPTY_ACCOUNTS, accounts: { ...EMPTY_ACCOUNTS.accounts } }
  }

  private async backupAccountsFile(accountPath: string): Promise<void> {
    const backupPath = `${accountPath}.bak-before-migration-${Date.now()}`
    await fs.copyFile(accountPath, backupPath)
    await fs.chmod(backupPath, 0o600)
  }

  private async writeAccounts(accounts: StoredEchoFlowAccounts, accountPath: string, beforeCommit?: () => void): Promise<void> {
    await fs.mkdir(path.dirname(accountPath), { recursive: true })
    const temporaryPath = `${accountPath}.tmp.${randomBytes(3).toString('hex')}`
    try {
      await fs.writeFile(temporaryPath, `${JSON.stringify(accounts, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 })
      // Sign-out or a newer login can invalidate this operation during disk I/O.
      beforeCommit?.()
      await fs.rename(temporaryPath, accountPath)
    } catch (error) {
      await fs.unlink(temporaryPath).catch(() => {})
      throw error
    }
  }

  private async fetchManagementApi<T>(
    pathname: string,
    credential: EchoFlowCredential,
    endpoint: EchoFlowEndpoint = 'main',
    init: { method?: string; body?: string; headers?: Record<string, string> } = {},
    timeoutMs = SESSION_TIMEOUT_MS,
  ): Promise<T> {
    const baseUrl = this.getBaseUrl(endpoint)
    // Both browser logins are bound to the client that created them. Bearer
    // means the dedicated page's JWT here, not a caller-supplied API key.
    const bridge = siteNetworkBridgeConfig()
    const throughBrowser = bridge && (credential.kind === 'session' || credential.kind === 'bearer')
    const method = init.method ?? 'GET'
    const transport = throughBrowser ? 'chromium-bridge' : 'direct'
    console.info('[echoflow-api] gateway-request:', JSON.stringify({
      endpoint,
      kind: credential.kind,
      method,
      pathname,
      transport,
    }))
    try {
      if (throughBrowser && bridge) {
        return await fetchThroughSiteBridge<T>(bridge, `${baseUrl}${pathname}`, credential, init)
      }
      // The site console sends `New-Api-User`, `X-Forwarded-Host` and
      // `Cache-Control` on every call. The gateway reads the forwarded host to
      // pick the tenant, so a session cookie without it comes back as "not
      // signed in" even though the cookie itself is valid.
      const headers = credential.kind === 'session'
        ? sessionHeaders(baseUrl, credential)
        : credential.kind === 'bearer'
          ? { Authorization: `Bearer ${credential.accessToken}` }
          : { 'new-api-user': credential.userId, Authorization: credential.managementToken }
      const response = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers, ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
        signal: AbortSignal.timeout(timeoutMs),
      }).catch(() => { throw new EchoFlowApiError('service_unavailable') })

      if (!response.ok) throw failureFromUpstream(response.status, await response.text().catch(() => ''), credential)

      return await response.json().catch(() => { throw new EchoFlowApiError('invalid_response', response.status) }) as T
    } catch (error) {
      if (error instanceof EchoFlowApiError) {
        void diagnosticsService.recordEvent({
          type: 'echoflow_gateway_request_failed',
          severity: 'warn',
          summary: 'EchoFlow gateway request failed',
          details: {
            endpoint,
            credentialKind: credential.kind,
            method,
            transport,
            errorCode: error.code,
            ...(error.status === undefined ? {} : { status: error.status }),
          },
        })
      }
      throw error
    }
  }
}

function siteNetworkBridgeConfig(): { url: string; token: string } | null {
  const url = process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL
  const token = process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN
  return url && token ? { url, token } : null
}

async function fetchThroughSiteBridge<T>(
  bridge: { url: string; token: string },
  url: string,
  credential: EchoFlowCredential,
  init: { method?: string; body?: string; headers?: Record<string, string> },
): Promise<T> {
  const target = new URL(url)
  const response = await fetch(`${bridge.url}/fetch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-echoflow-site-bridge': bridge.token },
    body: JSON.stringify({
      url,
      method: init.method ?? 'GET',
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: credential.kind === 'bearer'
        ? { Authorization: `Bearer ${credential.accessToken}` }
        : {
            'New-Api-User': credential.userId,
            'X-Forwarded-Host': target.host,
            'Cache-Control': 'no-store',
          },
      ...init.headers,
    }),
  }).catch(() => { throw new EchoFlowApiError('service_unavailable') })

  if (!response.ok) throw new EchoFlowApiError('service_unavailable', response.status)

  const relay = await response.json().catch(() => {
    throw new EchoFlowApiError('invalid_response', response.status)
  }) as { status?: unknown; body?: unknown }
  const status = typeof relay.status === 'number' ? relay.status : 0
  const text = typeof relay.body === 'string' ? relay.body : ''
  // The gateway's answer travels as a string; keep its status so a refused
  // sign-in still reports the reason the gateway gave.
  if (status < 200 || status >= 300) {
    throw failureFromUpstream(status, text, credential)
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new EchoFlowApiError('invalid_response', status)
  }
}

function failureFromUpstream(status: number, text: string, credential: EchoFlowCredential): EchoFlowApiError {
  const message = parseUpstreamMessage(text)
  const detail = safeGatewayDetail(message, credential)
  const code = status === 401 || (status === 403 && isAuthFailure(message)) ? 'token_invalid'
    : status === 0 || status === 403 || status === 408 || status === 425 || status === 429 || status >= 500 ? 'service_unavailable'
    : 'invalid_response'
  return new EchoFlowApiError(code, status, detail)
}

function sessionHeaders(
  baseUrl: string,
  credential: { userId: string; cookie: string; browser?: EchoFlowBrowserProfile },
): Record<string, string> {
  const url = new URL(baseUrl)
  const headers: Record<string, string> = {
    Cookie: credential.cookie,
    'New-Api-User': credential.userId,
    'X-Forwarded-Host': url.host,
    'Cache-Control': 'no-store',
  }
  if (!credential.browser) return headers
  // What Chromium sends from the console page. Without it the gateway sees a
  // different client than the one that signed in and drops the session.
  return {
    ...headers,
    'User-Agent': credential.browser.userAgent,
    'Accept-Language': credential.browser.acceptLanguage ?? 'zh-CN',
    Accept: 'application/json, text/plain, */*',
    Origin: url.origin,
    Referer: `${url.origin}/console`,
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
  }
}

function safeGatewayDetail(message: unknown, credential: EchoFlowCredential): string | undefined {
  if (typeof message !== 'string' || message.length > 300 || /[\x00-\x1f\x7f<>]|\b(?:sk-|Bearer\s|Basic\s|eyJ[\w-]*\.)|\b(?:cookie|session|authorization|[\w-]*token|[\w-]*key)\s*[:=]/i.test(message)) return undefined
  const secrets = credential.kind === 'session'
    ? [credential.cookie, ...credential.cookie.split(';').map(pair => pair.slice(pair.indexOf('=') + 1).trim())]
    : [credential.kind === 'bearer' ? credential.accessToken : credential.managementToken]
  return secrets.some(secret => secret && message.includes(secret)) ? undefined : message.trim() || undefined
}

function parseUpstreamMessage(text: string): string | undefined {
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: { message?: unknown } | unknown }
    // Two envelopes on this gateway: management calls answer
    // `{success, message}`, OpenAI-compatible ones answer
    // `{error: {message, type}}`. Both carry the reason; neither is optional.
    const message = typeof body.error === 'object' && body.error !== null && 'message' in body.error
      ? body.error.message
      : body.message
    return typeof message === 'string' ? message : undefined
  } catch {
    return undefined
  }
}

function currencyAccountFields(currency: EchoFlowCurrency | undefined) {
  return currency
    ? { currencySymbol: currency.tokens ? '' : currency.symbol, currencyTokens: currency.tokens }
    : {}
}

function decorateTokenQuotas(tokens: EchoFlowTokenOption[], currency: EchoFlowCurrency): EchoFlowTokenOption[] {
  return tokens.map(token => token.remainQuota === undefined
    ? token
    : { ...token, remainQuotaText: formatEchoFlowQuota(token.remainQuota, currency) })
}

function toPublicAccount(account: StoredEchoFlowAccount, live = true): EchoFlowAccount {
  return {
    userId: account.userId,
    live,
    ...(typeof account.balance === 'number' ? { balance: account.balance } : {}),
    ...(account.currencySymbol !== undefined ? { currencySymbol: account.currencySymbol } : {}),
    ...(account.currencyTokens !== undefined ? { currencyTokens: account.currencyTokens } : {}),
    ...(account.userGroup ? { userGroup: account.userGroup } : {}),
    ...(account.username ? { username: account.username } : {}),
    ...(account.tokens ? { tokens: account.tokens.map(toTokenSummary) } : {}),
    ...(typeof account.refreshedAt === 'number' ? { refreshedAt: account.refreshedAt } : {}),
    ...(account.endpoint ? { endpoint: account.endpoint } : { endpoint: 'main' as EchoFlowEndpoint }),
  }
}

export function usableKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim()
  return !key || /[*•…\s]|\.{3}|^sk-$/i.test(key) ? undefined : key
}

function localTokenId(key: string) {
  return 'local-' + createHash('sha256').update(key).digest('hex')
}

// Older payloads sometimes used a key as the id, the name, or both. The
// gateway can include the sk- prefix on just one of those fields.
function isKeyAlias(value: string, key?: string) {
  const normalized = value.trim()
  if (/^sk-/i.test(normalized)) return true
  return !!key && withApiKeyPrefix(normalized) === withApiKeyPrefix(key.trim())
}

function publicTokenId(token: EchoFlowTokenOption) {
  return isKeyAlias(token.id, token.key)
    ? localTokenId(usableKey(token.key) ?? token.id)
    : token.id
}

function toTokenSummary(token: EchoFlowTokenOption): EchoFlowTokenSummary {
  const id = publicTokenId(token)
  const key = usableKey(token.key)
  return {
    id,
    name: !token.name || token.name === token.id || isKeyAlias(token.name, token.key) ? id : token.name,
    ...(token.group && { group: token.group }),
    ...(token.groupIds && { groupIds: token.groupIds }),
    ...(token.routingPriority !== undefined && { routingPriority: token.routingPriority }),
    ...(token.automatic !== undefined && { automatic: token.automatic }),
    ...(token.status ? { status: token.status } : {}),
    ...(typeof token.remainQuota === 'number' ? { remainQuota: token.remainQuota } : {}),
    ...(token.remainQuotaText !== undefined ? { remainQuotaText: token.remainQuotaText } : {}),
    ...(typeof token.unlimitedQuota === 'boolean' ? { unlimitedQuota: token.unlimitedQuota } : {}),
    keyPreview: key ? maskKey(withApiKeyPrefix(key)) : '',
    hasKey: !!key,
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function withApiKeyPrefix(key: string): string {
  return key.startsWith('sk-') ? key : `sk-${key}`
}

export function maskKey(key: string): string {
  if (key.length <= 8) return `sk-${'•'.repeat(Math.max(4, key.length - 3))}`
  return `sk-****${key.slice(-4)}`
}

function normalizeStoredAccounts(value: unknown): StoredEchoFlowAccounts | null {
  if (!value || typeof value !== 'object') return null
  const record = value as { schemaVersion?: unknown; accounts?: unknown }
  if ((record.schemaVersion !== 2 && record.schemaVersion !== 3) || !record.accounts || typeof record.accounts !== 'object') return null
  if ('echoflowsihubKeys' in record && !z.array(z.object({
    id: z.uuid(), name: z.string(), key: z.string().min(1), group: z.string().optional(),
  })).safeParse(record.echoflowsihubKeys).success) return null
  const accounts = record.accounts as Record<string, unknown>
  const main = toStoredAccount(accounts.main)
  const dedicated = toStoredAccount(accounts.dedicated)
  if (accounts.main !== null && !main) return null
  if (accounts.dedicated !== null && !dedicated) return null
  // Root-level unknown fields survive the v2 -> v3 rewrite.
  return { ...record, schemaVersion: 3, accounts: { ...accounts, main, dedicated } }
}

function toStoredAccount(value: unknown): StoredEchoFlowAccount | null {
  if (value === null) return null
  if (!isStoredAccount(value)) return null
  return { ...value, credential: value.credential ?? 'token' }
}

function isStoredAccount(value: unknown): value is StoredEchoFlowAccount {
  return storedAccountSchema.safeParse(value).success
}

const storedAccountSchema = z.object({
  userId: z.string().min(1),
  managementToken: z.string().min(1).optional(),
  credential: z.enum(['token', 'session', 'bearer']).optional(),
  endpoint: z.enum(['main', 'dedicated']).optional(),
  balance: z.number().optional(),
  currencySymbol: z.string().optional(),
  currencyTokens: z.boolean().optional(),
  userGroup: z.string().optional(),
  username: z.string().optional(),
  refreshedAt: z.number().optional(),
  tokens: z.array(z.object({
    id: z.string(), name: z.string(), key: z.string().optional(), status: z.string().optional(),
    group: z.string().optional(), groupIds: z.array(z.number()).optional(), routingPriority: z.string().optional(),
    automatic: z.boolean().optional(), keyTail: z.string().optional(),
    remainQuota: z.number().optional(), unlimitedQuota: z.boolean().optional(),
  })).optional(),
}).refine(account => account.credential === 'session' || account.credential === 'bearer' || !!account.managementToken)

/** Only a token account can be rebuilt from disk; session and bearer cannot. */
function storedCredential(account: StoredEchoFlowAccount): EchoFlowCredential | null {
  if ((account.credential ?? 'token') === 'token' && account.managementToken) {
    return { kind: 'token', userId: account.userId, managementToken: account.managementToken }
  }
  return null
}

function errnoCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function normalizeToken(value: unknown): EchoFlowTokenOption | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const key = usableKey(record.key) ?? usableKey(record.token) ?? usableKey(record.value)
  // Identity is what makes a listed entry a token. The gateway hands the key out
  // once at create time, so requiring one here emptied every token list.
  const id = stringFrom(record.id)?.trim() || (key ? localTokenId(key) : stringFrom(record.name))
  if (!id) return null
  return {
    id,
    name: stringFrom(record.name) ?? id,
    ...(key ? { key } : {}),
    status: stringFrom(record.status)?.trim(),
    group: stringFrom(record.group_name)?.trim() || stringFrom(record.group)?.trim() || stringFrom(record.group_id)?.trim() || undefined,
    ...(Array.isArray(record.group_ids) ? { groupIds: record.group_ids.map(Number).filter(n => Number.isInteger(n) && n > 0) } : {}),
    ...(stringFrom(record.routing_priority) !== undefined ? { routingPriority: stringFrom(record.routing_priority) } : {}),
    ...(typeof record.key_tail === 'string' && record.key_tail ? { keyTail: record.key_tail } : {}),
    automatic: record.routing_priority === undefined ? undefined : record.routing_priority === 'auto',
    remainQuota: numberFrom(record.remain_quota),
    unlimitedQuota: booleanFrom(record.unlimited_quota),
  }
}

function gatewayError(message: string, credential: EchoFlowCredential) {
  return new EchoFlowApiError(isAuthFailure(message) ? 'token_invalid' : 'invalid_response', undefined, safeGatewayDetail(message, credential))
}

/** A rejected create carries the gateway's own reason; keep it for the UI. */
function gatewayRefusal(body: { success?: boolean; code?: unknown; message?: unknown }): string | undefined {
  const refused = body.success === false || (typeof body.code === 'number' && body.code !== 0)
  if (!refused) return undefined
  // A refusal with no reason is still a refusal: callers decide on the string,
  // so returning nothing here reads as "succeeded, nothing to report".
  return typeof body.message === 'string' && body.message
    ? body.message
    : 'the gateway refused the request without a reason'
}

/**
 * The gateway's token list never repeats a key, but the key we captured at
 * create time is still valid. Keep it on the same id so a refresh does not
 * turn every stored token back into an unusable one. Keys belong to the user
 * that created them, so a sign-in for a different account must drop them.
 */
function reattachStoredTokenKeys(
  tokens: EchoFlowTokenOption[],
  stored?: EchoFlowTokenOption[],
  sameUser = true,
): EchoFlowTokenOption[] {
  if (!sameUser || !stored?.length) return tokens
  const keyedStored = stored.filter((token) => usableKey(token.key))
  const storedById = new Map(stored.map((token) => [publicTokenId(token), token]))
  const syntheticByName = new Map(
    keyedStored.filter((token) => token.id === token.name || token.id === `created:${token.name}`).map((token) => [token.name, token.key!]),
  )
  return tokens.map((token) => {
    const previous = storedById.get(publicTokenId(token))
    const key = usableKey(token.key) ?? usableKey(previous?.key)
      ?? (tokens.filter((candidate) => candidate.name === token.name).length === 1 ? syntheticByName.get(token.name) : undefined)
    return { ...previous, ...token, ...(key ? { key } : {}) }
  })
}

function rememberCreatedToken(
  tokens: EchoFlowTokenOption[],
  created?: { id?: string; name: string; key: string },
): EchoFlowTokenOption[] {
  if (!created) return tokens
  if (created.id) {
    const byId = tokens.find((token) => token.id === created.id)
    if (byId) {
      return tokens.map((token) => token === byId ? { ...token, key: created.key } : token)
    }
    return [...tokens, { ...created, id: created.id }]
  }
  const matches = tokens.filter((token) => token.name === created.name)
  // Two same-named tokens cannot be told apart by name. The create response
  // carries only the key, so attaching it to either one risks giving a
  // provider the wrong credential; keep it under its own name instead. A
  // single match that already holds a different key is an older token, not
  // this one — only the same key or no key identifies it.
  const match = matches.length === 1 ? matches[0] : undefined
  if (match && (!match.key || match.key === created.key)) {
    return match.key
      ? tokens
      : tokens.map((token) => (token === match ? { ...token, key: created.key } : token))
  }
  return [...tokens, { id: created.id ?? `created:${created.name}`, name: created.name, key: created.key }]
}

/** `/api/v1/groups/available` answers with a bare list or an envelope around one. */
function firstGroupId(value: unknown): number | string | null {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as { items?: unknown }).items)
      ? (value as { items: unknown[] }).items
      : []
  for (const entry of list) {
    const id = entry && typeof entry === 'object' ? (entry as { id?: unknown }).id : undefined
    if (typeof id === 'number' || (typeof id === 'string' && id)) return id
  }
  return null
}

function stringFrom(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
}

function numberFrom(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function booleanFrom(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function isAuthFailure(message: string | undefined): boolean {
  return /unauthorized|not authenticated|(?:invalid|expired|revoked|missing) (?:access |api )?(?:token|session|credentials?)|(?:token|session|credentials?) (?:is |has )?(?:invalid|expired|revoked)|未登录|无权进行此操作|未授权|(?:令牌|凭据|会话)(?:无效|已?过期)|(?:认证|鉴权)失败/i.test(message ?? '')
}

export const echoFlowAccountService = new EchoFlowApiService()
