import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { _setGlobalConfigCacheForTesting, enableConfigs, getGlobalConfig, getProjectPathForConfig } from '../../../utils/config.js'
import { getGlobalClaudeFile } from '../../../utils/env.js'
import { runWithCwdOverride } from '../../../utils/cwd.js'
import { MainStationContentClient } from '../mainStationContent/contentClient.js'
import {
  buildConnectorMcpConfig,
  getConnectorDetail,
  installConnector,
  parseConnectorManifest,
  type InstallDeps,
} from './connectors.js'
import { MainStationExtensionError } from './errors.js'

let tmpDir: string
let projectDir: string
let previousConfigDir: string | undefined
let previousNodeEnv: string | undefined
const originalFetch = globalThis.fetch

function clearConfigCaches() {
  getGlobalClaudeFile.cache.clear?.()
  getProjectPathForConfig.cache.clear?.()
  _setGlobalConfigCacheForTesting(null)
  enableConfigs()
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'connector-ext-test-'))
  projectDir = path.join(tmpDir, 'project')
  await fs.mkdir(path.join(projectDir, '.git'), { recursive: true })
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  previousNodeEnv = process.env.NODE_ENV
  process.env.CLAUDE_CONFIG_DIR = path.join(tmpDir, 'config')
  process.env.NODE_ENV = 'test'
  clearConfigCaches()
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  clearConfigCaches()
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = previousNodeEnv
  await fs.rm(tmpDir, { recursive: true, force: true })
})

function stubClient(bodyByPath: Record<string, unknown>) {
  const calls: Array<{ url: string; auth: string | null }> = []
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, auth: new Headers(init?.headers).get('authorization') })
    const parsed = new URL(url)
    const key = `${parsed.pathname}${parsed.search}`
    const found = bodyByPath[key] ?? bodyByPath[parsed.pathname]
    if (!found) return Response.json({ success: false }, { status: 404 })
    return Response.json({ success: true, data: found })
  }) as typeof fetch
  return { client: new MainStationContentClient(async () => 'sk-test-fixture', 'https://station.test'), calls }
}

describe('connector manifest conversion', () => {
  test('maps streamable-http to http and preserves Bearer space', () => {
    const parsed = parseConnectorManifest({
      name_zh: '搜索',
      connector_profile: {
        mcp_name: 'search-server',
        server_json: JSON.stringify({ url: 'https://mcp.example.com/mcp', transport: 'streamable-http', headers: { 'X-Existing': '1' } }),
        auth_json: JSON.stringify({ mode: 'token', key: 'Authorization', prefix: 'Bearer ', label: 'API Key' }),
      },
    })
    const built = buildConnectorMcpConfig(parsed.manifest, { tokenValue: 'secret-token' })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.transport).toBe('http')
    expect(built.config).toEqual({
      type: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: { 'X-Existing': '1', Authorization: 'Bearer secret-token' },
    })
  })

  test('maps type sse, type http, and stdio command/args/env', () => {
    const sse = buildConnectorMcpConfig(parseConnectorManifest({
      connector_profile: { mcp_name: 'sse-srv', server_json: { url: 'https://example.com/sse', transport: 'sse' }, auth_json: { mode: 'none' } },
    }).manifest)
    expect(sse.ok && sse.config).toEqual({ type: 'sse', url: 'https://example.com/sse' })

    const http = buildConnectorMcpConfig(parseConnectorManifest({
      connector_profile: { mcp_name: 'http-srv', server_json: { url: 'https://example.com/mcp', type: 'http' } },
    }).manifest)
    expect(http.ok && http.config.type).toBe('http')

    const stdio = buildConnectorMcpConfig(parseConnectorManifest({
      connector_profile: {
        mcp_name: 'local-srv',
        server_json: JSON.stringify({ command: 'npx', args: ['-y', '@example/mcp'] }),
        auth_json: { mode: 'token', key: 'API_TOKEN', prefix: 'tok-' },
      },
    }).manifest, { tokenValue: 'abc' })
    expect(stdio.ok && stdio.config).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@example/mcp'],
      env: { API_TOKEN: 'tok-abc' },
    })
  })

  test('rejects invalid JSON, invalid transport, missing auth.key and oauth install', () => {
    expect(() => parseConnectorManifest({ connector_profile: { mcp_name: 'bad', server_json: '{bad' } })).toThrow(MainStationExtensionError)
    const ws = buildConnectorMcpConfig({ mcpName: 'ws', server: { url: 'wss://example.com/ws', transport: 'websocket' }, auth: {} })
    expect(ws).toMatchObject({ ok: false, reason: 'unsupported_transport' })
    const missingKey = buildConnectorMcpConfig({ mcpName: 'tk', server: { url: 'https://example.com' }, auth: { mode: 'token' } }, { tokenValue: 'x' })
    expect(missingKey).toMatchObject({ ok: false, reason: 'bad_manifest' })
    const oauth = buildConnectorMcpConfig({ mcpName: 'oa', server: { url: 'https://example.com' }, auth: { mode: 'oauth' } })
    expect(oauth).toMatchObject({ ok: false, reason: 'unsupported_auth' })
    const prototypeKey = buildConnectorMcpConfig({ mcpName: '__proto__', server: { url: 'https://example.com' }, auth: {} })
    expect(prototypeKey).toMatchObject({ ok: false, reason: 'bad_manifest' })
  })

  test('detail preview redacts secrets and flags oauth and missing commands', async () => {
    const { client } = stubClient({
      '/api/desktop-content/catalog/connector/token-srv': {
        slug: 'token-srv',
        name_zh: '令牌连接器',
        connector_profile: {
          mcp_name: 'token_srv',
          server_json: { url: 'https://example.com/mcp', headers: { 'X-Custom': 'keep' } },
          auth_json: { mode: 'token', key: 'Authorization', prefix: 'Bearer ', label: '访问令牌' },
        },
      },
      '/api/desktop-content/catalog/connector/oauth-srv': {
        slug: 'oauth-srv',
        connector_profile: { mcp_name: 'oauth_srv', server_json: { url: 'https://example.com/sse', type: 'sse' }, auth_json: { mode: 'oauth' } },
      },
      '/api/desktop-content/catalog/connector/stdio-missing': {
        slug: 'stdio-missing',
        connector_profile: { mcp_name: 'stdio_missing', server_json: { command: 'definitely-not-a-real-cmd-xyz-123' } },
      },
    })
    const tokenDetail = await getConnectorDetail(client, 'token-srv')
    expect(tokenDetail.authMode).toBe('token')
    expect(tokenDetail.requiresToken).toBe(true)
    expect(tokenDetail.tokenLabel).toBe('访问令牌')
    expect(JSON.stringify(tokenDetail.previewConfig)).not.toContain('secret')

    const oauthDetail = await getConnectorDetail(client, 'oauth-srv')
    expect(oauthDetail.requiresOAuth).toBe(true)
    expect(oauthDetail.transport).toBe('sse')
    expect(oauthDetail.warnings.length).toBeGreaterThan(0)

    const stdioDetail = await getConnectorDetail(client, 'stdio-missing')
    expect(stdioDetail.commandAvailable).toBe(false)
    expect(stdioDetail.warnings.join(' ')).toContain('definitely-not-a-real-cmd-xyz-123')
  })
})

