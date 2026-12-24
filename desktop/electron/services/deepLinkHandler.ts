import { handleDeepLinkUrl } from '../../src/lib/deepLink'
import type { DesktopConfigImport } from '../../src/lib/desktopHost/types'
import { deliverEchoFlowSiHubCallback } from './echoFlowSiHubLogin'

/**
 * Holds the latest import link until the main window's renderer takes it.
 *
 * The link can arrive before the window exists (cold start from argv or
 * `open-url`) or before React has mounted, so pushing it at arrival time would
 * lose it. The renderer pulls on mount and again on every `notify`.
 */
export class DeepLinkHandler {
  private pending: DesktopConfigImport | null = null

  constructor(private readonly notify: () => void, private readonly checkLogin?: (callbackUrl: string) => void) {}

  handle(url: string): void {
    if (isEchoFlowSiHubCallback(url)) {
      deliverEchoFlowSiHubCallback(url)
      this.checkLogin?.(url)
      return
    }
    if (isEchoFlowSiHubCallbackRoute(url)) return
    // The window is raised by open-url / second-instance. A launch link has no payload.
    if (url === 'echoflowcode://open' || url === 'echoflowcode://open/') return
    const action = handleDeepLinkUrl(url)
    this.pending = action?.type === 'config/import'
      ? { config: action.payload, ...(action.apiKey ? { apiKey: action.apiKey } : {}) }
      : { invalid: true }
    // Never log the URL: the provider/add form can carry an API key.
    if ('invalid' in this.pending) console.warn('[DeepLink] Invalid, expired, or unknown link')
    this.notify()
  }

  take(): DesktopConfigImport | null {
    return this.pending
  }

  ack(): void {
    this.pending = null
  }
}

function isEchoFlowSiHubCallbackRoute(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'echoflowcode:' && url.hostname === 'oauth' && url.pathname === '/callback'
  } catch {
    return false
  }
}

function isEchoFlowSiHubCallback(value: string): boolean {
  if (value.length > 8192) return false
  try {
    const url = new URL(value)
    if (url.protocol !== 'echoflowcode:' || url.hostname !== 'oauth' || url.port ||
        url.username || url.password || url.pathname !== '/callback' || url.href.includes('#')) return false

    const params = url.searchParams
    const state = params.getAll('state')
    if (state.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(state[0]!)) return false

    const code = params.getAll('code')
    const error = params.getAll('error')
    if (params.size !== 2) return false
    if (code.length === 1 && error.length === 0) {
      return code[0]!.length > 0 && !/[\u0000- \u007f]/.test(code[0]!)
    }
    return code.length === 0 && error.length === 1 && error[0] === 'access_denied'
  } catch {
    return false
  }
}

/**
 * Extract deep link from command line args (Windows/Linux)
 */
export function extractDeepLinkFromArgs(args: string[]): string | null {
  const deepLinkArg = args.find(arg => arg.startsWith('echoflowcode://'))
  return deepLinkArg || null
}
