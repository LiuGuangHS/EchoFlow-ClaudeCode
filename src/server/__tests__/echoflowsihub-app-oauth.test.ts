import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import axios from 'axios'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onRequest } from '../../../site/cloud-functions/oauth/[action].js'
import { handleProxyRequest } from '../proxy/handler.js'
import { handleApiRequest } from '../router.js'
import { echoFlowSiHubOAuthService } from '../services/echoFlowSiHubOAuthService.js'
import { ProviderService } from '../services/providerService.js'
import { activeProviderNeedsProxy, readSavedProviderRuntime } from '../services/providerRuntimeEnv.js'
import { resetPersistentStorageMigrationsForTests } from '../services/persistentStorageMigrations.js'

const issuer = 'https://expapi.echoflowai.cc'
const clientId = 'app_81d7e757b3248c5a7a2c'
const scope = 'profile models:read inference:invoke offline_access'
const profile = {
  issuer, client_id: clientId, sub: 'u_17', status: 'active', name: 'Fixture',
  gateway_origin: issuer, default_model: 'fixture-default', protocol: 'anthropic_messages',
  binding: { id: 'b_1', status: 'active', group_id: 1 },
}
const catalog = [
  { id: 'fixture-extra', protocol: 'openai_responses' },
  { id: 'fixture-default', protocol: 'anthropic_messages' },
]
const clientSecret = 'fixture_secret'
let siteEnv: Record<string, string>
const route = '/api/echoflowsihub-app-oauth'
const providers = new ProviderService()
const originalFetch = globalThis.fetch
const originalAdapter = axios.defaults.adapter
const envNames = ['HOME', 'CLAUDE_CONFIG_DIR', 'ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET', 'ECHOFLOWSIHUB_OAUTH_REDIRECT_URI',
  'CC_HAHA_LOCAL_ACCESS_TOKEN', 'ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN']
let previous: Record<string, string | undefined>
let root: string
let directory: string
let credentials: string
let me: Record<string, unknown>
let models: typeof catalog
let profileStatus: number
let profileError: string | undefined
let tokenError: string | undefined
let inferenceStatus: number
let waitForToken: (() => Promise<void>) | undefined
const grants: { form: URLSearchParams; authorization: string | null }[] = []
const inference: { url: string; authorization: string | null }[] = []
const revocations: string[] = []
const resources: { path: string; bearer: unknown }[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'echoflowsihub-'))
  previous = Object.fromEntries(envNames.map(key => [key, process.env[key]]))
  process.env.HOME = root
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
  directory = join(root, 'config', 'echoflow-code')
  credentials = join(directory, 'echoflowsihub-app-oauth.json')
  await mkdir(directory, { recursive: true })
  process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'fixture-local'
  process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = 'fixture-bridge'
  delete process.env.ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET
  siteEnv = { ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET: clientSecret }
  delete process.env.ECHOFLOWSIHUB_OAUTH_REDIRECT_URI
  me = { ...profile }
  models = catalog
  tokenError = undefined
  profileError = undefined
  profileStatus = inferenceStatus = 200
  waitForToken = undefined
  grants.length = inference.length = resources.length = revocations.length = 0
  axios.defaults.adapter = async config => {
    const url = new URL(config.url!)
    if (url.origin !== issuer || config.maxRedirects !== 0) throw new Error('Unexpected OAuth destination')
    resources.push({ path: url.pathname, bearer: config.headers.get('authorization') })
    const isProfile = url.pathname === '/api/v1/app-oauth/me'
    const profileResponse = profileError ? { code: profileStatus, reason: profileError } : { code: 0, data: me }
    const data = isProfile ? profileResponse : { object: 'list', data: models }
    return { config, status: isProfile ? profileStatus : 200, statusText: '', data, headers: {} }
  }
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    const authorization = new Headers(init?.headers).get('authorization')
    if (url.startsWith('https://code.echoflow.cn/oauth/')) {
      expect(authorization).toBeNull()
      expect(init?.redirect).toBe('error')
      expect(String(init?.body)).not.toContain(clientSecret)
      const request = new Request(input, init)
      return onRequest({ request, env: siteEnv, clientIp: root })
    }
    const form = new URLSearchParams(String(init?.body))
    if (url === issuer + '/api/v1/app-oauth/revoke') {
      expect(authorization).toBe('Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64'))
      revocations.push(form.get('token')!)
      return Response.json({})
    }
    if (url === issuer + '/api/v1/app-oauth/token') {
      grants.push({ form, authorization })
      await waitForToken?.()
      if (tokenError === 'invalid_client') {
        return Response.json({ error: tokenError }, { status: 401, headers: { 'WWW-Authenticate': 'Basic' } })
      }
      if (tokenError) return Response.json({ error: tokenError }, { status: 400 })
      return Response.json({
        token_type: 'Bearer', access_token: 'aat.fake-' + grants.length,
        refresh_token: 'art_fake-' + grants.length, expires_in: 900, scope,
      })
    }
    inference.push({ url, authorization })
    if (inferenceStatus !== 200) return Response.json({ error: { type: 'invalid_token' } }, { status: inferenceStatus })
    if (url === issuer + '/v1/messages') return Response.json({ type: 'message', content: [{ type: 'text', text: 'ok' }] })
    if (url === issuer + '/v1/responses') return Response.json({
      id: 'resp_1', status: 'completed', model: 'fixture-extra', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
    })
    throw new Error('Unexpected request')
  }) as typeof fetch
})

