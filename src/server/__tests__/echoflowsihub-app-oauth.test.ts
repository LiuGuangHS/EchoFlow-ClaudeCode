import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import axios from 'axios'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onRequest } from '../../../site/cloud-functions/oauth/[action].js'
import { middleware as echoflowsihubCallbackMiddleware } from '../../../site/middleware.js'
import { handleProxyRequest } from '../proxy/handler.js'
import { handleApiRequest } from '../router.js'
import { echoFlowSiHubOAuthService } from '../services/echoFlowSiHubOAuthService.js'
import { ProviderService } from '../services/providerService.js'
import { activeProviderNeedsProxy, readSavedProviderRuntime } from '../services/providerRuntimeEnv.js'
import { CURRENT_PROVIDER_INDEX_SCHEMA_VERSION, resetPersistentStorageMigrationsForTests } from '../services/persistentStorageMigrations.js'
import { legacyEnvName } from '../../shared/brandCompatibility.js'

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
  legacyEnvName('LOCAL_ACCESS_TOKEN'), 'ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN']
let previous: Record<string, string | undefined>
let root: string
let directory: string
let credentials: string
let me: Record<string, unknown>
let models: typeof catalog
let profileStatus: number
let catalogStatus: number
let waitForCatalog: (() => Promise<void>) | undefined
let profileError: string | undefined
let tokenError: string | undefined
let issuedRefreshToken: string | undefined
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
  process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = 'fixture-local'
  process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = 'fixture-bridge'
  delete process.env.ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET
  siteEnv = { ECHOFLOWSIHUB_OAUTH_CLIENT_SECRET: clientSecret }
  delete process.env.ECHOFLOWSIHUB_OAUTH_REDIRECT_URI
  me = { ...profile }
  models = catalog
  tokenError = undefined
  issuedRefreshToken = undefined
  profileError = undefined
  profileStatus = inferenceStatus = catalogStatus = 200
  waitForCatalog = undefined
  waitForToken = undefined
  grants.length = inference.length = resources.length = revocations.length = 0
  axios.defaults.adapter = async config => {
    const url = new URL(config.url!)
    if (url.origin !== issuer || config.maxRedirects !== 0) throw new Error('Unexpected OAuth destination')
    resources.push({ path: url.pathname, bearer: config.headers.get('authorization') })
    const isProfile = url.pathname === '/api/v1/app-oauth/me'
    if (!isProfile) await waitForCatalog?.()
    const profileResponse = profileError ? { code: profileStatus, reason: profileError } : { code: 0, data: me }
    const data = isProfile ? profileResponse : { object: 'list', data: models }
    return { config, status: isProfile ? profileStatus : catalogStatus, statusText: '', data, headers: {} }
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
        refresh_token: issuedRefreshToken ?? 'art_fake-' + grants.length, expires_in: 900, scope,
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
  await echoFlowSiHubOAuthService.cancel()
  globalThis.fetch = originalFetch
  axios.defaults.adapter = originalAdapter
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetPersistentStorageMigrationsForTests()
  await rm(root, { recursive: true, force: true })
})

function api(path: string, method = 'POST', body?: unknown, remoteBrowser = false, bridge = true, localTrustedRequest = false) {
  const url = new URL(path, 'http://127.0.0.1')
  return handleApiRequest(new Request(url, {
    method,
    headers: {
      Authorization: 'Bearer fixture-local', 'Content-Type': 'application/json',
      ...(bridge && { 'x-echoflow-site-session-bridge': 'fixture-bridge' }),
    },
    body: JSON.stringify(body),
  }), url, { remoteBrowser, localTrustedRequest })
}

test('allows the local browser OAuth flow without exposing it to remote browsers', async () => {
  const local = await api(route, 'GET', undefined, false, false, true)
  expect(local.status).toBe(200)
  expect(await local.json()).toEqual({ loggedIn: false })

  const remote = await api(route, 'GET', undefined, true, false, true)
  expect(remote.status).toBe(403)
})

