import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {
  CallToolRequestSchema, CancelledNotificationSchema, InitializeRequestSchema, ListToolsRequestSchema,
  type CallToolResult, type RequestId, type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { withResolvers } from '../../utils/withResolvers.js'
import type { McpServerSpec } from '../runtime/contract.js'

export type AntigravityToolContext = {
  sessionId: string
  messageId: string
  signal: AbortSignal
}

export type LocalToolScope = {
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult>
  dispose?(): Promise<void>
}

export type LocalToolService = {
  name: string
  tools: Tool[]
  instructions?: string
  scopeSignal?(sessionId: string, messageId: string): AbortSignal | undefined
  enabled(): boolean
  begin(context: AntigravityToolContext, isCurrent: () => boolean): LocalToolScope
  close?(): Promise<void>
}

export function toolError(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] }
}

type RuntimeAccess = {
  capture(service: LocalToolService): LocalToolScope['call'] | undefined
  disconnect(service: LocalToolService): Promise<void> | undefined
}

function failure(status: number, code: number, message: string, id: RequestId | null = null) {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status })
}

function validId(id: unknown): id is RequestId {
  return (typeof id === 'string' && id.length > 0 && id.length <= 256)
    || (typeof id === 'number' && Number.isSafeInteger(id))
}

function connection(service: LocalToolService) {
  const requests = new Map<RequestId, {
    call?: LocalToolScope['call']
    signal: AbortSignal
    cancel: AbortController
    closed: PromiseWithResolvers<Response>
  }>()
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID, enableJsonResponse: true,
  })
  const server = new Server({ name: service.name, version: '1.0.0' }, {
    capabilities: { tools: {} }, instructions: service.instructions,
  })
  // The SDK's default cancellation suppresses the response, leaving the HTTP
  // JSON stream pending. Cancel the operation while still letting it settle.
  server.setNotificationHandler(CancelledNotificationSchema, ({ params }) => {
    if (params.requestId !== undefined) requests.get(params.requestId)?.cancel.abort()
  })
  server.onclose = () => {
    for (const pending of requests.values()) {
      pending.cancel.abort()
      pending.closed.resolve(failure(404, -32001, 'Session closed'))
    }
  }
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: service.enabled() ? service.tools : [],
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const scope = requests.get(extra.requestId)
    if (!scope?.call) return toolError('No active local turn')
    if (!service.enabled() || !service.tools.some(tool => tool.name === params.name)) {
      return toolError('Unknown or disabled tool')
    }
    try {
      const signal = AbortSignal.any([scope.signal, extra.signal, scope.cancel.signal])
      signal.throwIfAborted()
      return await scope.call(params.name, params.arguments ?? {}, signal)
    } catch {
      // Adapter exceptions can contain command input, paths or transport headers.
      return toolError('Operation interrupted. Check its outcome before retrying.')
    }
  })
  return { server, transport, requests }
}

/** One route and one authenticated transport per product session and tool service. */
class Route {
  readonly authorization = 'Bearer ' + randomBytes(32).toString('base64url')
  private client?: ReturnType<typeof connection>
  private closed = false

  constructor(readonly service: LocalToolService, private runtime: RuntimeAccess) {}