afterEach(async () => {
  echoFlowSiHubOAuthService.cancel()
  globalThis.fetch = originalFetch
  axios.defaults.adapter = originalAdapter
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetPersistentStorageMigrationsForTests()
  await rm(root, { recursive: true, force: true })
})

function api(path: string, method = 'POST', body?: unknown, remoteBrowser = false, bridge = true) {
  const url = new URL(path, 'http://127.0.0.1')
  return handleApiRequest(new Request(url, {
    method,
    headers: {
      Authorization: 'Bearer fixture-local', 'Content-Type': 'application/json',
      ...(bridge && { 'x-echoflow-site-session-bridge': 'fixture-bridge' }),
    },
    body: JSON.stringify(body),
  }), url, { remoteBrowser })
}

async function start() {
  const response = await api(route + '/start')
  expect(response.status).toBe(200)
  const result = await response.json() as { authorizeUrl: string; redirectUri: string; state: string }
  return { ...result, callback: result.redirectUri + '?code=fixture-code&state=' + result.state }
}

const complete = (callback: string) => api(route + '/callback', 'POST', { callback })
async function login() {
  const response = await complete((await start()).callback)
  expect(await response.json()).toEqual({ ok: true })
  return (await providers.listProviders()).providers.find(provider => provider.presetId === 'echoflowsihub')!
}
async function expire() {
  const account = JSON.parse(await readFile(credentials, 'utf8'))
  await writeFile(credentials, JSON.stringify({ ...account, expiresAt: 1, future: { keep: true } }))
}
function send(model: string, id?: string) {
  const url = new URL('http://127.0.0.1/proxy' + (id ? '/providers/' + id : '') + '/v1/messages')
  return handleProxyRequest(new Request(url, {
    method: 'POST', headers: { Authorization: 'Bearer proxy-managed' },
    body: JSON.stringify({ model, max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] }),
  }), url)
}

