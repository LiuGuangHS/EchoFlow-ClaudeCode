import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { getEchoFlowConfigDir, getEchoFlowInternalDir } from '../echoFlowConfigRoot.js'
import { getNetworkProxyFetchOptions, loadNetworkSettings } from '../networkSettings.js'
import { echoFlowAccountService, ECHOFLOW_BASE_URLS, usableKey, type EchoFlowApiService } from '../echoflowApiService.js'

export const MAIN_STATION_API_BASE = ECHOFLOW_BASE_URLS.main
const CONTENT_CACHE_TTL_MS = 10 * 60_000
const CONTENT_REQUEST_TIMEOUT_MS = 15_000
const DISK_CACHE_MAX_BYTES = 8 * 1024 * 1024

export class MainStationContentError extends Error {
  constructor(
    readonly code: 'auth_required' | 'not_found' | 'upstream_unavailable' | 'invalid_response',
    readonly status?: number,
    readonly detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'MainStationContentError'
  }
}

/**
 * Resolve an existing call key (sk-...) for read-only market/content calls.
 * Never creates a token implicitly; callers surface `null` as a sign-in/bind prompt.
 */
export async function resolveMainStationSkKey(
  accounts: EchoFlowApiService = echoFlowAccountService,
  preferredTokenId?: string,
): Promise<string | null> {
  const account = await accounts.getAccount('main').catch(() => null)
  if (!account || account.live === false) return null
  const tokens = (account.tokens ?? []).filter(token => token.id === preferredTokenId || !preferredTokenId)
  for (const candidate of tokens) {
    if (/^(?:0|2|3|4|disabled|expired|revoked|inactive|exhausted)$/i.test(candidate.status?.trim() ?? '')) continue
    try {
      const selected = await accounts.selectAccountToken('main', candidate.id, account.userId)
      const key = usableKey(selected.key)
      if (key) return key.startsWith('sk-') ? key : `sk-${key}`
    } catch {
      // Try the next already-held token; never create one for a catalog read.
    }
  }
  return null
}

type MemoryEntry = { etag?: string; body: unknown; at: number }
type DiskCacheFile = {
  version: 1
  entries: Record<string, { etag?: string; body: unknown; at: number }>
}

export type ContentFetchOptions = {
  refresh?: boolean
  signal?: AbortSignal
  timeoutMs?: number
}

export class MainStationContentClient {
  private readonly memory = new Map<string, MemoryEntry>()
  private diskLoaded = false
  private diskEntries: DiskCacheFile['entries'] = {}

  constructor(
    private readonly getKey: () => Promise<string | null> = () => resolveMainStationSkKey(),
    private readonly baseUrl: string = MAIN_STATION_API_BASE,
  ) {}

