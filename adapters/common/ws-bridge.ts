import { adapterMigrationLifecycle } from './migration-lifecycle.js'
/**
 * WebSocket Bridge
 *
 * 封装与 Claude Code Desktop 服务端 /ws/:sessionId 的通信。
 * 管理 chatId → sessionId 映射，自动重连，心跳。
 */

import WebSocket from 'ws'
import { currentInboundPowerLease } from './inbound-power-activity.js'
import { readLegacyProductEnv } from '../../src/shared/brandCompatibility'

/** Attachment reference — mirrors src/server/ws/events.ts AttachmentRef.
 *  The server will either (a) write base64 `data` to
 *  <data-root>/uploads/{sessionId}/ and convert to ImageBlockParam, or
 *  (b) read `path` from disk and inject `@"path"` into the prompt. */
export type AttachmentRef = {
  type: 'file' | 'image'
  name?: string
  path?: string
  data?: string      // base64 payload (images)
  mimeType?: string
}

/** Server → Client message (mirrors src/server/ws/events.ts ServerMessage) */
export type ServerMessage = {
  type: string
  [key: string]: any
}

function validServerMessage(message: ServerMessage): boolean {
  const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0
  const anchor = (value: unknown) => value === null || (id(value) && value.length <= 256)
  switch (message.type) {
    case 'input_committed':
      return id(message.messageUuid) && anchor(message.replyAnchor)
    case 'input_turn_start':
    case 'input_turn_snapshot':
      return Array.isArray(message.messageUuids) && message.messageUuids.every(id)
    case 'user_message_replay':
      return typeof message.content === 'string' && (message.messageUuid === undefined || id(message.messageUuid))
    case 'permission_requests_snapshot':
      return ['toolRequestIds', 'computerUseRequestIds'].every((key) =>
        message[key] === undefined ||
        (Array.isArray(message[key]) && message[key].every(id)),
      ) && typeof message.turnActive === 'boolean'
    case 'permission_request':
      return id(message.requestId) && typeof message.toolName === 'string' &&
        (message.autoAnswerDeadline === undefined || message.autoAnswerDeadline === null ||
          (typeof message.autoAnswerDeadline === 'number' && Number.isFinite(message.autoAnswerDeadline)))
    case 'computer_use_permission_request':
      return id(message.requestId) && !!message.request && typeof message.request === 'object' && !Array.isArray(message.request)
    case 'permission_resolved':
      return id(message.requestId) && ['tool', 'computer_use'].includes(message.permissionType) &&
        (message.allowed === undefined || typeof message.allowed === 'boolean')
    case 'error':
      return typeof message.message === 'string' && typeof message.code === 'string' &&
        (message.replyAnchor === undefined || anchor(message.replyAnchor)) &&
        (message.requestId === undefined || (id(message.requestId) && ['tool', 'computer_use'].includes(message.permissionType))) &&
        (message.approvalOutcome === undefined || (message.requestId !== undefined && ['rejected', 'uncertain'].includes(message.approvalOutcome)))
    default:
      return true
  }
}

/** Callback for server messages */
export type MessageHandler = (msg: ServerMessage) => void

type Session = {
  sessionId: string
  ws: WebSocket
  replyOwner: string
  reconnectAttempts: number
  reconnectTimer: ReturnType<typeof setTimeout> | null
  /** Last traffic either way; heartbeats do not count. */
  lastActivityAt: number
  lastInboundAt: number
  closed: AbortController
  /** A user turn the server has not finished yet. */
  turnActive: boolean
  /**
   * The CLI's own run state (`session_state_changed`). It stays running while
   * background tasks run and through the replies their results trigger.
   */
  cliRunning: boolean
  /** Approval requests still waiting for the user. */
  pendingRequests: Set<string>
  pendingComputerUseRequests: Set<string>
}

