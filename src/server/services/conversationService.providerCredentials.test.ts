import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { ConversationService } from './conversationService.js'
import { ProviderService, type ProviderProcessBinding } from './providerService.js'
import { ECHOFLOWSIHUB_OAUTH, echoFlowSiHubOAuthService } from './echoFlowSiHubOAuthService.js'
import { getEchoFlowConfigDir, getEchoFlowInternalDir } from './echoFlowConfigRoot.js'
import { StructuredIO } from '../../cli/structuredIO.js'
import { getAnthropicClient } from '../../services/api/client.js'
import { handleProxyRequest } from '../proxy/handler.js'

const originalEnv = { ...process.env }
let sandbox: string

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'provider-key-refresh-'))
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, createSandboxedTestEnvironment(sandbox, {}, originalEnv))
})

afterEach(async () => {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  await rm(sandbox, { recursive: true, force: true })
})

async function fixture() {
  const providers = new ProviderService()
  const provider = await providers.addProvider({
    presetId: 'custom', name: 'OpenCode direct fixture', baseUrl: 'https://fixture.invalid/anthropic',
    apiKey: 'expired-fixture-key', apiFormat: 'anthropic', authStrategy: 'api_key',
    models: { main: 'fixture', haiku: 'fixture', sonnet: 'fixture', opus: 'fixture' },
  })
  const service = new ConversationService()
  const sent: Array<{ type: string; variables?: Record<string, string> }> = []
  const session = {
    providerId: provider.id,
    providerAuth: { baseUrl: provider.baseUrl, apiKey: provider.apiKey, authToken: '' },
    sdkSocket: { send(line: string) { sent.push(JSON.parse(line)) } },
    pendingOutbound: [],
  }
  ;(service as any).sessions.set('running', session)
  return { providers, provider, service, session, sent }
}

test('a saved replacement key reaches the same running CLI before its next user turn', async () => {
  const { providers, provider, service, sent } = await fixture()
  await providers.updateProvider(provider.id, { apiKey: 'replacement-fixture-key' })

  expect(await service.sendMessage('running', 'retry the original conversation')).toBe(true)
  expect(sent).toHaveLength(2)
  expect(sent[0]).toEqual({ type: 'update_environment_variables', variables: {
    ANTHROPIC_API_KEY: 'replacement-fixture-key', ANTHROPIC_AUTH_TOKEN: '',
  } })
  expect(sent[1]!.type).toBe('user')

  await service.sendMessage('running', 'next turn')
  expect(sent).toHaveLength(3)
  expect(sent[2]!.type).toBe('user')
})

test('auth strategy changes clear the previous credential header', async () => {
  const { providers, provider, service, sent } = await fixture()
  await providers.updateProvider(provider.id, { apiKey: 'replacement-fixture-key', authStrategy: 'auth_token' })
  await service.sendMessage('running', 'retry')
  expect(sent[0]!.variables).toEqual({ ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: 'replacement-fixture-key' })
})

test('changing the provider address does not send its new key to the old running endpoint', async () => {
  const { providers, provider, service, sent } = await fixture()
  await providers.updateProvider(provider.id, { apiKey: 'other-endpoint-key', baseUrl: 'https://other.invalid' })
  await service.sendMessage('running', 'retry')
  expect(sent).toHaveLength(1)
  expect(sent[0]!.type).toBe('user')
})

