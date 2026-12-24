import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync } from 'fs'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { createQualityGateSandbox } from '../../../scripts/quality-gate/sandbox.js'
import { startMockLlmServer } from '../../../scripts/quality-gate/mock-llm/server.js'
import { executeEffort } from '../../commands/effort/effort.js'
import { resetSettingsCache } from '../settings/settingsCache.js'
import { modelSupportsXHighEffort } from '../effort.js'
import { canEnableUltracode } from './ultracode.js'

/**
 * A model the capability table accepts in this environment.
 *
 * `modelSupportsXHighEffort` is gated on provider trust, so hardcoding a name
 * makes the test depend on the developer's provider config rather than on
 * ultracode's own logic.
 */
const XHIGH_MODEL = ['claude-opus-4-7', 'claude-sonnet-5', 'claude-fable-5'].find(
  modelSupportsXHighEffort,
)

let home: string
let configDir: string
const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
const originalEffortEnv = process.env.CLAUDE_CODE_EFFORT_LEVEL

async function writeSettings(value: Record<string, unknown>): Promise<void> {
  await writeFile(join(configDir, 'settings.json'), JSON.stringify(value), 'utf8')
  resetSettingsCache()
}

describe('ultracode', () => {
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'wf-ultracode-'))
    configDir = join(home, 'claude')
    mkdirSync(configDir, { recursive: true })
    process.env.CLAUDE_CONFIG_DIR = configDir
    delete process.env.CLAUDE_CODE_EFFORT_LEVEL
    await writeSettings({})
  })

  afterEach(async () => {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    if (originalEffortEnv === undefined) delete process.env.CLAUDE_CODE_EFFORT_LEVEL
    else process.env.CLAUDE_CODE_EFFORT_LEVEL = originalEffortEnv
    resetSettingsCache()
    await rm(home, { recursive: true, force: true })
  })

  test('requires an xhigh-capable model', () => {
    const refused = canEnableUltracode('deepseek-v4-flash')
    expect(refused.ok).toBe(false)
    if (refused.ok === true) return
    expect(refused.reason).toBe('model')
  })

  test('requires workflows to be enabled', async () => {
    await writeSettings({ disableWorkflows: true })
    const refused = canEnableUltracode(XHIGH_MODEL ?? 'claude-opus-4-7')
    expect(refused.ok).toBe(false)
    if (refused.ok === true) return
    // The workflow gate is checked before the model gate, so this reason holds
    // whether or not the capability table trusts the model here.
    expect(refused.reason).toBe('workflows-disabled')
  })

  test('/effort ultracode resolves to xhigh plus the session flag', () => {
    if (!XHIGH_MODEL) {
      // No xhigh-capable model is trusted in this environment; the refusal
      // path is covered above and asserting here would test the provider
      // config, not ultracode.
      expect(canEnableUltracode('claude-opus-4-7').ok).toBe(false)
      return
    }
    const result = executeEffort('ultracode', XHIGH_MODEL)
    expect(result.effortUpdate).toEqual({ value: 'xhigh', ultracode: true })
    expect(result.message).toContain('this session only')
  })

  test('/effort ultracode explains itself when the model cannot do xhigh', () => {
    const result = executeEffort('ultracode', 'deepseek-v4-flash')
    expect(result.effortUpdate).toBeUndefined()
    expect(result.message).toContain("doesn't support")
  })

  test('/effort ultracode is refused when workflows are off', async () => {
    await writeSettings({ enableWorkflows: false })
    const result = executeEffort('ultracode', XHIGH_MODEL ?? 'claude-opus-4-7')
    expect(result.effortUpdate).toBeUndefined()
    expect(result.message).toContain('dynamic workflows enabled')
  })

  test('an ordinary level never sets the flag', () => {
    const result = executeEffort('high', XHIGH_MODEL ?? 'claude-opus-4-7')
    expect(result.effortUpdate?.ultracode).toBeUndefined()
  })
})

