import axios from 'axios'
import * as oauth from 'oauth4webapi'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { PRODUCT_IDENTITY } from '../../utils/productIdentity.generated.js'
import { getAxiosProxyOptions } from '../../utils/proxy.js'
import { EchoFlowSiHubModelSchema, type EchoFlowSiHubSource } from '../types/provider.js'
import { getEchoFlowConfigDir, getEchoFlowInternalDir } from './echoFlowConfigRoot.js'
import { getNetworkProxyFetchOptions, getNetworkProxyUrl, loadNetworkSettings } from './networkSettings.js'

const issuer = 'https://expapi.echoflowai.cc'
// OAuth redirect URLs must stay on the registered origin unless a new redirect URI
// is registered with the identity provider.
const oauthBase = new URL('/oauth/', PRODUCT_IDENTITY.legacyDocsUrls[0] ?? PRODUCT_IDENTITY.docsUrl)
export const ECHOFLOWSIHUB_OAUTH = {
  issuer,
  authorization_endpoint: issuer + '/app-oauth/authorize',
  client_id: 'app_81d7e757b3248c5a7a2c',
  scope: 'profile models:read inference:invoke offline_access',
  // Both browser handoff and legacy clients use the same registered HTTPS URL.
  redirectUri: new URL('callback', oauthBase).href,
} as const
const client = { client_id: ECHOFLOWSIHUB_OAUTH.client_id }
const sessionLifetime = 5 * 60_000
const timeout = 15_000

// Sub2API v2.32.1 wraps /me in its API envelope, while /v1/models and
// the OAuth endpoints return their own protocol responses directly.
const profileSchema = z.object({
  issuer: z.literal(issuer),
  client_id: z.literal(client.client_id),
  status: z.literal('active'),
  sub: z.string().trim().min(1),
  name: z.string().optional(),
  gateway_origin: z.literal(issuer).optional(),
  default_model: z.string().optional(),
  protocol: EchoFlowSiHubModelSchema.shape.protocol.optional(),
  binding: z.object({ id: z.string().trim().min(1), status: z.literal('active') }),
})
const tokenSchema = z.object({
  token_type: z.literal('bearer'),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
})
const accountSchema = z.object({
  schemaVersion: z.literal(1),
  issuer: z.literal(issuer),
  clientId: z.literal(client.client_id),
  subject: z.string().min(1),
  bindingId: z.string().min(1),
  name: z.string().optional(),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.number().int().positive(),
  pendingValidation: z.boolean().optional(),
}).passthrough()
type Account = z.infer<typeof accountSchema>
type PendingSync = {
  grant: ReturnType<typeof tokens>
  me: Awaited<ReturnType<typeof profile>>
}
type Session = {
  state: string
  verifier: string
  ticket?: string
  abort: AbortController
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
  exchanging: boolean
  browser: boolean
  pendingSync?: PendingSync
}

export class EchoFlowSiHubError extends Error {
  constructor(readonly code: 'not_configured' | 'invalid_redirect_uri' | 'invalid_callback' | 'cancelled' | 'invalid_grant' | 'invalid_catalog' | 'model_unavailable' | 'unavailable') {
    super('EchoFlow SiHub ' + code)
  }
}

class TemporaryResourceError extends EchoFlowSiHubError {
  constructor() { super('unavailable') }
}

function accountPath() {
  return path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'echoflowsihub-app-oauth.json')
}