test('CLI environment update replaces the rejected credential in the next real SDK request', async () => {
  const received: Array<string | null> = []
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const key = request.headers.get('x-api-key')
    received.push(key)
    return key === 'replacement-fixture-key'
      ? Response.json({ id: 'fixture', type: 'message', role: 'assistant', model: 'fixture', content: [{ type: 'text', text: 'restored' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } })
      : Response.json({ type: 'error', error: { type: 'authentication_error', message: 'expired fixture key' } }, { status: 401 })
  } })
  try {
    const { providers, provider, service, session, sent } = await fixture()
    const baseUrl = `http://127.0.0.1:${server.port}`
    await providers.updateProvider(provider.id, { baseUrl })
    session.providerAuth.baseUrl = baseUrl
    Object.assign(process.env, { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: provider.apiKey })
    const body = { model: 'fixture', max_tokens: 16, messages: [{ role: 'user' as const, content: 'retry' }] }
    const rejectedClient = await getAnthropicClient({ maxRetries: 0, model: 'fixture' })
    await expect(Promise.resolve(rejectedClient.messages.create(body))).rejects.toMatchObject({ status: 401 })

    await providers.updateProvider(provider.id, { apiKey: 'replacement-fixture-key' })
    await service.sendMessage('running', 'retry')
    async function* input() {
      for (const message of sent) yield `${JSON.stringify(message)}\n`
    }
    const io = new StructuredIO(input())
    for await (const _message of io.structuredInput) { /* Consume the real CLI control parser. */ }

    const refreshedClient = await getAnthropicClient({ maxRetries: 0, model: 'fixture' })
    expect((await refreshedClient.messages.create(body)).content).toEqual([{ type: 'text', text: 'restored' }])
    expect(received).toEqual(['expired-fixture-key', 'replacement-fixture-key'])
  } finally {
    server.stop(true)
  }
})

test('OpenCode Go proxy already re-reads a replacement key for the same session endpoint', async () => {
  const providers = new ProviderService()
  const provider = await providers.addProvider({
    presetId: 'opencode-go', name: 'OpenCode Go fixture', baseUrl: 'https://opencode.ai/zen/go/v1',
    apiFormat: 'openai_chat', apiKey: 'expired-fixture-key',
    models: { main: 'glm-5.3', haiku: 'glm-5.3', sonnet: 'glm-5.3', opus: 'glm-5.3' },
  })
  const received: Array<string | null> = []
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const authorization = new Headers(init?.headers).get('Authorization')
    received.push(authorization)
    return authorization === 'Bearer replacement-fixture-key'
      ? Response.json({ id: 'fixture', choices: [{ message: { content: 'restored' }, finish_reason: 'stop' }] })
      : Response.json({ error: { message: 'expired fixture key' } }, { status: 401 })
  })
  try {
    const request = new Request(`http://localhost/proxy/providers/${provider.id}/v1/messages`, {
      method: 'POST', body: JSON.stringify({ model: 'glm-5.3', max_tokens: 16, messages: [{ role: 'user', content: 'retry' }] }),
    })
    expect((await handleProxyRequest(request.clone(), new URL(request.url))).status).toBe(401)
    await providers.updateProvider(provider.id, { apiKey: 'replacement-fixture-key' })
    expect((await handleProxyRequest(request.clone(), new URL(request.url))).status).toBe(200)
    expect(received).toEqual(['Bearer expired-fixture-key', 'Bearer replacement-fixture-key'])
  } finally {
    fetchMock.mockRestore()
  }
})

