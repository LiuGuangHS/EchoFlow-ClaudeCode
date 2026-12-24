import {
  WORKSPACE_BROWSER_INITIAL_SRC,
  WORKSPACE_BROWSER_PARTITION,
  sameWorkspaceBrowserOwner,
  type WorkspaceBrowserControl,
  type WorkspaceBrowserRegistration,
} from './browserGuestContract'

/**
 * Renderer side of the workspace browser: one `<webview>` per page.
 *
 * Why a `<webview>` and not a native view: a native view always paints above
 * the DOM, so every menu, dialog and page that should cover it had to hide it
 * or swap in a screenshot — which flickered, and was missed by every overlay
 * that did not opt in. A webview is composited with the page like any element.
 *
 * Why this module and not React: a webview that leaves the DOM destroys its
 * page, and one that is *moved* reloads it. React unmounts a tab's surface
 * whenever the tab, the task or the panel changes, so the element can never
 * live inside that surface. It lives in a layer that is mounted once, is never
 * re-parented, and is only positioned over whatever placeholder currently
 * shows the page. The page's lifetime is `dispose`, nothing else.
 */

const ATTACH_TIMEOUT_MS = 10_000

type WebviewElement = HTMLElement & { getWebContentsId(): number }

type GuestRecord = {
  tabId: string
  slot: HTMLDivElement
  wasMounted: boolean
  webview: WebviewElement
  webContentsId?: number
  cancelRegistration: (() => void) | null
  registration: Promise<void> | null
  registered: boolean
  automation?: WorkspaceBrowserRegistration
  owner?: WorkspaceBrowserRegistration['owner']
  automatic?: boolean
  watching?: boolean
}

type Placement = {
  token: object
  stage: HTMLElement
  visible: boolean
  observer: ResizeObserver | null
}

let layer: HTMLElement | null = null
let layerObserver: ResizeObserver | null = null
const layerWaiters = new Set<(element: HTMLElement) => void>()
const guests = new Map<string, GuestRecord>()
const placements = new Map<string, Placement>()
let gesture = false
let gestureListeners: AbortController | null = null
let automationListener: AbortController | null = null

/**
 * The layer is rendered once, inside the session panel's stacking context, so
 * a page paints above the workspace like the placeholder it covers and below
 * every dropdown, dialog and toast — and fades with the panel when another page
 * replaces it.
 */
export function setWorkspaceBrowserGuestLayer(element: HTMLElement | null): void {
  if (element === layer) return
  layerObserver?.disconnect()
  layerObserver = null
  gestureListeners?.abort()
  gestureListeners = null
  setGesture(false)
  layer = element
  // A React ref can briefly clear and return the same connected layer.
  for (const record of guests.values()) {
    if (record.wasMounted && (!record.slot.isConnected || (element && record.slot.parentElement !== element))) {
      dispose(record)
    }
  }
  if (!element) {
    queueMicrotask(() => {
      if (layer) return
      automationListener?.abort()
      automationListener = null
    })
    return
  }
  const browser = window.desktopHost?.browser
  if (!automationListener && browser?.onAutomation && browser.replyAutomation) {
    const listener = new AbortController()
    automationListener = listener
    void import('./browserAutomation').then(({ listenForWorkspaceBrowserAutomation }) =>
      listenForWorkspaceBrowserAutomation(browser, listener.signal),
    ).catch(() => {
      listener.abort()
      if (automationListener === listener) automationListener = null
    })
  }
  installGestureListeners()
  if (typeof ResizeObserver !== 'undefined') {
    layerObserver = new ResizeObserver(() => applyAllPlacements())
    layerObserver.observe(element)
  }
  for (const mount of layerWaiters) mount(element)
  layerWaiters.clear()
}

/**
 * Creates the page's webview if it has none and registers it with the host.
 * Repeated calls for a live page resolve without touching it.
 */
export function ensureWorkspaceBrowserGuest(
  tabId: string,
  register: (webContentsId: number) => Promise<void>,
): Promise<void> {
  let record = guests.get(tabId)
  // Before the first append, concurrent callers share the pending registration.
  if (record?.wasMounted && !record.slot.isConnected) {
    dispose(record)
    record = undefined
  }
  if (record?.registration) return record.registration
  const current = record ?? createGuest(tabId)
  const registration = attachGuest(current).then(webContentsId => {
    // The tab can close between dom-ready and this microtask, or during IPC.
    assertCurrentGuest(current)
    current.webContentsId = webContentsId
    let timeout: ReturnType<typeof setTimeout>
    return new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Browser page registration timed out')), ATTACH_TIMEOUT_MS)
      current.cancelRegistration = () => reject(new Error('Browser page was closed during registration'))
      register(webContentsId).then(resolve, reject)
    }).finally(() => clearTimeout(timeout))
  }).then(() => {
    assertCurrentGuest(current)
    current.cancelRegistration = null
    current.registered = true
  }).catch((error: unknown) => {
    if (guests.get(tabId) === current) dispose(current)
    throw error
  })
  current.registration = registration
  return registration
}

