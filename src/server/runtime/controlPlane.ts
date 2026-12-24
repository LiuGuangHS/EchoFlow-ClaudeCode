/**
 * The runtime control plane: the product-facing surface over any engine driver.
 *
 * It owns the maps upper layers should never assemble themselves — which
 * installation is connected, which product session maps to which driver
 * session, and what that session's engine can actually do. Drivers stay
 * interchangeable behind it; nothing here mentions an engine protocol.
 */
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  RuntimeBusyError,
  UnsupportedRuntimeCapabilityError,
  type Capability,
  type DriverId,
  type InstallationId,
  type InterruptResult,
  type NewSessionInput,
  type RuntimeCapabilities,
  type RuntimeAnswer,
  type RuntimeConnection,
  type RuntimeDriver,
  type RuntimeEvent,
  type RuntimeExit,
  type RuntimeInstallation,
  type RuntimeSession,
  type ResumeSessionInput,
  type UserTurn,
} from './contract.js'

type CapabilityGroup = keyof RuntimeCapabilities

/** Dotted capability paths, e.g. `prompt.text` or `observability.usage`. */
export type CapabilityPath = {
  [G in CapabilityGroup]: `${G}.${keyof RuntimeCapabilities[G] & string}`
}[CapabilityGroup]

export class UnknownRuntimeDriverError extends Error {
  constructor(driverId: string) {
    super(`no driver registered for ${driverId}`)
    this.name = 'UnknownRuntimeDriverError'
  }
}

export class UnknownRuntimeInstallationError extends Error {
  constructor(installationId: string) {
    super(`no live connection for installation ${installationId}`)
    this.name = 'UnknownRuntimeInstallationError'
  }
}

export class UnknownRuntimeSessionError extends Error {
  constructor(sessionId: string) {
    super(`no open session ${sessionId}`)
    this.name = 'UnknownRuntimeSessionError'
  }
}

export class RuntimeHostClosedError extends Error {
  constructor() {
    super('runtime host is closed')
    this.name = 'RuntimeHostClosedError'
  }
}

export class RuntimeSessionAlreadyOpenError extends Error {
  constructor(sessionId: string) {
    super(`session ${sessionId} is already open`)
    this.name = 'RuntimeSessionAlreadyOpenError'
  }
}

export class RuntimeInstallationConflictError extends Error {
  constructor(installationId: string) {
    super('installation ' + installationId + ' is already connected with a different execution context')
    this.name = 'RuntimeInstallationConflictError'
  }
}

type PendingApproval = {
  claimed?: boolean
  event: Extract<RuntimeEvent, { kind: 'approval.requested' }>
  turnId: string
  origin: 'user' | 'engine'
}

export type RuntimeHost = {
  registerDriver(driver: RuntimeDriver): void
  connect(input: {
    installation: RuntimeInstallation
    cwd: string
    env?: Record<string, string | undefined>
    replace?: boolean
  }): Promise<{ runId: string; connection: RuntimeConnection }>
  openSession(input: NewSessionInput & { installationId: InstallationId }): Promise<RuntimeSession>
  openTextSession(input: { sessionId: string; installationId: InstallationId; cwd: string; systemPrompt: string }): Promise<RuntimeSession>
  resumeSession(input: ResumeSessionInput & { installationId: InstallationId }): Promise<RuntimeSession>
  getSession(sessionId: string): RuntimeSession
  hasSession(sessionId: string): boolean
  capabilitiesOf(sessionId: string): RuntimeCapabilities
  /** Throws `UnsupportedRuntimeCapabilityError` unless the engine claims the capability natively. */
  requireCapability(sessionId: string, path: CapabilityPath): void
  send(sessionId: string, turn: UserTurn): AsyncIterable<RuntimeEvent>
  steer(sessionId: string, turn: UserTurn, messageUuid: string): void
  onEngineTurn(sessionId: string, listener: (events: AsyncIterable<RuntimeEvent>) => void | Promise<void>): () => void
  pendingApprovals(sessionId: string): PendingApproval[]
  respondApproval(sessionId: string, requestId: string, optionId: string, owner?: { runId: string, turnId: string }, answer?: RuntimeAnswer): Promise<void>
  interrupt(sessionId: string): Promise<InterruptResult>
  closeSession(sessionId: string, releaseConnection?: boolean): Promise<void>
  closeIdleConnection(installationId: InstallationId, runId: string): Promise<void>
  disconnectDriver(driverId: DriverId): Promise<string[]>
  onConnectionExit(listener: (event: { installationId: InstallationId; exit: RuntimeExit }) => void): () => void
  close(): Promise<void>
}

