import { randomUUID } from 'node:crypto'
import {
  browserUrl, waitForBrowser,
  type BrowserAction, type BrowserDriver, type BrowserManualInput, type BrowserOwner, type BrowserPage, type BrowserResult,
} from './browserPage.js'

export type BrowserKind = 'builtin' | 'system'
export type BrowserStatus = {
  driver: BrowserKind
  revision: number
  enabled: boolean
  available: Record<BrowserKind, boolean>
  headless: boolean
}
export type BrowserRequest =
  | { action: 'open'; driver?: BrowserKind; url: string }
  | ({ tabId: string } & Exclude<BrowserAction, { action: 'manual' }>)
  | { action: 'cancel'; tabId: string }
  | { action: 'close'; tabId: string }

export type BrowserControl = {
  runId: string
  tabId: string
  revision: number
  action: 'takeover' | 'resume'
}

export type BrowserActor = { grant: AbortSignal; local: boolean; viewerId?: string }
export type BrowserView = BrowserActor & { viewerId: string; lifetime: AbortSignal }
type LiveFrame = { documentId: number; sequence: number; width: number; height: number; timestamp: number }

export type BrowserActivity = BrowserOwner & {
  tabId: string
  driver: BrowserKind
  sequence: number
  revision: number
  timestamp: number
  state: 'active' | 'paused' | 'closed'
  action: BrowserRequest['action'] | BrowserControl['action'] | 'changed' | 'gap' | 'frame' | 'manual'
  origin?: string
  documentId?: number
  image?: string
  cursor?: { x: number; y: number }
}

export type BrowserSummary = Omit<BrowserActivity, 'image'>

export type BrowserPermission = {
  signal: AbortSignal
  /** Synchronous check against the live execution binding and grant. */
  allowed: (driver: BrowserKind, action: BrowserRequest['action'] | BrowserControl['action']) => boolean
}

export type BrowserOptions = {
  drivers: Partial<Record<BrowserKind, BrowserDriver>>
  defaultDriver?: BrowserKind
  blockedPorts?: ReadonlySet<number>
  captureKeyframes?: boolean
  onActivity?: (activity: BrowserActivity) => void
  maxTabs?: number
  idleMs?: number
  operationMs?: number
  frameIntervalMs?: number
}

type Tab = {
  page: BrowserPage
  driver: BrowserKind
  revision: number
  sequence: number
  paused: boolean
  idle?: ReturnType<typeof setTimeout>
  current?: { controller: AbortController; live: boolean; navigating: boolean }
  release: () => void
  viewers: number
  views: Map<string, BrowserView>
  operator?: BrowserActor
  frame?: LiveFrame
  refresh?: () => void
  poll?: ReturnType<typeof setInterval>
  keyframe?: ReturnType<typeof setTimeout>
}

/** One instance per admitted turn. Only the owning host can grant or revoke it. */
export class BrowserUseService {
  readonly owner: BrowserOwner
  private readonly tabs = new Map<string, Tab>()
  private readonly lifetime = new AbortController()
  private readonly pending = new Set<AbortController>()
  private readonly history: BrowserActivity[] = []
  private readonly listeners = new Set<(activity: BrowserActivity) => void>()

  constructor(
    owner: Omit<BrowserOwner, 'runId'>,
    private readonly permission: BrowserPermission,
    private readonly options: BrowserOptions,
  ) {
    this.owner = Object.freeze({ ...owner, runId: randomUUID() })
    permission.signal.throwIfAborted()
    permission.signal.addEventListener('abort', this.dispose, { once: true })
  }

  get signal() { return this.lifetime.signal }

  private check(driver: BrowserKind, action: BrowserRequest['action'] | BrowserControl['action']) {
    this.signal.throwIfAborted()
    if (!this.permission.allowed(driver, action)) throw new Error('Browser permission denied')
  }

