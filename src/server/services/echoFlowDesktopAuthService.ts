import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import {
  ECHOFLOW_BASE_URLS,
  EchoFlowApiError,
  echoFlowAccountService,
  type EchoFlowAccount,
  type EchoFlowApiService,
} from './echoflowApiService.js'
import { getNetworkProxyFetchOptions, loadNetworkSettings } from './networkSettings.js'

const CALLBACK_PATH = '/desktop-login/callback'
const CODE_PATTERN = /^[A-Za-z0-9]{16,128}$/
const REQUEST_TIMEOUT_MS = 15_000
const EXCHANGE_TIMEOUT_MS = 15_000
const DEFAULT_LIFETIME_MS = 15 * 60_000
const EXCHANGE_RETRY_MS = 3_000
const MAX_ATTEMPTS = 20

export const DESKTOP_AUTH_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const DESKTOP_AUTH_ACCEPT_LANGUAGE = 'zh-CN'

export type DesktopAuthStatus = {
  status: 'pending' | 'authorized' | 'failed' | 'expired' | 'cancelled'
  account?: EchoFlowAccount
  message?: string
}

type Attempt = {
  id: string
  requestId: string
  secret: string
  baseUrl: string
  server: Server
  port: number
  status: DesktopAuthStatus['status']
  account?: EchoFlowAccount
  message?: string
  expiresAt: number
  code?: string
  askedCode?: string
  lastAskedAt: number
  done: boolean
  abortController: AbortController
  closeServer: () => void
  timer?: ReturnType<typeof setTimeout>
  finishedAt?: number
}

export class EchoFlowDesktopAuthService {
  private readonly attempts = new Map<string, Attempt>()

  constructor(
    private readonly accountService: Pick<EchoFlowApiService, 'setCredential'> = echoFlowAccountService,
    private readonly baseUrls: Record<'main', string> = { main: ECHOFLOW_BASE_URLS.main },
  ) {}