const HEARTBEAT_INTERVAL_MS = 30_000
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30_000
const MAX_RECONNECT_ATTEMPTS = 10
/**
 * A chat's socket keeps its session's CLI — and the MCP servers under it —
 * alive on the desktop host for as long as it stays open (#1485). After this
 * long without any traffic, with nothing running and nothing waiting for an
 * approval, the socket is closed; the chat's next message reopens it through
 * restoreStoredSessionBinding, at the cost of one CLI start.
 */
export const IDLE_SESSION_RELEASE_MS = 30 * 60_000

export type WsBridgeOptions = {
  idleReleaseMs?: number
  heartbeatIntervalMs?: number
  heartbeatTimeoutMs?: number
  onDisconnect?: (chatId: string) => void
  now?: () => number
}

export class WsBridge {
  private sessions = new Map<string, Session>()
  /** Single handler per chatId — separate from sessions so reconnect doesn't duplicate */
  private handlers = new Map<string, MessageHandler>()
  /** Per-chat FIFO queue of in-flight handler promises.
   *  Ensures an async handler for message N completes before handler for N+1
   *  starts, preventing state races at `await` points. */
  private handlerChains = new Map<string, Promise<void>>()
  private serverUrl: string
  private platform: string
  private localAccessToken: string | null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private destroyed = false
  private readonly idleReleaseMs: number
  private readonly heartbeatTimeoutMs: number
  private readonly onDisconnect?: (chatId: string) => void
  private readonly now: () => number

  constructor(
    serverUrl: string,
    platform: string,
    localAccessToken = readLegacyProductEnv('LOCAL_ACCESS_TOKEN'),
    options: WsBridgeOptions = {},
  ) {
    this.serverUrl = serverUrl.replace(/\/$/, '')
    this.platform = platform
    this.localAccessToken = localAccessToken?.trim() || null
    this.idleReleaseMs = options.idleReleaseMs ?? IDLE_SESSION_RELEASE_MS
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 3 * HEARTBEAT_INTERVAL_MS
    this.onDisconnect = options.onDisconnect
    this.now = options.now ?? Date.now
    this.startHeartbeat(options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS)
  }

  /** Connect to a session with a known sessionId. Returns false if already connected. */
  connectSession(chatId: string, sessionId: string): boolean {
    if (this.destroyed) return false
    const existing = this.sessions.get(chatId)
    if (existing && existing.ws.readyState === WebSocket.OPEN) {
      return false
    }
    this.connect(chatId, sessionId)
    return true
  }

  /** Send a user message to the session bound to chatId. */
  sendUserMessage(
    chatId: string,
    content: string,
    attachments?: AttachmentRef[],
    powerActivityLeaseId?: string,
    replyAnchor?: string | null,
  ): boolean {
    const lease = currentInboundPowerLease(chatId)
    const payload: Record<string, unknown> = { type: 'user_message', content }
    if (replyAnchor !== undefined) payload.replyAnchor = replyAnchor
    if (attachments && attachments.length > 0) {
      payload.attachments = attachments
    }
    const leaseId = powerActivityLeaseId ?? lease?.id
    if (leaseId) payload.powerActivityLeaseId = leaseId
    const sent = this.send(chatId, payload)
    if (sent && lease && leaseId === lease.id) lease.transferred = true
    return sent
  }

  /** Respond to a permission request.
   *
   * @param rule - optional rule name to make the permission persistent.
   *   Currently the server supports `'always'`, which uses the CLI's
   *   permission_suggestions to produce updatedPermissions so the same
   *   tool call won't prompt again in this session. Omit for one-shot allow. */
  sendPermissionResponse(
    chatId: string,
    requestId: string,
    allowed: boolean,
    rule?: string,
  ): boolean {
    const message: Record<string, unknown> = {
      type: 'permission_response',
      requestId,
      allowed,
    }
    if (rule) message.rule = rule
    return this.send(chatId, message)
  }

  /** Ask the bound owner for authoritative state without replaying a decision. */
  requestSyncState(chatId: string): boolean {
    return this.send(chatId, { type: 'sync_state' })
  }