  private tab(tabId: string) {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.page.closed.aborted) throw new Error('Browser tab unavailable')
    return tab
  }

  private target(url: string) {
    const target = new URL(browserUrl(url))
    const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
    if (this.options.blockedPorts?.has(port)) throw new Error('Browser permission denied')
    return target.href
  }

  private emit(tab: Tab, action: BrowserActivity['action'], result?: BrowserResult, cursor?: BrowserActivity['cursor']) {
    const event: BrowserActivity = {
      ...this.owner, tabId: tab.page.tabId, driver: tab.driver, timestamp: Date.now(),
      revision: tab.revision, sequence: ++tab.sequence, action,
      state: action === 'close' ? 'closed' : tab.paused ? 'paused' : 'active',
      ...(result && { origin: new URL(result.url).origin, documentId: result.documentId }),
      ...(result?.image && { image: result.image }),
      ...(cursor && { cursor }),
    }
    tab.frame = action === 'frame' && result?.image && result.width && result.height
      ? { documentId: result.documentId, sequence: event.sequence, width: result.width, height: result.height, timestamp: event.timestamp }
      : undefined
    // Keep action metadata and a bounded set of keyframes, never page text or typed values.
    this.history.push(event)
    if (this.history.length > 256) this.history.shift()
    if (event.image) {
      let bytes = 0
      for (let i = this.history.length - 1; i >= 0; --i) {
        const entry = this.history[i]!
        bytes += entry.image?.length ?? 0
        if (entry.image && bytes > 8_388_608) {
          const { image: _image, ...metadata } = entry
          this.history[i] = metadata
        }
      }
    }
    for (const send of this.listeners) send(event)
    try { this.options.onActivity?.(event) } catch { /* A disconnected viewer cannot fail an accepted input. */ }
  }

  replay(tabId: string): readonly BrowserActivity[] {
    this.signal.throwIfAborted()
    const entries = this.history.filter(event => event.tabId === tabId)
    if (entries[0]) this.check(entries[0].driver, 'screenshot')
    return entries
  }

  private touch(tab: Tab) {
    clearTimeout(tab.idle)
    tab.idle = setTimeout(() => this.release(tab), this.options.idleMs ?? 300_000)
    tab.idle.unref?.()
  }

  private release(tab: Tab, closeTab = !tab.paused) {
    if (this.tabs.get(tab.page.tabId) !== tab) return
    this.tabs.delete(tab.page.tabId)
    tab.revision++
    clearTimeout(tab.idle)
    clearInterval(tab.poll)
    clearTimeout(tab.keyframe)
    tab.views.clear()
    tab.refresh = undefined
    tab.current?.controller.abort()
    tab.page.closed.removeEventListener('abort', tab.release)
    try { tab.page.dispose(closeTab) } catch { /* The native window may have exited first. */ }
    this.emit(tab, 'close')
  }

  readonly dispose = () => {
    if (this.signal.aborted) return
    this.permission.signal.removeEventListener('abort', this.dispose)
    this.lifetime.abort()
    for (const controller of this.pending) controller.abort()
    for (const tab of this.tabs.values()) this.release(tab)
    this.listeners.clear()
    this.history.length = 0
  }

  private async open(driver: BrowserKind, url: string, signal: AbortSignal) {
    this.check(driver, 'open')
    this.check(driver, 'navigate')
    const create = this.options.drivers[driver]
    if (!create) throw new Error('Requested browser driver unavailable')
    if (this.tabs.size + this.pending.size >= (this.options.maxTabs ?? 8)) throw new Error('Browser tab limit reached')
    const controller = new AbortController()
    const abort = () => controller.abort()
    const timer = setTimeout(abort, this.options.operationMs ?? 30_000)
    signal.addEventListener('abort', abort)
    this.pending.add(controller)
    let tab: Tab | undefined
    try {
      const opening = create(this.owner, controller.signal, () => {
        if (!tab || this.tabs.get(tab.page.tabId) !== tab) return
        tab.revision++
        if (!tab.current?.navigating) tab.current?.controller.abort()
        this.emit(tab, 'changed')
      })
      void opening.then(page => {
        if (controller.signal.aborted) page.dispose(true)
      }, () => {})
      const page = await waitForBrowser(opening, controller.signal)
      if (page.closed.aborted || !page.tabId || this.tabs.has(page.tabId)) {
        page.dispose()
        throw new Error('Invalid browser tab registration')
      }
      tab = {
        driver, page, revision: 1, sequence: 0, paused: false, viewers: 0, views: new Map(),
        release: () => { if (tab) this.release(tab) },
      }
      this.pending.delete(controller)
      this.tabs.set(page.tabId, tab)
      page.closed.addEventListener('abort', tab.release, { once: true })
      this.touch(tab)
      const result = await this.run(tab, { action: 'navigate', url }, signal, 'open')
      return { tabId: page.tabId, ...result }
    } catch (error) {
      if (tab && !tab.paused) this.release(tab, true)
      throw error
    } finally {
      this.pending.delete(controller)
      signal.removeEventListener('abort', abort)
      clearTimeout(timer)
    }
  }

  async execute(input: BrowserRequest, signal: AbortSignal = this.signal) {
    signal.throwIfAborted()
    if (input.action === 'open') {
      return this.open(input.driver ?? this.options.defaultDriver ?? 'builtin', this.target(input.url), signal)
    }
    const tab = this.tab(input.tabId)
    this.check(tab.driver, input.action)
    if (tab.paused) throw new Error('Browser under manual control')
    if (input.action === 'close') {
      this.release(tab, true)
      return { tabId: input.tabId }
    }
    if (input.action === 'cancel') {
      tab.current?.controller.abort()
      this.emit(tab, 'cancel')
      return { tabId: input.tabId }
    }
    const result = await this.run(tab, input, signal)
    return { tabId: input.tabId, ...result }
  }

  private async run(tab: Tab, action: BrowserAction, signal: AbortSignal, event: BrowserActivity['action'] = action.action) {
    signal.throwIfAborted()
    const permission = action.action === 'manual' ? 'takeover' : action.action
    this.check(tab.driver, permission)
    const live = event === 'frame'
    if (tab.current) {
      if (!tab.current.live || live) throw new Error('Browser tab busy')
      tab.current.controller.abort()
    }
    const manual = action.action === 'manual' ? action.input : undefined
    if (action.action === 'navigate') this.target(action.url)
    if (manual?.kind === 'navigate') this.target(manual.url)
    const controller = new AbortController()
    const abort = () => controller.abort()
    const timeout = setTimeout(abort, this.options.operationMs ?? 30_000)
    signal.addEventListener('abort', abort)
    tab.current = { controller, live, navigating: action.action === 'navigate' || manual?.kind === 'navigate' }
    if (!live) this.touch(tab)
    try {
      const result = await waitForBrowser(tab.page.run(action, controller.signal), controller.signal)
      this.check(tab.driver, permission)
      controller.signal.throwIfAborted()
      this.target(result.url)
      if (event === 'resume') {
        this.check(tab.driver, 'resume')
        tab.paused = false
        tab.operator = undefined
        tab.revision++
      }
      let cursor: BrowserActivity['cursor']
      if (action.action === 'click' && result.width && result.height) {
        cursor = { x: action.x / result.width, y: action.y / result.height }
      } else if (manual?.kind === 'click' || manual?.kind === 'scroll') {
        cursor = { x: manual.x, y: manual.y }
      }
      this.emit(tab, event, result, cursor)
      if (this.options.captureKeyframes && ['open', 'navigate', 'click', 'resume'].includes(event)) {
        // One delayed still after a visible change. Continuous capture requires an attached viewer.
        clearTimeout(tab.keyframe)
        tab.keyframe = setTimeout(() => {
          if (tab.viewers || tab.paused || tab.current || this.tabs.get(tab.page.tabId) !== tab) return
          void this.run(tab, { action: 'screenshot' }, this.signal, 'frame').catch(() => {})
        }, 160)
        tab.keyframe.unref?.()
      }
      return result
    } finally {
      if (tab.current?.controller === controller) tab.current = undefined
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
    }
  }

  /** A paired device may relinquish only its own hold. The local desktop can recover an abandoned tab. */
  canControl(tabId: string, actor: BrowserActor) {
    const tab = this.tabs.get(tabId)
    if (!tab || actor.grant.aborted) return false
    const view = actor.viewerId ? tab.views.get(actor.viewerId) : undefined
    if (actor.viewerId && (!view || view.lifetime.aborted || view.grant !== actor.grant)) return false
    if (actor.local) return true
    // Older clients have no viewer id. Keep their pause/resume pair scoped to
    // a connected device, without granting them the new manual input channel.
    if (!view && ![...tab.views.values()].some(item => item.grant === actor.grant && !item.lifetime.aborted)) return false
    return !tab.paused || (tab.operator?.grant === actor.grant &&
      (!tab.operator.viewerId || tab.operator.viewerId === actor.viewerId || !tab.views.has(tab.operator.viewerId)))
  }

  canInput(tabId: string, view: BrowserView) {
    const tab = this.tabs.get(tabId)
    return !!tab?.paused && !!tab.frame && tab.views.get(view.viewerId) === view &&
      tab.operator?.grant === view.grant && tab.operator.viewerId === view.viewerId &&
      !view.lifetime.aborted && !view.grant.aborted
  }

  async input(
    target: { tabId: string; runId: string; revision: number; sequence: number; documentId: number; input: BrowserManualInput },
    actor: BrowserActor, signal: AbortSignal,
  ) {
    signal.throwIfAborted()
    const tab = this.tab(target.tabId)
    const view = actor.viewerId && tab.views.get(actor.viewerId)
    const frame = tab.frame
    if (!view || view.grant !== actor.grant || !this.canInput(target.tabId, view) || !frame ||
        target.runId !== this.owner.runId || target.revision !== tab.revision ||
        frame.sequence !== target.sequence || frame.documentId !== target.documentId ||
        Date.now() - frame.timestamp > 6000 || (tab.current && !tab.current.live)) {
      throw new Error('Stale browser input')
    }
    const { input } = target
    this.check(tab.driver, 'screenshot')
    this.check(tab.driver, input.kind === 'navigate' ? 'navigate' : input.kind === 'text' || input.kind === 'key' ? 'type' : 'click')
    const { width, height, documentId } = frame
    // Consume before dispatch. A disconnected or uncertain click is never retried.
    tab.frame = undefined
    try {
      await this.run(tab, { action: 'manual', input, documentId, width, height },
        AbortSignal.any([signal, view.lifetime, view.grant]))
    } finally {
      tab.refresh?.()
    }
  }

  /** Human controls are deliberately absent from the MCP tool list. */
  async control(input: BrowserControl, signal: AbortSignal = this.signal, actor?: BrowserActor) {
    signal.throwIfAborted()
    const tab = this.tab(input.tabId)
    if (input.runId !== this.owner.runId || input.revision !== tab.revision) throw new Error('Stale browser control')
    if (actor && !this.canControl(input.tabId, actor)) throw new Error('Stale browser viewer')
    this.check(tab.driver, input.action)
    this.touch(tab)
    if (input.action === 'takeover' && !tab.paused) {
      tab.operator = actor
      tab.paused = true
      tab.revision++
      tab.current?.controller.abort()
      this.emit(tab, 'takeover')
    } else if (input.action === 'resume' && tab.paused) {
      const view = actor?.viewerId && tab.views.get(actor.viewerId)
      await this.run(tab, { action: 'observe' }, view ? AbortSignal.any([signal, view.lifetime]) : signal, 'resume')
    } else {
      throw new Error('Browser control unavailable')
    }
  }

  /** One poll per visible tab, independent of viewer count. Polling never resets the idle timer. */
  watch(tabId: string, send: (event: BrowserActivity) => void, view?: BrowserView) {
    const tab = this.tab(tabId)
    this.check(tab.driver, 'screenshot')
    const forward = (event: BrowserActivity) => {
      if (event.tabId !== tabId) return
      if (event.state === 'closed') stop()
      try { send(event) } catch { stop() }
    }
    const stop = () => {
      if (!this.listeners.delete(forward)) return
      if (view) tab.views.delete(view.viewerId)
      if (--tab.viewers > 0) return
      clearInterval(tab.poll)
      tab.poll = undefined
      tab.refresh = undefined
      tab.frame = undefined
      if (tab.current?.live) tab.current.controller.abort()
      if (!tab.page.closed.aborted) tab.page.setViewing?.(false)
    }
    if (view) tab.views.set(view.viewerId, view)
    this.listeners.add(forward)
    tab.viewers++
    if (!tab.poll) {
      const poll = () => {
        if (!this.permission.allowed(tab.driver, 'screenshot')) return this.release(tab)
        if (tab.current) return
        const revision = tab.revision
        void this.run(tab, { action: 'screenshot' }, this.signal, 'frame').catch(() => {
          if (tab.viewers && !tab.current && tab.revision === revision && this.tabs.get(tabId) === tab) {
            tab.revision++
            this.emit(tab, 'gap')
          }
        })
      }
      tab.page.setViewing?.(true)
      tab.refresh = poll
      tab.poll = setInterval(poll, this.options.frameIntervalMs ?? 1000)
      tab.poll.unref?.()
      poll()
    }
    return stop
  }
}