  private diskPath(): string {
    return path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'cache', 'main-station-content.json')
  }

  private async loadDisk(): Promise<void> {
    if (this.diskLoaded) return
    this.diskLoaded = true
    try {
      const raw = JSON.parse(await fs.readFile(this.diskPath(), 'utf8')) as DiskCacheFile
      if (raw && raw.version === 1 && raw.entries && typeof raw.entries === 'object') {
        this.diskEntries = raw.entries
      }
    } catch {
      // Missing or corrupt disk cache is non-fatal; the next fetch repopulates it.
    }
  }

  private async persistDisk(): Promise<void> {
    const keys = Object.keys(this.diskEntries)
    while (keys.length > 64) {
      const oldest = keys.shift()!
      delete this.diskEntries[oldest]
    }
    const file = this.diskPath()
    const tmp = `${file}.tmp.${randomBytes(4).toString('hex')}`
    try {
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      let json = JSON.stringify({ version: 1, entries: this.diskEntries } satisfies DiskCacheFile)
      if (Buffer.byteLength(json) > DISK_CACHE_MAX_BYTES) return
      await fs.writeFile(tmp, json, { mode: 0o600 })
      await fs.rename(tmp, file)
    } catch {
      await fs.rm(tmp, { force: true }).catch(() => {})
    }
  }

  private cacheKey(pathname: string): string {
    return createHash('sha256').update(`${this.baseUrl}|${pathname}`).digest('hex')
  }

  /**
   * Fetch a JSON envelope under `/api/desktop-content/...` (or another main-station path)
   * with `sk-` Bearer auth, ETag revalidation, and stale-on-error fallback.
   */
  async getJson<T = unknown>(pathname: string, options: ContentFetchOptions = {}): Promise<{ data: T; stale: boolean; fromCache: boolean; fetchedAt: string | null }> {
    await this.loadDisk()
    const key = this.cacheKey(pathname)
    const mem = this.memory.get(key)
    if (!options.refresh && mem && Date.now() - mem.at < CONTENT_CACHE_TTL_MS) {
      return { data: mem.body as T, stale: false, fromCache: true, fetchedAt: new Date(mem.at).toISOString() }
    }

    const sk = await this.getKey()
    const disk = this.diskEntries[key]
    const known = mem ?? disk
    if (!sk) {
      if (known) {
        return { data: known.body as T, stale: true, fromCache: true, fetchedAt: new Date(known.at).toISOString() }
      }
      throw new MainStationContentError('auth_required', 401, 'bind or select a call key to browse station content')
    }

    const url = pathname.startsWith('http') ? pathname : `${this.baseUrl}${pathname}`
    const timeout = AbortSignal.timeout(options.timeoutMs ?? CONTENT_REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${sk}`,
          ...(known?.etag ? { 'If-None-Match': known.etag } : {}),
        },
        redirect: 'error',
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
        ...getNetworkProxyFetchOptions(await loadNetworkSettings(), url),
      })
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (known) {
        return { data: known.body as T, stale: true, fromCache: true, fetchedAt: new Date(known.at).toISOString() }
      }
      throw new MainStationContentError('upstream_unavailable', undefined, error instanceof Error ? error.message : String(error))
    }

    if (response.status === 304 && known) {
      const entry = { etag: response.headers.get('etag') ?? known.etag, body: known.body, at: Date.now() }
      this.memory.set(key, entry)
      this.diskEntries[key] = entry
      void this.persistDisk()
      return { data: entry.body as T, stale: false, fromCache: true, fetchedAt: new Date(entry.at).toISOString() }
    }

    if (response.status === 401 || response.status === 403) {
      if (known) {
        return { data: known.body as T, stale: true, fromCache: true, fetchedAt: new Date(known.at).toISOString() }
      }
      throw new MainStationContentError('auth_required', response.status)
    }

    if (!response.ok) {
      if (response.status === 404) throw new MainStationContentError('not_found', 404)
      if (known) {
        return { data: known.body as T, stale: true, fromCache: true, fetchedAt: new Date(known.at).toISOString() }
      }
      throw new MainStationContentError('upstream_unavailable', response.status)
    }

    const parsed = await response.json().catch(() => null) as { success?: boolean; message?: unknown; data?: unknown } | T | null
    if (!parsed || typeof parsed !== 'object') {
      if (known) return { data: known.body as T, stale: true, fromCache: true, fetchedAt: new Date(known.at).toISOString() }
      throw new MainStationContentError('invalid_response')
    }
    if ('success' in (parsed as Record<string, unknown>) && (parsed as { success?: boolean }).success === false) {
      if (known) return { data: known.body as T, stale: true, fromCache: true, fetchedAt: new Date(known.at).toISOString() }
      throw new MainStationContentError('upstream_unavailable', response.status, typeof (parsed as { message?: unknown }).message === 'string' ? (parsed as { message: string }).message : undefined)
    }
    const body = ('data' in (parsed as Record<string, unknown>) && (parsed as { data?: unknown }).data !== undefined)
      ? (parsed as { data: unknown }).data
      : parsed
    const entry = {
      ...(response.headers.get('etag') ? { etag: response.headers.get('etag')! } : {}),
      body,
      at: Date.now(),
    }
    this.memory.set(key, entry)
    this.diskEntries[key] = entry
    void this.persistDisk()
    return { data: body as T, stale: false, fromCache: false, fetchedAt: new Date(entry.at).toISOString() }
  }

  /** Download raw bytes without Authorization (signed URLs and public assets). */
  async downloadUnsigned(url: string, maxBytes: number, timeoutMs = 20_000, signal?: AbortSignal): Promise<{ bytes: Buffer; contentType: string | null }> {
    const timeout = AbortSignal.timeout(timeoutMs)
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...getNetworkProxyFetchOptions(await loadNetworkSettings(), url),
    }).catch((error) => {
      throw new MainStationContentError('upstream_unavailable', undefined, error instanceof Error ? error.message : String(error))
    })
    if (!response.ok || !response.body) {
      throw new MainStationContentError(response.status === 404 ? 'not_found' : 'upstream_unavailable', response.status)
    }
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length > maxBytes) throw new MainStationContentError('invalid_response', 413, 'download exceeds size limit')
    const reader = response.body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) throw new MainStationContentError('invalid_response', 413, 'download exceeds size limit')
        chunks.push(Buffer.from(value))
      }
    } finally {
      reader.releaseLock()
    }
    return { bytes: Buffer.concat(chunks), contentType: response.headers.get('content-type') }
  }

  /**
   * POST a JSON request under `/api/desktop-content/...` with `sk-` Bearer auth
   * (e.g. signed download URL issuance). Never creates a key implicitly and
   * unwraps the `data` envelope like `getJson`.
   */
  async postJson<T = unknown>(
    pathname: string,
    body?: unknown,
    options: ContentFetchOptions = {},
  ): Promise<{ data: T; fetchedAt: string | null }> {
    const sk = await this.getKey()
    if (!sk) {
      throw new MainStationContentError('auth_required', 401, 'bind or select a call key to download station content')
    }
    const url = pathname.startsWith('http') ? pathname : `${this.baseUrl}${pathname}`
    const timeout = AbortSignal.timeout(options.timeoutMs ?? CONTENT_REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${sk}`,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
        ...getNetworkProxyFetchOptions(await loadNetworkSettings(), url),
      })
    } catch (error) {
      throw new MainStationContentError('upstream_unavailable', undefined, error instanceof Error ? error.message : String(error))
    }
    if (response.status === 401 || response.status === 403) {
      throw new MainStationContentError('auth_required', response.status)
    }
    if (response.status === 404) throw new MainStationContentError('not_found', 404)
    if (!response.ok) throw new MainStationContentError('upstream_unavailable', response.status)
    const parsed = await response.json().catch(() => null) as { data?: unknown } | T | null
    if (!parsed || typeof parsed !== 'object') {
      throw new MainStationContentError('invalid_response')
    }
    const unwrapped = 'data' in (parsed as Record<string, unknown>) && (parsed as { data?: unknown }).data !== undefined
      ? (parsed as { data: unknown }).data
      : parsed
    return { data: unwrapped as T, fetchedAt: new Date().toISOString() }
  }

  /** Existing read-only bearer key, exposed so whitelisted asset proxies can retry 401s. */
  async getBearerKey(): Promise<string | null> {
    return this.getKey()
  }

  /** Resolve a station-relative asset URL against the configured main-station origin. */
  assetUrl(pathOrUrl: string | undefined): string | null {
    if (!pathOrUrl) return null
    try {
      return new URL(pathOrUrl, this.baseUrl).toString()
    } catch {
      return null
    }
  }
}
