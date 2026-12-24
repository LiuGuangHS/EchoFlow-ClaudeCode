import { waitForBrowser, type BrowserAction, type BrowserDriver, type BrowserOwner, type BrowserResult } from './browserPage.js'

/** A dedicated authenticated host ↔ sidecar channel. Never expose this link to webviews. */
export type BrowserChannel<Out, In> = {
  signal: AbortSignal
  send(message: Out): void
  subscribe(receive: (message: In) => void): () => void
}

export type BrowserDriverRequest =
  | { type: 'control'; owner: BrowserOwner; tabId: string; action: 'takeover' | 'resume' | 'close'; sequence: number }
  | { type: 'open'; leaseId: string; owner: BrowserOwner }
  | { type: 'viewing'; leaseId: string; visible: boolean }
  | { type: 'run'; leaseId: string; requestId: number; action: BrowserAction }
  | { type: 'cancel'; leaseId: string; requestId: number }
  | { type: 'release'; leaseId: string; closeTab: boolean }
export type BrowserDriverReply =
  | { type: 'availability'; available: boolean }
  | { type: 'opened'; leaseId: string; tabId: string }
  | { type: 'result'; leaseId: string; requestId: number; result?: BrowserResult }
  | { type: 'changed' | 'closed'; leaseId: string }

export type BrowserSidecarChannel = BrowserChannel<BrowserDriverRequest, BrowserDriverReply>
export type BrowserHostChannel = BrowserChannel<BrowserDriverReply, BrowserDriverRequest>

export function createBuiltinBrowserDriver(channel: BrowserSidecarChannel): BrowserDriver {
  return async (owner, signal, changed) => {
    signal.throwIfAborted()
    channel.signal.throwIfAborted()
    const leaseId = crypto.randomUUID()
    const lifetime = new AbortController()
    let opened!: (tabId: string) => void
    const ready = new Promise<string>(resolve => { opened = resolve })
    let sequence = 0
    let pending: { requestId: number; complete: (result?: BrowserResult) => void } | undefined
    const disconnect = () => {
      if (lifetime.signal.aborted) return
      unsubscribe()
      channel.signal.removeEventListener('abort', disconnect)
      lifetime.abort(new Error('Workspace browser disconnected'))
    }
    const unsubscribe = channel.subscribe(message => {
      if (message.type === 'availability' || message.leaseId !== leaseId || lifetime.signal.aborted) return
      switch (message.type) {
        case 'opened':
          opened(message.tabId)
          break
        case 'changed':
          changed()
          break
        case 'closed':
          disconnect()
          break
        case 'result':
          if (pending && pending.requestId === message.requestId) pending.complete(message.result)
          break
      }
    })
    channel.signal.addEventListener('abort', disconnect)
    const dispose = (closeTab = false) => {
      if (lifetime.signal.aborted) return
      disconnect()
      if (!channel.signal.aborted) channel.send({ type: 'release', leaseId, closeTab })
    }
    let tabId: string
    try {
      channel.send({ type: 'open', owner, leaseId })
      tabId = await waitForBrowser(ready, AbortSignal.any([signal, lifetime.signal]))
    } catch (error) {
      dispose(true)
      throw error
    }
    return {
      tabId, closed: lifetime.signal, dispose,
      setViewing(visible) {
        if (!lifetime.signal.aborted && !channel.signal.aborted) channel.send({ type: 'viewing', leaseId, visible })
      },
      async run(action, request) {
        request.throwIfAborted()
        lifetime.signal.throwIfAborted()
        if (pending) throw new Error('Browser tab busy')
        const requestId = ++sequence
        let complete!: (result?: BrowserResult) => void
        const reply = new Promise<BrowserResult | undefined>(resolve => { complete = resolve })
        pending = { requestId, complete }
        const cancel = () => {
          if (!lifetime.signal.aborted) channel.send({ type: 'cancel', leaseId, requestId })
          pending = undefined
        }
        request.addEventListener('abort', cancel)
        try {
          channel.send({ type: 'run', leaseId, requestId, action })
          const result = await waitForBrowser(reply, AbortSignal.any([request, lifetime.signal]))
          if (!result) throw new Error('Workspace browser command failed')
          return result
        } finally {
          request.removeEventListener('abort', cancel)
          if (pending?.requestId === requestId) pending = undefined
        }
      },
    }
  }
}
