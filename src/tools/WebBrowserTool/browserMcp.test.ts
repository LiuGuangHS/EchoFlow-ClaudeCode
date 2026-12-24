import { expect, it } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { join } from 'node:path'
import { createBrowserMcpBridge } from '../../server/services/browserMcpBridge.js'
import type { BrowserDriver } from '../../server/services/browserPage.js'

it('forwards stdio ACP calls through the same scoped bridge and ends the turn at EOF', async () => {
  const bridge = await createBrowserMcpBridge({ hostId: 'local', sessionId: 'fixture', drivers: {
    builtin: async () => ({
      tabId: 'owned', closed: new AbortController().signal, dispose() {},
      run: async () => ({ documentId: 1, url: 'http://127.0.0.1/' }),
    }),
  } })
  const client = new Client({ name: 'stdio-fixture', version: '1' })
  try {
    const spec = bridge.stdioSpec(process.execPath, [join(import.meta.dir, 'browserMcpStdio.ts')])
    expect(spec.args.join(' ').includes(spec.env.ECHOFLOW_BROWSER_MCP_AUTH)).toBe(false)
    const turn = bridge.beginTurn({ signal: new AbortController().signal, turnId: 't', messageId: 'm', allowed: () => true })
    await client.connect(new StdioClientTransport(spec))
    const opened = await client.callTool({ name: 'browser_open', arguments: { url: 'http://127.0.0.1/' } })
    expect(opened.isError).toBeFalsy()
    expect(turn.replay('owned')).toHaveLength(1)
    await client.close()
    expect(turn.signal.aborted).toBe(true)
  } finally {
    await client.close()
    await bridge.dispose()
  }
})

it('negotiates a fresh loopback MCP capability for open and resume and fences turns and page owners', async () => {
  const issued: string[] = []
  const actions: string[] = []
  const released: string[] = []
  let previous = ''
  const driver: BrowserDriver = async owner => {
    const tabId = 'page-' + issued.length
    issued.push(owner.sessionId)
    return {
      tabId, closed: new AbortController().signal,
      dispose() { released.push(tabId) },
      async run(action) {
        actions.push(action.action)
        return { documentId: 1, url: 'http://127.0.0.1/', ...(action.action === 'screenshot' && { image: 'YWJj' }) }
      },
    }
  }
  for (const sessionId of ['new', 'resumed']) {
    const bridge = await createBrowserMcpBridge({ hostId: 'local', sessionId, drivers: { builtin: driver } })
    const client = new Client({ name: 'browser-fixture', version: '1' })
    try {
      const { spec } = bridge
      expect(spec.kind).toBe('http')
      expect(spec.headers.Authorization !== previous).toBe(true)
      previous = spec.headers.Authorization
      expect((await fetch(spec.url)).status).toBe(403)
      expect((await fetch(spec.url, { headers: { ...spec.headers, origin: 'http://127.0.0.1' } })).status).toBe(403)
      await client.connect(new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: spec.headers } }))
      const call = (name: string, args: Record<string, unknown>) => client.callTool({ name: 'browser_' + name, arguments: args })
      const tools = (await client.listTools()).tools.map(tool => tool.name)
      expect(tools).toHaveLength(8)
      expect(tools).not.toContain('browser_resume')
      const url = 'http://127.0.0.1/'
      expect((await call('open', { url })).isError).toBe(true)
      const permission = new AbortController()
      const turn = bridge.beginTurn({ signal: permission.signal, turnId: 'turn', messageId: 'message', allowed: () => true })
      expect((await call('open', { url, sessionId: 'foreign' })).isError).toBe(true)
      expect((await call('open', { url: 'file:///etc/passwd' })).isError).toBe(true)
      expect((await call('open', { url, driver: 'system' })).isError).toBe(true)
      const tabId = 'page-' + issued.length
      const opened = await call('open', { url })
      expect(opened.content).toEqual([{ type: 'text', text: JSON.stringify({ tabId, documentId: 1, url }) }])
      expect((await call('observe', { tabId })).isError).toBeFalsy()
      expect((await call('click', { tabId, documentId: 1, x: 4, y: 8 })).isError).toBeFalsy()
      expect((await call('type', { tabId, documentId: 1, text: 'fixture' })).isError).toBeFalsy()
      expect((await call('screenshot', { tabId })).content).toContainEqual({ type: 'image', mimeType: 'image/jpeg', data: 'YWJj' })
      expect(JSON.stringify(turn.replay(tabId))).not.toContain('fixture')
      permission.abort()
      expect(bridge.active).toBeUndefined()
      expect((await call('observe', { tabId })).isError).toBe(true)
      bridge.beginTurn({ signal: new AbortController().signal, turnId: 'next', messageId: 'next', allowed: () => true })
      expect((await call('observe', { tabId })).isError).toBe(true)
    } finally {
      await client.close()
      await bridge.dispose()
    }
  }
  expect(issued).toEqual(['new', 'resumed'])
  expect(released).toEqual(['page-0', 'page-1'])
  expect(actions).toEqual(Array(2).fill(['navigate', 'observe', 'click', 'type', 'screenshot']).flat())
})
