import { randomBytes } from 'node:crypto'
import type { BrowserDriver } from './browserPage.js'
import type { BrowserActivity } from './browserUseService.js'
import {
  createBuiltinBrowserDriver, type BrowserDriverReply, type BrowserDriverRequest, type BrowserSidecarChannel,
} from './browserDriverChannel.js'
import { BROWSER_PROCESS_MARKER, browserProcessChannel } from './browserProcessChannel.js'

type Binding = { hostId: string; driver: BrowserDriver; channel: BrowserSidecarChannel; available: boolean }
let current: Binding | undefined

const builtin: BrowserDriver = (owner, signal, changed) => {
  const binding = current
  if (!binding?.available || owner.hostId !== binding.hostId) {
    return Promise.reject(new Error('Built-in browser host unavailable'))
  }
  return binding.driver(owner, signal, changed)
}

/** Session setup may obtain this function before the desktop sidecar has completed startup. */
export function getBuiltinBrowserDriver(): BrowserDriver {
  return builtin
}

export function isBuiltinBrowserAvailable(): boolean {
  return current?.available === true
}

/** Send only control metadata. The renderer's guest never receives page captures or tool arguments. */
export function notifyBrowserControl(activity: BrowserActivity): void {
  const binding = current
  if (!binding || activity.hostId !== binding.hostId || activity.driver !== 'builtin') return
  const { action, hostId, sessionId, turnId, messageId, runId, tabId, sequence } = activity
  if (action !== 'takeover' && action !== 'resume' && action !== 'close') return
  const owner = { hostId, sessionId, turnId, messageId, runId }
  binding.channel.send({ type: 'control', owner, tabId, action, sequence })
}

/** Standalone servers expose no desktop capability. A child can only talk to its spawning parent. */
export function startBrowserHostChannel(hostId = 'local') {
  if (current || !process.connected || !process.send || process.env[BROWSER_PROCESS_MARKER] !== '1') {
    return { dispose() {} }
  }
  delete process.env[BROWSER_PROCESS_MARKER]
  // The credential travels only on the inherited IPC descriptor. No endpoint, argv or env contains it.
  const connection = browserProcessChannel<BrowserDriverRequest, BrowserDriverReply>(
    process, randomBytes(32).toString('base64url'),
  )
  const binding: Binding = {
    hostId, driver: createBuiltinBrowserDriver(connection.channel), channel: connection.channel, available: false,
  }
  current = binding
  connection.channel.subscribe(message => {
    if (message.type === 'availability') binding.available = message.available === true
  })
  connection.channel.signal.addEventListener('abort', () => {
    if (current === binding) current = undefined
  }, { once: true })
  process.channel?.unref?.()
  connection.announce(hostId)
  return { dispose: connection.dispose }
}
