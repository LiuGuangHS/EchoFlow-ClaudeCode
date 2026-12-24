import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleProxyRequest } from '../proxy/handler.js'
import { handleEchoFlowApi } from '../api/echoflow.js'
import { echoFlowAccountService } from '../services/echoflowApiService.js'

let configDir: string
let oldConfigDir: string | undefined
let oldHome: string | undefined
let oldBridgeToken: string | undefined
let oldBridgeUrl: string | undefined
let oldNetworkBridgeToken: string | undefined
let oldFetch: typeof fetch
let inferenceCalls: { url: string; headers: Headers; body: Record<string, unknown> }[]

beforeEach(async () => {
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'echoflow-main-free-proxy-'))
  oldConfigDir = process.env.CLAUDE_CONFIG_DIR
  oldHome = process.env.HOME
  oldBridgeToken = process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
  oldBridgeUrl = process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL
  oldNetworkBridgeToken = process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN
  process.env.CLAUDE_CONFIG_DIR = configDir
  process.env.HOME = path.join(configDir, 'home')
  process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = 'bridge-test'
  delete process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL
  delete process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN
  oldFetch = globalThis.fetch
  inferenceCalls = []
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    if (url.endsWith('/api/user/self')) {
      return Response.json({ success: true, data: { id: 851842, username: 'tester', quota: 1000000 } })
    }
    if (url.endsWith('/api/token/') && init?.method === 'POST') {
      return Response.json({ success: true, data: 'sk-main-call' })
    }
    if (url.includes('/api/token/?p=')) {
      return Response.json({ success: true, data: { items: [{ id: 9, name: 'echoflow-code', status: 'enabled' }] } })
    }
    if (url.endsWith('/api/desktop/attest')) {
      const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60 })).toString('base64url')
      return Response.json({ success: true, data: { key: `dsk-${payload}.signature` } })
    }
    if (url.endsWith('/api/desktop-config/model-delivery')) {
      return Response.json({ success: true, data: { free_models: ['main-free-model'] } })
    }
    if (url.endsWith('/desktop/v1/chat/completions')) {
      inferenceCalls.push({ url, headers, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      return Response.json({
        id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'main-free-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    }
    throw new Error(`Unexpected upstream request ${url}`)
  }) as typeof fetch
})

afterEach(async () => {
  globalThis.fetch = oldFetch
  echoFlowAccountService.clearCredential('main')
  if (oldConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = oldConfigDir
  if (oldHome === undefined) delete process.env.HOME
  else process.env.HOME = oldHome
  if (oldBridgeToken === undefined) delete process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN
  else process.env.ECHOFLOW_SITE_SESSION_BRIDGE_TOKEN = oldBridgeToken
  if (oldBridgeUrl === undefined) delete process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL
  else process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_URL = oldBridgeUrl
  if (oldNetworkBridgeToken === undefined) delete process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN
  else process.env.ECHOFLOW_SITE_NETWORK_BRIDGE_TOKEN = oldNetworkBridgeToken
  await fs.rm(configDir, { recursive: true, force: true })
})

function accountRoute(pathname: string, method: string, body?: unknown) {
  const url = new URL(`http://127.0.0.1${pathname}`)
  return handleEchoFlowApi(new Request(url, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-echoflow-site-session-bridge': 'bridge-test',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), url, pathname.split('/').filter(Boolean))
}

async function configuredProvider() {
  const signedIn = await accountRoute('/api/echoflow/account/credential', 'POST', {
    endpoint: 'main', kind: 'session', cookie: 'session=live', userId: '851842',
  })
  expect(signedIn.status).toBe(200)
  const created = await accountRoute('/api/echoflow/free-provider', 'POST', {})
  expect(created.status, await created.clone().text()).toBe(201)
  return (await created.json() as { provider: { id: string } }).provider.id
}

function inferenceRequest(providerId: string, model: string) {
  const url = new URL(`http://127.0.0.1/proxy/providers/${providerId}/v1/messages`)
  return handleProxyRequest(new Request(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer proxy-managed', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] }),
  }), url)
}

describe('main free-tier provider proxy', () => {
  test('sends the real model id and both station credentials to desktop chat completions', async () => {
    const providerId = await configuredProvider()
    const response = await inferenceRequest(providerId, 'main-free-model')
    expect(response.status).toBe(200)
    expect(inferenceCalls).toHaveLength(1)
    expect(inferenceCalls[0]?.url).toBe('https://api.echoflowai.cc/desktop/v1/chat/completions')
    expect(inferenceCalls[0]?.headers.get('authorization')).toBe('Bearer sk-main-call')
    expect(inferenceCalls[0]?.headers.get('x-openlux-desktop')).toMatch(/^dsk-/)
    expect(inferenceCalls[0]?.body.model).toBe('main-free-model')
  })

  test('rejects a non-free model without sending an inference request', async () => {
    const providerId = await configuredProvider()
    const response = await inferenceRequest(providerId, 'paid-model')
    expect(response.status).toBe(400)
    expect(inferenceCalls).toHaveLength(0)
  })
})
