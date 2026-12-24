import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleProxyRequest } from '../proxy/handler.js'
import { handleEchoFlowApi } from '../api/echoflow.js'
import { echoFlowAccountService } from '../services/echoflowApiService.js'
import { mainFreeAttestHeaders } from '../services/echoFlowMainFreeService.js'
import { setEchoFlowMainFreeRetryWaitForTests } from '../proxy/echoFlowMainFreeRetry.js'

let configDir: string
let oldConfigDir: string | undefined
let oldHome: string | undefined
let oldBridgeToken: string | undefined
let oldBridgeUrl: string | undefined
let oldNetworkBridgeToken: string | undefined
let oldFetch: typeof fetch
let inferenceCalls: { url: string; headers: Headers; body: Record<string, unknown> }[]
let retryWaits: number[]

/** Drive the whole retry budget without spending real time on the backoff. */
async function compressRetryWaits(delayMs: number) {
  retryWaits.push(delayMs)
  return true
}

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
  retryWaits = []
  setEchoFlowMainFreeRetryWaitForTests(compressRetryWaits)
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
  setEchoFlowMainFreeRetryWaitForTests(undefined)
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

function streamingInferenceRequest(providerId: string, model: string) {
  const url = new URL(`http://127.0.0.1/proxy/providers/${providerId}/v1/messages`)
  return handleProxyRequest(new Request(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer proxy-managed', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 32, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
  }), url)
}

/** Replace the station endpoint with a scripted sequence of upstream answers. */
function scriptUpstream(answers: (() => Response)[]) {
  const original = globalThis.fetch
  let index = 0
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (!url.endsWith('/desktop/v1/chat/completions')) return original(input, init)
    inferenceCalls.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> })
    const answer = answers[Math.min(index, answers.length - 1)]!
    index += 1
    return answer()
  }) as typeof fetch
}