test('process proxy keeps tool continuations and retries on the original provider until retirement', async () => {
  const providers = new ProviderService()
  const service = new ConversationService()
  const originalPort = ProviderService.getServerPort()
  const calls: string[] = []
  const upstream = (name: string) => Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) {
      const body = await req.json() as { messages: { role: string }[] }
      calls.push([name, new URL(req.url).pathname, req.headers.get('authorization'), body.messages.at(-1)?.role].join(' '))
      if (calls.length === 2) return Response.json({ error: { message: 'retry' } }, { status: 503 })
      return Response.json({ id: 'fixture', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
    },
  })
  const a = upstream('A')
  const b = upstream('B')
  const routes = new Map<string, string>()
  const replies = new Map<string, (status: number) => void>()
  const bridge = Bun.serve<{ id: string }>({
    hostname: '127.0.0.1', port: 0,
    fetch(req, server) {
      const url = new URL(req.url)
      if (url.pathname.startsWith('/proxy/')) return handleProxyRequest(req, url)
      const id = url.pathname.split('/').pop()!
      if (!service.authorizeSdkConnection(id, url.searchParams.get('token'))) return new Response(null, { status: 401 })
      if (!server.upgrade(req, { data: { id } })) return new Response(null, { status: 400 })
    },
    websocket: {
      message(ws, message) {
        const reply = replies.get(ws.data.id)
        if (reply) {
          replies.delete(ws.data.id)
          if (Number(message) === 200) service.handleSdkPayload(ws.data.id, JSON.stringify({ type: 'result', is_error: false }))
          reply(Number(message))
          return
        }
        routes.set(ws.data.id, String(message))
        service.attachSdkConnection(ws.data.id, ws)
      },
    },
  })
  try {
    ProviderService.setServerPort(bridge.port!)
    process.env.CLAUDE_CLI_PATH = join(sandbox, 'proxy-fixture.ts')
    await writeFile(process.env.CLAUDE_CLI_PATH, `
      const ws = new WebSocket(process.argv[process.argv.indexOf('--sdk-url') + 1])
      const base = process.env.ANTHROPIC_BASE_URL
      if (new URL(base).hostname !== '127.0.0.1' || process.env.ANTHROPIC_API_KEY !== 'proxy-managed') process.exit(1)
      ws.onopen = () => ws.send(base)
      ws.onmessage = async event => {
        const input = JSON.parse(event.data)
        if (input.type !== 'user') return
        const response = await fetch(base + '/v1/messages', { method: 'POST', body: input.message.content[0].text })
        await response.text()
        ws.send(String(response.status))
      }
      ws.onclose = () => process.exit(0)
    `)
    const provider = await providers.addProvider({
      presetId: 'custom', name: 'fixture', runtimeKind: 'anthropic_compatible',
      apiFormat: 'openai_chat', baseUrl: a.url.origin, apiKey: 'fake-a',
      models: { main: 'fixture', haiku: 'fixture', sonnet: 'fixture', opus: 'fixture' },
    })
    const start = async (id: string) => {
      await service.startSession(id, sandbox, 'ws://127.0.0.1:' + bridge.port + '/sdk/' + id + '?token=fixture', {
        providerId: provider.id, model: 'fixture',
      })
      const base = routes.get(id)!
      expect(new URL(base).origin).toBe(bridge.url.origin)
      expect(base).not.toContain('fake-')
      return base + '/v1/messages'
    }
    const request = async (id: string, tool = false) => {
      const messages: unknown[] = [{ role: 'user', content: 'start' }]
      if (tool) messages.push(
        { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'fixture', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'done' }] },
      )
      const reply = Promise.withResolvers<number>()
      replies.set(id, reply.resolve)
      expect(await service.sendMessage(id, JSON.stringify({ model: 'fixture', max_tokens: 32, messages }))).toBe(true)
      return reply.promise
    }
    const retired = async (url: string) => {
      const response = await fetch(url, { method: 'POST', body: '{}' })
      expect(response.status).toBe(410)
      expect(await response.text()).not.toContain(new URL(url).pathname.split('/')[3]!)
    }
    const first = crypto.randomUUID()
    const second = crypto.randomUUID()
    const original = await start(first)
    expect(await request(first)).toBe(200)
    await providers.updateProvider(provider.id, { baseUrl: b.url.origin, apiKey: 'fake-b' })
    const next = await start(second)
    expect(await request(first, true)).toBe(503)
    expect(await Promise.all([request(first, true), request(second)])).toEqual([200, 200])
    expect(calls.sort()).toEqual([
      'A /v1/chat/completions Bearer fake-a tool', 'A /v1/chat/completions Bearer fake-a tool',
      'A /v1/chat/completions Bearer fake-a user', 'B /v1/chat/completions Bearer fake-b user',
    ])
    await providers.updateProvider(provider.id, { apiKey: 'fake-b-rotated', authStrategy: 'auth_token' })
    const continuation = await fetch(next, {
      method: 'POST', body: JSON.stringify({ model: 'fixture', max_tokens: 32, messages: [{ role: 'user', content: 'continue' }] }),
    })
    expect(continuation.status).toBe(200)
    await continuation.text()
    expect(calls.at(-1)).toBe('B /v1/chat/completions Bearer fake-b user')
    expect(await request(second)).toBe(200)
    expect(calls.at(-1)).toBe('B /v1/chat/completions Bearer fake-b-rotated user')
    expect(await request(first)).toBe(200)
    expect(calls.at(-1)).toBe('A /v1/chat/completions Bearer fake-a user')
    service.stopSession(first)
    await retired(original)
    expect(await request(second)).toBe(200)
    const reopened = await start(first)
    expect(await request(first)).toBe(200)
    expect(calls.at(-1)).toBe('B /v1/chat/completions Bearer fake-b-rotated user')
    await retired(original)
    const idleOutput: unknown[] = []
    service.onOutput(first, msg => idleOutput.push(msg))
    await providers.deleteProvider(provider.id)
    await retired(next)
    await retired(reopened)
    expect(service.hasSession(first)).toBe(false)
    expect(service.hasSession(second)).toBe(false)
    expect(idleOutput).toEqual([])
    expect(calls).toHaveLength(9)
  } finally {
    await service.stopAllSessionsAndWait(1000)
    ProviderService.setServerPort(originalPort)
    bridge.stop(true)
    a.stop(true)
    b.stop(true)
  }
}, 20_000)

