import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startMockLlmServer, type MockLlmServer } from '../../../scripts/quality-gate/mock-llm/server.js'
import type { MockRequest } from '../../../scripts/quality-gate/mock-llm/scriptedModel.js'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { conversationService, ControlRequestOutcomeUnknownError } from './conversationService.js'
import { ProviderService } from './providerService.js'
import { sessionService } from './sessionService.js'
import { optimizeDraftRequest, optimizeNewDraft, optimizeSessionDraft, recentConversation } from './promptOptimizeService.js'

let home: string
let mock: MockLlmServer | undefined
const originalEnv = { ...process.env }
const restores: (() => void)[] = []
const signal = () => new AbortController().signal

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'optimize-draft-'))
  const env = createSandboxedTestEnvironment(home)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
})

afterEach(async () => {
  for (const restore of restores.splice(0).reverse()) restore()
  await mock?.stop()
  mock = undefined
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  await rm(home, { recursive: true, force: true })
})

function live() {
  const has = spyOn(conversationService, 'hasSession').mockReturnValue(true)
  const control = spyOn(conversationService, 'requestPromptOptimization')
  const launch = spyOn(sessionService, 'getSessionLaunchInfo').mockRejectedValue(new Error('no secondary execution'))
  restores.push(() => has.mockRestore(), () => control.mockRestore(), () => launch.mockRestore())
  return { control, launch }
}

test('shared draft helpers bound the visible context on a Unicode boundary and normalize the callback result', async () => {
  const entry = { id: '1', type: 'user' as const, timestamp: '' }
  const context = recentConversation([
    { ...entry, content: 'old 😀' + 'x'.repeat(15_999) },
    { ...entry, content: 'private', parentToolUseId: 'call' },
    { ...entry, content: 'child', isSidechain: true },
    { ...entry, type: 'assistant', content: [{ type: 'thinking', thinking: 'private' }] },
  ])
  expect(context).toBe('x'.repeat(15_999))
  expect(await optimizeDraftRequest('shared', '  rewrite  ', signal(), async (text, request) => {
    expect(text).toBe('rewrite')
    expect(request.aborted).toBe(false)
    return '<optimized_prompt>Optimized prompt: revised</optimized_prompt>'
  })).toBe('revised')
})

async function provider(url: string) {
  return await new ProviderService().addProvider({
    presetId: 'custom', name: 'fixture', baseUrl: url, apiKey: 'fixture', apiFormat: 'anthropic',
    authStrategy: 'api_key', models: { main: 'main-fixture', sonnet: 's', haiku: 'h', opus: 'o' },
  })
}

async function history(id: string, providerId: string | null | undefined) {
  const project = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', '-tmp-fixture')
  await mkdir(project, { recursive: true })
  const path = join(project, id + '.jsonl')
  const records = [
    { type: 'session-meta', runtimeProviderId: providerId, runtimeModelId: providerId ? 'bound-model' : 'claude-sonnet-4-5' },
    { type: 'user', message: { role: 'user', content: 'context from auth.ts' } },
    { type: 'assistant', message: { role: 'assistant', content: [
      { type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'refresh handler' },
    ] } },
    { type: 'user', isSynthetic: true, message: { role: 'user', content: 'hidden-notice' } },
    { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: 'child-only' } },
  ]
  const bytes = records.map((row, index) => JSON.stringify({
    ...row, cwd: '/tmp/workspace-name', sessionId: id, uuid: crypto.randomUUID(),
    timestamp: new Date(1700000000000 + index * 1000).toISOString(),
  })).join('\n') + '\n'
  await writeFile(path, bytes)
  return { bytes, path }
}

