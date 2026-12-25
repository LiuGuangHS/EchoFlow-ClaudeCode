import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, Eye, EyeOff, Unlink } from 'lucide-react'
import { SettingsPageHeader } from '@/components/settings/SettingsSection'
import { ActionDialog } from '@/components/ui/ActionDialog'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { Button } from '@/components/ui/Button'
import { EchoFlowChannels } from './EchoFlowChannels'
import { Spinner } from '@/components/ui/Spinner'
import {
  echoflowApi,
  type EchoFlowAccount,
  type EchoFlowChannelSource,
  type EchoFlowEndpoint,
  type EchoFlowSiHubStatus,
  type EchoFlowTokenSource,
} from '../../api/echoflow'
import { DATE_LOCALES } from '@/features/tokenUsage/heatmapModel'
import { useSettingsStore } from '@/stores/settingsStore'
import { useProviderStore } from '../../stores/providerStore'
import { useTranslation } from '../../i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { isLoopbackServerUrl } from '@/lib/desktopRuntime'
import type { DesktopHost, PreviewBounds } from '@/lib/desktopHost/types'
import { ApiError, getBaseUrl } from '../../api/client'


type Props = {
  onAddFromToken: (source: EchoFlowTokenSource) => void
  onChannelSaved?: (kind: EchoFlowChannelSource['kind']) => void
  onOAuthChange?: (status: EchoFlowSiHubStatus | null) => void
  onBindingChange?: (hasAccount: boolean) => void
  loginPaneHost?: RefObject<HTMLDivElement>
  onLoginActive?: (active: boolean) => void
}

type LoginAttempt = {
  id: string
  echoflowsihub: boolean
  endpoint: EchoFlowEndpoint
  run: (bounds: PreviewBounds | null) => Promise<void>
  onClose: () => void
}

const APP_OVERLAYS = [
  '[aria-modal="true"]',
  ...[
    'var(--z-scrim)', 'var(--z-drawer)', 'var(--z-dialog)', 'var(--z-sheet)',
    'var(--z-dropdown)', 'var(--z-popover)', 'var(--z-tooltip)', 'var(--z-toast)',
  ].flatMap((layer) => [`[class*="z-[${layer}]"]`, `[style*="${layer}"]`]),
].join(',')

function readLoginBounds(placeholder: HTMLElement): PreviewBounds | null {
  const rect = placeholder.getBoundingClientRect()
  if (document.hidden || !rect.width || !rect.height || placeholder.closest('[hidden], [inert]')) return null

  // The native view always paints above the renderer, even above DOM overlays.
  for (const overlay of document.querySelectorAll(APP_OVERLAYS)) {
    if (overlay.contains(placeholder) || window.getComputedStyle(overlay).visibility === 'hidden') continue
    const other = overlay.getBoundingClientRect()
    if (other.width && other.height && other.left < rect.right && other.right > rect.left &&
        other.top < rect.bottom && other.bottom > rect.top) return null
  }

  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
}

type Credentials = {
  userId: string
  managementToken: string
  userIdEdited?: boolean
}

type Accounts = Record<EchoFlowEndpoint, EchoFlowAccount | null>
type LoadAccounts = (endpoints: readonly EchoFlowEndpoint[], reportFailure?: boolean) => Promise<Partial<Accounts>>
type LineFeedback = {
  busy?: 'bind' | 'refresh' | 'disconnect' | 'createToken' | 'echoflowsihubLogout' | 'browserAuth' | 'echoflowsihubLogin'
  loadError?: string
  error?: string
  notice?: string
}

const ENDPOINTS = ['main', 'dedicated'] as const
const ACCOUNT_RECHECK_DELAYS = [0, 250, 750]
const BROWSER_AUTH_STATUS_ERROR_LIMIT = 3
const pendingDisconnects = new Map<EchoFlowEndpoint, Promise<unknown>>()

type BrowserSiHubAuth = {
  state: string
  redirectUri: string
  callback?: string
  syncFailed?: boolean
}

function isLive(account: EchoFlowAccount | null | undefined): account is EchoFlowAccount {
  return Boolean(account && account.live !== false)
}

// The gateway says why it refused; a bare "failed" leaves the user guessing.
function withReason(message: string, caught: unknown): string {
  if (!(caught instanceof ApiError) || !caught.message || /^API error \d+$/.test(caught.message)) return message
  return `${message} — ${caught.message}`
}

