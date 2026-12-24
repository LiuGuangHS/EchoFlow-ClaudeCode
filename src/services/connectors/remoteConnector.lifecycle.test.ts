import '../../../preload.ts'
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { runWithCwdOverride } from '../../utils/cwd.js'
import { getGlobalClaudeFile } from '../../utils/env.js'
import { loadPluginOptions } from '../../utils/plugins/pluginOptionsStorage.js'
import * as secureStorage from '../../utils/secureStorage/index.js'
import * as ingress from '../../utils/sessionIngressAuth.js'
import { ClaudeAuthProvider } from '../mcp/auth.js'
import { clearServerCache, connectToServer, fetchToolsForClient, getServerCacheKey } from '../mcp/client.js'
import { buildRemotePlugin, createRemoteConnectorBridge, probeConnectorServer, type RemoteConnectorRecipe } from './remoteConnector.js'

const recipe: RemoteConnectorRecipe = {
  id: 'lifecycle-fixture',
  pluginId: 'office-lifecycle-fixture@echoflow-connectors',
  version: '1.0.0',
  endpoint: 'https://fixture.invalid/mcp',
  transport: 'http',
  auth: { type: 'api-key', in: 'header', name: 'X-Key' },
}
const bridge = createRemoteConnectorBridge(recipe)
const name = bridge.serverName
const config = {
  type: 'http' as const,
  url: recipe.endpoint,
  headers: { 'X-Key': 'fixture-key' },
  scope: 'dynamic' as const,
  pluginSource: recipe.pluginId,
}
const otherConfig = { ...config, headers: { 'X-Key': 'other-key' } }
let root: string
let previousConfig: string | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'connector-probe-'))
  previousConfig = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = root
  getGlobalClaudeFile.cache.clear?.()
  loadPluginOptions.cache.set(recipe.pluginId, { apiKey: 'fixture-key' })
  spyOn(secureStorage, 'getSecureStorage').mockReturnValue({
    name: 'fixture', read: () => null, readAsync: async () => null,
    update: () => ({ success: true }), delete: () => true,
  })
})

afterEach(async () => {
  try {
    for (const cwd of [root, join(root, 'other')]) {
      await runWithCwdOverride(cwd, async () => {
        await clearServerCache(name, config)
        await clearServerCache(name, otherConfig)
      })
    }
  } finally {
    mock.restore()
    loadPluginOptions.cache.delete(recipe.pluginId)
    if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previousConfig
    getGlobalClaudeFile.cache.clear?.()
    await rm(root, { recursive: true, force: true })
  }
})

function pendingDiscovery() {
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<never>()
  spyOn(Client.prototype, 'request').mockImplementationOnce(() => {
    started.resolve()
    return finish.promise
  })
  return { started: started.promise, close: () => finish.reject(new Error('fixture closed')) }
}

