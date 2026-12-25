import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { EchoFlowApiError, type EchoFlowApiService } from './echoflowApiService.js'
import { EchoFlowMainFreeService } from './echoFlowMainFreeService.js'
import { getEchoFlowConfigDir, getEchoFlowInternalDir } from './echoFlowConfigRoot.js'
import { EchoFlowMainFreeSourceSchema, ProvidersIndexSchema } from '../types/provider.js'

let configDir: string
let oldConfigDir: string | undefined
let oldHome: string | undefined
let oldFetch: typeof fetch

beforeEach(async () => {
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'echoflow-main-free-'))
  oldConfigDir = process.env.CLAUDE_CONFIG_DIR
  oldHome = process.env.HOME
  process.env.CLAUDE_CONFIG_DIR = configDir
  process.env.HOME = path.join(configDir, 'home')
  oldFetch = globalThis.fetch
})

afterEach(async () => {
  globalThis.fetch = oldFetch
  if (oldConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = oldConfigDir
  if (oldHome === undefined) delete process.env.HOME
  else process.env.HOME = oldHome
  await fs.rm(configDir, { recursive: true, force: true })
})

function attestKey(lifetimeMs = 7 * 24 * 60 * 60_000) {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor((Date.now() + lifetimeMs) / 1000) })).toString('base64url')
  return `dsk-${payload}.signature`
}

function createService(options: {
  attestStatus?: number
  tokenId?: string
  tokenKey?: string
} = {}) {
  const session = { kind: 'session' as const, userId: '851842', cookie: 'session=live' }
  const requests: { pathname: string; method: string }[] = []
  const account = {
    userId: session.userId, live: true,
    tokens: [{ id: options.tokenId ?? '9', name: 'primary', keyPreview: 'sk-••••test', status: 'enabled' }],
  }
  const accounts = {
    liveSessionCredential: mock(() => session),
    requestWithSession: mock(async (pathname: string, init: { method?: string }) => {
      requests.push({ pathname, method: init.method ?? 'GET' })
      if (init.method === 'DELETE') return { status: 200, data: { success: true } }
      if (options.attestStatus && options.attestStatus !== 200) {
        throw new EchoFlowApiError('service_unavailable', options.attestStatus, 'station response')
      }
      return { status: 200, data: { success: true, data: { key: attestKey() } } }
    }),
    getAccount: mock(async () => account),
    selectAccountToken: mock(async (_endpoint: string, id: string) => ({
      id, name: 'primary', key: options.tokenKey ?? 'sk-call-key', status: 'enabled',
    })),
    createAccountToken: mock(async () => account),
  } as unknown as EchoFlowApiService
  return { service: new EchoFlowMainFreeService(accounts), accounts, requests }
}

function stubDelivery(models: string[], delivery?: { chatModels?: string[]; intentChatModels?: string[] }) {
  const calls: string[] = []
  globalThis.fetch = mock(async (input: string | URL | Request) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/api/desktop-config/model-delivery')) {
      return Response.json({
        success: true,
        data: {
          free_models: models,
          ...(delivery?.chatModels ? { chat_models: delivery.chatModels } : {}),
          ...(delivery?.intentChatModels ? { intent: { configured: true, chat_models: delivery.intentChatModels } } : {}),
        },
      })
    }
    if (url.endsWith('/desktop/v1/free-tier/status')) {
      return Response.json({ success: true, data: { enabled: true, free_models: models, per_user_rpm: 3, per_user_daily_requests: 100, used_today: 7, remaining_today: 93, daily_reset_at: 1_800_000_000 } })
    }
    return Response.json({ success: false }, { status: 404 })
  }) as typeof fetch
  return calls
}

