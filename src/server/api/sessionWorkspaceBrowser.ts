import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import { isBrowserKey, type BrowserKey } from '../services/browserPage.js'
import type { BrowserUseService } from '../services/browserUseService.js'
import type { BrowserSessions } from '../services/browserSessions.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'

export type BrowserAccess = {
  sessions: BrowserSessions
  local: boolean
  canControl?: boolean
  signal: AbortSignal
}

export const browserWorkspacePath = /^\/api\/sessions\/([0-9a-zA-Z_-]{1,64})\/workspace\/browser$/

/** The authenticated router supplies the selected host and the viewer's live grant. */
export type BrowserViewer = { hostId: string; signal: AbortSignal; canControl: boolean; local?: boolean }

const denied = () => new Response(null, { status: 403 })
const stale = () => new Response(null, { status: 409 })
const headers = { 'Cache-Control': 'no-store' }
const fraction = z.number().min(0).lt(1)
const delta = z.number().min(-4096).max(4096)
const revision = z.number().int().positive()
const viewerId = z.uuid()
const command = z.union([
  z.strictObject({ action: z.enum(['takeover', 'resume']), revision, viewerId: viewerId.optional() }),
  z.strictObject({
    action: z.literal('input'), revision, viewerId, sequence: revision, documentId: z.number().int().nonnegative(),
    input: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('click'), x: fraction, y: fraction }),
      z.strictObject({ kind: z.literal('scroll'), x: fraction, y: fraction, deltaX: delta, deltaY: delta }),
      z.strictObject({ kind: z.literal('key'), key: z.custom<BrowserKey>(isBrowserKey), shift: z.boolean().optional() }),
      z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(8192) }),
      z.strictObject({ kind: z.literal('navigate'), url: z.string().min(1).max(8192) }),
    ]),
  }),
])

async function readCommand(request: Request, signal: AbortSignal) {
  const limit = 64 * 1024
  if (!request.body || Number(request.headers.get('content-length')) > limit) return
  const reader = request.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const chunks: Uint8Array[] = []
    let total = 0
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) return command.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      total += value.byteLength
      if (total > limit) {
        cancel()
        return
      }
      chunks.push(value)
    }
  } catch {
    return
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export async function handleBrowserAccess(request: Request, url: URL, access?: BrowserAccess) {
  if (!access || access.signal.aborted || access.sessions.signal.aborted) return denied()
  const { sessions, local, signal } = access
  const sessionId = browserWorkspacePath.exec(url.pathname)?.[1]
  if (sessionId) {
    const runId = url.searchParams.get('runId')
    const tabId = url.searchParams.get('tabId')
    if (!runId || !tabId) return stale()
    if (request.method === 'GET' && url.searchParams.get('replay') === '1') {
      return Response.json(sessions.replay(sessionId, runId, tabId), { headers })
    }
    return handleSessionWorkspaceBrowserRoute(request, sessionId, sessions.active(sessionId), {
      hostId: 'local', signal, local, canControl: local || access.canControl !== false,
    })
  }
  if (!local || url.pathname !== '/api/browser-use' || url.search) return denied()
  try {
    if (request.method === 'GET') return Response.json(await sessions.status(), { headers })
    if (request.method !== 'PUT') return new Response(null, { status: 405, headers: { Allow: 'GET, PUT' } })
    const body = await request.json().catch(() => { throw ApiError.badRequest('Invalid browser settings') })
    return Response.json(await sessions.configure(body), { headers })
  } catch (error) {
    return errorResponse(error)
  }
}

/** /api/sessions/:id/workspace/browser?runId=...&tabId=... */
export async function handleSessionWorkspaceBrowserRoute(
  request: Request,
  sessionId: string,
  service: BrowserUseService | undefined,
  viewer: BrowserViewer,
): Promise<Response> {
  const query = new URL(request.url).searchParams
  const tabId = query.get('tabId')
  const runId = query.get('runId')
  if (!service || viewer.signal.aborted || viewer.hostId !== service.owner.hostId ||
      sessionId !== service.owner.sessionId || service.signal.aborted) return denied()
  if (!tabId || runId !== service.owner.runId) return stale()
  const signal = AbortSignal.any([viewer.signal, service.signal, request.signal])
  if (signal.aborted) return denied()

  if (request.method === 'POST') {
    if (!viewer.canControl || query.has('replay')) return denied()
    const input = await readCommand(request, signal)
    if (signal.aborted) return denied()
    if (!input) return new Response(null, { status: 400 })
    const actor = { grant: viewer.signal, local: viewer.local === true, viewerId: input.viewerId }
    try {
      if (input.action === 'input') {
        await service.input({ tabId, runId, ...input, input: input.input! }, actor, signal)
      } else {
        await service.control({ tabId, runId, revision: input.revision, action: input.action }, signal, actor)
      }
      return Response.json({ ok: true }, { headers })
    } catch {
      return stale()
    }
  }

  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } })
  let history
  try {
    history = service.replay(tabId)
  } catch {
    return denied()
  }
  if (query.get('replay') === '1') return Response.json(history, { headers })

  const encoder = new TextEncoder()
  const lifetime = new AbortController()
  const view = { viewerId: randomUUID(), grant: viewer.signal, local: viewer.local === true, lifetime: lifetime.signal }
  let stop: (() => void) | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let output: ReadableStreamDefaultController<Uint8Array>
  let closed = false
  function close() {
    if (closed) return
    closed = true
    lifetime.abort()
    clearInterval(heartbeat)
    stop?.()
    signal.removeEventListener('abort', revoke)
    try { output.close() } catch { /* Consumer already closed. */ }
  }
  function send(data: unknown) {
    if (closed) return
    if ((output.desiredSize ?? 0) <= 0) return close()
    output.enqueue(encoder.encode('data: ' + JSON.stringify(data) + '\n\n'))
  }
  function revoke() {
    if (!request.signal.aborted) send({ type: 'revoked' })
    close()
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { output = controller },
    cancel: close,
  }, { highWaterMark: 4 })
  signal.addEventListener('abort', revoke, { once: true })
  try {
    stop = service.watch(tabId, event => {
      send({
        type: 'event', event,
        canControl: viewer.canControl && service.canControl(tabId, view),
        canInput: viewer.canControl && service.canInput(tabId, view),
      })
      if (event.state === 'closed') close()
    }, viewer.canControl ? view : undefined)
    send({
      type: 'history', events: history,
      canControl: viewer.canControl && service.canControl(tabId, view),
      ...(viewer.canControl && { viewerId: view.viewerId }),
    })
    heartbeat = setInterval(() => send({ type: 'heartbeat' }), 10_000)
  } catch {
    close()
    return stale()
  }
  return new Response(stream, {
    headers: { ...headers, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' },
  })
}