async function start() {
  const response = await api(route + '/start')
  expect(response.status).toBe(200)
  const result = await response.json() as { authorizeUrl: string; redirectUri: string; state: string }
  return { ...result, callback: result.redirectUri + '?code=fixture-code&state=' + result.state }
}

async function browserLogin() {
  const { state, redirectUri } = await (await api(route + '/browser-start')).json() as { state: string; redirectUri: string }
  let callback = redirectUri + '?code=fixture-code&state=' + state
  const claim = (value = callback) => api(route + '/callback', 'POST', { callback: value })
  const receive = async (params = 'code=fixture-code&state=' + state) => {
    const response = await echoflowsihubCallbackMiddleware({
      request: new Request(redirectUri + '?' + params),
      next: () => new Response(null, { status: 204 }),
    })
    expect(response.status).toBe(200)
    const html = await response.text()
    const marker = 'href="echoflowcode://oauth/callback'
    const markerIndex = html.indexOf(marker)
    const hrefStart = markerIndex + 'href="'.length
    const hrefEnd = html.indexOf('"', hrefStart)
    const href = markerIndex >= 0 && hrefEnd >= 0 ? html.slice(hrefStart, hrefEnd) : undefined
    expect(href).toBeTruthy()
    const deepLink = new URL(href!.replaceAll('&amp;', '&'))
    expect(deepLink.protocol).toBe('echoflowcode:')
    expect(deepLink.host).toBe('oauth')
    expect(deepLink.pathname).toBe('/callback')
    callback = redirectUri + deepLink.search
    return callback
  }
  return { state, claim, receive }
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
  test('edits only a verified binding, preserves the model on reauthorization and rejects protocol conflicts', async () => {
    const previous = await login()
    const selected = { subject: profile.sub, bindingId: profile.binding.id, model: 'fixture-extra' }
    const save = (body: unknown) => api(route + '/models', 'POST', body, false, false)
    expect((await save({ ...selected, bindingId: 'other' })).ok).toBe(false)
    expect((await save({ ...selected, model: 'Fixture-extra' })).ok).toBe(false)
    expect((await save(selected)).ok).toBe(true)
    expect(await providers.getProvider(previous.id)).toMatchObject({ apiFormat: 'openai_responses', models: { main: 'fixture-extra' } })
    expect(await login()).toMatchObject({ id: previous.id, models: { main: 'fixture-extra' } })
    models = [...catalog, { id: 'fixture-extra', protocol: 'anthropic_messages' }]
    expect((await save(selected)).ok).toBe(false)
    expect((await providers.listProviders()).providers).toHaveLength(1)
  })

  test('browser callback returns the authorization code to the initiating desktop for one exchange', async () => {
    const { state, claim, receive } = await browserLogin()
    const callback = await receive()
    const invalid = new URL(callback)
    invalid.searchParams.set('state', 'x'.repeat(43))
    expect((await claim(invalid.href)).status).toBe(400)
    const results = await Promise.all([claim(callback), claim(callback)])
    expect(results.map(r => r.status).sort()).toEqual([200, 400])
    expect(grants).toHaveLength(1)
    expect((await providers.listProviders()).providers[0]?.credentialSource?.kind).toBe('echoflowsihub-app-oauth')
  })

  test('retries only the catalog after a browser exchange and commits the grant once', async () => {
    const { claim, receive } = await browserLogin()
    const callback = await receive()
    catalogStatus = 503
    const failed = await claim(callback)
    expect(failed.status).toBe(200)
    expect(await failed.json()).toEqual({ pending: true, syncFailed: true })
    expect(await Bun.file(credentials).exists()).toBe(false)
    expect((await providers.listProviders()).providers).toEqual([])
    expect(await (await api(route, 'GET')).json()).toEqual({ loggedIn: false })
    const invalid = new URL(callback)
    invalid.searchParams.set('state', 'x'.repeat(43))
    expect((await claim(invalid.href)).status).toBe(400)
    waitForCatalog = async () => { throw new Error('connection reset') }
    expect(await (await claim(callback)).json()).toEqual({ pending: true, syncFailed: true })
    waitForCatalog = undefined
    catalogStatus = 200
    const results = await Promise.all([claim(callback), claim(callback)])
    expect(results.map(r => r.status).sort()).toEqual([200, 400])
    expect(await results.find(r => r.ok)!.json()).toEqual({ ok: true })
    expect((await claim(callback)).status).toBe(400)
    expect(resources.map(item => item.path)).toEqual(['/api/v1/app-oauth/me', '/v1/models', '/v1/models', '/v1/models'])
    expect(grants).toHaveLength(1)
    expect(revocations).toEqual([])
    expect((await providers.listProviders()).providers).toHaveLength(1)
    expect(JSON.parse(await readFile(credentials, 'utf8')).accessToken).toBe('aat.fake-1')
  })

  test.each(['cancel', 'expire', 'replace', 'invalid'] as const)('cleans up a pending browser grant on %s and preserves the signed-in account', async action => {
    await login()
    const previous = await readFile(credentials, 'utf8')
    const index = await readFile(join(directory, 'providers.json'), 'utf8')
    const { state, claim, receive } = await browserLogin()
    const callback = await receive()
    catalogStatus = 503
    expect(await (await claim(callback)).json()).toEqual({ pending: true, syncFailed: true })
    expect(revocations).toEqual([])
    expect(await readFile(credentials, 'utf8')).toBe(previous)
    if (action === 'cancel') {
      await api(route + '/cancel', 'POST', { state })
    } else if (action === 'expire') {
      const later = Date.now() + 301_000
      const now = spyOn(Date, 'now').mockReturnValue(later)
      try {
        expect((await claim(callback)).status).toBe(400)
      } finally {
        now.mockRestore()
      }
    } else if (action === 'replace') {
      await start()
    } else {
      catalogStatus = 200
      models = []
      expect(await (await claim(callback)).json()).toEqual({ error: 'invalid_catalog' })
    }
    expect((await claim(callback)).status).toBe(400)
    expect(revocations).toEqual(['art_fake-2'])
    expect(grants).toHaveLength(2)
    expect(await readFile(credentials, 'utf8')).toBe(previous)
    expect(await readFile(join(directory, 'providers.json'), 'utf8')).toBe(index)
  })

  test('cancelling a catalog retry rejects a late success and revokes once', async () => {
    const { state, claim, receive } = await browserLogin()
    const callback = await receive()
    catalogStatus = 503
    expect(await (await claim(callback)).json()).toEqual({ pending: true, syncFailed: true })
    catalogStatus = 200
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    waitForCatalog = () => { started.resolve(); return gate.promise }
    const retry = claim(callback)
    await started.promise
    try {
      await api(route + '/cancel', 'POST', { state })
    } finally {
      gate.resolve()
    }
    expect(await (await retry).json()).toEqual({ error: 'cancelled' })
    expect(revocations).toEqual(['art_fake-1'])
    expect(await Bun.file(credentials).exists()).toBe(false)
    expect((await providers.listProviders()).providers).toEqual([])
  })

  test('cancelling a pending grant never revokes the refresh token of the active account', async () => {
    await login()
    issuedRefreshToken = 'art_fake-1'
    const { state, claim, receive } = await browserLogin()
    const callback = await receive()
    catalogStatus = 503
    expect(await (await claim(callback)).json()).toEqual({ pending: true, syncFailed: true })
    await api(route + '/cancel', 'POST', { state })
    expect(revocations).toEqual([])
    expect(await (await api(route, 'GET')).json()).toMatchObject({ loggedIn: true })
    expect(JSON.parse(await readFile(credentials, 'utf8')).accessToken).toBe('aat.fake-1')
  })

  test('logout cancels the pending browser grant and revokes both distinct refresh tokens', async () => {
    await login()
    const { claim, receive } = await browserLogin()
    const callback = await receive()
    catalogStatus = 503
    expect(await (await claim(callback)).json()).toEqual({ pending: true, syncFailed: true })
    expect(await (await api(route, 'DELETE')).json()).toEqual({ revoked: true })
    expect(revocations.sort()).toEqual(['art_fake-1', 'art_fake-2'])
    expect((await claim(callback)).status).toBe(400)
    expect(await Bun.file(credentials).exists()).toBe(false)
  })

  test.each(['profile', 'denied', 'legacy'] as const)('does not retry a %s failure via browser claim', async kind => {
    if (kind === 'profile') profileStatus = 503
    else catalogStatus = kind === 'denied' ? 403 : 503
    if (kind === 'legacy') {
      const session = await start()
      expect((await complete(session.callback)).status).toBe(503)
      expect((await complete(session.callback)).status).toBe(400)
    } else {
      const { claim, receive } = await browserLogin()
      const callback = await receive()
      expect((await claim(callback)).ok).toBe(false)
      expect((await claim(callback)).status).toBe(400)
    }
    expect(grants).toHaveLength(1)
    expect(revocations).toEqual(['art_fake-1'])
    expect(await Bun.file(credentials).exists()).toBe(false)
  })

  test('sync refreshes the verified catalog and protocol without changing the selected model or default channel', async () => {
    const saved = await login()
    const binding = { subject: profile.sub, bindingId: profile.binding.id }
    const post = (body: unknown) => api(route + '/models', 'POST', body, false, false)
    const sync = { ...binding, sync: true }
    expect((await post({ ...sync, model: 'fixture-extra' })).status).toBe(400)
    expect((await post({ ...sync, bindingId: 'other' })).status).toBe(400)
    expect((await post({ ...binding, model: 'fixture-extra' })).status).toBe(200)
    models = [{ id: 'fixture-extra', protocol: 'anthropic_messages' }, { id: 'new', protocol: 'openai_responses' }]
    const result = await post(sync)
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ models })
    expect(await providers.getProvider(saved.id)).toMatchObject({
      apiFormat: 'anthropic', models: { main: 'fixture-extra' }, credentialSource: { models },
    })
    expect((await providers.listProviders()).activeId).toBeNull()
    const file = join(directory, 'providers.json')
    const before = await readFile(file, 'utf8')
    for (const unavailable of [[{ id: 'Fixture-extra', protocol: 'openai_responses' }], []]) {
      models = unavailable
      const missing = await post(sync)
      expect(missing.status).toBe(409)
      expect(await missing.json()).toEqual({ error: 'model_unavailable' })
      expect(await readFile(file, 'utf8')).toBe(before)
    }
    models = catalog
    await providers.deleteProvider(saved.id)
    expect((await post(sync)).status).toBe(409)
    expect((await providers.listProviders()).providers).toEqual([])
  })

  test('logout prevents an already validated sync from committing a late catalog', async () => {
    const saved = await login()
    models = [...catalog, { id: 'later', protocol: 'openai_responses' }]
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const original = providers.listProviders.bind(providers)
    const listing = spyOn(ProviderService.prototype, 'listProviders').mockImplementation(async () => {
      started.resolve()
      await release.promise
      return original()
    })
    const sync = api(route + '/models', 'POST', { subject: profile.sub, bindingId: profile.binding.id, sync: true })
    try {
      await started.promise
      const logout = echoFlowSiHubOAuthService.logout()
      release.resolve()
      await logout
      expect((await sync).ok).toBe(false)
      expect(await providers.getProvider(saved.id)).toEqual(saved)
    } finally {
      release.resolve()
      listing.mockRestore()
    }
  })

  test('keeps start and callback on the host bridge and fails before login when configuration is missing', async () => {
    expect((await api(route + '/start', 'POST', undefined, true)).status).toBe(403)
    expect((await api(route + '/start', 'POST', undefined, false, false)).status).toBe(403)
    const browserStart = await api(route + '/browser-start', 'POST', undefined, false, false, true)
    expect(browserStart.status).toBe(200)
    const browserSession = await browserStart.json() as { state: string }
    expect((await api(route + '/cancel', 'POST', { state: browserSession.state }, false, false, true)).status).toBe(200)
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
    expect(index).toMatchObject({ schemaVersion: CURRENT_PROVIDER_INDEX_SCHEMA_VERSION, future: 1, activeId: 'old' })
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
