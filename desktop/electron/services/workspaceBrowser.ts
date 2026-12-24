import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { BrowserCommand, BrowserDriver, BrowserOwner } from '../../../src/server/services/browserPage'
import { browserUrl, navigationTarget, runBrowserCdp, waitForBrowser } from '../../../src/server/services/browserPage'
import { matchWorkspaceShortcut } from '../../src/lib/workspace/shortcuts'
import type {
  PreviewBrowserControlsMessage,
  WorkspaceBrowserCaptureKind,
  WorkspaceBrowserEvent,
  WorkspaceBrowserFindOptions,
  WorkspaceBrowserHistoryEntry,
  WorkspaceBrowserMenuAction,
  WorkspaceBrowserMenuOptions,
} from '../../src/lib/desktopHost/types'
import { parsePreviewAgentMessage, type PreviewAgentMessage } from '../ipc/previewMessage'
import { parseHostMessage, type HostMessage } from '../../src/preview-agent/protocol'
import {
  WORKSPACE_BROWSER_INITIAL_SRC, sameWorkspaceBrowserOwner, type WorkspaceBrowserGuestIdentity, type WorkspaceBrowserRegistration,
} from '../../src/lib/workspace/browserGuestContract'
import { isHttpUrl } from './navigationGuards'
import { normalizePreviewUrl, resolvePreviewScriptPath } from './preview'
import { normalizeZoomFactor } from './zoom'
import { WorkspaceBrowserMenuController, type WorkspaceBrowserMenuFactory } from './workspaceBrowserMenu'

export type { WorkspaceBrowserCaptureKind, WorkspaceBrowserEvent, WorkspaceBrowserFindOptions }
export { WORKSPACE_BROWSER_PARTITION } from '../../src/lib/workspace/browserGuestContract'

/** Mirrors the preview capture guard rails; a page controls these dimensions. */
const FULL_CAPTURE_MAX_EDGE = 16_384
const FULL_CAPTURE_MAX_PIXELS = 32_000_000

/**
 * A guest that is not on screen has no compositor frame, and `capturePage`
 * then waits ~30s before failing. Without a bound, a capture racing a tab
 * switch would keep the page's zoom chrome hidden for that long.
 */
const CAPTURE_TIMEOUT_MS = 5_000

/** Visit log bound. The native back/forward stack is unaffected by this cap. */
const MAX_HISTORY_ENTRIES = 200

type WorkspaceBrowserDebuggerLike = {
  isAttached(): boolean
  attach(protocolVersion?: string): void
  detach(): void
  on?(event: 'detach', handler: () => void): unknown
  removeListener?(event: 'detach', handler: () => void): unknown
  sendCommand(method: string, commandParams?: Record<string, unknown>): Promise<unknown>
}

export type WorkspaceBrowserDownloadItemLike = {
  getFilename(): string
  getSavePath(): string
  getReceivedBytes(): number
  getTotalBytes(): number
  getState(): string
  on(event: 'updated' | 'done', handler: () => void): unknown
  removeListener(event: 'updated' | 'done', handler: () => void): unknown
}

type DownloadHandler = (event: unknown, item: WorkspaceBrowserDownloadItemLike, webContents: unknown) => void

export type WorkspaceBrowserSessionLike = {
  on(event: 'will-download', handler: DownloadHandler): unknown
  removeListener(event: 'will-download', handler: DownloadHandler): unknown
  cookies?: { flushStore(): Promise<void> }
}

type WorkspaceBrowserNavigationHistoryLike = {
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  clear?(): void
}

type GuestEvents = {
  'did-start-loading': []
  'did-stop-loading': []
  'did-finish-load': []
  'did-start-navigation': [
    details: { url?: string, isMainFrame?: boolean, isSameDocument?: boolean },
    url: string, isInPlace: boolean, isMainFrame: boolean,
  ]
  'did-redirect-navigation': GuestEvents['did-start-navigation']
  'zoom-changed': [event: unknown, direction: string]
  'before-input-event': [event: { preventDefault(): void }, input: {
    type: string, key: string, code?: string, meta: boolean, control: boolean, shift: boolean, alt: boolean
  }]
  'did-navigate': [event: unknown, url: string]
  'did-navigate-in-page': [event: unknown, url: string, isMainFrame?: boolean]
  'page-title-updated': [event: unknown, title: string]
  'did-fail-load': [event: unknown, errorCode: number, errorDescription: string, validatedURL: string, isMainFrame: boolean]
  'render-process-gone': [event: unknown, details: { reason: string }]
  'found-in-page': [event: unknown, result: { requestId?: number, activeMatchOrdinal: number, matches: number }]
  'will-navigate': [event: { preventDefault(): void }, url: string]
  destroyed: []
}

type GuestSubscription = <K extends keyof GuestEvents>(event: K, handler: (...args: GuestEvents[K]) => void) => unknown

export type WorkspaceBrowserWebContentsLike = {
  loadURL(url: string): Promise<unknown>
  getURL(): string
  getTitle(): string
  isLoading(): boolean
  reload(): void
  reloadIgnoringCache(): void
  stop(): void
  findInPage(text: string, options?: WorkspaceBrowserFindOptions): number
  stopFindInPage(action: 'clearSelection'): void
  executeJavaScript(script: string): Promise<unknown>
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void
  on: GuestSubscription
  removeListener: GuestSubscription
  navigationHistory?: WorkspaceBrowserNavigationHistoryLike
  canGoBack?(): boolean
  canGoForward?(): boolean
  goBack?(): void
  goForward?(): void
  setZoomFactor?(factor: number): void
  getZoomFactor?(): number
  capturePage?(): Promise<{ toDataURL(): string }>
  printToPDF?(options: Record<string, unknown>): Promise<Uint8Array>
  debugger?: WorkspaceBrowserDebuggerLike
  session?: WorkspaceBrowserSessionLike
  close?(): void
  isDestroyed?(): boolean
  isFocused?(): boolean
}

export type WorkspaceBrowserParentWindowLike = {
  webContents?: {
    isDestroyed?(): boolean
  }
  isDestroyed?(): boolean
}

export type WorkspaceBrowserCreateOptions = {
  storageId: string
  url?: string
  /** The `<webview>` guest the renderer created for this page. */
  webContentsId: number
}

