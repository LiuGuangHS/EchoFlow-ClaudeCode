import { expect, it, mock } from 'bun:test'
import { bindWorkspaceBrowserChannel } from '../../../desktop/electron/services/workspaceBrowserChannel.js'
import { createBuiltinBrowserDriver, type BrowserChannel } from './browserDriverChannel.js'
import { getBuiltinBrowserDriver, isBuiltinBrowserAvailable, startBrowserHostChannel } from './browserHostChannel.js'
import { BrowserUseService } from './browserUseService.js'

function endpoint<Outgoing, Incoming>(port: MessagePort, signal: AbortSignal): BrowserChannel<Outgoing, Incoming> {
  port.start()
  return {
    signal,
    send: message => port.postMessage(message),
    subscribe(receive) {
      const read = (event: MessageEvent) => receive(event.data)
      port.addEventListener('message', read)
      return () => port.removeEventListener('message', read)
    },
  }
}

it('keeps the builtin driver unavailable on standalone servers with no desktop pipe', async () => {
  const driver = getBuiltinBrowserDriver()
  const host = startBrowserHostChannel()
  try {
    expect(isBuiltinBrowserAvailable()).toBe(false)
    expect(getBuiltinBrowserDriver()).toBe(driver)
    const owner = { hostId: 'local', sessionId: 'session', turnId: 'turn', messageId: 'msg', runId: 'run' }
    await expect(driver(owner, new AbortController().signal, () => {})).rejects.toThrow('unavailable')
  } finally {
    host.dispose()
  }
  expect(isBuiltinBrowserAvailable()).toBe(false)
})

it('routes same-URL tabs across a private channel, relays cancellation and drops disconnected leases', async () => {
  const { port1, port2 } = new MessageChannel()
  const link = new AbortController()
  const { signal } = link
  const url = 'http://127.0.0.1/'
  const dispose = mock(() => {})
  const detached = mock(() => {})
  let next = 0
  let blocked!: () => void
  const started = new Promise<void>(resolve => { blocked = resolve })
  let current = true
  const unbind = bindWorkspaceBrowserChannel(endpoint(port1, signal), async (_owner, _request, changed) => ({
    tabId: 'guest-' + ++next,
    closed: new AbortController().signal,
    dispose,
    async run(action, request) {
      if (action.action === 'navigate') changed()
      if (action.action === 'observe') {
        blocked()
        await new Promise<void>((_, reject) => request.addEventListener('abort', () => {
          detached()
          reject(request.reason)
        }, { once: true }))
      }
      return { url, documentId: 1 }
    },
  }), owner => current && owner.hostId === 'local')
  const owner = { hostId: 'local', sessionId: 'session', turnId: 'turn', messageId: 'msg' }
  const browser = createBuiltinBrowserDriver(endpoint(port2, signal))
  const service = new BrowserUseService(owner, { signal: AbortSignal.timeout(3000), allowed: () => true },
    { drivers: { builtin: browser } })
  try {
    const [{ tabId }, second] = await Promise.all([
      service.execute({ action: 'open', url }), service.execute({ action: 'open', url }),
    ])
    expect(tabId).not.toBe(second.tabId)
    expect(service.replay(tabId).map(event => event.action)).toEqual(['changed', 'open'])
    const pending = service.execute({ action: 'observe', tabId })
    await started
    await service.execute({ action: 'cancel', tabId })
    await expect(pending).rejects.toThrow()
    await service.execute({ action: 'type', documentId: 1, text: 'hello', tabId: second.tabId })
    expect(detached).toHaveBeenCalledTimes(1)
    current = false
    const denied = await service.execute({ action: 'screenshot', tabId }).catch(error => error)
    expect(denied).toBeInstanceOf(Error)
    const rejected = await service.execute({ action: 'open', url }).catch(error => error)
    expect(rejected).toBeInstanceOf(Error)
    expect(dispose).toHaveBeenCalledTimes(1)
    link.abort()
    expect(dispose).toHaveBeenCalledTimes(2)
    expect(service.replay(second.tabId).at(-1)?.state).toBe('closed')
    await expect(service.execute({ action: 'open', url })).rejects.toThrow()
  } finally {
    service.dispose()
    unbind()
    port1.close()
    port2.close()
  }
})
