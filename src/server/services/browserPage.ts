/** Browser operations shared by the Electron guest and a private Chromium pipe. */
export type BrowserOwner = Readonly<{
  hostId: string
  sessionId: string
  turnId: string
  messageId: string
  runId: string
}>

const keyCodes = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
}

export type BrowserKey = keyof typeof keyCodes
export const isBrowserKey = (value: unknown): value is BrowserKey =>
  typeof value === 'string' && Object.hasOwn(keyCodes, value)

/** Pointer coordinates are fractions of the specific live viewport. */
export type BrowserManualInput =
  | { kind: 'click'; x: number; y: number }
  | { kind: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: 'text'; text: string }
  | { kind: 'key'; key: BrowserKey; shift?: boolean }
  | { kind: 'navigate'; url: string }

export type BrowserAction =
  | { action: 'navigate'; url: string }
  | { action: 'observe' | 'screenshot' }
  | { action: 'click'; x: number; y: number; documentId: number }
  | { action: 'type'; text: string; documentId: number }
  | { action: 'manual'; documentId: number; width: number; height: number; input: BrowserManualInput }

export type BrowserResult = {
  documentId: number
  url: string
  width?: number
  height?: number
  text?: string
  /** JPEG, base64 without a URL prefix. */
  image?: string
}

export type BrowserPage = {
  tabId: string
  closed: AbortSignal
  run(action: BrowserAction, signal: AbortSignal): Promise<BrowserResult>
  setViewing?(visible: boolean): void
  /** Release only resources acquired by this driver. */
  dispose(closeTab?: boolean): void
}

export type BrowserDriver = (
  owner: BrowserOwner,
  signal: AbortSignal,
  onDocumentChange: () => void,
) => Promise<BrowserPage>

export function browserUrl(raw: string): string {
  if (typeof raw !== 'string' || raw.length > 8192) throw new Error('Invalid browser URL')
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Expected an HTTP(S) browser URL without credentials')
  }
  return url.href
}

export function navigationTarget(action: BrowserAction, documentId: number): string | undefined {
  if (action.action === 'navigate') return browserUrl(action.url)
  if (action.action !== 'manual' || action.input.kind !== 'navigate') return
  if (action.documentId !== documentId) throw new Error('Browser page changed')
  return browserUrl(action.input.url)
}

export async function waitForBrowser<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let cancel!: () => void
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    const result = await Promise.race([promise, aborted])
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export type BrowserCommand = (method: string, params?: Record<string, unknown>) => Promise<unknown>

// Fixed expression only. The browser tool cannot supply JS, selectors or CDP methods.
const OBSERVE = `(() => {
  const targets = []
  for (const node of document.querySelectorAll('a,button,input,textarea,select,[role=button],[contenteditable=true]')) {
    const { left, top, width, height } = node.getBoundingClientRect()
    const x = Math.round(left + width / 2), y = Math.round(top + height / 2)
    if (!width || !height || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
    const label = node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.innerText || ''
    targets.push([node.localName, x, y, label.slice(0, 100)])
    if (targets.length === 80) break
  }
  return JSON.stringify({ title: document.title.slice(0, 256),
    text: (document.body?.innerText || '').slice(0, 12000), targets })
})()`

/** A command is always tied to the document that was checked at dispatch. */
export async function runBrowserCdp(
  send: BrowserCommand,
  action: BrowserAction,
  current: { url: string; documentId: number },
  signal: AbortSignal,
): Promise<BrowserResult> {
  const command = (method: string, params?: Record<string, unknown>) => {
    signal.throwIfAborted()
    return waitForBrowser(send(method, params), signal)
  }
  const result: BrowserResult = { url: browserUrl(current.url), documentId: current.documentId }
  if ('documentId' in action && action.documentId !== current.documentId) throw new Error('Browser page changed')
  switch (action.action) {
    case 'observe': {
      const response = await command('Runtime.evaluate', {
        expression: OBSERVE, returnByValue: true, timeout: 3000,
      }) as { result?: { value?: unknown }; exceptionDetails?: unknown }
      const value = response.result?.value
      if (response.exceptionDetails || typeof value !== 'string') throw new Error('Browser observation failed')
      return { ...result, text: value.slice(0, 32768) }
    }
    case 'manual':
    case 'click':
    case 'screenshot': {
      const metrics = await command('Page.getLayoutMetrics') as {
        cssVisualViewport?: { clientWidth: number; clientHeight: number }
      }
      const width = Number(metrics.cssVisualViewport?.clientWidth)
      const height = Number(metrics.cssVisualViewport?.clientHeight)
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
          width > 16384 || height > 16384 || width * height > 32_000_000) {
        throw new Error('Invalid browser viewport')
      }
      if (action.action === 'manual') {
        if (action.width !== width || action.height !== height) throw new Error('Browser viewport changed')
        const input = action.input
        switch (input.kind) {
          case 'text':
            if (!input.text || input.text.length > 8192) throw new Error('Invalid browser input')
            await command('Input.insertText', { text: input.text })
            break
          case 'key': {
            const key = input.key
            if (!isBrowserKey(key)) throw new Error('Unsupported browser key')
            const params = { key, code: key, windowsVirtualKeyCode: keyCodes[key], modifiers: input.shift ? 8 : 0 }
            await command('Input.dispatchKeyEvent', key === 'Enter'
              ? { ...params, type: 'keyDown', text: '\r' }
              : { ...params, type: 'rawKeyDown' })
            await command('Input.dispatchKeyEvent', { ...params, type: 'keyUp' })
            break
          }
          case 'click':
          case 'scroll': {
            if (![input.x, input.y].every(v => Number.isFinite(v) && v >= 0 && v < 1)) throw new Error('Invalid browser pointer')
            const point = { x: input.x * width, y: input.y * height }
            if (input.kind === 'scroll') {
              const { deltaX, deltaY } = input
              if (![deltaX, deltaY].every(v => Number.isFinite(v) && Math.abs(v) <= 4096)) throw new Error('Invalid browser scroll')
              await command('Input.dispatchMouseEvent', { ...point, type: 'mouseWheel', deltaX, deltaY })
            } else {
              const mouse = { ...point, button: 'left', clickCount: 1 }
              await command('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' })
              await command('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' })
            }
            break
          }
          default: throw new Error('Unsupported manual input')
        }
        return { ...result, width, height }
      }
      if (action.action === 'click') {
        const { x, y } = action
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= width || y < 0 || y >= height) {
          throw new Error('Click outside browser viewport')
        }
        const mouse = { x, y, button: 'left', clickCount: 1 }
        await command('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' })
        await command('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' })
        return { ...result, width, height }
      }
      const shot = await command('Page.captureScreenshot', {
        format: 'jpeg', quality: 70, captureBeyondViewport: false, fromSurface: true,
      }) as { data?: unknown }
      if (typeof shot.data !== 'string' || !shot.data || shot.data.length > 4_194_304 ||
          !/^[A-Za-z0-9+/]+=*$/.test(shot.data)) throw new Error('Invalid browser screenshot')
      return { ...result, width, height, image: shot.data }
    }
    case 'type':
      if (typeof action.text !== 'string' || !action.text || action.text.length > 8192) throw new Error('Invalid browser input')
      await command('Input.insertText', { text: action.text })
      return result
    default:
      throw new Error('Unsupported browser action')
  }
}