export function isWorkspaceBrowserGuestRegistered(tabId: string): boolean {
  const record = guests.get(tabId)
  return Boolean(record?.registered && record.slot.isConnected)
}

export function registeredBrowserGuestId(tabId: string): number | undefined {
  if (isWorkspaceBrowserGuestRegistered(tabId)) return guests.get(tabId)?.webContentsId
}

/** A close acknowledgement can follow the terminal control event for the same guest. */
export function ownsWorkspaceBrowserGuest({ tabId, owner, webContentsId }: WorkspaceBrowserRegistration) {
  const actual = guests.get(tabId)?.owner
  return !!actual && registeredBrowserGuestId(tabId) === webContentsId && sameWorkspaceBrowserOwner(actual, owner)
}

export function* liveAutomationGuests() {
  for (const { automation } of guests.values()) {
    if (automation && registeredBrowserGuestId(automation.tabId) === automation.webContentsId) yield automation
  }
}

/** Only the live guest can change hands. A restored tab gets a different guest. */
export function setWorkspaceBrowserGuestControl(
  registration: WorkspaceBrowserRegistration,
  action: WorkspaceBrowserControl | 'open',
): boolean {
  const { owner, tabId, storageId, webContentsId } = registration
  const record = guests.get(tabId)
  if (!record || registeredBrowserGuestId(tabId) !== webContentsId) return false
  if (action === 'open') {
    if (record.automation) return false
    record.automation = registration
    record.owner = owner
    // A background session may never have mounted a placeholder. Give CDP a
    // usable viewport until the first real measurement, keeping the page hidden.
    if (!parseFloat(record.slot.style.width) || !parseFloat(record.slot.style.height)) {
      record.slot.style.width = '1280px'
      record.slot.style.height = '720px'
    }
  } else {
    const current = record.automation
    if (!current || current.storageId !== storageId || !sameWorkspaceBrowserOwner(current.owner, owner)) return false
  }
  if (action === 'watch' || action === 'unwatch') {
    record.watching = action === 'watch'
  } else {
    record.automatic = action === 'open' || action === 'resume'
    if (action === 'close') {
      record.automation = undefined
      record.watching = false
    }
  }
  setShown(record, record.slot.dataset.shown === 'true')
  return true
}

/**
 * Draws the page over `stage` while `visible`, otherwise parks it. Returns a
 * release that parks the page only if no later placement replaced this one.
 * A placement may precede the page's creation; it applies once the page exists.
 */
export function placeWorkspaceBrowserGuest(
  tabId: string,
  stage: HTMLElement,
  visible: boolean,
): () => void {
  placements.get(tabId)?.observer?.disconnect()
  const token = {}
  const observer = typeof ResizeObserver === 'undefined'
    ? null
    : new ResizeObserver(() => applyPlacement(tabId))
  observer?.observe(stage)
  placements.set(tabId, { token, stage, visible, observer })
  applyPlacement(tabId)
  return () => {
    const placement = placements.get(tabId)
    if (placement?.token !== token) return
    placement.observer?.disconnect()
    placements.delete(tabId)
    applyPlacement(tabId)
  }
}

/** Ends the page: removing its element destroys the guest. */
export function disposeWorkspaceBrowserGuest(tabId: string): void {
  const record = guests.get(tabId)
  if (record) dispose(record)
  placements.get(tabId)?.observer?.disconnect()
  placements.delete(tabId)
}

/** The host reported the guest gone; forget it so a retry builds a new one. */
export function forgetLostWorkspaceBrowserGuest(tabId: string): void {
  const record = guests.get(tabId)
  if (record) dispose(record)
}

function createGuest(tabId: string): GuestRecord {
  const slot = document.createElement('div')
  slot.dataset.workspaceBrowserSlot = tabId
  Object.assign(slot.style, {
    position: 'absolute',
    left: '0px',
    top: '0px',
    width: '0px',
    height: '0px',
    overflow: 'hidden',
    visibility: 'hidden',
    pointerEvents: 'none',
  })
  const webview = document.createElement('webview') as WebviewElement
  // Attributes the host's attach policy requires; it denies anything else.
  webview.setAttribute('partition', WORKSPACE_BROWSER_PARTITION)
  // Without it Chromium blocks `window.open` and `target=_blank` before the
  // host's popup handler can turn them into tabs. The host still denies them.
  webview.setAttribute('allowpopups', '')
  webview.setAttribute('src', WORKSPACE_BROWSER_INITIAL_SRC)
  Object.assign(webview.style, { display: 'flex', width: '100%', height: '100%', border: '0' })
  slot.appendChild(webview)
  const record: GuestRecord = {
    tabId,
    slot,
    wasMounted: false,
    webview,
    cancelRegistration: null,
    registration: null,
    registered: false,
  }
  guests.set(tabId, record)
  return record
}

