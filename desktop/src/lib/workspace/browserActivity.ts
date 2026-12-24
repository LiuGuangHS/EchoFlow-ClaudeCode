import { getApiUrl, getAuthToken } from '../../api/client'
import { connectionSignal } from '../../api/connectionLifetime'
import type { BrowserManualInput } from '../../../../src/server/services/browserPage'
import type { BrowserActivity, BrowserControl } from '../../../../src/server/services/browserUseService'

export type { BrowserActivity, BrowserManualInput }

export type BrowserTimeline = {
  events: BrowserActivity[]
  connected: boolean
  canControl: boolean
  canInput?: boolean
}

type Subscription = {
  viewerId: string
  lifetime: AbortSignal
  current?: BrowserActivity
  frame?: BrowserActivity
}

// Keep viewer credentials out of the event log, activity cards and archived frames.
const subscriptions = new WeakMap<AbortSignal, Subscription>()

export function sameBrowserPage(target: BrowserActivity, item: BrowserActivity): boolean {
  return item?.hostId === target.hostId && item.sessionId === target.sessionId &&
    item.turnId === target.turnId && item.messageId === target.messageId && item.runId === target.runId &&
    item.tabId === target.tabId && item.driver === target.driver
}

function validEvent(target: BrowserActivity, item: BrowserActivity) {
  if (!sameBrowserPage(target, item) || !Number.isSafeInteger(item.sequence) || !Number.isSafeInteger(item.revision) ||
      !['active', 'paused', 'closed'].includes(item.state)) return false
  if (item.image !== undefined && (typeof item.image !== 'string' || item.image.length > 4_194_304 ||
      !/^[A-Za-z0-9+/]+=*$/.test(item.image))) return false
  return !item.cursor || [item.cursor.x, item.cursor.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)
}

export function browserReplay(target: BrowserActivity, events: readonly BrowserActivity[]): BrowserTimeline {
  const entries: BrowserActivity[] = []
  let bytes = 0
  let last = Infinity
  for (let index = events.length - 1; index >= 0 && entries.length < 256; index--) {
    const event = events[index]!
    if (!validEvent(target, event) || event.sequence >= last) continue
    bytes += event.image?.length ?? 0
    if (bytes > 8_388_608) break
    entries.push(event)
    last = event.sequence
  }
  return { events: entries.reverse(), connected: false, canControl: false }
}

function endpoint(target: BrowserActivity) {
  const query = new URLSearchParams({ tabId: target.tabId, runId: target.runId })
  return getApiUrl('/api/sessions/' + encodeURIComponent(target.sessionId) + '/workspace/browser?' + query)
}

function headers(): Record<string, string> {
  const token = getAuthToken()
  return token ? { Authorization: 'Bearer ' + token } : {}
}

async function post(event: BrowserActivity, body: object, signal: AbortSignal) {
  signal.throwIfAborted()
  const response = await fetch(endpoint(event), {
    method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: event.revision, ...body }), signal, redirect: 'error',
  })
  signal.throwIfAborted()
  if (!response.ok) throw new Error('Browser control request rejected')
}

export async function controlBrowserTab(event: BrowserActivity, action: BrowserControl['action'], signal: AbortSignal) {
  const view = subscriptions.get(signal)
  if (view && view.current !== event) throw new Error('Stale browser control')
  return post(event, { action, viewerId: view?.viewerId }, view?.lifetime ?? signal)
}

export async function sendBrowserInput(event: BrowserActivity, input: BrowserManualInput, signal: AbortSignal) {
  const view = subscriptions.get(signal)
  if (!view || view.frame !== event || view.current !== event) throw new Error('Stale browser frame')
  view.frame = undefined
  return post(event, {
    action: 'input', viewerId: view.viewerId, documentId: event.documentId, sequence: event.sequence, input,
  }, view.lifetime)
}

export async function loadBrowserReplay(target: BrowserActivity, signal: AbortSignal) {
  const connection = connectionSignal()
  const response = await fetch(endpoint(target) + '&replay=1', {
    signal, headers: headers(), redirect: 'error', cache: 'no-store',
  })
  if (!response.ok) throw new Error('Browser replay unavailable')
  const events = await response.json()
  connection.throwIfAborted()
  signal.throwIfAborted()
  return browserReplay(target, Array.isArray(events) ? events : [])
}

