import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as bridge from '../../services/connectors/pluginBridge.js'
import { createRemoteConnectorAdapter } from '../../services/connectors/remoteAdapter.js'
import { createRemoteConnectorBridge, saveRemoteApiKey, type RemoteConnectorDependencies } from '../../services/connectors/remoteConnector.js'
import { remoteRecipeFor } from '../../services/connectors/remoteCatalog.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { createConnectorsApi } from '../api/connectors.js'
import { ConnectorService, type ConnectorServiceDependencies } from './connectorService.js'

const id = 'custom-0123456789abcdef01234567'
const spec = { name: 'Local fixture', endpoint: 'https://fixture.invalid/mcp', transport: 'http' }
let config: string
let oldConfig: string | undefined
let service: ConnectorService
let deps: ConnectorServiceDependencies
const calls: string[] = []
let accepted = true
const api = createConnectorsApi(async () => service)

beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'custom-connector-'))
  oldConfig = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = config
  resetSettingsCache()
  clearAllCaches()
  const root = join(config, 'connectors')
  await mkdir(root)
  await writeFile(join(root, 'state.json'), JSON.stringify({ schemaVersion: 1, future: true, connectors: { other: { extra: 'keep' } } }))
  calls.length = 0
  accepted = true
  deps = {
    root, definitions: [], platform: 'darwin-arm64',
    bridge: { ...bridge, reloadConnectorSessions: async session => { calls.push('reload:' + session) } },
    createAdapter(def) {
      return {
        prepare: async () => ({ directory: join(root, 'remote', id, def.version), command: '', args: [], env: {} }),
        authenticate: async () => { calls.push('authenticate') },
        check: async () => ({ authenticated: accepted, verification: 'remote', tools: [String(def.authMode)] }),
        deactivate: async revoke => { calls.push(revoke ? 'revoke' : 'disconnect') },
        configure: async () => { calls.push('configure') },
        remove: async () => { calls.push('remove') },
      }
    },
  }
  service = new ConnectorService(deps)
})