  /** Stop the current generation. */
  sendStopGeneration(chatId: string): boolean {
    return this.send(chatId, { type: 'stop_generation' })
  }

  /** Register (or replace) the handler for server messages on a specific chatId. */
  onServerMessage(chatId: string, handler: MessageHandler): void {
    this.handlers.set(chatId, handler)
  }

  getSessionId(chatId: string): string | null {
    return this.sessions.get(chatId)?.sessionId ?? null
  }

  isSessionOpen(chatId: string, sessionId?: string): boolean {
    const session = this.sessions.get(chatId)
    if (!session) return false
    if (sessionId && session.sessionId !== sessionId) return false
    return session.ws.readyState === WebSocket.OPEN
  }

  /** Reset session for a chatId (e.g. /new command). */
  resetSession(chatId: string): void {
    const session = this.sessions.get(chatId)
    if (session) {
      if (session.reconnectTimer) clearTimeout(session.reconnectTimer)
      this.closeSocket(session, 1000, 'session reset')
      this.sessions.delete(chatId)
    }
    this.handlers.delete(chatId)
    this.handlerChains.delete(chatId)
  }

  /** Has a session (connected or handler registered) for chatId. */
  hasSession(chatId: string): boolean {
    return this.sessions.has(chatId) || this.handlers.has(chatId)
  }

  /** Destroy all sessions. */
  destroy(): void {
    this.destroyed = true
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    for (const [, session] of this.sessions) {
      if (session.reconnectTimer) clearTimeout(session.reconnectTimer)
      this.closeSocket(session, 1000, 'bridge destroyed')
    }
    this.sessions.clear()
    this.handlers.clear()
    this.handlerChains.clear()
  }

  // ------- internal -------

  private connect(chatId: string, sessionId: string): void {
    const url = new URL(`${this.serverUrl}/ws/${sessionId}`)
    if (this.localAccessToken) {
      url.searchParams.set('token', this.localAccessToken)
    }
    const prev = this.sessions.get(chatId)
    const carried = prev?.sessionId === sessionId ? prev : undefined
    const replyOwner = carried?.replyOwner ?? crypto.randomUUID()
    const ws = new WebSocket(url, {
      handshakeTimeout: 10_000,
      headers: this.localAccessToken ? { 'x-echoflow-reply-owner': replyOwner } : undefined,
    })

    // Cancel any pending reconnect timer for this chatId
    if (prev) {
      if (prev.reconnectTimer) clearTimeout(prev.reconnectTimer)
      this.closeSocket(prev, 1000, 'session replaced')
    }

    // A reconnect to the same session is not new activity; its snapshot on
    // open refreshes the turn and approval state.
    const session: Session = {
      sessionId,
      ws,
      replyOwner,
      reconnectAttempts: prev?.reconnectAttempts ?? 0,
      reconnectTimer: null,
      lastActivityAt: carried?.lastActivityAt ?? this.now(),
      lastInboundAt: this.now(),
      closed: new AbortController(),
      turnActive: carried?.turnActive ?? false,
      cliRunning: false,
      pendingRequests: carried?.pendingRequests ?? new Set(),
      pendingComputerUseRequests: carried?.pendingComputerUseRequests ?? new Set(),
    }
    this.sessions.set(chatId, session)

    ws.on('open', () => {
      console.log(`[WsBridge] Connected: ${sessionId}`)
      session.lastInboundAt = this.now()
      session.reconnectAttempts = 0
    })

    ws.on('message', (raw) => {
      let msg: ServerMessage
      try {
        msg = JSON.parse(raw.toString())
      } catch (err) {
        console.error('[WsBridge] Parse error:', err)
        return
      }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string' || !validServerMessage(msg)) return
      if (this.sessions.get(chatId) !== session) return
      session.lastInboundAt = this.now()
      if (msg.type === 'pong') return
      this.trackInbound(session, msg)
      if (!this.handlers.has(chatId)) return

      // Serialize per-chat handler calls: chain each message onto the previous
      // one so a slow handler (e.g. one awaiting im.message.create) fully
      // finishes before the next message's handler runs. This prevents state
      // races where a later message reads stale map entries set up by an
      // earlier-but-still-in-flight handler.
      const prev = this.handlerChains.get(chatId) ?? Promise.resolve()
      const next = adapterMigrationLifecycle.track(prev
        .catch(() => {}) // upstream errors must not poison the chain
        .then(() => {
          // Resetting a chat cannot cancel promises already queued for its old
          // socket. Recheck ownership when delivery actually starts, then use
          // the current handler so restoration's temporary buffer cannot trap
          // initial status/permission frames after the live handler replaces it.
          if (this.sessions.get(chatId) !== session) return
          return this.handlers.get(chatId)?.(msg)
        })
        .catch((err) => {
          console.error(`[WsBridge] Handler error on ${chatId}:`, err)
        }))
      this.handlerChains.set(chatId, next)
    })

    ws.on('close', (code, reason) => {
      console.log(`[WsBridge] Disconnected: ${sessionId} (${code}: ${reason})`)
      if (this.sessions.get(chatId) !== session) return
      session.closed.abort()
      this.onDisconnect?.(chatId)
      if (code === 1000) {
        if (session.reconnectTimer) clearTimeout(session.reconnectTimer)
        this.sessions.delete(chatId)
        this.handlers.delete(chatId)
        this.handlerChains.delete(chatId)
        return
      }
      this.scheduleReconnect(chatId, sessionId)
    })

    ws.on('error', (err) => {
      console.error(`[WsBridge] Error on ${sessionId}:`, err.message)
    })
  }

