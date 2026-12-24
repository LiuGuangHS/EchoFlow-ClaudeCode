import type { BrowserDriverReply, BrowserDriverRequest, BrowserHostChannel } from '../../../src/server/services/browserDriverChannel'
import { browserProcessChannel, isBrowserProcessMessage, type BrowserIpcPeer } from '../../../src/server/services/browserProcessChannel'
import type { BrowserDriver, BrowserOwner, BrowserPage } from '../../../src/server/services/browserPage'
import { sameWorkspaceBrowserOwner, type WorkspaceBrowserControl } from '../../src/lib/workspace/browserGuestContract'

export type WorkspaceBrowserConnect = (channel: BrowserHostChannel, hostId: string) => void

/** Only an IPC handle returned by the server spawn is admitted here. */
export function attachWorkspaceBrowserProcess(peer: BrowserIpcPeer, connect: WorkspaceBrowserConnect) {
  let stop: (() => void) | undefined
  let disposed = false
  function ready(raw: unknown) {
    if (!isBrowserProcessMessage(raw) || raw.kind !== 'ready' || !peer.connected ||
        typeof raw.credential !== 'string' || !/^[\w-]{43}$/.test(raw.credential) ||
        typeof raw.hostId !== 'string' || !raw.hostId || raw.hostId.length > 512) return
    // A disconnected child cannot replace its capability with another announcement.
    peer.removeListener('message', ready)
    const connection = browserProcessChannel<BrowserDriverReply, BrowserDriverRequest>(peer, raw.credential)
    stop = connection.dispose
    connection.channel.signal.addEventListener('abort', dispose, { once: true })
    try { connect(connection.channel, raw.hostId) } catch { dispose() }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    peer.removeListener('message', ready)
    peer.removeListener('disconnect', dispose)
    stop?.()
    stop = undefined
    if (peer.connected) {
      try { peer.disconnect?.() } catch { /* The child may already have exited. */ }
    }
  }
  peer.on('message', ready)
  peer.on('disconnect', dispose)
  return dispose
}

type WorkspacePage = BrowserPage & { control?(action: WorkspaceBrowserControl): void }
export type WorkspaceBrowserDriver = (...args: Parameters<BrowserDriver>) => Promise<WorkspacePage>

type Lease = {
  owner: BrowserOwner
  opening: AbortController
  page?: WorkspacePage
  paused: boolean
  lastControl: number
  lastRequest: number
  current?: AbortController
  closed: () => void
}

/** Install on a trusted main-process connection to its own sidecar. */
export function bindWorkspaceBrowserChannel(
  channel: BrowserHostChannel,
  driver: WorkspaceBrowserDriver,
  isCurrent: (owner: BrowserOwner) => boolean,
  initiallyAvailable = true,
) {
  const leases = new Map<string, Lease>()
  let disposed = false
  let available = initiallyAvailable
  channel.signal.throwIfAborted()
  const reply = (message: Parameters<BrowserHostChannel['send']>[0]) => {
    if (channel.signal.aborted) return
    try { channel.send(message) } catch { dispose() }
  }
  function release(leaseId: string, closeTab?: boolean) {
    const lease = leases.get(leaseId)
    if (!lease) return
    leases.delete(leaseId)
    lease.opening.abort()
    lease.current?.abort()
    lease.page?.closed.removeEventListener('abort', lease.closed)
    lease.page?.control?.('close')
    lease.page?.dispose(closeTab ?? !lease.paused)
    reply({ type: 'closed', leaseId })
  }
  const unsubscribe = channel.subscribe(message => {
    if (message.type === 'control') {
      for (const [id, lease] of leases) {
        if (lease.page?.tabId === message.tabId && sameWorkspaceBrowserOwner(lease.owner, message.owner)) {
          if (!Number.isSafeInteger(message.sequence) || message.sequence <= lease.lastControl) return
          if (message.action === 'close' || !isCurrent(lease.owner)) return release(id)
          lease.lastControl = message.sequence
          lease.paused = message.action === 'takeover'
          if (lease.paused) lease.current?.abort()
          lease.page.control?.(message.action)
          break
        }
      }
      return
    }
    const { leaseId } = message
    if (message.type === 'open') {
      const { owner } = message
      if (leases.has(leaseId)) return
      if (!available || !isCurrent(owner)) return reply({ type: 'closed', leaseId })
      const lease: Lease = {
        owner, opening: new AbortController(), lastRequest: 0, paused: false, lastControl: 0,
        closed: () => { if (leases.get(leaseId) === lease) release(leaseId, false) },
      }
      leases.set(leaseId, lease)
      const changed = () => {
        if (leases.get(leaseId) === lease) reply({ type: 'changed', leaseId })
      }
      void driver(owner, lease.opening.signal, changed).then(page => {
        if (leases.get(leaseId) !== lease) return page.dispose(true)
        lease.page = page
        if (!isCurrent(owner) || page.closed.aborted) return release(leaseId, true)
        page.closed.addEventListener('abort', lease.closed, { once: true })
        reply({ type: 'opened', leaseId, tabId: page.tabId })
      }, lease.closed)
      return
    }
    const lease = leases.get(leaseId)
    if (!lease) return
    if (message.type === 'release') return release(leaseId, message.closeTab)
    if (message.type === 'cancel') {
      if (lease.lastRequest === message.requestId) lease.current?.abort()
      return
    }
    if (!lease.page || !isCurrent(lease.owner)) return release(leaseId)
    if (message.type === 'viewing') {
      lease.page.control?.(message.visible ? 'watch' : 'unwatch')
      return
    }
    if (message.type !== 'run') return release(leaseId)
    const { requestId, action } = message
    const allowed = lease.paused
      ? action.action === 'observe' || action.action === 'screenshot' || action.action === 'manual'
      : action.action !== 'manual'
    if (!Number.isSafeInteger(requestId) || requestId <= lease.lastRequest || lease.current ||
        !allowed) {
      return reply({ type: 'result', leaseId, requestId })
    }
    const operation = new AbortController()
    lease.lastRequest = requestId
    lease.current = operation
    const complete = (result?: Awaited<ReturnType<BrowserPage['run']>>) => {
      if (leases.get(leaseId) !== lease || operation !== lease.current) return
      lease.current = undefined
      if (!isCurrent(lease.owner)) return release(leaseId)
      if (!operation.signal.aborted) reply({ type: 'result', leaseId, requestId, result })
    }
    void lease.page.run(action, operation.signal).then(complete, () => complete())
  })

  function setAvailable(ready: boolean) {
    if (disposed) return
    available = ready
    reply({ type: 'availability', available })
    if (!ready) {
      for (const key of leases.keys()) release(key)
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    channel.signal.removeEventListener('abort', dispose)
    unsubscribe()
    reply({ type: 'availability', available: false })
    for (const key of leases.keys()) release(key)
  }
  channel.signal.addEventListener('abort', dispose, { once: true })
  setAvailable(initiallyAvailable)
  return Object.assign(dispose, { setAvailable })
}
