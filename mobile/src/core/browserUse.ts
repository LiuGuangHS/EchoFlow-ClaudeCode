import { ApiError, type ApiClient } from './client'
import { sessionPath } from './operations'
import type { ServerEvent } from './types'
import type { BrowserManualInput } from '../../../src/server/services/browserPage'

export type BrowserTab = Extract<ServerEvent, { type: 'browser_activity' }>['activities'][number]
export type BrowserFrame = BrowserTab & { image?: string }
type Action = 'takeover' | 'resume' | 'cancel'
type Client = Pick<ApiClient, 'events' | 'get' | 'post'>
export type BrowserView = {
  phase: 'loading' | 'live' | 'replay' | 'closed' | 'interrupted' | 'revoked' | 'unavailable' | 'stale'
  frames: BrowserFrame[]
  canControl: boolean
  canCancel?: boolean
  canInput?: boolean
  inputIssue?: string
  pending?: Action | 'input'
}

const actions: ReadonlySet<string> = new Set<BrowserTab['action']>([
  'open', 'navigate', 'observe', 'click', 'type', 'screenshot', 'changed', 'gap', 'frame',
  'takeover', 'resume', 'cancel', 'close', 'manual',
])
const maxBytes = 8 * 1024 * 1024
const invalid = () => new ApiError('浏览器返回的数据与当前标签页不匹配', 409)
const identifier = (id: unknown) => typeof id === 'string' && !!id.trim() && id.length <= 512
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const unit = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1

export function browserKey(tab: BrowserTab) {
  return JSON.stringify([tab.hostId, tab.sessionId, tab.runId, tab.turnId, tab.messageId, tab.tabId, tab.driver])
}

function metadata(value: unknown, expectedSession: string): BrowserTab | undefined {
  if (!value || typeof value !== 'object') return
  const { hostId, sessionId, turnId, messageId, runId, tabId, action, driver, sequence,
    revision, timestamp, state, documentId, cursor, origin } = value as BrowserTab
  if (hostId !== 'local' || sessionId !== expectedSession || ![turnId, messageId, runId, tabId].every(identifier) ||
      !actions.has(action) || !['active', 'paused', 'closed'].includes(state) ||
      !['builtin', 'system'].includes(driver) || !positive(sequence) || !positive(revision) ||
      !Number.isSafeInteger(timestamp) || timestamp < 0) return
  const result: BrowserTab = {
    hostId, sessionId, turnId, messageId, runId, tabId, action, driver, sequence, revision, timestamp, state,
  }
  if (documentId !== undefined && Number.isSafeInteger(documentId) && documentId >= 0) result.documentId = documentId
  if (cursor && unit(cursor.x) && unit(cursor.y)) result.cursor = { x: cursor.x, y: cursor.y }
  if (typeof origin === 'string' && /^https?:\/\//.test(origin)) {
    try { result.origin = new URL(origin).origin } catch { /* The label is optional. */ }
  }
  return result
}

export function browserTabs(rows: unknown[], sessionId: string): BrowserTab[] {
  const tabs = new Map<string, BrowserTab>()
  for (const row of rows.slice(-16)) {
    const tab = metadata(row, sessionId)
    if (tab) tabs.set(browserKey(tab), tab)
  }
  return [...tabs.values()].reverse()
}

function browserPath(tab: BrowserTab) {
  const params = new URLSearchParams({ runId: tab.runId, tabId: tab.tabId })
  return sessionPath(tab.sessionId) + '/workspace/browser?' + params
}

export function appendFrames(target: BrowserTab, previous: BrowserFrame[], rows: unknown): BrowserFrame[] {
  if (!Array.isArray(rows) || rows.length > 256) throw invalid()
  const frames = [...previous]
  for (const row of rows) {
    const next: BrowserFrame | undefined = metadata(row, target.sessionId)
    if (!next || browserKey(next) !== browserKey(target)) throw invalid()
    const last = frames.at(-1)
    if (last && next.sequence <= last.sequence) continue
    if (last && (next.revision < last.revision || last.state === 'closed')) throw invalid()
    if (row.image !== undefined) {
      if (typeof row.image !== 'string' || !row.image || row.image.length > maxBytes / 2 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(row.image)) throw invalid()
      next.image = row.image
    }
    frames.push(next)
  }
  let retained = 0
  for (let i = frames.length - 1; i >= 0; --i) {
    const item = frames[i]!
    if (item.image && (retained += item.image.length) > maxBytes) {
      const { image: _image, ...details } = item
      frames[i] = details
    }
  }
  return frames.slice(-256)
}

