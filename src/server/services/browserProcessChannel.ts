import type { BrowserChannel } from './browserDriverChannel.js'

/** The launcher creates a private Node IPC handle exclusively for the server child. */
export const BROWSER_PROCESS_PROTOCOL = 'echoflow.workspace-browser/1'
export const BROWSER_PROCESS_MARKER = 'ECHOFLOW_WORKSPACE_BROWSER_IPC'

export type BrowserIpcPeer = {
  readonly connected: boolean
  disconnect?(): void
  send?(message: Record<string, unknown>, callback: (error: Error | null) => void): boolean
  on(event: 'message' | 'disconnect', listener: (value: unknown) => void): unknown
  removeListener(event: 'message' | 'disconnect', listener: (value: unknown) => void): unknown
}

export function isBrowserProcessMessage(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === 'object' && 'protocol' in raw && raw.protocol === BROWSER_PROCESS_PROTOCOL
}

export function browserProcessChannel<Out, In>(peer: BrowserIpcPeer, credential: string) {
  const controller = new AbortController()
  const listeners = new Set<(value: In) => void>()
  function disconnect() {
    if (controller.signal.aborted) return
    peer.removeListener('message', receive)
    peer.removeListener('disconnect', disconnect)
    controller.abort()
    listeners.clear()
  }
  function receive(raw: unknown) {
    if (!isBrowserProcessMessage(raw) || raw.credential !== credential) return
    if (raw.kind === 'end') return disconnect()
    if (raw.kind !== 'data' || !raw.payload || typeof raw.payload !== 'object') return
    for (const listener of listeners) listener(raw.payload as In)
  }
  function post(fields: Record<string, unknown>) {
    if (!peer.connected || !peer.send) return disconnect()
    try {
      // false means queued behind backpressure. Only the completion callback reports a failed write.
      peer.send({ protocol: BROWSER_PROCESS_PROTOCOL, credential, ...fields }, error => {
        if (error) disconnect()
      })
    } catch {
      disconnect()
    }
  }
  peer.on('message', receive)
  peer.on('disconnect', disconnect)
  const channel: BrowserChannel<Out, In> = {
    signal: controller.signal,
    send(payload) {
      controller.signal.throwIfAborted()
      post({ kind: 'data', payload })
    },
    subscribe(receive) {
      controller.signal.throwIfAborted()
      listeners.add(receive)
      return () => { listeners.delete(receive) }
    },
  }
  return {
    channel,
    announce: (hostId: string) => post({ kind: 'ready', hostId }),
    dispose() {
      if (controller.signal.aborted) return
      post({ kind: 'end' })
      disconnect()
    },
  }
}
