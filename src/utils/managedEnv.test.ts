import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'

import { applyConfigEnvironmentVariables, applySafeConfigEnvironmentVariables } from './managedEnv.js'
import { deleteEnvWithLegacy, envNamesWithLegacy, readLegacyProductEnv } from '../shared/brandCompatibility.js'

let tmpDir: string
const originalEnv = {
  ECHOFLOW_AGENT_TEAMS_ENABLED: readLegacyProductEnv('AGENT_TEAMS_ENABLED'),
  ECHOFLOW_AGENT_TEAMS_DEFAULT: readLegacyProductEnv('AGENT_TEAMS_DEFAULT'),
  CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST,
  ECHOFLOW_LOCAL_ACCESS_TOKEN: readLegacyProductEnv('LOCAL_ACCESS_TOKEN'),
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
  ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
  ECHOFLOW_IMAGE_PROVIDER_KIND: readLegacyProductEnv('IMAGE_PROVIDER_KIND'),
  ECHOFLOW_IMAGE_PROVIDER_ID: readLegacyProductEnv('IMAGE_PROVIDER_ID'),
  ECHOFLOW_IMAGE_MODEL: readLegacyProductEnv('IMAGE_MODEL'),
  ECHOFLOW_IMAGE_PROTOCOL: readLegacyProductEnv('IMAGE_PROTOCOL'),
  CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: process.env.CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS,
}

function restoreEnv(key: keyof typeof originalEnv): void {
  const value = originalEnv[key]
  const legacyMatch = /^ECHOFLOW_(.+)$/.exec(key)
  const keys = legacyMatch ? envNamesWithLegacy(legacyMatch[1]!) : [key]
  for (const envKey of keys) delete process.env[envKey]
  if (value !== undefined) {
    process.env[key] = value
  }
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf-8')
}