test.each(['accepted', 'uncertain'])('revoking a process retires only its owner without replaying an %s input', async outcome => {
  const { providers, provider } = await fixture()
  await providers.updateProvider(provider.id, { apiFormat: 'openai_chat' })
  const service = new ConversationService({ platform: 'linux' })
  const id = crypto.randomUUID()
  const inputs: string[][] = []
  const environments: NodeJS.ProcessEnv[] = []
  const oldExit = Promise.withResolvers<number>()
  let stopRequested = false
  const spawn = spyOn(Bun, 'spawn').mockImplementation(((_args: string[], options: { env: NodeJS.ProcessEnv }) => {
    environments.push(options.env)
    const messages: string[] = []
    inputs.push(messages)
    queueMicrotask(() => service.attachSdkConnection(id, { send(line) {
      const frame = JSON.parse(line)
      if (frame.type !== 'user') return
      const text = frame.message.content[0].text
      messages.push(text)
      if (text === 'old' && outcome === 'uncertain') throw new Error('socket lost after write')
    } }))
    if (inputs.length === 1) return { pid: 45678, exited: oldExit.promise, kill() { stopRequested = true } }
    const exit = Promise.withResolvers<number>()
    return { exited: exit.promise, kill: () => exit.resolve(143) }
  }) as unknown as typeof Bun.spawn)
  const start = (token: string) => service.startSession(id, sandbox, 'ws://127.0.0.1/sdk/' + id + '?token=' + token, {
    providerId: provider.id, model: 'fixture',
  })
  try {
    process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN = '1'
    await start('old')
    expect(environments[0]!.CLAUDE_CODE_RESUME_INTERRUPTED_TURN).toBe('1')
    const oldResults: unknown[] = []
    service.onOutput(id, msg => oldResults.push(msg))
    const sending = service.sendMessage(id, 'old')
    if (outcome === 'uncertain') await expect(sending).rejects.toThrow('socket lost after write')
    else expect(await sending).toBe(true)
    await providers.updateProvider(provider.id, { apiKey: '' })
    expect(stopRequested).toBe(true)
    expect(service.hasSession(id)).toBe(false)
    expect(service.authorizeSdkConnection(id, 'old')).toBe(false)
    expect(oldResults).toEqual([expect.objectContaining({ type: 'result', is_error: true })])
    expect(inputs).toEqual([['old']])
    expect(service.getProcessIds()).toEqual([45678])
    let quiescent = false
    const stopping = service.stopForMigration().then(() => { quiescent = true })
    await providers.updateProvider(provider.id, { apiKey: 'restored' })
    const restarting = start('new')
    await Promise.race([restarting, Bun.sleep(30)])
    expect(inputs).toEqual([['old']])
    expect(quiescent).toBe(false)
    oldExit.resolve(143)
    await Promise.all([stopping, restarting])
    expect(service.getProcessIds()).not.toContain(45678)
    expect(environments[1]!.CLAUDE_CODE_RESUME_INTERRUPTED_TURN).toBeUndefined()
    expect(environments[1]!.ANTHROPIC_BASE_URL).not.toBe(environments[0]!.ANTHROPIC_BASE_URL)
    expect(service.authorizeSdkConnection(id, 'old')).toBe(false)
    expect(service.authorizeSdkConnection(id, 'new')).toBe(true)
    const newResults: unknown[] = []
    service.onOutput(id, msg => newResults.push(msg))
    expect(await service.sendMessage(id, 'new')).toBe(true)
    expect(inputs).toEqual([['old'], ['new']])
    expect(oldResults).toHaveLength(1)
    expect(newResults).toEqual([])
  } finally {
    oldExit.resolve(143)
    await service.stopAllSessionsAndWait(1000)
    spawn.mockRestore()
  }
})