test('a live session owns the request even on empty, timed out, unsupported or uncertain control responses', async () => {
  const { control, launch } = live()
  control.mockResolvedValueOnce('<optimized_prompt>Use the current module</optimized_prompt>')
    .mockResolvedValueOnce('  ')
    .mockRejectedValueOnce(new ControlRequestOutcomeUnknownError('optimize_prompt', new Error('Timed out waiting for optimize_prompt response')))
    .mockRejectedValueOnce(new Error('Unsupported control request subtype: optimize_prompt'))
    .mockRejectedValueOnce(new Error('fixture-private-credential'))
  expect(await optimizeSessionDraft('live', '  fix it  ', signal())).toBe('Use the current module')
  expect(control).toHaveBeenCalledWith('live', 'fix it', expect.any(AbortSignal))
  for (const statusCode of [502, 504, 409, 502]) {
    const error = await optimizeSessionDraft('live', 'new request', signal()).catch(reason => reason)
    expect(error).toMatchObject({ statusCode })
    expect(error.message).not.toContain('fixture-private-credential')
  }
  expect(control).toHaveBeenCalledTimes(5)
  expect(launch).not.toHaveBeenCalled()
})

test('a competing draft conflicts only in its session, abort returns before a late response', async () => {
  const { control } = live()
  const gate = Promise.withResolvers<string>()
  control.mockReturnValueOnce(gate.promise).mockResolvedValue('new result')
  const controller = new AbortController()
  const pending = optimizeSessionDraft('live', 'one', controller.signal).catch(error => error)
  await expect(optimizeSessionDraft('live', 'two', signal())).rejects.toMatchObject({ statusCode: 409 })
  expect(await optimizeSessionDraft('other', 'three', signal())).toBe('new result')
  controller.abort()
  expect(await pending).toMatchObject({ statusCode: 499, code: 'PROMPT_OPTIMIZE_CANCELLED' })
  expect(control.mock.calls[0]![2].aborted).toBe(true)
  expect(await optimizeSessionDraft('live', 'fresh', signal())).toBe('new result')
  gate.resolve('stale')
  expect(control).toHaveBeenCalledTimes(3)
})

test('timeout aborts only the pending CLI control, discards a late result and releases the session', async () => {
  const { control, launch } = live()
  const gate = Promise.withResolvers<string>()
  control.mockReturnValueOnce(gate.promise).mockResolvedValueOnce('Preserve: <think>example</think>')
  const controller = new AbortController()
  const pending = optimizeSessionDraft('live', 'request', controller.signal)
  controller.abort(new DOMException('Deadline', 'TimeoutError'))
  gate.resolve('too late')
  await expect(pending).rejects.toMatchObject({ statusCode: 504, code: 'PROMPT_OPTIMIZE_TIMEOUT' })
  expect(control.mock.calls[0]![2].aborted).toBe(true)
  expect(await optimizeSessionDraft('live', 'next', signal())).toBe('Preserve: <think>example</think>')
  expect(launch).not.toHaveBeenCalled()
})

test('a busy CLI after reconnect reports a conflict without replaying the draft', async () => {
  const { control, launch } = live()
  control.mockRejectedValueOnce(new Error('Draft optimization is already running'))
  await expect(optimizeSessionDraft('live', 'revise', signal())).rejects.toMatchObject({ statusCode: 409 })
  expect(control).toHaveBeenCalledTimes(1)
  expect(launch).not.toHaveBeenCalled()
})