afterEach(async () => {
  if (oldConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = oldConfig
  clearAllCaches()
  resetSettingsCache()
  await rm(config, { recursive: true, force: true })
})

async function action(kind: string, body: object = {}, target = id) {
  const url = new URL('http://localhost/api/connectors/' + target + '/' + kind)
  const req = new Request(url, { method: 'POST', body: JSON.stringify({ sessionId: 'chat', ...body }) })
  return api(req, url, url.pathname.split('/').filter(Boolean))
}

async function settled() {
  for (let i = 0; i < 500 && service.list().some(item => item.operation); i++) await Bun.sleep(10)
  expect(service.list().some(item => item.operation)).toBe(false)
}

test('custom MCP reaches the real plugin registry, switches credentials and survives restart without secrets in state', async () => {
  expect((await action('prepare', { custom: spec, authMode: 'oauth' })).status).toBe(202)
  await settled()
  const plugin = join(config, 'connectors', 'marketplace', 'plugins', 'office-' + id, '.mcp.json')
  expect(service.get(id)).toMatchObject({ installed: true, authMode: 'oauth', enabled: false, displayName: spec.name })
  expect(JSON.parse(await readFile(plugin, 'utf8')).mcpServers.service).toEqual({ type: 'http', url: spec.endpoint, oauth: {} })
  expect((await action('prepare', { custom: spec, authMode: 'oauth' }, 'custom-111111111111111111111111')).status).toBe(409)
  expect((await action('authenticate')).status).toBe(202)
  await settled()
  expect(service.get(id)).toMatchObject({ enabled: true, tools: ['oauth'] })
  expect((await action('revoke')).status).toBe(202)
  await settled()
  expect(calls).toContain('revoke')
  expect(service.get(id)).toMatchObject({ status: 'needs-auth', enabled: false, tools: [] })
  expect((await action('authenticate', { authMode: 'api-key', configuration: { apiKey: 'fake-private-value' } })).status).toBe(202)
  await settled()
  expect(service.get(id)).toMatchObject({ status: 'ready', authMode: 'api-key', tools: ['api-key'] })
  expect(await readFile(plugin, 'utf8')).toContain('Bearer ${user_config.apiKey}')
  expect(calls).toContain('reload:chat')
  const state = await readFile(join(deps.root, 'state.json'), 'utf8')
  expect(state).not.toContain('fake-private-value')
  expect(JSON.parse(state)).toMatchObject({ future: true, connectors: { other: { extra: 'keep' } } })
  service = new ConnectorService(deps)
  expect(service.list()).toMatchObject([{ id, authMode: 'api-key', tools: [], hasStoredKey: true }])
  accepted = false
  await action('authenticate', { authMode: 'oauth' })
  await settled()
  expect(service.get(id)).toMatchObject({ authMode: 'api-key', enabled: false })
  expect(await readFile(plugin, 'utf8')).toContain('Bearer ${user_config.apiKey}')
  await action('remove')
  await settled()
  expect(service.list()).toEqual([])
  expect(new ConnectorService(deps).list()).toEqual([])
})

test('restores a previous key after a saved candidate fails or is cancelled during tool discovery', async () => {
  const options: Record<string, string> = { future: 'keep' }
  const remote: RemoteConnectorDependencies = {
    loadOptions: () => ({ ...options }),
    saveOptions: (_id, values) => { Object.assign(options, values) },
    deleteOptions() {},
    clearOAuth() {},
    async oauth() { throw new Error('unexpected OAuth') },
    async disconnect() {},
    async probe(_server, config, _signal, report) {
      if (config.type !== 'http') throw new Error('unexpected transport')
      if (options.apiKey === 'cancel-fixture') service.action(id, 'cancel')
      if (options.apiKey === 'fail-fixture') throw new Error('readback failed')
      report?.([config.headers?.Authorization === 'Bearer previous-fixture' ? 'previous' : 'new'])
      return { status: 'connected', toolCount: 1 }
    },
  }
  deps.createAdapter = (def, root) => createRemoteConnectorAdapter(def, root, remoteRecipeFor(def)!, {
    createBridge: recipe => createRemoteConnectorBridge(recipe, remote),
    saveApiKey: (recipe, key) => saveRemoteApiKey(recipe, key, remote),
  })
  await action('prepare', { custom: spec, authMode: 'api-key' })
  await settled()
  await action('authenticate', { configuration: { apiKey: 'previous-fixture' } })
  await settled()
  expect(service.get(id)).toMatchObject({ status: 'ready', tools: ['previous'] })
  for (const apiKey of ['fail-fixture', 'cancel-fixture']) {
    await action('authenticate', { configuration: { apiKey } })
    await settled()
    expect(options).toEqual({ apiKey: 'previous-fixture', future: 'keep' })
    expect(service.get(id)).toMatchObject({ enabled: false, tools: [] })
    await action('check')
    await settled()
    expect(service.get(id)).toMatchObject({ status: 'ready', tools: ['previous'] })
  }
  await action('authenticate', { configuration: { apiKey: 'accepted-fixture' } })
  await settled()
  expect(service.get(id)).toMatchObject({ status: 'ready', tools: ['new'] })
  expect(options.apiKey).toBe('accepted-fixture')
})

test('rejects invalid custom identities, endpoint credentials and unrecognized fields before registration', async () => {
  for (const custom of [
    { ...spec, name: 'broken\n---' }, { ...spec, transport: 'stdio' }, { ...spec, apiKey: 'secret' },
    { ...spec, endpoint: 'file:///fixture' }, { ...spec, endpoint: 'https://secret@fixture.invalid/' },
    { ...spec, endpoint: 'https://fixture.invalid/?key=secret' },
  ]) {
    const response = await action('prepare', { custom, authMode: 'api-key' })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain('secret')
  }
  expect((await action('prepare', { custom: spec, authMode: 'oauth' }, 'feishu')).status).toBe(400)
  expect((await action('prepare', { custom: spec, authMode: 'unknown' })).status).toBe(400)
  expect(calls).toEqual([])
  expect(service.list()).toEqual([])
})