/** A current stream grants control. History alone can only be replayed. */
export async function watchBrowserActivity(
  target: BrowserActivity,
  owner: AbortSignal,
  update: (timeline: BrowserTimeline) => void,
) {
  const connection = connectionSignal()
  const controller = new AbortController()
  const abort = () => controller.abort()
  owner.throwIfAborted()
  owner.addEventListener('abort', abort, { once: true })
  connection.addEventListener('abort', abort, { once: true })
  try {
    await stream(target, owner, controller.signal, update)
  } finally {
    controller.abort()
    owner.removeEventListener('abort', abort)
    connection.removeEventListener('abort', abort)
    if (connection.aborted && !owner.aborted) update(browserReplay(target, []))
  }
}

async function stream(
  target: BrowserActivity,
  owner: AbortSignal,
  signal: AbortSignal,
  update: (timeline: BrowserTimeline) => void,
) {
  const response = await fetch(endpoint(target), {
    signal, headers: { ...headers(), Accept: 'text/event-stream' }, redirect: 'error', cache: 'no-store',
  })
  if (!response.ok || !response.body) {
    if (!signal.aborted && response.status === 403) update(browserReplay(target, []))
    throw new Error('Browser stream unavailable')
  }
  if (signal.aborted) return response.body.cancel()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  let timeline = browserReplay(target, [])
  let allowed = false
  let view: Subscription | undefined
  let receivedHistory = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  const stop = () => { void reader.cancel().catch(() => {}) }
  const publish = (resetDeadline = true) => {
    if (signal.aborted) return
    const current = timeline.events[timeline.events.length - 1]
    if (view) {
      view.current = timeline.canControl ? current : undefined
      view.frame = timeline.canInput ? current : undefined
    }
    update(timeline)
    if (!resetDeadline) return
    clearTimeout(deadline)
    if (timeline.connected) deadline = setTimeout(stop, !view && current?.state === 'paused' ? 20_000 : 6_000)
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done || signal.aborted) break
      pending += decoder.decode(value, { stream: true })
      let end: number
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end)
        pending = pending.slice(end + 1)
        if (!line.startsWith('data: ')) continue
        const message = JSON.parse(line.slice(6))
        if (message.type === 'revoked') {
          timeline = browserReplay(target, [])
          publish()
          return
        }
        if (message.type === 'history' && !receivedHistory && Array.isArray(message.events)) {
          timeline = browserReplay(target, message.events)
          const current = timeline.events[timeline.events.length - 1]
          receivedHistory = true
          allowed = message.canControl === true
          if (typeof message.viewerId === 'string' && message.viewerId) {
            view = { viewerId: message.viewerId, lifetime: signal }
            subscriptions.set(owner, view)
          }
          timeline.connected = true
          timeline.canControl = allowed && current?.state === 'paused'
          publish()
          continue
        }
        if (!receivedHistory) throw new Error('Missing browser history')
        const last = timeline.events[timeline.events.length - 1]
        if (message.type === 'heartbeat') {
          if (!view && last?.state === 'paused') publish()
          continue
        }
        const event: BrowserActivity = message.event
        if (message.type !== 'event' || !validEvent(target, event) || (last && event.sequence !== last.sequence + 1)) {
          throw new Error('Discontinuous browser stream')
        }
        const fresh = event.action === 'frame' && !!event.image
        if (view) allowed = message.canControl === true
        const controllable = event.state === 'paused' || fresh ||
          (event.revision === last?.revision && timeline.canControl && !['changed', 'gap'].includes(event.action))
        timeline = browserReplay(target, [...timeline.events, event])
        timeline.connected = event.state !== 'closed'
        timeline.canControl = allowed && timeline.connected && controllable
        if (view && timeline.canControl && event.state === 'paused' && fresh &&
            Number.isSafeInteger(event.documentId) && message.canInput === true) timeline.canInput = true
        publish(fresh || event.action === 'takeover' || event.action === 'resume')
      }
      if (pending.length > 9_437_184) throw new Error('Browser frame exceeds limit')
    }
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener('abort', stop)
    if (view) {
      view.current = undefined
      view.frame = undefined
    }
    if (!signal.aborted && receivedHistory) update(browserReplay(target, timeline.events))
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