test('rejects malformed inputs, pre-cancelled requests and unavailable bindings before starting any execution', async () => {
  const cli = spyOn(conversationService, 'preparePromptOptimizeCli').mockRejectedValue(new Error('unexpected CLI'))
  restores.push(() => cli.mockRestore())
  await expect(optimizeNewDraft('   ', signal())).rejects.toMatchObject({ statusCode: 400 })
  await expect(optimizeNewDraft('abc', signal(), { providerId: '' })).rejects.toMatchObject({ statusCode: 400 })
  await expect(optimizeNewDraft('abc', signal(), { unknown: true } as never)).rejects.toMatchObject({ statusCode: 400 })
  await expect(optimizeNewDraft('x'.repeat(64_001), signal())).rejects.toMatchObject({ statusCode: 400 })
  await expect(optimizeNewDraft('abc', signal(), { modelId: ' ' })).rejects.toMatchObject({ statusCode: 400 })
  await expect(optimizeNewDraft('abc', signal(), { providerId: null, modelId: 'not-claude' })).rejects.toMatchObject({ statusCode: 400 })
  await expect(optimizeNewDraft('abc', AbortSignal.abort())).rejects.toMatchObject({ statusCode: 499 })
  await expect(optimizeNewDraft('abc', signal(), { providerId: 'absent' })).rejects.toMatchObject({ statusCode: 404 })
  const missing = await optimizeSessionDraft(crypto.randomUUID(), 'abc', signal()).catch(error => error)
  expect(missing).toMatchObject({ statusCode: 404 })
  const unbound = crypto.randomUUID()
  await history(unbound, undefined)
  const unavailable = await optimizeSessionDraft(unbound, 'abc', signal()).catch(error => error)
  expect(unavailable).toMatchObject({ statusCode: 409 })
  expect(cli).not.toHaveBeenCalled()
})

test('an inactive session cannot follow a changed default or a replacement runtime during preparation', async () => {
  const active = spyOn(ProviderService.prototype, 'listProviders').mockRejectedValue(new Error('wrong provider'))
  const cli = spyOn(conversationService, 'preparePromptOptimizeCli').mockRejectedValue(new Error('unexpected CLI'))
  restores.push(() => active.mockRestore(), () => cli.mockRestore())
  const id = crypto.randomUUID()
  await history(id, 'removed-provider')
  const missing = await optimizeSessionDraft(id, 'draft', signal()).catch(error => error)
  expect(missing).toMatchObject({ statusCode: 404 })
  const has = spyOn(conversationService, 'hasSession').mockReturnValue(false)
  restores.push(() => has.mockRestore())
  const pending = optimizeSessionDraft(id, 'draft', signal()).catch(error => error)
  has.mockReturnValue(true)
  expect(await pending).toMatchObject({ statusCode: 409 })
  expect(active).not.toHaveBeenCalled()
  expect(cli).not.toHaveBeenCalled()
})

test('a CLI that starts during provider lookup blocks the stale offline request before dispatch', async () => {
  mock = startMockLlmServer(() => ({
    kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'stale' }],
  }))
  const saved = await provider(mock.url)
  const id = crypto.randomUUID()
  await history(id, saved.id)
  const has = spyOn(conversationService, 'hasSession').mockReturnValue(false)
  const lookup = spyOn(ProviderService.prototype, 'getProvider').mockImplementation(async () => {
    has.mockReturnValue(true)
    return saved
  })
  restores.push(() => has.mockRestore(), () => lookup.mockRestore())
  const failure = await optimizeSessionDraft(id, 'draft', signal()).catch(error => error)
  expect(failure).toMatchObject({ statusCode: 409 })
  expect(mock.requests).toHaveLength(0)
})

test('a cancelled new draft cannot start a provider request after the saved selection resolves', async () => {
  const selected = Promise.withResolvers<Awaited<ReturnType<ProviderService['listProviders']>>>()
  const active = spyOn(ProviderService.prototype, 'listProviders').mockReturnValue(selected.promise)
  const cli = spyOn(conversationService, 'preparePromptOptimizeCli').mockRejectedValue(new Error('unexpected CLI'))
  restores.push(() => active.mockRestore(), () => cli.mockRestore())
  const controller = new AbortController()
  const pending = optimizeNewDraft('first', controller.signal)
  await expect(optimizeNewDraft('second', signal())).rejects.toMatchObject({ statusCode: 409 })
  controller.abort()
  await expect(pending).rejects.toMatchObject({ statusCode: 499 })
  selected.resolve({ activeId: null, providers: [], providerOrder: [] })
  await selected.promise
  expect(active).toHaveBeenCalledTimes(1)
  expect(cli).not.toHaveBeenCalled()
})

