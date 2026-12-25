/**
 * Shared ACP lifecycle for dsh and Antigravity. Each connection owns one
 * child process. The upper layers only receive product contract events.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { antigravityEnvironment } from '../../shared/antigravityEnvironment.js'
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
  type ActiveSession,
  type ContentBlock,
  type PromptResponse,
  type NewSessionResponse,
  type ResumeSessionResponse,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk'
import { dshBaselineCapabilities } from './capabilitySnapshot.js'
import { createAcpConfiguration } from './acpConfiguration.js'
import { acpLabel, configOptions, projectSessionUpdate, toolDisplayText } from './acpProjection.js'
import { acpExecutorWarning, acpRequestFailure, sessionTokens } from './acpRequest.js'
import { acpChildSession, acpParentId, acpToolPreview } from './acpTools.js'
import { projectElicitation } from './acpElicitation.js'
import {
  RuntimeBusyError,
  RuntimeConfigurationUnknownError,
  RuntimeStartupError,
  UnsupportedRuntimeCapabilityError,
  type ApprovalDecision,
  type RuntimeAnswer,
  type InterruptResult,
  type McpServerSpec,
  type NewSessionInput,
  type RuntimeConnection,
  type RuntimeCapabilities,
  type RuntimeDriver,
  type RuntimeEvent,
  type RuntimeEventBody,
  type RuntimeExit,
  type RuntimeInstallation,
  type RuntimeProbe,
  type RuntimeRequestFailure,
  type RuntimeSession,
  type RuntimeSnapshot,
  type RuntimeToolPreview,
  type RuntimeTurnTiming,
  type RuntimeStartInput,
  type UserTurn,
} from './contract.js'
import { createEventStamper } from './eventStamp.js'
import { PRODUCT_CLI_COMMAND } from '../../utils/productIdentity.generated.js'

export type DshDriverOptions = {
  acpFlag?: () => '--stdio' | '--process-per-session'
  resolveCommand?: (installation: RuntimeInstallation) => string[]
  spawn?: typeof nodeSpawn
  now?: () => number
  newApprovalId?: () => string
  interruptTimeoutMs?: number
  closeTimeoutMs?: number
  /** Budget for a session close, across interrupt and session/close together. */
  sessionCloseTimeoutMs?: number
  /** Budget for opening a session, across session/new and the config options. */
  sessionOpenTimeoutMs?: number
  /** Quiet period that ends a turn the engine started on its own. */
  engineTurnIdleMs?: number
  /** Events held for a consumer that stopped reading before the oldest are dropped. */
  turnBufferLimit?: number
}

const STARTUP_TIMEOUT_MS = 15_000
const MAX_RECENT_TERMINAL_CALLS = 256

type PermissionParams = {
  sessionId: string
  toolCall: { title?: string | null; [key: string]: unknown }
  options: Array<{ optionId: string; name: string; kind: string }>
}

type PermissionResponse =
  | { outcome: { outcome: 'cancelled' } }
  | { outcome: { outcome: 'selected'; optionId: string } }

type PendingApproval = {
  options: Set<string>
  resolve(decision: { optionId: string | null; decidedBy: ApprovalDecision['decidedBy']; answer?: RuntimeAnswer }): void
}

type TurnReason = Extract<RuntimeEventBody, { kind: 'turn.completed' }>['reason']

type TurnChannel = {
  push(event: RuntimeEvent): void
  close(): void
  next(): Promise<IteratorResult<RuntimeEvent>>
}

type TurnTool = {
  toolUseId: string
  started: boolean
  summary?: string
  preview?: RuntimeToolPreview
  nativeInput?: Record<string, unknown>
}

type ModelTimer = {
  startedAt: number
  /** Set once an assistant chunk has been attributed to this turn. */
  streamed?: boolean
  phaseStart?: number
  decodeStart?: number
  lastChunkAt?: number
  apiMs: number
  decodeMs: number
  ttftMs: number
}

/** A model request begins when the prompt is sent and again after every tool or approval wait. */
function startModelPhase(timer: ModelTimer, at: number) {
  if (timer.phaseStart !== undefined) return
  timer.phaseStart = at
  timer.decodeStart = undefined
  timer.lastChunkAt = undefined
}

/**
 * Close the open request phase. Called when the engine hands control to a tool
 * or asks for permission, and again when the turn ends, so neither wait counts
 * as model time.
 */
function pauseModelTimer(timer: ModelTimer | undefined, at: number) {
  if (!timer || timer.phaseStart === undefined) return
  timer.apiMs += Math.max(0, at - timer.phaseStart)
  if (timer.decodeStart !== undefined && timer.lastChunkAt !== undefined) {
    timer.decodeMs += Math.max(0, timer.lastChunkAt - timer.decodeStart)
  }
  timer.phaseStart = undefined
  timer.decodeStart = undefined
  timer.lastChunkAt = undefined
}

/**
 * One assistant chunk arrived. The first chunk of a phase is the time-to-first-token,
 * measured from that phase's own request start, so a retry or a tool gap does not
 * leak into it. Later chunks widen the decode span.
 */
function recordModelActivity(timer: ModelTimer, at: number) {
  const requestStart = timer.phaseStart ?? at
  startModelPhase(timer, at)
  timer.streamed = true
  if (timer.decodeStart === undefined) {
    timer.decodeStart = at
    timer.lastChunkAt = at
    timer.ttftMs += Math.max(0, at - requestStart)
  } else {
    timer.lastChunkAt = at
  }
}

/** Only plain objects are kept as the raw input a later sparse update merges into. */
function rawInputObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string' && raw.length <= 128 * 1024) {
    try { raw = JSON.parse(raw) } catch { return {} }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw as Record<string, unknown> } : {}
}

type TurnState = {
  warning?: RuntimeRequestFailure
  retryTimer?: ReturnType<typeof setTimeout>
  retries?: number
  receivedOutput?: boolean
  detachedWake?: boolean
  promptPending?: boolean
  timer?: ModelTimer
  preCompactTokens?: number
  isCompact?: boolean
  /** The `used` of the last usage_update this turn received, when any. */
  lastUsageUpdateUsed?: number
  /** Characters of assistant text streamed this turn; a compact turn's summary is sized from it. */
  streamedChars?: number
  /** The user text this turn sent, for the first-turn baseline estimate. */
  promptChars?: number
  latestUsage?: PromptResponse['usage']
  promptRevision?: number
  preparingApprovals?: number
  beforeTool?: UserTurn['beforeTool']
  resolveLocalTool?: UserTurn['resolveLocalTool']
  interruptRequested?: boolean
  channel: TurnChannel
  finished: Promise<void>
  settle(): void
  done: boolean
}

/** The token figures a prompt response carries, with the cache and thought semantics real AGY uses. */
type PromptUsageDetails = {
  inputTokens: number
  outputTokens: number
  /** Output tokens that were a response rather than reasoning. */
  responseOutputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  totalTokens: number
}

type TurnChannelOptions = {
  /** Bound on events held for a consumer that stopped reading. */
  limit: number
  /** The warning to leave in the stream when the bound is hit. */
  overflowEvent: () => RuntimeEvent
}

/** Real `agy acp` reports `outputTokens` inclusive of `thoughtTokens`; a total that proves that keeps the response part separate. */
function readPromptUsageDetails(usage: PromptResponse['usage'] | undefined | null): PromptUsageDetails | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
  const inputTokens = count(usage.inputTokens)
  const rawOutputTokens = count(usage.outputTokens)
  const thoughtTokens = count(usage.thoughtTokens)
  const cacheReadTokens = count(usage.cachedReadTokens)
  const cacheCreationTokens = count(usage.cachedWriteTokens)
  const promptTokens = inputTokens + cacheReadTokens + cacheCreationTokens
  const reportedTotal = count(usage.totalTokens)
  const thoughtIncludedInOutput =
    thoughtTokens > 0 &&
    rawOutputTokens >= thoughtTokens &&
    reportedTotal > 0 &&
    Math.abs(reportedTotal - (promptTokens + rawOutputTokens)) <
      Math.abs(reportedTotal - (promptTokens + rawOutputTokens + thoughtTokens))
  return {
    inputTokens,
    outputTokens: thoughtIncludedInOutput ? rawOutputTokens : rawOutputTokens + thoughtTokens,
    responseOutputTokens: thoughtIncludedInOutput ? Math.max(0, rawOutputTokens - thoughtTokens) : rawOutputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    totalTokens: reportedTotal > 0 ? reportedTotal : promptTokens + rawOutputTokens + thoughtTokens,
  }
}

