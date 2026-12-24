import { expect, spyOn, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { startMockLlmServer } from '../../../scripts/quality-gate/mock-llm/server.js'
import { createQualityGateSandbox } from '../../../scripts/quality-gate/sandbox.js'

function replaceEnvironment(env: NodeJS.ProcessEnv) {
  for (const name of Object.keys(process.env)) delete process.env[name]
  Object.assign(process.env, env)
}

test('HTTP draft assist respects access, provider selection and live or stopped session context without appending a turn', async () => {
  const original = { ...process.env }
  const guard = await mkdtemp(join(tmpdir(), 'draft-guard-'))
  const source = createSandboxedTestEnvironment(guard)
  const sandbox = createQualityGateSandbox({
    label: 'draft-http', seedProviders: false, source, sourceConfigDir: source.CLAUDE_CONFIG_DIR,
    envOverrides: {
      NODE_ENV: 'test', CI: '1', ECHOFLOW_LOCAL_ACCESS_TOKEN: 'draft-fixture', CLAUDE_CODE_SIMPLE: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0', CLAUDE_CODE_MAX_RETRIES: '0',
      CLAUDE_STREAM_TRANSIENT_RETRY_MAX: '0', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
    },
  })
  try {
    replaceEnvironment({ ...sandbox.env, GIT_CEILING_DIRECTORIES: sandbox.home })
    const { startServer, stopServerRuntimeForShutdown } = await import('../serverRuntime.js')
    const { conversationService: runtime } = await import('../services/conversationService.js')
    const { sessionService } = await import('../services/sessionService.js')
    const { ProviderService } = await import('../services/providerService.js')
    const mock = startMockLlmServer(request => ({
      kind: 'message', stopReason: 'end_turn', chunkDelayMs: 20,
      content: [{ type: 'text', text: JSON.stringify(request.messages?.at(-1)).includes('user_draft')
        ? 'Optimized prompt: revise login' : 'context for login' }],
    }))
    const server = startServer(0, '127.0.0.1')
    const base = 'http://127.0.0.1:' + server.port + '/api/sessions/'
    const auth = { Authorization: 'Bearer draft-fixture' }
    const post = (path: string, body: object, authorized = true) => fetch(base + path + 'optimize-draft', {
      method: 'POST', signal: AbortSignal.timeout(10_000), body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(authorized ? auth : {}) },
    })
    const check = async (response: Response) => {
      const result = await response.json()
      expect(response.status, JSON.stringify(result)).toBe(200)
      expect(result).toEqual({ text: 'revise login' })
      expect(response.headers.get('cache-control')).toBe('no-store')
    }
    const official = spyOn(runtime, 'preparePromptOptimizeCli').mockResolvedValue({
      command: [resolve('bin/agentmates'), '--bare'],
      env: { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: 'fixture', NODE_ENV: 'production', CI: '1' },
    })
    try {
      const { sessionId: id } = await sessionService.createSession(sandbox.home)
      const route = id + '/'
      const saved = await new ProviderService().addProvider({
        presetId: 'custom', name: 'offline fixture', baseUrl: mock.url, apiKey: 'fixture',
        apiFormat: 'anthropic', authStrategy: 'api_key',
        models: { main: 'claude-sonnet-4-5', sonnet: 'claude-sonnet-4-5', haiku: 'h', opus: 'o' },
      })
      const liveUsage = async () => {
        const response = await fetch(base + route + 'inspection?includeContext=0&usageOnly=1', {
          headers: auth, signal: AbortSignal.timeout(5000),
        })
        expect(response.status).toBe(200)
        const result = await response.json() as { usage: Record<string, unknown> }
        return result.usage
      }
      expect((await post('', { text: 'test', providerId: saved.id }, false)).status).toBe(403)
      expect((await post('', { text: ' ', providerId: saved.id })).status).toBe(400)
      expect((await post(route, { text: 'try provider change', providerId: 'other' })).status).toBe(400)
      expect((await post(route, { text: 'try model change', modelId: 'other' })).status).toBe(400)
      expect(mock.requests).toHaveLength(0)
      await check(await post('', { text: 'first', providerId: saved.id, modelId: 'explicit' }))
      expect(mock.requests[0]!.body.model).toBe('explicit')

      // Only the real CLI child needs production stream handling instead of test VCR.
      process.env.NODE_ENV = 'production'
      try {
        await runtime.startSession(id, sandbox.home, 'ws://127.0.0.1:' + server.port + '/sdk/' + id + '?token=' + crypto.randomUUID(), {
          cliRuntimeId: 'bundled', providerId: saved.id, model: 'claude-sonnet-4-5',
        })
      } finally {
        process.env.NODE_ENV = 'test'
      }
      const turn = Promise.withResolvers<Record<string, unknown>>()
      const finish = (message: Record<string, unknown>) => {
        if (message.type === 'result') turn.resolve(message)
      }
      runtime.onOutput(id, finish)
      const timeout = setTimeout(() => turn.reject(new Error('No main CLI result')), 10_000)
      try {
        expect(await runtime.sendMessage(id, 'Review login behavior')).toBe(true)
        expect(await turn.promise).toMatchObject({ is_error: false, result: 'context for login', ttft_count: 1 })
      } finally {
        clearTimeout(timeout)
        runtime.removeOutputCallback(id, finish)
      }
      const file = await sessionService.findSessionFile(id)
      if (!file) throw new Error('Missing CLI transcript')
      const before = await readFile(file.filePath, 'utf8')
      const usage = await liveUsage()
      expect(usage).toMatchObject({ source: 'current_process', totalTtftCount: 1 })
      await check(await post(route, { text: 'improve it' }))
      expect(await readFile(file.filePath, 'utf8')).toBe(before)
      expect(await liveUsage()).toMatchObject({
        totalTtftCount: 1, totalTtftDuration: usage.totalTtftDuration,
        lastTtftDuration: usage.lastTtftDuration, totalDecodeDuration: usage.totalDecodeDuration,
      })
      expect(JSON.stringify(mock.requests[2]!.body.messages)).toContain('context for login')

      await runtime.stopSessionAndWait(id, 1800)
      const stopped = await readFile(file.filePath, 'utf8')
      expect((await sessionService.getSessionLaunchInfo(id))?.runtimeProviderId).toBe(saved.id)
      await check(await post(route, { text: 'after stop' }))
      expect(await readFile(file.filePath, 'utf8')).toBe(stopped)
      expect(JSON.stringify(mock.requests[3]!.body.messages)).toContain('context for login')
      expect(official).not.toHaveBeenCalled()
      await check(await post('', { text: 'new official draft', providerId: null, modelId: 'claude-sonnet-4-5' }))
      expect(official).toHaveBeenCalledTimes(1)
      expect(mock.requests[4]!.body.tools ?? []).toHaveLength(0)
      expect(mock.requests.map(request => request.stream)).toEqual([false, true, true, false, true])
    } finally {
      official.mockRestore()
      await server.stop(true)
      await stopServerRuntimeForShutdown()
      await mock.stop()
      expect(sandbox.detectUserStateMutations()).toEqual([])
    }
  } finally {
    replaceEnvironment(original)
    sandbox.cleanup()
    await rm(guard, { recursive: true, force: true })
  }
}, 35_000)