test('a queued input cannot rotate a running proxy key, and different auth strategies stay isolated', async () => {
  const { providers, provider, service, session } = await fixture()
  const saved = await providers.updateProvider(provider.id, { apiFormat: 'openai_chat' })
  const capture: { binding?: ProviderProcessBinding } = {}
  const env = providers.buildProviderRuntimeEnv(saved, capture)
  const reference = env.ANTHROPIC_BASE_URL!.split('/').pop()!
  const key = async () => (await providers.getProviderForProxy(reference))?.apiKey
  const state = (state: string) => service.handleSdkPayload('running', JSON.stringify({ type: 'system', subtype: 'session_state_changed', state }))
  const result = () => service.handleSdkPayload('running', JSON.stringify({ type: 'result' }))
  Object.assign(session, { providerBinding: capture.binding, sdkMessages: [], outputCallbacks: [] })
  try {
    expect(await service.sendMessage('running', 'first')).toBe(true)
    await providers.updateProvider(provider.id, { apiKey: 'rotated' })
    // A late initial idle frame cannot settle an input already sent to the socket.
    state('idle')
    expect(await service.sendMessage('running', 'queued')).toBe(true)
    expect(await key()).toBe(provider.apiKey)
    state('running')
    result()
    expect(await service.sendMessage('running', 'while background work is running')).toBe(true)
    expect(await key()).toBe(provider.apiKey)
    result()
    state('idle')
    expect(await service.sendMessage('running', 'cancelled', undefined, { canSend: () => false })).toBe(false)
    expect(await key()).toBe(provider.apiKey)
    await providers.updateProvider(provider.id, { apiKey: 'other-strategy', authStrategy: 'auth_token' })
    expect(await service.sendMessage('running', 'next')).toBe(true)
    expect(await key()).toBe(provider.apiKey)
  } finally {
    capture.binding?.controller.abort()
  }
})

test.each(['anthropic', 'openai_chat', 'openai_responses'] as const)('revoking an in-flight %s proxy request returns the same 410 as a retired route', async apiFormat => {
  const { providers, provider } = await fixture()
  const saved = await providers.updateProvider(provider.id, { apiFormat, supportsNestedToolResultMedia: false })
  const capture: { binding?: ProviderProcessBinding } = {}
  const env = providers.buildProviderRuntimeEnv(saved, capture)
  const url = new URL(env.ANTHROPIC_BASE_URL + '/v1/messages')
  const send = () => handleProxyRequest(new Request(url, {
    method: 'POST', body: JSON.stringify({ model: 'fixture', max_tokens: 32, messages: [{ role: 'user', content: 'ping' }] }),
  }), url)
  const started = Promise.withResolvers<void>()
  const upstream = spyOn(globalThis, 'fetch').mockImplementation((async (_input, init) => {
    started.resolve()
    return new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('upstream aborted')), { once: true })
    })
  }) as typeof fetch)
  try {
    const pending = send()
    await started.promise
    await providers.deleteProvider(provider.id)
    const response = await pending
    expect(response.status).toBe(410)
    const retired = await send()
    expect(retired.status).toBe(410)
    const body = await response.text()
    expect(body).toBe(await retired.text())
    expect(body).not.toContain(url.pathname.split('/')[3]!)
    expect(upstream).toHaveBeenCalledTimes(1)
  } finally {
    capture.binding?.controller.abort()
    upstream.mockRestore()
  }
})