export type RuntimeHostOptions = {
  onSessionReleased?: (sessionId: string, session: RuntimeSession) => void | Promise<void>
  onApprovalRetired?: (sessionId: string, turnId: string, requestId: string) => void
  prepareSession?: (installation: RuntimeInstallation, request: NewSessionInput | ResumeSessionInput) =>
    Promise<((session: RuntimeSession, current: () => boolean) => Promise<void>) | undefined>
  newRunId?: () => string
  assertAvailable?: () => void
  onTurnEvent?: (event: RuntimeEvent, turnId: string, origin: 'user' | 'engine') => void
  onEngineTurn?: (sessionId: string, owner: RuntimeSession, events: AsyncIterable<RuntimeEvent>) => Promise<void>
}

type ConnectionContext = {
  installation: RuntimeInstallation
  cwd: string
  env: Record<string, string | undefined>
}

type SessionEntry = {
  sessionId: string
  privateSession?: boolean
  approvals: Map<string, PendingApproval>
  session: RuntimeSession
  installationId: InstallationId
  runId: string
  dispose?: () => void
  foreground?: () => void
  background?: () => void
  lastSeq: number
}

export function createRuntimeHost(options: RuntimeHostOptions = {}): RuntimeHost {
  const newRunId = options.newRunId ?? (() => randomUUID())
  const drivers = new Map<DriverId, RuntimeDriver>()
  const generations = new Map<DriverId, number>()
  const connections = new Map<InstallationId, {
    connection: RuntimeConnection
    runId: string
    context: ConnectionContext
  }>()
  const sessions = new Map<string, SessionEntry>()
  const releasing = new Map<Promise<void>, InstallationId>()
  const exitListeners = new Set<(event: { installationId: InstallationId; exit: RuntimeExit }) => void>()
  const exitSubscriptions = new Map<InstallationId, () => void>()
  const connecting = new Map<InstallationId, {
    operation: Promise<{ runId: string; connection: RuntimeConnection }>
    context: ConnectionContext
  }>()
  const openingSessions = new Map<string, { installationId: InstallationId; opening: Promise<RuntimeSession> }>()
  let closing: Promise<void> | null = null

  function releaseSession(entry: SessionEntry): Promise<void> {
    const operation = (async () => {
      try {
        entry.foreground?.()
        entry.background?.()
        entry.dispose?.()
      } finally {
        await Promise.all([
          !entry.privateSession && options.onSessionReleased?.(entry.sessionId, entry.session),
          entry.session.close(),
        ])
      }
    })()
    releasing.set(operation, entry.installationId)
    const done = () => releasing.delete(operation)
    void operation.then(done, done)
    return operation
  }

  function releaseSessions(installationId: InstallationId) {
    for (const [sessionId, entry] of sessions) {
      if (entry.installationId !== installationId) continue
      sessions.delete(sessionId)
      void releaseSession(entry)
    }
  }

  function requireEntry(sessionId: string): SessionEntry {
    const entry = sessions.get(sessionId)
    if (entry === undefined) throw new UnknownRuntimeSessionError(sessionId)
    if (closing !== null) throw new RuntimeHostClosedError()
    return entry
  }

  function requireSession(sessionId: string): RuntimeSession {
    return requireEntry(sessionId).session
  }

  function ownedEvents(sessionId: string, entry: SessionEntry, events: AsyncIterable<RuntimeEvent>, origin: 'user' | 'engine'): AsyncIterable<RuntimeEvent> {
    const slot = origin === 'user' ? 'foreground' : 'background'
    const current = () => closing === null && sessions.get(sessionId) === entry && entry[slot] === retire
    const iterator = events[Symbol.asyncIterator]()
    const turnId = randomUUID()
    let done = false
    let started = false
    let completed = false
    function retireApprovals() {
      for (const [id, approval] of entry.approvals) {
        if (approval.turnId !== turnId) continue
        entry.approvals.delete(id)
        options.onApprovalRetired?.(sessionId, turnId, id)
      }
    }
    function retire(reason: 'cancelled' | 'error' = 'error') {
      if (entry[slot] !== retire) return
      retireApprovals()
      entry[slot] = undefined
      // A disconnected driver cannot send its terminal frame. Settle only
      // a turn the product has seen, before handing its slot to another run.
      if (started && !completed && !entry.privateSession) {
        options.onTurnEvent?.({
          sessionId, runId: entry.runId, eventId: randomUUID(), at: Date.now(), seq: ++entry.lastSeq,
          source: 'echoflow', kind: 'turn.completed', reason, native: null,
        }, turnId, origin)
      }
    }
    entry[slot] = retire
    async function finish() {
      if (!done) {
        done = true
        retire('cancelled')
        await iterator.return?.()
      }
      return { done: true as const, value: undefined }
    }
    // Check both sides of the await. A replacement may finish while the
    // old engine is waiting for a frame, even with the same product id.
    async function next(): Promise<IteratorResult<RuntimeEvent>> {
      while (!done && current()) {
        let result: IteratorResult<RuntimeEvent>
        try {
          result = await iterator.next()
        } catch (error) {
          retire()
          throw error
        }
        if (result.done) {
          done = true
          retire()
          return result
        }
        if (done || !current()) break
        const event = result.value
        if (event.sessionId !== sessionId || event.runId !== entry.runId) continue
        if (completed && !(event.kind === 'session.state' && event.state === 'idle')) continue
        started = true
        if (event.kind === 'turn.completed') {
          completed = true
          retireApprovals()
        }
        entry.lastSeq = Math.max(entry.lastSeq + 1, event.seq)
        const outgoing = { ...event, seq: entry.lastSeq }
        if (outgoing.kind === 'approval.requested') {
          entry.approvals.set(outgoing.request.requestId, { event: outgoing, turnId, origin })
        } else if (outgoing.kind === 'approval.resolved') {
          const approval = entry.approvals.get(outgoing.requestId)
          if (approval?.turnId === turnId) {
            const effect = approval.event.request.options.find(option => option.id === outgoing.decision.optionId)?.effect
            outgoing.decision = { ...outgoing.decision, effect }
            entry.approvals.delete(outgoing.requestId)
          }
        }
        if (!entry.privateSession) options.onTurnEvent?.(outgoing, turnId, origin)
        return result
      }
      return finish()
    }
    return { [Symbol.asyncIterator]: () => ({ next, return: finish }) }
  }

  function onEngineTurn(sessionId: string, listener: Parameters<RuntimeSession['onEngineTurn']>[0]) {
    const entry = requireEntry(sessionId)
    if (entry.dispose) throw new Error('an engine turn listener is already registered')
    let disposed = false
    const unsubscribe = entry.session.onEngineTurn(events => {
      if (disposed || closing || sessions.get(sessionId) !== entry || entry.foreground) return
      entry.background?.()
      return listener(ownedEvents(sessionId, entry, events, 'engine'))
    })
    entry.dispose = () => {
      if (disposed) return
      disposed = true
      entry.dispose = undefined
      entry.background?.()
      unsubscribe()
    }
    return entry.dispose
  }

  async function openOrResumeSession(
    installationId: InstallationId,
    request: NewSessionInput | ResumeSessionInput,
    open: (connection: RuntimeConnection) => Promise<RuntimeSession>,
    privateSession = false,
  ): Promise<RuntimeSession> {
    const { sessionId } = request
    if (closing !== null) throw new RuntimeHostClosedError()
    options.assertAvailable?.()
    const entry = connections.get(installationId)
    if (entry === undefined) throw new UnknownRuntimeInstallationError(installationId)
    if (sessions.has(sessionId) || openingSessions.has(sessionId)) throw new RuntimeSessionAlreadyOpenError(sessionId)
    const opening = (async () => {
      const current = () => connections.get(installationId) === entry && closing === null
      const commit = !privateSession && options.prepareSession
        ? await options.prepareSession(entry.context.installation, request) : undefined
      if (!current()) throw new UnknownRuntimeInstallationError(installationId)
      const session = await open(entry.connection)
      // The connection may have been replaced, or the host may have closed,
      // while the engine was opening: such a session belongs to an engine
      // nobody owns any more, so it is closed instead of registered.
      try {
        if (!current()) throw new UnknownRuntimeInstallationError(installationId)
        if (commit) {
          options.assertAvailable?.()
          await commit(session, current)
          if (!current()) throw new UnknownRuntimeInstallationError(installationId)
        }
      } catch (error) {
        await session.close()
        throw error
      }
      sessions.set(sessionId, { sessionId, session, installationId, runId: entry.runId, lastSeq: 0, approvals: new Map(), privateSession })
      if (!privateSession && (options.onTurnEvent || options.onEngineTurn)) {
        try {
          onEngineTurn(sessionId, async events => {
            if (options.onEngineTurn) return options.onEngineTurn(sessionId, session, events)
            // Engine-initiated turns have no caller to pull their event stream.
            for await (const _event of events) { /* published by ownedEvents */ }
          })
        } catch (error) {
          sessions.delete(sessionId)
          await session.close()
          throw error
        }
      }
      return session
    })()
    openingSessions.set(sessionId, { installationId, opening })
    try {
      return await opening
    } finally {
      if (openingSessions.get(sessionId)?.opening === opening) openingSessions.delete(sessionId)
    }
  }

  return {
    registerDriver(driver) {
      drivers.set(driver.driverId, driver)
    },

    async connect({ installation: requested, cwd, env: rawEnv, replace = false }) {
      const installation = structuredClone(requested)
      const generation = generations.get(installation.driverId)
      const installationId = installation.installationId
      if (closing !== null) throw new RuntimeHostClosedError()
      options.assertAvailable?.()
      // Drivers overlay these values on the parent environment. An explicit undefined removes an inherited key.
      const env = { ...rawEnv }
      const context = { installation, cwd, env }
      // A pending replacement owns the next connection, even while its predecessor is still live.
      const pending = connecting.get(installationId)
      const current = pending ?? connections.get(installationId)
      if (current && !replace) {
        if (!isDeepStrictEqual(current.context, context)) throw new RuntimeInstallationConflictError(installationId)
        if ('operation' in current) return current.operation
        return { runId: current.runId, connection: current.connection }
      }
      const previousConnect = pending?.operation
      const operation = (async () => {
        if (previousConnect !== undefined) await previousConnect.catch(() => {})
        if (closing !== null) throw new RuntimeHostClosedError()
        const driver = drivers.get(installation.driverId)
        if (driver === undefined || driver.engineId !== installation.engineId) throw new UnknownRuntimeDriverError(installation.driverId)
        const previous = connections.get(installationId)
        if (previous !== undefined) {
          // Replace, don't leak: the old engine's sessions die with it, and its
          // late exit must not touch whatever replaces it.
          exitSubscriptions.get(installationId)?.()
          exitSubscriptions.delete(installationId)
          connections.delete(installationId)
          releaseSessions(installationId)
          const pendingRelease = [...releasing].filter(([, id]) => id === installationId).map(([task]) => task)
          await previous.connection.close()
          await Promise.allSettled(pendingRelease)
          if (closing !== null) throw new RuntimeHostClosedError()
        }
        const runId = newRunId()
        if (generations.get(installation.driverId) !== generation) throw new UnknownRuntimeInstallationError(installationId)
        const connection = await driver.start({ ...structuredClone(context), runId })
        if (generations.get(installation.driverId) !== generation) {
          await connection.close()
          throw new UnknownRuntimeInstallationError(installationId)
        }
        connections.set(installationId, { connection, runId, context })
        exitSubscriptions.set(
          installationId,
          connection.onExit((exit) => {
            // A replaced connection can report its exit after this point; its
            // callback must not clear whatever now owns the installation.
            if (connections.get(installationId)?.connection !== connection) return
            connections.delete(installationId)
            exitSubscriptions.get(installationId)?.()
            exitSubscriptions.delete(installationId)
            releaseSessions(installationId)
            for (const listener of exitListeners) listener({ installationId, exit })
          }),
        )
        return { runId, connection }
      })()
      connecting.set(installationId, { operation, context })
      try {
        return await operation
      } finally {
        if (connecting.get(installationId)?.operation === operation) connecting.delete(installationId)
      }
    },

    openSession({ installationId, ...sessionInput }) {
      return openOrResumeSession(installationId, sessionInput, connection => connection.openSession(sessionInput))
    },

    openTextSession({ installationId, sessionId, cwd, systemPrompt }) {
      const input: NewSessionInput = { sessionId, cwd, textOnly: true, systemPromptAppend: systemPrompt, mcpServers: [] }
      return openOrResumeSession(installationId, input, connection => connection.openSession(input), true)
    },

    resumeSession({ installationId, ...sessionInput }) {
      return openOrResumeSession(installationId, sessionInput, connection => connection.resumeSession(sessionInput))
    },

    getSession: requireSession,
    hasSession: sessionId => sessions.has(sessionId),

    capabilitiesOf(sessionId) {
      return requireSession(sessionId).capabilities
    },

    requireCapability(sessionId, path) {
      const [group, key] = path.split('.') as [CapabilityGroup, string]
      const capability = (requireSession(sessionId).capabilities[group] as Record<string, Capability>)[key]
      if (capability?.state !== 'native') throw new UnsupportedRuntimeCapabilityError(path)
    },

    send(sessionId, turn) {
      const entry = requireEntry(sessionId)
      options.assertAvailable?.()
      if (entry.foreground) throw new RuntimeBusyError()
      const events = entry.session.send(turn)
      return ownedEvents(sessionId, entry, events, 'user')
    },

    steer(sessionId, turn, messageUuid) {
      const entry = requireEntry(sessionId)
      options.assertAvailable?.()
      this.requireCapability(sessionId, 'prompt.steer')
      if (!entry.foreground || entry.approvals.size || !entry.session.steer) throw new RuntimeBusyError()
      entry.session.steer(turn, messageUuid)
    },

    onEngineTurn,

    pendingApprovals(sessionId) {
      return closing ? [] : Array.from(sessions.get(sessionId)?.approvals.values() ?? []).filter(item => !item.claimed)
    },

    respondApproval(sessionId, requestId, optionId, owner, answer) {
      const entry = requireEntry(sessionId)
      options.assertAvailable?.()
      const approval = entry.approvals.get(requestId)
      const acceptingForm = approval?.event.request.form && approval.event.request.options.some(item => item.id === optionId && item.effect === 'allow-once')
      if (!approval || approval.claimed || Boolean(acceptingForm) !== Boolean(answer) || (owner && (entry.runId !== owner.runId || approval.turnId !== owner.turnId)) ||
          !approval.event.request.options.some(option => option.id === optionId)) {
        return Promise.reject(new Error('Invalid or expired runtime approval'))
      }
      // Claim synchronously. An uncertain transport result must not replay the decision.
      approval.claimed = true
      return entry.session.respondApproval(requestId, optionId, answer)
    },

    interrupt(sessionId) {
      return requireSession(sessionId).interrupt()
    },

    async closeSession(sessionId, releaseConnection = false) {
      const entry = sessions.get(sessionId)
      if (entry === undefined) return
      sessions.delete(sessionId)
      await releaseSession(entry)
      if (releaseConnection) await this.closeIdleConnection(entry.installationId, entry.runId)
    },

    async closeIdleConnection(installationId, runId) {
      const entry = connections.get(installationId)
      if (closing || entry?.runId !== runId || connecting.has(installationId)) return
      for (const open of openingSessions.values()) if (open.installationId === installationId) return
      for (const live of sessions.values()) if (live.installationId === installationId) return
      connections.delete(installationId)
      exitSubscriptions.get(installationId)?.()
      exitSubscriptions.delete(installationId)
      const operation = entry.connection.close()
      releasing.set(operation, installationId)
      try {
        await operation
      } finally {
        releasing.delete(operation)
      }
    },

    async disconnectDriver(driverId) {
      generations.set(driverId, (generations.get(driverId) ?? 0) + 1)
      const closed: string[] = []
      const closingConnections: Promise<unknown>[] = []
      for (const [id, pending] of connecting) {
        if (pending.context.installation.driverId !== driverId) continue
        connecting.delete(id)
        closingConnections.push(pending.operation.catch(() => {}))
      }
      for (const [id, live] of connections) {
        if (live.context.installation.driverId !== driverId) continue
        connections.delete(id)
        exitSubscriptions.get(id)?.()
        exitSubscriptions.delete(id)
        for (const entry of sessions.values()) {
          if (!entry.privateSession && entry.installationId === id) closed.push(entry.sessionId)
        }
        releaseSessions(id)
        for (const [task, installationId] of releasing) if (installationId === id) closingConnections.push(task)
        closingConnections.push(live.connection.close())
      }
      await Promise.all(closingConnections)
      return closed
    },

    onConnectionExit(listener) {
      exitListeners.add(listener)
      return () => {
        exitListeners.delete(listener)
      }
    },

    close() {
      if (closing !== null) return closing
      closing = (async () => {
        await Promise.all([...connecting.values()].map(({ operation }) => operation.catch(() => {})))
        const live = [...connections.values()]
        for (const entry of sessions.values()) void releaseSession(entry)
        sessions.clear()
        // The engines close first: a session open still in flight is only
        // aborted by the connection it waits on, so waiting for it before the
        // close would hang forever on an engine that never answers.
        const results = await Promise.allSettled(live.map(async ({ connection }) => connection.close()))
        connections.clear()
        for (const dispose of exitSubscriptions.values()) dispose()
        exitSubscriptions.clear()
        exitListeners.clear()
        const failure = results.find(result => result.status === 'rejected')
        if (failure) throw failure.reason
        await Promise.allSettled([...Array.from(openingSessions.values(), item => item.opening), ...releasing.keys()])
      })()
      return closing
    },
  }
}