export function EchoFlowAPIOfficialLogin({
  onAddFromToken, onChannelSaved, onBindingChange, onOAuthChange, loginPaneHost, onLoginActive,
}: Props) {
  const t = useTranslation()
  const locale = DATE_LOCALES[useSettingsStore(state => state.locale)]
  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' })
  const loginTitleId = useId()
  const [login, setLogin] = useState<LoginAttempt | null>(null)
  const [syncFailed, setSyncFailed] = useState(false)
  const [disconnectUser, setDisconnectUser] = useState<string>()
  const activeLoginId = useRef<string | null>(null)
  const placeholderRef = useRef<HTMLDivElement>(null)
  const signInButtonRef = useRef<HTMLButtonElement>(null)
  const echoflowsihubButton = useRef<HTMLButtonElement>(null)
  const echoflowsihubVersion = useRef(0)
  const [echoflowsihub, setEchoFlowSiHub] = useState<EchoFlowSiHubStatus | null>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
  const restoreSignInFocus = useRef<'site' | 'echoflowsihub' | null>(null)
  const [accounts, setAccounts] = useState<Partial<Accounts>>({})
  const accountVersions = useRef({ main: 0, dedicated: 0 })
  const readVersions = useRef({ main: 0, dedicated: 0 })
  const loadAccounts = useRef<LoadAccounts | null>(null)
  const [credentials, setCredentials] = useState<Credentials>({ userId: '', managementToken: '' })
  const [showManagementToken, setShowManagementToken] = useState(false)
  const [credentialEditor, setCredentialEditor] = useState(false)
  const [feedback, setFeedback] = useState<Record<EchoFlowEndpoint, LineFeedback>>({ main: {}, dedicated: {} })
  const [browserAuth, setBrowserAuth] = useState<{ attemptId: string; waiting: boolean } | null>(null)
  const browserAuthTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const browserAuthAttemptRef = useRef<string | null>(null)
  const browserAuthStatusErrors = useRef(0)
  const [browserSiHubAuth, setBrowserSiHubAuth] = useState<BrowserSiHubAuth | null>(null)
  const browserSiHubAuthRef = useRef<BrowserSiHubAuth | null>(null)
  const browserSiHubPopup = useRef<Window | null>(null)
  const browserSiHubMessageHandler = useRef<((event: MessageEvent) => void) | null>(null)
  const browserSiHubTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const browserSiHubCompleting = useRef(false)

  const stopBrowserAuthPolling = () => {
    if (browserAuthTimer.current) clearInterval(browserAuthTimer.current)
    browserAuthTimer.current = null
  }

  useEffect(() => () => {
    stopBrowserAuthPolling()
    const attemptId = browserAuthAttemptRef.current
    if (attemptId) void echoflowApi.cancelDesktopAuth(attemptId).catch(() => {})
    const browserAttempt = browserSiHubAuthRef.current
    if (browserSiHubMessageHandler.current) window.removeEventListener('message', browserSiHubMessageHandler.current)
    if (browserSiHubTimer.current) clearTimeout(browserSiHubTimer.current)
    browserSiHubPopup.current?.close()
    if (browserAttempt) void echoflowApi.echoflowsihubBrowserCancel(browserAttempt.state).catch(() => {})
  }, [])

  const { busy } = feedback.main
  const account = accounts.main
  const desktopHost = getDesktopHost()
  const canUseNativeLogin = desktopHost.capabilities.echoFlowAccount
  const canUseBrowserAuth = !desktopHost.isDesktop
  const canUseAccountAuth = canUseNativeLogin || canUseBrowserAuth
  const canUseSiHubBrowserAuth = canUseBrowserAuth && isLoopbackServerUrl(getBaseUrl()) && isLoopbackServerUrl(window.location.origin)

  const endpointLabels: Record<EchoFlowEndpoint, string> = {
    main: t('echoflowApiOfficialLogin.endpointMain'),
    dedicated: t('echoflowApiOfficialLogin.endpointDedicated'),
  }

  useEffect(() => {
    const load: LoadAccounts = async (endpoints, reportFailure = true) => {
      if (!endpoints.length || loadAccounts.current !== load) return {}
      const versions = { ...accountVersions.current }
      const reads = { ...readVersions.current }
      for (const endpoint of endpoints) reads[endpoint] = ++readVersions.current[endpoint]
      const currentEndpoints = () => loadAccounts.current === load ? endpoints.filter(endpoint =>
        versions[endpoint] === accountVersions.current[endpoint] && reads[endpoint] === readVersions.current[endpoint],
      ) : []

      try {
        const { account: legacyAccount, accounts: loadedAccounts } = await echoflowApi.getAccounts()
        const next = loadedAccounts ?? { main: legacyAccount, dedicated: null }
        const accepted: Partial<Accounts> = {}
        for (const endpoint of currentEndpoints()) {
          const loaded = next[endpoint]
          accepted[endpoint] = loaded
          if (endpoint === 'main' && loaded) {
            setCredentials(current => current.userIdEdited ? current : { ...current, userId: loaded.userId })
          }
          setFeedback(current => ({
            ...current,
            [endpoint]: { ...current[endpoint], loadError: undefined },
          }))
        }
        if (Object.keys(accepted).length) {
          if (signInButtonRef.current === document.activeElement) restoreSignInFocus.current = 'site'
          setAccounts(current => ({ ...current, ...accepted }))
        }
        return accepted
      } catch {
        if (reportFailure) {
          for (const endpoint of currentEndpoints()) setFeedback(current => ({
            ...current,
            [endpoint]: { ...current[endpoint], loadError: t('echoflowApiOfficialLogin.loadFailed') },
          }))
        }
        return {}
      }
    }
    loadAccounts.current = load
    void load(ENDPOINTS)
    const host = getDesktopHost().echoFlow
    if (canUseNativeLogin) {
      for (const endpoint of ENDPOINTS) {
        const version = accountVersions.current[endpoint]
        const disconnect = pendingDisconnects.get(endpoint)
        if (disconnect) {
          setLineFeedback(endpoint, { busy: 'disconnect' })
          void disconnect.then(() => undefined, () => t('echoflowApiOfficialLogin.disconnectFailed')).then(async error => {
            if (loadAccounts.current !== load || accountVersions.current[endpoint] !== version) return
            await load([endpoint])
            if (loadAccounts.current === load && accountVersions.current[endpoint] === version) {
              setLineFeedback(endpoint, { busy: undefined, error })
            }
          })
        }
        void host.whenAccountRestored(endpoint).then(async (changed) => {
          if (!changed) return
          // A previous mount's unknown result can leave the old account live until a delayed commit.
          for (const delay of ACCOUNT_RECHECK_DELAYS) {
            if (delay) await new Promise(resolve => setTimeout(resolve, delay))
            if (loadAccounts.current !== load || accountVersions.current[endpoint] !== version) return
            await load([endpoint], delay === 0)
          }
        }).catch(() => {})
      }
    }
    return () => { loadAccounts.current = null }
  }, [])

  const loadEchoFlowSiHub = async (isCurrent: () => boolean) => {
    const status = await echoflowApi.echoflowsihubStatus()
    if (isCurrent()) setEchoFlowSiHub(status)
  }

  useEffect(() => {
    if (!canUseNativeLogin && !canUseSiHubBrowserAuth) return
    const version = ++echoflowsihubVersion.current
    const isCurrent = () => version === echoflowsihubVersion.current
    void loadEchoFlowSiHub(isCurrent).catch(() => {
      if (isCurrent()) setLineFeedback('dedicated', { error: t('echoflowApiOfficialLogin.loadFailed') })
    })
    const listener = canUseNativeLogin
      ? getDesktopHost().echoFlow.onEchoFlowSiHubSyncFailed?.(id => {
        if (id === activeLoginId.current) setSyncFailed(true)
      })
      : undefined
    return () => {
      echoflowsihubVersion.current++
      void listener?.then(unlisten => unlisten())
    }
  }, [canUseNativeLogin, canUseSiHubBrowserAuth])

  useEffect(() => {
    onOAuthChange?.(echoflowsihub)
  }, [echoflowsihub, onOAuthChange])

  useEffect(() => {
    onBindingChange?.(isLive(accounts.main) || isLive(accounts.dedicated) || echoflowsihub?.loggedIn === true)
  }, [accounts, echoflowsihub, onBindingChange])

  const updateCredentials = (patch: Partial<Credentials>) => {
    setCredentials(current => ({
      ...current, ...patch,
      ...(patch.userId !== undefined && { userIdEdited: true }),
    }))
  }

  const setLineFeedback = (endpoint: EchoFlowEndpoint, patch: LineFeedback) => {
    setFeedback(current => ({ ...current, [endpoint]: { ...current[endpoint], ...patch } }))
  }

  const startOperation = (endpoint: EchoFlowEndpoint, busy?: LineFeedback['busy']) => {
    const mount = loadAccounts.current
    const version = ++accountVersions.current[endpoint]
    setLineFeedback(endpoint, { busy, error: undefined, loadError: undefined, notice: undefined })
    return () => mount !== null && loadAccounts.current === mount && accountVersions.current[endpoint] === version
  }

  const storeAccount = (endpoint: EchoFlowEndpoint, next: EchoFlowAccount | null) => {
    readVersions.current[endpoint]++
    setAccounts(current => ({ ...current, [endpoint]: next }))
  }

  const isWriting = busy !== undefined && busy !== 'refresh'

  // An OAuth action may overlap the initial read of the legacy site account.
  const startEchoFlowSiHub = (busy?: LineFeedback['busy']) => {
    const version = ++echoflowsihubVersion.current
    setLineFeedback('dedicated', { busy, error: undefined, notice: undefined })
    return () => echoflowsihubVersion.current === version
  }

  const saveAccount = async () => {
    if (!credentials.userId.trim() || !credentials.managementToken.trim() || isWriting) return
    const endpoint = 'main'
    const isCurrent = startOperation(endpoint, 'bind')
    try {
      if (canUseNativeLogin) await desktopHost.echoFlow.whenAccountRestored(endpoint)
      if (!isCurrent()) return
      const { account: savedAccount } = await echoflowApi.bindAccount(
        endpoint,
        credentials.userId,
        credentials.managementToken,
      )
      if (!isCurrent()) return
      storeAccount(endpoint, savedAccount)
      setCredentials({ userId: savedAccount.userId, managementToken: '' })
      setShowManagementToken(false)
      setCredentialEditor(false)
    } catch {
      if (!isCurrent()) return
      setLineFeedback(endpoint, { error: t('echoflowApiOfficialLogin.bindFailed') })
      void loadAccounts.current?.([endpoint], false)
    } finally {
      if (isCurrent()) setLineFeedback(endpoint, { busy: undefined })
    }
  }

  const signIn = (viaOAuth = false) => {
    const endpoint = viaOAuth ? 'dedicated' : 'main'
    if (activeLoginId.current || feedback[endpoint].busy) return
    const id = crypto.randomUUID()
    const isCurrent = viaOAuth ? startEchoFlowSiHub() : startOperation(endpoint)
    setSyncFailed(false)
    activeLoginId.current = id
    restoreSignInFocus.current = viaOAuth ? 'echoflowsihub' : 'site'
    if (!viaOAuth) onLoginActive?.(true)
    const onClose = () => { if (!viaOAuth) onLoginActive?.(false) }
    setLogin({ id, endpoint, echoflowsihub: viaOAuth, onClose, run: async (bounds) => {
      const host = getDesktopHost().echoFlow
      let outcome: Awaited<ReturnType<DesktopHost['echoFlow']['openLogin']>>
      try {
        outcome = await host.openLogin(viaOAuth ? 'echoflowsihub' : endpoint, id, bounds)
      } catch {
        outcome = 'failed'
      }
      const paneOpen = activeLoginId.current === id
      if (paneOpen) {
        activeLoginId.current = null
        onClose()
        setLogin(null)
      }
      const load = loadAccounts.current
      if (!load || !isCurrent()) return

      if (viaOAuth) {
        if (outcome === 'failed' || outcome === 'not_configured' || outcome === 'handoff_not_configured' || outcome === 'invalid_redirect_uri') {
          const messages = {
            failed: 'echoflowsihub.signInFailed',
            not_configured: 'echoflowsihub.notConfigured',
            handoff_not_configured: 'echoflowsihub.handoffNotConfigured',
            invalid_redirect_uri: 'echoflowsihub.invalidRedirect',
          } as const
          if (paneOpen) setLineFeedback(endpoint, { error: t(messages[outcome]) })
          return
        }
        if (outcome === 'unknown') setLineFeedback(endpoint, { notice: t('echoflowApiOfficialLogin.signInUnknown') })
        await useProviderStore.getState().fetchProviders()
        if (!isCurrent()) return
        if (outcome === 'authenticated' && paneOpen) onChannelSaved?.('oauth')
        await loadEchoFlowSiHub(isCurrent).catch(() => {
          if (isCurrent()) setLineFeedback(endpoint, { error: t('echoflowApiOfficialLogin.loadFailed') })
        })
        return
      }

      if (outcome === 'unknown' || outcome === 'cancelled') {
        const unknown = outcome === 'unknown'
        if (unknown && paneOpen) setLineFeedback(endpoint, { notice: t('echoflowApiOfficialLogin.signInUnknown') })
        // A cancelled retry can race the end of an earlier write with an unknown outcome.
        if (!unknown) await host.whenAccountRestored(endpoint).catch(() => false)
        for (const delay of ACCOUNT_RECHECK_DELAYS) {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          if (!isCurrent()) return
          const { [endpoint]: loaded } = await load([endpoint], false)
          if (!isCurrent()) return
          // A live account alone does not confirm a new binding without a prior snapshot.
          if (unknown && account !== undefined && isLive(loaded) && (!isLive(account) || loaded.userId !== account.userId)) {
            if (paneOpen) setLineFeedback(endpoint, { notice: undefined })
            return
          }
        }
      } else if (outcome === 'authenticated' && paneOpen) {
        setLineFeedback(endpoint, { busy: 'refresh' })
        await load([endpoint])
        if (isCurrent()) void refreshLine(endpoint, isCurrent)
      } else {
        if (outcome === 'failed' && paneOpen) setLineFeedback(endpoint, { error: t('echoflowApiOfficialLogin.signInFailed') })
        void load([endpoint], false)
      }
    } })
  }

  const cancelLogin = () => {
    const id = activeLoginId.current
    if (!id) return
    activeLoginId.current = null
    void getDesktopHost().echoFlow.cancelLogin(id).catch(() => {})
    login?.onClose()
    setLogin(null)
  }

  const clearBrowserSiHubAuth = (cancel: boolean) => {
    const attempt = browserSiHubAuthRef.current
    if (browserSiHubMessageHandler.current) window.removeEventListener('message', browserSiHubMessageHandler.current)
    if (browserSiHubTimer.current) clearTimeout(browserSiHubTimer.current)
    browserSiHubMessageHandler.current = null
    browserSiHubTimer.current = null
    browserSiHubAuthRef.current = null
    browserSiHubCompleting.current = false
    browserSiHubPopup.current?.close()
    browserSiHubPopup.current = null
    setBrowserSiHubAuth(null)
    if (cancel && attempt) void echoflowApi.echoflowsihubBrowserCancel(attempt.state).catch(() => {})
  }

  const completeBrowserSiHubAuth = async (callback: string) => {
    const attempt = browserSiHubAuthRef.current
    if (!attempt || browserSiHubCompleting.current) return
    browserSiHubCompleting.current = true
    setLineFeedback('dedicated', { busy: 'echoflowsihubLogin', error: undefined, notice: undefined })
    try {
      const result = await echoflowApi.echoflowsihubBrowserCallback(callback)
      if (browserSiHubAuthRef.current?.state !== attempt.state) return
      if ('pending' in result) {
        browserSiHubAuthRef.current = { ...attempt, callback, syncFailed: result.syncFailed }
        setBrowserSiHubAuth(browserSiHubAuthRef.current)
        setLineFeedback('dedicated', { busy: undefined })
        return
      }
      await useProviderStore.getState().fetchProviders()
      clearBrowserSiHubAuth(false)
      await loadEchoFlowSiHub(() => true)
      onChannelSaved?.('oauth')
    } catch (caught) {
      clearBrowserSiHubAuth(true)
      setLineFeedback('dedicated', { busy: undefined, error: withReason(t('echoflowsihub.signInFailed'), caught) })
    } finally {
      browserSiHubCompleting.current = false
    }
    setLineFeedback('dedicated', { busy: undefined })
  }

  const cancelBrowserSiHubAuth = () => {
    clearBrowserSiHubAuth(true)
    setLineFeedback('dedicated', { busy: undefined })
    restoreSignInFocus.current = 'echoflowsihub'
  }

  const startBrowserSiHubAuth = async () => {
    if (!canUseSiHubBrowserAuth || browserSiHubAuthRef.current || feedback.dedicated.busy) return
    const popup = typeof window !== 'undefined' ? window.open('', '_blank') : null
    if (!popup) {
      setLineFeedback('dedicated', { error: t('echoflowsihub.signInFailed') })
      return
    }
    setLineFeedback('dedicated', { busy: 'echoflowsihubLogin', error: undefined, notice: undefined })
    try {
      const start = await echoflowApi.echoflowsihubBrowserStart()
      const redirect = new URL(start.redirectUri)
      const attempt: BrowserSiHubAuth = { state: start.state, redirectUri: redirect.href }
      browserSiHubPopup.current = popup
      browserSiHubAuthRef.current = attempt
      setBrowserSiHubAuth(attempt)
      const messageHandler = (event: MessageEvent) => {
        const current = browserSiHubAuthRef.current
        if (!current || event.source !== popup || event.origin !== redirect.origin) return
        const data = event.data
        if (data?.source === 'echoflow-sihub-oauth-ready') {
          popup.postMessage({ source: 'echoflow-sihub-oauth-request', state: current.state }, redirect.origin)
          return
        }
        if (!data || data.source !== 'echoflow-sihub-oauth' || typeof data.callback !== 'string') return
        try {
          const callback = new URL(data.callback)
          if (callback.origin + callback.pathname !== current.redirectUri || callback.searchParams.get('state') !== current.state) return
          if (current.callback === callback.href && !current.syncFailed) return
          browserSiHubAuthRef.current = { ...current, callback: callback.href, syncFailed: false }
          setBrowserSiHubAuth(browserSiHubAuthRef.current)
          void completeBrowserSiHubAuth(callback.href)
        } catch {
          return
        }
      }
      browserSiHubMessageHandler.current = messageHandler
      window.addEventListener('message', messageHandler)
      popup.location.href = start.authorizeUrl
      const expiresAt = Number.isFinite(start.expiresAt) ? start.expiresAt : Date.now() + 300_000
      browserSiHubTimer.current = setTimeout(() => {
        if (browserSiHubAuthRef.current?.state !== attempt.state) return
        clearBrowserSiHubAuth(true)
        setLineFeedback('dedicated', { busy: undefined, error: t('echoflowsihub.signInFailed') })
      }, Math.max(0, expiresAt - Date.now()))
    } catch (caught) {
      popup.close()
      setLineFeedback('dedicated', { busy: undefined, error: withReason(t('echoflowsihub.signInFailed'), caught) })
    }
  }

  const retryBrowserSiHubAuth = () => {
    const callback = browserSiHubAuthRef.current?.callback
    if (callback) void completeBrowserSiHubAuth(callback)
  }

  useLayoutEffect(() => {
    if (login || !restoreSignInFocus.current) return
    const target = restoreSignInFocus.current === 'echoflowsihub' ? echoflowsihubButton : signInButtonRef
    target.current?.focus({ preventScroll: true })
    restoreSignInFocus.current = null
  }, [login, accounts, echoflowsihub])

  useLayoutEffect(() => {
    const placeholder = placeholderRef.current
    if (!login || activeLoginId.current !== login.id) return
    if (login.echoflowsihub) {
      void login.run(null)
      return () => {
        if (activeLoginId.current !== login.id) return
        activeLoginId.current = null
        void getDesktopHost().echoFlow.cancelLogin(login.id).catch(() => {})
      }
    }
    if (!placeholder) return

    cancelButtonRef.current?.focus({ preventScroll: true })
    const host = getDesktopHost().echoFlow
    let bounds = readLoginBounds(placeholder)
    void login.run(bounds)

    const update = () => {
      if (activeLoginId.current !== login.id) return
      const next = readLoginBounds(placeholder)
      if (next?.x === bounds?.x && next?.y === bounds?.y && next?.width === bounds?.width && next?.height === bounds?.height) return
      bounds = next
      void host.setLoginBounds(login.id, next).catch(() => {})
    }
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    resize?.observe(placeholder)
    const overlays = new MutationObserver(update)
    overlays.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-modal'] })
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    document.addEventListener('visibilitychange', update)
    document.addEventListener('transitionend', update)
    return () => {
      resize?.disconnect()
      overlays.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      document.removeEventListener('visibilitychange', update)
      document.removeEventListener('transitionend', update)
      if (activeLoginId.current === login.id) {
        activeLoginId.current = null
        void host.cancelLogin(login.id).catch(() => {})
        login.onClose()
      }
    }
  }, [login])

  const refreshLine = async (endpoint: EchoFlowEndpoint, isCurrent: () => boolean) => {
    try {
      const { account: refreshed } = await echoflowApi.refreshAccount(endpoint)
      if (isCurrent()) storeAccount(endpoint, refreshed)
    } catch (caught) {
      if (!isCurrent()) return
      setLineFeedback(endpoint, { error: withReason(t('echoflowApiOfficialLogin.refreshFailed'), caught) })
      // The server can drop a rejected credential, so re-read its line locally.
      await loadAccounts.current?.([endpoint], false)
    } finally {
      if (isCurrent()) setLineFeedback(endpoint, { busy: undefined })
    }
  }

  const refreshAccount = () => {
    if (busy || !account) return
    void refreshLine('main', startOperation('main', 'refresh'))
  }

  const logoutEchoFlowSiHub = async () => {
    const isCurrent = startEchoFlowSiHub('echoflowsihubLogout')
    try {
      const { revoked } = await echoflowApi.echoflowsihubLogout()
      if (!isCurrent()) return
      setEchoFlowSiHub({ loggedIn: false })
      if (!revoked) setLineFeedback('dedicated', { notice: t('echoflowsihub.localLogout') })
      restoreSignInFocus.current = 'echoflowsihub'
    } catch {
      if (isCurrent()) setLineFeedback('dedicated', { error: t('echoflowApiOfficialLogin.disconnectFailed') })
    } finally {
      if (isCurrent()) setLineFeedback('dedicated', { busy: undefined })
    }
  }

  const disconnectAccount = async (endpoint: EchoFlowEndpoint) => {
    if ((feedback[endpoint].busy && feedback[endpoint].busy !== 'refresh') || !accounts[endpoint] || pendingDisconnects.has(endpoint)) return
    const isCurrent = startOperation(endpoint, 'disconnect')
    try {
      // Only the Electron host can drop the partition cookies on sign-out.
      const disconnect = canUseNativeLogin
        ? desktopHost.echoFlow.signOut(endpoint)
        : echoflowApi.disconnectAccount(endpoint)
      pendingDisconnects.set(endpoint, disconnect)
      await disconnect
      if (!isCurrent()) return
      storeAccount(endpoint, null)
      if (endpoint === 'main') {
        setCredentials({ userId: '', managementToken: '' })
        setShowManagementToken(false)
        setCredentialEditor(false)
      }
    } catch {
      if (isCurrent()) setLineFeedback(endpoint, { error: t('echoflowApiOfficialLogin.disconnectFailed') })
    } finally {
      pendingDisconnects.delete(endpoint)
      if (isCurrent()) setLineFeedback(endpoint, { busy: undefined })
    }
  }

  // The site console creates tokens with unlimited quota and no expiry, so a
  // user who never opened the console still gets a usable key here.
  const createToken = async (name: string) => {
    if (isWriting || !account) return false
    const endpoint = 'main'
    const isCurrent = startOperation(endpoint, 'createToken')
    try {
      const { account: refreshed } = await echoflowApi.createToken(endpoint, name)
      if (!isCurrent()) return false
      storeAccount(endpoint, refreshed)
      setLineFeedback(endpoint, { notice: t('echoflowApiOfficialLogin.tokenCreated') })
      return true
    } catch (caught) {
      if (isCurrent()) setLineFeedback(endpoint, { error: withReason(t('echoflowApiOfficialLogin.createTokenFailed'), caught) })
      return false
    } finally {
      if (isCurrent()) setLineFeedback(endpoint, { busy: undefined })
    }
  }

  const accountSummary = account
    ? [
        t('echoflowApiOfficialLogin.userIdSummary', { id: account.userId }),
        account.username,
        account.balance !== undefined && `${t('echoflowApiOfficialLogin.balance')} ${formatStationAmount(account.balance, account.currencySymbol, account.currencyTokens, currency)}`,
        account.refreshedAt ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(account.refreshedAt) : t('echoflowApiOfficialLogin.neverSynced'),
      ].filter(Boolean).join(' · ')
    : t('echoflowApiOfficialLogin.neverSynced')

  const credentialForm = (
    <div className="flex flex-wrap items-center gap-2">
      <Input value={credentials.userId} onChange={event => updateCredentials({ userId: event.target.value })}
        containerClassName="min-w-0 flex-[1_1_130px]" disabled={isWriting}
        placeholder={t('echoflowApiOfficialLogin.userId')} aria-label={t('echoflowApiOfficialLogin.userId')} />
      <div className="relative min-w-0 flex-[2_1_180px]">
        <Input type={showManagementToken ? 'text' : 'password'} value={credentials.managementToken}
          onChange={event => updateCredentials({ managementToken: event.target.value })}
          className="pr-10" disabled={isWriting} autoComplete="off"
          placeholder={t('echoflowApiOfficialLogin.managementToken')} aria-label={t('echoflowApiOfficialLogin.managementToken')} />
        <IconButton
          size="xl"
          tone="muted"
          className="absolute right-0 top-0"
          icon={showManagementToken ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
          label={showManagementToken ? t('echoflowApiOfficialLogin.hideManagementToken') : t('echoflowApiOfficialLogin.showManagementToken')}
          onClick={() => setShowManagementToken(current => !current)}
        />
      </div>
      <Button size="md" onClick={() => void saveAccount()} loading={busy === 'bind'}
        disabled={isWriting || !credentials.userId.trim() || !credentials.managementToken.trim()}>
        {account ? t('echoflowApiOfficialLogin.updateToken') : t('echoflowApiOfficialLogin.bindAccount', { endpoint: endpointLabels.main })}
      </Button>
      <Button variant="secondary" size="md" disabled={isWriting} onClick={() => {
        setCredentials({ userId: account?.userId ?? '', managementToken: '' })
        setShowManagementToken(false)
        setCredentialEditor(false)
      }}>
        {t('echoflowApiOfficialLogin.cancel')}
      </Button>
    </div>
  )

  const loginHost = loginPaneHost?.current
  const loginPane = login && !login.echoflowsihub && (
    <section
      aria-labelledby={loginTitleId}
      className={loginHost ? 'absolute inset-0 flex overflow-hidden bg-[var(--color-surface)]' : 'flex min-h-0 flex-1'}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        cancelLogin()
      }}
    >
      <div className="mx-auto flex min-w-0 w-full max-w-[1120px] flex-col gap-4 px-10 pt-9 pb-4">
        <SettingsPageHeader
          titleId={loginTitleId}
          title={t('echoflowApiOfficialLogin.signIn')}
          description={endpointLabels[login.endpoint]}
          action={<Button ref={cancelButtonRef} variant="secondary" size="base" onClick={cancelLogin}>{t('echoflowApiOfficialLogin.cancel')}</Button>}
        />
        <div ref={placeholderRef} data-testid="echoflow-login-placeholder" className="flex min-h-0 flex-1 items-center justify-center bg-[var(--color-surface-container-low)]">
          <Spinner label={t('common.loading')} />
        </div>
      </div>
    </section>
  )

  const messages = ({ error, notice, loadError }: LineFeedback) => <>
    {loadError && <p role="alert" className="text-sm text-[var(--color-error)]">{loadError}</p>}
    {error && <p role="alert" className="text-sm text-[var(--color-error)]">{error}</p>}
    {notice && <p role="status" className="text-sm text-[var(--color-text-secondary)]">{notice}</p>}
  </>
  const mainLogin = canUseNativeLogin && <Button ref={signInButtonRef} size="md" variant={isLive(account) ? 'secondary' : 'primary'}
    onClick={() => signIn()} disabled={isWriting || !!login}>{t(isLive(account) ? 'echoflowsihub.switchAccount' : 'echoflowApiOfficialLogin.signIn')}</Button>
  const browserLoginInMenu = canUseNativeLogin && isLive(account)
  const browserAuthLogin = canUseAccountAuth && !browserAuth?.waiting && <Button size={browserLoginInMenu ? 'sm' : 'md'}
    variant={isLive(account) ? 'secondary' : 'primary'} disabled={isWriting || !!login}
    icon={<ExternalLink size={14} strokeWidth={1.75} />} onClick={() => void startBrowserAuth()}>
    {t(isLive(account) && !canUseNativeLogin ? 'echoflowsihub.switchAccount' : 'echoflowApiOfficialLogin.browserAuthSignIn')}
  </Button>
  const dedicatedLogin = !login?.echoflowsihub && (
    canUseNativeLogin
      ? <Button ref={echoflowsihubButton} size="md" onClick={() => signIn(true)} disabled={!!login || !!feedback.dedicated.busy}
          icon={<ExternalLink size={14} strokeWidth={1.75} />}>{t(echoflowsihub?.loggedIn ? 'echoflowsihub.switchAccount' : 'echoflowsihub.signIn')}</Button>
      : canUseSiHubBrowserAuth && !browserSiHubAuth?.state
        ? <Button ref={echoflowsihubButton} size="md" onClick={() => void startBrowserSiHubAuth()} disabled={!!feedback.dedicated.busy}
            icon={<ExternalLink size={14} strokeWidth={1.75} />}>{t(echoflowsihub?.loggedIn ? 'echoflowsihub.switchAccount' : 'echoflowsihub.signIn')}</Button>
        : null
  )

  const cancelBrowserAuth = () => {
    stopBrowserAuthPolling()
    const attemptId = browserAuthAttemptRef.current
    browserAuthAttemptRef.current = null
    setBrowserAuth(null)
    setLineFeedback('main', { busy: undefined })
    if (attemptId) void echoflowApi.cancelDesktopAuth(attemptId).catch(() => {})
  }

  const startBrowserAuth = async () => {
    if (browserAuth?.waiting || isWriting) return
    stopBrowserAuthPolling()
    setLineFeedback('main', { busy: 'browserAuth', error: undefined, notice: undefined })
    try {
      const { attemptId, authUrl } = await echoflowApi.startDesktopAuth()
      browserAuthAttemptRef.current = attemptId
      browserAuthStatusErrors.current = 0
      setBrowserAuth({ attemptId, waiting: true })
      await getDesktopHost().shell.open(authUrl).catch(() => {})
      browserAuthTimer.current = setInterval(() => {
        void echoflowApi.desktopAuthStatus(attemptId).then(async result => {
          if (browserAuthAttemptRef.current !== attemptId) return
          if (result.status === 'pending') {
            browserAuthStatusErrors.current = 0
            return
          }
          stopBrowserAuthPolling()
          browserAuthAttemptRef.current = null
          browserAuthStatusErrors.current = 0
          setBrowserAuth(null)
          if (result.status === 'authorized' && result.account) {
            storeAccount('main', result.account)
            setLineFeedback('main', { busy: undefined, notice: t('echoflowApiOfficialLogin.browserAuthSuccess') })
            await loadAccounts.current?.(['main'], false)
          } else {
            setLineFeedback('main', { busy: undefined, error: result.message || t('echoflowApiOfficialLogin.browserAuthFailed') })
          }
        }).catch(caught => {
          if (browserAuthAttemptRef.current !== attemptId) return
          browserAuthStatusErrors.current += 1
          if (browserAuthStatusErrors.current < BROWSER_AUTH_STATUS_ERROR_LIMIT) return
          stopBrowserAuthPolling()
          browserAuthAttemptRef.current = null
          browserAuthStatusErrors.current = 0
          setBrowserAuth(null)
          setLineFeedback('main', { busy: undefined, error: withReason(t('echoflowApiOfficialLogin.browserAuthFailed'), caught) })
          void echoflowApi.cancelDesktopAuth(attemptId).catch(() => {})
        })
      }, 2000)
    } catch (caught) {
      browserAuthAttemptRef.current = null
      setBrowserAuth(null)
      setLineFeedback('main', { busy: undefined, error: withReason(t('echoflowApiOfficialLogin.browserAuthFailed'), caught) })
    }
  }
  const refreshDedicated = async () => {
    const current = startEchoFlowSiHub('refresh')
    try {
      if (echoflowsihub?.loggedIn && echoflowsihub.bindingId) {
        await echoflowApi.echoflowsihubSync(echoflowsihub.subject, echoflowsihub.bindingId)
        if (current()) await useProviderStore.getState().fetchProviders()
      }
    } catch (error) {
      if (!current()) return
      const unavailable = error instanceof ApiError && error.status === 409
      setLineFeedback('dedicated', { error: t(unavailable ? 'echoflowsihub.modelUnavailable' : 'echoflowsihub.catalogFailed') })
    } finally {
      if (current()) await loadEchoFlowSiHub(current).catch(() => {
        if (current()) setLineFeedback('dedicated', { loadError: t('echoflowApiOfficialLogin.loadFailed') })
      })
      if (current()) setLineFeedback('dedicated', { busy: undefined })
    }
  }

  return (<>
    <div className={loginPane && !loginHost ? 'hidden' : 'divide-y divide-[var(--color-border-separator)] rounded-[var(--radius-xl)] border border-[var(--color-border)]'}>
      <EchoFlowChannels onChannelSaved={onChannelSaved} endpoint="dedicated" account={accounts.dedicated} oauth={echoflowsihub}
        busy={!!feedback.dedicated.busy} currency={currency} onAddFromToken={onAddFromToken}
        refresh={echoflowsihub?.loggedIn ? () => void refreshDedicated() : undefined}
        login={dedicatedLogin}
        actions={<>
          {echoflowsihub?.loggedIn && <Button variant="secondary" size="sm" onClick={() => void logoutEchoFlowSiHub()} disabled={!!feedback.dedicated.busy}>
            {t('echoflowsihub.logout')}
          </Button>}
          {accounts.dedicated && <>
            <span className="text-xs">{[accounts.dedicated.username, t('echoflowApiOfficialLogin.userIdSummary', { id: accounts.dedicated.userId })].filter(Boolean).join(' · ')}</span>
            {isLive(accounts.dedicated) && <Button variant="secondary" size="sm" disabled={!!feedback.dedicated.busy}
              onClick={() => void refreshLine('dedicated', startOperation('dedicated', 'refresh'))}>{t('echoflowsihub.legacyRefresh')}</Button>}
            <Button variant="secondary" size="sm" disabled={!!feedback.dedicated.busy} aria-haspopup="dialog"
              onClick={() => setDisconnectUser(accounts.dedicated?.userId)}>
              {t('echoflowsihub.legacyDisconnect')}
            </Button>
          </>}
          <p className="w-full text-xs text-[var(--color-text-secondary)]">
            {t(echoflowsihub?.loggedIn ? 'echoflowsihub.logoutHint' : 'echoflowsihub.permissions')}
          </p>
        </>}
        feedback={<>
          {login?.echoflowsihub && <div className="flex flex-wrap items-center gap-2" onKeyDown={event => {
            if (event.key === 'Escape') cancelLogin()
          }}>
            <span role="status" className="text-sm">{t(syncFailed ? 'echoflowsihub.syncFailed' : 'echoflowsihub.waiting')}</span>
            <Button size="sm" variant="secondary" onClick={() => void getDesktopHost().echoFlow.checkLogin?.(login.id)}>
              {t(syncFailed ? 'common.retry' : 'echoflowsihub.check')}
            </Button>
            <Button size="sm" variant="secondary" autoFocus onClick={cancelLogin}>{t('common.cancel')}</Button>
          </div>}
          {browserSiHubAuth?.state && <div className="flex flex-wrap items-center gap-2" onKeyDown={event => {
            if (event.key === 'Escape') cancelBrowserSiHubAuth()
          }}>
            <span role="status" className="text-sm">{t(browserSiHubAuth.syncFailed ? 'echoflowsihub.syncFailed' : 'echoflowsihub.waiting')}</span>
            {browserSiHubAuth.syncFailed && <Button size="sm" variant="secondary" onClick={retryBrowserSiHubAuth}>{t('common.retry')}</Button>}
            <Button size="sm" variant="secondary" autoFocus onClick={cancelBrowserSiHubAuth}>{t('common.cancel')}</Button>
          </div>}
          {messages(feedback.dedicated)}
        </>} />
      <EchoFlowChannels onChannelSaved={onChannelSaved} endpoint="main" account={account} summary={account ? accountSummary : undefined} currency={currency}
        onAddFromToken={onAddFromToken} busy={!!busy} refresh={isLive(account) ? refreshAccount : undefined} createToken={createToken}
        login={<div className="flex min-w-0 flex-wrap items-center gap-2">{mainLogin}{!browserLoginInMenu && browserAuthLogin}</div>}
        actions={<>
          {browserLoginInMenu && browserAuthLogin}
          <Button variant="secondary" size="sm" onClick={() => setCredentialEditor(true)}>
            {account ? t('echoflowApiOfficialLogin.updateToken') : t('echoflowApiOfficialLogin.manualBind')}
          </Button>
          {account && <Button variant="secondary" size="sm" icon={<Unlink size={14} strokeWidth={1.75} />}
            onClick={() => void disconnectAccount('main')} disabled={isWriting} loading={busy === 'disconnect'}>
            {t('echoflowApiOfficialLogin.unbind')}
          </Button>}
          {account && <p className="w-full text-xs text-[var(--color-text-secondary)]">{t('echoflowsihub.unbindHint')}</p>}
        </>}
        feedback={<>
          {browserAuth?.waiting && <div className="flex flex-wrap items-center gap-2">
            <span role="status" className="text-sm">{t('echoflowApiOfficialLogin.browserAuthWaiting')}</span>
            <Button size="sm" variant="secondary" onClick={cancelBrowserAuth}>{t('common.cancel')}</Button>
          </div>}
          {account?.live === false && <p className="text-xs">{t('echoflowApiOfficialLogin.needsRelogin')}</p>}
          {credentialEditor && credentialForm}
          {messages(feedback.main)}
        </>} />
    </div>
    {disconnectUser && accounts.dedicated?.userId === disconnectUser && (
      <ActionDialog open title={t('echoflowsihub.legacyDisconnect')} onClose={() => setDisconnectUser(undefined)}
        body={t('echoflowsihub.disconnectHint', { id: disconnectUser })}
        actions={[
          { label: t('common.cancel'), onClick: () => setDisconnectUser(undefined) },
          { label: t('echoflowsihub.legacyDisconnect'), variant: 'danger', onClick: () => {
            setDisconnectUser(undefined)
            void disconnectAccount('dedicated')
          } },
        ]} />
    )}
    {loginPane && (loginHost ? createPortal(loginPane, loginHost) : loginPane)}
  </>)
}

function formatStationAmount(value: number, symbol: string | undefined, tokens: boolean | undefined, fallback: Intl.NumberFormat): string {
  if (tokens) return String(Math.round(value))
  if (symbol !== undefined) return `${symbol}${value.toFixed(2)}`
  return fallback.format(value)
}