describe('echoflowsihub app OAuth', () => {
  test('keeps start and callback on the host bridge and fails before login when configuration is missing', async () => {
    expect((await api(route + '/start', 'POST', undefined, true)).status).toBe(403)
    expect((await api(route + '/start', 'POST', undefined, false, false)).status).toBe(403)
    siteEnv = {}
    process.env.ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET = 'ignored-local-fixture'
    const missing = await api(route + '/start')
    expect(missing.status).toBe(503)
    expect(await missing.json()).toEqual({ error: 'not_configured' })
    expect(grants).toHaveLength(0)
  })

  test('v2.32.1 sends the desktop HTTPS redirect to both authorization and token endpoints', async () => {
    const session = await start()
    expect(session.redirectUri).toBe('https://code.echoflow.cn/oauth/callback')
    const query = new URL(session.authorizeUrl).searchParams
    expect(query.get('redirect_uri')).toBe(session.redirectUri)
    expect(query.has('browser_origin')).toBe(false)
    const wrong = session.callback.replace(session.redirectUri, issuer + '/app-oauth/echoflowsihub/callback')
    expect((await complete(wrong)).status).toBe(400)
    expect((await complete(session.callback)).ok).toBe(true)
    expect(grants[0]!.form.get('redirect_uri')).toBe(session.redirectUri)
    expect(grants[0]!.form.has('browser_origin')).toBe(false)
  })

  test.each([
    'http://127.0.0.1:14551/oauth/callback', 'echoflowcode://oauth/callback',
    'https://*.example.test/oauth/callback', 'https://desktop.example.test/*',
    'https://desktop.example.test/oauth/callback?test=1', 'https://desktop.example.test/oauth/callback#fragment',
    'https://name@desktop.example.test/oauth/callback', 'https://desktop.example.test/oauth/call back',
    'https://desktop.example.test/echoflowsihub/callback',
  ])('rejects redirect URIs unsupported by v2.32.1 before starting login: %s', async redirect => {
    process.env.ECHOFLOWSIHUB_OAUTH_REDIRECT_URI = redirect
    const result = await api(route + '/start')
    expect(result.status).toBe(503)
    expect(await result.json()).toEqual({ error: 'invalid_redirect_uri' })
    expect(grants).toHaveLength(0)
  })

  test('reports an invalid Basic client without deleting existing grants on refresh', async () => {
    await login()
    await expire()
    const old = await readFile(credentials, 'utf8')
    tokenError = 'invalid_client'
    const fresh = await complete((await start()).callback)
    expect(await fresh.json()).toEqual({ error: 'not_configured' })
    expect(await (await api(route, 'GET')).json()).toEqual({ error: 'not_configured' })
    expect(await readFile(credentials, 'utf8')).toBe(old)
    tokenError = undefined
    expect(await (await api(route, 'GET')).json()).toMatchObject({ loggedIn: true })
  })

  test('checks the exact HTTPS callback, issuer, state and S256 verifier and exchanges a code just once', async () => {
    const session = await start()
    const url = new URL(session.authorizeUrl)
    expect(url.origin + url.pathname).toBe(issuer + '/app-oauth/authorize')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code', client_id: clientId, scope, state: session.state,
      redirect_uri: 'https://code.echoflow.cn/oauth/callback', code_challenge_method: 'S256',
    })
    expect(session.authorizeUrl).not.toContain(clientSecret)
    expect(url.searchParams.has('code_verifier')).toBe(false)
    for (const invalid of [session.callback.replace('https:', 'http:'), session.callback.replace('code.', 'evil.'),
      session.callback.replace('/callback', '/other'), session.callback.replace(session.state, 'wrong'), session.callback + '&state=duplicate']) {
      expect((await complete(invalid)).ok).toBe(false)
    }
    expect(grants).toHaveLength(0)
    const results = await Promise.all([complete(session.callback), complete(session.callback)])
    expect(results.map(r => r.status).sort()).toEqual([200, 400])
    expect((await complete(session.callback)).status).toBe(400)
    expect(grants).toHaveLength(1)
    const { form, authorization } = grants[0]!
    expect(authorization).toBe('Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64'))
    expect(form.get('grant_type')).toBe('authorization_code')
    expect(form.get('code')).toBe('fixture-code')
    expect(form.get('redirect_uri')).toBe(session.redirectUri)
    expect(form.has('client_id')).toBe(false)
    expect(form.has('client_secret')).toBe(false)
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'))
    expect(resources).toEqual([
      { path: '/api/v1/app-oauth/me', bearer: 'Bearer aat.fake-1' },
      { path: '/v1/models', bearer: 'Bearer aat.fake-1' },
    ])
  })

  test('rejects stale and denied attempts and cancels an exchange already in flight', async () => {
    const stale = await start()
    const denied = await start()
    expect((await complete(stale.callback)).ok).toBe(false)
    expect(await (await complete(denied.callback.replace('code=fixture-code', 'error=access_denied'))).json()).toEqual({ error: 'cancelled' })
    const pending = await start()
    const started = Promise.withResolvers<void>()
    const paused = Promise.withResolvers<void>()
    waitForToken = () => { started.resolve(); return paused.promise }
    const result = complete(pending.callback)
    await started.promise
    await api(route + '/cancel', 'POST', { state: pending.state })
    paused.resolve()
    expect((await result).ok).toBe(false)
    expect((await providers.listProviders()).providers).toEqual([])
    expect(await Bun.file(credentials).exists()).toBe(false)
  })

  test.each([
    { issuer: 'https://wrong.example' }, { client_id: 'other' }, { status: 'revoked' },
    { binding: null }, { binding: { id: 'b_1', status: 'disabled' } }, { gateway_origin: 'https://wrong.example' },
  ])('rejects an invalid profile %p before using its catalog', async fields => {
    me = { ...me, ...fields }
    expect((await complete((await start()).callback)).status).toBe(400)
    expect(resources.map(item => item.path)).toEqual(['/api/v1/app-oauth/me'])
    expect(await Bun.file(credentials).exists()).toBe(false)
  })

  test('keeps old dedicated keys and order, upserts the same OAuth provider, and rejects credential redirection', async () => {
    const legacy = {
      id: 'old', name: 'Old', presetId: 'echoflowai', baseUrl: issuer, apiKey: 'fixture-legacy',
      models: { main: 'old', sonnet: 'old', opus: 'old', haiku: 'old' }, future: true,
      credentialSource: { kind: 'echoflow-token', endpoint: 'dedicated', tokenId: 'k', tokenName: 'key' },
    }
    const file = join(directory, 'providers.json')
    await writeFile(file, JSON.stringify({ schemaVersion: 10, activeId: 'old', providers: [legacy], future: 1, providerOrder: ['old'] }))
    const saved = await login()
    expect((await login()).id).toBe(saved.id)
    expect(saved).toMatchObject({ name: 'EchoFlow SiHub', apiKey: '', baseUrl: issuer, apiFormat: 'anthropic',
      credentialSource: { kind: 'echoflowsihub-app-oauth', subject: profile.sub, bindingId: 'b_1', models: catalog } })
    const index = JSON.parse(await readFile(file, 'utf8'))
    expect(index).toMatchObject({ schemaVersion: 11, future: 1, activeId: 'old' })
    expect(index.providers).toHaveLength(2)
    expect(index.providers[0]).toMatchObject(legacy)
    expect(index.providerOrder.slice(0, 2)).toEqual(['old', saved.id])
    expect((await api('/api/providers/' + saved.id, 'PUT', { baseUrl: 'https://other.example' })).ok).toBe(false)
    expect((await api('/api/providers', 'POST', saved)).ok).toBe(false)
    if (process.platform !== 'win32') expect((await stat(credentials)).mode & 0o777).toBe(0o600)
    await providers.activateProvider(saved.id)
    expect(activeProviderNeedsProxy(process.env.CLAUDE_CONFIG_DIR!)).toBe(true)
    expect(readSavedProviderRuntime(process.env.CLAUDE_CONFIG_DIR!, saved.id)?.needsProxy).toBe(true)
    const runtime = await providers.getProviderRuntimeEnv(saved.id)
    expect(runtime.ANTHROPIC_API_KEY).toBe('proxy-managed')
    expect(runtime.ANTHROPIC_BASE_URL).toContain('/proxy/providers/' + saved.id)
    const publicData = [index, runtime, await providers.getManagedSettings(), await (await api(route, 'GET')).json(),
      await (await api('/api/providers', 'GET')).json()]
    for (const value of ['aat.fake-', 'art_fake-', clientSecret]) expect(JSON.stringify(publicData)).not.toContain(value)
    const list = await (await api('/api/models', 'GET')).json() as { models: { id: string }[] }
    expect(list.models.map(it => it.id)).toEqual(['fixture-default', 'fixture-extra'])
    expect((await send('absent', saved.id)).status).toBe(400)
    expect((await send('fixture-default')).ok).toBe(true)
    expect((await send('fixture-extra', saved.id)).ok).toBe(true)
    expect(inference).toEqual([
      { url: issuer + '/v1/messages', authorization: 'Bearer aat.fake-2' },
      { url: issuer + '/v1/responses', authorization: 'Bearer aat.fake-2' },
    ])
    expect((await providers.testProvider(saved.id)).connectivity.success).toBe(true)
  })

  test('shows the product name for a previously generated lowercase channel without changing its identity', async () => {
    const saved = await login()
    const file = join(directory, 'providers.json')
    const index = JSON.parse(await readFile(file, 'utf8'))
    index.providers[0].name = 'echoflowsihub'
    await writeFile(file, JSON.stringify(index))
    expect(await providers.getProvider(saved.id)).toMatchObject({
      id: saved.id, name: 'EchoFlow SiHub', presetId: 'echoflowsihub', credentialSource: saved.credentialSource,
    })
  })

  test('coalesces expired requests and persists rotation before retrying a temporarily unavailable /me', async () => {
    const saved = await login()
    await expire()
    profileStatus = 503
    await expect(providers.checkAuthStatus(saved.id)).rejects.toThrow('unavailable')
    expect(grants[1]?.form.get('refresh_token')).toBe('art_fake-1')
    expect(grants[1]?.authorization).toBe(grants[0]?.authorization)
    profileStatus = 200
    expect((await providers.checkAuthStatus(saved.id)).hasAuth).toBe(true)
    expect(grants).toHaveLength(2)
    await expire()
    const results = await Promise.all(Array.from({ length: 8 }, () => send('fixture-default', saved.id)))
    expect(results.every(result => result.ok)).toBe(true)
    expect(grants).toHaveLength(3)
    expect(grants[2]?.form.get('refresh_token')).toBe('art_fake-2')
    expect(inference.every(request => request.authorization === 'Bearer aat.fake-3')).toBe(true)
    expect(JSON.parse(await readFile(credentials, 'utf8'))).toMatchObject({
      refreshToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}\.art_fake-3$/), future: { keep: true },
    })
    expect(await (await api(route, 'DELETE')).json()).toEqual({ revoked: true })
    expect(revocations).toEqual(['art_fake-3'])
    expect((await send('fixture-default', saved.id)).status).toBe(401)
    expect((await providers.checkAuthStatus(saved.id)).hasAuth).toBe(false)
  })

  test('invalidates revoked grants and changed bindings and never retries a rejected inference', async () => {
    const saved = await login()
    await expire()
    tokenError = 'invalid_grant'
    expect((await send('fixture-default', saved.id)).status).toBe(401)
    expect(inference).toHaveLength(0)
    tokenError = undefined
    await login()
    me.binding = { id: 'b_2', status: 'active' }
    await expire()
    expect((await providers.checkAuthStatus(saved.id)).hasAuth).toBe(false)
    await login()
    inferenceStatus = profileStatus = 401
    expect((await send('fixture-default', saved.id)).status).toBe(401)
    expect(inference).toHaveLength(1)
    expect(await Bun.file(credentials).exists()).toBe(false)
  })

  test.each([['app_disabled', 403], ['binding_disabled', 409]] as const)(
    'a status check racing a cached token read still detects %s', async (reason, status) => {
      const { credentialSource } = await login()
      if (credentialSource?.kind !== 'echoflowsihub-app-oauth') throw new Error('Missing OAuth reference')
      profileError = reason
      profileStatus = status
      const reading = echoFlowSiHubOAuthService.accessToken(credentialSource)
      const checking = echoFlowSiHubOAuthService.status()
      await reading
      expect(await checking).toEqual({ loggedIn: false })
      expect(await Bun.file(credentials).exists()).toBe(false)
    },
  )

  test('logout during rotation revokes the new refresh token and prevents in-flight reads from authenticating', async () => {
    const { credentialSource } = await login()
    if (credentialSource?.kind !== 'echoflowsihub-app-oauth') throw new Error('Missing OAuth reference')
    await expire()
    const started = Promise.withResolvers<void>()
    const paused = Promise.withResolvers<void>()
    waitForToken = () => { started.resolve(); return paused.promise }
    const pending = echoFlowSiHubOAuthService.accessToken(credentialSource)
    await started.promise
    const logout = echoFlowSiHubOAuthService.logout()
    const next = echoFlowSiHubOAuthService.accessToken(credentialSource)
    paused.resolve()
    expect(await logout).toEqual({ revoked: true })
    expect(await Promise.all([pending, next])).toEqual([null, null])
    expect(revocations).toEqual(['art_fake-2'])
    expect(await Bun.file(credentials).exists()).toBe(false)
  })

  test('rolls back reauthorization and revokes the new grant if the provider index is newer than this app', async () => {
    await login()
    const old = await readFile(credentials, 'utf8')
    const file = join(directory, 'providers.json')
    const future = JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), schemaVersion: 42 })
    await writeFile(file, future)
    expect((await complete((await start()).callback)).ok).toBe(false)
    expect(await readFile(file, 'utf8')).toBe(future)
    expect(await readFile(credentials, 'utf8')).toBe(old)
    expect(revocations).toEqual(['art_fake-2'])
  })

  test('a failed catalog or unsupported future store preserves the previous sign-in', async () => {
    await login()
    const old = await readFile(credentials, 'utf8')
    models = [{ id: 'unknown', protocol: 'unknown' }]
    expect((await complete((await start()).callback)).ok).toBe(false)
    expect(await readFile(credentials, 'utf8')).toBe(old)
    const future = JSON.stringify({ ...JSON.parse(old), schemaVersion: 42 })
    await writeFile(credentials, future)
    models = catalog
    expect((await complete((await start()).callback)).ok).toBe(false)
    expect(await readFile(credentials, 'utf8')).toBe(future)
  })
})