test('saved provider uses its exact model and bounded, visible session context without touching the transcript', async () => {
  mock = startMockLlmServer(() => ({
    kind: 'message', stopReason: 'end_turn',
    content: [{ type: 'text', text: '<optimized_prompt>Fix @auth.ts and add a regression test</optimized_prompt>' }],
  }))
  const saved = await provider(mock.url)
  const id = crypto.randomUUID()
  const previous = await history(id, saved.id)
  expect(await optimizeSessionDraft(id, 'fix it', signal())).toBe('Fix @auth.ts and add a regression test')
  const body = mock.requests[0]!.body
  expect(body.model).toBe('bound-model')
  expect(JSON.stringify(body.system)).toContain('workspace-name')
  const context = JSON.stringify(body.messages)
  expect(context).toContain('context from auth.ts')
  expect(context).toContain('refresh handler')
  expect(context).not.toMatch(/hidden-notice|child-only|private reasoning/)
  expect(await readFile(previous.path, 'utf8')).toBe(previous.bytes)
  expect(await optimizeNewDraft('edit @auth.ts', signal(), { providerId: saved.id, modelId: 'explicit' })).toContain('Fix @auth.ts')
  expect(mock.requests[1]!.body.model).toBe('explicit')
  expect(JSON.stringify(mock.requests[1]!.body.messages)).not.toContain('refresh handler')
  const active = spyOn(ProviderService.prototype, 'listProviders').mockResolvedValue({
    providers: [saved], activeId: saved.id, providerOrder: [saved.id],
  })
  restores.push(() => active.mockRestore())
  await optimizeNewDraft('default model', signal())
  expect(mock.requests[2]!.body.model).toBe('main-fixture')
  expect(mock.requests.every(request => !request.body.tools?.length)).toBe(true)
})