describe('main free-tier service', () => {
  test('reuses a live device credential and configures a free model using the real model id', async () => {
    const calls = stubDelivery(['model-free-a', 'model-free-b'])
    const { service, accounts, requests } = createService()
    const provider = await service.prepareProvider({ model: 'model-free-b' })
    expect(provider.main).toBe('model-free-b')
    expect(provider.source).toMatchObject({ kind: 'echoflow-main-free', tokenId: '9', accountId: '851842' })
    expect(requests.filter(request => request.pathname === '/api/desktop/attest')).toHaveLength(1)
    expect(calls).toEqual(['https://api.echoflowai.cc/api/desktop-config/model-delivery'])
    expect(await service.ensureAttest()).toMatchObject({ userId: '851842' })
    expect(accounts.requestWithSession).toHaveBeenCalledTimes(1)
    const state = await fs.readFile(path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'echoflow-main-free.json'), 'utf8')
    expect(state).not.toContain('sk-call-key')
    expect((await fs.stat(path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'echoflow-main-free.json'))).mode & 0o077).toBe(0)
  })

  test('rejects a model removed from the live server free list before inference', async () => {
    stubDelivery(['model-removed'])
    const { service } = createService()
    const provider = await service.prepareProvider({})
    globalThis.fetch = mock(async () => Response.json({ success: true, data: { free_models: ['model-still-free'] } })) as typeof fetch
    await expect(service.resolveInference(provider.source, 'model-removed')).rejects.toMatchObject({ code: 'model_not_free' })
  })

  test('keeps every delivered free model available for chat', async () => {
    stubDelivery(['gpt-6-luna', 'gemini-3.5-flash-lite'], { chatModels: ['gpt-6-luna'] })
    const { service } = createService()
    const provider = await service.prepareProvider({ model: 'gemini-3.5-flash-lite' })
    expect(provider.main).toBe('gemini-3.5-flash-lite')
    await expect(service.resolveInference(provider.source, 'gemini-3.5-flash-lite')).resolves.toMatchObject({
      baseUrl: expect.stringContaining('/desktop/v1'),
    })
  })

  test('does not treat partial intent chat metadata as an availability allowlist', async () => {
    stubDelivery(['model-free-a', 'model-free-b'], { intentChatModels: ['model-free-a'] })
    const { service } = createService()
    const provider = await service.prepareProvider({ model: 'model-free-b' })
    expect(provider.main).toBe('model-free-b')
    const status = await service.status()
    expect(status.freeModels).toEqual(['model-free-a', 'model-free-b'])
    expect(status.chatFreeModels).toEqual(['model-free-a', 'model-free-b'])
  })

  test('keeps every free model usable when the station declares no chat delivery', async () => {
    stubDelivery(['model-free-a'])
    const { service } = createService()
    const provider = await service.prepareProvider({})
    expect(provider.main).toBe('model-free-a')
    expect((await service.status()).chatFreeModels).toEqual(['model-free-a'])
  })

  test('does not reject a free model when chat metadata contains another model', async () => {
    stubDelivery(['model-free-a'], { chatModels: ['model-paid-only'] })
    const { service } = createService()
    const provider = await service.prepareProvider({})
    expect(provider.main).toBe('model-free-a')
  })

  test('reports the main station free-tier-disabled response and does not write a credential', async () => {
    const { service } = createService({ attestStatus: 503 })
    await expect(service.ensureAttest()).rejects.toMatchObject({ code: 'free_not_enabled', status: 503 })
    await expect(fs.readFile(path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'echoflow-main-free.json'), 'utf8')).rejects.toThrow()
  })

  test('preserves an unknown future local store without rewriting it', async () => {
    const { service } = createService()
    const directory = getEchoFlowInternalDir(getEchoFlowConfigDir())
    const file = path.join(directory, 'echoflow-main-free.json')
    await fs.mkdir(directory, { recursive: true })
    const raw = JSON.stringify({ schemaVersion: 2, future: true })
    await fs.writeFile(file, raw)
    await expect(service.ensureAttest()).rejects.toMatchObject({ code: 'store_unreadable' })
    expect(await fs.readFile(file, 'utf8')).toBe(raw)
  })

  test('revokes the device credential through the live session and clears local state', async () => {
    const { service, requests } = createService()
    await service.ensureAttest()
    await service.revoke()
    expect(requests).toContainEqual({ pathname: expect.stringContaining('/api/desktop/attest?device_id='), method: 'DELETE' })
    const raw = await fs.readFile(path.join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'echoflow-main-free.json'), 'utf8')
    expect(JSON.parse(raw)).not.toHaveProperty('attest')
  })

  test('records the complete free model catalog on the configured provider', async () => {
    stubDelivery(['model-free-a', 'model-free-b'], { chatModels: ['model-free-b'] })
    const { service } = createService()
    const provider = await service.prepareProvider({})
    expect(provider.source).toMatchObject({
      freeModels: ['model-free-a', 'model-free-b'],
      chatFreeModels: ['model-free-a', 'model-free-b'],
    })
  })
})