function sseResponse(frames: string[]) {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      controller.close()
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

const COMPLETED_CHUNK = 'data: {"id":"1","model":"main-free-model","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n'
const DONE = 'data: [DONE]\n\n'

describe('main free-tier provider proxy', () => {
  test('sends the real model id and both station credentials to desktop chat completions', async () => {
    const providerId = await configuredProvider()
    const response = await inferenceRequest(providerId, 'main-free-model')
    expect(response.status).toBe(200)
    expect(inferenceCalls).toHaveLength(1)
    expect(inferenceCalls[0]?.url).toBe('https://api.echoflowai.cc/desktop/v1/chat/completions')
    expect(inferenceCalls[0]?.headers.get('authorization')).toBe('Bearer sk-main-call')
    const attestHeader = Object.keys(mainFreeAttestHeaders('dsk-probe'))[0]!
    expect(inferenceCalls[0]?.headers.get(attestHeader)).toMatch(/^dsk-/)
    expect(inferenceCalls[0]?.body.model).toBe('main-free-model')
  })

  test('rejects a non-free model without sending an inference request', async () => {
    const providerId = await configuredProvider()
    const response = await inferenceRequest(providerId, 'paid-model')
    expect(response.status).toBe(400)
    expect(inferenceCalls).toHaveLength(0)
  })

  test('retries a saturated relay five times on the free endpoint and then answers with its status', async () => {
    const providerId = await configuredProvider()
    scriptUpstream([() => Response.json({ error: { message: 'Current group upstream load is saturated' } }, { status: 429 })])

    const response = await inferenceRequest(providerId, 'main-free-model')

    expect(response.status).toBe(429)
    // One first attempt plus five retries, every one of them on the free route.
    expect(inferenceCalls).toHaveLength(6)
    expect(inferenceCalls.every(call => call.url === 'https://api.echoflowai.cc/desktop/v1/chat/completions')).toBe(true)
    expect(retryWaits).toHaveLength(5)
    expect(retryWaits.every(delay => delay >= 1_800 && delay <= 20_000)).toBe(true)
  })

  test('recovers on a later attempt after a transient relay failure', async () => {
    const providerId = await configuredProvider()
    scriptUpstream([
      () => Response.json({ error: { message: 'temporarily unavailable' } }, { status: 503 }),
      () => Response.json({
        id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'main-free-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'recovered' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    ])

    const response = await inferenceRequest(providerId, 'main-free-model')

    expect(response.status).toBe(200)
    expect(inferenceCalls).toHaveLength(2)
    expect(retryWaits).toHaveLength(1)
  })

  test('does not retry a free quota exhaustion, an invalid credential or a missing model', async () => {
    for (const answer of [
      () => Response.json({ error: { message: 'insufficient_quota' } }, { status: 429 }),
      () => Response.json({ error: { message: 'You have used invalid tokens multiple times, please wait 120 seconds before trying again' } }, { status: 429 }),
      () => Response.json({ error: { message: 'invalid api key' } }, { status: 401 }),
      () => Response.json({ error: { message: 'model_not_found' } }, { status: 404 }),
    ]) {
      const providerId = await configuredProvider()
      inferenceCalls = []
      retryWaits = []
      scriptUpstream([answer])

      const response = await inferenceRequest(providerId, 'main-free-model')

      expect(inferenceCalls).toHaveLength(1)
      expect(retryWaits).toHaveLength(0)
      expect([401, 404, 429]).toContain(response.status)
    }
  })

  test('retries a stream that fails before its first token', async () => {
    const providerId = await configuredProvider()
    scriptUpstream([
      () => sseResponse(['data: {"error":{"message":"temporarily unavailable"}}\n\n']),
      () => sseResponse([
        'data: {"id":"1","model":"main-free-model","choices":[{"index":0,"delta":{"role":"assistant"}}]}\n\n',
        COMPLETED_CHUNK,
        DONE,
      ]),
    ])

    const response = await streamingInferenceRequest(providerId, 'main-free-model')
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(inferenceCalls).toHaveLength(2)
    expect(text).toContain('"text":"ok"')
  })

  test('never replays a stream that already delivered a token', async () => {
    const providerId = await configuredProvider()
    scriptUpstream([
      () => sseResponse([
        'data: {"id":"1","model":"main-free-model","choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n',
        'data: {"error":{"message":"connection lost"}}\n\n',
      ]),
    ])

    const response = await streamingInferenceRequest(providerId, 'main-free-model')
    const text = await response.text()

    expect(inferenceCalls).toHaveLength(1)
    expect(retryWaits).toHaveLength(0)
    expect(text).toContain('partial')
  })

  test('never reaches a paid endpoint while retrying', async () => {
    const providerId = await configuredProvider()
    scriptUpstream([() => Response.json({ error: { message: 'fetch failed' } }, { status: 502 })])

    await inferenceRequest(providerId, 'main-free-model')

    expect(inferenceCalls.length).toBeGreaterThan(0)
    expect(inferenceCalls.every(call => call.url.startsWith('https://api.echoflowai.cc/desktop/v1/'))).toBe(true)
  })

  test('retries a completed response the converter rejected, then serves the next one', async () => {
    const providerId = await configuredProvider()
    scriptUpstream([
      () => Response.json({ id: 'empty', object: 'chat.completion', created: 1, model: 'main-free-model', choices: [] }),
      () => Response.json({
        id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'main-free-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'recovered' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    ])

    const response = await inferenceRequest(providerId, 'main-free-model')

    expect(response.status).toBe(200)
    expect(inferenceCalls).toHaveLength(2)
  })

  test('retries a completed response with empty content and keeps the last HTTP failure body on exhaustion', async () => {
    const providerId = await configuredProvider()
    scriptUpstream([
      () => Response.json({
        id: 'empty', object: 'chat.completion', created: 1, model: 'main-free-model',
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
      }),
      () => Response.json({
        id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'main-free-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'non-empty' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    ])

    const recovered = await inferenceRequest(providerId, 'main-free-model')
    expect(recovered.status).toBe(200)
    expect(await recovered.text()).toContain('non-empty')
    expect(inferenceCalls).toHaveLength(2)

    inferenceCalls = []
    retryWaits = []
    scriptUpstream([() => Response.json({ error: { message: 'Current group upstream load is saturated' } }, { status: 429 })])
    const exhausted = await inferenceRequest(providerId, 'main-free-model')
    expect(exhausted.status).toBe(429)
    expect(JSON.stringify(await exhausted.json())).toContain('Current group upstream load is saturated')
    expect(inferenceCalls).toHaveLength(6)
  })
})
