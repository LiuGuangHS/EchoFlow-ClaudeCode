import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { SavedProvider } from '../types/provider.js'
import { ProviderService } from './providerService.js'
import { hahaGrokOAuthService } from './hahaGrokOAuthService.js'
import { hahaOpenAIOAuthService } from './hahaOpenAIOAuthService.js'
import {
  classifyProviderStatus,
  providerTextCompletion,
  stripThinkBlocks,
} from './providerTextCompletion.js'
import { drainTraceCaptureForTests } from './traceCaptureService.js'

let tmpDir: string
let originalConfigDir: string | undefined
let originalHome: string | undefined
let originalFetch: typeof globalThis.fetch
const servers: Array<{ stop: (force?: boolean) => void }> = []

beforeEach(async () => {
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  originalHome = process.env.HOME
  originalFetch = globalThis.fetch
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-text-completion-'))
  process.env.CLAUDE_CONFIG_DIR = tmpDir
  process.env.HOME = tmpDir
  await fs.mkdir(path.join(tmpDir, 'cc-haha', 'traces'), { recursive: true })
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  hahaOpenAIOAuthService.dispose()
  for (const server of servers.splice(0)) server.stop(true)
  await drainTraceCaptureForTests()
  if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  await fs.rm(tmpDir, { recursive: true, force: true })
})

function provider(baseUrl: string, overrides: Partial<SavedProvider> = {}): SavedProvider {
  return {
    id: 'fixture-provider',
    presetId: 'custom',
    name: 'Fixture',
    apiKey: 'fake-key',
    baseUrl,
    apiFormat: 'anthropic',
    runtimeKind: 'anthropic_compatible',
    models: { main: 'm', haiku: 'm', sonnet: 'm', opus: 'm' },
    ...overrides,
  } as SavedProvider
}

/** Loopback Anthropic Messages endpoint answering with `respond`, recording request bodies. */
function upstream(respond: (body: Record<string, unknown>, index: number) => Response | Promise<Response>) {
  const bodies: Array<Record<string, unknown>> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const body = await req.json() as Record<string, unknown>
      bodies.push(body)
      return respond(body, bodies.length - 1)
    },
  })
  servers.push(server)
  return { url: `http://127.0.0.1:${server.port}`, bodies }
}

const reply = (text: string) => Response.json({ content: [{ type: 'thinking', thinking: '…' }, { type: 'text', text }] })
const request = (target: SavedProvider, extra: Partial<Parameters<typeof providerTextCompletion>[0]> = {}) =>
  providerTextCompletion({ provider: target, modelId: 'fast-model[1m]', system: 'SYSTEM', user: 'USER', maxTokens: 64, ...extra })