describe('managedEnv', () => {
  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'managed-env-'))
    process.env.CLAUDE_CONFIG_DIR = tmpDir
    delete process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST
    deleteEnvWithLegacy(process.env, 'AGENT_TEAMS_ENABLED')
    deleteEnvWithLegacy(process.env, 'AGENT_TEAMS_DEFAULT')
    process.env.CLAUDE_CODE_ENTRYPOINT = 'sdk-cli'
    deleteEnvWithLegacy(process.env, 'LOCAL_ACCESS_TOKEN')
    delete process.env.ANTHROPIC_BASE_URL
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_AUTH_TOKEN
    delete process.env.ANTHROPIC_MODEL
    deleteEnvWithLegacy(process.env, 'IMAGE_PROVIDER_KIND')
    deleteEnvWithLegacy(process.env, 'IMAGE_PROVIDER_ID')
    deleteEnvWithLegacy(process.env, 'IMAGE_MODEL')
    deleteEnvWithLegacy(process.env, 'IMAGE_PROTOCOL')
    delete process.env.CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS
  })

  afterEach(async () => {
    await import('../server/proxy/standaloneProviderProxy.js')
      .then((mod) => mod.stopStandaloneProviderProxyForTests?.())
      .catch(() => {})
    await fs.rm(tmpDir, { recursive: true, force: true })
    restoreEnv('CLAUDE_CONFIG_DIR')
    restoreEnv('CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST')
    restoreEnv('ECHOFLOW_LOCAL_ACCESS_TOKEN')
    restoreEnv('ECHOFLOW_AGENT_TEAMS_ENABLED')
    restoreEnv('ECHOFLOW_AGENT_TEAMS_DEFAULT')
    restoreEnv('CLAUDE_CODE_ENTRYPOINT')
    restoreEnv('ANTHROPIC_BASE_URL')
    restoreEnv('ANTHROPIC_API_KEY')
    restoreEnv('ANTHROPIC_AUTH_TOKEN')
    restoreEnv('ANTHROPIC_MODEL')
    restoreEnv('ECHOFLOW_IMAGE_PROVIDER_KIND')
    restoreEnv('ECHOFLOW_IMAGE_PROVIDER_ID')
    restoreEnv('ECHOFLOW_IMAGE_MODEL')
    restoreEnv('ECHOFLOW_IMAGE_PROTOCOL')
    restoreEnv('CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS')
  })

  test.each(['0', '1', undefined])('protects the General team preference %j through settings application', async (enabled) => {
    await writeJson(path.join(tmpDir, 'echoflow-code', 'settings.json'), {
      env: {
        ECHOFLOW_AGENT_TEAMS_ENABLED: enabled === '1' ? '0' : '1',
        ECHOFLOW_AGENT_TEAMS_DEFAULT: '0',
      },
    })
    if (enabled !== undefined) process.env.ECHOFLOW_AGENT_TEAMS_ENABLED = enabled
    process.env.ECHOFLOW_AGENT_TEAMS_DEFAULT = '1'

    // OAuth and cron sessions can use sdk-cli without host-owned provider routing.
    // Both the pre-trust and post-trust settings paths must preserve the choice.
    applySafeConfigEnvironmentVariables()
    expect(readLegacyProductEnv('AGENT_TEAMS_ENABLED')).toBe(enabled)
    expect(readLegacyProductEnv('AGENT_TEAMS_DEFAULT')).toBe('1')
    applyConfigEnvironmentVariables()
    expect(readLegacyProductEnv('AGENT_TEAMS_ENABLED')).toBe(enabled)
    expect(readLegacyProductEnv('AGENT_TEAMS_DEFAULT')).toBe('1')
  })

  test('starts a standalone provider proxy for CLI-only OpenAI-compatible providers', async () => {
    await writeJson(path.join(tmpDir, 'echoflow-code', 'providers.json'), {
      activeId: 'agnes-provider',
      providers: [
        {
          id: 'agnes-provider',
          presetId: 'custom',
          name: 'Agnes',
          apiKey: 'sk-agnes',
          authStrategy: 'api_key',
          baseUrl: 'https://apihub.agnes-ai.com',
          apiFormat: 'openai_chat',
          models: {
            main: 'agnes-2.0-flash',
            haiku: 'agnes-2.0-flash',
            sonnet: 'agnes-2.0-flash',
            opus: 'agnes-2.0-flash',
          },
        },
      ],
    })

    applySafeConfigEnvironmentVariables()

    const baseUrl = new URL(process.env.ANTHROPIC_BASE_URL!)
    expect(baseUrl.hostname).toBe('127.0.0.1')
    expect(baseUrl.port).not.toBe('3456')
    expect(baseUrl.pathname).toBe('/proxy')

    const health = await fetch(new URL('/health', baseUrl.origin))
    expect(health.status).toBe(200)
  })

  test('does not let settings replace host-owned provider routing credentials', async () => {
    await writeJson(path.join(tmpDir, 'echoflow-code', 'settings.json'), {
      env: {
        CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '0',
        ECHOFLOW_LOCAL_ACCESS_TOKEN: 'stale-settings-token',
        ECHOFLOW_IMAGE_PROVIDER_KIND: 'openai_oauth',
        ECHOFLOW_IMAGE_PROVIDER_ID: 'openai-official',
        ECHOFLOW_IMAGE_MODEL: 'gpt-image-2',
        ECHOFLOW_IMAGE_PROTOCOL: 'gemini_native',
        CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: '32000',
      },
    })
    process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = '1'
    process.env.ECHOFLOW_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    process.env.ECHOFLOW_IMAGE_PROVIDER_KIND = 'grok_oauth'
    process.env.ECHOFLOW_IMAGE_PROVIDER_ID = 'grok-official'
    process.env.ECHOFLOW_IMAGE_MODEL = 'grok-imagine-image-quality'
    process.env.ECHOFLOW_IMAGE_PROTOCOL = 'xai_images'
    process.env.CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS = '96000'

    applySafeConfigEnvironmentVariables()

    expect(process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBe('1')
    expect(readLegacyProductEnv('LOCAL_ACCESS_TOKEN')).toBe('desktop-local-secret')
    expect(readLegacyProductEnv('IMAGE_PROVIDER_KIND')).toBe('grok_oauth')
    expect(readLegacyProductEnv('IMAGE_PROVIDER_ID')).toBe('grok-official')
    expect(readLegacyProductEnv('IMAGE_MODEL')).toBe('grok-imagine-image-quality')
    expect(readLegacyProductEnv('IMAGE_PROTOCOL')).toBe('xai_images')
    expect(process.env.CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS).toBe('96000')
    applyConfigEnvironmentVariables()
    expect(readLegacyProductEnv('IMAGE_PROTOCOL')).toBe('xai_images')
  })
})