/** A document change invalidates both the previous image and its cursor. */
export function browserPicture(frames: BrowserFrame[], index: number) {
  let image: string | undefined
  let cursor: BrowserFrame['cursor']
  const selected = frames[index]
  if (!selected) return {}
  for (let i = index; i >= 0; i--) {
    const row = frames[i]!
    if (row.action === 'changed' || row.action === 'gap' || (selected.documentId !== undefined &&
        row.documentId !== undefined && row.documentId !== selected.documentId)) break
    image ??= row.image
    if (selected.timestamp - row.timestamp < 1800) cursor ??= row.cursor
    if ((image && cursor) || row.action === 'navigate' || row.action === 'open') break
  }
  return { image, cursor }
}

// The server emits one UTF-8 data line per event. Decode a complete line even when a
// native network chunk splits a character. The server heartbeat interval is 10 s.
async function readEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal, receive: (value: unknown) => boolean) {
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  let deadline = setTimeout(cancel, 30_000)
  const decoder = new TextDecoder()
  let chunks: Uint8Array[] = []
  let size = 0
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done || signal.aborted) return
      let offset = 0
      while (offset < value.length) {
        const end = value.indexOf(10, offset)
        const part = value.subarray(offset, end === -1 ? value.length : end)
        size += part.length
        if (size > maxBytes + 1024 * 1024) throw invalid()
        if (part.length) chunks.push(part)
        if (end === -1) break
        offset = end + 1
        if (!size) continue
        const bytes = new Uint8Array(size)
        let position = 0
        for (const chunk of chunks) {
          bytes.set(chunk, position)
          position += chunk.length
        }
        size = 0
        chunks = []
        const line = decoder.decode(bytes).trimEnd()
        if (!line || line.startsWith(':')) continue
        if (!line.startsWith('data:')) throw invalid()
        clearTimeout(deadline)
        deadline = setTimeout(cancel, 30_000)
        if (!receive(JSON.parse(line.slice(5)))) return
      }
    }
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

export const initialBrowserView = (): BrowserView => ({ phase: 'loading', frames: [], canControl: false })

/** One subscription and at most one control request, owned by this screen and connection. */
export class BrowserViewer {
  private readonly controller = new AbortController()
  private view = initialBrowserView()
  private started = false
  private viewerId?: string
  private frameReceivedAt = 0
  private awaitingRevision?: number
  private controlTimeout?: ReturnType<typeof setTimeout>

  constructor(
    private readonly client: Client,
    private readonly target: BrowserTab,
    private readonly publish: (view: BrowserView) => void,
  ) {}

  private show(view: BrowserView) {
    if (this.controller.signal.aborted) return
    this.view = view
    this.publish(view)
  }

  private finish(phase: BrowserView['phase']) {
    this.show({ phase, canControl: false, frames: phase === 'closed' ? this.view.frames : [] })
    this.dispose()
  }

  private failed(error: unknown) {
    const status = error instanceof ApiError ? error.status : undefined
    if (status === 401 || status === 403) this.finish('revoked')
    else if (status === 409) this.finish('stale')
    else if (status === 404 || status === 405 || status === 200) this.finish('unavailable')
    else this.finish('interrupted')
  }

