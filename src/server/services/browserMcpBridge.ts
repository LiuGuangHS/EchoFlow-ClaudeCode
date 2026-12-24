import { randomBytes, randomUUID } from 'node:crypto'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { RequestId } from '@modelcontextprotocol/sdk/types.js'
import { createBrowserMcpServer } from '../../tools/WebBrowserTool/browserMcp.js'
import type { McpServerSpec, RuntimeCapabilities } from '../runtime/contract.js'
import { BrowserUseService, type BrowserOptions, type BrowserPermission } from './browserUseService.js'

export type BrowserBridgeOptions = BrowserOptions & { hostId: string; sessionId: string }
export type BrowserTurn = BrowserPermission & Pick<BrowserOptions, 'defaultDriver'> & { turnId: string; messageId: string }

/** One fresh bridge per ACP open/resume handshake. Keep the spec in memory only. */
export async function createBrowserMcpBridge(options: BrowserBridgeOptions) {
  const { hostId, sessionId } = options
  if (!hostId || !sessionId) throw new Error('Missing browser session identity')
  let active: BrowserUseService | undefined
  let closed = false
  const requests = new Map<RequestId, { turn: BrowserUseService; signal: AbortSignal } | undefined>()
  const server = createBrowserMcpServer(id => requests.get(id))
  const endTurn = () => {
    active?.dispose()
    active = undefined
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
    enableJsonResponse: true,
    onsessionclosed: endTurn,
  })
  await server.connect(transport).catch(async error => {
    await server.close().catch(() => {})
    throw error
  })
  const authorization = 'Bearer ' + randomBytes(32).toString('base64url')
  const listen = () => Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    maxRequestBodySize: 128 * 1024,
    idleTimeout: 60,
    async fetch(request, host) {
      if (closed || request.headers.has('origin') || request.headers.get('host') !== '127.0.0.1:' + host.port ||
          request.headers.get('authorization') !== authorization || new URL(request.url).pathname !== '/mcp') {
        return new Response(null, { status: 403 })
      }
      if (request.method !== 'POST') return transport.handleRequest(request)
      const turn = active
      const parsedBody = await request.json().catch(() => null)
      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
        return new Response(null, { status: 400 })
      }
      const { id, method } = parsedBody as { id?: RequestId; method?: string }
      if (method !== 'tools/call') return transport.handleRequest(request, { parsedBody })
      if (!((typeof id === 'string' && id.length > 0 && id.length <= 256) ||
        (typeof id === 'number' && Number.isSafeInteger(id)))) return new Response(null, { status: 400 })
      if (requests.has(id)) return new Response(null, { status: 409 })
      if (requests.size >= 32) return new Response(null, { status: 429 })
      // Reserve the ID even for an inactive call while the MCP transport
      // dispatches it. A later turn must never supply this request's grant.
      requests.set(id, turn && turn === active ? { turn, signal: request.signal } : undefined)
      try {
        return await transport.handleRequest(request, { parsedBody })
      } finally {
        requests.delete(id)
      }
    },
  })
  let listener: ReturnType<typeof listen>
  try {
    listener = listen()
  } catch (error) {
    await server.close().catch(() => {})
    throw error
  }
  const spec = {
    kind: 'http', name: 'echoflow-browser',
    url: new URL('/mcp', listener.url).href,
    headers: { Authorization: authorization },
  } satisfies McpServerSpec

  function stdioSpec(command: string, args: string[]) {
    return {
      kind: 'stdio', name: spec.name, command, args,
      env: { ECHOFLOW_BROWSER_MCP_URL: spec.url, ECHOFLOW_BROWSER_MCP_AUTH: authorization },
    } satisfies McpServerSpec
  }
  return {
    spec, stdioSpec,
    specFor(capabilities: RuntimeCapabilities, launcher?: { command: string; args: string[] }): McpServerSpec {
      if (closed) throw new Error('Browser bridge closed')
      if (capabilities.extensions.mcpHttp.state === 'native') return spec
      if (capabilities.extensions.mcpStdio.state === 'native' && launcher) {
        return stdioSpec(launcher.command, launcher.args)
      }
      throw new Error('Browser MCP transport unavailable')
    },
    beginTurn({ turnId, messageId, signal, allowed, defaultDriver = options.defaultDriver }: BrowserTurn) {
      if (closed || !turnId || !messageId) throw new Error('Invalid browser turn')
      endTurn()
      active = new BrowserUseService({ hostId, sessionId, turnId, messageId }, { signal, allowed }, { ...options, defaultDriver })
      return active
    },
    endTurn,
    get active() { return active?.signal.aborted ? undefined : active },
    async dispose() {
      if (closed) return
      closed = true
      endTurn()
      requests.clear()
      await Promise.all([server.close(), listener.stop(true)])
    },
  }
}