export type ElectronWorkspaceBrowserServiceOptions = {
  /**
   * Turns a renderer-reported id into the guest it names. It must throw for
   * anything that is not a workspace browser webview of the main window.
   */
  resolveGuest: (webContentsId: number) => WorkspaceBrowserWebContentsLike
  previewScriptPath: string
  emit: (event: WorkspaceBrowserEvent) => void
  /** Writes an exported PDF and resolves with the path it landed on. */
  writePdf?: (input: { data: Uint8Array, filename: string }) => Promise<string | null>
  platform?: NodeJS.Platform
  menuFactory?: WorkspaceBrowserMenuFactory
  /**
   * Runs a task after the current native dispatch. Electron applies its own
   * navigation zoom after `did-navigate` listeners return, so a correction made
   * inside the listener would be overwritten.
   */
  defer?: (task: () => void) => void
  /** Bounds native capture and debugger calls, including an unresponsive guest. */
  captureTimeoutMs?: number
}

type WorkspaceBrowserPage = {
  tabId: string
  storageId: string
  parent: WorkspaceBrowserParentWindowLike
  webContents: WorkspaceBrowserWebContentsLike
  session?: WorkspaceBrowserSessionLike
  removeListeners: Array<() => void>
  document: AbortController
  automation?: { revoke: () => void; changed: () => void; busy: boolean }
  /** Whether the renderer currently shows this page. Only it can take input. */
  presented: boolean
  /** The guest starts on a blank document whose entry must not be "Back". */
  initialEntryCleared: boolean
  zoomFactor: number
  controls: PreviewBrowserControlsMessage | null
  controlsSignature: string | null
  pickerArmed: boolean
  persistentPicker: Extract<HostMessage, { type: 'enter-picker' }> | null
  pickerGeneration: number
  supportsPickerGeneration: boolean
  closed: boolean
  history: WorkspaceBrowserHistoryEntry[]
  fullCapture: Promise<string> | null
  captureCount: number
  findRequestId?: number
  navigationId: number
  navigationUrl: string
  navigationOutcome: 'idle' | 'pending' | 'succeeded' | 'failed'
  navigationCommitted: boolean
  navigationCancelled?: boolean
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHostCaptureMessage(
  payload: unknown,
): payload is { v: 1, type: 'capture', kind: WorkspaceBrowserCaptureKind } {
  return isPlainRecord(payload) &&
    payload.v === 1 &&
    payload.type === 'capture' &&
    (payload.kind === 'full' || payload.kind === 'viewport')
}

function isHostPickerMessage(payload: unknown): payload is { v: 1, type: 'enter-picker' | 'exit-picker' } {
  return isPlainRecord(payload) &&
    payload.v === 1 &&
    (payload.type === 'enter-picker' || payload.type === 'exit-picker')
}

export function workspaceBrowserPdfFilename(url: string, title: string): string {
  const raw = title.trim() || (() => {
    try {
      return new URL(url).hostname
    } catch {
      return 'page'
    }
  })()
  const safe = raw.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  return `${safe || 'page'}.pdf`
}

/**
 * Multi-page browser host.
 *
 * Each page is a `<webview>` guest the renderer keeps in a layer that is never
 * unmounted, so the page is composited with the DOM: menus, dialogs and other
 * pages draw over it like over any element. This service adopts the guest and
 * owns everything that happens *inside* it — navigation, history, find, zoom,
 * capture, downloads and the annotation agent.
 *
 * A page's lifetime is still decided by `close(tabId)` and nothing else.
 * Hiding a tab, moving the panel or unmounting the React surface only change
 * whether a page is drawn; the guest keeps its form state, scroll position and
 * navigation history the entire time.
 */
export class ElectronWorkspaceBrowserService {
  private readonly resolveGuest: (webContentsId: number) => WorkspaceBrowserWebContentsLike
  private readonly previewScriptPath: string
  private readonly emit: (event: WorkspaceBrowserEvent) => void
  private readonly writePdf?: (input: { data: Uint8Array, filename: string }) => Promise<string | null>
  private readonly platform: NodeJS.Platform
  private readonly defer: (task: () => void) => void
  private readonly captureTimeoutMs: number
  private readonly pages = new Map<string, WorkspaceBrowserPage>()
  // The renderer retains the last navigation id until the tab itself closes.
  private readonly lostTabs = new Map<string, Pick<WorkspaceBrowserPage, 'parent' | 'storageId' | 'navigationId'>>()
  private readonly hookedSessions = new Map<WorkspaceBrowserSessionLike, DownloadHandler>()
  /**
   * Page zoom as Chromium keeps it: per host, shared by every page of the
   * partition. Electron overwrites a guest's zoom with its embedder's whenever
   * app zoom changes or the guest navigates, so this is the value to restore.
   */
  private readonly zoomByHost = new Map<string, number>()
  private downloadSequence = 0
  private readonly menu?: WorkspaceBrowserMenuController

  constructor(options: ElectronWorkspaceBrowserServiceOptions) {
    this.resolveGuest = options.resolveGuest
    this.previewScriptPath = options.previewScriptPath
    this.emit = options.emit
    this.writePdf = options.writePdf
    this.platform = options.platform ?? process.platform
    this.defer = options.defer ?? (task => { setImmediate(task) })
    this.captureTimeoutMs = options.captureTimeoutMs ?? CAPTURE_TIMEOUT_MS
    if (options.menuFactory) this.menu = new WorkspaceBrowserMenuController(options.menuFactory)
  }

  async create(
    parent: WorkspaceBrowserParentWindowLike,
    tabId: string,
    options: WorkspaceBrowserCreateOptions,
  ): Promise<void> {
    this.registerPage(parent, tabId, options)
  }

  /** A tool allocation can never adopt an existing user tab, even if it is still blank. */
  createAutomationGuest(parent: WorkspaceBrowserParentWindowLike, guest: WorkspaceBrowserGuestIdentity) {
    const { tabId, storageId, webContentsId } = guest
    if (this.pages.has(tabId) || this.lostTabs.has(tabId) ||
        this.resolveGuest(webContentsId).getURL() !== WORKSPACE_BROWSER_INITIAL_SRC) {
      throw new Error('Expected a fresh workspace browser tab')
    }
    this.registerPage(parent, tabId, { storageId, webContentsId })
    const page = this.requirePage(tabId)
    return () => {
      if (this.pages.get(tabId) === page) this.close(tabId)
    }
  }

  private registerPage(parent: WorkspaceBrowserParentWindowLike, tabId: string, options: WorkspaceBrowserCreateOptions) {
    // Validate before anything is registered: a throw after `openPage` would
    // leave a page this service can neither address nor release.
    const url = options.url ? normalizePreviewUrl(options.url) : null
    const webContents = this.resolveGuest(options.webContentsId)

    const existing = this.pages.get(tabId)
    if (existing) {
      // A live page is NEVER re-navigated from `create`. The renderer asks
      // again whenever it has to re-establish a page, and `loadURL` on a live
      // guest is a hard navigation: it would wipe the form the user filled in,
      // reset the scroll position and push a duplicate back entry.
      if (existing.webContents !== webContents || existing.parent !== parent || existing.storageId !== options.storageId) {
        throw new Error(`workspace browser tab already has a live page: ${tabId}`)
      }
      this.emitState(existing)
      return
    }
    const owner = this.findPageByWebContents(webContents)
    if (owner) throw new Error(`workspace browser guest already belongs to ${owner.tabId}`)
    const lost = this.lostTabs.get(tabId)
    if (lost && (lost.parent !== parent || lost.storageId !== options.storageId)) {
      throw new Error(`workspace browser tab belongs to a different owner: ${tabId}`)
    }

    const page = this.openPage(parent, tabId, options.storageId, webContents, lost ? lost.navigationId + 1 : 0)
    this.lostTabs.delete(tabId)
    // Resolving means "registered": the renderer may now send visibility,
    // Stop and navigation. The first load is an ordinary navigation, so its
    // failure reaches the tab as a `failed` event like any other — answering
    // `create` with it would make an adopted page look unregistered.
    this.emitState(page)
    if (url) {
      void webContents.loadURL(url).catch(() => {
        // Reported through `did-fail-load`, or superseded by a newer navigation.
      })
    }
  }

  async navigate(tabId: string, url: string): Promise<void> {
    const page = this.requirePage(tabId)
    page.pickerArmed = false
    page.persistentPicker = null
    page.pickerGeneration += 1
    await page.webContents.loadURL(normalizePreviewUrl(url))
  }

  /** The trusted host asks the owning renderer for a new, already registered blank tab. */
  automationDriver(
    parent: WorkspaceBrowserParentWindowLike,
    open: (owner: BrowserOwner, signal: AbortSignal) => Promise<WorkspaceBrowserRegistration>,
    close: (registration: WorkspaceBrowserRegistration) => void,
  ): BrowserDriver {
    return async (owner, signal, changed) => {
      signal.throwIfAborted()
      const registration = await open(owner, signal)
      const { tabId, storageId, webContentsId } = registration
      if (!sameWorkspaceBrowserOwner(registration.owner, owner)) throw new Error('Browser owner mismatch')
      const page = this.requirePage(tabId)
      const { webContents } = page
      const checkOwner = () => {
        if (page.closed || page.parent !== parent || page.storageId !== storageId ||
            parent.isDestroyed?.() || parent.webContents?.isDestroyed?.() || page.document.signal.aborted ||
            this.pages.get(tabId) !== page || this.resolveGuest(webContentsId) !== webContents) {
          throw new Error('Browser page lost its owner')
        }
      }
      checkOwner()
      if (page.automation || webContents.getURL() !== WORKSPACE_BROWSER_INITIAL_SRC || page.navigationId !== 0) {
        throw new Error('Expected a fresh workspace browser tab')
      }
      const lifetime = new AbortController()
      const revoke = () => {
        if (page.automation === binding) page.automation = undefined
        lifetime.abort()
      }
      const binding = { changed, revoke, busy: false }
      page.automation = binding
      const dispose = (closeTab = false) => {
        if (lifetime.signal.aborted) return
        revoke()
        if (closeTab && this.pages.get(tabId) === page) close(registration)
      }
      if (signal.aborted) {
        dispose(true)
        signal.throwIfAborted()
      }
      return {
        tabId, closed: lifetime.signal, dispose,
        run: async (action, request) => {
          lifetime.signal.throwIfAborted()
          request.throwIfAborted()
          checkOwner()
          if (binding.busy || page.fullCapture) throw new Error('Browser page is busy')
          const operation = new AbortController()
          const active = operation.signal
          const cancel = () => operation.abort()
          lifetime.signal.addEventListener('abort', cancel, { signal: active })
          request.addEventListener('abort', cancel, { signal: active })
          binding.busy = true
          try {
            const url = navigationTarget(action, page.navigationId)
            if (url) {
              const before = page.navigationId
              const stop = () => {
                if (!page.closed && page.navigationId <= before + 1) webContents.stop()
              }
              active.addEventListener('abort', stop)
              try {
                await waitForBrowser(this.navigate(tabId, url), active)
              } finally {
                active.removeEventListener('abort', stop)
              }
              checkOwner()
              if (page.navigationId > before + 1 || page.navigationOutcome === 'failed') {
                throw new Error('Browser navigation superseded or failed')
              }
              return { url: browserUrl(webContents.getURL()), documentId: page.navigationId }
            }
            if (page.navigationOutcome === 'pending' || page.navigationOutcome === 'failed') {
              throw new Error('Browser document unavailable')
            }
            const current = { url: webContents.getURL(), documentId: page.navigationId }
            page.document.signal.addEventListener('abort', cancel, { signal: active })
            const result = await withBrowserDebugger(webContents, active, false, this.captureTimeoutMs,
              (command, lease) => runBrowserCdp(command, action, current, lease))
            active.throwIfAborted()
            checkOwner()
            return result
          } finally {
            operation.abort()
            binding.busy = false
          }
        },
      }
    }
  }

  async showMenu(
    parent: WorkspaceBrowserParentWindowLike,
    tabId: string,
    options: WorkspaceBrowserMenuOptions,
  ): Promise<WorkspaceBrowserMenuAction | null> {
    const page = this.requirePage(tabId)
    if (parent !== page.parent || parent.isDestroyed?.() || parent.webContents?.isDestroyed?.()) {
      throw new Error('Workspace browser menu requires its live owner window')
    }
    if (!this.menu) throw new Error('Workspace browser native menu unavailable')
    const nativeZoom = page.webContents.getZoomFactor?.()
    if (nativeZoom !== undefined && Number.isFinite(nativeZoom) && nativeZoom > 0 && nativeZoom !== page.zoomFactor) {
      page.zoomFactor = nativeZoom
      // Menu actions return to the renderer. Its next zoom step must start
      // from the same current native value that the menu displays.
      this.emitState(page)
    }
    return this.menu.show(tabId, { ...options, zoomFactor: page.zoomFactor })
  }

  goBack(tabId: string): void {
    const webContents = this.requirePage(tabId).webContents
    if (webContents.navigationHistory) {
      webContents.navigationHistory.goBack()
      return
    }
    webContents.goBack?.()
  }

  goForward(tabId: string): void {
    const webContents = this.requirePage(tabId).webContents
    if (webContents.navigationHistory) {
      webContents.navigationHistory.goForward()
      return
    }
    webContents.goForward?.()
  }

  reload(tabId: string, options?: { ignoreCache?: boolean }): void {
    const webContents = this.requirePage(tabId).webContents
    if (options?.ignoreCache) webContents.reloadIgnoringCache()
    else webContents.reload()
  }

  stop(tabId: string): void {
    this.requirePage(tabId).webContents.stop()
  }

  /**
   * Records whether the renderer shows this page. Drawing is the renderer's
   * job; this decides which page may act as browser chrome (shortcuts, zoom
   * capsule) and closes a native menu that belonged to a page going away.
   */
  setVisible(tabId: string, visible: boolean): void {
    // Controller close may precede the component's passive unmount cleanup.
    // Only hide is an idempotent teardown; showing a missing page is still an error.
    if (!visible && !this.pages.has(tabId)) return
    const page = this.requirePage(tabId)
    page.presented = visible
    if (!visible) {
      this.menu?.cancel(page.tabId)
      return
    }
    // Chromium may have changed this page's zoom while it was off screen (a
    // same-host page zoomed); the controls it shows must read the real value.
    this.emitState(page)
  }

  setZoom(tabId: string, factor: unknown): void {
    const page = this.requirePage(tabId)
    page.zoomFactor = normalizeZoomFactor(factor)
    this.zoomByHost.set(zoomHostKey(page.webContents.getURL()), page.zoomFactor)
    page.webContents.setZoomFactor?.(page.zoomFactor)
    // Chromium may apply zoom to another live page on the same origin.
    // Read every native value so controls never report an invented factor.
    for (const current of this.pages.values()) this.emitState(current)
  }

  /**
   * Electron copies the embedder's zoom into every guest when app zoom
   * changes. App zoom never scaled the old native page, so put each page back
   * at the zoom it had. Must run right after the embedder zoom changes.
   */
  restorePageZoom(): void {
    for (const page of this.pages.values()) {
      if (page.closed || page.webContents.isDestroyed?.()) continue
      page.webContents.setZoomFactor?.(page.zoomFactor)
    }
  }

  find(tabId: string, text: string, options?: WorkspaceBrowserFindOptions): void {
    const trimmed = text.trim()
    if (!trimmed) return this.stopFind(tabId)
    const page = this.requirePage(tabId)
    page.findRequestId = page.webContents.findInPage(trimmed, options)
  }

  stopFind(tabId: string): void {
    const page = this.requirePage(tabId)
    page.findRequestId = undefined
    page.webContents.stopFindInPage('clearSelection')
  }

  async capture(tabId: string, kind: WorkspaceBrowserCaptureKind): Promise<void> {
    const page = this.requirePage(tabId)
    const { signal } = page.document
    if (signal.aborted) return
    try {
      const dataUrl = await this.captureDataUrl(page, kind)
      if (!signal.aborted) this.emitFor(page, { type: 'screenshot', tabId, dataUrl, kind })
    } catch (error) {
      if (!signal.aborted) throw error
    }
  }

  async message(tabId: string, payload: unknown): Promise<void> {
    const page = this.requirePage(tabId)
    const controls = parseHostMessage(JSON.stringify(payload))
    if (controls?.type === 'browser-controls') {
      page.controls = { v: 1, ...controls }
      await this.syncBrowserControls(page)
      return
    }
    const { signal } = page.document
    if (signal.aborted) return
    if (isHostCaptureMessage(payload)) {
      await this.capture(tabId, payload.kind)
      return
    }
    if (isHostPickerMessage(payload)) {
      if (!controls || (controls.type !== 'enter-picker' && controls.type !== 'exit-picker')) return
      page.pickerGeneration += 1
      page.pickerArmed = controls.type === 'enter-picker'
      page.persistentPicker = controls.type === 'enter-picker' && controls.persistent ? controls : null
      this.emitState(page)
    }
    const raw = JSON.stringify(isHostPickerMessage(payload) ? { ...payload, generation: page.pickerGeneration } : payload)
    const generation = page.pickerGeneration
    try {
      await waitForDocument(page.webContents.executeJavaScript(
        `globalThis.__PREVIEW_BRIDGE__?.handleHostRaw(${JSON.stringify(raw)})`,
      ), signal)
    } catch (error) {
      if (signal.aborted) return
      if (isHostPickerMessage(payload) && generation === page.pickerGeneration) {
        page.pickerArmed = false
        page.persistentPicker = null
        page.pickerGeneration += 1
        this.emitState(page)
      }
      throw error
    }
  }

  async printToPdf(tabId: string): Promise<void> {
    const page = this.requirePage(tabId)
    const { signal } = page.document
    if (signal.aborted) return
    const webContents = page.webContents
    if (!webContents.printToPDF || !this.writePdf) throw new Error('pdf export unavailable')
    const filename = workspaceBrowserPdfFilename(webContents.getURL(), webContents.getTitle())
    let data: Uint8Array
    try {
      data = await waitForDocument(webContents.printToPDF({ printBackground: true }), signal)
    } catch (error) {
      if (signal.aborted) return
      throw error
    }
    if (signal.aborted) return
    // Once handed to the Save dialog this is a download owned by the host.
    const savePath = await this.writePdf({ data, filename })
    if (!savePath) return
    this.emit({
      type: 'download',
      tabId: page.tabId,
      download: {
        id: this.nextDownloadId(),
        filename: basename(savePath),
        savePath,
        receivedBytes: data.byteLength,
        totalBytes: data.byteLength,
        state: 'completed',
      },
    })
  }

  /**
   * The only call that ends a page's life. The renderer removes the guest's
   * element as well; closing here too means a page can never outlive its tab
   * even if that removal never happens.
   */
  close(tabId: string): void {
    this.lostTabs.delete(tabId)
    const page = this.pages.get(tabId)
    if (page) this.releasePage(page)
  }

  closeAll(): void {
    this.menu?.cancel()
    for (const tabId of [...this.pages.keys()]) this.close(tabId)
    this.lostTabs.clear()
  }

  private releasePage(page: WorkspaceBrowserPage): void {
    this.pages.delete(page.tabId)
    page.closed = true
    page.automation?.revoke()
    this.endDocument(page)
    for (const remove of page.removeListeners) remove()
    page.removeListeners.length = 0
    const { webContents, session } = page
    if (session && ![...this.pages.values()].some(current => current.session === session)) {
      const handler = this.hookedSessions.get(session)
      if (handler) {
        session.removeListener('will-download', handler)
        this.hookedSessions.delete(session)
        void session.cookies?.flushStore().catch(error => {
          console.error('Failed to flush workspace browser cookies', error)
        })
      }
    }
    if (!webContents.isDestroyed?.()) {
      webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      webContents.close?.()
    }
  }

  private endDocument(page: WorkspaceBrowserPage): void {
    page.document.abort()
    page.fullCapture = null
    page.captureCount = 0
    page.findRequestId = undefined
    page.controlsSignature = null
    page.pickerArmed = false
    page.persistentPicker = null
    page.pickerGeneration += 1
    this.menu?.cancel(page.tabId)
  }

  /**
   * Routes an in-page agent message. Returns whether this service owns the
   * sender, so the caller can fall through to the legacy singleton preview.
   */
  handleMessageFromView(sender: unknown, raw: unknown): boolean {
    const page = this.findPageByWebContents(sender)
    if (!page) return false
    if (!page.document.signal.aborted && typeof raw === 'string') void this.deliverAgentMessage(page, raw)
    return true
  }

  private openPage(
    parent: WorkspaceBrowserParentWindowLike,
    tabId: string,
    storageId: string,
    webContents: WorkspaceBrowserWebContentsLike,
    navigationId: number,
  ): WorkspaceBrowserPage {
    const page: WorkspaceBrowserPage = {
      parent,
      tabId,
      storageId,
      webContents,
      session: webContents.session,
      removeListeners: [],
      document: new AbortController(),
      presented: false,
      initialEntryCleared: false,
      zoomFactor: 1,
      controls: null,
      controlsSignature: null,
      pickerArmed: false,
      persistentPicker: null,
      pickerGeneration: 0,
      supportsPickerGeneration: false,
      closed: false,
      history: [],
      fullCapture: null,
      captureCount: 0,
      navigationId,
      navigationUrl: '',
      navigationOutcome: 'idle',
      navigationCommitted: false,
    }
    this.pages.set(tabId, page)
    try {
      this.installPageListeners(page)
      this.hookSession(page.session)
      // The guest attached at its embedder's zoom; restore the page's own zoom.
      this.restoreNavigationZoom(page)
    } catch (error) {
      this.releasePage(page)
      throw error
    }
    return page
  }

  private installPageListeners(page: WorkspaceBrowserPage): void {
    const webContents = page.webContents
    const on: GuestSubscription = (event, handler) => {
      const listener: typeof handler = (...args) => {
        if (page.closed) return
        // A crashed guest can still reload in place. Only its lifecycle and
        // navigation guard are live between the crash and the next document.
        if (page.document.signal.aborted && event !== 'destroyed' &&
            event !== 'will-navigate' && event !== 'did-start-navigation') return
        handler(...args)
      }
      webContents.on(event, listener)
      page.removeListeners.push(() => webContents.removeListener(event, listener))
    }

    // Popups become tabs in this window instead of native child windows, which
    // would escape the workspace and the preload/permission boundary with it.
    webContents.setWindowOpenHandler(({ url }) => {
      if (isHttpUrl(url)) this.emitFor(page, { type: 'new-window', tabId: page.tabId, url })
      return { action: 'deny' }
    })
    on('will-navigate', (event, url) => {
      if (!isHttpUrl(url)) event.preventDefault()
    })
    on('destroyed', () => {
      // A guest dies with its element. Unless the tab closed it, the renderer
      // lost the page (its layer went away) and the tab must offer a retry
      // instead of addressing a page that no longer exists.
      const { parent, storageId, navigationId } = page
      this.lostTabs.set(page.tabId, { parent, storageId, navigationId })
      this.releasePage(page)
      this.emit({ type: 'destroyed', tabId: page.tabId, reason: 'closed' })
    })

    on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !page.presented) return
      const action = matchWorkspaceShortcut({
        key: input.key, code: input.code, metaKey: input.meta,
        ctrlKey: input.control, shiftKey: input.shift, altKey: input.alt,
      }, { platform: this.platform === 'darwin' ? 'mac' : 'other', context: 'browser' })
      if (!action) return
      // Prevent both the page event and the menu accelerator. The renderer's
      // owner-aware controller executes the same action as a DOM shortcut.
      event.preventDefault()
      this.emitFor(page, { type: 'shortcut', tabId: page.tabId, action })
    })
    const startNavigation = (url: string, sameDocument: boolean) => {
      const capturing = page.captureCount > 0
      this.endDocument(page)
      page.document = new AbortController()
      // A cancelled navigation leaves the old document on screen.
      if (capturing) void this.hideCaptureChrome(page, false).catch(() => {})
      if (sameDocument) {
        // Hash/history navigation keeps this document (and its event handlers)
        // alive. Exit the page picker too; clearing only host state strands it.
        void this.message(page.tabId, { v: 1, type: 'exit-picker' }).catch(error => {
          if (!page.closed) console.error('Failed to exit annotation after in-page navigation', error)
        })
      }
      page.navigationId += 1
      page.navigationUrl = url
      page.navigationOutcome = 'pending'
      page.navigationCommitted = false
      page.navigationCancelled = false
      page.automation?.changed()
    }
    on('did-start-navigation', (details, url, isInPlace, isMainFrame) => {
      if (!(details.isMainFrame ?? isMainFrame)) return
      startNavigation(details.url ?? url, details.isSameDocument ?? isInPlace)
      this.emitState(page)
    })
    on('did-redirect-navigation', (details, url, _isInPlace, isMainFrame) => {
      if (details.isMainFrame ?? isMainFrame) page.navigationUrl = details.url ?? url
    })
    on('zoom-changed', () => {
      for (const current of this.pages.values()) this.emitState(current)
    })

    on('did-start-loading', () => this.emitState(page))
    on('did-stop-loading', () => {
      if (page.navigationCancelled && page.navigationOutcome === 'pending' &&
          !page.navigationCommitted && !webContents.isLoading()) {
        page.navigationUrl = webContents.getURL()
        page.navigationOutcome = 'idle'
      }
      this.emitState(page)
    })
    on('page-title-updated', () => this.emitState(page))
    on('did-navigate', (_event, url) => {
      // The old document was still visible while navigation was provisional.
      if (page.navigationOutcome !== 'pending') {
        page.navigationId += 1
        page.automation?.changed()
      }
      this.endDocument(page)
      page.document = new AbortController()
      const { signal } = page.document
      page.navigationUrl = url
      page.navigationCommitted = true
      if (!page.initialEntryCleared && url !== WORKSPACE_BROWSER_INITIAL_SRC) {
        // The blank document the guest attached with is a real history entry;
        // a native page had none, so the first page must not be able to go
        // "Back" to it.
        page.initialEntryCleared = true
        webContents.navigationHistory?.clear?.()
      }
      this.recordVisit(page, url)
      this.emitState(page)
      // Electron re-applies the embedder's zoom once these listeners return.
      this.defer(() => {
        if (!signal.aborted) this.restoreNavigationZoom(page)
      })
    })
    on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame === false) return
      if (page.navigationOutcome !== 'pending' || page.navigationUrl !== url) startNavigation(url, true)
      page.navigationUrl = url
      page.navigationOutcome = 'succeeded'
      this.recordVisit(page, url)
      this.emitState(page)
    })
    on('did-finish-load', () => {
      if (page.navigationOutcome === 'pending' && page.navigationCommitted) {
        page.navigationOutcome = 'succeeded'
      }
      void this.injectPreviewAgent(page).catch(error => {
        if (!page.closed) console.error('Failed to initialize workspace browser controls', error)
      })
      this.emitState(page)
    })
    on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      // Subframe failures are normal on the open web and must not put the whole
      // tab into an error state.
      if (!isMainFrame || page.navigationOutcome === 'succeeded') return
      if (page.navigationUrl && validatedURL !== page.navigationUrl) return
      if (errorCode === -3) {
        page.navigationCancelled = true
        return
      }
      page.navigationOutcome = 'failed'
      this.emitFor(page, {
        type: 'failed',
        tabId: page.tabId,
        url: validatedURL,
        errorCode,
        errorDescription,
        navigationId: page.navigationId,
      })
    })
    on('render-process-gone', () => {
      page.automation?.revoke()
      this.endDocument(page)
      this.emit({ type: 'destroyed', tabId: page.tabId, reason: 'crashed' })
    })
    on('found-in-page', (_event, result) => {
      if (result.requestId !== undefined && result.requestId !== page.findRequestId) return
      this.emitFor(page, {
        type: 'found',
        tabId: page.tabId,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
      })
    })
  }

  private hookSession(session: WorkspaceBrowserSessionLike | undefined): void {
    if (!session || this.hookedSessions.has(session)) return
    // Downloads belong to the shared session, so the main process owns their
    // lifetime. Keep the source id for attribution after its page is closed.
    const handler: DownloadHandler = (_event, item, webContents) => {
      const page = this.findPageByWebContents(webContents)
      if (!page || page.session !== session || page.document.signal.aborted) return
      const tabId = page.tabId
      const id = this.nextDownloadId()
      const report = () => {
        this.emit({
          type: 'download',
          tabId,
          download: {
            id,
            filename: item.getFilename(),
            savePath: item.getSavePath() || null,
            receivedBytes: item.getReceivedBytes(),
            totalBytes: item.getTotalBytes(),
            state: normalizeDownloadState(item.getState()),
          },
        })
      }
      const done = () => {
        item.removeListener('updated', report)
        item.removeListener('done', done)
        report()
      }
      item.on('updated', report)
      item.on('done', done)
      report()
    }
    session.on('will-download', handler)
    this.hookedSessions.set(session, handler)
  }

  private async deliverAgentMessage(page: WorkspaceBrowserPage, raw: string): Promise<void> {
    const { signal } = page.document
    const pickerGeneration = page.pickerGeneration
    const persistentPicker = page.persistentPicker
    const message = parsePreviewAgentMessage(raw)
    if (!message) return
    if (message.type === 'ready' && message.supportsPickerGeneration === true) page.supportsPickerGeneration = true
    if (message.type === 'selection' || message.type === 'picker-exited') {
      if (message.generation !== undefined
        ? message.generation !== page.pickerGeneration
        : page.supportsPickerGeneration || page.persistentPicker !== null) return
    }
    if (message.type === 'browser-zoom') {
      // Only the attached page can act as browser chrome. Background pages
      // cannot modify another tab, and no zoom event enters the chat pipeline.
      if (page.presented && page.controls) {
        const current = page.webContents.getZoomFactor?.() ?? page.zoomFactor
        this.setZoom(page.tabId, message.action === 'reset' ? 1 : Math.round((current + (message.action === 'in' ? 0.1 : -0.1)) * 10) / 10)
      }
      return
    }
    if (message.type === 'selection') {
      // Consume before the asynchronous native capture so a page cannot replay
      // selection events while the first capture is in flight.
      if (!page.pickerArmed) return
      page.pickerArmed = false
    } else if (message.type === 'picker-exited') {
      page.pickerArmed = false
      page.persistentPicker = null
      page.pickerGeneration += 1
      this.emitState(page)
    }
    const payload = message.type === 'selection'
      ? await this.withNativeSelectionScreenshot(page, message)
      : message
    if (signal.aborted) return
    this.emitFor(page, { type: 'agent', tabId: page.tabId, message: message.type === 'selection' && persistentPicker
      ? { ...payload, persistent: true } : payload })
    // A selection still consumes exactly one authorization. Continue only once
    // its native screenshot has finished, and never revive an exited/replaced
    // mode from a late capture callback. Legacy enter-picker remains one-shot.
    if (message.type === 'selection' && persistentPicker && !page.closed &&
        pickerGeneration === page.pickerGeneration && page.persistentPicker) {
      const nextLabel = message.payload.delivery === 'queue' ? (persistentPicker.label ?? 1) + 1 : persistentPicker.label ?? 1
      await this.message(page.tabId, { v: 1, ...persistentPicker,
        mode: message.payload.delivery === 'queue' ? 'batch' : persistentPicker.mode,
        label: Math.min(99, nextLabel),
      }).catch(error => {
        if (!page.closed) console.error('Failed to continue browser annotation', error)
      })
    }
  }

  private async withNativeSelectionScreenshot(
    page: WorkspaceBrowserPage,
    message: Extract<PreviewAgentMessage, { type: 'selection' }>,
  ): Promise<PreviewAgentMessage> {
    const { signal } = page.document
    const screenshot = isPlainRecord(message.payload.screenshot) ? message.payload.screenshot : {}
    const captureId = typeof screenshot.captureId === 'number' ? screenshot.captureId : undefined
    try {
      return {
        ...message,
        payload: {
          ...message.payload,
          screenshot: {
            ...screenshot,
            kind: screenshot.kind ?? 'region',
            dataUrl: await this.captureDataUrl(page, 'viewport'),
          },
        },
      }
    } catch {
      return message
    } finally {
      if (!signal.aborted) await this.clearSelectionOverlay(page, captureId)
    }
  }

  private async clearSelectionOverlay(page: WorkspaceBrowserPage, captureId?: number): Promise<void> {
    const webContents = page.webContents
    if (page.closed || webContents.isDestroyed?.()) return
    try {
      const script = `globalThis.__PREVIEW_AGENT_CLEAR_SELECTION_OVERLAY__?.(${captureId === undefined ? '' : JSON.stringify(captureId)})`
      await waitForDocument(webContents.executeJavaScript(script), page.document.signal, this.captureTimeoutMs)
    } catch {
      // The page may navigate while the native capture is in flight.
    }
  }

  private async injectPreviewAgent(page: WorkspaceBrowserPage): Promise<void> {
    const webContents = page.webContents
    if (page.closed || webContents.isDestroyed?.()) return
    page.pickerArmed = false
    page.persistentPicker = null
    page.pickerGeneration += 1
    const { signal } = page.document
    const script = readFileSync(resolvePreviewScriptPath(this.previewScriptPath), 'utf8')
    await webContents.executeJavaScript(script)
    if (signal.aborted) return
    page.controlsSignature = null
    await this.syncBrowserControls(page)
  }

  private async syncBrowserControls(page: WorkspaceBrowserPage): Promise<void> {
    const { signal } = page.document
    if (!page.controls || signal.aborted || page.webContents.isDestroyed?.()) return
    const raw = JSON.stringify({ ...page.controls, zoomFactor: page.zoomFactor })
    if (page.controlsSignature === raw) return
    page.controlsSignature = raw
    try {
      const script = `globalThis.__PREVIEW_BRIDGE__?.handleHostRaw(${JSON.stringify(raw)})`
      await waitForDocument(page.webContents.executeJavaScript(script), signal)
    } catch (error) {
      if (signal.aborted) return
      if (page.controlsSignature === raw) page.controlsSignature = null
      throw error
    }
  }

  private async hideCaptureChrome(page: WorkspaceBrowserPage, hidden: boolean): Promise<void> {
    const { signal } = page.document
    if (signal.aborted || page.webContents.isDestroyed?.()) return
    const script = `globalThis.__PREVIEW_AGENT_SET_CHROME_HIDDEN__?.(${hidden})`
    await waitForDocument(page.webContents.executeJavaScript(script), signal, this.captureTimeoutMs)
  }

  private async captureDataUrl(
    page: WorkspaceBrowserPage,
    kind: WorkspaceBrowserCaptureKind,
  ): Promise<string> {
    const webContents = page.webContents
    const { signal } = page.document
    page.captureCount += 1
    try {
      await this.hideCaptureChrome(page, true)
      signal.throwIfAborted()
      if (kind === 'full') return await this.captureFullPageDataUrl(page)
      if (!webContents.capturePage) throw new Error('native browser capture unavailable')
      const image = await waitForDocument(webContents.capturePage(), signal, this.captureTimeoutMs)
      return image.toDataURL()
    } finally {
      if (!signal.aborted) {
        page.captureCount -= 1
        if (page.captureCount === 0) {
          try { await this.hideCaptureChrome(page, false) } catch { /* The page may have navigated. */ }
        }
      }
    }
  }

  private async captureFullPageDataUrl(page: WorkspaceBrowserPage): Promise<string> {
    if (page.fullCapture) return await page.fullCapture
    const promise = this.captureFullPageDataUrlOnce(page)
    page.fullCapture = promise
    try {
      return await promise
    } finally {
      if (page.fullCapture === promise) page.fullCapture = null
    }
  }

  private async captureFullPageDataUrlOnce(page: WorkspaceBrowserPage): Promise<string> {
    if (page.automation?.busy) throw new Error('Browser page is busy')
    return withBrowserDebugger(page.webContents, page.document.signal, true, this.captureTimeoutMs, async (command, lease) => {
      const metrics = await command('Page.getLayoutMetrics')
      if (!isPlainRecord(metrics)) throw new Error('invalid full capture layout metrics')
      const contentSize = isPlainRecord(metrics.cssContentSize)
        ? metrics.cssContentSize
        : metrics.contentSize
      if (!isPlainRecord(contentSize)) throw new Error('invalid full capture layout metrics')

      const width = Math.ceil(Number(contentSize.width))
      const height = Math.ceil(Number(contentSize.height))
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error('invalid full capture dimensions')
      }
      if (
        width > FULL_CAPTURE_MAX_EDGE ||
        height > FULL_CAPTURE_MAX_EDGE ||
        width * height > FULL_CAPTURE_MAX_PIXELS
      ) {
        throw new Error(`full capture exceeds safety limit: ${width}x${height}`)
      }

      const screenshot = await command('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale: 1 },
      })
      lease.throwIfAborted()
      if (!isPlainRecord(screenshot) || typeof screenshot.data !== 'string' || !screenshot.data) {
        throw new Error('invalid full capture screenshot data')
      }
      return `data:image/png;base64,${screenshot.data}`
    })
  }

  /**
   * Put a page back at the zoom Chromium would have given it as a native
   * page: whatever its host was last zoomed to, otherwise 100%. Electron
   * instead resets a guest to its embedder's zoom, i.e. the app zoom.
   */
  private restoreNavigationZoom(page: WorkspaceBrowserPage): void {
    const webContents = page.webContents
    if (page.closed || webContents.isDestroyed?.() || !webContents.setZoomFactor) return
    const wanted = this.zoomByHost.get(zoomHostKey(webContents.getURL())) ?? 1
    const actual = webContents.getZoomFactor?.()
    // Factors round-trip through zoom levels, so compare with a tolerance.
    if (actual !== undefined && Math.abs(actual - wanted) < 0.001) return
    webContents.setZoomFactor(wanted)
    this.emitState(page)
  }

  private recordVisit(page: WorkspaceBrowserPage, url: string): void {
    // A visit log, not a back/forward stack: Electron's navigation entries carry
    // no timestamps, and the native history stays the source of truth for
    // `goBack`/`goForward` and for the `canGo*` flags on every state event.
    if (!isHttpUrl(url)) return
    const last = page.history[page.history.length - 1]
    if (last?.url === url) return
    page.history.push({ url, title: page.webContents.getTitle(), visitedAt: Date.now() })
    if (page.history.length > MAX_HISTORY_ENTRIES) page.history.shift()
    this.emitFor(page, { type: 'history', tabId: page.tabId, entries: [...page.history] })
  }

  private emitState(page: WorkspaceBrowserPage): void {
    const webContents = page.webContents
    if (page.document.signal.aborted || webContents.isDestroyed?.()) return
    const actualZoom = webContents.getZoomFactor?.()
    if (actualZoom !== undefined && Number.isFinite(actualZoom) && actualZoom > 0) page.zoomFactor = actualZoom
    void this.syncBrowserControls(page).catch(error => {
      if (!page.closed) console.error('Failed to update workspace browser controls', error)
    })
    // Until its first real navigation the guest shows the blank document it
    // attached with. A tab without a page has no address and no title.
    const blank = webContents.getURL() === WORKSPACE_BROWSER_INITIAL_SRC
    this.emitFor(page, {
      type: 'state',
      tabId: page.tabId,
      url: blank ? '' : webContents.getURL(),
      title: blank ? '' : webContents.getTitle(),
      canGoBack: readCanGoBack(webContents),
      canGoForward: readCanGoForward(webContents),
      loading: webContents.isLoading(),
      navigationId: page.navigationId,
      navigationOutcome: page.navigationOutcome,
      zoomFactor: page.zoomFactor,
      annotationActive: page.persistentPicker !== null,
    })
  }

  /**
   * Exit for page-scoped events. A native callback that fires after `close` —
   * a queued `did-stop-loading` or a crash notice — is
   * dropped here instead of being applied to whatever took the tab's slot.
   */
  private emitFor(page: WorkspaceBrowserPage, event: WorkspaceBrowserEvent): void {
    if (page.document.signal.aborted) return
    this.emit(event)
  }

  private findPageByWebContents(webContents: unknown): WorkspaceBrowserPage | null {
    if (!webContents) return null
    for (const page of this.pages.values()) {
      if (page.webContents === webContents) return page
    }
    return null
  }

  private nextDownloadId(): string {
    this.downloadSequence += 1
    return `wbd-${this.downloadSequence}`
  }

  private requirePage(tabId: string): WorkspaceBrowserPage {
    const page = this.pages.get(tabId)
    if (!page) throw new Error(`workspace browser tab not open: ${tabId}`)
    return page
  }
}

