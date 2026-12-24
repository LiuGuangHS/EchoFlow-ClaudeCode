import '../../../preload.ts'
import { expect, spyOn, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { runWithCwdOverride } from '../../utils/cwd.js'
import {
  areMcpConfigsEqual, clearServerCache, connectToServer, fetchToolsForClient,
  getMcpClientCacheKey, getServerCacheKey,
} from './client.js'

const name = 'scope-fixture'
const dynamic = {
  type: 'http' as const, url: 'http://127.0.0.1:1/mcp', scope: 'dynamic' as const,
  pluginSource: 'test@fixture', headers: { 'X-Fixture': 'first' },
}
const project = { ...dynamic, scope: 'project' as const }

test('only registration scope is excluded from the connection and discovery identity', () => {
  expect(areMcpConfigsEqual(dynamic, project)).toBe(true)
  const key = getServerCacheKey(name, dynamic)
  expect(getServerCacheKey(name, project)).toBe(key)
  expect(getServerCacheKey(name, { ...project, headers: { 'X-Fixture': 'rotated' } })).not.toBe(key)
  expect(getServerCacheKey(name, { ...project, pluginSource: 'another@fixture' })).not.toBe(key)
  expect(getServerCacheKey(name + '-other', project)).not.toBe(key)
  expect(runWithCwdOverride('/fixture/other', () => getServerCacheKey(name, dynamic))).not.toBe(key)
})

test('a registration reloaded with different scope can release the original client and tool list', async () => {
  const open = spyOn(Client.prototype, 'connect').mockResolvedValue(undefined)
  const list = spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [] })
  try {
    const client = await connectToServer(name, dynamic)
    if (client.type !== 'connected') throw new Error('fixture connection failed')
    await fetchToolsForClient(client)
    const toolKey = getMcpClientCacheKey(client)
    expect(fetchToolsForClient.cache.has(toolKey)).toBe(true)
    expect(await connectToServer(name, project) === client).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
    const close = spyOn(client.client, 'close').mockResolvedValue(undefined)
    await clearServerCache(name, project)
    expect(close).toHaveBeenCalledTimes(1)
    expect(connectToServer.cache.has(getServerCacheKey(name, dynamic))).toBe(false)
    expect(fetchToolsForClient.cache.has(toolKey)).toBe(false)
  } finally {
    await clearServerCache(name, dynamic)
    await clearServerCache(name, project)
    open.mockRestore()
    list.mockRestore()
  }
})