  async handle(request: Request) {
    const supplied = Buffer.from(request.headers.get('authorization') ?? '')
    if (supplied.length !== this.authorization.length || !timingSafeEqual(supplied, Buffer.from(this.authorization))) {
      return new Response(null, { status: 401 })
    }
    const sid = request.headers.get('mcp-session-id')
    const existing = this.client
    if (sid !== null && (sid !== existing?.transport.sessionId || !existing.server.transport)) {
      return failure(404, -32001, 'Session not found')
    }
    if (request.method !== 'POST') {
      if (!existing || !sid) return failure(400, -32000, 'Missing MCP session')
      const response = await existing.transport.handleRequest(request)
      if (request.method === 'DELETE' && response.ok && this.client === existing) {
        try {
          await this.runtime.disconnect(this.service)
        } finally {
          if (this.client === existing) this.client = undefined
        }
      }
      return response
    }

    // A slow request body must never inherit a grant activated after it arrived.
    const call = this.runtime.capture(this.service)
    const body = await request.json().catch(() => null)
    if (this.closed || existing !== this.client || request.signal.aborted) return new Response(null, { status: 409 })
    if (!body || typeof body !== 'object' || Array.isArray(body)) return failure(400, -32600, 'Invalid request')
    const { method, id, jsonrpc } = body as Record<string, unknown>
    if (jsonrpc !== '2.0' || typeof method !== 'string') {
      return failure(400, -32600, 'Invalid request')
    }
    if (method.startsWith('notifications/') && id === undefined && existing && sid) {
      return existing.transport.handleRequest(request, { parsedBody: body })
    }
    if (!validId(id) || method.startsWith('notifications/')) return failure(400, -32600, 'Invalid request ID')
    if (method === 'server/discover') {
      return failure(200, -32601, 'Method not found', id)
    }
    if (method === 'initialize') {
      if (existing || !InitializeRequestSchema.safeParse(body).success) return failure(400, -32600, 'Invalid initialization')
      const client = this.client = connection(this.service)
      try {
        await client.server.connect(client.transport)
        if (this.closed) throw new Error('Closed')
        const response = await client.transport.handleRequest(request, { parsedBody: body })
        if (response.ok && client.transport.sessionId) return response
        await this.disconnect(client)
        return response
      } catch {
        await this.disconnect(client)
        return failure(500, -32603, 'Initialization failed')
      }
    }
    if (!existing || !sid) return failure(400, -32000, 'Missing MCP session')
    const { requests, transport } = existing
    if (requests.has(id)) return new Response(null, { status: 409 })
    if (requests.size >= 32) return new Response(null, { status: 429 })
    const closed = withResolvers<Response>()
    requests.set(id, { call, signal: request.signal, cancel: new AbortController(), closed })
    try {
      return await Promise.race([transport.handleRequest(request, { parsedBody: body }), closed.promise])
    } finally {
      requests.delete(id)
    }
  }

  private async disconnect(client: ReturnType<typeof connection>) {
    if (this.client === client) this.client = undefined
    await client.server.close().catch(() => {})
  }

  async close() {
    this.closed = true
    if (this.client) await this.disconnect(this.client)
  }
}

/** Share a loopback socket only. Tokens, MCP session IDs and request maps stay route-local. */
export class AntigravityLocalMcpBridge {
  private readonly routes = new Map<string, Route>()
  private listener?: ReturnType<AntigravityLocalMcpBridge['listen']>

  constructor(private protectPort?: (port: number) => void | (() => void)) {}

  private listen() {
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0, maxRequestBodySize: 2 * 1024 * 1024, idleTimeout: 90,
      fetch: (request, host) => {
        if (request.headers.has('origin') || request.headers.get('host') !== '127.0.0.1:' + host.port) {
          return new Response(null, { status: 403 })
        }
        const url = new URL(request.url)
        const route = !url.search && this.routes.get(url.pathname)
        if (!route) return new Response(null, { status: 404 })
        return route.handle(request).catch(() => failure(500, -32603, 'Local MCP request failed'))
      },
    })
    try {
      const unprotect = this.protectPort?.(server.port!)
      return { server, unprotect }
    } catch (error) {
      void server.stop(true)
      throw error
    }
  }

  mount(services: LocalToolService[], runtime: RuntimeAccess) {
    const { server } = this.listener ??= this.listen()
    const paths = services.map(service => {
      const path = '/mcp/' + randomUUID()
      this.routes.set(path, new Route(service, runtime))
      return path
    })
    const specs = paths.map(path => {
      const route = this.routes.get(path)!
      return {
        kind: 'http', name: route.service.name, url: new URL(path, server.url).href,
        headers: { Authorization: route.authorization },
      } satisfies McpServerSpec
    })
    return { specs, close: () => this.unmount(paths) }
  }

  private async unmount(paths: string[]) {
    const closing = paths.map(path => {
      const route = this.routes.get(path)
      this.routes.delete(path)
      return route?.close()
    })
    if (!this.routes.size && this.listener) {
      const { server, unprotect } = this.listener
      this.listener = undefined
      closing.push(server.stop(true).finally(() => {
        if (typeof unprotect === 'function') unprotect()
      }))
    }
    await Promise.allSettled(closing)
  }
}
