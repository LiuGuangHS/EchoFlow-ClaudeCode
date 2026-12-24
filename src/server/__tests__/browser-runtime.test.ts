import { expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createOfflineTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { createQualityGateSandbox } from '../../../scripts/quality-gate/sandbox.js'
import { startMockLlmServer } from '../../../scripts/quality-gate/mock-llm/server.js'
import { createAntigravityDriver } from '../runtime/dshDriver.js'
import type { BrowserOwner } from '../services/browserPage.js'
import type { ServerMessage } from '../ws/events.js'

test('a desktop grant follows actual ACP and bundled CLI turns, revocation and session resume', async () => {
  const original = { ...process.env }
  const fixture = join(import.meta.dir, '../runtime/__fixtures__/fixtureAcpAgent.ts')
  const sandbox = createQualityGateSandbox({
    label: 'browser-runtime', seedProviders: false,
    source: createOfflineTestEnvironment({}, original), sourceConfigDir: original.CLAUDE_CONFIG_DIR,
    envOverrides: {
      NODE_ENV: 'test', ECHOFLOW_LOCAL_ACCESS_TOKEN: 'fixture-desktop', ECHOFLOW_AGY_EXECUTABLE: fixture,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
      DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', ENABLE_TOOL_SEARCH: 'false',
    },
  })
  const restore = (env: NodeJS.ProcessEnv) => {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
  }
  restore(sandbox.env)
  const owners: BrowserOwner[] = []
  const released: string[] = []
  const sockets: WebSocket[] = []
  const url = 'http://127.0.0.1:4101/demo?private=fixture'
  const service = await import('../serverRuntime.js')
  const { sessionService } = await import('../services/sessionService.js')
  const { ManagedSettingsService } = await import('../services/managedSettingsService.js')
  const settings = new ManagedSettingsService()
  const server = service.startServer(0, '127.0.0.1', {
    system: async owner => {
      owners.push(owner)
      const tabId = 'test-' + owners.length
      return {
        tabId, closed: new AbortController().signal, dispose: () => { released.push(tabId) },
        run: async action => ({ documentId: 1, url, ...(action.action === 'screenshot' && { image: 'YWJj' }) }),
      }
    },
  })
  const baseUrl = 'http://127.0.0.1:' + server.port
  const headers = { Authorization: 'Bearer fixture-desktop', 'Content-Type': 'application/json' }
  const update = (enabled: boolean, revision: number, confirmed = true) => fetch(baseUrl + '/api/browser-use', {
    method: 'PUT', headers, body: JSON.stringify({ enabled, driver: 'system', revision, confirmed }),
  })
  const host = server.runtimeHost
  const marker = join(sandbox.home, 'calls.jsonl')
  const connect = host.connect.bind(host)
  const connection = spyOn(host, 'connect').mockImplementation(input => connect({
    ...input, env: {
      FIXTURE_CALLS_MARKER: marker,
      FIXTURE_AGENT_CAPABILITIES: JSON.stringify({ mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } }),
    },
  }))
  const openClient = async (id: string) => {
    const socket = new WebSocket('ws://127.0.0.1:' + server.port + '/ws/' + id + '?localToken=fixture-desktop')
    sockets.push(socket)
    const events: ServerMessage[] = []
    const send = (frame: object) => socket.send(JSON.stringify(frame))
    socket.onmessage = event => events.push(JSON.parse(String(event.data)))
    async function wait(predicate: (frame: ServerMessage) => boolean) {
      for (let attempt = 0; attempt < 1500; attempt++) {
        const frame = events.find(predicate)
        if (frame) return frame
        const error = events.find(message => message.type === 'error')
        if (error) throw new Error(error.code + ': ' + error.message)
        await Bun.sleep(10)
      }
      throw new Error('Missing browser event after ' + events.map(event => event.type).join(','))
    }
    await wait(message => message.type === 'connected')
    return { events, send, wait }
  }
  let issued = false
  const model = startMockLlmServer(request => {
    const tool = request.tools?.find(item => item.name?.endsWith('__browser_open'))
    if (!issued && tool?.name && JSON.stringify(request.messages).includes('open browser fixture')) {
      issued = true
      return {
        kind: 'message', stopReason: 'tool_use',
        content: [{ type: 'tool_use', id: 'browser-step', name: tool.name, input: { url } }],
      }
    }
    return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'done' }] }
  })
  try {
    await settings.updateSettings(current => ({
      settings: { ...current, extra: 'preserve', browserUse: { driver: 'system', extra: { nested: 1 } } },
      result: undefined,
    }))
    expect((await fetch(baseUrl + '/api/browser-use')).status).toBe(403)
    const status = await fetch(baseUrl + '/api/browser-use', { headers })
    expect(await status.json()).toMatchObject({ enabled: false, revision: 0, driver: 'system', available: { system: true } })
    expect((await update(true, 0, false)).status).toBe(403)
    expect((await update(true, 0)).status).toBe(200)
    expect((await update(false, 0)).status).toBe(409)
    expect(await settings.readSettings()).toMatchObject({
      extra: 'preserve', browserUse: { schemaVersion: 1, revision: 1, extra: { nested: 1 } },
    })
    host.registerDriver(createAntigravityDriver({ resolveCommand: () => [process.execPath, fixture, 'acp', '--stdio'] }))
    const product = await sessionService.createSession(sandbox.home)
    const { send, wait, events } = await openClient(product.sessionId)
    for (const mode of ['new', 'resume']) {
      events.length = 0
      send({ type: 'open_antigravity' })
      await wait(message => message.type === 'antigravity_session' && message.state === 'active')
      const spec = readFileSync(marker, 'utf8').trim().split('\n').map(line => JSON.parse(line))
        .find(item => item.method === 'session/' + mode).params.mcpServers[0]
      const client = new Client({ name: 'acp-fixture', version: '1' })
      const call = (name: string, args: Record<string, unknown>) => client.callTool({ name: 'browser_' + name, arguments: args })
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(spec.url), {
          requestInit: { headers: { Authorization: spec.headers[0].value } },
        }))
        expect((await call('open', { url })).isError).toBeTrue()
        send({ type: 'user_message', content: 'needs-approval' })
        const approval = await wait(message => message.type === 'permission_request')
        if (approval.type !== 'permission_request') throw new Error('Missing ACP request')
        expect((await call('open', { url: baseUrl })).isError).toBeTrue()
        expect((await call('open', { url: spec.url })).isError).toBeTrue()
        expect((await call('open', { url, driver: 'builtin' })).isError).toBeTrue()
        expect((await call('open', { url })).isError).toBeFalsy()
        const owner = owners.at(-1)!
        const tabId = 'test-' + owners.length
        expect(owner.sessionId).toBe(product.sessionId)
        const activity = await wait(frame => frame.type === 'browser_activity' && frame.activities.some(item => item.tabId === tabId))
        expect(JSON.stringify(activity)).not.toContain('private')
        expect((await call('screenshot', { tabId })).isError).toBeFalsy()
        const path = baseUrl + '/api/sessions/' + product.sessionId + '/workspace/browser?runId=' + owner.runId + '&tabId=' + tabId
        const control = (action: string, revision: number) => fetch(path, {
          method: 'POST', headers, body: JSON.stringify({ action, revision }),
        })
        expect((await control('takeover', 1)).status).toEqual(200)
        expect((await call('observe', { tabId })).isError).toBeTrue()
        expect((await control('resume', 1)).status).toEqual(409)
        expect((await control('resume', 2)).status).toEqual(200)
        const reconnect = await openClient(product.sessionId)
        reconnect.send({ type: 'sync_state' })
        await reconnect.wait(frame => frame.type === 'browser_activity' && frame.activities.some(item => item.runId === owner.runId))
        if (mode === 'resume') {
          expect((await update(false, 1)).status).toBe(200)
          expect((await call('observe', { tabId })).isError).toBeTrue()
        }
        send({ type: 'permission_response', requestId: approval.requestId, allowed: false })
        await wait(message => message.type === 'status' && message.state === 'idle')
        expect(released).toContain(tabId)
        expect((await call('open', { url })).isError).toBeTrue()
        expect((await control('takeover', 3)).status).toBe(403)
        const replay = await fetch(path + '&replay=1', { headers })
        const history = await replay.json()
        if (mode === 'new') expect(history).toContainEqual(expect.objectContaining({ image: 'YWJj' }))
        else expect(history).toEqual([])
        expect(JSON.stringify(events)).not.toContain('YWJj')
        expect(JSON.stringify(events)).not.toContain(spec.headers[0].value)
      } finally {
        await client.close()
        await host.closeSession(product.sessionId, true)
      }
    }
    expect((await update(true, 2)).status).toBe(200)
    const modelId = 'claude-sonnet-4-5'
    const provider = await fetch(baseUrl + '/api/providers', {
      method: 'POST', headers, body: JSON.stringify({
        presetId: 'custom', name: 'Browser fixture', apiKey: 'mock-key', baseUrl: model.url,
        apiFormat: 'anthropic', models: { main: modelId, haiku: modelId, sonnet: modelId, opus: modelId },
      }),
    })
    expect(provider.ok).toBeTrue()
    const result = await provider.json() as { id?: string; provider?: { id: string } }
    const providerId = result.provider?.id ?? result.id
    expect(providerId).toBeTruthy()
    // The CLI's test mode loads recorded message fixtures in place of the loopback provider.
    process.env.NODE_ENV = 'production'
    const claude = await sessionService.createSession(sandbox.home, undefined, 'bypassPermissions')
    const cli = await openClient(claude.sessionId)
    cli.send({ type: 'set_runtime_config', providerId, modelId })
    await cli.wait(frame => frame.type === 'runtime_config_applied')
    cli.send({ type: 'user_message', content: 'open browser fixture' })
    await cli.wait(frame => frame.type === 'message_complete')
    expect(issued).toBeTrue()
    const { conversationService } = await import('../services/conversationService.js')
    const mcp = await conversationService.requestControl(claude.sessionId, { subtype: 'mcp_status' })
    expect(mcp.mcpServers).toContainEqual(expect.objectContaining({ name: 'echoflow-browser', status: 'connected' }))
    expect(JSON.stringify(mcp.mcpServers)).not.toContain('Bearer ')
    expect(owners.map(owner => owner.sessionId)).toEqual([product.sessionId, product.sessionId, claude.sessionId])
    expect(released).toEqual(['test-1', 'test-2', 'test-3'])
    expect(JSON.stringify(model.requests.map(item => item.body))).toContain('test-3')
    expect(JSON.stringify(cli.events)).not.toContain('ECHOFLOW_BROWSER_MCP_AUTH')
    expect((await update(false, 3)).status).toBe(200)
    cli.events.length = 0
    cli.send({ type: 'user_message', content: 'verify disable' })
    await cli.wait(frame => frame.type === 'message_complete')
    expect(model.requests.at(-1)?.body.tools?.some(tool => tool.name?.endsWith('__browser_open'))).toBeFalse()
  } finally {
    for (const socket of sockets) socket.close()
    connection.mockRestore()
    try {
      await server.stop(true)
      await service.stopServerRuntimeForShutdown()
      await model.stop()
      expect(sandbox.detectUserStateMutations()).toEqual([])
    } finally {
      sandbox.cleanup()
      restore(original)
    }
  }
}, 45_000)