describe('main free-tier stored provider shape', () => {
  test('accepts a provider saved before chatFreeModels existed', () => {
    const parsed = EchoFlowMainFreeSourceSchema.safeParse({
      kind: 'echoflow-main-free', tokenId: '9', tokenName: 'legacy', accountId: '851842',
      freeModels: ['free-a'],
    })
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.chatFreeModels).toBeUndefined()
  })

  test('accepts a provider that carries chatFreeModels', () => {
    const parsed = EchoFlowMainFreeSourceSchema.safeParse({
      kind: 'echoflow-main-free', tokenId: '9', tokenName: 'current', accountId: '851842',
      freeModels: ['free-a', 'free-b'], chatFreeModels: ['free-a'],
    })
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.chatFreeModels).toEqual(['free-a'])
  })

  test('keeps an unknown future field on a stored provider index', () => {
    const parsed = ProvidersIndexSchema.safeParse({
      activeId: null, providers: [], providerOrder: [], officialProviderModels: {},
      futureField: { keep: true },
    })
    expect(parsed.success).toBe(true)
  })
})

describe('free-tier status cache and stale fallback', () => {
  function stubStatusSequence(handlers: Array<() => Response | Promise<Response>>) {
    let idx = 0
    let deliveryCalls = 0
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/desktop-config/model-delivery')) {
        deliveryCalls += 1
        return Response.json({ success: true, data: { free_models: ['model-free-a'], chat_models: ['model-free-a'] } })
      }
      if (url.endsWith('/desktop/v1/free-tier/status')) {
        const next = handlers[Math.min(idx, handlers.length - 1)]!
        idx += 1
        return next()
      }
      return Response.json({ success: false }, { status: 404 })
    }) as typeof fetch
    return { deliveryCount: () => deliveryCalls, statusCalls: () => idx }
  }

  test('throttles status to one request per 30s, clamps remainingToday and coalesces concurrent calls', async () => {
    const counts = stubStatusSequence([() => Response.json({ success: true, data: { enabled: true, free_models: ['model-free-a'], remaining_today: -3, per_user_daily_requests: 50 } })])
    const { service } = createService()
    const [a, b] = await Promise.all([service.status(), service.status()])
    expect(a).toMatchObject({ ready: true, enabled: true, remainingToday: 0, perDay: 50 })
    expect(b.remainingToday).toBe(0)
    const again = await service.status()
    expect(again.enabled).toBe(true)
    expect(counts.statusCalls()).toBe(1)
    expect(counts.deliveryCount()).toBe(1)
    const forced = await service.status(true)
    expect(forced.ready).toBe(true)
    expect(counts.statusCalls()).toBe(2)
  })

  test('never claims enabled:true on network failure and serves stale usage without lying', async () => {
    stubStatusSequence([
      () => Response.json({ success: true, data: { enabled: true, remaining_today: 12 } }),
      () => { throw new Error('socket hang up') },
    ])
    const { service } = createService()
    const first = await service.status()
    expect(first).toMatchObject({ ready: true, enabled: true, remainingToday: 12 })
    const stale = await service.status(true)
    expect(stale.enabled).toBe(false)
    expect(stale.ready).toBe(false)
    expect(stale.remainingToday).toBe(12)
    expect(stale.message).toBeTruthy()
  })

  test('reads refusal message from envelope top-level message', async () => {
    stubStatusSequence([() => Response.json({ success: false, message: 'free tier paused by operator', data: { message: 'nested' } })])
    const { service } = createService()
    const summary = await service.status()
    expect(summary.enabled).toBe(false)
    expect(summary.ready).toBe(false)
    expect(summary.message).toBe('free tier paused by operator')
  })
})