function assertCurrentGuest(record: GuestRecord): void {
  if (guests.get(record.tabId) !== record || !record.slot.isConnected) {
    throw new Error('Browser page was closed before registration')
  }
}

function attachGuest(record: GuestRecord): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Browser page failed to attach'))
    }, ATTACH_TIMEOUT_MS)
    function cleanup() {
      layerWaiters.delete(mount)
      clearTimeout(timer)
      record.webview.removeEventListener('dom-ready', onReady)
      record.cancelRegistration = null
    }
    // Only now is a guest id readable; `did-attach` fires too early for it.
    // `dom-ready` repeats on every navigation, so take the first one only.
    function onReady() {
      cleanup()
      try {
        assertCurrentGuest(record)
        resolve(record.webview.getWebContentsId())
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
    function mount(target: HTMLElement) {
      record.webview.addEventListener('dom-ready', onReady)
      target.appendChild(record.slot)
      record.wasMounted = true
      applyPlacement(record.tabId)
    }
    record.cancelRegistration = () => {
      cleanup()
      reject(new Error('Browser page was closed before it attached'))
    }
    if (layer) mount(layer)
    else layerWaiters.add(mount)
  })
}

function dispose(record: GuestRecord): void {
  if (guests.get(record.tabId) === record) guests.delete(record.tabId)
  record.cancelRegistration?.()
  record.cancelRegistration = null
  record.slot.remove()
}

function applyAllPlacements(): void {
  for (const tabId of guests.keys()) applyPlacement(tabId)
}

function applyPlacement(tabId: string): void {
  const record = guests.get(tabId)
  if (!record) return
  const placement = placements.get(tabId)
  if (!placement || !layer || !placement.stage.isConnected) {
    // Parked pages keep their last size, so hiding never reflows the page.
    setShown(record, false)
    return
  }
  const stage = placement.stage.getBoundingClientRect()
  if (stage.width <= 0 || stage.height <= 0) {
    setShown(record, false)
    return
  }
  const origin = layer.getBoundingClientRect()
  const ratio = window.devicePixelRatio || 1
  // Whole device pixels keep text crisp, as the native view's bounds did.
  const snap = (value: number) => Math.round(value * ratio) / ratio
  Object.assign(record.slot.style, {
    left: `${snap(stage.left - origin.left)}px`,
    top: `${snap(stage.top - origin.top)}px`,
    width: `${snap(stage.width)}px`,
    height: `${snap(stage.height)}px`,
  })
  setShown(record, placement.visible)
}

function setShown(record: GuestRecord, shown: boolean): void {
  // Chromium stops painting visibility:hidden guests. Only the live viewer
  // needs frames from a background tab, which must not receive native input.
  const background = !shown && !!record.watching
  record.slot.inert = background || !!record.automatic
  record.slot.style.visibility = shown || background ? 'visible' : 'hidden'
  record.slot.style.opacity = background ? '0' : ''
  record.slot.style.zIndex = background ? '-1' : ''
  record.slot.dataset.shown = shown ? 'true' : 'false'
  record.slot.style.pointerEvents = shown && !gesture && !record.slot.inert ? 'auto' : 'none'
}

/**
 * A pointer gesture that starts in the app (dragging a resize handle, a tab,
 * a text selection) must keep receiving its moves and its release when the
 * pointer crosses a page: a guest otherwise takes them, and the drag stalls
 * with its button still "held". Pages ignore the pointer until it ends.
 * A gesture that starts inside a page is never seen here, so pages keep it.
 */
function installGestureListeners(): void {
  gestureListeners = new window.AbortController()
  const { signal } = gestureListeners
  const options = { capture: true, signal }
  document.addEventListener('pointerdown', () => setGesture(true), options)
  window.addEventListener('pointerup', () => setGesture(false), options)
  window.addEventListener('pointercancel', () => setGesture(false), options)
  window.addEventListener('blur', () => setGesture(false), { signal })
  // A release outside the window never arrives; the next plain move ends it.
  document.addEventListener('pointermove', (event) => {
    if (gesture && event.buttons === 0) setGesture(false)
  }, options)
}

function setGesture(active: boolean): void {
  if (gesture === active) return
  gesture = active
  for (const record of guests.values()) {
    setShown(record, record.slot.dataset.shown === 'true')
  }
}