  async startDesktopAuth(): Promise<{ attemptId: string; authUrl: string; expiresAt: number }> {
    this.sweep()
    while (this.attempts.size >= MAX_ATTEMPTS) {
      const oldest = [...this.attempts.values()].find(entry => entry.done) ?? this.attempts.keys().next().value
      if (!oldest) break
      this.finish(oldest, { status: 'cancelled' })
      this.attempts.delete(oldest.id)
    }
    const baseUrl = this.baseUrls.main.replace(/\/+$/, '')
    const id = randomUUID()
    let expectedRequestId: string | undefined
    let deliveredCode: string | undefined
    let notify: (() => void) | undefined

    const server = createServer((req, res) => {
      let url: URL
      try {
        url = new URL(req.url ?? '/', 'http://127.0.0.1')
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Bad request')
        return
      }
      const code = url.searchParams.get('code')
      if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH || !expectedRequestId ||
          url.searchParams.get('request') !== expectedRequestId || code === null || !CODE_PATTERN.test(code) || deliveredCode !== undefined) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end('Invalid or expired callback')
        return
      }
      deliveredCode = code
      notify?.()
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Connection': 'close',
      })
      res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录成功</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;color:#333"><div style="text-align:center;line-height:1.8;padding:16px"><p>登录成功，可关闭此窗口。</p></div></body></html>')
    })

    const closeServer = () => {
      try { server.close() } catch {}
      try { server.closeAllConnections() } catch {}
    }
    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        const address = server.address() as AddressInfo | null
        if (!address) { reject(new Error('loopback listener failed')); return }
        resolve(address.port)
      })
    })
    server.unref()

    let envelope: Record<string, unknown>
    let responseOk = false
    try {
      const response = await this.fetchWithTimeout(`${baseUrl}/api/desktop-auth/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': DESKTOP_AUTH_USER_AGENT },
        body: JSON.stringify({ callback_port: port }),
      }, REQUEST_TIMEOUT_MS)
      responseOk = response.ok
      envelope = await response.json().catch(() => ({})) as Record<string, unknown>
    } catch (error) {
      closeServer()
      throw new EchoFlowApiError('service_unavailable', undefined, error instanceof Error ? error.message : 'desktop auth request failed')
    }
    const data = (envelope.data && typeof envelope.data === 'object' ? envelope.data : envelope) as Record<string, unknown>
    const requestId = typeof data.request_id === 'string' ? data.request_id : ''
    const secret = typeof data.secret === 'string' ? data.secret : ''
    if (!responseOk || envelope.success === false || !requestId || !secret) {
      closeServer()
      const message = typeof envelope.message === 'string' && envelope.message ? envelope.message : 'desktop auth request refused'
      throw new EchoFlowApiError('service_unavailable', undefined, message)
    }
    expectedRequestId = requestId
    const lifetime = typeof data.expires_in === 'number' && data.expires_in > 0
      ? Math.min(data.expires_in * 1000, DEFAULT_LIFETIME_MS)
      : DEFAULT_LIFETIME_MS
    const expiresAt = Date.now() + lifetime

    const attempt: Attempt = {
      id, requestId, secret, baseUrl, server, port,
      status: 'pending', expiresAt, lastAskedAt: 0, done: false,
      abortController: new AbortController(), closeServer,
    }
    attempt.timer = setTimeout(() => {
      if (!attempt.done) this.finish(attempt, { status: 'expired', message: 'authorization timed out' })
    }, lifetime)
    attempt.timer.unref?.()

    void this.runLoop(attempt, () => deliveredCode, setNotify => { notify = setNotify }).finally(() => {
      closeServer()
    }).catch(() => {
      if (!attempt.done) this.finish(attempt, { status: 'failed', message: 'desktop authorization failed' })
    })
    this.attempts.set(id, attempt)
    const authUrl = `${baseUrl}/desktop-login?request=${encodeURIComponent(requestId)}`
    return { attemptId: id, authUrl, expiresAt }
  }

  private async runLoop(attempt: Attempt, readCode: () => string | undefined, onNotify: (notify: () => void) => void): Promise<void> {
    while (!attempt.done && !readCode() && Date.now() < attempt.expiresAt) {
      await new Promise<void>(resolve => {
        let settled = false
        const finishWait = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(finishWait, Math.min(1500, Math.max(50, attempt.expiresAt - Date.now())))
        timer.unref?.()
        onNotify(finishWait)
      })
    }
    if (attempt.done) return
    const code = readCode()
    if (!code) {
      this.finish(attempt, { status: 'expired', message: 'authorization timed out' })
      return
    }
    const now = Date.now()
    if (attempt.askedCode === code && now - attempt.lastAskedAt < EXCHANGE_RETRY_MS) {
      await new Promise(resolve => setTimeout(resolve, 500))
      return this.runLoop(attempt, readCode, onNotify)
    }
    attempt.askedCode = code
    attempt.lastAskedAt = now
    try {
      const response = await this.fetchWithTimeout(`${attempt.baseUrl}/api/desktop-auth/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': DESKTOP_AUTH_USER_AGENT,
          'Accept-Language': DESKTOP_AUTH_ACCEPT_LANGUAGE,
        },
        body: JSON.stringify({ request_id: attempt.requestId, secret: attempt.secret, approval_code: code }),
      }, EXCHANGE_TIMEOUT_MS, attempt.abortController.signal)
      if (attempt.done || attempt.abortController.signal.aborted) return
      const body = await response.json().catch(() => ({})) as Record<string, unknown>
      if (attempt.done || attempt.abortController.signal.aborted) return
      const data = body.data && typeof body.data === 'object' ? body.data as Record<string, unknown> : body
      if (response.status === 401 || response.status === 403 || (response.status >= 400 && response.status < 500 && response.status !== 429)) {
        this.finish(attempt, { status: 'failed', message: safeMessage(body.message) ?? 'browser authorization was refused' })
        return
      }
      if (response.status === 429 || response.status >= 500 || !response.ok) {
        return this.scheduleNext(attempt, readCode, onNotify)
      }
      if (body.success === true && data.status === 'pending') {
        return this.scheduleNext(attempt, readCode, onNotify)
      }
      if (body.success !== true) {
        this.finish(attempt, { status: 'failed', message: safeMessage(body.message) ?? 'browser authorization failed' })
        return
      }
      const cookie = cookieHeaderFrom(response)
      if (!cookie) {
        this.finish(attempt, { status: 'failed', message: 'the station did not return a session cookie' })
        return
      }
      let userId = data.user_id ?? data.id
      try {
        const me = await this.fetchWithTimeout(`${attempt.baseUrl}/api/user/self`, {
          method: 'GET',
          headers: {
            Cookie: cookie,
            'New-Api-User': String(userId ?? ''),
            'User-Agent': DESKTOP_AUTH_USER_AGENT,
            'Accept-Language': DESKTOP_AUTH_ACCEPT_LANGUAGE,
          },
        }, EXCHANGE_TIMEOUT_MS)
        const meBody = await me.json().catch(() => ({})) as { success?: boolean; data?: { id?: number | string; user_id?: number | string } }
        const reported = meBody.data?.id ?? meBody.data?.user_id
        if (me.ok && meBody.success !== false && reported != null) userId = reported
        else if (!me.ok || meBody.success === false) {
          this.finish(attempt, { status: 'failed', message: 'the session could not be verified with the station' })
          return
        }
      } catch {
        if (userId == null) {
          this.finish(attempt, { status: 'failed', message: 'could not verify the signed-in user' })
          return
        }
      }
      if (userId == null || String(userId).trim() === '') {
        this.finish(attempt, { status: 'failed', message: 'the session did not identify an account' })
        return
      }
      if (attempt.done || attempt.abortController.signal.aborted) return
      try {
        const account = await this.accountService.setCredential('main', {
          kind: 'session',
          userId: String(userId),
          cookie,
          browser: { userAgent: DESKTOP_AUTH_USER_AGENT, acceptLanguage: DESKTOP_AUTH_ACCEPT_LANGUAGE },
        })
        if (attempt.done || attempt.abortController.signal.aborted) return
        this.finish(attempt, { status: 'authorized', account })
      } catch (error) {
        this.finish(attempt, { status: 'failed', message: error instanceof Error ? error.message : 'failed to store the session' })
      }
    } catch {
      return this.scheduleNext(attempt, readCode, onNotify)
    }
  }

  private async scheduleNext(attempt: Attempt, readCode: () => string | undefined, onNotify: (notify: () => void) => void): Promise<void> {
    if (attempt.done) return
    await new Promise(resolve => setTimeout(resolve, 1000))
    if (attempt.done) return
    if (Date.now() >= attempt.expiresAt) {
      this.finish(attempt, { status: 'expired', message: 'authorization timed out' })
      return
    }
    await this.runLoop(attempt, readCode, onNotify)
  }

  getDesktopAuthStatus(attemptId: string): DesktopAuthStatus {
    this.sweep()
    const attempt = this.attempts.get(attemptId)
    if (!attempt) return { status: 'expired' }
    if (!attempt.done && Date.now() >= attempt.expiresAt) {
      this.finish(attempt, { status: 'expired', message: 'authorization timed out' })
    }
    return {
      status: attempt.status,
      ...(attempt.account ? { account: attempt.account } : {}),
      ...(attempt.message ? { message: attempt.message } : {}),
    }
  }

  cancelDesktopAuth(attemptId: string): DesktopAuthStatus {
    const attempt = this.attempts.get(attemptId)
    if (attempt && !attempt.done) this.finish(attempt, { status: 'cancelled' })
    return attempt ? { status: attempt.status } : { status: 'cancelled' }
  }

  dispose(): void {
    for (const attempt of this.attempts.values()) {
      if (!attempt.done) this.finish(attempt, { status: 'cancelled' })
    }
    this.attempts.clear()
  }

  private finish(attempt: Attempt, update: { status: DesktopAuthStatus['status']; account?: EchoFlowAccount; message?: string }): void {
    attempt.done = true
    attempt.finishedAt = Date.now()
    attempt.status = update.status
    if (update.account) attempt.account = update.account
    if (update.message) attempt.message = update.message
    if (attempt.timer) clearTimeout(attempt.timer)
    attempt.abortController.abort()
    attempt.closeServer()
    attempt.secret = ''
  }

  private sweep(): void {
    const now = Date.now()
    for (const [id, attempt] of this.attempts) {
      if (attempt.done && now - (attempt.finishedAt ?? 0) > 60_000) {
        this.attempts.delete(id)
      } else if (!attempt.done && now >= attempt.expiresAt) {
        this.finish(attempt, { status: 'expired' })
      }
    }
  }

  private fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, externalSignal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs)
    return loadNetworkSettings().then(settings => fetch(url, {
      ...init,
      signal: externalSignal ? AbortSignal.any([externalSignal, timeout]) : timeout,
      ...getNetworkProxyFetchOptions(settings, url),
    }))
  }
}

function cookieHeaderFrom(response: Response): string {
  const headers = response.headers
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  const entries = list.length ? list : [headers.get('set-cookie') ?? ''].filter(Boolean)
  return entries.map(entry => entry.split(';')[0]?.trim() ?? '').filter(Boolean).join('; ')
}

function safeMessage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /sk-|session|cookie/i.test(value)) return undefined
  return value.trim()
}

export const echoFlowDesktopAuthService = new EchoFlowDesktopAuthService()