/**
 * Whether a `used` reading is the CHECKPOINT summarization request itself: the
 * whole pre-compact window went in and the summary came out, so it equals the
 * request total or sits between its prompt part and that total.
 */
function isCheckpointRequestUsage(used: number, requestTotalTokens: number, summaryTokens: number): boolean {
  if (requestTotalTokens <= 0) return false
  const promptOnly = Math.max(0, requestTotalTokens - summaryTokens)
  return used === requestTotalTokens || (promptOnly > 0 && used >= promptOnly && used <= requestTotalTokens)
}

function createTurnChannel(options: TurnChannelOptions): TurnChannel {
  const limit = Math.max(1, options.limit)
  const buffer: RuntimeEvent[] = []
  const waiters: Array<(result: IteratorResult<RuntimeEvent>) => void> = []
  let closed = false
  let overflowPending = false

  const settle = () => {
    while (waiters.length > 0) {
      if (buffer.length > 0) {
        const event = buffer.shift()!
        waiters.shift()!({ done: false, value: event })
      } else if (closed) {
        waiters.shift()!({ done: true, value: undefined })
      } else {
        return
      }
    }
  }

  return {
    push(event) {
      if (closed) return
      // A consumer that walked away must not grow this forever. Drop the oldest
      // events — never the terminal one — and say once that it happened.
      while (buffer.length >= limit) {
        const index = buffer.findIndex((buffered) => buffered.kind !== 'turn.completed')
        if (index === -1) break
        buffer.splice(index, 1)
        overflowPending = true
      }
      buffer.push(event)
      settle()
    },
    close() {
      closed = true
      settle()
    },
    next() {
      if (overflowPending) {
        overflowPending = false
        return Promise.resolve({ done: false, value: options.overflowEvent() })
      }
      if (buffer.length > 0) return Promise.resolve({ done: false, value: buffer.shift()! })
      if (closed) return Promise.resolve({ done: true, value: undefined })
      return new Promise((resolve) => waiters.push(resolve))
    },
  }
}

/** Resolves `true` when the promise did not settle in time. */
function settleWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), timeoutMs)
    timer.unref?.()
    void promise.then(
      () => {
        clearTimeout(timer)
        resolve(false)
      },
      () => {
        clearTimeout(timer)
        resolve(false)
      },
    )
  })
}

/** Fails a request the engine never answers, so the caller is not stuck. */
async function withBudget<T>(promise: Promise<T>, timeoutMs: number, message: string | Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(typeof message === 'string' ? new Error(message) : message), timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** Only what the agent declared in the handshake may be claimed as native. */
function capabilitiesFromHandshake(
  handshake: { agentCapabilities?: Record<string, unknown> } | null,
): RuntimeCapabilities {
  const capabilities = dshBaselineCapabilities()
  const prompt = handshake?.agentCapabilities?.promptCapabilities as { image?: unknown } | undefined
  if (prompt?.image === true) {
    capabilities.prompt.image = { state: 'native', source: 'handshake' }
  }
  const mcp = handshake?.agentCapabilities?.mcpCapabilities as { http?: unknown } | undefined
  if (mcp?.http === true) {
    capabilities.extensions.mcpHttp = { state: 'native', source: 'handshake' }
  }
  return capabilities
}

type PromptContent = ContentBlock[]

/** Text first, then attachments, then references — the order the user built. */
function promptBlocks(turn: UserTurn): PromptContent {
  const blocks: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mimeType: string; data: string }
    | { type: 'resource_link'; uri: string; name: string }
  > = [{ type: 'text', text: turn.text }]
  for (const attachment of turn.attachments ?? []) {
    blocks.push({ type: 'image', mimeType: attachment.mimeType, data: attachment.dataBase64 })
  }
  for (const reference of turn.references ?? []) {
    blocks.push({ type: 'resource_link', uri: reference.uri, name: reference.label ?? reference.uri })
  }
  return blocks as PromptContent
}

/** ACP spells env vars and headers as arrays of pairs, not maps. */
function pairs(map: Record<string, string> | undefined) {
  return Object.entries(map ?? {}).map(([name, value]) => ({ name, value }))
}

function toAcpMcpServer(server: McpServerSpec) {
  return server.kind === 'http'
    ? { type: 'http' as const, name: server.name, url: server.url, headers: pairs(server.headers) }
    : { name: server.name, command: server.command, args: server.args ?? [], env: pairs(server.env) }
}

function approvalEffect(kind: string) {
  switch (kind) {
    case 'allow_once':
      return 'allow-once' as const
    case 'allow_always':
      return 'allow-always' as const
    case 'reject_once':
      return 'deny' as const
    default:
      return 'other' as const
  }
}

function turnReason(stopReason: string): TurnReason {
  switch (stopReason) {
    case 'end_turn':
    case 'cancelled':
    case 'max_tokens':
    case 'refusal':
      return stopReason
    default:
      // max_turn_requests cuts the turn short; the contract has no reason for it.
      return 'error'
  }
}

function antigravityAccountFingerprint(response: NewSessionResponse): string | undefined {
  const record = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : undefined
  const metadata = record(response._meta?.antigravity)
  const account = record(record(response)?.account) ?? record(metadata?.account) ?? record(metadata?.user)
  const id = typeof account?.id === 'string' ? account.id.trim() : ''
  const email = typeof account?.email === 'string' ? account.email.trim().toLowerCase() : ''
  if (!id && !email) return undefined
  return createHash('sha256').update(id ? 'id:' + id : 'email:' + email).digest('hex')
}

export function createDshDriver(options: DshDriverOptions = {}): RuntimeDriver {
  return createAcpDriver('dsh', options)
}

export function createAntigravityDriver(options: DshDriverOptions = {}): RuntimeDriver {
  return createAcpDriver('antigravity', options)
}

