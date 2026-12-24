import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'

const originalEnv = { ...process.env }
const originalCwd = process.cwd()
const globals = globalThis as typeof globalThis & { MACRO?: { BUILD_TIME: string } }
const originalMacro = globals.MACRO
let sandbox: string
let fast: typeof import('./fastMode.js')
let state: typeof import('../bootstrap/state.js')
let resetSettingsCache: typeof import('./settings/settingsCache.js').resetSettingsCache
let originalFlags: Record<string, unknown> | null
let originalInteractive: boolean

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'claude-fast-mode-'))
  globals.MACRO ??= { BUILD_TIME: '' }
  process.chdir(sandbox)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, createSandboxedTestEnvironment(sandbox, {
    NODE_ENV: 'production',
    ANTHROPIC_API_KEY: 'offline-fixture',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_FAST_MODE: '0',
    CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
    CLAUDE_CODE_MAX_RETRIES: '1',
  }, originalEnv))
  state = await import('../bootstrap/state.js')
  originalFlags = state.getFlagSettingsInline()
  originalInteractive = state.getIsInteractive()
  state.setIsInteractive(false)
  state.setFlagSettingsInline({ fastMode: true })
  resetSettingsCache = (await import('./settings/settingsCache.js')).resetSettingsCache
  resetSettingsCache()
  const { enableConfigs } = await import('./config.js')
  enableConfigs()
  fast = await import('./fastMode.js')
})

afterEach(() => {
  delete process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  delete process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT
  delete process.env.CLAUDE_CODE_USE_VERTEX
  process.env.CLAUDE_CODE_DISABLE_FAST_MODE = '0'
  state.setFlagSettingsInline({ fastMode: true })
  resetSettingsCache()
  fast.clearFastModeCooldown()
  state.clearBetaHeaderLatches()
})

afterAll(async () => {
  if (!originalMacro) delete globals.MACRO
  state.setFlagSettingsInline(originalFlags)
  state.setIsInteractive(originalInteractive)
  resetSettingsCache()
  process.chdir(originalCwd)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  await rm(sandbox, { recursive: true, force: true })
})

test('Fast accepts resolved Opus 4.8 and legacy 4.6 IDs without matching other versions', () => {
  for (const model of ['claude-opus-4-6', 'opus-4-6', 'us.anthropic.claude-opus-4-6-v1:0',
    'claude-opus-4-8', 'CLAUDE-OPUS-4-8[1M]', 'anthropic/claude-opus-4-8-20260101']) {
    expect(fast.isFastModeSupportedByModel(model), model).toBe(true)
  }
  for (const model of ['claude-sonnet-4-6', 'claude-opus-4-7', 'claude-opus-4-60',
    'claude-opus-4-80', 'claude-opus-5-5', 'notopus-4-8']) {
    expect(fast.isFastModeSupportedByModel(model), model).toBe(false)
  }
})

test('Fast switches to 4.8 when the generic opus alias has moved on, preserving supported overrides', async () => {
  const { parseUserSpecifiedModel } = await import('./model/model.js')
  expect(parseUserSpecifiedModel(fast.getFastModeModel())).toBe('claude-opus-4-8[1m]')
  process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT = '1'
  expect(parseUserSpecifiedModel(fast.getFastModeModel())).toBe('claude-opus-4-8')
  for (const id of ['claude-opus-4-6', 'claude-opus-4-8']) {
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = id
    expect(fast.getFastModeModel()).toBe('opus')
    expect(fast.isFastModeSupportedByModel(null)).toBe(true)
    expect(fast.getInitialFastModeSetting('opus')).toBe(true)
  }
})

test('model support still requires SDK opt-in, a supported provider and the global switch', () => {
  const model = 'claude-opus-4-8'
  state.setFlagSettingsInline(null)
  resetSettingsCache()
  expect(fast.getFastModeUnavailableReason()).toContain('Agent SDK')
  state.setFlagSettingsInline({ fastMode: true, fastModePerSessionOptIn: true })
  resetSettingsCache()
  expect(fast.getInitialFastModeSetting(model)).toBe(false)
  process.env.CLAUDE_CODE_USE_VERTEX = '1'
  expect(fast.getFastModeUnavailableReason()).toContain('Vertex')
  delete process.env.CLAUDE_CODE_USE_VERTEX
  process.env.CLAUDE_CODE_DISABLE_FAST_MODE = '1'
  expect(fast.isFastModeSupportedByModel(model)).toBe(false)
  expect(fast.isFastModeSupportedByModel('opus-4-6')).toBe(false)
})

async function send(model: string, fastMode: boolean, retryAfter?: string) {
  const { queryModelWithoutStreaming } = await import('../services/api/claude.js')
  const { getEmptyToolPermissionContext } = await import('../Tool.js')
  const { createUserMessage } = await import('./messages.js')
  const { asSystemPrompt } = await import('./systemPromptType.js')
  const requests: { model: string, speed?: string, beta: string | null }[] = []
  const reply = await queryModelWithoutStreaming({
    messages: [createUserMessage({ content: 'fixture' })],
    systemPrompt: asSystemPrompt([]), thinkingConfig: { type: 'disabled' }, tools: [],
    signal: AbortSignal.timeout(5000),
    options: {
      model, fastMode, querySource: 'repl_main_thread', agents: [], isNonInteractiveSession: true,
      hasAppendSystemPrompt: false, mcpTools: [], getToolPermissionContext: async () => getEmptyToolPermissionContext(),
      fetchOverride: async (_input, init) => {
        const body = JSON.parse(String(init?.body))
        const beta = new Headers(init?.headers).get('anthropic-beta')
        requests.push({ model: body.model, speed: body.speed, beta })
        if (retryAfter && requests.length === 1 && body.speed === 'fast') {
          return Response.json({ type: 'error', error: { type: 'rate_limit_error', message: 'limit' } },
            { status: 429, headers: { 'retry-after': retryAfter } })
        }
        const events = [
          { type: 'message_start', message: { id: 'msg_fast', type: 'message', role: 'assistant',
            model: body.model, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
          { type: 'message_stop' },
        ]
        return new Response(events.map(event =>
          `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } })
      },
    },
  })
  expect(reply.message.stop_reason, JSON.stringify(reply.message.content)).toBe('end_turn')
  return requests
}

test('4.6 keeps fast speed for a short 429, then user opt-out and unsupported models omit speed', async () => {
  expect(fast.getFastModeUnavailableReason()).toBeNull()
  const requests = await send('claude-opus-4-6[1m]', true, '0')
  expect(requests.map(r => r.speed)).toEqual(['fast', 'fast'])
  expect(fast.isFastModeCooldown()).toBe(false)
  expect((await send('claude-opus-4-6', false)).map(r => r.speed)).toEqual([undefined])
  expect((await send('claude-sonnet-4-6', true)).map(r => r.speed)).toEqual([undefined])
})

test('4.8 sends fast speed, then a long 429 suppresses speed on retry and during cooldown', async () => {
  expect(fast.getFastModeUnavailableReason()).toBeNull()
  const requests = await send('claude-opus-4-8[1m]', true, '20')
  expect(requests.map(r => [r.model, r.speed])).toEqual([
    ['claude-opus-4-8', 'fast'], ['claude-opus-4-8', undefined],
  ])
  for (const request of requests) expect(request.beta).toContain('fast-mode-')
  expect(fast.getFastModeRuntimeState()).toMatchObject({ status: 'cooldown', reason: 'rate_limit' })
  expect((await send('claude-opus-4-8', true)).map(r => r.speed)).toEqual([undefined])
})