  private receive(value: unknown) {
    if (this.controller.signal.aborted || !value || typeof value !== 'object') return false
    const data = value as Record<string, unknown>
    if (data.type === 'heartbeat') return true
    if (data.type === 'revoked') {
      this.finish('revoked')
      return false
    }
    const history = data.type === 'history'
    if (history ? this.view.phase !== 'loading' : data.type !== 'event' || this.view.phase !== 'live') throw invalid()
    const frames = appendFrames(this.target, this.view.frames, history ? data.events : [data.event])
    const current = frames.at(-1)
    if (!current || current.revision < this.target.revision) throw invalid()
    if (!history && current === this.view.frames.at(-1)) return true
    if (history && data.viewerId !== undefined) {
      if (typeof data.viewerId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.viewerId)) throw invalid()
      this.viewerId = data.viewerId
    }
    // Legacy streams announce control only in history. New streams scope input to one live viewer.
    const canControl = data.canControl === undefined && !this.viewerId ? this.view.canControl : data.canControl === true
    const canInput = !!this.viewerId && !history && canControl && data.canInput === true &&
      current.state === 'paused' && current.action === 'frame' && !!current.image && current.documentId !== undefined
    if (canInput) this.frameReceivedAt = Date.now()
    const confirmed = this.awaitingRevision !== undefined && current.revision > this.awaitingRevision
    if (confirmed) {
      clearTimeout(this.controlTimeout)
      this.awaitingRevision = undefined
    }
    this.show({
      phase: 'live', frames, canControl, canInput,
      inputIssue: canControl && current.state === 'paused' ? this.view.inputIssue : undefined,
      canCancel: data.canCancel === undefined ? this.view.canCancel : data.canCancel === true,
      pending: confirmed ? undefined : this.view.pending,
    })
    if (current.state === 'closed') this.finish('closed')
    return !this.controller.signal.aborted
  }

  async open(replay = false) {
    const { signal } = this.controller
    if (this.started || signal.aborted) return
    this.started = true
    const path = browserPath(this.target)
    try {
      if (replay || this.target.state === 'closed') {
        const data = await this.client.get<unknown>(path + '&replay=1', { signal })
        if (!signal.aborted) this.show({ phase: 'replay', frames: appendFrames(this.target, [], data), canControl: false })
        return
      }
      await this.client.events(path, signal, body => readEvents(body, signal, value => this.receive(value)))
      if (!signal.aborted) this.finish('interrupted')
    } catch (error) {
      if (!signal.aborted) this.failed(error)
    }
  }

  async control(action: Action, revision: number) {
    const { signal } = this.controller
    const current = this.view.frames.at(-1)
    if (signal.aborted || this.view.phase !== 'live' || this.view.pending || !this.view.canControl ||
        !current || current.revision !== revision || current.state !== (action === 'resume' ? 'paused' : 'active') ||
        (action === 'cancel' && !this.view.canCancel)) return
    this.show({ ...this.view, pending: action })
    try {
      const ack = await this.client.post<{ ok: boolean }>(browserPath(this.target), {
        action, revision, ...(this.viewerId && { viewerId: this.viewerId }),
      }, { signal })
      if (signal.aborted) return
      if (ack?.ok !== true) throw invalid()
      // A successful POST may race the SSE event. Keep controls locked until both arrive.
      if (action === 'cancel' || this.view.frames.at(-1)?.revision !== revision) this.show({ ...this.view, pending: undefined })
      else {
        this.awaitingRevision = revision
        this.controlTimeout = setTimeout(() => this.finish('interrupted'), 15_000)
      }
    } catch (error) {
      if (!signal.aborted) this.failed(error)
    }
  }

  async input(frame: BrowserFrame, input: BrowserManualInput): Promise<boolean> {
    const { signal } = this.controller
    if (signal.aborted || !this.viewerId || this.view.phase !== 'live' || this.view.pending ||
        !this.view.canInput || this.view.frames.at(-1) !== frame) return false
    if (Date.now() - this.frameReceivedAt > 6000) {
      this.show({ ...this.view, canInput: false, inputIssue: '画面已过期，请等待新画面。' })
      return false
    }
    // Consume before the POST. A new frame may arrive before the HTTP acknowledgment.
    this.show({ ...this.view, canInput: false, pending: 'input', inputIssue: undefined })
    try {
      const { revision, sequence, documentId } = frame
      const ack = await this.client.post<{ ok: boolean }>(browserPath(this.target), {
        action: 'input', viewerId: this.viewerId, revision, sequence, documentId, input,
      }, { signal })
      if (signal.aborted) return false
      if (ack?.ok !== true) throw invalid()
      this.show({ ...this.view, pending: undefined })
      return true
    } catch (error) {
      if (signal.aborted) return false
      if (error instanceof ApiError && [401, 403, 404, 405].includes(error.status)) this.failed(error)
      else this.show({ ...this.view, pending: undefined, inputIssue: '本次操作未确认，请核对最新画面。' })
      return false
    }
  }

  dispose() {
    clearTimeout(this.controlTimeout)
    this.controller.abort()
  }
}