  private closeSocket(session: Session, code: number, reason: string): void {
    session.closed.abort()
    const ws = session.ws
    ws.removeAllListeners()
    if (ws.readyState === WebSocket.CLOSED) return

    // Keep a temporary error sink after detaching the session listeners so a
    // close-time transport error cannot surface as an unhandled EventEmitter
    // error.
    const swallowTeardownError = () => {}
    ws.on('error', swallowTeardownError)
    ws.once('close', () => {
      ws.removeListener('error', swallowTeardownError)
    })
    // A pending handshake may never settle; abort it rather than retaining it.
    if (ws.readyState === WebSocket.CONNECTING) ws.terminate()
    else ws.close(code, reason)
  }

  /** Wait until the WebSocket for chatId is open. Resolves false on timeout or error. */
  waitForOpen(chatId: string, timeoutMs = 10_000): Promise<boolean> {
    const session = this.sessions.get(chatId)
    if (!session || session.closed.signal.aborted) return Promise.resolve(false)
    if (session.ws.readyState === WebSocket.OPEN) return Promise.resolve(true)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        cleanup()
        resolve(false)
      }, timeoutMs)
      const onOpen = () => { cleanup(); resolve(true) }
      const onError = () => { cleanup(); resolve(false) }
      const onClose = () => { cleanup(); resolve(false) }
      const cleanup = () => {
        clearTimeout(timer)
        session.ws.removeListener('open', onOpen)
        session.ws.removeListener('error', onError)
        session.ws.removeListener('close', onClose)
        session.closed.signal.removeEventListener('abort', onClose)
      }
      session.closed.signal.addEventListener('abort', onClose, { once: true })
      session.ws.once('open', onOpen)
      session.ws.once('error', onError)
      session.ws.once('close', onClose)
    })
  }

  private send(chatId: string, message: Record<string, unknown>): boolean {
    const session = this.sessions.get(chatId)
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      console.warn(`[WsBridge] Cannot send to ${chatId}: session not ready`)
      return false
    }
    session.ws.send(JSON.stringify(message))
    session.lastActivityAt = this.now()
    if (message.type === 'user_message') session.turnActive = true
    return true
  }

  private trackInbound(session: Session, msg: ServerMessage): void {
    session.lastActivityAt = this.now()
    switch (msg.type) {
      case 'status':
        session.turnActive = msg.state !== 'idle'
        break
      case 'message_complete':
        session.turnActive = false
        break
      case 'error':
        if (msg.requestId === undefined) session.turnActive = false
        break
      case 'permission_request':
        session.pendingRequests.add(msg.requestId)
        break
      case 'computer_use_permission_request':
        session.pendingComputerUseRequests.add(msg.requestId)
        break
      case 'permission_resolved':
        if (msg.permissionType === 'tool') session.pendingRequests.delete(msg.requestId)
        else session.pendingComputerUseRequests.delete(msg.requestId)
        break
      case 'permission_requests_snapshot':
        session.turnActive = msg.turnActive
        if (msg.toolRequestIds !== undefined) session.pendingRequests = new Set(msg.toolRequestIds)
        if (msg.computerUseRequestIds !== undefined) session.pendingComputerUseRequests = new Set(msg.computerUseRequestIds)
        break
      case 'system_notification':
        if (msg.subtype === 'session_state_changed') {
          session.cliRunning = msg.data?.state === 'running'
        }
        break
    }
  }

  /**
   * Counts as activity for a chat whose socket is about to be used, so the
   * idle sweep cannot close it between a caller's check and its send.
   */
  markActive(chatId: string): void {
    const session = this.sessions.get(chatId)
    if (session) session.lastActivityAt = this.now()
  }

  /**
   * Closes the sockets of chats quiet for the idle period (see
   * IDLE_SESSION_RELEASE_MS). A chat whose turn runs, whose CLI still works on
   * background tasks, or that waits on an approval keeps its socket. The
   * chat's binding is the adapter's and stays, so its next message reconnects.
   */
  releaseIdleSessions(): string[] {
    const released: string[] = []
    const now = this.now()
    for (const [chatId, session] of this.sessions) {
      if (
        session.ws.readyState !== WebSocket.OPEN ||
        session.turnActive ||
        session.cliRunning ||
        session.pendingRequests.size > 0 ||
        session.pendingComputerUseRequests.size > 0 ||
        now - session.lastActivityAt < this.idleReleaseMs
      ) continue
      console.log(`[WsBridge] Releasing idle session ${session.sessionId} (chat ${chatId})`)
      this.resetSession(chatId)
      released.push(chatId)
    }
    return released
  }

  private scheduleReconnect(chatId: string, sessionId: string): void {
    if (this.destroyed) return
    const session = this.sessions.get(chatId)
    if (!session) return
    if (session.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      console.error(`[WsBridge] Max reconnect attempts reached for ${sessionId}, giving up`)
      this.sessions.delete(chatId)
      this.handlers.delete(chatId)
      this.handlerChains.delete(chatId)
      return
    }

    session.reconnectAttempts++
    const delay = Math.min(
      RECONNECT_BASE_MS * Math.pow(2, session.reconnectAttempts - 1),
      RECONNECT_MAX_MS,
    )
    console.log(`[WsBridge] Reconnecting ${sessionId} in ${delay}ms (attempt ${session.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`)
    session.reconnectTimer = setTimeout(() => {
      if (this.destroyed) return
      if (this.sessions.get(chatId) === session) {
        this.connect(chatId, sessionId)
      }
    }, delay)
  }

  private startHeartbeat(intervalMs: number): void {
    this.heartbeatTimer = setInterval(() => {
      this.releaseIdleSessions()
      for (const [, session] of this.sessions) {
        if (session.ws.readyState === WebSocket.OPEN) {
          if (this.now() - session.lastInboundAt >= this.heartbeatTimeoutMs) {
            session.ws.terminate()
            continue
          }
          try {
            session.ws.send(JSON.stringify({ type: 'ping' }))
          } catch {
            session.ws.terminate()
          }
        }
      }
    }, intervalMs)
  }
}
