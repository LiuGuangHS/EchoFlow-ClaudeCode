import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { AntigravityRuntimeSnapshot } from './antigravityCli'

const APPLY_TIMEOUT_MS = 15_000
type Source = () => AntigravityRuntimeSnapshot
type Publication = {
  requestId: string
  snapshot: ReturnType<typeof runtimeFields>
  promise: Promise<void>
  finish(error?: Error): void
}

let installed: { source: Source; server?: RuntimeChannel } | undefined

// Identity events can carry a reason. Never forward CLI results or extra fields.
function runtimeFields(value: AntigravityRuntimeSnapshot) {
  const { epoch, executablePath, acpFlag, accountState, accountFingerprint } = value
  const reason = 'reason' in value ? value.reason : undefined
  return {
    epoch, executablePath, acpFlag, accountState,
    ...(accountFingerprint !== undefined && { accountFingerprint }),
    ...(typeof reason === 'string' && ['installation', 'login', 'logout', 'account'].includes(reason) && { reason }),
  }
}

class RuntimeChannel {
  private ready = false
  private epoch = -1
  private staged?: Publication
  private readonly pending = new Map<string, Publication>()

  constructor(readonly child: ChildProcess, private readonly source: Source) {
    child.on('message', this.receive)
    child.once('exit', this.detach)
    child.once('close', this.detach)
    child.once('error', this.detach)
    child.once('disconnect', this.detach)
  }

  readonly detach = () => {
    this.child.off('message', this.receive)
    this.child.off('exit', this.detach)
    this.child.off('close', this.detach)
    this.child.off('error', this.detach)
    this.child.off('disconnect', this.detach)
    if (installed?.server === this) installed.server = undefined
    const error = new Error('Antigravity server IPC closed')
    this.staged?.finish(error)
    for (const publication of this.pending.values()) publication.finish(error)
  }

  private readonly receive = (message: unknown) => {
    if (installed?.server !== this || !message || typeof message !== 'object') return
    const { type, requestId, ok } = message as Record<string, unknown>
    if (type === 'echoflow:antigravity:ready') return this.synchronize()
    if (type !== 'echoflow:antigravity:applied' || typeof requestId !== 'string' || typeof ok !== 'boolean') return
    this.pending.get(requestId)?.finish(ok ? undefined : new Error('Antigravity runtime update rejected'))
  }

  private synchronize() {
    if (this.pending.size) return
    // Discovery can synchronously publish an installation change. Keep it
    // staged until the source returns, then send a single fresh frame.
    this.ready = false
    let current: AntigravityRuntimeSnapshot | undefined
    try { current = this.source() } catch { /* An explicit publication can still synchronize the server. */ }
    if (installed?.server !== this) return
    this.ready = true
    const staged = this.staged
    if (!staged) {
      if (current) void this.publish(current).catch(() => {})
      return
    }
    this.staged = undefined
    if (current && current.epoch >= staged.snapshot.epoch) {
      const fresh = runtimeFields(current)
      if (current.epoch === staged.snapshot.epoch && staged.snapshot.reason) fresh.reason = staged.snapshot.reason
      staged.snapshot = fresh
    }
    this.send(staged)
  }

  publish(value: AntigravityRuntimeSnapshot): Promise<void> {
    if (!this.child.connected) {
      this.detach()
      return Promise.reject(new Error('Antigravity server IPC closed'))
    }
    const snapshot = runtimeFields(value)
    if (snapshot.epoch < this.epoch) return Promise.reject(new Error('Stale Antigravity runtime update'))
    this.epoch = snapshot.epoch
    // Until ready, all waiters share the acknowledgement of the newest state.
    if (this.staged) {
      this.staged.snapshot = snapshot
      return this.staged.promise
    }
    const requestId = randomUUID()
    let finish!: Publication['finish']
    const promise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Antigravity runtime update timed out')), APPLY_TIMEOUT_MS)
      timer.unref?.()
      finish = error => {
        clearTimeout(timer)
        if (this.staged?.requestId === requestId) this.staged = undefined
        this.pending.delete(requestId)
        if (error) reject(error)
        else resolve()
      }
    })
    const publication = { requestId, snapshot, finish, promise }
    if (this.ready) this.send(publication)
    else this.staged = publication
    return promise
  }

  private send(publication: Publication) {
    const { requestId, snapshot } = publication
    this.epoch = snapshot.epoch
    this.pending.set(requestId, publication)
    const failed = () => publication.finish(new Error('Antigravity IPC write failed'))
    try {
      // A false return means queued backpressure. Only the server's reply
      // confirms that it applied the new executable and account.
      this.child.send({ type: 'echoflow:antigravity:runtime', snapshot, requestId }, error => {
        if (error) failed()
      })
    } catch {
      failed()
    }
  }
}

export function installAntigravityRuntime(source: Source): () => void {
  installed?.server?.detach()
  const owner = { source }
  installed = owner
  return () => {
    if (installed !== owner) return
    installed.server?.detach()
    installed = undefined
  }
}

export function publishAntigravityRuntime(snapshot: AntigravityRuntimeSnapshot): Promise<void> {
  // With no running server, the next child reads the source at readiness.
  return installed?.server?.publish(snapshot) ?? Promise.resolve()
}

export function attachAntigravityServer(child: ChildProcess): void {
  if (!installed || installed.server?.child === child) return
  installed.server?.detach()
  if (!child.connected || !child.send || child.exitCode != null || child.signalCode != null) return
  installed.server = new RuntimeChannel(child, installed.source)
}