function createAcpDriver(engineId: 'dsh' | 'antigravity', options: DshDriverOptions): RuntimeDriver {
  const antigravity = engineId === 'antigravity'
  const spawn = options.spawn ?? nodeSpawn
  const now = options.now ?? Date.now
  const newApprovalId = options.newApprovalId ?? (() => randomUUID())
  const interruptTimeoutMs = options.interruptTimeoutMs ?? 5_000
  const closeTimeoutMs = options.closeTimeoutMs ?? 10_000
  const sessionCloseTimeoutMs = options.sessionCloseTimeoutMs ?? 2_000
  const sessionOpenTimeoutMs = options.sessionOpenTimeoutMs ?? 15_000
  const engineTurnIdleMs = options.engineTurnIdleMs ?? 1_000
  const turnBufferLimit = options.turnBufferLimit ?? 2_000

  async function connect(input: RuntimeStartInput, acpFlag = options.acpFlag?.() ?? '--stdio'): Promise<RuntimeConnection> {
    if (antigravity && input.installation.location.kind !== 'local') throw new Error('Antigravity requires a local installation')
    const [command, ...args] = options.resolveCommand?.(input.installation) ??
      [input.installation.executablePath, ...(antigravity ? ['acp', acpFlag] : [])]
    const deadline = now() + (input.startupTimeoutMs ?? STARTUP_TIMEOUT_MS)
    const child = spawn(command, args, {
      cwd: input.cwd,
      env: { ...(antigravity ? antigravityEnvironment(process.env) : process.env), ...input.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stderr = ''
    let receivedOutput = false
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 64_000) stderr += chunk.toString()
    })

    const stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        const endInput = () => {
          try {
            controller.close()
          } catch {
            // already closed by the connection teardown or the other event
          }
        }
        child.stdout?.on('data', (chunk: Buffer) => {
          receivedOutput = true
          try {
            controller.enqueue(new Uint8Array(chunk))
          } catch {
            // the connection closed its reader; late engine output has no one
            // to read it, and throwing here is uncaught and kills the server
          }
        })
        child.stdout?.on('end', endInput)
        // A destroyed pipe emits 'close' without 'end'. Closing, not erroring,
        // keeps a normal end's still-queued tail when 'close' follows it.
        child.stdout?.on('close', endInput)
        child.stdout?.on('error', (error) => {
          try {
            controller.error(error)
          } catch {
            // the stream already ended; erroring a closed controller throws
            // here, and an uncaught throw in an event handler kills the server
          }
        })
      },
    })
    const stdin = new WritableStream<Uint8Array>({
      write(chunk) {
        child.stdin?.write(chunk)
      },
      close() {
        child.stdin?.end()
      },
    })

    let exit: RuntimeExit | null = null
    let settleExit: ((value: RuntimeExit) => void) | null = null
    const exited = new Promise<RuntimeExit>((resolve) => {
      settleExit = resolve
    })
    const exitListeners = new Set<(value: RuntimeExit) => void>()
    const recordExit = (value: RuntimeExit) => {
      if (exit !== null) return
      exit = value
      settleExit?.(value)
      for (const listener of exitListeners) listener(value)
    }
    child.once('exit', (code, signal) => recordExit({ code, signal }))
    // An engine that stops reading stdin cannot receive another prompt; without
    // this listener the next write raises an uncaught EPIPE and takes the server
    // down with it.
    child.stdin?.on('error', () => recordExit({ code: null, signal: null }))

    let startupReject: ((error: RuntimeStartupError) => void) | null = null
    const startupFailure = new Promise<never>((_, reject) => {
      startupReject = reject
    })
    startupFailure.catch(() => {
      // startup may win the race; a late rejection is not an unhandled error
    })
    const failStartup = (message: string) => {
      startupReject?.(new RuntimeStartupError(message, stderr))
    }
    child.once('exit', (code, signal) => {
      failStartup(`the ${engineId} runtime exited during startup (code ${String(code)}, signal ${String(signal)})`)
    })
    child.once('error', (error: Error) => {
      recordExit({ code: null, signal: null })
      failStartup(`failed to launch ${command}: ${error.message}`)
    })

    const app = client({ name: PRODUCT_CLI_COMMAND })
    const sessions = new Map<string, ReturnType<typeof createSession>>()
    // An agent can publish its catalog before session/new or resume returns.
    // Keep only the last catalog per opening native id, never a reply or a tool.
    const openingCommands = new Map<string, Extract<RuntimeEventBody, { kind: 'commands.changed' }>>()
    let openingCount = 0
    if (antigravity) {
      app.onRequest(CLIENT_METHODS.elicitation_create, async ({ params, signal }) => {
        if (params.mode !== 'form' || !('sessionId' in params) || typeof params.sessionId !== 'string') {
          return { action: 'decline' as const }
        }
        const session = sessions.get(params.sessionId)
        if (!session) return { action: 'cancel' as const }
        return session.ask(params.message, params.requestedSchema, signal)
      })
      app.onNotification(CLIENT_METHODS.session_update, ({ params }) => {
        const session = sessions.get(params.sessionId)
        if (session) session.update(params.update)
        else if (openingCount && params.update.sessionUpdate === 'available_commands_update' &&
            (openingCommands.has(params.sessionId) || openingCommands.size < 32)) {
          const update = projectSessionUpdate(params.update)
          if (update?.kind === 'commands.changed') openingCommands.set(params.sessionId, update)
        }
      })
    }
    app.onRequest(CLIENT_METHODS.session_request_permission, async (ctx) => {
      const session = sessions.get(ctx.params.sessionId)
      if (session === undefined) return { outcome: { outcome: 'cancelled' as const } }
      return session.approve(ctx.params as PermissionParams)
    })

    const connection = app.connect(ndJsonStream(stdin, stdout))

    /** Closes a session the engine opened after the client gave up on it. */
    function closeLateSession(late: ActiveSession): void {
      void settleWithin(
        connection.agent.request(AGENT_METHODS.session_close, { sessionId: late.sessionId }),
        sessionCloseTimeoutMs,
      )
      late.dispose()
    }

    let handshakeTimer: ReturnType<typeof setTimeout> | null = null
    const handshakeTimeout = new Promise<never>((_, reject) => {
      handshakeTimer = setTimeout(
        () => reject(new RuntimeStartupError(`the ${engineId} runtime did not answer the ACP handshake`, stderr)),
        input.startupTimeoutMs ?? STARTUP_TIMEOUT_MS,
      )
      handshakeTimer.unref?.()
    })
    let answered: {
      protocolVersion?: number
      agentCapabilities?: Record<string, unknown>
      agentInfo?: { name?: string; version?: string }
    }
    try {
      answered = (await Promise.race([
        connection.agent.request(AGENT_METHODS.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: antigravity ? { plan: {}, elicitation: { form: {} } } : {},
        }),
        startupFailure,
        handshakeTimeout,
      ])) as typeof answered
      // Anything else may answer our initialize; its replies are not ours to read.
      if (answered.protocolVersion !== PROTOCOL_VERSION) {
        throw new RuntimeStartupError(
          `the ${engineId} runtime answered ACP protocol ${String(answered.protocolVersion)}, this driver speaks ${PROTOCOL_VERSION}`,
          stderr,
        )
      }
    } catch (error) {
      try {
        connection.close()
      } catch {
        // already closed by the failed handshake
      }
      child.stdin?.end()
      // An engine that dies before answering closes the stream first; wait for
      // its exit so the error carries the stderr it wrote.
      await settleWithin(exited, 1_000)
      child.kill('SIGKILL')
      const remaining = deadline - now()
      if (antigravity && !options.resolveCommand && acpFlag === '--stdio' && !receivedOutput && remaining > 0 &&
          /^(?:error:\s*)?(?:unknown|unsupported|unrecognized) (?:flag|option|argument):?\s+['"]?--stdio['"]?\s*$/im.test(stripVTControlCharacters(stderr))) {
        return connect({ ...input, startupTimeoutMs: remaining }, '--process-per-session')
      }
      if (error instanceof RuntimeStartupError) throw error
      throw new RuntimeStartupError(error instanceof Error ? error.message : String(error), stderr)
    } finally {
      if (handshakeTimer !== null) clearTimeout(handshakeTimer)
      startupReject = null
    }

    function createSession(
      sessionId: string,
      nativeSessionId: string,
      active?: ActiveSession,
      sessionCapabilities = structuredClone(capabilities),
      accountFingerprint?: string,
      configuration?: ReturnType<typeof createAcpConfiguration>,
      textOnly = false,
    ) {
      const stampEvent = createEventStamper({ sessionId, runId: input.runId, now })
      const snapshot: RuntimeSnapshot = { runId: input.runId, seq: 0 }
      if (configuration) snapshot.configuration = configuration.state()
      function stamp(...args: Parameters<typeof stampEvent>) {
        const event = stampEvent(...args)
        snapshot.seq = event.seq
        if (event.kind === 'usage') {
          if (event.contextUsed !== undefined && event.contextSize) {
            snapshot.contextUsed = event.contextUsed
            snapshot.contextSize = event.contextSize
            snapshot.usageUpdatedAt = event.at
          } else if (event.contextUsed !== undefined) {
            snapshot.contextUsed = event.contextUsed
            snapshot.usageUpdatedAt = event.at
          }
          if (event.cost) snapshot.cost = event.cost
        } else if (event.kind === 'turn.completed' && event.sessionUsage) {
          snapshot.sessionUsage = event.sessionUsage
        } else if (event.kind === 'commands.changed') {
          snapshot.commands = event.commands
          sessionCapabilities.commands.catalog = { state: 'native', source: 'protocol-baseline' }
          sessionCapabilities.commands.execute = { state: 'native', source: 'protocol-baseline' }
        } else if (event.kind === 'plan' && (!event.removed || event.planId === snapshot.planId)) {
          snapshot.planId = event.removed ? undefined : event.planId
          snapshot.plan = event.entries
        }
        return event
      }
      const earlyCommands = openingCommands.get(nativeSessionId)
      if (earlyCommands) stamp(earlyCommands)
      const pendingApprovals = new Map<string, PendingApproval>()
      // A permission request can reserve an id before the tool starts. Null marks a finished call.
      const turnTools = new Map<string, TurnTool | null>()
      const agentParents = new Map<string, string>()
      let stopped = false
      const recentTerminalCalls = new Set<string>()
      const engineListeners = new Set<(events: AsyncIterable<RuntimeEvent>) => void>()
      let activeTurn: TurnState | null = null
      let engineTurn: TurnState | null = null
      let engineIdleTimer: ReturnType<typeof setTimeout> | null = null
      let closed = false
      /**
       * The first turn's prompt is the system prompt plus the user's text, so its
       * prompt tokens minus that text estimate the fixed part of the window. A
       * post-compact window is that fixed part plus the summary.
       */
      let firstTurnBaselineTokens: number | undefined

      function cancelPendingApprovals() {
        const pending = [...pendingApprovals.values()]
        pendingApprovals.clear()
        for (const { resolve } of pending) resolve({ optionId: null, decidedBy: 'cancelled' })
      }

      function completeTurn(state: TurnState, reason: TurnReason, usage?: PromptResponse['usage']) {
        if (state.done) return
        if (state === engineTurn) return finishEngineTurn(reason)
        recordFirstTurnBaseline(state, usage)
        pauseModelTimer(state.timer, now())
        clearTimeout(state.retryTimer)
        if (state.detachedWake && engineIdleTimer) clearTimeout(engineIdleTimer)
        state.done = true
        stopped = state.interruptRequested || reason === 'cancelled'
        for (const [toolCallId, pending] of turnTools) {
          if (!pending?.started) continue
          state.channel.push(stamp({ kind: 'tool.completed', toolCallId, isError: true, incomplete: true, output: undefined, native: null }, 'echoflow'))
        }
        turnTools.clear()
        const end: Extract<RuntimeEventBody, { kind: 'turn.completed' }> = { kind: 'turn.completed', reason, native: { stopReason: reason } }
        const tokens = sessionTokens(usage ?? state.latestUsage)
        if (tokens) end.sessionUsage = tokens
        // Timing describes a streamed model response. A tool-only or refused turn
        // produced no tokens, so it carries no timing rather than a misleading zero.
        if (antigravity && state.timer?.streamed) {
          const timer = state.timer
          const timing: RuntimeTurnTiming = {
            duration_ms: Math.max(0, now() - timer.startedAt),
            duration_api_ms: Math.max(0, Math.round(timer.apiMs)),
            ttft_ms: Math.max(0, Math.round(timer.ttftMs)),
            decode_ms: Math.max(0, Math.round(timer.decodeMs)),
          }
          end.timing = timing
        }
        if (antigravity && state.isCompact) {
          if (reason === 'end_turn' && !state.interruptRequested) {
            reconcilePostCompactContextUsage(state, usage)
            // pre_tokens is the window as it stood before compaction: the last
            // reading the engine published before this turn, or else the size of
            // the summarization request when that is the only pre-compact figure.
            // A value at or below the compacted window is not a pre-compact reading.
            const contextUsed = snapshot.contextUsed
            const preTokens = [state.preCompactTokens, summaryRequestUsed(state, usage)].find(
              candidate => candidate !== undefined && candidate > 0 && (contextUsed === undefined || candidate > contextUsed),
            )
            const boundary = {
              type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted',
              compact_metadata: {
                trigger: 'manual',
                ...(preTokens !== undefined ? { pre_tokens: preTokens } : {}),
              },
            }
            state.channel.push(stamp({
              kind: 'compact.boundary',
              ...(preTokens !== undefined ? { preTokens } : {}),
              ...(contextUsed !== undefined ? { contextUsed } : {}),
              ...(snapshot.contextSize !== undefined ? { contextSize: snapshot.contextSize } : {}),
              // The CLI-shaped record is what the existing system-message projection and
              // the transcript both consume, so the boundary reloads as a system entry.
              native: boundary,
            }, 'echoflow'))
          } else {
            state.channel.push(stamp({ kind: 'compact.status', status: null }, 'echoflow'))
          }
        }
        state.channel.push(stamp(end))
        state.channel.push(stamp({ kind: 'session.state', state: 'idle' }, 'echoflow'))
        state.channel.close()
        if (activeTurn === state) activeTurn = null
        cancelPendingApprovals()
        state.settle()
      }

      /**
       * The fixed part of the context window, taken from the session's first
       * turn: its prompt is the system prompt plus the user's text, so the text
       * estimate (about 3.5 characters per token) leaves the rest.
       */
      function recordFirstTurnBaseline(state: TurnState, usage?: PromptResponse['usage']) {
        if (!antigravity || firstTurnBaselineTokens !== undefined || state.isCompact) return
        const details = readPromptUsageDetails(usage ?? state.latestUsage)
        const promptTokens = details ? details.inputTokens + details.cacheReadTokens + details.cacheCreationTokens : 0
        if (promptTokens <= 0) return
        firstTurnBaselineTokens = Math.max(0, promptTokens - Math.ceil((state.promptChars ?? 0) / 3.5))
      }

      /** The `used` of this turn's usage_update when it is the summarization request's own total, which describes the pre-compact window. */
      function summaryRequestUsed(state: TurnState, usage?: PromptResponse['usage']): number | undefined {
        const observedUsed = state.lastUsageUpdateUsed
        const details = readPromptUsageDetails(usage)
        if (observedUsed === undefined || !details) return undefined
        const promptTokens = details.inputTokens + details.cacheReadTokens + details.cacheCreationTokens
        const matchesSummaryRequest =
          (details.totalTokens > 0 && observedUsed === details.totalTokens) ||
          (promptTokens > 0 && observedUsed === promptTokens) ||
          isCheckpointRequestUsage(observedUsed, details.totalTokens, details.outputTokens)
        return matchesSummaryRequest ? observedUsed : undefined
      }

      /**
       * Real `agy acp` emits the `usage_update` of a manual `/compact` from the
       * CHECKPOINT summarization request, so `used` is the pre-compact window
       * (plus the summary) and the compacted context never shows. It may also
       * omit the update on fallback compactions. Replace such a reading with
       * the fixed part of the window plus the summary, while keeping a genuinely
       * post-compact update from a follow-up reply or a newer CLI.
       */
      function reconcilePostCompactContextUsage(state: TurnState, usage?: PromptResponse['usage']) {
        const details = readPromptUsageDetails(usage) ?? readPromptUsageDetails(state.latestUsage)
        const observedUsed = state.lastUsageUpdateUsed
        const preTokens = state.preCompactTokens ?? 0
        const staleUsed = summaryRequestUsed(state, usage)
        const stale =
          observedUsed === undefined ||
          staleUsed !== undefined ||
          (!state.receivedOutput && preTokens > 0 && observedUsed >= preTokens)
        if (!stale) return
        const summaryTokens = details && details.responseOutputTokens > 0
          ? details.responseOutputTokens
          : state.streamedChars
            ? Math.ceil(state.streamedChars / 4)
            : 0
        // A first turn that jumped straight to a huge prompt carries no
        // trustworthy fixed part; drop it rather than bake it into every compact.
        let baseline = firstTurnBaselineTokens ?? 0
        const maxTokens = snapshot.contextSize ?? 0
        const preCompactTokens = Math.max(preTokens, observedUsed ?? 0)
        if (baseline > 0 && preCompactTokens > 0 && baseline >= preCompactTokens * 0.9 && maxTokens > 0 && baseline > maxTokens * 0.25) {
          baseline = 0
        }
        const estimated = baseline + summaryTokens
        let nextUsed: number | undefined
        if (estimated > 0) nextUsed = maxTokens > 0 ? Math.min(estimated, maxTokens) : estimated
        else if (preCompactTokens > 0) nextUsed = 0
        // With neither a reading nor a baseline (a first turn that is itself a
        // compact), the engine's figure is all there is.
        if (nextUsed === undefined) return
        snapshot.contextUsed = nextUsed
        if (snapshot.contextSize !== undefined) snapshot.usageUpdatedAt = now()
      }

      function failTurn(state: TurnState, error: unknown) {
        if (state.done) return
        const failure = antigravity && acpRequestFailure(error)
        if (failure && !state.receivedOutput) {
          state.channel.push(stamp({ kind: 'request.failed', failure }))
          return completeTurn(state, 'error')
        }
        state.channel.push(
          stamp({
            kind: 'diagnostic',
            level: 'error',
            code: 'acp.turn_failed',
            message: error instanceof Error ? error.message : String(error),
            native: error,
          }),
        )
        completeTurn(state, 'error')
      }

      // The engine process is the authority on whether it is still working. Its
      // pipes can outlive it — a descendant may have inherited stdout — so exit,
      // not stream teardown, is what has to lay a live turn down.
      let engineGone = false
      void exited.then(() => {
        engineGone = true
        const gone = new Error('the engine exited mid-turn')
        if (activeTurn !== null) failTurn(activeTurn, gone)
        if (engineTurn !== null) failEngineTurn(gone)
      })

      /** The session's single reader of the update cursor: one pump, always on. */
      async function pump(active: ActiveSession) {
        for (;;) {
          let message
          try {
            message = await active.nextUpdate()
          } catch (error) {
            if (closed) return
            if (activeTurn !== null) failTurn(activeTurn, error)
            else failEngineTurn(error)
            // A refused prompt rejects one read but leaves the queue usable; a
            // closed connection fails it for good, so reading on would spin.
            if (connection.signal.aborted) return
            continue
          }
          // A closing session still owes its live turn the engine's stop: the
          // cancel that close() sent is answered here, and dropping it would
          // leave close() waiting out its whole budget.
          if (closed && activeTurn === null) return
          if (message.kind === 'stop') {
            if (activeTurn !== null) completeTurn(activeTurn, turnReason(message.stopReason))
            else finishEngineTurn(turnReason(message.stopReason))
            continue
          }
          update(message.update)
        }
      }

      function linkAgent(message: unknown, tool: TurnTool) {
        const childId = acpChildSession(message, tool.preview)
        if (!childId || agentParents.has(childId)) return
        if (agentParents.size >= MAX_RECENT_TERMINAL_CALLS) agentParents.delete(agentParents.keys().next().value!)
        agentParents.set(childId, tool.toolUseId)
      }

      function clearRetry(state: TurnState) {
        clearTimeout(state.retryTimer)
        state.retryTimer = undefined
        state.warning = undefined
      }

      function handleExecutorWarning(state: TurnState) {
        const failure = state.warning
        if (!failure || state.done || state.interruptRequested) return
        state.warning = undefined
        const attempt = (state.retries ?? 0) + 1
        // The executor rejected its own generation. Continue only that native
        // session. Never repeat the user's input or replay a tool/approval.
        if (textOnly || state.receivedOutput || !failure.retryable || attempt > 2) {
          if (!state.receivedOutput) state.channel.push(stamp({ kind: 'request.failed', failure }))
          return completeTurn(state, 'error')
        }
        const delayMs = 500 * attempt
        state.retries = attempt
        state.channel.push(stamp({ kind: 'request.retry', failure, attempt, maxRetries: 2, delayMs }))
        state.retryTimer = setTimeout(() => {
          state.retryTimer = undefined
          if (closed || engineGone || state.done || state.interruptRequested || state.receivedOutput) return
          runTurn(state, { text: 'Continue.' })
        }, delayMs)
        state.retryTimer.unref?.()
      }

      function rejectAssistantTool() {
        if (!textOnly) return false
        if (activeTurn && !activeTurn.interruptRequested) {
          activeTurn.interruptRequested = true
          void connection.agent.notify(AGENT_METHODS.session_cancel, { sessionId: nativeSessionId }).catch(() => {})
          failTurn(activeTurn, new Error('Text completion cannot execute tools'))
        }
        return true
      }

      function update(message: unknown) {
        if (closed || engineGone || activeTurn?.interruptRequested) return
        const body = projectSessionUpdate(message)
        if (!body) return
        if (stopped && body.kind !== 'commands.changed' && body.kind !== 'config.changed') return
        if (antigravity && body.kind === 'assistant.delta') {
          if (activeTurn?.timer) recordModelActivity(activeTurn.timer, now())
          if (activeTurn) activeTurn.streamedChars = (activeTurn.streamedChars ?? 0) + body.text.length
          const warning = acpExecutorWarning(body.text)
          if (warning) {
            if (!activeTurn && !engineTurn && !engineListeners.size) return
            const state = activeTurn ?? engineTurn ?? startEngineTurn()
            if (state.retryTimer) return
            state.warning = warning
            if (!state.promptPending) handleExecutorWarning(state)
            return
          }
        }
        if (antigravity && body.kind === 'assistant.thinking' && activeTurn?.timer) {
          recordModelActivity(activeTurn.timer, now())
        }
        if (antigravity && body.kind === 'usage' && activeTurn && body.contextUsed !== undefined) {
          activeTurn.lastUsageUpdateUsed = body.contextUsed
        }
        if (configuration && body.kind === 'config.changed') {
          configuration.observe(body.options, body.currentModeId)
          snapshot.configuration = configuration.state()
        }
        if (antigravity && (body.kind === 'tool.started' || body.kind === 'tool.updated' || body.kind === 'tool.completed')) {
          if (rejectAssistantTool()) return
          const id = body.toolCallId
          if (!id || id.length > 512) return
          const update = message as Record<string, unknown>
          if (body.kind === 'tool.started') {
            const reserved = turnTools.get(id)
            if (reserved === null || reserved?.started) return
            const terminal = update.status === 'completed' || update.status === 'failed'
            if (terminal) {
              // ACP ids are session-scoped, but agents can reuse them. Only suppress an
              // identical single-frame result with no new approval. Keep no raw payloads.
              const digest = createHash('sha256').update(JSON.stringify(update)).digest('hex')
              if (reserved) recentTerminalCalls.delete(digest)
              else if (recentTerminalCalls.has(digest)) return
              recentTerminalCalls.add(digest)
              if (recentTerminalCalls.size > MAX_RECENT_TERMINAL_CALLS) {
                recentTerminalCalls.delete(recentTerminalCalls.values().next().value!)
              }
            }
            const tool: TurnTool = {
              toolUseId: reserved?.toolUseId ?? randomUUID(), started: true,
              summary: toolDisplayText(update),
              preview: acpToolPreview(update, reserved?.preview, reserved?.nativeInput) ?? reserved?.preview,
            }
            body.toolUseId = tool.toolUseId
            body.parentToolUseId = acpParentId(id, agentParents)
            const localName = activeTurn?.resolveLocalTool?.(update.name ?? update.title)
            if (localName) {
              body.name = localName
              tool.preview = undefined
            } else if (tool.preview) {
              body.name = tool.preview.name
              body.preview = tool.preview
            }
            if (!terminal) void activeTurn?.beforeTool?.(update).catch(() => {})
            if (!terminal) {
              // The engine handed control to a tool; its execution is not model time.
              pauseModelTimer(activeTurn?.timer, now())
              tool.nativeInput = rawInputObject(update.rawInput ?? update.args ?? update.input)
            }
            turnTools.set(id, terminal ? null : tool)
            publish(body)
            if (terminal) {
              linkAgent(update, tool)
              publish({ kind: 'tool.completed', toolCallId: id, output: update.rawOutput,
                isError: update.status === 'failed', resultSummary: tool.summary, native: message })
            }
            return
          }
          const pending = turnTools.get(id)
          if (!pending?.started) return
          pending.summary = toolDisplayText(update) ?? pending.summary
          // A streamed update can widen the arguments (AGY sends `update_steps` as a
          // whole list and then per-step diffs). Fold it into the card already shown.
          const merged = acpToolPreview(message, pending.preview, pending.nativeInput)
          if (merged && (!pending.preview || merged.name === pending.preview.name)) pending.preview = merged
          linkAgent(update, pending)
          if (body.kind === 'tool.completed') {
            turnTools.set(id, null)
            body.resultSummary = pending.summary
            // The tool is done; the engine's next chunk opens a new model phase.
            if (activeTurn?.timer) startModelPhase(activeTurn.timer, now())
          }
          if (body.kind === 'tool.updated' && merged) {
            body.name = merged.name
            body.preview = merged
          }
        }
        publish(body)
      }

      function publish(body: RuntimeEventBody) {
        const turn = activeTurn ?? engineTurn
        if (antigravity && turn && (body.kind === 'assistant.delta' || body.kind === 'assistant.thinking' || body.kind === 'tool.started')) {
          turn.receivedOutput = true
          if (turn.retryTimer) {
            clearRetry(turn)
            turn.detachedWake = true
          }
        }
        if (activeTurn) activeTurn.channel.push(stamp(body))
        else pushEngineEvent(body)
        if (activeTurn?.detachedWake) scheduleEngineIdle()
      }

      function newTurnChannel(): TurnChannel {
        return createTurnChannel({
          limit: turnBufferLimit,
          overflowEvent: () =>
            stamp({
              kind: 'diagnostic',
              level: 'warn',
              code: 'runtime.turn_buffer_overflow',
              message: 'the consumer stopped reading; the oldest turn events were dropped',
            }),
        })
      }

      /** A listener that throws or rejects must not take the pump down with it. */
      function notifyEngineListener(
        listener: (events: AsyncIterable<RuntimeEvent>) => void | Promise<void>,
        stream: AsyncIterable<RuntimeEvent>,
        state: TurnState,
      ) {
        const report = (error: unknown) => {
          state.channel.push(
            stamp({
              kind: 'diagnostic',
              level: 'warn',
              code: 'runtime.engine_listener_failed',
              message: error instanceof Error ? error.message : String(error),
              native: error,
            }),
          )
        }
        try {
          const result = listener(stream)
          if (result && typeof (result as Promise<void>).then === 'function') {
            void (result as Promise<void>).then(undefined, report)
          }
        } catch (error) {
          report(error)
        }
      }

      function startEngineTurn(): TurnState {
        const channel = newTurnChannel()
        let settle!: () => void
        const finished = new Promise<void>((resolve) => {
          settle = resolve
        })
        const state: TurnState = { channel, finished, settle, done: false }
        engineTurn = state
        channel.push(stamp({ kind: 'turn.started', origin: 'engine', native: null }))
        const stream: AsyncIterable<RuntimeEvent> = {
          [Symbol.asyncIterator]: () => ({ next: () => channel.next() }),
        }
        for (const listener of engineListeners) notifyEngineListener(listener, stream, state)
        return state
      }

      function pushEngineEvent(body: RuntimeEventBody) {
        const state = engineTurn ?? startEngineTurn()
        if (body.kind === 'assistant.delta' || body.kind === 'assistant.thinking' || body.kind === 'tool.started') state.receivedOutput = true
        state.channel.push(stamp(body))
        // ACP has no end-of-turn notification for work the engine starts on its
        // own, so the turn is over when the engine stops talking.
        scheduleEngineIdle()
      }

      function scheduleEngineIdle() {
        if (engineIdleTimer !== null) clearTimeout(engineIdleTimer)
        const state = engineTurn ?? (activeTurn?.detachedWake ? activeTurn : null)
        if (!state || pendingApprovals.size || state.retryTimer || state.promptPending) return
        if (antigravity && [...turnTools.values()].some(tool => tool?.started)) return
        engineIdleTimer = setTimeout(() => completeTurn(state, 'end_turn'), engineTurnIdleMs)
        engineIdleTimer.unref?.()
      }

      function finishEngineTurn(reason: TurnReason) {
        const state = engineTurn
        if (state === null || state.done) return
        if (engineIdleTimer !== null) {
          clearTimeout(engineIdleTimer)
          engineIdleTimer = null
        }
        engineTurn = null
        clearRetry(state)
        state.done = true
        for (const [toolCallId, tool] of turnTools) {
          if (tool?.started) state.channel.push(stamp({
            kind: 'tool.completed', toolCallId, output: undefined, isError: true, incomplete: true, native: null,
          }, 'echoflow'))
        }
        turnTools.clear()
        cancelPendingApprovals()
        const tokens = sessionTokens(state.latestUsage)
        state.channel.push(stamp({ kind: 'turn.completed', reason, native: { reason }, ...(tokens && { sessionUsage: tokens }) }))
        state.channel.close()
        state.settle()
      }

      function failEngineTurn(error: unknown) {
        const state = engineTurn
        if (state === null || state.done) return
        state.channel.push(
          stamp({
            kind: 'diagnostic',
            level: 'error',
            code: 'acp.turn_failed',
            message: error instanceof Error ? error.message : String(error),
            native: error,
          }),
        )
        finishEngineTurn('error')
      }

      function runTurn(state: TurnState, turn: UserTurn) {
        // The prompt response arrives as a `stop` the pump reads; a live engine
        // reports a failure only by rejecting the prompt. A dead one is refused
        // before the prompt is sent.
        if (engineGone) return failTurn(state, new Error('the engine is not running'))
        if (state.timer) startModelPhase(state.timer, now())
        if (active) {
          void active.prompt(promptBlocks(turn)).catch((error: unknown) => failTurn(state, error))
          return
        }
        // AGY hands off to a second prompt on the same session. The older
        // response can arrive after the guide and must not finish the stream.
        clearRetry(state)
        if (engineIdleTimer) clearTimeout(engineIdleTimer)
        state.detachedWake = false
        state.promptPending = true
        const revision = state.promptRevision = (state.promptRevision ?? 0) + 1
        void connection.agent.request<PromptResponse>(AGENT_METHODS.session_prompt, {
          sessionId: nativeSessionId, prompt: promptBlocks(turn),
        }).then(response => {
          if (state.done) return
          if (response.usage && sessionTokens(response.usage)) state.latestUsage = response.usage
          if (state.promptRevision !== revision) return
          state.promptPending = false
          if (state.warning && !state.interruptRequested && response.stopReason === 'end_turn') return handleExecutorWarning(state)
          completeTurn(state, turnReason(response.stopReason), response.usage)
        }, error => {
          if (state.promptRevision === revision) failTurn(state, error)
        })
      }

      async function interruptTurn(state: TurnState): Promise<InterruptResult> {
        if (activeTurn !== state) return { status: 'not-running', forcedTerminate: false }
        state.interruptRequested = true
        if (state.retryTimer) {
          completeTurn(state, 'cancelled')
          return { status: 'cancelled', forcedTerminate: false }
        }
        // Revoke outstanding decisions before another client can answer during cancellation.
        cancelPendingApprovals()
        try {
          await connection.agent.notify(AGENT_METHODS.session_cancel, { sessionId: nativeSessionId })
        } catch {
          // the engine may already be gone; the await below still settles
        }
        if (await settleWithin(state.finished, interruptTimeoutMs)) {
          // Keep the turn busy until the engine actually acknowledges cancellation.
          return { status: 'cancelling', residualWork: ['prompt'], forcedTerminate: false }
        }
        return { status: 'cancelled', forcedTerminate: false }
      }

      async function interrupt(): Promise<InterruptResult> {
        if (activeTurn) return interruptTurn(activeTurn)
        if (!engineTurn) return { status: 'not-running', forcedTerminate: false }
        stopped = true
        finishEngineTurn('cancelled')
        await connection.agent.notify(AGENT_METHODS.session_cancel, { sessionId: nativeSessionId }).catch(() => {})
        return { status: 'cancelled', forcedTerminate: false }
      }

      function approvalToolUseId(id: unknown) {
        if (!antigravity || typeof id !== 'string' || !id) return
        if (!turnTools.has(id)) turnTools.set(id, { toolUseId: randomUUID(), started: false })
        return turnTools.get(id)?.toolUseId
      }

      async function ask(message: string, schema: unknown, signal: AbortSignal) {
        if (rejectAssistantTool()) return { action: 'cancel' as const }
        const state = activeTurn ?? engineTurn
        if (!state || closed || state.interruptRequested || signal.aborted) return { action: 'cancel' as const }
        const form = projectElicitation(schema)
        if (!form) return { action: 'decline' as const }
        state.receivedOutput = true
        const requestId = newApprovalId()
        const decision = new Promise<Parameters<PendingApproval['resolve']>[0]>(resolve => {
          pendingApprovals.set(requestId, { resolve, options: new Set(['accept', 'decline']) })
        })
        // The form is open for as long as the user takes; none of it is model time.
        pauseModelTimer(state.timer, now())
        const cancel = () => {
          pendingApprovals.get(requestId)?.resolve({ optionId: null, decidedBy: 'cancelled' })
          pendingApprovals.delete(requestId)
        }
        if (state === engineTurn) scheduleEngineIdle()
        signal.addEventListener('abort', cancel, { once: true })
        state.channel.push(stamp({
          kind: 'approval.requested',
          request: {
            kind: 'user-input', requestId, toolUseId: randomUUID(), form,
            title: acpLabel(message, 512) || form.questions[0]!.question,
            details: null, native: null,
            options: [
              { id: 'accept', label: 'Submit', effect: 'allow-once' },
              { id: 'decline', label: 'Decline', effect: 'deny' },
            ],
          },
        }))
        const { optionId, decidedBy, answer } = await decision
        signal.removeEventListener('abort', cancel)
        if (state.timer) startModelPhase(state.timer, now())
        if (state === engineTurn) scheduleEngineIdle()
        state.channel.push(stamp({
          kind: 'approval.resolved', requestId,
          decision: { requestId, optionId, decidedBy, at: now() },
        }))
        if (optionId === 'accept' && answer) return { action: 'accept' as const, content: answer }
        return optionId === 'decline' ? { action: 'decline' as const } : { action: 'cancel' as const }
      }

      async function approve(params: PermissionParams): Promise<PermissionResponse> {
        if (rejectAssistantTool()) return { outcome: { outcome: 'cancelled' } }
        const state = activeTurn ?? engineTurn
        // A request with no turn to show it in can never be answered: say so
        // instead of leaving the engine waiting.
        if (state === null || state.interruptRequested) return { outcome: { outcome: 'cancelled' } }
        state.receivedOutput = true

        const id = params.toolCall.toolCallId
        const toolUseId = approvalToolUseId(id)
        const existing = typeof id === 'string' ? turnTools.get(id) : undefined
        const preview = acpToolPreview(params.toolCall) ?? existing?.preview
        if (existing && preview) existing.preview = preview
        const parentToolUseId = typeof id === 'string' ? acpParentId(id, agentParents) : undefined
        const interactive = typeof id === 'string' && /(?:^|:)interaction_/.test(id)
        const allowOnce = !interactive && snapshot.configuration?.permissionMode === 'bypassPermissions'
        if (state.beforeTool) {
          state.preparingApprovals = (state.preparingApprovals ?? 0) + 1
          try {
            await state.beforeTool(params.toolCall).catch(() => {})
          } finally {
            state.preparingApprovals--
          }
        }
        if (state.done || state.interruptRequested || closed) return { outcome: { outcome: 'cancelled' } }
        const local = !interactive && params.toolCall.kind === 'other' &&
          state.resolveLocalTool?.(params.toolCall.name ?? params.toolCall.title)
        if (local || (allowOnce && snapshot.configuration?.permissionMode === 'bypassPermissions')) {
          const once = params.options.find(option => option.kind === 'allow_once')
          if (once?.optionId) return { outcome: { outcome: 'selected', optionId: once.optionId } }
        }
        // A permission wait is the user's time, not the model's.
        pauseModelTimer(state.timer, now())
        const requestId = newApprovalId()
        const decision = new Promise<{ optionId: string | null; decidedBy: ApprovalDecision['decidedBy'] }>(
          (resolve) => {
            pendingApprovals.set(requestId, { resolve, options: new Set(params.options.map(option => option.optionId)) })
          },
        )
        if (state === engineTurn) scheduleEngineIdle()
        state.channel.push(
          stamp({
            kind: 'approval.requested',
            request: {
              requestId,
              ...(preview && { tool: preview }),
              ...(parentToolUseId && { parentToolUseId }),
              ...(toolUseId && { toolUseId }),
              kind: 'tool',
              title: acpLabel(params.toolCall.title) || 'Tool call',
              details: { toolCall: params.toolCall },
              options: params.options.map((option) => ({
                id: option.optionId,
                label: acpLabel(option.name),
                effect: approvalEffect(option.kind),
              })),
              native: params,
            },
          }),
        )
        const decided = await decision
        if (state === engineTurn) scheduleEngineIdle()
        state.channel.push(
          stamp({
            kind: 'approval.resolved',
            requestId,
            decision: { requestId, optionId: decided.optionId, decidedBy: decided.decidedBy, at: now() },
          }),
        )
        return decided.optionId === null
          ? { outcome: { outcome: 'cancelled' } }
          : { outcome: { outcome: 'selected', optionId: decided.optionId } }
      }

      function send(turn: UserTurn): AsyncIterable<RuntimeEvent> {
        if (closed) throw new Error('The ACP session is closed')
        if (activeTurn !== null) throw new RuntimeBusyError()
        if ((turn.attachments?.length ?? 0) > 0 && capabilities.prompt.image.state !== 'native') {
          throw new UnsupportedRuntimeCapabilityError('prompt.image')
        }
        // The user takes the floor: what the engine was saying on its own ends
        // here instead of leaking into this turn.
        if (engineTurn && pendingApprovals.size) throw new RuntimeBusyError()
        finishEngineTurn('end_turn')
        stopped = false
        const channel = newTurnChannel()
        let settle!: () => void
        const finished = new Promise<void>((resolve) => {
          settle = resolve
        })
        // `/compact` is a whole-turn request. AGY summarises through its native
        // compact prompt; the engine may also compact on its own, which is not
        // this path.
        const isCompact = antigravity && /^\/compact(?:\s+|$)/i.test(turn.text.trim())
        const state: TurnState = { channel, finished, settle, done: false }
        if (antigravity) {
          state.timer = { startedAt: now(), apiMs: 0, decodeMs: 0, ttftMs: 0 }
          state.isCompact = isCompact
          state.promptChars = turn.text.length
          if (isCompact) {
            state.preCompactTokens = snapshot.contextUsed
            channel.push(stamp({ kind: 'compact.status', status: 'compacting' }, 'echoflow'))
          }
        }
        state.beforeTool = turn.beforeTool
        state.resolveLocalTool = turn.resolveLocalTool
        activeTurn = state
        channel.push(stamp({ kind: 'session.state', state: 'running' }, 'echoflow'))
        runTurn(state, turn)
        return {
          [Symbol.asyncIterator]() {
            return {
              next: () => channel.next(),
              async return() {
                // Dropping the stream must not leave this turn running, but a
                // stale iterator from an earlier turn must not cancel the one
                // that is active now.
                await interruptTurn(state)
                return { done: true as const, value: undefined }
              },
            }
          },
        }
      }

      const session: RuntimeSession = {
        nativeSessionId,
        get snapshot() { return structuredClone(snapshot) },
        ...(accountFingerprint ? { accountFingerprint } : {}),
        get modelId() { return snapshot.configuration?.model?.current },
        setConfig: configuration && (async (key, value) => {
          if (closed || engineGone) throw new Error('The ACP session is closed')
          if (activeTurn && key !== 'permissionMode') throw new RuntimeBusyError()
          await configuration.select(key, value)
          if (closed || engineGone) throw new Error('The ACP session is closed')
          snapshot.configuration = configuration.state()
          stamp({ kind: 'config.changed', options: [] }, 'echoflow')
        }),
        capabilities: sessionCapabilities,
        steer: antigravity ? (turn, messageUuid) => {
          const state = activeTurn
          if (!state || state.done || closed || engineGone || state.interruptRequested ||
              state.preparingApprovals || pendingApprovals.size) throw new RuntimeBusyError()
          if (turn.attachments?.length && sessionCapabilities.prompt.image.state !== 'native') {
            throw new UnsupportedRuntimeCapabilityError('prompt.image')
          }
          state.channel.push(stamp({ kind: 'input.steered', messageUuid }, 'echoflow'))
          runTurn(state, turn)
        } : undefined,
        send,
        onEngineTurn(listener) {
          if (engineListeners.size > 0) throw new Error('an engine turn listener is already registered')
          engineListeners.add(listener)
          let disposed = false
          return () => {
            if (disposed) return
            disposed = true
            engineListeners.delete(listener)
          }
        },
        async respondApproval(requestId, optionId, answer) {
          const pending = pendingApprovals.get(requestId)
          if (!pending) throw new Error(`unknown approval request: ${requestId}`)
          if (!pending.options.has(optionId)) throw new Error('Unknown approval option')
          pendingApprovals.delete(requestId)
          pending.resolve({ optionId, decidedBy: 'user', answer })
        },
        async updateQueue() {
          throw new UnsupportedRuntimeCapabilityError('prompt.queue')
        },
        interrupt,
        async close() {
          if (closed) return
          closed = true
          recentTerminalCalls.clear()
          finishEngineTurn('cancelled')
          // The engine may ignore both cancel and session/close, so they are
          // sent together and the teardown is budgeted. dispose() only drops
          // the local router — the engine keeps the session until close lands.
          const teardown = Promise.allSettled([
            activeTurn === null ? Promise.resolve() : interrupt(),
            closeNativeSession(nativeSessionId),
          ])
          await settleWithin(teardown, sessionCloseTimeoutMs)
          // Unlike interrupt(), a session being torn down has no reader left to
          // lie to, so the turn is laid down locally once the budget runs out.
          if (activeTurn !== null) completeTurn(activeTurn, 'cancelled')
          active?.dispose()
          sessions.delete(nativeSessionId)
        },
      }

      if (active) void pump(active)

      return { session, approve, ask, update }
    }

    let closing: Promise<void> | null = null
    const capabilities = capabilitiesFromHandshake(answered)
    const resuming = new Set<string>()
    if (antigravity) {
      const session = answered.agentCapabilities?.sessionCapabilities as { close?: unknown, resume?: unknown } | undefined
      const unsupported = { state: 'unsupported', source: 'protocol-baseline' } as const
      const native = { state: 'native', source: 'handshake' } as const
      capabilities.session.resume = session?.resume ? native : unsupported
      capabilities.session.close = session?.close ? native : unsupported
      capabilities.prompt.steer = { state: 'native', source: 'extension', note: 'AGY prompt handoff on the active native session' }
      capabilities.approval.userInput = { state: 'native', source: 'protocol-baseline', note: 'Session-scoped ACP form elicitation' }
      capabilities.config.model = unsupported
      capabilities.config.reasoningEffort = unsupported
      capabilities.config.permissionMode = unsupported
      capabilities.observability.usage = unsupported
      capabilities.observability.contextPressure = unsupported
    }

    function checkMcpServers(servers: McpServerSpec[] = []) {
      if (servers.some(server => server.kind === 'http') && capabilities.extensions.mcpHttp.state !== 'native') {
        throw new UnsupportedRuntimeCapabilityError('extensions.mcpHttp')
      }
    }

    async function closeNativeSession(sessionId: string) {
      if (capabilities.session.close.state === 'native') {
        await connection.agent.request(AGENT_METHODS.session_close, { sessionId })
      }
    }

    // The SDK builder only starts new sessions. Route both AGY operations
    // through the same notification handler so resume never creates a new id.
    async function openAntigravity(request: NewSessionInput, existing?: string) {
      openingCount++
      try {
        const session = await configureAntigravity(request, existing)
        openingCommands.delete(session.nativeSessionId)
        return session
      } finally {
        openingCount--
        if (!openingCount) openingCommands.clear()
      }
    }

    async function configureAntigravity(request: NewSessionInput, existing?: string) {
      const { sessionId, cwd, model, reasoningEffort, mcpServers = [] } = request
      if (cwd !== input.cwd) throw new Error('Antigravity workspace does not match the connection')
      const deadline = now() + sessionOpenTimeoutMs
      const params = {
        cwd, mcpServers: request.textOnly ? [] : mcpServers.map(toAcpMcpServer),
        ...(request.additionalDirectories?.length && !request.textOnly && { additionalDirectories: request.additionalDirectories }),
        ...(request.systemPromptAppend && { _meta: { antigravity: { systemPrompt: { append: request.systemPromptAppend } } } }),
      }
      const opening = existing === undefined
        ? connection.agent.request<NewSessionResponse>(AGENT_METHODS.session_new, params)
        : connection.agent.request<ResumeSessionResponse>(AGENT_METHODS.session_resume, { ...params, sessionId: existing })
          .then(response => ({ ...response, sessionId: existing }))
      const result = await withBudget(opening, sessionOpenTimeoutMs, 'Antigravity session open timed out').catch(error => {
        void opening.then(late => {
          if (!sessions.has(late.sessionId)) return closeNativeSession(late.sessionId)
        }).catch(() => {})
        throw error
      })
      const id = result.sessionId
      if (!id || sessions.has(id)) throw new Error('Invalid or duplicate Antigravity session id')
      const negotiated = structuredClone(capabilities)
      const configuration = createAcpConfiguration(configOptions(result.configOptions), negotiated, async (configId, value, until) => {
        const remaining = until === undefined ? sessionOpenTimeoutMs : until - now()
        if (remaining <= 0) throw new Error('Antigravity configuration timed out')
        const response = await withBudget(connection.agent.request<SetSessionConfigOptionResponse>(
          AGENT_METHODS.session_set_config_option, { sessionId: id, configId, value },
        ), remaining, new RuntimeConfigurationUnknownError())
        return configOptions(response.configOptions)
      })
      try {
        if (model) await configuration.select('model', model.model, deadline)
        if (reasoningEffort) await configuration.select('effort', reasoningEffort, deadline)
        // Older ACP agents have no mode selector. Preserve the product preference
        // in metadata and continue to ask for every tool decision they forward.
        if (request.permissionMode && configuration.state().permissionModes.length) {
          await configuration.select('permissionMode', request.permissionMode, deadline)
        }
        if (closing || exit) throw new Error('Antigravity connection closed')
        const created = createSession(sessionId, id, undefined, negotiated, antigravityAccountFingerprint(result), configuration, request.textOnly)
        sessions.set(id, created)
        return created.session
      } catch (error) {
        await settleWithin(closeNativeSession(id), sessionCloseTimeoutMs)
        throw error
      }
    }
    const handshake = { protocolVersion: PROTOCOL_VERSION, agentVersion: answered.agentInfo?.version ?? null }

    return {
      capabilities,
      handshake,

      async openSession(request) {
        const { sessionId, cwd, mcpServers, model, reasoningEffort } = request
        checkMcpServers(mcpServers)
        if (antigravity) return openAntigravity(request)
        let builder = connection.agent.buildSession(cwd)
        for (const server of mcpServers ?? []) builder = builder.withMcpServer(toAcpMcpServer(server))
        // One budget covers the whole open: session/new and the config options
        // share it, so a slow engine cannot stretch the open past it. The
        // injected clock measures it, so the deadline can be placed exactly.
        const deadline = now() + sessionOpenTimeoutMs
        const remaining = () => deadline - now()
        // A budget that is already gone must not buy another request: the
        // answer would arrive after the open was supposed to be over, and the
        // failure would blame one option instead of the budget that ran out.
        const budgetLeft = (option: string) => {
          const left = remaining()
          if (left <= 0) throw new Error(`the dsh runtime did not open the session within the ${sessionOpenTimeoutMs} ms open budget (while setting ${option})`)
          return left
        }
        // An engine that never answers session/new would otherwise hang the
        // caller — and the host's close — for good. A late answer still means
        // the engine opened a session, so it is closed instead of left behind.
        // The budget is taken before the request is built, so a spent budget
        // sends nothing at all.
        const sessionBudget = budgetLeft('the session')
        const started = builder.start()
        let active: ActiveSession
        try {
          active = await withBudget(
            started,
            sessionBudget,
            `the dsh runtime did not answer session/new within the ${sessionOpenTimeoutMs} ms open budget`,
          )
        } catch (error) {
          void started.then((late) => closeLateSession(late), () => {})
          throw error
        }
        try {
          if (model !== undefined) {
            // The budget is taken before the request is issued: a request sent
            // after the budget ran out would answer too late to be waited for.
            const budget = budgetLeft('the model option')
            await withBudget(
              connection.agent.request(AGENT_METHODS.session_set_config_option, {
                sessionId: active.sessionId,
                configId: 'model',
                value: JSON.stringify([model.provider, model.model]),
              }),
              budget,
              `the dsh runtime did not answer the model option within the ${sessionOpenTimeoutMs} ms open budget`,
            )
          }
          if (reasoningEffort !== undefined) {
            const budget = budgetLeft('the reasoning effort option')
            await withBudget(
              connection.agent.request(AGENT_METHODS.session_set_config_option, {
                sessionId: active.sessionId,
                configId: 'reasoning_effort',
                value: reasoningEffort,
              }),
              budget,
              `the dsh runtime did not answer the reasoning effort option within the ${sessionOpenTimeoutMs} ms open budget`,
            )
          }
        } catch (error) {
          // A half-open session with the wrong model is worse than no session:
          // later prompts would silently run on the engine default.
          await settleWithin(
            connection.agent.request(AGENT_METHODS.session_close, { sessionId: active.sessionId }),
            sessionCloseTimeoutMs,
          )
          active.dispose()
          throw error
        }
        const created = createSession(sessionId, active.sessionId, active)
        sessions.set(active.sessionId, created)
        return created.session
      },

      async resumeSession(request) {
        if (!antigravity || capabilities.session.resume.state !== 'native') throw new UnsupportedRuntimeCapabilityError('session.resume')
        checkMcpServers(request.mcpServers)
        const id = request.nativeSessionId
        if (!id.trim() || sessions.has(id) || resuming.has(id)) throw new Error('Invalid or duplicate Antigravity session id')
        resuming.add(id)
        try {
          return await openAntigravity(request, id)
        } finally {
          resuming.delete(id)
        }
      },

      // eslint-disable-next-line require-yield
      async *listSessions() {
        throw new UnsupportedRuntimeCapabilityError('session.list')
      },

      close() {
        if (closing !== null) return closing
        closing = (async () => {
          sessions.clear()
          try {
            connection.close()
          } catch {
            // already closed
          }
          child.stdin?.end()
          if (await settleWithin(exited, closeTimeoutMs)) {
            child.kill('SIGKILL')
            await settleWithin(exited, 1_000)
          }
          child.stdin?.destroy()
        })()
        return closing
      },

      onExit(listener: (value: RuntimeExit) => void) {
        exitListeners.add(listener)
        return () => {
          exitListeners.delete(listener)
        }
      },
    }
  }

  return {
    engineId,
    driverId: antigravity ? 'antigravity-acp' : 'dsh-acp',

    async probe(installation): Promise<RuntimeProbe> {
      try {
        const connection = await connect({ installation, runId: 'probe', cwd: process.cwd() })
        const probe: RuntimeProbe = {
          ok: true,
          version: connection.handshake?.agentVersion ?? installation.version ?? null,
          agentVersion: connection.handshake?.agentVersion ?? null,
          protocolVersion: connection.handshake?.protocolVersion ?? null,
          error: null,
        }
        await connection.close()
        return probe
      } catch (error) {
        return {
          ok: false,
          version: null,
          agentVersion: null,
          protocolVersion: null,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },

    start: connect,
  }
}