test('a real SDK socket can optimize during main tool approval, with shared context and a private thinking stream', async () => {
  const sessionId = crypto.randomUUID()
  const requests: MockRequest[] = []
  const runtime = conversationService
  const bridge = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req, server) {
      const url = new URL(req.url)
      if (url.pathname === '/sdk/' + sessionId && runtime.authorizeSdkConnection(sessionId, url.searchParams.get('token'))) {
        if (server.upgrade(req)) return
      }
      if (url.pathname !== '/v1/messages' || req.method !== 'POST') return new Response(null, { status: 404 })
      const body = await req.json() as MockRequest
      requests.push(body)
      const draft = JSON.stringify(body.messages?.at(-1)).includes('user_draft')
      const events: { type: string; [key: string]: unknown }[] = [{ type: 'message_start', message: {
        type: 'message', role: 'assistant', id: 'msg_' + requests.length, model: body.model,
        content: [], usage: { input_tokens: 20, output_tokens: 0 }, stop_reason: null, stop_sequence: null,
      } }]
      function block(index: number, content_block: object, delta: object) {
        events.push({ type: 'content_block_start', index, content_block },
          { type: 'content_block_delta', index, delta }, { type: 'content_block_stop', index })
      }
      if (draft) {
        block(0, { type: 'thinking', thinking: '' }, { type: 'thinking_delta', thinking: 'private deliberation' })
        block(1, { type: 'text', text: '' }, { type: 'text_delta', text: 'Optimized prompt: Verify the login refresh.' })
      } else {
        block(0, { type: 'tool_use', id: 'main_tool', name: 'Bash', input: {} },
          { type: 'input_json_delta', partial_json: JSON.stringify({ command: 'mkdir approval-required' }) })
      }
      events.push({ type: 'message_delta', delta: { stop_reason: draft ? 'end_turn' : 'tool_use', stop_sequence: null },
        usage: { output_tokens: 12 } }, { type: 'message_stop' })
      const stream = events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
      return new Response(stream.join(''), { headers: { 'Content-Type': 'text/event-stream' } })
    },
    websocket: {
      open(socket) { runtime.attachSdkConnection(sessionId, socket) },
      message(_socket, payload) { runtime.handleSdkPayload(sessionId, String(payload)) },
      close(socket) { runtime.detachSdkConnection(sessionId, socket) },
    },
  })
  try {
    Object.assign(process.env, {
      CI: '1', NODE_ENV: 'production', GIT_CEILING_DIRECTORIES: home,
      CLAUDE_CODE_SIMPLE: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_TELEMETRY: '1',
      DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_MAX_RETRIES: '0', CLAUDE_STREAM_TRANSIENT_RETRY_MAX: '0',
    })
    const saved = await provider(bridge.url.origin)
    await runtime.startSession(sessionId, home, 'ws://127.0.0.1:' + bridge.port + '/sdk/' + sessionId + '?token=fixture', {
      cliRuntimeId: 'bundled', providerId: saved.id, model: 'claude-sonnet-4-5', permissionMode: 'default',
    })
    expect(await runtime.sendMessage(sessionId, 'Inspect @login.ts')).toBe(true)
    const deadline = Date.now() + 6000
    while (!runtime.getPendingPermissionRequests(sessionId).length && Date.now() < deadline && requests.length < 2) {
      await Bun.sleep(10)
    }
    const pending = runtime.getPendingPermissionRequests(sessionId)
    expect(pending).toMatchObject([{ toolName: 'Bash', toolUseId: 'main_tool' }])
    const file = (await sessionService.findSessionFile(sessionId))!.filePath
    const before = await readFile(file, 'utf8')
    const result = await optimizeSessionDraft(sessionId, 'improve that', AbortSignal.timeout(5000))
    expect(result).toBe('Verify the login refresh.')
    expect(requests).toHaveLength(2)
    expect(requests[1]!.tools).toEqual(requests[0]!.tools)
    // The request-body checksum is filled in after the shared prefix has been built.
    const prefix = (request: MockRequest) => JSON.stringify(request.system).replace(/\bcch=[0-9a-f]{5};/, 'cch=00000;')
    expect(prefix(requests[1]!)).toBe(prefix(requests[0]!))
    const context = JSON.stringify(requests[1]!.messages)
    expect(context).toContain('Inspect @login.ts')
    expect(context).toContain('"tool_use_id":"main_tool"')
    expect(context).toContain('improve that')
    expect(runtime.getPendingPermissionRequests(sessionId)).toEqual(pending)
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(JSON.stringify(runtime.getRecentSdkMessages(sessionId))).not.toMatch(/private deliberation|Verify the login refresh/)
  } finally {
    await runtime.stopSessionAndWait(sessionId, 1500)
    await bridge.stop(true)
  }
}, 20_000)

test.each([[401, 401], [429, 429], [503, 502]] as const)('maps provider HTTP %i and never switches executor', async (status, expected) => {
  mock = startMockLlmServer(() => ({ kind: 'error', status, errorType: 'upstream_error', message: 'private' }))
  const saved = await provider(mock.url)
  await expect(optimizeNewDraft('fix', signal(), { providerId: saved.id })).rejects.toMatchObject({ statusCode: expected })
  expect(mock.requests).toHaveLength(1)
})

test('an empty saved provider response fails without switching to the official CLI', async () => {
  mock = startMockLlmServer(() => ({
    kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: '<think>no answer</think>' }],
  }))
  const saved = await provider(mock.url)
  await expect(optimizeNewDraft('fix', signal(), { providerId: saved.id })).rejects.toMatchObject({
    statusCode: 502, code: 'PROMPT_OPTIMIZE_EMPTY',
  })
  expect(mock.requests).toHaveLength(1)
})

test.each(['refusal', 'max_tokens', 'tool_use'])('an incomplete official result fails once (%s)', async stop_reason => {
  const fixture = join(home, 'fixture.ts')
  const result = { type: 'result', subtype: 'success', stop_reason, result: 'partial' }
  await writeFile(fixture, 'console.log(' + JSON.stringify(JSON.stringify(result)) + ')')
  const prepare = spyOn(conversationService, 'preparePromptOptimizeCli').mockResolvedValue({
    command: [process.execPath, '--no-env-file', fixture], env: {},
  })
  restores.push(() => prepare.mockRestore())
  await expect(optimizeNewDraft('revise', signal(), { providerId: null })).rejects.toMatchObject({ statusCode: 502 })
  expect(prepare).toHaveBeenCalledTimes(1)
})