describe('CLI fast and ultracode requests', () => {
  const model = 'claude-opus-4-8'
  const root = join(import.meta.dir, '../../..')

  test('desktop SDK opt-in is scoped to one user turn, even beside a synthetic input', async () => {
    const sandbox = createQualityGateSandbox({ label: 'sdk-ultracode', seedProviders: false })
    const requests: Array<{ output_config?: { effort?: string }; messages?: unknown }> = []
    const upstream = startMockLlmServer(request => {
      if (request.tools?.some(tool => tool.name === 'Read')) requests.push(request)
      return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'done' }] }
    })
    try {
      const child = Bun.spawn([
        process.execPath, '--no-env-file', '--preload', join(root, 'preload.ts'), join(root, 'src/entrypoints/cli.tsx'),
        '--print', '--model', model, '--effort', 'high', '--verbose',
        '--input-format', 'stream-json', '--output-format', 'stream-json',
      ], {
        cwd: sandbox.home, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
        env: {
          ...sandbox.env, CALLER_DIR: sandbox.home, ECHOFLOW_SKIP_DOTENV: '1', DISABLE_AUTOUPDATER: '1',
          ECHOFLOW_SESSION_ID: crypto.randomUUID(), ANTHROPIC_BASE_URL: upstream.url, ANTHROPIC_API_KEY: 'mock-api-key',
          ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: 'effort,xhigh_effort',
          CLAUDE_CODE_DISABLE_WORKFLOWS: '0', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
      })
      const timer = setTimeout(() => child.kill(), 15_000)
      for (const [content, isSynthetic] of [['review the fixture', false], ['ultracode: forwarded notice', true]]) {
        child.stdin.write(JSON.stringify({
          type: 'user', message: { role: 'user', content }, parent_tool_use_id: null,
          uuid: crypto.randomUUID(), session_id: '', ultracode: true, isSynthetic,
        }) + '\n')
      }
      child.stdin.end()
      const [code, stderr] = await Promise.all([
        child.exited, new Response(child.stderr).text(), new Response(child.stdout).text(),
      ]).finally(() => clearTimeout(timer))
      expect(code, stderr).toBe(0)
      expect(requests.map(request => request.output_config?.effort)).toEqual(['xhigh', 'high'])
      expect(JSON.stringify(requests[0]!.messages)).toContain('Ultracode is on:')
      expect(JSON.stringify(requests[1]!.messages)).toContain('Ultracode is off')
      expect(sandbox.detectUserStateMutations()).toEqual([])
    } finally {
      await upstream.stop()
      sandbox.cleanup()
    }
  }, 20_000)

  test.each([
    { fast: false, ultra: false, denied: undefined },
    { fast: true, ultra: false, denied: undefined },
    { fast: false, ultra: true, denied: undefined },
    { fast: true, ultra: true, denied: undefined },
    { fast: true, ultra: true, denied: 'workflows' },
    { fast: false, ultra: true, denied: 'model' },
  ])('fast=$fast, ultracode=$ultra, restriction=$denied', async ({ fast, ultra, denied }) => {
    const sandbox = createQualityGateSandbox({ label: 'cli-modes', seedProviders: false })
    const cwd = join(sandbox.home, 'project')
    const file = join(cwd, 'fixture.txt')
    const requests: Array<{ speed?: string; output_config?: { effort?: string }; messages?: unknown }> = []
    const upstream = startMockLlmServer(request => {
      if (request.tools?.some(tool => tool.name === 'Read')) {
        requests.push(request)
        if (requests.length === 1) return {
          kind: 'message', stopReason: 'tool_use',
          content: [{ type: 'tool_use', id: 'read_fixture', name: 'Read', input: { file_path: file } }],
        }
      }
      return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'done' }] }
    })
    try {
      mkdirSync(cwd)
      await writeFile(file, 'read-result-42')
      const child = Bun.spawn([
        process.execPath, '--no-env-file', '--preload', join(root, 'preload.ts'), join(root, 'src/entrypoints/cli.tsx'),
        '--print', '--model', model, '--settings', JSON.stringify({ fastMode: fast }),
        '--effort', ultra ? 'ultracode' : 'high', '--allowedTools', 'Read', '--', 'Read the fixture.',
      ], {
        cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
        env: {
          ...sandbox.env, CALLER_DIR: cwd, ECHOFLOW_SKIP_DOTENV: '1', DISABLE_AUTOUPDATER: '1',
          ANTHROPIC_BASE_URL: upstream.url, ANTHROPIC_API_KEY: 'mock-api-key',
          ANTHROPIC_DEFAULT_OPUS_MODEL: model,
          ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: denied === 'model' ? 'effort' : 'effort,xhigh_effort',
          CLAUDE_CODE_DISABLE_WORKFLOWS: denied === 'workflows' ? '1' : '0',
          CLAUDE_CODE_DISABLE_FAST_MODE: '0', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
      })
      const timer = setTimeout(() => child.kill(), 15_000)
      const [code, stderr] = await Promise.all([
        child.exited, new Response(child.stderr).text(), new Response(child.stdout).text(),
      ]).finally(() => clearTimeout(timer))
      expect(sandbox.detectUserStateMutations()).toEqual([])
      if (denied) {
        expect(requests).toHaveLength(0)
        expect(code).toBe(1)
        expect(stderr).toContain(denied === 'model' ? "doesn't support" : 'dynamic workflows enabled')
        return
      }
      expect(code, stderr).toBe(0)
      expect(requests).toHaveLength(2)
      for (const request of requests) {
        expect(request.speed).toBe(fast ? 'fast' : undefined)
        expect(request.output_config?.effort).toBe(ultra ? 'xhigh' : 'high')
        expect(JSON.stringify(request.messages).includes('Ultracode is on:')).toBe(ultra)
      }
      expect(JSON.stringify(requests[1]!.messages)).toContain('read-result-42')
    } finally {
      await upstream.stop()
      sandbox.cleanup()
    }
  }, 20_000)
})
