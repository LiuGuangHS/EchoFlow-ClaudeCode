import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleEchoFlowApi } from './echoflow.js'
import { echoFlowAccountService } from '../services/echoflowApiService.js'

let temporaryConfigDir: string
let previousConfigDir: string | undefined
let previousBridgeToken: string | undefined
let originalFetch: typeof fetch

beforeEach(async () => {
  temporaryConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'echoflow-api-route-test-'))
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  previousBridgeToken = process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
  process.env.CLAUDE_CONFIG_DIR = temporaryConfigDir
  process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = 'bridge-token'
  originalFetch = globalThis.fetch
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  echoFlowAccountService.clearCredential('main')
  echoFlowAccountService.clearCredential('dedicated')
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  if (previousBridgeToken === undefined) delete process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
  else process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = previousBridgeToken
  await fs.rm(temporaryConfigDir, { recursive: true, force: true })
})

function stubSite(options: { selfStatus?: number } = {}) {
  const calls: { url: string; headers: Headers }[] = []
  let tokens: unknown[] = []
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, headers: new Headers(init?.headers) })
    if (url.endsWith('/api/user/self')) {
      if (options.selfStatus && options.selfStatus !== 200) {
        return Response.json(
          { success: false, message: '无权进行此操作，未登录且未提供 access token' },
          { status: options.selfStatus },
        )
      }
      return Response.json({ success: true, data: { id: 851842, username: 'zhijun2003', quota: 1_000_000 } })
    }
    if (url.endsWith('/api/desktop/attest') && init?.method === 'POST') {
      const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60 })).toString('base64url')
      return Response.json({ success: true, data: { key: `dsk-${payload}.signature` } })
    }
    if (url.endsWith('/api/desktop-config/model-delivery')) {
      return Response.json({ success: true, data: { free_models: ['main-free-model', 'second-free-model'] } })
    }
    if (url.endsWith('/desktop/v1/free-tier/status')) {
      return Response.json({ success: true, data: { enabled: true, free_models: ['main-free-model'], per_user_rpm: 4, per_user_daily_requests: 100, used_today: 5, remaining_today: 95, daily_reset_at: 1_800_000_000 } })
    }
    if (url.endsWith('/api/token/') && init?.method === 'POST') {
      tokens = [{ id: 9, name: 'echoflow-code', key: 'sk-created', status: 'enabled' }]
      return Response.json({ success: true, message: '', data: 'sk-created' })
    }
    if (url.endsWith('/api/token/9/reset_key') && init?.method === 'POST') {
      tokens = [{ id: 9, name: 'echoflow-code', key: 'sk-rotated', status: 'enabled' }]
      return Response.json({ success: true, data: 'rotated' })
    }
    return Response.json({ success: true, data: { items: tokens } })
  }) as typeof fetch
  return calls
}

function route(pathname: string, init: RequestInit = {}): Promise<Response> {
  const segments = pathname.split('/').filter(Boolean)
  return handleEchoFlowApi(new Request(`http://localhost${pathname}`, init), new URL(`http://localhost${pathname}`), segments)
}

function signIn(extra: Record<string, unknown> = {}): Promise<Response> {
  return route('/api/echoflow/account/credential', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-echoflow-site-session-bridge': 'bridge-token' },
    body: JSON.stringify({ endpoint: 'main', kind: 'session', cookie: 'session=live', userId: '851842', ...extra }),
  })
}