async function readAccount(): Promise<Account | null> {
  try {
    return accountSchema.parse(JSON.parse(await fs.readFile(accountPath(), 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new EchoFlowSiHubError('unavailable')
  }
}

async function writeAccount(account: Account | null) {
  const file = accountPath()
  if (!account) return fs.rm(file, { force: true })
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp.' + randomUUID()
  try {
    await fs.writeFile(tmp, JSON.stringify(account) + '\n', { mode: 0o600, flag: 'wx' })
    await fs.rename(tmp, file)
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
}

async function broker(action: 'start' | 'token' | 'refresh' | 'revoke', body: Record<string, string>, signal?: AbortSignal) {
  const url = new URL(action, oauthBase)
  const settings = await loadNetworkSettings()
  const deadline = AbortSignal.timeout(action === 'start' ? 8000 : timeout)
  const response = await fetch(url, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    ...getNetworkProxyFetchOptions(settings, url),
  })
  const data: unknown = await response.json()
  if (!response.ok) {
    const result = z.object({ error: z.enum(['not_configured', 'invalid_grant', 'cancelled']) }).safeParse(data)
    throw new EchoFlowSiHubError(result.success ? result.data.error : 'unavailable')
  }
  return data
}

function tokens(response: unknown, previous?: string) {
  const data = tokenSchema.parse(response)
  const refreshToken = data.refresh_token ?? previous
  const granted = new Set((data.scope ?? ECHOFLOWSIHUB_OAUTH.scope).split(/\s+/))
  if (!refreshToken || !ECHOFLOWSIHUB_OAUTH.scope.split(' ').every(scope => granted.has(scope))) {
    throw new EchoFlowSiHubError('invalid_grant')
  }
  return { accessToken: data.access_token, refreshToken, expiresAt: Date.now() + data.expires_in * 1000 }
}

const revoked = new Set(['invalid_grant', 'invalid_token', 'binding_disabled', 'app_disabled', 'insufficient_scope'])

async function resource(endpoint: '/api/v1/app-oauth/me' | '/v1/models', accessToken: string, signal?: AbortSignal) {
  const response = await axios.get(issuer + endpoint, {
    headers: { Authorization: 'Bearer ' + accessToken },
    signal, timeout, maxRedirects: 0, validateStatus: () => true,
    ...getAxiosProxyOptions(getNetworkProxyUrl(await loadNetworkSettings())),
  }).catch(error => {
    if (signal?.aborted || axios.isCancel(error)) throw new EchoFlowSiHubError('cancelled')
    throw new TemporaryResourceError()
  })
  if (response.status === 401 || revoked.has(response.data?.reason ?? response.data?.error ?? response.data?.message)) {
    throw new EchoFlowSiHubError('invalid_grant')
  }
  if ([408, 425, 429].includes(response.status) || response.status >= 500) throw new TemporaryResourceError()
  if (response.status !== 200) throw new EchoFlowSiHubError('unavailable')
  return response.data
}

async function profile(accessToken: string, signal?: AbortSignal) {
  const body = await resource('/api/v1/app-oauth/me', accessToken, signal)
  if (body?.code !== undefined && body.code !== 0) throw new EchoFlowSiHubError('unavailable')
  const parsed = profileSchema.safeParse(body?.data ?? body)
  if (!parsed.success) throw new EchoFlowSiHubError('invalid_grant')
  return parsed.data
}

async function modelCatalog(accessToken: string, signal?: AbortSignal, allowEmpty = false) {
  const catalog = await resource('/v1/models', accessToken, signal)
  const parsed = z.array(EchoFlowSiHubModelSchema).safeParse(catalog?.data)
  if (!parsed.success || (!allowEmpty && !parsed.data.length)) throw new EchoFlowSiHubError('invalid_catalog')
  const models = new Map<string, EchoFlowSiHubSource['models'][number]>()
  for (const model of parsed.data) {
    const existing = models.get(model.id)
    if (existing && existing.protocol !== model.protocol) throw new EchoFlowSiHubError('invalid_catalog')
    models.set(model.id, model)
  }
  return [...models.values()]
}

async function revoke(refreshToken: string) {
  z.object({ revoked: z.literal(true) }).parse(await broker('revoke', { refreshToken }))
}

export class EchoFlowSiHubOAuthService {
  private session?: Session
  private writes = Promise.resolve()
  private refreshing?: { checkProfile: boolean; result: Promise<Account | null> }
  private generation = new AbortController()

  private invalidateAccountRequests() {
    this.generation.abort(new EchoFlowSiHubError('invalid_grant'))
    this.generation = new AbortController()
    this.refreshing = undefined
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.writes.then(work)
    this.writes = result.then(() => {}, () => {})
    return result
  }

  async start(browser = false) {
    const { redirectUri } = ECHOFLOWSIHUB_OAUTH
    const override = process.env.ECHOFLOWSIHUB_OAUTH_REDIRECT_URI
    if (override !== undefined && override !== redirectUri) throw new EchoFlowSiHubError('invalid_redirect_uri')
    const cleanup = this.cancel()
    const state = oauth.generateRandomState()
    const verifier = oauth.generateRandomCodeVerifier()
    const timer = setTimeout(() => this.cancel(state), sessionLifetime)
    timer.unref?.()
    const session: Session = {
      state, verifier, timer, abort: new AbortController(),
      expiresAt: Date.now() + sessionLifetime, exchanging: false, browser,
    }
    this.session = session
    try {
      await cleanup
      this.assertCurrent(session)
      const codeChallenge = await oauth.calculatePKCECodeChallenge(verifier)
      const start = await broker('start', { state, codeChallenge }, session.abort.signal)
      this.assertCurrent(session)
      session.ticket = z.object({ ticket: z.string().min(1).max(256) }).parse(start).ticket
      const url = new URL(ECHOFLOWSIHUB_OAUTH.authorization_endpoint)
      url.search = new URLSearchParams({
        ...client, response_type: 'code', redirect_uri: redirectUri, state,
        scope: ECHOFLOWSIHUB_OAUTH.scope, code_challenge_method: 'S256', code_challenge: codeChallenge,
      }).toString()
      return { authorizeUrl: url.href, redirectUri, state, expiresAt: session.expiresAt }
    } catch (error) {
      const cancelled = session.abort.signal.aborted
      await this.cancel(state)
      if (cancelled) throw new EchoFlowSiHubError('cancelled')
      if (error instanceof EchoFlowSiHubError) throw error
      throw new EchoFlowSiHubError('unavailable')
    }
  }

  async cancel(state?: string) {
    const session = this.session
    if (!session || (state !== undefined && state !== session.state)) return
    this.session = undefined
    clearTimeout(session.timer)
    session.abort.abort()
    if (session.pendingSync) {
      const { grant } = session.pendingSync
      session.pendingSync = undefined
      await this.revokeUnused(grant.refreshToken)
    }
  }

  private async revokeUnused(refreshToken: string) {
    const saved = await this.serialize(readAccount).catch(() => null)
    if (saved?.refreshToken !== refreshToken) await revoke(refreshToken).catch(() => {})
  }

  private assertCurrent(session: Session) {
    if (session !== this.session || Date.now() >= session.expiresAt) throw new EchoFlowSiHubError('cancelled')
  }

  async complete(callback: string, configure: (source: EchoFlowSiHubSource, main: string, signal: AbortSignal) => Promise<void>) {
    const session = this.session
    if (!session || session.exchanging || (!session.ticket && !session.pendingSync)) throw new EchoFlowSiHubError('invalid_callback')
    const url = new URL(callback)
    if (url.origin + url.pathname !== ECHOFLOWSIHUB_OAUTH.redirectUri ||
        url.username || url.password || url.hash ||
        url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== session.state) {
      throw new EchoFlowSiHubError('invalid_callback')
    }
    if (Date.now() >= session.expiresAt) {
      await this.cancel(session.state)
      throw new EchoFlowSiHubError('cancelled')
    }
    session.exchanging = true
    const signal = session.abort.signal
    // Only the in-flight operation or the idle session owns the grant. This
    // keeps cancellation and failure from revoking the same grant twice.
    const pending = session.pendingSync
    session.pendingSync = undefined
    let issued = pending?.grant
    try {
      if (!issued) {
        const proof = { state: session.state, verifier: session.verifier, ticket: session.ticket! }
        const params = oauth.validateAuthResponse(ECHOFLOWSIHUB_OAUTH, client, url, session.state)
        const code = params.get('code')
        if (params.getAll('code').length !== 1 || !code) throw new EchoFlowSiHubError('invalid_callback')
        const response = await broker('token', { code, ...proof }, signal)
        session.ticket = undefined
        session.verifier = ''
        issued = tokens(response)
      }
      const grant = issued
      this.assertCurrent(session)
      const me = pending?.me ?? await profile(grant.accessToken, signal)
      this.assertCurrent(session)
      let models: EchoFlowSiHubSource['models']
      try {
        models = await modelCatalog(grant.accessToken, signal)
      } catch (error) {
        if (!session.browser || !(error instanceof TemporaryResourceError)) throw error
        this.assertCurrent(session)
        // A retry never extends the original handoff or the access token.
        if (grant.expiresAt < session.expiresAt) {
          session.expiresAt = grant.expiresAt
          clearTimeout(session.timer)
          session.timer = setTimeout(() => this.cancel(session.state), session.expiresAt - Date.now())
          session.timer.unref?.()
          this.assertCurrent(session)
        }
        session.pendingSync = { grant, me }
        session.exchanging = false
        return 'syncFailed'
      }
      const main = models.find(model => model.id === me.default_model) ?? models[0]!
      const source: EchoFlowSiHubSource = {
        kind: 'echoflowsihub-app-oauth', subject: me.sub, bindingId: me.binding.id, models,
      }
      await this.serialize(async () => {
        const previous = await readAccount()
        this.assertCurrent(session)
        await writeAccount({
          ...(previous?.subject === me.sub ? previous : {}),
          schemaVersion: 1, issuer, clientId: client.client_id, subject: me.sub, bindingId: me.binding.id,
          name: me.name, ...grant, pendingValidation: false,
        })
        try {
          this.assertCurrent(session)
          await configure(source, main.id, signal)
        } catch (error) {
          await writeAccount(previous)
          throw error
        }
        this.invalidateAccountRequests()
      })
    } catch (error) {
      if (issued) await this.revokeUnused(issued.refreshToken)
      if (signal.aborted || (error instanceof oauth.AuthorizationResponseError && error.error === 'access_denied')) {
        throw new EchoFlowSiHubError('cancelled')
      }
      if (error instanceof EchoFlowSiHubError) throw error
      throw new EchoFlowSiHubError('unavailable')
    } finally {
      if (session.exchanging) await this.cancel(session.state)
    }
  }

  private async refreshOrValidate(checkProfile: boolean): Promise<Account | null> {
    let account = await readAccount()
    if (!account) return null
    try {
      if (account.expiresAt <= Date.now() + 30_000) {
        const refreshed = await broker('refresh', { refreshToken: account.refreshToken })
        // Refresh rotates both tokens. Persist that rotation before /me so a
        // transient outage retries validation without replaying the old grant.
        account = { ...account, ...tokens(refreshed, account.refreshToken), pendingValidation: true }
        await writeAccount(account)
      }
      if (checkProfile || account.pendingValidation) {
        const me = await profile(account.accessToken)
        if (account.subject !== me.sub || account.bindingId !== me.binding.id) throw new EchoFlowSiHubError('invalid_grant')
        if (account.pendingValidation) {
          account = { ...account, name: me.name, pendingValidation: false }
          await writeAccount(account)
        }
      }
      return account
    } catch (error) {
      if (error instanceof EchoFlowSiHubError && error.code === 'not_configured') throw error
      if (error instanceof EchoFlowSiHubError && error.code === 'invalid_grant') {
        await writeAccount(null)
        return null
      }
      throw new EchoFlowSiHubError('unavailable')
    }
  }

  private async current(checkProfile = false) {
    const generation = this.generation
    // A plain cache read cannot satisfy a request to check revocation at /me.
    if (!this.refreshing || (checkProfile && !this.refreshing.checkProfile)) {
      const result = this.serialize(() => this.refreshOrValidate(checkProfile)).finally(() => {
        if (this.refreshing?.result === result) this.refreshing = undefined
      })
      this.refreshing = { checkProfile, result }
    }
    const account = await this.refreshing.result
    return generation === this.generation ? account : null
  }

  async accessToken(source: EchoFlowSiHubSource) {
    const account = await this.current()
    if (!account || account.subject !== source.subject || account.bindingId !== source.bindingId) return null
    return account.accessToken
  }

  async syncModels(subject: string, bindingId: string, request: AbortSignal,
    save?: (source: EchoFlowSiHubSource, signal: AbortSignal) => Promise<void>) {
    const signal = AbortSignal.any([request, this.generation.signal])
    const account = await this.current(true)
    if (!account || account.subject !== subject || account.bindingId !== bindingId) throw new EchoFlowSiHubError('invalid_grant')
    const models = await modelCatalog(account.accessToken, signal, !!save)
    return this.serialize(async () => {
      const saved = await readAccount()
      signal.throwIfAborted()
      if (saved?.subject !== subject || saved.bindingId !== bindingId) {
        throw new EchoFlowSiHubError('invalid_grant')
      }
      await save?.({ kind: 'echoflowsihub-app-oauth', subject, bindingId, models }, signal)
      return models
    })
  }

  async status() {
    const account = await this.current(true)
    return account ? { loggedIn: true, subject: account.subject, bindingId: account.bindingId, name: account.name, expiresAt: account.expiresAt } : { loggedIn: false }
  }

  async logout() {
    const cleanup = this.cancel()
    this.invalidateAccountRequests()
    const account = await this.serialize(async () => {
      const saved = await readAccount()
      if (saved) await writeAccount(null)
      return saved
    })
    await cleanup
    if (!account) return { revoked: true }
    return revoke(account.refreshToken).then(() => ({ revoked: true }), () => ({ revoked: false }))
  }
}

export const echoFlowSiHubOAuthService = new EchoFlowSiHubOAuthService()
