import { randomUUID } from 'node:crypto'
import { PRODUCT_IDENTITY } from '../../src/lib/productIdentity.generated'
import { DEDICATED_LOGIN_PROFILE, isAllowedProfileNavigation, type EchoFlowLoginResult, type EchoFlowLoginWindow } from './echoFlowLogin'

type EchoFlowSiHubLoginOptions = {
  serverUrl: string
  localAccessToken: string
  bridgeToken: string
  signal: AbortSignal
  createWindow: (partition: string) => EchoFlowLoginWindow
}

async function loginFailure(response: Response): Promise<EchoFlowLoginResult> {
  const body = await response.json().catch(() => null) as { error?: string } | null
  const error = body?.error
  if (error === 'not_configured' || error === 'invalid_redirect_uri' || error === 'cancelled') return error
  return 'failed'
}

/** Only the host sees the authorization URL and intercepts the HTTPS redirect. */
export async function openEchoFlowSiHubLogin(options: EchoFlowSiHubLoginOptions): Promise<EchoFlowLoginResult> {
  const { serverUrl, localAccessToken, bridgeToken, signal, createWindow } = options
  if (signal.aborted) return 'cancelled'
  const post = (action: 'start' | 'cancel' | 'callback', body?: Record<string, string>) =>
    fetch(serverUrl + '/api/echoflowsihub-app-oauth/' + action, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(action === 'callback' ? 55_000 : 10_000),
      headers: {
        Authorization: 'Bearer ' + localAccessToken,
        'x-echoflow-site-session-bridge': bridgeToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

  let state: string | undefined
  let window: EchoFlowLoginWindow | undefined
  let submitted = false
  let completed = false
  try {
    const response = await post('start')
    if (!response.ok) return await loginFailure(response)
    const start = await response.json() as { state: string; authorizeUrl: string; redirectUri: string }
    state = start.state
    if (signal.aborted) return 'cancelled'
    const authorize = new URL(start.authorizeUrl)
    const redirect = new URL(start.redirectUri)
    if (authorize.origin !== DEDICATED_LOGIN_PROFILE.origin || authorize.pathname !== '/app-oauth/authorize' ||
        authorize.username || authorize.password || !state || authorize.searchParams.get('state') !== state ||
        redirect.href !== new URL('/oauth/callback', PRODUCT_IDENTITY.docsUrl).href ||
        authorize.searchParams.get('redirect_uri') !== redirect.href) return 'failed'

    window = createWindow('echoflowsihub-' + randomUUID())
    const contents = window.webContents
    let resolve!: (result: EchoFlowLoginResult) => void
    const promise = new Promise<EchoFlowLoginResult>(done => { resolve = done })
    const cancel = () => resolve('cancelled')
    const timer = setTimeout(() => resolve('failed'), 5 * 60_000)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const navigate = (event: { preventDefault(): void; isMainFrame?: boolean }, target: string) => {
        let url: URL
        try { url = new URL(target) } catch { event.preventDefault(); return }
        if (url.origin + url.pathname === redirect.href) {
          event.preventDefault()
          if (event.isMainFrame === false || submitted || signal.aborted) return
          if (url.username || url.password || url.hash || url.searchParams.getAll('state').length !== 1 ||
              url.searchParams.get('state') !== state) {
            resolve('failed')
            return
          }
          submitted = true
          void post('callback', { callback: url.href }).then(async result => {
            if (result.ok) {
              completed = true
              resolve('authenticated')
            } else {
              resolve(await loginFailure(result))
            }
          }).catch(() => resolve('unknown'))
        } else if (url.username || url.password || !isAllowedProfileNavigation(DEDICATED_LOGIN_PROFILE, target)) {
          event.preventDefault()
        }
      }
      contents.on('will-navigate', navigate)
      contents.on('will-redirect', navigate)
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
        if (mainFrame && code !== -3 && !submitted) resolve('failed')
      })
      window.on('closed', cancel)
      void window.loadURL(authorize.href).catch(() => { if (!submitted) resolve('failed') })
      return await promise
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
  } catch {
    return signal.aborted ? 'cancelled' : 'failed'
  } finally {
    window?.close()
    if (state && !completed) await post('cancel', { state }).catch(() => {})
  }
}