describe('EchoFlow account routes', () => {
  test('exposes the free-tier allowance and creates a provider without persisting a call key in providers.json', async () => {
    stubSite()
    expect((await signIn()).status).toBe(200)
    await route('/api/echoflow/create-token', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'main' }),
    })

    const statusResponse = await route('/api/echoflow/free-tier')
    expect(statusResponse.status).toBe(200)
    expect(await statusResponse.json()).toMatchObject({ status: { enabled: true, freeModels: ['main-free-model', 'second-free-model'], remainingToday: 95 } })

    const providerResponse = await route('/api/echoflow/free-provider', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'second-free-model' }),
    })
    expect(providerResponse.status).toBe(201)
    const payload = await providerResponse.json() as { provider: { credentialSource: { kind: string; freeModels: string[] }; models: { main: string }; apiKey: string } }
    expect(payload.provider).toMatchObject({
      credentialSource: { kind: 'echoflow-main-free', freeModels: ['main-free-model', 'second-free-model'] },
      models: { main: 'second-free-model' },
      apiKey: '',
    })
    const providerFile = path.join(temporaryConfigDir, 'echoflow-code', 'providers.json')
    expect(await fs.readFile(providerFile, 'utf8')).not.toContain('sk-created')
  })

  test('resets a main call-token key and returns only its masked value', async () => {
    stubSite()
    await signIn()
    await route('/api/echoflow/create-token', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'main' }),
    })
    const providerResponse = await route('/api/echoflow/provider', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'main', userId: '851842', tokenId: '9', name: 'linked provider',
        baseUrl: 'https://api.echoflowai.cc', apiFormat: 'openai_chat',
        models: { main: 'main-model', haiku: 'main-model', sonnet: 'main-model', opus: 'main-model' },
      }),
    })
    expect(providerResponse.status).toBe(201)
    const response = await route('/api/echoflow/reset-token-key', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'main', tokenId: '9' }),
    })
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toContain('keyPreview')
    expect(body).not.toContain('rotated')
    const providerFile = path.join(temporaryConfigDir, 'echoflow-code', 'providers.json')
    expect(await fs.readFile(providerFile, 'utf8')).toContain('sk-rotated')
  })

  test('creates a call token through the signed-in session and returns the refreshed account', async () => {
    stubSite()
    expect((await signIn()).status).toBe(200)

    const response = await route('/api/echoflow/create-token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: 'main' }),
    })

    expect(response.status).toBe(200)
    const body = await response.json() as { account: { tokens: { name: string; keyPreview: string }[] } }
    expect(body.account.tokens.map((token) => token.name)).toEqual(['echoflow-code'])
    // The renderer must never receive the raw key.
    expect(JSON.stringify(body)).not.toContain('sk-created')
  })

  test('rejects invalid management credential headers before contacting the gateway', async () => {
    const calls = stubSite()
    for (const body of [{ userId: 'x'.repeat(129), managementToken: 'fixture' }, { userId: '7', managementToken: 'bad\nvalue' }]) {
      const response = await route('/api/echoflow/account', { method: 'POST', body: JSON.stringify(body) })
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
    expect(calls).toHaveLength(0)
  })

  test.each(['<html>PRIVATE BODY</html>', '{"opaque":"PRIVATE BODY"}', '{"message":"rejected session=live"}'])('omits unsafe upstream detail %#', async (body) => {
    globalThis.fetch = mock(async () => new Response(body, { status: 401 })) as typeof fetch
    const response = await signIn()
    expect(await response.json()).toEqual({ error: 'token_invalid' })
  })

  test('omits a bearer echoed in an HTTP 200 refusal', async () => {
    globalThis.fetch = mock(async () => Response.json({ success: false, message: 'expired token fixture-bearer' })) as typeof fetch
    const response = await signIn({ kind: 'bearer', endpoint: 'dedicated', accessToken: 'fixture-bearer' })
    expect(await response.json()).toEqual({ error: 'token_invalid' })
  })

  test.each([{ cookie: 'session=\u0001' }, { userAgent: '\r\nMozilla' }, { userId: '7\n' }])('rejects invalid session header bytes before fetch %#', async (input) => {
    const calls = stubSite()
    expect((await signIn(input)).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  test('replays the sign-in window fingerprint on every gateway call', async () => {
    const calls = stubSite()
    const userAgent = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/134.0.0.0 Safari/537.36 EchoFlow Code/0.7.2'

    expect((await signIn({ userAgent, acceptLanguage: 'zh-CN' })).status).toBe(200)

    const self = calls.find((call) => call.url.endsWith('/api/user/self'))
    expect(self?.headers.get('user-agent')).toBe(userAgent)
    expect(self?.headers.get('accept-language')).toBe('zh-CN')
  })

  test('refuses a fingerprint header that could split the request apart', async () => {
    stubSite()

    const response = await signIn({ userAgent: 'Mozilla/5.0\r\nX-Injected: 1' })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_request' })
  })

  test('passes the gateway message back when it refuses the sign-in', async () => {
    stubSite({ selfStatus: 401 })

    const response = await signIn()

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'token_invalid',
      detail: '无权进行此操作，未登录且未提供 access token',
    })
  })

  test('rejects a token request for an unknown endpoint before it reaches the gateway', async () => {
    stubSite()

    const response = await route('/api/echoflow/create-token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: 'elsewhere' }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_request' })
  })
})