describe('providerTextCompletion', () => {
  describe.each(['anthropic', 'openai-official'])('local redaction on the %s direct route', (route) => {
    test.each([
      ['enabled', '{"localRedaction":{"enabled":true}}'],
      ['malformed JSON', '{ broken'],
      ['invalid shape', '{"localRedaction":{"enabled":"yes"}}'],
    ] as const)('blocks all outbound requests with %s settings', async (_label, settings) => {
      const target = route === 'openai-official'
        ? await new ProviderService().getProvider('openai-official')
        : provider('https://anthropic.fixture.invalid')
      if (route === 'openai-official') {
        await hahaOpenAIOAuthService.saveTokens({
          accessToken: 'fake-openai-token', refreshToken: null,
          expiresAt: Date.now() + 60 * 60_000, accountId: 'acct-fixture', email: null,
        })
      }
      await fs.writeFile(path.join(tmpDir, 'settings.json'), settings)
      const calls: string[] = []
      globalThis.fetch = (async (input) => {
        calls.push(String(input))
        return reply('must not be sent')
      }) as typeof fetch

      const result = await request(target, { user: 'fixture-private-context' })

      expect(calls).toEqual([])
      expect(result.ok).toBe(false)
    })
  })

  test('keeps proxy redaction and response restoration available when redaction is enabled', async () => {
    const target = await new ProviderService().addProvider({
      presetId: 'custom', name: 'Redacted proxy', apiKey: 'fake-key',
      baseUrl: 'https://chat.fixture.invalid/v1', apiFormat: 'openai_chat',
      models: { main: 'fast-model', haiku: 'fast-model', sonnet: 'fast-model', opus: 'fast-model' },
    })
    const secret = 'fixture-private-word'
    await fs.writeFile(path.join(tmpDir, 'settings.json'), JSON.stringify({
      localRedaction: { enabled: true, personalInfo: false, customWords: [secret] },
    }))
    const sent: string[] = []
    globalThis.fetch = (async (_input, init) => {
      sent.push(String(init?.body))
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> }
      return Response.json({
        id: 'chatcmpl-redacted', object: 'chat.completion', model: 'fast-model',
        choices: [{ index: 0, message: {
          role: 'assistant', content: body.messages.find(message => message.role === 'user')!.content,
        }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    }) as typeof fetch

    expect(await request(target, { system: `SYSTEM ${secret}`, user: `USER ${secret}` }))
      .toEqual({ ok: true, text: `USER ${secret}` })
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toContain(secret)
  })

  test.each([
    ['malformed JSON', '{ broken'],
    ['invalid shape', '{"localRedaction":{"enabled":"yes"}}'],
  ] as const)('keeps the proxy fail-closed with %s settings', async (_label, settings) => {
    const target = await new ProviderService().addProvider({
      presetId: 'custom', name: 'Blocked proxy', apiKey: 'fake-key',
      baseUrl: 'https://chat.fixture.invalid/v1', apiFormat: 'openai_chat',
      models: { main: 'fast-model', haiku: 'fast-model', sonnet: 'fast-model', opus: 'fast-model' },
    })
    await fs.writeFile(path.join(tmpDir, 'settings.json'), settings)
    const calls: string[] = []
    globalThis.fetch = (async (input) => {
      calls.push(String(input))
      return Response.json({})
    }) as typeof fetch

    const result = await request(target, { user: 'fixture-private-context' })

    expect(calls).toEqual([])
    expect(result.ok).toBe(false)
  })

  test('sends one system + user message with thinking disabled and returns the text without think blocks', async () => {
    const server = upstream(() => reply('<think>reasoning</think>Corrected text'))

    expect(await request(provider(server.url))).toEqual({ ok: true, text: 'Corrected text' })
    expect(server.bodies).toEqual([{
      model: 'fast-model',
      max_tokens: 64,
      system: 'SYSTEM',
      messages: [{ role: 'user', content: 'USER' }],
      thinking: { type: 'disabled' },
    }])
  })

  test.each([400, 422])('retries once without thinking when the provider rejects the request with %i', async (status) => {
    const server = upstream((body) => body.thinking
      ? Response.json({ error: 'thinking unsupported' }, { status })
      : reply('ok'))

    // The result says the text came from the resend, so a caller can report it when the answer is unusable.
    expect(await request(provider(server.url))).toEqual({
      ok: true,
      text: 'ok',
      firstAttemptRejected: { status, detail: '{"error":"thinking unsupported"}' },
    })
    expect(server.bodies.map(body => body.thinking)).toEqual([{ type: 'disabled' }, undefined])
  })

  test('keeps why the first attempt was rejected short and on one line', async () => {
    const reason = `invalid request:\n  ${'x'.repeat(400)}`
    const server = upstream((body) => body.thinking ? new Response(reason, { status: 400 }) : reply('ok'))

    const result = await request(provider(server.url))
    expect(result.ok && result.firstAttemptRejected?.detail).toBe(`invalid request: ${'x'.repeat(183)}`)
  })

  test('answers a rate limit as is instead of resending with thinking back on', async () => {
    // DeepSeek Flash thinks by default: without `thinking: disabled` it spends the
    // whole budget reasoning and returns no text, which callers read as a bad answer.
    const server = upstream((body) => body.thinking
      ? Response.json({ error: { message: 'Rate limit reached' } }, { status: 429 })
      : Response.json({ stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: 'still reasoning' }] }))

    expect(await request(provider(server.url))).toEqual({
      ok: false,
      reason: 'rate-limit',
      status: 429,
      message: 'The provider answered HTTP 429',
    })
    expect(server.bodies.map(body => body.thinking)).toEqual([{ type: 'disabled' }])
  })

  test('sends a requested temperature with the first attempt and drops it with thinking on the retry', async () => {
    const server = upstream((body) => body.thinking
      ? Response.json({ error: 'temperature not allowed here' }, { status: 400 })
      : reply('ok'))

    expect(await request(provider(server.url), { temperature: 0 })).toEqual({
      ok: true,
      text: 'ok',
      firstAttemptRejected: { status: 400, detail: '{"error":"temperature not allowed here"}' },
    })
    expect(server.bodies.map(body => [body.thinking, body.temperature])).toEqual([
      [{ type: 'disabled' }, 0],
      [undefined, undefined],
    ])
  })

  test('lowers the budget to the output limits saved on the provider, as chat does', async () => {
    const server = upstream(() => reply('ok'))
    const sent = async (overrides: Partial<SavedProvider>) => {
      await request(provider(server.url, overrides), { maxTokens: 32_000 })
      return server.bodies.at(-1)!.max_tokens
    }

    expect(await sent({})).toBe(32_000)
    // Matched like chat matches it: the saved id `fast-model[1m]` is sent as `fast-model`.
    expect(await sent({ modelMaxOutputTokens: { 'fast-model': 8_192, other: 2_048 } })).toBe(8_192)
    expect(await sent({ modelMaxOutputTokens: { 'fast-model': 64_000 } })).toBe(32_000)
    expect(await sent({ requestCompatibility: { outputTokenLimit: 16_384 } })).toBe(16_384)
    expect(await sent({ requestCompatibility: { maxOutputTokens: 12_000 } })).toBe(12_000)
  })

  test('omits temperature unless the caller asks for one', async () => {
    const server = upstream(() => reply('ok'))

    await request(provider(server.url))
    expect('temperature' in server.bodies[0]!).toBe(false)
  })

  test.each([
    [401, 'auth'],
    [403, 'auth'],
    [429, 'rate-limit'],
    [404, 'upstream'],
    [500, 'upstream'],
    [529, 'upstream'],
  ] as const)('classifies HTTP %i as %s', async (status, reason) => {
    const server = upstream(() => Response.json({ error: 'nope' }, { status }))

    expect(await request(provider(server.url))).toMatchObject({ ok: false, reason, status })
    // Only a rejected request (400/422) earns the retry without thinking.
    expect(server.bodies).toHaveLength(1)
    expect(classifyProviderStatus(status)).toBe(reason)
  })

  test('allows ambient Bedrock credentials and sends a native auxiliary request', async () => {
    const saved = await new ProviderService().addProvider({
      baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', apiFormat: 'bedrock_converse', apiKey: '',
      models: provider('').models, name: 'Bedrock', presetId: 'custom',
    })
    const previous = process.env.AWS_BEARER_TOKEN_BEDROCK
    process.env.AWS_BEARER_TOKEN_BEDROCK = 'fixture-aws-token'
    try {
      globalThis.fetch = (async (url, init) => {
        expect(String(url)).toEndWith('/model/fast-model/converse')
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-aws-token')
        return Response.json({ output: { message: { content: [{ text: 'native' }] } }, stopReason: 'end_turn' })
      }) as typeof fetch
      expect(await request(saved)).toEqual({ ok: true, text: 'native' })
    } finally {
      if (previous === undefined) delete process.env.AWS_BEARER_TOKEN_BEDROCK
      else process.env.AWS_BEARER_TOKEN_BEDROCK = previous
    }
  })

  test('concurrent auxiliary calls isolate identities, pin a retry to the first credential and never forward the owning session', async () => {
    const service = new ProviderService()
    const saved = await service.addProvider({
      baseUrl: 'https://first.invalid/v1', presetId: 'opencode-go', apiFormat: 'openai_chat',
      models: provider('').models, name: 'Gateway', apiKey: 'fake-key',
    })
    const calls: Array<{ id: string | null; url: string; key: string | null }> = []
    globalThis.fetch = (async (url, init) => {
      const headers = new Headers(init?.headers)
      calls.push({ id: headers.get('x-opencode-session'), url: String(url), key: headers.get('authorization') })
      if (calls.length === 1) {
        await service.updateProvider(saved.id, { baseUrl: 'https://second.invalid/v1', apiKey: 'new-key' })
        return Response.json({ error: { message: 'thinking unsupported' } }, { status: 422 })
      }
      return Response.json({ model: 'glm-5.3', choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })
    }) as typeof fetch
    const ask = () => request(saved, { sessionId: 'owning-session', modelId: 'glm-5.3' })
    expect(await ask()).toMatchObject({ ok: true, text: 'ok' })
    expect(calls[0]?.id).toBeTruthy()
    expect(calls[0]?.id).not.toBe('owning-session')
    expect(calls[1]).toEqual(calls[0])
    const pair = await Promise.all([ask(), ask()])
    expect(pair.every(item => item.ok)).toBe(true)
    expect(calls[2]?.url).toContain('second.invalid')
    expect(new Set(calls.map(call => call.id)).size).toBe(3)
  })

  test('direct message retries keep their own outbound session id', async () => {
    const identities: Array<string | null> = []
    globalThis.fetch = (async (_url, init) => {
      identities.push(new Headers(init?.headers).get('x-claude-code-session-id'))
      return identities.length === 1 ? new Response('shape', { status: 400 }) : reply('ok')
    }) as typeof fetch
    const target = provider('https://direct.invalid')
    for (let i = 0; i < 2; i++) expect(await request(target, { sessionId: 'parent' })).toMatchObject({ ok: true })
    expect(identities[0]).toBeTruthy()
    expect(identities[0]).not.toBe('parent')
    expect(identities[1]).toBe(identities[0])
    expect(identities[2]).not.toBe(identities[0])
  })

  test.each(['grok-official', 'openai-official'])('%s sends a fresh cache identity with its own account headers', async id => {
    const grok = spyOn(hahaGrokOAuthService, 'ensureFreshTokens').mockResolvedValue({
      accessToken: 'grok-token', refreshToken: null, expiresAt: null, email: null,
    })
    const openai = spyOn(hahaOpenAIOAuthService, 'ensureFreshTokens').mockResolvedValue({
      accessToken: 'openai-token', refreshToken: null, expiresAt: null, email: null, accountId: 'fixture-account',
    })
    const calls: string[] = []
    try {
      const saved = await new ProviderService().getProvider(id)
      globalThis.fetch = (async (_url, init) => {
        const headers = new Headers(init?.headers)
        const body = JSON.parse(String(init?.body))
        expect(init?.redirect).toBe('error')
        expect(body.prompt_cache_key).toBeTruthy()
        expect(body.prompt_cache_key).not.toBe('parent')
        calls.push(body.prompt_cache_key)
        if (id === 'grok-official') {
          expect(headers.get('x-grok-model-override')).toBe('grok-4')
          expect(headers.get('authorization')).toBe('Bearer grok-token')
          expect(headers.get('x-grok-conv-id')).toBe(body.prompt_cache_key)
        } else {
          expect(headers.get('session-id')).toBe(body.prompt_cache_key)
          expect(headers.get('thread-id')).toBe(body.prompt_cache_key)
          expect(headers.get('chatgpt-account-id')).toBe('fixture-account')
        }
        const response = { id: 'r', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }] }
        const events = [
          { type: 'response.created', response: { id: 'r' } },
          { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'ok' },
          { type: 'response.completed', response },
        ]
        return new Response(events.map(item => 'data: ' + JSON.stringify(item) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } })
      }) as typeof fetch
      const ask = () => request(saved, { sessionId: 'parent', modelId: id === 'grok-official' ? 'grok-4' : 'gpt-6-sol' })
      expect(await ask()).toMatchObject({ ok: true, text: 'ok' })
      expect(await ask()).toMatchObject({ ok: true, text: 'ok' })
      expect(new Set(calls).size).toBe(2)
    } finally {
      grok.mockRestore()
      openai.mockRestore()
    }
  })

  test('reports a missing key as auth without sending anything', async () => {
    const server = upstream(() => reply('never'))
    expect(await request(provider(server.url, { apiKey: '' }))).toMatchObject({ ok: false, reason: 'auth' })
    expect(server.bodies).toEqual([])
  })

  test('ends with timeout when the whole call outlives timeoutMs, and aborted when the caller cancels', async () => {
    const server = upstream(() => new Promise<Response>(resolve => setTimeout(() => resolve(reply('late')), 2_000)))

    const started = performance.now()
    expect(await request(provider(server.url), { timeoutMs: 100 })).toMatchObject({ ok: false, reason: 'timeout' })
    expect(performance.now() - started).toBeLessThan(1_500)

    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    expect(await request(provider(server.url), { signal: controller.signal, timeoutMs: 5_000 }))
      .toMatchObject({ ok: false, reason: 'aborted' })
    expect(await request(provider(server.url), { signal: AbortSignal.abort() }))
      .toMatchObject({ ok: false, reason: 'aborted' })
  })

  test('a network failure is upstream', async () => {
    const server = upstream(() => reply('unused'))
    const url = server.url
    servers.splice(0).forEach(item => item.stop(true))
    expect(await request(provider(url))).toMatchObject({ ok: false, reason: 'upstream' })
  })

  test('applies the hard timeout to providers routed through the local proxy too', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return new Promise<Response>(() => {})
    }) as unknown as typeof fetch
    const proxied = await new ProviderService().addProvider({
      presetId: 'opencode-go',
      name: 'Proxied',
      apiKey: 'fake-key',
      baseUrl: 'https://opencode.ai/zen/go/v1',
      apiFormat: 'openai_chat',
      models: { main: 'glm-5.3', haiku: 'glm-5.3-flash', sonnet: 'glm-5.3', opus: 'glm-5.3' },
    })

    expect(await providerTextCompletion({
      provider: proxied,
      modelId: 'glm-5.3-flash',
      system: 'SYSTEM',
      user: 'USER',
      maxTokens: 64,
      timeoutMs: 100,
    })).toMatchObject({ ok: false, reason: 'timeout' })
    expect(calls).toBeGreaterThan(0)
  })

  test.each([
    [400, { ok: true, text: 'ok', firstAttemptRejected: { status: 400 } }, 2],
    [429, { ok: false, reason: 'rate-limit', status: 429 }, 1],
  ] as const)('through the local proxy, HTTP %i from the upstream ends as %o after %i request(s)', async (status, expected, requests) => {
    const sent: Array<Record<string, unknown>> = []
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      if (sent.length === 1) return Response.json({ error: { message: 'rejected' } }, { status })
      return Response.json({
        id: 'chatcmpl-fixture',
        object: 'chat.completion',
        model: 'fast-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    }) as unknown as typeof fetch
    const proxied = await new ProviderService().addProvider({
      presetId: 'custom',
      name: 'Proxied chat',
      apiKey: 'fake-key',
      baseUrl: 'https://chat.fixture.invalid/v1',
      apiFormat: 'openai_chat',
      models: { main: 'fast-model', haiku: 'fast-model', sonnet: 'fast-model', opus: 'fast-model' },
    })

    expect(await providerTextCompletion({
      provider: proxied, modelId: 'fast-model', system: 'SYSTEM', user: 'USER', maxTokens: 64, reasoningEffort: 'low',
    })).toMatchObject(expected)
    expect(sent).toHaveLength(requests)
    // The retry goes out without the first attempt's extras.
    expect(sent.map(body => body.reasoning_effort)).toEqual(['low', undefined].slice(0, requests))
  })

  test('asks proxied OpenAI-format models for low reasoning only when requested', async () => {
    // `thinking: disabled` alone maps to no reasoning setting on OpenAI-format
    // upstreams, which leaves a reasoning model at its default effort.
    const sent: Array<Record<string, unknown>> = []
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return Response.json({
        id: 'chatcmpl-fixture',
        object: 'chat.completion',
        model: 'fast-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    }) as unknown as typeof fetch
    const proxied = await new ProviderService().addProvider({
      presetId: 'custom',
      name: 'Proxied chat',
      apiKey: 'fake-key',
      baseUrl: 'https://chat.fixture.invalid/v1',
      apiFormat: 'openai_chat',
      models: { main: 'fast-model', haiku: 'fast-model', sonnet: 'fast-model', opus: 'fast-model' },
    })
    const ask = (extra: Partial<Parameters<typeof providerTextCompletion>[0]>) => providerTextCompletion({
      provider: proxied, modelId: 'fast-model', system: 'SYSTEM', user: 'USER', maxTokens: 64, ...extra,
    })

    expect(await ask({ reasoningEffort: 'low' })).toEqual({ ok: true, text: 'ok' })
    expect(sent[0]?.reasoning_effort).toBe('low')
    expect(await ask({})).toEqual({ ok: true, text: 'ok' })
    expect('reasoning_effort' in sent[1]!).toBe(false)
  })

  test('never sends output_config to a direct Anthropic-format endpoint', async () => {
    const server = upstream(() => reply('ok'))

    await request(provider(server.url), { reasoningEffort: 'low' })
    expect('output_config' in server.bodies[0]!).toBe(false)
  })

  test('strips closed and unterminated think blocks', () => {
    expect(stripThinkBlocks('<think>a</think>keep<THINK>b</THINK> this')).toBe('keep this')
    expect(stripThinkBlocks('answer<think>cut off')).toBe('answer')
  })
})