test('cancelling the one-shot official process releases its private directory and never replays', async () => {
  const fixture = join(home, 'waiting.ts')
  const marker = join(home, 'started.json')
  await writeFile(fixture, [
    "import { rename } from 'node:fs/promises'",
    "const request = await Bun.stdin.text()",
    "const disabled = process.env.CLAUDE_CODE_DISABLE_ATTACHMENTS",
    // The parent treats existence as readiness, so publish only the complete JSON.
    "const marker = process.env.MARKER!",
    "await Bun.write(marker + '.tmp', JSON.stringify({ cwd: process.cwd(), args: process.argv, request, disabled }))",
    "await rename(marker + '.tmp', marker)",
    "setInterval(() => {}, 1000)",
  ].join('\n'))
  const prepare = spyOn(conversationService, 'preparePromptOptimizeCli').mockResolvedValue({
    command: [process.execPath, '--no-env-file', fixture], env: { MARKER: marker },
  })
  restores.push(() => prepare.mockRestore())
  const controller = new AbortController()
  const pending = optimizeNewDraft('private draft', controller.signal, { providerId: null }).catch(error => error)
  const deadline = Date.now() + 3500
  try {
    while (!await Bun.file(marker).exists() && Date.now() < deadline) await Bun.sleep(10)
    const { cwd, args, request, disabled } = await Bun.file(marker).json()
    expect(request).toContain('private draft')
    expect(args.join(' ')).not.toContain('private draft')
    expect(cwd.startsWith(process.env.CLAUDE_CONFIG_DIR!)).toBe(true)
    expect(disabled).toBe('1')
    controller.abort()
    expect(await pending).toMatchObject({ statusCode: 499 })
    while (Date.now() < deadline) {
      if (await readdir(cwd).catch(() => null) === null) break
      await Bun.sleep(10)
    }
    expect(await readdir(cwd).catch(error => error.code)).toBe('ENOENT')
    expect(prepare).toHaveBeenCalledTimes(1)
  } finally {
    controller.abort()
    await pending
  }
})

test('official choice runs one real isolated CLI against the loopback fixture for new and inactive drafts', async () => {
  mock = startMockLlmServer(() => ({
    kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: '优化后的提示词：检查刷新逻辑' }],
  }))
  const prepare = spyOn(conversationService, 'preparePromptOptimizeCli').mockResolvedValue({
    command: [resolve('bin/agentmates'), '--bare'],
    env: { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: 'fixture', NODE_ENV: 'production', CI: '1' },
  })
  const active = spyOn(ProviderService.prototype, 'listProviders').mockRejectedValue(new Error('do not follow global selection'))
  restores.push(() => prepare.mockRestore(), () => active.mockRestore())
  expect(await optimizeNewDraft('/clear 改进', signal(), { providerId: null, modelId: 'claude-sonnet-4-5' })).toBe('检查刷新逻辑')
  const id = crypto.randomUUID()
  const previous = await history(id, null)
  expect(await optimizeSessionDraft(id, '改进', signal())).toBe('检查刷新逻辑')
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(active).not.toHaveBeenCalled()
  expect(mock.requests).toHaveLength(2)
  expect(mock.requests[0]!.body.model).toBe('claude-sonnet-4-5')
  expect(JSON.stringify(mock.requests[0]!.body.messages)).toContain('/clear 改进')
  expect(JSON.stringify(mock.requests[1]!.body.messages)).toContain('context from auth.ts')
  expect(mock.requests.every(request => !request.body.tools?.length)).toBe(true)
  expect(await readFile(previous.path, 'utf8')).toBe(previous.bytes)
  expect(await readdir(join(process.env.CLAUDE_CONFIG_DIR!, 'projects', '-tmp-fixture'))).toEqual([id + '.jsonl'])
}, 20_000)