test('deleting a provider during startup invalidates an outstanding configuration read', async () => {
  const { providers, provider } = await fixture()
  await providers.updateProvider(provider.id, { apiFormat: 'openai_chat' })
  const service = new ConversationService()
  const read = ProviderService.prototype.getProvider
  const paused = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const lookup = spyOn(ProviderService.prototype, 'getProvider').mockImplementation(async function (this: ProviderService, id) {
    const saved = await read.call(this, id)
    paused.resolve()
    await release.promise
    return saved
  })
  const capture: { binding?: ProviderProcessBinding } = {}
  try {
    const starting = (service as any).buildChildEnv(sandbox, undefined, { providerId: provider.id }, undefined, undefined, capture)
    await paused.promise
    await providers.deleteProvider(provider.id)
    release.resolve()
    await expect(starting).rejects.toThrow('Provider binding expired')
  } finally {
    release.resolve()
    lookup.mockRestore()
    capture.binding?.controller.abort()
  }
})

test('a bound SiHub route checks the current grant and cannot follow a new authorization', async () => {
  const providers = new ProviderService()
  const source = {
    kind: 'echoflowsihub-app-oauth' as const, subject: 'fixture', bindingId: 'binding',
    models: [{ id: 'fixture', protocol: 'anthropic_messages' as const }],
  }
  const authorize = () => providers.configureEchoFlowSiHub(source, 'fixture', new AbortController().signal)
  await authorize()
  const provider = (await providers.listProviders()).providers[0]!
  const accountFile = join(getEchoFlowInternalDir(getEchoFlowConfigDir()), 'echoflowsihub-app-oauth.json')
  const grant = (accessToken: string) => writeFile(accountFile, JSON.stringify({
    schemaVersion: 1, issuer: ECHOFLOWSIHUB_OAUTH.issuer, clientId: ECHOFLOWSIHUB_OAUTH.client_id,
    subject: source.subject, bindingId: source.bindingId, expiresAt: Date.now() + 600_000,
    accessToken, refreshToken: 'fake-refresh',
  }))
  const capture: { binding?: ProviderProcessBinding } = {}
  const env = providers.buildProviderRuntimeEnv(provider, capture)
  const url = new URL(env.ANTHROPIC_BASE_URL + '/v1/messages')
  const send = () => handleProxyRequest(new Request(url, {
    method: 'POST', body: JSON.stringify({ model: 'fixture', max_tokens: 32, messages: [{ role: 'user', content: 'ping' }] }),
  }), url)
  const calls: string[] = []
  const mock = spyOn(globalThis, 'fetch').mockImplementation((async (input, init) => {
    if (String(input).endsWith('/revoke')) return Response.json({ revoked: true })
    calls.push(new Headers(init?.headers).get('authorization') ?? '')
    return Response.json({ type: 'message', content: [] })
  }) as typeof fetch)
  try {
    await grant('fake-one')
    expect((await send()).status).toBe(200)
    await grant('fake-rotated')
    expect((await send()).status).toBe(200)
    await echoFlowSiHubOAuthService.logout()
    expect((await send()).status).toBe(401)
    await grant('fake-new-grant')
    await authorize()
    expect((await send()).status).toBe(410)
    expect(calls).toEqual(['Bearer fake-one', 'Bearer fake-rotated'])
  } finally {
    mock.mockRestore()
    capture.binding?.controller.abort()
  }
})