/**
 * Chromium keys page zoom by host name alone — port and scheme do not count —
 * or by the whole URL when there is no host (`net::GetHostOrSpecFromURL`).
 */
function zoomHostKey(url: string): string {
  try {
    const { hostname } = new URL(url)
    return hostname ? hostname.replace(/\.$/, '') : url
  } catch {
    return url
  }
}

async function withBrowserDebugger<T>(
  webContents: WorkspaceBrowserWebContentsLike,
  signal: AbortSignal,
  allowBorrow: boolean,
  timeoutMs: number,
  run: (command: BrowserCommand, lease: AbortSignal) => Promise<T>,
): Promise<T> {
  const api = webContents.debugger
  if (!api) throw new Error('full browser capture unavailable')
  signal.throwIfAborted()
  const lease = new AbortController()
  let attachedHere = false
  const detached = () => {
    // A different client may attach before our pending command settles.
    attachedHere = false
    lease.abort(new Error('browser debugger detached'))
  }
  const release = () => {
    if (!lease.signal.aborted) lease.abort()
    api.removeListener?.('detach', detached)
    if (!attachedHere) return
    attachedHere = false
    try {
      if (api.isAttached()) api.detach()
    } catch { /* The guest closed during the command. */ }
  }
  try {
    if (!api.isAttached()) {
      api.attach('1.3')
      attachedHere = true
    } else if (!allowBorrow) {
      throw new Error('Browser debugger in use')
    }
    api.on?.('detach', detached)
    signal.addEventListener('abort', release)
    return await run((method, params) => {
      lease.signal.throwIfAborted()
      return waitForDocument(api.sendCommand(method, params), lease.signal, timeoutMs)
    }, lease.signal)
  } finally {
    signal.removeEventListener('abort', release)
    release()
  }
}

async function waitForDocument<T>(promise: Promise<T>, signal: AbortSignal, timeoutMs?: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort)
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => reject(new Error('browser capture timed out')), timeoutMs)
    }
  })
  try {
    return await Promise.race([promise, cancelled])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

function readCanGoBack(webContents: WorkspaceBrowserWebContentsLike): boolean {
  return webContents.navigationHistory?.canGoBack() ?? webContents.canGoBack?.() ?? false
}

function readCanGoForward(webContents: WorkspaceBrowserWebContentsLike): boolean {
  return webContents.navigationHistory?.canGoForward() ?? webContents.canGoForward?.() ?? false
}

function normalizeDownloadState(state: string): 'progressing' | 'completed' | 'cancelled' | 'interrupted' {
  if (state === 'completed' || state === 'cancelled' || state === 'interrupted') return state
  return 'progressing'
}