describe('connector install via real importMcpServers', () => {
  test('installs token connector to user scope without writing project .mcp.json', async () => {
    const { client } = stubClient({
      '/api/desktop-content/catalog/connector/demo-mcp': {
        slug: 'demo-mcp',
        connector_profile: {
          mcp_name: 'demo_mcp',
          server_json: JSON.stringify({ url: 'https://mcp.example.com/v1', transport: 'streamable-http' }),
          auth_json: JSON.stringify({ mode: 'token', key: 'Authorization', prefix: 'Bearer ' }),
        },
      },
    })
    const result = await runWithCwdOverride(projectDir, () => installConnector(client, 'demo-mcp', { tokenValue: 'tok-123' }))
    expect(result).toEqual({ ok: true, mcpName: 'demo_mcp', scope: 'user', warnings: [] })
    expect(getGlobalConfig().mcpServers?.demo_mcp).toEqual({
      type: 'http',
      url: 'https://mcp.example.com/v1',
      headers: { Authorization: 'Bearer tok-123' },
    })
    const projectFiles = await fs.readdir(projectDir)
    expect(projectFiles).not.toContain('.mcp.json')
  })

  test('requires token, refuses oauth, reports conflict and missing command', async () => {
    const { client } = stubClient({
      '/api/desktop-content/catalog/connector/tk': {
        connector_profile: { mcp_name: 'tk', server_json: { url: 'https://example.com/mcp' }, auth_json: { mode: 'token', key: 'Authorization' } },
      },
      '/api/desktop-content/catalog/connector/oa': {
        connector_profile: { mcp_name: 'oa', server_json: { url: 'https://example.com/mcp' }, auth_json: { mode: 'oauth' } },
      },
      '/api/desktop-content/catalog/connector/st': {
        connector_profile: { mcp_name: 'st', server_json: { command: 'missing-cmd' } },
      },
    })
    const missingToken = await installConnector(client, 'tk').catch(error => error)
    expect(missingToken).toMatchObject({ status: 400, code: 'CONNECTOR_TOKEN_REQUIRED' })

    const oauth = await installConnector(client, 'oa').catch(error => error)
    expect(oauth).toMatchObject({ status: 400, code: 'CONNECTOR_OAUTH_UNSUPPORTED' })

    const deps: InstallDeps = { checkCommand: mock(async () => ({ ok: false, message: 'command missing-cmd not found' })) }
    const missingCmd = await installConnector(client, 'st', {}, deps).catch(error => error)
    expect(missingCmd).toMatchObject({ status: 400, code: 'CONNECTOR_COMMAND_UNAVAILABLE' })

    await runWithCwdOverride(projectDir, () => installConnector(client, 'tk', { tokenValue: 'one' }))
    const conflict = await runWithCwdOverride(projectDir, () => installConnector(client, 'tk', { tokenValue: 'two' })).catch(error => error)
    expect(conflict).toMatchObject({ status: 409, code: 'CONNECTOR_MCP_CONFLICT' })
    expect(getGlobalConfig().mcpServers?.tk).toMatchObject({ headers: { Authorization: 'one' } })
  })
})