describe('managed connector MCP discovery', () => {
  beforeEach(() => {
    spyOn(Client.prototype, 'connect').mockResolvedValue(undefined)
    spyOn(Client.prototype, 'getServerCapabilities').mockReturnValue({ tools: {} })
    spyOn(Client.prototype, 'request').mockResolvedValue({
      tools: [{ name: 'fixture', inputSchema: { type: 'object' } }],
    })
    spyOn(Client.prototype, 'close').mockResolvedValue(undefined)
  })

  test('custom HTTP and SSE honor the selected auth mode even with existing OAuth and ingress credentials', async () => {
    const id = 'custom-0123456789abcdef01234567'
    const pluginSource = 'office-' + id + '@echoflow-connectors'
    const server = 'plugin:office-' + id + ':service'
    spyOn(ingress, 'getSessionIngressAuthToken').mockReturnValue('fixture-ingress')
    const tokens = spyOn(ClaudeAuthProvider.prototype, 'tokens')
    let authorization: string | null | undefined
    spyOn(Client.prototype, 'connect').mockImplementation(async transport => {
      // Read the headers the SDK constructs for the outgoing MCP request.
      const sdk = transport as unknown as { _commonHeaders(): Promise<Headers> }
      authorization = (await sdk._commonHeaders()).get('authorization')
    })
    for (const transport of ['http', 'sse'] as const) {
      for (const type of ['none', 'oauth'] as const) {
        const template = buildRemotePlugin({ ...recipe, id, pluginId: pluginSource, transport, auth: { type } })
        const remote = { ...template.mcpConfig.mcpServers.service, pluginSource, scope: 'dynamic' as const }
        tokens.mockResolvedValue({ access_token: 'fixture-oauth', token_type: 'Bearer' })
        try {
          expect((await connectToServer(server, remote)).type).toBe('connected')
          expect(authorization).toBe(type === 'oauth' ? 'Bearer fixture-oauth' : null)
          await clearServerCache(server, remote)
          tokens.mockResolvedValue(undefined)
          expect((await connectToServer(server, remote)).type).toBe('connected')
          expect(authorization).toBeNull()
        } finally {
          await clearServerCache(server, remote)
        }
      }
    }
  })

  test('per-tool disable filters cached tools and blocks retained closures while checks still see the full inventory', async () => {
    await mkdir(join(root, 'connectors'))
    const state = join(root, 'connectors', 'state.json')
    const update = (disabledTools: string[]) => writeFile(state, JSON.stringify({
      schemaVersion: 1, connectors: { [recipe.id]: { pluginId: recipe.pluginId, disabledTools } },
    }))
    await runWithCwdOverride(root, async () => {
      const client = await connectToServer(name, config)
      const [tool] = await fetchToolsForClient(client)
      expect(tool?.mcpInfo?.toolName).toBe('fixture')
      await update(['fixture'])
      expect(await fetchToolsForClient(client)).toHaveLength(0)
      await expect(tool!.call({}, { abortController: new AbortController() } as never, undefined as never,
        { message: { content: [] } } as never)).rejects.toThrow('disabled')
      expect(await bridge.check(new AbortController().signal)).toMatchObject({ authenticated: true, tools: ['fixture'] })
      await update([])
      const enabled = await fetchToolsForClient(await connectToServer(name, config))
      expect(enabled).toHaveLength(1)
      await writeFile(state, JSON.stringify({
        schemaVersion: 1, connectors: { [recipe.id]: { pluginId: recipe.pluginId, enabled: false } },
      }))
      await expect(enabled[0]!.call({}, { abortController: new AbortController() } as never, undefined as never,
        { message: { content: [] } } as never)).rejects.toThrow('disabled')
    })
  })

  test('releases a successful probe using its resolved API key and original working directory', async () => {
    const other = join(root, 'other')
    const differentProject = await runWithCwdOverride(other, () => connectToServer(name, config))
    const differentKey = await runWithCwdOverride(root, () => connectToServer(name, otherConfig))
    expect(differentProject).toMatchObject({ type: 'connected' })
    expect(differentKey).toMatchObject({ type: 'connected' })
    await runWithCwdOverride(root, async () => {
      expect(await bridge.check(new AbortController().signal)).toMatchObject({ authenticated: true, toolCount: 1 })
      expect(connectToServer.cache.has(getServerCacheKey(name, config))).toBe(false)
      expect(await connectToServer(name, otherConfig) === differentKey).toBe(true)
    })
    expect(await runWithCwdOverride(other, () => connectToServer(name, config)) === differentProject).toBe(true)
    expect(Client.prototype.close).toHaveBeenCalledTimes(1)
  })

  test('does not leave a failed handshake or empty discovery in the connection cache', async () => {
    await runWithCwdOverride(root, async () => {
      const key = getServerCacheKey(name, config)
      spyOn(Client.prototype, 'connect').mockRejectedValueOnce(new Error('fixture handshake failed'))
      await expect(bridge.check(new AbortController().signal)).rejects.toThrow('Unable to connect')
      expect(connectToServer.cache.has(key)).toBe(false)
      spyOn(Client.prototype, 'request').mockResolvedValueOnce({ tools: [] })
      await expect(bridge.check(new AbortController().signal)).rejects.toThrow('Unable to connect')
      expect(connectToServer.cache.has(key)).toBe(false)
    })
  })

  test('cancelling discovery from another project cannot clear its connection', async () => {
    const controller = new AbortController()
    const other = join(root, 'other')
    const retained = await runWithCwdOverride(other, () => connectToServer(name, config))
    const discovery = pendingDiscovery()
    const checking = runWithCwdOverride(root, () => bridge.check(controller.signal))
    try {
      await discovery.started
      runWithCwdOverride(other, () => controller.abort())
      await expect(checking).rejects.toThrow('discovery failed')
      expect(runWithCwdOverride(root, () => connectToServer.cache.has(getServerCacheKey(name, config)))).toBe(false)
      expect(await runWithCwdOverride(other, () => connectToServer(name, config)) === retained).toBe(true)
    } finally {
      discovery.close()
    }
  })

  test('a late cancellation leaves a replacement with the same name, configuration and project alive', async () => {
    await runWithCwdOverride(root, async () => {
      const controller = new AbortController()
      const discovery = pendingDiscovery()
      const checking = bridge.check(controller.signal)
      try {
        await discovery.started
        await clearServerCache(name, config)
        const replacement = await connectToServer(name, config)
        controller.abort()
        await expect(checking).rejects.toThrow('discovery failed')
        expect(await connectToServer(name, config) === replacement).toBe(true)
      } finally {
        discovery.close()
      }
    })
  })
})

test('the connector probe closes its real stdio fixture and leaves a borrowed connection alive', async () => {
  const script = join(root, 'fixture.cjs')
  const pidFile = join(root, 'pid')
  await writeFile(script, `
    const fs = require('node:fs')
    const readline = require('node:readline')
    fs.writeFileSync(process.argv[2], String(process.pid))
    readline.createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (id === undefined) return
      const result = method === 'initialize'
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
        : { tools: [{ name: 'fixture', inputSchema: { type: 'object' } }] }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
    })
  `)
  const stdio = {
    command: 'node', args: [script, pidFile], scope: 'dynamic' as const,
    pluginSource: recipe.pluginId, env: { PATH: process.env.PATH ?? '' },
  }
  await runWithCwdOverride(root, async () => {
    const signal = AbortSignal.timeout(5_000)
    try {
      const borrowed = await connectToServer(name, stdio)
      expect(borrowed).toMatchObject({ type: 'connected' })
      expect(await probeConnectorServer(name, stdio, signal)).toEqual({ status: 'connected', toolCount: 1 })
      expect(await connectToServer(name, stdio) === borrowed).toBe(true)
      await clearServerCache(name, stdio)

      expect(await probeConnectorServer(name, stdio, signal)).toEqual({ status: 'connected', toolCount: 1 })
      const pid = Number(await readFile(pidFile, 'utf8'))
      expect(pid).toBeGreaterThan(0)
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
      expect(connectToServer.cache.has(getServerCacheKey(name, stdio))).toBe(false)
    } finally {
      await clearServerCache(name, stdio)
    }
  })
})
